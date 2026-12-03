import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngineAccess, readChoice, verdict, serverIdOf, PENDING_TTL_MS, DONE } from '../src/engine-choice.js';
import { DEFAULT_SETTINGS, PENDING_ENGINE_KEY } from '../src/settings.js';
import { inProcessLocks } from '../src/secrets.js';
import { storageArea, fakeClock } from './fake-chrome.js';

const OPENAI = ['https://api.openai.com/*'];
const ELEVENLABS = ['https://api.elevenlabs.io/*'];

/**
 * chrome.permissions as Chrome behaves for an extension page: request() shows a prompt that the test
 * answers (answer), or that is never answered for the page because Chrome closed the popup (the
 * returned promise just never settles). A grant from anywhere (a prompt, chrome://extensions) adds
 * the origins and fires onAdded; refusing or dismissing fires nothing.
 */
function fakePermissions() {
  const granted = new Set();
  const listeners = new Set();
  const prompts = [];
  const grant = (origins) => {
    origins.forEach((o) => granted.add(o));
    listeners.forEach((l) => l({ origins }));
  };
  return {
    granted,
    prompts,
    grant,
    async contains({ origins }) { return origins.every((o) => granted.has(o)); },
    request({ origins }) {
      if (this.failNext) {
        this.failNext = false;
        return Promise.reject(new Error('Another permission request is open.'));
      }
      return new Promise((resolve) => {
        prompts.push({
          origins,
          allow() { grant(origins); resolve(true); },
          // Granted, with the page's answer arriving before the service worker hears of it.
          allowQuietly() { origins.forEach((o) => granted.add(o)); resolve(true); },
          deny() { resolve(false); },
        });
      });
    },
    onAdded: { addListener: (l) => listeners.add(l) },
  };
}

/** The saved settings, with getSettings/updateSettings working as settings.js's do (one lock). */
function settingsStore(initial = {}) {
  let stored = { ...structuredClone(DEFAULT_SETTINGS), ...initial };
  const locks = inProcessLocks();
  let gate = null;
  return {
    get current() { return structuredClone(stored); },
    set(change) { change(stored); }, // another page saving
    hold() { // the next updateSettings waits, under its lock, until release()
      let release;
      gate = new Promise((resolve) => (release = resolve));
      return release;
    },
    getSettings: async () => structuredClone(stored),
    updateSettings: (change) => locks.request('narro-secrets', async () => {
      const next = structuredClone(stored);
      if (gate) await gate.finally(() => (gate = null));
      change(next);
      stored = next;
    }),
  };
}

/**
 * One browser: a session store, shared locks, permissions, the settings, and Narro's surfaces over
 * them. worker() is the service worker as it starts (no state but storage); page() is the popup or
 * settings page.
 */
function browser(initial) {
  const session = storageArea('session');
  const locks = inProcessLocks();
  const permissions = fakePermissions();
  const store = settingsStore(initial);
  const clock = fakeClock();
  let ids = 0;
  const base = { permissions, session, locks, now: clock.now, randomId: () => `choice-${++ids}` };
  const worker = () => createEngineAccess({ ...base, getSettings: store.getSettings, updateSettings: store.updateSettings });
  const page = worker;
  // The service worker as background.js sets it up: settle on every grant.
  const settled = [];
  permissions.onAdded.addListener(() => settled.push(worker().settle()));
  const slot = async () => (await session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY];
  return { session, locks, permissions, store, clock, worker, page, settled, slot, flush: () => Promise.all(settled.splice(0)) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
// A page choosing `engine` with its view of the settings; the promise never settles if the page is closed.
const choose = (b, engine, view = b.store.current) => b.page().choose(engine, view);

test('the popup closed while Chrome asks: the grant switches the engine in the service worker', async () => {
  const b = browser({ engine: 'kokoro' });
  let answered = false;
  choose(b, 'openai').then(() => (answered = true)); // the popup is gone: this never resolves
  await tick();
  assert.equal(b.permissions.prompts.length, 1);
  assert.equal((await b.slot()).engine, 'openai', 'the choice is saved before Chrome asks');
  b.permissions.prompts[0].allow();
  assert.deepEqual(await b.flush(), ['applied']);
  assert.equal(b.store.current.engine, 'openai');
  assert.equal((await b.slot()).done, DONE.applied);
  assert.equal(answered, false);
});

test('the service worker stopped before it applied the grant: its next start does', async () => {
  const b = browser({ engine: 'kokoro' });
  choose(b, 'openai');
  await tick();
  b.permissions.granted.add(OPENAI[0]); // granted with no onAdded seen (the worker was stopped mid-way)
  assert.equal(b.store.current.engine, 'kokoro');
  assert.equal(await b.worker().settle(), 'applied', 'a fresh worker, with nothing but storage');
  assert.equal(b.store.current.engine, 'openai');
  assert.equal(await b.worker().settle(), 'none', 'and only once');
});

test('two choices before either is granted: only the latest is applied', async () => {
  const b = browser({ engine: 'kokoro' });
  choose(b, 'openai');
  await tick();
  choose(b, 'elevenlabs'); // the popup opened again and a second engine chosen
  await tick();
  b.permissions.prompts[0].allow(); // the first grant completes late
  assert.deepEqual(await b.flush(), ['waiting']);
  assert.equal(b.store.current.engine, 'kokoro', "the first choice was replaced: its grant doesn't switch");
  b.permissions.prompts[1].allow();
  assert.deepEqual(await b.flush(), ['applied']);
  assert.equal(b.store.current.engine, 'elevenlabs');
});

test('a later choice that needs no asking wins over an earlier one still waiting', async () => {
  for (const later of ['piper', 'gemini']) {
    const b = browser({ engine: 'kokoro' });
    b.permissions.granted.add('https://generativelanguage.googleapis.com/*'); // Gemini already allowed
    choose(b, 'openai');
    await tick();
    assert.deepEqual(await choose(b, later), { status: 'available' });
    b.permissions.prompts[0].allow();
    assert.deepEqual(await b.flush(), ['none']);
    assert.equal(b.store.current.engine, later, `${later} stays`);
  }
});

test('the player switching to a free voice withdraws a choice still waiting', async () => {
  const b = browser({ engine: 'kokoro' });
  choose(b, 'openai');
  await tick();
  await b.worker().choose('piper', b.store.current);
  b.permissions.prompts[0].allow();
  assert.deepEqual(await b.flush(), ['none']);
  assert.equal(b.store.current.engine, 'piper');
});

test('the engine changed elsewhere after the choice: the grant leaves it', async () => {
  const b = browser({ engine: 'kokoro' });
  choose(b, 'openai');
  await tick();
  b.store.set((s) => { s.engine = 'supertonic'; }); // a save that didn't come through choose()
  b.permissions.prompts[0].allow();
  assert.deepEqual(await b.flush(), [DONE.superseded]);
  assert.equal(b.store.current.engine, 'supertonic');
});

test('a local server: its address edited, or its saved server switched or deleted, before the grant', async () => {
  const servers = {
    localServer: { ...DEFAULT_SETTINGS.localServer, baseUrl: 'http://192.168.1.20:8880/v1' },
    localServerProfiles: [
      { id: 'a', name: '', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
      { id: 'b', name: '', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voices: '', voice: 'af_bella' },
    ],
    activeLocalProfile: 'b',
  };
  const cases = [
    ['the address moved to another host', (s) => { s.localServer.baseUrl = 'http://192.168.1.99:8880/v1'; s.localServerProfiles[1].baseUrl = s.localServer.baseUrl; }, DONE.moved, 'kokoro'],
    ['another saved server put in use (same host)', (s) => { s.activeLocalProfile = 'a'; }, DONE.switched, 'kokoro'],
    ['the saved server deleted', (s) => { s.localServerProfiles.splice(1, 1); s.activeLocalProfile = 'a'; }, DONE.removed, 'kokoro'],
    ['same host, different service port', (s) => { s.localServer.baseUrl = 'http://192.168.1.20:8881/v1'; }, DONE.moved, 'kokoro'],
    ['only the path changed (the same access)', (s) => { s.localServer.baseUrl = 'http://192.168.1.20:8880/v2'; }, 'applied', 'localServer'],
  ];
  for (const [what, change, outcome, engine] of cases) {
    const b = browser({ engine: 'kokoro', ...structuredClone(servers) });
    choose(b, 'localServer');
    await tick();
    assert.deepEqual((await b.slot()).origins, ['http://192.168.1.20/*']);
    assert.equal((await b.slot()).server, 'b');
    b.store.set(change); // the settings page, while Chrome asks
    b.permissions.prompts[0].allow();
    assert.deepEqual(await b.flush(), [outcome], what);
    assert.equal(b.store.current.engine, engine, what);
  }
});

test('a local server chosen before the settings page made its first saved server', async () => {
  const b = browser({ engine: 'kokoro', localServer: { ...DEFAULT_SETTINGS.localServer, baseUrl: 'http://localhost:8880/v1' } });
  choose(b, 'localServer');
  await tick();
  assert.equal((await b.slot()).server, 'default');
  // The settings page opens: syncProfiles makes the server in use the first saved one, "default".
  b.store.set((s) => {
    s.localServerProfiles = [{ id: 'default', name: '', ...s.localServer }];
    s.activeLocalProfile = 'default';
  });
  b.permissions.prompts[0].allow();
  assert.deepEqual(await b.flush(), ['applied']);
  assert.equal(b.store.current.engine, 'localServer');
});

test('refused, or dismissed with the popup closed: a later grant from elsewhere changes nothing', async () => {
  const refused = browser({ engine: 'kokoro' });
  const result = choose(refused, 'openai');
  await tick();
  refused.permissions.prompts[0].deny();
  assert.deepEqual(await result, { status: 'denied' });
  assert.equal((await refused.slot()).done, DONE.denied);
  refused.permissions.grant(OPENAI); // chrome://extensions, much later
  assert.deepEqual(await refused.flush(), ['none']);
  assert.equal(refused.store.current.engine, 'kokoro');

  // The popup closed, so no answer reaches Narro (Chrome sends no event for a refusal).
  const closed = browser({ engine: 'kokoro' });
  choose(closed, 'openai');
  await tick();
  assert.equal(await closed.worker().settle(), 'waiting');
  closed.clock.advance(PENDING_TTL_MS);
  closed.permissions.grant(OPENAI);
  assert.deepEqual(await closed.flush(), [DONE.expired]);
  assert.equal(closed.store.current.engine, 'kokoro');
});

test("Chrome couldn't ask: nothing is left waiting", async () => {
  const b = browser({ engine: 'kokoro' });
  b.permissions.failNext = true;
  const { status, error } = await choose(b, 'openai');
  assert.equal(status, 'failed');
  assert.match(error.message, /permission request/);
  assert.equal((await b.slot()).done, DONE.failed);
  b.permissions.grant(OPENAI);
  assert.deepEqual(await b.flush(), ['none']);
  assert.equal(b.store.current.engine, 'kokoro');
});

test('a page that stays open sees the grant; with the service worker first or second, the engine is set once', async () => {
  for (const workerFirst of [true, false]) {
    const b = browser({ engine: 'kokoro' });
    const result = choose(b, 'openai');
    await tick();
    const prompt = b.permissions.prompts[0];
    if (workerFirst) {
      prompt.allow(); // onAdded and the page's answer at once: the worker takes the lock first here
      assert.deepEqual(await b.flush(), ['applied']);
    } else {
      prompt.allowQuietly();
    }
    assert.deepEqual(await result, { status: 'granted' }, `worker first: ${workerFirst}`);
    assert.equal((await b.slot()).done, DONE.applied);
    assert.equal(b.store.current.engine, 'openai', 'the decision is saved before the page gets success');
    assert.equal(await b.worker().settle(), 'none', 'the worker, hearing of the grant late, does nothing more');
    assert.equal(b.store.current.engine, 'openai');
  }
});

test('a page that stays open: a newer choice elsewhere, while Chrome asks, overtakes its grant', async () => {
  const b = browser({ engine: 'kokoro' });
  const settingsTab = choose(b, 'openai');
  await tick();
  // Meanwhile, the popup chooses a voice that needs no access.
  assert.deepEqual(await choose(b, 'piper'), { status: 'available' });
  b.store.set((s) => { s.engine = 'piper'; });
  b.permissions.prompts[0].allow();
  assert.deepEqual(await settingsTab, { status: 'superseded' }, 'the settings page leaves the engine');
  assert.deepEqual(await b.flush(), ['none']);
  assert.equal(b.store.current.engine, 'piper');

  // A change the service worker already turned down is turned down by the page too.
  const c = browser({ engine: 'kokoro' });
  const tab = choose(c, 'openai');
  await tick();
  c.store.set((s) => { s.engine = 'supertonic'; });
  c.permissions.grant(OPENAI);
  assert.deepEqual(await c.flush(), [DONE.superseded]);
  c.permissions.prompts[0].allow();
  assert.deepEqual(await tab, { status: 'superseded' });
});

test('asking without choosing (reading, testing a server) never changes the engine nor drops a choice', async () => {
  const b = browser({ engine: 'openai', localServer: { ...DEFAULT_SETTINGS.localServer, baseUrl: 'http://localhost:8880/v1' } });
  b.permissions.granted.add(OPENAI[0]);
  const test = b.page().ensure('localServer', b.store.current); // "Test" on the settings page
  await tick();
  assert.equal(await b.slot(), undefined, 'no choice is left');
  b.permissions.prompts[0].allow();
  assert.deepEqual(await test, { status: 'granted' });
  assert.deepEqual(await b.flush(), ['none']);
  assert.equal(b.store.current.engine, 'openai');

  // With a choice waiting, reading with the engine in use leaves that choice as it is.
  choose(b, 'elevenlabs');
  await tick();
  assert.deepEqual(await b.page().ensure('openai', b.store.current), { status: 'available' });
  b.permissions.prompts[1].allow();
  assert.deepEqual(await b.flush(), ['applied']);
  assert.equal(b.store.current.engine, 'elevenlabs');
});

test('a grant for something else leaves the choice waiting', async () => {
  const b = browser({ engine: 'kokoro' });
  choose(b, 'openai');
  await tick();
  b.permissions.grant(ELEVENLABS);
  assert.deepEqual(await b.flush(), ['waiting']);
  assert.equal(b.store.current.engine, 'kokoro');
  assert.equal((await b.slot()).done, null);
});

test('a choice made while the service worker is applying the one before it is kept', async () => {
  const b = browser({ engine: 'kokoro' });
  choose(b, 'openai');
  await tick();
  const release = b.store.hold(); // the worker's settings write is slow (the settings lock is busy)
  b.permissions.grant(OPENAI);
  await tick();
  choose(b, 'elevenlabs'); // queued after the first settings write
  await tick();
  release();
  assert.deepEqual(await b.flush(), ['applied']);
  await tick(); // the second writer enters once the worker releases the lock
  const slot = await b.slot();
  assert.equal(slot.engine, 'elevenlabs', 'the newer choice is not overwritten');
  assert.equal(slot.done, null);
  b.permissions.prompts[1].allow();
  assert.deepEqual(await b.flush(), ['applied']);
  assert.equal(b.store.current.engine, 'elevenlabs', 'the latest choice wins');
});

test("junk in the slot, or 1.6's bare engine name, is dropped and never applied", async () => {
  for (const junk of ['openai', { engine: 'openai' }, { v: 1, id: 'x', engine: 'openai', origins: 'https://api.openai.com/*', at: 0, done: null }, 42]) {
    const b = browser({ engine: 'kokoro' });
    b.permissions.granted.add(OPENAI[0]);
    await b.session.set({ [PENDING_ENGINE_KEY]: junk });
    assert.equal(await b.worker().settle(), 'none');
    assert.equal(await b.slot(), undefined);
    assert.equal(b.store.current.engine, 'kokoro');
  }
});

test('engines with nothing to ask for, or a server address that cannot be used, ask nothing', async () => {
  const b = browser({ engine: 'kokoro', localServer: { ...DEFAULT_SETTINGS.localServer, baseUrl: 'ftp://nas/v1' } });
  assert.deepEqual(await choose(b, 'system'), { status: 'available' });
  assert.deepEqual(await choose(b, 'localServer'), { status: 'available' });
  assert.equal(b.permissions.prompts.length, 0);
  assert.equal(await b.slot(), undefined, 'and with no choice waiting, nothing is written');
});

test('verdict, readChoice and serverIdOf on their own', () => {
  const choice = { v: 1, id: 'c', engine: 'openai', origins: OPENAI, from: 'kokoro', server: null, at: 1000, done: null };
  assert.equal(readChoice(choice), choice);
  assert.equal(verdict(choice, { engine: 'kokoro' }, 1000), 'apply');
  assert.equal(verdict(choice, { engine: 'openai' }, 1000), DONE.already);
  assert.equal(verdict(choice, { engine: 'kokoro' }, 1000 + PENDING_TTL_MS), DONE.expired);
  assert.equal(verdict(choice, { engine: 'kokoro' }, 1000 - 120_000), DONE.expired, 'a clock gone back a long way');
  assert.equal(serverIdOf({ localServerProfiles: [{ id: 'x' }, { id: 'y' }], activeLocalProfile: 'gone' }), 'x');
  assert.equal(serverIdOf({}), 'default');
});

test('a grant returned to an open page must still be current when the worker has not handled it', async () => {
  for (const change of ['expired', 'server', 'settings', 'cleared']) {
    const b = browser({ engine: 'kokoro', localServer: { baseUrl: 'http://localhost:8880/v1' } });
    const outcome = choose(b, 'localServer');
    await tick();
    if (change === 'expired') b.clock.advance(PENDING_TTL_MS);
    if (change === 'server') b.store.set((s) => { s.localServer.baseUrl = 'http://localhost:8881/v1'; });
    if (change === 'settings') b.store.set((s) => { s.engine = 'piper'; });
    if (change === 'cleared') await b.session.remove(PENDING_ENGINE_KEY);
    b.permissions.prompts[0].allowQuietly();
    assert.deepEqual(await outcome, { status: 'superseded' }, change);
    assert.equal(b.store.current.engine, change === 'settings' ? 'piper' : 'kokoro');
  }
});

test('a later free engine choice wins even while the first permissions lookup is unfinished', async () => {
  const b = browser({ engine: 'kokoro' });
  let finishLookup;
  b.permissions.contains = () => new Promise((resolve) => { finishLookup = resolve; });
  const earlier = choose(b, 'openai');
  await tick();
  const later = choose(b, 'piper');
  finishLookup(false);
  await later;
  assert.equal(b.store.current.engine, 'piper');
  b.permissions.prompts[0].allowQuietly();
  assert.deepEqual(await earlier, { status: 'superseded' });
  assert.equal(b.store.current.engine, 'piper');
});
