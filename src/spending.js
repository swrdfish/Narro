// What the cloud voices have cost, estimated from the usage counts (usage.js) and the prices in
// models.json "cost", and an optional monthly limit.
//
// Each clip is priced when it's recorded, at the price in force when its request was sent (prices
// change on dated days; see cost.js), and the cost is kept with the day's counts in millionths of a
// dollar. A later change to models.json never reprices what was already counted.
//
// Only models with a price in models.json are priced. A price per minute (OpenAI, Gemini) prices the
// audio made; a price per 1,000 characters (ElevenLabs, which bills the text sent: see cost.js) prices
// the characters actually sent, counted exactly, and is used whenever a price has one. OpenRouter,
// and any model without a price, are counted as unpriced, never as free: a total that leaves
// something out says so. A local server can be anyone's server, at no cost or some unknown one, so
// its audio is listed apart (`servers`), and doesn't make the total incomplete. In-browser and
// system voices are free.

import { priceEntryInForce } from './cost.js';
import { ENGINES } from './settings.js';
import { CLOUD_ENGINES, monthOf, summarise } from './usage.js';
import { serverCost } from './local-profiles.js';

/** How a voice is paid for: 'free', 'priced' (a price per minute or per character is known), or 'unpriced'. */
export function costClass(engine, model, prices, at = new Date()) {
  if (!Object.hasOwn(ENGINES, engine)) return 'unpriced';
  if (ENGINES[engine].kind === 'local' && engine !== 'localServer') return 'free';
  const { perMinute, per1kCharacters } = priceAt(prices, engine, model, at);
  return perMinute || per1kCharacters ? 'priced' : 'unpriced';
}

const positive = (value) => (Number.isFinite(value) && value > 0 ? value : undefined);

/**
 * The price of a cloud model in force at a time, as models.json writes it (priceEntryInForce):
 * `{ perMinute, per1kCharacters }`, each a positive number of dollars or undefined.
 */
export function priceAt(prices, engine, model, at = new Date()) {
  const entry = priceEntry(prices, engine, model);
  if (!entry) return { perMinute: undefined, per1kCharacters: undefined };
  const { price } = priceEntryInForce(entry, at instanceof Date ? at : new Date(at));
  return { perMinute: positive(price?.perMinute), per1kCharacters: positive(price?.per1kCharacters) };
}

/** The price per minute of a cloud model at a time, or undefined when none is known. */
export const perMinuteAt = (prices, engine, model, at = new Date()) => priceAt(prices, engine, model, at).perMinute;

/** The models.json "cost" entry for a model, if there is one. */
export function priceEntry(prices, engine, model) {
  const forEngine = prices && typeof prices === 'object' && Object.hasOwn(prices, engine) ? prices[engine] : null;
  if (!forEngine || typeof forEngine !== 'object' || typeof model !== 'string' || !Object.hasOwn(forEngine, model)) return undefined;
  const entry = forEngine[model];
  return entry && Array.isArray(entry.prices) ? entry : undefined;
}

/**
 * Prices a record into its day's bucket, for recordUsage's `extra`, at the price in force when the
 * request was sent: by the characters a provider billed (the clip's, if made, plus those of tries
 * cut off after the answer began) when the price has per1kCharacters, otherwise by the audio it made
 * (received, plus any lost on tries thrown away).
 */
export function pricing(prices) {
  return (bucket, record) => {
    const billedMs = (record.ok ? record.ms : 0) + record.lostMs;
    const billedChars = (record.ok ? record.chars : 0) + (record.lostChars ?? 0);
    const at = new Date(record.startedAt);
    const kind = costClass(record.engine, record.model, prices, at);
    if (kind === 'free') return;
    if (kind === 'unpriced') {
      bucket.unpricedMs += billedMs;
      return;
    }
    const { perMinute, per1kCharacters } = priceAt(prices, record.engine, record.model, at);
    if (per1kCharacters) {
      // The count of characters is exact, so this is the provider's own sum at its published rate.
      bucket.micros += Math.round((billedChars / 1000) * per1kCharacters * 1_000_000);
      return;
    }
    if (!billedMs) return;
    bucket.micros += Math.round((billedMs / 60_000) * perMinute * 1_000_000);
    if (priceEntry(prices, record.engine, record.model).estimated) bucket.estimatedPriceMs += billedMs;
  };
}

/**
 * Spending between two days from a usage store:
 * `{ micros, usd, complete, estimated, unpriced, unpricedMs, servers, serversMs }`.
 * `unpriced` lists the 'engine|model' cloud voices with no known price (so `complete` is false), and
 * `servers` the local servers used, whose cost (if any) isn't known; each with the audio made.
 */
export function spending(store, range) {
  const { total, byVoice } = summarise(store, range);
  const withAudio = Object.keys(byVoice).filter((key) => byVoice[key].unpricedMs > 0).sort();
  const isServer = (key) => key.split('|')[0] === 'localServer';
  const unpriced = withAudio.filter((key) => !isServer(key));
  const servers = withAudio.filter(isServer);
  const ms = (keys) => keys.reduce((sum, key) => sum + byVoice[key].unpricedMs, 0);
  return {
    micros: total.micros || 0,
    usd: (total.micros || 0) / 1_000_000,
    complete: unpriced.length === 0,
    estimated: (total.estimatedPriceMs || 0) > 0,
    unpriced,
    unpricedMs: ms(unpriced),
    servers,
    serversMs: ms(servers),
  };
}

// --- The monthly limit --------------------------------------------------------------------------

export const BUDGET_DEFAULTS = Object.freeze({ monthlyLimit: 0, warnAt: 0.8, whenReached: 'warn' });
// What happens once the limit is reached: 'warn' reads on and says so; 'stop' makes no new speech
// with a paid voice; 'fallback' makes none either, and reads on with a free voice from the reader's
// fallbacks (fallback.js), never a paid one.
export const BUDGET_ACTIONS = Object.freeze(['warn', 'stop', 'fallback']);
/** Whether `whenReached` stops paid voices at the limit. */
export const stopsAtLimit = (whenReached) => whenReached === 'stop' || whenReached === 'fallback';

/**
 * Whether the limit holds back reading with `settings`: a cloud voice, priced or not, or a saved
 * server the reader marked as paid (local-profiles.js serverCost). A server of unknown cost, and the
 * voices on this computer, are never held back.
 */
export function paidVoice(settings) {
  const engine = settings?.engine;
  return CLOUD_ENGINES.includes(engine) || (engine === 'localServer' && serverCost(settings) === 'paid');
}
const MAX_LIMIT = 100_000;

/** The limit settings, checked: off (0) unless a positive amount of dollars is set. */
export function budgetSettings(settings) {
  const raw = settings?.budget && typeof settings.budget === 'object' ? settings.budget : {};
  const limit = Number(raw.monthlyLimit);
  const warnAt = Number(raw.warnAt);
  return {
    monthlyLimit: Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_LIMIT) : 0,
    warnAt: Number.isFinite(warnAt) && warnAt >= 0.1 && warnAt <= 1 ? warnAt : BUDGET_DEFAULTS.warnAt,
    whenReached: BUDGET_ACTIONS.includes(raw.whenReached) ? raw.whenReached : BUDGET_DEFAULTS.whenReached,
  };
}

/** Whether a limit is set at all. With none, nothing about reading changes. */
export const budgetOn = (settings) => budgetSettings(settings).monthlyLimit > 0;

/**
 * Where this month's spending stands against the limit, or null when there is no limit.
 * level: 'under', 'warning' (at or past warnAt of the limit) or 'reached'.
 */
export function budgetStatus(store, settings, now = Date.now()) {
  const budget = budgetSettings(settings);
  if (!budget.monthlyLimit) return null;
  const month = monthOf(now);
  const spent = spending(store, month);
  const limitMicros = Math.round(budget.monthlyLimit * 1_000_000);
  const fraction = spent.micros / limitMicros;
  const level = fraction >= 1 ? 'reached' : fraction >= budget.warnAt ? 'warning' : 'under';
  return {
    month: month.month, limitMicros, spentMicros: spent.micros, fraction, level,
    whenReached: budget.whenReached, warnAt: budget.warnAt, complete: spent.complete, unpriced: spent.unpriced, servers: spent.servers,
  };
}

const dollars = (micros) => `$${(micros / 1_000_000).toFixed(2)}`;

/**
 * Whether a clip may be synthesized: refused only when the limit is reached, set to stop paid voices
 * ('stop' or 'fallback'), and the voice costs money: `voice` is { engine, paid }, `paid` as paidVoice
 * says (by default, any cloud voice, priced or not, since a limit means "stop spending"). Free voices
 * and servers of unknown cost always may.
 */
export function admit(status, voice) {
  const { engine, paid = CLOUD_ENGINES.includes(engine) } = typeof voice === 'string' ? { engine: voice } : (voice || {});
  if (!status || status.level !== 'reached' || !stopsAtLimit(status.whenReached) || paid !== true) return { allow: true };
  const limit = dollars(status.limitMicros);
  return {
    allow: false,
    message: status.whenReached === 'fallback'
      ? `This month's spending limit of ${limit} is reached, and no free fallback voice could read on. Add one in Fallbacks, raise the limit, or choose a free voice.`
      : `Narro stopped: this month's spending limit of ${limit} is reached. Raise it in Narro's settings, or choose a free voice.`,
  };
}

const LEVELS = ['under', 'warning', 'reached'];

/**
 * What to tell the reader when spending moves up a level, once a month per level: the text, and
 * the level to remember as told. `told` is the last told, as { month, level }.
 */
export function budgetNotice(status, told) {
  if (!status || status.level === 'under') return null;
  const already = told?.month === status.month ? LEVELS.indexOf(told.level) : 0;
  if (LEVELS.indexOf(status.level) <= already) return null;
  const spent = dollars(status.spentMicros);
  const limit = dollars(status.limitMicros);
  const partial = status.complete ? '' : ' Some voices have no known price and aren\'t counted.';
  const text = status.level === 'warning'
    ? `About ${spent} of this month's ${limit} spending limit used.${partial}`
    : status.whenReached === 'stop'
      ? `This month's ${limit} spending limit is reached (about ${spent}). Paid voices won't make new speech until next month.${partial}`
      : status.whenReached === 'fallback'
        ? `This month's ${limit} spending limit is reached (about ${spent}). Paid voices won't make new speech until next month; a free fallback voice reads on.${partial}`
        : `This month's ${limit} spending limit is reached (about ${spent}). Narro keeps reading.${partial}`;
  return { text, told: { month: status.month, level: status.level } };
}

/**
 * Runs `synthesize()` if the limit allows the voice. `check({ engine, paid })` asks the service
 * worker and answers { allow, message?, notice? }; it is asked only when a limit is set and the voice
 * is a paid one (paidVoice): reading, prefetching, a backup voice and a preview alike. When the limit
 * stops paid voices ('stop' or 'fallback'), a new paid request needs the worker's yes: no answer, or
 * one that isn't a yes, raises `budget-unavailable` and nothing is sent.
 */
export async function withinBudget(settings, synthesize, { check, onNotice } = {}) {
  const budget = budgetSettings(settings);
  if (budget.monthlyLimit > 0 && paidVoice(settings)) {
    let answer = null;
    try {
      answer = await check({ engine: settings.engine, paid: true });
    } catch {}
    if (answer?.notice) onNotice?.(answer.notice);
    if (answer?.allow === false) throw Object.assign(new Error(answer.message || 'The spending limit is reached.'), { code: 'budget-reached' });
    if (stopsAtLimit(budget.whenReached) && answer?.allow !== true) {
      throw Object.assign(new Error("Narro couldn't check this month's spending limit, so nothing was sent to the paid voice."), { code: 'budget-unavailable' });
    }
  }
  return synthesize();
}
