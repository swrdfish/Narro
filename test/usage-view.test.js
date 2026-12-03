import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_VOICES, LAST_12_MONTHS, periodChoices, periodRange, voiceLabel, voiceCost, voiceChoices, usageView, limitView,
  durationText, moneyText, dollarsText, usageCsv, csvFileName, CSV_COLUMNS,
} from '../src/usage-view.js';
import { emptyBucket } from '../src/usage.js';
import { STORE, NOW } from './helpers/usage-fixture.js';

// Local times, so the tests mean the same in every time zone.
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const bucket = (fields) => ({ ...emptyBucket(), ...fields });

test('periods: this month so far, then earlier months with counts, newest first, then the last 12 months', () => {
  assert.deepEqual(periodChoices(STORE, NOW), [
    { value: '2026-12', label: 'December (so far)' },
    { value: '2026-11', label: 'November' },
    { value: LAST_12_MONTHS, label: 'Last 12 months' },
  ]);
  assert.deepEqual(periodChoices({ days: {} }, NOW).map((c) => c.value), ['2026-12', LAST_12_MONTHS], 'this month even with no counts');
  assert.equal(periodChoices({ days: { '2025-12-24': {} } }, NOW)[1].label, 'December 2025', 'another year is named');
  assert.deepEqual(periodChoices({ days: { '2027-01-02': {} } }, NOW).map((c) => c.value), ['2026-12', LAST_12_MONTHS], 'never a month after this one (a clock set back)');
});

test('a period covers its month, or the twelve months to today; anything unknown is this month', () => {
  assert.deepEqual(periodRange('2026-02', NOW), { from: '2026-02-01', to: '2026-02-28', month: '2026-02', kind: 'month' });
  assert.deepEqual(periodRange(LAST_12_MONTHS, NOW), { from: '2026-01-01', to: '2026-12-15', kind: 'year' });
  assert.equal(periodRange('../../etc', NOW).month, '2026-12');
});

test('voices are named by engine and model, and each says how it is paid for', () => {
  assert.equal(voiceLabel('openai|gpt-realtime-2.1-mini'), 'OpenAI · gpt-realtime-2.1-mini');
  assert.equal(voiceLabel('kokoro|'), 'Kokoro (in-browser)');
  assert.equal(voiceCost('kokoro|', bucket({})), 'free');
  assert.equal(voiceCost('localServer|', bucket({ unpricedMs: 1 })), 'server');
  assert.equal(voiceCost('openrouter|x', bucket({ unpricedMs: 1 })), 'unpriced');
  assert.equal(voiceCost('openai|gpt-realtime-2.1-mini', bucket({ micros: 5 })), 'priced');
  assert.deepEqual(voiceChoices(STORE).map((c) => c.value)[0], ALL_VOICES);
  assert.equal(voiceChoices(STORE).length, 6, 'all voices, then each voice with counts');
});

test('a month: generated and heard told apart, retries apart, spend with what it leaves out', () => {
  const view = usageView(STORE, { period: '2026-12', now: NOW });
  assert.equal(view.empty, false);
  assert.equal(view.totals.generatedMs, 390_000);
  assert.equal(view.totals.heardMs, 330_000, 'heard is what played, not what was made');
  assert.equal(view.totals.lostMs, 5000);
  assert.equal(view.totals.clips, 20);
  assert.equal(view.totals.failed, 1);
  assert.equal(view.totals.spending.micros, 120_000, 'only the priced voice costs');
  assert.equal(view.totals.spending.complete, false);
  assert.deepEqual(view.totals.spending.unpriced, ['openrouter|google/gemini-3.8-flash-tts']);
  assert.deepEqual(view.totals.spending.servers, ['localServer|'], 'a local server is listed apart, not as unpriced');
  assert.equal(view.series.length, 15, 'a point a day, up to today');
  assert.equal(view.slots, 31, 'on an axis of the whole month');
  assert.deepEqual(view.series[2], { key: '2026-12-03', label: '3', longLabel: 'Thu 3 Dec', generatedMs: 260_000, heardMs: 210_000, micros: 120_000 });
  assert.deepEqual(view.voices.map((v) => [v.key, v.cost]), [
    ['openai|gpt-realtime-2.1-mini', 'priced'], ['kokoro|', 'free'], ['localServer|', 'server'], ['openrouter|google/gemini-3.8-flash-tts', 'unpriced'],
  ], 'most audio first');
});

test('an earlier month runs to its last day; the last 12 months are a point a month', () => {
  assert.equal(usageView(STORE, { period: '2026-11', now: NOW }).series.length, 30);
  const year = usageView(STORE, { period: LAST_12_MONTHS, now: NOW });
  assert.equal(year.series.length, 12);
  assert.equal(year.slots, 12);
  assert.equal(year.series[10].key, '2026-11');
  assert.equal(year.series[10].micros, 160_000);
  assert.equal(year.series[11].generatedMs, 390_000);
  assert.equal(year.totals.spending.micros, 280_000);
});

test('one voice at a time', () => {
  const view = usageView(STORE, { period: '2026-12', voice: 'kokoro|', now: NOW });
  assert.equal(view.totals.generatedMs, 100_000);
  assert.equal(view.totals.spending.micros, 0);
  assert.equal(view.totals.spending.complete, true);
  assert.deepEqual(view.voices.map((v) => v.key), ['kokoro|']);
  assert.equal(usageView(STORE, { period: '2026-11', voice: 'kokoro|', now: NOW }).empty, true);
});

test('the limit: none until set, then this month against it', () => {
  assert.equal(limitView(STORE, {}, NOW), null);
  const status = limitView(STORE, { budget: { monthlyLimit: 0.15, warnAt: 0.8 } }, NOW);
  assert.equal(status.level, 'warning');
  assert.equal(status.spentMicros, 120_000);
  assert.equal(status.complete, false);
});

test('figures in words', () => {
  assert.equal(durationText(0), '0 s');
  assert.equal(durationText(44_600), '45 s');
  assert.equal(durationText(12 * 60_000), '12 min');
  assert.equal(durationText(3 * 3_600_000 + 5 * 60_000), '3 h 5 min');
  assert.equal(durationText(2 * 3_600_000), '2 h');
  assert.equal(moneyText(0), '$0.00');
  assert.equal(moneyText(4_999), 'under $0.01');
  assert.equal(moneyText(1_234_567), '$1.23');
  assert.equal(moneyText(1_234_000_000), '$1,234.00');
  assert.equal(dollarsText(2_500_000), '2.5');
});

test('CSV: a row a day a voice, in the period and voice chosen', () => {
  const csv = usageCsv(STORE, { period: '2026-12', now: NOW });
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, 5);
  assert.equal(lines[1], '2026-12-03,localServer,,3,0,3,900,60,0,0,60,0.000000,60');
  assert.equal(lines[2], '2026-12-03,openai,gpt-realtime-2.1-mini,10,0,11,3000,200,5,0,150,0.120000,0');
  assert.ok(csv.endsWith('\r\n'));
  assert.equal(usageCsv(STORE, { period: '2026-12', voice: 'kokoro|', now: NOW }).trimEnd().split('\r\n').length, 2);
  assert.equal(csvFileName('2026-11', NOW), 'narro-usage-2026-11.csv');
  assert.equal(csvFileName(LAST_12_MONTHS, NOW), 'narro-usage-last-12-months.csv');
});

test('CSV: a model name never becomes a spreadsheet formula', () => {
  const store = { days: { '2026-12-01': { 'openrouter|=cmd|x': bucket({ clips: 1 }), 'openrouter|@sum,"a"': bucket({ clips: 1 }) } } };
  const lines = usageCsv(store, { period: '2026-12', now: NOW }).trimEnd().split('\r\n');
  assert.ok(lines.some((line) => line.startsWith("2026-12-01,openrouter,'=cmd|x,")));
  assert.ok(lines.some((line) => line.startsWith(`2026-12-01,openrouter,"'@sum,""a""",`)));
});
