// The voice chooser of the popup and the settings page: the voices of the engine in use, and its model,
// language and weights where the voices depend on them (Kitten TTS: voice-lists.js), in a dialog, with the 1.8 picker (voice-picker-view.js) for the
// list: search, filters, and a Preview button on each voice, priced as voice-catalog.js and previews.js
// know it. Choosing applies at once (a voice reached with the arrow keys after a short pause, so
// running down the list doesn't start a new sentence for every voice passed). Changing the engine
// itself is done on the settings page.
//
// The contract (unchanged from 1.7's chooser, so the pages that open it need nothing else):
//
//   openVoicePicker(dialog, {
//     getSettings(),              → the settings as they are now (they change while it's open)
//     getSources(),               → { models, live, today } for voice-lists.js
//     loadLive(engine),           → Promise: loads the engine's provider or browser lists into the sources
//     choose({ voice } | { model } | { language } | { weights }),  → Promise: saves the change
//                                 (voice-lists.js applyChoice; weights: Kitten TTS 2's 'int8' or 'int4')
//     openSettings(section),      → opens the settings page at a section ('voices')
//     opener,                     → the element to give the focus back to
//   }) → Promise that settles when the dialog closes.
//
// While it's open, a `refresh` event dispatched on the dialog draws it again from getSettings() and
// getSources(): a page sends one when the settings change elsewhere or the date changes.
//
// Previews go through the background ('preview'), which decides again from the saved settings
// whether one may play by itself, asks before a paid one, and never plays over a reading.

import { modelChoices, languageChoices, weightChoices, describeVoice, savedModel, savedLanguage, savedWeights } from './voice-lists.js';
import { enhanceSelect } from './select.js';
import { icon, fillChoices } from './ui.js';
import { VOICE_FIELD, catalogFor, chosenKey } from './voice-catalog.js';
import { previewChannel } from './voice-picker-host.js';
import { previewPrefs } from './previews.js';
import { createVoicePicker } from './voice-picker-view.js';

const CHOOSE_DELAY = 400;

// The server in use: its voices are the ones the popup's and the page's lists hold.
const activeServer = (settings) => settings.localServerProfiles?.find((p) => p?.id === settings.activeLocalProfile)?.id || 'default';

/** The lists voice-lists.js keeps (sources.live), as voice-catalog.js reads them. */
export function catalogLists(settings, sources = {}, extra = {}) {
  const live = sources.live || {};
  return {
    elevenlabs: (Array.isArray(live.elevenlabs) ? live.elevenlabs : []).map((v) => ({
      voice_id: v.value, name: v.label, labels: v.labels || {}, preview_url: v.sampleUrl,
    })),
    openrouter: live.openrouter || {},
    system: Array.isArray(live.system) ? live.system : [],
    serverVoices: { [activeServer(settings)]: Array.isArray(live.localServer) ? live.localServer : [] },
    ...extra,
  };
}

/** The entries offered: the engine in use's voices (for a server, the server in use's). */
export function chooserEntries(settings, sources = {}, extra = {}) {
  const entries = catalogFor(settings, {
    engines: [settings.engine], models: sources.models || {}, lists: catalogLists(settings, sources, extra), today: sources.today || new Date(),
  });
  return settings.engine === 'localServer' ? entries.filter((e) => e.target.profile === activeServer(settings)) : entries;
}

/** The setting an entry chooses: its voice in the engine's own field. */
export const entryVoice = (entry) => entry?.target?.options?.[VOICE_FIELD[entry.engine]];

// Gemini's voice library, from the background (which holds the key). Only while Gemini is in use.
function loadGeminiLibrary() {
  return chrome.runtime.sendMessage({ type: 'gemini-voices' })
    .then((res) => (Array.isArray(res?.voices) ? res.voices : []), () => []);
}

export function openVoicePicker(dialog, { getSettings, getSources, loadLive, choose, openSettings, opener }) {
  const doc = dialog.ownerDocument;
  dialog.classList.add('voice-dialog');
  dialog.innerHTML = `
    <div class="dialog-head">
      <h2 id="voice-dialog-title">Choose a voice</h2>
      <button type="button" class="icon-btn dialog-close" aria-label="Close">${icon('close')}</button>
    </div>
    <p class="dialog-engine"><span class="dialog-engine-text"></span>
      <button type="button" class="link dialog-change-engine">Change engine in Settings</button></p>
    <div class="dialog-choices" hidden>
      <label class="field dialog-model" hidden><span>Model</span><select></select></label>
      <label class="field dialog-language" hidden><span>Language</span><select></select></label>
      <label class="field dialog-weights" hidden><span>Weights</span><select></select></label>
    </div>
    <div class="dialog-picker"></div>
    <div class="dialog-foot"><button type="button" class="btn primary dialog-done">Done</button></div>`;
  const $ = (selector) => dialog.querySelector(selector);
  const modelSelect = $('.dialog-model select');
  const languageSelect = $('.dialog-language select');
  const weightsSelect = $('.dialog-weights select');
  enhanceSelect(modelSelect);
  enhanceSelect(languageSelect);
  enhanceSelect(weightsSelect);
  let timer = null;
  let pending = null; // { voice, key }
  let loading = true;
  let library = [];

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (!pending) return Promise.resolve();
    const { voice } = pending;
    pending = null;
    return choose({ voice });
  };

  const channel = previewChannel();
  const picker = createVoicePicker($('.dialog-picker'), {
    entries: [], chosen: chosenKey(getSettings()), prefs: previewPrefs(getSettings()), label: 'Voices', note: 'Loading voices…',
    onChoose(entry) {
      pending = { voice: entryVoice(entry), key: entry.key };
      clearTimeout(timer);
      if (pointer) flush();
      else timer = setTimeout(flush, CHOOSE_DELAY);
      pointer = false;
    },
    onPreview: channel.play,
    onStopPreview: channel.stop,
    onPreviewSettings: async () => {
      await flush();
      dialog.close();
      openSettings('voices');
    },
  });
  const offEnded = channel.onEnded(() => picker.previewEnded());

  function renderHead() {
    const settings = getSettings();
    const sources = getSources();
    $('.dialog-engine-text').textContent = describeVoice(settings, sources).detail;
    const models = modelChoices(settings.engine, settings, sources);
    $('.dialog-model').hidden = !models;
    if (models) fillChoices(modelSelect, models, savedModel(settings));
    const languages = languageChoices(settings.engine, settings);
    $('.dialog-language').hidden = !languages;
    if (languages) fillChoices(languageSelect, languages, savedLanguage(settings));
    const weights = weightChoices(settings.engine, settings);
    $('.dialog-weights').hidden = !weights;
    if (weights) fillChoices(weightsSelect, weights, savedWeights(settings));
    $('.dialog-choices').hidden = !models && !languages && !weights;
  }

  function renderList() {
    const settings = getSettings();
    const entries = chooserEntries(settings, getSources(), settings.engine === 'gemini' ? { geminiLibrary: library } : {});
    // A voice picked a moment ago shows as chosen until it's saved.
    const chosen = pending?.key ?? chosenKey(settings);
    const count = entries.length;
    picker.update({ entries, chosen, prefs: previewPrefs(settings), note: loading && count < 2 ? 'Loading voices…' : '' });
  }

  const render = () => {
    renderHead();
    renderList();
  };

  // A voice clicked is meant: it applies at once. One reached with the arrow keys waits a moment.
  let pointer = false;
  $('.dialog-picker').addEventListener('pointerdown', () => { pointer = true; }, true);
  $('.dialog-picker').addEventListener('click', () => setTimeout(() => { pointer = false; }));
  modelSelect.addEventListener('change', async () => {
    await flush();
    await choose({ model: modelSelect.value });
    render();
  });
  languageSelect.addEventListener('change', async () => {
    await flush();
    await choose({ language: languageSelect.value });
    render();
  });
  weightsSelect.addEventListener('change', async () => {
    await flush();
    await choose({ weights: weightsSelect.value });
    render();
  });
  $('.dialog-close').addEventListener('click', () => dialog.close());
  $('.dialog-done').addEventListener('click', () => dialog.close());
  $('.dialog-change-engine').addEventListener('click', async () => {
    await flush();
    dialog.close();
    openSettings('voices');
  });

  render();
  const refresh = () => {
    if (dialog.open) render();
  };
  dialog.addEventListener('refresh', refresh);
  dialog.showModal();
  ($('.vp-list input:checked') || $('.vp-list input'))?.focus();

  const engine = getSettings().engine;
  Promise.all([
    loadLive(engine).catch(() => {}),
    engine === 'gemini' ? loadGeminiLibrary().then((voices) => { library = voices; }) : null,
  ]).finally(() => {
    loading = false;
    if (dialog.open) render();
  });

  return new Promise((resolve) => {
    dialog.addEventListener('close', async () => {
      dialog.removeEventListener('refresh', refresh);
      picker.stopPreview();
      offEnded();
      channel.close();
      await flush();
      picker.destroy();
      opener?.focus();
      resolve();
    }, { once: true });
  });
}
