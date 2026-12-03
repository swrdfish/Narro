// Kitten TTS 2 Nano and Mini: text → phonemes → token ids, and the model's output → audio, following
// the reference implementation (kittenml 0.9.9: kittentts2_tiny/model.py and frontend/). The model
// runs in local-worker.js; the files and voices are in kitten2-catalog.js.
//
// Where this differs from the reference:
// - English: the reference runs misaki's lexicon (with spaCy) and, for the words it lacks, CMUdict
//   then a small BART model. Narro looks words up in the model's own CMUdict lexicon (in misaki's
//   alphabet, from the model repository) and gives the rest to eSpeak NG, converted to misaki's
//   alphabet the way misaki's own eSpeak fallback does. Training used that fallback, so its output
//   is in the model's alphabet, but words misaki would have pronounced from its own lexicon, and its
//   stress adjustments, can differ.
// - Other languages: as the reference (eSpeak NG through phonemizer and misaki's EspeakG2P, then
//   phonemize_v1 or _v2), ported in espeak-g2p.js and run on Echogarden's JavaScript build of
//   eSpeak NG (espeak-engine.js).
// - Japanese (the Mini): as the reference, misaki's own Japanese G2P (its "cutlet" version, over
//   MeCab with unidic-lite), ported in japanese-g2p.js and mecab.js, with the dictionary Narro ships
//   (japanese-dictionary.js), then kittenJapanese.
// - Text normalization is a subset of the reference's tts_norm (see normalizeEnglish).
import { KITTEN2_MODELS } from './kitten2-catalog.js';
import { ESPEAK_VOICES, foldV1, foldV2Extra, phonemizeLang } from './espeak-g2p.js';

export { KITTEN2_MODELS };
// The one SHA-256 helper, shared with the worker's verified fetch.
export { sha256Hex } from './model-integrity.js';
export const KITTEN_LEGACY_MODEL = 'nano-0.8'; // Kitten TTS Nano 0.8, see kitten.js
export const KITTEN2_SAMPLE_RATE = 24000;
export const MAX_PHONEMES = 350; // the reference's chunk length (p90 of its training lists)
const END_TOKEN = 10;
const GAP_SECONDS = 0.15;
// Languages whose phonemizer Narro has: English (approximated as described above), each language the
// models have that the reference phonemizes with eSpeak NG, once espeak-g2p.js matched the
// reference's phonemes for it (test/espeak-g2p.test.js), and Japanese, once japanese-g2p.js did
// (test/japanese-g2p.test.js and scripts/verify-japanese.mjs).
export const KITTEN2_G2P_LANGUAGES = ['en', 'de', 'es', 'it', 'pt', 'ru', 'hi', 'fr', 'da', 'fi', 'ko', 'nl', 'sv', 'sw', 'tr', 'ja'];

export const isKitten2 = (model) => Object.hasOwn(KITTEN2_MODELS, model);

/** The file URL at the pinned revision: the same bytes forever. */
export function kitten2Url(model, file) {
  const { repo, revision } = KITTEN2_MODELS[model];
  return `https://huggingface.co/${repo}/resolve/${revision}/${file.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * Every file in the catalog, in model-pins.json's shape ({ [repo]: { revision, files: { path:
 * { sha256, size } } } }), so the worker's verified fetch checks Kitten TTS 2 like the other voices.
 */
export function kitten2Pins() {
  const repos = {};
  for (const spec of Object.values(KITTEN2_MODELS)) {
    const files = {};
    const pin = (file) => { if (file) files[file.file] = { sha256: file.sha256, size: file.bytes }; };
    pin(spec.vocab);
    pin(spec.lexicon);
    for (const lang of Object.values(spec.languages)) {
      Object.values(lang.models).forEach(pin);
      pin(lang.voicePack);
    }
    repos[spec.repo] = { revision: spec.revision, files };
  }
  return repos;
}

/** The languages of `model` Narro can speak now, in the model's order. */
export function kitten2Languages(model) {
  if (!isKitten2(model)) return [];
  return Object.keys(KITTEN2_MODELS[model].languages).filter((lang) => KITTEN2_G2P_LANGUAGES.includes(lang));
}

/** The voices of `model` in `language`: [{ key, name, description }]. */
export function kitten2Voices(model, language) {
  const entry = KITTEN2_MODELS[model]?.languages?.[language];
  return entry ? entry.voices.map(([key, name, description]) => ({ key, name, description })) : [];
}

/**
 * A voice's description for people: the catalog's own ("Somber historian (female)"), except the
 * numbered ones some languages have ("Female 1", Japanese), which say no more than "female".
 */
export function kitten2VoiceDescription(description) {
  const numbered = /^(female|male) \d+$/i.exec(String(description ?? '').trim());
  return numbered ? numbered[1].toLowerCase() : String(description ?? '');
}

/** The files a reading needs (ONNX model, voice pack, vocab, and for English the lexicon), with their sizes. */
export function kitten2Files(model, language, weights = 'int8') {
  const spec = KITTEN2_MODELS[model];
  const lang = spec?.languages?.[language];
  if (!lang) throw new Error(`Kitten TTS 2: ${model} has no language "${language}"`);
  const onnx = lang.models[weights];
  if (!onnx) throw new Error(`Kitten TTS 2: ${model} has no ${weights} weights`);
  const files = { model: onnx, voices: lang.voicePack, vocab: spec.vocab };
  if (language === 'en') files.lexicon = spec.lexicon;
  return files;
}

// --- Choosing a model, reversibly ---------------------------------------------------------------

/**
 * The Kitten settings with `model` chosen, keeping each model's last voice and language in
 * `remembered`, so choosing Kitten TTS Nano 0.8 again brings back its voice (and the same for 2).
 * Returns a new object; `kitten` is left as it was.
 */
export function chooseKittenModel(kitten, model, legacyVoices) {
  const current = kitten?.model || KITTEN_LEGACY_MODEL;
  const remembered = { ...(kitten?.remembered || {}) };
  remembered[current] = { voice: kitten?.voice, language: kitten?.language };
  const next = { ...kitten, model, remembered };
  const back = remembered[model] || {};
  if (model === KITTEN_LEGACY_MODEL || !isKitten2(model)) {
    next.model = KITTEN_LEGACY_MODEL;
    next.voice = Object.hasOwn(legacyVoices, back.voice) ? back.voice : Object.keys(legacyVoices)[0];
    next.language = 'en';
    return next;
  }
  const languages = kitten2Languages(model);
  next.language = languages.includes(back.language) ? back.language : languages[0];
  next.voice = back.voice;
  return checkKitten2Voice(next);
}

/**
 * The Kitten settings with `language` chosen for the Kitten TTS 2 model in use: the voice stays if
 * the language has it (none share one), and otherwise is that language's first; the weights stay
 * if the language has them. A language the model can't speak, or Nano 0.8, changes nothing.
 */
export function chooseKittenLanguage(kitten, language) {
  if (!isKitten2(kitten?.model) || !kitten2Languages(kitten.model).includes(language)) return { ...kitten };
  return kittenUpToDate({ ...kitten, language }, {});
}

/** The Kitten settings with `weights` ('int8' or 'int4') chosen, where the model in use has them. */
export function chooseKittenWeights(kitten, weights) {
  if (!isKitten2(kitten?.model)) return { ...kitten };
  const language = kitten2Languages(kitten.model).includes(kitten.language) ? kitten.language : 'en';
  if (!Object.hasOwn(KITTEN2_MODELS[kitten.model].languages[language].models, weights)) return { ...kitten };
  return { ...kitten, weights };
}

/** What a reading with `model` in `language` with `weights` downloads, in bytes (each language is its own model file). */
export function kitten2DownloadBytes(model, language, weights = 'int8') {
  return Object.values(kitten2Files(model, language, weights)).reduce((sum, file) => sum + file.bytes, 0);
}

// A voice the model has in the chosen language, or that language's first voice.
function checkKitten2Voice(kitten) {
  const voices = kitten2Voices(kitten.model, kitten.language);
  if (!voices.some((voice) => voice.key === kitten.voice)) kitten.voice = voices[0]?.key;
  return kitten;
}

/**
 * Points saved Kitten settings at something that exists: an unknown model becomes Nano 0.8, a
 * language without a phonemizer English, a missing voice the language's first. Saved 0.8 settings
 * (no `model`) are left alone.
 */
export function kittenUpToDate(kitten, legacyVoices) {
  if (!kitten || typeof kitten !== 'object') return kitten;
  if (!kitten.model || kitten.model === KITTEN_LEGACY_MODEL) return kitten;
  if (!isKitten2(kitten.model)) {
    kitten.model = KITTEN_LEGACY_MODEL;
    if (!Object.hasOwn(legacyVoices, kitten.voice)) kitten.voice = Object.keys(legacyVoices)[0];
    return kitten;
  }
  if (!kitten2Languages(kitten.model).includes(kitten.language)) kitten.language = 'en';
  if (!Object.hasOwn(KITTEN2_MODELS[kitten.model].languages[kitten.language].models, kitten.weights)) kitten.weights = 'int8';
  return checkKitten2Voice(kitten);
}

// --- Phonemes -----------------------------------------------------------------------------------

// The reference's FOLD tables (phonemize_v1.FOLD, plus phonemize_v2.FOLD_EXTRA for the Mini):
// symbols eSpeak emits that the vocab lacks, folded onto ones it has or dropped. See espeak-g2p.js.
export function fold(phonemes, version = 'v1') {
  return version === 'v2' ? foldV2Extra(foldV1(phonemes)) : foldV1(phonemes);
}

export const foldExtra = foldV2Extra;

// misaki's EspeakFallback (misaki/espeak.py) for US English: eSpeak IPA → misaki's alphabet. The
// reference asks eSpeak for tie marks (a^ɪ); the eSpeak build Narro ships gives none, so the
// diphthongs are matched as plain pairs. Longest first, as in the reference.
const E2M = [
  ['ʔˌn̩', 'ʔn'], ['ʔn̩', 'ʔn'], ['aɪ', 'I'], ['aʊ', 'W'], ['dʒ', 'ʤ'], ['eɪ', 'A'], ['tʃ', 'ʧ'], ['ɔɪ', 'Y'],
  ['ʲo', 'jo'], ['ʲə', 'jə'], ['e', 'A'], ['ʲ', ''], ['ɚ', 'əɹ'], ['r', 'ɹ'], ['x', 'k'], ['ç', 'k'], ['ɐ', 'ə'], ['ɬ', 'l'], ['̃', ''],
].sort((a, b) => b[0].length - a[0].length);

/** eSpeak NG's US English IPA in misaki's alphabet, as misaki's eSpeak fallback converts it. */
export function espeakToMisaki(ipa) {
  let ps = ipa.trim();
  for (const [from, to] of E2M) ps = ps.split(from).join(to);
  ps = ps.replace(/(\S)̩/g, 'ᵊ$1').split('̩').join('');
  ps = ps.split('oʊ').join('O').split('ɜːɹ').join('ɜɹ').split('ɜː').join('ɜɹ').split('ɪə').join('iə').split('ː').join('');
  ps = ps.split('o').join('ɔ');
  return ps.split('ɾ').join('T').split('ʔ').join('t');
}

// --- English text ------------------------------------------------------------------------------

const ABBREVIATIONS = {
  mr: 'Mister', mrs: 'Missus', ms: 'Miss', dr: 'Doctor', prof: 'Professor', rev: 'Reverend',
  vs: 'versus', etc: 'et cetera', approx: 'approximately', dept: 'department', fig: 'figure', vol: 'volume',
  jr: 'Junior', sr: 'Senior', inc: 'Incorporated', ltd: 'Limited', corp: 'Corporation', ext: 'extension',
};
const SYMBOL_WORDS = { '%': ' percent ', '&': ' and ', '@': ' at ', '+': ' plus ', '=': ' equals ', '°': ' degrees ', '€': ' euros ', '£': ' pounds ', '§': ' section ' };

/**
 * A subset of the reference's tts_norm: titles and common abbreviations, symbols, dollar amounts
 * and times, spelled out. Plain numbers are left to eSpeak, which reads them.
 */
export function normalizeEnglish(text) {
  return text
    .normalize('NFC')
    .replace(/[‘’]/g, "'")
    .replace(/\b([A-Za-z]{2,6})\.(?=\s)/g, (match, word) => ABBREVIATIONS[word.toLowerCase()] ?? match)
    .replace(/\$(\d+(?:,\d{3})*)(?:\.(\d{2}))?\b/g, (_m, dollars, cents) => {
      const d = dollars.replace(/,/g, '');
      const unit = d === '1' ? 'dollar' : 'dollars';
      return cents && cents !== '00' ? `${d} ${unit} and ${Number(cents)} ${cents === '01' ? 'cent' : 'cents'}` : `${d} ${unit}`;
    })
    .replace(/\b(\d{1,2}):(\d{2})\s*([ap])\.?m\.?(?=\W|$)/gi, (_m, h, mm, ap) => `${h} ${mm === '00' ? '' : mm[0] === '0' ? `oh ${mm[1]} ` : `${mm} `}${ap.toUpperCase()} M`)
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (_m, h, mm) => (mm === '00' ? `${h} o'clock` : mm[0] === '0' ? `${h} oh ${mm[1]}` : `${h} ${mm}`))
    .replace(/[%&@+=°€£§]/g, (symbol) => SYMBOL_WORDS[symbol])
    .replace(/[ \t ]+/g, ' ')
    .trim();
}

// Punctuation the model has symbols for; everything else between words is dropped.
const PUNCTUATION = new Set([';', ':', ',', '.', '!', '?', '—', '…', '"', '(', ')', '“', '”']);
// A number with thousands separators or decimals is one word ("1,250", "3.5"), unless letters follow
// it ("21st"); other words are letters and digits, with apostrophes and hyphens inside.
const WORD = /\d+(?:,\d{3})*(?:\.\d+)?(?![\p{L}\d])|[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** A word from the CMUdict lexicon, with the reference's possessive rule ("cat's" from "cat"). */
export function lexiconLookup(lexicon, word) {
  // Accents folded, as the reference does before its CMUdict lookup ("café" → "cafe").
  const w = word.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/’/g, "'");
  if (Object.hasOwn(lexicon, w)) return lexicon[w];
  if (w.endsWith("'s") && Object.hasOwn(lexicon, w.slice(0, -2))) {
    const stem = lexicon[w.slice(0, -2)];
    return stem + ('ptkfθ'.includes(stem.at(-1)) ? 's' : 'szʃʒʧʤ'.includes(stem.at(-1)) ? 'ᵻz' : 'z');
  }
  if (w.includes('-')) {
    const parts = w.split('-').filter(Boolean);
    if (parts.length > 1 && parts.every((part) => Object.hasOwn(lexicon, part))) return parts.map((part) => lexicon[part]).join(' ');
  }
  return null;
}

/**
 * English text → phonemes in the model's alphabet: words from the lexicon, the rest from eSpeak
 * (`espeak(text)` resolves eSpeak NG's US English IPA) converted like misaki's fallback; punctuation
 * the model knows is kept, attached to the word before it.
 */
export async function phonemizeEnglish(text, { lexicon, espeak, normalize = true }) {
  const normalized = normalize ? normalizeEnglish(text) : text;
  const pieces = [];
  let last = 0;
  for (const match of normalized.matchAll(WORD)) {
    for (const char of normalized.slice(last, match.index)) if (PUNCTUATION.has(char)) pieces.push({ punctuation: char });
    pieces.push({ word: match[0] });
    last = match.index + match[0].length;
  }
  for (const char of normalized.slice(last)) if (PUNCTUATION.has(char)) pieces.push({ punctuation: char });

  let out = '';
  let inQuote = false; // a straight quote opens, the next one closes
  for (const piece of pieces) {
    if (piece.punctuation) {
      if (piece.punctuation === '"') inQuote = !inQuote;
      const opens = '(“'.includes(piece.punctuation) || (piece.punctuation === '"' && inQuote);
      out = opens ? `${out}${out ? ' ' : ''}${piece.punctuation}` : `${out.trimEnd()}${piece.punctuation}`;
      continue;
    }
    const phonemes = lexiconLookup(lexicon, piece.word) ?? espeakToMisaki(await espeak(piece.word.replace(/(\d),(?=\d)/g, '$1')));
    if (!phonemes) continue;
    out += out && !/[(“"]$/.test(out) ? ` ${phonemes}` : phonemes;
  }
  return out.trim();
}

/**
 * The text front end of a Kitten 2 model: `text → phoneme chunks`, as the reference's Frontend.
 * `vocab` is the model's vocab.json.
 * - English: phonemes from phonemizeEnglish (`lexicon`, the model's CMUdict file, and
 *   `espeak(word) → IPA`), folded (FOLD), kept to the v1 symbols (English always uses them, the
 *   Mini's extra 'ʉ' included), cut into chunks, and for the Mini folded again (FOLD_EXTRA).
 * - Other languages: the text as it is (the reference doesn't normalize it), phonemized with
 *   phonemizeLang for the model's phonemizer version through `espeakNg(text, voice)` (see
 *   espeak-engine.js), kept to the vocab's symbols and cut into chunks.
 */
export function kitten2Frontend(model, { vocab, lexicon, espeak, espeakNg, japanese, language = 'en' }) {
  const spec = KITTEN2_MODELS[model];
  if (!spec) throw new Error(`Kitten TTS 2: no model "${model}"`);
  if (language === 'ja') {
    if (!spec.languages.ja || !KITTEN2_G2P_LANGUAGES.includes('ja')) throw new Error(`${spec.name} can't speak "ja" in the browser`);
    if (!japanese) throw new Error('Kitten TTS 2: Japanese needs its phonemizer (japanese-g2p.js)');
    const g2p = async (text) => inVocab(kittenJapanese(await japanese(text), spec.phonemizer), vocab);
    return (text) => kitten2Chunks(text, g2p);
  }
  if (language !== 'en') {
    const voice = ESPEAK_VOICES[language];
    if (!voice || !KITTEN2_G2P_LANGUAGES.includes(language) || !spec.languages[language]) {
      throw new Error(`${spec.name} can't speak "${language}" in the browser (no phonemizer for it)`);
    }
    const g2p = async (text) => inVocab(await phonemizeLang(text, language, spec.phonemizer, (piece) => espeakNg(piece, voice)), vocab);
    return (text) => kitten2Chunks(text, g2p);
  }
  const v1 = Object.fromEntries(Object.entries(vocab).filter(([symbol]) => symbol !== 'ʉ' /* U+0289 */));
  // As the reference: the text is normalized once, then split, and the pieces phonemized as they are.
  const g2p = async (text) => inVocab(fold(await phonemizeEnglish(text, { lexicon, espeak, normalize: false }), 'v1'), v1);
  return async (text) => {
    const chunks = await kitten2Chunks(normalizeEnglish(text), g2p);
    return spec.phonemizer === 'v2' ? chunks.map(foldExtra) : chunks;
  };
}

/**
 * kittenml's phonemize_lang for Japanese, after misaki's JAG2P (japanese-g2p.js): stripped of
 * whitespace (Python's), folded (FOLD; FOLD_EXTRA too for v2) and, for v2, without the Latin
 * capitals, digits and '-' misaki leaves in (CJK_STRIP).
 */
export function kittenJapanese(phonemes, version) {
  const ps = fold(phonemes.replace(/^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, ''), version);
  return version === 'v2' ? ps.replace(/[-0-9A-Z]/g, '') : ps;
}

/** Keeps only the symbols the vocab has. */
export const inVocab = (phonemes, vocab) => [...phonemes].filter((char) => Object.hasOwn(vocab, char)).join('');

// The reference's sentence split (frontend/__init__.py SENT_MULTI): after . ! ? … or । and a space,
// or right after 。！？.
const SENTENCES = /(?<=[.!?…\u0964])\s+|(?<=[\u3002\uff01\uff1f])/;

// One phoneme string over MAX_PHONEMES, cut at spaces.
function* wrap(phonemes) {
  let ps = phonemes;
  while (ps.length > MAX_PHONEMES) {
    let cut = ps.lastIndexOf(' ', MAX_PHONEMES - 1);
    cut = cut > 0 ? cut : MAX_PHONEMES;
    yield ps.slice(0, cut);
    ps = ps.slice(cut).trim();
  }
  if (ps) yield ps;
}

/**
 * Text → the phoneme chunks the model speaks, as the reference's front_end: text of up to
 * MAX_PHONEMES phonemes is one chunk; longer text is phonemized sentence by sentence and packed into
 * chunks of at most MAX_PHONEMES. `g2p(text)` resolves the phonemes of a piece of text.
 */
export async function kitten2Chunks(text, g2p) {
  const whole = await g2p(text);
  if (whole.length <= MAX_PHONEMES) return whole ? [whole] : [];
  const chunks = [];
  let current = '';
  for (const sentence of text.split(SENTENCES)) {
    if (!sentence.trim()) continue;
    for (const ps of wrap(await g2p(sentence))) {
      if (current && current.length + 1 + ps.length > MAX_PHONEMES) {
        chunks.push(current);
        current = ps;
      } else {
        current = `${current} ${ps}`.trim();
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// --- Model input and output ---------------------------------------------------------------------

/** Phonemes → token ids: [0] + one id per symbol the vocab has + [10, 0], as the reference. */
export function kitten2Tokens(phonemes, vocab) {
  const ids = [0];
  for (const char of phonemes) {
    if (Object.hasOwn(vocab, char)) ids.push(vocab[char]);
    else if (char === '(' || char === ')') ids.push(vocab[',']);
  }
  ids.push(END_TOKEN, 0);
  return ids;
}

/** The style vector for a chunk: row min(token count - 1, rows - 1) of the voice pack. */
export function kitten2Style(pack, tokenCount) {
  const [rows, width] = pack.shape;
  const row = Math.min(tokenCount - 1, rows - 1);
  return pack.data.subarray(row * width, (row + 1) * width);
}

/**
 * One chunk's audio as the reference keeps it: clipped to ±1; the first token's frames cut (except
 * at the start of the text) and the end token's frames cut, using the model's durations; 5 ms fades.
 */
export function trimKitten2(waveform, durations, keepStart) {
  const frames = Array.from(durations, Number);
  const total = frames.reduce((n, d) => n + d, 0);
  const perFrame = Math.max(1, Math.round(waveform.length / Math.max(total, 1)));
  const lead = keepStart ? 0 : Math.max(0, frames[0] - 1) * perFrame;
  const trail = Math.max(0, frames.at(-1) - 1) * perFrame;
  let w = Float32Array.from(waveform, (s) => Math.max(-1, Math.min(1, s)));
  if (lead + trail + perFrame < w.length) w = w.slice(lead, w.length - trail);
  const fade = Math.min(120, Math.floor(w.length / 8));
  for (let i = 0; i < fade; i++) {
    const gain = fade > 1 ? i / (fade - 1) : 0;
    w[i] *= gain;
    w[w.length - 1 - i] *= gain;
  }
  return w;
}

/** Chunks joined with 0.15 s of silence between them, as the reference. */
export function joinKitten2(chunks, sampleRate = KITTEN2_SAMPLE_RATE) {
  const gap = Math.round(GAP_SECONDS * sampleRate);
  const length = chunks.reduce((n, c) => n + c.length, 0) + gap * Math.max(0, chunks.length - 1);
  const out = new Float32Array(length);
  let offset = 0;
  chunks.forEach((chunk, i) => {
    out.set(chunk, offset);
    offset += chunk.length + (i < chunks.length - 1 ? gap : 0);
  });
  return out;
}
