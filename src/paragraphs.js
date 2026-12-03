// The reading list as paragraphs, for the player's position bar and the popup's "Now reading":
// where reading is, which paragraph a jump goes to, and how the bar is split. Pure logic: no DOM,
// no chrome.* APIs, so it's the same for web pages, selections and Kindle pages.
//
// A paragraph is a run of sentences from one block of text (a paragraph, heading, list item…),
// found with the same boundary the speech uses (chunks.js startsNewBlock), never from the raw block
// numbers: a selection keeps the numbers of the page around it, and a Kindle sentence whose block
// is unknown has Infinity.

import { startsNewBlock } from './chunks.js';

// The bar never has more parts than this. A long article's paragraphs are shared out between them,
// so each part stays wide enough to see and to click; the popup still counts real paragraphs.
export const MAX_BAR_SEGMENTS = 40;

// A sentence's weight: its length and the space after it, standing in for its speaking time.
const weight = (sentence) => Math.max(1, String(sentence?.text ?? '').length) + 1;

/**
 * Running totals of the sentences' weights: offsets[i] is the weight of the sentences before i, and
 * offsets[n] the total. Computed once per reading list, so the bar's fills are cheap to update.
 */
export function charOffsets(sentences) {
  const offsets = [0];
  for (const sentence of Array.isArray(sentences) ? sentences : []) offsets.push(offsets[offsets.length - 1] + weight(sentence));
  return offsets;
}

/**
 * The paragraphs of `sentences`, in order: [{ start, end, chars }], where start..end are sentence
 * indexes (inclusive) and chars is their weight (see charOffsets).
 */
export function paragraphsOf(sentences) {
  const paragraphs = [];
  if (!Array.isArray(sentences)) return paragraphs;
  for (let i = 0; i < sentences.length; i++) {
    const last = paragraphs[paragraphs.length - 1];
    if (last && !startsNewBlock(sentences, i)) {
      last.end = i;
      last.chars += weight(sentences[i]);
    } else {
      paragraphs.push({ start: i, end: i, chars: weight(sentences[i]) });
    }
  }
  return paragraphs;
}

const isIndex = (value) => Number.isInteger(value) && value >= 0;

/** Index of the paragraph holding sentence `sentenceIndex`, or -1. */
export function paragraphIndexAt(paragraphs, sentenceIndex) {
  if (!isIndex(sentenceIndex)) return -1;
  let lo = 0;
  let hi = paragraphs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = paragraphs[mid];
    if (sentenceIndex < p.start) hi = mid - 1;
    else if (sentenceIndex > p.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/**
 * The sentence a jump to paragraph `paragraphIndex` starts at, or -1 when there's no such
 * paragraph. Anything but a whole number in range is refused, as it may come from a message.
 */
export function paragraphStart(paragraphs, paragraphIndex) {
  if (!isIndex(paragraphIndex) || paragraphIndex >= paragraphs.length) return -1;
  return paragraphs[paragraphIndex].start;
}

/**
 * Where reading is, for the popup: { sentenceIndex, sentenceCount, paragraphIndex, paragraphCount },
 * all 0-based indexes and whole counts, or null when it isn't known (nothing to read yet, or an
 * index outside the list).
 */
export function readingPosition(paragraphs, sentenceCount, sentenceIndex) {
  if (!isIndex(sentenceCount) || sentenceCount === 0 || !isIndex(sentenceIndex) || sentenceIndex >= sentenceCount) return null;
  const paragraphIndex = paragraphIndexAt(paragraphs, sentenceIndex);
  if (paragraphIndex < 0) return null;
  return { sentenceIndex, sentenceCount, paragraphIndex, paragraphCount: paragraphs.length };
}

/**
 * The parts of the position bar: [{ first, last, start, end, chars }], where first..last are the
 * paragraphs a part stands for and start..end their sentences. One part per paragraph up to
 * `maxSegments`; past that, the paragraphs are shared out evenly, in order, so each part holds
 * either ⌊n/max⌋ or ⌈n/max⌉ of them.
 */
export function barSegments(paragraphs, { maxSegments = MAX_BAR_SEGMENTS } = {}) {
  const count = paragraphs.length;
  const parts = Math.max(1, Math.min(count, Math.floor(maxSegments) || 1));
  const segments = [];
  if (!count) return segments;
  for (let k = 0; k < parts; k++) {
    const first = Math.floor((k * count) / parts);
    const last = Math.floor(((k + 1) * count) / parts) - 1;
    let chars = 0;
    for (let p = first; p <= last; p++) chars += paragraphs[p].chars;
    segments.push({ first, last, start: paragraphs[first].start, end: paragraphs[last].end, chars });
  }
  return segments;
}

/** Index of the bar part that holds paragraph `paragraphIndex`, or -1. */
export function segmentIndexOf(segments, paragraphIndex) {
  if (!isIndex(paragraphIndex)) return -1;
  return segments.findIndex((segment) => paragraphIndex >= segment.first && paragraphIndex <= segment.last);
}

/**
 * How much of each bar part has been read (0–1), with sentence `sentenceIndex` the one being read:
 * the sentences before it count as read, by their share of the part's weight. `offsets` comes
 * from charOffsets for the same sentences.
 */
export function segmentFills(segments, offsets, sentenceIndex) {
  const at = isIndex(sentenceIndex) ? Math.min(sentenceIndex, offsets.length - 1) : 0;
  return segments.map((segment) => {
    if (at > segment.end) return 1;
    if (at <= segment.start) return 0;
    const whole = offsets[segment.end + 1] - offsets[segment.start];
    return whole > 0 ? Math.min(1, (offsets[at] - offsets[segment.start]) / whole) : 0;
  });
}

/** Overall progress (0–1) at sentence `sentenceIndex`, by weight: for the minimised player's ring. */
export function readingFraction(offsets, sentenceIndex) {
  const total = offsets[offsets.length - 1];
  if (!(total > 0) || !isIndex(sentenceIndex)) return 0;
  return Math.min(1, offsets[Math.min(sentenceIndex, offsets.length - 1)] / total);
}

/**
 * The bar part a key moves the keyboard focus to from part `index` of `count`, or null for a key
 * the bar doesn't use. Left/Right (and Up/Down) step one part; Home and End go to the ends;
 * Page Up/Page Down step a tenth of the bar (at least one part). Never wraps.
 */
export function segmentKeyTarget(key, index, count) {
  if (!isIndex(count) || count === 0) return null;
  const from = Math.min(Math.max(isIndex(index) ? index : 0, 0), count - 1);
  const page = Math.max(1, Math.round(count / 10));
  const to = {
    ArrowLeft: from - 1, ArrowUp: from - 1, ArrowRight: from + 1, ArrowDown: from + 1,
    Home: 0, End: count - 1, PageUp: from - page, PageDown: from + page,
  }[key];
  if (to === undefined) return null;
  return Math.min(Math.max(to, 0), count - 1);
}

/** What a screen reader hears for a bar part: "Paragraph 4 of 9", or "Paragraphs 5 to 8 of 120". */
export function segmentLabel(segment, paragraphCount) {
  return segment.first === segment.last
    ? `Paragraph ${segment.first + 1} of ${paragraphCount}`
    : `Paragraphs ${segment.first + 1} to ${segment.last + 1} of ${paragraphCount}`;
}

/** A key for the bar's layout: the same while the paragraphs are, so the bar is rebuilt only when they change. */
export function layoutKey(segments) {
  return segments.map((s) => `${s.start}-${s.end}:${s.chars}`).join(',');
}
