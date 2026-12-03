// The date, west of UTC: a price changes, a model shuts down and a date is shown on the local day
// models.json and settings.js name; and a settings page left open, or asleep, follows the date.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costText } from '../src/cost.js';
import { isShutDown } from '../src/settings.js';
import { watchForNewDay } from '../src/new-day.js';
import { openPage, until, wait, MODELS } from './page-fixture.js';

// Eight hours behind UTC in winter: 1 January starts at 08:00 UTC, so midnight UTC is still 31 December.
process.env.TZ = 'America/Los_Angeles';
const westOfUtc = () => assert.ok(new Date(2027, 0, 1).getTimezoneOffset() > 0, 'runs west of UTC');

// Gemini's price doubles on 1 January 2027.
const GEMINI_DEC = 'About $0.0135 a minute ($0.81 an hour), then $0.027 from 1 Jan 2027';
const GEMINI_JAN = 'About $0.027 a minute ($1.62 an hour)';
const at = (...parts) => new Date(...parts);

test('a price changes and a model shuts down at local midnight on its date, and the date shows as that day', () => {
  westOfUtc();
  const gemini = MODELS.cost.gemini['gemini-3.8-flash-tts'];
  assert.equal(costText(gemini, at(2026, 11, 31, 23, 59)), GEMINI_DEC, 'not "from 31 Dec 2026"');
  assert.equal(costText(gemini, new Date('2027-01-01T00:00:00Z')), GEMINI_DEC, 'midnight UTC is still 31 December here');
  assert.equal(costText(gemini, at(2027, 0, 1)), GEMINI_JAN);
  const perCharacter = { prices: [{ per1kCharacters: 0.08 }, { per1kCharacters: 0.06, from: '2027-01-01' }] };
  assert.equal(costText(perCharacter, at(2026, 11, 31)), '$0.08 per 1,000 characters, then $0.06 from 1 Jan 2027');
  // Retirement follows the same rule as pricing.
  assert.equal(isShutDown('openai', 'gpt-4o-mini-tts', at(2027, 0, 5, 23, 59, 59)), false);
  assert.equal(isShutDown('openai', 'gpt-4o-mini-tts', at(2027, 0, 6)), true);
});

test('the watch notices midnight with the page left open, and a day missed asleep when the page comes back', (t) => {
  westOfUtc();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: at(2026, 11, 31, 22, 30) });
  const win = Object.assign(new EventTarget(), { document: new EventTarget() });
  const days = [];
  const watch = watchForNewDay((now) => days.push(now.toDateString()), { win });
  t.mock.timers.tick(89 * 60_000);
  assert.deepEqual(days, [], '23:59');
  t.mock.timers.tick(60_000);
  assert.deepEqual(days, ['Fri Jan 01 2027'], 'midnight');
  t.mock.timers.tick(23 * 3600_000);
  assert.deepEqual(days, ['Fri Jan 01 2027'], 'the rest of the day');

  // Asleep or frozen, the clock moves on and no timer runs: the page catches up as it comes back.
  const comingBack = [[win.document, 'visibilitychange', 3], [win, 'focus', 4], [win, 'pageshow', 5], [win.document, 'resume', 6]];
  for (const [target, type, day] of comingBack) {
    t.mock.timers.setTime(at(2027, 0, day, 7).getTime());
    target.dispatchEvent(new Event(type));
    target.dispatchEvent(new Event(type));
    assert.equal(days.at(-1), at(2027, 0, day).toDateString(), type);
  }
  assert.equal(days.length, 5, 'once each new day');
  watch.check();
  assert.equal(days.length, 5);

  watch.stop();
  t.mock.timers.setTime(at(2027, 0, 9).getTime());
  win.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(3 * 3600_000);
  assert.equal(days.length, 5, 'stopped');
});

// --- The pages, with their clock set by the test ---

const SAVE_DELAY = 300; // the settings page saves 250 ms after the last change

// A model's row is its name, then what models.json says of it and its cost: the cost alone.
const costOf = (detail, label) => {
  const about = String(label ?? '').split(' · ').slice(1).join(' · ');
  return about && detail?.startsWith(`${about} · `) ? detail.slice(about.length + 3) : detail;
};

// The settings page as built, with these saved settings, at clock.now (it stays there until the test
// moves it). `saves` is each settings object saved.
async function settingsPage(clock, saved) {
  const page = await openPage('options.html', { clock, settings: saved });
  const { window, $ } = page;
  // Set up once the server test button is, just before the page starts following the date.
  await until(() => !!$('#local-test').onclick, 'the page to finish setting up');
  await wait(SAVE_DELAY); // and saved anything it brought up to date
  const ids = (engine) => [...$(`#${engine}-models`).options].map((option) => option.value);
  const detail = (engine, id) => costOf([...$(`#${engine}-models`).options].find((option) => option.value === id)?.dataset.detail, MODELS[engine]?.[id]);
  // The styled dropdown over a list: whether it's open, and what it draws.
  const dropdown = (engine) => {
    const select = $(`#${engine}-models`);
    const wrapper = select.closest('.custom-select');
    const button = wrapper.querySelector('.cs-button');
    return {
      button,
      open: () => button.getAttribute('aria-expanded') === 'true' && !wrapper.querySelector('.cs-list').hidden,
      drawn: () => [...wrapper.querySelectorAll('.cs-option')].map((el, i) => ({
        text: el.firstChild.textContent,
        detail: costOf(el.querySelector('.cs-detail')?.textContent, MODELS[engine]?.[select.options[i]?.value]),
        selected: el.getAttribute('aria-selected') === 'true',
      })),
    };
  };
  const type = (el, text) => {
    el.value = text;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  return { window, $, saves: page.profile.saves, ids, detail, dropdown, type };
}

const WITH_4O = { engine: 'openai', openai: { model: 'gpt-4o-mini-tts', voice: 'fable' } };

test('an open page follows the date: new prices at midnight, then a shut-down model leaves the open list, an edit in progress kept', async () => {
  westOfUtc();
  const clock = { now: at(2026, 11, 31, 23, 58).getTime() };
  const { window, $, saves, ids, detail, dropdown, type } = await settingsPage(clock, WITH_4O);
  assert.deepEqual(ids('openai'), ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1', 'gpt-4o-mini-tts']);
  assert.equal($('#openai-models').value, 'gpt-4o-mini-tts');
  assert.equal(detail('gemini', 'gemini-3.8-flash-tts'), GEMINI_DEC);

  // The model list is open, and a style edit waits to be saved, as midnight passes.
  const models = dropdown('openai');
  models.button.click();
  assert.ok(models.open());
  const style = $('[data-key="openai.instructions"]');
  type(style, 'Read slowly. ');
  clock.now = at(2027, 0, 1, 0, 0, 5).getTime();
  window.dispatchEvent(new window.Event('focus'));
  await wait(0);
  assert.equal(detail('gemini', 'gemini-3.8-flash-tts'), GEMINI_JAN, "January's price");
  assert.equal(dropdown('gemini').drawn()[0].detail, GEMINI_JAN, 'drawn too');
  assert.equal(detail('openai', 'gpt-4o-mini-tts'), costText(MODELS.cost.openai['gpt-4o-mini-tts']), 'still offered until the 6th');
  assert.ok(models.open(), 'the list stays open');
  assert.equal(style.value, 'Read slowly. ', 'the edit is untouched');
  await wait(SAVE_DELAY);
  assert.equal(saves.at(-1).openai.instructions, 'Read slowly.', 'and saved');
  assert.equal(saves.at(-1).openai.model, 'gpt-4o-mini-tts');

  // The page sleeps through to the 6th, when gpt-4o-mini-tts shuts down, with another edit waiting.
  type(style, 'Read slowly, please. ');
  clock.now = at(2027, 0, 6, 8).getTime();
  const from = saves.length;
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  await wait(0);
  assert.deepEqual(ids('openai'), ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'], 'gone from the list');
  assert.equal($('#openai-models').value, 'gpt-realtime-2.1-mini', 'the default model instead');
  assert.equal($('#openai-voices').value, 'marin', 'with one of its voices: it has no fable');
  assert.ok(models.open(), 'the list stays open, redrawn');
  assert.deepEqual(models.drawn().map(({ text, selected }) => [text, selected]), [
    ['gpt-realtime-2.1-mini', true], ['gpt-realtime-2.1', false],
  ]);
  assert.equal(style.value, 'Read slowly, please. ', 'the edit is untouched');
  await wait(SAVE_DELAY);
  assert.ok(saves.length > from, 'saved');
  for (const saved of saves.slice(from)) assert.equal(saved.openai.model, 'gpt-realtime-2.1-mini', 'never the shut-down model');
  assert.deepEqual([saves.at(-1).openai.voice, saves.at(-1).openai.instructions], ['marin', 'Read slowly, please.']);
});

test('a save due just after a model shuts down saves its replacement, before the page has noticed the date', async () => {
  westOfUtc();
  const clock = { now: at(2027, 0, 5, 12).getTime() };
  const { $, saves, ids, type } = await settingsPage(clock, WITH_4O);
  assert.equal($('#openai-models').value, 'gpt-4o-mini-tts');
  // Typed just before midnight; the save runs just after it, with no event to say the page is back.
  type($('[data-key="openai.instructions"]'), 'Quietly.');
  clock.now = at(2027, 0, 6, 0, 0, 0, 100).getTime();
  const from = saves.length;
  await wait(SAVE_DELAY);
  assert.equal(saves.length, from + 1);
  assert.deepEqual([saves.at(-1).openai.model, saves.at(-1).openai.voice, saves.at(-1).openai.instructions], ['gpt-realtime-2.1-mini', 'marin', 'Quietly.']);
  assert.deepEqual(ids('openai'), ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1'], 'and the list follows');
  assert.equal($('#openai-models').value, 'gpt-realtime-2.1-mini');
});

// The popup as built, at clock.now, with its voice chooser open.
async function popupChooser(clock, saved, keys) {
  const page = await openPage('popup.html', { clock, settings: saved, keys });
  page.$('#voice').click();
  const dialog = page.$('#voice-dialog');
  await until(() => dialog.hasAttribute('open') && !dialog.querySelector('.dialog-model').hidden, 'the chooser to open');
  const select = dialog.querySelector('.dialog-model select');
  const ids = () => [...select.options].map((option) => option.value);
  const detail = (engine, id) => costOf([...select.options].find((option) => option.value === id)?.dataset.detail, MODELS[engine]?.[id]);
  return { ...page, dialog, select, ids, detail };
}

test("the popup's open voice chooser follows the date: the new price at midnight, then a shut-down model leaves it", async () => {
  westOfUtc();
  let clock = { now: at(2026, 11, 31, 23, 58).getTime() };
  const gemini = await popupChooser(clock, { engine: 'gemini', gemini: { model: 'gemini-3.8-flash-tts' } }, { gemini: 'g-1' });
  assert.equal(gemini.detail('gemini', 'gemini-3.8-flash-tts'), GEMINI_DEC);
  clock.now = at(2027, 0, 1, 0, 0, 5).getTime();
  gemini.window.dispatchEvent(new gemini.window.Event('focus'));
  await until(() => gemini.detail('gemini', 'gemini-3.8-flash-tts') === GEMINI_JAN, "January's price in the open chooser");
  assert.ok(gemini.dialog.hasAttribute('open'), 'still open');

  clock = { now: at(2027, 0, 5, 12).getTime() };
  const openai = await popupChooser(clock, WITH_4O, { openai: 'sk-1' });
  assert.deepEqual(openai.ids(), ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1', 'gpt-4o-mini-tts']);
  assert.equal(openai.select.value, 'gpt-4o-mini-tts');
  clock.now = at(2027, 0, 6, 8).getTime();
  openai.document.dispatchEvent(new openai.window.Event('visibilitychange'));
  await until(() => !openai.ids().includes('gpt-4o-mini-tts'), 'the shut-down model to leave the open chooser');
  assert.deepEqual(openai.ids(), ['gpt-realtime-2.1-mini', 'gpt-realtime-2.1']);
  assert.equal(openai.select.value, 'gpt-realtime-2.1-mini', 'the default model instead');
  assert.ok(openai.dialog.hasAttribute('open'), 'still open');
  assert.match(openai.$('#voice-name').textContent, /marin/i, 'with one of its voices: it has no fable');

  // A voice chosen now is saved with the model still offered.
  const voice = [...openai.dialog.querySelectorAll('.vp-list input[type=radio]')].find((input) => !input.checked);
  voice.click();
  await until(() => openai.profile.saves.length > 0, 'the choice to be saved', 3000);
  for (const saved of openai.profile.saves) assert.equal(saved.openai.model, 'gpt-realtime-2.1-mini', 'never the shut-down model');
});
