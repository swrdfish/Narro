// Shared settings schema. API keys live in chrome.storage.local (never synced).

export const DEFAULT_SETTINGS = {
  // Kokoro by default: it runs in the browser, so a new install reads aloud with no API key.
  engine: 'kokoro', // openai | elevenlabs | gemini | kokoro | localServer | system
  rate: 1.0,
  skipIncompleteLast: true,
  autoScroll: true,
  autoTurnPages: true, // Kindle: turn the page and keep reading at the end of a page
  earlyPageTurn: true, // Kindle: turn near the end of the second-to-last sentence, to hide OCR time
  openai: {
    apiKey: '',
    model: 'gpt-realtime-2.1-mini', // the gpt-realtime models speak through a live session; see engines.js
    voice: 'marin', // one of OPENAI_REALTIME_VOICES
    instructions: 'Read in a natural, engaging audiobook narration style.',
  },
  elevenlabs: {
    apiKey: '',
    model: 'eleven_flash_v2_5',
    voiceId: 'JBFqnCBsd6RMkjVDRZzb',
  },
  gemini: {
    apiKey: '',
    model: 'gemini-3.8-flash-tts',
    voice: 'Kore',
  },
  openrouter: {
    // One key for many providers' speech models; the popup lists them live from OpenRouter.
    apiKey: '',
    model: 'google/gemini-3.8-flash-tts',
    voice: 'Kore',
    instructions: '', // honored by some models (e.g. OpenAI, Gemini), ignored by others
  },
  kokoro: {
    voice: 'af_heart',
    device: 'auto', // auto | webgpu | wasm
  },
  supertonic: {
    voice: 'F1', // F1–F5, M1–M5
    language: 'en', // en | es | fr | pt | ko
    device: 'auto',
  },
  piper: {
    voice: 'en_US-lessac-medium', // see models.json "piper"
  },
  kitten: {
    voice: 'Jasper', // see KITTEN_VOICES
  },
  localServer: {
    // Any OpenAI-compatible /audio/speech server: Kokoro-FastAPI, Orpheus-FastAPI, LocalAI, etc.
    baseUrl: 'http://localhost:8880/v1',
    apiKey: '',
    model: 'kokoro',
    voice: 'af_heart',
    voices: '', // names for the Voice list, separated by commas, for servers that don't list their own
  },
  system: {
    voiceName: '',
  },
};

// Network access is optional: Chrome asks only when someone selects an engine that needs it.
// This keeps a fresh install's permission prompt focused on reading the current tab. In-browser
// voices need no prompt: Hugging Face allows the model downloads from any origin.
export const ENGINE_ORIGINS = {
  openai: ['https://api.openai.com/*'],
  elevenlabs: ['https://api.elevenlabs.io/*'],
  gemini: ['https://generativelanguage.googleapis.com/*'],
  openrouter: ['https://openrouter.ai/*'],
  localServer: ['http://localhost/*', 'http://127.0.0.1/*'],
};

/**
 * The settings that change how an engine sounds, so the clip cache and a reading in progress follow
 * them, and nothing else does. API keys never count. For the local server only its address, model
 * and voice count: editing its list of voice names changes no speech.
 */
export function speechFields(settings, engine = settings?.engine) {
  const s = settings?.[engine];
  if (!s || typeof s !== 'object') return {};
  if (engine === 'localServer') return { baseUrl: s.baseUrl, model: s.model, voice: s.voice };
  return { ...s, apiKey: undefined };
}

// The engine chosen in the popup while Chrome asks for its access (in chrome.storage.session).
export const PENDING_ENGINE_KEY = 'pendingEngine';

export const ENGINES = {
  openai: { label: 'OpenAI', kind: 'cloud' },
  elevenlabs: { label: 'ElevenLabs', kind: 'cloud' },
  gemini: { label: 'Google Gemini', kind: 'cloud' },
  openrouter: { label: 'OpenRouter', kind: 'cloud' },
  kokoro: { label: 'Kokoro (in-browser)', kind: 'local' },
  supertonic: { label: 'Supertonic (in-browser)', kind: 'local' },
  piper: { label: 'Piper (in-browser)', kind: 'local' },
  kitten: { label: 'Kitten TTS Nano (in-browser)', kind: 'local' },
  localServer: { label: 'Local server (OpenAI-compatible)', kind: 'local' },
  system: { label: 'System voices', kind: 'local' },
};

// The speech endpoint (gpt-4o-mini-tts).
export const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
// The gpt-realtime models have their own set, without fable, nova or onyx. OpenAI recommends
// marin and cedar for quality.
export const OPENAI_REALTIME_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
// The gpt-live models have the Realtime voices and these, which OpenAI describes by variety of
// language and presentation.
export const OPENAI_LIVE_VOICES = {
  pearl: 'Pearl · Australian English, feminine', quartz: 'Quartz · Australian English, feminine', ripple: 'Ripple · Australian English, masculine',
  halo: 'Halo · British English, feminine', vesper: 'Vesper · British English, masculine',
  willow: 'Willow · Irish English, feminine', stone: 'Stone · Irish English, masculine',
  gleam: 'Gleam · North American English, feminine', meridian: 'Meridian · North American English, masculine',
  beacon: 'Beacon · Filipino English, masculine', delta: 'Delta · Southern U.S. English, feminine', cinder: 'Cinder · Southern U.S. English, masculine',
  bossa: 'Bossa · Brazilian Portuguese, feminine', tempo: 'Tempo · Brazilian Portuguese, masculine',
  calandria: 'Calandria · Argentine Spanish, feminine', compas: 'Compás · Argentine Spanish, masculine', hornero: 'Hornero · Argentine Spanish, masculine',
  luciernaga: 'Luciérnaga · Mexican Spanish, feminine', destello: 'Destello · Mexican Spanish, masculine',
  nuri: 'Nuri · German, feminine', juni: 'Juni · German, feminine', flitz: 'Flitz · German, masculine',
  brise: 'Brise · French, feminine', sillage: 'Sillage · French, masculine',
  nira: 'Nira · Hindi, feminine', harema: 'Harema · Japanese, feminine', shida: 'Shida · Japanese, masculine', noeul: 'Noeul · Korean, feminine',
};

export const isRealtimeModel = (model) => /^gpt-realtime/.test(model);
export const isLiveModel = (model) => /^gpt-live/.test(model);
export const openaiVoicesFor = (model) => (isLiveModel(model) ? [...OPENAI_REALTIME_VOICES, ...Object.keys(OPENAI_LIVE_VOICES)]
  : isRealtimeModel(model) ? OPENAI_REALTIME_VOICES : OPENAI_VOICES);
/** Descriptions of an OpenAI model's voices, where OpenAI publishes any. */
export const openaiVoiceLabels = (model) => (isLiveModel(model) ? OPENAI_LIVE_VOICES : {});

export const GEMINI_VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'];

export const SUPERTONIC_VOICES = {
  F1: 'Female 1', F2: 'Female 2', F3: 'Female 3', F4: 'Female 4', F5: 'Female 5',
  M1: 'Male 1', M2: 'Male 2', M3: 'Male 3', M4: 'Male 4', M5: 'Male 5',
};

export const SUPERTONIC_LANGUAGES = { en: 'English', es: 'Spanish', fr: 'French', pt: 'Portuguese', ko: 'Korean' };

// Kitten TTS Nano 0.8's voices (US English).
export const KITTEN_VOICES = {
  Jasper: 'Jasper (M)', Bella: 'Bella (F)', Luna: 'Luna (F)', Bruno: 'Bruno (M)',
  Rosie: 'Rosie (F)', Hugo: 'Hugo (M)', Kiki: 'Kiki (F)', Leo: 'Leo (M)',
};

export const KOKORO_VOICES = {
  af_heart: 'Heart (US F)', af_bella: 'Bella (US F)', af_nicole: 'Nicole (US F)', af_aoede: 'Aoede (US F)',
  af_kore: 'Kore (US F)', af_sarah: 'Sarah (US F)', af_nova: 'Nova (US F)', af_sky: 'Sky (US F)', af_alloy: 'Alloy (US F)',
  am_fenrir: 'Fenrir (US M)', am_michael: 'Michael (US M)', am_puck: 'Puck (US M)', am_echo: 'Echo (US M)', am_eric: 'Eric (US M)',
  am_liam: 'Liam (US M)', am_onyx: 'Onyx (US M)', am_adam: 'Adam (US M)',
  bf_emma: 'Emma (UK F)', bf_isabella: 'Isabella (UK F)', bf_alice: 'Alice (UK F)', bf_lily: 'Lily (UK F)',
  bm_george: 'George (UK M)', bm_fable: 'Fable (UK M)', bm_lewis: 'Lewis (UK M)', bm_daniel: 'Daniel (UK M)',
};

// Models no longer offered, and what replaces them.
const RETIRED_MODELS = {
  openai: { 'tts-1': 'gpt-realtime-2.1-mini', 'tts-1-hd': 'gpt-realtime-2.1-mini' },
  gemini: { 'gemini-2.5-flash-preview-tts': 'gemini-3.8-flash-tts', 'gemini-2.5-pro-preview-tts': 'gemini-3.8-flash-tts' },
};
// When a model still listed stops working, on the provider's date. From that day the picker leaves
// it out and a saved choice moves on to the engine's default model.
export const SHUTS_DOWN = { openai: { 'gpt-4o-mini-tts': '2027-01-06' } };

export async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return bringUpToDate(mergeDeep(structuredClone(DEFAULT_SETTINGS), stored.settings || {}));
}

// Points saved choices at models still offered: a retired model gets its replacement, and a voice
// its model doesn't have gets the default one. The result is saved the next time the settings are.
export function bringUpToDate(settings, today = new Date()) {
  for (const engine of ['openai', 'gemini']) {
    const saved = settings[engine];
    if (!saved || typeof saved !== 'object') continue;
    if (Object.hasOwn(RETIRED_MODELS[engine], saved.model)) saved.model = RETIRED_MODELS[engine][saved.model];
    if (isShutDown(engine, saved.model, today)) saved.model = DEFAULT_SETTINGS[engine].model;
  }
  const { openai } = settings;
  if (openai && typeof openai === 'object' && !openaiVoicesFor(openai.model).includes(openai.voice)) openai.voice = DEFAULT_SETTINGS.openai.voice;
  return settings;
}

/** True from the day a model shuts down. */
export function isShutDown(engine, model, today = new Date()) {
  if (!Object.hasOwn(SHUTS_DOWN[engine] || {}, model)) return false;
  return new Date(`${SHUTS_DOWN[engine][model]}T00:00:00`) <= today;
}

export async function saveSettings(settings) {
  await chrome.storage.local.set({ settings });
}

function mergeDeep(base, extra) {
  for (const [k, v] of Object.entries(extra)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      mergeDeep(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}
