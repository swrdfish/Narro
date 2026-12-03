import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait } from './page-fixture.js';

// The settings page as shipped, with its saves recorded.
const SAVE_DELAY = 300; // saves wait 250 ms for more edits

async function fixture({ saved = {} } = {}) {
  const profile = await browserProfile({ settings: saved });
  const saves = [];
  const set = profile.local.set.bind(profile.local);
  profile.local.set = async (items) => {
    await set(items);
    if ('settings' in items) saves.push(structuredClone(items.settings));
  };
  const page = await openPage('options.html', { profile });
  const { $ } = page;
  const text = (id) => page.document.getElementById(id)?.textContent;
  const button = () => $('#model-idle .cs-button');
  // Chooses through the styled dropdown, as a person would.
  const choose = (label) => {
    button().click();
    [...$('#model-idle .cs-list').querySelectorAll('[role=option]')].find((option) => option.textContent === label).click();
  };
  // Another page saves these changes over what's saved now.
  const changedElsewhere = (changes) => profile.local.set({ settings: { ...structuredClone(profile.local.data.get('settings')), ...changes } });
  return { ...page, text, button, choose, saves, changedElsewhere };
}

test('with an in-browser voice, the full page offers when to unload its model: after five minutes by default', async () => {
  const { $, text, button } = await fixture({ saved: { engine: 'kokoro' } });
  await wait();
  const field = $('#model-idle');
  assert.equal(field.hidden, false);
  assert.equal(field.closest('.engine-settings')?.id, 'engine-settings', 'with the settings of the voice engine');
  assert.equal(field.closest('#key-storage'), null, 'kept apart from the API key controls');

  const select = $('#model-idle-minutes');
  assert.deepEqual([...select.options].map((option) => option.value), ['1', '5', '15', '30', '60', '0']);
  assert.deepEqual([...select.options].map((option) => option.text), [
    'After 1 minute without reading', 'After 5 minutes without reading', 'After 15 minutes without reading',
    'After 30 minutes without reading', 'After 1 hour without reading', 'Never: keep it loaded',
  ]);
  assert.equal(select.value, '5');

  // Named by its label and its value, and described by the note, on the control that has focus.
  const [labelId, valueId] = button().getAttribute('aria-labelledby').split(' ');
  assert.equal(text(labelId), 'Unload the voice model');
  assert.equal(text(valueId), 'After 5 minutes without reading');
  assert.equal(button().getAttribute('aria-describedby'), 'model-idle-note');
  assert.match(text('model-idle-note'), /frees that memory/);
  assert.match(text('model-idle-note'), /never locks anything/);
});

test('choosing a wait saves it as a number of minutes, and Never saves 0', async () => {
  const { choose, saves, button } = await fixture({ saved: { engine: 'piper' } });
  await wait(SAVE_DELAY);
  choose('Never: keep it loaded');
  assert.equal(button().textContent, 'Never: keep it loaded');
  await wait(SAVE_DELAY);
  assert.equal(saves.at(-1).modelIdleMinutes, 0);
  assert.equal(typeof saves.at(-1).modelIdleMinutes, 'number');

  choose('After 15 minutes without reading');
  await wait(SAVE_DELAY);
  assert.equal(saves.at(-1).modelIdleMinutes, 15);
  assert.equal(saves.at(-1).engine, 'piper', 'the rest of the settings are saved as they were');
});

test('it shows only while an in-browser voice is chosen', async () => {
  const { $ } = await fixture({ saved: { engine: 'openai' } });
  await wait();
  assert.equal($('#model-idle').hidden, true, 'not under a cloud voice');
  const shownFor = {};
  for (const engine of ['kokoro', 'supertonic', 'piper', 'kitten', 'localServer', 'system', 'gemini']) {
    $(`.card[data-engine="${engine}"]`).click();
    await wait();
    shownFor[engine] = !$('#model-idle').hidden;
  }
  assert.deepEqual(shownFor, { kokoro: true, supertonic: true, piper: true, kitten: true, localServer: false, system: false, gemini: false });
});

test('a saved wait that isn\'t a choice stays shown and unchanged; one that isn\'t a wait shows the default', async () => {
  const custom = await fixture({ saved: { engine: 'kitten', modelIdleMinutes: 120 } });
  await wait(SAVE_DELAY);
  assert.equal(custom.$('#model-idle-minutes').value, '120');
  assert.equal(custom.button().textContent, 'After 2 hours without reading');
  assert.deepEqual([...custom.$('#model-idle-minutes').options].map((option) => option.value), ['1', '5', '15', '30', '60', '120', '0']);
  assert.ok(custom.saves.every((saved) => saved.modelIdleMinutes === 120), 'never changed unasked');

  const junk = await fixture({ saved: { engine: 'kitten', modelIdleMinutes: 'soon' } });
  await wait();
  assert.equal(junk.$('#model-idle-minutes').value, '5');
});

test('a wait changed in another Narro page shows here too, even one that isn\'t a choice', async () => {
  const { $, button, changedElsewhere } = await fixture({ saved: { engine: 'kokoro' } });
  await wait(SAVE_DELAY); // after this page's own first save
  changedElsewhere({ modelIdleMinutes: 45 });
  await wait();
  assert.equal($('#model-idle-minutes').value, '45');
  assert.equal(button().textContent, 'After 45 minutes without reading');
  changedElsewhere({ modelIdleMinutes: 0 });
  await wait();
  assert.equal(button().textContent, 'Never: keep it loaded');
});
