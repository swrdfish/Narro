// The settings page's Usage & spend and Backups & sync sections in a real browser: Chrome for
// Testing, the built extension, and one temporary profile used across two starts of the browser.
// Only synthetic counts, keys and passphrases are used, and nothing is sent anywhere.
//
//   npm run build
//   CHROME_FOR_TESTING=<path to Chrome for Testing> node scripts/smoke-settings-sections.mjs [dist] [screenshots-dir]
//
// What it covers:
// - Sections opened by direct links (options.html#usage, #backups), and none in the popup.
// - Two tabs: one tab's edit waits to be saved while the other restores a backup, sets the spending
//   limit, or Chrome sync brings another computer's change (the service worker reconciles on its own).
// - Backups and sync carry no key or credential.
// - A keys file is exported, then imported in "Until the browser closes" mode, and a restart forgets it.
// - A restore while passphrase keys are locked: the moved server's key is gone once unlocked.
// - A backup's higher spending limit is restored only with its box ticked; another tab changing the
//   limit relists it and takes back a tick given before.
// - A restored voice that needs access is chosen from a click, as an engine card chooses it.
// - A key typed in one tab while another restores a backup that moves its server never goes to the
//   new address, whichever is saved first.
// - No key or passphrase reaches chrome.storage.local, any console, or a downloaded backup.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv[2] || 'dist');
const shots = resolve(process.argv[3] || join(tmpdir(), 'narro-sections-shots'));
mkdirSync(shots, { recursive: true });

const KEYS = { openai: 'sk-synthetic-sections-0001', server: 'synthetic-server-sections-0002', typed: 'synthetic-server-sections-0005' };
const PASS = 'synthetic passphrase sections 3';
const FILE_PASS = 'synthetic file passphrase 4';
const SECRETS = [...Object.values(KEYS), PASS, FILE_PASS];
const DEBOUNCE = 250; // the settings page saves an edit this long after it's made (options.js)
const LOOPBACK = 'http://127.0.0.1/*';

const profileDir = mkdtempSync(join(tmpdir(), 'narro-sections-profile-'));
const downloads = mkdtempSync(join(tmpdir(), 'narro-sections-downloads-'));
const logs = [];
const errors = [];
const failedRequests = []; // nothing can be reached; these say what was tried
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log(`- ${text}`);

// Synthetic counts on recent days.
const dayKey = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() - offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const bucket = (fields) => ({ clips: 0, failed: 0, attempts: 0, chars: 0, ms: 0, lostMs: 0, estimatedMs: 0, heardMs: 0, micros: 0, unpricedMs: 0, estimatedPriceMs: 0, ...fields });
const usage = { format: 1, recent: [], days: {} };
for (let i = 0; i < 40; i += 1) {
  if (i % 3 === 2) continue;
  const minutes = 2 + ((i * 7) % 11);
  usage.days[dayKey(i)] = {
    'openai|gpt-realtime-2.1-mini': bucket({ clips: minutes * 3, attempts: minutes * 3, chars: minutes * 900, ms: minutes * 60_000, heardMs: Math.round(minutes * 48_000), micros: minutes * 24_000 }),
    ...(i % 5 === 0 ? { 'kokoro|': bucket({ clips: 6, attempts: 6, chars: 1800, ms: 120_000, heardMs: 150_000 }) } : {}),
  };
}
const MOVED = 'http://127.0.0.1:8881/v1';
const MOVED_AGAIN = 'http://127.0.0.1:8882/v1';
const settings = {
  engine: 'kokoro', rate: 1.4, autoScroll: true, kokoro: { voice: 'af_heart', device: 'auto' },
  localServer: { baseUrl: 'http://user:pw@127.0.0.1:8880/v1?token=synthetic-token', model: 'kokoro', voice: 'af_heart', voices: '' },
  localServerProfiles: [{ id: 'default', name: 'Desk', baseUrl: 'http://user:pw@127.0.0.1:8880/v1?token=synthetic-token', model: 'kokoro', voice: 'af_heart', voices: '' }],
  activeLocalProfile: 'default',
  budget: { monthlyLimit: 5, warnAt: 0.8, whenReached: 'warn' },
};

function watch(target) {
  if (!['service_worker', 'page'].includes(target.type())) return Promise.resolve(null);
  return (async () => {
    try {
      if (target.type() === 'service_worker') {
        const worker = await target.worker();
        worker?.on('console', (message) => logs.push(`[worker] ${message.text()}`));
        return worker;
      }
      const page = await target.page();
      page?.on('console', (message) => {
        logs.push(`[page] ${message.text()}`);
        // A request that couldn't be made is checked below, by its address.
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource: net::')) errors.push(message.text());
      });
      page?.on('pageerror', (error) => errors.push(error.message));
      page?.on('requestfailed', (request) => failedRequests.push({ url: request.url(), auth: 'authorization' in request.headers() }));
      return page;
    } catch {
      return null;
    }
  })();
}

// A line logged on purpose, to show the logs are being heard (so finding no key in them means something).
async function heard(context, where) {
  const line = `narro-smoke-canary ${logs.length}`;
  await context.evaluate((text) => console.log(text), line);
  for (let i = 0; i < 40 && !logs.some((logged) => logged.endsWith(line)); i++) await sleep(50);
  assert.ok(logs.some((logged) => logged.endsWith(line)), `the ${where}'s console is heard`);
}

async function start() {
  const browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, userDataDir: profileDir, enableExtensions: [dist],
    // Nothing leaves the machine: no proxy, and no name resolves except localhost.
    args: ['--mute-audio', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
  });
  browser.on('targetcreated', watch);
  const worker = await browser.waitForTarget((target) => target.type() === 'service_worker' && target.url().endsWith('/background.js'));
  await heard(await watch(worker), 'service worker');
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true });
  return { browser, id: new URL(worker.url()).host };
}

// The settings page, opened at `hash` as a link to it would open it.
async function open({ browser, id }, { hash = '', popup = false, width = 900 } = {}) {
  const page = await browser.newPage();
  // Every request for access is noted, with whether it came from a click (user activation).
  await page.evaluateOnNewDocument(() => {
    window.permissionCalls = [];
    const native = chrome.permissions?.request?.bind(chrome.permissions);
    if (!native) return;
    chrome.permissions.request = (request) => {
      window.permissionCalls.push({ active: navigator.userActivation.isActive, origins: request.origins });
      return native(request);
    };
  });
  // Polled on a timer: a tab in the background draws no frames, so it would never be checked again.
  const waitFor = page.waitForFunction.bind(page);
  page.waitForFunction = (check, options = {}, ...args) => waitFor(check, { polling: 50, ...options }, ...args);
  await page.setViewport({ width, height: 900, deviceScaleFactor: 1 });
  await page.goto(`chrome-extension://${id}/${popup ? 'popup.html' : `options.html${hash}`}`);
  if (popup) {
    await page.waitForFunction(() => document.readyState === 'complete');
  } else {
    // Ready: the keys' mode is shown, and init has reached its last handlers.
    await page.waitForFunction(() => !!document.querySelector('#key-storage').dataset.mode && typeof document.querySelector('#local-test').onclick === 'function');
  }
  await heard(page, popup ? 'popup' : 'settings page');
  return page;
}

const storage = (page, area) => page.evaluate((name) => chrome.storage[name].get(null), area);
const stored = async (page) => (await storage(page, 'local')).settings;
const click = (page, selector) => page.$eval(selector, (el) => el.click());
const shown = (page, id) => page.evaluate((section) => {
  location.hash = `#${section}`;
}, id).then(() => page.waitForFunction((section) => !document.querySelector(`#section-${section}`).hidden, {}, id));
async function typeKey(page, selector, value) {
  await page.$eval(selector, (el, text) => {
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}
const setRange = (page, value) => page.$eval('input[type=range][data-key="rate"]', (el, v) => {
  el.value = String(v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return Date.now();
}, value);
async function waitForFile(pattern, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const name = readdirSync(downloads).find((file) => pattern.test(file));
    if (name) return join(downloads, name);
    await sleep(100);
  }
  throw new Error(`No download matching ${pattern}`);
}
async function assertNoSecretsLeaked(page) {
  const local = JSON.stringify(await storage(page, 'local'));
  const sync = JSON.stringify(await storage(page, 'sync'));
  for (const secret of SECRETS) {
    assert.ok(!local.includes(secret), 'no key or passphrase in chrome.storage.local');
    assert.ok(!sync.includes(secret), 'no key or passphrase in chrome.storage.sync');
    assert.ok(!logs.some((line) => line.includes(secret)), 'no key or passphrase in any log');
  }
}
// A backup file chosen in a page's Backups section, shown and waiting for Restore.
async function previewRestore(page, path, { servers = false } = {}) {
  await (await page.$('#section-backups-restore-file')).uploadFile(path);
  await page.waitForFunction(() => !document.querySelector('#section-backups-preview-title').closest('.ds-panel').hidden);
  if (servers) await click(page, '#section-backups-restore-servers');
}
// Restore pressed; resolves, in the page, once it's done, with the time it was.
const restoreNow = (page) => page.evaluate(async () => {
  const line = document.querySelector('#section-backups-restoreStatus');
  const problem = document.querySelector('#section-backups-restoreError');
  line.textContent = '';
  document.querySelector('[data-action="restore"]').click();
  while (!line.textContent && !problem.textContent) await new Promise((r) => setTimeout(r, 5));
  return { at: Date.now(), status: line.textContent, error: problem.textContent };
});

let current;
try {
  // --- First start: Remember ---
  current = await start();
  let a = await open(current);
  await a.evaluate(async (items) => {
    await chrome.storage.local.set(items);
  }, { usage, settings });
  await a.close();
  a = await open(current, { hash: '#voices' });
  await typeKey(a, '#openai-key', KEYS.openai);
  await typeKey(a, '#local-key', KEYS.server);
  await sleep(600);
  await a.close();

  // A direct link to Usage & spend.
  a = await open(current, { hash: '#usage' });
  await a.waitForFunction((key) => document.querySelector('#openai-key').value === key, {}, KEYS.openai);
  assert.equal(await a.$eval('#local-key', (el) => el.value), KEYS.server);
  await assertNoSecretsLeaked(a);
  step('Synthetic keys saved through the page, encrypted');

  await a.waitForFunction(() => document.querySelector('#section-usage-period')?.options.length > 0 && !!document.querySelector('#section-usage .ds-plot svg'));
  const figures = await a.evaluate(() => ({
    hidden: document.querySelector('#section-usage').hidden,
    tab: document.querySelector('#tab-usage').getAttribute('aria-selected'),
    columns: document.querySelectorAll('#section-usage .ds-plot .ds-col').length,
    spend: document.querySelector('#section-usage [data-figure="spend"]').textContent,
    generated: document.querySelector('#section-usage [data-figure="generated"]').textContent,
    heard: document.querySelector('#section-usage [data-figure="heard"]').textContent,
    limit: document.querySelector('#section-usage-limit-amount').value,
    // Drawn at the width it's shown at: one unit of its viewBox a pixel.
    drawn: document.querySelector('#section-usage .ds-plot svg').viewBox.baseVal.width,
    shownAt: document.querySelector('#section-usage .ds-plot svg').getBoundingClientRect().width,
    // Each styled dropdown is drawn once, over its own select.
    dropdowns: [...document.querySelectorAll('#section-usage select')].map((select) => select.closest('.custom-select')?.querySelectorAll('.cs-button').length ?? 0),
    backupsMounted: document.querySelector('#section-backups').childElementCount > 0,
  }));
  assert.equal(figures.hidden, false);
  assert.equal(figures.tab, 'true');
  assert.equal(figures.backupsMounted, false, 'a section is drawn only when shown');
  assert.equal(figures.columns, new Date().getDate(), 'a column a day of this month so far');
  assert.match(figures.spend, /^\$\d+\.\d\d$/);
  assert.notEqual(figures.generated, figures.heard);
  assert.equal(figures.limit, '5');
  assert.ok(Math.abs(figures.drawn - figures.shownAt) <= 2, `the chart is drawn at its width (${figures.drawn} for ${figures.shownAt})`);
  assert.ok(figures.dropdowns.length > 0 && figures.dropdowns.every((n) => n <= 1), `each dropdown drawn at most once (${figures.dropdowns})`);
  for (const scheme of ['light', 'dark']) {
    await a.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await shown(a, 'usage');
    await sleep(400);
    await (await a.$('#section-usage')).screenshot({ path: join(shots, `usage-${scheme}.png`) });
    await shown(a, 'backups');
    await a.waitForFunction(() => !!document.querySelector('#section-backups-sync-on'));
    await sleep(400);
    await (await a.$('#section-backups')).screenshot({ path: join(shots, `backups-${scheme}.png`) });
  }
  await a.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  assert.equal(await a.$$eval('#section-backups .ds-secret', (fields) => fields.every((field) => field.querySelectorAll('button').length === 1)), true, 'one Show button a passphrase field');
  await shown(a, 'reading');
  step('Usage & spend by direct link: figures, a chart drawn at its width, and the limit, light and dark');

  // A direct link to Backups & sync; a backup, with saved servers: no key, no credential in an address.
  const b = await open(current, { hash: '#backups' });
  await b.waitForFunction(() => !!document.querySelector('#section-backups-sync-on'));
  assert.equal(await b.$eval('#section-backups-backupServers', (el) => el.checked), false, 'servers left out unless chosen');
  assert.deepEqual(await storage(b, 'sync'), {}, 'Chrome sync untouched while sync is off');
  await click(b, '#section-backups-backupServers');
  await click(b, '[data-action="backup"]');
  const backupPath = await waitForFile(/^narro-backup-.*\.json$/);
  const backupText = readFileSync(backupPath, 'utf8');
  assert.doesNotMatch(backupText, /synthetic|apiKey|user:pw|token=/);
  assert.match(backupText, /"baseUrl": "http:\/\/127\.0\.0\.1:8880\/v1"/);
  step('Backup by direct link: preferences and, when chosen, saved servers; no key or credential');

  // Two tabs: A's edit waits to be saved while B restores.
  const backup = JSON.parse(backupText);
  backup.preferences = { ...backup.preferences, rate: 1.2, autoScroll: false, 'kokoro.voice': 'af_bella' };
  const restorePath = join(downloads, 'restore-me.json');
  writeFileSync(restorePath, JSON.stringify(backup));
  await previewRestore(b, restorePath);
  const editedAt = await setRange(a, 1.8);
  const restored = await restoreNow(b);
  assert.equal(restored.error, '');
  assert.ok(restored.at - editedAt < DEBOUNCE, `the restore landed while A's edit waited (${restored.at - editedAt} ms)`);
  await a.waitForFunction(() => document.querySelector('input[data-key="autoScroll"]').checked === false && document.querySelector('#kokoro-voices').value === 'af_bella');
  await sleep(600);
  let now = await stored(a);
  assert.equal(now.rate, 1.8, "A's own edit is saved");
  assert.equal(now.autoScroll, false, 'the restore stays');
  assert.equal(now.kokoro.voice, 'af_bella');
  assert.equal(now.engine, 'kokoro', 'the engine is not a page edit');
  await b.waitForFunction(() => document.querySelector('input[data-key="rate"]').value === '1.8');
  step('Two tabs: an edit waiting in one while the other restores a backup keeps both, and both tabs show both');

  // B sets the limit (its Usage tab, drawn now) while A's edit waits; A saves again later.
  await shown(b, 'usage');
  await b.waitForFunction(() => !!document.querySelector('#section-usage-limit-amount'));
  const limitAt = await setRange(a, 1.6);
  await b.$eval('#section-usage-limit-amount', (el) => {
    el.value = '2.5';
    el.dispatchEvent(new Event('change'));
  });
  await b.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings.budget.monthlyLimit === 2.5);
  assert.ok(Date.now() - limitAt < DEBOUNCE + 200);
  await sleep(600);
  await click(a, 'input[data-key="autoScroll"]');
  await sleep(600);
  now = await stored(a);
  assert.deepEqual([now.rate, now.autoScroll, now.budget.monthlyLimit], [1.6, true, 2.5]);
  await a.waitForFunction(() => document.querySelector('#section-usage-limit-amount').value === '2.5');
  await shown(b, 'backups');
  step('Two tabs: the limit set in one while the other edits; later saves keep it, and both show it');

  // Chrome sync: on in B. Another computer's change arrives while A's edit waits; the service worker
  // reconciles on its own.
  await b.$eval('#section-backups-sync-on', (el) => el.click());
  await b.waitForFunction(() => document.querySelector('#section-backups-sync-on').checked);
  await b.waitForFunction(async () => !!(await chrome.storage.sync.get('narroPrefs')).narroPrefs, { timeout: 10_000 });
  let item = (await storage(b, 'sync')).narroPrefs;
  assert.doesNotMatch(JSON.stringify(item), /synthetic|apiKey|127\.0\.0\.1|monthlyLimit|budget/);
  const syncEditAt = await setRange(a, 1.5);
  await b.evaluate(async (synced) => {
    await chrome.storage.sync.set({ narroPrefs: { ...synced, at: Date.now(), prefs: { ...synced.prefs, autoScroll: false, 'kokoro.voice': 'af_sky' } } });
  }, item);
  assert.ok(Date.now() - syncEditAt < DEBOUNCE);
  await a.waitForFunction(() => document.querySelector('input[data-key="autoScroll"]').checked === false, { timeout: 10_000 });
  // The service worker's next reconcile sends the tab's edit.
  await b.waitForFunction(async () => (await chrome.storage.sync.get('narroPrefs')).narroPrefs?.prefs?.rate === 1.5, { timeout: 10_000 });
  now = await stored(a);
  assert.deepEqual([now.rate, now.autoScroll, now.kokoro.voice], [1.5, false, 'af_sky']);
  item = (await storage(b, 'sync')).narroPrefs;
  assert.deepEqual([item.prefs.rate, item.prefs.autoScroll, item.prefs['kokoro.voice']], [1.5, false, 'af_sky']);
  await b.waitForFunction(() => /^On\. In step since/.test(document.querySelector('#section-backups-syncStatus').textContent));
  const syncState = (await storage(b, 'local')).prefSync;
  assert.ok(!syncState.error && !syncState.failures, 'no failure noted');
  assert.equal(await b.evaluate(async () => !!(await chrome.alarms.get('narro-sync-retry'))), false, 'no retry waiting while in step');
  step('Chrome sync: another computer\'s change taken by the service worker while a tab\'s edit waited; both kept, and sent');

  // The keys file, then "Until the browser closes", keys removed, and the file imported again.
  await b.$eval('#section-backups details.ds-keys', (el) => { el.open = true; }); // opened, as a person would
  await b.$eval('#section-backups-keysServers', (el) => el.click());
  await b.type('#section-backups-keys-pass', FILE_PASS);
  await b.type('#section-backups-keys-pass2', FILE_PASS);
  await click(b, '[data-action="keys-export"]');
  const keysPath = await waitForFile(/^narro-keys-.*\.json$/, 30_000);
  const keysText = readFileSync(keysPath, 'utf8');
  assert.match(keysText, /"format": "narro-keys"/);
  assert.doesNotMatch(keysText, /synthetic|127\.0\.0\.1/);
  assert.equal(await b.$eval('#section-backups-keys-pass', (el) => el.value), '');
  assert.equal(await b.$eval('#section-backups-exportStatus', (el) => el.textContent), 'Downloaded 1 API key and 1 server key, encrypted. Keep the file and its passphrase apart.');
  await a.$eval('input[name="key-mode"][value="session"]', (el) => el.click());
  await a.waitForFunction(() => document.querySelector('#key-storage').dataset.mode === 'session');
  await typeKey(a, '#openai-key', '');
  await typeKey(a, '#local-key', '');
  await sleep(600);
  await b.waitForFunction(() => document.querySelector('#openai-key').value === '');
  await (await b.$('#section-backups-keys-file')).uploadFile(keysPath);
  await b.type('#section-backups-import-pass', FILE_PASS);
  await click(b, '[data-action="keys-import"]');
  await b.waitForFunction(() => document.querySelector('#section-backups-importStatus').textContent || document.querySelector('#section-backups-importError').textContent, { timeout: 30_000 });
  assert.equal(await b.$eval('#section-backups-importError', (el) => el.textContent), '');
  assert.equal(await b.$eval('#section-backups-importStatus', (el) => el.textContent), 'Imported 1 API key and 1 server key.');
  await a.waitForFunction((keys) => document.querySelector('#openai-key').value === keys.openai && document.querySelector('#local-key').value === keys.server, {}, KEYS);
  const record = (await storage(a, 'local')).secretStore;
  assert.deepEqual([record.mode, record.box], ['session', undefined], 'nothing about the keys on disk');
  await assertNoSecretsLeaked(a);
  step('Keys file: exported encrypted; imported in "Until the browser closes"; shown in both tabs, nothing on disk');
  await current.browser.close();

  // --- Second start: the session's keys are gone; then a passphrase, locked, and a restore ---
  current = await start();
  a = await open(current, { hash: '#keys' });
  assert.equal(await a.$eval('#key-storage', (el) => el.dataset.mode), 'session');
  assert.equal(await a.$eval('#openai-key', (el) => el.value), '');
  assert.equal((await stored(a)).rate, 1.5, 'the settings stay');
  step('Restart: keys imported for the session are gone; settings and sync stay');

  await typeKey(a, '#openai-key', KEYS.openai);
  await typeKey(a, '#local-key', KEYS.server);
  await sleep(600);
  await a.$eval('input[name="key-mode"][value="passphrase"]', (el) => el.click());
  await a.type('#key-new', PASS);
  await a.type('#key-confirm', PASS);
  await click(a, '#key-setup-save');
  await a.waitForFunction(() => document.querySelector('#key-storage').dataset.mode === 'passphrase' && document.querySelector('#key-setup').hidden, { timeout: 30_000 });
  await click(a, '#key-lock-now');
  await a.waitForFunction(() => document.querySelector('#key-lock').dataset.locked === 'true');
  // Locked: in another tab, opened at Backups, a backup whose saved server moved is restored; the key
  // kept for it can't be given out.
  const c = await open(current, { hash: '#backups' });
  await c.waitForFunction(() => !!document.querySelector('#section-backups-restore-file'));
  const moved = JSON.parse(backupText);
  moved.servers.profiles[0].baseUrl = MOVED;
  const movedPath = join(downloads, 'moved.json');
  writeFileSync(movedPath, JSON.stringify(moved));
  await previewRestore(c, movedPath, { servers: true });
  const lockedRestore = await restoreNow(c);
  assert.equal(lockedRestore.error, '');
  assert.match(lockedRestore.status, /Restored .*1 saved server\. One setting that would let Narro spend more without asking was kept as it is here\. 1 server key went with a server whose address changed\./);
  assert.equal((await stored(a)).localServerProfiles[0].baseUrl, MOVED);
  assert.equal((await stored(a)).budget.monthlyLimit, 2.5, "the backup's higher limit was not agreed to, so the lower one stays");
  await a.waitForFunction((url) => document.querySelector('[data-key="localServer.baseUrl"]').value === url, {}, MOVED);
  await a.type('#key-passphrase', PASS);
  await a.$eval('#key-unlock', (form) => form.requestSubmit());
  await a.waitForFunction((key) => document.querySelector('#openai-key').value === key, { timeout: 30_000 }, KEYS.openai);
  assert.equal(await a.$eval('#local-key', (el) => el.value), '', 'the moved server has no key');
  assert.equal(await c.$eval('#local-key', (el) => el.value), '', 'nor in the other tab');
  assert.equal((await storage(a, 'local')).secretStore.drop, undefined, 'the note of keys to remove is gone once they are');
  await assertNoSecretsLeaked(a);
  step('Passphrase, locked: a restore in another tab moves a saved server; once unlocked, its key is gone and the others stay');

  // Spending more is agreed to only by ticking the box that lists it. The box is shown for the
  // backup's higher limit; another tab changing the limit changes what's listed and takes the yes
  // back; a restore with the box left unticked keeps the limit; ticked, the backup's limit is restored.
  const u = await open(current, { hash: '#usage' });
  await u.waitForFunction(() => !!document.querySelector('#section-usage-limit-amount'));
  const setLimit = async (value, saved) => {
    await u.$eval('#section-usage-limit-amount', (el, v) => {
      el.value = v;
      el.dispatchEvent(new Event('change'));
    }, value);
    await u.waitForFunction(async (want) => (await chrome.storage.local.get('settings')).settings.budget.monthlyLimit === want, {}, saved);
  };
  const looserRow = () => c.$eval('#section-backups-restore-looser', (box) => ({
    shown: !box.closest('label').hidden, ticked: box.checked, text: box.closest('label').textContent,
  }));
  await c.bringToFront();
  await previewRestore(c, backupPath);
  let row = await looserRow();
  assert.deepEqual([row.shown, row.ticked], [true, false], 'listed, and unticked until the reader ticks it');
  assert.match(row.text, /^Also allow a higher monthly spending limit \(\$5\.00\), as this backup has it/);
  await click(c, '#section-backups-restore-looser');
  await setLimit('', 0);
  await c.waitForFunction(() => document.querySelector('#section-backups-restore-looser').closest('label').hidden, { timeout: 10_000 });
  await setLimit('1', 1);
  await c.waitForFunction(() => !document.querySelector('#section-backups-restore-looser').closest('label').hidden, { timeout: 10_000 });
  row = await looserRow();
  assert.deepEqual([row.shown, row.ticked], [true, false], 'listed again, and the yes given before is taken back');
  const unticked = await restoreNow(c);
  assert.equal(unticked.error, '');
  assert.match(unticked.status, /One setting that would let Narro spend more without asking was kept as it is here\./);
  assert.equal((await stored(a)).budget.monthlyLimit, 1, 'unticked: the limit stays');
  await previewRestore(c, backupPath);
  await click(c, '#section-backups-restore-looser');
  const agreed = await restoreNow(c);
  assert.equal(agreed.error, '');
  assert.doesNotMatch(agreed.status, /spend more/);
  assert.equal((await stored(a)).budget.monthlyLimit, 5, "ticked: the backup's limit");
  await u.waitForFunction(() => /^5(\.00)?$/.test(document.querySelector('#section-usage-limit-amount').value));
  await u.close();
  step('Restore: a higher limit only with the box ticked; another tab changing the limit relists it and takes the yes back');

  // A restored voice that needs access to its host: chosen from a click on the section's button, as
  // an engine card chooses it. Chrome can grant a previously approved optional host without showing
  // its prompt: approve only the loopback host, only for this test extension, then take it back.
  const manager = await current.browser.newPage();
  await manager.goto('chrome://extensions/');
  await manager.evaluate(({ id, origin }) => chrome.developerPrivate.addHostPermission(id, origin), { id: current.id, origin: LOOPBACK });
  await manager.close();
  await c.evaluate((origin) => chrome.permissions.remove({ origins: [origin] }), LOOPBACK);
  assert.equal(await c.evaluate((origin) => chrome.permissions.contains({ origins: [origin] }), LOOPBACK), false);
  const wantsServer = JSON.parse(backupText);
  wantsServer.preferences = { ...wantsServer.preferences, engine: 'localServer', rate: 1.3 };
  delete wantsServer.servers;
  const wantsPath = join(downloads, 'wants-server.json');
  writeFileSync(wantsPath, JSON.stringify(wantsServer));
  await c.bringToFront();
  await previewRestore(c, wantsPath);
  const needsClick = await restoreNow(c);
  assert.equal(needsClick.error, '');
  now = await stored(c);
  assert.deepEqual([now.engine, now.rate], ['kokoro', 1.3], 'the rest restored; the voice waits for access');
  assert.equal(await c.$$eval('#section-backups .ds-access:not([hidden])', (buttons) => buttons.length), 1, 'one button to ask for access');
  assert.deepEqual(await c.evaluate(() => window.permissionCalls), [], 'nothing asked without a click');
  await c.click('#section-backups .ds-access:not([hidden])');
  await c.waitForFunction(async () => {
    const { settings: saved } = await chrome.storage.local.get('settings');
    const { pendingEngine } = await chrome.storage.session.get('pendingEngine');
    return saved?.engine === 'localServer' && pendingEngine?.done === 'applied';
  }, { timeout: 10_000 });
  const asked = await c.evaluate(() => ({ calls: window.permissionCalls, status: document.querySelector('#section-backups-restoreStatus').textContent }));
  assert.deepEqual(asked.calls, [{ active: true, origins: [LOOPBACK] }], 'asked once, from the click, for the loopback host only');
  assert.doesNotMatch(asked.status, /couldn't ask/i);
  assert.match(asked.status, /^Access given\. Narro now reads with /);
  await a.waitForFunction(() => document.querySelector('.card[data-engine="localServer"]').getAttribute('aria-checked') === 'true');
  step('Restore: a voice needing access is chosen from the click, as an engine card chooses it; the other tab follows');

  // A key saved for the server in use is sent to it (so the check below, that a key never goes to a
  // moved server, can see one when it is sent).
  await typeKey(a, '#local-key', KEYS.server);
  await sleep(600);
  const d = await open(current, { hash: '#voices' });
  for (let i = 0; i < 100 && !failedRequests.some(({ url, auth }) => auth && url.startsWith(`${MOVED}/`)); i++) await sleep(50);
  assert.ok(failedRequests.some(({ url, auth }) => auth && url.startsWith(`${MOVED}/`)), 'a saved key is sent to its own server');
  await d.close();
  // A key typed in A, not yet saved, while C restores a backup that moves the server: it never goes
  // to the new address, and once both are done no key is kept for the server.
  const movedAgain = JSON.parse(backupText);
  movedAgain.servers.profiles[0].baseUrl = MOVED_AGAIN;
  delete movedAgain.preferences.engine;
  const movedAgainPath = join(downloads, 'moved-again.json');
  writeFileSync(movedAgainPath, JSON.stringify(movedAgain));
  await previewRestore(c, movedAgainPath, { servers: true });
  const typedAt = await a.$eval('#local-key', (el, text) => {
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return Date.now();
  }, KEYS.typed);
  const movedWhileTyped = await restoreNow(c);
  assert.equal(movedWhileTyped.error, '');
  assert.ok(movedWhileTyped.at - typedAt < 300, `the restore landed while the typed key waited (${movedWhileTyped.at - typedAt} ms)`);
  assert.match(movedWhileTyped.status, /1 server key went with a server whose address changed\./, 'the key saved for the old address is forgotten');
  await a.waitForFunction(() => document.querySelector('#local-key').value === '' && /address changed elsewhere/.test(document.querySelector('#status').textContent));
  await sleep(600);
  assert.equal((await stored(a)).localServer.baseUrl, MOVED_AGAIN);
  const e = await open(current, { hash: '#voices' });
  assert.equal(await e.$eval('#local-key', (el) => el.value), '', 'no key kept for the moved server');
  assert.equal(await c.$eval('#local-key', (el) => el.value), '');
  for (let i = 0; i < 40 && !failedRequests.some(({ url }) => url.startsWith(`${MOVED_AGAIN}/`)); i++) await sleep(50);
  await e.close();
  step('A key typed while another tab restores a backup moving its server: dropped, never sent to the new address');

  // The popup shows none of it.
  const popup = await open(current, { popup: true, width: 380 });
  await sleep(300);
  const popupView = await popup.evaluate(() => ({
    sections: document.querySelectorAll('[id^="section-usage"], [id^="section-backups"]').length,
    text: document.body.innerText,
  }));
  assert.equal(popupView.sections, 0);
  assert.doesNotMatch(popupView.text, /Usage & spend|Backups & sync|Monthly spending limit/);
  step('The popup shows no usage or backups');

  await assertNoSecretsLeaked(a);
  assert.deepEqual(errors, [], 'no errors on any page');
  // The only requests made were to the synthetic local server, once it was the voice in use (its
  // models and voices); nothing went anywhere else, and no key went to the address it moved to.
  assert.ok(failedRequests.some(({ url }) => url.startsWith(`${MOVED_AGAIN}/`)), 'the moved server was asked for its lists');
  for (const { url, auth } of failedRequests) {
    assert.ok(url.startsWith(`${MOVED}/`) || url.startsWith(`${MOVED_AGAIN}/`), `a request only to the synthetic server: ${url}`);
    if (url.startsWith(`${MOVED_AGAIN}/`)) assert.equal(auth, false, `no key sent to the moved server: ${url}`);
  }
  console.log(`PASS: settings sections in Chrome for Testing (${logs.length} console lines checked). Screenshots in ${shots}`);
} catch (error) {
  // Everything here is synthetic, so the logs can be shown to explain a failure.
  console.error(logs.slice(-30).join('\n'));
  console.error(errors.join('\n'));
  throw error;
} finally {
  try {
    await current?.browser.close();
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
    rmSync(downloads, { recursive: true, force: true });
  }
}
