import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportKeys, readKeys, importKeys, collectKeys, keysFileName, KeyFileError, KDF_ITERATIONS } from '../src/key-export.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { profileSecretId, STORE_KEY } from '../src/secrets.js';
import { vaultEnv, PASS as VAULT_PASS } from './vault-env.js';

// The keys file on the real key vault: made only when asked for, encrypted with its own passphrase,
// and brought back into the vault, kept however it keeps keys.
const env = vaultEnv();

const KEY = 'CANARY-SECRET-sk-live-1234';
const SERVER_KEY = 'CANARY-SERVER-KEY-5678';
const PASS = 'file passphrase 42';
const FAST = { iterations: 1_000 }; // the real 600,000 rounds are checked once, below
const NOW = new Date(2026, 11, 3, 12).getTime();
const DESK = profileSecretId('default');
const GPU = profileSecretId('gpu');

const source = () => ({
  ...structuredClone(DEFAULT_SETTINGS),
  localServer: { baseUrl: 'http://user:CANARY-PASS@192.168.1.20:8880/v1?token=CANARY-TOKEN', model: 'kokoro', voice: 'af_heart', voices: '' },
  localServerProfiles: [
    { id: 'default', name: 'Desk', baseUrl: 'http://user:CANARY-PASS@192.168.1.20:8880/v1?token=CANARY-TOKEN', model: 'kokoro', voice: 'af_heart', voices: '' },
    { id: 'gpu', name: 'GPU', baseUrl: 'http://10.0.0.5:8000/v1', model: 'kokoro', voice: 'af_sky', voices: '' },
    { id: 'nokey', name: 'Open', baseUrl: 'http://10.0.0.6/v1', model: 'kokoro', voice: 'af_sky', voices: '' },
  ],
  activeLocalProfile: 'default',
});
const SOURCE_KEYS = { openai: KEY, elevenlabs: `${KEY}-el`, [DESK]: SERVER_KEY, [GPU]: 'key-gpu' };
const fileText = async (options = {}) => JSON.stringify((await exportKeys(PASS, { ...FAST, now: NOW, ...options })).file);

test('exported keys are encrypted: no key, password, token or address is readable in the file', async () => {
  await env.reset(source(), { keys: SOURCE_KEYS });
  const { file, counts } = await exportKeys(PASS, { ...FAST, now: NOW });
  assert.deepEqual(counts, { keys: 2, servers: 2 });
  const text = JSON.stringify(file);
  for (const canary of [KEY, SERVER_KEY, 'key-gpu', 'CANARY', '192.168.1.20', '10.0.0.5', 'apiKey']) assert.ok(!text.includes(canary), canary);
  assert.equal(file.format, 'narro-keys');
  assert.equal(file.cipher.name, 'AES-GCM');
  assert.equal(keysFileName(NOW), 'narro-keys-2026-12-03.json');
  assert.equal(env.local.writes.length + env.session.writes.length, 0, 'exporting writes nothing');
});

test('a file opens with its passphrase, and gives keys by engine and server keys by endpoint, without credentials', async () => {
  await env.reset(source(), { keys: SOURCE_KEYS });
  const read = await readKeys(await fileText(), PASS);
  assert.deepEqual(read.keys, { openai: KEY, elevenlabs: `${KEY}-el` });
  assert.deepEqual(read.servers, [
    { endpoint: 'http://192.168.1.20:8880/v1', key: SERVER_KEY },
    { endpoint: 'http://10.0.0.5:8000/v1', key: 'key-gpu' },
  ]);
  assert.ok(!JSON.stringify(read).includes('CANARY-PASS') && !JSON.stringify(read).includes('CANARY-TOKEN'));
});

test('the server in use, edited, takes its key to its newest address only', async () => {
  const settings = source();
  settings.localServer.baseUrl = 'http://192.168.1.20:8880/v2';
  await env.reset(settings, { keys: SOURCE_KEYS });
  const read = await readKeys(await fileText(), PASS);
  assert.deepEqual(read.servers.map((s) => s.endpoint), ['http://192.168.1.20:8880/v2', 'http://10.0.0.5:8000/v1']);
});

test('the real file uses 600,000 rounds of PBKDF2-SHA-256 and a fresh salt and IV each time', async () => {
  await env.reset(source(), { keys: SOURCE_KEYS });
  const a = (await exportKeys(PASS)).file;
  const b = (await exportKeys(PASS)).file;
  assert.equal(KDF_ITERATIONS, 600_000);
  assert.deepEqual({ ...a.kdf, salt: '' }, { name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: '' });
  assert.notEqual(a.kdf.salt, b.kdf.salt);
  assert.notEqual(a.cipher.iv, b.cipher.iv);
  assert.notEqual(a.data, b.data);
});

test('a wrong passphrase, or any change to the file, is refused the same way', async () => {
  await env.reset(source(), { keys: SOURCE_KEYS });
  const text = await fileText();
  await assert.rejects(readKeys(text, 'wrong passphrase'), { code: 'wrong-passphrase' });
  const file = JSON.parse(text);
  for (const change of [
    (f) => { f.createdAt = '2020-01-01T00:00:00.000Z'; },
    (f) => { f.kdf.iterations += 1; },
    (f) => { f.data = f.data.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')); },
  ]) {
    const changed = structuredClone(file);
    change(changed);
    await assert.rejects(readKeys(JSON.stringify(changed), PASS), { code: 'wrong-passphrase' });
  }
  await assert.rejects(readKeys('{"format":"narro-backup"}', PASS), { code: 'not-keys' });
  await assert.rejects(readKeys('not json', PASS), { code: 'not-keys' });
  await assert.rejects(readKeys(JSON.stringify({ ...file, version: 2 }), PASS), { code: 'newer-version' });
  await assert.rejects(readKeys(JSON.stringify({ ...file, kdf: { ...file.kdf, iterations: 1e9 } }), PASS), { code: 'not-keys' });
});

test('a short passphrase, or nothing to export, is refused', async () => {
  await env.reset(source(), { keys: SOURCE_KEYS });
  await assert.rejects(exportKeys('short', FAST), (error) => error instanceof KeyFileError && error.code === 'weak-passphrase');
  await env.reset(source());
  await assert.rejects(exportKeys(PASS, FAST), { code: 'no-keys' });
  assert.deepEqual(collectKeys(source(), SOURCE_KEYS, { servers: false }).servers, []);
});

test('a long key (a token) makes the trip; one longer than the vault keeps is left out', async () => {
  const token = `eyJ${'a'.repeat(3000)}`;
  await env.reset(source(), { keys: { [GPU]: token } });
  const read = await readKeys(await fileText(), PASS);
  assert.deepEqual(read.servers, [{ endpoint: 'http://10.0.0.5:8000/v1', key: token }]);
  assert.deepEqual(collectKeys(source(), { openai: 'x'.repeat(9000) }).keys, {});
});

// --- Bringing keys in --------------------------------------------------------------------------------

const target = () => ({
  ...structuredClone(DEFAULT_SETTINGS),
  localServer: { baseUrl: 'http://192.168.1.20:8880/v1/', model: 'kokoro', voice: 'af_heart', voices: '' },
  localServerProfiles: [
    { id: 'desk-here', name: 'Desk', baseUrl: 'http://192.168.1.20:8880/v1/', model: 'kokoro', voice: 'af_heart', voices: '' },
    { id: 'gpu', name: 'Other service on the GPU box', baseUrl: 'http://10.0.0.5:8000/other/v1', model: 'x', voice: 'y', voices: '' },
    { id: 'gpu-here', name: 'GPU', baseUrl: 'http://10.0.0.5:8000/v1', model: 'x', voice: 'y', voices: '' },
  ],
  activeLocalProfile: 'desk-here',
});
const exported = async () => {
  await env.reset(source(), { keys: SOURCE_KEYS });
  return readKeys(await fileText(), PASS);
};

test('imported server keys go only to servers at the same endpoint, whatever their id; nothing else changes', async () => {
  const read = await exported();
  const keys = await env.reset(target(), { keys: { openai: 'old-openai', [GPU]: 'keep-me' } });
  const settingsBefore = JSON.stringify(env.settings());
  const result = await importKeys(read);
  assert.equal(await keys.get('openai'), KEY);
  assert.equal(await keys.get('elevenlabs'), `${KEY}-el`);
  assert.equal(await keys.get(profileSecretId('desk-here')), SERVER_KEY, 'same endpoint (a trailing slash is no difference)');
  assert.equal(await keys.get(profileSecretId('gpu-here')), 'key-gpu');
  assert.equal(await keys.get(GPU), 'keep-me', "same id, other path: the GPU box's key doesn't go to another service");
  assert.deepEqual({ keys: result.keys, servers: result.servers, unmatched: result.unmatched }, { keys: 2, servers: 2, unmatched: 0 });
  assert.equal(JSON.stringify(env.settings()), settingsBefore, 'the settings are not touched');
  assert.deepEqual(env.local.writes, [[STORE_KEY]], 'one write');
});

test('a server in use whose saved copy is at another address gets no key until they agree', async () => {
  const read = await exported();
  const settings = target();
  settings.localServer.baseUrl = 'http://10.9.9.9/v1'; // the server in use, being edited
  settings.localServerProfiles[0].baseUrl = 'http://10.9.9.9/v1';
  settings.localServer.baseUrl = 'http://192.168.1.20:8880/v1'; // ... back to the exported address, not saved yet
  const keys = await env.reset(settings);
  const result = await importKeys(read);
  assert.equal(await keys.get(profileSecretId('desk-here')), '');
  assert.equal(result.unmatched, 1);
});

test('a crafted file cannot set anything but keys, or send a key to an address with credentials', async () => {
  const keys = await env.reset(target());
  const settingsBefore = JSON.stringify(env.settings());
  await importKeys({
    keys: { openai: KEY, 'budget.monthlyLimit': 0, __proto__: { polluted: 'x' }, settings: 'x', 'profile:../x': 'x' },
    servers: [{ endpoint: 'http://user:pw@192.168.1.20:8880/v1', key: 'stolen?' }, { endpoint: 'http://192.168.1.20:8880/v1?x=1', key: 'stolen?' }],
  });
  assert.equal(await keys.get('openai'), KEY);
  assert.equal(JSON.stringify(env.settings()), settingsBefore);
  assert.ok(!env.stored().includes('stolen?'));
  assert.equal({}.polluted, undefined);
});

// --- However the keys are kept -------------------------------------------------------------------

test('until the browser closes: imported keys stay off the disk, and go when Chrome closes', async () => {
  const read = await exported();
  const keys = await env.reset(target(), { mode: 'session' });
  await importKeys(read);
  assert.equal(await keys.get('openai'), KEY);
  assert.doesNotMatch(JSON.stringify([...env.local.data]), /CANARY|key-gpu/);
  env.session.clear(); // Chrome closed and opened again
  assert.equal(await env.vault().get('openai'), '');
});

test('with a passphrase, unlocked: imported keys are kept encrypted; locked: refused, and nothing changes', async () => {
  const read = await exported();
  const keys = await env.reset(target(), { mode: 'passphrase', keys: { openai: 'mine' } });
  await importKeys(read);
  assert.equal(await keys.get('openai'), KEY);
  assert.doesNotMatch(env.stored(), /CANARY|key-gpu/);

  await keys.lock();
  const before = env.stored();
  await assert.rejects(importKeys(read), (error) => error instanceof KeyFileError && error.code === 'locked');
  await assert.rejects(exportKeys(PASS, FAST), { code: 'locked' });
  assert.equal(env.stored(), before, 'nothing changed');
  await keys.unlock(VAULT_PASS);
  assert.equal(await keys.get('openai'), KEY);
});

test('keys that can\'t be read: export and import are refused, and nothing changes', async () => {
  const read = await exported();
  await env.reset(target(), { keys: { openai: 'mine' } });
  const record = env.local.data.get(STORE_KEY);
  env.local.data.set(STORE_KEY, { ...record, box: { ...record.box, ct: record.box.ct.replace(/^./, (c) => (c === 'A' ? 'B' : 'A')) } });
  const before = env.stored();
  await assert.rejects(exportKeys(PASS, FAST), { code: 'unreadable' });
  await assert.rejects(importKeys(read), { code: 'unreadable' });
  assert.equal(env.stored(), before);
});
