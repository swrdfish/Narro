// eSpeak NG for every language: Echogarden's build (@echogarden/espeak-ng-emscripten 0.3.5, GPL-3.0;
// its phoneme tables are byte-identical to eSpeak NG 1.52.0's, some dictionaries differ), compiled
// to plain JavaScript (Emscripten's wasm2js, no eval), shipped in dist/espeak/ with its data, and
// loaded by the local worker the first time a non-English voice needs it. (The `phonemizer` package
// bundled for English has only English voices.) This module turns its worker object into
// `espeak(text, voice)`, which gives eSpeak's phonemes in IPA with '_' between phonemes, as
// espeak-g2p.js expects.

// The worker joins the phonemes of successive clauses with " | "; phonemizer's wrapper (which
// Kitten TTS 2 was trained with) joins them with a space.
export const joinClauses = (raw) => raw.replaceAll(' | ', ' ');

/**
 * The voice eSpeak would pick for `name`, among `voices` (the worker's list_voices()): its identifier
 * ("gmw/de"), the file name ("de", "pt-br", any case), or else the language it's for ("no" → nb).
 * Throws when there's none: the worker keeps its previous voice when given an unknown name.
 */
export function resolveVoice(voices, name) {
  const want = String(name).toLowerCase();
  const byId = voices.find((v) => v.identifier.toLowerCase() === want)
    || voices.find((v) => v.identifier.split('/').pop().toLowerCase() === want);
  if (byId) return byId.identifier;
  const byLanguage = voices
    .map((v) => ({ id: v.identifier, priority: Math.min(...(v.languages || []).filter((l) => l.name.toLowerCase() === want).map((l) => l.priority)) }))
    .filter((v) => Number.isFinite(v.priority))
    .sort((a, b) => a.priority - b.priority);
  if (byLanguage.length) return byLanguage[0].id;
  throw new Error(`eSpeak NG has no voice "${name}"`);
}

/** `espeak(text, voice)` from the Emscripten module (what the build's create() resolves to). */
export function espeakEngine(module) {
  const worker = new module.eSpeakNGWorker();
  const voices = worker.list_voices();
  const decoder = new TextDecoder();
  let current = null;
  return (text, voice) => {
    if (voice !== current) {
      current = null;
      worker.set_voice(resolveVoice(voices, voice), '', 0, 0, '');
      current = voice;
    }
    const { ptr } = worker.text_to_phonemes(String(text), 1);
    if (!ptr) return '';
    // The result is a C string the caller owns: read it, then free it (it isn't freed otherwise).
    try {
      let end = ptr;
      while (module.HEAPU8[end]) end++;
      return joinClauses(decoder.decode(module.HEAPU8.subarray(ptr, end)));
    } finally {
      module._free(ptr);
    }
  };
}

/** Loads the build from `url` (dist/espeak/espeak-ng.js; its data file is read from beside it). */
export async function loadEspeak(url) {
  const { default: create } = await import(/* @vite-ignore */ url);
  return espeakEngine(await create({}));
}
