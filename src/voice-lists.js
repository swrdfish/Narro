// The voices and models each engine offers, the words for the voice in use, and the changes a
// choice makes to the settings. Shared by the popup's voice chooser and the settings page, and the
// contract a fuller voice picker plugs into:
//
//   voiceChoices(engine, settings, sources)  → [{ value, label, detail?, group? }]
//   modelChoices(engine, settings, sources)  → the same, or null when the engine has no model to choose
//   languageChoices(engine, settings)        → [{ value, label }], or null when there's no language to choose
//   weightChoices(engine, settings)          → [{ value, label, detail }], or null (Kitten TTS 2 only)
//   describeVoice(settings, sources)         → { engine, engineName, name, detail, cost, icon }
//   chooseVoice(settings, engine, value)     → changes the settings in place
//   chooseModel(settings, engine, model, sources) → the same, keeping the voice if the model has it
//   applyChoice(settings, { voice?, model?, language?, weights? }, sources) → any of those, in that order
//
// `sources` is { models (models.json), live: { elevenlabs, openrouter, system, localServer } }, the
// lists that come from a provider or the browser once loaded (see the load* functions below). Pure
// apart from those loaders. A saved choice missing from a list is always kept, never changed unasked.

import {
  DEFAULT_SETTINGS, openaiVoicesFor, isShutDown, GEMINI_VOICES, KOKORO_VOICES, SUPERTONIC_VOICES, SUPERTONIC_LANGUAGES, KITTEN_VOICES,
} from './settings.js';
import { parseVoiceList, voiceChoices as serverVoiceChoices, voiceNamesFrom, modelIdsFrom } from './local-server.js';
import { costText } from './cost.js';
import { ENGINE_NAMES, CLOUD_ENGINES, IN_BROWSER_ENGINES, engineCost, engineIcon, modelName } from './engine-info.js';
import { activeProfile, profileLabel } from './local-profiles.js';
import {
  KITTEN2_MODELS, KITTEN_LEGACY_MODEL, chooseKittenLanguage, chooseKittenModel, chooseKittenWeights, isKitten2, kitten2DownloadBytes,
  kitten2Languages, kitten2VoiceDescription, kitten2Voices,
} from './kitten2.js';
import { languageName } from './voice-catalog.js';

/** Where each engine keeps its chosen voice in the settings. */
export const VOICE_PATHS = {
  openai: 'openai.voice',
  elevenlabs: 'elevenlabs.voiceId',
  gemini: 'gemini.voice',
  openrouter: 'openrouter.voice',
  kokoro: 'kokoro.voice',
  supertonic: 'supertonic.voice',
  piper: 'piper.voice',
  kitten: 'kitten.voice',
  localServer: 'localServer.voice',
  system: 'system.voiceName',
};

/** Where the engines with a choice of model keep it. A local server's model is typed on the settings page. */
export const MODEL_PATHS = {
  openai: 'openai.model',
  elevenlabs: 'elevenlabs.model',
  gemini: 'gemini.model',
  openrouter: 'openrouter.model',
};

const getPath = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

export const savedVoice = (settings, engine = settings.engine) => getPath(settings, VOICE_PATHS[engine]) ?? '';
export const savedModel = (settings, engine = settings.engine) => (engine === 'kitten' ? kittenModel(settings)
  : MODEL_PATHS[engine] ? getPath(settings, MODEL_PATHS[engine]) ?? '' : '');

// --- Kitten TTS: Nano 0.8 (English), or Kitten TTS 2 Nano or Mini in one of their languages ---

/** The Kitten models, Nano 0.8 first: everyone's choice before Kitten TTS 2, kept as it was. */
export const KITTEN_MODEL_CHOICES = [KITTEN_LEGACY_MODEL, ...Object.keys(KITTEN2_MODELS)];
// The model in use: settings saved before Kitten TTS 2 have none, and mean Nano 0.8.
const kittenModel = (settings) => (isKitten2(settings?.kitten?.model) ? settings.kitten.model : KITTEN_LEGACY_MODEL);
// The language a Kitten TTS 2 reading uses: the saved one if the model speaks it, else English (as kittenUpToDate).
const kittenLanguage = (settings) => (kitten2Languages(kittenModel(settings)).includes(settings?.kitten?.language) ? settings.kitten.language : 'en');
const kittenWeights = (settings) => (settings?.kitten?.weights === 'int4' ? 'int4' : 'int8');
const WEIGHT_LABELS = { int8: 'Standard (8-bit)', int4: 'Smaller (4-bit)' };
const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

/** The language chosen for the engine's voices: Supertonic's, or Kitten TTS 2's; '' for the others. */
export function savedLanguage(settings, engine = settings.engine) {
  if (engine === 'supertonic') return settings.supertonic?.language ?? '';
  return engine === 'kitten' && isKitten2(settings?.kitten?.model) ? kittenLanguage(settings) : '';
}

/** Kitten TTS 2's weights ('int8' or 'int4'); '' for every other voice. */
export const savedWeights = (settings, engine = settings.engine) => (engine === 'kitten' && isKitten2(settings?.kitten?.model) ? kittenWeights(settings) : '');

// ElevenLabs' default voice, named before its list can be loaded (that needs the API key).
const ELEVENLABS_DEFAULT_NAME = 'George';
const GENDERS = { F: 'female', M: 'male' };
const ACCENTS = { US: 'US English', UK: 'UK English' };

// "Heart (US F)" → Heart, US English · female, grouped by accent.
function kokoroChoices() {
  return Object.entries(KOKORO_VOICES).map(([value, label]) => {
    const [, name, accent, gender] = label.match(/^(.*) \((US|UK) ([FM])\)$/) || [null, label];
    return { value, label: name, detail: accent ? `${ACCENTS[accent]} · ${GENDERS[gender]}` : undefined, group: ACCENTS[accent] };
  });
}

// "Lessac · US English, female" → Lessac, grouped by language, with its download size.
function piperChoices(models) {
  return Object.entries(models?.piper || {}).map(([value, label]) => {
    const [name, about = ''] = String(label).split(' · ');
    const [language, ...rest] = about.split(', ');
    const size = models?.local?.piper?.[value]?.downloadMB;
    const detail = [rest.join(', '), Number.isFinite(size) ? `${Math.round(size)} MB download` : ''].filter(Boolean).join(' · ');
    return { value, label: name, detail: detail || undefined, group: language || undefined };
  });
}

/**
 * The voices an engine offers now, as [{ value, label, detail?, group? }], the saved voice included
 * even when the list doesn't have it.
 */
export function voiceChoices(engine, settings, { models = {}, live = {} } = {}) {
  const saved = savedVoice(settings, engine);
  let choices;
  switch (engine) {
    case 'openai':
      choices = openaiVoicesFor(settings.openai?.model).map((value) => ({
        value, label: value, detail: value === 'marin' || value === 'cedar' ? 'Recommended by OpenAI' : undefined,
      }));
      break;
    case 'gemini':
      choices = GEMINI_VOICES.map((value) => ({ value, label: value }));
      break;
    case 'elevenlabs':
      choices = live.elevenlabs?.length ? live.elevenlabs
        : [{ value: saved, label: saved === DEFAULT_SETTINGS.elevenlabs.voiceId ? `${ELEVENLABS_DEFAULT_NAME} (default)` : 'Your chosen voice', detail: 'Add your ElevenLabs key to list all its voices' }];
      break;
    case 'openrouter': {
      const voices = live.openrouter?.[settings.openrouter?.model]?.voices;
      choices = (voices?.length ? voices : [saved]).map((value) => ({ value, label: value }));
      break;
    }
    case 'kokoro':
      choices = kokoroChoices();
      break;
    case 'supertonic': {
      const language = SUPERTONIC_LANGUAGES[settings.supertonic?.language] ?? '';
      choices = Object.entries(SUPERTONIC_VOICES).map(([value, label]) => ({ value, label, detail: language || undefined }));
      break;
    }
    case 'piper':
      choices = piperChoices(models);
      break;
    case 'kitten':
      if (isKitten2(settings.kitten?.model)) {
        // The voices of the language chosen: each language has its own.
        const language = kittenLanguage(settings);
        choices = kitten2Voices(settings.kitten.model, language).map(({ key, name, description }) => ({
          value: key, label: name, detail: [languageName(language), kitten2VoiceDescription(description)].filter(Boolean).join(' · '),
        }));
        break;
      }
      choices = Object.entries(KITTEN_VOICES).map(([value, label]) => {
        const [, name, gender] = label.match(/^(.*) \(([FM])\)$/) || [null, label];
        return { value, label: name, detail: gender ? `US English · ${GENDERS[gender]}` : undefined };
      });
      break;
    case 'localServer': {
      const typed = parseVoiceList(settings.localServer?.voices);
      choices = serverVoiceChoices(saved, typed, live.localServer || []).map((value) => ({
        value, label: value, detail: typed.includes(value) ? undefined : (live.localServer || []).includes(value) ? 'Listed by your server' : undefined,
      }));
      break;
    }
    case 'system':
      choices = [{ value: '', label: 'Default' }, ...(live.system || []).map((voice) => ({
        value: voice.voiceName, label: voice.voiceName, detail: voice.lang || undefined,
      }))];
      break;
    default:
      choices = [];
  }
  if (saved !== '' && !choices.some((choice) => choice.value === saved)) choices.unshift({ value: saved, label: saved });
  return choices.filter((choice, i) => choices.findIndex((other) => other.value === choice.value) === i);
}

/**
 * The models an engine offers, with each cloud model's cost a minute as its detail, or null when the
 * engine has no model to choose. Models past their shutdown date are left out (the saved choice has
 * moved on already; see settings.js bringUpToDate).
 */
export function modelChoices(engine, settings, { models = {}, live = {}, today = new Date() } = {}) {
  if (engine === 'kitten') {
    return KITTEN_MODEL_CHOICES.map((value) => {
      if (!isKitten2(value)) return { value, label: 'Kitten TTS Nano 0.8', detail: `English · ${Object.keys(KITTEN_VOICES).length} voices` };
      const languages = kitten2Languages(value);
      return { value, label: KITTEN2_MODELS[value].name, detail: `${languages.length} languages${languages.includes('ja') ? ', Japanese included' : ''}` };
    });
  }
  if (!MODEL_PATHS[engine]) return null;
  const saved = savedModel(settings, engine);
  let choices;
  if (engine === 'openrouter') {
    choices = Object.entries(live.openrouter || {}).map(([value, model]) => ({ value, label: model.name }));
  } else {
    choices = Object.entries(models?.[engine] || {})
      .filter(([id]) => !isShutDown(engine, id, today))
      .map(([value, label]) => {
        const [name, ...about] = String(label).split(' · ');
        const cost = costText(models?.cost?.[engine]?.[value], today);
        return { value, label: name, detail: [about.join(' · '), cost].filter(Boolean).join(' · ') || undefined };
      });
  }
  if (saved && !choices.some((choice) => choice.value === saved)) choices.unshift({ value: saved, label: saved });
  return choices;
}

/**
 * The languages the engine's voices can read, as [{ value, label }] in alphabetical order, or null
 * where there's none to choose (Kitten TTS Nano 0.8 reads English only). Kitten TTS 2 offers the
 * languages Narro can pronounce for that model: Japanese for the Mini only.
 */
export function languageChoices(engine, settings) {
  if (engine === 'supertonic') return Object.entries(SUPERTONIC_LANGUAGES).map(([value, label]) => ({ value, label }));
  if (engine !== 'kitten' || !isKitten2(settings?.kitten?.model)) return null;
  return kitten2Languages(settings.kitten.model)
    .map((value) => ({ value, label: languageName(value) || value }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en'));
}

/**
 * Kitten TTS 2's weights for the model and language chosen, each with its download, or null for
 * every other voice. The 4-bit weights are the same model stored with less precision.
 */
export function weightChoices(engine, settings) {
  if (engine !== 'kitten' || !isKitten2(settings?.kitten?.model)) return null;
  const { model } = settings.kitten;
  const language = kittenLanguage(settings);
  return Object.keys(WEIGHT_LABELS)
    .filter((value) => Object.hasOwn(KITTEN2_MODELS[model].languages[language].models, value))
    .map((value) => ({ value, label: WEIGHT_LABELS[value], detail: `${megabytes(kitten2DownloadBytes(model, language, value))} download` }));
}

/** Sets the engine's voice. */
export function chooseVoice(settings, engine, value) {
  setPath(settings, VOICE_PATHS[engine], String(value ?? ''));
}

/**
 * Sets the engine's model. OpenAI's models don't share one set of voices, nor do OpenRouter's: the
 * voice stays if the new model has it, and otherwise becomes the model's default (or first) voice.
 */
export function chooseModel(settings, engine, model, { live = {} } = {}) {
  // Kitten: each model keeps its own voice and language, so going back to one restores them.
  if (engine === 'kitten') {
    settings.kitten = chooseKittenModel(settings.kitten, String(model), KITTEN_VOICES);
    return;
  }
  if (!MODEL_PATHS[engine]) return;
  setPath(settings, MODEL_PATHS[engine], String(model));
  if (engine === 'openai' && !openaiVoicesFor(model).includes(settings.openai.voice)) settings.openai.voice = DEFAULT_SETTINGS.openai.voice;
  if (engine === 'openrouter') {
    const voices = live.openrouter?.[model]?.voices;
    if (voices?.length && !voices.includes(settings.openrouter.voice)) settings.openrouter.voice = voices[0];
  }
}

/**
 * Sets the language of the engine's voices: Supertonic's, or Kitten TTS 2's (whose voices are the
 * language's own, so the voice becomes that language's first unless it has the one chosen).
 */
export function chooseLanguage(settings, engine, language) {
  if (engine === 'supertonic' && Object.hasOwn(SUPERTONIC_LANGUAGES, language)) settings.supertonic.language = language;
  if (engine === 'kitten') settings.kitten = chooseKittenLanguage(settings.kitten, String(language));
}

/** Sets Kitten TTS 2's weights, where the model and language have them. */
export function chooseWeights(settings, engine, weights) {
  if (engine === 'kitten') settings.kitten = chooseKittenWeights(settings.kitten, String(weights));
}

/**
 * A choice made in the voice chooser or on the settings page, for `engine` (the one in use unless
 * given): { voice?, model?, language?, weights? }. The model first, since the others depend on it.
 */
export function applyChoice(settings, { voice, model, language, weights } = {}, sources = {}, engine = settings.engine) {
  if (model !== undefined) chooseModel(settings, engine, model, sources);
  if (language !== undefined) chooseLanguage(settings, engine, language);
  if (weights !== undefined) chooseWeights(settings, engine, weights);
  if (voice !== undefined) chooseVoice(settings, engine, voice);
}

const COST_WORDS = { free: 'free', paid: 'paid', unknown: 'cost unknown' };

/**
 * The voice in use, in words, for the popup's voice button:
 * { engine, engineName, name, detail, cost, icon }, e.g. Heart / "Kokoro · US English · free, offline".
 */
export function describeVoice(settings, sources = {}) {
  const engine = settings.engine;
  const value = savedVoice(settings, engine);
  const choice = voiceChoices(engine, settings, sources).find((c) => c.value === value);
  const cost = engineCost(engine);
  const parts = [];
  let engineName = ENGINE_NAMES[engine] ?? engine;
  if (engine === 'localServer') {
    const profile = activeProfile(settings);
    engineName = profile ? profileLabel(profile) : ENGINE_NAMES.localServer;
    parts.push(engineName);
  } else if (engine === 'kitten') {
    // The model, since they differ in languages and size: "Kitten TTS 2 Mini".
    engineName = modelChoices('kitten', settings).find((choice) => choice.value === kittenModel(settings)).label;
    parts.push(engineName);
  } else {
    parts.push(engineName);
  }
  if (CLOUD_ENGINES.has(engine)) {
    const model = savedModel(settings, engine);
    const label = engine === 'openrouter' ? sources.live?.openrouter?.[model]?.name ?? model : modelName(sources.models?.[engine]?.[model], model);
    if (label) parts.push(label);
  } else if (choice?.detail && engine !== 'localServer' && engine !== 'piper') {
    parts.push(choice.detail);
  } else if (engine === 'piper' && choice?.group) {
    parts.push(choice.group);
  }
  const costWords = IN_BROWSER_ENGINES.has(engine) ? 'free, offline' : COST_WORDS[cost];
  parts.push(costWords);
  return {
    engine,
    engineName,
    name: choice?.label ?? (value || 'Default'),
    detail: parts.join(' · '),
    cost,
    icon: engineIcon(engine),
  };
}

// --- Lists that come from a provider or the browser ---

/** ElevenLabs' voices for this API key, as choices. */
export async function loadElevenLabsVoices(apiKey, { fetch: get = fetch, signal } = {}) {
  const res = await get('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': apiKey }, redirect: 'error', signal });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
  const { voices = [] } = await res.json();
  return voices.filter((voice) => voice?.voice_id).map((voice) => ({
    value: String(voice.voice_id),
    label: String(voice.name ?? voice.voice_id),
    detail: [voice.labels?.accent, voice.labels?.gender].filter((x) => typeof x === 'string' && x).join(' · ') || undefined,
    // For the voice picker: what the labels say, and ElevenLabs' own sample (a free preview).
    labels: voice.labels && typeof voice.labels === 'object' ? voice.labels : {},
    ...(typeof voice.preview_url === 'string' ? { sampleUrl: voice.preview_url } : {}),
  }));
}

let openRouterModels = null; // id → { name, voices }, once loaded (public; no key needed)

/** OpenRouter's speech models that have named voices: { id: { name, voices } }. */
export async function loadOpenRouterModels({ fetch: get = fetch } = {}) {
  if (openRouterModels) return openRouterModels;
  const res = await get('https://openrouter.ai/api/v1/models?output_modalities=speech');
  if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
  const { data = [] } = await res.json();
  // Models without named voices only work by cloning a reference recording, which doesn't fit here.
  openRouterModels = Object.fromEntries(data
    .filter((model) => Array.isArray(model.supported_voices) && model.supported_voices.length)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((model) => [model.id, { name: String(model.name ?? model.id), voices: model.supported_voices.map(String) }]));
  return openRouterModels;
}

/** The browser's own voices (chrome.tts). */
export const loadSystemVoices = async () => (await chrome.tts.getVoices()) || [];

export const LOCAL_LOOKUP_TIMEOUT = 5000;

/**
 * Asks a local server for its voices and models: { voices, models }. A server that doesn't list them,
 * or can't be reached, gives empty lists. The key goes only to a server that has one, since the
 * header makes Chrome check with the server first.
 */
export async function loadLocalServerLists(server, { signal, fetch: get = fetch, timeout = LOCAL_LOOKUP_TIMEOUT } = {}) {
  const base = String(server?.baseUrl ?? '').replace(/\/+$/, '');
  if (!base) return { voices: [], models: [] };
  const headers = server.apiKey ? { Authorization: `Bearer ${server.apiKey}` } : {};
  const signals = [AbortSignal.timeout(timeout), signal].filter(Boolean);
  const combined = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
  const read = async (path, pick) => {
    try {
      const res = await get(`${base}${path}`, { headers, signal: combined });
      return res.ok ? pick(await res.json()) : [];
    } catch {
      return [];
    }
  };
  const [voices, models] = await Promise.all([read('/audio/voices', voiceNamesFrom), read('/models', modelIdsFrom)]);
  return { voices, models };
}
