import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { vaultEnv } from './vault-env.js';
import { getSettings, updateSettings } from '../src/settings.js';
import { mountUsage, usageSection } from '../src/usage-section.js';
import { USAGE_KEY } from '../src/usage.js';
import { STORE, NOW } from './helpers/usage-fixture.js';

// The usage section mounted into a bare panel, given only what a settings page gives a section
// (settings-sections.js: getSettings, updateSettings, setStatus), over the real settings and key
// vault, on synthetic counts.
const env = vaultEnv();
const wait = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => env.reset({ engine: 'openai' }, { keys: { openai: 'sk-test-usage-1' } }));

function bare() {
  const { window } = new JSDOM('<!doctype html><html><head></head><body><main><section id="section-usage"></section></main></body></html>', {
    url: 'chrome-extension://narro-test/options.html', pretendToBeVisual: true,
  });
  return window;
}

async function fixture({ usage = STORE, settings } = {}) {
  if (settings) env.local.data.set('settings', settings);
  if (usage) env.local.data.set(USAGE_KEY, structuredClone(usage));
  const window = bare();
  const panel = window.document.getElementById('section-usage');
  const statuses = [];
  const downloads = [];
  const context = { getSettings, updateSettings, setStatus: (text, isError) => statuses.push({ text, isError }) };
  const section = mountUsage(panel, context, {
    now: () => NOW, download: (name, text, type) => downloads.push({ name, text, type }),
  });
  await section.ready;
  const $ = (selector) => panel.querySelector(selector);
  const byId = (name) => window.document.getElementById(`section-usage-${name}`);
  const choose = async (node, value) => {
    node.value = value;
    node.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait();
  };
  const type = async (value) => {
    byId('limit-amount').value = value;
    byId('limit-amount').dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait();
  };
  const texts = (selector) => [...panel.querySelectorAll(selector)].map((node) => node.textContent.trim());
  const figure = (name) => $(`[data-figure="${name}"]`);
  return { window, panel, $, byId, section, statuses, downloads, choose, type, texts, figure };
}

test('mounts into an empty panel with only the page\'s context: its own markup, ids, styles and heading', async () => {
  const { window, panel, byId, section } = await fixture();
  assert.ok(panel.classList.contains('data-section'));
  assert.equal(panel.querySelector('h2').textContent, 'Usage and spending');
  assert.ok(window.document.getElementById('narro-data-sections-style'), 'its styles are on the page, once');
  // (The styled dropdowns name their own parts: narro-select-N.)
  for (const node of panel.querySelectorAll('[id]:not([id^="narro-select-"])')) assert.ok(node.id.startsWith('section-usage-'), `#${node.id} is named after its panel`);
  assert.ok(byId('period').options.length >= 2);
  // The page's styled dropdowns, added by the section itself.
  assert.ok(byId('period').parentElement.querySelector('.cs-value'));
  section.destroy();
  // A second section's mount doesn't add the styles again.
  const other = window.document.createElement('section');
  window.document.body.append(other);
  mountUsage(other, { getSettings, updateSettings }, { now: () => NOW, styled: false }).destroy();
  assert.equal(window.document.querySelectorAll('#narro-data-sections-style').length, 1);
  assert.match(other.id, /^narro-section-\d+$/, 'a panel without an id gets one, for its elements');
});

test('the entry settings-sections.js lists: id, label, icon, and a mount that needs nothing else', async () => {
  assert.deepEqual({ id: usageSection.id, label: usageSection.label, icon: usageSection.icon }, { id: 'usage', label: 'Usage & spend', icon: 'coin' });
  assert.match(usageSection.id, /^[a-z][a-z0-9-]*$/);
  env.local.data.set(USAGE_KEY, structuredClone(STORE));
  const window = bare();
  const panel = window.document.getElementById('section-usage');
  const section = usageSection.mount(panel, { getSettings, updateSettings, setStatus() {} });
  await section.ready;
  assert.equal(panel.querySelector('.ds-empty').hidden, true, 'counts read from chrome.storage.local');
  section.destroy();
});

test('with nothing counted, the section says so and offers nothing to download', async () => {
  const { $, byId, texts } = await fixture({ usage: null });
  assert.equal($('.ds-empty').hidden, false);
  assert.equal($('.ds-results').hidden, true);
  assert.equal($('[data-action="csv"]').disabled, true);
  assert.deepEqual(texts('#section-usage-period option'), ['December (so far)', 'Last 12 months']);
  assert.equal($('[data-limit-text]').textContent, 'No limit set.');
  assert.equal($('.ds-meter').hidden, true);
  assert.equal(byId('limit-amount').value, '');
});

test('figures for this month: generated and heard apart, and what the spend leaves out', async () => {
  const { $, figure } = await fixture();
  assert.equal($('.ds-results').hidden, false);
  assert.equal(figure('spend').textContent, '$0.12');
  assert.equal(figure('spend').nextElementSibling.textContent, 'Some voices have no known price');
  assert.equal(figure('generated').textContent, '7 min');
  assert.equal(figure('generated').nextElementSibling.textContent, 'plus 5 s made on retries');
  assert.equal(figure('heard').textContent, '6 min');
  assert.equal(figure('heard').nextElementSibling.textContent, '85% of what was generated');
  assert.equal(figure('clips').textContent, '20');
  assert.equal(figure('clips').nextElementSibling.textContent, '1 failed');
  const notes = $('.ds-cost-notes');
  assert.equal(notes.hidden, false);
  assert.match(notes.textContent, /Not in the spend: OpenRouter · google\/gemini-3\.8-flash-tts, with no known price \(30 s\)\./);
  assert.match(notes.textContent, /Your own servers aren't priced: 1 min made\./);
});

test('the chart: a column a day, each named in full, with a legend, and the same figures as a table', async () => {
  const { panel, $, texts } = await fixture();
  const columns = panel.querySelectorAll('.ds-plot .ds-col');
  assert.equal(columns.length, 15, 'every day of the month so far');
  assert.deepEqual(texts('.ds-plot svg > g > text').filter((t) => /^\d+$/.test(t) && t !== '0'), ['1', '8', '15', '22', '29'], 'the whole month on the axis');
  assert.equal(columns[2].getAttribute('role'), 'img');
  assert.equal(columns[2].getAttribute('aria-label'), 'Thu 3 Dec: generated 4 min, heard 4 min, spend $0.12');
  assert.equal(columns[2].querySelectorAll('.ds-bar-generated').length, 1);
  assert.equal(columns[2].querySelectorAll('.ds-bar-heard').length, 1);
  assert.equal(columns[0].querySelectorAll('path').length, 0, 'no bar for a day without use');
  assert.deepEqual(texts('.ds-legend li'), ['Generated: audio made for you', 'Heard: audio played']);
  assert.equal([...columns].filter((c) => c.getAttribute('tabindex') === '0').length, 1, 'one column in the tab order');
  assert.equal(columns[9].getAttribute('tabindex'), '0', 'the last day with use');
  // Drawn at the width it's shown at: here (no layout) the narrowest.
  assert.equal($('.ds-plot svg').getAttribute('viewBox'), '0 0 328 140');

  const toggle = $('.ds-toggle');
  assert.equal($('#section-usage-table-wrap').hidden, true);
  toggle.click();
  assert.equal($('#section-usage-table-wrap').hidden, false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(texts('[data-table="series"] tbody tr'), ['Thu 3 Dec4 min4 min$0.12', 'Thu 10 Dec2 min2 min$0.00'], 'only days with use');
});

test('the chart from the keyboard: arrows, Home and End move between days and read them out', async () => {
  const { window, panel, $ } = await fixture();
  const columns = panel.querySelectorAll('.ds-plot .ds-col');
  columns[9].focus();
  columns[9].dispatchEvent(new window.FocusEvent('focus'));
  assert.match($('.ds-readout').textContent, /^Thu 10 Dec · Generated 2 min · Heard 2 min · \$0\.00$/);
  const key = (name) => $('.ds-plot svg').dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true }));
  key('ArrowLeft');
  assert.equal(window.document.activeElement, columns[8]);
  assert.equal(columns[8].getAttribute('tabindex'), '0');
  assert.equal(columns[9].getAttribute('tabindex'), '-1');
  key('Home');
  assert.equal(window.document.activeElement, columns[0]);
  key('End');
  assert.equal(window.document.activeElement, columns[14]);
});

test('voices: each with how it is paid for, most audio first', async () => {
  const { texts } = await fixture();
  assert.deepEqual(texts('[data-table="voices"] tbody tr'), [
    'OpenAI · gpt-realtime-2.1-mini3 min3 min$0.12',
    'Kokoro (in-browser)Runs on this computer2 min2 minFree',
    'Local server (OpenAI-compatible)Your own server1 min1 minNot priced',
    'OpenRouter · google/gemini-3.8-flash-tts1 failed30 s0 sNo known price',
  ]);
});

test('another month, the last 12 months, and one voice; the styled dropdown follows', async () => {
  const { panel, byId, choose, figure, $ } = await fixture();
  await choose(byId('period'), '2026-11');
  assert.equal(panel.querySelectorAll('.ds-plot .ds-col').length, 30);
  assert.equal(figure('spend').textContent, '$0.16');
  await choose(byId('period'), 'year');
  assert.equal(panel.querySelectorAll('.ds-plot .ds-col').length, 12);
  assert.equal(byId('chart-title').textContent, 'Generated and heard, by month');
  await choose(byId('voice'), 'kokoro|');
  assert.equal(figure('spend').textContent, '$0.00');
  assert.equal($('.ds-cost-notes').hidden, true);
  assert.equal(byId('voice').parentElement.querySelector('.cs-value').textContent, 'Kokoro (in-browser)');
});

test('CSV downloads the period and voice shown', async () => {
  const { downloads, $, byId, choose } = await fixture();
  await choose(byId('voice'), 'openai|gpt-realtime-2.1-mini');
  $('[data-action="csv"]').click();
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'narro-usage-2026-12.csv');
  assert.equal(downloads[0].type, 'text/csv');
  assert.equal(downloads[0].text.trimEnd().split('\r\n').length, 2);
});

test('reset asks first, then deletes every count, and leaves the settings and keys alone', async () => {
  const { window, $ } = await fixture({ settings: { engine: 'openai', budget: { monthlyLimit: 5 } } });
  const settingsBefore = JSON.stringify(env.settings());
  $('[data-action="reset"]').click();
  assert.equal($('.ds-panel').hidden, false);
  assert.equal(window.document.activeElement.textContent, 'Cancel', 'the safe choice has focus');
  window.document.activeElement.click();
  assert.equal($('.ds-panel').hidden, true);
  assert.ok(env.local.data.get(USAGE_KEY), 'cancel deletes nothing');
  $('[data-action="reset"]').click();
  $('[data-action="reset-confirm"]').click();
  await wait(80);
  assert.equal(env.local.data.get(USAGE_KEY), undefined);
  assert.equal(JSON.stringify(env.settings()), settingsBefore);
  assert.equal(await env.vault().get('openai'), 'sk-test-usage-1');
  assert.equal($('.ds-empty').hidden, false);
  assert.equal($('[role=status]').textContent, 'Usage counts deleted.');
});

test('the limit: set, shown against this month, changed and turned off, each a change of its own setting alone', async () => {
  const { $, byId, type, choose } = await fixture();
  await type('0.15');
  assert.deepEqual(env.settings().budget, { monthlyLimit: 0.15, warnAt: 0.8, whenReached: 'warn' });
  assert.equal(env.settings().engine, 'openai');
  const meter = $('.ds-meter');
  assert.equal(meter.hidden, false);
  assert.equal(meter.dataset.level, 'warning');
  assert.equal(meter.getAttribute('aria-valuenow'), '80');
  assert.equal($('[data-limit-text]').textContent, "$0.12 of $0.15 used this month (80%): nearing the limit. Voices with no known price aren't counted.");
  await choose(byId('limit-action'), 'stop');
  assert.equal(env.settings().budget.whenReached, 'stop');
  await choose(byId('limit-warn'), '0.5');
  assert.equal(env.settings().budget.warnAt, 0.5);
  await type('0.1');
  assert.equal(meter.dataset.level, 'reached');
  assert.match($('[data-limit-text]').textContent, /limit reached\. Paid voices, and servers not marked free, stop until next month\./);
  await type('');
  assert.equal(env.settings().budget.monthlyLimit, 0);
  assert.equal(meter.hidden, true);
  assert.equal(await env.vault().get('openai'), 'sk-test-usage-1', 'the key stays');
  assert.ok(!env.stored().includes('sk-test-usage-1'), 'and is never readable in storage');
});

test('a limit saved on settings with no limit group at all (a page whose defaults have none) creates it', async () => {
  const window = bare();
  const panel = window.document.getElementById('section-usage');
  let stored = { engine: 'kokoro' }; // no budget, as on a settings page whose defaults have no limit
  const context = {
    getSettings: async () => structuredClone(stored),
    updateSettings: async (change) => {
      const next = structuredClone(stored);
      change(next);
      stored = next;
    },
  };
  const section = mountUsage(panel, context, { now: () => NOW, local: env.local, onChanged: null, styled: false });
  await section.ready;
  const amount = window.document.getElementById('section-usage-limit-amount');
  amount.value = '4';
  amount.dispatchEvent(new window.Event('change'));
  await wait();
  assert.deepEqual(stored, { engine: 'kokoro', budget: { monthlyLimit: 4 } });
  section.destroy();
});

test('an amount that is no amount is refused, and changes nothing', async () => {
  const { byId, type } = await fixture({ settings: { engine: 'openai', budget: { monthlyLimit: 5 } } });
  assert.equal(byId('limit-amount').value, '5');
  const writes = env.local.writes.length;
  for (const bad of ['-1', '100001']) {
    await type(bad);
    assert.match(byId('limit-error').textContent, /up to \$100,000/);
    assert.equal(byId('limit-amount').getAttribute('aria-invalid'), 'true');
  }
  // Text a number field can't read (Chrome gives '' with validity.badInput) is no reason to turn the limit off.
  Object.defineProperty(byId('limit-amount'), 'validity', { value: { badInput: true }, configurable: true });
  await type('');
  assert.match(byId('limit-error').textContent, /up to \$100,000/);
  delete byId('limit-amount').validity;
  assert.equal(env.local.writes.length, writes);
  assert.equal(env.settings().budget.monthlyLimit, 5);
  await type('7.255');
  assert.equal(env.settings().budget.monthlyLimit, 7.26, 'to the cent');
  assert.equal(byId('limit-error').textContent, '');
  assert.equal(byId('limit-amount').hasAttribute('aria-invalid'), false);
});

test('a limit change lands on the settings as stored: a change made elsewhere meanwhile stays', async () => {
  const { type } = await fixture();
  // Another page changes the speed, then this section changes the limit: both stay.
  await updateSettings((s) => { s.rate = 1.7; });
  await type('3');
  assert.equal(env.settings().rate, 1.7);
  assert.equal(env.settings().budget.monthlyLimit, 3);
  // Two limit fields saved at once from two sections (two tabs): neither undoes the other.
  const a = await fixture();
  const b = await fixture();
  a.byId('limit-action').value = 'stop';
  a.byId('limit-action').dispatchEvent(new a.window.Event('change'));
  b.byId('limit-warn').value = '0.9';
  b.byId('limit-warn').dispatchEvent(new b.window.Event('change'));
  await wait(80);
  assert.equal(env.settings().budget.whenReached, 'stop');
  assert.equal(env.settings().budget.warnAt, 0.9);
  assert.equal(env.settings().budget.monthlyLimit, 3);
});

test('new counts and outside changes show without reloading', async () => {
  const { $, byId } = await fixture({ usage: null });
  assert.equal($('.ds-empty').hidden, false);
  await env.local.set({ [USAGE_KEY]: STORE });
  await updateSettings((s) => { s.budget = { monthlyLimit: 1, warnAt: 0.8, whenReached: 'stop' }; });
  await wait(250);
  assert.equal($('.ds-empty').hidden, true);
  assert.equal($('[data-figure="spend"]').textContent, '$0.12');
  assert.equal(byId('limit-amount').value, '1');
  assert.equal(byId('limit-action').value, 'stop');
});

test('a failure to save shows on the page\'s status line', async () => {
  const window = bare();
  const panel = window.document.getElementById('section-usage');
  const statuses = [];
  const context = {
    getSettings,
    updateSettings: async () => { throw new Error('storage is full'); },
    setStatus: (text, isError) => statuses.push({ text, isError }),
  };
  const section = mountUsage(panel, context, { now: () => NOW, styled: false });
  await section.ready;
  const amount = window.document.getElementById('section-usage-limit-amount');
  amount.value = '2';
  amount.dispatchEvent(new window.Event('change'));
  await wait();
  assert.deepEqual(statuses, [{ text: "Couldn't save the spending limit: storage is full", isError: true }]);
  section.destroy();
});
