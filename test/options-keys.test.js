import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

// The settings page as built, except that the key vault comes from the test (window.testVault)
// instead of key-vault-adapter.js; and once as shipped, with no vault.
const testVault = {
  name: 'test-vault',
  setup(b) {
    b.onResolve({ filter: /key-vault-adapter\.js$/ }, () => ({ path: 'test-vault', namespace: 'test-vault' }));
    b.onLoad({ filter: /.*/, namespace: 'test-vault' }, () => ({ contents: 'export async function keyVaultAdapter() { return globalThis.testVault ?? null; }' }));
  },
};
const bundle = async (plugins) => (await build({
  entryPoints: ['src/options.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116', plugins,
})).outputFiles[0].text;
const withTestVault = await bundle([testVault]);
const asShipped = await bundle([]);
const OPTIONS_HTML = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

// Saved settings with an OpenAI key. Like the vault would, storage gives no key while locked.
function fixture({ vault = null, popup = false, script = withTestVault } = {}) {
  const dom = new JSDOM(OPTIONS_HTML, { url: `https://narro.test/options.html${popup ? '?popup' : ''}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const saved = { engine: 'openai', openai: { apiKey: 'test-key-1' } };
  const messages = [];
  window.structuredClone = structuredClone;
  window.fetch = async () => ({ ok: true, json: async () => ({ openai: { 'gpt-realtime-2.1-mini': 'gpt-realtime-2.1-mini' }, gemini: {}, cost: {}, local: {} }) });
  window.chrome = {
    storage: {
      local: {
        get: async () => ({ settings: vault?.state.locked ? { ...saved, openai: { apiKey: '' } } : structuredClone(saved) }),
        set: async () => {},
      },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {} },
    },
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
  window.testVault = vault;
  window.eval(script);
  const $ = (selector) => window.document.querySelector(selector);
  return { window, $, messages };
}

// Just enough vault for the page: locked or not, with one passphrase.
function vault(locked) {
  return {
    state: { mode: 'passphrase', locked, hasKeys: true, idleLockMinutes: 5 },
    async getStatus() { return { ...this.state }; },
    async unlock(passphrase) {
      if (passphrase !== 'correct horse') throw Object.assign(new Error('bad'), { code: 'wrong-passphrase' });
      this.state.locked = false;
    },
    async lock() { this.state.locked = true; },
    async setMode() {}, async reset() {}, async setIdleLockMinutes() {},
    subscribe: () => () => {},
  };
}

test('as shipped, with no vault, the key section stays hidden and keys work as before', async () => {
  const { $ } = fixture({ script: asShipped });
  await wait();
  assert.equal($('#key-storage').hidden, true);
  assert.equal($('#openai-key').value, 'test-key-1');
  assert.equal($('#openai-key').disabled, false);
});

test('while locked, the key fields are empty and disabled; unlocking fills them again', async () => {
  const { $, window } = fixture({ vault: vault(true) });
  await wait();
  const key = $('#openai-key');
  assert.equal($('#key-storage').hidden, false);
  assert.equal(key.value, '');
  assert.equal(key.disabled, true);
  assert.equal(key.placeholder, 'Locked. Unlock your keys below.');
  assert.equal(key.nextElementSibling.disabled, true, 'the show button too');
  assert.equal($('#key-passphrase').nextElementSibling.getAttribute('aria-label'), 'Show passphrase', 'named for what it shows');

  $('#key-passphrase').value = 'correct horse';
  $('#key-unlock').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await wait();
  assert.equal(key.disabled, false);
  assert.equal(key.value, 'test-key-1', 'read again once unlocked');
  assert.equal(key.placeholder, 'sk-…', 'its own placeholder back');

  // A key on show is hidden as the keys lock.
  key.nextElementSibling.click();
  assert.equal(key.type, 'text');
  $('#key-lock-now').click();
  await wait();
  assert.equal(key.value, '');
  assert.equal(key.disabled, true);
  assert.equal(key.type, 'password');
});

test('a passphrase shown while typing is hidden again once used, so the next one isn\'t shown', async () => {
  const { $, window } = fixture({ vault: vault(true) });
  await wait();
  const input = $('#key-passphrase');
  const reveal = input.nextElementSibling;
  reveal.click();
  assert.equal(input.type, 'text');
  input.value = 'correct horse';
  $('#key-unlock').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await wait();
  assert.equal(input.value, '');
  assert.equal(input.type, 'password');
  assert.equal(reveal.getAttribute('aria-label'), 'Show passphrase');

  // The same for a new passphrase left on show when its panel is cancelled.
  $('#key-lock-now').click();
  await wait();
  const fresh = fixture({ vault: { ...vault(false), state: { mode: 'remember', locked: false, hasKeys: true, idleLockMinutes: 5 } } });
  await wait();
  const radio = fresh.$('input[name="key-mode"][value="passphrase"]');
  radio.checked = true;
  radio.dispatchEvent(new fresh.window.Event('change', { bubbles: true }));
  await wait();
  fresh.$('#key-new').nextElementSibling.click();
  assert.equal(fresh.$('#key-new').type, 'text');
  fresh.$('#key-setup-cancel').click();
  await wait();
  assert.equal(fresh.$('#key-new').type, 'password');
});

test('in the popup, a cloud voice won\'t start while locked: the unlock form is offered instead', async () => {
  const { $, messages, window } = fixture({ vault: vault(true), popup: true });
  await wait();
  assert.equal($('#key-storage').hidden, false);
  $('#read').click();
  await wait();
  assert.equal(messages.filter((m) => m.type === 'start-reading').length, 0);
  assert.equal($('#status').textContent, 'Unlock your API keys to read with this voice.');
  assert.equal(window.document.activeElement, $('#key-passphrase'));

  $('#key-passphrase').value = 'correct horse';
  $('#key-unlock').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await wait();
  assert.equal($('#key-storage').hidden, true);
  assert.equal($('#status').textContent, 'Keys unlocked.');
  assert.equal(window.document.activeElement, $('#read'));
});
