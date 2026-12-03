import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSecretStore, inProcessLocks, profileSecretId, SecretsLockedError, SecretsUnreadableError,
} from '../src/secrets.js';
import { storageArea, memoryDeviceKeys } from './fake-chrome.js';

// readSettingsAndKeys: the settings and the keys they name, read in one hold, in every way of keeping
// keys; refused while locked or unreadable, and never a change.
const KDF = { defaultIterations: 2000, minIterations: 1000 };
const PASS = 'correct horse battery';
const GPU = profileSecretId('gpu');

function setup() {
  const local = storageArea('local');
  const session = storageArea('session');
  const deviceKeys = memoryDeviceKeys();
  const locks = inProcessLocks();
  const make = () => createSecretStore({ local, session, deviceKeys, locks, kdf: KDF });
  return { local, session, deviceKeys, store: make(), another: make };
}

const SETTINGS = {
  engine: 'localServer',
  localServer: { baseUrl: 'http://gpu.lan:8000/v1', model: 'orpheus', voices: '', voice: 'tara' },
  localServerProfiles: [{ id: 'gpu', name: 'GPU', baseUrl: 'http://gpu.lan:8000/v1', model: 'orpheus', voices: '', voice: 'tara' }],
  activeLocalProfile: 'gpu',
};
const pick = (settings) => ['openai', ...settings.localServerProfiles.map((p) => profileSecretId(p.id))];

for (const mode of ['remember', 'session', 'passphrase']) {
  test(`${mode}: the settings and the keys they name, together, and nothing written`, async () => {
    const { local, session, store } = setup();
    await local.set({ settings: SETTINGS });
    if (mode !== 'remember') await store.setMode(mode, mode === 'passphrase' ? { passphrase: PASS } : {});
    await store.set('openai', 'sk-1');
    await store.set(GPU, 'k-gpu');
    const writes = local.writes.length + session.writes.length;
    const seen = [];
    const result = await store.readSettingsAndKeys((settings) => {
      seen.push(settings);
      settings.localServerProfiles = []; // a copy: changing it changes nothing
      return pick(SETTINGS);
    });
    assert.deepEqual(result.values, { openai: 'sk-1', [GPU]: 'k-gpu' });
    assert.deepEqual(result.settings, SETTINGS);
    assert.equal(seen.length, 1);
    assert.equal(local.writes.length + session.writes.length, writes, 'reading writes nothing');
  });
}

test('legacy keys still in the settings are read with them, and never handed out in the settings', async () => {
  const { local, store } = setup();
  await local.set({ settings: { ...SETTINGS, openai: { apiKey: 'sk-legacy' } } });
  const { settings, values } = await store.readSettingsAndKeys(() => ['openai']);
  assert.equal(values.openai, 'sk-legacy');
  assert.doesNotMatch(JSON.stringify(settings), /sk-legacy/);
});

test('locked or unreadable: refused, and nothing written', async () => {
  const { local, store, deviceKeys } = setup();
  await local.set({ settings: SETTINGS });
  await store.setMode('passphrase', { passphrase: PASS });
  await store.set(GPU, 'k-gpu');
  await store.lock();
  const before = JSON.stringify([...local.data]);
  await assert.rejects(store.readSettingsAndKeys(pick), SecretsLockedError);
  assert.equal(JSON.stringify([...local.data]), before);

  const other = setup();
  await other.local.set({ settings: SETTINGS });
  await other.store.set(GPU, 'k-gpu');
  other.deviceKeys.lose();
  await assert.rejects(other.store.readSettingsAndKeys(pick), SecretsUnreadableError);
  void deviceKeys;
});

test('only key names are accepted from pick', async () => {
  const { local, store } = setup();
  await local.set({ settings: SETTINGS });
  await assert.rejects(store.readSettingsAndKeys(() => ['settings']), TypeError);
  await assert.rejects(store.readSettingsAndKeys(() => 'openai'), TypeError);
});
