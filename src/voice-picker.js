// The popup's voice chooser: the voices of the engine in use, and its model where the voices depend
// on one, in a dialog. Choosing applies at once (after a short pause, so running the arrow keys down
// the list doesn't start a new sentence for every voice passed). Changing the engine itself is done
// on the settings page.
//
// The contract, for a fuller picker (search across engines, previews) to replace this one with:
//
//   openVoicePicker(dialog, {
//     getSettings(),              → the settings as they are now (they change while it's open)
//     getSources(),               → { models, live, today } for voice-lists.js
//     loadLive(engine),           → Promise: loads the engine's provider or browser lists into the sources
//     choose({ voice } | { model } | { language }),  → Promise: saves the change
//     openSettings(section),      → opens the settings page at a section ('voices')
//     opener,                     → the element to give the focus back to
//   }) → Promise that settles when the dialog closes.
//
// While it's open, a `refresh` event dispatched on the dialog draws it again from getSettings() and
// getSources(): the popup sends one when the settings change elsewhere or the date changes (a model
// that has shut down leaves the list; prices change at midnight).
//
// popup.js only calls openVoicePicker, so a new picker needs no other change there.

import { voiceChoices, modelChoices, savedVoice, describeVoice } from './voice-lists.js';
import { SUPERTONIC_LANGUAGES } from './settings.js';
import { enhanceSelect } from './select.js';
import { icon, fillChoices } from './ui.js';

const CHOOSE_DELAY = 400;

export function openVoicePicker(dialog, { getSettings, getSources, loadLive, choose, openSettings, opener }) {
  const doc = dialog.ownerDocument;
  dialog.innerHTML = `
    <div class="dialog-head">
      <h2 id="voice-dialog-title">Choose a voice</h2>
      <button type="button" class="icon-btn dialog-close" aria-label="Close">${icon('close')}</button>
    </div>
    <p class="dialog-engine"><span class="dialog-engine-text"></span>
      <button type="button" class="link dialog-change-engine">Change engine in Settings</button></p>
    <label class="field dialog-model" hidden><span>Model</span><select></select></label>
    <label class="field dialog-language" hidden><span>Language</span><select></select></label>
    <fieldset class="voice-list" aria-describedby="voice-count"><legend class="sr-only">Voices</legend><div class="voice-groups"></div></fieldset>
    <p class="hint" id="voice-count" role="status" aria-live="polite"></p>
    <div class="dialog-foot"><button type="button" class="btn primary dialog-done">Done</button></div>`;
  const $ = (selector) => dialog.querySelector(selector);
  const modelSelect = $('.dialog-model select');
  const languageSelect = $('.dialog-language select');
  enhanceSelect(modelSelect);
  enhanceSelect(languageSelect);
  let timer = null;
  let pending = null;
  let loading = true;

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (!pending) return Promise.resolve();
    const change = pending;
    pending = null;
    return choose(change);
  };

  function renderHead() {
    const settings = getSettings();
    const sources = getSources();
    const about = describeVoice(settings, sources);
    $('.dialog-engine-text').textContent = about.detail;
    const models = modelChoices(settings.engine, settings, sources);
    $('.dialog-model').hidden = !models;
    if (models) fillChoices(modelSelect, models, settings[settings.engine].model);
    $('.dialog-language').hidden = settings.engine !== 'supertonic';
    if (settings.engine === 'supertonic') {
      fillChoices(languageSelect, Object.entries(SUPERTONIC_LANGUAGES).map(([value, label]) => ({ value, label })), settings.supertonic.language);
    }
  }

  // Draws the list, keeping the keyboard on the voice it was on.
  function renderList() {
    const settings = getSettings();
    const engine = settings.engine;
    const chosen = pending?.voice ?? savedVoice(settings, engine);
    const choices = voiceChoices(engine, settings, getSources());
    const focused = doc.activeElement?.closest?.('.voice-list') ? doc.activeElement.value : null;
    const groups = new Map();
    for (const choice of choices) {
      const key = choice.group ?? '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(choice);
    }
    const holder = $('.voice-groups');
    holder.replaceChildren(...[...groups].map(([group, list]) => {
      const set = doc.createElement('fieldset');
      set.className = 'voice-group';
      if (group) {
        const legend = doc.createElement('legend');
        legend.textContent = group;
        set.append(legend);
      }
      for (const choice of list) {
        const label = doc.createElement('label');
        label.className = 'voice';
        const input = doc.createElement('input');
        input.type = 'radio';
        input.name = 'popup-voice';
        input.value = choice.value;
        input.checked = choice.value === chosen;
        const name = doc.createElement('span');
        name.className = 'v-name';
        name.textContent = choice.label;
        label.append(input, name);
        if (choice.detail) {
          const detail = doc.createElement('span');
          detail.className = 'v-desc';
          detail.textContent = choice.detail;
          label.append(detail);
        }
        set.append(label);
      }
      return set;
    }));
    const count = choices.length;
    $('#voice-count').textContent = loading && count < 2 ? 'Loading voices…' : `${count} voice${count === 1 ? '' : 's'}`;
    const again = focused == null ? null : [...holder.querySelectorAll('input')].find((input) => input.value === focused);
    again?.focus();
  }

  const render = () => {
    renderHead();
    renderList();
  };

  // A voice clicked is meant: it applies at once. One reached with the arrow keys waits a moment.
  let pointer = false;
  $('.voice-list').addEventListener('pointerdown', () => { pointer = true; });
  $('.voice-list').addEventListener('click', () => setTimeout(() => { pointer = false; }));
  $('.voice-list').addEventListener('change', (event) => {
    if (event.target.name !== 'popup-voice') return;
    pending = { voice: event.target.value };
    clearTimeout(timer);
    if (pointer) flush();
    else timer = setTimeout(flush, CHOOSE_DELAY);
    pointer = false;
  });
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
  $('.dialog-close').addEventListener('click', () => dialog.close());
  $('.dialog-done').addEventListener('click', () => dialog.close());
  $('.dialog-change-engine').addEventListener('click', async () => {
    await flush();
    openSettings('voices');
  });

  render();
  const refresh = () => {
    if (dialog.open) render();
  };
  dialog.addEventListener('refresh', refresh);
  dialog.showModal();
  ($('.voice-list input:checked') || $('.voice-list input'))?.focus();

  loadLive(getSettings().engine).catch(() => {}).finally(() => {
    loading = false;
    if (dialog.open) render();
  });

  return new Promise((resolve) => {
    dialog.addEventListener('close', async () => {
      dialog.removeEventListener('refresh', refresh);
      await flush();
      opener?.focus();
      resolve();
    }, { once: true });
  });
}
