import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  syncProfiles, updateActiveProfile, switchProfile, addProfile, deleteProfile, renameProfile, profileLabel, activeProfile, serverFields, hostName,
} from '../src/local-profiles.js';
import { getSettings } from '../src/settings.js';

const kokoro = { baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voices: 'af_heart, af_sky', voice: 'af_sky' };
const settingsWith = (localServer, extra = {}) => ({ engine: 'localServer', localServer: { ...localServer }, ...extra });

test('the first time, the server in use becomes the first profile, named after its address', () => {
  const settings = settingsWith(kokoro);
  assert.equal(syncProfiles(settings), true, 'changed, so it gets saved');
  assert.deepEqual(settings.localServerProfiles, [{ id: 'default', name: '192.168.1.20:8880', ...kokoro }]);
  assert.equal(settings.activeLocalProfile, 'default');
  assert.equal(syncProfiles(settings), false, 'a second run changes nothing');
});

test('settings saved by a version without profiles get one, through the usual settings load', async () => {
  globalThis.chrome = { storage: { local: { get: async () => ({ settings: { engine: 'localServer', localServer: kokoro } }) } } };
  const settings = await getSettings();
  assert.deepEqual(settings.localServerProfiles, [], 'the default is an empty list');
  syncProfiles(settings);
  assert.equal(settings.localServerProfiles.length, 1);
  assert.equal(activeProfile(settings).model, 'kokoro');
});

test('if the server in use was changed elsewhere, it wins over the saved profile', () => {
  const settings = settingsWith({ ...kokoro, model: 'kokoro-v2' }, {
    localServerProfiles: [{ id: 'default', name: 'Kokoro', ...kokoro }],
    activeLocalProfile: 'default',
  });
  assert.equal(syncProfiles(settings), true);
  assert.equal(settings.localServerProfiles[0].model, 'kokoro-v2');
  assert.equal(settings.localServerProfiles[0].name, 'Kokoro', 'the name is kept');
});

test('a missing active profile gives way to the first, and broken entries are dropped', () => {
  const settings = settingsWith(kokoro, {
    localServerProfiles: [null, 'x', { name: 'no id' }, { id: 'a', name: 'A', ...kokoro }, { id: 'b', name: 'B', ...kokoro, model: 'supertonic-3' }],
    activeLocalProfile: 'gone',
  });
  syncProfiles(settings);
  assert.deepEqual(settings.localServerProfiles.map((p) => p.id), ['a', 'b']);
  assert.equal(settings.activeLocalProfile, 'a');
});

test('switching copies the profile into the server in use; editing then changes only that profile', () => {
  const settings = settingsWith(kokoro, {
    localServerProfiles: [
      { id: 'k', name: 'Kokoro', ...kokoro },
      { id: 's', name: 'Supertonic', ...kokoro, model: 'supertonic-3', voices: 'M1, F1', voice: 'M1' },
    ],
    activeLocalProfile: 'k',
  });
  assert.equal(switchProfile(settings, 's'), true);
  assert.deepEqual(serverFields(settings.localServer), { ...kokoro, model: 'supertonic-3', voices: 'M1, F1', voice: 'M1' });
  settings.localServer.voice = 'F1'; // edited, not yet stored in its profile
  assert.equal(switchProfile(settings, 'k'), true);
  assert.equal(settings.localServerProfiles[1].voice, 'F1', 'switching away keeps the edit');
  assert.equal(switchProfile(settings, 's'), true);
  assert.equal(settings.localServer.voice, 'F1');
  assert.equal(settings.localServerProfiles[0].voice, 'af_sky', 'the other profile is untouched');
  assert.equal(switchProfile(settings, 'k'), true);
  assert.equal(settings.localServer.voice, 'af_sky', 'each profile keeps its own voice');
  assert.equal(switchProfile(settings, 'nope'), false);
});

test('adding copies the server in use under a new, unique name and switches to it', () => {
  const settings = settingsWith(kokoro);
  syncProfiles(settings);
  const added = addProfile(settings, 'second');
  assert.deepEqual(added, { id: 'second', name: '192.168.1.20:8880 (2)', ...kokoro });
  assert.equal(settings.activeLocalProfile, 'second');
  assert.equal(addProfile(settings, 'third').name, '192.168.1.20:8880 (3)', 'a copy of a copy is numbered on');
  assert.equal(settings.localServerProfiles.length, 3);
});

test('the last profile cannot be deleted; deleting the one in use switches to the first left', () => {
  const settings = settingsWith(kokoro);
  syncProfiles(settings);
  assert.equal(deleteProfile(settings, 'default'), false);
  addProfile(settings, 'second');
  settings.localServer.model = 'supertonic-3';
  updateActiveProfile(settings);
  assert.equal(deleteProfile(settings, 'second'), true);
  assert.equal(settings.activeLocalProfile, 'default');
  assert.equal(settings.localServer.model, 'kokoro', 'the server in use is the first profile again');
  assert.equal(deleteProfile(settings, 'missing'), false);
});

test('a profile without a name is listed by its address', () => {
  const settings = settingsWith(kokoro);
  syncProfiles(settings);
  renameProfile(settings, 'default', '  ');
  assert.equal(profileLabel(settings.localServerProfiles[0]), '192.168.1.20:8880');
  renameProfile(settings, 'default', 'Living room PC');
  assert.equal(profileLabel(settings.localServerProfiles[0]), 'Living room PC');
  assert.equal(hostName('not a url'), 'Local server');
});

test('only the server fields are ever copied', () => {
  const source = JSON.parse('{"baseUrl":"http://x/v1","model":"m","__proto__":{"polluted":true},"extra":1,"voice":5}');
  assert.deepEqual(serverFields(source), { baseUrl: 'http://x/v1', model: 'm', voices: '', voice: '' });
  assert.equal(({}).polluted, undefined);
});

test("a profile never holds an API key: it's kept by secrets.js under the profile's id", () => {
  const settings = settingsWith({ ...kokoro, apiKey: 'k1' });
  syncProfiles(settings);
  assert.equal('apiKey' in settings.localServerProfiles[0], false);
  addProfile(settings, 'second');
  assert.equal('apiKey' in settings.localServerProfiles[1], false);
  assert.equal(switchProfile(settings, 'default'), true);
  assert.equal(settings.localServer.apiKey, 'k1', "switching leaves the page's copy of a key alone; the page loads the profile's key");
  assert.equal(syncProfiles(settings), false, 'a key in the server in use never makes the profiles differ');
});
