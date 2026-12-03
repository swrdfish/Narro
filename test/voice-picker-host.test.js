import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { attachFallbackChain, choosable, leftNote, pickerEntries } from '../src/voice-picker-host.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const settings = (overrides = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...overrides });
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const granted = (origins) => async (asked) => asked.every((o) => origins.includes(o));

// What the chrome.* stub saw.
const seen = { messages: [], asked: 0 };
globalThis.chrome = {
  runtime: {
    onMessage: { addListener() {}, removeListener() {} },
    sendMessage: async (msg) => {
      seen.messages.push(msg);
      return msg.type === 'preview' ? { ok: true } : {};
    },
  },
  tts: { getVoices: async () => [{ voiceName: 'Hazel', lang: 'en-GB' }] },
  permissions: {
    contains: async () => false,
    request: async () => { seen.asked++; return false; },
  },
};

test('Host: offers what can be used without asking: in-browser and system voices, the engine in use, and set-up cloud voices', async () => {
  const s = settings({ engine: 'openai' });
  const noKeys = { keyState: async () => ({ mode: 'remember', locked: false, ids: [] }), access: granted([]) };
  let { engines, left } = await choosable(s, noKeys);
  assert.deepEqual(engines, ['openai', 'kokoro', 'supertonic', 'piper', 'kitten', 'system']);
  assert.deepEqual(left, ['elevenlabs', 'gemini', 'openrouter', 'localServer']);
  // Gemini with access and a key; ElevenLabs with a key but no access; keys locked counts as saved.
  const geminiReady = { keyState: async () => ({ mode: 'remember', locked: false, ids: ['gemini', 'elevenlabs'] }), access: granted(['https://generativelanguage.googleapis.com/*']) };
  ({ engines } = await choosable(s, geminiReady));
  assert.ok(engines.includes('gemini') && !engines.includes('elevenlabs'));
  const locked = { keyState: async () => ({ mode: 'passphrase', locked: true, ids: null }), access: granted(['https://generativelanguage.googleapis.com/*']) };
  ({ engines } = await choosable(s, locked));
  assert.ok(engines.includes('gemini'), 'locked keys: still choosable; reading offers to unlock');
  assert.equal(seen.asked, 0, 'nothing asked for');
  assert.equal(leftNote(['gemini', 'localServer'], { popup: true }), "Not listed until set up in Settings: Google Gemini, your servers. Each needs Chrome's access, and most an API key.");
});

test('Host: saved servers are offered one by one, once their host is granted; the one in use always', async () => {
  const server = (id, host) => ({ id, name: id, baseUrl: `http://${host}:8880/v1`, model: 'kokoro', voices: 'af_heart', voice: 'af_heart' });
  const s = settings({ engine: 'localServer', localServer: server('desk', 'desk.lan'), localServerProfiles: [server('desk', 'desk.lan'), server('nas', '127.0.0.1'), server('far', 'far.lan')], activeLocalProfile: 'desk' });
  const options = { keyState: async () => ({ mode: 'remember', locked: false, ids: [] }), access: granted(['http://127.0.0.1/*']), models };
  const { entries } = await pickerEntries(s, options);
  const servers = [...new Set(entries.filter((e) => e.engine === 'localServer').map((e) => e.target.profile))];
  assert.deepEqual(servers, ['desk', 'nas'], 'the one in use and the granted one; not far.lan');
  assert.equal(entries[0].engine, 'localServer', 'the engine in use is listed first');
});

function chain(start) {
  const { window } = new JSDOM('<!doctype html><body><ol id="chain"></ol><p id="status" role="status"></p></body>', { pretendToBeVisual: true });
  const proto = window.HTMLDialogElement.prototype;
  proto.showModal ??= function showModal() { this.setAttribute('open', ''); };
  proto.close ??= function close() { this.removeAttribute('open'); this.dispatchEvent(new window.Event('close')); };
  const doc = window.document;
  const state = { settings: start, saves: [] };
  attachFallbackChain(doc.getElementById('chain'), doc.getElementById('status'), {
    getSettings: () => state.settings, models: () => models,
    save: (list) => { state.saves.push(list); state.settings = { ...state.settings, fallbacks: list }; },
  });
  const $$ = (sel) => [...doc.querySelectorAll(sel)];
  const rows = () => $$('#chain li').map((li) => li.querySelector('.chain-name').textContent);
  const button = (label) => $$('button').find((b) => b.getAttribute('aria-label') === label || b.textContent === label);
  const pickInDialog = async (name, use = 'Use this voice') => {
    $$('dialog .vp-voice').find((r) => r.querySelector('.vp-name').textContent === name).querySelector('input').click();
    button(use).click();
    await wait();
  };
  return { doc, state, rows, button, pickInDialog, status: () => doc.getElementById('status').textContent };
}

test('Chain: choose fallbacks in order; the main voice or a repeat is turned down with a reason', async () => {
  const c = chain(settings({ engine: 'kokoro' }));
  await wait();
  assert.deepEqual(c.rows(), ['Kokoro · Heart', 'None', 'None', 'None']);
  c.button('Choose the 1st fallback').click();
  assert.equal(c.doc.querySelector('dialog h2').textContent, 'Choose the 1st fallback');
  await c.pickInDialog('Hazel');
  assert.deepEqual(c.rows(), ['Kokoro · Heart', 'System voices · Hazel', 'None', 'None']);
  assert.equal(c.status(), 'System voices · Hazel is now the 1st fallback.');
  assert.deepEqual(c.state.settings.fallbacks, [{ engine: 'system', options: { voiceName: 'Hazel' } }]);

  c.button('Choose the 2nd fallback').click();
  await c.pickInDialog('Heart');
  assert.equal(c.status(), "That's the main voice. A fallback must be another voice.");
  assert.equal(c.state.saves.length, 1, 'nothing saved');
  c.button('Choose the 2nd fallback').click();
  await c.pickInDialog('Hazel');
  assert.equal(c.status(), 'That voice is already the 1st fallback.');
  c.button('Choose the 2nd fallback').click();
  await c.pickInDialog('Bella');
  assert.deepEqual(c.rows(), ['Kokoro · Heart', 'System voices · Hazel', 'Kokoro · Bella', 'None']);
});

test('Chain: move and remove, with focus kept and the change said', async () => {
  const c = chain(settings({ engine: 'kokoro', fallbacks: [{ engine: 'system', options: { voiceName: '' } }, { engine: 'kokoro', options: { voice: 'af_bella', device: 'auto' } }] }));
  await wait();
  assert.deepEqual(c.rows(), ['Kokoro · Heart', 'System voices · Default', 'Kokoro · Bella', 'None']);
  assert.equal(c.button('Move System voices · Default up').disabled, true);
  c.button('Move Kokoro · Bella up').click();
  assert.deepEqual(c.rows(), ['Kokoro · Heart', 'Kokoro · Bella', 'System voices · Default', 'None']);
  assert.equal(c.status(), 'Kokoro · Bella is now the 1st fallback.');
  assert.equal(c.doc.activeElement?.getAttribute('aria-label'), 'Move Kokoro · Bella down', 'focus stays with the voice moved');
  c.button('Remove Kokoro · Bella').click();
  assert.deepEqual(c.rows(), ['Kokoro · Heart', 'System voices · Default', 'None', 'None']);
  assert.equal(c.status(), 'Kokoro · Bella removed.');
  c.button('Remove System voices · Default').click();
  assert.equal(c.status(), 'System voices · Default removed. No fallbacks now: if the main voice fails, reading stops.');
  assert.deepEqual(c.state.settings.fallbacks, []);
  assert.equal(seen.asked, 0);
});
