import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createVoicePicker, openVoicePickerDialog, autoPreviewHint, previewProblem } from '../src/voice-picker-view.js';
import { catalogFor } from '../src/voice-catalog.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const settings = { ...structuredClone(DEFAULT_SETTINGS), engine: 'kokoro' };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function page() {
  const { window } = new JSDOM('<!doctype html><body><div id="host"></div></body>', { pretendToBeVisual: true });
  // jsdom has <dialog> without showModal: enough of it for the picker.
  const proto = window.HTMLDialogElement.prototype;
  proto.showModal ??= function showModal() { this.setAttribute('open', ''); };
  proto.close ??= function close() { this.removeAttribute('open'); this.dispatchEvent(new window.Event('close')); };
  return window.document;
}

function mount(options = {}) {
  const doc = page();
  const calls = { chosen: [], previews: [], stops: 0 };
  const entries = options.entries || catalogFor(settings, { engines: ['kokoro', 'openai', 'localServer'], models });
  const picker = createVoicePicker(doc.getElementById('host'), {
    entries,
    chosen: entries[0].key,
    prefs: DEFAULT_SETTINGS.previews,
    onChoose: (entry) => calls.chosen.push(entry),
    onPreview: async (entry, trigger) => {
      calls.previews.push([entry.name, trigger]);
      return options.answer?.(entry, trigger) ?? { ok: true };
    },
    onStopPreview: () => { calls.stops++; },
    ...options.picker,
  });
  const $ = (sel) => doc.querySelector(sel);
  const $$ = (sel) => [...doc.querySelectorAll(sel)];
  const radio = (name) => $$('.vp-voice').find((r) => r.querySelector('.vp-name').textContent === name)?.querySelector('input');
  const previewOf = (name) => $$('.vp-voice').find((r) => r.querySelector('.vp-name').textContent === name)?.querySelector('.vp-preview');
  const type = (text) => {
    $('input[type=search]').value = text;
    $('input[type=search]').dispatchEvent(new doc.defaultView.Event('input'));
  };
  return { doc, picker, calls, $, $$, radio, previewOf, type, entries };
}

test('Picker: names are shown as text, never as markup', () => {
  const hostile = '<img src=x onerror="globalThis.pwned=1">';
  const entries = catalogFor({ ...settings, localServerProfiles: [{ id: 's', name: hostile, baseUrl: 'http://127.0.0.1:1/v1', model: 'm', voices: `${hostile}, ok`, voice: 'ok' }], activeLocalProfile: 's' }, { engines: ['localServer'], models });
  const { doc, $$ } = mount({ entries });
  assert.equal(doc.querySelector('img'), null);
  assert.ok($$('.vp-name').some((n) => n.textContent === hostile));
  assert.ok($$('.vp-group').some((g) => g.textContent.includes(hostile)));
});

test('Picker: search and filters narrow the list; a filter that narrows nothing is not offered', () => {
  const { $, $$, type } = mount();
  const count = () => $('.vp-foot [role=status]').textContent;
  type('uk fem');
  assert.deepEqual($$('.vp-name').map((n) => n.textContent), ['Emma', 'Isabella', 'Alice', 'Lily']);
  assert.equal(count(), '4 voices');
  type('zzz');
  assert.equal(count(), 'No voices match. Try fewer filters.');
  type('');
  // Kokoro gives language and accent; OpenAI and the server don't: one language, so no language filter.
  const [language, accent] = $$('.vp-filters select');
  assert.equal(language.hidden, true);
  assert.equal(accent.hidden, false);
  accent.value = 'UK';
  accent.dispatchEvent(new accent.ownerDocument.defaultView.Event('change'));
  assert.equal($$('.vp-voice').length, 8);
  // Cost chips: free, paid and unknown are all present here.
  const paid = $$('.vp-chip').find((c) => c.dataset.cost === 'paid');
  accent.value = '';
  accent.dispatchEvent(new accent.ownerDocument.defaultView.Event('change'));
  paid.click();
  assert.equal(paid.getAttribute('aria-pressed'), 'true');
  assert.ok($$('.vp-voice').every((r) => r.dataset.cost === 'paid'));
  assert.deepEqual([...new Set($$('.vp-group').map((g) => g.textContent))], ['OpenAI']);
});

test('Picker: choosing a free voice previews it after a pause; a paid voice waits for Preview', async () => {
  const { calls, radio, $ } = mount();
  radio('Bella').click();
  assert.equal(calls.chosen.at(-1).name, 'Bella');
  assert.match($('.vp-chosen').textContent, /^Chosen: Bella \(Kokoro\)$/);
  // Kitten names its model with the voice: three models share the engine.
  const kitten = { ...structuredClone(DEFAULT_SETTINGS), engine: 'kitten', kitten: { ...DEFAULT_SETTINGS.kitten, model: 'kitten-2-mini', language: 'ja', weights: 'int4', voice: 'yuki' } };
  const yuki = mount({ entries: catalogFor(kitten, { engines: ['kitten'], models }) });
  yuki.radio('Yuki').click();
  assert.equal(yuki.$('.vp-chosen').textContent, 'Chosen: Yuki (Kitten TTS 2 Mini)');
  assert.deepEqual([...new Set(yuki.$$('.vp-group').map((g) => g.textContent))], ['Kitten TTS 2 Mini']);
  await wait(800);
  assert.deepEqual(calls.previews, [['Bella', 'auto']]);

  radio('marin').click();
  await wait(800);
  assert.deepEqual(calls.previews, [['Bella', 'auto']], 'no paid preview by itself');
  assert.match($('.vp-chosen').textContent, /paid: press Preview to hear it$/);
  assert.equal($('.vp-hint span').textContent, 'Free voices preview when you stop on them. Paid voices and servers of unknown cost wait for you to press Preview.');
});

test('Picker: arrowing through voices quickly previews none of those passed', async () => {
  const { calls, radio } = mount();
  radio('Bella').click();
  await wait(100);
  radio('Nicole').click();
  await wait(800);
  assert.deepEqual(calls.previews, [['Nicole', 'auto']]);
});

test('Picker: with paid previews turned on, they play by themselves too; all off, none do', async () => {
  const on = mount({ picker: { prefs: { autoFree: true, autoPaid: true, autoUnknown: false } } });
  on.radio('marin').click();
  await wait(800);
  assert.deepEqual(on.calls.previews, [['marin', 'auto']]);
  const off = mount({ picker: { prefs: { autoFree: false, autoPaid: true, autoUnknown: true } } });
  off.radio('Bella').click();
  await wait(800);
  assert.deepEqual(off.calls.previews, []);
  assert.equal(off.$('.vp-hint span').textContent, 'Voices preview only when you press Preview.');
});

test('Picker: Preview always plays when pressed, shows it playing, and says why when it can\'t', async () => {
  const { calls, previewOf, picker, $ } = mount({ answer: (entry) => (entry.name === 'marin' ? { allowed: true, tier: 'paid', code: 'reading', error: 'Reading is playing.' } : { ok: true }) });
  previewOf('Heart').click();
  await wait(0);
  assert.deepEqual(calls.previews, [['Heart', 'explicit']]);
  assert.equal(previewOf('Heart').getAttribute('aria-pressed'), 'true');
  assert.equal(previewOf('Heart').textContent, 'Stop');
  picker.previewEnded();
  assert.equal(previewOf('Heart').getAttribute('aria-pressed'), 'false');
  // Pressed again while playing: stops.
  previewOf('Heart').click();
  await wait(0);
  previewOf('Heart').click();
  assert.equal(calls.stops, 1);
  // Refused while reading plays: said, not silent.
  previewOf('marin').click();
  await wait(0);
  assert.equal(previewOf('marin').getAttribute('aria-pressed'), 'false');
  assert.equal($('.vp-status').textContent, 'Previews wait while reading plays. Pause it to hear one.');
  assert.match(previewOf('marin').getAttribute('aria-label'), /^Preview marin \(OpenAI\), paid$/);
  assert.match(previewOf('marin').title, /^Preview costs about \$0\.0016/);
});

test('Picker: a long list shows the first ones and the chosen one, and says how many there are', () => {
  const many = Array.from({ length: 400 }, (_, i) => ({
    key: `k${i}`, engine: 'gemini', group: 'Google Gemini · voice library', name: `Voice ${i}`, details: '', language: '', accent: '', gender: '',
    cost: 'paid', costLabel: '$0.0135/min', tier: 'paid', previewNote: '', download: 0, target: { engine: 'gemini', options: { voice: `v${i}` } },
  }));
  const { $, $$, picker } = mount({ entries: many });
  picker.update({ chosen: 'k399' });
  picker.update({ entries: many });
  assert.equal($$('.vp-voice').length, 150);
  assert.ok($$('.vp-name').some((n) => n.textContent === 'Voice 399'), 'the chosen one is shown');
  assert.equal($('.vp-foot [role=status]').textContent, 'Showing 150 of 400 voices. Search or filter to narrow them.');
});

test('Picker dialog: resolves the voice chosen with "Use this voice", or null', async () => {
  const doc = page();
  const entries = catalogFor(settings, { engines: ['kokoro'], models });
  const opts = { entries, chosen: '', prefs: { autoFree: false }, onPreview: async () => ({ ok: true }) };
  const first = openVoicePickerDialog(doc, { ...opts, title: 'Choose the 1st fallback' });
  assert.equal(doc.querySelector('dialog h2').textContent, 'Choose the 1st fallback');
  const use = [...doc.querySelectorAll('dialog button')].find((b) => b.textContent === 'Use this voice');
  assert.equal(use.disabled, true, 'nothing to use until a voice is chosen');
  [...doc.querySelectorAll('.vp-voice')].find((r) => r.textContent.includes('George')).querySelector('input').click();
  use.click();
  assert.equal((await first.done).name, 'George');
  assert.equal(doc.querySelector('dialog'), null, 'removed once closed');

  const second = openVoicePickerDialog(doc, opts);
  [...doc.querySelectorAll('dialog button')].find((b) => b.textContent === 'Cancel').click();
  assert.equal(await second.done, null);
});

test('Picker: words for automatic previews and for previews that could not play', () => {
  assert.equal(autoPreviewHint({ autoFree: true, autoPaid: true, autoUnknown: true }), 'Free voices, paid voices and servers of unknown cost preview when you stop on them.');
  assert.equal(autoPreviewHint({ autoFree: true, autoPaid: false, autoUnknown: true }), 'Free voices and servers of unknown cost preview when you stop on them. Paid voices wait for you to press Preview.');
  assert.equal(previewProblem({ ok: true }), '');
  assert.equal(previewProblem({ code: 'locked' }), 'Your API keys are locked. Unlock them to hear this voice.');
  assert.equal(previewProblem({ code: 'cancelled' }), '');
  assert.match(previewProblem({ code: 'budget-reached', error: 'Narro stopped: limit' }), /^This month's spending limit is reached, so paid voices, and servers not marked free, make no new previews/);
  assert.match(previewProblem({ code: 'budget-unavailable', error: 'x' }), /couldn't check your spending limit, so nothing was sent/);
  assert.equal(previewProblem({ error: 'Gemini 500: down' }), "Couldn't play the preview: Gemini 500: down");
});
