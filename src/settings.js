// Shared settings schema, in chrome.storage.local (never synced). API keys aren't settings: they're
// kept by secrets.js, out of reach of the content script, which reads these settings too.
import { secrets, withoutSecrets, serverKeysToForget } from './secrets.js';
import { settingsPatch, applySettingsPatch, rebaseSettings } from './settings-patch.js';
import { DEFAULT_MODEL_IDLE_MINUTES, modelIdleMinutes } from './model-idle.js';
import { syncProfiles } from './local-profiles.js';

export const DEFAULT_SETTINGS = {
  // Kokoro by default: it runs in the browser, so a new install reads aloud with no API key.
  engine: 'kokoro', // openai | elevenlabs | gemini | kokoro | localServer | system
  rate: 1.0,
  skipIncompleteLast: true,
  autoScroll: true,
  autoTurnPages: true, // Kindle: turn the page and keep reading at the end of a page
  earlyPageTurn: true, // Kindle: turn near the end of the second-to-last sentence, to hide OCR time
  // In-browser voices: unload the model after this many minutes with nothing to read, to free its
  // memory (0: keep it loaded). The next sentence loads it again. See model-idle.js.
  modelIdleMinutes: DEFAULT_MODEL_IDLE_MINUTES,
  openai: {
    model: 'gpt-realtime-2.1-mini', // the gpt-realtime models speak through a live session; see engines.js
    voice: 'marin', // one of OPENAI_REALTIME_VOICES
    instructions: 'Read in a natural, engaging audiobook narration style.',
  },
  elevenlabs: {
    model: 'eleven_flash_v2_5',
    voiceId: 'JBFqnCBsd6RMkjVDRZzb',
  },
  gemini: {
    model: 'gemini-3.8-flash-tts',
    voice: 'Leda',
  },
  openrouter: {
    // Many providers' speech models with one key; the popup lists them live from OpenRouter.
    model: 'google/gemini-3.8-flash-tts',
    voice: 'Leda', // the same Gemini voice as the Gemini engine's default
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
    // 'nano-0.8' (Kitten TTS Nano 0.8, US English, KITTEN_VOICES), or a Kitten TTS 2 model:
    // 'kitten-2-nano' or 'kitten-2-mini' (kitten2-catalog.js). Switch with chooseKittenModel
    // (kitten2.js), which remembers each model's voice and language so a switch back restores them.
    model: 'nano-0.8',
    voice: 'Jasper', // see KITTEN_VOICES; for Kitten 2 a voice key of `language` (kitten2Voices)
    language: 'en', // Kitten 2 only; the languages Narro can phonemize are kitten2Languages(model)
    weights: 'int8', // Kitten 2 only: 'int8' or 'int4' (smaller download)
  },
  localServer: {
    // Any OpenAI-compatible /audio/speech server: Kokoro-FastAPI, Orpheus-FastAPI, LocalAI, etc.
    baseUrl: 'http://localhost:8880/v1',
    model: 'kokoro',
    voice: 'af_heart',
    voices: '', // names for the Voice list, separated by commas, for servers that don't list their own
  },
  // Saved servers, each like localServer plus an id and a name; localServer is the one in use (see
  // local-profiles.js). The settings page makes the first from localServer.
  localServerProfiles: [],
  activeLocalProfile: '',
  system: {
    voiceName: '',
  },
  // Voice previews (previews.js): whether one plays by itself on switching to a free voice, and to
  // a paid or unknown-cost one. A preview asked for with the Preview button always plays.
  previews: {
    autoFree: true,
    autoPaid: false,
    autoUnknown: false,
  },
  // Backup voices (fallback.js): up to three, in order, each a voice target (voice-targets.js): a
  // snapshot of an engine's speech settings, or a saved server, never a key.
  fallbacks: [],
  // What happens around a backup (fallback.js fallbackPrefs): when the main voice is tried again
  // ('paragraph', 'page' or 'manual'), whether the player says a backup reads, and whether a backup
  // that may cost money waits for the reader's agreement (on unless the reader turns it off).
  fallbackPrefs: {
    goBack: 'page',
    notify: true,
    askPaid: true,
  },
  // A monthly limit on what the cloud voices cost, estimated (see spending.js). 0 means no limit.
  // whenReached: 'warn' keeps reading and says so; 'stop' makes no new speech with a paid voice.
  // Kept on this computer only: usage is counted per computer, so it is never synced.
  budget: {
    monthlyLimit: 0,
    warnAt: 0.8,
    whenReached: 'warn',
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
};

/**
 * The host access an engine needs, as match patterns, or null when it needs none. A local server
 * needs access to the host in its address, on any port (a match pattern can't name a port); an
 * address that isn't http:// or https:// gets null, and fails when it's used.
 */
export function originsFor(settings, engine = settings?.engine) {
  if (engine !== 'localServer') return ENGINE_ORIGINS[engine] || null;
  let url;
  try {
    url = new URL(settings?.localServer?.baseUrl || '');
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return [`${url.protocol}//${url.hostname}/*`];
}

/**
 * The settings that change how an engine sounds, so the clip cache and a reading in progress follow
 * them, and nothing else does. API keys never count (synthesis gets the engine's key added, see
 * secrets.js withEngineKey). For the local server only its address, model
 * and voice count: editing its list of voice names changes no speech.
 */
export function speechFields(settings, engine = settings?.engine) {
  const s = settings?.[engine];
  if (!s || typeof s !== 'object') return {};
  if (engine === 'localServer') return { baseUrl: s.baseUrl, model: s.model, voice: s.voice };
  if (engine === 'kitten') {
    return KITTEN2_MODEL_IDS.includes(s.model) ? { model: s.model, language: s.language, weights: s.weights, voice: s.voice } : { voice: s.voice };
  }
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
  kitten: { label: 'Kitten TTS (in-browser)', kind: 'local' },
  localServer: { label: 'Local server (OpenAI-compatible)', kind: 'local' },
  system: { label: 'System voices', kind: 'local' },
};

// The speech endpoint (gpt-4o-mini-tts).
export const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
// The gpt-realtime models have their own set, without fable, nova or onyx. OpenAI recommends
// marin and cedar for quality.
export const OPENAI_REALTIME_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
export const isRealtimeModel = (model) => /^gpt-realtime/.test(model);
export const openaiVoicesFor = (model) => (isRealtimeModel(model) ? OPENAI_REALTIME_VOICES : OPENAI_VOICES);

export const GEMINI_VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat'];

export const SUPERTONIC_VOICES = {
  F1: 'Female 1', F2: 'Female 2', F3: 'Female 3', F4: 'Female 4', F5: 'Female 5',
  M1: 'Male 1', M2: 'Male 2', M3: 'Male 3', M4: 'Male 4', M5: 'Male 5',
};

export const SUPERTONIC_LANGUAGES = { en: 'English', es: 'Spanish', fr: 'French', pt: 'Portuguese', ko: 'Korean' };

// The Kitten TTS 2 models (their files and voices are in kitten2-catalog.js, which only the pages
// that need it load: saved choices are checked there, with kittenUpToDate, when they're used).
export const KITTEN2_MODEL_IDS = ['kitten-2-nano', 'kitten-2-mini'];
/** Each Kitten model's name, for where the catalog isn't loaded (the service worker, the player). */
export const KITTEN_MODEL_NAMES = { 'nano-0.8': 'Kitten TTS Nano 0.8', 'kitten-2-nano': 'Kitten TTS 2 Nano', 'kitten-2-mini': 'Kitten TTS 2 Mini' };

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
  openai: {
    'tts-1': 'gpt-realtime-2.1-mini',
    'tts-1-hd': 'gpt-realtime-2.1-mini',
    // Still offered by OpenAI, but no longer by Narro: slower and dearer than the Realtime models for reading.
    'gpt-live-1.1': 'gpt-realtime-2.1-mini',
    'gpt-live-1': 'gpt-realtime-2.1-mini',
  },
  gemini: { 'gemini-2.5-flash-preview-tts': 'gemini-3.8-flash-tts', 'gemini-2.5-pro-preview-tts': 'gemini-3.8-flash-tts' },
  // Deprecated by ElevenLabs, "functionally equivalent" to Flash v2.5 with higher latency; it names
  // Flash v2.5 as the replacement (elevenlabs.io/docs/overview/models, "Deprecated models").
  elevenlabs: { 'eleven_turbo_v2_5': 'eleven_flash_v2_5' },
};
// When a model still listed stops working, on the provider's date. From that day the picker leaves
// it out and a saved choice moves on to the engine's default model.
export const SHUTS_DOWN = { openai: { 'gpt-4o-mini-tts': '2027-01-06' } };

/**
 * The saved settings over the defaults, brought up to date. Never includes API keys, even ones an
 * older version left in the stored settings, so it's safe in the content script.
 */
export async function getSettings() {
  const stored = await chrome.storage.local.get('settings');
  return normalize(stored.settings);
}

// Opening settings can create the first saved server. The reader or popup can change the
// engine meanwhile, so migrate the current settings under the same lock as their edits.
export async function getSettingsForOptions() {
  let result = await getSettings();
  if (syncProfiles(result)) {
    await updateSettings((current) => {
      syncProfiles(current);
      result = current;
    });
  }
  return result;
}

const normalize = (stored) => bringUpToDate(mergeDeep(structuredClone(DEFAULT_SETTINGS), withoutSecrets(stored || {})));

/** Apply the picker’s retirement schedule to a stored model and its voice. */
export function updateSpeechModel(engine, saved, today = new Date()) {
  if (typeof engine !== 'string' || !Object.hasOwn(RETIRED_MODELS, engine) || !saved || typeof saved !== 'object') return;
  if (Object.hasOwn(RETIRED_MODELS[engine], saved.model)) saved.model = RETIRED_MODELS[engine][saved.model];
  if (isShutDown(engine, saved.model, today)) saved.model = DEFAULT_SETTINGS[engine].model;
  if (engine === 'openai' && !openaiVoicesFor(saved.model).includes(saved.voice)) saved.voice = DEFAULT_SETTINGS.openai.voice;
}

// Points saved choices at models still offered: a retired model gets its replacement, and a voice
// its model doesn't have gets the default one. The result is saved the next time the settings are.
export function bringUpToDate(settings, today = new Date()) {
  for (const engine of Object.keys(RETIRED_MODELS)) updateSpeechModel(engine, settings[engine], today);
  if (Array.isArray(settings.fallbacks)) {
    for (const fallback of settings.fallbacks) updateSpeechModel(fallback?.engine, fallback?.options, today);
  }
  // A wait that isn't a number of minutes in range unloads after the default instead.
  settings.modelIdleMinutes = modelIdleMinutes(settings.modelIdleMinutes);
  return settings;
}

/** True from the day a model shuts down. */
export function isShutDown(engine, model, today = new Date()) {
  if (!Object.hasOwn(SHUTS_DOWN[engine] || {}, model)) return false;
  return new Date(`${SHUTS_DOWN[engine][model]}T00:00:00`) <= today;
}

/**
 * Saves settings, without API keys (set those with secrets.set), replacing all of the stored ones.
 * A page that edits a copy of the settings saves with saveSettingsChanges instead, so it never writes
 * back a setting changed elsewhere since it took its copy; a change of a few settings uses
 * updateSettings. Only Narro's own pages and service worker can save; the content script asks the
 * service worker instead.
 */
export async function saveSettings(settings) {
  await secrets.writeSettings(settings);
}

/**
 * Changes the stored settings with `change(settings)`, reading and writing them under the same lock as
 * every other save, so a change made elsewhere at the same moment isn't lost.
 */
export async function updateSettings(change) {
  await secrets.writeSettings((stored) => {
    const settings = normalize(stored);
    change(settings);
    return settings;
  });
}

// Settings as text with object keys in a fixed order, as chrome.storage compares them.
const canonical = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

/**
 * Changes the stored settings and the API keys that go with them as one change (secrets.js
 * writeSettingsAndKeys). `change(settings)` edits the settings in place, at once (it mustn't wait),
 * and may return the keys to change: { forget: [names], copy: [[from, to]], set: { name: key } }.
 * With `bindServerKeys`, every saved server the change moves to another endpoint, adds or removes
 * loses the key kept for it, so a key is never sent to an address it wasn't entered for: for
 * settings that come from elsewhere (a restore, Chrome sync). The settings are written only if they
 * changed. Resolves with { forgotten, stored } (key names) and `written`: whether the settings were.
 */
export async function updateSettingsAndKeys(change, { bindServerKeys = false } = {}) {
  let written = false;
  const report = await secrets.writeSettingsAndKeys((stored) => {
    const before = normalize(stored);
    const settings = normalize(stored);
    const keys = change(settings) ?? {};
    const forget = [...(keys.forget ?? [])];
    if (bindServerKeys) forget.push(...serverKeysToForget(before, settings));
    const same = canonical(settings) === canonical(before);
    written = !same;
    return { settings: same ? undefined : settings, forget, copy: keys.copy ?? [], set: keys.set ?? {} };
  });
  return { ...report, written };
}

/**
 * Saves what a page changed in its copy of the settings, and nothing else: the difference between
 * `base` (the settings as the page last took them from storage) and `edited` (its copy now), applied
 * with updateSettings to the settings as stored at that moment (see settings-patch.js). A setting
 * changed elsewhere meanwhile keeps that change unless this page changed it too. Saved servers are
 * matched by id, so a server deleted elsewhere stays deleted. API keys are never saved here.
 * Resolves with { patch, changed }: nothing is written when the patch is empty, and `changed` is false
 * when the settings stored already were what the patch makes them (Chrome then reports no change).
 * `keys(settings)`, if given, is told the settings as saved and returns keys to change with them, as
 * for updateSettingsAndKeys (a deleted server's key forgotten, an added one's copied).
 */
export async function saveSettingsChanges(base, edited, keys) {
  const patch = settingsPatch(base, edited);
  let changed = false;
  if (!patch.length && !keys) return { patch, changed };
  const report = await updateSettingsAndKeys((settings) => {
    const before = canonical(settings);
    applySettingsPatch(settings, patch);
    changed = canonical(settings) !== before;
    return keys?.(settings);
  });
  return { patch, changed, ...report };
}

/**
 * Stored settings (from chrome.storage.onChanged, say) as getSettings would give them: over the
 * defaults, brought up to date, without keys.
 */
export const settingsFrom = (stored) => normalize(stored);

/**
 * A page's copy of the settings, kept in step with storage. `initial` is the settings as the page
 * took them (getSettings, say). The page edits its own object and:
 * - saves with `save(edited)`, which writes only what it changed since it last took the settings
 *   (`save(edited, keys)` changes keys with them, as saveSettingsChanges does);
 * - passes every change to the stored settings to `take(newValue, edited)` (chrome.storage.onChanged,
 *   its own saves included, in the order they come), which returns the page's copy moved onto it:
 *   its unsaved edits kept, everything else as stored (without keys: the page puts back its own).
 * So a page never writes back a setting it didn't change, however long it has been open.
 */
export function settingsCopy(initial) {
  let base = withoutSecrets(structuredClone(initial));
  return {
    get base() {
      return base;
    },
    async save(edited, keys) {
      const { patch, changed } = await saveSettingsChanges(base, withoutSecrets(edited), keys);
      // Settings already as saved: Chrome tells no page, so the copy takes its own edits as saved.
      if (patch.length && !changed) base = applySettingsPatch(structuredClone(base), patch);
      return patch;
    },
    take(stored, edited) {
      const incoming = normalize(stored);
      const next = rebaseSettings(base, withoutSecrets(edited), incoming);
      base = incoming;
      return next;
    },
  };
}

// Copies saved settings over the defaults. Keys that would reach the built-in object prototypes are
// skipped, and only the defaults' own groups of settings are merged into.
function mergeDeep(base, extra) {
  for (const [k, v] of Object.entries(extra)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(base, k) && base[k] && typeof base[k] === 'object') {
      mergeDeep(base[k], v);
    } else {
      base[k] = v;
    }
  }
  return base;
}
