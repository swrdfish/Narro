// Narro's one eSpeak NG (espeak-engine.js: Echogarden's build, shipped in dist/espeak/), loaded the
// first time a voice needs eSpeak, and the English phonemizer built on it.
//
// English used to go through the npm `phonemizer` package (xenova/phonemizer.js 1.2.1), which compiles
// in its own eSpeak NG whose source revision isn't recorded. This module stands in for it: the build
// maps the bare import "phonemizer" here (build.mjs), so kokoro-js, which imports it, gets this one
// too, and phonemizer.js isn't bundled. phonemize() works as phonemizer.js's does: eSpeak's phoneme
// trace while speaking `text`, in IPA, one string per clause, for an English voice only. On the same
// text the two give the same phonemes in British English, and in American English too except where
// eSpeak NG has since merged the vowels of "hoarse" and "horse" (upstream commit 5b01dd86,
// 2024-04-30, which the pinned source in scripts/espeak-ng/ includes: "four" was fˈoːɹ, now fˈɔːɹ);
// test/espeak-phonemizer.test.js compares them.

import { loadEspeak } from './espeak-engine.js';

// The languages phonemize() takes, as phonemizer.js limits them.
const LANGUAGES = ['en'];

/**
 * phonemizer.js's phonemize() and list_voices() on the eSpeak engine `getEspeak()` resolves to
 * (espeak-engine.js's `espeak`).
 */
export function englishPhonemizer(getEspeak) {
  let known = null;
  const voiceList = async () => {
    known ??= getEspeak().then((espeak) => {
      const voices = espeak.voices
        .map(({ name, identifier, languages }) => ({ name, identifier, languages: languages.filter((l) => LANGUAGES.includes(l.name.split('-')[0])) }))
        .filter((voice) => voice.languages.length > 0);
      const identifiers = new Set(voices.flatMap((voice) => [voice.identifier, ...voice.languages.map((l) => l.name)]));
      return { voices, identifiers };
    });
    known.catch(() => { known = null; });
    return known;
  };
  return {
    async phonemize(text, language = 'en-us') {
      const { identifiers } = await voiceList();
      if (!identifiers.has(language)) {
        throw new Error(`Invalid language identifier: "${language}". Should be one of: ${[...identifiers].sort().join(', ')}.`);
      }
      return (await getEspeak()).ipa(text, language);
    },
    async list_voices(language) {
      const { voices } = await voiceList();
      if (!language) return voices;
      const base = language.split('-')[0];
      return voices.filter((voice) => voice.languages.some((l) => l.name === base || l.name.startsWith(`${base}-`)));
    },
  };
}

let engine = null;
/** The shipped eSpeak NG (dist/espeak/, beside the bundled worker), loaded once; a failed load is tried again. */
export function espeakNg() {
  if (!engine) {
    engine = loadEspeak(new URL('espeak/espeak-ng.js', import.meta.url).href);
    engine.catch(() => { engine = null; });
  }
  return engine;
}

export const { phonemize, list_voices } = englishPhonemizer(espeakNg);
