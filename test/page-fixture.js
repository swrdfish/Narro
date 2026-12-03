// Narro's own pages (popup.html, options.html) in JSDOM, as Chrome would open them: at a
// chrome-extension:// address, bundled as shipped, with the extension APIs they use stood in for.
// The key store and key vault are the real ones (secrets.js through key-vault-adapter.js), over
// fake-chrome.js's storage, IndexedDB and Web Locks: each profile is one Chrome profile, and its pages
// are tabs sharing it, so one page's saves reach another.

import { after } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createSecretStore, indexedDbDeviceKeys, inProcessLocks } from '../src/secrets.js';
import { storageArea, combinedOnChanged, fakeIndexedDB } from './fake-chrome.js';

export const MODELS = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));

const bundles = new Map();
function bundle(entry) {
  if (!bundles.has(entry)) {
    bundles.set(entry, build({
      entryPoints: [entry], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116',
    }).then((result) => result.outputFiles[0].text));
  }
  return bundles.get(entry);
}

export const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `check()` is true, or fails saying what it was waiting for. */
export async function until(check, what = 'the page to settle', timeout = 8000) {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(10);
  }
}

// Closed at the end, which stops their timers (the pages check the date at midnight) so the run ends.
const windows = [];
after(() => { for (const close of windows) close(); });

/**
 * Chrome's storage, IndexedDB, locks and permissions, shared by every page opened over them, as in
 * one browser profile. `settings` are saved as given (getSettings fills in the rest), `keys`
 * ({ id: key }) are put in the key store, and `passphrase` then puts the keys in Passphrase mode,
 * locked. `granted` is the host access Narro has (true: all of it); `grant` is how Chrome answers a
 * request for more: true, false, or a function returning (a promise of) either.
 */
export async function browserProfile({
  settings = {}, keys = {}, passphrase = null, readerState = null, granted = true, grant = true,
} = {}) {
  const local = storageArea('local');
  const session = storageArea('session');
  const sync = storageArea('sync'); // Chrome sync, read only once a page turns it on
  local.data.set('settings', structuredClone(settings));
  if (readerState) session.data.set('readerState', structuredClone(readerState));
  const idb = fakeIndexedDB();
  const locks = inProcessLocks();
  const onChanged = combinedOnChanged(local, session, sync);
  // The test's own view of the keys: the same store the pages open, over the same storage.
  const keyStore = createSecretStore({ local, session, deviceKeys: indexedDbDeviceKeys({ idb }), locks, onChanged });
  for (const [id, value] of Object.entries(keys)) await keyStore.set(id, value);
  if (passphrase) {
    await keyStore.setMode('passphrase', { passphrase });
    await keyStore.lock();
  }
  const access = { all: granted === true, origins: new Set(Array.isArray(granted) ? granted : []), requests: [], grant };
  // Each settings object saved from now on, by any page; and in order, each save ('save'), engine
  // choice written for the service worker ('choice') and request Chrome is asked ('ask').
  const saves = [];
  const events = [];
  const set = local.set.bind(local);
  local.set = async (items) => {
    await set(items);
    if ('settings' in items) {
      saves.push(structuredClone(items.settings));
      events.push('save');
    }
  };
  const setSession = session.set.bind(session);
  session.set = async (items) => {
    if ('pendingEngine' in items) events.push('choice');
    return setSession(items);
  };
  return {
    local, session, sync, idb, locks, onChanged, keyStore, access, saves, events,
    restart() { session.clear(); }, // Chrome closed and opened again
    stored: () => JSON.stringify([...local.data, ...session.data]),
  };
}

/**
 * Opens `page` ('popup.html' or 'options.html') over a browser profile (made from `options` when
 * none is given). Returns the window, helpers, and what the page asked of Chrome. `models` is what
 * the page reads as models.json; with `clock` ({ now }), new Date() and Date.now() on the page give
 * clock.now, which stays put until the test moves it. Unless `ready` is false, it returns once the
 * page has finished starting (its controls drawn and listening).
 */
export async function openPage(page, {
  profile = null, hash = '', tab = { id: 7, url: 'https://example.com/story', windowId: 1, title: 'Story' }, selectionWords = 0,
  fetch = null, confirm = () => true, reply = () => ({}), platform = 'win', models = MODELS, clock = null, ready = true, ...options
} = {}) {
  profile ??= await browserProfile(options);
  const html = readFileSync(new URL(`../src/${page}`, import.meta.url), 'utf8');
  const script = await bundle(fileURLToPath(new URL(`../src/${page.replace('.html', '.js')}`, import.meta.url)));
  const dom = new JSDOM(html, { url: `chrome-extension://narro/${page}${hash}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const record = { messages: [], opened: 0, closed: 0, tabsCreated: [], tabsUpdated: [], confirms: [], fetched: [], requests: [], listeners: new Set() };

  window.structuredClone = structuredClone;
  if (clock) {
    const PageDate = window.Date;
    window.Date = class extends PageDate {
      constructor(...args) { super(...(args.length ? args : [clock.now])); }
      static now() { return clock.now; }
    };
  }
  Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
  Object.defineProperty(window.navigator, 'locks', { value: profile.locks, configurable: true });
  window.indexedDB = profile.idb;
  // The popup closes itself once reading starts; the page stays open here, to be looked at.
  const close = window.close.bind(window);
  windows.push(close);
  window.close = () => { record.closed += 1; };
  window.confirm = (text) => {
    record.confirms.push(text);
    return confirm(text);
  };
  // The dialog methods JSDOM leaves out.
  window.HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
  window.HTMLDialogElement.prototype.close ??= function close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new window.Event('close'));
  };
  window.fetch = async (url, init = {}) => {
    const address = String(url);
    record.fetched.push(address);
    record.requests.push({ url: address, auth: init.headers?.Authorization ?? null });
    if (address.endsWith('models.json')) return { ok: true, json: async () => structuredClone(models) };
    if (fetch) return fetch(address, init);
    throw new TypeError('Failed to fetch');
  };
  const { access } = profile;
  const hasAll = (origins) => access.all || origins.every((origin) => access.origins.has(origin));
  window.chrome = {
    storage: { local: profile.local, session: profile.session, sync: profile.sync, onChanged: profile.onChanged },
    alarms: { create: async () => {}, clear: async () => true },
    runtime: {
      id: 'narro',
      getURL: (path) => `chrome-extension://narro/${path}`,
      getPlatformInfo: async () => ({ os: platform }),
      openOptionsPage: () => { record.opened += 1; },
      onMessage: { addListener: (fn) => record.listeners.add(fn), removeListener: (fn) => record.listeners.delete(fn) },
      sendMessage: async (message) => {
        record.messages.push(structuredClone(message));
        return reply(message);
      },
    },
    commands: { getAll: async () => [] },
    permissions: {
      contains: async ({ origins }) => hasAll(origins),
      request: async ({ origins }) => {
        access.requests.push([...origins]);
        profile.events.push('ask');
        // `grant` may be a function, to answer later (or never).
        if (!(typeof access.grant === 'function' ? await access.grant([...origins]) : access.grant)) return false;
        for (const origin of origins) access.origins.add(origin);
        return true;
      },
    },
    tabs: {
      query: async () => (tab ? [tab] : []),
      create: (props) => { record.tabsCreated.push(props); },
      update: async (id, props) => { record.tabsUpdated.push([id, props]); return { id, windowId: 1 }; },
    },
    scripting: {
      executeScript: async () => [{ result: selectionWords }],
    },
    tts: { getVoices: async () => [] },
    windows: { update: async () => {} },
  };
  window.eval(script);

  const { document } = window;
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const key = (name, init = {}) => new window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  const press = (name, target = document.activeElement) => target.dispatchEvent(key(name));
  const input = (element, value) => {
    element.value = value;
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const submit = (form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const stored = async () => (await profile.local.get('settings')).settings;
  if (ready && page === 'options.html') await until(() => !!$('#local-test').onclick, 'the settings page to start');
  if (ready && page === 'popup.html') await until(() => $('#rate-out').textContent !== '', 'the popup to start');
  return { window, document, $, $$, press, input, submit, stored, profile, record, access };
}
