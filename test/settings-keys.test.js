import { test } from 'node:test';
import assert from 'node:assert/strict';
import { profileSecretId, STORE_KEY } from '../src/secrets.js';
import { storageArea, fakeIndexedDB } from './fake-chrome.js';

// Settings and the keys that go with them, changed together, through settings.js. (The settings
// page's own server list is tested with the page: options-servers.test.js.)

const GPU = profileSecretId('gpu');
const DESK = profileSecretId('desk');
const servers = (active = 'desk') => {
  const list = [
    { id: 'desk', name: 'Desk', baseUrl: 'http://desk.lan:8880/v1', model: 'kokoro', voices: 'af_heart', voice: 'af_heart' },
    { id: 'gpu', name: 'GPU box', baseUrl: 'http://gpu.lan:8000/v1', model: 'orpheus', voices: 'tara', voice: 'tara' },
  ];
  const { id, name, ...inUse } = list.find((p) => p.id === active);
  return { engine: 'localServer', localServer: inUse, localServerProfiles: list, activeLocalProfile: active };
};

test('updateSettingsAndKeys: with bindServerKeys, a server moved elsewhere loses its key, the same server keeps it', async () => {
  const local = storageArea('local');
  const session = storageArea('session');
  globalThis.chrome = { storage: { local, session } };
  globalThis.location = new URL('chrome-extension://narro/options.html');
  globalThis.indexedDB = fakeIndexedDB();
  const { updateSettingsAndKeys } = await import('../src/settings.js');
  const { secrets } = await import('../src/secrets.js');
  await local.set({ settings: servers() });
  await secrets.set(GPU, 'k-gpu');
  await secrets.set(DESK, 'k-desk');

  // Written differently, the same endpoint: the key stays.
  let result = await updateSettingsAndKeys((s) => { s.localServerProfiles[1].baseUrl = 'HTTP://gpu.lan:8000/v1/'; }, { bindServerKeys: true });
  assert.deepEqual(result.forgotten, []);
  assert.equal(await secrets.get(GPU), 'k-gpu');
  // Another host: gone, with the move.
  const writes = local.writes.length;
  result = await updateSettingsAndKeys((s) => { s.localServerProfiles[1].baseUrl = 'http://other.lan:8000/v1'; }, { bindServerKeys: true });
  assert.deepEqual(result.forgotten, [GPU]);
  assert.deepEqual(local.writes.slice(writes), [[STORE_KEY, 'settings']]);
  assert.equal(await secrets.get(GPU), '');
  assert.equal(await secrets.get(DESK), 'k-desk');
  // Without bindServerKeys (the person editing an address on the settings page), keys stay.
  await updateSettingsAndKeys((s) => { s.localServerProfiles[0].baseUrl = 'http://desk2.lan:8880/v1'; });
  assert.equal(await secrets.get(DESK), 'k-desk');
  // Nothing changed: nothing written.
  const quiet = local.writes.length;
  await updateSettingsAndKeys(() => {});
  assert.equal(local.writes.length, quiet);
});
