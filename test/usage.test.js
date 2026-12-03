import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  USAGE_KEY, KEEP_DAYS, applyRecord, dayKey, monthOf, normaliseRecord, recordUsage, loadUsage, clearUsage, summarise, wavDurationMs,
  synthesizeCounted, estimateMs, usageModel, newRecordId, emptyBucket, heardTracker,
} from '../src/usage.js';
import { inProcessLocks } from '../src/locks.js';
import { toWav } from '../src/engines.js';
import { fakeArea, noLocks } from './helpers/fake-storage.js';

// Local times, built with the local constructor, so the tests mean the same in every time zone.
const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 12, 3);
let ids = 0;
const record = (fields = {}) => ({
  id: `rec${String(++ids).padStart(8, '0')}`, engine: 'openai', model: 'gpt-realtime-2.1-mini', startedAt: NOW, ok: true, chars: 120, ms: 8000, attempts: 1, ...fields,
});

// --- Days ------------------------------------------------------------------------------------------

test('a day is the local calendar day, and a month runs from its first local day to its last', () => {
  assert.equal(dayKey(at(2026, 12, 3, 0, 0)), '2026-12-03');
  assert.equal(dayKey(at(2026, 12, 3, 23, 59)), '2026-12-03', 'late evening is still the same local day');
  assert.deepEqual(monthOf(at(2026, 2, 14)), { from: '2026-02-01', to: '2026-02-28', month: '2026-02' });
  assert.deepEqual(monthOf(at(2028, 2, 14)), { from: '2028-02-01', to: '2028-02-29', month: '2028-02' }, 'a leap year');
});

// --- What a record may hold ----------------------------------------------------------------------

test('a record keeps counts, an engine and a cloud model, and nothing about what was read', () => {
  const kept = normaliseRecord({
    ...record(), text: 'The secret plans.', title: 'Bank statement', url: 'https://example.com/private', tabId: 7, settings: { openai: { apiKey: 'sk-live' } },
  }, NOW);
  assert.deepEqual(Object.keys(kept).sort(), ['attempts', 'cancelled', 'chars', 'engine', 'id', 'kind', 'lostChars', 'lostMs', 'model', 'ms', 'msEstimated', 'ok', 'startedAt']);
  assert.doesNotMatch(JSON.stringify(kept), /secret|Bank|example|sk-live/);
});

test('only the cloud engines keep a model: a local server model is the user\'s own name for it', () => {
  assert.equal(usageModel('openai', 'gpt-realtime-2.1'), 'gpt-realtime-2.1');
  assert.equal(usageModel('openrouter', 'google/gemini-3.8-flash-tts'), 'google/gemini-3.8-flash-tts');
  assert.equal(usageModel('localServer', 'my-home-model'), '');
  assert.equal(usageModel('kokoro', 'anything'), '');
  assert.equal(usageModel('openai', 'has spaces and <tags>'), '', 'a model id that is not an id is dropped');
  assert.equal(normaliseRecord(record({ engine: 'localServer', model: 'my-home-model' }), NOW).model, '');
});

test('a record that is not one is refused, and numbers are kept within bounds', () => {
  for (const bad of [
    null, 'text', record({ id: 'short' }), record({ id: '../../etc/passwd' }), record({ engine: '__proto__' }), record({ engine: 'constructor' }),
    record({ engine: 'nonesuch' }), record({ startedAt: 'today' }), record({ startedAt: NaN }),
    record({ startedAt: NOW + 2 * 86_400_000 }), record({ startedAt: at(2020, 1, 1) }),
  ]) assert.equal(normaliseRecord(bad, NOW), null, JSON.stringify(bad));
  const clamped = normaliseRecord(record({ chars: -5, ms: 1e12, attempts: 1e6, lostMs: 'lots', lostChars: -1 }), NOW);
  assert.equal(clamped.chars, 0);
  assert.equal(clamped.ms, 3_600_000);
  assert.equal(clamped.attempts, 20);
  assert.equal(clamped.lostMs, 0);
  assert.equal(clamped.lostChars, 0);
});

// --- Recording -------------------------------------------------------------------------------------

test('clips add up per day, engine and model; failures count their tries and lost audio', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  await recordUsage(storage, record({ chars: 100, ms: 7000 }), { now: NOW, locks });
  await recordUsage(storage, record({ chars: 50, ms: 3000, attempts: 3, lostMs: 1200 }), { now: NOW, locks });
  await recordUsage(storage, record({ ok: false, ms: 0, attempts: 3, lostMs: 400 }), { now: NOW, locks });
  await recordUsage(storage, record({ model: 'gpt-realtime-2.1' }), { now: NOW, locks });
  await recordUsage(storage, record({ startedAt: at(2026, 12, 2, 23, 59) }), { now: NOW, locks });
  await recordUsage(storage, record({ engine: 'kokoro', model: 'ignored', ms: 5000 }), { now: NOW, locks });

  const today = storage.peek(USAGE_KEY).days['2026-12-03'];
  assert.deepEqual(today['openai|gpt-realtime-2.1-mini'], { ...emptyBucket(), clips: 2, failed: 1, attempts: 7, chars: 150, ms: 10_000, lostMs: 1600 });
  assert.equal(today['openai|gpt-realtime-2.1'].clips, 1);
  assert.equal(today['kokoro|'].ms, 5000);
  assert.equal(storage.peek(USAGE_KEY).days['2026-12-02']['openai|gpt-realtime-2.1-mini'].clips, 1, 'counted on the day it was made');
});

test('a record sent again (the answer was lost) is counted once', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  const once = record();
  assert.deepEqual(await recordUsage(storage, once, { now: NOW, locks }), { ok: true });
  assert.deepEqual(await recordUsage(storage, once, { now: NOW, locks }), { duplicate: true });
  assert.deepEqual(await recordUsage(storage, { ...once }, { now: NOW, locks }), { duplicate: true });
  assert.equal(summarise(await loadUsage(storage)).total.clips, 1);
  assert.deepEqual(await recordUsage(storage, { bad: true }, { now: NOW, locks }), { rejected: 'invalid' });
});

test('records arriving together are all kept under the lock; without it, some are lost', async () => {
  const records = Array.from({ length: 25 }, () => record());

  const locked = fakeArea();
  const locks = inProcessLocks();
  await Promise.all(records.map((r) => recordUsage(locked, r, { now: NOW, locks })));
  assert.equal(summarise(await loadUsage(locked)).total.clips, 25);

  // The control: the same records without the lock interleave their reads and writes.
  const unlocked = fakeArea();
  await Promise.all(records.map((r) => recordUsage(unlocked, { ...r, id: newRecordId() }, { now: NOW, locks: noLocks })));
  assert.ok(summarise(await loadUsage(unlocked)).total.clips < 25, 'the fake storage really does interleave');
});

test('days older than the window are dropped when the next record is saved', async () => {
  const storage = fakeArea({
    [USAGE_KEY]: { format: 1, days: { '2025-10-01': { 'kokoro|': { clips: 9 } }, '2026-11-30': { 'kokoro|': { clips: 2 } } }, recent: [] },
  });
  await recordUsage(storage, record(), { now: NOW, locks: inProcessLocks() });
  const days = Object.keys(storage.peek(USAGE_KEY).days).sort();
  assert.deepEqual(days, ['2026-11-30', '2026-12-03']);
  assert.ok(KEEP_DAYS >= 366, 'a full year back is always kept');
});

test('counts saved by a newer Narro are read but never written over', async () => {
  const newer = { format: 2, days: { '2026-12-01': { 'kokoro|': { clips: 4, somethingNew: 1 } } }, recent: [] };
  const storage = fakeArea({ [USAGE_KEY]: newer });
  assert.deepEqual(await recordUsage(storage, record(), { now: NOW, locks: inProcessLocks() }), { rejected: 'read-only' });
  assert.deepEqual(storage.peek(USAGE_KEY), newer);
  assert.equal(summarise(await loadUsage(storage)).total.clips, 4);
});

test('stored counts are checked when read: odd keys and values are left out', async () => {
  const storage = fakeArea({
    [USAGE_KEY]: {
      format: 1,
      days: {
        '2026-12-01': { 'kokoro|': { clips: 2, ms: -40, chars: 'x' }, '__proto__|x': { clips: 99 }, 'nonesuch|': { clips: 99 } },
        'not-a-day': { 'kokoro|': { clips: 99 } },
      },
      recent: ['ok-id-12345', 5, '<bad>'],
    },
  });
  const usage = await loadUsage(storage);
  assert.deepEqual(Object.keys(usage.days), ['2026-12-01']);
  assert.deepEqual(usage.days['2026-12-01'], { 'kokoro|': { ...emptyBucket(), clips: 2 } });
  assert.deepEqual(usage.recent, ['ok-id-12345']);
});

test('the counts add up between two days, per voice and per day', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  await recordUsage(storage, record({ startedAt: at(2026, 11, 30), ms: 1000 }), { now: NOW, locks });
  await recordUsage(storage, record({ startedAt: at(2026, 12, 1), ms: 2000 }), { now: NOW, locks });
  await recordUsage(storage, record({ startedAt: at(2026, 12, 3), ms: 4000, engine: 'piper' }), { now: NOW, locks });
  const december = summarise(await loadUsage(storage), monthOf(NOW));
  assert.equal(december.total.ms, 6000);
  assert.deepEqual(Object.keys(december.byDay).sort(), ['2026-12-01', '2026-12-03']);
  assert.equal(december.byVoice['openai|gpt-realtime-2.1-mini'].ms, 2000);
  assert.equal(december.byVoice['piper|'].ms, 4000);
  assert.equal(summarise(await loadUsage(fakeArea())).total.clips, 0, 'nothing saved yet');
});

test('forgetting the counts removes them', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  await recordUsage(storage, record(), { now: NOW, locks });
  await clearUsage(storage, { locks });
  assert.equal(storage.peek(USAGE_KEY), undefined);
});

// --- Time heard ---------------------------------------------------------------------------------

test('time heard is counted apart from time made, and only as much as played', async () => {
  const storage = fakeArea();
  const locks = inProcessLocks();
  const made = record({ ms: 10_000 });
  await recordUsage(storage, made, { now: NOW, locks });
  // Half the clip heard, then the same clip replayed from the cache in full.
  await recordUsage(storage, { id: newRecordId(), kind: 'heard', engine: 'openai', model: 'gpt-realtime-2.1-mini', startedAt: NOW, heardMs: 5000, text: 'never kept' }, { now: NOW, locks });
  await recordUsage(storage, { id: newRecordId(), kind: 'heard', engine: 'openai', model: 'gpt-realtime-2.1-mini', startedAt: NOW, heardMs: 10_000 }, { now: NOW, locks });
  const bucket = (await loadUsage(storage)).days['2026-12-03']['openai|gpt-realtime-2.1-mini'];
  assert.equal(bucket.ms, 10_000, 'made once');
  assert.equal(bucket.heardMs, 15_000, 'heard one and a half times');
  assert.equal(bucket.clips, 1, 'hearing makes nothing');
  assert.equal(normaliseRecord({ ...made, id: newRecordId(), kind: 'something-else' }, NOW), null);
  assert.doesNotMatch(JSON.stringify(storage.peek(USAGE_KEY)), /never kept/);
});

test("the tracker counts audio that played: not pauses, not jumps, and in the clip's own time", () => {
  const heard = heardTracker();
  for (const time of [0, 0.25, 0.5, 0.75, 1]) heard.at(time);
  assert.equal(heard.take(), 1);
  assert.equal(heard.take(), 0, 'taken once');

  heard.at(1); // paused here for a minute; no timeupdates; then playing again
  heard.at(1.25);
  assert.equal(heard.take(), 0.25);

  heard.at(1.25);
  heard.at(30); // a jump forward
  heard.at(30.5);
  heard.at(2); // a jump back, then playing on
  heard.at(2.5);
  assert.equal(heard.take(), 1);

  heard.at(null); // the clip changed
  heard.at(5);
  heard.at(6.5); // 1.5 s of audio between updates, as at triple speed
  assert.equal(heard.take(), 1.5);
});

// --- Counting a synthesis -----------------------------------------------------------------------

const blob = new Blob([new Uint8Array(10)]);
const counted = (synthesize, settings = { engine: 'openai', openai: { model: 'gpt-realtime-2.1-mini', apiKey: 'sk-never-kept' } }, text = 'Hello there.') => {
  const reports = [];
  const done = synthesizeCounted(synthesize, settings, text, {
    measure: async () => ({ ms: 900, estimated: false }),
    report: (r) => reports.push(r),
    now: () => NOW,
  });
  return { reports, done, settle: () => new Promise((resolve) => setTimeout(resolve, 0)) };
};

test('a clip made first time is one record with its measured length', async () => {
  const { reports, done, settle } = counted(async () => blob);
  assert.equal(await done, blob);
  await settle();
  assert.equal(reports.length, 1);
  assert.deepEqual({ ...reports[0], id: 'x' }, {
    id: 'x', engine: 'openai', model: 'gpt-realtime-2.1-mini', startedAt: NOW, chars: 12, lostMs: 0, lostChars: 0, ok: true, ms: 900, attempts: 1, msEstimated: false,
  });
  assert.doesNotMatch(JSON.stringify(reports), /Hello|sk-never-kept/);
});

test('a cancelled clip is not a failure: nothing tried, nothing reported; tries before the cancel are kept', async () => {
  const cancelled = () => Object.assign(new Error('OpenAI: cancelled.'), { cancelled: true });
  const quiet = counted(async () => {
    throw cancelled();
  });
  const controller = new AbortController();
  const passed = [];
  synthesizeCounted(async (_s, _t, options) => {
    passed.push(options.signal);
    return blob;
  }, { engine: 'kokoro', kokoro: {} }, 'x', { signal: controller.signal, measure: async () => ({ ms: 1, estimated: false }), report: () => {} });
  assert.equal(passed[0], controller.signal, 'the cancel reaches the synthesis');
  await assert.rejects(quiet.done, (error) => error.cancelled === true);
  await quiet.settle();
  assert.deepEqual(quiet.reports, [], 'a cancel before any try leaves no record');

  const tried = counted(async (_settings, _text, { onAttemptFailed }) => {
    onAttemptFailed(Object.assign(new Error('502'), { retryable: true }));
    onAttemptFailed(Object.assign(cancelled(), { responseStarted: true }));
    throw cancelled();
  });
  await assert.rejects(tried.done);
  await tried.settle();
  assert.equal(tried.reports.length, 1);
  const kept = normaliseRecord(tried.reports[0], NOW);
  assert.deepEqual([kept.ok, kept.cancelled, kept.attempts, kept.lostMs > 0], [false, true, 1, true], 'the failed try counts, the cancelled one only for the audio it had started');
  const store = { format: 1, days: {}, recent: [] };
  applyRecord(store, kept);
  const [day] = Object.values(store.days);
  const [counts] = Object.values(day);
  assert.deepEqual([counts.failed, counts.clips, counts.attempts], [0, 0, 1], 'not counted as a failed clip');
});

test('retries are counted, with the audio a dropped Realtime session had already sent', async () => {
  const { reports, done, settle } = counted(async (_settings, _text, { onAttemptFailed }) => {
    onAttemptFailed(Object.assign(new Error('dropped'), { billedMs: 1500, retryable: true }));
    onAttemptFailed(Object.assign(new Error('502'), { retryable: true }));
    return blob;
  });
  await done;
  await settle();
  assert.equal(reports[0].attempts, 3);
  assert.equal(reports[0].lostMs, 1500);
  assert.equal(reports[0].lostChars, 0, 'Realtime bills audio, measured; no text was billed twice');
  assert.equal(reports[0].msEstimated, false);
});

test('an answer cut off after it started is counted as made in full, as an estimate', async () => {
  const { reports, done, settle } = counted(async (_s, _t, { onAttemptFailed }) => {
    onAttemptFailed(Object.assign(new Error('the connection dropped'), { responseStarted: true, retryable: true }));
    return blob;
  }, undefined, 'x'.repeat(150));
  await done;
  await settle();
  assert.equal(reports[0].lostMs, estimateMs(150));
  assert.equal(reports[0].lostChars, 150, 'and its text, for a provider that bills characters');
  assert.equal(reports[0].msEstimated, true);
});

test('a synthesis that fails is one record of a failure, and the error still reaches the player', async () => {
  const { reports, done } = counted(async (_s, _t, { onAttemptFailed }) => {
    for (let i = 0; i < 3; i++) onAttemptFailed(Object.assign(new Error('503'), { retryable: true }));
    throw new Error('OpenAI 503: overloaded');
  });
  await assert.rejects(done, /overloaded/);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].ok, false);
  assert.equal(reports[0].attempts, 3);
});

test('a clip whose length can\'t be measured is estimated, and counting never fails the clip', async () => {
  const reports = [];
  const done = synthesizeCounted(async () => blob, { engine: 'kokoro', kokoro: {} }, 'x'.repeat(30), {
    measure: async () => { throw new Error('cannot decode'); },
    report: (r) => { reports.push(r); throw new Error('storage gone'); },
    now: () => NOW,
  });
  assert.equal(await done, blob);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reports[0].ms, estimateMs(30));
  assert.equal(reports[0].msEstimated, true);
  assert.equal(reports[0].model, '');
});

// --- A clip's length ----------------------------------------------------------------------------

test('a WAV file\'s length is read from its header, with other chunks skipped', async () => {
  const wav = new Uint8Array(await toWav(new Int16Array(24000), 24000).arrayBuffer());
  assert.equal(wavDurationMs(wav), 1000, 'one second of 24 kHz mono 16-bit audio');

  // A LIST chunk before the data, as some encoders write.
  const list = [...'LIST'].map((c) => c.charCodeAt(0)).concat([4, 0, 0, 0], [1, 2, 3, 4]);
  const withList = new Uint8Array([...wav.slice(0, 36), ...list, ...wav.slice(36)]);
  assert.equal(wavDurationMs(withList.buffer), 1000);

  // A stream whose data chunk claims more than the file holds is measured by what's there.
  const truncated = wav.slice(0, 44 + 24000);
  assert.equal(wavDurationMs(truncated), 500);

  assert.equal(wavDurationMs(new Uint8Array([0xff, 0xfb, 0x90, 0x00])), null, 'an MP3 frame');
  assert.equal(wavDurationMs(new Uint8Array(0)), null);
});
