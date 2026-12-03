// One Narro page's globals, for tests of modules that use settings.js and the real key vault
// (secrets.js) directly: chrome.storage (local, session, sync), the extension's IndexedDB, and the
// page's address. Not a test file itself (the tests are test/*.test.js).
//
// settings.js opens one key store per page, with these globals, the first time it's used; so each
// test file is one page of one browser profile. `reset` gives the next test a fresh profile in the
// same storage areas (Chrome's storage is cleared, the device key stays).

import { createSecretStore, indexedDbDeviceKeys } from '../src/secrets.js';
import { storageArea, fakeIndexedDB, combinedOnChanged } from './fake-chrome.js';

export const PASS = 'correct horse battery';

export function vaultEnv() {
  const local = storageArea('local');
  const session = storageArea('session');
  const sync = storageArea('sync');
  const idb = fakeIndexedDB();
  globalThis.chrome = {
    storage: { local, session, sync, onChanged: combinedOnChanged(local, session, sync) },
    runtime: { id: 'narro-test', getManifest: () => ({ version: '1.9.0' }) },
  };
  globalThis.location = new URL('chrome-extension://narro-test/options.html');
  globalThis.indexedDB = idb;
  // The key store a test opens beside the page's (a lower work factor, within what Narro reads).
  const vault = () => createSecretStore({
    local, session, deviceKeys: indexedDbDeviceKeys({ idb }), locks: navigator.locks,
    kdf: { defaultIterations: 100_000, minIterations: 100_000 },
  });
  return {
    local,
    session,
    sync,
    vault,
    settings: () => local.data.get('settings'),
    /** A fresh profile: `settings` stored, keys stored with `keys` ({ id: key }), in `mode`. */
    async reset(settings, { keys = {}, mode = 'remember' } = {}) {
      local.clear();
      session.clear();
      sync.clear();
      if (settings) local.data.set('settings', structuredClone(settings));
      const store = vault();
      if (mode !== 'remember') await store.setMode(mode, mode === 'passphrase' ? { passphrase: PASS } : {});
      for (const [id, key] of Object.entries(keys)) await store.set(id, key);
      local.writes.length = 0;
      session.writes.length = 0;
      sync.writes.length = 0;
      return store;
    },
    /** Everything stored, as text: for checking that no key is readable anywhere. */
    stored: () => JSON.stringify([...local.data, ...session.data, ...sync.data]),
  };
}
