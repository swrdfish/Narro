import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  enableSync, disableSync, reconcile, reconciler, syncStatus, mergePreferences, retryAfter, SyncError, SYNC_ITEM, SYNC_STATE_KEY, SYNC_VERSION,
} from '../src/pref-sync.js';
import { DEFAULT_SETTINGS, getSettings, updateSettings, saveSettingsChanges } from '../src/settings.js';
import { createSecretStore, indexedDbDeviceKeys, profileSecretId, STORE_KEY, SecretsLockedError } from '../src/secrets.js';
import { storageArea, fakeIndexedDB } from './fake-chrome.js';
import { fakeArea, forbiddenArea } from './helpers/fake-storage.js';

// Chrome sync between computers, each with its own storage and key vault (secrets.js), sharing one
// chrome.storage.sync. settings.js uses the globals, so they point at the computer a step runs on.
const KEY = 'CANARY-SECRET-sk-live-1234';
const PASS = 'correct horse battery';
const T0 = new Date(2026, 11, 3, 12).getTime();
const idb = fakeIndexedDB();
let current = null;
const routed = (name) => ({
  get: (keys) => current[name].get(keys),
  set: (items) => current[name].set(items),
  remove: (keys) => current[name].remove(keys),
  onChanged: { addListener() {}, removeListener() {} },
});
globalThis.chrome = {
  storage: { local: routed('local'), session: routed('session'), onChanged: { addListener() {}, removeListener() {} } },
  runtime: { id: 'narro-test' },
};
globalThis.location = new URL('chrome-extension://narro-test/options.html');
globalThis.indexedDB = idb;

/** A computer: its own chrome.storage.local and .session, and its own keys. */
async function computer(settings = {}, { keys = {}, mode = 'remember' } = {}) {
  const pc = { local: storageArea('local'), session: storageArea('session') };
  pc.local.data.set('settings', { ...structuredClone(DEFAULT_SETTINGS), ...structuredClone(settings) });
  pc.vault = () => createSecretStore({
    local: pc.local, session: pc.session, deviceKeys: indexedDbDeviceKeys({ idb }), locks: navigator.locks,
    kdf: { defaultIterations: 100_000, minIterations: 100_000 },
  });
  pc.settings = () => pc.local.data.get('settings');
  /** A change made on this computer's settings page or popup. */
  pc.change = async (fn) => {
    current = pc;
    await updateSettings(fn);
  };
  const store = pc.vault();
  if (mode !== 'remember') await store.setMode(mode, mode === 'passphrase' ? { passphrase: PASS } : {});
  for (const [id, key] of Object.entries(keys)) await store.set(id, key);
  return pc;
}
const sharedSync = (initial = {}, quotaBytesPerItem = 8192) => fakeArea(initial, { name: 'sync', quotaBytesPerItem });
const on = (pc, sync, extra = {}) => {
  current = pc;
  return enableSync({ local: pc.local, sync, now: T0, ...extra });
};
const step = (pc, sync, extra = {}) => {
  current = pc;
  return reconcile({ local: pc.local, sync, now: T0 + 1000, ...extra });
};
const status = (pc) => syncStatus(pc.local);

// Settings as Narro 1.5 left them, keys and all, and as a person might have set them.
const withKeys = () => ({
  engine: 'openai',
  rate: 1.3,
  openai: { apiKey: KEY, model: 'gpt-realtime-2.1', voice: 'cedar', instructions: 'Calm.' },
  elevenlabs: { apiKey: KEY, model: 'eleven_v3', voiceId: 'JBFqnCBsd6RMkjVDRZzb' },
  localServer: { baseUrl: 'http://user:CANARY-PASS@192.168.1.20:8880/v1?token=CANARY-TOKEN#f', apiKey: KEY, model: 'kokoro', voice: 'af_heart', voices: '' },
  localServerProfiles: [
    { id: 'default', name: 'Desk', baseUrl: 'http://user:CANARY-PASS@192.168.1.20:8880/v1?token=CANARY-TOKEN#f', apiKey: KEY, model: 'kokoro', voice: 'af_heart', voices: '' },
  ],
  activeLocalProfile: 'default',
  budget: { monthlyLimit: 7, warnAt: 0.5, whenReached: 'stop' },
  kokoro: { voice: 'af_bella', device: 'webgpu' },
  system: { voiceName: 'Samantha' },
});

// --- Off -------------------------------------------------------------------------------------------

test('while sync is off, chrome.storage.sync is never touched', async () => {
  const pc = await computer(withKeys());
  const writes = pc.local.writes.length;
  assert.deepEqual(await step(pc, forbiddenArea('sync')), { off: true });
  assert.equal((await status(pc)).enabled, false);
  assert.equal(pc.local.writes.length, writes, 'nor is anything written here');
});

test('turning it off keeps the synced copy unless asked to forget it', async () => {
  const pc = await computer();
  const sync = sharedSync();
  await on(pc, sync);
  await disableSync({ local: pc.local, sync });
  assert.ok(sync.peek(SYNC_ITEM));
  assert.deepEqual(await step(pc, forbiddenArea('sync')), { off: true });
  await on(pc, sync);
  await disableSync({ local: pc.local, sync, forget: true });
  assert.equal(sync.peek(SYNC_ITEM), undefined);
  assert.equal((await status(pc)).enabled, false);
});

// --- What travels ----------------------------------------------------------------------------------

test('only synced preferences travel: no keys, servers, voice in use, hardware choices or limit', async () => {
  const pc = await computer(withKeys(), { keys: { openai: KEY, [profileSecretId('default')]: KEY } });
  const sync = sharedSync();
  const result = await on(pc, sync);
  assert.equal(result.error, null);
  const item = sync.peek(SYNC_ITEM);
  const text = JSON.stringify(item);
  assert.equal(item.v, SYNC_VERSION);
  assert.equal(item.prefs.rate, 1.3);
  assert.equal(item.prefs['openai.voice'], 'cedar');
  for (const canary of [KEY, 'CANARY', '192.168.1.20', 'apiKey', 'Samantha', 'webgpu', 'monthlyLimit', 'budget', 'modelIdleMinutes']) {
    assert.ok(!text.includes(canary), `${canary} is not synced`);
  }
  assert.equal(item.prefs.engine, undefined);
  assert.equal(item.servers, undefined, 'servers only when chosen');
  assert.ok(text.length < 8192);
});

test('1.8: voice choices and how backups behave travel; agreements to spend, backup voices and download sizes never do', async () => {
  const mine = {
    ...withKeys(),
    kitten: { model: 'kitten-2-mini', language: 'ja', weights: 'int4', voice: 'yuki' },
    previews: { autoFree: false, autoPaid: true, autoUnknown: true },
    fallbacks: [{ engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } }, { engine: 'localServer', profile: 'default', options: {} }],
    fallbackPrefs: { goBack: 'manual', notify: false, askPaid: false },
  };
  const pc = await computer(mine);
  const sync = sharedSync();
  await on(pc, sync, { servers: true });
  const item = sync.peek(SYNC_ITEM);
  assert.deepEqual([item.prefs['kitten.model'], item.prefs['kitten.language'], item.prefs['kitten.voice']], ['kitten-2-mini', 'ja', 'yuki']);
  assert.deepEqual([item.prefs['previews.autoFree'], item.prefs['fallbackPrefs.goBack'], item.prefs['fallbackPrefs.notify']], [false, 'manual', false]);
  for (const path of ['kitten.weights', 'previews.autoPaid', 'previews.autoUnknown', 'fallbacks', 'fallbackPrefs.askPaid']) {
    assert.equal(Object.hasOwn(item.prefs, path), false, `${path} is not synced`);
  }
  assert.doesNotMatch(JSON.stringify(item), /Kore|askPaid|autoPaid|autoUnknown|int4|"cost"/);

  // Nor are they taken from a synced copy that carries them anyway.
  item.prefs = { ...item.prefs, 'previews.autoPaid': true, 'previews.autoUnknown': true, 'fallbackPrefs.askPaid': false, fallbacks: mine.fallbacks, 'kitten.weights': 'int4', rate: 2 };
  await sync.set({ [SYNC_ITEM]: { ...item, rev: item.rev + 1 } });
  const other = await computer({ engine: 'kokoro' });
  await on(other, sync, { prefer: 'synced' });
  const there = other.settings();
  assert.equal(there.rate, 2);
  assert.deepEqual([there.previews.autoPaid, there.previews.autoUnknown, there.fallbackPrefs.askPaid, there.fallbacks, there.kitten.weights],
    [false, false, true, [], 'int8']);
  assert.deepEqual([there.kitten.model, there.kitten.language, there.kitten.voice, there.previews.autoFree], ['kitten-2-mini', 'ja', 'yuki', false]);
});

test('syncing a reading preference keeps the destination vault policy and its lock', async () => {
  const pc = await computer({ rate: 1 }, { mode: 'passphrase' });
  const vault = pc.vault();
  await vault.setIdleLock(15);
  await vault.lock();
  const sync = sharedSync();
  await on(pc, sync);
  const item = sync.peek(SYNC_ITEM);
  assert.doesNotMatch(JSON.stringify(item), /secretPolicy|idleLockMinutes/);
  item.prefs.rate = 2;
  item.prefs['secretPolicy.idleLockMinutes'] = 0;
  item.secretPolicy = { idleLockMinutes: 0 };
  await sync.set({ [SYNC_ITEM]: item });
  await step(pc, sync);
  const { locked, idleLockMinutes } = await vault.state();
  assert.deepEqual({ locked, idleLockMinutes }, { locked: true, idleLockMinutes: 15 });
  assert.equal(pc.settings().rate, 2);
});

// --- Two computers ---------------------------------------------------------------------------------

test('two computers settle: a change made on one reaches the other, with one write each and no echo', async () => {
  const sync = sharedSync();
  const a = await computer({ rate: 1.1 });
  const b = await computer({ rate: 1.1 }, { keys: { openai: 'sk-b' } });
  await on(a, sync);
  await on(b, sync); // same preferences: nothing to choose
  const settled = sync.writes();

  await a.change((s) => { s.rate = 1.6; s.openai.voice = 'cedar'; });
  assert.equal((await step(a, sync)).sent, true);
  assert.equal(sync.writes(), settled + 1);
  const taken = await step(b, sync);
  assert.deepEqual(taken.taken.sort(), ['openai.voice', 'rate']);
  assert.equal(taken.sent, false, 'taking is not a change to send back');
  assert.equal(b.settings().rate, 1.6);
  assert.equal(b.settings().openai.voice, 'cedar');
  assert.equal(await b.vault().get('openai'), 'sk-b', "b's key is untouched");

  const localWrites = [a.local.writes.length, b.local.writes.length];
  for (let i = 0; i < 3; i++) {
    await step(a, sync);
    await step(b, sync);
  }
  assert.equal(sync.writes(), settled + 1, 'nothing more is written to sync');
  assert.deepEqual([a.local.writes.length, b.local.writes.length], localWrites, 'or here');
});

test('changed on both: the synced value wins everywhere, other changes are kept', async () => {
  const sync = sharedSync();
  const a = await computer();
  const b = await computer();
  await on(a, sync);
  await on(b, sync);
  await a.change((s) => { s.rate = 1.4; });
  await b.change((s) => { s.rate = 0.9; s.autoScroll = false; });
  await step(a, sync); // a sends first
  const result = await step(b, sync);
  assert.equal(b.settings().rate, 1.4, 'the synced value wins');
  assert.equal(b.settings().autoScroll, false);
  assert.equal(result.sent, true, 'b sends its own change');
  await step(a, sync);
  assert.equal(a.settings().autoScroll, false);
  assert.equal(a.settings().rate, 1.4);
});

test('merge: changed here only, elsewhere only, both, and missing from an older copy', () => {
  const base = { rate: 1, autoScroll: true, 'openai.voice': 'a' };
  const merged = mergePreferences({ rate: 2, autoScroll: true, 'openai.voice': 'b' }, { rate: 1, autoScroll: false, 'openai.voice': 'c' }, base);
  assert.equal(merged.rate, 2);
  assert.equal(merged.autoScroll, false);
  assert.equal(merged['openai.voice'], 'c');
  assert.equal(mergePreferences({ rate: 2 }, {}, { rate: 1 }).rate, 2);
});

test('turning sync on where other preferences are already synced asks which to keep', async () => {
  const sync = sharedSync();
  const a = await computer({ rate: 1.5 });
  await on(a, sync);
  const b = await computer({ rate: 0.8 });
  await assert.rejects(on(b, sync), (error) => error instanceof SyncError && error.code === 'choose' && error.synced.count > 0 && error.synced.at === T0);
  assert.equal((await status(b)).enabled, false, 'still off');
  assert.equal(b.settings().rate, 0.8);

  await on(b, sync, { prefer: 'synced' });
  assert.equal(b.settings().rate, 1.5);

  const c = await computer({ rate: 2 });
  await on(c, sync, { prefer: 'this-computer' });
  assert.equal(sync.peek(SYNC_ITEM).prefs.rate, 2);
  await step(b, sync);
  assert.equal(b.settings().rate, 2);
});

// --- Changes made at the same moment ----------------------------------------------------------------

test('a setting edited on a page while a reconcile takes the synced value keeps the edit, and sends it next', async () => {
  const sync = sharedSync();
  const a = await computer({ rate: 1 });
  const b = await computer({ rate: 1 });
  await on(a, sync);
  await on(b, sync);
  await a.change((s) => { s.rate = 1.6; s.autoScroll = false; });
  await step(a, sync);

  // b's settings page saves its edit just after the reconcile has read b's settings, before it takes.
  const base = (current = b, await getSettings());
  const edited = { ...structuredClone(base), rate: 0.7 };
  const get = b.local.get.bind(b.local);
  let armed = true;
  b.local.get = async (keys) => {
    const result = await get(keys);
    if (armed && [].concat(keys).includes('settings')) {
      armed = false;
      await saveSettingsChanges(base, edited);
    }
    return result;
  };
  const result = await step(b, sync);
  b.local.get = get;
  assert.equal(b.settings().rate, 0.7, "the page's edit is kept");
  assert.equal(b.settings().autoScroll, false, 'the rest is taken');
  assert.deepEqual(result.taken, ['autoScroll']);
  await step(b, sync);
  assert.equal(sync.peek(SYNC_ITEM).prefs.rate, 0.7, 'and sent by the next reconcile');
  await step(a, sync);
  assert.equal(a.settings().rate, 0.7);
});

test('a reconcile and a page saving at once lose neither change', async () => {
  const sync = sharedSync();
  const a = await computer();
  const b = await computer();
  await on(a, sync);
  await on(b, sync);
  await a.change((s) => { s.rate = 1.9; });
  await step(a, sync);
  current = b;
  const base = await getSettings();
  const page = saveSettingsChanges(base, { ...structuredClone(base), autoTurnPages: false });
  await Promise.all([step(b, sync), page]);
  await step(b, sync);
  assert.equal(b.settings().rate, 1.9);
  assert.equal(b.settings().autoTurnPages, false);
  await step(a, sync);
  assert.equal(a.settings().autoTurnPages, false);
});

// --- Limits and versions ---------------------------------------------------------------------------

test('a copy too large for one item leaves out the longest text, says so, and stays in step', async () => {
  const sync = sharedSync({}, 2048);
  const pc = await computer({ openai: { ...DEFAULT_SETTINGS.openai, instructions: 'x'.repeat(1800) } });
  const result = await on(pc, sync);
  assert.equal(result.error, null);
  assert.deepEqual(result.left, ['openai.instructions']);
  assert.equal(sync.peek(SYNC_ITEM).prefs['openai.instructions'], undefined);
  assert.deepEqual((await status(pc)).left, ['openai.instructions']);
  const writes = sync.writes();
  await step(pc, sync);
  await step(pc, sync);
  assert.equal(sync.writes(), writes, 'what was left out is not tried again and again');
  assert.equal(pc.settings().openai.instructions.length, 1800, 'and is kept here');
});

test('Chrome refusing a write is reported, not retried in a loop', async () => {
  const pc = await computer();
  const sync = sharedSync();
  await on(pc, sync);
  const failing = { ...sync, set: async () => { throw new Error('MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded'); } };
  await pc.change((s) => { s.rate = 1.7; });
  const result = await step(pc, failing);
  assert.equal(result.error, 'quota');
  assert.equal((await status(pc)).error, 'quota');
  assert.equal((await step(pc, sync)).sent, true, 'the next reconcile sends it');
  assert.equal((await status(pc)).error, null);
});

test('a copy from a newer Narro is left alone', async () => {
  const newer = { v: SYNC_VERSION + 1, rev: 3, prefs: { rate: 2 }, shape: 'new' };
  const sync = sharedSync({ [SYNC_ITEM]: newer });
  const pc = await computer();
  await assert.rejects(on(pc, sync), { code: 'newer-version' });
  await pc.local.set({ [SYNC_STATE_KEY]: { enabled: true } });
  const result = await step(pc, sync);
  assert.equal(result.error, 'newer-version');
  assert.deepEqual(sync.peek(SYNC_ITEM), newer);
  assert.equal(sync.writes(), 0);
});

test('what a newer Narro added, and values this version cannot read, are kept', async () => {
  const sync = sharedSync({
    [SYNC_ITEM]: { v: 1, rev: 4, at: T0, extra: { future: true }, prefs: { rate: 1.2, 'future.setting': 'yes', 'openai.voice': 'v'.repeat(300) } },
  });
  const pc = await computer({ rate: 1.2 });
  await on(pc, sync, { prefer: 'synced' });
  await pc.change((s) => { s.autoScroll = false; });
  await step(pc, sync);
  const item = sync.peek(SYNC_ITEM);
  assert.deepEqual(item.extra, { future: true });
  assert.equal(item.prefs['future.setting'], 'yes');
  assert.equal(item.prefs['openai.voice'], 'v'.repeat(300), 'not overwritten while unchanged here');
  assert.equal(item.prefs.autoScroll, false);
  assert.ok(item.rev > 4);
  assert.equal(pc.settings().openai.voice, DEFAULT_SETTINGS.openai.voice, 'and not taken');
});

test('a synced value that fails its check is never taken, and a synced key changes no key', async () => {
  const sync = sharedSync({ [SYNC_ITEM]: {
    v: 1, rev: 1,
    prefs: { rate: 99, 'openai.instructions': { evil: true }, __proto__: { polluted: 1 }, 'openai.apiKey': 'sk-EVIL', 'localServer.apiKey': 'sk-EVIL' },
    servers: { profiles: [{ id: 'default', name: 'Desk', baseUrl: 'http://192.168.1.20:8880/v1', apiKey: 'sk-EVIL', model: 'kokoro', voice: 'af_heart', voices: '' }] },
    keys: { openai: 'sk-EVIL' },
  } });
  const pc = await computer({}, { keys: { openai: 'sk-mine' } });
  await on(pc, sync, { prefer: 'synced', servers: true });
  assert.equal(pc.settings().rate, DEFAULT_SETTINGS.rate);
  assert.equal(await pc.vault().get('openai'), 'sk-mine');
  assert.equal(await pc.vault().get(profileSecretId('default')), '');
  assert.ok(!JSON.stringify([...pc.local.data, ...pc.session.data]).includes('sk-EVIL'));
  assert.equal({}.polluted, undefined);
});

// --- Saved servers (opt in) ------------------------------------------------------------------------

const DESK = profileSecretId('desk');
const GPU = profileSecretId('gpu');

test('saved servers sync only when chosen, cleaned, without keys', async () => {
  const sync = sharedSync();
  const a = await computer(withKeys(), { keys: { [profileSecretId('default')]: KEY } });
  await on(a, sync, { servers: true });
  const item = sync.peek(SYNC_ITEM);
  assert.equal(item.servers.profiles.length, 1);
  assert.equal(item.servers.profiles[0].baseUrl, 'http://192.168.1.20:8880/v1');
  const text = JSON.stringify(item);
  for (const canary of [KEY, 'CANARY-PASS', 'CANARY-TOKEN', 'user:', '#f', 'apiKey']) assert.ok(!text.includes(canary), `${canary} is not synced`);
  assert.equal((await status(a)).servers, true);
});

test('synced servers reach a computer that chose them; keys stay with their endpoints', async () => {
  const sync = sharedSync();
  const a = await computer({
    localServer: { baseUrl: 'http://10.0.0.5:8000/v1', model: 'kokoro', voice: 'af_sky', voices: '' },
    localServerProfiles: [
      { id: 'gpu', name: 'GPU', baseUrl: 'http://10.0.0.5:8000/v1', model: 'kokoro', voice: 'af_sky', voices: '' },
      { id: 'desk', name: 'Desk', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
    ],
    activeLocalProfile: 'gpu',
  }, { keys: { [GPU]: 'key-a', [DESK]: 'key-a-desk' } });
  await on(a, sync, { servers: true });

  const b = await computer({
    localServer: { baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
    localServerProfiles: [{ id: 'desk', name: 'Desk', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' }],
    activeLocalProfile: 'desk',
  }, { keys: { [DESK]: 'key-b-desk', [GPU]: 'stale-b-gpu' } });
  await assert.rejects(on(b, sync, { servers: true }), { code: 'choose' });
  await on(b, sync, { servers: true, prefer: 'synced' });
  assert.deepEqual(b.settings().localServerProfiles.map((p) => p.id).sort(), ['desk', 'gpu']);
  assert.equal(await b.vault().get(DESK), 'key-b-desk', 'same id, same endpoint: b keeps its own key');
  assert.equal(await b.vault().get(GPU), '', 'new to b: no key, not even one left under its id');
  assert.equal(b.settings().activeLocalProfile, 'desk', 'which server is in use is per computer');

  // a moves Desk to another path on the same host: b's key must not follow it.
  await a.change((s) => { s.localServerProfiles[1].baseUrl = 'http://192.168.1.20:8880/other/v1'; });
  await step(a, sync);
  await step(b, sync);
  assert.equal(b.settings().localServer.baseUrl, 'http://192.168.1.20:8880/other/v1');
  assert.equal(await b.vault().get(DESK), '');
  assert.equal(await a.vault().get(DESK), 'key-a-desk', "a's own key is a's: it moved the server itself");
});

test('a server deleted on one computer goes from the others, with its key, and list order settles', async () => {
  const sync = sharedSync();
  const profiles = [
    { id: 'one', name: 'One', baseUrl: 'http://10.0.0.1/v1', model: 'm', voice: 'v', voices: '' },
    { id: 'two', name: 'Two', baseUrl: 'http://10.0.0.2/v1', model: 'm', voice: 'v', voices: '' },
  ];
  const servers = (p) => ({ localServer: { baseUrl: p[0].baseUrl, model: 'm', voice: 'v', voices: '' }, localServerProfiles: p, activeLocalProfile: p[0].id });
  const a = await computer(servers(structuredClone(profiles)));
  const b = await computer(servers(structuredClone(profiles).reverse()), { keys: { [profileSecretId('two')]: 'key-two' } });
  await on(a, sync, { servers: true });
  await on(b, sync, { servers: true, prefer: 'synced' });
  const writes = sync.writes();
  for (let i = 0; i < 3; i++) {
    await step(a, sync);
    await step(b, sync);
  }
  assert.equal(sync.writes(), writes, 'no back and forth over the order');
  assert.equal(await b.vault().get(profileSecretId('two')), 'key-two', 'reordering moves no server');

  await a.change((s) => {
    s.localServerProfiles = s.localServerProfiles.filter((p) => p.id !== 'two');
  });
  await step(a, sync);
  await step(b, sync);
  assert.deepEqual(b.settings().localServerProfiles.map((p) => p.id), ['one']);
  assert.equal(await b.vault().get(profileSecretId('two')), '', 'the deleted server takes its key with it');
  await step(a, sync);
  assert.deepEqual(a.settings().localServerProfiles.map((p) => p.id), ['one'], 'and does not come back');
});

test('a computer that syncs preferences only leaves the synced servers as they are', async () => {
  const sync = sharedSync();
  const a = await computer(withKeys());
  await on(a, sync, { servers: true });
  const servers = sync.peek(SYNC_ITEM).servers;
  const b = await computer({ ...withKeys(), localServerProfiles: [], localServer: { ...DEFAULT_SETTINGS.localServer } });
  await on(b, sync, { prefer: 'synced' });
  await b.change((s) => { s.rate = 0.7; });
  await step(b, sync);
  assert.deepEqual(sync.peek(SYNC_ITEM).servers, servers);
  assert.equal(sync.peek(SYNC_ITEM).prefs.rate, 0.7);
  assert.deepEqual(b.settings().localServerProfiles, [], 'and takes none');
});

// --- How the keys are kept ---------------------------------------------------------------------------

const deskAt = (baseUrl) => {
  const desk = { id: 'desk', name: 'Desk', baseUrl, model: 'm', voice: 'v', voices: '' };
  return { engine: 'localServer', localServer: { baseUrl, model: 'm', voice: 'v', voices: '' }, localServerProfiles: [desk], activeLocalProfile: 'desk' };
};

test('locked with a passphrase: a server moved by sync is taken, and its key is never given out, then goes', async () => {
  const sync = sharedSync();
  const a = await computer(deskAt('http://192.168.1.20:8880/v1'));
  const b = await computer(deskAt('http://192.168.1.20:8880/v1'), { keys: { [DESK]: 'key-b', openai: 'sk-b' }, mode: 'passphrase' });
  await on(a, sync, { servers: true });
  await on(b, sync, { servers: true });
  await b.vault().lock();
  await a.change((s) => { s.localServer.baseUrl = 'http://192.168.1.20:8880/other/v1'; });
  await step(a, sync);
  const result = await step(b, sync);
  assert.ok(result.taken.includes('servers'));
  assert.equal(b.settings().localServer.baseUrl, 'http://192.168.1.20:8880/other/v1');
  assert.deepEqual(b.local.data.get(STORE_KEY).drop, [DESK]);
  assert.equal(await b.vault().use(DESK), '');
  await assert.rejects(b.vault().use('openai'), SecretsLockedError);
  await b.vault().unlock(PASS);
  assert.equal(await b.vault().get(DESK), '');
  assert.equal(await b.vault().get('openai'), 'sk-b');
});

test('until the browser closes: a moved server loses its key, and no key is written to disk', async () => {
  const sync = sharedSync();
  const a = await computer(deskAt('http://192.168.1.20:8880/v1'));
  const b = await computer(deskAt('http://192.168.1.20:8880/v1'), { keys: { [DESK]: 'key-b-session', openai: 'sk-b-session' }, mode: 'session' });
  await on(a, sync, { servers: true });
  await on(b, sync, { servers: true });
  await a.change((s) => { s.localServer.baseUrl = 'http://elsewhere.example:8880/v1'; });
  await step(a, sync);
  await step(b, sync);
  assert.equal(await b.vault().get(DESK), '');
  assert.equal(await b.vault().get('openai'), 'sk-b-session');
  assert.doesNotMatch(JSON.stringify([...b.local.data]), /key-b-session|sk-b-session/);
});

test('keys that can\'t be read: servers wait, preferences are still taken, and servers follow once readable', async () => {
  const sync = sharedSync();
  const a = await computer(deskAt('http://192.168.1.20:8880/v1'));
  const b = await computer(deskAt('http://192.168.1.20:8880/v1'), { keys: { [DESK]: 'key-b' } });
  await on(a, sync, { servers: true });
  await on(b, sync, { servers: true });
  await a.change((s) => { s.localServer.baseUrl = 'http://moved.example:8880/v1'; s.rate = 1.8; });
  await step(a, sync);
  const record = b.local.data.get(STORE_KEY);
  b.local.data.set(STORE_KEY, { ...record, box: { ...record.box, ct: record.box.ct.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) } });
  const held = await step(b, sync);
  assert.deepEqual(held.taken, ['rate']);
  assert.equal(b.settings().rate, 1.8);
  assert.equal(b.settings().localServer.baseUrl, 'http://192.168.1.20:8880/v1', 'the server stays where its key is');
  assert.equal((await status(b)).held, 'unreadable');
  assert.equal(sync.peek(SYNC_ITEM).servers.profiles[0].baseUrl, 'http://moved.example:8880/v1', "b doesn't send its old list back");
  b.local.data.set(STORE_KEY, record); // readable again
  assert.ok((await step(b, sync)).taken.includes('servers'));
  assert.equal(b.settings().localServer.baseUrl, 'http://moved.example:8880/v1');
  assert.equal(await b.vault().get(DESK), '');
  assert.equal((await status(b)).held, null);
});

test('the server in use moving to a host without access is reported', async () => {
  const sync = sharedSync();
  const a = await computer(deskAt('http://192.168.1.20:8880/v1'));
  const b = await computer(deskAt('http://192.168.1.20:8880/v1'));
  await on(a, sync, { servers: true });
  await on(b, sync, { servers: true });
  await a.change((s) => { s.localServer.baseUrl = 'http://new-host.example:8880/v1'; });
  await step(a, sync);
  let granted = false;
  await step(b, sync, { hasAccess: async () => granted });
  assert.deepEqual((await status(b)).needsAccess, { engine: 'localServer', origins: ['http://new-host.example/*'] });
  granted = true;
  await step(b, sync, { hasAccess: async () => granted });
  assert.equal((await status(b)).needsAccess, null);
});

// --- Timing ----------------------------------------------------------------------------------------

test('the reconciler waits for quiet, runs one at a time, and runs once more if called meanwhile', async () => {
  let runs = 0;
  let release;
  const run = () => { runs++; return new Promise((resolve) => { release = resolve; }); };
  const soon = reconciler(run, { delay: 5 });
  soon();
  soon();
  soon();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs, 1, 'three calls, one run');
  soon();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs, 1, 'not while one runs');
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs, 2, 'once more after');
  release();
});

// --- After a failure ---------------------------------------------------------------------------------

const failingSync = (sync, message = 'Chrome sync is unavailable') => ({ ...sync, set: async () => { throw new Error(message); } });

test('a reconcile that fails is tried again, later each time, and the change made here still reaches the synced copy', async () => {
  const pc = await computer();
  const sync = sharedSync();
  await on(pc, sync);
  assert.equal(retryAfter(pc.local.data.get(SYNC_STATE_KEY)), null, 'in step: nothing to try again');
  await pc.change((s) => { s.rate = 1.7; });
  const minutes = [];
  for (let i = 0; i < 4; i++) {
    assert.equal((await step(pc, failingSync(sync))).error, 'unavailable');
    minutes.push(retryAfter(pc.local.data.get(SYNC_STATE_KEY)));
  }
  assert.deepEqual(minutes, [1, 2, 5, 15]);
  assert.equal((await status(pc)).error, 'unavailable');
  // The retry, with nothing changed meanwhile.
  assert.equal((await step(pc, sync)).sent, true);
  assert.equal(sync.peek(SYNC_ITEM).prefs.rate, 1.7);
  assert.equal(retryAfter(pc.local.data.get(SYNC_STATE_KEY)), null);
  assert.equal((await status(pc)).error, null);

  // A copy from a newer Narro waits for an update here, not for a retry.
  const newer = sharedSync({ [SYNC_ITEM]: { v: SYNC_VERSION + 1, rev: 1, prefs: {} } });
  await step(pc, newer);
  assert.equal(retryAfter(pc.local.data.get(SYNC_STATE_KEY)), null);
  // Sync off: nothing either.
  await disableSync({ local: pc.local, sync });
  assert.equal(retryAfter(pc.local.data.get(SYNC_STATE_KEY)), null);
});

test('turning sync on when Chrome refuses the write is tried again too', async () => {
  const pc = await computer({ rate: 1.4 });
  const sync = sharedSync();
  current = pc;
  const result = await enableSync({ local: pc.local, sync: failingSync(sync, 'MAX_WRITE_OPERATIONS_PER_MINUTE quota exceeded'), now: T0 });
  assert.equal(result.error, 'quota');
  assert.equal(retryAfter(pc.local.data.get(SYNC_STATE_KEY)), 1);
  await step(pc, sync);
  assert.equal(sync.peek(SYNC_ITEM).prefs.rate, 1.4);
  assert.equal(retryAfter(pc.local.data.get(SYNC_STATE_KEY)), null);
});

test('synced values that can\'t be saved here: reported, nothing sent, and taken by the retry', async () => {
  const sync = sharedSync();
  const a = await computer({ rate: 1 });
  const b = await computer({ rate: 1 });
  await on(a, sync);
  await on(b, sync);
  await a.change((s) => { s.rate = 1.9; });
  await step(a, sync);
  const before = structuredClone(sync.peek(SYNC_ITEM));
  // b's storage refuses the settings write once.
  const set = b.local.set.bind(b.local);
  b.local.set = async (items) => {
    if ('settings' in items) {
      b.local.set = set;
      throw new Error('QUOTA_BYTES quota exceeded');
    }
    return set(items);
  };
  const result = await step(b, sync);
  assert.deepEqual([result.error, result.sent, result.taken], ['settings', false, []]);
  assert.equal(b.settings().rate, 1);
  assert.deepEqual(sync.peek(SYNC_ITEM), before, 'nothing sent over the synced copy');
  assert.equal(retryAfter(b.local.data.get(SYNC_STATE_KEY)), 1);
  await step(b, sync);
  assert.equal(b.settings().rate, 1.9, 'taken by the retry, not sent back as this computer\'s');
  assert.equal(sync.peek(SYNC_ITEM).prefs.rate, 1.9);
  assert.equal((await status(b)).error, null);
});

test('servers edited on a page while a reconcile takes the synced list, then the write fails: the retry settles like a write that worked', async () => {
  const sync = sharedSync();
  const one = { id: 'one', name: 'One', baseUrl: 'http://10.0.0.1/v1', model: 'm', voice: 'v', voices: '' };
  const servers = (profiles) => ({ localServer: { baseUrl: profiles[0].baseUrl, model: 'm', voice: 'v', voices: '' }, localServerProfiles: profiles, activeLocalProfile: profiles[0].id });
  const a = await computer(servers([structuredClone(one)]));
  const b = await computer(servers([structuredClone(one)]), { keys: { [profileSecretId('one')]: 'key-b-one' } });
  await on(a, sync, { servers: true });
  await on(b, sync, { servers: true });
  // a adds a server.
  await a.change((s) => { s.localServerProfiles.push({ id: 'two', name: 'Two', baseUrl: 'http://10.0.0.2/v1', model: 'm', voice: 'v', voices: '' }); });
  await step(a, sync);

  // b changed a preference of its own, so its reconcile writes. Its page renames its server just
  // after the reconcile has read the settings, so the synced list isn't taken; and Chrome refuses
  // the write.
  await b.change((s) => { s.autoScroll = false; });
  current = b;
  const base = await getSettings();
  const edited = structuredClone(base);
  edited.localServerProfiles[0].name = 'Renamed on b';
  edited.localServer = { ...edited.localServer };
  const get = b.local.get.bind(b.local);
  let armed = true;
  b.local.get = async (keys) => {
    const result = await get(keys);
    if (armed && [].concat(keys).includes('settings')) {
      armed = false;
      await saveSettingsChanges(base, edited);
    }
    return result;
  };
  const failed = await step(b, failingSync(sync));
  b.local.get = get;
  assert.equal(failed.error, 'unavailable');
  assert.ok(!failed.taken.includes('servers'), 'the list edited meanwhile isn\'t taken');
  assert.equal(b.settings().localServerProfiles[0].name, 'Renamed on b');

  // The retry, and the same steps had the write worked: one list everywhere, b's edit (the latest)
  // kept, and no key moved.
  await step(b, sync);
  await step(a, sync);
  await step(b, sync);
  const listOf = (pc) => pc.settings().localServerProfiles.map((p) => `${p.id}:${p.name}`).sort();
  assert.deepEqual(listOf(a), listOf(b));
  assert.deepEqual(listOf(b), ['one:Renamed on b']);
  assert.equal(a.settings().autoScroll, false, "b's preference reached a");
  assert.equal(await b.vault().get(profileSecretId('one')), 'key-b-one');
  assert.equal(retryAfter(b.local.data.get(SYNC_STATE_KEY)), null);
});

test('what a saved server costs is never synced, and a synced server can never be made free', async () => {
  const sync = sharedSync();
  const home = { id: 'gpu', name: 'GPU', baseUrl: 'http://10.0.0.5:8000/v1', model: 'kokoro', voice: 'af_sky', voices: '' };
  const a = await computer({
    localServer: { baseUrl: home.baseUrl, model: 'kokoro', voice: 'af_sky', voices: '' },
    localServerProfiles: [{ ...home, cost: 'free', costAt: 'http://10.0.0.5:8000/v1' }],
    activeLocalProfile: 'gpu',
  });
  await on(a, sync, { servers: true });
  assert.doesNotMatch(JSON.stringify(sync.peek(SYNC_ITEM)), /"cost"|costAt/);
  // Another Narro (or a hand-edited item) saying it's free, for its own address, says nothing.
  const item = sync.peek(SYNC_ITEM);
  item.servers.profiles[0] = { ...item.servers.profiles[0], cost: 'free', costAt: 'http://10.0.0.5:8000/v1' };
  await sync.set({ [SYNC_ITEM]: item });
  const b = await computer({
    localServer: { baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
    localServerProfiles: [{ id: 'desk', name: 'Desk', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' }],
    activeLocalProfile: 'desk',
  });
  await on(b, sync, { servers: true, prefer: 'synced' });
  const gpu = b.settings().localServerProfiles.find((p) => p.id === 'gpu');
  assert.deepEqual([gpu.cost, gpu.costAt], [undefined, undefined]);
  // a's own mark stays with a, while its server stays where it was said; a move synced from elsewhere takes it.
  assert.equal(a.settings().localServerProfiles[0].cost, 'free');
  // b moves the server in use, as its settings page does (the saved server and settings.localServer).
  await b.change((s) => {
    s.localServerProfiles.find((p) => p.id === 'gpu').baseUrl = 'http://10.0.0.6:8000/v1';
    s.localServer.baseUrl = 'http://10.0.0.6:8000/v1';
  });
  await step(b, sync);
  await step(a, sync);
  const moved = a.settings().localServerProfiles.find((p) => p.id === 'gpu');
  assert.deepEqual([moved.baseUrl, moved.cost, moved.costAt], ['http://10.0.0.6:8000/v1', undefined, undefined]);
});
