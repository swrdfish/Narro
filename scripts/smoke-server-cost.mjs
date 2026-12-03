// A saved server's Cost (Unknown, Free or Paid), in Chrome for Testing: the built extension, a
// temporary profile and loopback servers only. Nothing is sent anywhere else, and no key is used.
//
//   npm run build
//   CHROME_FOR_TESTING=<path to Chrome for Testing> node scripts/smoke-server-cost.mjs [dist] [screenshots-dir]
//
// What it covers:
// - The settings page's Cost: Unknown by default; Free is saved for the server in use, at its address.
// - The voice chooser (the popup's, for the server in use) labels its voices with that server's cost.
// - Switching servers in the popup: the settings page follows, and every server keeps its own cost.
// - An address changed in one tab: Unknown at once there, with a note; the other tab follows and says why.
// - A server added starts Unknown; deleting it shows the server in use, with its cost.
// - Backups carry no cost. A restore keeps Free for a server at the same address, drops it for one
//   that moved, and can't make a server free.
// - Chrome sync carries no cost either: a move synced from elsewhere drops Free, and a synced item
//   can't make a server free.
// It doesn't check what the spending limit does with each cost: smoke-spending.mjs does.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';
import { serverCost, serverEndpoint } from '../src/local-profiles.js';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv[2] || 'dist');
const shots = resolve(process.argv[3] || join(tmpdir(), 'narro-server-cost-shots'));
mkdirSync(shots, { recursive: true });

const SAVE = 600; // the settings page saves an edit 250 ms after it's made (options.js), then writes
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log(`- ${text}`);

const desk = await startMockServer();
const studio = await startMockServer();
const moved = await startMockServer();
const loopback = new Set([desk.url, studio.url, moved.url].map((url) => new URL(url).origin));
const copy = await mkdtemp(join(tmpdir(), 'narro-cost-ext-'));
const profileDir = await mkdtemp(join(tmpdir(), 'narro-cost-profile-'));
const downloads = await mkdtemp(join(tmpdir(), 'narro-cost-downloads-'));
const errors = [];
const requests = [];
const failed = []; // requests that couldn't be made: none, as only the loopback servers are asked
let browser;

const settings = {
  engine: 'localServer',
  localServer: { baseUrl: desk.url, model: 'kokoro', voices: '', voice: 'af_heart' },
  localServerProfiles: [
    { id: 'p1', name: 'Desk', baseUrl: desk.url, model: 'kokoro', voices: '', voice: 'af_heart' },
    { id: 'p2', name: 'Studio', baseUrl: studio.url, model: 'kokoro', voices: '', voice: 'af_sky' },
  ],
  activeLocalProfile: 'p1',
};

function watch(target) {
  if (target.type() !== 'page') return;
  target.page().then((page) => {
    page?.on('console', (message) => {
      // A request that couldn't be made is checked below, by its address.
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource: net::')) errors.push(message.text());
    });
    page?.on('pageerror', (error) => errors.push(error.message));
    page?.on('request', (request) => requests.push(request.url()));
    page?.on('requestfailed', (request) => failed.push(request.url()));
  }).catch(() => {});
}

async function open(id, path) {
  const page = await browser.newPage();
  const waitFor = page.waitForFunction.bind(page);
  // Polled on a timer: a tab in the background draws no frames, so it would never be checked again.
  page.waitForFunction = (check, options = {}, ...args) => waitFor(check, { polling: 50, timeout: 15_000, ...options }, ...args);
  await page.setViewport({ width: 900, height: 900, deviceScaleFactor: 1 });
  await page.goto(`chrome-extension://${id}/${path}`);
  if (path.startsWith('options.html')) {
    await page.waitForFunction(() => document.querySelector('#local-profile')?.options.length > 0 && typeof document.querySelector('#local-cost').onchange === 'function');
  } else {
    await page.waitForFunction(() => document.readyState === 'complete');
  }
  return page;
}

const stored = async (page) => (await page.evaluate(() => chrome.storage.local.get('settings'))).settings;
const costOf = async (page, id) => {
  const saved = (await stored(page)).localServerProfiles.find((p) => p.id === id);
  return saved ? [saved.cost, saved.costAt] : null;
};
const savedCost = (page, id, want) => page.waitForFunction(async (sid, [cost, at]) => {
  const saved = (await chrome.storage.local.get('settings')).settings.localServerProfiles.find((p) => p.id === sid);
  return !!saved && saved.cost === (cost ?? undefined) && saved.costAt === (at ?? undefined);
}, {}, id, want);
const choose = (page, cost) => page.$eval('#local-cost', (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}, cost);
const showing = (page, cost) => page.waitForFunction((value) => document.querySelector('#local-cost').value === value, {}, cost);
const status = (page) => page.$eval('#local-cost-status', (el) => el.textContent);
const setAddress = (page, url) => page.$eval('[data-key="localServer.baseUrl"]', (el, value) => {
  el.focus();
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}, url);
async function waitForFile(pattern, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const name = readdirSync(downloads).find((file) => pattern.test(file));
    if (name) return join(downloads, name);
    await sleep(100);
  }
  throw new Error(`No download matching ${pattern}`);
}
// A backup file chosen in the Backups section, with its saved servers, restored.
async function restore(page, path) {
  await (await page.$('#section-backups-restore-file')).uploadFile(path);
  await page.waitForFunction(() => !document.querySelector('#section-backups-preview-title').closest('.ds-panel').hidden);
  await page.$eval('#section-backups-restore-servers', (el) => el.click());
  return page.evaluate(async () => {
    const line = document.querySelector('#section-backups-restoreStatus');
    const problem = document.querySelector('#section-backups-restoreError');
    line.textContent = '';
    document.querySelector('[data-action="restore"]').click();
    while (!line.textContent && !problem.textContent) await new Promise((r) => setTimeout(r, 5));
    return { status: line.textContent, error: problem.textContent };
  });
}
// The voice chooser's rows, as the popup's voice button shows them: the server in use's voices.
async function serverRows(id, name) {
  const popup = await open(id, 'popup.html');
  await popup.waitForFunction(() => document.querySelector('#voice') && !document.querySelector('#voice').disabled);
  await popup.click('#voice');
  await popup.waitForFunction(() => document.querySelector('#voice-dialog')?.open && document.querySelector('#voice-dialog .vp-list input:checked'));
  await popup.$eval('#voice-dialog input[type=search]', (el) => {
    el.value = 'your server';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await popup.waitForFunction((server) => {
    const descs = [...document.querySelectorAll('#voice-dialog .vp-voice .vp-desc')].map((d) => d.textContent);
    return descs.length > 0 && descs.every((d) => d.startsWith(`${server} · `));
  }, {}, name);
  const rows = await popup.$$eval('#voice-dialog .vp-voice', (all) => all.map((row) => ({ cost: row.dataset.cost, desc: row.querySelector('.vp-desc').textContent })));
  await popup.close();
  return rows;
}

try {
  await cp(dist, copy, { recursive: true });
  // The loopback servers' host, granted as an install grants it, so voice lists can be fetched.
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));
  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true, userDataDir: profileDir,
    // Nothing leaves the machine: no proxy, and nothing resolves except this computer.
    args: ['--mute-audio', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
  });
  browser.on('targetcreated', watch);
  const id = await browser.installExtension(copy);
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  const seed = await browser.newPage();
  await seed.goto(`chrome-extension://${id}/manifest.json`);
  await seed.evaluate((items) => chrome.storage.local.set(items), { settings });
  await seed.close();

  // 1. Unknown by default; Free saved for the server in use, for its address.
  const a = await open(id, 'options.html#voices');
  assert.equal(await a.$eval('#local-cost', (el) => el.value), 'unknown');
  assert.deepEqual(await a.$$eval('#local-cost option', (all) => all.map((o) => o.textContent)), ['Unknown', 'Free', 'Paid']);
  assert.match(await a.$eval('#local-cost-note', (el) => el.textContent), /Free holds only for this address/);
  assert.deepEqual(await a.$eval('#local-cost', (el) => el.getAttribute('aria-describedby')), 'local-cost-note local-cost-status');
  for (const scheme of ['light', 'dark']) {
    await a.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await sleep(300);
    await (await a.$('.engine[data-engine="localServer"]')).screenshot({ path: join(shots, `server-cost-${scheme}.png`) });
  }
  await a.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await choose(a, 'free');
  await savedCost(a, 'p1', ['free', serverEndpoint(desk.url)]);
  assert.equal(serverCost(await stored(a)), 'free');
  assert.deepEqual(await costOf(a, 'p2'), [undefined, undefined], 'only the server in use');
  step('Cost: Unknown by default; Free is saved for the server in use, at its address (screenshots light and dark)');

  // 2. The popup switches servers: the page follows, and the chooser labels each server's voices with
  // its own cost.
  const deskRows = await serverRows(id, 'Desk');
  assert.ok(deskRows.every((r) => r.cost === 'free' && r.desc.endsWith('Free · your server')), JSON.stringify(deskRows));
  const popup = await open(id, 'popup.html');
  await popup.waitForFunction(() => !document.querySelector('#server-field').hidden);
  const pick = (value) => popup.$eval('#server', (el, v) => {
    el.value = v;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  await pick('p2');
  await showing(a, 'unknown');
  assert.equal((await stored(a)).localServer.baseUrl, studio.url);
  const studioRows = await serverRows(id, 'Studio');
  assert.ok(studioRows.every((r) => r.cost === 'unknown' && r.desc.endsWith('Cost unknown')), JSON.stringify(studioRows));
  await pick('p1');
  await showing(a, 'free');
  await popup.close();
  assert.deepEqual(await costOf(a, 'p1'), ['free', serverEndpoint(desk.url)]);
  assert.equal(serverCost(await stored(a)), 'free');
  step(`The popup switches servers: the settings page follows, each keeps its own cost, and the chooser says it ("${deskRows[0].desc}", "${studioRows[0].desc}")`);

  // 3. An address changed in one tab: Unknown at once, with a note; the other tab follows and says why.
  const b = await open(id, 'options.html#voices');
  assert.equal(await b.$eval('#local-cost', (el) => el.value), 'free');
  await setAddress(a, moved.url);
  assert.equal(await a.$eval('#local-cost', (el) => el.value), 'unknown', 'at once');
  assert.match(await status(a), /^The address changed, so this server's cost is Unknown again\./);
  await savedCost(a, 'p1', [undefined, undefined]);
  await showing(b, 'unknown');
  await b.waitForFunction(() => /^This server's address changed elsewhere, so its cost is Unknown again\./.test(document.querySelector('#local-cost-status').textContent));
  await choose(b, 'free');
  await showing(a, 'free');
  await savedCost(a, 'p1', ['free', serverEndpoint(moved.url)]);
  step('An address changed in one tab: Unknown at once, with a note; the other tab follows and says why; Free said again at the new address');

  // 4. A server added starts Unknown; deleting it shows the one in use, with its cost.
  await a.$eval('#local-add', (el) => el.click());
  await a.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings.localServerProfiles.length === 3);
  const added = (await stored(a)).localServerProfiles.find((p) => !['p1', 'p2'].includes(p.id));
  assert.deepEqual([added.cost, added.costAt], [undefined, undefined], 'a copy of a free server is Unknown');
  await showing(a, 'unknown');
  // Delete asks first (confirm), as a reader would be asked; accepted.
  const asked = new Promise((done) => a.once('dialog', async (dialog) => {
    const text = dialog.message();
    await dialog.accept();
    done(text);
  }));
  await a.bringToFront();
  await a.click('#local-delete');
  assert.match(await asked, /Delete/i);
  await a.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings.localServerProfiles.length === 2);
  await showing(a, 'free');
  step('Add server: a copy starts Unknown; deleting it shows the server in use again, still Free');

  // 5. Backups: no cost in the file; a restore keeps Free at the same address, drops it for a server
  // that moved, and can't make a server free.
  const c = await open(id, 'options.html#backups');
  await c.waitForFunction(() => !!document.querySelector('#section-backups-backupServers'));
  await c.$eval('#section-backups-backupServers', (el) => el.click());
  await c.$eval('[data-action="backup"]', (el) => el.click());
  const backupPath = await waitForFile(/^narro-backup-.*\.json$/);
  const backupText = readFileSync(backupPath, 'utf8');
  const backup = JSON.parse(backupText);
  assert.equal(backup.servers.profiles.length, 2);
  assert.doesNotMatch(backupText, /"cost"|costAt/, 'no cost in a backup');
  let restored = await restore(c, backupPath);
  assert.equal(restored.error, '');
  await sleep(SAVE);
  assert.deepEqual(await costOf(a, 'p1'), ['free', serverEndpoint(moved.url)], 'the same address keeps Free');
  assert.equal(await a.$eval('#local-cost', (el) => el.value), 'free');
  const movedBackup = JSON.parse(backupText);
  movedBackup.servers.profiles = movedBackup.servers.profiles.map((p) => (p.id === 'p1' ? { ...p, baseUrl: desk.url, cost: 'free', costAt: serverEndpoint(desk.url) } : { ...p, cost: 'free', costAt: serverEndpoint(p.baseUrl) }));
  const movedPath = join(downloads, 'moved.json');
  writeFileSync(movedPath, JSON.stringify(movedBackup));
  restored = await restore(c, movedPath);
  assert.equal(restored.error, '');
  await savedCost(a, 'p1', [undefined, undefined]);
  assert.equal((await stored(a)).localServer.baseUrl, desk.url);
  assert.deepEqual(await costOf(a, 'p2'), [undefined, undefined], 'a backup can\'t make a server free');
  assert.equal(serverCost(await stored(a)), 'unknown');
  await showing(a, 'unknown');
  await a.waitForFunction(() => /^This server's address changed elsewhere/.test(document.querySelector('#local-cost-status').textContent));
  step('Backups: no cost in the file; restored, Free stays at the same address, goes with a move, and a file can\'t make a server free');

  // 6. Chrome sync carries no cost: a move synced from elsewhere drops Free, and a synced item
  // can't make a server free.
  await choose(a, 'free');
  await savedCost(a, 'p1', ['free', serverEndpoint(desk.url)]);
  await c.$eval('#section-backups-sync-on', (el) => el.click());
  await c.waitForFunction(() => document.querySelector('#section-backups-sync-on').checked && !document.querySelector('#section-backups-sync-servers').closest('label').hidden);
  await c.$eval('#section-backups-sync-servers', (el) => el.click());
  await c.waitForFunction(async () => !!(await chrome.storage.sync.get('narroPrefs')).narroPrefs?.servers, { timeout: 20_000 });
  let item = (await c.evaluate(() => chrome.storage.sync.get('narroPrefs'))).narroPrefs;
  assert.doesNotMatch(JSON.stringify(item), /"cost"|costAt/, 'no cost synced');
  assert.equal(item.servers.profiles.find((p) => p.id === 'p1').baseUrl, serverEndpoint(desk.url) + '/'.repeat(desk.url.endsWith('/') ? 1 : 0));
  await c.evaluate(async (synced, to) => {
    const profiles = synced.servers.profiles.map((p) => (p.id === 'p1' ? { ...p, baseUrl: to, cost: 'free', costAt: to } : { ...p, cost: 'free', costAt: p.baseUrl }));
    await chrome.storage.sync.set({ narroPrefs: { ...synced, at: Date.now(), servers: { ...synced.servers, profiles } } });
  }, item, moved.url);
  await a.waitForFunction(async (to) => (await chrome.storage.local.get('settings')).settings.localServer.baseUrl === to, { timeout: 20_000 }, moved.url);
  await savedCost(a, 'p1', [undefined, undefined]);
  assert.deepEqual(await costOf(a, 'p2'), [undefined, undefined], 'a synced item can\'t make a server free');
  await showing(a, 'unknown');
  // Marked Free here again, then a synced preference changed: what Narro sends has no cost.
  await choose(a, 'free');
  await savedCost(a, 'p1', ['free', serverEndpoint(moved.url)]);
  await a.$eval('input[type=range][data-key="rate"]', (el) => {
    el.value = '1.3';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await c.waitForFunction(async () => (await chrome.storage.sync.get('narroPrefs')).narroPrefs?.prefs?.rate === 1.3, { timeout: 20_000 });
  item = (await c.evaluate(() => chrome.storage.sync.get('narroPrefs'))).narroPrefs;
  assert.ok(item.servers.profiles.length === 2);
  assert.doesNotMatch(JSON.stringify(item), /"cost"|costAt/, 'what Narro syncs has no cost');
  assert.deepEqual(await costOf(a, 'p1'), ['free', serverEndpoint(moved.url)], 'and Free stays here');
  step('Chrome sync: no cost synced, before or after; a move synced from elsewhere drops Free, and a synced item can\'t make a server free');

  const local = JSON.stringify(await c.evaluate(() => chrome.storage.local.get(null)));
  assert.ok(!/synthetic|apiKey/i.test(local));
  const stray = requests.filter((url) => /^https?:/.test(url) && !loopback.has(new URL(url).origin));
  assert.deepEqual(stray, [], 'no request leaves the loopback servers');
  assert.deepEqual(failed, [], 'the loopback servers answer every request');
  const listed = [desk, studio, moved].map((server) => server.requests.filter((r) => r.path === '/v1/audio/voices').length);
  assert.ok(listed.some((n) => n > 0), 'the settings page fetched voice lists from the servers');
  assert.equal([desk, studio, moved].flatMap((server) => server.requests).some((r) => r.auth), false, 'no key sent');
  assert.deepEqual(errors, [], 'no page error');
  console.log(`PASS: server cost in Chrome for Testing. Screenshots in ${shots}`);
} catch (error) {
  console.error(errors.join('\n'));
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    await Promise.all([desk, studio, moved].map((server) => server.close()));
    for (const dir of [copy, profileDir, downloads]) await rm(dir, { recursive: true, force: true });
  }
}
