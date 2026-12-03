import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createPlacementStore, siteKey } from '../src/player-placement.js';

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PAGE = `<h1>Harbour notes</h1>
  <p>Boats left early. Gulls stayed behind.</p>
  <p>Wind rose by noon.</p>
  <p>Rain came later. Nets were dried. Lamps were lit.</p>`;
const SENTENCES = ['Harbour notes', 'Boats left early.', 'Gulls stayed behind.', 'Wind rose by noon.', 'Rain came later.', 'Nets were dried.', 'Lamps were lit.'];
const PLAYER = { width: 600, height: 90 };

function fixture({ stored = {} } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${PAGE}</body></html>`, {
    url: 'https://news.example.com/2026/a-private-article?id=7', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const listeners = new Set();
  const messages = [];
  const store = { settings: { engine: 'system' }, ...stored };
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  window.HTMLElement.prototype.scrollIntoView = () => {};
  // jsdom has no layout: the player is 600×90 wherever its style puts it, by default at the bottom centre.
  const box = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.id !== 'ai-reader-host') return box.call(this);
    const px = (value, fallback) => (value?.endsWith('px') ? parseFloat(value) : fallback);
    const left = px(this.style.left, (window.innerWidth - PLAYER.width) / 2);
    const top = px(this.style.top, window.innerHeight - 20 - PLAYER.height);
    return { left, top, width: PLAYER.width, height: PLAYER.height, right: left + PLAYER.width, bottom: top + PLAYER.height, x: left, y: top };
  };
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) { return attachShadow.call(this, { ...options, mode: 'open' }); };
  const local = {
    get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => Object.hasOwn(store, key)).map((key) => [key, structuredClone(store[key])])),
    set: async (values) => Object.assign(store, structuredClone(values)),
    remove: async (key) => { delete store[key]; },
  };
  // The service worker's side of the player's position, for this page's site, as background.js does it.
  const placements = createPlacementStore(local);
  const site = siteKey(dom.window.location.href);
  window.chrome = {
    runtime: {
      id: 'narro',
      getManifest: () => ({ version: '1.5.0' }),
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === 'player-placement') return placements.load(site);
        if (message.type === 'save-player-placement') return placements.save(site, message.placement).then(() => ({ ok: true }));
        return { ok: true };
      },
    },
    storage: { local, onChanged: { addListener() {} } },
  };
  // A page listener, like Kindle's, that acts on keys bubbling up to the document.
  const pageKeys = [];
  window.document.addEventListener('keydown', (e) => pageKeys.push(e.key));
  window.eval(bundle);
  const message = (value) => {
    let response;
    for (const listener of listeners) listener(value, {}, (r) => { response = r; });
    return response;
  };
  const root = () => window.document.getElementById('ai-reader-host').shadowRoot;
  const host = () => window.document.getElementById('ai-reader-host');
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, composed: true }));
  const key = (el, k, init = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
  const spoken = () => messages.filter((m) => m.type === 'speak').map((m) => m.text);
  const parts = () => [...root().querySelectorAll('.pseg')];
  return { dom, window, messages, store, pageKeys, message, root, host, click, key, spoken, parts };
}

async function reading(context) {
  context.message({ type: 'control', action: 'toggle' });
  await wait(50);
  assert.equal(context.spoken().at(-1), SENTENCES[0]);
}

test('the position bar has a part per paragraph, one Tab stop, and the current one marked', async () => {
  const context = fixture();
  try {
    await reading(context);
    const parts = context.parts();
    assert.deepEqual(parts.map((p) => p.getAttribute('aria-label')), ['Paragraph 1 of 4', 'Paragraph 2 of 4', 'Paragraph 3 of 4', 'Paragraph 4 of 4']);
    assert.equal(context.root().querySelector('.pbar').getAttribute('role'), 'group');
    assert.deepEqual(parts.map((p) => p.tabIndex), [0, -1, -1, -1], 'one Tab stop');
    assert.equal(parts[0].getAttribute('aria-current'), 'true');
    assert.equal(context.root().querySelector('.pos').textContent, '1 / 7');
    assert.equal(context.root().querySelector('.pos-long').textContent, 'Sentence 1 of 7');
    assert.equal(context.root().querySelector('.para').textContent, '¶ 1 / 4');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('arrow keys move along the bar without reading; Enter jumps to the paragraph; the keys stay in the player', async () => {
  const context = fixture();
  try {
    await reading(context);
    const parts = context.parts();
    parts[0].focus();
    context.key(parts[0], 'ArrowRight');
    assert.equal(context.root().activeElement, parts[1]);
    context.key(parts[1], 'End');
    assert.equal(context.root().activeElement, parts[3]);
    context.key(parts[3], 'ArrowRight');
    assert.equal(context.root().activeElement, parts[3], 'no wrapping');
    context.key(parts[3], 'ArrowLeft');
    assert.deepEqual(parts.map((p) => p.tabIndex), [-1, -1, 0, -1], 'the Tab stop moves with the focus');
    assert.deepEqual(context.pageKeys, [], "the page's bubbling listener never saw the keys");
    assert.equal(context.spoken().length, 1, 'moving reads nothing');

    context.click(parts[2]); // Enter or Space on a button is a click
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Wind rose by noon.');
    assert.equal(context.root().querySelector('.para').textContent, '¶ 3 / 4');
    assert.equal(parts[2].getAttribute('aria-current'), 'true');
    assert.equal(context.root().activeElement, parts[2], 'the focus stays on the bar');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('previous and next still step one sentence, and are off at the ends', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    assert.equal(root.querySelector('.prev').getAttribute('aria-disabled'), 'true', 'nothing before the first sentence');
    context.click(root.querySelector('.prev'));
    await wait(20);
    assert.equal(context.spoken().length, 1, 'a disabled button does nothing');
    context.click(root.querySelector('.next'));
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Boats left early.', 'one sentence, not a paragraph');
    assert.equal(root.querySelector('.prev').getAttribute('aria-disabled'), null);

    context.click(context.parts()[3]);
    await wait(30);
    context.click(root.querySelector('.next'));
    await wait(30);
    context.click(root.querySelector('.next'));
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Lamps were lit.');
    assert.equal(root.querySelector('.next').getAttribute('aria-disabled'), 'true', 'nothing after the last sentence');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('the popup can jump to a paragraph; anything out of range is refused', async () => {
  const context = fixture();
  try {
    await reading(context);
    assert.equal(context.message({ type: 'control', action: 'seek-paragraph', paragraphIndex: 3 }).ok, true);
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Rain came later.');
    const reports = context.messages.filter((m) => m.type === 'reader-state');
    assert.deepEqual({ ...reports.at(-1) }, { type: 'reader-state', status: 'loading', sentenceIndex: 4, sentenceCount: 7, paragraphIndex: 3, paragraphCount: 4 });
    for (const bad of [4, -1, 1.5, '2', null, undefined]) {
      assert.ok(context.message({ type: 'control', action: 'seek-paragraph', paragraphIndex: bad }).error, String(bad));
    }
    assert.ok(context.message({ type: 'control', action: 'constructor' }).error, 'only known controls');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('minimise and show again move the focus between the two, and the ring plays and pauses', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    root.querySelector('.min').focus();
    context.click(root.querySelector('.min'));
    assert.equal(root.querySelector('.full').hidden, true);
    assert.equal(root.querySelector('.mini').hidden, false);
    assert.equal(root.activeElement, root.querySelector('.expand'));
    assert.match(root.querySelector('.ring').style.getPropertyValue('--p'), /%$/);

    context.click(root.querySelector('.ring'));
    await wait(20);
    assert.ok(context.messages.some((m) => m.type === 'pause' || m.type === 'stop' || m.type === 'cancel'), 'the ring is the play button');

    context.click(root.querySelector('.expand'));
    assert.equal(root.querySelector('.full').hidden, false);
    assert.equal(root.activeElement, root.querySelector('.min'));
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('the handle moves the player with the arrow keys, saves each move at once for this site only, and Home puts it back', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.1, cy: 0.1 }, playerPlacements: { 'other.example.org': { cx: 0.9, cy: 0.9, at: 1 } } } });
  try {
    await reading(context);
    const root = context.root();
    const host = context.host();
    await wait(10);
    // The position saved before positions were per site still applies.
    const { width, height } = { width: context.window.innerWidth, height: context.window.innerHeight };
    const shared = `${Math.max(8, Math.round(0.1 * width - 300))}px`;
    assert.equal(host.style.left, shared);

    const grip = root.querySelector('.full .grip');
    assert.equal(grip.getAttribute('aria-label'), 'Move player');
    context.key(grip, 'ArrowDown', { shiftKey: true });
    context.key(grip, 'ArrowRight');
    assert.deepEqual(context.pageKeys, []);
    const top = Math.round(Math.max(8, 0.1 * height - 45)) + 80;
    assert.equal(host.style.top, `${top}px`);
    // Each move is sent as it's made, not after a pause, so a page reloaded straight away still has it.
    const sent = context.messages.filter((m) => m.type === 'save-player-placement');
    assert.equal(sent.length, 2);
    assert.equal(sent[1].placement.cy, Math.round(((top + 45) / height) * 10000) / 10000);
    assert.ok(!JSON.stringify(sent).includes('example'), 'the page sends no address; the service worker knows the sender');
    await wait(10);
    const saved = context.store.playerPlacements;
    assert.deepEqual(Object.keys(saved).sort(), ['news.example.com', 'other.example.org'], 'the host name, never the address');
    assert.ok(!JSON.stringify(saved).includes('private-article'));
    assert.equal(saved['news.example.com'].cy, sent[1].placement.cy);

    context.key(grip, 'Home');
    // Back where it was before this site had a place of its own.
    assert.equal(host.style.left, shared);
    await wait(10);
    assert.deepEqual(Object.keys(context.store.playerPlacements), ['other.example.org'], "only this site's place is forgotten");
    assert.equal(context.store.playerPlacements['other.example.org'].cx, 0.9);
    assert.equal(context.store.playerPosition.cx, 0.1, 'the shared position stays for the other sites');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('Home puts the player back at the bottom centre when there is no older shared position', async () => {
  const context = fixture({ stored: { playerPlacements: { 'news.example.com': { cx: 0.2, cy: 0.2, at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const host = context.host();
    assert.notEqual(host.style.left, '50%');
    context.key(context.root().querySelector('.full .grip'), 'Home');
    assert.equal(host.style.left, '50%');
    assert.equal(host.style.bottom, '20px');
    await wait(10);
    assert.deepEqual(Object.keys(context.store.playerPlacements), []);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('pressing the handle opens Position: the arrow keys travel it, and Escape, Tab or a press elsewhere close it', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.1, cy: 0.1 } } });
  try {
    await reading(context);
    await wait(10);
    const root = context.root();
    const host = context.host();
    const grip = root.querySelector('.full .grip');
    const menu = root.querySelector('.menu');
    const left = host.style.left;
    assert.equal(grip.getAttribute('aria-haspopup'), 'menu');
    assert.equal(grip.getAttribute('aria-expanded'), 'false');
    assert.match(root.querySelector('#grip-help').textContent, /Enter for Position/);
    assert.ok(menu.hidden);

    context.click(grip); // as Enter or Space on the handle do
    assert.ok(!menu.hidden);
    assert.equal(grip.getAttribute('aria-expanded'), 'true');
    assert.equal(menu.getAttribute('role'), 'menu');
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')];
    assert.deepEqual(items.map((i) => i.textContent), ['Bottom centre', 'Bottom left', 'Bottom right', 'Top right', 'Top left']);
    // Where an earlier version left it is the user's own place: none of these is ticked or announced.
    assert.deepEqual(items.map((i) => i.getAttribute('aria-checked')), ['false', 'false', 'false', 'false', 'false']);
    assert.equal(menu.getAttribute('aria-label'), 'Position on this site, now where you moved it');
    const at = () => root.activeElement?.textContent;
    assert.equal(at(), 'Bottom centre');
    context.key(root.activeElement, 'ArrowDown');
    assert.equal(at(), 'Bottom left');
    context.key(root.activeElement, 'ArrowUp');
    context.key(root.activeElement, 'ArrowUp');
    assert.equal(at(), 'Top left', 'round from the first to the last');
    context.key(root.activeElement, 'Home');
    assert.equal(at(), 'Bottom centre');
    context.key(root.activeElement, 'End');
    assert.equal(at(), 'Top left');
    assert.deepEqual(context.pageKeys, [], "the menu's keys stay in the player");
    assert.equal(host.style.left, left, 'going through the menu moves nothing');
    context.key(root.activeElement, 'Escape');
    assert.ok(menu.hidden);
    assert.equal(root.activeElement, grip, 'Escape gives the focus back to the handle');
    assert.equal(grip.getAttribute('aria-expanded'), 'false');

    context.click(grip);
    context.key(root.activeElement, 'Tab');
    assert.ok(menu.hidden);
    assert.equal(root.activeElement, grip, 'Tab goes on from the handle');
    context.click(grip);
    context.click(grip);
    assert.ok(menu.hidden, 'the handle closes it again');
    context.click(grip);
    context.window.document.body.dispatchEvent(new context.window.Event('pointerdown', { bubbles: true }));
    assert.ok(menu.hidden, 'a press on the page closes it');
    assert.equal(context.messages.filter((m) => m.type === 'save-player-placement').length, 0, 'nothing chosen, nothing saved');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('Bottom centre chosen over an older shared position stays for this site; a move after is the own place again; Home goes back', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.1, cy: 0.1 }, playerPlacements: { 'other.example.org': { cx: 0.9, cy: 0.9, at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const root = context.root();
    const host = context.host();
    const grip = root.querySelector('.full .grip');
    const menu = root.querySelector('.menu');
    const item = (name) => menu.querySelector(`[data-preset="${name}"]`);
    assert.notEqual(host.style.left, '50%', 'the shared position applies');

    context.click(grip);
    context.click(item('bottom-center'));
    assert.equal(host.style.left, '50%');
    assert.equal(host.style.bottom, '20px');
    assert.ok(menu.hidden);
    assert.equal(root.activeElement, grip, 'the focus goes back to the handle');
    assert.equal(root.querySelector('.announce').textContent, 'Player moved to the bottom centre.');
    const sent = context.messages.filter((m) => m.type === 'save-player-placement').at(-1);
    assert.equal(sent.placement.preset, 'bottom-center');
    assert.ok(!JSON.stringify(sent).includes('example'), 'no address is sent');
    await wait(10);
    assert.equal(context.store.playerPlacements['news.example.com'].preset, 'bottom-center');
    assert.equal(context.store.playerPlacements['other.example.org'].cx, 0.9, "another site's place stays");
    assert.deepEqual(context.store.playerPosition, { cx: 0.1, cy: 0.1 }, 'so does the shared one');

    context.click(grip);
    assert.equal(item('bottom-center').getAttribute('aria-checked'), 'true');
    assert.equal(root.activeElement, item('bottom-center'), 'it opens on the chosen place');
    assert.equal(menu.getAttribute('aria-label'), 'Position on this site');
    context.click(item('top-right'));
    assert.equal(host.style.left, `${context.window.innerWidth - 600 - 20}px`);
    assert.equal(host.style.top, '20px');
    context.click(root.querySelector('.min'));
    assert.equal(host.style.top, '20px', 'minimised, in the same corner');
    context.click(root.querySelector('.expand'));
    Object.defineProperty(context.window, 'innerWidth', { value: 900, configurable: true });
    context.window.dispatchEvent(new context.window.Event('resize'));
    assert.equal(host.style.left, `${900 - 600 - 20}px`, 'kept against the right edge in a narrower window');

    // An arrow key from there makes it the user's own place, which no place in the menu claims.
    context.key(grip, 'ArrowLeft');
    await wait(10);
    assert.equal(context.store.playerPlacements['news.example.com'].preset, undefined);
    context.click(grip);
    assert.equal(menu.querySelectorAll('[aria-checked="true"]').length, 0);
    assert.equal(menu.getAttribute('aria-label'), 'Position on this site, now where you moved it');
    context.key(root.activeElement, 'Escape');

    context.key(grip, 'Home');
    assert.equal(host.style.left, `${Math.max(8, Math.round(0.1 * 900 - 300))}px`, 'Home: back to the shared position');
    await wait(10);
    assert.deepEqual(Object.keys(context.store.playerPlacements), ['other.example.org']);
    assert.deepEqual(context.store.playerPosition, { cx: 0.1, cy: 0.1 });
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a place chosen on an earlier visit is where the player opens, and the one ticked', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.9, cy: 0.9 }, playerPlacements: { 'news.example.com': { cx: 0.3, cy: 0.07, preset: 'top-left', at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const root = context.root();
    assert.equal(context.host().style.left, '20px');
    assert.equal(context.host().style.top, '20px');
    context.click(root.querySelector('.full .grip'));
    assert.equal(root.activeElement.dataset.preset, 'top-left');
    assert.equal(root.activeElement.getAttribute('aria-checked'), 'true');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a saved position is brought back inside a smaller window', async () => {
  const context = fixture({ stored: { playerPlacements: { 'news.example.com': { cx: 0.99, cy: 0.01, at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const host = context.host();
    assert.equal(host.style.left, `${context.window.innerWidth - 600 - 8}px`);
    assert.equal(host.style.top, '8px');
    Object.defineProperty(context.window, 'innerWidth', { value: 700, configurable: true });
    context.window.dispatchEvent(new context.window.Event('resize'));
    assert.equal(host.style.left, `${700 - 600 - 8}px`);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('closing from inside the player gives the focus back to the page', async () => {
  const context = fixture();
  try {
    const button = context.window.document.createElement('button');
    context.window.document.body.append(button);
    button.focus();
    await reading(context);
    const close = context.root().querySelector('.close');
    close.focus();
    context.click(close);
    assert.equal(context.host(), null);
    assert.equal(context.window.document.activeElement, button);
  } finally {
    context.dom.window.close();
  }
});

test('the voice line is a button that asks for the voice picker, and only that', async () => {
  const context = fixture({ stored: { settings: { engine: 'kitten', kitten: { model: 'kitten-2-nano', language: 'en', weights: 'int8', voice: 'eleanor' } } } });
  try {
    await reading(context);
    const info = context.root().querySelector('.info');
    await wait(200); // the status fades back to the voice
    assert.equal(info.getAttribute('role'), 'button');
    assert.equal(info.tabIndex, 0);
    assert.equal(info.title, 'Change voice');
    assert.ok(info.classList.contains('voice'));
    assert.match(info.getAttribute('aria-label'), /Change voice$/);
    const before = context.messages.length;
    context.click(info);
    context.key(info, 'Enter');
    const asked = JSON.stringify(context.messages.slice(before));
    assert.equal(asked, JSON.stringify([{ type: 'open-voice-picker' }, { type: 'open-voice-picker' }]), 'the request carries nothing else');
    assert.deepEqual(context.pageKeys.filter((k) => k === 'Enter'), [], 'the key stays in the player');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('with a problem shown, the line opens its card instead', async () => {
  const context = fixture();
  try {
    await reading(context);
    context.message({ type: 'tts-event', event: 'error', seq: context.messages.filter((m) => m.type === 'speak').at(-1).seq, message: 'boom', code: 'network' });
    await wait(50);
    const info = context.root().querySelector('.info');
    assert.ok(info.classList.contains('problem'));
    assert.equal(info.classList.contains('voice'), false);
    assert.equal(info.hasAttribute('aria-label'), false);
    const card = context.root().querySelector('.card');
    const wasOpen = !card.hidden;
    const before = context.messages.length;
    context.click(info);
    assert.equal(card.hidden, wasOpen, 'the line opens or closes the card');
    assert.equal(context.messages.slice(before).some((m) => m.type === 'open-voice-picker'), false);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

// The service worker's side once a backup reads (background.js backupShown): each 'speak' reply names it.
function backupAnswers(context, backup) {
  const send = context.window.chrome.runtime.sendMessage;
  context.window.chrome.runtime.sendMessage = async (message) => {
    const answer = await send(message);
    return message.type === 'speak' ? { ...answer, backup } : answer;
  };
}

test('a backup reading with its notice turned off: the voice line names the backup, and the main voice stays the one saved', async () => {
  const main = { engine: 'openai', openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin' }, fallbackPrefs: { goBack: 'page', notify: false, askPaid: true } };
  const context = fixture({ stored: { settings: main } });
  try {
    await reading(context);
    const info = context.root().querySelector('.info');
    await wait(200);
    assert.equal(info.querySelector('.text').textContent, 'OpenAI · marin');
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    // The main voice failed; a free backup reads on (background.js), and the reader asked not to be told.
    const backup = { voice: { engine: 'kokoro', options: { voice: 'af_sky', device: 'auto' } }, from: 'OpenAI', to: 'Kokoro', main: 'OpenAI', reason: 'credit', notice: 'Using backup: Kokoro (OpenAI is out of credit)' };
    backupAnswers(context, { ...backup, sticky: false });
    context.message({ type: 'tts-event', event: 'fallback', seq, ...backup });
    await wait(50);
    context.message({ type: 'tts-event', event: 'started', seq: context.messages.filter((m) => m.type === 'speak').at(-1).seq });
    await wait(200);
    assert.equal(info.querySelector('.text').textContent, 'Kokoro · Sky', 'the voice reading now, not the main voice');
    assert.equal(info.getAttribute('aria-label'), 'Kokoro · Sky. Change voice', 'its accessible name too');
    assert.equal(context.root().querySelector('.card').hidden, true, 'no notice: as the reader chose');
    assert.deepEqual(context.store.settings, main, 'the main voice stays saved for the next reading');
    const before = context.messages.length;
    context.click(info);
    assert.deepEqual(JSON.parse(JSON.stringify(context.messages.slice(before))), [{ type: 'open-voice-picker' }], 'choosing a voice still starts from the main voice (the settings page opens it)');
    // Stopped: the next reading starts with the main voice, and the line says so.
    context.message({ type: 'control', action: 'stop' });
    await wait(200);
    assert.equal(info.querySelector('.text').textContent, 'OpenAI · marin');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a backup reading with its notice on still shows the notice, then the line says a backup reads', async () => {
  const main = { engine: 'openai', openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin' } };
  const context = fixture({ stored: { settings: main } });
  try {
    await reading(context);
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    const backup = { voice: { engine: 'kokoro', options: { voice: 'af_sky' } }, from: 'OpenAI', to: 'Kokoro', main: 'OpenAI', reason: 'credit', notice: 'Using backup: Kokoro (OpenAI is out of credit)' };
    backupAnswers(context, { ...backup, sticky: false });
    context.message({ type: 'tts-event', event: 'fallback', seq, ...backup });
    await wait(50);
    context.message({ type: 'tts-event', event: 'started', seq: context.messages.filter((m) => m.type === 'speak').at(-1).seq });
    await wait(200);
    // The note says so first; once put away, the line carries it on while the backup reads.
    const card = context.root().querySelector('.card');
    assert.equal(card.hidden, false, 'the notice shows: as the reader chose');
    assert.equal(context.root().querySelector('.info .text').textContent, 'OpenAI is out of credit, so Narro switched to Kokoro');
    context.click(card.querySelector('button[data-action="ok"]'));
    await wait(200);
    assert.equal(context.root().querySelector('.info .text').textContent, 'Using backup: Kokoro (OpenAI is out of credit)');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a backup on another saved server: the voice line names its voice, never the server in use', async () => {
  const { readingVoice, voiceLabel } = await import('../src/player.js');
  const settings = {
    engine: 'localServer',
    localServer: { baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
    localServerProfiles: [
      { id: 'desk', name: 'Desk', baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
      { id: 'studio', name: 'Studio', baseUrl: 'http://studio.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_sky' },
    ],
    activeLocalProfile: 'desk',
  };
  assert.equal(voiceLabel(readingVoice({ settings })), 'Local server · af_heart');
  const backup = { engine: 'localServer', options: { model: 'kokoro', voice: 'af_sky' } };
  assert.equal(voiceLabel(readingVoice({ settings, fallback: backup })), 'Local server · af_sky');
  assert.equal(settings.localServer.voice, 'af_heart', 'the saved settings are left as they are');
});

test('at the limit, a main voice that is a server not marked free: the card says how to mark it free', async () => {
  const main = {
    engine: 'localServer',
    localServer: { baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
    localServerProfiles: [{ id: 'desk', name: 'Desk', baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' }],
    activeLocalProfile: 'desk',
  };
  const context = fixture({ stored: { settings: main } });
  try {
    await reading(context);
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    const backup = { voice: { engine: 'kokoro', options: { voice: 'af_sky' } }, from: 'Desk', to: 'Kokoro', main: 'Desk', reason: 'budget', notice: "Using backup: Kokoro (this month's spending limit is reached)" };
    backupAnswers(context, { ...backup, sticky: false });
    context.message({ type: 'tts-event', event: 'fallback', seq, ...backup });
    await wait(200);
    const card = context.root().querySelector('.card');
    assert.equal(card.hidden, false);
    assert.match(card.textContent, /Narro can't tell what it costs, so the limit holds it back like a paid voice\. If it runs free, mark it Free under Voices in Settings\./);
    const before = context.messages.length;
    context.click(card.querySelector('button[data-action="settings"]'));
    assert.deepEqual(JSON.parse(JSON.stringify(context.messages.slice(before))), [{ type: 'open-options' }], 'the settings page, where its Cost is');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});
