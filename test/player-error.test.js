import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Things a bug report must never carry. Each is somewhere the player can see: in the settings, the
// page, or the server's answer.
const CANARIES = {
  key: 'sk-proj-CANARY0123456789abcdef',
  url: 'https://platform.openai.com/docs/guides/error-codes',
  server: 'http://192.168.7.42:8880/v1',
  path: 'C:\\Users\\canary-person\\AppData',
  profile: 'canary-profile-id-77',
  page: 'example.com',
  sentence: 'Canary sentence about otters',
  model: 'my-private-finetune',
  serverWords: 'insufficient_quota',
};

function fixture({ settings = { engine: 'openai' }, connected = true } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body><p>${CANARIES.sentence} here. Another one here.</p></body></html>`, {
    url: 'https://example.com/article?profile=canary-profile-id-77', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const listeners = new Set();
  const messages = [];
  const clipboard = [];
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  // jsdom has no layout for text ranges.
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) { return attachShadow.call(this, { ...options, mode: 'open' }); };
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async (text) => { clipboard.push(text); } } });
  window.chrome = {
    runtime: {
      id: 'narro',
      getManifest: () => ({ version: '1.5.0' }),
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === 'use-free-voice') return { ok: true, engine: 'kokoro' };
        return { ok: true };
      },
    },
    storage: {
      local: { get: async (key) => (key === 'settings' ? { settings } : {}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {} },
    },
  };
  window.eval(bundle);
  if (!connected) delete window.chrome.runtime.id; // Narro was updated: this page's script is cut off
  const message = (value) => { for (const listener of listeners) listener(value, {}, () => {}); };
  const root = () => window.document.getElementById('ai-reader-host').shadowRoot;
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, composed: true }));
  const key = (el, k, init = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, ...init }));
  const speaks = () => messages.filter((m) => m.type === 'speak');
  return { dom, window, messages, clipboard, message, root, click, key, speaks };
}

// Starts reading and fails the first clip the way the offscreen document reports it.
async function failWith(context, error) {
  context.message({ type: 'control', action: 'toggle' });
  await wait(50);
  const spoken = context.speaks().at(-1);
  context.message({ type: 'tts-event', event: 'error', seq: spoken.seq, ...error });
  await wait(20);
}

const QUOTA_ERROR = {
  message: `OpenAI 429: You exceeded your current quota (key ${CANARIES.key}). Read the docs: ${CANARIES.url}. <b>not html</b>`,
  detail: `{\n  "error": { "code": "${CANARIES.serverWords}", "path": "${CANARIES.path.replace(/\\/g, '\\\\')}" }\n}`,
  code: 'quota',
  status: 429,
};

// A provider's words that look like addresses or markup (harmless stand-ins) are shown as they came,
// as text: nothing in them becomes a link, an element, or something the page would follow.
const LOOKALIKE_ERROR = {
  message: 'OpenAI 429: see <a href="https://provider.example/billing">billing</a>, https://provider.example/help?a=1&b=<2>, '
    + 'javascript:void(0), <img src="x" alt="x"> <script>/* never run */</script> &amp; www.provider.example.',
  detail: '{ "note": "<b>still text</b> https://provider.example/raw" }',
  code: 'quota',
  status: 429,
};

test("a provider's address- and markup-looking words are shown exactly, as text nodes only", async () => {
  const context = fixture();
  try {
    await failWith(context, LOOKALIKE_ERROR);
    const root = context.root();
    const { TEXT_NODE } = context.window.Node;
    const onlyText = (el) => el.childNodes.length > 0 && [...el.childNodes].every((node) => node.nodeType === TEXT_NODE);
    assert.equal(root.querySelector('.said').hidden, false);
    const text = root.querySelector('.said-text');
    assert.equal(text.textContent, LOOKALIKE_ERROR.message, 'shown exactly as sent');
    assert.ok(onlyText(text), 'only text nodes');
    const raw = root.querySelector('.said-raw');
    assert.equal(raw.textContent, LOOKALIKE_ERROR.detail);
    assert.ok(onlyText(raw), 'the raw answer too');
    const card = root.querySelector('.card');
    assert.equal(card.querySelectorAll('a, img, script, [href], [src]').length, 0, 'nothing in the card links or loads anywhere');
    // What can be done is still offered, and the copied details keep to the known facts.
    assert.deepEqual([...root.querySelectorAll('.actions button')].map((b) => b.dataset.action), ['free-voice', 'settings', 'retry']);
    context.click(root.querySelector('.copy'));
    await wait(10);
    assert.equal(context.clipboard.length, 1);
    assert.match(context.clipboard[0], /Problem: /);
    assert.ok(!/provider\.example|<a|<img|<script|javascript:/.test(context.clipboard[0]), "none of the provider's words are copied");
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a failed voice shows a card saying what happened and what can be done', async () => {
  const context = fixture({ settings: { engine: 'openai', openai: { voice: 'alloy' } } });
  try {
    await failWith(context, QUOTA_ERROR);
    const root = context.root();
    const info = root.querySelector('.info');
    assert.ok(info.classList.contains('problem') && info.classList.contains('error'));
    assert.equal(info.querySelector('.text').textContent, 'OpenAI is out of credit');
    assert.equal(info.getAttribute('role'), 'button');
    assert.equal(info.getAttribute('aria-controls'), 'card');
    assert.equal(info.tabIndex, 0);

    const card = root.querySelector('.card');
    assert.equal(card.hidden, false, 'opens by itself');
    assert.equal(info.getAttribute('aria-expanded'), 'true');
    assert.equal(card.getAttribute('role'), 'group');
    assert.equal(root.getElementById(card.getAttribute('aria-labelledby')).textContent, 'OpenAI is out of credit');
    assert.deepEqual([...root.querySelectorAll('.actions button')].map((b) => [b.dataset.action, b.textContent]), [
      ['free-voice', 'Switch to Kokoro (free)'],
      ['settings', 'Open settings'],
      ['retry', 'Try again'],
    ]);
    assert.match(root.querySelector('.announce').textContent, /OpenAI is out of credit/, 'said once to screen readers');
    assert.equal(context.window.document.activeElement, context.window.document.body, 'the focus stays where it was');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test("the server's own words can be read, as plain text: no links, never HTML", async () => {
  const context = fixture();
  try {
    await failWith(context, QUOTA_ERROR);
    const root = context.root();
    const said = root.querySelector('.said');
    assert.equal(said.hidden, false);
    assert.equal(said.open, false, 'folded away until asked for');
    const text = root.querySelector('.said-text');
    assert.equal(text.textContent, QUOTA_ERROR.message, 'full, untruncated message');
    assert.equal(text.querySelector('a'), null, 'an address in the message is not made a link');
    assert.equal(text.querySelector('b'), null, 'server text is never parsed as HTML');
    assert.equal(root.querySelector('.said-raw').hidden, false);
    assert.match(root.querySelector('.said-raw').textContent, /insufficient_quota/);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('Copy details copies only allowlisted facts: no key, address, path, page, server words or own model', async () => {
  const settings = {
    engine: 'openai',
    openai: { apiKey: CANARIES.key, model: CANARIES.model, voice: 'alloy' },
    localServer: { baseUrl: CANARIES.server, voice: 'my-clone' },
    elevenlabs: { voiceId: 'canary-clone-voice' },
  };
  const context = fixture({ settings });
  try {
    await failWith(context, QUOTA_ERROR);
    const root = context.root();
    context.click(root.querySelector('.copy'));
    await wait(10);
    assert.equal(context.clipboard.length, 1);
    const copied = context.clipboard[0];
    assert.equal(copied, root.querySelector('.report-text').textContent, 'exactly what is shown');
    assert.match(copied, /^Narro 1\.5\.0/);
    assert.match(copied, /Voice engine: openai \(cloud\), voice alloy/);
    assert.match(copied, /Problem: out-of-credit \(HTTP 429\)/);
    assert.match(copied, /Reading: a web page; browser online/);
    assert.match(copied, /Date: \d{4}-\d\d-\d\d/);
    for (const [name, canary] of Object.entries(CANARIES)) assert.ok(!copied.includes(canary), `no ${name} in the report`);
    for (const word of ['quota', '://', 'sk-', 'clone', '\\', '/v1', 'otters']) assert.ok(!copied.toLowerCase().includes(word), `no "${word}"`);
    assert.match(root.querySelector('.copy-status').textContent, /^Copied/);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test("a voice clone or a server's voice is never named in the report", async () => {
  for (const settings of [
    { engine: 'elevenlabs', elevenlabs: { model: 'eleven_flash_v2_5', voice: 'canary-clone-voice' } },
    { engine: 'localServer', localServer: { baseUrl: CANARIES.server, model: 'canary-server-model', voice: 'canary-server-voice' } },
    { engine: 'system', system: { voiceName: 'Canary Person (Natural)' } },
  ]) {
    const context = fixture({ settings });
    try {
      await failWith(context, { message: 'It failed', code: 'network' });
      context.click(context.root().querySelector('.copy'));
      await wait(10);
      const copied = context.clipboard[0];
      assert.match(copied, new RegExp(`Voice engine: ${settings.engine} `));
      assert.ok(!/canary/i.test(copied), `${settings.engine}: ${copied}`);
      assert.ok(!copied.includes('192.168'));
    } finally {
      context.message({ type: 'control', action: 'stop' });
      context.dom.window.close();
    }
  }
});

test("the player never reads the server's wording: Narro's code and the HTTP status decide what went wrong", async () => {
  const context = fixture();
  try {
    await failWith(context, { message: 'HTTP 401 invalid_api_key: Incorrect API key provided. You are offline. Rate limit.' });
    const root = context.root();
    assert.equal(root.querySelector('#card-title').textContent, 'Something went wrong');
    context.click(root.querySelector('.copy'));
    await wait(10);
    assert.match(context.clipboard[0], /Problem: unknown$/m);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('the card closes with Escape, Dismiss or a press elsewhere, and the status line opens it again', async () => {
  const context = fixture();
  try {
    await failWith(context, QUOTA_ERROR);
    const root = context.root();
    const card = root.querySelector('.card');
    const info = root.querySelector('.info');

    context.key(root.querySelector('.dismiss'), 'Escape');
    assert.equal(card.hidden, true, 'Esc closes');
    assert.equal(info.getAttribute('aria-expanded'), 'false');
    assert.equal(root.activeElement, info, 'the focus goes back to the status line');

    context.key(info, 'Enter');
    assert.equal(card.hidden, false, 'Enter opens');
    assert.equal(root.activeElement, root.querySelector('.dismiss'), 'into the card');
    context.click(root.querySelector('.dismiss'));
    assert.equal(card.hidden, true, 'Dismiss closes');

    context.click(info);
    assert.equal(card.hidden, false, 'a click opens');
    context.window.document.body.dispatchEvent(new context.window.MouseEvent('pointerdown', { bubbles: true }));
    assert.equal(card.hidden, true, 'pressing outside closes');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('Try again reads the sentence again and puts the problem away', async () => {
  const context = fixture();
  try {
    await failWith(context, QUOTA_ERROR);
    const root = context.root();
    const before = context.speaks().length;
    context.click(root.querySelector('.actions [data-action="retry"]'));
    await wait(50);
    assert.equal(context.speaks().length, before + 1);
    assert.equal(context.speaks().at(-1).text, context.speaks()[0].text, 'the same sentence');
    assert.equal(root.querySelector('.card').hidden, true);
    assert.equal(root.querySelector('.info').classList.contains('problem'), false);
    // Back to the voice line, which leads to the voice picker.
    assert.equal(root.querySelector('.info').title, 'Change voice');
    assert.equal(root.querySelector('.info').hasAttribute('aria-controls'), false);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('the settings action opens the settings; the free voice is switched to by the service worker, then reading goes on', async () => {
  const context = fixture();
  try {
    await failWith(context, QUOTA_ERROR);
    const root = context.root();
    context.click(root.querySelector('.actions [data-action="settings"]'));
    assert.ok(context.messages.some((m) => m.type === 'open-options'));
    assert.equal(root.querySelector('.card').hidden, false, 'still there for after the settings');

    const before = context.speaks().length;
    context.click(root.querySelector('.actions [data-action="free-voice"]'));
    await wait(50);
    assert.ok(context.messages.some((m) => m.type === 'use-free-voice'), 'asks the service worker');
    assert.equal(context.speaks().length, before + 1, 'and reads on');
    assert.equal(root.querySelector('.card').hidden, true);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('locked keys send the reader to the settings to unlock them; no passphrase is asked for on the page', async () => {
  const context = fixture();
  try {
    await failWith(context, { message: 'Your API keys are locked.', code: 'locked' });
    const root = context.root();
    assert.equal(root.querySelector('#card-title').textContent, 'Your API keys are locked');
    assert.ok(root.querySelector('.card').classList.contains('tone-lock'));
    assert.equal(root.querySelector('.actions button').textContent, 'Unlock in settings');
    assert.equal(root.querySelector('input'), null, 'no field on the page');
    assert.equal(root.querySelector('.said').hidden, true, 'nothing more to say');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a problem while minimised brings the full player back to show it', async () => {
  const context = fixture();
  try {
    context.message({ type: 'control', action: 'toggle' });
    await wait(50);
    const root = context.root();
    context.click(root.querySelector('.min'));
    assert.equal(root.querySelector('.full').hidden, true);
    const spoken = context.speaks().at(-1);
    context.message({ type: 'tts-event', event: 'error', seq: spoken.seq, ...QUOTA_ERROR });
    await wait(20);
    assert.equal(root.querySelector('.full').hidden, false);
    assert.equal(root.querySelector('.mini').hidden, true);
    assert.equal(root.querySelector('.card').hidden, false);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('after an update cut the page off, only close, minimise and move still work', async () => {
  const context = fixture({ connected: false });
  try {
    context.message({ type: 'control', action: 'toggle' });
    await wait(20);
    const root = context.root();
    assert.equal(root.querySelector('#card-title').textContent, 'Narro was updated');
    const disabled = (sel) => root.querySelector(sel).getAttribute('aria-disabled') === 'true';
    for (const sel of ['.play', '.prev', '.next', '.slower', '.faster', '.pick', '.settings']) assert.ok(disabled(sel), `${sel} is off`);
    for (const sel of ['.close', '.min', '.grip']) assert.ok(!disabled(sel), `${sel} works`);
    assert.equal(root.querySelectorAll('.actions button').length, 0);
  } finally {
    context.dom.window.close();
  }
});

test('non-error status text has no card: the line leads to the voice picker instead', async () => {
  const context = fixture();
  try {
    context.message({ type: 'control', action: 'toggle' });
    await wait(400);
    const info = context.root().querySelector('.info');
    assert.equal(info.classList.contains('problem'), false);
    assert.equal(info.getAttribute('role'), 'button');
    assert.equal(info.hasAttribute('aria-expanded'), false);
    context.click(info);
    assert.equal(context.root().querySelector('.card').hidden, true);
    assert.equal(context.messages.at(-1).type, 'open-voice-picker');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('download progress updates the status in place without fading (no flicker)', async () => {
  const context = fixture();
  try {
    context.message({ type: 'control', action: 'toggle' });
    await wait(50);
    const spoken = context.speaks()[0];
    const status = (text) => context.message({ type: 'tts-event', event: 'status', seq: spoken.seq, status: text });
    status('Downloading Kokoro model… 1%');
    await wait(400); // the first message may fade in from the placeholder
    const info = context.root().querySelector('.info');
    let faded = false;
    const watch = setInterval(() => { faded ||= info.classList.contains('fading'); }, 5);
    for (let pct = 2; pct <= 30; pct++) {
      status(`Downloading Kokoro model… ${pct}%`);
      await wait(30);
    }
    await wait(300);
    clearInterval(watch);
    assert.equal(faded, false, 'never faded between progress updates');
    assert.equal(info.querySelector('.text').textContent, 'Downloading Kokoro model… 30%');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test("the server's words sit under a heading naming the voice", async () => {
  const context = fixture({ settings: { engine: 'localServer', localServer: { baseUrl: CANARIES.server } } });
  try {
    await failWith(context, { message: 'Local server 500: model crashed', status: 500 });
    const root = context.root();
    assert.equal(root.querySelector('.said-title').textContent, 'What your server said');
    assert.equal(root.querySelector('#card-title').textContent, 'Your server had a problem on its side');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});
