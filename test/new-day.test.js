// The date, west of UTC: a price changes, a model shuts down and a date is shown on the local day
// models.json and settings.js name; and a settings page left open, or asleep, follows the date.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { costText } from '../src/cost.js';
import { isShutDown } from '../src/settings.js';
import { watchForNewDay } from '../src/new-day.js';

// Eight hours behind UTC in winter: 1 January starts at 08:00 UTC, so midnight UTC is still 31 December.
process.env.TZ = 'America/Los_Angeles';
const westOfUtc = () => assert.ok(new Date(2027, 0, 1).getTimezoneOffset() > 0, 'runs west of UTC');

// Built before any test runs, as one of them mocks the timers.
const script = (await build({
  entryPoints: ['src/options.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116',
})).outputFiles[0].text;
const OPTIONS_HTML = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const MODELS = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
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

// --- The settings page, with its clock set by the test ---

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SAVE_DELAY = 300; // the page saves 250 ms after the last change
// Closed at the end, which stops their timers so the run ends.
const pages = [];
after(() => { for (const window of pages) window.close(); });

// The page as built, with these saved settings, at clock.now (it stays there until the test moves it).
async function settingsPage(clock, saved) {
  const dom = new JSDOM(OPTIONS_HTML, { url: 'chrome-extension://narro-test/options.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  pages.push(window);
  // new Date() and Date.now() give the test's time; a date made from parts is made as usual.
  const PageDate = window.Date;
  window.Date = class extends PageDate {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  };
  const stored = { settings: structuredClone(saved) };
  const saves = []; // each settings object the page saved
  const area = (data, record) => ({
    get: async (keys) => {
      if (keys == null) return structuredClone(data);
      const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      return Object.fromEntries(names.filter((name) => name in data).map((name) => [name, structuredClone(data[name])]));
    },
    set: async (items) => {
      if (record && items.settings) saves.push(structuredClone(items.settings));
      Object.assign(data, structuredClone(items));
    },
    remove: async () => {},
  });
  window.structuredClone = structuredClone;
  window.fetch = async (url) => {
    if (url === 'models.json') return { ok: true, json: async () => structuredClone(MODELS) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  window.chrome = {
    storage: { local: area(stored, true), session: area({}), onChanged: { addListener() {} } },
    runtime: { getURL: (path) => path, getPlatformInfo: async () => ({ os: 'win' }), openOptionsPage() {}, sendMessage: async () => ({}) },
    commands: { getAll: async () => [] },
    permissions: { contains: async () => true, request: async () => true },
    tabs: { query: async () => [{ id: 1, url: 'https://example.com/story' }], create() {}, update: async () => null },
    scripting: { executeScript: async () => [{ result: false }] },
    tts: { getVoices: async () => [] },
    windows: { update: async () => {} },
  };
  window.eval(script);
  const $ = (selector) => window.document.querySelector(selector);
  // Set up once the read button is, just after the page starts following the date.
  for (let i = 0; i < 100 && !$('#read').onclick; i++) await wait(20);
  assert.ok($('#read').onclick, 'the page finished setting up');
  await wait(SAVE_DELAY); // and saved anything it brought up to date
  const ids = (engine) => [...$(`#${engine}-models`).options].map((option) => option.value);
  const detail = (engine, id) => [...$(`#${engine}-models`).options].find((option) => option.value === id)?.dataset.detail;
  // The styled dropdown over a list: whether it's open, and what it draws.
  const dropdown = (engine) => {
    const wrapper = $(`#${engine}-models`).closest('.custom-select');
    const button = wrapper.querySelector('.cs-button');
    return {
      button,
      open: () => button.getAttribute('aria-expanded') === 'true' && !wrapper.querySelector('.cs-list').hidden,
      drawn: () => [...wrapper.querySelectorAll('.cs-option')].map((el) => ({
        text: el.firstChild.textContent, detail: el.querySelector('.cs-detail')?.textContent, selected: el.getAttribute('aria-selected') === 'true',
      })),
    };
  };
  const type = (el, text) => {
    el.value = text;
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  return { window, $, saves, ids, detail, dropdown, type };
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
    [MODELS.openai['gpt-realtime-2.1-mini'], true], [MODELS.openai['gpt-realtime-2.1'], false],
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
