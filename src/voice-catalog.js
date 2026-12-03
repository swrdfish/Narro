// The voices a voice picker offers, as plain data: what each voice is called, what is known about it
// (language, accent, gender), what reading with it costs, what hearing its preview costs, and the
// key-free voice target (voice-targets.js) that choosing it saves. No browser APIs and no DOM: the
// picker (voice-picker-view.js) shows entries, and its host (voice-picker-host.js) loads the lists that
// need a network (Gemini's library, ElevenLabs, OpenRouter, the computer's voices, a server's names).
//
// Entry: {
//   key,        stable identity: the target, canonically. Two voices on one engine differ; the
//               same voice reached two ways doesn't.
//   engine, group (heading the entry is listed under), name, details (one line under the name),
//   language, accent, gender ('' when not known: a filter is only offered when entries carry it),
//   cost:       reading with it: 'free' | 'paid' | 'unknown'; costLabel says how much, as known.
//   tier:       hearing its preview: 'free' | 'paid' | 'unknown' (previews.js). An ElevenLabs voice
//               with a sample recording is paid to read but free to preview.
//   previewNote what a preview costs, in words; download: MB fetched before first use, or 0.
//   sampleUrl?, target
// }

import { DEFAULT_SETTINGS, ENGINES, GEMINI_VOICES, KITTEN_MODEL_NAMES, KITTEN_VOICES, KOKORO_VOICES, SUPERTONIC_VOICES, openaiVoicesFor, isRealtimeModel } from './settings.js';
import { isKitten2, kitten2Files, kitten2Languages, kitten2VoiceDescription, kitten2Voices } from './kitten2.js';
import { normaliseTarget, voiceTarget } from './voice-targets.js';
import { PREVIEW_TEXT, previewTier, previewEstimate, safeSampleUrl } from './previews.js';
import { priceInForce } from './cost.js';
import { parseVoiceList, voiceChoices } from './local-server.js';
import { profileLabel, hostName, serverCost } from './local-profiles.js';

// The setting that holds each engine's voice.
export const VOICE_FIELD = {
  openai: 'voice', elevenlabs: 'voiceId', gemini: 'voice', openrouter: 'voice', kokoro: 'voice',
  supertonic: 'voice', piper: 'voice', kitten: 'voice', localServer: 'voice', system: 'voiceName',
};
export const CATALOG_ENGINES = Object.keys(VOICE_FIELD);
const IN_BROWSER = new Set(['kokoro', 'supertonic', 'piper', 'kitten']);
const SHORT = { openai: 'OpenAI', elevenlabs: 'ElevenLabs', gemini: 'Google Gemini', openrouter: 'OpenRouter', kokoro: 'Kokoro', supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS', localServer: 'Your server', system: 'System voices' };
export const engineName = (engine) => SHORT[engine] || ENGINES[engine]?.label || engine;

// Sorted keys, so a target given in any order has one key.
const canonical = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  : JSON.stringify(value));

/** A target's key (see Entry), or '' for something that isn't a voice target. */
export function targetKey(target) {
  const clean = normaliseTarget(target);
  return clean ? canonical(clean) : '';
}

/** The key of the voice `settings` reads with: the main voice, for marking it chosen. */
export const chosenKey = (settings) => targetKey(voiceTarget(settings));

/** The target for `voice` on `engine`, with that engine's other settings (model and so on) as saved. */
export function targetFor(settings, engine, voice) {
  const saved = settings?.[engine] && typeof settings[engine] === 'object' ? settings[engine] : {};
  return voiceTarget({ ...settings, [engine]: { ...DEFAULT_SETTINGS[engine], ...saved, [VOICE_FIELD[engine]]: voice } }, engine);
}

// --- Words for languages and accents -----------------------------------------------------------

const display = (type) => {
  try {
    return new Intl.DisplayNames(['en'], { type });
  } catch {
    return null;
  }
};
const LANGUAGES = display('language');
const REGIONS = display('region');
const SHORT_REGIONS = { US: 'US', GB: 'UK' };

/** "English" for "en-GB" (or "en_GB"); '' for nothing usable. */
export function languageName(code) {
  const base = String(code || '').split(/[-_]/)[0].toLowerCase();
  if (!/^[a-z]{2,3}$/.test(base)) return '';
  try {
    return LANGUAGES?.of(base) || base;
  } catch {
    return base;
  }
}

/** "UK" for "en-GB", "Brazil" for "pt_BR"; '' when the code has no region. */
export function regionName(code) {
  const region = String(code || '').split(/[-_]/)[1]?.toUpperCase();
  if (!region || !/^[A-Z]{2}$/.test(region)) return '';
  if (SHORT_REGIONS[region]) return SHORT_REGIONS[region];
  try {
    return REGIONS?.of(region) || region;
  } catch {
    return region;
  }
}

const capital = (text) => (text ? text[0].toUpperCase() + text.slice(1) : '');
const GENDERS = { f: 'female', m: 'male', female: 'female', male: 'male' };
const gender = (value) => GENDERS[String(value || '').trim().toLowerCase()] || '';
const join = (...parts) => parts.filter(Boolean).join(' · ');
const spoken = (accent, language) => (accent && language ? `${accent} ${language}` : language);

// --- What things cost --------------------------------------------------------------------------

const money = (usd) => `$${Number(usd.toPrecision(3))}`; // as cost.js shows prices

function perMinute(costs, engine, model, today) {
  const entry = costs?.[engine]?.[model];
  if (!entry || !Array.isArray(entry.prices)) return null;
  const { perMinute: price } = priceInForce(entry, today);
  return price > 0 ? { price, estimated: !!entry.estimated } : null;
}

// The settings of one saved server, as previews.js and fallback.js read a server's cost marker.
const serverSettings = (server) => ({ engine: 'localServer', localServer: { ...server }, localServerProfiles: [server], activeLocalProfile: server?.id });

function readingCost(engine, settings, costs, today, server) {
  if (IN_BROWSER.has(engine)) return { cost: 'free', costLabel: 'Free · offline' };
  if (engine === 'system') return { cost: 'free', costLabel: 'Free' };
  if (engine === 'localServer') {
    // Only a server marked free or paid is either; nothing is assumed about the others.
    const cost = serverCost(serverSettings(server));
    return { cost, costLabel: { free: 'Free · your server', paid: 'Paid · your server' }[cost] || 'Cost unknown' };
  }
  if (engine === 'elevenlabs') return { cost: 'paid', costLabel: 'Paid · from your plan' };
  if (engine === 'openrouter') return { cost: 'paid', costLabel: 'Paid · priced by model' };
  const known = perMinute(costs, engine, settings?.[engine]?.model, today);
  return { cost: 'paid', costLabel: known ? `${known.estimated ? 'About ' : ''}${money(known.price)}/min` : 'Paid' };
}

// What hearing a preview costs, in words. A price is given only where models.json has a rate that
// applies (previews.js): ElevenLabs bills the preview's exact characters, OpenAI and Gemini about its
// seconds of audio. Without one, the words say so; a preview is never called free unless it is.
function previewNote(engine, tier, settings, costs, today, download, sampleUrl) {
  if (tier === 'free') {
    if (engine === 'elevenlabs') return 'Free preview: ElevenLabs\u2019 own sample recording';
    if (engine === 'localServer') return 'Free preview, made by your server';
    return download ? `Free preview; the first one downloads ${download} MB` : 'Free preview';
  }
  const kept = 'kept once made, so hearing it again costs nothing';
  if (tier === 'unknown') return `Preview made by your server, whose cost Narro can't know until you mark it in Settings; ${kept}`;
  const estimate = previewEstimate({ engine, [engine]: settings?.[engine] }, costs, today, { sampleUrl });
  if (estimate && engine === 'elevenlabs') return `Preview costs about ${money(estimate)}: ${PREVIEW_TEXT.length} characters of your ElevenLabs plan; ${kept}`;
  if (estimate) return `Preview costs about ${money(estimate)}; ${kept}`;
  if (engine === 'elevenlabs') return `Preview uses your ElevenLabs plan; ${kept}`;
  return `Preview is paid speech, priced by ${engineName(engine)}; ${kept}`;
}

function downloadMB(engine, settings, local, voice) {
  const device = settings?.[engine]?.device === 'webgpu' ? 'webgpu' : 'wasm';
  if (engine === 'kokoro' || engine === 'supertonic') return local?.[engine]?.[device]?.downloadMB || 0;
  if (engine === 'piper') return local?.piper?.[voice]?.downloadMB || 0;
  if (engine === 'kitten') {
    const model = settings?.kitten?.model;
    if (!isKitten2(model)) return local?.kitten?.downloadMB || 0;
    // Kitten TTS 2: the pinned files this model, language and weights read, from the catalog.
    try {
      const { language, weights } = settings.kitten;
      const files = Object.values(kitten2Files(model, kitten2Languages(model).includes(language) ? language : 'en', weights === 'int4' ? 'int4' : 'int8'));
      return Math.round(files.reduce((sum, file) => sum + file.bytes, 0) / 1e5) / 10;
    } catch {
      return 0;
    }
  }
  return 0;
}

// --- The voices of each engine -----------------------------------------------------------------

// Each returns [{ voice, name, details?, language?, accent?, gender?, group?, sampleUrl?, target? }].
const ENGINE_VOICES = {
  openai(settings) {
    const model = settings?.openai?.model;
    return openaiVoicesFor(model).map((voice) => ({
      voice, name: voice,
      details: join(model, isRealtimeModel(model) && (voice === 'marin' || voice === 'cedar') && 'recommended by OpenAI'),
    }));
  },
  gemini(settings, lists) {
    const library = Array.isArray(lists.geminiLibrary) ? lists.geminiLibrary : [];
    const known = new Map(library.filter((v) => v && typeof v.id === 'string').map((v) => [v.id, v]));
    const model = settings?.gemini?.model;
    const describe = (v) => ({
      language: languageName(v?.language),
      accent: capital(v?.accent) || regionName(v?.language) || (v?.region ? regionName(`x-${v.region}`) : ''),
      gender: gender(v?.gender),
    });
    // The studio voices first, in their usual order, then the library's own.
    const studio = GEMINI_VOICES.map((voice) => {
      const v = known.get(voice);
      return { voice, name: voice, details: join('Studio voice', v?.description || 'many languages'), ...describe(v) };
    });
    const extra = library
      .filter((v) => v && typeof v.id === 'string' && v.id && !GEMINI_VOICES.includes(v.id))
      .map((v) => {
        const facts = describe(v);
        return {
          voice: v.id, name: typeof v.name === 'string' && v.name ? v.name : v.id, group: 'Google Gemini · voice library',
          details: join(spoken(facts.accent, facts.language), facts.gender, v.persona || v.description), ...facts,
        };
      });
    for (const entry of studio) entry.details = join(entry.details, model);
    return [...studio, ...extra];
  },
  elevenlabs(settings, lists) {
    const voices = Array.isArray(lists.elevenlabs) ? lists.elevenlabs : [];
    const saved = settings?.elevenlabs?.voiceId;
    const out = voices.filter((v) => v && typeof v.voice_id === 'string' && v.voice_id).map((v) => {
      const labels = v.labels && typeof v.labels === 'object' ? v.labels : {};
      const language = languageName(labels.language || v.verified_languages?.[0]?.language);
      const accent = capital(String(labels.accent || '').trim());
      return {
        voice: v.voice_id, name: typeof v.name === 'string' && v.name ? v.name : v.voice_id,
        details: join(spoken(accent, language) || accent, gender(labels.gender), labels.description || labels.descriptive),
        language, accent, gender: gender(labels.gender), sampleUrl: safeSampleUrl(v.preview_url) || undefined,
      };
    });
    if (saved && !out.some((v) => v.voice === saved)) out.unshift({ voice: saved, name: saved === DEFAULT_SETTINGS.elevenlabs.voiceId ? 'George' : saved, details: 'Your saved voice' });
    return out;
  },
  openrouter(settings, lists) {
    const model = settings?.openrouter?.model;
    const listed = lists.openrouter?.[model]?.voices;
    const voices = Array.isArray(listed) && listed.length ? listed.map(String) : [settings?.openrouter?.voice].filter(Boolean);
    return voices.map((voice) => ({ voice, name: voice, details: lists.openrouter?.[model]?.name || model }));
  },
  kokoro() {
    return Object.entries(KOKORO_VOICES).map(([voice, label]) => {
      const [, name, region, sex] = /^(.*) \((US|UK) ([FM])\)$/.exec(label) || [null, label, '', ''];
      return { voice, name, details: join(spoken(region, 'English'), gender(sex)), language: 'English', accent: region, gender: gender(sex) };
    });
  },
  supertonic(settings) {
    return Object.entries(SUPERTONIC_VOICES).map(([voice, label]) => ({
      voice, name: label, details: 'Reads in the language chosen for Supertonic', gender: gender(label.split(' ')[0]),
    }));
  },
  piper(settings, lists, models) {
    const voices = models?.piper && typeof models.piper === 'object' ? models.piper : {};
    return Object.entries(voices).map(([voice, label]) => {
      const [name, rest = ''] = String(label).split(' · ');
      const sex = /\bfemale\b/.test(rest) ? 'female' : /\bmale\b/.test(rest) ? 'male' : '';
      return { voice, name, details: rest, language: languageName(voice), accent: regionName(voice), gender: sex };
    });
  },
  // Listed under the model they're from ("Kitten TTS 2 Mini"), so the chosen line names it too.
  kitten(settings) {
    const { model, language } = settings?.kitten || {};
    if (isKitten2(model)) {
      // The voices of the language chosen for this model (a language it can't read: English, as
      // kittenUpToDate does; Japanese is the Mini's only).
      const lang = kitten2Languages(model).includes(language) ? language : 'en';
      return kitten2Voices(model, lang).map(({ key, name, description }) => {
        const sex = gender(/\b(female|male)\b/i.exec(description)?.[1]);
        return { voice: key, name, details: join(languageName(lang), kitten2VoiceDescription(description)), language: languageName(lang), accent: '', gender: sex, group: KITTEN_MODEL_NAMES[model] };
      });
    }
    return Object.entries(KITTEN_VOICES).map(([voice, label]) => {
      const sex = gender(/\(([FM])\)$/.exec(label)?.[1]);
      return { voice, name: voice, details: join('US English', sex), language: 'English', accent: 'US', gender: sex, group: KITTEN_MODEL_NAMES['nano-0.8'] };
    });
  },
  localServer(settings, lists) {
    const profiles = (Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [])
      .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id);
    const servers = profiles.length ? profiles : [{ id: 'default', name: hostName(settings?.localServer?.baseUrl), ...settings?.localServer }];
    return servers.flatMap((server) => {
      const fetched = Array.isArray(lists.serverVoices?.[server.id]) ? lists.serverVoices[server.id] : [];
      const label = profileLabel({ name: typeof server.name === 'string' ? server.name : '', baseUrl: server.baseUrl });
      return voiceChoices(server.voice, parseVoiceList(server.voices), fetched).map((voice) => ({
        voice, name: voice, group: `Your server · ${label}`, details: join(label, server.model), server,
        target: normaliseTarget({ engine: 'localServer', profile: server.id, options: { model: server.model, voice } }),
      }));
    });
  },
  system(settings, lists) {
    const voices = Array.isArray(lists.system) ? lists.system : [];
    const out = [{ voice: '', name: 'Default', details: "Your computer's default voice" }];
    for (const v of voices) {
      if (!v || typeof v.voiceName !== 'string' || !v.voiceName) continue;
      const language = languageName(v.lang);
      const accent = regionName(v.lang);
      out.push({ voice: v.voiceName, name: v.voiceName, details: join(spoken(accent, language), v.remote && 'online'), language, accent });
    }
    return out;
  },
};

/**
 * The entries for `engines` (in that order), from `settings` (no keys needed), models.json (`models`:
 * its cost, local and piper parts) and the lists loaded so far (`lists`: { geminiLibrary,
 * elevenlabs, openrouter, system, serverVoices: { profileId: [names] } }).
 */
export function catalogFor(settings, { engines = CATALOG_ENGINES, models = {}, lists = {}, today = new Date() } = {}) {
  const entries = [];
  const seen = new Set();
  for (const engine of engines) {
    const voices = ENGINE_VOICES[engine]?.(settings, lists, models) || [];
    for (const v of voices) {
      const { cost, costLabel } = readingCost(engine, settings, models.cost, today, v.server);
      const target = v.target || targetFor(settings, engine, v.voice);
      const key = targetKey(target);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const sampleUrl = v.sampleUrl || undefined;
      const tier = previewTier(engine === 'localServer' ? serverSettings(v.server) : { engine }, { sampleUrl });
      const download = downloadMB(engine, settings, models.local, v.voice);
      entries.push({
        key, engine, group: v.group || engineName(engine), name: v.name, details: v.details || '',
        language: v.language || '', accent: v.accent || '', gender: v.gender || '',
        cost, costLabel, tier, previewNote: previewNote(engine, tier, settings, models.cost, today, download, sampleUrl),
        download, ...(sampleUrl ? { sampleUrl } : {}), target: normaliseTarget(target),
      });
    }
  }
  return entries;
}

/** The values entries carry for each filter, so a filter no entry can match isn't offered. */
export function facetsOf(entries) {
  const values = (field) => [...new Set(entries.map((e) => e[field]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return { language: values('language'), accent: values('accent'), cost: ['free', 'paid', 'unknown'].filter((c) => entries.some((e) => e.cost === c)) };
}

const tokens = (text) => text.toLowerCase().split(/[^\p{L}\p{N}$.]+/u).filter(Boolean);

/**
 * The entries matching each filter set ({ language, accent, cost }: a value, or '' for any) and
 * every word of `query`, each the start of a word in the name, details, group, language, accent,
 * gender or price ("male" doesn't find "female").
 */
export function filterEntries(entries, { query = '', language = '', accent = '', cost = '' } = {}) {
  const words = tokens(String(query));
  return entries.filter((e) => {
    if (language && e.language !== language) return false;
    if (accent && e.accent !== accent) return false;
    if (cost && e.cost !== cost) return false;
    if (!words.length) return true;
    const own = tokens(`${e.name} ${e.details} ${e.group} ${e.language} ${e.accent} ${e.gender} ${e.costLabel}`);
    return words.every((w) => own.some((t) => t.startsWith(w)));
  });
}
