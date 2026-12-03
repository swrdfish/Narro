import {
  getSettings, saveSettings, originsFor, PENDING_ENGINE_KEY, DEFAULT_SETTINGS, openaiVoicesFor, isRealtimeModel, isShutDown, bringUpToDate, GEMINI_VOICES, KITTEN_VOICES, KOKORO_VOICES, SUPERTONIC_VOICES, SUPERTONIC_LANGUAGES,
} from './settings.js';
import { PAGE_SHORTCUTS, shortcutKeys } from './shortcuts.js';
import { enhanceSelects } from './select.js';
import { costText } from './cost.js';
import { watchForNewDay } from './new-day.js';
import { parseVoiceList, voiceChoices, voiceNamesFrom, modelIdsFrom } from './local-server.js';
import { testSpeech, hideKey } from './engines.js';
import {
  syncProfiles, updateActiveProfile, switchProfile, addProfile, deleteProfile, renameProfile, profileLabel, activeProfile,
} from './local-profiles.js';
import { setUpKeyStorage } from './key-storage.js';
import { keyVaultAdapter } from './key-vault-adapter.js';
import { secrets, secretIdFor, profileSecretId, withoutSecrets, ENGINE_SECRET_IDS } from './secrets.js';
import { modelIdleMinutes, modelIdleOptions } from './model-idle.js';

const $ = (sel) => document.querySelector(sel);
let settings;
let keyStorage = null; // the "Keep API keys" controls (key-storage.js)
// The toolbar popup shows the everyday choices; the full settings page also sets up servers.
const isPopup = location.search.includes('popup');

const ENGINE_SERVICES = {
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  localServer: 'your local server',
};
const CLOUD_ENGINES = new Set(['openai', 'elevenlabs', 'gemini', 'openrouter']);
// The voices that run in the browser and keep a model in memory (see model-idle.js).
const IN_BROWSER_ENGINES = new Set(['kokoro', 'supertonic', 'piper', 'kitten']);

// What Chrome's access prompt is for, in words: a local server is named by its address.
function serviceName(engine) {
  if (engine !== 'localServer') return ENGINE_SERVICES[engine];
  try {
    return new URL(settings.localServer.baseUrl).host;
  } catch {
    return ENGINE_SERVICES.localServer;
  }
}

async function ensureEngineAccess(engine) {
  const origins = originsFor(settings, engine);
  if (!origins) return true; // nothing to ask for; an unusable server address fails when it's used
  if (await chrome.permissions.contains({ origins }).catch(() => false)) return true;
  // Chrome closes the popup while it asks, so this page may not see the answer: save what's been
  // edited, and leave the choice for the background to apply once access is granted.
  persistNow();
  chrome.storage.session.set({ [PENDING_ENGINE_KEY]: engine });
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins });
  } catch (error) {
    setStatus(`Chrome couldn't ask for access to ${serviceName(engine)} (${error.message}).`, true);
    return false;
  } finally {
    chrome.storage.session.remove(PENDING_ENGINE_KEY);
  }
  if (!granted) setStatus(`Narro needs access to ${serviceName(engine)} to use this voice.`, true);
  return granted;
}

const getPath = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

function fillSelect(select, options, current) {
  select.replaceChildren(...Object.entries(options).map(([value, label]) => new Option(label, value)));
  if (current && !(current in options)) select.add(new Option(current, current), 0);
  select.value = current;
}

const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

// Adds a show/hide button inside each API key and passphrase field.
function addRevealButtons() {
  for (const input of document.querySelectorAll('.secret input')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reveal';
    const secret = input.dataset.secretName || 'API key';
    const render = () => {
      const shown = input.type === 'text';
      button.innerHTML = shown ? EYE_OFF : EYE;
      button.setAttribute('aria-label', shown ? `Hide ${secret}` : `Show ${secret}`);
      button.setAttribute('aria-pressed', String(shown));
      button.title = button.getAttribute('aria-label');
    };
    button.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      render();
    });
    // Hidden again on request: a passphrase once cleared, or a key as the keys lock.
    input.addEventListener('conceal', () => {
      input.type = 'password';
      render();
    });
    render();
    input.after(button);
  }
}

// --- API keys: kept by secrets.js, not in the saved settings ---
// The page keeps the keys in its copy of the settings (settings.<engine>.apiKey, and
// settings.localServer.apiKey for the saved server in use) so the fields and lookups can use them;
// saving the settings leaves them out. A key is saved when its field is edited, and only then.
//
// Keys change elsewhere too (another tab, a lock, a reset), so they're read again often. A field
// being edited here is never overwritten, a read overtaken by a later one is dropped, and each key is
// matched to the field by the key's name at the time it was read: a server's key never lands in the
// field (or the lookups) of another server.

const KEY_PATHS = [...ENGINE_SECRET_IDS.map((engine) => `${engine}.apiKey`), 'localServer.apiKey'];
const keyIdFor = (path) => (path === 'localServer.apiKey' ? secretIdFor(settings, 'localServer') : path.split('.')[0]);
let keyStatus = null; // what the key vault last reported (key-storage.js), or null
let keysBlocked = ''; // 'locked', or why the keys can't be read, or '' when they were read
let keyReads = 0; // the latest read of the keys
const keyEdits = new Map(); // secret id -> { value, timer }: typed here, not yet sent
const keyWrites = new Map(); // secret id -> the save on its way

// Whether the key under `id` is being edited here, so a read mustn't replace what the field shows.
const editing = (id) => keyEdits.has(id) || keyWrites.has(id);

async function loadKeys() {
  const read = ++keyReads;
  const fields = KEY_PATHS.map((path) => [path, keyIdFor(path)]).filter(([, id]) => id);
  let values = null;
  let blocked = '';
  try {
    values = await secrets.getMany(fields.map(([, id]) => id));
  } catch (error) {
    blocked = error.code === 'locked' ? 'locked' : error.message;
  }
  if (read !== keyReads) return; // a later read replaces this one
  keysBlocked = blocked;
  for (const [path, id] of fields) {
    // The server in use changed meanwhile (its key comes with the next read), or the field is
    // being edited.
    if (keyIdFor(path) !== id || editing(id)) continue;
    setPath(settings, path, values?.[id] ?? '');
  }
  refreshKeyInputs();
  showKeyState();
  if (blocked && blocked !== 'locked') setStatus(blocked, true);
}

// The key fields, from the page's settings, except one being edited.
function refreshKeyInputs() {
  for (const input of keyInputs()) {
    if (editing(keyIdFor(input.dataset.key))) continue;
    const value = getPath(settings, input.dataset.key) ?? '';
    if (input.value !== value) input.value = value;
  }
}

// The one place the key fields are enabled or not: off while the keys are locked or unreadable.
function showKeyState() {
  const locked = !!keyStatus?.locked || keysBlocked === 'locked';
  const problem = keysBlocked === 'locked' ? '' : keysBlocked;
  for (const input of keyInputs()) {
    input.dataset.placeholder ??= input.placeholder;
    const reveal = input.nextElementSibling?.classList.contains('reveal') ? input.nextElementSibling : null;
    if (locked) input.dispatchEvent(new Event('conceal')); // hide a key that was shown
    input.disabled = locked || !!problem;
    if (reveal) reveal.disabled = input.disabled;
    input.placeholder = locked ? 'Locked. Unlock your keys below.' : input.dataset.placeholder;
    input.title = problem;
  }
}

// Saves a key field's value, a moment after typing stops (or `now`). The key's name is taken when
// the field is edited: a local server key typed just before switching servers stays with the server
// it was typed for.
function saveKey(path, value, { now = false } = {}) {
  const id = keyIdFor(path);
  if (!id) return Promise.resolve();
  clearTimeout(keyEdits.get(id)?.timer);
  keyEdits.set(id, { value, timer: now ? null : setTimeout(() => sendKey(id), 300) });
  return now ? sendKey(id) : Promise.resolve();
}

function sendKey(id) {
  const edit = keyEdits.get(id);
  if (!edit) return keyWrites.get(id) ?? Promise.resolve();
  clearTimeout(edit.timer);
  keyEdits.delete(id);
  const write = secrets.set(id, edit.value)
    .catch((error) => setStatus(`Couldn't save the API key: ${error.message}`, true))
    .finally(() => {
      if (keyWrites.get(id) !== write) return;
      keyWrites.delete(id);
      loadKeys(); // the field shows what was kept, now that it's no longer being edited
    });
  keyWrites.set(id, write);
  return write;
}

/** Sends every key typed here and waits for them: before the keys lock or move elsewhere. */
async function saveKeysNow() {
  await Promise.all([...keyEdits.keys()].map(sendKey));
  await Promise.all(keyWrites.values());
}

/** Drops keys typed here and not yet sent: a reset deletes every key, these included. */
async function dropKeyEdits() {
  for (const { timer } of keyEdits.values()) clearTimeout(timer);
  keyEdits.clear();
  await Promise.all(keyWrites.values());
}

// Settings read again from storage have no keys: keep showing the page's until the keys are read.
function keepKeys(from, to) {
  for (const engine of ENGINE_SECRET_IDS) to[engine].apiKey = from[engine]?.apiKey ?? '';
  const sameServer = secretIdFor(from, 'localServer') === secretIdFor(to, 'localServer');
  to.localServer.apiKey = sameServer ? from.localServer?.apiKey ?? '' : '';
}

// --- Now reading: pause/resume or stop whichever tab is reading ---

const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
const STATUS_LABELS = { playing: 'Reading', loading: 'Starting…', paused: 'Paused' };

function renderNowReading(state) {
  $('#now-reading').hidden = !state;
  if (!state) return;
  $('#now-status').textContent = STATUS_LABELS[state.status] || '';
  $('#now-status').dataset.status = state.status;
  $('#now-page').textContent = state.title || 'Untitled page';
  const paused = state.status === 'paused';
  $('#now-toggle').innerHTML = paused ? PLAY_ICON : PAUSE_ICON;
  $('#now-toggle').setAttribute('aria-label', paused ? 'Resume reading' : 'Pause reading');
  $('#now-toggle').title = $('#now-toggle').getAttribute('aria-label');
}

async function setUpNowReading() {
  const key = 'readerState';
  renderNowReading((await chrome.storage.session.get(key))[key]);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && key in changes) renderNowReading(changes[key].newValue);
  });
  const control = (action) => chrome.runtime.sendMessage({ type: 'remote-control', action });
  $('#now-toggle').onclick = () => control('toggle');
  $('#now-stop').onclick = () => control('stop');
  $('#now-title').onclick = async () => {
    const { [key]: state } = await chrome.storage.session.get(key);
    if (!state) return;
    const tab = await chrome.tabs.update(state.tabId, { active: true }).catch(() => null);
    if (tab) await chrome.windows.update(tab.windowId, { focused: true });
  };
}

// --- Keyboard shortcuts, in the platform's notation ---
// The player's keys work on the page while it shows; Chrome's own shortcuts (any page) are optional.

const CHROME_SHORTCUTS = [
  ['play-pause', 'Play / pause on any page'],
  ['pick-start', 'Choose where to start'],
];
function keyCaps(keys) {
  return keys.map(({ label, name }) => {
    const kbd = document.createElement('kbd');
    kbd.textContent = label;
    if (name !== label) kbd.title = name;
    return kbd;
  });
}

async function renderShortcuts() {
  const mac = (await chrome.runtime.getPlatformInfo()).os === 'mac';
  const assigned = Object.fromEntries((await chrome.commands.getAll()).map((command) => [command.name, command.shortcut]));
  const list = $('#shortcuts');
  list.replaceChildren();
  const row = (label, content) => {
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.append(...content);
    list.append(dt, dd);
  };
  for (const { label, keys } of PAGE_SHORTCUTS) row(label, keyCaps(shortcutKeys(keys, mac)));
  row('Jump to a sentence', keyCaps([...shortcutKeys('Alt', mac), { label: 'Click', name: 'Mouse click' }]));
  // Chrome's shortcuts work everywhere, so they're only listed once someone has set one.
  for (const [name, label] of CHROME_SHORTCUTS) {
    const keys = shortcutKeys(assigned[name], mac);
    if (keys.length) row(label, keyCaps(keys));
  }
}

function updateRangeFill(range) {
  const { min, max, value } = range;
  range.style.setProperty('--fill', `${((value - min) / (max - min)) * 100}%`);
}

// Style instructions apply to the gpt-realtime models and to gpt-4o-mini-tts.
function updateStyleField() {
  const { model } = settings.openai;
  $('#openai-style').hidden = !(isRealtimeModel(model) || /gpt-4o/.test(model));
}

// The OpenAI models don't share one voice set: keep the chosen voice if the model has it, and
// otherwise switch to the default voice.
function fillOpenAIVoices() {
  const voices = openaiVoicesFor(settings.openai.model);
  if (!voices.includes(settings.openai.voice)) {
    settings.openai.voice = DEFAULT_SETTINGS.openai.voice;
    scheduleSave();
  }
  fillSelect($('#openai-voices'), Object.fromEntries(voices.map((v) => [v, v])), settings.openai.voice);
}

// --- OpenRouter: speech models and their voices, listed live (public, no key needed) ---

let openrouterModels = null; // id -> { name, voices }

async function loadOpenRouterModels() {
  if (openrouterModels) return openrouterModels;
  const res = await fetch('https://openrouter.ai/api/v1/models?output_modalities=speech');
  if (!res.ok) throw new Error(`OpenRouter ${res.status}`);
  const { data = [] } = await res.json();
  // Models without named voices only work by cloning a reference recording, which doesn't fit here.
  openrouterModels = Object.fromEntries(data
    .filter((model) => Array.isArray(model.supported_voices) && model.supported_voices.length)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((model) => [model.id, { name: model.name, voices: model.supported_voices.map(String) }]));
  return openrouterModels;
}

function fillOpenRouterVoices() {
  const voices = openrouterModels?.[settings.openrouter.model]?.voices;
  if (!voices) {
    fillSelect($('#openrouter-voices'), { [settings.openrouter.voice]: settings.openrouter.voice }, settings.openrouter.voice);
    return;
  }
  // Keep the current voice if the model has it; otherwise switch to the model's first voice.
  if (!voices.includes(settings.openrouter.voice)) {
    settings.openrouter.voice = voices[0];
    scheduleSave();
  }
  fillSelect($('#openrouter-voices'), Object.fromEntries(voices.map((voice) => [voice, voice])), settings.openrouter.voice);
}

async function showOpenRouterModels() {
  const models = await loadOpenRouterModels();
  fillSelect($('#openrouter-models'), Object.fromEntries(Object.entries(models).map(([id, model]) => [id, model.name])), settings.openrouter.model);
  fillOpenRouterVoices();
}

// Model lists per engine ({ id: label }), from models.json. A saved model missing from a list stays selectable.
// The "cost" section holds what each cloud model costs a minute; it shows under the model.
async function loadModels() {
  try {
    const res = await fetch(chrome.runtime.getURL('models.json'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    setStatus(`Couldn't load models.json: ${e.message}`, true);
    return {};
  }
}

function labelCosts(cost, today = new Date()) {
  for (const engine of ['openai', 'gemini', 'elevenlabs']) {
    for (const option of $(`#${engine}-models`).options) {
      const text = costText(cost?.[engine]?.[option.value], today);
      if (text) option.dataset.detail = text;
    }
  }
}

// The models still working today. One that has shut down is left out; the saved choice has moved on
// to the default already (see getSettings).
const offered = (list, engine, today = new Date()) => Object.fromEntries(Object.entries(list || {}).filter(([id]) => !isShutDown(engine, id, today)));

// The cloud models offered on `today`, each with its cost then: when the page opens, and again each
// time the date changes while it's open. A saved model that has shut down by then moves on first, as
// it does in getSettings, so the list never offers it again and it's never saved again; and a model
// changed this way is handled as if chosen here. Other settings, and edits not yet saved, are kept.
function showModels(models, today) {
  const before = canonical(settings);
  bringUpToDate(settings, today);
  const moved = canonical(settings) !== before;
  for (const engine of ['openai', 'elevenlabs', 'gemini']) {
    fillSelect($(`#${engine}-models`), offered(models[engine], engine, today), settings[engine].model);
  }
  labelCosts(models.cost, today);
  if (moved) {
    updateStyleField();
    fillOpenAIVoices();
    scheduleSave();
  }
}

// --- Download size and memory of the in-browser models (models.json "local") ---

// Auto runs Kokoro and Supertonic on WebGPU when the browser offers an adapter, as the voice worker
// decides (local-worker.js useWebGpu), so the sizes shown are the ones that will download.
let webGpuAvailable = false;
async function detectWebGpu() {
  // Don't hold up the popup if the GPU is slow to answer.
  const timeout = new Promise((resolve) => setTimeout(resolve, 1000, null));
  webGpuAvailable = 'gpu' in navigator && !!(await Promise.race([navigator.gpu.requestAdapter().catch(() => null), timeout]));
}
const deviceFor = (engine) => {
  const device = settings[engine].device;
  return device === 'auto' ? (webGpuAvailable ? 'webgpu' : 'wasm') : device;
};

// The model the current settings use: the device's build for Kokoro and Supertonic, the chosen Piper
// voice, or Kitten's one model.
function localSize(local, engine) {
  const spec = local?.[engine];
  if (engine === 'piper') return spec?.[settings.piper.voice];
  return engine === 'kitten' ? spec : spec?.[deviceFor(engine)];
}

function fillSpecs(list, rows) {
  list.replaceChildren(...rows.map(([term, value]) => {
    const row = document.createElement('div');
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = term;
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
}

const PEAK = 'at its peak while reading, for all of Narro';

function renderLocalSpecs(local) {
  for (const engine of ['kokoro', 'supertonic']) {
    const size = localSize(local, engine);
    if (!size) continue;
    const device = deviceFor(engine) === 'webgpu' ? 'WebGPU' : 'CPU';
    const auto = settings[engine].device === 'auto' ? ` (Auto uses ${device} on this computer)` : '';
    const parameters = local[engine].parameters;
    fillSpecs($(`#${engine}-specs`), [
      ['Download', `${size.downloadMB} MB, the ${device} model${auto}`],
      ['Memory', `About ${size.memoryMB} MB ${PEAK}`],
      ['Model', `${parameters[0].toUpperCase()}${parameters.slice(1)} parameters`],
    ]);
  }
  const kitten = localSize(local, 'kitten');
  if (kitten) {
    fillSpecs($('#kitten-specs'), [
      ['Download', `${kitten.downloadMB} MB, all 8 voices`],
      ['Memory', `About ${kitten.memoryMB} MB ${PEAK}`],
      ['Model', `${kitten.parameters[0].toUpperCase()}${kitten.parameters.slice(1)} parameters`],
    ]);
  }
  const voice = localSize(local, 'piper');
  fillSpecs($('#piper-specs'), voice ? [
    ['Download', `${voice.downloadMB} MB for this voice`],
    ['Memory', `About ${voice.memoryMB} MB ${PEAK}`],
  ] : []);
}

// The engine list and the Piper voice list show sizes as a second line under each choice.
function labelLocalSizes(local) {
  for (const engine of ['kokoro', 'supertonic', 'piper', 'kitten']) {
    const size = localSize(local, engine);
    const option = $(`#engine option[value="${engine}"]`);
    if (size && option) option.dataset.detail = `Download ${size.downloadMB} MB · Memory about ${size.memoryMB} MB`;
  }
  for (const option of $('#piper-voices').options) {
    const size = local?.piper?.[option.value];
    if (size) option.dataset.detail = `${size.downloadMB} MB download`;
  }
}

// --- When an in-browser voice unloads its model (full page only) ---

// A saved wait that isn't one of the choices stays shown, so it's never changed unasked.
function fillModelIdle() {
  const select = $('#model-idle-minutes');
  const minutes = modelIdleMinutes(settings.modelIdleMinutes);
  const choices = modelIdleOptions(minutes);
  if (select.options.length !== choices.length || choices.some(([value], i) => select.options[i].value !== String(value))) {
    select.replaceChildren(...choices.map(([value, text]) => new Option(text, String(value))));
  }
  select.value = String(minutes);
}

// --- Local server: the voices typed in its Voices field and those it reports, and its models ---

let serverVoices = []; // names from the server's /audio/voices, when it has that endpoint
let localLookup = null; // the AbortController of the lookup in progress
const LOOKUP_TIMEOUT = 5000;

// The saved voice stays in the list even when neither list has it, so it's never changed unasked.
function fillLocalVoices() {
  const { voice, voices } = settings.localServer;
  const mine = parseVoiceList(voices);
  const choices = voiceChoices(voice, mine, serverVoices);
  if (!voice && choices.length) {
    settings.localServer.voice = choices[0];
    scheduleSave();
  }
  const select = $('#local-voices');
  select.replaceChildren(...choices.map((name) => new Option(name, name)));
  select.value = settings.localServer.voice;
  $('#local-voices-hint').hidden = mine.length > 0 || serverVoices.length > 0;
  $('#local-voices-hint').textContent = isPopup
    ? 'Add voice names for this server on the settings page (Manage servers).'
    : "Add the names of your server's voices under Voices.";
}

// --- Saved servers (profiles) ---

// `typingName`: called while the name is being typed, so the field itself is left alone.
function fillProfiles({ typingName = false } = {}) {
  const profiles = settings.localServerProfiles;
  const select = $('#local-profile');
  select.replaceChildren(...profiles.map((profile) => new Option(profileLabel(profile), profile.id)));
  select.value = settings.activeLocalProfile;
  // In the popup the list only matters once there's a choice.
  $('#local-profile-field').hidden = isPopup && profiles.length < 2;
  if (!typingName) $('#local-profile-name').value = activeProfile(settings)?.name ?? '';
  $('#local-delete').disabled = profiles.length < 2;
}

// After the server in use changes as a whole (switched, added, deleted, or changed elsewhere):
// its fields, its voice and model lists, and the profile list.
function showLocalServer() {
  serverVoices = [];
  $('#local-models').replaceChildren();
  refreshInputs();
  fillLocalVoices();
  fillProfiles();
  setTestStatus('');
  $('#local-test-play').hidden = true;
  if (settings.engine === 'localServer') loadLocalServerLists();
}

async function useProfile(id) {
  if (!switchProfile(settings, id)) return;
  // Never the last server's key with this server's address, even for a moment.
  settings.localServer.apiKey = '';
  await loadKeys();
  showLocalServer();
  // Saved before asking for access: Chrome closes the popup while it asks.
  await persistNow();
  if (settings.engine === 'localServer') await ensureEngineAccess('localServer');
}

async function addServer() {
  const from = secretIdFor(settings, 'localServer');
  addProfile(settings);
  // Saved before its key is copied, so the key always has its server (an unlock drops the keys of
  // servers that are gone).
  await persistNow();
  // The copy uses the same server, so it gets the same key, as typed so far. While the keys are
  // locked it starts without one.
  await saveKeysNow();
  await secrets.copy(from, profileSecretId(settings.activeLocalProfile))
    .catch((error) => setStatus(`Couldn't copy the API key: ${error.message}`, true));
  await loadKeys();
  showLocalServer();
  $('#local-profile-name').focus();
  $('#local-profile-name').select();
}

function deleteServer() {
  const profile = activeProfile(settings);
  if (!profile || settings.localServerProfiles.length < 2) return;
  if (!confirm(`Delete the server "${profileLabel(profile)}" from the list?`)) return;
  deleteProfile(settings, profile.id);
  settings.localServer.apiKey = '';
  // While the keys are locked this can't be done yet: the next unlock drops the key instead.
  secrets.delete(profileSecretId(profile.id)).catch(() => {});
  loadKeys().then(() => {
    showLocalServer();
    persistNow();
  });
}

// Asks the server for its voices and models. Servers that don't list them leave the lists empty.
async function loadLocalServerLists() {
  localLookup?.abort();
  const lookup = new AbortController();
  localLookup = lookup;
  const { baseUrl, apiKey } = settings.localServer;
  const base = baseUrl.replace(/\/+$/, '');
  // The key goes only to servers that need one: the header makes Chrome check with the server first.
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const signal = AbortSignal.any([lookup.signal, AbortSignal.timeout(LOOKUP_TIMEOUT)]);
  const get = async (path, read) => {
    if (!base) return [];
    try {
      const res = await fetch(`${base}${path}`, { headers, signal });
      return res.ok ? read(await res.json()) : [];
    } catch {
      return [];
    }
  };
  const [voices, models] = await Promise.all([get('/audio/voices', voiceNamesFrom), get('/models', modelIdsFrom)]);
  // A later lookup (another address or key) has replaced this one.
  if (localLookup !== lookup) return;
  localLookup = null;
  serverVoices = voices;
  fillLocalVoices();
  $('#local-models').replaceChildren(...models.map((id) => new Option(id, id)));
}

// Whether text is selected in the active tab. Opening the popup lets Narro look at that tab; pages
// Chrome keeps extensions out of answer no.
async function pageHasSelection() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id == null) return false;
  try {
    const [frame] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => !!getSelection()?.toString().trim() });
    return frame?.result === true;
  } catch {
    return false;
  }
}

// --- Testing the local server (full page only) ---

let testRun = null; // the AbortController of the test in progress
let sampleUrl = null;

function setTestStatus(text, isError = false) {
  $('#local-test-status').textContent = text;
  $('#local-test-status').classList.toggle('error', isError);
}

// Saves, gets access to the server, checks it answers, then has it speak a sentence and plays it.
// Pressing the button again while it runs cancels it.
async function testLocalServer() {
  if (testRun) {
    testRun.abort();
    return;
  }
  const button = $('#local-test');
  $('#local-test-play').hidden = true;
  if (!originsFor(settings, 'localServer')) {
    setTestStatus('Enter an address starting with http:// or https://, such as http://localhost:8880/v1.', true);
    return;
  }
  // Ask for access first, while the click still counts as the user's: the checks below take time.
  if (!(await ensureEngineAccess('localServer'))) {
    setTestStatus(`Narro needs access to ${serviceName('localServer')} to test it.`, true);
    return;
  }
  await persistNow();

  const run = new AbortController();
  testRun = run;
  button.textContent = 'Cancel';
  let stage = 'reaching';
  let since = Date.now();
  const show = () => setTestStatus(stage === 'reaching'
    ? 'Checking the server answers…'
    : `Making a sample… ${Math.round((Date.now() - since) / 1000)} s. A model loading for the first time can take a minute or two.`);
  show();
  const clock = setInterval(show, 1000);
  let audio;
  try {
    audio = await testSpeech(settings.localServer, {
      signal: run.signal,
      onStage: (next) => { stage = next; since = Date.now(); show(); },
    });
  } catch (error) {
    setTestStatus(error.cancelled ? 'Test cancelled.' : hideKey(error.message, { engine: 'localServer', localServer: settings.localServer }), !error.cancelled);
  } finally {
    clearInterval(clock);
    if (testRun === run) testRun = null;
    button.textContent = 'Test server';
  }
  if (!audio) return;
  if (sampleUrl) URL.revokeObjectURL(sampleUrl);
  sampleUrl = URL.createObjectURL(audio);
  setTestStatus('The server works. Playing the sample.');
  loadLocalServerLists(); // with access granted, its voices and models can be listed
  // After a long wait the browser may no longer let the page play sound by itself.
  new Audio(sampleUrl).play().catch(() => {
    setTestStatus('The server works.');
    $('#local-test-play').hidden = false;
  });
}

function setStatus(text, isError = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('error', isError);
}

// --- API keys while locked (Passphrase mode; see key-storage.js) ---

const keyInputs = () => [...document.querySelectorAll('.secret input[data-key]')];
// Whether unlocking would help the engine in use, so the popup offers it. Cloud voices always need a
// key; a local server only if one is saved for it (or might be: the vault can't always tell).
function unlockHelps(status) {
  if (CLOUD_ENGINES.has(settings.engine)) return true;
  if (settings.engine !== 'localServer') return false;
  const id = secretIdFor(settings, 'localServer');
  return status?.savedIds ? status.savedIds.includes(id) : !!status?.hasKeys;
}

// The vault's status, from the key controls: the fields follow it. A lock empties them (the page
// holds no key while locked); an unlock, a reset or another mode reads them again.
async function followKeyStatus(status, reason, previous) {
  keyStatus = status;
  showKeyState();
  // In the popup the unlock form goes once it has worked, so say so and offer the read button.
  if (isPopup && reason === 'unlock') {
    setStatus('Keys unlocked.');
    $('#read').focus();
  }
  const changed = !previous || previous.locked !== status.locked || previous.mode !== status.mode || reason === 'reset';
  if (changed) {
    await loadKeys();
    if (!status.locked) loadDynamicVoices();
  }
}

function showEngine() {
  for (const el of document.querySelectorAll('.engine')) el.classList.toggle('active', el.dataset.engine === settings.engine);
  $('#cloud-disclosure').hidden = !CLOUD_ENGINES.has(settings.engine);
  $('#model-idle').hidden = !IN_BROWSER_ENGINES.has(settings.engine);
  keyStorage?.render(); // the popup's unlock form depends on the engine
  loadDynamicVoices();
}

let voiceErrorShown = false; // only clear the status line if this loader set it

async function loadDynamicVoices() {
  try {
    if (settings.engine === 'elevenlabs' && settings.elevenlabs.apiKey) {
      const res = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': settings.elevenlabs.apiKey } });
      if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
      const { voices } = await res.json();
      fillSelect($('#elevenlabs-voices'), Object.fromEntries(voices.map((v) => [v.voice_id, v.name])), settings.elevenlabs.voiceId);
    } else if (settings.engine === 'localServer') {
      await loadLocalServerLists();
    } else if (settings.engine === 'openrouter') {
      await showOpenRouterModels();
    } else if (settings.engine === 'system') {
      const voices = await chrome.tts.getVoices();
      fillSelect($('#system-voices'), { '': 'Default', ...Object.fromEntries(voices.map((v) => [v.voiceName, `${v.voiceName}${v.lang ? ` (${v.lang})` : ''}`])) }, settings.system.voiceName);
    }
    if (voiceErrorShown) setStatus('');
    voiceErrorShown = false;
  } catch (e) {
    if (settings.engine !== 'localServer') {
      setStatus(`Couldn't load voices: ${e.message}`, true);
      voiceErrorShown = true;
    }
  }
}

// Every save goes through here, so the active saved server always follows the server in use.
let saveTimer = null;
let lastSaved = '';
let newDay = null; // follows the date while the page is open (see showModels)
// Settings as text, with keys in a fixed order, to tell this page's own saves from others'.
const canonical = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

function persistNow() {
  // A save due just after midnight, before the page has noticed the new day, catches up first, so it
  // never writes back a model that has just shut down.
  newDay?.check();
  clearTimeout(saveTimer);
  saveTimer = null;
  updateActiveProfile(settings);
  lastSaved = canonical(withoutSecrets(settings)); // as stored: without keys
  return saveSettings(settings);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistNow, 250);
}

// Puts the settings into the page's fields, changing only those that differ (and no key field
// being edited).
function refreshInputs() {
  fillModelIdle(); // its choices first, in case the saved wait isn't one of them
  for (const el of document.querySelectorAll('[data-key]')) {
    if (el.dataset.key.endsWith('.apiKey')) continue;
    const value = getPath(settings, el.dataset.key);
    if (el.type === 'checkbox') {
      if (el.checked !== !!value) el.checked = !!value;
    } else if (el.value !== String(value ?? '')) {
      el.value = value ?? '';
    }
  }
  refreshKeyInputs();
  $('#engine').value = settings.engine;
}

// Settings changed elsewhere (the popup switching servers, the player's speed, another settings
// tab): take them, so this page doesn't later save over them with what it loaded. An edit made
// here and not yet saved wins; it's saved a moment later anyway.
function followOtherChanges() {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local' || !changes.settings?.newValue) return;
    if (saveTimer !== null || canonical(changes.settings.newValue) === lastSaved) return;
    const engine = settings.engine;
    const shown = settings;
    const next = await getSettings();
    keepKeys(shown, next);
    settings = next;
    if (syncProfiles(settings)) scheduleSave();
    await loadKeys();
    $('#rate-out').textContent = `${settings.rate.toFixed(1)}×`;
    if (settings.engine !== engine) showEngine();
    showLocalServer();
    updateStyleField();
  });
}

async function init() {
  document.body.classList.toggle('popup', isPopup);
  // Styled dropdowns over the native selects; they follow the options and values set below.
  enhanceSelects(document);
  settings = await getSettings();
  if (syncProfiles(settings)) scheduleSave();
  await loadKeys();
  // Keys changed elsewhere (another tab, a lock, a reset): show them, except one being typed here.
  try {
    secrets.onChange(() => loadKeys());
  } catch {} // not one of Narro's pages: there are no keys to follow

  fillOpenAIVoices();
  fillSelect($('#gemini-voices'), Object.fromEntries(GEMINI_VOICES.map((v) => [v, v])), settings.gemini.voice);
  fillSelect($('#kokoro-voices'), KOKORO_VOICES, settings.kokoro.voice);
  fillSelect($('#supertonic-voices'), SUPERTONIC_VOICES, settings.supertonic.voice);
  fillSelect($('#kitten-voices'), KITTEN_VOICES, settings.kitten.voice);
  fillSelect($('#supertonic-languages'), SUPERTONIC_LANGUAGES, settings.supertonic.language);
  fillSelect($('#elevenlabs-voices'), { [settings.elevenlabs.voiceId]: 'George (default) — add API key to list voices' }, settings.elevenlabs.voiceId);
  const models = await loadModels();
  const shownFor = new Date();
  showModels(models, shownFor);
  // Until OpenRouter's list loads, show the saved choices.
  fillSelect($('#openrouter-models'), { [settings.openrouter.model]: settings.openrouter.model }, settings.openrouter.model);
  fillOpenRouterVoices();
  fillSelect($('#piper-voices'), models.piper || {}, settings.piper.voice);
  await detectWebGpu();
  labelLocalSizes(models.local);
  renderLocalSpecs(models.local);
  // The local server's own voices and models are suggested once it's reachable (see loadLocalServerLists).
  fillLocalVoices();
  fillProfiles();
  fillModelIdle();
  addRevealButtons();
  showKeyState();
  const vault = await keyVaultAdapter().catch(() => null);
  keyStorage = setUpKeyStorage($('#key-storage'), vault && {
    ...vault,
    // Keys typed a moment ago are saved before the keys lock or move, and dropped by a reset.
    lock: async () => {
      await saveKeysNow();
      return vault.lock();
    },
    setMode: async (mode, options) => {
      await saveKeysNow();
      return vault.setMode(mode, options);
    },
    reset: async () => {
      await dropKeyEdits();
      return vault.reset();
    },
  }, {
    popup: isPopup,
    needsKey: unlockHelps,
    onStatus: followKeyStatus,
    openSettings: () => chrome.runtime.openOptionsPage(),
  });

  $('#engine').value = settings.engine;
  $('#engine').onchange = async () => {
    const previous = settings.engine;
    const next = $('#engine').value;
    if (!await ensureEngineAccess(next)) {
      $('#engine').value = previous;
      return;
    }
    settings.engine = next;
    showEngine();
    scheduleSave();
  };

  for (const el of document.querySelectorAll('[data-key]')) {
    const key = el.dataset.key;
    const value = getPath(settings, key);
    if (el.type === 'checkbox') el.checked = value;
    else el.value = value;
    el.addEventListener('input', () => {
      // A field marked data-type="number" (a dropdown of minutes) saves a number, as the range does.
      const v = el.type === 'checkbox' ? el.checked
        : el.type === 'range' || el.dataset.type === 'number' ? Number(el.value) : el.value.trim();
      setPath(settings, key, v);
      if (key.endsWith('.apiKey')) {
        saveKey(key, v);
        return;
      }
      if (key === 'rate') {
        $('#rate-out').textContent = `${v.toFixed(1)}×`;
        updateRangeFill(el);
      }
      if (key === 'openai.model') {
        updateStyleField();
        fillOpenAIVoices();
      }
      if (key === 'openrouter.model') fillOpenRouterVoices();
      if (key === 'localServer.voices') fillLocalVoices();
      if (key.startsWith('localServer.')) {
        updateActiveProfile(settings);
        fillProfiles();
      }
      if (/^(kokoro|supertonic)\.device$|^piper\.voice$/.test(key)) {
        labelLocalSizes(models.local);
        renderLocalSpecs(models.local);
      }
      scheduleSave();
    });
    // Leaving a key field sends what was typed at once.
    if (key.endsWith('.apiKey')) el.addEventListener('change', () => sendKey(keyIdFor(key)));
    // Refresh voice lists once a key or server URL is entered.
    if (/apiKey|baseUrl/.test(key)) el.addEventListener('change', loadDynamicVoices);
  }
  $('#rate-out').textContent = `${settings.rate.toFixed(1)}×`;
  updateRangeFill($('input[type=range]'));
  updateStyleField();

  // The read buttons only make sense in the toolbar popup, where the active tab is the page.
  $('.actions').hidden = !isPopup;
  $('#local-test').onclick = testLocalServer;
  $('#local-profile').onchange = () => useProfile($('#local-profile').value);
  $('#local-add').onclick = addServer;
  $('#local-delete').onclick = deleteServer;
  $('#local-profile-name').addEventListener('input', () => {
    renameProfile(settings, settings.activeLocalProfile, $('#local-profile-name').value);
    fillProfiles({ typingName: true });
    scheduleSave();
  });
  followOtherChanges();
  newDay = watchForNewDay((today) => showModels(models, today), { shownFor });
  $('#local-test-play').onclick = () => sampleUrl && new Audio(sampleUrl).play().catch(() => {});
  $('#local-open-settings').onclick = () => chrome.runtime.openOptionsPage();
  $('#read').onclick = () => startOnPage('toggle');
  $('#pick').onclick = () => startOnPage('pick');
  // With text selected on the page, the main button reads just that.
  if (isPopup) {
    pageHasSelection().then((selected) => {
      if (!selected) return;
      $('#read').textContent = 'Read selection';
      $('#read').title = 'Read the text selected on the page. Clear the selection to read the whole page.';
      $('#read').onclick = () => startOnPage('selection');
    });
  }

  async function startOnPage(mode) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || /^(chrome|edge|about|chrome-extension):/.test(tab.url || '')) {
      setStatus("Chrome doesn't allow reading this page.", true);
      return;
    }
    // A voice that needs a locked key can't read. (A local server without a key reads as usual.)
    if (keyStorage?.isLocked() && unlockHelps(keyStorage.status())) {
      setStatus('Unlock your API keys to read with this voice.', true);
      keyStorage.focusUnlock();
      return;
    }
    if (!await ensureEngineAccess(settings.engine)) return;
    await persistNow();
    await saveKeysNow(); // a key typed a moment ago is the one used
    const res = await chrome.runtime.sendMessage({ type: 'start-reading', tabId: tab.id, mode });
    if (res?.error) setStatus(res.error, true);
    else window.close();
  }

  renderShortcuts();
  setUpNowReading();
  $('#change-shortcuts').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });

  showEngine();
}

init();
