import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSettingsForOptions } from '../src/settings.js';
import { storageArea } from './fake-chrome.js';

test('opening settings migrates the server without undoing a concurrent voice switch', async () => {
  const local = storageArea();
  const session = storageArea('session');
  globalThis.chrome = { storage: { local, session } };
  globalThis.location = new URL('chrome-extension://narro/options.html');
  const saved = { engine: 'localServer', localServer: { model: 'first' } };
  await local.set({ settings: saved });
  const get = local.get.bind(local);
  let switchPending = true;
  local.get = async (keys) => {
    const before = await get(keys);
    if (keys === 'settings' && switchPending) {
      switchPending = false;
      await local.set({ settings: { ...saved, engine: 'kokoro', localServer: { model: 'updated' } } });
    }
    return before;
  };
  const result = await getSettingsForOptions();
  assert.equal(result.engine, 'kokoro');
  assert.equal(result.localServerProfiles[0].model, 'updated');
  assert.equal((await get('settings')).settings.engine, 'kokoro');
  const writes = local.writes.length;
  await getSettingsForOptions();
  assert.equal(local.writes.length, writes, 'opening an already migrated profile makes no write');
});
