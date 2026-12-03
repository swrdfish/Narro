// The settings page, in a tab: a sidebar of sections (Voices, Reading, API keys, Shortcuts & help,
// and any a feature adds in settings-sections.js). Voices shows the engines as cards saying what each
// costs, whether it works offline and what it downloads, then the chosen engine's own settings.
// The toolbar popup (popup.html) is the remote control; it changes the voice and speed too.
//
// The page keeps a copy of the settings, saves what was edited a moment after each edit (only that:
// settings.js settingsCopy), and follows changes made anywhere else (the popup, the player, another
// settings tab, a restore, Chrome sync). API keys are kept by secrets.js.

import {
  getSettings, getSettingsForOptions, originsFor, isRealtimeModel, bringUpToDate, SUPERTONIC_LANGUAGES, updateSettings, settingsCopy,
  updateSettingsAndKeys,
} from './settings.js';
import { PAGE_SHORTCUTS, shortcutKeys } from './shortcuts.js';
import { enhanceSelects } from './select.js';
import { testSpeech, hideKey } from './engines.js';
import { watchForNewDay } from './new-day.js';
import { parseVoiceList } from './local-server.js';
import {
  updateActiveProfile, switchProfile, addProfile, deleteProfile, renameProfile, profileLabel, activeProfile, syncProfiles, serverEndpoint,
  declaredCost, setServerCost,
} from './local-profiles.js';
import { setUpKeyStorage } from './key-storage.js';
import { keyVaultAdapter } from './key-vault-adapter.js';
import { secrets, secretIdFor, profileSecretId, withoutSecrets, serverEndpoints, ENGINE_SECRET_IDS } from './secrets.js';
import { modelIdleMinutes, modelIdleOptions } from './model-idle.js';
import { setUpNowReading } from './now-reading.js';
import {
  ENGINE_ORDER, ENGINE_FILTERS, ENGINE_NAMES, CLOUD_ENGINES, IN_BROWSER_ENGINES, engineFacts, deviceFor,
} from './engine-info.js';
import {
  voiceChoices, modelChoices, chooseModel, savedVoice, savedModel,
  languageChoices, weightChoices, savedLanguage, savedWeights, applyChoice,
  loadElevenLabsVoices, loadOpenRouterModels, loadSystemVoices, loadLocalServerLists,
} from './voice-lists.js';
import { requestEngineAccess, chooseEngine as chooseWithAccess, serviceName } from './engine-access.js';
import { orderSections, sectionFromHash, OPEN_SECTION_KEY, EXTRA_SECTIONS } from './settings-sections.js';
import { usageSection } from './usage-section.js';
import { backupsSection } from './backup-section.js';
import { icon, addRevealButtons, fillChoices, updateRangeFill, rateText } from './ui.js';
import { openVoicePicker } from './voice-picker.js';
import { followVoicePickerRequests } from './voice-picker-request.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let settings;
// Settled once the settings have loaded: a section shown before then (options.html#fallbacks) waits.
let settingsLoaded;
const settingsReady = new Promise((resolve) => { settingsLoaded = resolve; });
// What the voice lists are made from: models.json, and the lists a provider or the browser gives.
const sources = { models: {}, live: {} };
let webGpu = false;
// The day the page shows prices and models for; it follows the date while the page is open.
let today = new Date();
let newDay = null; // watchForNewDay's check and stop

const getPath = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = value;
}

function setStatus(text, isError = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('error', isError);
}

// --- Sections: a tab each, shown one at a time. options.html#keys opens API keys. ---

// The sections features add (settings-sections.js), listed here so they're on this page only: the
// popup reads settings-sections.js too, and never loads them.
EXTRA_SECTIONS.push(usageSection, backupsSection);
const sections = orderSections();
const mounted = new Set();

function buildTabs() {
  const list = $('#tabs');
  for (const section of sections) {
    let panel = document.getElementById(`section-${section.id}`);
    if (!panel) {
      // A section a feature adds (settings-sections.js): its panel is drawn the first time it's shown.
      panel = document.createElement('section');
      panel.className = 'panel';
      panel.id = `section-${section.id}`;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', `tab-${section.id}`);
      panel.hidden = true;
      $('#status').before(panel);
    }
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `tab-${section.id}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    tab.dataset.section = section.id;
    let picture = '';
    try {
      picture = icon(section.icon);
    } catch {} // an unknown icon name: the tab has just its name
    tab.innerHTML = `${picture}<span class="tab-label"></span><span class="badge" hidden></span>`;
    tab.querySelector('.tab-label').textContent = section.label;
    tab.addEventListener('click', () => showSection(section.id));
    list.append(tab);
  }
  // One tab stop; the arrow keys (either direction, as the tabs run across a narrow window), Home and
  // End move between the tabs and show each.
  list.addEventListener('keydown', (event) => {
    const tabs = $$('[role=tab]', list);
    const k = tabs.indexOf(document.activeElement);
    if (k < 0) return;
    const to = {
      ArrowDown: k + 1, ArrowRight: k + 1, ArrowUp: k - 1, ArrowLeft: k - 1, Home: 0, End: tabs.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const tab = tabs[(to + tabs.length) % tabs.length];
    showSection(tab.dataset.section);
    tab.focus();
  });
}

function showSection(id, { updateHash = true } = {}) {
  const section = sections.find((s) => s.id === id) ?? sections[0];
  for (const other of sections) {
    const selected = other === section;
    const tab = document.getElementById(`tab-${other.id}`);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    document.getElementById(`section-${other.id}`).hidden = !selected;
  }
  if (section.mount && !mounted.has(section.id)) {
    mounted.add(section.id);
    try {
      const page = { settings: () => settings, save: scheduleSave, sources: () => ({ ...sources, today }), ready: settingsReady };
      section.mount(document.getElementById(`section-${section.id}`), { getSettings, updateSettings, setStatus, page });
    } catch (error) {
      setStatus(`Couldn't show ${section.label}: ${error.message}`, true);
    }
  }
  if (updateHash && location.hash !== `#${section.id}`) history.replaceState(null, '', `#${section.id}`);
}

// The popup asks for a section (OPEN_SECTION_KEY) before it opens this page, which may be open already.
async function followSectionRequests() {
  const take = (id) => {
    if (typeof id !== 'string' || !sections.some((s) => s.id === id)) return;
    showSection(id);
    document.getElementById(`tab-${id}`).focus();
    chrome.storage.session.remove(OPEN_SECTION_KEY).catch(() => {});
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[OPEN_SECTION_KEY]?.newValue) take(changes[OPEN_SECTION_KEY].newValue);
  });
  const items = await chrome.storage.session.get(OPEN_SECTION_KEY).catch(() => ({}));
  take(items?.[OPEN_SECTION_KEY]);
}

// --- Engine cards: a radio group. The arrow keys only move between the cards; Space, Enter or a
// click chooses one, which may need Chrome to ask for access, so it's never done by just looking. ---

const cards = new Map(); // engine → its card
let engineFilter = 'all';
let latestChoice = 0; // each card choice is numbered: only the latest one's answer is shown
let waitingCard = null; // the card whose access Chrome hasn't answered for yet

function setEngineStatus(text, isError = false) {
  $('#engine-status').textContent = text;
  $('#engine-status').classList.toggle('error', isError);
}

function buildCards() {
  const group = $('#engine-cards');
  for (const engine of ENGINE_ORDER) {
    const card = document.createElement('div');
    card.className = 'card';
    card.dataset.engine = engine;
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', 'false');
    card.setAttribute('aria-labelledby', `card-${engine}-name`);
    card.setAttribute('aria-describedby', `card-${engine}-kind card-${engine}-facts`);
    card.tabIndex = -1;
    card.innerHTML = `
      <span class="card-head">
        <span class="avatar"></span>
        <span class="card-title"><span class="card-name" id="card-${engine}-name"></span><span class="card-kind" id="card-${engine}-kind"></span></span>
        <span class="tick">${icon('check')}</span>
      </span>
      <dl class="facts" id="card-${engine}-facts">
        <div><dt>${icon('coin')}<span class="sr-only">Cost</span></dt><dd class="f-price"></dd></div>
        <div><dt>${icon('offline')}<span class="sr-only">Offline</span></dt><dd class="f-offline"></dd></div>
        <div><dt>${icon('download')}<span class="sr-only">Download</span></dt><dd class="f-download"></dd></div>
      </dl>`;
    card.addEventListener('click', () => chooseEngine(engine));
    group.append(card);
    cards.set(engine, card);
  }
  group.addEventListener('keydown', (event) => {
    const shown = [...cards.values()].filter((card) => !card.hidden);
    const k = shown.indexOf(document.activeElement);
    if (k < 0) return;
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      chooseEngine(shown[k].dataset.engine);
      return;
    }
    const to = {
      ArrowDown: k + 1, ArrowRight: k + 1, ArrowUp: k - 1, ArrowLeft: k - 1, Home: 0, End: shown.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const card = shown[(to + shown.length) % shown.length];
    for (const other of cards.values()) other.tabIndex = other === card ? 0 : -1;
    card.focus();
  });

  const filters = $('#engine-filter');
  for (const [id, label] of ENGINE_FILTERS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = label;
    chip.dataset.filter = id;
    chip.setAttribute('aria-pressed', String(id === engineFilter));
    chip.addEventListener('click', () => {
      engineFilter = id;
      for (const other of $$('.chip', filters)) other.setAttribute('aria-pressed', String(other === chip));
      renderCards();
      const shown = [...cards.values()].filter((card) => !card.hidden).length;
      const hidden = cards.get(settings.engine).hidden ? ` ${ENGINE_NAMES[settings.engine]}, in use now, isn't one of them.` : '';
      setEngineStatus(`${shown} engine${shown === 1 ? '' : 's'} shown.${hidden}`);
    });
    filters.append(chip);
  }
}

// A fact with the lines that explain it underneath.
function fact(dd, text, notes = []) {
  const lines = notes.map((note) => {
    const line = document.createElement('span');
    line.className = 'later';
    line.textContent = note;
    return line;
  });
  dd.replaceChildren(text, ...lines);
}

function renderCards() {
  const test = ENGINE_FILTERS.find(([id]) => id === engineFilter)?.[2] ?? (() => true);
  for (const [engine, card] of cards) {
    const facts = engineFacts(engine, { models: sources.models, settings, webGpu, today });
    card.querySelector('.avatar').innerHTML = icon(facts.icon);
    card.querySelector('.card-name').textContent = facts.name;
    card.querySelector('.card-kind').textContent = facts.kind;
    const price = card.querySelector('.f-price');
    fact(price, facts.price, facts.priceNotes);
    price.dataset.cost = facts.cost;
    fact(card.querySelector('.f-offline'), facts.offline);
    fact(card.querySelector('.f-download'), facts.download, facts.downloadNotes);
    card.setAttribute('aria-checked', String(engine === settings.engine));
    card.hidden = !test(facts);
  }
  // The tab stop: the card with the focus, else the engine in use, else the first card shown.
  const shown = [...cards.values()].filter((card) => !card.hidden);
  const stop = shown.find((card) => card === document.activeElement) ?? shown.find((card) => card.dataset.engine === settings.engine) ?? shown[0];
  for (const card of cards.values()) card.tabIndex = card === stop ? 0 : -1;
}

// Choosing a card (the one in use too) goes through engine-choice.js, which saves the engine itself,
// now or once Chrome grants access. The page then shows the engine as saved, never saving it: a
// choice made meanwhile elsewhere (or on another card here) is the one shown.
async function chooseEngine(next) {
  if (!cards.has(next)) return;
  const ticket = ++latestChoice;
  // A card still waiting for Chrome's answer stops looking busy: this choice replaces it, and
  // engine-choice.js won't apply the older one if access is granted later.
  waitingCard?.removeAttribute('aria-busy');
  const card = cards.get(next);
  card.setAttribute('aria-busy', 'true');
  waitingCard = card;
  const inUse = next === settings.engine;
  let answer;
  try {
    answer = await chooseWithAccess(settings, next, {
      beforeAsk: () => {
        if (ticket === latestChoice) setEngineStatus(`Chrome is asking for access to ${serviceName(settings, next)}.`);
        return persistNow();
      },
    });
  } catch (error) {
    answer = { status: 'failed', message: `Couldn't choose ${ENGINE_NAMES[next]} (${error.message}).` };
  } finally {
    if (ticket === latestChoice) {
      card.removeAttribute('aria-busy');
      waitingCard = null;
    }
  }
  await showSavedEngine();
  if (ticket !== latestChoice) return; // another card was chosen meanwhile, and says so
  const name = ENGINE_NAMES[next];
  if (answer.status === 'superseded') {
    setEngineStatus(`${ENGINE_NAMES[settings.engine] ?? settings.engine} is the voice engine in use.`);
  } else if (answer.status !== 'chosen') {
    setEngineStatus(answer.message, true); // the engine in use stays chosen
  } else if (inUse) {
    setEngineStatus(`${name} is the voice engine in use.`);
  } else {
    setEngineStatus(`${name} chosen.${keyHint(next)}`);
  }
}

// What a cloud engine just chosen still needs before it can read: its key entered, or the keys
// unlocked (a locked key reads as empty, so whether one is saved comes from the key vault).
function keyHint(engine) {
  if (!CLOUD_ENGINES.has(engine) || settings[engine].apiKey) return '';
  const name = ENGINE_NAMES[engine];
  if (!keyStatus?.locked && keysBlocked !== 'locked') return ` Enter your ${name} API key below to read with it.`;
  return keyStatus?.savedIds && !keyStatus.savedIds.includes(engine)
    ? ` Unlock your keys under API keys, then enter your ${name} API key below.`
    : ' Unlock your keys under API keys to read with it.';
}

// The engine as saved, shown (and its settings) if the page shows another.
async function showSavedEngine() {
  const { engine } = await getSettings();
  if (engine === settings.engine) return renderCards();
  settings.engine = engine;
  showEngine();
}

// The settings of the engine in use, under the cards.
function showEngine() {
  const engine = settings.engine;
  for (const el of $$('.engine')) el.classList.toggle('active', el.dataset.engine === engine);
  $('#engine-settings-title').textContent = ENGINE_NAMES[engine] ?? engine;
  $('#cloud-disclosure').hidden = !CLOUD_ENGINES.has(engine);
  $('#model-idle').hidden = !IN_BROWSER_ENGINES.has(engine);
  renderCards();
  loadLiveLists();
}

// --- Voice and model lists (voice-lists.js, shared with the popup's voice chooser) ---

const VOICE_SELECTS = {
  openai: '#openai-voices', elevenlabs: '#elevenlabs-voices', gemini: '#gemini-voices', openrouter: '#openrouter-voices',
  kokoro: '#kokoro-voices', supertonic: '#supertonic-voices', piper: '#piper-voices', kitten: '#kitten-voices',
  localServer: '#local-voices', system: '#system-voices',
};
const MODEL_SELECTS = { openai: '#openai-models', elevenlabs: '#elevenlabs-models', gemini: '#gemini-models', openrouter: '#openrouter-models' };

function fillVoices(engine) {
  const choices = voiceChoices(engine, settings, sources);
  // A local server with no voice chosen yet takes the first it offers.
  if (engine === 'localServer' && !settings.localServer.voice && choices.length) {
    settings.localServer.voice = choices[0].value;
    scheduleSave();
  }
  if (engine === 'localServer' && !choices.length) $(VOICE_SELECTS.localServer).replaceChildren();
  else fillChoices($(VOICE_SELECTS[engine]), choices, savedVoice(settings, engine));
  if (engine === 'localServer') {
    const listed = parseVoiceList(settings.localServer.voices).length > 0 || (sources.live.localServer?.length ?? 0) > 0;
    $('#local-voices-hint').hidden = listed;
    $('#local-voices-hint').textContent = "Type your server's voice names in the Voices field above, or test the server to list the voices it reports.";
  }
}

function fillModels(engine) {
  fillChoices($(MODEL_SELECTS[engine]), modelChoices(engine, settings, { ...sources, today }) ?? [], savedModel(settings, engine));
}

// Kitten's model, and for Kitten TTS 2 its language and weights: each changes the others' choices
// and the voices (voice-lists.js applyChoice), so they aren't plain data-key fields.
function fillKittenChoices() {
  fillChoices($('#kitten-model'), modelChoices('kitten', settings, sources), savedModel(settings, 'kitten'));
  const languages = languageChoices('kitten', settings);
  $('#kitten-language-field').hidden = !languages;
  if (languages) fillChoices($('#kitten-language'), languages, savedLanguage(settings, 'kitten'));
  const weights = weightChoices('kitten', settings);
  $('#kitten-weights-field').hidden = !weights;
  $('#kitten-weights-note').hidden = !weights;
  if (weights) fillChoices($('#kitten-weights'), weights, savedWeights(settings, 'kitten'));
}

function bindKittenChoices() {
  for (const [id, field] of [['#kitten-model', 'model'], ['#kitten-language', 'language'], ['#kitten-weights', 'weights']]) {
    $(id).addEventListener('change', () => {
      applyChoice(settings, { [field]: $(id).value }, sources, 'kitten');
      fillKittenChoices();
      fillVoices('kitten');
      renderLocalSpecs();
      renderCards(); // the download changes with each of them
      scheduleSave();
    });
  }
}

function fillAllChoices() {
  for (const engine of Object.keys(MODEL_SELECTS)) fillModels(engine);
  fillKittenChoices();
  for (const engine of Object.keys(VOICE_SELECTS)) fillVoices(engine);
  fillChoices($('#supertonic-languages'), Object.entries(SUPERTONIC_LANGUAGES).map(([value, label]) => ({ value, label })), settings.supertonic.language);
}

// What depends on the date (the models still offered, the prices in force), for `day`: when the page
// opens, and again each time the date changes while it's open. A saved model that has shut down by
// then moves on first, as it does in getSettings, so it's never offered or saved again, and the
// change is handled as if chosen here. Other settings, and edits not yet saved, are kept.
function followDate(day) {
  today = day;
  const before = canonical(settings);
  bringUpToDate(settings, today);
  const moved = canonical(settings) !== before;
  for (const engine of Object.keys(MODEL_SELECTS)) fillModels(engine);
  renderCards();
  if (moved) {
    fillVoices('openai'); // the voice follows a model that moved
    updateStyleField();
    scheduleSave();
  }
  $('#voice-dialog').dispatchEvent(new Event('refresh')); // prices change at midnight
}

// Style instructions apply to the gpt-realtime models and to gpt-4o-mini-tts.
function updateStyleField() {
  const { model } = settings.openai;
  $('#openai-style').hidden = !(isRealtimeModel(model) || /gpt-4o/.test(model));
}

let liveErrorShown = false; // only clear the status line if a list set it
let localLookup = null; // the AbortController of the local server lookup in progress

// The lists that come from a provider or the browser, for the engine in use.
async function loadLiveLists() {
  const engine = settings.engine;
  try {
    if (engine === 'elevenlabs' && settings.elevenlabs.apiKey) {
      sources.live.elevenlabs = await loadElevenLabsVoices(settings.elevenlabs.apiKey);
      fillVoices('elevenlabs');
    } else if (engine === 'openrouter') {
      sources.live.openrouter = await loadOpenRouterModels();
      fillModels('openrouter');
      // Keep the voice if the model has it; otherwise use the model's first voice.
      const voice = settings.openrouter.voice;
      chooseModel(settings, 'openrouter', settings.openrouter.model, sources);
      fillVoices('openrouter');
      if (settings.openrouter.voice !== voice) scheduleSave();
    } else if (engine === 'system') {
      sources.live.system = await loadSystemVoices();
      fillVoices('system');
    } else if (engine === 'localServer') {
      await lookUpLocalServer();
    }
    if (liveErrorShown) setStatus('');
    liveErrorShown = false;
  } catch (error) {
    setStatus(`Couldn't load voices: ${error.message}`, true);
    liveErrorShown = true;
  }
}

// Asks the local server for its voices and models. Servers that don't list them leave the lists empty.
async function lookUpLocalServer() {
  localLookup?.abort();
  const lookup = new AbortController();
  localLookup = lookup;
  const { voices, models } = await loadLocalServerLists(settings.localServer, { signal: lookup.signal });
  if (localLookup !== lookup) return; // a later lookup (another address or key) replaced this one
  localLookup = null;
  sources.live.localServer = voices;
  fillVoices('localServer');
  $('#local-models').replaceChildren(...models.map((id) => new Option(id, id)));
}

// --- Download size and memory of the in-browser models (models.json "local") ---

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
const capitalised = (text) => `${text[0].toUpperCase()}${text.slice(1)}`;

function renderLocalSpecs() {
  const local = sources.models.local || {};
  for (const engine of ['kokoro', 'supertonic']) {
    const device = deviceFor(settings, engine, webGpu);
    const size = local[engine]?.[device];
    if (!size) continue;
    const where = device === 'webgpu' ? 'WebGPU' : 'CPU';
    const auto = settings[engine].device === 'auto' ? ` (Auto uses ${where} on this computer)` : '';
    fillSpecs($(`#${engine}-specs`), [
      ['Download', `${size.downloadMB} MB, the ${where} model${auto}`],
      ['Memory', `About ${size.memoryMB} MB ${PEAK}`],
      ['Model', `${capitalised(local[engine].parameters)} parameters`],
    ]);
  }
  const kitten = local.kitten;
  const weights = weightChoices('kitten', settings);
  if (weights) {
    // Kitten TTS 2: the files of the model, language and weights chosen (kitten2-catalog.js).
    const language = languageChoices('kitten', settings).find((choice) => choice.value === savedLanguage(settings, 'kitten'));
    const chosen = weights.find((choice) => choice.value === savedWeights(settings, 'kitten'));
    const rows = [['Download', `${chosen.detail.replace(/ download$/, '')} for ${language.label}, ${chosen.value === 'int4' ? '4-bit' : '8-bit'} weights`]];
    if (language.value === 'ja') rows.push(['Dictionary', 'Comes with Narro; about 120 MB more memory while reading Japanese']);
    fillSpecs($('#kitten-specs'), rows);
  } else if (kitten?.downloadMB) {
    fillSpecs($('#kitten-specs'), [
      ['Download', `${kitten.downloadMB} MB, all 8 voices`],
      ['Memory', `About ${kitten.memoryMB} MB ${PEAK}`],
      ['Model', `${capitalised(kitten.parameters)} parameters`],
    ]);
  }
  const voice = local.piper?.[settings.piper.voice];
  fillSpecs($('#piper-specs'), voice ? [
    ['Download', `${voice.downloadMB} MB for this voice`],
    ['Memory', `About ${voice.memoryMB} MB ${PEAK}`],
  ] : []);
}

// Auto runs Kokoro and Supertonic on WebGPU when the browser offers an adapter, as the voice worker
// decides (local-worker.js useWebGpu), so the sizes shown are the ones that will download.
async function detectWebGpu() {
  const timeout = new Promise((resolve) => setTimeout(resolve, 1000, null));
  webGpu = 'gpu' in navigator && !!(await Promise.race([navigator.gpu.requestAdapter().catch(() => null), timeout]));
}

async function loadModels() {
  try {
    const res = await fetch(chrome.runtime.getURL('models.json'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (error) {
    setStatus(`Couldn't load models.json: ${error.message}`, true);
    return {};
  }
}

// --- When an in-browser voice unloads its model ---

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
let keyProblemShown = false; // whether the status line says why the keys couldn't be read
const keyEdits = new Map(); // secret id → { value, timer, at }: typed here, not yet sent
const keyWrites = new Map(); // secret id → the save on its way

// Whether the key under `id` is being edited here, so a read mustn't replace what the field shows.
const editing = (id) => keyEdits.has(id) || keyWrites.has(id);
const keyInputs = () => $$('.secret input[data-key]');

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
  // Locked keys are explained under API keys and in each key field; any other reason goes here, and
  // is cleared once the keys can be read again.
  const problem = blocked === 'locked' ? '' : blocked;
  if (problem) setStatus(problem, true);
  else if (keyProblemShown) setStatus('');
  keyProblemShown = !!problem;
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
    input.placeholder = locked ? 'Locked. Unlock your keys under API keys.' : input.dataset.placeholder;
    input.title = problem;
  }
}

// Where a saved server's key would be sent, by the page's settings (null: not a server's key; '' for
// a server whose address isn't one Narro can reach).
const serverKeyAt = (id, from = settings) => (isServerKey(id) ? serverEndpoints(from).get(id) ?? '' : null);
const isServerKey = (id) => !ENGINE_SECRET_IDS.includes(id);

// Saves a key field's value, a moment after typing stops (or `now`). The key's name is taken when
// the field is edited: a local server key typed just before switching servers stays with the server
// it was typed for. So is the address it's for (`at`): it's saved only while its server is still
// there, so a key typed just before a restore or Chrome sync moved its server never goes with it.
function saveKey(path, value, { now = false } = {}) {
  const id = keyIdFor(path);
  if (!id) return Promise.resolve();
  clearTimeout(keyEdits.get(id)?.timer);
  keyEdits.set(id, { value, at: serverKeyAt(id), timer: now ? null : setTimeout(() => sendKey(id), 300) });
  return now ? sendKey(id) : Promise.resolve();
}

// The person moved the server in use here (its address field): a key typed for it goes with it, as a
// saved key does.
function keyEditsFollow() {
  const id = secretIdFor(settings, 'localServer');
  const edit = id && keyEdits.get(id);
  if (edit) edit.at = serverKeyAt(id);
}

// A key typed here for a server that a change made elsewhere has moved or deleted: dropped, and its
// field emptied, before anything could send it to the new address.
function dropMovedKeyEdits(before, after) {
  const moved = [];
  for (const [id, edit] of keyEdits) {
    if (edit.at === null || serverKeyAt(id, after) === edit.at) continue;
    clearTimeout(edit.timer);
    keyEdits.delete(id);
    moved.push(id);
  }
  if (!moved.length) return;
  const inUse = secretIdFor(before, 'localServer');
  if (moved.includes(inUse)) after.localServer.apiKey = '';
  setStatus("A server's address changed elsewhere (a restore or Chrome sync) before its API key was saved. Enter the key again for the server as it is now.", true);
}

// A saved server's key is stored only if the stored settings still put its server where it was typed
// for, checked in the same hold as the write (settings.js updateSettingsAndKeys, which reads them as
// this page does: over the defaults). This page's own edits not yet saved go first, so an address
// changed here counts.
async function storeServerKey(id, { value, at }) {
  if (saveTimer !== null) await persistNow();
  const { stored } = await updateSettingsAndKeys((now) => (serverKeyAt(id, now) === at ? { set: { [id]: value } } : undefined));
  if (!stored.includes(id)) {
    setStatus("A server's address changed elsewhere (a restore or Chrome sync) before its API key was saved. Enter the key again for the server as it is now.", true);
  }
}

function sendKey(id) {
  const edit = keyEdits.get(id);
  if (!edit) return keyWrites.get(id) ?? Promise.resolve();
  clearTimeout(edit.timer);
  keyEdits.delete(id);
  const write = (edit.at === null ? secrets.set(id, edit.value) : storeServerKey(id, edit))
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
// A server's key stays only while it's the same saved server at the same endpoint: a restore or sync
// that moves the server elsewhere has forgotten its key (settings.js updateSettingsAndKeys).
function keepKeys(from, to) {
  for (const engine of ENGINE_SECRET_IDS) to[engine].apiKey = from[engine]?.apiKey ?? '';
  const sameServer = secretIdFor(from, 'localServer') === secretIdFor(to, 'localServer')
    && serverEndpoint(from.localServer?.baseUrl) === serverEndpoint(to.localServer?.baseUrl);
  to.localServer.apiKey = sameServer ? from.localServer?.apiKey ?? '' : '';
}

// The vault's status, from the key controls: the fields follow it. A lock empties them (the page
// holds no key while locked); an unlock, a reset or another mode reads them again.
async function followKeyStatus(status, reason, previous) {
  keyStatus = status;
  showKeyState();
  renderSavedKeys();
  const changed = !previous || previous.locked !== status.locked || previous.mode !== status.mode || reason === 'reset';
  if (changed) {
    await loadKeys();
    if (!status.locked) loadLiveLists();
  }
}

// Every saved key, by service, never shown: Saved or Not set, with Delete.
async function renderSavedKeys() {
  let state;
  try {
    state = await secrets.state();
  } catch {
    state = { unreadable: true, ids: null };
  }
  const badge = $('#tab-keys .badge');
  if (badge) {
    badge.hidden = !state.locked;
    badge.textContent = 'Locked';
  }
  const rows = [
    ...ENGINE_SECRET_IDS.map((id) => ({ id, name: ENGINE_NAMES[id], kind: '' })),
    ...(settings.localServerProfiles || []).map((profile) => ({ id: profileSecretId(profile.id), name: profileLabel(profile), kind: 'Your server' })),
  ];
  $('#saved-keys').replaceChildren(...rows.map(({ id, name, kind }) => {
    const row = document.createElement('tr');
    const service = document.createElement('td');
    service.textContent = name;
    if (kind) {
      const sub = document.createElement('span');
      sub.className = 'sub';
      sub.textContent = kind;
      service.append(sub);
    }
    const saved = !!state.ids?.includes(id);
    const value = document.createElement('td');
    const dot = document.createElement('span');
    dot.className = `status-dot${saved ? '' : ' none'}`;
    dot.textContent = state.locked ? 'Locked' : state.unreadable ? "Can't be read" : saved ? 'Saved' : 'Not set';
    value.append(dot);
    const actions = document.createElement('td');
    actions.className = 'act';
    if (saved) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn small';
      remove.textContent = 'Delete';
      remove.setAttribute('aria-label', `Delete the ${name} API key`);
      remove.addEventListener('click', () => deleteKey(id, name));
      actions.append(remove);
    }
    row.append(service, value, actions);
    return row;
  }));
}

async function deleteKey(id, name) {
  if (!confirm(`Delete your ${name} API key? Narro can't use it until you enter it again.`)) return;
  // A key typed for it and not yet sent would be saved again after the delete: drop it, and let a
  // save already on its way land first.
  clearTimeout(keyEdits.get(id)?.timer);
  keyEdits.delete(id);
  await keyWrites.get(id);
  try {
    await secrets.delete(id);
    $('#saved-keys-status').textContent = `${name} API key deleted.`;
  } catch (error) {
    $('#saved-keys-status').textContent = `Couldn't delete the ${name} API key: ${error.message}`;
  }
  await loadKeys();
  renderSavedKeys();
}

// --- Saved servers (profiles) ---

// `typingName`: called while the name is being typed, so the field itself is left alone.
function fillProfiles({ typingName = false } = {}) {
  const profiles = settings.localServerProfiles;
  const select = $('#local-profile');
  select.replaceChildren(...profiles.map((profile) => new Option(profileLabel(profile), profile.id)));
  select.value = settings.activeLocalProfile;
  if (!typingName) $('#local-profile-name').value = activeProfile(settings)?.name ?? '';
  $('#local-delete').disabled = profiles.length < 2;
  fillServerCost();
}

// --- What a saved server costs (local-profiles.js): the reader's word, for the address it's at ---

function setCostStatus(text, isError = false) {
  $('#local-cost-status').textContent = text;
  $('#local-cost-status').classList.toggle('error', isError);
}

// The Cost dropdown shows what the saved server in use was said to cost at its address now.
function fillServerCost() {
  const select = $('#local-cost');
  const profile = activeProfile(settings);
  const cost = declaredCost(profile);
  if (select.value !== cost) select.value = cost;
  select.disabled = !profile;
}

function chooseServerCost(cost) {
  updateActiveProfile(settings);
  const profile = activeProfile(settings);
  if (!profile || !setServerCost(profile, cost)) {
    setCostStatus('Enter the server\'s address, starting with http:// or https://, before marking it free.', true);
    fillServerCost();
    return;
  }
  setCostStatus('');
  fillServerCost();
  scheduleSave();
}

// Whether a "free" this page showed for the server in use is gone from the stored settings because
// its address changed elsewhere (another tab, a restore, Chrome sync), even before this page's
// choice was saved.
function freeDropped(before, after) {
  const was = activeProfile(before);
  const now = activeProfile(after);
  return !!was && !!now && was.id === now.id && declaredCost(was) === 'free' && declaredCost(now) !== 'free'
    && serverEndpoint(was.baseUrl) !== serverEndpoint(now.baseUrl);
}

// After the server in use changes as a whole (switched, added, deleted, or changed elsewhere):
// its fields, its voice and model lists, and the profile list.
function showLocalServer() {
  sources.live.localServer = [];
  $('#local-models').replaceChildren();
  refreshInputs();
  fillVoices('localServer');
  fillProfiles();
  setTestStatus('');
  setCostStatus('');
  $('#local-test-play').hidden = true;
  renderSavedKeys();
  if (settings.engine === 'localServer') lookUpLocalServer();
}

async function useProfile(id) {
  if (!switchProfile(settings, id)) return;
  // Never the last server's key with this server's address, even for a moment.
  settings.localServer.apiKey = '';
  await loadKeys();
  showLocalServer();
  await persistNow();
  if (settings.engine !== 'localServer') return;
  const { granted, message } = await requestEngineAccess(settings, 'localServer');
  if (!granted) setStatus(message, true);
}

async function addServer() {
  const from = secretIdFor(settings, 'localServer');
  // The copy uses the same server, so it gets the same key, as typed so far.
  await saveKeysNow();
  const profile = addProfile(settings);
  const to = profileSecretId(profile.id);
  // Saved with a copy of its key, in one change, so the key never exists without its server. While
  // the keys are locked (or can't be read) it starts without one.
  await persistNow((s) => (s.localServerProfiles.some((p) => p.id === profile.id) ? { copy: [[from, to]] } : {}))
    .catch((error) => {
      if (error.code !== 'locked' && error.code !== 'unreadable') setStatus(`Couldn't copy the API key: ${error.message}`, true);
      return persistNow();
    });
  await loadKeys();
  showLocalServer();
  $('#local-profile-name').focus();
  $('#local-profile-name').select();
}

async function deleteServer() {
  const profile = activeProfile(settings);
  if (!profile || settings.localServerProfiles.length < 2) return;
  if (!confirm(`Delete the server "${profileLabel(profile)}" from the list?`)) return;
  const id = profileSecretId(profile.id);
  // A key typed for it and not yet sent goes with it.
  clearTimeout(keyEdits.get(id)?.timer);
  keyEdits.delete(id);
  deleteProfile(settings, profile.id);
  settings.localServer.apiKey = '';
  showLocalServer();
  // Deleted with its key, in one change (unless it's the last server left there). While the keys are
  // locked, the key is never given out again and the next unlock removes it.
  const gone = (s) => !s.localServerProfiles.some((p) => p.id === profile.id);
  await persistNow((s) => (gone(s) ? { forget: [id] } : {}))
    .catch(() => persistNow()); // keys that can't be read: an unlock drops the key of a server that's gone
  await loadKeys();
}

// --- Testing the local server ---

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
  const { granted } = await requestEngineAccess(settings, 'localServer', { beforeAsk: persistNow });
  if (!granted) {
    setTestStatus(`Narro needs access to ${serviceName(settings, 'localServer')} to test it.`, true);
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
  lookUpLocalServer(); // with access granted, its voices and models can be listed
  // After a long wait the browser may no longer let the page play sound by itself.
  new Audio(sampleUrl).play().catch(() => {
    setTestStatus('The server works.');
    $('#local-test-play').hidden = false;
  });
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
    const item = document.createElement('div');
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.append(...content);
    item.append(dt, dd);
    list.append(item);
  };
  for (const { label, keys } of PAGE_SHORTCUTS) row(label, keyCaps(shortcutKeys(keys, mac)));
  row('Jump to a sentence', keyCaps([...shortcutKeys('Alt', mac), { label: 'Click', name: 'Mouse click' }]));
  // Chrome's shortcuts work everywhere, so they're only listed once someone has set one.
  for (const [name, label] of CHROME_SHORTCUTS) {
    const keys = shortcutKeys(assigned[name], mac);
    if (keys.length) row(label, keyCaps(keys));
  }
}

// --- Saving, and following changes made elsewhere ---

// Every save goes through here, so the active saved server always follows the server in use. Only
// what was edited on this page is saved (settings.js settingsCopy), under the settings lock: a setting
// changed elsewhere since the page took the settings is never written back, however long it's open.
let saveTimer = null;
let copy = null; // the settings as this page last took them from storage (settingsCopy)
// Settings as text, with keys in a fixed order, to tell whether a change moved anything.
const canonical = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

// The page's settings with the engine as stored: only choosing an engine saves it (engine-choice.js),
// so the engine the page shows is never an edit of its own, to save or to keep.
const asEdited = () => ({ ...settings, engine: copy.base.engine });

// `keys(settings)`: API keys to change with the settings, in the same change (settings.js
// saveSettingsChanges): a deleted server's key forgotten, an added one's copied.
function persistNow(keys) {
  // A save due just after midnight, before the page has noticed the new day, catches up first, so it
  // never writes back a model that has just shut down.
  newDay?.check();
  clearTimeout(saveTimer);
  saveTimer = null;
  updateActiveProfile(settings);
  return copy.save(asEdited(), typeof keys === 'function' ? keys : undefined);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => persistNow(), 250);
}

// Puts the settings into the page's fields, changing only those that differ (and no key field
// being edited).
function refreshInputs() {
  fillModelIdle(); // its choices first, in case the saved wait isn't one of them
  for (const el of $$('[data-key]')) {
    if (el.dataset.key.endsWith('.apiKey')) continue;
    const value = getPath(settings, el.dataset.key);
    // The field being typed in keeps what's typed, a space at the end included.
    if (el === document.activeElement && el.type !== 'checkbox' && el.value.trim() === String(value ?? '')) continue;
    if (el.type === 'checkbox') {
      if (el.checked !== !!value) el.checked = !!value;
    } else if (el.value !== String(value ?? '')) {
      el.value = value ?? '';
    }
  }
  refreshKeyInputs();
  $('#rate-out').textContent = rateText(settings.rate);
  updateRangeFill($('input[type=range][data-key=rate]'));
}

// Everything drawn from the settings.
function renderAll() {
  fillAllChoices();
  refreshInputs();
  fillProfiles();
  updateStyleField();
  renderLocalSpecs();
  renderCards();
}

// The server in use, as far as this page shows it: which saved server, and where it is.
const serverShown = (s) => JSON.stringify([s.activeLocalProfile, s.localServer?.baseUrl, s.localServer?.model, s.localServer?.voice, s.localServer?.voices]);
let drawn = false; // whether the page has drawn its settings yet (init)

// Every change to the stored settings (the popup's voice or speed, the player, another settings tab,
// an engine chosen and saved, a restore, Chrome sync), this page's own saves included, in the order
// they're made: the page takes it, keeping what's been edited here and not yet saved
// (settings.js settingsCopy), and the engine as stored. Followed from the moment the page has its copy
// of the settings, so nothing that lands while the page starts is missed; drawn once it's drawn.
function followOtherChanges() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !('settings' in changes)) return;
    const shown = settings;
    const next = copy.take(changes.settings.newValue, asEdited());
    // Settings saved by a version of Narro without saved servers get theirs, as on opening.
    if (syncProfiles(next)) scheduleSave();
    dropMovedKeyEdits(shown, next);
    const costDropped = freeDropped(shown, next);
    keepKeys(shown, next);
    settings = next;
    if (!drawn || canonical(withoutSecrets(shown)) === canonical(withoutSecrets(next))) return; // nothing new
    renderAll();
    if (settings.engine !== shown.engine) showEngine();
    if (serverShown(settings) !== serverShown(shown)) {
      loadKeys();
      showLocalServer();
    } else {
      renderSavedKeys();
    }
    if (costDropped) setCostStatus('This server\'s address changed elsewhere, so its cost is Unknown again. Choose Free again if it runs free at its new address.');
    $('#voice-dialog').dispatchEvent(new Event('refresh'));
    for (const id of mounted) document.getElementById(`section-${id}`)?.dispatchEvent(new Event('refresh'));
  });
}

// --- The voice chooser (voice-picker.js), the popup's, here for the player's voice line ---

let chooserOpen = false;
async function openChooser() {
  const dialog = $('#voice-dialog');
  if (chooserOpen || dialog.open) return;
  chooserOpen = true;
  showSection('voices');
  try {
    await openVoicePicker(dialog, {
      getSettings: () => settings,
      getSources: () => ({ ...sources, today }),
      loadLive: () => loadLiveLists(),
      async choose(change) {
        applyChoice(settings, change, sources);
        renderAll();
        await persistNow();
      },
      openSettings: (section) => showSection(section || 'voices'),
      opener: document.getElementById('tab-voices'),
    });
  } finally {
    chooserOpen = false;
  }
}

// Each field marked data-key edits the setting at that path.
function bindFields() {
  for (const el of $$('[data-key]')) {
    const key = el.dataset.key;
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
        $('#rate-out').textContent = rateText(v);
        updateRangeFill(el);
      }
      if (key === 'openai.model' || key === 'openrouter.model') {
        const engine = key.split('.')[0];
        chooseModel(settings, engine, v, sources); // keeps the voice if the new model has it
        fillVoices(engine);
        updateStyleField();
      }
      if (key === 'supertonic.language') fillVoices('supertonic');
      if (key === 'localServer.voices') fillVoices('localServer');
      if (key.startsWith('localServer.')) {
        const wasFree = declaredCost(activeProfile(settings)) === 'free';
        updateActiveProfile(settings); // a free said for the old address goes with it
        fillProfiles();
        if (key === 'localServer.baseUrl') keyEditsFollow();
        if (wasFree && declaredCost(activeProfile(settings)) !== 'free') {
          setCostStatus('The address changed, so this server\'s cost is Unknown again. Choose Free again if it runs free at this address.');
        }
      }
      if (/\.(model|device)$|^piper\.voice$/.test(key)) {
        renderLocalSpecs();
        renderCards(); // the price, or the download, may change with it
      }
      scheduleSave();
    });
    // Leaving a key field sends what was typed at once.
    if (key.endsWith('.apiKey')) el.addEventListener('change', () => sendKey(keyIdFor(key)));
    // Refresh the lists once a key or server address is entered.
    if (/apiKey|baseUrl/.test(key)) el.addEventListener('change', loadLiveLists);
  }
}

async function init() {
  buildTabs();
  showSection(sectionFromHash(location.hash, sections), { updateHash: false });
  // Only a link to a section changes it: the skip link (#content) and others leave it as it is.
  window.addEventListener('hashchange', () => {
    const id = location.hash.replace(/^#/, '');
    if (sections.some((section) => section.id === id)) showSection(id, { updateHash: false });
  });
  followSectionRequests();

  // Styled dropdowns over the native selects; they follow the options and values set below.
  enhanceSelects(document);
  settings = await getSettingsForOptions();
  copy = settingsCopy(settings);
  followOtherChanges();
  settingsLoaded();
  await loadKeys();
  // Keys changed elsewhere (another tab, the popup unlocking them, a lock, a reset): show them,
  // except one being typed here.
  try {
    secrets.onChange(() => {
      loadKeys();
      renderSavedKeys();
    });
  } catch {} // not one of Narro's pages: there are no keys to follow

  sources.models = await loadModels();
  const shownFor = new Date();
  today = shownFor;
  buildCards();
  renderAll();
  drawn = true;
  addRevealButtons(document);
  showKeyState();
  bindFields();
  bindKittenChoices();

  // How keys are kept (key-storage.js), over the key store (key-vault-adapter.js).
  const vault = await keyVaultAdapter().catch(() => null);
  setUpKeyStorage($('#key-storage'), vault && {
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
  }, { onStatus: followKeyStatus });
  renderSavedKeys();

  $('#local-test').onclick = testLocalServer;
  $('#local-test-play').onclick = () => sampleUrl && new Audio(sampleUrl).play().catch(() => {});
  $('#local-profile').onchange = () => useProfile($('#local-profile').value);
  $('#local-cost').onchange = () => chooseServerCost($('#local-cost').value);
  $('#local-add').onclick = addServer;
  $('#local-delete').onclick = deleteServer;
  $('#local-profile-name').addEventListener('input', () => {
    renameProfile(settings, settings.activeLocalProfile, $('#local-profile-name').value);
    fillProfiles({ typingName: true });
    renderSavedKeys();
    scheduleSave();
  });
  newDay = watchForNewDay(followDate, { shownFor });

  setUpNowReading($('#now'), { compact: true, onError: (text) => setStatus(text, true) });
  renderShortcuts();
  $('#change-shortcuts').onclick = () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });

  showEngine();
  // The download sizes shown depend on whether this browser offers WebGPU; check without holding up the page.
  detectWebGpu().then(() => {
    renderLocalSpecs();
    renderCards();
  });
  // The player's voice line asks for the voice chooser (voice-picker-request.js): it opens here, on
  // the main voice, whether this page was open already or opened for it.
  followVoicePickerRequests(chrome.storage.session, chrome.storage.onChanged, openChooser).catch(() => {});
}

// The toolbar popup used to be this page with ?popup; it has its own page now.
if (new URLSearchParams(location.search).has('popup')) location.replace('popup.html');
else init();
