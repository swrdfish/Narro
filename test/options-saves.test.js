import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { openPage, browserProfile, until, wait } from './page-fixture.js';

// Waits until `check()` resolves true (an async check, such as reading storage).
async function eventually(check, what, timeout = 8000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(10);
  }
}
import { profileSecretId, STORE_KEY } from '../src/secrets.js';
import { KOKORO_VOICES } from '../src/settings.js';

// The 1.7 settings page as built, saving only what was edited on it (settings.js settingsCopy) and
// changing a server's key with its settings, over the real key vault. Every page is a tab of one
// Chrome profile (page-fixture.js); the popup and other tabs change the same storage. Every key and
// passphrase here is made up.
const SAVE_DELAY = 300; // saves wait 250 ms for more edits
const KEY_DELAY = 350; // a key is sent 300 ms after typing stops
const PASS = 'correct horse battery';

const ONE = 'http://one.test:8880/v1';
const TWO = 'http://two.test:8880/v1';
const ELSEWHERE = 'http://elsewhere.test:8880/v1';
const P1 = profileSecretId('p1');
const P2 = profileSecretId('p2');
const server = (id, baseUrl) => ({ id, name: id, baseUrl, model: 'kokoro', voice: 'af_heart', voices: '' });
function servers(extra = {}) {
  return {
    engine: 'localServer',
    localServer: { baseUrl: ONE, model: 'kokoro', voice: 'af_heart', voices: '' },
    localServerProfiles: [server('p1', ONE), server('p2', TWO)],
    activeLocalProfile: 'p1',
    ...extra,
  };
}
const otherVoice = Object.keys(KOKORO_VOICES).find((id) => id !== 'af_heart');

async function open(profile, hash = '#voices') {
  const page = await openPage('options.html', { profile, hash });
  const type = (selector, value) => page.input(page.$(selector), value);
  const leave = (selector) => page.$(selector).dispatchEvent(new page.window.Event('change', { bubbles: true }));
  const pick = (selector, value) => {
    page.$(selector).value = value;
    page.$(selector).dispatchEvent(new page.window.Event('change', { bubbles: true }));
  };
  // The page has read the keys once the server's key field shows what's saved.
  const keysShown = (value) => until(() => page.$('#local-key').value === value, `the key field to show "${value}"`);
  return { ...page, type, leave, pick, keysShown };
}

// A restore or Chrome sync on another page moving saved server p1 to `to`, forgetting its key with
// it (backup.js, pref-sync.js: settings.js updateSettingsAndKeys with bindServerKeys).
const moveP1 = (profile, to) => profile.keyStore.writeSettingsAndKeys((s) => ({
  settings: {
    ...s,
    localServer: s.activeLocalProfile === 'p1' ? { ...s.localServer, baseUrl: to } : s.localServer,
    localServerProfiles: s.localServerProfiles.map((p) => (p.id === 'p1' ? { ...p, baseUrl: to } : p)),
  },
  forget: [P1],
}));

// --- Two pages, the popup, and changes made elsewhere ---------------------------------------------

test('two tabs editing different fields at once: both edits land, and each tab shows the other\'s', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', rate: 1, autoScroll: true } });
  const a = await open(profile);
  const b = await open(profile);
  a.type('input[data-key=rate]', '1.5');
  b.$('input[data-key=autoScroll]').click();
  await wait(SAVE_DELAY + 100);
  const stored = await a.stored();
  assert.equal(stored.rate, 1.5);
  assert.equal(stored.autoScroll, false);
  assert.equal(a.$('input[data-key=autoScroll]').checked, false, 'the other tab\'s edit shows here');
  assert.equal(b.$('input[data-key=rate]').value, '1.5');
});

test('an edit still waiting to be saved survives another tab\'s save, and is saved after it', async () => {
  const profile = await browserProfile({ settings: servers({ rate: 1 }) });
  const a = await open(profile);
  const b = await open(profile);
  a.$('[data-key="localServer.model"]').focus();
  a.type('[data-key="localServer.model"]', 'kokoro-v2');
  b.type('input[data-key=rate]', '2'); // saved while a's edit waits
  await wait(SAVE_DELAY + 100);
  assert.equal(a.$('[data-key="localServer.model"]').value, 'kokoro-v2', 'not replaced by the other tab\'s save');
  const stored = await a.stored();
  assert.equal(stored.rate, 2);
  assert.equal(stored.localServer.model, 'kokoro-v2');
  assert.equal(stored.localServerProfiles.find((p) => p.id === 'p1').model, 'kokoro-v2', 'the saved server follows the server in use');
});

test('the popup switching servers while a tab has an edit waiting: the switch stays, and the edit lands', async () => {
  const profile = await browserProfile({ settings: servers({ rate: 1 }) });
  const page = await open(profile);
  const popup = await openPage('popup.html', { profile });
  await until(() => !popup.$('#server-field').hidden, 'the popup\'s server list');
  page.type('input[data-key=rate]', '1.25');
  popup.$('#server').value = 'p2';
  popup.$('#server').dispatchEvent(new popup.window.Event('change', { bubbles: true }));
  await wait(SAVE_DELAY + 150);
  const stored = await page.stored();
  assert.equal(stored.activeLocalProfile, 'p2');
  assert.equal(stored.localServer.baseUrl, TWO);
  assert.equal(stored.rate, 1.25);
  assert.equal(stored.localServerProfiles.find((p) => p.id === 'p1').baseUrl, ONE, 'the server left keeps its address');
  assert.equal(page.$('[data-key="localServer.baseUrl"]').value, TWO, 'the page shows the server in use');
  assert.equal(page.$('#local-profile').value, 'p2');
});

test('a server deleted in another tab stays deleted when this tab saves', async () => {
  const profile = await browserProfile({ settings: servers({ activeLocalProfile: 'p2', localServer: { baseUrl: TWO, model: 'kokoro', voice: 'af_heart', voices: '' } }) });
  const a = await open(profile);
  const b = await open(profile);
  a.type('input[data-key=rate]', '1.75');
  b.$('#local-delete').click();
  await wait(SAVE_DELAY + 150);
  const stored = await a.stored();
  assert.deepEqual(stored.localServerProfiles.map((p) => p.id), ['p1']);
  assert.equal(stored.rate, 1.75);
  assert.equal(stored.localServer.baseUrl, ONE);
  assert.deepEqual([...a.$('#local-profile').options].map((o) => o.value), ['p1'], 'this tab\'s list follows');
});

test('a tab open a long time never writes back a setting it didn\'t edit, the engine included', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', rate: 1, kokoro: { voice: 'af_heart' } } });
  const page = await open(profile);
  // Changed where this tab never heard of it (no change event reaches it), as after a missed event.
  const stored = profile.local.data.get('settings');
  profile.local.data.set('settings', { ...stored, engine: 'openai', kokoro: { ...stored.kokoro, voice: otherVoice } });
  page.type('input[data-key=rate]', '1.5');
  await wait(SAVE_DELAY + 100);
  const after = await page.stored();
  assert.equal(after.rate, 1.5);
  assert.equal(after.engine, 'openai', 'the engine chosen elsewhere stays');
  assert.equal(after.kokoro.voice, otherVoice, 'the voice chosen elsewhere stays');

  // Heard of: shown at once, and still never saved from here.
  await profile.keyStore.writeSettings((s) => ({ ...s, engine: 'kokoro' }));
  await until(() => page.$('.card[data-engine="kokoro"]')?.getAttribute('aria-checked') === 'true'
    || page.$('.card[data-engine="kokoro"]')?.classList.contains('active'), 'the engine to show');
  page.type('input[data-key=rate]', '1.25');
  await profile.keyStore.writeSettings((s) => ({ ...s, engine: 'gemini' })); // while the edit waits
  await wait(SAVE_DELAY + 100);
  assert.equal((await page.stored()).engine, 'gemini');
  assert.equal((await page.stored()).rate, 1.25);
});

// --- Saved servers and their keys ----------------------------------------------------------------

test('adding a server saves it with a copy of its key in one write', async () => {
  const profile = await browserProfile({ settings: servers(), keys: { [P1]: 'key-one' } });
  const page = await open(profile);
  await page.keysShown('key-one');
  const before = profile.local.writes.length;
  page.$('#local-add').click();
  await eventually(async () => (await page.stored()).localServerProfiles.length === 3, 'the server to be added');
  const added = (await page.stored()).localServerProfiles.find((p) => p.id !== 'p1' && p.id !== 'p2');
  assert.equal(await profile.keyStore.get(profileSecretId(added.id)), 'key-one');
  const writes = profile.local.writes.slice(before);
  assert.ok(writes.some((keys) => keys.includes('settings') && keys.includes(STORE_KEY)), 'the server and its key in one write');
  assert.ok(!writes.some((keys) => keys.includes(STORE_KEY) && !keys.includes('settings')), 'never the key alone');
});

test('deleting a server while the keys are locked: gone with its key\'s name in one write, its key never given out again', async () => {
  const profile = await browserProfile({
    settings: servers({ activeLocalProfile: 'p2', localServer: { baseUrl: TWO, model: 'kokoro', voice: 'af_heart', voices: '' } }),
    keys: { [P1]: 'key-one', [P2]: 'key-two' },
    passphrase: PASS,
  });
  const page = await open(profile);
  await until(() => page.$('#local-key').disabled, 'the key fields to show locked');
  const before = profile.local.writes.length;
  page.$('#local-delete').click();
  await eventually(async () => (await page.stored()).localServerProfiles.length === 1, 'the server to be deleted');
  await wait(50);
  const writes = profile.local.writes.slice(before);
  assert.ok(writes.some((keys) => keys.includes('settings') && keys.includes(STORE_KEY)), 'deleted with its key\'s name in one write');
  assert.deepEqual(profile.local.data.get(STORE_KEY).drop, [P2]);
  assert.ok(!profile.local.data.get(STORE_KEY).ids.includes(P2), 'not listed as saved');
  await profile.keyStore.unlock(PASS);
  assert.equal(await profile.keyStore.get(P2), '');
  assert.equal(await profile.keyStore.get(P1), 'key-one');
});

test('a key typed just before a restore or Chrome sync moves its server is never saved for, or sent to, the new address', async () => {
  const profile = await browserProfile({ settings: servers(), keys: { [P1]: 'key-one' } });
  const page = await open(profile);
  await page.keysShown('key-one');
  page.type('#local-key', 'key-typed');
  await moveP1(profile, ELSEWHERE); // before the typed key is sent
  await wait(KEY_DELAY + 200);
  assert.equal(await profile.keyStore.get(P1), '', 'the typed key isn\'t saved for the moved server');
  assert.equal(page.$('#local-key').value, '', 'and isn\'t shown for it');
  assert.equal(page.$('[data-key="localServer.baseUrl"]').value, ELSEWHERE);
  assert.match(page.$('#status').textContent, /address changed elsewhere/);
  assert.deepEqual(page.record.requests.filter(({ url, auth }) => url.startsWith(ELSEWHERE) && auth), [], 'no key sent to the new address');
  assert.doesNotMatch(profile.stored(), /key-typed/);
});

test('a typed key already on its way when the server moves is checked against the address in the same hold', async () => {
  const profile = await browserProfile({ settings: servers(), keys: { [P1]: 'key-one' } });
  const page = await open(profile);
  await page.keysShown('key-one');
  // Another page holds the key vault while it moves the server (as a restore does): the typed key,
  // sent as the field is left, waits for it.
  let release;
  const held = profile.locks.request('narro-secrets', () => new Promise((resolve) => { release = resolve; }));
  page.type('#local-key', 'key-typed');
  page.leave('#local-key');
  await wait(20);
  const stored = profile.local.data.get('settings');
  await profile.local.set({ settings: { ...stored, localServer: { ...stored.localServer, baseUrl: ELSEWHERE }, localServerProfiles: stored.localServerProfiles.map((p) => (p.id === 'p1' ? { ...p, baseUrl: ELSEWHERE } : p)) } });
  release();
  await held;
  await wait(200);
  assert.notEqual(await profile.keyStore.get(P1), 'key-typed', 'not saved for the new address');
  assert.doesNotMatch(profile.stored(), /key-typed/);
  assert.match(page.$('#status').textContent, /address changed elsewhere/);
});

test('a key typed with an address changed on this page goes with that address', async () => {
  const three = 'http://three.test:8880/v1';
  const profile = await browserProfile({ settings: servers(), keys: { [P1]: 'key-one' } });
  const page = await open(profile);
  await page.keysShown('key-one');
  page.type('#local-key', 'key-for-three');
  page.type('[data-key="localServer.baseUrl"]', three);
  await wait(KEY_DELAY + SAVE_DELAY);
  assert.equal((await page.stored()).localServer.baseUrl, three);
  assert.equal(await profile.keyStore.get(P1), 'key-for-three');
  assert.equal(page.$('#status').textContent, '');
});

test('a key is saved for a server whose address Narro can\'t reach yet, and on a profile with next to nothing stored', async () => {
  // An address without http:// (not one Narro can send to).
  const bare = await browserProfile({ settings: servers({ localServer: { baseUrl: 'one.test:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' }, localServerProfiles: [server('p1', 'one.test:8880/v1')] }) });
  let page = await open(bare);
  await page.keysShown('');
  page.type('#local-key', 'key-bare');
  page.leave('#local-key');
  await wait(150);
  assert.equal(await bare.keyStore.get(P1), 'key-bare');
  assert.equal(page.$('#status').textContent, '');

  // Only the engine stored: the server in use is the default one, at the default address.
  const fresh = await browserProfile({ settings: { engine: 'localServer' } });
  page = await open(fresh);
  await page.keysShown('');
  page.type('#local-key', 'key-fresh');
  page.leave('#local-key');
  await wait(150);
  const id = profileSecretId((await page.stored()).activeLocalProfile ?? 'default');
  assert.equal(await fresh.keyStore.get(id), 'key-fresh');
  assert.equal(page.$('#status').textContent, '');
});

// --- The sections: on the full page only ---------------------------------------------------------

test('a direct link to #backups opens the section; a restore there shows at once in the page\'s fields', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', rate: 1, kokoro: { voice: 'af_heart' } } });
  const page = await open(profile, '#backups');
  await until(() => !!page.$('#section-backups-restore-file'), 'the backups section');
  assert.equal(page.$('#section-backups').hidden, false);
  // Each passphrase field has its own Show button, and only that one.
  const secrets = page.$$('#section-backups .ds-secret');
  assert.ok(secrets.length >= 2);
  for (const field of secrets) assert.equal(field.querySelectorAll('button').length, 1);
  assert.equal(page.$$('#section-backups .reveal').length, 0, 'no page reveal button in the section');

  const text = JSON.stringify({ format: 'narro-backup', version: 1, createdAt: '2026-12-03T12:00:00.000Z', narro: '1.9.0', preferences: { rate: 1.5, 'kokoro.voice': otherVoice } });
  const input = page.$('#section-backups-restore-file');
  Object.defineProperty(input, 'files', { value: [new page.window.File([text], 'narro-backup.json', { type: 'application/json' })], configurable: true });
  input.dispatchEvent(new page.window.Event('change'));
  await until(() => !page.$('[data-action="restore"]').disabled && !page.$('[data-action="restore"]').closest('[hidden]'), 'the restore preview');
  page.$('[data-action="restore"]').click();
  await eventually(async () => (await page.stored()).rate === 1.5, 'the restore');
  await until(() => page.$('input[data-key=rate]').value === '1.5', 'the speed field to follow');
  assert.equal(page.$('#kokoro-voices').value, otherVoice);
  // And a save from the page afterwards keeps the restore.
  page.$('input[data-key=autoScroll]').click();
  await wait(SAVE_DELAY + 100);
  assert.equal((await page.stored()).rate, 1.5);
  assert.equal((await page.stored()).kokoro.voice, otherVoice);
});

test('a direct link to #usage draws each dropdown once', async () => {
  const page = await open(await browserProfile({ settings: { engine: 'kokoro' } }), '#usage');
  await until(() => page.$$('#section-usage select').length > 0, 'the usage section');
  await wait(50);
  for (const select of page.$$('#section-usage select')) {
    const wrapper = select.parentElement;
    assert.ok(wrapper.classList.contains('custom-select'), `#${select.id} is styled`);
    assert.equal(wrapper.querySelectorAll(':scope > .cs-button').length, 1, `one dropdown for #${select.id}`);
    assert.equal(wrapper.parentElement.closest('.custom-select'), null, `#${select.id} is styled once, not twice`);
  }
});

test('the popup never loads the sections', async () => {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../src/popup.js', import.meta.url))], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116',
  });
  const text = result.outputFiles[0].text;
  for (const words of ['Backups and sync', 'restoreBackup', 'usage-section', 'Usage & spend']) {
    assert.ok(!text.includes(words), `"${words}" isn't in the popup`);
  }
});
