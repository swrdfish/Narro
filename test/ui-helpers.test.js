import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readingTime, clampRate, rateText, fillChoices, icon } from '../src/ui.js';
import { readingPosition, statusText, paragraphLabel, setUpNowReading } from '../src/now-reading.js';
import { readerPosition, seekTarget } from '../src/reader-state.js';
import { orderSections, sectionFromHash, BUILT_IN_SECTIONS } from '../src/settings-sections.js';

test('speeds stay in Narro\'s range and steps, and read as "1.5×"', () => {
  assert.equal(clampRate(0.1), 0.5);
  assert.equal(clampRate(9), 3);
  assert.equal(clampRate('1.26'), 1.3);
  assert.equal(clampRate('fast'), 1);
  assert.equal(rateText(1.5), '1.5×');
});

test('reading time is an estimate, in words', () => {
  assert.equal(readingTime(1), 'about 1 second');
  assert.equal(readingTime(40), 'about 15 seconds');
  assert.equal(readingTime(310), 'about 2 minutes');
  assert.equal(readingTime(310, 2), 'about 1 minute');
});

test('a dropdown is filled in groups, with details, keeping a saved choice it doesn\'t list', () => {
  const { document } = new JSDOM('<select></select>').window;
  const select = document.querySelector('select');
  fillChoices(select, [
    { value: 'a', label: 'A', group: 'One', detail: 'first' }, { value: 'b', label: 'B', group: 'Two' }, { value: 'c', label: 'C' },
  ], 'gone');
  assert.equal(select.value, 'gone');
  assert.deepEqual([...select.children].map((child) => child.tagName), ['OPTION', 'OPTGROUP', 'OPTGROUP', 'OPTION']);
  assert.equal(select.querySelector('option[value=a]').dataset.detail, 'first');
  fillChoices(select, [{ value: 'c', label: 'C' }], 'c');
  assert.equal(select.options.length, 1);
});

test('icons are hidden from screen readers; an unknown one is an error', () => {
  assert.match(icon('lock'), /aria-hidden="true"/);
  assert.throws(() => icon('nothing'), /No icon called nothing/);
});

test('the reading position is used only when the background would accept a jump with it', () => {
  const at = (change) => ({ sentenceIndex: 0, sentenceCount: 9, paragraphIndex: 0, paragraphCount: 3, ...change });
  assert.deepEqual(readingPosition(at()), { sentence: { index: 0, count: 9 }, paragraph: { index: 0, count: 3 } });
  for (const state of [
    at({ paragraphIndex: 3 }), at({ paragraphIndex: -1 }), at({ paragraphIndex: 1.5 }), at({ paragraphIndex: '1' }),
    { paragraphIndex: 0, paragraphCount: 3 }, // without the sentence, as reader-state.js never stores it
    at({ paragraphCount: 10 }), // more paragraphs than sentences
    null,
  ]) {
    assert.deepEqual(readingPosition(state), { sentence: null, paragraph: null }, JSON.stringify(state));
    assert.equal(!!readerPosition(state), false, 'and the background refuses it too');
  }
  for (let k = 0; k < 3; k++) assert.equal(seekTarget(at(), k), k, 'every paragraph the bar shows can be jumped to');
  assert.equal(statusText({ status: 'playing', ...at({ sentenceIndex: 13, sentenceCount: 41 }) }), 'Reading · sentence 14 of 41');
  assert.equal(statusText({ status: 'loading', ...at({ sentenceIndex: 13, sentenceCount: 41 }) }), 'Starting…');
  assert.equal(statusText({ status: 'paused' }), 'Paused');
  assert.equal(paragraphLabel(5, 18), 'Paragraph 6 of 18');
});

test('a section a feature adds gets a tab where it asks, or at the end', () => {
  const builtIn = BUILT_IN_SECTIONS.map(([id, label, icon]) => ({ id, label, icon }));
  const mount = () => {};
  const order = orderSections(builtIn, [
    { id: 'usage', label: 'Usage & spend', icon: 'coin', before: 'voices', mount },
    { id: 'backups', label: 'Backups', icon: 'download', mount },
    { id: 'voices', label: 'Twice', icon: 'voice', mount }, // repeats a section
    { id: 'Bad id', label: 'Bad', icon: 'voice', mount },
    { id: 'inert', label: 'Nothing in it', icon: 'voice' }, // nothing to draw
  ]);
  assert.deepEqual(order.map((section) => section.id), ['usage', 'voices', 'reading', 'keys', 'shortcuts', 'backups']);
  assert.equal(sectionFromHash('#keys', order), 'keys');
  assert.equal(sectionFromHash('#nothing', order), 'usage', 'else the first');
  assert.equal(sectionFromHash('', order), 'usage');
});

// The bar over a stand-in for chrome.storage: the first read answers when the test says, and changes
// are sent as chrome.storage.onChanged sends them.
function nowReadingWithLateFirstRead() {
  const { document } = new JSDOM('<div id="now"></div>').window;
  const listeners = [];
  let answer;
  const saved = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      session: { get: () => new Promise((resolve) => { answer = resolve; }) },
      onChanged: { addListener: (listener) => listeners.push(listener) },
    },
  };
  try {
    const now = setUpNowReading(document.getElementById('now'));
    const change = (value) => listeners.forEach((listener) => listener({ readerState: { newValue: value } }, 'session'));
    const shown = () => ({
      status: document.querySelector('#now .now-status').textContent,
      bar: !document.querySelector('#now .seek').hidden,
    });
    return { now, change, shown, firstRead: (value) => answer(value === undefined ? {} : { readerState: value }) };
  } finally {
    globalThis.chrome = saved;
  }
}

test('now reading: a change that comes before the first read answers is not undone by that read', async () => {
  const starting = { tabId: 4, status: 'loading', title: 'Rivers' };
  const paused = { tabId: 4, status: 'paused', title: 'Rivers', paragraphIndex: 7, paragraphCount: 20, sentenceIndex: 21, sentenceCount: 60 };
  const late = nowReadingWithLateFirstRead();
  late.change(paused);
  late.firstRead(starting); // read before the change was made, answered after it
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(late.shown(), { status: 'Paused · sentence 22 of 60', bar: true });
  assert.equal(late.now.state().paragraphIndex, 7);

  // Without a change first, the first read is what's shown, and later changes follow it.
  const plain = nowReadingWithLateFirstRead();
  plain.firstRead(paused);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(plain.shown(), { status: 'Paused · sentence 22 of 60', bar: true });
  plain.change(null);
  assert.equal(plain.now.state(), null);
});
