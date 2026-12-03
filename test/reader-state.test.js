import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { nextReaderState, badgeFor, readerPosition, seekTarget, PLAYING_BADGE, REMOTE_ACTIONS } from '../src/reader-state.js';

test('a tab reading sets the state; stopping clears it only for that tab', () => {
  let state = nextReaderState(null, { tabId: 1, status: 'loading', title: 'Article' });
  assert.deepEqual(state, { tabId: 1, status: 'loading', title: 'Article' });
  state = nextReaderState(state, { tabId: 1, status: 'playing' });
  assert.deepEqual(state, { tabId: 1, status: 'playing', title: 'Article' }, 'keeps the title');
  assert.equal(nextReaderState(state, { tabId: 2, status: 'idle' }), state, 'another tab stopping changes nothing');
  assert.equal(nextReaderState(state, { tabId: 1, status: 'idle' }), null);
  assert.deepEqual(nextReaderState(state, { tabId: 3, status: 'playing', title: 'Other' }), { tabId: 3, status: 'playing', title: 'Other' }, 'a new tab takes over');
});

test('the position comes with the state while known, and goes when a report has none', () => {
  const at = { sentenceIndex: 4, sentenceCount: 41, paragraphIndex: 1, paragraphCount: 9 };
  let state = nextReaderState(null, { tabId: 1, status: 'playing', title: 'Article', ...at });
  assert.deepEqual(state, { tabId: 1, status: 'playing', title: 'Article', ...at });
  state = nextReaderState(state, { tabId: 1, status: 'loading' });
  assert.deepEqual(state, { tabId: 1, status: 'loading', title: 'Article' }, 'no stale position');
  state = nextReaderState(state, { tabId: 1, status: 'paused', ...at, paragraphIndex: 9 });
  assert.deepEqual(state, { tabId: 1, status: 'paused', title: 'Article' }, 'a position out of range is left out');
});

test('a reported position is whole numbers in range, all four together, or nothing', () => {
  const at = { sentenceIndex: 0, sentenceCount: 3, paragraphIndex: 0, paragraphCount: 2 };
  assert.deepEqual(readerPosition({ ...at, extra: 'x' }), at);
  assert.deepEqual(readerPosition({ sentenceIndex: 2, sentenceCount: 3, paragraphIndex: 1, paragraphCount: 3 }), { sentenceIndex: 2, sentenceCount: 3, paragraphIndex: 1, paragraphCount: 3 });
  for (const bad of [
    { ...at, sentenceIndex: 3 }, { ...at, sentenceIndex: -1 }, { ...at, sentenceIndex: 0.5 }, { ...at, sentenceIndex: '0' },
    { ...at, paragraphIndex: 2 }, { ...at, paragraphCount: 4 }, { ...at, sentenceCount: 0 }, { ...at, sentenceCount: 2e6 },
    { ...at, paragraphCount: undefined }, { ...at, sentenceIndex: NaN }, null, undefined, {},
  ]) assert.equal(readerPosition(bad), null, JSON.stringify(bad));
});

test('a remote seek must name a paragraph the reading tab has', () => {
  const state = { tabId: 1, status: 'playing', title: 'A', sentenceIndex: 0, sentenceCount: 12, paragraphIndex: 0, paragraphCount: 4 };
  assert.equal(seekTarget(state, 0), 0);
  assert.equal(seekTarget(state, 3), 3);
  for (const bad of [4, -1, 1.5, '2', null, undefined, Infinity]) assert.equal(seekTarget(state, bad), null, String(bad));
  assert.equal(seekTarget({ tabId: 1, status: 'loading', title: 'A' }, 0), null, 'no position known yet');
  assert.equal(seekTarget(null, 0), null);
  assert.ok(REMOTE_ACTIONS.includes('seek-paragraph'));
});

test('the badge shows a play symbol while playing or starting, and is empty otherwise', () => {
  assert.equal(PLAYING_BADGE, '\u25B6\uFE0E', 'text-style triangle, not an emoji');
  const playing = { text: PLAYING_BADGE, color: '#e5484d', textColor: '#ffffff' };
  assert.deepEqual(badgeFor({ status: 'playing' }), playing);
  assert.deepEqual(badgeFor({ status: 'loading' }), playing);
  assert.equal(badgeFor({ status: 'paused' }).text, '');
  assert.equal(badgeFor(null).text, '');
});

// --- In the page: status reports for the background ---

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the page reports starting, reading, paused and stopped, without repeats', async () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body><p>Boats left early. Gulls stayed behind.</p></body></html>', { url: 'https://example.com/a', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const listeners = new Set();
  const messages = [];
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  window.chrome = {
    runtime: {
      id: 'narro',
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => { messages.push(message); return { ok: true, resumed: true }; },
    },
    storage: { local: { get: async (key) => (key === 'settings' ? { settings: { engine: 'system' } } : {}), set: async () => {} }, onChanged: { addListener() {} } },
  };
  window.eval(bundle);
  const message = (value) => { for (const listener of listeners) listener(value, {}, () => {}); };
  const reports = () => messages.filter((m) => m.type === 'reader-state').map(({ type, ...report }) => report);
  try {
    message({ type: 'control', action: 'toggle' });
    await wait(50);
    const spoken = messages.find((m) => m.type === 'speak');
    message({ type: 'tts-event', event: 'started', seq: spoken.seq });
    message({ type: 'control', action: 'toggle' }); // pause
    await wait(10);
    message({ type: 'control', action: 'stop' });
    await wait(10);
    // Two sentences in one paragraph; the position comes once the page's sentences are known.
    const at = { sentenceIndex: 0, sentenceCount: 2, paragraphIndex: 0, paragraphCount: 1 };
    assert.deepEqual(reports(), [
      { status: 'loading' },
      { status: 'loading', ...at },
      { status: 'playing', ...at },
      { status: 'paused', ...at },
      { status: 'idle' },
    ]);
  } finally {
    dom.window.close();
  }
});
