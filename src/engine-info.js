// What each voice engine costs, whether it works offline and what it downloads: the facts on the
// settings page's engine cards and in the popup's voice line. Pure: everything is worked out from
// models.json and the settings when it's shown, so no price, date or size is copied into a page.
//
// A local server's cost is unknown: one you set up may be free on your own computer or a paid
// service, and Narro can't tell which. It's never called free.

import { priceEntryInForce, money, shortDate, rate, characterRateText } from './cost.js';
import { isShutDown, SUPERTONIC_LANGUAGES } from './settings.js';
import { KITTEN2_MODELS, isKitten2, kitten2DownloadBytes, kitten2Languages } from './kitten2.js';
import { languageName } from './voice-catalog.js';

/** The engines, in the order the cards show them. */
export const ENGINE_ORDER = ['openai', 'gemini', 'elevenlabs', 'openrouter', 'kokoro', 'piper', 'supertonic', 'kitten', 'localServer', 'system'];

export const CLOUD_ENGINES = new Set(['openai', 'elevenlabs', 'gemini', 'openrouter']);
/** The voices that run in the browser and keep a model in memory (see model-idle.js). */
export const IN_BROWSER_ENGINES = new Set(['kokoro', 'supertonic', 'piper', 'kitten']);

export const ENGINE_NAMES = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  elevenlabs: 'ElevenLabs',
  openrouter: 'OpenRouter',
  kokoro: 'Kokoro',
  piper: 'Piper',
  supertonic: 'Supertonic',
  kitten: 'Kitten TTS',
  localServer: 'Your server',
  system: 'System voices',
};

/** The icon (ui.js) for an engine's kind. */
export const engineIcon = (engine) => (CLOUD_ENGINES.has(engine) ? 'cloud' : IN_BROWSER_ENGINES.has(engine) ? 'chip' : engine === 'localServer' ? 'server' : 'voice');

/** 'free', 'paid' or 'unknown' (a local server). */
export function engineCost(engine) {
  if (CLOUD_ENGINES.has(engine)) return 'paid';
  return engine === 'localServer' ? 'unknown' : 'free';
}

/** Auto runs Kokoro and Supertonic on WebGPU when the browser offers an adapter (local-worker.js). */
export function deviceFor(settings, engine, webGpu) {
  const device = settings?.[engine]?.device;
  if (device === 'webgpu' || device === 'wasm') return device;
  return webGpu ? 'webgpu' : 'wasm';
}

const mb = (size) => `${Math.round(size)} MB`;
/** A model's short name from its models.json label: "gpt-realtime-2.1-mini · newest, fast" → "gpt-realtime-2.1-mini". */
export const modelName = (label, id) => String(label ?? id ?? '').split(' · ')[0] || String(id ?? '');
const perMinuteText = (usd, estimated) => `${estimated ? 'About ' : ''}${money(usd)} a minute`;

// The models of a cloud engine still offered today, with the price in force then: a figure a minute,
// and for a provider that bills the text (ElevenLabs) the rate per 1,000 characters.
function pricedModels(engine, models, today) {
  const costs = models?.cost?.[engine] || {};
  return Object.keys(models?.[engine] || {})
    .filter((id) => !isShutDown(engine, id, today))
    .map((id) => {
      const { price, next } = priceEntryInForce(costs[id], today);
      return { id, entry: costs[id], perMinute: rate(price?.perMinute), per1k: rate(price?.per1kCharacters), next };
    })
    .filter((model) => model.perMinute || model.per1k);
}

// The price of the engine's chosen model, what it bills by, the range of the others, and a price
// change to come. A figure a minute is never made up from a rate that doesn't give one.
function cloudPrice(engine, models, settings, today) {
  if (engine === 'openrouter') return { price: 'Priced per model', notes: ['OpenRouter sets the price of each model.'] };
  const chosen = settings?.[engine]?.model;
  const all = pricedModels(engine, models, today);
  const mine = all.find((model) => model.id === chosen);
  const name = modelName(models?.[engine]?.[chosen], chosen);
  if (!mine) return { price: 'Paid', notes: [`No price listed for ${name}.`] };
  const notes = [];
  if (mine.per1k) notes.push(`${characterRateText(mine.per1k, mine.perMinute)}.`);
  let about = `With ${name}.`;
  const others = all.filter((model) => model !== mine && model.perMinute).map((model) => model.perMinute);
  if (others.length) {
    const low = Math.min(...others);
    const high = Math.max(...others);
    about += low === high ? ` Other models: ${money(low)} a minute.` : ` Other models: ${money(low)} to ${money(high)} a minute.`;
  }
  notes.push(about);
  const nextMinute = rate(mine.next?.perMinute);
  const nextChars = rate(mine.next?.per1kCharacters);
  if (nextMinute) notes.push(`${money(nextMinute)} a minute from ${shortDate(mine.next.from)}.`);
  else if (nextChars) notes.push(`${money(nextChars)} per 1,000 characters from ${shortDate(mine.next.from)}.`);
  const price = mine.perMinute
    ? perMinuteText(mine.perMinute, mine.entry?.estimated || !!mine.per1k)
    : `${money(mine.per1k)} per 1,000 characters`;
  return { price, notes };
}

function download(engine, models, settings, webGpu) {
  const local = models?.local || {};
  switch (engine) {
    case 'kokoro':
    case 'supertonic': {
      const spec = local[engine];
      const device = deviceFor(settings, engine, webGpu);
      const size = spec?.[device];
      if (!size) return { text: 'Downloads its model once', notes: [] };
      const other = spec[device === 'webgpu' ? 'wasm' : 'webgpu'];
      const notes = [];
      if (other && Math.round(other.downloadMB) !== Math.round(size.downloadMB)) {
        notes.push(`${mb(other.downloadMB)} ${device === 'webgpu' ? 'on the CPU' : 'with WebGPU'}.`);
      }
      if (settings?.[engine]?.device === 'auto') notes.push(`Auto uses ${device === 'webgpu' ? 'WebGPU' : 'the CPU'} on this computer.`);
      return { text: `${mb(size.downloadMB)} once`, notes };
    }
    case 'piper': {
      const sizes = Object.values(local.piper || {}).map((voice) => voice?.downloadMB).filter(Number.isFinite);
      if (!sizes.length) return { text: 'Each voice downloads once', notes: [] };
      const low = Math.round(Math.min(...sizes));
      const high = Math.round(Math.max(...sizes));
      const mine = local.piper?.[settings?.piper?.voice]?.downloadMB;
      return {
        text: low === high ? `${low} MB per voice` : `${low}–${high} MB per voice`,
        notes: Number.isFinite(mine) ? [`Your voice: ${mb(mine)}.`] : [],
      };
    }
    case 'kitten': {
      const kitten = settings?.kitten;
      if (isKitten2(kitten?.model)) {
        // Kitten TTS 2: one model file a language, at the weights chosen (kitten2-catalog.js).
        const language = kitten2Languages(kitten.model).includes(kitten.language) ? kitten.language : 'en';
        const weights = kitten.weights === 'int4' ? 'int4' : 'int8';
        const notes = [`${KITTEN2_MODELS[kitten.model].name} in ${languageName(language)}, ${weights === 'int4' ? '4-bit' : '8-bit'} weights. Each language downloads once.`];
        if (language === 'ja') notes.push('Japanese also reads a dictionary that comes with Narro, so nothing more downloads.');
        return { text: `${mb(kitten2DownloadBytes(kitten.model, language, weights) / 1e6)} once`, notes };
      }
      return local.kitten?.downloadMB
        ? { text: `${mb(local.kitten.downloadMB)} once`, notes: ['Kitten TTS Nano 0.8: all its voices in one download.'] }
        : { text: 'Downloads its model once', notes: [] };
    }
    case 'localServer':
      return { text: 'Nothing in Chrome', notes: ['Your server keeps its own models.'] };
    default:
      return { text: 'Nothing to download', notes: [] };
  }
}

// The languages Kitten TTS reads in all, across its models (Kitten TTS 2 Mini has the most).
const KITTEN_LANGUAGES = new Set(Object.keys(KITTEN2_MODELS).flatMap(kitten2Languages)).size;

const OFFLINE = {
  cloud: 'Needs the internet',
  inBrowser: 'Works offline after the download',
  localServer: 'Works offline only if the server is on your network',
  system: 'Mostly; some system voices use the internet',
};

/**
 * Everything an engine card shows, as text:
 * { id, name, kind, icon, cost: 'free' | 'paid' | 'unknown', price, priceNotes, offline,
 *   download, downloadNotes, tags: ('free' | 'offline' | 'cloud')[], needsKey: boolean | 'maybe' }
 * `webGpu`: whether this browser offers WebGPU, which decides Auto's download for Kokoro and Supertonic.
 */
export function engineFacts(engine, { models = {}, settings = {}, webGpu = false, today = new Date() } = {}) {
  const cost = engineCost(engine);
  const cloud = CLOUD_ENGINES.has(engine);
  const inBrowser = IN_BROWSER_ENGINES.has(engine);
  const piperVoices = Object.keys(models?.piper || {}).length;
  const kind = {
    openai: 'Cloud · needs an API key',
    gemini: 'Cloud · needs an API key',
    elevenlabs: 'Cloud · needs an API key',
    openrouter: 'Cloud · one key, many providers',
    kokoro: 'In your browser · English',
    piper: `In your browser${piperVoices ? ` · ${piperVoices} voices` : ''}`,
    supertonic: `In your browser · ${Object.keys(SUPERTONIC_LANGUAGES).length} languages`,
    kitten: `In your browser · ${KITTEN_LANGUAGES} languages`,
    localServer: 'On your computer or network',
    system: 'Built into your computer',
  }[engine];
  let price;
  let priceNotes = [];
  if (cloud) ({ price, notes: priceNotes } = cloudPrice(engine, models, settings, today));
  else if (cost === 'unknown') {
    price = 'Cost unknown';
    priceNotes = ["Free on your own computer, or a paid service: Narro can't tell which."];
  } else price = 'Free';
  const { text: downloadText, notes: downloadNotes } = download(engine, models, settings, webGpu);
  const tags = [];
  if (cost === 'free') tags.push('free');
  if (!cloud) tags.push('offline');
  if (cloud) tags.push('cloud');
  return {
    id: engine,
    name: ENGINE_NAMES[engine] ?? engine,
    kind,
    icon: engineIcon(engine),
    cost,
    price,
    priceNotes,
    offline: cloud ? OFFLINE.cloud : inBrowser ? OFFLINE.inBrowser : engine === 'localServer' ? OFFLINE.localServer : OFFLINE.system,
    download: downloadText,
    downloadNotes,
    tags,
    needsKey: cloud ? true : engine === 'localServer' ? 'maybe' : false,
  };
}

/** The filters over the cards: [id, label, test]. */
export const ENGINE_FILTERS = [
  ['all', 'All', () => true],
  ['free', 'Free', (facts) => facts.tags.includes('free')],
  ['offline', 'Works offline', (facts) => facts.tags.includes('offline')],
  ['cloud', 'Cloud', (facts) => facts.tags.includes('cloud')],
];
