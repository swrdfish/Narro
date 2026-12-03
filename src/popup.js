// The toolbar popup: read the selection or the page, control whatever is reading, and choose the
// voice, saved server and speed. Engines, keys and everything set once are on the settings page.
//
// Every change is saved with updateSettings, one field at a time, so a settings page open in a tab
// isn't overwritten. The popup follows changes made anywhere: settings, the reading state and the keys.

import { getSettings, updateSettings, bringUpToDate } from './settings.js';
import { secrets, secretIdFor, SecretsLockedError } from './secrets.js';
import { keyVaultAdapter } from './key-vault-adapter.js';
import { setUpKeyUnlock } from './key-unlock.js';
import { watchForNewDay } from './new-day.js';
import { setUpNowReading } from './now-reading.js';
import { openVoicePicker } from './voice-picker.js';
import {
  describeVoice, chooseVoice, chooseModel, loadElevenLabsVoices, loadOpenRouterModels, loadSystemVoices, loadLocalServerLists,
} from './voice-lists.js';
import { CLOUD_ENGINES, ENGINE_NAMES } from './engine-info.js';
import { requestEngineAccess, hasEngineAccess, serviceName } from './engine-access.js';
import { switchProfile, syncProfiles, updateActiveProfile, profileLabel } from './local-profiles.js';
import { OPEN_SECTION_KEY } from './settings-sections.js';
import { shortcutKeys } from './shortcuts.js';
import { enhanceSelect } from './select.js';
import { icon, updateRangeFill, rateText, clampRate, readingTime } from './ui.js';

const $ = (selector) => document.querySelector(selector);
let settings;
let activeTab = null;
let readerState = null;
const sources = { models: {}, live: {} };
let unlock = null;
// The day the popup shows models and prices for; it follows the date while the popup is open.
let today = new Date();
let newDay = null;
const currentSources = () => ({ ...sources, today });

// Whether unlocking would help the voice in use, so the popup offers it. Cloud voices always need a
// key; a local server only if one is saved for it (or might be: the vault can't always tell).
function unlockHelps(status) {
  if (CLOUD_ENGINES.has(settings.engine)) return true;
  if (settings.engine !== 'localServer') return false;
  const id = secretIdFor(settings, 'localServer');
  return status?.savedIds ? status.savedIds.includes(id) : !!status?.hasKeys;
}

// --- Messages: the status line, and a banner with the way out of a problem ---

function setStatus(text, isError = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('error', isError);
}

/** Shows what went wrong, with buttons for what can be done about it: [{ label, run, primary }]. */
function showNotice(text, actions = []) {
  $('#notice').hidden = false;
  $('#notice-icon').innerHTML = icon('warn');
  $('#notice-text').textContent = text;
  $('#notice-actions').replaceChildren(...actions.map(({ label, run, primary }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = primary ? 'btn small primary' : 'btn small';
    button.textContent = label;
    button.addEventListener('click', run);
    return button;
  }));
}

function clearNotice() {
  $('#notice').hidden = true;
  $('#notice-actions').replaceChildren();
}

async function openSettings(section) {
  if (section) await chrome.storage.session.set({ [OPEN_SECTION_KEY]: section }).catch(() => {});
  chrome.runtime.openOptionsPage();
  window.close();
}

// --- The page in the active tab ---

// Pages Chrome keeps extensions out of.
const RESTRICTED = /^(chrome|edge|about|chrome-extension|chrome-search|devtools|view-source):|^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/;
const canRead = (tab) => !!tab && tab.id != null && !RESTRICTED.test(tab.url || '');

// Words in the text selected on the active tab, or 0. Opening the popup lets Narro look at that tab.
async function selectedWords(tab) {
  if (!canRead(tab)) return 0;
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const text = getSelection()?.toString().trim() || '';
        return text ? text.split(/\s+/).length : 0;
      },
    });
    return Number.isInteger(frame?.result) ? frame.result : 0;
  } catch {
    return 0;
  }
}

let words = 0;
function renderReadActions() {
  const selection = words > 0;
  $('#read').innerHTML = `${icon('play')} ${selection ? 'Read selection' : 'Read this page'}`;
  $('#read').title = selection ? 'Read the text selected on the page. Clear the selection to read the whole page.' : '';
  $('#selection-note').hidden = !selection;
  if (selection) {
    $('#selection-note').innerHTML = `${icon('check')} <span>${words} word${words === 1 ? '' : 's'} selected · ${readingTime(words, settings.rate)}</span>`;
  }
  $('#read-page').hidden = !selection;
  $('#read-row').classList.toggle('single', !selection);
  // While this tab is the one reading, "Now reading" is its control.
  $('#read-actions').hidden = !!readerState && readerState.tabId === activeTab?.id;
}

// Checks everything reading needs, offering the way out of anything missing, then starts.
async function startOnPage(mode) {
  clearNotice();
  setStatus('');
  if (!canRead(activeTab)) {
    showNotice("Chrome doesn't let extensions read this page. Open an ordinary web page and try again.");
    return;
  }
  const engine = settings.engine;
  // A voice that needs a locked key can't read. (A local server without a key reads as usual.)
  if (unlock?.isLocked() && unlockHelps(unlock.status())) {
    setStatus('Unlock your API keys to read with this voice.', true);
    unlock.focus();
    return;
  }
  if (CLOUD_ENGINES.has(engine)) {
    let key = '';
    try {
      key = await secrets.get(secretIdFor(settings, engine));
    } catch (error) {
      if (error instanceof SecretsLockedError) {
        await unlock?.refresh('external');
        setStatus('Unlock your API keys to read with this voice.', true);
        unlock?.focus();
      } else {
        showNotice(error.message, [{ label: 'Open API keys', run: () => openSettings('keys'), primary: true }]);
      }
      return;
    }
    if (!key) {
      showNotice(`${ENGINE_NAMES[engine]} needs an API key before it can read.`, [
        { label: 'Add it in Settings', run: () => openSettings('voices'), primary: true },
      ]);
      return;
    }
  }
  const access = await requestEngineAccess(settings, engine);
  if (!access.granted) {
    showAccessNotice(access.message, () => startOnPage(mode));
    return;
  }
  const reply = await chrome.runtime.sendMessage({ type: 'start-reading', tabId: activeTab.id, mode }).catch((error) => ({ error: error.message }));
  if (reply?.error) {
    const blocked = /cannot access|cannot be scripted|extensions gallery/i.test(reply.error);
    showNotice(blocked ? "Chrome doesn't let extensions read this page. Open an ordinary web page and try again." : reply.error);
    return;
  }
  window.close();
}

function showAccessNotice(message, retry) {
  showNotice(message, [{
    label: 'Allow access',
    primary: true,
    run: async () => {
      const access = await requestEngineAccess(settings, settings.engine);
      if (!access.granted) showAccessNotice(access.message, retry);
      else {
        clearNotice();
        retry?.();
      }
    },
  }]);
}

// Problems worth saying as soon as the popup opens: a cloud voice without a key, or without access.
async function checkVoiceReady() {
  const engine = settings.engine;
  if (CLOUD_ENGINES.has(engine) && !unlock?.isLocked()) {
    const key = await secrets.get(engine).catch(() => null);
    if (key === '') {
      showNotice(`${ENGINE_NAMES[engine]} needs an API key before it can read.`, [
        { label: 'Add it in Settings', run: () => openSettings('voices'), primary: true },
      ]);
      return;
    }
  }
  if (!(await hasEngineAccess(settings, engine))) {
    showAccessNotice(`Narro needs access to ${serviceName(settings, engine)} to use this voice.`);
  }
}

// --- Voice, saved server and speed ---

function renderVoice() {
  const about = describeVoice(settings, currentSources());
  $('#voice-icon').innerHTML = icon(about.icon);
  $('#voice-name').textContent = about.name;
  $('#voice-detail').textContent = about.detail;
}

function renderServer() {
  const profiles = settings.localServerProfiles ?? [];
  // The list only matters once there's a choice.
  const show = settings.engine === 'localServer' && profiles.length > 1;
  $('#server-field').hidden = !show;
  if (!show) return;
  const select = $('#server');
  select.replaceChildren(...profiles.map((profile) => new Option(profileLabel(profile), profile.id)));
  select.value = settings.activeLocalProfile;
}

let rateTimer = null;
let rateEditing = false;
function renderRate() {
  const range = $('#rate');
  if (!rateEditing) range.value = String(settings.rate);
  const rate = Number(range.value);
  $('#rate-out').textContent = rateText(rate);
  range.setAttribute('aria-valuetext', `${rate.toFixed(1)} times`);
  updateRangeFill(range);
  for (const chip of document.querySelectorAll('[data-preset]')) chip.setAttribute('aria-pressed', String(Math.abs(Number(chip.dataset.preset) - rate) < 0.01));
}

function setRate(value, { now = false } = {}) {
  const rate = clampRate(value);
  $('#rate').value = String(rate);
  rateEditing = true;
  renderRate();
  if (activeTab && words) renderReadActions();
  clearTimeout(rateTimer);
  const save = () => {
    rateTimer = null;
    updateSettings((s) => { s.rate = rate; })
      .catch((error) => setStatus(`Couldn't save the speed: ${error.message}`, true))
      .finally(() => { rateEditing = false; });
  };
  if (now) save();
  else rateTimer = setTimeout(save, 150);
}

function renderFoot(mac) {
  const local = settings.engine === 'localServer';
  if (local) {
    $('#foot-hint').textContent = 'Servers are added in Settings';
    $('#settings-link').textContent = 'Manage servers';
  } else {
    const keys = shortcutKeys('Alt', mac).map((key) => key.label).join('');
    $('#foot-hint').textContent = `${keys} + click a sentence to jump`;
    $('#settings-link').textContent = 'All settings';
  }
}

function render() {
  unlock?.render(); // whether the voice in use needs the keys unlocked
  renderVoice();
  renderServer();
  renderRate();
  renderReadActions();
  renderFoot(isMac);
}

// --- Lists from a provider or the browser, for the voice chooser ---

async function loadLive(engine) {
  if (engine === 'elevenlabs') {
    const key = await secrets.get('elevenlabs').catch(() => '');
    if (key) sources.live.elevenlabs = await loadElevenLabsVoices(key);
  } else if (engine === 'openrouter') {
    sources.live.openrouter = await loadOpenRouterModels();
  } else if (engine === 'system') {
    sources.live.system = await loadSystemVoices();
  } else if (engine === 'localServer') {
    const apiKey = await secrets.get(secretIdFor(settings, 'localServer')).catch(() => '');
    sources.live.localServer = (await loadLocalServerLists({ ...settings.localServer, apiKey })).voices;
  }
  renderVoice();
}

async function save(change) {
  newDay?.check(); // a change made just after midnight is made to today's choices
  try {
    await updateSettings(change);
    settings = await getSettings();
    render();
  } catch (error) {
    setStatus(`Couldn't save: ${error.message}`, true);
  }
}

function chooseFromPicker({ voice, model, language }) {
  return save((s) => {
    if (voice !== undefined) chooseVoice(s, s.engine, voice);
    if (model !== undefined) chooseModel(s, s.engine, model, sources);
    if (language !== undefined && s.engine === 'supertonic') s.supertonic.language = language;
    if (s.engine === 'localServer') updateActiveProfile(s);
    bringUpToDate(s); // never a model that has shut down, even one chosen as it did
  });
}

async function useServer(id) {
  await save((s) => {
    syncProfiles(s);
    switchProfile(s, id);
  });
  sources.live.localServer = [];
  renderVoice();
  // Chrome may need to let Narro reach the new server's address; the popup can close while it asks.
  const access = await requestEngineAccess(settings, 'localServer');
  if (!access.granted) showAccessNotice(access.message);
  loadLive('localServer').catch(() => {});
}

// --- Start ---

let isMac = false;

async function init() {
  today = new Date();
  settings = await getSettings();
  isMac = (await chrome.runtime.getPlatformInfo().catch(() => ({}))).os === 'mac';
  $('#settings').innerHTML = icon('gear');
  $('#voice-chevron').innerHTML = icon('down');
  enhanceSelect($('#server'));

  const modelsLoad = fetch(chrome.runtime.getURL('models.json')).then((res) => (res.ok ? res.json() : {})).catch(() => ({}));
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  sources.models = await modelsLoad;

  // Locked keys (key-vault-adapter.js): only unlocking is offered here; the rest is under API keys.
  const vault = await keyVaultAdapter();
  unlock = setUpKeyUnlock($('#unlock'), vault, {
    needsKey: unlockHelps,
    why: () => (settings.engine === 'localServer' ? 'Your server needs its key to read.' : `${ENGINE_NAMES[settings.engine]} needs its key to read.`),
    openSettings: () => openSettings('keys'),
    onStatus: (status, reason) => {
      if (reason === 'unlock') {
        setStatus('Keys unlocked.');
        clearNotice();
        $('#read').focus();
      }
    },
  });
  await unlock.ready;

  setUpNowReading($('#now'), {
    onError: (text) => setStatus(text, true),
    onChange: (state) => {
      readerState = state;
      $('#reading-hint').hidden = !state;
      if (settings) renderReadActions();
    },
  });

  render();

  $('#settings').addEventListener('click', () => openSettings());
  $('#settings-link').addEventListener('click', () => openSettings(settings.engine === 'localServer' ? 'voices' : undefined));
  $('#read').addEventListener('click', () => startOnPage(words > 0 ? 'selection' : 'toggle'));
  $('#read-page').addEventListener('click', () => startOnPage('toggle'));
  $('#pick').addEventListener('click', () => startOnPage('pick'));
  $('#server').addEventListener('change', () => useServer($('#server').value));
  $('#voice').addEventListener('click', () => openVoicePicker($('#voice-dialog'), {
    getSettings: () => settings,
    getSources: currentSources,
    loadLive,
    choose: chooseFromPicker,
    openSettings,
    opener: $('#voice'),
  }));
  $('#rate').addEventListener('input', () => setRate($('#rate').value));
  $('#rate').addEventListener('change', () => setRate($('#rate').value, { now: true }));
  $('#slower').addEventListener('click', () => setRate(Number($('#rate').value) - 0.1));
  $('#faster').addEventListener('click', () => setRate(Number($('#rate').value) + 0.1));
  for (const chip of document.querySelectorAll('[data-preset]')) chip.addEventListener('click', () => setRate(chip.dataset.preset, { now: true }));

  // Changes made anywhere else: the settings page, the player's speed buttons, another popup.
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    settings = bringUpToDate(await getSettings(), today);
    render();
    $('#voice-dialog').dispatchEvent(new Event('refresh'));
  });
  // The date changing while the popup is open: the models still offered and the prices in force.
  newDay = watchForNewDay((day) => {
    today = day;
    bringUpToDate(settings, today);
    render();
    $('#voice-dialog').dispatchEvent(new Event('refresh'));
  }, { shownFor: today });

  words = await selectedWords(activeTab);
  renderReadActions();
  checkVoiceReady().catch(() => {});
  // The voice line names voices that only a provider or the browser can list.
  if (['elevenlabs', 'openrouter', 'system'].includes(settings.engine)) loadLive(settings.engine).catch(() => {});
}

init();
