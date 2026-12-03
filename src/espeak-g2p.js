// Text → phonemes through eSpeak NG for every language but English, the way Kitten TTS 2 was trained:
// the Python `phonemizer` package (3.6.0) in its eSpeak backend with preserve_punctuation, with_stress,
// tie '^' and language_switch 'remove-flags', as misaki's EspeakG2P (0.9.4) sets it up, then
// kittenml's phonemize_v1 / phonemize_v2 (FOLD tables, Hindi fixes). Each step is ported from that
// code (kittenml and misaki: Apache-2.0); the phonemizer part, which is GPL-3.0-or-later, is in
// phonemizer-port.js. test/espeak-g2p.test.js compares the result with the reference's.
//
// eSpeak itself is passed in, as `espeak(text)` for one voice (espeak-engine.js's `espeak(text,
// voice)` with the voice bound).

import { phonemizeLine } from './phonemizer-port.js';

export { phonemizeLine };

// eSpeak voices, as phonemize_v1.ESPEAK_VOICE (and phonemize_v2, which adds Korean), by the
// identifier phonemizer picks for each (the first voice of that language that isn't MBROLA).
export const ESPEAK_VOICES = {
  es: 'roa/es', fr: 'roa/fr', it: 'roa/it', pt: 'roa/pt-BR', hi: 'inc/hi', de: 'gmw/de', nl: 'gmw/nl',
  pl: 'zlw/pl', ru: 'zle/ru', tr: 'trk/tr', ar: 'sem/ar', he: 'sem/he', sv: 'gmq/sv', da: 'gmq/da',
  no: 'gmq/nb', fi: 'urj/fi', el: 'grk/el', cs: 'zlw/cs', hu: 'urj/hu', ro: 'roa/ro', uk: 'zle/uk',
  ms: 'poz/ms', sw: 'bnt/sw', ko: 'ko',
};

// --- misaki's EspeakG2P (misaki/espeak.py, version None) -------------------------------------------

// Tied pairs that become one symbol, in the order misaki applies them (sorted by code point).
const E2M = [
  ['a^ɪ', 'I'], ['a^ʊ', 'W'], ['d^z', 'ʣ'], ['d^ʒ', 'ʤ'], ['e^ɪ', 'A'], ['o^ʊ', 'O'], ['s^s', 'S'], ['t^s', 'ʦ'], ['t^ʃ', 'ʧ'], ['ɔ^ɪ', 'Y'], ['ə^ʊ', 'Q'],
];

/** misaki's EspeakG2P(language)(text): eSpeak phonemes in the model's alphabet. */
export async function espeakG2P(text, espeak) {
  const input = text.replaceAll('«', '“').replaceAll('»', '”').replaceAll('(', '«').replaceAll(')', '»');
  let ps = (await phonemizeLine(input, espeak)).trim();
  if (!ps) return '';
  for (const [from, to] of E2M) ps = ps.replaceAll(from, to);
  return ps.replaceAll('^', '').replaceAll('-', '').replaceAll('«', '(').replaceAll('»', ')');
}

// --- kittenml's phonemize_v1 / phonemize_v2 ---------------------------------------------------------

const FOLD_V1 = [
  ['\u032a', ''], ['\u0329', ''], ['\u030d', ''], ['\u032f', ''], ['\u026d', 'l'], ['\u026b', 'l'], ['\u0275', '\u00f8'], ['\u03b5', '\u025b'],
  ['\u0005', ''], ['\u0006', ''], ['\u0007', ''], ['\u0008', ''], ['{', ''], ['}', ''], ['[', ''], [']', ''],
  ['\u00bf', ''], ['\u00a1', ''], ['\u202f', ' '],
];
const FOLD_EXTRA = [
  ['\u2009', ' '], ['\t', ' '], ['\u00ab', ''], ['\u00bb', ''], ['\u2018', ''], ['\u2019', ''], ["'", ''], ['~', ''], ['\u00b7', ''], ['#', ''], ['g', '\u0261'],
];
const TEXT_MAP = { hi: [['\u0964', '.'], ['\u0965', '.']], ar: [['\u061f', '?']] };
// ड़ and ढ़, precomposed or as ड/ढ + nukta.
const HI_FLAP = /[\u095c\u095d]|[\u0921\u0922]\u093c/;

const applyAll = (text, pairs) => pairs.reduce((out, [from, to]) => out.replaceAll(from, to), text);
export const foldV1 = (ps) => applyAll(ps, FOLD_V1);
export const foldV2Extra = (ps) => applyAll(ps, FOLD_EXTRA);

/**
 * phonemize_lang for an eSpeak language: `version` 'v1' (Nano) or 'v2' (Mini). `espeak(text)` is
 * the engine set to the language's voice (ESPEAK_VOICES).
 */
export async function phonemizeLang(text, lang, version, espeak) {
  const v2 = version === 'v2';
  const input = v2 ? applyAll(text, TEXT_MAP[lang] || []) : text;
  let ps = (await espeakG2P(input, espeak)).trim();
  ps = v2 ? foldV2Extra(foldV1(ps)) : foldV1(ps);
  if (v2 && lang === 'hi') {
    // eSpeak writes ड़ and ढ़ as "r." and "r.h"; inside a word "r." is always the flap.
    ps = ps.replaceAll('r.h', 'ɽʰ').replace(/r\.(?=[^\s.,?!;:…])/g, 'ɽ');
    if (HI_FLAP.test(input)) ps = ps.replaceAll('r.', 'ɽ');
  }
  return ps;
}

// --- Piper ------------------------------------------------------------------------------------------

/**
 * eSpeak's '_'-separated output → plain IPA words, as Piper's phonemizer (piper-phonemize) gets
 * it: no separators, no language-switch flags.
 */
export function plainPhonemes(raw) {
  return raw.replace(/\([^)\s]+\)/g, '').split(/\s+/).map((word) => word.replaceAll('_', '')).filter(Boolean).join(' ');
}

// Punctuation stays as-is: Piper's (and Kitten 0.8's) symbol tables include it and use it for pauses
// and intonation.
const PUNCTUATION = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

/** Text → phonemes with the punctuation kept in place, `say(piece)` phonemizing the text between. */
export async function punctuatedPhonemes(text, say) {
  let result = '';
  let last = 0;
  for (const match of text.matchAll(PUNCTUATION)) {
    if (match.index > last) result += await say(text.slice(last, match.index));
    result += match[0].replace(/\s+/g, ' ');
    last = match.index + match[0].length;
  }
  if (last < text.length) result += await say(text.slice(last));
  return result.trim();
}
