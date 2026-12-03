// How much speech Narro has made, per day, engine and model, kept on this computer only.
//
// What is counted is what a provider charges for: each clip synthesized, when it was synthesized.
// A clip played again from the offscreen document's cache, or shared by two requests while it was
// being made, is counted once. A clip made ahead of time (prefetched) counts even if it's never
// played. Failed tries before a success are counted as attempts, and audio a provider made but
// Narro never received in full (a Realtime session that dropped) is counted apart as lost audio.
//
// Time heard is counted apart from time made: a clip can be made and never played (prefetched
// ahead of a stop), or played several times from the cache. The offscreen document reports how much
// of each clip's audio actually played, and the service worker does the same for system voices.
//
// Nothing about what was read is kept: no text, page, title or tab. A record is an engine, a model
// for the cloud engines (nothing for the others: a local server's model is the user's own name for
// it), a local day, and counts.
//
// Kept in chrome.storage.local under USAGE_KEY:
//   { format: 1, days: { 'YYYY-MM-DD': { 'engine|model': Bucket } }, recent: [record ids] }
// The service worker is the only writer during reading: the offscreen document (which has no
// storage access) sends each record by message, and may send it again if no answer arrives, so
// records carry an id and the ids recently applied are kept in the same item as the counts. A
// record is applied once however often it arrives, and the check and the counts are one write.

import { ENGINES } from './settings.js';
import { withLock, defaultLocks } from './locks.js';

export const USAGE_KEY = 'usage';
export const USAGE_LOCK = 'narro-usage';
export const USAGE_FORMAT = 1;
/** Daily counts older than this are dropped: a year and a month, for "the last 12 months". */
export const KEEP_DAYS = 400;
const RECENT_IDS = 512;

// Bounds that no real clip reaches, so a broken or hostile message can't swamp the counts.
const MAX_CHARS = 100_000;
const MAX_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const RECORD_ID = /^[A-Za-z0-9_-]{8,64}$/;
const MODEL_ID = /^[A-Za-z0-9._:/@+-]{1,128}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Speech runs at about 15 characters a second; used only when a clip's length can't be measured. */
export const CHARS_PER_SECOND = 15;

/** The engines a provider charges for. Only these keep a model in their records. */
export const CLOUD_ENGINES = Object.freeze(Object.keys(ENGINES).filter((engine) => ENGINES[engine].kind === 'cloud'));

const pad = (n) => String(n).padStart(2, '0');

/** The local calendar day of a time, as 'YYYY-MM-DD'. */
export function dayKey(time) {
  const d = new Date(time);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The local day `days` days before `time`'s day. */
export function dayBefore(time, days) {
  const d = new Date(time);
  return dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - days));
}

/** The first and last day of the local month holding `time`: { from, to, month: 'YYYY-MM' }. */
export function monthOf(time) {
  const d = new Date(time);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
  return { from: dayKey(new Date(d.getFullYear(), d.getMonth(), 1)), to: dayKey(last), month: dayKey(d).slice(0, 7) };
}

/** A fresh id for a record: random, and not derived from anything about the reading. */
export function newRecordId(random = globalThis.crypto) {
  const bytes = new Uint8Array(16);
  random.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What a record keeps as its model: the cloud model's id, or '' for every other engine. */
export function usageModel(engine, model) {
  if (!CLOUD_ENGINES.includes(engine)) return '';
  return typeof model === 'string' && MODEL_ID.test(model) ? model : '';
}

/** A clip's length guessed from its characters, for when it can't be measured. */
export const estimateMs = (chars) => Math.round((Math.max(0, chars) / CHARS_PER_SECOND) * 1000);

const count = (value, max) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), max) : 0;
};

/**
 * A record as sent by the offscreen document or the service worker, checked and cut down to what is
 * kept. Returns null for anything that isn't a record. `now` bounds the time: a record can't come
 * from more than a day ahead, or from before the counts are kept.
 *
 * Two kinds: 'made' (the default), a clip synthesized, and 'heard', audio that played.
 *
 * @returns {null | { kind: 'made', id: string, engine: string, model: string, startedAt: number,
 *   ok: boolean, chars: number, ms: number, lostMs: number, lostChars: number, attempts: number, msEstimated: boolean,
 *   cancelled: boolean }
 *   | { kind: 'heard', id: string, engine: string, model: string, startedAt: number, heardMs: number }}
 */
export function normaliseRecord(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const { id, engine, startedAt } = raw;
  if (typeof id !== 'string' || !RECORD_ID.test(id)) return null;
  if (typeof engine !== 'string' || !Object.hasOwn(ENGINES, engine)) return null;
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null;
  if (startedAt > now + 86_400_000 || dayKey(startedAt) < dayBefore(now, KEEP_DAYS)) return null;
  if (raw.kind === 'heard') {
    return { kind: 'heard', id, engine, model: usageModel(engine, raw.model), startedAt: Math.round(startedAt), heardMs: count(raw.heardMs, MAX_MS) };
  }
  if (raw.kind !== undefined && raw.kind !== 'made') return null;
  return {
    kind: 'made',
    id,
    engine,
    model: usageModel(engine, raw.model),
    startedAt: Math.round(startedAt),
    ok: raw.ok === true,
    chars: count(raw.chars, MAX_CHARS),
    ms: count(raw.ms, MAX_MS),
    lostMs: count(raw.lostMs, MAX_MS),
    lostChars: count(raw.lostChars, MAX_CHARS * MAX_ATTEMPTS),
    attempts: count(raw.attempts, MAX_ATTEMPTS),
    msEstimated: raw.msEstimated === true,
    // Given up on because the reading stopped or moved on, not because the voice failed.
    cancelled: raw.ok !== true && raw.cancelled === true,
  };
}

/** An empty set of counts for one engine and model on one day. */
export function emptyBucket() {
  // clips: made; failed: gave up on after every attempt; attempts: tries, including retries;
  // chars: characters of the clips made; ms: their audio; lostMs: audio made but not received;
  // estimatedMs: the part of ms + lostMs that was estimated from characters, not measured.
  // heardMs: audio that played, from any clip made on any day, replays included.
  // Priced by spending.js: micros: the cost in millionths of a dollar; unpricedMs: audio from a
  // paid voice with no known price; estimatedPriceMs: audio priced with a price that's an estimate.
  return {
    clips: 0, failed: 0, attempts: 0, chars: 0, ms: 0, lostMs: 0, estimatedMs: 0, heardMs: 0, micros: 0, unpricedMs: 0, estimatedPriceMs: 0,
  };
}

const BUCKET_FIELDS = Object.keys(emptyBucket());

/** A bucket read from storage: known fields only, each a whole number of at least 0. */
function cleanBucket(raw) {
  const bucket = emptyBucket();
  if (!raw || typeof raw !== 'object') return bucket;
  for (const field of BUCKET_FIELDS) bucket[field] = count(raw[field], Number.MAX_SAFE_INTEGER);
  return bucket;
}

/** An empty store. */
export const emptyStore = () => ({ format: USAGE_FORMAT, days: {}, recent: [] });

/**
 * The store as read from storage, checked. A store written by a newer Narro (a higher format) is
 * returned with `readOnly: true`, so this version reads what it can and never writes over it.
 */
export function readStore(raw) {
  if (!raw || typeof raw !== 'object') return emptyStore();
  if (typeof raw.format === 'number' && raw.format > USAGE_FORMAT) return { ...cleanStore(raw), readOnly: true };
  return cleanStore(raw);
}

function cleanStore(raw) {
  const store = emptyStore();
  const days = raw.days && typeof raw.days === 'object' ? raw.days : {};
  for (const [day, buckets] of Object.entries(days)) {
    if (!DAY.test(day) || !buckets || typeof buckets !== 'object') continue;
    const clean = {};
    for (const [key, bucket] of Object.entries(buckets)) {
      if (!isBucketKey(key)) continue;
      clean[key] = cleanBucket(bucket);
    }
    store.days[day] = clean;
  }
  if (Array.isArray(raw.recent)) store.recent = raw.recent.filter((id) => typeof id === 'string' && RECORD_ID.test(id)).slice(-RECENT_IDS);
  return store;
}

/** 'engine|model', the key a bucket is kept under. */
export const bucketKey = (engine, model) => `${engine}|${model}`;

function isBucketKey(key) {
  const bar = key.indexOf('|');
  if (bar < 0) return false;
  const engine = key.slice(0, bar);
  const model = key.slice(bar + 1);
  return Object.hasOwn(ENGINES, engine) && (model === '' || MODEL_ID.test(model));
}

/** Drops the days before the KEEP_DAYS window ending on `now`'s day. Changes `store`. */
export function prune(store, now) {
  const oldest = dayBefore(now, KEEP_DAYS);
  for (const day of Object.keys(store.days)) if (day < oldest) delete store.days[day];
  return store;
}

/**
 * Adds a checked record to the store's counts (changing `store`), unless a record with its id was
 * applied already. `extra(bucket, record)` may add to the bucket too (prices, in spending.js).
 * Returns whether it was added.
 */
export function applyRecord(store, record, extra) {
  if (store.recent.includes(record.id)) return false;
  const day = dayKey(record.startedAt);
  const key = bucketKey(record.engine, record.model);
  store.days[day] ??= {};
  const bucket = (store.days[day][key] ??= emptyBucket());
  if (record.kind === 'heard') {
    bucket.heardMs += record.heardMs;
  } else {
    addMade(bucket, record, extra);
  }
  store.recent.push(record.id);
  if (store.recent.length > RECENT_IDS) store.recent.splice(0, store.recent.length - RECENT_IDS);
  return true;
}

function addMade(bucket, record, extra) {
  if (record.ok) {
    bucket.clips += 1;
    bucket.chars += record.chars;
    bucket.ms += record.ms;
  } else if (!record.cancelled) {
    bucket.failed += 1;
  }
  bucket.attempts += record.attempts;
  bucket.lostMs += record.lostMs;
  if (record.msEstimated) bucket.estimatedMs += (record.ok ? record.ms : 0) + record.lostMs;
  extra?.(bucket, record);
}

/**
 * Records one clip: checks it, adds it to the day's counts and saves, under USAGE_LOCK so no other
 * change to the counts comes between the read and the write.
 *
 * @param {{ get(key: string): Promise<object>, set(items: object): Promise<void> }} storage
 * @param {object} raw  The record as sent.
 * @param {object} [options]
 * @param {number} [options.now]
 * @param {{ request: Function }} [options.locks]
 * @param {((bucket: object, record: object) => void) | Promise<Function>} [options.extra]  Adds more
 *   to the bucket (spending.js prices the record).
 * @returns {Promise<{ ok: true } | { duplicate: true } | { rejected: 'invalid' | 'read-only' }>}
 */
export async function recordUsage(storage, raw, { now = Date.now(), locks = defaultLocks(), extra } = {}) {
  const record = normaliseRecord(raw, now);
  if (!record) return { rejected: 'invalid' };
  // The lock is asked for at once, so records are applied in the order they arrive; `extra` may be
  // a promise (prices still loading), settled inside it.
  return withLock(USAGE_LOCK, async () => {
    const add = await extra;
    const store = readStore((await storage.get(USAGE_KEY))[USAGE_KEY]);
    if (store.readOnly) return { rejected: 'read-only' };
    if (!applyRecord(store, record, add)) return { duplicate: true };
    prune(store, now);
    await storage.set({ [USAGE_KEY]: store });
    return { ok: true };
  }, locks);
}

/** The counts as saved, checked; empty when there are none. */
export async function loadUsage(storage) {
  return readStore((await storage.get(USAGE_KEY))[USAGE_KEY]);
}

/** Forgets every count. Under the same lock as recording, so a record in progress isn't half-kept. */
export async function clearUsage(storage, { locks = defaultLocks() } = {}) {
  return withLock(USAGE_LOCK, () => storage.remove(USAGE_KEY), locks);
}

/**
 * The counts between two days, inclusive ('YYYY-MM-DD'), added up: in all, per 'engine|model', and
 * per day. Buckets carry whatever fields they were saved with (spending.js adds its own).
 */
export function summarise(store, { from = '0000-00-00', to = '9999-99-99' } = {}) {
  const total = {};
  const byVoice = {};
  const byDay = {};
  const add = (into, bucket) => {
    for (const [field, value] of Object.entries(bucket)) if (typeof value === 'number') into[field] = (into[field] || 0) + value;
  };
  for (const [day, buckets] of Object.entries(store.days)) {
    if (day < from || day > to) continue;
    byDay[day] = {};
    for (const [key, bucket] of Object.entries(buckets)) {
      add(total, bucket);
      add((byVoice[key] ??= {}), bucket);
      add(byDay[day], bucket);
    }
  }
  return { from, to, total: { ...emptyBucket(), ...total }, byVoice, byDay };
}

// --- Counting a synthesis -----------------------------------------------------------------------

/**
 * Runs `synthesize(settings, text, …)` and reports one record for it: made, with its length and
 * every try it took, or given up on, with the tries that failed. Audio a provider made on a try that
 * was thrown away counts as lost: measured when the error carries `billedMs` (a Realtime session
 * that dropped), or estimated from the characters when an answer was cut off after it had started
 * (`responseStarted`), since the provider made the whole clip. Such a try's characters count as
 * lost too (`lostChars`), for a provider that bills the text sent (ElevenLabs).
 *
 * The clip is returned as soon as it's made; `measure(blob, chars)` and `report(record)` run after,
 * so counting never holds up playback, and a failure to count never fails the clip.
 *
 * `signal` cancels the synthesis (a stopped reading, another voice). A cancelled clip isn't a failed
 * one: a try cut short by the cancel isn't counted as failed, and if nothing was tried before it and
 * no audio was lost, nothing is reported at all. Otherwise the record says `cancelled`, with the
 * tries that failed before and the audio lost, which may still have been charged for.
 *
 * @param {(settings: object, text: string, options: object) => Promise<Blob>} synthesize
 * @param {object} options
 * @param {(blob: Blob, chars: number) => Promise<{ ms: number, estimated: boolean }>} options.measure
 * @param {(record: object) => void} options.report
 */
export async function synthesizeCounted(synthesize, settings, text, { onStatus, signal, measure, report, now = Date.now, newId = newRecordId } = {}) {
  const startedAt = now();
  const chars = [...text].length;
  let failedTries = 0;
  let lostMs = 0;
  let lostChars = 0;
  let lostEstimated = false;
  const onAttemptFailed = (error) => {
    if (!error?.cancelled) failedTries++;
    if (error?.billedMs > 0) {
      lostMs += error.billedMs;
    } else if (error?.responseStarted) {
      lostMs += estimateMs(chars);
      lostChars += chars;
      lostEstimated = true;
    }
  };
  const record = (fields) => {
    try {
      report({
        id: newId(), engine: settings.engine, model: usageModel(settings.engine, settings[settings.engine]?.model), startedAt, chars, lostMs, lostChars, ...fields,
      });
    } catch {}
  };
  let blob;
  try {
    blob = await synthesize(settings, text, { onStatus, signal, onAttemptFailed });
  } catch (error) {
    if (!error?.cancelled) record({ ok: false, ms: 0, attempts: failedTries, msEstimated: lostEstimated });
    else if (failedTries || lostMs) record({ ok: false, cancelled: true, ms: 0, attempts: failedTries, msEstimated: lostEstimated });
    throw error;
  }
  Promise.resolve()
    .then(() => measure(blob, chars))
    .catch(() => ({ ms: estimateMs(chars), estimated: true }))
    .then(({ ms, estimated }) => record({ ok: true, ms, attempts: failedTries + 1, msEstimated: !!estimated || lostEstimated }));
  return blob;
}

// --- Time heard ---------------------------------------------------------------------------------

/**
 * Follows how much of a clip's audio plays, from the audio element's position at each timeupdate.
 * Only forward steps of up to MAX_STEP seconds count: a pause adds nothing, and a jump (a seek, or
 * starting partway into a clip) isn't time heard. Times are in the clip's own seconds, so 10 seconds
 * of speech heard at double speed counts as 10 seconds.
 */
export function heardTracker() {
  const MAX_STEP = 2;
  let last = null;
  let heard = 0;
  return {
    /** The audio's position now; null forgets the last one (after a jump). */
    at(time) {
      if (time === null || !Number.isFinite(time)) {
        last = null;
        return;
      }
      if (last !== null) {
        const step = time - last;
        if (step > 0 && step <= MAX_STEP) heard += step;
      }
      last = time;
    },
    /** The seconds heard so far, which are then forgotten. */
    take() {
      const seconds = heard;
      heard = 0;
      return seconds;
    },
  };
}

// --- A clip's length ----------------------------------------------------------------------------

const ascii = (bytes, offset) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);

/**
 * The length in milliseconds of a WAV file's audio, read from its header, or null when the bytes
 * aren't a WAV file Narro can measure. A data chunk that claims more than the file holds (a stream
 * written before its length was known) is measured by the bytes present.
 */
export function wavDurationMs(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 12 || ascii(bytes, 0) !== 'RIFF' || ascii(bytes, 8) !== 'WAVE') return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let byteRate = 0;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = ascii(bytes, offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= bytes.length) {
      byteRate = view.getUint32(body + 8, true);
    } else if (id === 'data') {
      if (!byteRate) return null;
      const length = Math.min(size, bytes.length - body);
      return Math.round((length / byteRate) * 1000);
    }
    offset = body + size + (size % 2);
  }
  return null;
}
