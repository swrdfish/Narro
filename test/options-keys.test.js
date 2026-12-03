import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { inProcessLocks, hasSecretFields, STORE_KEY, SESSION_KEY, POLICY_KEY, DEADLINE_KEY } from '../src/secrets.js';
import { storageArea, combinedOnChanged, fakeIndexedDB } from './fake-chrome.js';

// The settings page and popup as built, with the real key vault (secrets.js through
// key-vault-adapter.js) over stand-ins for Chrome's storage, the extension's IndexedDB and Web Locks.
// Each test is one Chrome profile; its pages are tabs sharing that profile's storage.
const script = (await build({
  entryPoints: ['src/options.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116',
})).outputFiles[0].text;
const OPTIONS_HTML = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const MODELS = { openai: { 'gpt-realtime-2.1-mini': 'gpt-realtime-2.1-mini' }, gemini: {}, cost: {}, local: {} };
const PASS = 'correct horse battery';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Closed at the end, which stops their timers (the page checks the date at midnight) so the run ends.
const pages = [];
after(() => { for (const window of pages) window.close(); });

async function until(check, what = 'the page to settle', timeout = 8000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(10);
  }
}

function profile(settings) {
  const local = storageArea('local');
  const session = storageArea('session');
  if (settings) local.data.set('settings', settings);
  return {
    local, session, idb: fakeIndexedDB(), locks: inProcessLocks(), onChanged: combinedOnChanged(local, session),
    restart() { session.clear(); }, // Chrome closed and opened again
    stored: () => JSON.stringify([...local.data, ...session.data]),
  };
}

function openPage(browser, { popup = false } = {}) {
  const dom = new JSDOM(OPTIONS_HTML, { url: `chrome-extension://narro-test/options.html${popup ? '?popup' : ''}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  pages.push(window);
  const messages = [];
  const requests = [];
  window.structuredClone = structuredClone;
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
  Object.defineProperty(window.navigator, 'locks', { value: browser.locks, configurable: true });
  window.indexedDB = browser.idb;
  window.confirm = () => true;
  window.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), auth: init.headers?.Authorization ?? null });
    if (String(url).endsWith('models.json')) return { ok: true, json: async () => MODELS };
    return { ok: false, json: async () => ({}) };
  };
  // A page's listeners go when it closes (the popup closes itself once reading starts).
  const listeners = new Set();
  const onChanged = {
    addListener: (listener) => {
      listeners.add(listener);
      browser.onChanged.addListener(listener);
    },
    removeListener: (listener) => {
      listeners.delete(listener);
      browser.onChanged.removeListener(listener);
    },
  };
  const close = window.close.bind(window);
  window.close = () => {
    for (const listener of listeners) browser.onChanged.removeListener(listener);
    close();
  };
  window.chrome = {
    storage: { local: browser.local, session: browser.session, onChanged },
    alarms: { create: async () => {}, clear: async () => true },
    runtime: {
      getURL: (path) => path, getPlatformInfo: async () => ({ os: 'win' }), openOptionsPage() {},
      sendMessage: async (message) => { messages.push(message); return {}; },
    },
    commands: { getAll: async () => [] },
    permissions: { contains: async () => true, request: async () => true },
    tabs: { query: async () => [{ id: 1, url: 'https://example.com/story' }], create() {}, update: async () => null },
    scripting: { executeScript: async () => [{ result: false }] },
    tts: { getVoices: async () => [] },
    windows: { update: async () => {} },
  };
  window.eval(script);
  const $ = (selector) => window.document.querySelector(selector);
  const type = (selector, value) => {
    $(selector).value = value;
    $(selector).dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const leave = (selector) => $(selector).dispatchEvent(new window.Event('change', { bubbles: true }));
  const choose = (mode) => {
    const input = $(`input[name="key-mode"][value="${mode}"]`);
    input.checked = true;
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const submit = (selector) => $(selector).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const page = { window, $, messages, requests, type, leave, choose, submit };
  page.mode = () => $('#key-storage').dataset.mode;
  page.checked = () => $('input[name="key-mode"]:checked')?.value;
  page.locked = () => $('#key-lock').dataset.locked === 'true';
  page.ready = () => until(() => !!page.mode() && $('#engine').value !== '', 'the page to load');
  return page;
}

// Passphrase mode set from the settings page, unlocked.
async function setPassphrase(page) {
  page.choose('passphrase');
  page.$('#key-new').value = PASS;
  page.$('#key-confirm').value = PASS;
  page.$('#key-setup-save').click();
  await until(() => page.mode() === 'passphrase' && !page.locked() && page.$('#key-setup').hidden, 'the passphrase to be set');
}

async function unlock(page) {
  page.$('#key-passphrase').value = PASS;
  page.submit('#key-unlock');
  await until(() => !page.locked(), 'the keys to unlock');
}

test('keys from Narro 1.5 move into the vault and show in their fields, kept the default way', async () => {
  const browser = profile({ engine: 'openai', openai: { apiKey: 'sk-legacy-1' } });
  const page = openPage(browser);
  await page.ready();
  await until(() => page.$('#openai-key').value === 'sk-legacy-1', 'the key to show');
  assert.equal(page.$('#key-storage').hidden, false);
  assert.equal(page.checked(), 'remember');
  assert.equal(page.$('#openai-key').disabled, false);
  await until(() => !hasSecretFields(browser.local.data.get('settings')), 'the settings to lose their key');
  assert.doesNotMatch(browser.stored(), /sk-legacy-1/, 'kept encrypted, never in the clear');
  assert.equal(browser.local.data.get(STORE_KEY).mode, 'remember');
});

test('a key typed in one tab shows in another, never over a key being typed there', async () => {
  const browser = profile({ engine: 'openai' });
  const a = openPage(browser);
  const b = openPage(browser);
  await Promise.all([a.ready(), b.ready()]);
  a.type('#openai-key', 'sk-from-a');
  await until(() => b.$('#openai-key').value === 'sk-from-a', 'the other tab to show the key');
  assert.doesNotMatch(browser.stored(), /sk-from-a/);

  b.type('#openai-key', 'sk-being-typed-in-b'); // not sent yet
  a.type('#gemini-key', 'g-from-a');
  a.leave('#gemini-key'); // sent at once
  await until(() => b.$('#gemini-key').value === 'g-from-a', 'b to follow a');
  assert.equal(b.$('#openai-key').value, 'sk-being-typed-in-b', 'what b is typing stays');
  await until(() => a.$('#openai-key').value === 'sk-being-typed-in-b', 'b\'s key, once sent, to reach a');
});

test('Until the browser closes: keys are forgotten on restart', async () => {
  const browser = profile({ engine: 'openai' });
  const page = openPage(browser);
  await page.ready();
  page.type('#openai-key', 'sk-session-only');
  page.leave('#openai-key');
  page.choose('session');
  await until(() => page.mode() === 'session', 'the mode to change');
  assert.equal(browser.local.data.get(STORE_KEY).box, undefined, 'nothing about the keys on disk');
  assert.doesNotMatch(JSON.stringify([...browser.local.data]), /sk-session-only/);
  browser.restart();
  const again = openPage(browser);
  await again.ready();
  assert.equal(again.checked(), 'session');
  assert.equal(again.$('#openai-key').value, '');
  assert.equal(again.$('#openai-key').disabled, false, 'and can be entered again');
});

test('Passphrase: set, Lock now (keeping a key typed a moment before), and unlock', async () => {
  const browser = profile({ engine: 'openai' });
  const page = openPage(browser);
  await page.ready();
  await setPassphrase(page);
  assert.equal(page.$('#key-idle').value, '0', 'by default the keys stay unlocked until the browser closes');
  assert.equal(page.$('#key-state-text').textContent, 'Unlocked until the browser closes.');

  page.type('#openai-key', 'sk-typed-then-locked'); // not sent yet when Lock now is pressed
  page.$('#key-lock-now').click();
  await until(() => page.locked() && page.$('#openai-key').disabled, 'the keys to lock');
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(page.$('#openai-key').placeholder, 'Locked. Unlock your keys below.');
  assert.equal(browser.session.data.has(SESSION_KEY), false);
  assert.doesNotMatch(browser.stored(), /sk-typed-then-locked/);
  assert.deepEqual(browser.local.data.get(STORE_KEY).ids, ['openai'], 'saved before locking');

  await unlock(page);
  await until(() => page.$('#openai-key').value === 'sk-typed-then-locked', 'the key to show again');
  assert.equal(page.$('#openai-key').disabled, false);
  assert.equal(page.$('#openai-key').placeholder, 'sk-…');
});

test('a restart locks the keys; a reset deletes them only once its box is ticked', async () => {
  const browser = profile({ engine: 'openai' });
  const first = openPage(browser);
  await first.ready();
  first.type('#openai-key', 'sk-to-forget');
  first.leave('#openai-key');
  await setPassphrase(first);

  browser.restart();
  const page = openPage(browser);
  await page.ready();
  await until(() => page.locked(), 'the keys to show locked');
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(page.$('#openai-key').disabled, true);

  page.$('#key-forgot').click();
  assert.equal(page.$('#key-reset').hidden, false);
  assert.equal(page.$('#key-reset-confirm').disabled, true, 'not until the box is ticked');
  page.$('#key-reset-confirm').click();
  await sleep(50);
  assert.equal(page.mode(), 'passphrase', 'nothing deleted');
  page.$('#key-reset-consent').checked = true;
  page.$('#key-reset-consent').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  page.$('#key-reset-confirm').click();
  await until(() => page.mode() === 'remember' && !page.$('#openai-key').disabled, 'the reset');
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(browser.local.data.get(STORE_KEY).box, null, 'no keys left');
  assert.equal(page.checked(), 'remember');
});

test('switching servers never pairs one server\'s key with another server\'s address', async () => {
  const one = 'http://one.test:8880/v1';
  const two = 'http://two.test:8880/v1';
  const server = (id, baseUrl, apiKey) => ({ id, name: id, baseUrl, model: 'kokoro', voice: 'af_heart', voices: '', apiKey });
  const browser = profile({
    engine: 'localServer',
    localServer: { baseUrl: one, model: 'kokoro', voice: 'af_heart', voices: '', apiKey: 'key-one' },
    localServerProfiles: [server('p1', one, 'key-one'), server('p2', two, 'key-two')],
    activeLocalProfile: 'p1',
  });
  // Slow storage widens every gap between a switch and the keys being read.
  const get = browser.local.get;
  browser.local.get = async (keys) => {
    await sleep(15);
    return get(keys);
  };
  const page = openPage(browser);
  await page.ready();
  await until(() => page.$('#local-key').value === 'key-one', 'the first server\'s key');
  for (const id of ['p2', 'p1', 'p2']) {
    page.$('#local-profile').value = id;
    page.$('#local-profile').dispatchEvent(new page.window.Event('change', { bubbles: true }));
    await sleep(5);
  }
  await until(() => page.$('#local-key').value === 'key-two', 'the second server\'s key');
  await sleep(200);
  const wrong = page.requests.filter(({ url, auth }) => auth && ((url.startsWith(one) && auth !== 'Bearer key-one') || (url.startsWith(two) && auth !== 'Bearer key-two')));
  assert.deepEqual(wrong, []);
  assert.ok(page.requests.some(({ url, auth }) => url.startsWith(two) && auth === 'Bearer key-two'), 'the second server is asked with its own key');
});

test('in the popup, a locked cloud voice offers the unlock form; a local server without a key reads anyway', async () => {
  const browser = profile({ engine: 'openai' });
  const settingsPage = openPage(browser);
  await settingsPage.ready();
  settingsPage.type('#openai-key', 'sk-popup');
  settingsPage.leave('#openai-key');
  await setPassphrase(settingsPage);
  browser.restart();

  const popup = openPage(browser, { popup: true });
  await popup.ready();
  await until(() => popup.locked() && !popup.$('#key-storage').hidden, 'the unlock form');
  popup.$('#read').click();
  await sleep(30);
  assert.equal(popup.messages.filter((m) => m.type === 'start-reading').length, 0);
  assert.equal(popup.$('#status').textContent, 'Unlock your API keys to read with this voice.');
  assert.equal(popup.window.document.activeElement, popup.$('#key-passphrase'));

  popup.$('#engine').value = 'localServer';
  popup.$('#engine').dispatchEvent(new popup.window.Event('change', { bubbles: true }));
  await until(() => popup.$('#key-storage').hidden, 'the unlock form to go: this server has no key');
  popup.$('#read').click();
  await until(() => popup.messages.some((m) => m.type === 'start-reading'), 'reading to start'); // and the popup closes

  await browser.local.set({ settings: { ...browser.local.data.get('settings'), engine: 'openai' } });
  const next = openPage(browser, { popup: true });
  await next.ready();
  await until(() => !next.$('#key-storage').hidden, 'the unlock form again');
  await unlock(next);
  // A storage notification can redraw the unlocked state before the submit handler finishes.
  await until(() => next.$('#status').textContent === 'Keys unlocked.', 'the popup to announce the unlock');
  assert.equal(next.$('#key-storage').hidden, true);
  assert.equal(next.window.document.activeElement, next.$('#read'));
  await until(() => next.$('#openai-key').value === 'sk-popup', 'the key in the popup');
});

test('the idle lock: chosen on the page, and once run out the page shows the keys locked', async () => {
  const browser = profile({ engine: 'openai' });
  const page = openPage(browser);
  await page.ready();
  page.type('#openai-key', 'sk-idle');
  page.leave('#openai-key');
  await setPassphrase(page);
  page.$('#key-idle').value = '1';
  page.$('#key-idle').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await until(() => browser.local.data.get(POLICY_KEY)?.idleLockMinutes === 1, 'the idle time to be kept');
  const deadline = browser.session.data.get(DEADLINE_KEY);
  assert.ok(Math.abs(deadline.at - (Date.now() + 60_000)) < 5000, 'a minute from now');
  assert.equal(page.$('#key-state-text').textContent, 'Unlocked. Locks again after 1 minute without use.');

  // A minute passes without use; then anything that makes the page look finds the keys locked.
  browser.session.data.set(DEADLINE_KEY, { ...deadline, at: Date.now() - 1 });
  await browser.local.set({ [POLICY_KEY]: { v: 1, idleLockMinutes: 1 } });
  await until(() => page.locked() && page.$('#openai-key').disabled, 'the page to show the keys locked');
  assert.equal(page.$('#openai-key').value, '');
  await until(() => !browser.session.data.has(SESSION_KEY), 'the unlocked key to be removed');
});
