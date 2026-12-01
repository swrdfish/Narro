// Groups consecutive sentences into one speech request, so the voice keeps its intonation across
// sentences and there are fewer gaps between clips. Highlighting still moves sentence by sentence.

import { isRealtimeModel } from './settings.js';

export const CHUNK_MAX_SENTENCES = 4;
export const CHUNK_MAX_CHARS = 400;
export const CHUNK_LIMITS = { maxChars: CHUNK_MAX_CHARS, maxSentences: CHUNK_MAX_SENTENCES };
// OpenAI's Realtime models send their audio as they make it and carry intonation across a
// paragraph, so they get a whole paragraph per request. A paragraph over the limit is split at
// sentence ends into parts of about equal length (1,500 characters become two of about 750).
export const PARAGRAPH_LIMITS = { maxChars: 1000, maxSentences: Infinity, even: true };

/** The chunk limits for an engine's settings. */
export function chunkLimits(settings) {
  return settings?.engine === 'openai' && isRealtimeModel(settings.openai?.model || '') ? PARAGRAPH_LIMITS : CHUNK_LIMITS;
}

/**
 * Index of the last sentence in the chunk starting at `start`.
 * `first`: the first chunk after starting or jumping is one sentence, so speech begins quickly.
 * `single`: one sentence per request (engines that don't report playback progress).
 * Otherwise the chunk ends where the regular chunk holding `start` ends (see chunkBounds), so the
 * clips after a jump are the same as before it and can come from the cache.
 */
export function chunkEnd(sentences, start, { first = false, single = false, limits = CHUNK_LIMITS } = {}) {
  if (first || single) return start;
  return chunkBounds(sentences, start, limits)[1];
}

/**
 * [start, end] of the regular chunk holding sentence `index`: chunks are grouped from the start of
 * each block, so a sentence is always in the same one wherever reading started.
 */
export function chunkBounds(sentences, index, limits = CHUNK_LIMITS) {
  let start = index;
  while (start > 0 && !startsNewBlock(sentences, start)) start--;
  const part = limits.even ? evenLength(sentences, start, limits.maxChars) : Infinity;
  let offset = 0; // characters of the block before `start`, with the space that follows them
  for (;;) {
    // Each part aims to end at the next multiple of the even length, counted from the block's
    // start, so small differences don't add up into an extra part.
    const target = part === Infinity ? Infinity : part * (Math.round(offset / part) + 1) - offset;
    const end = greedyEnd(sentences, start, limits, target);
    if (end >= index) return [start, end];
    offset += chunkText(sentences, start, end).length + 1;
    start = end + 1;
  }
}

// The length that splits the block starting at `start` into equal parts no longer than `maxChars`.
function evenLength(sentences, start, maxChars) {
  let end = start;
  while (end + 1 < sentences.length && !startsNewBlock(sentences, end + 1)) end++;
  const total = chunkText(sentences, start, end).length;
  return total / Math.ceil(total / maxChars);
}

// Adds sentences while they fit the limits. With a `target` length, a sentence joins only if its
// middle falls within it, so the parts come out about equal.
function greedyEnd(sentences, start, { maxChars, maxSentences }, target = Infinity) {
  let end = start;
  let chars = sentences[start].text.length;
  while (
    end + 1 < sentences.length
    && end + 1 - start < maxSentences
    && !startsNewBlock(sentences, end + 1) // a heading, paragraph, list item… is its own clip
  ) {
    const next = 1 + sentences[end + 1].text.length;
    if (chars + next > maxChars || chars + next / 2 > target) break;
    end++;
    chars += next;
  }
  return end;
}

/** Whether sentence `index` begins a different block (heading, paragraph, list item…) from the one before. */
export function startsNewBlock(sentences, index) {
  return index > 0 && index < sentences.length && sentences[index].blockIndex !== sentences[index - 1].blockIndex;
}

export function chunkText(sentences, start, end) {
  return sentences.slice(start, end + 1).map((sentence) => sentence.text).join(' ');
}

/** Fraction (0–1) of the way through the chunk start..end at which sentence `index` ends. */
export function sentenceEndFraction(sentences, start, end, index) {
  const total = chunkText(sentences, start, end).length;
  return Math.min(1, (chunkText(sentences, start, index).length + 1) / total);
}

/**
 * The sentence being spoken `fraction` (0–1) of the way through the chunk start..end,
 * assuming speaking time is proportional to the number of characters.
 */
export function sentenceAtFraction(sentences, start, end, fraction) {
  const total = chunkText(sentences, start, end).length;
  const position = Math.min(Math.max(fraction, 0), 1) * total;
  let offset = 0;
  for (let index = start; index < end; index++) {
    offset += sentences[index].text.length + 1;
    if (position < offset) return index;
  }
  return end;
}
