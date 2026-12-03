import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  costClass, perMinuteAt, pricing, spending, budgetSettings, budgetOn, budgetStatus, admit, budgetNotice, withinBudget, BUDGET_DEFAULTS,
  requiresBudgetCheck, stopsAtLimit,
} from '../src/spending.js';
import { recordUsage, loadUsage, emptyBucket, normaliseRecord, monthOf, CLOUD_ENGINES } from '../src/usage.js';
import { inProcessLocks } from '../src/locks.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { setServerCost } from '../src/local-profiles.js';
import { fakeArea } from './helpers/fake-storage.js';

const PRICES = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8')).cost;
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 12, 3);
let n = 0;
const record = (fields = {}) => normaliseRecord({
  id: `spend${String(++n).padStart(6, '0')}`, engine: 'gemini', model: 'gemini-3.8-flash-tts', startedAt: NOW, ok: true, chars: 900, ms: 60_000, attempts: 1, ...fields,
}, fields.startedAt ?? NOW);
const priced = (r, prices = PRICES) => {
  const bucket = emptyBucket();
  pricing(prices)(bucket, r);
  return bucket;
};

// --- What each voice costs ---------------------------------------------------------------------------

test('in-browser and system voices are free; a local server and voices without a price are unpriced, never free', () => {
  for (const engine of ['kokoro', 'supertonic', 'piper', 'kitten', 'system']) assert.equal(costClass(engine, '', PRICES), 'free', engine);
  assert.equal(costClass('localServer', '', PRICES), 'unpriced');
  assert.equal(costClass('elevenlabs', 'eleven_flash_v2_5', PRICES), 'priced', 'by the characters sent');
  assert.equal(costClass('elevenlabs', 'eleven_turbo_v2_5', PRICES), 'unpriced', 'retired: no price in models.json');
  assert.equal(costClass('openrouter', 'google/gemini-3.8-flash-tts', PRICES), 'unpriced');
  assert.equal(costClass('openai', 'gpt-realtime-2.1-mini', PRICES), 'priced');
  assert.equal(costClass('openai', 'a-model-not-in-the-table', PRICES), 'unpriced');
  assert.equal(costClass('openai', 'constructor', PRICES), 'unpriced');
  assert.equal(costClass('__proto__', '', PRICES), 'unpriced');
});

test('every model with a price in models.json is priced', () => {
  for (const [engine, models] of Object.entries(PRICES)) {
    if (engine.startsWith('_')) continue;
    for (const model of Object.keys(models)) assert.equal(costClass(engine, model, PRICES, new Date(NOW)), 'priced', `${engine} ${model}`);
  }
});

test('a clip is priced at the price in force when its request was sent, changing at local midnight', () => {
  assert.equal(perMinuteAt(PRICES, 'gemini', 'gemini-3.8-flash-tts', new Date(at(2026, 12, 31, 23, 59))), 0.0135);
  assert.equal(perMinuteAt(PRICES, 'gemini', 'gemini-3.8-flash-tts', new Date(at(2027, 1, 1, 0, 0))), 0.027);
  const lateDecember = record({ startedAt: at(2026, 12, 31, 23, 59) });
  const newYear = record({ startedAt: at(2027, 1, 1, 0, 0) });
  assert.equal(priced(lateDecember).micros, 13_500, 'one minute at $0.0135');
  assert.equal(priced(newYear).micros, 27_000, 'one minute at $0.027');
});

test('lost audio from thrown-away tries is charged; a failure with none costs nothing', () => {
  assert.equal(priced(record({ ms: 30_000, lostMs: 30_000 })).micros, 13_500);
  assert.equal(priced(record({ ok: false, ms: 0, lostMs: 60_000 })).micros, 13_500, 'given up on, but the provider made the audio');
  assert.equal(priced(record({ ok: false, ms: 99_999, lostMs: 0 })).micros, 0, 'a failed clip received no audio to pay for');
});

test('free voices add nothing; unpriced ones add to unpricedMs; an estimated price is marked', () => {
  assert.deepEqual(priced(record({ engine: 'kokoro', model: '' })), emptyBucket());
  const router = priced(record({ engine: 'openrouter', model: 'google/gemini-3.8-flash-tts', ms: 4000 }));
  assert.equal(router.micros, 0);
  assert.equal(router.unpricedMs, 4000);
  const estimated = priced(record({ engine: 'openai', model: 'gpt-4o-mini-tts', ms: 60_000 }));
  assert.equal(estimated.micros, 14_400);
  assert.equal(estimated.estimatedPriceMs, 60_000);
});

test('without prices (models.json unreadable), paid clips are counted as unpriced, not lost', () => {
  const bucket = priced(record(), {});
  assert.equal(bucket.micros, 0);
  assert.equal(bucket.unpricedMs, 60_000);
});

test('a cost once counted keeps the price it was counted at', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  await recordUsage(storage, record(), { now: NOW, locks, extra: pricing(PRICES) });
  const doubled = structuredClone(PRICES);
  doubled.gemini['gemini-3.8-flash-tts'].prices = [{ perMinute: 1 }];
  await recordUsage(storage, record(), { now: NOW, locks, extra: Promise.resolve(pricing(doubled)) });
  assert.equal(spending(await loadUsage(storage), monthOf(NOW)).micros, 13_500 + 1_000_000);
});

test('spending says when it leaves voices out, and when a price was an estimate', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  const extra = pricing(PRICES);
  await recordUsage(storage, record({ ms: 120_000 }), { now: NOW, locks, extra });
  let total = spending(await loadUsage(storage), monthOf(NOW));
  assert.deepEqual(total, { micros: 27_000, usd: 0.027, complete: true, estimated: false, unpriced: [], unpricedMs: 0, servers: [], serversMs: 0 });
  await recordUsage(storage, record({ engine: 'openrouter', model: 'google/gemini-3.8-flash-tts' }), { now: NOW, locks, extra });
  await recordUsage(storage, record({ engine: 'openai', model: 'gpt-4o-mini-tts' }), { now: NOW, locks, extra });
  total = spending(await loadUsage(storage), monthOf(NOW));
  assert.equal(total.complete, false);
  assert.deepEqual(total.unpriced, ['openrouter|google/gemini-3.8-flash-tts']);
  assert.equal(total.unpricedMs, 60_000);
  assert.equal(total.estimated, true);
});

// --- ElevenLabs: billed by the characters sent ----------------------------------------------------

test('ElevenLabs is priced from the characters actually sent, at its rate per 1,000 (models.json)', () => {
  // $0.08 per 1,000 characters for Multilingual v2 and v3; $0.04 for Flash (elevenlabs.io/pricing/api, 3 December 2026).
  const v2 = priced(record({ engine: 'elevenlabs', model: 'eleven_multilingual_v2', chars: 2_500, ms: 150_000 }));
  assert.equal(v2.micros, 200_000, '2,500 characters at $0.08 per 1,000 is $0.20, whatever the audio length');
  assert.equal(v2.unpricedMs, 0);
  assert.equal(v2.estimatedPriceMs, 0, 'an exact count at the published rate');
  const flash = priced(record({ engine: 'elevenlabs', model: 'eleven_flash_v2_5', chars: 1_000, ms: 1 }));
  assert.equal(flash.micros, 40_000);
  assert.equal(priced(record({ engine: 'elevenlabs', model: 'eleven_v3', chars: 1, ms: 60_000 })).micros, 80);
});

test('ElevenLabs: tries cut off after the answer began are billed by their text too; refused tries are not', () => {
  const cut = record({ engine: 'elevenlabs', model: 'eleven_v3', chars: 1_000, lostChars: 2_000, lostMs: 120_000, attempts: 3 });
  assert.equal(priced(cut).micros, 240_000, 'the clip and two cut-off tries: 3,000 characters');
  const failed = record({ engine: 'elevenlabs', model: 'eleven_v3', ok: false, chars: 1_000, ms: 0, lostChars: 1_000, lostMs: 60_000, attempts: 3 });
  assert.equal(priced(failed).micros, 80_000, 'a clip never made is billed only for what began');
  assert.equal(priced(record({ engine: 'elevenlabs', model: 'eleven_v3', ok: false, chars: 1_000, ms: 0, attempts: 3 })).micros, 0);
});

test('a per-character price takes the dated price in force when the clip was asked for', () => {
  const prices = { elevenlabs: { m: { prices: [{ per1kCharacters: 0.1 }, { from: '2026-12-10', per1kCharacters: 0.2 }] } } };
  assert.equal(priced(record({ engine: 'elevenlabs', model: 'm', chars: 1_000 }), prices).micros, 100_000);
  const later = record({ engine: 'elevenlabs', model: 'm', chars: 1_000, startedAt: at(2026, 12, 10, 0, 1) });
  assert.equal(priced(later, prices).micros, 200_000);
  assert.equal(costClass('elevenlabs', 'm', prices), 'priced');
});

test('an ElevenLabs model without a price is unpriced, and a per-minute-only price is still by the minute', () => {
  const none = priced(record({ engine: 'elevenlabs', model: 'eleven_turbo_v2_5', chars: 1_000, ms: 60_000 }));
  assert.equal(none.micros, 0);
  assert.equal(none.unpricedMs, 60_000);
  const perMinute = { elevenlabs: { m: { prices: [{ perMinute: 0.06 }], estimated: true } } };
  const bucket = priced(record({ engine: 'elevenlabs', model: 'm', chars: 1_000, ms: 30_000 }), perMinute);
  assert.equal(bucket.micros, 30_000);
  assert.equal(bucket.estimatedPriceMs, 30_000);
});

test('local servers are listed apart, as of unknown cost, and leave the total complete', async () => {
  const store = await storeWith(
    record({ ms: 60_000 }), // Gemini: $0.0135
    record({ engine: 'localServer', model: 'kokoro', ms: 90_000 }),
    record({ engine: 'elevenlabs', model: 'eleven_v3', chars: 500, ms: 30_000 }), // $0.04
  );
  const total = spending(store, monthOf(NOW));
  assert.equal(total.micros, 13_500 + 40_000);
  assert.deepEqual(total.servers, ['localServer|']);
  assert.equal(total.serversMs, 90_000);
  assert.deepEqual(total.unpriced, []);
  assert.equal(total.complete, true);
  assert.deepEqual(budgetStatus(store, { budget: { monthlyLimit: 1 } }, NOW).servers, ['localServer|']);
});

// --- The monthly limit --------------------------------------------------------------------------

test('there is no limit unless one is set, and odd values are made safe', () => {
  assert.deepEqual(budgetSettings(DEFAULT_SETTINGS), BUDGET_DEFAULTS);
  assert.equal(budgetOn(DEFAULT_SETTINGS), false);
  assert.equal(budgetOn({}), false);
  assert.deepEqual(budgetSettings({ budget: { monthlyLimit: '5', warnAt: 7, whenReached: 'explode' } }), { monthlyLimit: 5, warnAt: 0.8, whenReached: 'warn' });
  assert.equal(budgetSettings({ budget: { monthlyLimit: -3 } }).monthlyLimit, 0);
  assert.equal(budgetSettings({ budget: { monthlyLimit: Infinity } }).monthlyLimit, 0);
  assert.equal(budgetSettings({ budget: { monthlyLimit: 1e9 } }).monthlyLimit, 100_000);
});

async function storeWith(...records) {
  const storage = fakeArea();
  const locks = inProcessLocks();
  for (const r of records) await recordUsage(storage, r, { now: NOW, locks, extra: pricing(PRICES) });
  return loadUsage(storage);
}

test('the limit counts this month only, and rises through warning to reached', async () => {
  const store = await storeWith(
    record({ startedAt: at(2026, 11, 30), ms: 600_000 }), // last month: not counted
    record({ ms: 240_000 }), // $0.054
  );
  const limit = (monthlyLimit, extra = {}) => budgetStatus(store, { budget: { monthlyLimit, ...extra } }, NOW);
  assert.equal(budgetStatus(store, DEFAULT_SETTINGS, NOW), null, 'no limit, no status');
  assert.equal(limit(1).level, 'under');
  assert.equal(limit(1).spentMicros, 54_000);
  assert.equal(limit(0.06).level, 'warning', '90% of the limit');
  assert.equal(limit(0.06, { warnAt: 0.95 }).level, 'under');
  assert.equal(limit(0.05).level, 'reached');
  assert.equal(limit(0.054).level, 'reached', 'exactly at the limit');
});

test('a reached limit set to stop refuses paid voices only; warn never refuses', () => {
  const reached = { level: 'reached', whenReached: 'stop', limitMicros: 5_000_000 };
  for (const engine of [...CLOUD_ENGINES, 'localServer']) {
    assert.equal(admit(reached, engine).allow, false, engine);
    assert.match(admit(reached, engine).message, /spending limit of \$5\.00 is reached/);
  }
  for (const engine of ['kokoro', 'piper', 'kitten', 'supertonic', 'system']) assert.equal(admit(reached, engine).allow, true, engine);
  assert.equal(admit({ ...reached, whenReached: 'warn' }, 'openai').allow, true);
  assert.equal(admit({ ...reached, level: 'warning' }, 'openai').allow, true);
  assert.equal(admit(null, 'openai').allow, true, 'no limit');
});

test('each level is told once a month, and a new month starts over', () => {
  const status = (level, month = '2026-12') => ({ level, month, spentMicros: 4_100_000, limitMicros: 5_000_000, whenReached: 'warn', complete: true });
  const warning = budgetNotice(status('warning'), undefined);
  assert.match(warning.text, /About \$4\.10 of this month's \$5\.00 spending limit used\./);
  assert.equal(budgetNotice(status('warning'), warning.told), null, 'told already');
  const reached = budgetNotice(status('reached'), warning.told);
  assert.match(reached.text, /limit is reached .* Narro keeps reading/);
  assert.equal(budgetNotice(status('warning'), reached.told), null, 'never told a lower level after a higher one');
  assert.ok(budgetNotice(status('warning', '2027-01'), reached.told), 'a new month');
  assert.equal(budgetNotice(status('under'), undefined), null);
  assert.match(budgetNotice({ ...status('reached'), whenReached: 'stop', complete: false }, undefined).text, /won't make new speech.*no known price/);
});

test('without a limit nothing is asked and nothing changes; free voices are never asked about', async () => {
  let asked = 0;
  const check = async () => { asked++; return { allow: false, message: 'no' }; };
  const clip = Symbol('clip');
  assert.equal(await withinBudget({ engine: 'openai', budget: { monthlyLimit: 0 } }, async () => clip, { check }), clip);
  assert.equal(await withinBudget({ engine: 'kokoro', budget: { monthlyLimit: 5 } }, async () => clip, { check }), clip);
  assert.equal(asked, 0);
});

test('a reached stop limit refuses the clip before any request and reports the notice', async () => {
  let made = 0;
  const synthesize = async () => { made++; return 'clip'; };
  const settings = { engine: 'gemini', budget: { monthlyLimit: 5, whenReached: 'stop' } };
  const notices = [];
  await assert.rejects(
    withinBudget(settings, synthesize, { check: async () => ({ allow: false, message: 'Narro stopped: limit.', notice: 'Limit reached.' }), onNotice: (t) => notices.push(t) }),
    (error) => error.code === 'budget-reached' && /Narro stopped/.test(error.message),
  );
  assert.equal(made, 0);
  assert.deepEqual(notices, ['Limit reached.']);

  assert.equal(await withinBudget(settings, synthesize, { check: async () => ({ allow: true }) }), 'clip');
});

test('a paid clip needs a positive budget decision in stop mode; warning mode tolerates an unavailable check', async () => {
  for (const check of [
    async () => { throw new Error('worker asleep'); },
    async () => null,
    async () => ({ unavailable: true }),
    async () => ({ allow: 'true' }),
  ]) {
    let calls = 0;
    const synthesize = async () => ++calls;
    const settings = { engine: 'gemini', budget: { monthlyLimit: 5, whenReached: 'stop' } };
    await assert.rejects(withinBudget(settings, synthesize, { check }), { code: 'budget-unavailable' });
    assert.equal(calls, 0);
    settings.budget.whenReached = 'warn';
    assert.equal(await withinBudget(settings, synthesize, { check }), 1);
  }
});

// --- Switching to a free fallback at the limit, and servers marked paid --------------------------

test('the limit can switch to a free fallback: paid voices are refused as for stop, with their own words', () => {
  assert.equal(budgetSettings({ budget: { monthlyLimit: 5, whenReached: 'fallback' } }).whenReached, 'fallback');
  assert.deepEqual(['warn', 'stop', 'fallback', 'other'].map(stopsAtLimit), [false, true, true, false]);
  const reached = { level: 'reached', whenReached: 'fallback', limitMicros: 5_000_000 };
  for (const engine of [...CLOUD_ENGINES, 'localServer']) assert.equal(admit(reached, engine).allow, false, engine);
  assert.match(admit(reached, 'openai').message, /limit of \$5\.00 is reached, and no free fallback voice could read on\. Add one in Fallbacks/);
  for (const engine of ['kokoro', 'kitten', 'system']) assert.equal(admit(reached, engine).allow, true, engine);
  const told = budgetNotice({ level: 'reached', month: '2026-12', spentMicros: 5_100_000, limitMicros: 5_000_000, whenReached: 'fallback', complete: true }, undefined);
  assert.match(told.text, /Paid voices won't make new speech until next month; a free fallback voice reads on\./);
});

test('the spending limit holds paid and unknown-cost servers and permits a confirmed free server', async () => {
  const server = (cost) => {
    const profile = { id: 'g', baseUrl: 'http://garage.lan:8880/v1' };
    if (cost) setServerCost(profile, cost);
    return { engine: 'localServer', activeLocalProfile: 'g', localServer: { baseUrl: profile.baseUrl }, localServerProfiles: [profile] };
  };
  assert.equal(requiresBudgetCheck(server('paid')), true);
  assert.equal(requiresBudgetCheck(server('free')), false);
  assert.equal(requiresBudgetCheck(server()), true, 'unclassified server');
  assert.equal(requiresBudgetCheck({ engine: 'openrouter' }), true, 'any cloud voice, priced or not');
  assert.equal(requiresBudgetCheck({ engine: 'kokoro' }), false);

  const reached = { level: 'reached', whenReached: 'stop', limitMicros: 5_000_000 };
  assert.equal(admit(reached, 'localServer').allow, false);
  assert.equal(admit({ ...reached, whenReached: 'warn' }, 'localServer').allow, true);

  const asked = [];
  let made = 0;
  const check = async (voice) => { asked.push(voice); return { allow: false, message: 'limit' }; };
  const limited = (s) => ({ ...s, budget: { monthlyLimit: 5, whenReached: 'stop' } });
  await assert.rejects(withinBudget(limited(server('paid')), async () => ++made, { check }), { code: 'budget-reached' });
  await assert.rejects(withinBudget(limited(server()), async () => ++made, { check }), { code: 'budget-reached' });
  assert.equal(made, 0, 'neither request left');
  assert.deepEqual(asked, [{ engine: 'localServer' }, { engine: 'localServer' }]);
  assert.equal(await withinBudget(limited(server('free')), async () => ++made, { check }), 1);
  assert.equal(asked.length, 2, 'a confirmed free server needs no decision');
  // Set to switch to a fallback, an unanswered check refuses as for stop.
  const fallbackMode = { engine: 'gemini', budget: { monthlyLimit: 5, whenReached: 'fallback' } };
  await assert.rejects(withinBudget(fallbackMode, async () => ++made, { check: async () => null }), { code: 'budget-unavailable' });
  assert.equal(made, 1);
});

test('a backup or preview voice carries the limit: asked about like the main voice, nothing made when refused', async () => {
  const { targetSettings } = await import('../src/voice-targets.js');
  const main = { ...structuredClone(DEFAULT_SETTINGS), engine: 'kokoro', budget: { monthlyLimit: 5, whenReached: 'stop' } };
  const backup = targetSettings(main, { engine: 'gemini', options: { voice: 'Kore' } });
  let made = 0;
  const asked = [];
  await assert.rejects(withinBudget(backup, async () => ++made, { check: async (v) => { asked.push(v); return { allow: false, message: 'limit' }; } }), { code: 'budget-reached' });
  assert.deepEqual([made, asked], [0, [{ engine: 'gemini' }]]);
  assert.equal(await withinBudget(main, async () => ++made, { check: async () => ({ allow: false }) }), 1, 'the free main voice reads');
});
