// What the settings page shows of usage and spending, worked out from the stored counts (usage.js)
// and the prices kept with them (spending.js). Pure, so it's tested without a browser; the page
// (usage-section.js) only draws it.

import { ENGINES } from './settings.js';
import { summarise, monthOf, dayKey } from './usage.js';
import { spending, budgetStatus, budgetSettings } from './spending.js';

/** The voice filter's value for every voice. */
export const ALL_VOICES = '';
/** The period filter's value for the last twelve months, by month. */
export const LAST_12_MONTHS = 'year';

const isMonth = (value) => typeof value === 'string' && /^\d{4}-\d{2}$/.test(value);
const monthName = (month) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1)
  .toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
// The month alone in the current year ("November"), with its year otherwise ("November 2025").
const shortMonthName = (month, current) => (month.slice(0, 4) === current.slice(0, 4)
  ? new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).toLocaleDateString('en-GB', { month: 'long' })
  : monthName(month));

/**
 * The periods to choose from: this month (so far), then each earlier month with counts, newest
 * first, then the last twelve months. `{ value, label }`; a month of this year is named without it.
 */
export function periodChoices(store, now = Date.now()) {
  const current = monthOf(now).month;
  const months = new Set([current]);
  for (const day of Object.keys(store?.days ?? {})) if (day.slice(0, 7) <= current) months.add(day.slice(0, 7));
  return [
    ...[...months].sort().reverse().map((month) => ({
      value: month,
      label: month === current ? `${shortMonthName(month, current)} (so far)` : shortMonthName(month, current),
    })),
    { value: LAST_12_MONTHS, label: 'Last 12 months' },
  ];
}

/** The days a period covers: `{ from, to, kind: 'month' | 'year', month? }`; this month for anything unknown. */
export function periodRange(period, now = Date.now()) {
  if (period === LAST_12_MONTHS) {
    const d = new Date(now);
    return { from: dayKey(new Date(d.getFullYear(), d.getMonth() - 11, 1)), to: dayKey(now), kind: 'year' };
  }
  const month = isMonth(period) ? period : monthOf(now).month;
  return { ...monthOf(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 15).getTime()), kind: 'month' };
}

/** 'engine|model' → its parts. */
export const voiceParts = (key) => {
  const at = key.indexOf('|');
  return at < 0 ? { engine: key, model: '' } : { engine: key.slice(0, at), model: key.slice(at + 1) };
};

/** How a voice is named on the page: "OpenAI · gpt-realtime-2.1-mini", "Kokoro (in-browser)". */
export function voiceLabel(key) {
  const { engine, model } = voiceParts(key);
  const name = Object.hasOwn(ENGINES, engine) ? ENGINES[engine].label : engine;
  return model ? `${name} · ${model}` : name;
}

/** How a voice is paid for, for the page: 'free', 'priced', 'unpriced' (a cloud voice without a price) or 'server'. */
export function voiceCost(key, bucket) {
  const { engine } = voiceParts(key);
  if (engine === 'localServer') return 'server';
  if (Object.hasOwn(ENGINES, engine) && ENGINES[engine].kind === 'local') return 'free';
  return bucket.unpricedMs > 0 ? 'unpriced' : 'priced';
}

/** The voices with any counts at all, for the voice filter: `{ value, label }`, by name. */
export function voiceChoices(store) {
  const keys = new Set();
  for (const buckets of Object.values(store?.days ?? {})) for (const key of Object.keys(buckets)) keys.add(key);
  return [
    { value: ALL_VOICES, label: 'All voices' },
    ...[...keys].map((key) => ({ value: key, label: voiceLabel(key) })).sort((a, b) => a.label.localeCompare(b.label)),
  ];
}

// The store, with only one voice's counts when a voice is chosen.
function only(store, voice) {
  if (!voice) return store;
  const days = {};
  for (const [day, buckets] of Object.entries(store?.days ?? {})) if (Object.hasOwn(buckets, voice)) days[day] = { [voice]: buckets[voice] };
  return { ...store, days };
}

const n = (value) => (Number.isFinite(value) ? value : 0);

/**
 * Everything the usage section shows for a period and voice:
 * - `totals`: generatedMs (audio received), lostMs (made on tries thrown away), heardMs (played),
 *   clips, failed, attempts, chars, and spending ({ micros, complete, estimated, unpriced, servers });
 * - `series`: one point per day (a month) or per month (the last twelve), up to today:
 *   { key, label, longLabel, generatedMs, heardMs, micros }; `slots`, the places on the axis;
 * - `voices`: per voice, most audio first: { key, label, cost, generatedMs, lostMs, heardMs, clips, failed, chars, micros }.
 */
export function usageView(store, { period, voice = ALL_VOICES, now = Date.now() } = {}) {
  const range = periodRange(period, now);
  const chosen = only(store ?? { days: {} }, voice);
  const { total, byVoice, byDay } = summarise(chosen, range);
  const spent = spending(chosen, range);
  const today = dayKey(now);

  const series = [];
  if (range.kind === 'month') {
    const [y, m] = [Number(range.from.slice(0, 4)), Number(range.from.slice(5, 7)) - 1];
    for (let d = 1; ; d++) {
      const day = dayKey(new Date(y, m, d));
      if (day.slice(0, 7) !== range.from.slice(0, 7) || day > today) break;
      const b = byDay[day] ?? {};
      series.push({
        key: day,
        label: String(d),
        longLabel: new Date(y, m, d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
        generatedMs: n(b.ms), heardMs: n(b.heardMs), micros: n(b.micros),
      });
    }
  } else {
    const d = new Date(now);
    for (let back = 11; back >= 0; back--) {
      const first = new Date(d.getFullYear(), d.getMonth() - back, 1);
      const month = dayKey(first).slice(0, 7);
      const point = { key: month, label: first.toLocaleDateString('en-GB', { month: 'narrow' }), longLabel: monthName(month), generatedMs: 0, heardMs: 0, micros: 0 };
      for (const [day, b] of Object.entries(byDay)) {
        if (day.slice(0, 7) !== month) continue;
        point.generatedMs += n(b.ms);
        point.heardMs += n(b.heardMs);
        point.micros += n(b.micros);
      }
      series.push(point);
    }
  }

  const voices = Object.entries(byVoice).map(([key, b]) => ({
    key,
    label: voiceLabel(key),
    cost: voiceCost(key, b),
    generatedMs: n(b.ms), lostMs: n(b.lostMs), heardMs: n(b.heardMs),
    clips: n(b.clips), failed: n(b.failed), chars: n(b.chars), micros: n(b.micros),
  })).sort((a, b) => (b.generatedMs + b.heardMs) - (a.generatedMs + a.heardMs) || a.label.localeCompare(b.label));

  return {
    range,
    // Places on the time axis: every day of the month (days after today have no point), or 12 months.
    slots: range.kind === 'month' ? Number(range.to.slice(8, 10)) : 12,
    totals: {
      generatedMs: n(total.ms), lostMs: n(total.lostMs), heardMs: n(total.heardMs),
      clips: n(total.clips), failed: n(total.failed), attempts: n(total.attempts), chars: n(total.chars),
      spending: spent,
    },
    series,
    voices,
    empty: !Object.keys(byVoice).length,
  };
}

/**
 * This month's limit, for the page: null without one, else `{ limitMicros, spentMicros, fraction,
 * level ('under' | 'warning' | 'reached'), whenReached, warnAt, complete, unpriced, servers }`.
 */
export function limitView(store, settings, now = Date.now()) {
  return budgetStatus(store ?? { days: {} }, settings ?? {}, now);
}

/** The limit settings as the page's fields show them. */
export const limitFields = (settings) => budgetSettings(settings);

// --- Words and numbers -------------------------------------------------------------------------

/** "45 s", "12 min", "3 h 5 min". */
export function durationText(ms) {
  const seconds = Math.round(n(ms) / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const min = minutes % 60;
  return min ? `${h} h ${min} min` : `${h} h`;
}

/** "$0.42"; "under $0.01" for a cost too small to show in cents; "$0.00" for none. */
export function moneyText(micros) {
  const value = n(micros);
  if (value <= 0) return '$0.00';
  if (value < 5_000) return 'under $0.01';
  return `$${(value / 1_000_000).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Dollars as the limit field shows them: "5", "2.5". */
export const dollarsText = (micros) => String(Math.round(n(micros) / 10_000) / 100);

// --- CSV ---------------------------------------------------------------------------------------

export const CSV_COLUMNS = Object.freeze([
  'date', 'engine', 'model', 'clips', 'failed_clips', 'attempts', 'characters',
  'generated_seconds', 'lost_seconds', 'estimated_seconds', 'heard_seconds', 'estimated_cost_usd', 'unpriced_seconds',
]);

// A field as CSV (RFC 4180), and never as a spreadsheet formula: text starting with = + - @ gets a
// leading apostrophe, as OWASP advises against CSV injection.
function csvField(value) {
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
const secondsOf = (ms) => Math.round(n(ms) / 100) / 10;

/** The counts of a period (and voice), one row a day a voice, as CSV text with a header line. */
export function usageCsv(store, { period, voice = ALL_VOICES, now = Date.now() } = {}) {
  const range = periodRange(period, now);
  const chosen = only(store ?? { days: {} }, voice);
  const rows = [CSV_COLUMNS.join(',')];
  for (const day of Object.keys(chosen.days).sort()) {
    if (day < range.from || day > range.to) continue;
    for (const key of Object.keys(chosen.days[day]).sort()) {
      const b = chosen.days[day][key];
      const { engine, model } = voiceParts(key);
      rows.push([
        day, engine, model, n(b.clips), n(b.failed), n(b.attempts), n(b.chars),
        secondsOf(b.ms), secondsOf(b.lostMs), secondsOf(b.estimatedMs), secondsOf(b.heardMs),
        (n(b.micros) / 1_000_000).toFixed(6), secondsOf(b.unpricedMs),
      ].map(csvField).join(','));
    }
  }
  return `${rows.join('\r\n')}\r\n`;
}

/** A file name for a period's CSV: narro-usage-2026-12.csv, narro-usage-last-12-months.csv. */
export function csvFileName(period, now = Date.now()) {
  const range = periodRange(period, now);
  return range.kind === 'year' ? 'narro-usage-last-12-months.csv' : `narro-usage-${range.month}.csv`;
}
