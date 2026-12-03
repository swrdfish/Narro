import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { buildSentences, sentencesIn } from '../src/text.js';

// --- Cutting the page's sentences to a selection -------------------------------------------------

function page(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { pretendToBeVisual: true });
  globalThis.Node = dom.window.Node;
  globalThis.NodeFilter = dom.window.NodeFilter;
  return dom.window.document;
}

// A Range from the `from`th character of `startText`'s text node to the `to`th of `endText`'s.
function select(doc, startText, from, endText, to) {
  const find = (text) => {
    const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.data.includes(text)) return node;
    throw new Error(`no text node with ${text}`);
  };
  const a = find(startText);
  const b = find(endText);
  const range = doc.createRange();
  range.setStart(a, a.data.indexOf(startText) + from);
  range.setEnd(b, b.data.indexOf(endText) + to);
  return range;
}

test('a selection keeps the sentences it covers, cut where it starts and ends mid-sentence', () => {
  const doc = page('<p>Boats left early. Gulls stayed behind. Wind rose by noon. Rain came later.</p>');
  const sentences = buildSentences(doc.body, { skipIncompleteLast: false });
  // From "stayed behind." to "Wind rose".
  const picked = sentencesIn(sentences, select(doc, 'Gulls', 6, 'Wind rose', 9));
  assert.deepEqual(picked.map((s) => s.text), ['stayed behind.', 'Wind rose']);
  assert.equal(picked[0].range.toString(), 'stayed behind.', 'the highlight covers the selected part');
});

test('whole sentences inside the selection are kept as they are, and none outside it', () => {
  const doc = page('<p>Boats left early. Gulls stayed behind.</p><p>Wind rose by noon. Rain came later.</p>');
  const sentences = buildSentences(doc.body, { skipIncompleteLast: false });
  const picked = sentencesIn(sentences, select(doc, 'Gulls', 0, 'noon.', 5));
  assert.deepEqual(picked.map((s) => s.text), ['Gulls stayed behind.', 'Wind rose by noon.']);
  assert.equal(picked[0], sentences[1], 'a whole sentence is the same object');
  assert.deepEqual(picked.map((s) => s.blockIndex), [0, 1], 'paragraphs stay separate');
});

test('a selection ending where a sentence starts, or covering only spaces, adds nothing', () => {
  const doc = page('<p>Boats left early. Gulls stayed behind.</p>');
  const sentences = buildSentences(doc.body, { skipIncompleteLast: false });
  assert.deepEqual(sentencesIn(sentences, select(doc, 'Boats', 0, 'Gulls', 0)).map((s) => s.text), ['Boats left early.']);
  assert.deepEqual(sentencesIn(sentences, select(doc, ' Gulls', 0, ' Gulls', 1)), []);
});

// --- In the page: reading just the selection -------------------------------------------------------

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits until `check()` holds, for up to five seconds: fixed waits fail when the machine is busy.
async function until(check, what) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(10);
  }
}

// An article with a sidebar. Narro's page reading picks the article; a selection can be anywhere.
const PAGE = `
    <main><p>The article starts here and goes on for a good while. It has a second sentence too. And a third one, to be sure.</p></main>
    <aside><p>Sidebar tip one. Sidebar tip two. Sidebar tip three without a stop</p></aside>`;

function fixture(body = PAGE) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}
  </body></html>`, { url: 'https://example.com/post', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const listeners = new Set();
  const messages = [];
  const stored = [];
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) { return attachShadow.call(this, { ...options, mode: 'open' }); };
  window.chrome = {
    runtime: {
      id: 'narro',
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => {
        messages.push(message);
        return message.type === 'cached' ? { index: -1 } : { ok: true };
      },
    },
    storage: { local: { get: async () => ({ settings: { engine: 'gemini' } }), set: async (value) => { stored.push(value); } }, onChanged: { addListener() {} } },
  };
  window.eval(bundle);
  const message = (value) => { for (const listener of listeners) listener(value, {}, () => {}); };
  const speaks = () => messages.filter((m) => m.type === 'speak');
  const shadow = () => window.document.getElementById('ai-reader-host')?.shadowRoot;
  const info = () => shadow()?.querySelector('.info .text')?.textContent;
  // Plays a clip to its end.
  const play = (speak) => {
    message({ type: 'tts-event', event: 'started', seq: speak.seq });
    message({ type: 'tts-event', event: 'ended', seq: speak.seq });
  };
  return { dom, window, message, speaks, info, play, stored, shadow };
}

test('reading the selection reads just that, even outside the article, then stops without moving the saved position', async () => {
  const context = fixture();
  try {
    const { document, getSelection } = context.window;
    getSelection().addRange(select(document, 'Sidebar tip two', 8, 'without a stop', 14));
    context.message({ type: 'control', action: 'selection' });
    await until(() => context.speaks().length === 1, 'the first clip');

    const first = context.speaks().at(-1);
    assert.equal(first.text, 'tip two.', 'cut to where the selection starts');
    assert.deepEqual(Array.from(first.prefetch), ['Sidebar tip three without a stop'], 'the last sentence is kept without a full stop');
    context.play(first);
    await until(() => context.speaks().length === 2, 'the second clip');
    const second = context.speaks().at(-1);
    assert.equal(second.text, 'Sidebar tip three without a stop');
    context.play(second);

    await until(() => context.info() === 'Finished', '"Finished"');
    assert.equal(context.speaks().length, 2, 'nothing after the selection is read');
    assert.ok(!context.stored.some((value) => 'positions' in value), 'the page\'s saved position is left alone');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('with nothing selected, reading the selection says to select some text', async () => {
  const context = fixture();
  try {
    context.message({ type: 'control', action: 'selection' });
    // The status line names the problem; the card under it says what to do.
    await until(() => context.info() === 'Nothing to read here', 'the problem');
    assert.equal(context.shadow().querySelector('.card-body').textContent, 'Select some text on the page first.');
    assert.equal(context.shadow().querySelector('.card').hidden, false);
    assert.equal(context.shadow().querySelectorAll('.actions button').length, 0, 'nothing to retry');
    assert.equal(context.speaks().length, 0);
  } finally {
    context.dom.window.close();
  }
});

test('the position bar splits a selection into its own paragraphs, and a part jumps to its start', async () => {
  const context = fixture(`<section>
    <p>A forum post opens with a greeting. Then it asks a question.</p>
    <p>A second paragraph answers it. And it ends politely.</p>
    <p>A third paragraph is left out.</p></section>`);
  try {
    const { document, getSelection } = context.window;
    getSelection().addRange(select(document, 'Then it asks', 0, 'And it ends', 11));
    context.message({ type: 'control', action: 'selection' });
    await until(() => context.speaks().length === 1, 'the first clip');
    const parts = [...context.shadow().querySelectorAll('.pseg')];
    assert.deepEqual(parts.map((p) => p.getAttribute('aria-label')), ['Paragraph 1 of 2', 'Paragraph 2 of 2'], "the selection's paragraphs, not the page's numbering");
    assert.equal(context.shadow().querySelector('.para').textContent, '¶ 1 / 2');
    parts[1].dispatchEvent(new context.window.MouseEvent('click', { bubbles: true }));
    await until(() => context.speaks().length === 2, 'the jump');
    assert.equal(context.speaks().at(-1).text, 'A second paragraph answers it.', 'from the start of the second paragraph');
    assert.equal(context.shadow().querySelector('.para').textContent, '¶ 2 / 2');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});
