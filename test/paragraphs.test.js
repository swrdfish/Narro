import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BAR_SEGMENTS, barSegments, charOffsets, layoutKey, paragraphIndexAt, paragraphStart, paragraphsOf,
  readingFraction, readingPosition, segmentFills, segmentIndexOf, segmentKeyTarget, segmentLabel,
} from '../src/paragraphs.js';

const s = (blockIndex, text = 'abc') => ({ blockIndex, text });

test('paragraphs are runs of sentences from one block, with their weight', () => {
  const sentences = [s(0, 'Title'), s(1, 'One.'), s(1, 'Two.'), s(2, 'Three.')];
  assert.deepEqual(paragraphsOf(sentences), [
    { start: 0, end: 0, chars: 6 },
    { start: 1, end: 2, chars: 10 },
    { start: 3, end: 3, chars: 7 },
  ]);
  assert.deepEqual(paragraphsOf([]), []);
  assert.deepEqual(paragraphsOf(null), []);
});

test('a selection keeps the page’s block numbers: only changes count, not where they start', () => {
  const selection = [s(17), s(17), s(18), s(42)];
  assert.deepEqual(paragraphsOf(selection).map((p) => [p.start, p.end]), [[0, 1], [2, 2], [3, 3]]);
});

test('Kindle sentences with an unknown block stay together, apart from known ones', () => {
  const kindle = [s(Infinity), s(Infinity), s(3), s(3), s(Infinity)];
  assert.deepEqual(paragraphsOf(kindle).map((p) => [p.start, p.end]), [[0, 1], [2, 3], [4, 4]]);
});

test('the paragraph of a sentence, its start, and the position reported to the popup', () => {
  const paragraphs = paragraphsOf([s(0), s(1), s(1), s(1), s(2), s(3), s(3)]);
  assert.deepEqual([0, 1, 3, 4, 6].map((i) => paragraphIndexAt(paragraphs, i)), [0, 1, 1, 2, 3]);
  assert.equal(paragraphIndexAt(paragraphs, 7), -1);
  assert.equal(paragraphIndexAt(paragraphs, -1), -1);
  assert.equal(paragraphIndexAt(paragraphs, 1.5), -1);
  assert.equal(paragraphStart(paragraphs, 1), 1);
  assert.equal(paragraphStart(paragraphs, 3), 5);
  for (const bad of [4, -1, 0.5, '1', null, NaN]) assert.equal(paragraphStart(paragraphs, bad), -1, String(bad));
  assert.deepEqual(readingPosition(paragraphs, 7, 4), { sentenceIndex: 4, sentenceCount: 7, paragraphIndex: 2, paragraphCount: 4 });
  assert.equal(readingPosition(paragraphs, 7, 7), null);
  assert.equal(readingPosition([], 0, 0), null);
});

test('one bar part per paragraph, up to the limit; past it, paragraphs shared out evenly and in order', () => {
  const few = paragraphsOf([s(0), s(1), s(2)]);
  assert.deepEqual(barSegments(few).map((g) => [g.first, g.last]), [[0, 0], [1, 1], [2, 2]]);

  const many = paragraphsOf(Array.from({ length: 103 }, (_, i) => s(i)));
  const segments = barSegments(many);
  assert.equal(segments.length, MAX_BAR_SEGMENTS);
  assert.equal(segments[0].first, 0);
  assert.equal(segments.at(-1).last, 102);
  for (let k = 1; k < segments.length; k++) assert.equal(segments[k].first, segments[k - 1].last + 1, 'no gaps or overlaps');
  for (const g of segments) assert.ok([2, 3].includes(g.last - g.first + 1), 'two or three each');
  assert.equal(segments.reduce((sum, g) => sum + g.chars, 0), many.reduce((sum, p) => sum + p.chars, 0));
  assert.equal(segmentIndexOf(segments, 0), 0);
  assert.equal(segmentIndexOf(segments, 102), MAX_BAR_SEGMENTS - 1);
  assert.equal(segmentIndexOf(segments, 103), -1);
  assert.deepEqual(barSegments([]), []);
});

test('the bar fills by what has been read, and the ring shows the whole', () => {
  const sentences = [s(0, 'aaa'), s(0, 'aaa'), s(1, 'aaaaaaa')];
  const paragraphs = paragraphsOf(sentences);
  const offsets = charOffsets(sentences);
  assert.deepEqual(offsets, [0, 4, 8, 16]);
  const segments = barSegments(paragraphs);
  assert.deepEqual(segmentFills(segments, offsets, 0), [0, 0]);
  assert.deepEqual(segmentFills(segments, offsets, 1), [0.5, 0]);
  assert.deepEqual(segmentFills(segments, offsets, 2), [1, 0]);
  assert.equal(readingFraction(offsets, 0), 0);
  assert.equal(readingFraction(offsets, 2), 0.5);
  assert.equal(readingFraction(offsets, 99), 1);
  assert.equal(readingFraction([0], 0), 0);
});

test('the keys move along the bar and stop at its ends', () => {
  assert.equal(segmentKeyTarget('ArrowRight', 0, 5), 1);
  assert.equal(segmentKeyTarget('ArrowDown', 0, 5), 1);
  assert.equal(segmentKeyTarget('ArrowLeft', 0, 5), 0, 'no wrapping');
  assert.equal(segmentKeyTarget('ArrowUp', 3, 5), 2);
  assert.equal(segmentKeyTarget('ArrowRight', 4, 5), 4);
  assert.equal(segmentKeyTarget('Home', 3, 5), 0);
  assert.equal(segmentKeyTarget('End', 0, 5), 4);
  assert.equal(segmentKeyTarget('PageDown', 0, 40), 4);
  assert.equal(segmentKeyTarget('PageUp', 2, 40), 0);
  assert.equal(segmentKeyTarget('PageDown', 0, 5), 1, 'at least one part');
  assert.equal(segmentKeyTarget('Enter', 0, 5), null);
  assert.equal(segmentKeyTarget('Tab', 0, 5), null);
  assert.equal(segmentKeyTarget('ArrowRight', 0, 0), null);
});

test('labels and layout keys', () => {
  assert.equal(segmentLabel({ first: 3, last: 3 }, 9), 'Paragraph 4 of 9');
  assert.equal(segmentLabel({ first: 4, last: 7 }, 120), 'Paragraphs 5 to 8 of 120');
  const a = barSegments(paragraphsOf([s(0), s(1)]));
  const b = barSegments(paragraphsOf([s(0), s(0)]));
  assert.notEqual(layoutKey(a), layoutKey(b));
  assert.equal(layoutKey(a), layoutKey(barSegments(paragraphsOf([s(5), s(6)]))));
});
