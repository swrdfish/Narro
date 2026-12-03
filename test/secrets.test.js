import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSecretStore, inProcessLocks, withEngineKey, secretIdFor, legacySecretsIn, withoutSecrets, hasSecretFields, isSecretId,
  profileSecretId, secrets, STORE_KEY, SESSION_KEY, POLICY_KEY, DEADLINE_KEY, KDF_DEFAULT_ITERATIONS, SecretsLockedError, WrongPassphraseError,
  SecretsUnreadableError,
} from '../src/secrets.js';
import { storageArea, memoryDeviceKeys, fakeClock } from './fake-chrome.js';

// Small work factors keep the tests quick; the real ones are checked separately.
const KDF = { defaultIterations: 2000, minIterations: 1000 };

function setup({ local = storageArea('local'), session = storageArea('session'), deviceKeys = memoryDeviceKeys(), locks = inProcessLocks(), ...rest } = {}) {
  const onChanged = {
    addListener: (l) => { local.onChanged.addListener(l); session.onChanged.addListener(l); },
    removeListener: (l) => { local.onChanged.removeListener(l); session.onChanged.removeListener(l); },
  };
  const store = createSecretStore({ local, session, deviceKeys, locks, onChanged, kdf: KDF, ...rest });
  return { local, session, deviceKeys, locks, store, another: () => createSecretStore({ local, session, deviceKeys, locks, onChanged, kdf: KDF, ...rest }) };
}

const record = (local) => local.data.get(STORE_KEY);
const PASS = 'correct horse battery';

// --- Remember (the default) -----------------------------------------------------------------------

test('remember: keys are kept encrypted in local storage, readable by every Narro page', async () => {
  const { local, session, store, another } = setup();
  await store.set('openai', 'sk-secret-openai');
  await store.set(profileSecretId('p1'), 'local-key');
  assert.equal(await store.get('openai'), 'sk-secret-openai');
  assert.equal(await store.get('gemini'), '', 'a key never set is empty');

  const saved = JSON.stringify(record(local));
  assert.equal(record(local).mode, 'remember');
  assert.doesNotMatch(saved, /sk-secret-openai|local-key/, 'no key in the clear');
  assert.doesNotMatch(atob(record(local).box.ct), /sk-secret-openai/, 'the box is ciphertext');
  assert.equal(session.data.size, 0, 'nothing in the session');

  assert.equal(await another().get(profileSecretId('p1')), 'local-key', 'another page reads the same keys');
  assert.deepEqual((await store.state()).ids, ['openai', 'profile:p1']);
  const ivs = new Set([record(local).box.iv]);
  await store.set('gemini', 'g');
  ivs.add(record(local).box.iv);
  assert.equal(ivs.size, 2, 'a fresh IV for every write');
});

test('an empty value deletes a key; copy gives a saved server the key of another', async () => {
  const { store } = setup();
  await store.set('elevenlabs', 'xi-1');
  await store.set('elevenlabs', '');
  assert.equal(await store.get('elevenlabs'), '');
  await store.set(profileSecretId('a'), 'k-a');
  await store.copy(profileSecretId('a'), profileSecretId('b'));
  assert.equal(await store.get(profileSecretId('b')), 'k-a');
  await store.copy(profileSecretId('none'), profileSecretId('b'));
  assert.equal(await store.get(profileSecretId('b')), '', 'copying from a server without a key clears the copy');
  await store.delete(profileSecretId('a'));
  assert.deepEqual(await store.getMany([profileSecretId('a'), 'elevenlabs']), { 'profile:a': '', elevenlabs: '' });
});

test('only known key names are accepted', async () => {
  const { store } = setup();
  for (const id of ['__proto__', 'constructor', 'profile:', 'profile:../x', 'system', 42]) {
    assert.equal(isSecretId(id), false, String(id));
    await assert.rejects(store.set(id, 'x'), TypeError);
  }
  await assert.rejects(store.set('openai', 7), TypeError);
  await assert.rejects(store.set('openai', 'x'.repeat(9000)), RangeError);
});

test('a lost device key makes remembered keys unreadable, never wrong; reset starts again', async () => {
  const { store, deviceKeys } = setup();
  await store.set('openai', 'sk-1');
  deviceKeys.lose();
  await assert.rejects(store.get('openai'), SecretsUnreadableError);
  await assert.rejects(store.set('gemini', 'g'), SecretsUnreadableError, "a new key doesn't silently replace the unreadable ones");
  assert.equal((await store.state()).unreadable, true);
  await store.reset();
  await store.set('gemini', 'g');
  assert.equal(await store.get('gemini'), 'g');
});

test('keys saved by a newer Narro are never overwritten', async () => {
  const { store, local } = setup();
  local.data.set(STORE_KEY, { v: 2, mode: 'remember', box: { future: true } });
  await assert.rejects(store.get('openai'), SecretsUnreadableError);
  await assert.rejects(store.set('openai', 'x'), SecretsUnreadableError);
  assert.equal(record(local).v, 2);
});

// --- Session: forgotten when Chrome closes --------------------------------------------------------

test('session: keys move to session storage, and are forgotten when Chrome closes', async () => {
  const { store, local, session } = setup();
  await store.set('openai', 'sk-1');
  await store.setMode('session');
  assert.deepEqual(record(local), { v: 1, mode: 'session' }, 'nothing about the keys stays in local storage');
  assert.equal(await store.get('openai'), 'sk-1');
  await store.set('gemini', 'g-1');
  assert.doesNotMatch(JSON.stringify([...local.data]), /sk-1|g-1/);

  session.clear(); // Chrome closed
  assert.equal(await store.get('openai'), '');
  assert.equal((await store.state()).mode, 'session', 'the choice itself is remembered');

  await store.set('openai', 'sk-2');
  await store.setMode('remember');
  assert.equal(session.data.has(SESSION_KEY), false, 'the session copy is cleared');
  session.clear();
  assert.equal(await store.get('openai'), 'sk-2', 'remembered again');
});

// --- Passphrase ---------------------------------------------------------------------------------

test('passphrase: encrypted with a key derived from it, locked and unlocked', async () => {
  const { store, local, session } = setup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  const saved = record(local);
  assert.equal(saved.mode, 'passphrase');
  assert.deepEqual({ ...saved.kdf, salt: undefined }, { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF.defaultIterations, salt: undefined });
  assert.equal(atob(saved.kdf.salt).length, 16, 'a 16-byte salt');
  assert.doesNotMatch(JSON.stringify(saved), /sk-1/);
  assert.equal(await store.get('openai'), 'sk-1', 'unlocked right after');

  await store.lock();
  assert.equal(session.data.has(SESSION_KEY), false);
  await assert.rejects(store.get('openai'), SecretsLockedError);
  await assert.rejects(store.set('openai', 'x'), SecretsLockedError, "can't change keys while locked");
  assert.deepEqual(await store.state(), {
    mode: 'passphrase', locked: true, unreadable: false, ids: ['openai'], hasKeys: true, iterations: KDF.defaultIterations, pending: false, idleLockMinutes: 0, lockAt: null,
  }, 'which keys are saved is known while locked; the keys themselves are not');

  await assert.rejects(store.unlock('not the passphrase'), WrongPassphraseError);
  await assert.rejects(store.get('openai'), SecretsLockedError, 'still locked');
  await store.unlock(PASS);
  assert.equal(await store.get('openai'), 'sk-1');

  session.clear(); // Chrome closed
  await assert.rejects(store.get('openai'), SecretsLockedError, 'locked again after a restart');
});

test('passphrase: the keys open although Chrome gives the saved record back with its fields reordered', async () => {
  // The work factor is part of what's checked on opening; Chrome sorts the keys of stored objects,
  // so it must be checked the same way whatever order its fields come back in.
  const { store, local, another } = setup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  assert.deepEqual(Object.keys(record(local).kdf), ['hash', 'iterations', 'name', 'salt'], 'kept as Chrome keeps it');
  assert.equal(await another().get('openai'), 'sk-1', 'right after it is set');
  await store.set('gemini', 'g-1');
  await store.lock();
  await store.unlock(PASS);
  assert.deepEqual(await another().getMany(['openai', 'gemini']), { openai: 'sk-1', gemini: 'g-1' }, 'after an edit and an unlock');
});

test('the real work factor is OWASP\'s 600,000 PBKDF2-SHA-256 iterations, and weaker ones are refused', async () => {
  assert.equal(KDF_DEFAULT_ITERATIONS, 600_000);
  const { store } = setup({ kdf: {} });
  await assert.rejects(store.setMode('passphrase', { passphrase: PASS, iterations: 100_000 }), RangeError);
  await assert.rejects(store.setMode('passphrase', { passphrase: 'short' }), RangeError);
  const custom = setup();
  await custom.store.setMode('passphrase', { passphrase: PASS, iterations: 5000 });
  assert.equal(record(custom.local).kdf.iterations, 5000, 'a higher work factor can be chosen');
});

test('unlocking keys stored with a lower work factor re-encrypts them with the current one', async () => {
  const older = setup({ kdf: { defaultIterations: 1000, minIterations: 1000 } });
  await older.store.setMode('passphrase', { passphrase: PASS });
  await older.store.set('gemini', 'g-1');
  await older.store.lock();
  const oldSalt = record(older.local).kdf.salt;

  const newer = createSecretStore({ local: older.local, session: older.session, deviceKeys: older.deviceKeys, locks: older.locks, kdf: KDF });
  await newer.unlock(PASS);
  assert.equal(record(older.local).kdf.iterations, KDF.defaultIterations);
  assert.notEqual(record(older.local).kdf.salt, oldSalt);
  assert.equal(await newer.get('gemini'), 'g-1');
  await newer.lock();
  await newer.unlock(PASS);
  assert.equal(await newer.get('gemini'), 'g-1');
});

test('a tampered box or work factor is refused, never read', async () => {
  const { store, local } = setup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  const original = structuredClone(record(local));

  const ct = atob(original.box.ct);
  local.data.set(STORE_KEY, { ...original, box: { ...original.box, ct: btoa(String.fromCharCode(ct.charCodeAt(0) ^ 1) + ct.slice(1)) } });
  await assert.rejects(store.unlock(PASS), WrongPassphraseError);

  local.data.set(STORE_KEY, { ...original, kdf: { ...original.kdf, iterations: 1 } });
  await assert.rejects(store.unlock(PASS), SecretsUnreadableError, 'a work factor below the floor is damage');

  local.data.set(STORE_KEY, original);
  await store.unlock(PASS);
  assert.equal(await store.get('openai'), 'sk-1');
});

test('changing the passphrase keeps the keys; the old one stops working', async () => {
  const { store } = setup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set('openrouter', 'sk-or-1');
  await store.lock();
  await assert.rejects(store.changePassphrase('wrong passphrase', 'a new passphrase'), WrongPassphraseError);
  await store.changePassphrase(PASS, 'a new passphrase', { iterations: 3000 });
  assert.equal(await store.get('openrouter'), 'sk-or-1', 'unlocked with the new one');
  await store.lock();
  await assert.rejects(store.unlock(PASS), WrongPassphraseError);
  await store.unlock('a new passphrase');
  assert.equal((await store.state()).iterations, 3000);
});

test('leaving passphrase mode needs the keys unlocked, then moves them', async () => {
  const { store, session } = setup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  await assert.rejects(store.setMode('remember'), SecretsLockedError);
  await store.unlock(PASS);
  await store.setMode('remember');
  session.clear();
  assert.equal(await store.get('openai'), 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.setMode('session');
  assert.equal(await store.get('openai'), 'sk-1');
});

// --- Aborts and concurrency ---------------------------------------------------------------------

test('an aborted unlock leaves the keys locked', async () => {
  const { store, local, session, deviceKeys, locks } = setup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set('openai', 'sk-1');
  await store.lock();

  const before = new AbortController();
  before.abort();
  await assert.rejects(store.unlock(PASS, { signal: before.signal }), { name: 'AbortError' });

  // Aborted while the passphrase is being stretched.
  const during = new AbortController();
  const subtle = new Proxy(crypto.subtle, {
    get(target, name) {
      const value = target[name].bind(target);
      return name === 'deriveBits' ? (...args) => { during.abort(); return value(...args); } : value;
    },
  });
  const slow = createSecretStore({ local, session, deviceKeys, locks, subtle, kdf: KDF });
  await assert.rejects(slow.unlock(PASS, { signal: during.signal }), { name: 'AbortError' });
  await assert.rejects(store.get('openai'), SecretsLockedError);
});

test('lock pressed during an unlock wins', async () => {
  const { store } = setup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  const unlocking = store.unlock(PASS);
  const locking = store.lock();
  await Promise.all([unlocking, locking]);
  assert.equal((await store.state()).locked, true);
});

test('changes made at the same moment, from several pages, are all kept', async () => {
  const { store, another } = setup();
  const pages = [store, another(), another()];
  const ids = Array.from({ length: 24 }, (_, i) => profileSecretId(`s${i}`));
  await Promise.all(ids.map((id, i) => pages[i % pages.length].set(id, `key-${i}`)));
  assert.deepEqual(await store.getMany(ids), Object.fromEntries(ids.map((id, i) => [id, `key-${i}`])));
});

test('onChange tells pages that keys changed, without the keys', async () => {
  const { store } = setup();
  const calls = [];
  const stop = store.onChange((...args) => calls.push(args));
  await store.set('openai', 'sk-1');
  stop();
  await store.set('openai', 'sk-2');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], []);
});

// --- Existing installs: keys left in the settings by Narro 1.5 and earlier --------------------------

const legacySettings = () => ({
  engine: 'openai',
  rate: 1.3,
  openai: { apiKey: 'sk-old', model: 'gpt-realtime-2.1-mini', voice: 'marin' },
  elevenlabs: { apiKey: '', model: 'eleven_flash_v2_5', voiceId: 'v' },
  gemini: { apiKey: 'g-old', model: 'gemini-3.8-flash-tts', voice: 'Leda' },
  localServer: { baseUrl: 'http://localhost:8880/v1', apiKey: 'in-use', model: 'kokoro', voice: 'af_sky', voices: '' },
  localServerProfiles: [
    { id: 'p1', name: 'One', baseUrl: 'http://localhost:8880/v1', apiKey: 'stale-copy', model: 'kokoro', voice: 'af_sky', voices: '' },
    { id: 'p2', name: 'Two', baseUrl: 'http://10.0.0.2:8880/v1', apiKey: 'k-2', model: 'kokoro', voice: 'af_sky', voices: '' },
  ],
  activeLocalProfile: 'p1',
});

test('the keys an older Narro saved in the settings move to the store, in one write with the settings', async () => {
  const { store, local } = setup();
  local.data.set('settings', legacySettings());
  assert.equal(await store.get('openai'), 'sk-old');
  assert.deepEqual(local.writes, [['secretStore', 'settings']], 'one write: the keys never exist in neither place, or stay in both');
  assert.equal(await store.get('gemini'), 'g-old');
  assert.equal(await store.get(profileSecretId('p1')), 'in-use', 'the server in use wins over its saved copy');
  assert.equal(await store.get(profileSecretId('p2')), 'k-2');
  assert.equal(await store.get('elevenlabs'), '');

  const settings = local.data.get('settings');
  assert.equal(hasSecretFields(settings), false, 'no apiKey field left anywhere');
  assert.doesNotMatch(JSON.stringify([...local.data]), /sk-old|g-old|in-use|k-2/);
  assert.equal(settings.rate, 1.3, 'everything else is kept');
  assert.equal(settings.localServerProfiles[1].name, 'Two');
  assert.equal(await store.migrate(), false, 'a second run has nothing to do');
});

test('a key for the server in use before saved servers existed goes to the "default" server', () => {
  const settings = { localServer: { apiKey: 'k' }, localServerProfiles: [], activeLocalProfile: '' };
  assert.deepEqual(legacySecretsIn(settings), { 'profile:default': 'k' });
  assert.equal(secretIdFor(settings, 'localServer'), 'profile:default');
  assert.equal(secretIdFor({ ...settings, localServerProfiles: [{ id: 'x' }], activeLocalProfile: 'gone' }, 'localServer'), 'profile:x');
  assert.equal(secretIdFor({ engine: 'kokoro' }), null);
});

test('keys found while passphrase-protected keys are locked wait, encrypted, for the next unlock', async () => {
  const { store, local } = setup();
  await store.set('openai', 'sk-new');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  local.data.set('settings', { ...legacySettings(), openai: { apiKey: 'sk-from-old-narro' } });
  assert.equal(await store.migrate(), true);
  assert.equal(hasSecretFields(local.data.get('settings')), false);
  assert.ok(record(local).pending, 'kept aside');
  assert.doesNotMatch(JSON.stringify(record(local)), /sk-from-old-narro/);
  assert.equal((await store.state()).pending, true);
  await store.unlock(PASS);
  assert.equal(await store.get('openai'), 'sk-from-old-narro', 'the newer key, from the settings, wins');
  assert.equal(await store.get('gemini'), 'g-old');
  assert.equal(record(local).pending, undefined, 'folded in');
});

test('keys found in session mode join the session keys', async () => {
  const { store, local, session, another } = setup();
  await store.setMode('session');
  local.data.set('settings', legacySettings());
  assert.equal(await another().get('gemini'), 'g-old', 'each page moves old keys before its first use');
  assert.doesNotMatch(JSON.stringify([...local.data]), /g-old/);
  session.clear();
  assert.equal(await store.get('gemini'), '');
});

test('saving settings never stores keys, and keys not yet moved are never lost', async () => {
  const { store, local } = setup();
  local.data.set('settings', legacySettings());
  await store.writeSettings({ ...legacySettings(), rate: 2, openai: { apiKey: 'typed-into-a-settings-object', model: 'm' } });
  assert.equal(local.data.get('settings').rate, 2);
  assert.equal(hasSecretFields(local.data.get('settings')), false);
  assert.equal(await store.get('openai'), 'sk-old', 'keys change only through set(): a key inside saved settings is ignored');

  let seen;
  await store.writeSettings((stored) => {
    seen = stored;
    return { ...stored, rate: 0.8 };
  });
  assert.equal(hasSecretFields(seen), false, 'the stored settings are handed over without keys');
  assert.equal(local.data.get('settings').rate, 0.8);
});

test('if the keys cannot be moved (the key database fails), a settings save still keeps them where they were', async () => {
  const deviceKeys = { get: async () => null, getOrCreate: async () => { throw new Error('IndexedDB unavailable'); } };
  const { store, local } = setup({ deviceKeys });
  local.data.set('settings', legacySettings());
  const error = console.error;
  console.error = () => {};
  try {
    await store.writeSettings((stored) => ({ ...stored, rate: 2.5 }));
  } finally {
    console.error = error;
  }
  const settings = local.data.get('settings');
  assert.equal(settings.rate, 2.5, 'the change is saved');
  assert.deepEqual(legacySecretsIn(settings), legacySecretsIn(legacySettings()), 'and every key is still there');
});

test('withoutSecrets copies; it never changes what it is given', () => {
  const settings = legacySettings();
  const clean = withoutSecrets(settings);
  assert.equal(settings.openai.apiKey, 'sk-old');
  assert.equal(hasSecretFields(clean), false);
  assert.equal(clean.localServerProfiles.length, 2);
});

test('a transient device key failure cannot replace the previous encrypted record during migration', async () => {
  const { store, local, deviceKeys } = setup();
  await store.set('elevenlabs', 'fixture:already-remembered');
  const previous = structuredClone(record(local));
  local.data.set('settings', legacySettings());
  const get = deviceKeys.get;
  deviceKeys.get = async () => null;
  await assert.rejects(store.migrate(), { code: 'unreadable' });
  assert.deepEqual(record(local), previous);
  assert.ok(hasSecretFields(local.data.get('settings')));
  deviceKeys.get = get;
  await store.migrate();
  assert.equal(await store.get('elevenlabs'), 'fixture:already-remembered');
  assert.equal(await store.get('openai'), 'sk-old');
});

test('reset clears unmigrated legacy keys along with the vault, preserving other settings', async () => {
  const { store, local, another } = setup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  local.data.set('settings', { ...legacySettings(), rate: 1.5 });
  await store.reset();
  assert.equal(local.data.get('settings').rate, 1.5);
  assert.equal(hasSecretFields(local.data.get('settings')), false);
  assert.equal(await another().get('openai'), '');
});

// --- Synthesis gets one key; content scripts get none ---------------------------------------------

test('synthesis gets the key of the engine in use, and no other', async () => {
  const { store } = setup();
  await store.set('openai', 'sk-1');
  await store.set('gemini', 'g-1');
  await store.set(profileSecretId('p2'), 'local-2');
  const settings = { engine: 'gemini', openai: { model: 'm' }, gemini: { model: 'g', voice: 'Leda' }, localServer: { baseUrl: 'x' }, localServerProfiles: [{ id: 'p1' }, { id: 'p2' }], activeLocalProfile: 'p2' };
  const gemini = await withEngineKey(settings, store);
  assert.equal(gemini.gemini.apiKey, 'g-1');
  assert.equal(gemini.openai.apiKey, undefined);
  assert.equal(settings.gemini.apiKey, undefined, 'the settings given are left alone');
  assert.equal((await withEngineKey({ ...settings, engine: 'localServer' }, store)).localServer.apiKey, 'local-2');
  const kokoro = { ...settings, engine: 'kokoro' };
  assert.equal(await withEngineKey(kokoro, store), kokoro, 'in-browser voices need no key');

  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  await assert.rejects(withEngineKey(settings, store), SecretsLockedError);
});

test("outside Narro's own pages (a content script) the key store refuses to open", async () => {
  assert.equal(globalThis.location, undefined);
  await assert.rejects(secrets.get('openai'), /only be used from its own pages/);
});

// --- The idle lock ---------------------------------------------------------------------------------

const MINUTE = 60_000;
// The store's own clean-up runs a moment after a read finds the time run out.
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

function idleSetup() {
  const clock = fakeClock();
  const page = setup({ now: clock.now, wake: clock.wake });
  return { ...page, clock };
}

test('by default an unlock lasts until the browser closes: no deadline, no alarm', async () => {
  const { store, session, clock } = idleSetup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  assert.equal((await store.state()).idleLockMinutes, 0);
  assert.deepEqual({ ...session.data.get(DEADLINE_KEY), recordId: undefined }, { v: 1, recordId: undefined, at: null });
  assert.equal(clock.alarm.at, null);
  clock.advance(24 * 60 * MINUTE);
  assert.equal(await store.use('openai'), 'sk-1', 'still unlocked a day later');
  session.clear(); // Chrome closed
  await assert.rejects(store.use('openai'), SecretsLockedError);
});

test('an idle lock runs from the last use, and locks on time even if nothing wakes Narro', async () => {
  const { store, session, clock } = idleSetup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.setIdleLock(5);
  const start = clock.now();
  assert.equal((await store.state()).lockAt, start + 5 * MINUTE, 'starts from the change');
  assert.equal(clock.alarm.at, start + 5 * MINUTE, 'and sets the alarm');

  clock.advance(4 * MINUTE);
  assert.equal(await store.use('openai'), 'sk-1');
  assert.equal((await store.state()).lockAt, start + 9 * MINUTE, 'using a key starts it again');
  assert.equal(clock.alarm.at, start + 9 * MINUTE);

  clock.advance(4 * MINUTE + 59_000);
  for (let i = 0; i < 5; i++) await store.state();
  await store.get('openai');
  await store.getMany(['openai', 'gemini']);
  assert.equal((await store.state()).lockAt, start + 9 * MINUTE, 'looking at the state or the keys is not use');

  clock.advance(1000);
  await assert.rejects(store.use('openai'), SecretsLockedError, 'locked from the deadline on, before any alarm');
  await assert.rejects(store.get('openai'), SecretsLockedError);
  assert.equal((await store.state()).locked, true);
  await settled();
  assert.equal(session.data.has(SESSION_KEY), false, 'the unlocked key is then removed');
  assert.equal(session.data.has(DEADLINE_KEY), false);
  assert.equal(clock.alarm.at, null);
});

test('changing a key counts as use; a use moments after another writes nothing new', async () => {
  const { store, session, clock } = idleSetup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.setIdleLock(15);
  clock.advance(MINUTE);
  await store.set('gemini', 'g-1');
  assert.equal((await store.state()).lockAt, clock.now() + 15 * MINUTE);
  const writes = session.writes.length;
  clock.advance(2000);
  await store.use('gemini');
  await store.use('gemini');
  assert.equal(session.writes.length, writes, 'within ten seconds of the last start, nothing is written');
});

test('the alarm locks only once the time has run out; early, it waits again', async () => {
  const { store, session, clock } = idleSetup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.setIdleLock(1);
  const due = clock.now() + MINUTE;
  clock.advance(30_000);
  assert.equal(await store.expire(), false);
  assert.equal(clock.alarm.at, due, 'set again for when it is due');
  assert.equal((await store.state()).locked, false);
  clock.advance(30_000);
  assert.equal(await store.expire(), true);
  assert.equal(session.data.has(SESSION_KEY), false);
  assert.equal((await store.state()).locked, true);
  assert.equal(await store.expire(), false, 'nothing left to lock');
});

test('a use never unlocks: after a lock, or once the time has run out, it stays locked', async () => {
  const { store, session, clock } = idleSetup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.setIdleLock(1);
  await store.lock();
  assert.equal(session.data.has(DEADLINE_KEY), false, 'locking clears the deadline');
  assert.equal(clock.alarm.at, null, 'and the alarm');
  await assert.rejects(store.use('openai'), SecretsLockedError);
  assert.equal(session.data.has(DEADLINE_KEY), false);
});

test('an unlock without a deadline of its own counts as run out', async () => {
  const { store, session } = idleSetup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  session.data.delete(DEADLINE_KEY); // as if the browser stopped between two writes
  await assert.rejects(store.get('openai'), SecretsLockedError);
  await settled();
  assert.equal(session.data.has(SESSION_KEY), false);
  await store.unlock(PASS);
  assert.equal(await store.get('openai'), 'sk-1');
});

test('the idle time is a whole number of minutes up to a day, and is kept through a reset', async () => {
  const { store, local, clock } = idleSetup();
  for (const bad of [-1, 1.5, 24 * 60 + 1, '5', null]) await assert.rejects(store.setIdleLock(bad), RangeError);
  await store.setIdleLock(24 * 60);
  await store.setIdleLock(30);
  assert.deepEqual(local.data.get(POLICY_KEY), { v: 1, idleLockMinutes: 30 });
  assert.equal(clock.alarm.at, null, 'nothing to time while not in passphrase mode');
  await store.reset();
  assert.equal((await store.state()).idleLockMinutes, 30);
  await store.setMode('passphrase', { passphrase: PASS });
  assert.equal((await store.state()).lockAt, clock.now() + 30 * MINUTE, 'applies when passphrase mode starts');
  await store.setIdleLock(0);
  assert.equal((await store.state()).lockAt, null);
  assert.equal(clock.alarm.at, null);
});

test('leaving passphrase mode or a reset clears the deadline and the alarm', async () => {
  for (const leave of [(store) => store.setMode('remember'), (store) => store.setMode('session'), (store) => store.reset()]) {
    const { store, session, clock } = idleSetup();
    await store.setMode('passphrase', { passphrase: PASS });
    await store.setIdleLock(5);
    await leave(store);
    assert.equal(session.data.has(DEADLINE_KEY), false);
    assert.equal(clock.alarm.at, null);
  }
});

test('a change of the idle time tells other pages, but a use does not', async () => {
  const { store, clock } = idleSetup();
  await store.setMode('passphrase', { passphrase: PASS });
  let calls = 0;
  const stop = store.onChange(() => calls++);
  await store.setIdleLock(5);
  assert.equal(calls, 1);
  clock.advance(MINUTE);
  await store.use('openai');
  assert.equal(calls, 1);
  stop();
});

// --- Which keys are saved, while locked ------------------------------------------------------------

test('while locked, the vault knows which keys are saved, so a local server without one still works', async () => {
  const { store, local } = setup();
  await store.set('openai', 'sk-1');
  await store.set(profileSecretId('with-key'), 'local-key');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  assert.deepEqual(record(local).ids, ['openai', 'profile:with-key'], 'names only');
  assert.doesNotMatch(JSON.stringify(record(local)), /sk-1|local-key/);
  const state = await store.state();
  assert.equal(state.hasKeys, true);
  assert.deepEqual(state.ids, ['openai', 'profile:with-key']);

  const server = (id) => ({ engine: 'localServer', localServer: { baseUrl: 'http://localhost:8880/v1' }, localServerProfiles: [{ id }], activeLocalProfile: id });
  assert.equal((await withEngineKey(server('no-key'), store)).localServer.apiKey, '', 'no key saved: it reads without one');
  await assert.rejects(withEngineKey(server('with-key'), store), SecretsLockedError, 'a saved key is locked');
  await assert.rejects(store.use('openai'), SecretsLockedError);
  assert.equal(await store.use('gemini'), '', 'a cloud key never saved: unlocking would not help');
});

test('an empty passphrase store has no keys, even while locked', async () => {
  const { store } = setup();
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  const state = await store.state();
  assert.deepEqual([state.locked, state.hasKeys, state.ids], [true, false, []]);
});

test('a record from before records listed their keys: hasKeys is still told, and the next unlock lists them once', async () => {
  const { store, local } = setup();
  await store.set('openai', 'sk-1');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  const { ids, ...older } = record(local);
  local.data.set(STORE_KEY, older);
  const state = await store.state();
  assert.deepEqual([state.ids, state.hasKeys], [null, true], 'told from the size of the encrypted box');
  const server = { engine: 'localServer', localServer: {}, localServerProfiles: [{ id: 'x' }], activeLocalProfile: 'x' };
  await assert.rejects(withEngineKey(server, store), SecretsLockedError, "can't tell, so it doesn't guess");

  const empty = setup();
  await empty.store.setMode('passphrase', { passphrase: PASS });
  await empty.store.lock();
  const { ids: none, ...emptyOlder } = record(empty.local);
  empty.local.data.set(STORE_KEY, emptyOlder);
  assert.equal((await empty.store.state()).hasKeys, false);

  await store.unlock(PASS);
  assert.deepEqual(record(local).ids, ['openai']);
  const writes = local.writes.length;
  await store.lock();
  await store.unlock(PASS);
  assert.equal(local.writes.length, writes, 'a second unlock writes nothing');
});

test('an unlock drops the keys of saved servers deleted while locked, and keeps the rest', async () => {
  const { store, local } = setup();
  local.data.set('settings', { localServerProfiles: [{ id: 'kept' }, { id: 'gone' }], activeLocalProfile: 'kept' });
  await store.set('openai', 'sk-1');
  await store.set(profileSecretId('kept'), 'k1');
  await store.set(profileSecretId('gone'), 'k2');
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  await assert.rejects(store.delete(profileSecretId('gone')), SecretsLockedError);
  local.data.set('settings', { localServerProfiles: [{ id: 'kept' }], activeLocalProfile: 'kept' }); // deleted meanwhile
  await store.unlock(PASS);
  assert.deepEqual((await store.state()).ids, ['openai', 'profile:kept']);
  assert.equal(await store.get(profileSecretId('kept')), 'k1');

  const fresh = setup();
  fresh.local.data.set('settings', { localServerProfiles: [], activeLocalProfile: '' });
  await fresh.store.set(profileSecretId('default'), 'from-1.5');
  await fresh.store.setMode('passphrase', { passphrase: PASS });
  await fresh.store.lock();
  await fresh.store.unlock(PASS);
  assert.equal(await fresh.store.get(profileSecretId('default')), 'from-1.5', 'the server in use before saved servers existed is kept');
});

test('moving keys out of old settings is done once, whichever page starts first', async () => {
  const { store, local, another } = setup();
  local.data.set('settings', legacySettings());
  const pages = [store, another(), another()];
  const moved = await Promise.all(pages.map((page) => page.migrate()));
  assert.deepEqual(moved.filter(Boolean).length, 1, 'only the first moves anything');
  const writes = local.writes.length;
  await Promise.all(pages.map((page) => page.state()));
  await store.writeSettings((stored) => stored);
  assert.equal(local.writes.length, writes + 1, 'later reads and saves move nothing again');
  assert.equal(await another().get('openai'), 'sk-old');
});
