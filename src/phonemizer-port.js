// SPDX-License-Identifier: GPL-3.0-or-later
// Unlike the rest of Narro (MIT), this file is under the GNU General Public License, version 3 or
// later: it ports parts of the Python phonemizer 3.6.0 (Copyright 2015-2021 Mathieu Bernard,
// GPL-3.0-or-later), namely its punctuation handling (phonemizer/punctuation.py) and its eSpeak
// backend's post-processing (backend/espeak/espeak.py). It is bundled only into the local worker,
// which also contains eSpeak NG (GPL). See THIRD_PARTY_NOTICES.md. Used by espeak-g2p.js for the
// languages Kitten TTS 2 phonemizes with eSpeak NG; nothing English depends on it.
//
// eSpeak is passed in as `espeak(text) → raw`: espeak_TextToPhonemes's IPA with '_' between
// phonemes and clauses joined by a space, as phonemizer's wrapper gets it. Ties are rebuilt from
// those separators (tieUnit), as eSpeak writes them in tie mode.

// --- phonemizer's punctuation handling (phonemizer/punctuation.py) ------------------------------

// phonemizer's default marks, ;:,.!?¡¿—…"«»“”(){}[] — commas and full stops only when they aren't
// between digits (3,5 or 1.000). Literals throughout, so bundles that don't use this drop it.
const MARKS_RE = /(\s*(?:[;:!?¡¿—…"«»“”(){}[\]]|(?<![0-9])[,.]|[,.](?![0-9]))+\s*)+/g;
const INLINE_MARKS = '"«»“”‘’„‹›()[]{}';

/** One line → { chunks, parts }: the text between the marks, and the line as chunk indices and marks. */
export function preserve(line) {
  const chunks = [];
  const parts = [];
  let cursor = 0;
  for (const match of line.matchAll(MARKS_RE)) {
    if (match.index > cursor) {
      parts.push(chunks.length);
      chunks.push(line.slice(cursor, match.index));
    }
    parts.push(match[0]);
    cursor = match.index + match[0].length;
  }
  if (cursor < line.length) {
    parts.push(chunks.length);
    chunks.push(line.slice(cursor));
  }
  return { chunks, parts };
}

// Quotes and brackets: the words on both sides are said together.
const isInline = (mark) => {
  const bare = mark.replace(/\s+/g, '');
  return bare.length > 0 && [...bare].every((c) => INLINE_MARKS.includes(c));
};

/** The groups of chunks separated by inline marks only, phonemized together as well (for context). */
export function inlineGroups(parts) {
  const groups = [];
  let group = [];
  parts.forEach((part, num) => {
    if (typeof part !== 'number') return;
    if (group.length && num >= 2 && parts[num - 2] === group.at(-1) && isInline(parts[num - 1])) {
      group.push(part);
    } else {
      if (group.length > 1) groups.push(group);
      group = [part];
    }
  });
  if (group.length > 1) groups.push(group);
  return groups;
}

const words = (text) => text.split(' ').filter(Boolean);

// A group phonemized as a whole, cut back into its chunks, or null when the words don't line up.
function contextParts(phonemized, group, whole) {
  const counts = group.map((chunk) => words(phonemized[chunk]).length);
  if (!counts.every(Boolean) || words(whole).length !== counts.reduce((a, b) => a + b, 0)) return null;
  const starts = new Set();
  counts.slice(0, -1).reduce((sum, n) => { starts.add(sum + n); return sum + n; }, 0);
  const pieces = whole.split(' ');
  const cuts = [0];
  let n = 0;
  pieces.forEach((piece, num) => {
    if (!piece) return;
    if (starts.has(n)) cuts.push(num);
    n++;
  });
  cuts.push(pieces.length);
  return cuts.slice(0, -1).map((start, i) => pieces.slice(start, cuts[i + 1]).join(' '));
}

/** The phonemized chunks put back between the marks (Punctuation.restore, word separator ' '). */
export function restore(phonemized, parts, context = []) {
  const inContext = new Map();
  const position = new Map(parts.map((part, pos) => [part, pos]).filter(([part]) => typeof part === 'number'));
  for (const [group, whole] of context) {
    const places = group.map((chunk) => position.get(chunk));
    if (places.includes(undefined)) continue;
    if (places.slice(1).some((second, i) => second !== places[i] + 2 || !isInline(parts[places[i] + 1]))) continue;
    const cut = contextParts(phonemized, group, whole);
    if (cut) group.forEach((chunk, i) => inContext.set(chunk, cut[i]));
  }
  let out = '';
  let mark = null;
  for (const part of parts) {
    if (typeof part === 'string') {
      if (out.endsWith(' ')) out = out.slice(0, -1);
      mark = part;
      out += mark;
    } else {
      const chunk = inContext.has(part) ? inContext.get(part) : phonemized[part];
      if (chunk) {
        out += chunk;
        mark = null;
      }
    }
  }
  if (mark !== null && !mark.endsWith(' ')) out += ' ';
  return out;
}

// --- eSpeak output as phonemizer's eSpeak backend gives it ---------------------------------------

// One phoneme (between '_' separators) as eSpeak writes it in tie mode: a tie before each character
// after the first, except stress marks, modifier letters (ː ʲ ʰ), combining marks and '-' '.'.
// eSpeak doesn't tie every such phoneme (a geminate like cʰcʰ is written untied), but ties only
// matter where misaki turns a tied pair into one symbol (E2M); every other tie is removed. On the
// reference corpus this rule gives the reference's output (test/espeak-g2p.test.js).
function tieUnit(unit) {
  let out = '';
  let count = 0;
  for (const c of unit) {
    if (c !== 'ˈ' && c !== 'ˌ' && c !== '-' && c !== '.' && !/[\p{Lm}\p{M}]/u.test(c) && count++) out += '^';
    out += c;
  }
  return out;
}

const tieWord = (word) => word.split('_').filter(Boolean).map(tieUnit).join('');

/**
 * eSpeak's '_'-separated output for one chunk → what phonemizer's backend makes of it with tie '^'
 * (EspeakBackend._postprocess_line): language-switch flags removed, phonemes of a word joined with
 * ties, words joined by spaces, and a space at the end.
 */
export function postprocess(raw) {
  let line = raw.trim().replaceAll('\n', ' ').replaceAll('  ', ' ');
  line = line.replace(/\([^)\n]+?\)/g, '');
  if (!line) return '';
  return `${line.split(' ').map((word) => tieWord(word.trim())).join(' ')} `;
}

/** phonemizer's EspeakBackend(...).phonemize([text]) for one line, with `espeak(text) → raw`. */
export async function phonemizeLine(text, espeak) {
  const { chunks, parts } = preserve(text);
  const groups = inlineGroups(parts);
  const lines = [...chunks, ...groups.map((group) => group.map((chunk) => chunks[chunk]).join(' '))];
  const done = [];
  for (const line of lines) done.push(postprocess(await espeak(line)));
  const context = groups.map((group, i) => [group, done[chunks.length + i]]);
  return restore(done.slice(0, chunks.length), parts, context);
}
