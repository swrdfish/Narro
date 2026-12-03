// The service worker, loaded with a fake `chrome` and driven by the messages Narro's pages send.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './helpers/fake-chrome.js';
import { fakeArea } from './helpers/fake-storage.js';
import { readFileSync } from 'node:fs';
import { USAGE_KEY, newRecordId } from '../src/usage.js';

const MODELS = readFileSync(new URL('../src/models.json', import.meta.url), 'utf8');

const local = fakeArea({}, { name: 'local' });
// chrome.storage.sync, counting every call: with preference sync off, there must be none.
const sync = fakeArea({}, { name: 'sync' });
let syncCalls = 0;
for (const method of ['get', 'set', 'remove']) {
  const real = sync[method];
  sync[method] = (...args) => {
    syncCalls++;
    return real(...args);
  };
}
const fake = fakeChrome({ local, sync });
const { send, senders } = fake;

before(async () => {
  globalThis.chrome = fake.chrome;
  globalThis.location = fake.location;
  // The worker reads its prices from the packaged models.json.
  globalThis.fetch = async (url) => {
    if (url === fake.chrome.runtime.getURL('models.json')) return new Response(MODELS);
    throw new Error(`unexpected fetch: ${url}`);
  };
  await import('../src/background.js');
});

const clip = (fields = {}) => ({
  id: newRecordId(), engine: 'gemini', model: 'gemini-3.8-flash-tts', startedAt: Date.now(), ok: true, chars: 40, ms: 3000, attempts: 1, ...fields,
});
const clips = () => Object.values(local.peek(USAGE_KEY)?.days ?? {}).flatMap((day) => Object.values(day)).reduce((n, bucket) => n + bucket.clips, 0);

test('Usage: the offscreen document\'s records are saved, once each, and answered only when saved', async () => {
  const before = clips();
  const record = clip();
  assert.deepEqual(await send({ target: 'background', type: 'usage-record', record }, senders.offscreen), { ok: true });
  assert.equal(clips(), before + 1, 'saved before the answer');
  assert.deepEqual(await send({ target: 'background', type: 'usage-record', record }, senders.offscreen), { duplicate: true });
  assert.equal(clips(), before + 1);
  assert.deepEqual(await send({ target: 'background', type: 'usage-record', record: { id: 'x' } }, senders.offscreen), { rejected: 'invalid' });
});

test('Usage: records from anywhere but the offscreen document are ignored', async () => {
  const before = clips();
  for (const sender of [senders.options, senders.tab(), senders.otherExtension]) {
    const answer = await send({ target: 'background', type: 'usage-record', record: clip() }, sender);
    assert.ok(!answer?.ok, JSON.stringify(sender));
  }
  assert.equal(clips(), before);
});

test('Usage: a system voice sentence is counted when it starts, with no model and no length', async () => {
  await local.set({ settings: { engine: 'system' } });
  const before = clips();
  await send({ type: 'speak', seq: 1, text: 'Short sentence.' }, senders.tab(5));
  const { options } = fake.spoken.at(-1);
  options.onEvent({ type: 'start' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(clips(), before + 1);
  const today = Object.values(local.peek(USAGE_KEY).days).at(-1);
  assert.equal(today['system|'].chars, 15);
  assert.equal(today['system|'].ms, 0);
});

test('Usage: a system voice counts the time it spoke as heard, leaving out pauses', async (t) => {
  await local.set({ settings: { engine: 'system', rate: 2 } });
  await send({ type: 'speak', seq: 2, text: 'Another sentence.' }, senders.tab(5));
  const { options } = fake.spoken.at(-1);
  const heardMs = () => Object.values(local.peek(USAGE_KEY).days).at(-1)['system|'].heardMs;
  const before = heardMs();
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  options.onEvent({ type: 'start' });
  clock += 60;
  options.onEvent({ type: 'pause' });
  clock += 300; // paused: not heard
  options.onEvent({ type: 'resume' });
  clock += 60;
  options.onEvent({ type: 'end' });
  options.onEvent({ type: 'end' }); // told once, however many end events arrive
  for (let i = 0; i < 1000 && heardMs() === before; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(heardMs() - before, 240, '120 ms spoken at double speed');
  await local.set({ settings: { engine: 'gemini' } });
});

// --- Spending ----------------------------------------------------------------------------------------

const today = () => Object.values(local.peek(USAGE_KEY).days).at(-1);

test('Spending: clips are priced from models.json when recorded', async () => {
  const before = today()?.['gemini|gemini-3.8-flash-tts']?.micros ?? 0;
  await send({ target: 'background', type: 'usage-record', record: clip({ ms: 60_000, startedAt: new Date(2026, 11, 3, 12).getTime() }) }, senders.offscreen);
  assert.equal(today()['gemini|gemini-3.8-flash-tts'].micros - before, 13_500);
  // ElevenLabs bills the text: 500 characters of Flash at $0.04 per 1,000.
  await send({ target: 'background', type: 'usage-record', record: clip({ engine: 'elevenlabs', model: 'eleven_flash_v2_5', chars: 500, ms: 2000 }) }, senders.offscreen);
  assert.equal(today()['elevenlabs|eleven_flash_v2_5'].micros, 20_000);
  await send({ target: 'background', type: 'usage-record', record: clip({ engine: 'openrouter', model: 'google/gemini-3.8-flash-tts', ms: 2000 }) }, senders.offscreen);
  assert.equal(today()['openrouter|google/gemini-3.8-flash-tts'].unpricedMs, 2000);
});

test('Spending: with no limit set, every check allows the clip and tells nothing', async () => {
  await local.set({ settings: { engine: 'gemini' } });
  assert.deepEqual(await send({ target: 'background', type: 'budget-check', engine: 'gemini' }, senders.offscreen), { allow: true });
});

test('Spending: past a limit set to stop, paid voices are refused, told once; others are not', async () => {
  await local.set({ settings: { engine: 'gemini', budget: { monthlyLimit: 0.000001, whenReached: 'stop' } } });
  await send({ target: 'background', type: 'usage-record', record: clip({ ms: 60_000 }) }, senders.offscreen);
  const first = await send({ target: 'background', type: 'budget-check', engine: 'gemini' }, senders.offscreen);
  assert.equal(first.allow, false);
  assert.match(first.message, /spending limit/);
  assert.match(first.notice, /limit is reached/);
  const second = await send({ target: 'background', type: 'budget-check', engine: 'openrouter' }, senders.offscreen);
  assert.equal(second.allow, false);
  assert.equal(second.notice, undefined, 'told once');
  assert.equal((await send({ target: 'background', type: 'budget-check', engine: 'kokoro' }, senders.offscreen)).allow, true);
  assert.equal(await send({ target: 'background', type: 'budget-check', engine: 'gemini' }, senders.tab()), undefined, 'a page gets no answer');
  await local.set({ settings: { engine: 'gemini' } });
});

test('Spending: set to switch to a free fallback, paid voices are refused at the limit; an unclassified server is held too', async () => {
  await local.set({ settings: { engine: 'gemini', budget: { monthlyLimit: 0.000001, whenReached: 'fallback' } } });
  try {
    await send({ target: 'background', type: 'usage-record', record: clip({ ms: 60_000 }) }, senders.offscreen);
    const paid = await send({ target: 'background', type: 'budget-check', engine: 'gemini' }, senders.offscreen);
    assert.equal(paid.allow, false);
    assert.match(paid.message, /no free fallback voice could read on/);
    assert.equal((await send({ target: 'background', type: 'budget-check', engine: 'localServer', paid: true }, senders.offscreen)).allow, false);
    assert.equal((await send({ target: 'background', type: 'budget-check', engine: 'localServer' }, senders.offscreen)).allow, false);
    assert.equal((await send({ target: 'background', type: 'budget-check', engine: 'gemini', paid: false }, senders.offscreen)).allow, false, 'a cloud voice is never let through as unpaid');
    assert.equal((await send({ target: 'background', type: 'budget-check', engine: 'kitten' }, senders.offscreen)).allow, true);
  } finally {
    await local.set({ settings: { engine: 'gemini' } });
  }
});

test('Spending: a preview\'s check gives the decision only, and leaves the month\'s notice for reading', async () => {
  await local.set({ settings: { engine: 'gemini', budget: { monthlyLimit: 0.000001, whenReached: 'warn' } } });
  try {
    await fake.chrome.storage.session.remove('budgetTold');
    await send({ target: 'background', type: 'usage-record', record: clip({ ms: 60_000 }) }, senders.offscreen);
    const preview = await send({ target: 'background', type: 'budget-check', engine: 'gemini', paid: true, quiet: true }, senders.offscreen);
    assert.deepEqual(preview, { allow: true });
    const reading = await send({ target: 'background', type: 'budget-check', engine: 'gemini', paid: true }, senders.offscreen);
    assert.match(reading.notice, /limit is reached .* Narro keeps reading/);
  } finally {
    await local.set({ settings: { engine: 'gemini' } });
  }
});

test('Spending: while the limit holds paid voices back, a paid backup is skipped for a free one, whatever failed', async () => {
  const gemini = { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } };
  const kokoro = { engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } };
  const session = fake.chrome.storage.session;
  const failure = async (settings) => {
    await local.set({ settings });
    await session.remove('readingFallback');
    await session.set({ readingSpeech: { tabId: 7, seq: 4 }, readerTab: 7 });
    const before = fake.sentToTabs.length;
    await send({ target: 'background', type: 'tts-event', tabId: 7, seq: 4, event: 'error', message: 'OpenAI 429: quota', reason: 'credit' }, senders.offscreen);
    for (let i = 0; i < 50 && fake.sentToTabs.length === before; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    return { sent: fake.sentToTabs.at(-1).msg, state: (await session.get('readingFallback')).readingFallback };
  };
  try {
    await local.set({ settings: { engine: 'openai', budget: { monthlyLimit: 0.000001, whenReached: 'stop' } } });
    await send({ target: 'background', type: 'usage-record', record: clip({ ms: 60_000 }) }, senders.offscreen);
    const atLimit = await failure({ engine: 'openai', fallbacks: [gemini, kokoro], budget: { monthlyLimit: 0.000001, whenReached: 'stop' } });
    assert.equal(atLimit.sent.event, 'fallback', 'no question about a voice the limit would refuse');
    assert.match(atLimit.sent.notice, /^Using backup: Kokoro/);
    assert.deepEqual(atLimit.state.skipped, [{ index: 0, code: 'budget' }]);
    // Only warning at the limit: the paid backup isn't held back by it (here it has no key saved).
    const warned = await failure({ engine: 'openai', fallbacks: [gemini, kokoro], budget: { monthlyLimit: 0.000001, whenReached: 'warn' } });
    assert.deepEqual(warned.state.skipped, [{ index: 0, code: 'no-key' }]);
  } finally {
    await session.remove(['readingFallback', 'readingSpeech', 'readerTab']);
    await local.set({ settings: { engine: 'gemini' } });
  }
});

test('Spending: losing session storage for a notice preserves the stop decision', async (t) => {
  await local.set({ settings: { engine: 'gemini', budget: { monthlyLimit: 0.01, whenReached: 'stop' } } });
  try {
    await send({ target: 'background', type: 'usage-record', record: clip({ ms: 3_600_000 }) }, senders.offscreen);
    const session = fake.chrome.storage.session;
    const get = session.get;
    t.mock.method(session, 'get', (key) => {
      if (key === 'budgetTold') throw new Error('session unavailable');
      return get(key);
    });
    const answer = await send({ target: 'background', type: 'budget-check', engine: 'gemini' }, senders.offscreen);
    assert.equal(answer.allow, false);
    assert.match(answer.message, /spending limit/);
  } finally {
    await local.set({ settings: { engine: 'gemini' } });
  }
});

test('Spending: a failed ledger read cannot approve a cloud request', async (t) => {
  const get = local.get;
  t.mock.method(local, 'get', (key) => {
    if (key === USAGE_KEY) throw new Error('storage unavailable');
    return get(key);
  });
  const answer = await send({ target: 'background', type: 'budget-check', engine: 'gemini' }, senders.offscreen);
  assert.deepEqual(answer, { unavailable: true });
});

// Sync reconciles a second after a change; these wait a little longer.
const afterSync = () => new Promise((resolve) => setTimeout(resolve, 1300));

test('Sync: while off, the worker never touches chrome.storage.sync, on start or after a change', async () => {
  const settings = (await local.get('settings')).settings ?? {};
  await local.set({ settings: { ...settings, rate: 1.2 } });
  await afterSync();
  assert.equal(syncCalls, 0);
});

test('Sync: once on, a change to the settings reaches the synced copy, without keys', async () => {
  await local.set({ prefSync: { enabled: true } });
  const settings = (await local.get('settings')).settings ?? {};
  await local.set({ settings: { ...settings, rate: 1.7, openai: { ...settings.openai, apiKey: 'CANARY-KEY' } } });
  await afterSync();
  const item = sync.peek('narroPrefs');
  assert.equal(item?.prefs.rate, 1.7);
  assert.ok(!JSON.stringify(item).includes('CANARY-KEY'));
  await local.set({ prefSync: { enabled: false } });
});

test('Sync: a reconcile that fails is tried again by an alarm, later after each failure; in step, the alarm goes', async () => {
  const { alarms } = fake.chrome;
  await local.set({ prefSync: { enabled: true } });
  await afterSync(); // in step first
  const set = sync.set;
  sync.set = async () => { throw new Error('Chrome sync is unavailable'); };
  const settings = (await local.get('settings')).settings ?? {};
  await local.set({ settings: { ...settings, rate: 1.4 } });
  await afterSync();
  assert.equal(local.peek('prefSync').error, 'unavailable');
  assert.deepEqual(alarms.scheduled.get('narro-sync-retry'), { delayInMinutes: 1 });

  // The alarm fires with Chrome sync still refusing: tried again later.
  for (const listener of alarms.onAlarm.listeners) listener({ name: 'narro-sync-retry' });
  await afterSync();
  assert.deepEqual(alarms.scheduled.get('narro-sync-retry'), { delayInMinutes: 2 });

  // It fires once Chrome sync works again: the change made here is sent, nothing else changed.
  sync.set = set;
  for (const listener of alarms.onAlarm.listeners) listener({ name: 'narro-sync-retry' });
  await afterSync();
  assert.equal(sync.peek('narroPrefs')?.prefs.rate, 1.4);
  assert.equal(local.peek('prefSync').error, null);
  assert.equal(alarms.scheduled.has('narro-sync-retry'), false, 'nothing left to try again');
  await local.set({ prefSync: { enabled: false } });
});
