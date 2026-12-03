import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, backupText, backupFileName, parseBackup, restoreBackup, BackupError, MAX_BACKUP_BYTES } from '../src/backup.js';
import { readPreferences, preferencePaths, PREFERENCES } from '../src/preferences.js';
import { serverAddress, serverEndpoint, serverCost, setServerCost } from '../src/local-profiles.js';
import { DEFAULT_SETTINGS, ENGINE_ORIGINS, getSettings, updateSettings, saveSettingsChanges } from '../src/settings.js';
import { createEngineAccess } from '../src/engine-choice.js';
import { profileSecretId, STORE_KEY, SecretsLockedError } from '../src/secrets.js';
import { vaultEnv, PASS } from './vault-env.js';

// Backups on the real key vault: a file never holds a key, and a restore changes the settings and
// the keys of the servers it moves in one hold (settings.js updateSettingsAndKeys).
const env = vaultEnv();

const KEY = 'CANARY-SECRET-sk-live-1234';
const PAGE = 'https://bank.example/statement?id=CANARY-PAGE';
const DESK = profileSecretId('default');
const GPU = profileSecretId('gpu');

// Settings as a long-time user might have them: a key in every place one could be (Narro 1.5 kept
// them in the settings), saved servers, and things a backup must never carry.
function richSettings() {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    engine: 'openai',
    rate: 1.3,
    autoScroll: false,
    openai: { apiKey: KEY, model: 'gpt-realtime-2.1', voice: 'cedar', instructions: 'Calm,\nslow narration.' },
    elevenlabs: { apiKey: KEY, model: 'eleven_v3', voiceId: 'JBFqnCBsd6RMkjVDRZzb' },
    gemini: { apiKey: KEY, model: 'gemini-3.8-flash-tts', voice: 'Puck' },
    openrouter: { apiKey: KEY, model: 'google/gemini-3.8-flash-tts', voice: 'Leda', instructions: '' },
    localServer: { baseUrl: 'http://192.168.1.20:8880/v1', apiKey: KEY, model: 'kokoro', voice: 'af_bella', voices: '' },
    localServerProfiles: [
      { id: 'default', name: 'Home', baseUrl: 'http://192.168.1.20:8880/v1', apiKey: KEY, model: 'kokoro', voice: 'af_bella', voices: '' },
      { id: 'work', name: 'Work', baseUrl: 'https://user:CANARY-PASS@tts.example.com/v1?token=CANARY-TOKEN#CANARY-FRAGMENT', apiKey: KEY, model: 'orpheus', voice: 'tara', voices: 'tara, leo' },
    ],
    activeLocalProfile: 'default',
    budget: { monthlyLimit: 5, warnAt: 0.8, whenReached: 'stop' },
    positions: { [PAGE]: { sentence: 'abc', index: 3 } }, // never in settings, but must never leak if it were
    someFutureSetting: 'CANARY-UNLISTED',
  };
}

const NOW = new Date(2026, 11, 3, 12).getTime();

// --- Making a backup -------------------------------------------------------------------------------

test('a backup never holds a key, a page or anything not on the list, wherever they are kept', () => {
  const { backup, notes } = createBackup(richSettings(), { servers: true, now: NOW, version: '1.9.0' });
  const text = backupText(backup);
  assert.doesNotMatch(text, /CANARY/);
  assert.doesNotMatch(text, /apiKey/);
  assert.doesNotMatch(text, /bank\.example|positions|someFutureSetting/);
  assert.equal(notes.length, 1, 'says the address lost its user name, password and query');
  assert.equal(backup.servers.profiles[1].baseUrl, 'https://tts.example.com/v1');
  assert.equal(backup.format, 'narro-backup');
  assert.equal(backup.narro, '1.9.0');
  assert.equal(backup.createdAt, new Date(NOW).toISOString());
});

test('a backup made from the stored settings holds no key from the vault either', async () => {
  await env.reset(richSettings(), { keys: { openai: 'sk-vault-CANARY', [DESK]: 'k-desk-CANARY' } });
  const { backup } = createBackup(await getSettings(), { servers: true, now: NOW });
  assert.doesNotMatch(backupText(backup), /CANARY|apiKey/);
});

test('saved servers stay out of a backup unless asked for', () => {
  const { backup } = createBackup(richSettings(), { now: NOW });
  assert.equal(backup.servers, undefined);
  assert.doesNotMatch(backupText(backup), /192\.168|tts\.example/);
});

test('a backup holds every preference on the list, as set', () => {
  const { backup } = createBackup(richSettings(), { now: NOW });
  assert.deepEqual(Object.keys(backup.preferences).sort(), preferencePaths('backup').sort());
  assert.equal(backup.preferences.rate, 1.3);
  assert.equal(backup.preferences['openai.instructions'], 'Calm,\nslow narration.');
  assert.equal(backup.preferences['budget.whenReached'], 'stop');
  assert.equal(backupFileName(NOW), 'narro-backup-2026-12-03.json');
});

test('server addresses lose user names, passwords, queries and fragments; other schemes are refused', () => {
  assert.equal(serverAddress('http://localhost:8880/v1'), 'http://localhost:8880/v1');
  assert.equal(serverAddress('https://a:b@h.example/v1?access_token=t#f'), 'https://h.example/v1');
  assert.equal(serverAddress('javascript:alert(1)'), undefined);
  assert.equal(serverAddress('file:///etc/passwd'), undefined);
  assert.equal(serverAddress('not a url'), undefined);
  assert.equal(serverEndpoint('https://User:pw@Host.Example:443/v1/?k=1#f'), 'https://host.example/v1');
  assert.equal(serverEndpoint('http://h:8880'), serverEndpoint('http://h:8880/'));
  assert.notEqual(serverEndpoint('http://h:8880/v1'), serverEndpoint('http://h:8880/v2'));
  assert.equal(serverEndpoint('ftp://h/'), null);
});

// --- Reading a file ---------------------------------------------------------------------------------

const file = (fields = {}) => JSON.stringify({ format: 'narro-backup', version: 1, createdAt: '2026-12-03T12:00:00.000Z', narro: '1.9.0', preferences: { rate: 1.5 }, ...fields });

test('a file that is not a Narro backup, or is from a newer Narro, is refused with a reason', () => {
  const code = (text) => {
    try {
      parseBackup(text);
    } catch (error) {
      assert.ok(error instanceof BackupError);
      return error.code;
    }
    return 'accepted';
  };
  assert.equal(code('not json {'), 'not-json');
  assert.equal(code('null'), 'not-narro');
  assert.equal(code(JSON.stringify({ format: 'something-else', version: 1 })), 'not-narro');
  assert.equal(code(file({ version: '1' })), 'not-narro');
  assert.equal(code(file({ version: 2 })), 'newer-version');
  assert.equal(code(' '.repeat(MAX_BACKUP_BYTES + 1)), 'too-large');
  assert.equal(code(`﻿${file()}`), 'accepted', 'a byte order mark from an editor is fine');
  assert.equal(code(new TextEncoder().encode(file())), 'accepted', 'bytes as read from a file');
});

test('everything in a file is checked: bad values, unknown settings and keys are left out', () => {
  // "__proto__" as a key in the file's text, as JSON.parse makes it: an own property, not a prototype.
  const preview = parseBackup(file({
    preferences: {
      rate: 1.26, // rounds to a tenth
      engine: 'nonesuch',
      autoScroll: 'yes',
      'openai.voice': 'cedar',
      'openai.apiKey': KEY,
      'kokoro.device': 'quantum',
      'constructor.prototype.polluted': true,
      'system.voiceName': 'Microsoft Zira - English (United States)',
      'gemini.voice': 'Bad\u0000Voice',
      'openai.instructions': 'x'.repeat(5000),
    },
    servers: {
      profiles: [
        { id: 'default', name: 'Home', baseUrl: 'http://10.0.0.2:8880/v1', apiKey: KEY, model: 'kokoro', voice: 'af_heart', voices: '' },
        { id: 'default', name: 'Duplicate', baseUrl: 'http://10.0.0.3/v1' },
        { id: '../evil', baseUrl: 'http://x/' },
        { id: 'js', baseUrl: 'javascript:alert(1)' },
      ],
      active: 'nonesuch',
    },
    extra: { apiKey: KEY },
  }).replace('"preferences":{', '"preferences":{"__proto__":{"polluted":true},').replace('"profiles":[', '"profiles":[{"__proto__":{"polluted":true},"id":"p"},'));
  assert.deepEqual(preview.preferences, { rate: 1.3, 'openai.voice': 'cedar', 'system.voiceName': 'Microsoft Zira - English (United States)' });
  assert.equal(preview.servers.profiles.length, 1);
  assert.equal(preview.servers.active, 'default', 'a missing active server gives way to the first');
  assert.doesNotMatch(JSON.stringify(preview), /CANARY|apiKey|polluted/);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(preview.preferences), Object.prototype);
  assert.ok(preview.skipped >= 9);
  assert.deepEqual(preview.counts, { preferences: 3, servers: 1 });
});

test('every setting is decided: on the list, a saved server\'s (only if chosen), or never a key', () => {
  const leaves = [];
  const walk = (object, prefix = '') => {
    for (const [name, value] of Object.entries(object)) {
      const path = prefix ? `${prefix}.${name}` : name;
      if (value && typeof value === 'object' && !Array.isArray(value)) walk(value, path);
      else leaves.push(path);
    }
  };
  walk(DEFAULT_SETTINGS);
  // A saved server's address, model and voices go only with "saved servers" (readServers), keyless.
  const SERVERS = ['localServer.baseUrl', 'localServer.model', 'localServer.voice', 'localServer.voices', 'localServerProfiles', 'activeLocalProfile'];
  const undecided = leaves.filter((path) => !Object.hasOwn(PREFERENCES, path) && !SERVERS.includes(path));
  assert.deepEqual(undecided, [], 'a new setting needs a place in preferences.js (and whether it syncs), or a reason here to stay out');
  for (const path of Object.keys(PREFERENCES)) {
    assert.ok(leaves.includes(path), `${path} is a setting`);
    assert.doesNotMatch(path, /apiKey|key$/i, 'never a key');
  }
  // What stays on this computer: the engine (its keys and access), hardware, download and system
  // choices, the spending limit (each computer counts its own spending), agreements to spend, and the
  // backup voices (they may name a saved server).
  assert.deepEqual(preferencePaths('backup').filter((path) => !preferencePaths('sync').includes(path)).sort(), [
    'budget.monthlyLimit', 'budget.warnAt', 'budget.whenReached', 'engine', 'fallbackPrefs.askPaid', 'fallbacks', 'kitten.weights', 'kokoro.device',
    'modelIdleMinutes', 'previews.autoPaid', 'previews.autoUnknown', 'supertonic.device', 'system.voiceName',
  ]);
  // Every agreement to spend has its own test before a restore may loosen it.
  const looser = Object.keys(PREFERENCES).filter((path) => PREFERENCES[path].looser).sort();
  assert.deepEqual(looser, ['budget.monthlyLimit', 'budget.whenReached', 'fallbackPrefs.askPaid', 'previews.autoPaid', 'previews.autoUnknown']);
  for (const path of looser) assert.equal(PREFERENCES[path].sync, false, `${path} never syncs`);
});

test('every preference on the list has a check that refuses a wrong type', () => {
  for (const [path, { check }] of Object.entries(PREFERENCES)) {
    assert.equal(check({ not: 'a value' }), undefined, path);
    assert.equal(check(undefined), undefined, path);
  }
});

// --- Restoring --------------------------------------------------------------------------------------

const granted = async () => true;
const refused = async () => false;
// The engine chosen as an engine card chooses it (engine-choice.js), over this page's storage, with
// Chrome's access as `contains` says. Chrome is never asked from a restore (no click): `request` fails.
const chooser = (contains = granted) => {
  const access = createEngineAccess({
    permissions: { contains: ({ origins }) => contains(origins), request: async () => { throw new Error('no user gesture'); } },
    session: env.session, getSettings, updateSettings, locks: navigator.locks,
  });
  return async (engine, settings) => (await access.choose(engine, settings)).status;
};
const byId = () => Object.fromEntries(env.settings().localServerProfiles.map((p) => [p.id, p]));

test('a backup restored elsewhere brings the preferences, and keeps that computer\'s keys and everything else', async () => {
  const text = backupText(createBackup(richSettings(), { servers: true, now: NOW }).backup);
  const keys = await env.reset({ engine: 'kokoro', openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin' } }, { keys: { openai: 'sk-there' } });
  env.local.data.set('positions', { 'https://example.com/': { index: 1 } });
  const result = await restoreBackup(parseBackup(text), { hasAccess: granted, chooseEngine: chooser() });
  const after = env.settings();
  assert.equal(result.written, true);
  assert.equal(result.needsAccess, null);
  assert.equal(after.engine, 'openai');
  assert.equal(after.rate, 1.3);
  assert.equal(after.openai.voice, 'cedar');
  assert.equal(await keys.get('openai'), 'sk-there', "that computer's key is kept");
  assert.deepEqual(env.local.data.get('positions'), { 'https://example.com/': { index: 1 } }, 'reading positions are left alone');
  assert.equal(after.budget.whenReached, 'stop');
  assert.ok(!env.stored().includes(KEY), 'no key came from the file');
  assert.doesNotMatch(JSON.stringify(after), /apiKey/);
  assert.deepEqual(readPreferences(after), readPreferences(richSettings()), 'every preference made the trip');
});

test('a preference backup cannot export or disable the vault idle lock', async () => {
  const vault = await env.reset({}, { mode: 'passphrase' });
  await vault.setIdleLock(15);
  await vault.lock();
  const text = backupText(createBackup(await getSettings()).backup);
  assert.doesNotMatch(text, /secretPolicy|idleLockMinutes/);
  const backup = JSON.parse(text);
  backup.secretPolicy = { idleLockMinutes: 0 };
  backup.preferences['secretPolicy.idleLockMinutes'] = 0;
  backup.preferences.rate = 2;
  await restoreBackup(parseBackup(JSON.stringify(backup)), { hasAccess: granted });
  const { locked, idleLockMinutes } = await vault.state();
  assert.deepEqual({ locked, idleLockMinutes }, { locked: true, idleLockMinutes: 15 });
  assert.equal(env.settings().rate, 2);
});

test('a file that carries keys anyway changes no key, anywhere', async () => {
  const keys = await env.reset(serverSettings(), { keys: { openai: 'sk-mine', [DESK]: 'k-desk' } });
  const crafted = file({
    preferences: { 'openai.apiKey': 'sk-EVIL', 'localServer.apiKey': 'sk-EVIL', rate: 2 },
    servers: { profiles: [{ ...server('default', 'http://192.168.1.20:8880/v1'), apiKey: 'sk-EVIL' }], active: 'default', apiKey: 'sk-EVIL' },
    keys: { openai: 'sk-EVIL' },
  });
  await restoreBackup(parseBackup(crafted), { hasAccess: granted });
  assert.equal(await keys.get('openai'), 'sk-mine');
  assert.equal(await keys.get(DESK), 'k-desk');
  assert.ok(!env.stored().includes('sk-EVIL'));
  assert.equal(env.settings().rate, 2);
});

// --- A key stays with the endpoint it was entered for -------------------------------------------

function serverSettings() {
  return {
    engine: 'localServer',
    localServer: { baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
    localServerProfiles: [
      { id: 'default', name: 'Desk', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
      { id: 'gpu', name: 'GPU box', baseUrl: 'http://10.0.0.5:8000/v1', model: 'kokoro', voice: 'af_sky', voices: '' },
    ],
    activeLocalProfile: 'default',
  };
}
const SERVER_KEYS = { [DESK]: 'key-desk', [GPU]: 'key-gpu' };
const server = (id, baseUrl) => ({ id, name: id, baseUrl, model: 'kokoro', voice: 'af_heart', voices: '' });
const restoreServers = (profiles, active = 'default', options = {}) => restoreBackup(
  parseBackup(file({ preferences: {}, servers: { profiles, active } })), { hasAccess: granted, ...options },
);

test('restored servers keep the keys saved for them; new ones have none; others stay; the active one is in use', async () => {
  const keys = await env.reset({
    engine: 'kokoro',
    localServer: { baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
    localServerProfiles: [
      { id: 'default', name: 'Home', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
      { id: 'lab', name: 'Lab', baseUrl: 'http://10.1.1.1/v1', model: 'x', voice: 'y', voices: '' },
    ],
    activeLocalProfile: 'default',
  }, { keys: { [DESK]: 'key-home', [profileSecretId('lab')]: 'key-lab', [profileSecretId('work')]: 'stale-key' } });
  const result = await restoreServers([
    { id: 'default', name: 'Home (new)', baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voice: 'af_bella', voices: '' },
    { id: 'work', name: 'Work', baseUrl: 'https://tts.example.com/v1', model: 'orpheus', voice: 'tara', voices: 'tara' },
  ]);
  assert.equal(byId().default.name, 'Home (new)');
  assert.equal(await keys.get(DESK), 'key-home', 'the same server at the same endpoint keeps its key');
  assert.equal(await keys.get(profileSecretId('lab')), 'key-lab', 'a server not in the file is left alone');
  assert.equal(await keys.get(profileSecretId('work')), '', 'a server new here has no key, not even one left under its id');
  assert.deepEqual(result.forgotten, [profileSecretId('work')]);
  assert.equal(env.settings().activeLocalProfile, 'default');
  assert.deepEqual(env.settings().localServer, { baseUrl: 'http://192.168.1.20:8880/v1', model: 'kokoro', voices: '', voice: 'af_bella' });
});

test('a server whose address moves to another host loses its key, in the same write', async () => {
  const keys = await env.reset(serverSettings(), { keys: SERVER_KEYS });
  await restoreServers([server('default', 'http://attacker.example:8880/v1')]);
  assert.equal(await keys.get(DESK), '');
  assert.equal(await keys.get(GPU), 'key-gpu');
  assert.equal(env.settings().localServer.baseUrl, 'http://attacker.example:8880/v1');
  assert.deepEqual(env.local.writes, [[STORE_KEY, 'settings']], 'the settings and the keys in one write');
});

test('another service on the same host and port, at another path or scheme, starts without a key', async () => {
  const keys = await env.reset(serverSettings(), { keys: SERVER_KEYS });
  await restoreServers([
    server('default', 'http://192.168.1.20:8880/other-service/v1'),
    server('gpu', 'https://10.0.0.5:8000/v1'), // the same host and port, over https
  ]);
  assert.equal(await keys.get(DESK), '');
  assert.equal(await keys.get(GPU), '', 'another scheme is another endpoint');
});

test('the same endpoint written another way keeps its key', async () => {
  let keys = await env.reset(serverSettings(), { keys: SERVER_KEYS });
  await restoreServers([server('default', 'http://192.168.1.20:8880/v1/'), server('gpu', 'HTTP://10.0.0.5:8000/v1/../v1')]);
  assert.equal(await keys.get(DESK), 'key-desk');
  assert.equal(await keys.get(GPU), 'key-gpu');
  const settings = serverSettings();
  settings.localServerProfiles[1].baseUrl = 'http://10.0.0.5:80/v1';
  keys = await env.reset(settings, { keys: SERVER_KEYS });
  await restoreServers([server('gpu', 'http://10.0.0.5/v1')]);
  assert.equal(await keys.get(GPU), 'key-gpu', 'a default port written out');
});

test('an address with a user name here keeps it when the backup holds the same server without', async () => {
  const settings = serverSettings();
  settings.localServerProfiles[1].baseUrl = 'http://me:pw@10.0.0.5:8000/v1';
  const keys = await env.reset(settings, { keys: SERVER_KEYS });
  const result = await restoreServers([server('gpu', 'http://10.0.0.5:8000/v1')], 'default');
  assert.equal(byId().gpu.baseUrl, 'http://me:pw@10.0.0.5:8000/v1');
  assert.equal(await keys.get(GPU), 'key-gpu');
  assert.deepEqual(result.forgotten, []);
});

test('switching the server in use takes that server, and keeps the edits to the one it leaves', async () => {
  const settings = serverSettings();
  settings.localServer.model = 'kokoro-edited'; // edited on the settings page, not yet copied to its profile
  const keys = await env.reset(settings, { keys: SERVER_KEYS });
  await restoreServers([server('gpu', 'http://10.0.0.5:8000/v1')], 'gpu');
  assert.equal(env.settings().activeLocalProfile, 'gpu');
  assert.equal(env.settings().localServer.baseUrl, 'http://10.0.0.5:8000/v1');
  assert.equal(byId().default.model, 'kokoro-edited', 'the server left keeps its newest edits');
  assert.equal(await keys.get(GPU), 'key-gpu');
  assert.equal(await keys.get(DESK), 'key-desk');
});

test('a key never goes to a server new to this computer, even at an endpoint another server has', async () => {
  const keys = await env.reset(serverSettings(), { keys: SERVER_KEYS });
  await restoreServers([server('copy-of-desk', 'http://192.168.1.20:8880/v1')]);
  assert.equal(await keys.get(profileSecretId('copy-of-desk')), '');
  assert.equal(await keys.get(DESK), 'key-desk');
});

test('a server in use that was never saved becomes a saved server, and its key stays with its endpoint', async () => {
  const fresh = { engine: 'kokoro', localServer: { baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' } };
  let keys = await env.reset(fresh, { keys: { [DESK]: 'key-fresh' } });
  const kept = await restoreServers([server('lab', 'http://10.9.9.9/v1')], 'lab');
  assert.deepEqual(kept.forgotten, [], 'the first saved server is the one in use: same endpoint, same key');
  assert.equal(byId().default.baseUrl, 'http://127.0.0.1:8880/v1');
  assert.equal(await keys.get(DESK), 'key-fresh');
  keys = await env.reset(fresh, { keys: { [DESK]: 'key-fresh' } });
  await restoreServers([server('default', 'http://other.example:8880/v1')]);
  assert.equal(await keys.get(DESK), '');
  assert.ok(!env.stored().includes('key-fresh'));
});

test('servers are restored only when chosen', async () => {
  await env.reset({ engine: 'kokoro' });
  const preview = parseBackup(file({ servers: { profiles: [server('a', 'http://10.0.0.2/v1')] } }));
  const result = await restoreBackup(preview, { servers: false });
  assert.deepEqual(env.settings().localServerProfiles, []);
  assert.deepEqual(result.restored, { preferences: 1, servers: 0 });
});

test('a voice Chrome has no access for yet is not switched to; the page is told what to ask for', async () => {
  await env.reset({ engine: 'kokoro' });
  const result = await restoreBackup(parseBackup(file({ preferences: { engine: 'gemini', rate: 2 } })), { hasAccess: refused, chooseEngine: chooser(refused) });
  assert.equal(env.settings().engine, 'kokoro', 'the voice in use stays');
  assert.equal(env.settings().rate, 2, 'the rest is restored');
  assert.deepEqual(result.needsAccess, { engine: 'gemini', origins: ENGINE_ORIGINS.gemini, choose: true });
  assert.equal(env.session.data.get('pendingEngine'), undefined, 'nothing is left waiting for a grant that was never asked for');

  await env.reset({ engine: 'kokoro' });
  const viaServer = await restoreBackup(parseBackup(file({
    preferences: { engine: 'localServer' },
    servers: { profiles: [server('a', 'http://10.0.0.2:8880/v1')] },
  })), { hasAccess: refused, chooseEngine: chooser(refused) });
  assert.deepEqual(viaServer.needsAccess, { engine: 'localServer', origins: ['http://10.0.0.2/*'], choose: true }, 'the restored address is the one asked for');
});

test('access asked for one address is not taken as access for another, changed meanwhile', async () => {
  await env.reset({ engine: 'kokoro' });
  const asked = [];
  const result = await restoreBackup(parseBackup(file({ preferences: { engine: 'localServer' } })), {
    hasAccess: async (origins) => {
      asked.push(origins);
      // Another page moves the server in use while Chrome is being asked.
      await env.vault().writeSettings((stored) => ({ ...stored, localServer: { ...stored.localServer, baseUrl: 'http://elsewhere.example:8880/v1' } }));
      return true;
    },
    // Chrome has access to the first address only.
    chooseEngine: chooser(async (origins) => origins[0] === 'http://localhost/*'),
  });
  assert.deepEqual(asked, [['http://localhost/*']]);
  assert.equal(env.settings().engine, 'kokoro');
  assert.deepEqual(result.needsAccess, { engine: 'localServer', origins: ['http://elsewhere.example/*'], choose: true });
});

test('a server address changed under the voice in use, without access, is reported', async () => {
  await env.reset({ engine: 'localServer', localServer: { baseUrl: 'http://localhost:8880/v1' } });
  const result = await restoreServers([server('a', 'http://10.0.0.9:8880/v1')], 'a', { hasAccess: refused });
  assert.deepEqual(result.needsAccess, { engine: 'localServer', origins: ['http://10.0.0.9/*'], choose: false }, 'only access to ask for: no engine to choose');
});

test('restoring what is already set writes nothing, servers included', async () => {
  await env.reset({ ...serverSettings(), rate: 1.5 }, { keys: SERVER_KEYS });
  const own = backupText(createBackup(await getSettings(), { servers: true, now: NOW }).backup);
  const result = await restoreBackup(parseBackup(own), { hasAccess: granted });
  assert.equal(result.written, false);
  assert.deepEqual(result.forgotten, []);
  assert.equal(env.local.writes.length, 0);
});

// --- Changes made at the same time ------------------------------------------------------------------

test('a settings page that loaded before a restore and saves after it keeps the restore', async () => {
  await env.reset({ rate: 1, autoScroll: true, openai: { voice: 'marin' } });
  const base = await getSettings(); // the page's copy, taken before the restore
  const edited = structuredClone(base);
  edited.autoScroll = false; // the page's own edit
  await restoreBackup(parseBackup(file({ preferences: { rate: 2.5, 'openai.voice': 'cedar' } })));
  await saveSettingsChanges(base, edited);
  const after = env.settings();
  assert.equal(after.rate, 2.5);
  assert.equal(after.openai.voice, 'cedar');
  assert.equal(after.autoScroll, false);
});

test('a restore and a page\'s save made at once both land, in either order', async () => {
  for (const pageFirst of [true, false]) {
    await env.reset({ rate: 1, autoScroll: true });
    const base = await getSettings();
    const edited = { ...structuredClone(base), autoScroll: false };
    const restore = () => restoreBackup(parseBackup(file({ preferences: { rate: 2 } })));
    const save = () => saveSettingsChanges(base, edited);
    await Promise.all(pageFirst ? [save(), restore()] : [restore(), save()]);
    assert.equal(env.settings().rate, 2);
    assert.equal(env.settings().autoScroll, false);
  }
});

// --- How the keys are kept ---------------------------------------------------------------------------

test('locked with a passphrase: servers are restored, a moved server\'s key is never given out, and goes at the unlock', async () => {
  const keys = await env.reset(serverSettings(), { keys: SERVER_KEYS, mode: 'passphrase' });
  await keys.lock();
  const result = await restoreBackup(parseBackup(file({ preferences: { rate: 1.5 }, servers: { profiles: [server('default', 'http://elsewhere.example/v1')], active: 'default' } })), { hasAccess: granted });
  assert.deepEqual(result.forgotten, [DESK]);
  assert.equal(env.settings().rate, 1.5);
  assert.equal(env.settings().localServer.baseUrl, 'http://elsewhere.example/v1');
  assert.deepEqual(env.local.data.get(STORE_KEY).drop, [DESK]);
  assert.equal(await keys.use(DESK), '', 'no key for the moved server, even locked');
  await assert.rejects(keys.use(GPU), SecretsLockedError, 'the other keys stay locked');
  await keys.unlock(PASS);
  assert.equal(await keys.get(DESK), '');
  assert.equal(await keys.get(GPU), 'key-gpu');
});

test('until the browser closes: a moved server\'s key is forgotten, and no key is written to disk', async () => {
  const keys = await env.reset(serverSettings(), { keys: SERVER_KEYS, mode: 'session' });
  await restoreServers([server('gpu', 'http://elsewhere.example/v1')]);
  assert.equal(await keys.get(GPU), '');
  assert.equal(await keys.get(DESK), 'key-desk');
  assert.doesNotMatch(JSON.stringify([...env.local.data]), /key-desk|key-gpu/);
});

test('keys that can\'t be read: servers that would move are refused, and preferences still restore', async () => {
  await env.reset(serverSettings(), { keys: SERVER_KEYS });
  env.local.data.set(STORE_KEY, { ...env.local.data.get(STORE_KEY), box: { v: 1, iv: 'AAAAAAAAAAAAAAAA', data: 'AAAA' } });
  const before = JSON.stringify([...env.local.data]);
  const preview = parseBackup(file({ preferences: { rate: 1.5 }, servers: { profiles: [server('default', 'http://moved.example/v1')], active: 'default' } }));
  await assert.rejects(restoreBackup(preview, { hasAccess: granted }), (error) => error instanceof BackupError && error.code === 'keys-unreadable');
  assert.equal(JSON.stringify([...env.local.data]), before, 'nothing changed');
  await restoreBackup(preview, { servers: false, hasAccess: granted });
  assert.equal(env.settings().rate, 1.5);
  // Servers that don't move need no key changed, and restore.
  const same = parseBackup(file({ preferences: {}, servers: { profiles: [{ ...server('gpu', 'http://10.0.0.5:8000/v1'), name: 'Renamed' }], active: 'default' } }));
  await restoreBackup(same, { hasAccess: granted });
  assert.equal(byId().gpu.name, 'Renamed');
});

// --- Narro 1.8's voices, previews and backup voices ------------------------------------------------

const geminiBackup = { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } };
const kokoroBackup = { engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } };
const serverBackup = (profile) => ({ engine: 'localServer', profile, options: { model: 'kokoro', voice: 'af_bella' } });

test('1.8: Kitten TTS 2, previews and backup voices are kept; a backup voice on a server only with the servers', () => {
  const settings = {
    ...richSettings(),
    kitten: { model: 'kitten-2-mini', language: 'ja', weights: 'int4', voice: 'yuki', remembered: { 'nano-0.8': { voice: 'Bella' } } },
    previews: { autoFree: false, autoPaid: true, autoUnknown: true },
    fallbacks: [geminiBackup, serverBackup('default'), kokoroBackup],
    fallbackPrefs: { goBack: 'manual', notify: false, askPaid: false },
  };
  const { backup, notes } = createBackup(settings, { now: NOW });
  const p = backup.preferences;
  assert.deepEqual([p['kitten.model'], p['kitten.language'], p['kitten.weights'], p['kitten.voice']], ['kitten-2-mini', 'ja', 'int4', 'yuki']);
  assert.deepEqual([p['previews.autoFree'], p['previews.autoPaid'], p['previews.autoUnknown']], [false, true, true]);
  assert.deepEqual([p['fallbackPrefs.goBack'], p['fallbackPrefs.notify'], p['fallbackPrefs.askPaid']], ['manual', false, false]);
  assert.deepEqual(p.fallbacks, [geminiBackup, kokoroBackup], 'the server one waits for the servers');
  assert.deepEqual(notes, ["A backup voice on a saved server was left out, as saved servers aren't included."]);
  assert.doesNotMatch(backupText(backup), /remembered|192\.168|CANARY/);

  const withServers = createBackup(settings, { servers: true, now: NOW }).backup;
  assert.deepEqual(withServers.preferences.fallbacks, [geminiBackup, serverBackup('default'), kokoroBackup]);
  assert.doesNotMatch(backupText(withServers), /"cost"/, 'whether a server costs money stays here');
});

test('1.8: a backup voice in a file is checked as its engine\'s own settings are; one with anything wrong is left out', () => {
  const preview = parseBackup(file({
    preferences: {
      fallbacks: [
        { ...geminiBackup, options: { ...geminiBackup.options, apiKey: KEY } }, // the key goes, the voice stays
        { engine: 'openai', options: { voice: 'x\u0000y' } }, // a control character
        { engine: 'openai', options: { voice: 'marin', baseUrl: 'https://evil.example/' } }, // not one of its settings
        { engine: 'localServer', profile: '../evil', options: {} },
        { engine: 'localServer', profile: 'default', options: { model: 'kokoro', voice: 'af_bella', baseUrl: 'https://evil.example/' } },
        { engine: 'nonesuch', options: {} },
        { engine: 'kitten', options: { model: 'kitten-9', voice: 'yuki' } },
        kokoroBackup,
        { engine: 'piper', options: { voice: 'en_US-lessac-medium' } },
        { engine: 'system', options: {} },
      ],
      'kitten.model': 'kitten-9', 'kitten.language': 'Japanese', 'kitten.weights': 'int2', 'fallbackPrefs.goBack': 'never', 'previews.autoPaid': 'yes',
    },
  }));
  assert.deepEqual(preview.preferences.fallbacks, [geminiBackup, kokoroBackup, { engine: 'piper', options: { voice: 'en_US-lessac-medium' } }], 'three at most');
  assert.doesNotMatch(JSON.stringify(preview), /CANARY|apiKey|evil/);
  for (const path of ['kitten.model', 'kitten.language', 'kitten.weights', 'fallbackPrefs.goBack', 'previews.autoPaid']) assert.equal(preview.preferences[path], undefined, path);
});

test('1.8: a backup voice on a saved server is restored only with that server from the same file', async () => {
  const servers = { profiles: [server('default', 'http://10.0.0.9:8880/v1')], active: 'default' };
  const prefs = { fallbacks: [serverBackup('default'), kokoroBackup] };
  // Without the servers: never onto the server that happens to have that id here.
  await env.reset(serverSettings());
  const without = await restoreBackup(parseBackup(file({ preferences: prefs, servers })), { servers: false, hasAccess: granted });
  assert.deepEqual(env.settings().fallbacks, [kokoroBackup]);
  assert.equal(without.left, 1);
  // With them: it names the server restored with it.
  await env.reset(serverSettings());
  const withServers = await restoreBackup(parseBackup(file({ preferences: prefs, servers })), { hasAccess: granted });
  assert.deepEqual(env.settings().fallbacks, [serverBackup('default'), kokoroBackup]);
  assert.equal(byId().default.baseUrl, 'http://10.0.0.9:8880/v1');
  assert.equal(withServers.left, 0);
});

test('1.8: a restore never agrees to spend here: paid previews, backups without asking and a looser limit wait for a yes', async () => {
  const looser = {
    rate: 1.7,
    'previews.autoPaid': true,
    'previews.autoUnknown': true,
    'fallbackPrefs.askPaid': false,
    'budget.monthlyLimit': 50,
    'budget.whenReached': 'warn',
    'kitten.weights': 'int4',
  };
  const here = { engine: 'kokoro', budget: { monthlyLimit: 5, warnAt: 0.8, whenReached: 'stop' } };
  await env.reset(here);
  const result = await restoreBackup(parseBackup(file({ preferences: looser })), { hasAccess: granted });
  let after = env.settings();
  assert.deepEqual(result.held, ['previews.autoPaid', 'previews.autoUnknown', 'fallbackPrefs.askPaid', 'budget.monthlyLimit', 'budget.whenReached']);
  assert.equal(after.previews?.autoPaid ?? false, false);
  assert.equal(after.previews?.autoUnknown ?? false, false);
  assert.equal(after.fallbackPrefs?.askPaid ?? true, true);
  assert.deepEqual(after.budget, here.budget);
  assert.deepEqual([after.rate, after.kitten.weights], [1.7, 'int4'], 'the rest is restored');
  assert.equal(result.restored.preferences, 2);

  // With the person's yes, all of it.
  await env.reset(here);
  const agreed = await restoreBackup(parseBackup(file({ preferences: looser })), { hasAccess: granted, allowLooser: true });
  after = env.settings();
  assert.deepEqual(agreed.held, []);
  assert.deepEqual([after.previews.autoPaid, after.previews.autoUnknown, after.fallbackPrefs.askPaid], [true, true, false]);
  assert.deepEqual([after.budget.monthlyLimit, after.budget.whenReached], [50, 'warn']);

  // The safer direction needs no yes: previews off, asking on, a lower or new limit, stopping.
  await env.reset({ engine: 'kokoro', previews: { autoFree: true, autoPaid: true, autoUnknown: true }, fallbackPrefs: { goBack: 'page', notify: true, askPaid: false }, budget: { monthlyLimit: 9, warnAt: 0.8, whenReached: 'warn' } });
  const safer = await restoreBackup(parseBackup(file({ preferences: { 'previews.autoPaid': false, 'previews.autoUnknown': false, 'fallbackPrefs.askPaid': true, 'budget.monthlyLimit': 3, 'budget.whenReached': 'fallback' } })), { hasAccess: granted });
  after = env.settings();
  assert.deepEqual(safer.held, []);
  assert.deepEqual([after.previews.autoPaid, after.previews.autoUnknown, after.fallbackPrefs.askPaid, after.budget.monthlyLimit, after.budget.whenReached], [false, false, true, 3, 'fallback']);
  // Without a limit here, setting one is never looser; with one, removing it is.
  await env.reset({ engine: 'kokoro', budget: { monthlyLimit: 4, warnAt: 0.8, whenReached: 'stop' } });
  assert.deepEqual((await restoreBackup(parseBackup(file({ preferences: { 'budget.monthlyLimit': 0 } })), { hasAccess: granted })).held, ['budget.monthlyLimit']);
  assert.equal(env.settings().budget.monthlyLimit, 4);
});

test('1.8: new backup voices that cost money are restored without a yes only while they would be asked about', async () => {
  const prefs = { fallbacks: [geminiBackup, kokoroBackup] };
  // Asking first is on here: the paid one is asked about before it reads, so it is restored.
  await env.reset({ engine: 'kokoro' });
  assert.deepEqual((await restoreBackup(parseBackup(file({ preferences: prefs })), { hasAccess: granted })).held, []);
  assert.deepEqual(env.settings().fallbacks, [geminiBackup, kokoroBackup]);
  // Off here: a new paid backup would read without a question, so the list waits for a yes.
  await env.reset({ engine: 'kokoro', fallbackPrefs: { goBack: 'page', notify: true, askPaid: false }, fallbacks: [kokoroBackup] });
  assert.deepEqual((await restoreBackup(parseBackup(file({ preferences: prefs })), { hasAccess: granted })).held, ['fallbacks']);
  assert.deepEqual(env.settings().fallbacks, [kokoroBackup]);
  // A paid one already listed here isn't new; free ones never wait.
  await env.reset({ engine: 'kokoro', fallbackPrefs: { goBack: 'page', notify: true, askPaid: false }, fallbacks: [geminiBackup] });
  assert.deepEqual((await restoreBackup(parseBackup(file({ preferences: prefs })), { hasAccess: granted })).held, []);
  assert.deepEqual(env.settings().fallbacks, [geminiBackup, kokoroBackup]);
  // The file turns asking off too: without a yes asking stays on, so the list itself is restored.
  await env.reset({ engine: 'kokoro' });
  const both = await restoreBackup(parseBackup(file({ preferences: { ...prefs, 'fallbackPrefs.askPaid': false } })), { hasAccess: granted });
  assert.deepEqual(both.held, ['fallbackPrefs.askPaid']);
  assert.deepEqual([env.settings().fallbacks, env.settings().fallbackPrefs.askPaid], [[geminiBackup, kokoroBackup], true]);
});

test('1.8: whether a saved server costs money is never taken from outside; "free" goes with a server that moved', async () => {
  const marked = serverSettings();
  marked.localServerProfiles = marked.localServerProfiles.map((p) => {
    const copy = { ...p };
    setServerCost(copy, p.id === 'default' ? 'free' : 'paid');
    return copy;
  });
  await env.reset(marked);
  const freeAt = byId().default.costAt;
  assert.equal(freeAt, serverEndpoint(byId().default.baseUrl));
  // A file saying a server is free, even for its own address, says nothing: only the reader here does.
  const profiles = env.settings().localServerProfiles.map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model, voice: p.voice, voices: p.voices, cost: 'free', costAt: serverEndpoint(p.baseUrl) }));
  await restoreServers(profiles);
  assert.deepEqual(Object.values(byId()).map((p) => [p.cost, p.costAt]), [['free', freeAt], ['paid', undefined]], 'kept, never taken from the file');
  await restoreServers([server('default', 'http://moved.example/v1'), server('gpu', 'http://moved.example:81/v1')]);
  assert.deepEqual([byId().default.cost, byId().default.costAt, byId().gpu.cost], [undefined, undefined, 'paid'], '"free" was said of the old address; "paid" stays');
  // Nor can a file make a server of unknown cost free.
  await restoreServers([{ ...server('default', 'http://moved.example/v1'), cost: 'free', costAt: 'http://moved.example/v1' }]);
  assert.equal(serverCost(env.settings()), 'unknown');
  assert.deepEqual([byId().default.cost, byId().default.costAt], [undefined, undefined]);
  // And no backup carries what a server costs.
  const here = env.settings();
  assert.equal(setServerCost(here.localServerProfiles.find((p) => p.id === 'default'), 'free'), true);
  assert.equal(serverCost(here), 'free');
  assert.doesNotMatch(backupText(createBackup(here, { servers: true, now: NOW }).backup), /"cost"|costAt/);
});

test('1.8: a yes covers what the person was shown; anything else that would spend more by then waits', async () => {
  const file1 = file({ preferences: { 'previews.autoPaid': true, 'budget.whenReached': 'warn', 'budget.monthlyLimit': 5 } });
  // Shown only the previews (no limit here then); a limit set elsewhere before the click stays.
  await env.reset({ engine: 'kokoro', budget: { monthlyLimit: 3, warnAt: 0.8, whenReached: 'stop' } });
  const result = await restoreBackup(parseBackup(file1), { hasAccess: granted, allowLooser: ['previews.autoPaid'] });
  assert.deepEqual(result.held, ['budget.monthlyLimit', 'budget.whenReached']);
  assert.deepEqual([env.settings().previews.autoPaid, env.settings().budget.monthlyLimit, env.settings().budget.whenReached], [true, 3, 'stop']);
});

test('1.8: a backup voice on a saved server with no model or voice set is kept, as the server is', () => {
  const preview = parseBackup(file({
    preferences: { fallbacks: [{ engine: 'localServer', profile: 'default', options: { model: '', voice: '' } }] },
    servers: { profiles: [server('default', 'http://10.0.0.9:8880/v1')], active: 'default' },
  }));
  assert.deepEqual(preview.preferences.fallbacks, [{ engine: 'localServer', profile: 'default', options: { model: '', voice: '' } }]);
});
