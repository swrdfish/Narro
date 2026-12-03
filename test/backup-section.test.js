import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { vaultEnv, PASS as VAULT_PASS } from './vault-env.js';
import { DEFAULT_SETTINGS, getSettings, updateSettings, PENDING_ENGINE_KEY } from '../src/settings.js';
import { profileSecretId } from '../src/secrets.js';
import { mountBackups, backupsSection } from '../src/backup-section.js';
import { createBackup, backupText } from '../src/backup.js';
import { SYNC_ITEM, SYNC_STATE_KEY } from '../src/pref-sync.js';

// The backups section mounted into a bare panel, given only what a settings page gives a section
// (settings-sections.js), over the real settings and key vault. Every key here is made up.
const env = vaultEnv();
const KEY = 'CANARY-SECRET-sk-ui-1234';
const SERVER_KEY = 'CANARY-SERVER-KEY-ui-5678';
const FILE_PASS = 'file passphrase 42';
const DESK = profileSecretId('default');
const NOW = new Date(2026, 11, 3, 12).getTime();
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const fire = (node, type = 'change') => node.dispatchEvent(new node.ownerDocument.defaultView.Event(type));

const settings = () => ({
  ...structuredClone(DEFAULT_SETTINGS),
  engine: 'openai',
  rate: 1.3,
  localServer: { baseUrl: 'http://user:CANARY-PASS@192.168.1.20:8880/v1?token=CANARY-TOKEN', model: 'kokoro', voice: 'af_heart', voices: '' },
  localServerProfiles: [
    { id: 'default', name: 'Desk', baseUrl: 'http://user:CANARY-PASS@192.168.1.20:8880/v1?token=CANARY-TOKEN', model: 'kokoro', voice: 'af_heart', voices: '' },
  ],
  activeLocalProfile: 'default',
});

beforeEach(() => env.reset(settings(), { keys: { openai: KEY, [DESK]: SERVER_KEY } }));

// chrome.storage.sync that counts every use, to show it's left alone while sync is off.
function countedSync() {
  const calls = [];
  const area = new Proxy(env.sync, {
    get(target, name) {
      const value = target[name];
      if (typeof value !== 'function' || !['get', 'set', 'remove'].includes(name)) return value;
      return (...args) => {
        calls.push(name);
        return value.apply(target, args);
      };
    },
  });
  return { area, calls };
}

async function fixture({ permissions } = {}) {
  const { window } = new JSDOM('<!doctype html><html><head></head><body><main><section id="section-backups"></section></main></body></html>', {
    url: 'chrome-extension://narro-test/options.html', pretendToBeVisual: true,
  });
  const panel = window.document.getElementById('section-backups');
  const downloads = [];
  const statuses = [];
  const requests = [];
  const sync = countedSync();
  const access = {
    contains: async () => true,
    request: async ({ origins }) => {
      requests.push(origins);
      return true;
    },
    ...permissions,
  };
  const context = { getSettings, updateSettings, setStatus: (text, isError) => statuses.push({ text, isError }) };
  const section = mountBackups(panel, context, {
    sync: sync.area, permissions: access, now: () => NOW, version: '1.9.0', keyFileIterations: 1_000,
    download: (name, text, type) => downloads.push({ name, text, type }),
  });
  await section.ready;
  const $ = (selector) => panel.querySelector(selector);
  const byId = (name) => window.document.getElementById(`section-backups-${name}`);
  // A click, and the wait for what it started (a busy button) to finish.
  const click = async (selector) => {
    const button = $(selector);
    button.click();
    const end = Date.now() + 10_000;
    while (button.hasAttribute('aria-busy') && Date.now() < end) await wait(5);
    await wait(20);
  };
  // A file chosen in a file field.
  const choose = async (input, text, name = 'file.json') => {
    Object.defineProperty(input, 'files', { value: [new window.File([text], name, { type: 'application/json' })], configurable: true });
    input.dispatchEvent(new window.Event('change'));
    await wait();
  };
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new window.Event('input'));
  };
  return { window, panel, $, byId, click, choose, type, downloads, statuses, requests, sync, section };
}

const backupFile = (changes, { servers = false } = {}) => backupText(createBackup({ ...settings(), ...changes }, { servers, now: NOW, version: '1.9.0' }).backup);

test('mounts into an empty panel with only the page\'s context, and leaves Chrome sync alone while sync is off', async () => {
  const { window, panel, byId, sync } = await fixture();
  assert.ok(panel.classList.contains('data-section'));
  assert.equal(panel.querySelector('h2').textContent, 'Backups and sync');
  for (const node of panel.querySelectorAll('[id]')) assert.ok(node.id.startsWith('section-backups-'), `#${node.id} is named after its panel`);
  assert.equal(byId('sync-on').checked, false);
  assert.equal(byId('backupServers').checked, false, 'servers are left out unless chosen');
  assert.equal(byId('keysServers').checked, false);
  assert.equal(panel.querySelector('details').open, false, 'the keys file stays folded away');
  assert.deepEqual(sync.calls, [], 'chrome.storage.sync is never read or written while sync is off');
  assert.ok(window.document.getElementById('narro-data-sections-style'));
  assert.deepEqual({ id: backupsSection.id, label: backupsSection.label, icon: backupsSection.icon }, { id: 'backups', label: 'Backups & sync', icon: 'download' });
});

test('a backup holds preferences only unless servers are chosen, and never a key or credential', async () => {
  const { click, byId, downloads, $ } = await fixture();
  await click('[data-action="backup"]');
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'narro-backup-2026-12-03.json');
  assert.doesNotMatch(downloads[0].text, /CANARY|apiKey/);
  assert.equal(JSON.parse(downloads[0].text).servers, undefined);
  assert.match($('[role=status]').textContent, /^Downloaded a backup of \d+ preferences\.$/);
  byId('backupServers').checked = true;
  await click('[data-action="backup"]');
  const withServers = JSON.parse(downloads[1].text);
  assert.equal(withServers.servers.profiles[0].baseUrl, 'http://192.168.1.20:8880/v1');
  assert.doesNotMatch(downloads[1].text, /CANARY|apiKey/);
});

test('restore: shows what a file holds, changes nothing until Restore, then only what it restores', async () => {
  const { byId, $, choose, click } = await fixture();
  await updateSettings((s) => { s.autoScroll = false; }); // a setting the file leaves as it is here
  await choose(byId('restore-file'), backupFile({ rate: 2, openai: { ...DEFAULT_SETTINGS.openai, voice: 'marin' } }));
  const preview = $('.ds-panel[aria-labelledby="section-backups-preview-title"]');
  assert.equal(preview.hidden, false);
  assert.equal(byId('preview-title').textContent, 'Backup from 3 December 2026');
  assert.equal(byId('restore-servers').checked, false);
  assert.equal(env.settings().rate, 1.3, 'nothing changed yet');
  await click('[data-action="restore"]');
  assert.equal(env.settings().rate, 2);
  assert.equal(env.settings().openai.voice, 'marin');
  assert.equal(preview.hidden, true);
  assert.match($('.ds-status[role=status]:not(:empty)').textContent, /^Restored \d+ preferences\.$/);
  assert.equal(await env.vault().get('openai'), KEY, 'keys stay');
  assert.equal(await env.vault().get(DESK), SERVER_KEY);
});

test('restoring a backup of these same settings says nothing needed changing, and writes nothing', async () => {
  const { byId, choose, click, $ } = await fixture();
  const own = backupText(createBackup(await getSettings(), { servers: true, now: NOW }).backup);
  const writes = env.local.writes.length;
  await choose(byId('restore-file'), own);
  byId('restore-servers').checked = true;
  await click('[data-action="restore"]');
  assert.equal(env.local.writes.length, writes);
  assert.equal($('[data-action="restore"]').closest('.ds-group').querySelector('.ds-status').textContent, 'Nothing needed changing.');
  assert.equal(await env.vault().get(DESK), SERVER_KEY, 'the same server, at its own address, keeps its key');
});

test('a keys file, or a file that is no backup, is refused before anything is shown', async () => {
  const { byId, choose, $ } = await fixture();
  await choose(byId('restore-file'), JSON.stringify({ format: 'narro-keys', version: 1 }));
  assert.match(byId('restoreError').textContent, /a file of API keys, not a backup/);
  await choose(byId('restore-file'), 'not json');
  assert.match(byId('restoreError').textContent, /isn't a Narro backup/);
  assert.equal($('.ds-panel[aria-labelledby="section-backups-preview-title"]').hidden, true);
});

// Chrome's host access as a profile has it: given by `request` (answered with `answer`), and what
// `contains` then reports.
function hostAccess(answer = async () => true) {
  const allowed = new Set();
  const asked = [];
  return {
    asked,
    permissions: {
      contains: async ({ origins }) => origins.every((o) => allowed.has(o)),
      request: async ({ origins }) => {
        asked.push(origins);
        const given = await answer(origins);
        if (given) origins.forEach((o) => allowed.add(o));
        return given;
      },
    },
  };
}

test('a restored voice without host access isn\'t switched to: its button chooses it as an engine card would', async () => {
  const chrome = hostAccess();
  const { byId, choose, click } = await fixture({ permissions: chrome.permissions });
  await updateSettings((s) => { s.engine = 'kokoro'; });
  await choose(byId('restore-file'), backupFile({ engine: 'elevenlabs' }));
  await click('[data-action="restore"]');
  assert.equal(env.settings().engine, 'kokoro', 'the voice in use stays');
  assert.equal(chrome.asked.length, 0, 'Chrome is asked only from a click');
  const ask = byId('restore-file').closest('.ds-group').querySelector('.ds-access');
  assert.equal(ask.hidden, false);
  assert.equal(ask.textContent, 'Allow access to ElevenLabs');
  ask.click();
  await wait(60);
  assert.equal(chrome.asked.length, 1);
  assert.equal(env.settings().engine, 'elevenlabs', 'chosen once access is given');
  const slot = (await env.session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY];
  assert.equal(slot.v, 1, 'the choice is engine-choice.js\'s record, not a bare engine name');
  assert.equal(slot.done, 'applied');
  assert.equal(ask.hidden, true);
  assert.equal(byId('restoreStatus').textContent, 'Access given. Narro now reads with ElevenLabs.');
});

test('a restored voice\'s access refused, or another voice chosen while Chrome asks: the voice in use stays', async () => {
  // Refused.
  const refusing = hostAccess(async () => false);
  let page = await fixture({ permissions: refusing.permissions });
  await updateSettings((s) => { s.engine = 'kokoro'; });
  await page.choose(page.byId('restore-file'), backupFile({ engine: 'elevenlabs' }));
  await page.click('[data-action="restore"]');
  let ask = page.byId('restore-file').closest('.ds-group').querySelector('.ds-access');
  ask.click();
  await wait(60);
  assert.equal(env.settings().engine, 'kokoro');
  assert.equal((await env.session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY].done, 'denied');
  assert.equal(ask.hidden, false, 'still there to ask again');
  assert.equal(page.byId('restoreStatus').textContent, 'Access not given. Narro keeps the voice it was using.');
  page.section.destroy();

  // Another voice chosen elsewhere (an engine card, the popup) while Chrome's prompt is open.
  const slow = hostAccess(async () => {
    await updateSettings((s) => { s.engine = 'openai'; });
    return true;
  });
  await env.reset(settings(), { keys: { openai: KEY } });
  await updateSettings((s) => { s.engine = 'kokoro'; });
  page = await fixture({ permissions: slow.permissions });
  await page.choose(page.byId('restore-file'), backupFile({ engine: 'elevenlabs' }));
  await page.click('[data-action="restore"]');
  ask = page.byId('restore-file').closest('.ds-group').querySelector('.ds-access');
  ask.click();
  await wait(60);
  assert.equal(env.settings().engine, 'openai', 'the latest choice wins');
  assert.equal((await env.session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY].done, 'superseded');
  assert.equal(page.byId('restoreStatus').textContent, 'Another voice was chosen meanwhile, so Narro keeps that one.');
});

test('locked with a passphrase: preferences restore; a server moved by the file is restored and its key goes', async () => {
  await env.reset(settings(), { keys: { openai: KEY, [DESK]: SERVER_KEY }, mode: 'passphrase' });
  await env.vault().lock();
  const { byId, choose, click, $ } = await fixture();
  const moved = backupFile({
    localServer: { ...settings().localServer, baseUrl: 'http://10.9.9.9:8880/v1' },
    localServerProfiles: [{ ...settings().localServerProfiles[0], baseUrl: 'http://10.9.9.9:8880/v1' }],
  }, { servers: true });
  await choose(byId('restore-file'), moved);
  byId('restore-servers').checked = true;
  fire(byId('restore-servers'));
  await click('[data-action="restore"]');
  assert.equal(byId('restoreError').textContent, '');
  assert.equal(env.settings().localServerProfiles[0].baseUrl, 'http://10.9.9.9:8880/v1');
  assert.match($('[data-action="restore"]').closest('.ds-group').querySelector('.ds-status').textContent, /1 server key went with a server whose address changed\./);
  const vault = env.vault();
  await vault.unlock(VAULT_PASS);
  assert.equal(await vault.get(DESK), '', 'the moved server\'s key is gone once unlocked');
  assert.equal(await vault.get('openai'), KEY);
});

test('sync: turned on here, then off, forgetting the synced copy only when asked', async () => {
  const { byId, click, sync, $ } = await fixture();
  byId('sync-on').checked = true;
  fire(byId('sync-on'));
  await wait(80);
  assert.equal(byId('sync-on').checked, true);
  assert.equal(byId('sync-servers').closest('label').hidden, false);
  assert.ok(env.sync.data.get(SYNC_ITEM), 'this computer\'s preferences are sent');
  assert.doesNotMatch(JSON.stringify(env.sync.data.get(SYNC_ITEM)), /CANARY|apiKey/);
  assert.match(byId('syncStatus').textContent, /^On\. In step since/);
  // Off, keeping the synced copy.
  byId('sync-on').checked = false;
  fire(byId('sync-on'));
  assert.equal(byId('sync-on').checked, true, 'on until confirmed');
  await click('[data-action="sync-off"]');
  assert.equal(byId('sync-on').checked, false);
  assert.ok(env.sync.data.get(SYNC_ITEM));
  assert.equal(byId('syncStatus').textContent, 'Sync is off on this computer.');
  // On again, and off forgetting it.
  byId('sync-on').checked = true;
  fire(byId('sync-on'));
  await wait(80);
  byId('sync-on').checked = false;
  fire(byId('sync-on'));
  byId('forget').checked = true;
  await click('[data-action="sync-off"]');
  assert.equal(env.sync.data.get(SYNC_ITEM), undefined);
  assert.equal(byId('syncStatus').textContent, 'Sync is off, and the synced copy is deleted.');
  assert.ok(sync.calls.length > 0);
});

test('sync: preferences already synced from another computer ask which to keep', async () => {
  // Another computer's copy, with a different speed.
  env.sync.data.set(SYNC_ITEM, { v: 1, at: NOW - 60_000, prefs: { rate: 2.5 } });
  const { byId, click, $ } = await fixture();
  byId('sync-on').checked = true;
  fire(byId('sync-on'));
  await wait(80);
  const ask = $('[data-action="sync-take"]').closest('.ds-panel');
  assert.equal(ask.hidden, false);
  assert.match(ask.textContent, /The synced copy has 1 preference/);
  assert.equal(byId('sync-on').checked, false, 'not on until chosen');
  await click('[data-action="sync-take"]');
  assert.equal(ask.hidden, true);
  assert.equal(env.settings().rate, 2.5);
  assert.equal(byId('sync-on').checked, true);
  assert.equal((await env.local.get(SYNC_STATE_KEY))[SYNC_STATE_KEY].enabled, true);
});

test('keys file: passphrases must match; the file is encrypted; the fields are emptied and hidden once used', async () => {
  const { byId, click, downloads, panel } = await fixture();
  panel.querySelector('details').open = true;
  byId('keys-pass').value = FILE_PASS;
  byId('keys-pass2').value = `${FILE_PASS}x`;
  await click('[data-action="keys-export"]');
  assert.equal(byId('exportError').textContent, "The passphrases don't match.");
  assert.equal(downloads.length, 0);
  byId('keys-pass2').value = FILE_PASS;
  // Shown, then hidden again once used.
  byId('keys-pass').nextElementSibling.click();
  assert.equal(byId('keys-pass').type, 'text');
  byId('keysServers').checked = true;
  await click('[data-action="keys-export"]');
  assert.equal(byId('exportError').textContent, '');
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'narro-keys-2026-12-03.json');
  assert.doesNotMatch(downloads[0].text, /CANARY|192\.168|sk-/);
  assert.equal(byId('keys-pass').value, '');
  assert.equal(byId('keys-pass2').value, '');
  assert.equal(byId('keys-pass').type, 'password');
  assert.equal(byId('exportStatus').textContent, 'Downloaded 1 API key and 1 server key, encrypted. Keep the file and its passphrase apart.');
});

test('keys file: imported on a fresh computer, each key goes where it belongs; a wrong passphrase changes nothing', async () => {
  const exporter = await fixture();
  exporter.byId('keys-pass').value = FILE_PASS;
  exporter.byId('keys-pass2').value = FILE_PASS;
  exporter.byId('keysServers').checked = true;
  await exporter.click('[data-action="keys-export"]', 2500);
  const file = exporter.downloads[0].text;
  // A fresh computer with the same saved server (at its address without credentials) and no keys.
  await env.reset({ ...settings(), localServer: { ...settings().localServer, baseUrl: 'http://192.168.1.20:8880/v1' }, localServerProfiles: [{ ...settings().localServerProfiles[0], id: 'desk2', baseUrl: 'http://192.168.1.20:8880/v1' }], activeLocalProfile: 'desk2' });
  const { byId, choose, click } = await fixture();
  await choose(byId('keys-file'), file, 'narro-keys.json');
  byId('import-pass').value = 'not the passphrase';
  const before = env.stored();
  await click('[data-action="keys-import"]');
  assert.match(byId('importError').textContent, /doesn't open this file/);
  assert.equal(env.stored(), before, 'nothing changed');
  byId('import-pass').value = FILE_PASS;
  await click('[data-action="keys-import"]');
  assert.equal(byId('importError').textContent, '');
  assert.equal(byId('importStatus').textContent, 'Imported 1 API key and 1 server key.');
  const vault = env.vault();
  assert.equal(await vault.get('openai'), KEY);
  assert.equal(await vault.get(profileSecretId('desk2')), SERVER_KEY, 'the server at the same address, whatever its id');
  assert.equal(byId('import-pass').value, '');
  assert.ok(!env.stored().includes(KEY), 'and no key is readable in storage');
});

test('keys file: while the keys are locked, export and import say so and change nothing', async () => {
  await env.reset(settings(), { keys: { openai: KEY }, mode: 'passphrase' });
  await env.vault().lock();
  const { byId, choose, click } = await fixture();
  byId('keys-pass').value = FILE_PASS;
  byId('keys-pass2').value = FILE_PASS;
  await click('[data-action="keys-export"]');
  assert.equal(byId('exportError').textContent, 'Your API keys are locked. Unlock them first.');
  assert.equal(byId('keys-pass').value, FILE_PASS, 'kept, to try again once unlocked');
  const before = env.stored();
  await choose(byId('keys-file'), JSON.stringify({ format: 'narro-keys' }));
  byId('import-pass').value = FILE_PASS;
  await click('[data-action="keys-import"]');
  assert.notEqual(byId('importError').textContent, '');
  assert.equal(env.stored(), before);
});

test('restore: what would spend more without asking here waits for its own box, unticked; the rest restores', async () => {
  const { byId, choose, click, $ } = await fixture();
  await updateSettings((s) => { s.budget = { monthlyLimit: 5, warnAt: 0.8, whenReached: 'stop' }; });
  const looser = backupFile({
    rate: 2,
    previews: { autoFree: true, autoPaid: true, autoUnknown: false },
    fallbackPrefs: { goBack: 'page', notify: true, askPaid: false },
    budget: { monthlyLimit: 20, warnAt: 0.8, whenReached: 'warn' },
  });
  await choose(byId('restore-file'), looser);
  const row = byId('restore-looser').closest('label');
  assert.equal(row.hidden, false);
  assert.equal(byId('restore-looser').checked, false, 'never ticked for the person');
  assert.equal(row.textContent.startsWith('Also allow paid voices playing previews by themselves, backup voices that cost money reading without asking first, '
    + 'a higher monthly spending limit ($20.00) and only a warning when the spending limit is reached, as this backup has it'), true, row.textContent);
  // Not restoring preferences: nothing to ask.
  byId('restore-preferences').checked = false;
  fire(byId('restore-preferences'));
  assert.equal(row.hidden, true);
  byId('restore-preferences').checked = true;
  fire(byId('restore-preferences'));
  await click('[data-action="restore"]');
  let after = env.settings();
  assert.equal(after.rate, 2);
  assert.deepEqual([after.previews.autoPaid, after.fallbackPrefs.askPaid, after.budget.monthlyLimit, after.budget.whenReached], [false, true, 5, 'stop']);
  assert.match($('.ds-status[role=status]:not(:empty)').textContent, /4 settings that would let Narro spend more without asking were kept as they are here\./);

  // Ticked: all of it.
  await choose(byId('restore-file'), looser);
  byId('restore-looser').checked = true;
  await click('[data-action="restore"]');
  after = env.settings();
  assert.deepEqual([after.previews.autoPaid, after.fallbackPrefs.askPaid, after.budget.monthlyLimit, after.budget.whenReached], [true, false, 20, 'warn']);

  // A file that spends no more than this computer allows (a lower limit that stops) asks nothing.
  await choose(byId('restore-file'), backupFile({ rate: 1.1, budget: { monthlyLimit: 10, warnAt: 0.8, whenReached: 'stop' } }));
  assert.equal(byId('restore-looser').closest('label').hidden, true);
});

test('restore: a backup voice on a saved server comes only with the saved servers, and the page says so', async () => {
  const { byId, choose, click, $ } = await fixture();
  const withServer = backupFile({ fallbacks: [{ engine: 'localServer', profile: 'default', options: { model: 'kokoro', voice: 'af_heart' } }, { engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } }] }, { servers: true });
  await choose(byId('restore-file'), withServer);
  await click('[data-action="restore"]');
  assert.deepEqual(env.settings().fallbacks, [{ engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } }]);
  assert.match($('.ds-status[role=status]:not(:empty)').textContent, /A backup voice on a saved server was left out, as saved servers weren't restored\./);
});

test('restore: settings changed elsewhere while a backup is shown are judged anew, and a yes given before is taken back', async () => {
  const { byId, choose } = await fixture();
  await choose(byId('restore-file'), backupFile({ budget: { monthlyLimit: 0, warnAt: 0.8, whenReached: 'warn' }, previews: { autoFree: true, autoPaid: true, autoUnknown: false } }));
  const row = byId('restore-looser').closest('label');
  assert.match(row.textContent, /^Also allow paid voices playing previews by themselves, as this backup has it/);
  byId('restore-looser').checked = true;
  // Another tab sets a spending limit: removing it would now spend more, so the box asks again.
  await updateSettings((s) => { s.budget = { monthlyLimit: 4, warnAt: 0.8, whenReached: 'stop' }; });
  await wait();
  assert.match(row.textContent, /no monthly spending limit/);
  assert.equal(byId('restore-looser').checked, false, 'a yes is to what was listed');
});
