// The API key vault in a real browser: Chrome for Testing, the built extension, and one temporary
// profile used across five starts of the browser. Only synthetic keys, a synthetic passphrase and
// the loopback mock speech server are used; nothing leaves this computer.
//
//   npm run build
//   CHROME_FOR_TESTING=<path to Chrome for Testing> node scripts/smoke-key-vault.mjs [dist]
//
// Covers: Remember across a reload and a restart; Passphrase set, locked by a restart, reading refused
// and the keys unlocked from the toolbar popup; a local server without a key reading while other keys are locked, and one with a key
// refused; the idle lock (looking doesn't start it again, speaking and editing do, once due the keys
// are refused, and with nothing open the alarm locks them: a real minute's wait); Lock now; reset with
// its box; Until the browser closes, forgotten by a restart; and that no key or passphrase reaches
// storage in the clear, a locked page, any console heard (each is checked to be heard), or a server
// it wasn't meant for.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';
import { KEYS_LOCKED_MESSAGE } from '../src/key-modes.js';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv[2] || 'dist');

const KEYS = {
  openai: 'sk-synthetic-openai-0000',
  server: 'synthetic-server-key-1111',
  edited: 'sk-synthetic-edited-2222',
};
const PASS = 'synthetic passphrase 3333';
const SECRETS = [...Object.values(KEYS), PASS];

const profileDir = mkdtempSync(join(tmpdir(), 'narro-key-vault-'));
const server = await startMockServer();
// An ordinary page for the toolbar popup to open over.
const article = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html lang="en"><head><title>A synthetic page</title></head><body><p>A short synthetic page to read.</p></body></html>');
}).listen(0, '127.0.0.1');
await new Promise((done) => article.once('listening', done));
const logs = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const step = (text) => console.log(`- ${text}`);

// Every console message and error from Narro's pages, popup, offscreen document and service worker.
// Each target is heard once; resolves with the page or worker being heard (null if it's not one).
// The offscreen document has no URL yet when it's created, so a change of target is looked at too.
const watched = new Map();
function watch(target) {
  const offscreen = target.url().includes('offscreen.html') || target.url().endsWith('/popup.html');
  if (!['service_worker', 'page'].includes(target.type()) && !offscreen) return Promise.resolve(null);
  if (!watched.has(target)) {
    watched.set(target, (async () => {
      try {
        if (target.type() === 'service_worker') {
          const worker = await target.worker();
          worker?.on('console', (message) => logs.push(`[worker] ${message.text()}`));
          return worker;
        }
        // The toolbar popup is a page Puppeteer doesn't list as one: it's reached with asPage().
        const page = (target.type() === 'page' ? await target.page() : null) ?? await target.asPage();
        page?.on('console', (message) => logs.push(`[${target.url()}] ${message.text()}`));
        page?.on('pageerror', (error) => logs.push(`[${target.url()}] ${error.message}`));
        return page;
      } catch {
        return null; // a target that closed meanwhile
      }
    })());
  }
  return watched.get(target);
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
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  });
  browser.on('targetcreated', watch);
  browser.on('targetchanged', watch);
  const worker = await browser.waitForTarget((target) => target.type() === 'service_worker' && target.url().endsWith('/background.js'));
  await heard(await watch(worker), 'service worker');
  return { browser, id: new URL(worker.url()).host };
}

// The settings page at API keys, once the key vault has answered and the engine in use is shown.
async function open({ browser, id }) {
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${id}/options.html#keys`);
  await page.waitForFunction(() => !!document.querySelector('#key-storage').dataset.mode && !!document.querySelector('.card[aria-checked="true"]'));
  await heard(page, 'settings page');
  return page;
}

// The toolbar popup (popup.html), opened from Narro's button over an ordinary page, as a person opens it.
async function openPopup({ browser, id }) {
  const tab = await browser.newPage();
  await tab.goto(`http://127.0.0.1:${article.address().port}/`);
  const extension = (await browser.extensions()).get(id);
  const target = browser.waitForTarget((t) => t.url() === `chrome-extension://${id}/popup.html`, { timeout: 10000 });
  await tab.triggerExtensionAction(extension);
  const popup = await watch(await target);
  await popup.waitForFunction(() => document.querySelector('#rate-out').textContent !== '');
  await heard(popup, 'popup');
  return { popup, tab };
}

const mode = (page) => page.$eval('#key-storage', (el) => el.dataset.mode);
const locked = (page) => page.$eval('#key-lock', (el) => el.dataset.locked === 'true');
const field = (page, selector) => page.$eval(selector, (el) => ({ value: el.value, disabled: el.disabled }));
const click = (page, selector) => page.$eval(selector, (el) => el.click());
// Types as a person would into a field on show (another engine's is filled the same way, by events),
// then leaves the field, which sends the key at once.
async function typeKey(page, selector, value) {
  const shown = await page.$eval(selector, (el) => {
    el.value = '';
    return el.offsetParent !== null;
  });
  if (shown && value) await page.type(selector, value);
  else await page.$eval(selector, (el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  await page.$eval(selector, (el) => el.dispatchEvent(new Event('change', { bubbles: true })));
}
const storage = (page, area) => page.evaluate((name) => chrome.storage[name].get(null), area);
const deadline = async (page) => (await storage(page, 'session')).secretDeadline;
async function setSettings(page, change) {
  await page.evaluate(async (patch) => {
    const { settings } = await chrome.storage.local.get('settings');
    const next = { ...settings, ...patch, localServer: { ...settings?.localServer, ...patch.localServer } };
    if (!patch.localServer) next.localServer = settings?.localServer;
    await chrome.storage.local.set({ settings: next });
  }, change);
  await sleep(300);
}
// Asks the service worker to speak a sentence, as the reading page does. Resolves with its answer.
// Each is a new sentence, so it's never played from the audio already made.
let spoken = 0;
async function speak(page) {
  const text = `A short sample, number ${++spoken}.`;
  const answer = await page.evaluate((sentence) => chrome.runtime.sendMessage({ type: 'speak', seq: Date.now() % 1e6, text: sentence, prefetch: [] }), text);
  await sleep(150);
  await page.evaluate(() => chrome.runtime.sendMessage({ type: 'stop' }));
  return answer;
}
const speechRequests = () => server.requests.filter((request) => request.method === 'POST' && request.path === '/v1/audio/speech');
async function nextSpeechRequest(before) {
  for (let i = 0; i < 100 && speechRequests().length <= before; i++) await sleep(50);
  return speechRequests()[before];
}

// Nothing secret anywhere it shouldn't be: storage on disk (local), logs, and the page's own HTML.
async function assertNoSecretsLeaked(page, { pageHtml = false } = {}) {
  const local = JSON.stringify(await storage(page, 'local'));
  const session = JSON.stringify(await storage(page, 'session'));
  for (const secret of SECRETS) {
    assert.ok(!local.includes(secret), 'no key or passphrase in chrome.storage.local');
    assert.ok(!session.includes(PASS), 'no passphrase in chrome.storage.session');
    assert.ok(!logs.some((line) => line.includes(secret)), 'no key or passphrase in any log');
    if (pageHtml) assert.ok(!(await page.content()).includes(secret), 'no key in the page');
  }
}

let current;
try {
  // --- First start: Remember (the default), then Passphrase ---
  current = await start();
  let page = await open(current);
  await setSettings(page, { engine: 'localServer', localServer: { baseUrl: server.url, model: 'kokoro', voice: 'af_heart', voices: '' } });
  await page.reload();
  page = await open(current);
  assert.equal(await mode(page), 'remember');
  await typeKey(page, '#openai-key', KEYS.openai);
  await typeKey(page, '#local-key', KEYS.server);
  await sleep(500);
  await page.reload();
  await page.waitForFunction((key) => document.querySelector('#openai-key').value === key, {}, KEYS.openai);
  assert.equal((await field(page, '#local-key')).value, KEYS.server);
  await assertNoSecretsLeaked(page);
  step('Remember: keys saved encrypted and shown again after a reload');

  let before = speechRequests().length;
  assert.deepEqual(await speak(page), { ok: true, backup: null }); // the main voice reads: no backup
  assert.equal((await nextSpeechRequest(before))?.auth, `Bearer ${KEYS.server}`);
  const offscreen = await current.browser.waitForTarget((target) => target.url().includes('offscreen.html'));
  await heard(await watch(offscreen), 'offscreen document');
  step('Remember: the service worker speaks with the server\'s key');

  await page.$eval('input[name="key-mode"][value="passphrase"]', (el) => el.click());
  await page.type('#key-new', PASS);
  await page.type('#key-confirm', PASS);
  await click(page, '#key-setup-save');
  await page.waitForFunction(() => document.querySelector('#key-storage').dataset.mode === 'passphrase' && document.querySelector('#key-setup').hidden, { timeout: 20000 });
  assert.equal(await locked(page), false);
  assert.equal(await page.$eval('#key-idle', (el) => el.value), '0', 'unlocked until the browser closes by default');
  assert.equal((await deadline(page)).at, null);

  // A second server without a key: a copy of the first, its key then cleared.
  await click(page, '#local-add');
  await page.waitForFunction(() => document.querySelector('#local-profile').options.length === 2);
  await page.waitForFunction((key) => document.querySelector('#local-key').value === key, {}, KEYS.server);
  await typeKey(page, '#local-key', '');
  await sleep(500);
  const servers = await page.$$eval('#local-profile option', (options) => options.map((option) => option.value));
  const [keyed, keyless] = servers;
  const ids = (await storage(page, 'local')).secretStore.ids;
  assert.deepEqual(ids, ['openai', `profile:${keyed}`], 'the record names its keys, never their values');
  await assertNoSecretsLeaked(page);
  step('Passphrase set; idle lock "only when the browser closes"; a second server without a key');
  await current.browser.close();

  // --- Second start: locked; key-free server works; unlock from the popup; idle lock; Lock now ---
  current = await start();
  page = await open(current);
  assert.equal(await mode(page), 'passphrase');
  assert.equal(await locked(page), true, 'a restart locks the keys');
  assert.deepEqual(await field(page, '#openai-key'), { value: '', disabled: true });
  assert.equal((await storage(page, 'session')).secretSession, undefined);
  await assertNoSecretsLeaked(page, { pageHtml: true });
  step('Restart: locked, key fields empty and disabled');

  await setSettings(page, { activeLocalProfile: keyless });
  before = speechRequests().length;
  assert.deepEqual(await speak(page), { ok: true, backup: null }); // the main voice reads: no backup
  assert.equal((await nextSpeechRequest(before))?.auth, null, 'sent without any key');
  step('Locked: a local server without a key still reads');

  await setSettings(page, { activeLocalProfile: keyed });
  before = speechRequests().length;
  assert.deepEqual(await speak(page), { error: KEYS_LOCKED_MESSAGE, code: 'locked' });
  await setSettings(page, { engine: 'openai' });
  assert.deepEqual(await speak(page), { error: KEYS_LOCKED_MESSAGE, code: 'locked' });
  await sleep(300);
  assert.equal(speechRequests().length, before, 'nothing sent');
  step('Locked: a server with a key, and a cloud voice, say the keys are locked');

  const { popup, tab } = await openPopup(current);
  const passphrase = '#unlock input[type=password]';
  await popup.waitForFunction(() => !document.querySelector('#unlock').hidden && !document.querySelector('#unlock form').hidden);
  await assertNoSecretsLeaked(popup, { pageHtml: true });
  await popup.click('#read');
  await popup.waitForFunction(() => document.querySelector('#status').textContent === 'Unlock your API keys to read with this voice.');
  assert.equal(await popup.$eval(passphrase, (el) => el === document.activeElement), true, 'Read leads to the passphrase');
  assert.equal(await popup.evaluate(async () => (await chrome.storage.session.get('readerState')).readerState ?? null), null, 'and nothing reads');
  await popup.type(passphrase, 'not the passphrase');
  await popup.$eval('#unlock form', (form) => form.requestSubmit());
  await popup.waitForFunction(() => document.querySelector('#unlock .key-error').textContent !== '', { timeout: 20000 });
  assert.equal(await popup.$eval('#unlock .key-error', (el) => el.textContent), "That passphrase isn't right.");
  await popup.$eval(passphrase, (el) => { el.value = ''; });
  await popup.type(passphrase, PASS);
  await popup.$eval('#unlock form', (form) => form.requestSubmit());
  await popup.waitForFunction(() => document.querySelector('#unlock form').hidden && document.querySelector('#status').textContent === 'Keys unlocked.', { timeout: 20000 });
  assert.equal(await popup.evaluate(() => document.activeElement?.id), 'read', 'then back to Read');
  await assertNoSecretsLeaked(popup, { pageHtml: true });
  await page.waitForFunction((key) => document.querySelector('#openai-key').value === key && !document.querySelector('#openai-key').disabled, {}, KEYS.openai);
  await popup.close().catch(() => {});
  await tab.close();
  step('Popup: Read asks for the passphrase; a wrong one is refused; the right one unlocks, and the settings tab follows');

  await setSettings(page, { engine: 'localServer' });
  await page.select('#key-idle', '1');
  await page.waitForFunction(() => document.querySelector('#key-state-text').textContent.includes('1 minute'));
  const first = (await deadline(page)).at;
  assert.ok(Math.abs(first - (Date.now() + 60_000)) < 10_000, 'due a minute from now');
  const alarm = await page.evaluate(() => chrome.alarms.get('narro-key-lock'));
  assert.ok(alarm && Math.abs(alarm.scheduledTime - first) < 2000, 'an alarm to wake Narro when due');
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await open(current).then((other) => other.close());
  }
  await sleep(7000);
  assert.equal((await deadline(page)).at, first, 'opening and reloading pages (reading the status) is not use');
  before = speechRequests().length;
  assert.deepEqual(await speak(page), { ok: true, backup: null }); // the main voice reads: no backup
  assert.equal((await nextSpeechRequest(before))?.auth, `Bearer ${KEYS.server}`);
  const afterSpeaking = (await deadline(page)).at;
  assert.ok(afterSpeaking >= first + 6000, 'speaking with a key starts the time again');
  await sleep(7000);
  await page.waitForFunction(() => !document.querySelector('#openai-key').disabled);
  await typeKey(page, '#openai-key', KEYS.edited);
  await sleep(500);
  assert.ok((await deadline(page)).at >= afterSpeaking + 6000, 'editing a key starts it again');
  step('Idle lock: looking leaves the deadline alone; speaking and editing move it; an alarm is set');

  // The minute passes (brought forward here rather than waited for).
  await page.evaluate(async () => {
    const { secretDeadline } = await chrome.storage.session.get('secretDeadline');
    await chrome.storage.session.set({ secretDeadline: { ...secretDeadline, at: Date.now() + 1500 } });
  });
  await sleep(2500);
  assert.deepEqual(await speak(page), { error: KEYS_LOCKED_MESSAGE, code: 'locked' }, 'locked from the deadline on');
  await page.waitForFunction(() => document.querySelector('#key-lock').dataset.locked === 'true' && document.querySelector('#openai-key').disabled, { timeout: 10000 });
  assert.equal((await storage(page, 'session')).secretSession, undefined, 'and the unlocked key is gone');
  step('Idle lock: once due, keys are refused and the settings tab shows them locked');

  await page.type('#key-passphrase', PASS);
  await page.$eval('#key-unlock', (form) => form.requestSubmit());
  await page.waitForFunction((key) => document.querySelector('#openai-key').value === key, { timeout: 20000 }, KEYS.edited);

  // The minute waited for, this time, with no Narro page open and nothing in use: only the alarm
  // can lock the keys. Looked at from the service worker's storage, not through the key store, as a
  // read of the key store would find the time up and lock them itself.
  const due = (await deadline(page)).at;
  await page.close();
  const worker = await watch(await current.browser.waitForTarget((target) => target.type() === 'service_worker' && target.url().endsWith('/background.js')));
  const unlockedKeyKept = () => worker.evaluate(async () => !!(await chrome.storage.session.get('secretSession')).secretSession);
  assert.equal(await unlockedKeyKept(), true);
  while (Date.now() < due + 45_000 && await unlockedKeyKept()) await sleep(2000);
  assert.equal(await unlockedKeyKept(), false, 'the alarm locked the keys');
  assert.ok(Date.now() >= due, 'not before they were due');
  page = await open(current);
  assert.equal(await locked(page), true);
  step('Idle lock: with nothing open, the alarm locks the keys once the minute is up');

  await page.type('#key-passphrase', PASS);
  await page.$eval('#key-unlock', (form) => form.requestSubmit());
  // Unlocked once the page says so. The key field fills a moment earlier, straight from the key
  // store, while the lock controls still show the status read before (data-locked "true").
  await page.waitForFunction(() => document.querySelector('#key-status').textContent === 'Keys unlocked.', { timeout: 20000 });
  assert.equal(await locked(page), false);
  await page.waitForFunction((key) => document.querySelector('#openai-key').value === key, { timeout: 20000 }, KEYS.edited);
  await page.click('#key-lock-now'); // pressed as a person would: the button is on show
  await page.waitForFunction(() => document.querySelector('#key-status').textContent === 'Keys locked.', { timeout: 10000 });
  assert.equal(await locked(page), true);
  assert.equal((await storage(page, 'session')).secretSession, undefined);
  // The field is disabled with the lock; it empties from its own read of the key store, which can
  // answer just after the lock is announced.
  assert.equal((await field(page, '#openai-key')).disabled, true);
  await page.waitForFunction(() => document.querySelector('#openai-key').value === '', { timeout: 10000 });
  await assertNoSecretsLeaked(page, { pageHtml: true });
  step('Lock now: locked at once, fields emptied');

  await click(page, '#key-forgot');
  assert.equal(await page.$eval('#key-reset-confirm', (el) => el.disabled), true, 'Reset waits for the box');
  await page.$eval('#key-reset-consent', (el) => el.click());
  await click(page, '#key-reset-confirm');
  await page.waitForFunction(() => document.querySelector('#key-storage').dataset.mode === 'remember' && !document.querySelector('#openai-key').disabled);
  assert.equal((await field(page, '#openai-key')).value, '');
  const record = (await storage(page, 'local')).secretStore;
  assert.deepEqual(record, { v: 1, mode: 'remember', box: null });
  step('Reset (box ticked): every key and the passphrase deleted; back to Remember');
  await current.browser.close();

  // --- Third start: still reset; a key saved again ---
  current = await start();
  page = await open(current);
  assert.equal(await mode(page), 'remember');
  assert.deepEqual(await field(page, '#openai-key'), { value: '', disabled: false });
  assert.deepEqual(await field(page, '#local-key'), { value: '', disabled: false });
  await assertNoSecretsLeaked(page, { pageHtml: true });
  await typeKey(page, '#openai-key', KEYS.openai);
  await sleep(500);
  assert.ok((await storage(page, 'local')).secretStore.box, 'saved encrypted');
  await assertNoSecretsLeaked(page);
  step('Restart after reset: no keys, Remember; a key saved again');
  await current.browser.close();

  // --- Fourth start: Remember kept it; then Until the browser closes ---
  current = await start();
  page = await open(current);
  assert.equal(await mode(page), 'remember');
  await page.waitForFunction((key) => document.querySelector('#openai-key').value === key, {}, KEYS.openai);
  step('Restart in Remember: the key is still there (its device key outlives the browser)');

  await page.$eval('input[name="key-mode"][value="session"]', (el) => el.click());
  await page.waitForFunction(() => document.querySelector('#key-storage').dataset.mode === 'session');
  assert.equal((await field(page, '#openai-key')).value, KEYS.openai, 'still shown while the browser is open');
  const kept = (await storage(page, 'local')).secretStore;
  assert.deepEqual([kept.mode, kept.box], ['session', undefined], 'nothing about the key left on disk');
  await assertNoSecretsLeaked(page);
  step('Until the browser closes: the key moves out of the profile on disk');
  await current.browser.close();

  // --- Fifth start: forgotten ---
  current = await start();
  page = await open(current);
  assert.equal(await mode(page), 'session');
  assert.deepEqual(await field(page, '#openai-key'), { value: '', disabled: false });
  await assertNoSecretsLeaked(page, { pageHtml: true });
  step('Restart in Until the browser closes: the key is gone, and can be entered again');

  assert.ok(!server.requests.some((request) => request.auth && request.auth !== `Bearer ${KEYS.server}`), 'the server only ever got its own key');
  console.log(`PASS: key vault in Chrome for Testing (${logs.length} console lines checked).`);
} catch (error) {
  // The keys here are synthetic, so the logs can be shown to explain a failure.
  console.error(logs.slice(-30).join('\n'));
  throw error;
} finally {
  try {
    await current?.browser.close();
  } finally {
    await server.close();
    article.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
}
