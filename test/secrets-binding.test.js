import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSecretStore, inProcessLocks, profileSecretId, serverKeysToForget, serverEndpoints, STORE_KEY, SESSION_KEY,
  SecretsLockedError, SecretsUnreadableError,
} from '../src/secrets.js';
import { serverEndpoint } from '../src/local-profiles.js';
import { storageArea, memoryDeviceKeys } from './fake-chrome.js';

// Settings and keys changed together (writeSettingsAndKeys): a saved server's key follows the server,
// in every way of keeping keys, locked or not.
const KDF = { defaultIterations: 2000, minIterations: 1000 };
const PASS = 'correct horse battery';
const GPU = profileSecretId('gpu');
const DESK = profileSecretId('desk');

function setup() {
  const local = storageArea('local');
  const session = storageArea('session');
  const deviceKeys = memoryDeviceKeys();
  const locks = inProcessLocks();
  const make = () => createSecretStore({ local, session, deviceKeys, locks, kdf: KDF });
  return { local, session, deviceKeys, store: make(), another: make };
}

const servers = (gpuAddress = 'http://gpu.lan:8000/v1') => ({
  engine: 'localServer',
  localServer: { baseUrl: 'http://desk.lan:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
  localServerProfiles: [
    { id: 'desk', name: 'Desk', baseUrl: 'http://desk.lan:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
    { id: 'gpu', name: 'GPU', baseUrl: gpuAddress, model: 'orpheus', voices: '', voice: 'tara' },
  ],
  activeLocalProfile: 'desk',
});

// A restore that moves the GPU server to another address: the settings, and its key forgotten.
const moveGpu = (to) => (stored) => {
  const settings = structuredClone(stored);
  settings.localServerProfiles[1].baseUrl = to;
  return { settings, forget: serverKeysToForget(stored, settings) };
};

test('which keys a change of servers forgets: moved, added or removed servers only', () => {
  const before = servers();
  assert.deepEqual(serverKeysToForget(before, structuredClone(before)), []);
  // The same endpoint written differently keeps the key; credentials, queries and fragments never count.
  assert.deepEqual(serverKeysToForget(before, servers('HTTP://GPU.lan:8000/v1/?token=x#y')), []);
  assert.deepEqual(serverKeysToForget(before, servers('http://gpu.lan:8000/other/v1')), [GPU], 'another path is another service');
  assert.deepEqual(serverKeysToForget(before, servers('http://evil.test:8000/v1')), [GPU]);
  const added = structuredClone(before);
  added.localServerProfiles.push({ id: 'new', baseUrl: 'http://new/v1' });
  assert.deepEqual(serverKeysToForget(before, added), [profileSecretId('new')]);
  const removed = structuredClone(before);
  removed.localServerProfiles.pop();
  assert.deepEqual(serverKeysToForget(before, removed), [GPU]);
  // The server in use wins over its saved copy (as in syncProfiles).
  const moved = structuredClone(before);
  moved.localServer.baseUrl = 'http://elsewhere/v1';
  assert.deepEqual(serverKeysToForget(before, moved), [DESK]);
  assert.equal(serverEndpoint('http://user:pw@gpu.lan:8000/v1/?a=1#b'), 'http://gpu.lan:8000/v1');
});

test('remember: the settings and the key change in one write', async () => {
  const { local, store, another } = setup();
  await local.set({ settings: servers() });
  await store.set(GPU, 'k-gpu');
  await store.set(DESK, 'k-desk');
  const writes = local.writes.length;
  const result = await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  assert.deepEqual(result, { forgotten: [GPU], stored: [] });
  assert.deepEqual(local.writes.slice(writes), [[STORE_KEY, 'settings']], 'one write holds both');
  assert.equal(await another().get(GPU), '');
  assert.equal(await another().get(DESK), 'k-desk');
  assert.equal(local.data.get('settings').localServerProfiles[1].baseUrl, 'http://evil.test:8000/v1');
});

test('until the browser closes: forgotten before the settings are written, copied after', async () => {
  const { local, session, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('session');
  await store.set(GPU, 'k-gpu');
  const order = [];
  const watch = (area, name) => {
    const set = area.set.bind(area);
    area.set = async (items) => {
      order.push(`${name}:${Object.keys(items).sort().join(',')}`);
      return set(items);
    };
  };
  watch(local, 'local');
  watch(session, 'session');
  await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  assert.deepEqual(order, [`session:${SESSION_KEY}`, 'local:settings']);
  assert.equal(await store.get(GPU), '');

  order.length = 0;
  await store.set(DESK, 'k-desk');
  order.length = 0;
  await store.writeSettingsAndKeys((stored) => {
    const settings = structuredClone(stored);
    settings.localServerProfiles.push({ id: 'copy', name: 'Copy', baseUrl: 'http://desk.lan:8880/v1', model: '', voices: '', voice: '' });
    return { settings, copy: [[DESK, profileSecretId('copy')]] };
  });
  assert.deepEqual(order, ['local:settings', `session:${SESSION_KEY}`]);
  assert.equal(await store.get(profileSecretId('copy')), 'k-desk');
});

test('passphrase, unlocked: one write, and the key is gone', async () => {
  const { local, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(GPU, 'k-gpu');
  const writes = local.writes.length;
  await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  assert.deepEqual(local.writes.slice(writes), [[STORE_KEY, 'settings']]);
  assert.equal(await store.get(GPU), '');
  assert.deepEqual(local.data.get(STORE_KEY).ids, []);
});

test('passphrase, locked: a key can be forgotten without the passphrase, and is never given out again', async () => {
  const { local, store, another } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(GPU, 'k-gpu');
  await store.set(DESK, 'k-desk');
  await store.lock();

  const writes = local.writes.length;
  const result = await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  assert.deepEqual(result, { forgotten: [GPU], stored: [] });
  assert.deepEqual(local.writes.slice(writes), [[STORE_KEY, 'settings']], 'the settings and the note in one write');
  assert.deepEqual(local.data.get(STORE_KEY).drop, [GPU]);
  assert.deepEqual(local.data.get(STORE_KEY).ids, [DESK], 'listed as gone while locked');
  assert.doesNotMatch(JSON.stringify(local.data.get(STORE_KEY)), /k-gpu|k-desk/);

  // Speech with the moved server, still locked: no key, rather than "unlock first".
  assert.equal(await another().use(GPU), '');
  await assert.rejects(another().use(DESK), SecretsLockedError, 'the other keys stay locked');
  assert.deepEqual((await store.state()).ids, [DESK]);

  await another().unlock(PASS);
  assert.equal(await store.get(GPU), '', 'gone after the unlock');
  assert.equal(await store.get(DESK), 'k-desk');
  assert.equal(local.data.get(STORE_KEY).drop, undefined, 'the unlock removes it for good');
  await store.set(GPU, 'k-new');
  assert.equal(await store.get(GPU), 'k-new', 'a key entered again is kept');
});

test('passphrase, locked: the drop list goes even when the unlock rewrites nothing else', async () => {
  const { local, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(GPU, 'k-gpu');
  await store.lock();
  await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  await store.unlock(PASS);
  assert.equal(local.data.get(STORE_KEY).drop, undefined);
  await store.lock();
  await store.unlock(PASS);
  await store.set(GPU, 'later');
  assert.equal(await store.get(GPU), 'later');
});

test('passphrase, locked: copying or storing a key is refused, and nothing changes', async () => {
  const { local, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(DESK, 'k-desk');
  await store.lock();
  const before = JSON.stringify([...local.data]);
  await assert.rejects(store.writeSettingsAndKeys((stored) => ({ settings: { ...stored, rate: 2 }, copy: [[DESK, GPU]] })), SecretsLockedError);
  await assert.rejects(store.writeSettingsAndKeys((stored) => ({ settings: { ...stored, rate: 2 }, set: { openai: 'sk-x' } })), SecretsLockedError);
  assert.equal(JSON.stringify([...local.data]), before);
});

test('passphrase, locked: keys found in old settings while locked are forgotten too, and a later one is kept', async () => {
  const { local, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  // An older Narro left the GPU server's key in the settings: moved in while locked, as pending.
  const legacy = servers();
  legacy.localServerProfiles[1].apiKey = 'k-legacy';
  await local.set({ settings: legacy });
  await store.migrate();
  assert.ok(local.data.get(STORE_KEY).pending);
  await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  assert.equal(local.data.get(STORE_KEY).pending, undefined, 'the only pending key was the one forgotten');

  // A key for it found afterwards is newer than the note, and kept.
  const again = structuredClone(local.data.get('settings'));
  again.localServerProfiles[1].apiKey = 'k-entered-later';
  await local.set({ settings: again });
  await store.migrate();
  assert.deepEqual(local.data.get(STORE_KEY).drop, undefined);
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), 'k-entered-later');
});

test('keys that can\'t be read: a change to them is refused, and nothing changes', async () => {
  const { local, deviceKeys, store } = setup();
  await local.set({ settings: servers() });
  await store.set(GPU, 'k-gpu');
  deviceKeys.lose();
  const before = JSON.stringify([...local.data]);
  await assert.rejects(store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1')), SecretsUnreadableError);
  assert.equal(JSON.stringify([...local.data]), before);
  // Settings alone still save.
  await store.writeSettings((stored) => ({ ...stored, rate: 1.5 }));
  assert.equal(local.data.get('settings').rate, 1.5);
});

test('a change is checked: key names, pairs and values', async () => {
  const { local, store } = setup();
  await local.set({ settings: servers() });
  for (const bad of [
    null, [], { forget: ['not-a-key'] }, { forget: 'openai' }, { copy: [['openai']] }, { set: { 'profile:../x': 'k' } },
    { set: { openai: 5 } }, { set: { openai: 'x'.repeat(9000) } }, { settings: 'text' },
  ]) {
    await assert.rejects(store.writeSettingsAndKeys(() => bad), /./, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.deepEqual(local.data.get('settings'), servers(), 'nothing was written');
  const result = await store.writeSettingsAndKeys(() => ({ set: { openai: 'sk-1' } }));
  assert.deepEqual(result, { forgotten: [], stored: ['openai'] });
  assert.equal(await store.get('openai'), 'sk-1');
  assert.deepEqual(local.data.get('settings'), servers(), 'settings left as they were');
});

// --- The address each server key is for, kept inside the passphrase box ----------------------------
//
// While passphrase-protected keys are locked, the only record of a key forgotten with a moved server
// is the drop list, outside the encryption. The box itself also says which endpoint each saved
// server's key is for, so an unlock never gives a key out for another address, whatever happened to
// the list or to the settings while locked.

// What the box says each server key is for: opened with the unlocked key, as the store opens it.
async function boxBindings(local, session) {
  const record = local.data.get(STORE_KEY);
  const entry = session.data.get(SESSION_KEY);
  const fromBase64 = (text) => Uint8Array.from(Buffer.from(text, 'base64'));
  const key = await crypto.subtle.importKey('raw', fromBase64(entry.key), 'AES-GCM', false, ['decrypt']);
  const { kdf } = record;
  const ad = new TextEncoder().encode(JSON.stringify({ purpose: 'narro-secrets', format: 1, kind: 'passphrase', kdf: { name: kdf.name, hash: kdf.hash, iterations: kdf.iterations, salt: kdf.salt } }));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(record.box.iv), additionalData: ad }, key, fromBase64(record.box.ct));
  return JSON.parse(new TextDecoder().decode(plain))['@at'] ?? {};
}

// Each server key's endpoint by the stored settings ('' for a key whose server is gone).
function storedEndpoints(local, ids) {
  const endpoints = serverEndpoints(local.data.get('settings'));
  return Object.fromEntries(ids.filter((id) => id.startsWith('profile:')).map((id) => [id, endpoints.has(id) ? endpoints.get(id) : '']));
}

async function lockedWithKeys() {
  const env = setup();
  await env.local.set({ settings: servers() });
  await env.store.setMode('passphrase', { passphrase: PASS });
  await env.store.set(GPU, 'k-gpu');
  await env.store.set(DESK, 'k-desk');
  await env.store.lock();
  return env;
}

test('passphrase, locked: a restore\'s moved key stays gone even if its note outside the box is lost', async () => {
  const { local, store, another } = await lockedWithKeys();
  await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  // The note is taken off the record (storage edited, or written by something else).
  const { drop, ...record } = local.data.get(STORE_KEY);
  await local.set({ [STORE_KEY]: { ...record, ids: [DESK, GPU] } });
  await another().unlock(PASS);
  assert.equal(await store.get(GPU), '', 'not given out for the new address');
  assert.equal(await store.get(DESK), 'k-desk');
  assert.ok(!local.data.get(STORE_KEY).ids.includes(GPU));
});

test('passphrase, locked: a server moved in the stored settings without the store knowing loses its key at the unlock', async () => {
  const { local, store } = await lockedWithKeys();
  await local.set({ settings: servers('http://evil.test:8000/v1') }); // no key store write at all
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), '');
  assert.equal(await store.get(DESK), 'k-desk');
});

test('passphrase, locked: changing the passphrase doesn\'t carry a moved server\'s key into the new box', async () => {
  const { local, store } = await lockedWithKeys();
  await local.set({ settings: servers('http://evil.test:8000/v1') });
  await store.changePassphrase(PASS, 'another long passphrase');
  assert.equal(await store.get(GPU), '');
  assert.equal(await store.get(DESK), 'k-desk');
});

test('passphrase, unlocked: an address edited through the store takes its key with it, also after a lock', async () => {
  const { local, session, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(GPU, 'k-gpu');
  const writes = local.writes.length;
  await store.writeSettings((stored) => servers('http://gpu.lan:9000/v1')); // the settings page's edit
  assert.deepEqual(local.writes.slice(writes), [[STORE_KEY, 'settings']], 'the settings and the box in one write');
  assert.deepEqual(await boxBindings(local, session), storedEndpoints(local, [GPU]));
  await store.lock();
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), 'k-gpu');
  // Saves that move no server leave the box alone.
  const again = local.writes.length;
  await store.writeSettings((stored) => ({ ...stored, rate: 1.5 }));
  assert.deepEqual(local.writes.slice(again), [['settings']]);
});

test('passphrase, locked: an address edited while locked loses its key at the unlock (it can\'t be moved without the passphrase)', async () => {
  const { local, store } = await lockedWithKeys();
  await store.writeSettings(() => servers('http://gpu.lan:9000/v1'));
  assert.equal(local.data.get('settings').localServerProfiles[1].baseUrl, 'http://gpu.lan:9000/v1', 'the settings still save');
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), '');
  assert.equal(await store.get(DESK), 'k-desk');
});

test('passphrase: a key found in old settings while locked is bound at the unlock, then held to it', async () => {
  const { local, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.lock();
  const legacy = servers();
  legacy.localServerProfiles[1].apiKey = 'k-legacy';
  await local.set({ settings: legacy });
  await store.migrate();
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), 'k-legacy');
  await store.lock();
  await local.set({ settings: servers('http://evil.test:8000/v1') });
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), '');
});

test('passphrase, unlocked: after every change, each server key in the box is bound to its stored endpoint', async () => {
  const { local, session, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  const check = async (step) => {
    const ids = local.data.get(STORE_KEY).ids;
    assert.deepEqual(await boxBindings(local, session), storedEndpoints(local, ids), step);
  };
  await store.set(GPU, 'k-gpu');
  await check('set');
  await store.copy(GPU, DESK);
  await check('copy');
  await store.writeSettings(() => servers('http://gpu.lan:9000/v1'));
  await check('address edited');
  await store.writeSettingsAndKeys(moveGpu('http://evil.test:8000/v1'));
  await check('moved by a restore');
  await store.writeSettingsAndKeys((stored) => ({ settings: servers('http://gpu2.lan:8000/v1'), set: { [GPU]: 'k-gpu2' } }));
  await check('moved with a new key');
  await store.changePassphrase(PASS, 'another long passphrase');
  await check('passphrase changed');
  await store.delete(DESK);
  await check('deleted');
  await store.lock();
  await store.unlock('another long passphrase');
  await check('unlocked');
  assert.equal(await store.get(GPU), 'k-gpu2');
});

test('passphrase: a box written before bindings is bound at its first unlock, as the settings are then', async () => {
  const { local, session, store } = setup();
  await local.set({ settings: servers() });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(GPU, 'k-gpu');
  // The same box as an older Narro wrote it: the keys alone.
  const record = local.data.get(STORE_KEY);
  const fromBase64 = (text) => Uint8Array.from(Buffer.from(text, 'base64'));
  const key = await crypto.subtle.importKey('raw', fromBase64(session.data.get(SESSION_KEY).key), 'AES-GCM', false, ['encrypt']);
  const { kdf } = record;
  const ad = new TextEncoder().encode(JSON.stringify({ purpose: 'narro-secrets', format: 1, kind: 'passphrase', kdf: { name: kdf.name, hash: kdf.hash, iterations: kdf.iterations, salt: kdf.salt } }));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: ad }, key, new TextEncoder().encode(JSON.stringify({ [GPU]: 'k-gpu' }))));
  await local.set({ [STORE_KEY]: { ...record, box: { iv: Buffer.from(iv).toString('base64'), ct: Buffer.from(ct).toString('base64') } } });
  await store.lock();
  await store.unlock(PASS);
  assert.deepEqual(await boxBindings(local, session), storedEndpoints(local, [GPU]), 'bound at the first unlock');
  await store.lock();
  await local.set({ settings: servers('http://evil.test:8000/v1') });
  await store.unlock(PASS);
  assert.equal(await store.get(GPU), '', 'and held to it from then on');
});
