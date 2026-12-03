// Voice previews: one fixed sentence in a chosen voice, so a voice can be heard before it's picked.
//
// What a preview costs decides when it plays by itself:
// - 'free': in-browser voices, the computer's own voices, and ElevenLabs voices that come with a
//   sample recording (their voice list's preview_url, played as it is, with no key sent).
// - 'paid': OpenAI, Gemini (studio and library voices: Google keeps no samples except for voices
//   you design) and OpenRouter, and ElevenLabs without a sample. Each is one short speech request.
// - 'unknown': a local server. It may be free on this computer, or a paid service behind an
//   OpenAI-compatible address; Narro can't tell, so it is never called free unless the reader
//   marked the saved server free (or paid: local-profiles.js serverCost).
//
// A preview someone asks for (the Preview button) always plays; the picker shows what it costs. A
// preview that plays by itself on switching voice (settings.previews): `autoFree` turns that on or
// off altogether, and plays free voices; paid voices also play only with `autoPaid`, and local
// servers (cost unknown) only with `autoUnknown`. Both are off until the user turns them on.
// A paid or unknown-cost preview is made once and kept (offscreen.js), so playing it again is free.

import { speechFields, KITTEN2_MODEL_IDS } from './settings.js';
import { serverCost } from './local-profiles.js';
import { priceEntryInForce } from './cost.js';

export const PREVIEW_TEXT = 'Hello! This is how I sound reading an article aloud.';

// The same sentence in the other languages of the voices that read one language: Kitten TTS 2's
// (each voice's model file is that language's), Supertonic's (the language chosen for it) and
// Piper's (each voice is trained on one). A German voice previews in German and a Japanese voice in
// Japanese, which it couldn't read from the English. Every voice here is free (in the browser).
export const PREVIEW_TEXTS = {
  da: 'Hej! Sådan lyder jeg, når jeg læser en artikel højt.',
  de: 'Hallo! So klinge ich, wenn ich einen Artikel vorlese.',
  es: '¡Hola! Así sueno cuando leo un artículo en voz alta.',
  fi: 'Hei! Tältä kuulostan, kun luen artikkelin ääneen.',
  fr: 'Bonjour ! Voici ma voix quand je lis un article à haute voix.',
  hi: 'नमस्ते! किसी लेख को ज़ोर से पढ़ते हुए मेरी आवाज़ ऐसी लगती है।',
  it: 'Ciao! Ecco come suono mentre leggo un articolo ad alta voce.',
  ja: 'こんにちは。記事を読み上げると、こんな声になります。',
  ko: '안녕하세요! 기사를 소리 내어 읽으면 이런 목소리가 나요.',
  nl: 'Hallo! Zo klink ik als ik een artikel voorlees.',
  pt: 'Olá! É assim que soo ao ler um artigo em voz alta.',
  ru: 'Здравствуйте! Вот так звучит мой голос, когда я читаю статью вслух.',
  sv: 'Hej! Så här låter jag när jag läser en artikel högt.',
  sw: 'Habari! Hivi ndivyo sauti yangu inavyosikika ninaposoma makala kwa sauti.',
  tr: 'Merhaba! Bir makaleyi sesli okurken sesim böyle duyulur.',
};

/**
 * What a preview says in `settings`' voice: its language's sentence for Kitten TTS 2, Supertonic
 * and Piper; PREVIEW_TEXT (English) for every other voice, and for a language without a sentence.
 */
export function previewText(settings) {
  const language = previewLanguage(settings);
  return Object.hasOwn(PREVIEW_TEXTS, language) ? PREVIEW_TEXTS[language] : PREVIEW_TEXT;
}

// The language the voice in use reads, where it reads only one: Kitten TTS 2's and Supertonic's
// chosen language, and a Piper voice's own ('de_DE-thorsten-high': 'de').
function previewLanguage(settings) {
  if (settings?.engine === 'kitten') return KITTEN2_MODEL_IDS.includes(settings.kitten?.model) ? settings.kitten.language : 'en';
  if (settings?.engine === 'supertonic') return settings.supertonic?.language;
  if (settings?.engine === 'piper') return /^([a-z]{2,3})_[A-Z]{2}-/.exec(settings.piper?.voice ?? '')?.[1];
  return 'en';
}
// About how long PREVIEW_TEXT takes to say, for the cost estimate: 9 words at a reading pace.
export const PREVIEW_SECONDS = 4;

export const DEFAULT_PREVIEWS = {
  autoFree: true, // play previews when switching voice: free voices, and the kinds below once on
  autoPaid: false, // also paid voices (each costs a request the first time)
  autoUnknown: false, // also local servers, whose cost Narro can't know
};

const IN_BROWSER = new Set(['kokoro', 'supertonic', 'piper', 'kitten', 'system']);
const PAID = new Set(['openai', 'gemini', 'openrouter']);

/** A sample recording's address that may be played: https only. */
export function safeSampleUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

/** 'free', 'paid' or 'unknown' for previewing `settings`' voice (see above). */
export function previewTier(settings, { sampleUrl } = {}) {
  const engine = settings?.engine;
  if (IN_BROWSER.has(engine)) return 'free';
  if (engine === 'elevenlabs') return safeSampleUrl(sampleUrl) ? 'free' : 'paid';
  if (PAID.has(engine)) return 'paid';
  if (engine === 'localServer') return serverCost(settings);
  return 'unknown';
}

/**
 * About what a preview of `settings`' voice costs in US dollars, from models.json's prices in force
 * on `today` (`costs`: its "cost" table), or null when Narro has no rate for it:
 * - 0 for a free preview (previewTier; `sampleUrl` as there): nothing is made, or it's on this
 *   computer. An ElevenLabs sample recording is played as it is.
 * - A provider that bills the text (per1kCharacters: ElevenLabs): PREVIEW_TEXT's exact characters
 *   at that rate.
 * - One that bills the audio (perMinute only: OpenAI, Gemini): about PREVIEW_SECONDS of it.
 * - null otherwise: OpenRouter and models without a price, and a local server (cost unknown).
 */
export function previewEstimate(settings, costs, today = new Date(), { sampleUrl } = {}) {
  const tier = previewTier(settings, { sampleUrl });
  if (tier === 'free') return 0;
  if (tier !== 'paid') return null;
  const engine = settings?.engine;
  const { price } = priceEntryInForce(costs?.[engine]?.[settings?.[engine]?.model], today);
  if (price?.per1kCharacters > 0) return (PREVIEW_TEXT.length / 1000) * price.per1kCharacters;
  if (price?.perMinute > 0) return price.perMinute * (PREVIEW_SECONDS / 60);
  return null;
}

/** The preview settings, with defaults for anything missing or not a boolean. */
export function previewPrefs(settings) {
  const saved = settings?.previews;
  const prefs = { ...DEFAULT_PREVIEWS };
  if (saved && typeof saved === 'object') {
    for (const name of Object.keys(DEFAULT_PREVIEWS)) if (typeof saved[name] === 'boolean') prefs[name] = saved[name];
  }
  return prefs;
}

/**
 * Whether a preview may play. `trigger` is 'explicit' (asked for) or 'auto' (on switching voice).
 * `prefs` must come from the saved settings, never from the request. Resolves { allowed, code? }:
 * code 'auto-off' (previews on switching voice turned off) or 'needs-opt-in' (a paid or
 * unknown-cost voice whose own switch is off).
 */
export function previewDecision(tier, trigger, prefs) {
  if (trigger !== 'auto') return { allowed: true };
  if (!prefs.autoFree) return { allowed: false, code: 'auto-off' };
  if (tier === 'free') return { allowed: true };
  const agreed = tier === 'paid' ? prefs.autoPaid : prefs.autoUnknown; // anything else counts as unknown
  return agreed ? { allowed: true } : { allowed: false, code: 'needs-opt-in' };
}

/** What identifies a preview's audio: the engine and its speech settings (never a key), and the text. */
export function previewKey(settings, text = PREVIEW_TEXT) {
  return `${settings.engine}|${JSON.stringify(speechFields(settings))}|${text}`;
}
