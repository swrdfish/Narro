import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  syncProfiles, updateActiveProfile, switchProfile, addProfile, deleteProfile, renameProfile, profileLabel, activeProfile, serverFields, hostName,
  serverCost, setServerCost, declaredCost, settleServerCost, SERVER_COSTS,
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

// --- What a saved server costs (the settings page's Cost) ---

const at = (baseUrl, cost, extra = {}) => {
  const profile = { id: 'home', name: 'Home', baseUrl, model: 'kokoro', voices: '', voice: 'af_heart', ...extra };
  setServerCost(profile, cost);
  return profile;
};
const inUse = (profile, flat = {}) => ({
  engine: 'localServer', localServerProfiles: [profile], activeLocalProfile: profile.id,
  localServer: { ...serverFields(profile), ...flat },
});

test('cost: "free" is said for the endpoint the server is at, and counts only while reading goes there', () => {
  const home = at('http://user:pw@192.168.1.20:8880/v1/?token=secret', 'free');
  assert.deepEqual([home.cost, home.costAt], ['free', 'http://192.168.1.20:8880/v1'], 'the endpoint, without user name, password or token');
  assert.equal(serverCost(inUse(home)), 'free');
  assert.equal(serverCost(inUse(home, { baseUrl: 'http://192.168.1.20:8880/v1' })), 'free', 'the same endpoint written another way');
  assert.equal(serverCost(inUse(home, { baseUrl: 'http://192.168.1.20:8881/v1' })), 'unknown', 'speech would go elsewhere: the saved server and the server in use disagree');
  assert.equal(serverCost(inUse({ ...home, baseUrl: 'http://192.168.1.20:8881/v1' })), 'unknown', 'the saved server moved since');
  assert.equal(serverCost(inUse({ ...home, costAt: undefined })), 'unknown', 'free without its endpoint');
  assert.equal(serverCost(inUse({ ...home, cost: 'cheap' })), 'unknown');
  assert.equal(serverCost({ ...inUse(home), activeLocalProfile: 'gone' }), 'unknown', 'no saved server in use: nothing said');
  assert.equal(serverCost({ engine: 'localServer', localServer: { baseUrl: home.baseUrl, cost: 'free' } }), 'unknown', 'never on the server in use alone');
});

test('cost: "paid" counts wherever it is said, whatever the address; Unknown is the default', () => {
  assert.equal(serverCost(inUse(at('http://rented.example/v1', 'paid'))), 'paid');
  assert.equal(serverCost(inUse(at('http://rented.example/v1', 'paid'), { baseUrl: 'http://elsewhere/v1' })), 'paid');
  assert.equal(serverCost(inUse(at('http://home/v1', 'free'), { cost: 'paid' })), 'paid', 'paid on either side wins');
  assert.equal(serverCost(inUse(at('http://home/v1', 'unknown'))), 'unknown');
  assert.equal(serverCost(settingsWith(kokoro)), 'unknown', 'settings from before saved servers');
});

test('cost: serverCost never throws, whatever the settings hold', () => {
  for (const settings of [undefined, null, 7, 'x', {}, { localServerProfiles: 'x' }, { localServerProfiles: [null, 3, { id: 5 }], activeLocalProfile: 5 },
    { localServer: null, localServerProfiles: [{ id: 'a', cost: 'free', costAt: null, baseUrl: null }], activeLocalProfile: 'a' }]) {
    assert.equal(serverCost(settings), 'unknown');
  }
});

test('cost: setServerCost says only unknown, free or paid, and free only for a server with an http(s) address', () => {
  const profile = at('http://home/v1', 'paid');
  assert.equal(setServerCost(profile, 'cheap'), false);
  assert.equal(profile.cost, 'paid', 'unchanged');
  assert.equal(setServerCost(profile, 'unknown'), true);
  assert.deepEqual([Object.hasOwn(profile, 'cost'), Object.hasOwn(profile, 'costAt')], [false, false], 'Unknown is nothing stored');
  const noAddress = { id: 'x', baseUrl: 'ftp://home/v1' };
  assert.equal(setServerCost(noAddress, 'free'), false);
  assert.equal(declaredCost(noAddress), 'unknown');
  assert.deepEqual(SERVER_COSTS, ['unknown', 'free', 'paid']);
});

test('cost: edits, switches, additions and deletes keep each server\'s cost with its own address', () => {
  const home = at('http://home.lan:8880/v1', 'free');
  const rented = { ...at('http://rented.example/v1', 'paid'), id: 'rented', name: 'Rented' };
  const settings = inUse(home);
  settings.localServerProfiles.push(rented);
  // Another model on the same server: still free.
  settings.localServer.model = 'kokoro-v2';
  updateActiveProfile(settings);
  assert.equal(serverCost(settings), 'free');
  // Switching shows each server's own cost, and back again.
  switchProfile(settings, 'rented');
  assert.equal(serverCost(settings), 'paid');
  switchProfile(settings, 'home');
  assert.equal(serverCost(settings), 'free');
  // Another address: free was said of the old one.
  settings.localServer.baseUrl = 'http://home.lan:8881/v1';
  updateActiveProfile(settings);
  assert.deepEqual([activeProfile(settings).cost, activeProfile(settings).costAt, serverCost(settings)], [undefined, undefined, 'unknown']);
  // Back to the old address: still Unknown until said again.
  settings.localServer.baseUrl = 'http://home.lan:8880/v1';
  updateActiveProfile(settings);
  assert.equal(serverCost(settings), 'unknown');
  // A paid server keeps "paid" when its address changes (the safe side).
  switchProfile(settings, 'rented');
  settings.localServer.baseUrl = 'http://rented.example/v2';
  updateActiveProfile(settings);
  assert.equal(serverCost(settings), 'paid');
  // A server added, a copy of the one in use, starts Unknown.
  switchProfile(settings, 'home');
  setServerCost(activeProfile(settings), 'free');
  const copy = addProfile(settings, 'copy');
  assert.deepEqual([copy.cost, copy.costAt, serverCost(settings)], [undefined, undefined, 'unknown']);
  // Deleting the server in use: the next one's own cost.
  deleteProfile(settings, 'copy');
  assert.equal(serverCost(settings), 'free', 'home again, as said');
  deleteProfile(settings, 'home');
  assert.equal(serverCost(settings), 'paid');
});

test('cost: opening the settings page settles a free said for another address, as an older Narro may have moved the server', () => {
  const home = at('http://home.lan:8880/v1', 'free');
  const settings = inUse(home, { baseUrl: 'http://moved.lan:8880/v1' });
  assert.equal(serverCost(settings), 'unknown', 'conservative before anything is settled');
  assert.equal(syncProfiles(settings), true);
  assert.deepEqual([activeProfile(settings).baseUrl, activeProfile(settings).cost], ['http://moved.lan:8880/v1', undefined]);
  const fine = inUse(at('http://home.lan:8880/v1', 'free'));
  assert.equal(syncProfiles(fine), false, 'a free still at its address is left alone');
  assert.equal(settleServerCost(fine.localServerProfiles[0]), false);
});
