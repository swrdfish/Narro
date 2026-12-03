import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_FALLBACKS, activeBackup, backToMain, consentFacts, costTier, decideFallback, failureReason, fallbackCard, fallbackNotice,
  fallbackPrefs, fallbackQuestion, nextFallback, normaliseFallbacks, planFallback,
} from '../src/fallback.js';
import { targetSettings, voiceIdentity } from '../src/voice-targets.js';
import { setServerCost } from '../src/local-profiles.js';
import { bringUpToDate, DEFAULT_SETTINGS } from '../src/settings.js';
import { synthesize } from '../src/engines.js';

const settings = (overrides = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...overrides });
const gemini = (voice) => ({ engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice } });
const kokoro = { engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } };
const system = { engine: 'system', options: { voiceName: '' } };
const ok = async () => ({ ok: true });

test('saved backups and outstanding preview targets follow the local shutdown date', () => {
  const old = { engine: 'openai', options: { model: 'gpt-4o-mini-tts', voice: 'nova' } };
  const config = settings({ engine: 'kokoro', fallbacks: [structuredClone(old)] });
  const before = new Date(2027, 0, 5, 23, 59);
  const after = new Date(2027, 0, 6);
  assert.deepEqual(bringUpToDate(config, before).fallbacks[0], old);
  assert.equal(targetSettings(config, old, before).openai.model, old.options.model);
  const replacement = { model: DEFAULT_SETTINGS.openai.model, voice: DEFAULT_SETTINGS.openai.voice };
  assert.deepEqual(bringUpToDate(config, after).fallbacks[0].options, replacement);
  const preview = targetSettings(config, old, after);
  assert.equal(preview.openai.model, replacement.model);
  assert.equal(preview.openai.voice, replacement.voice);
  assert.equal(old.options.model, 'gpt-4o-mini-tts');
});

test('Backups: at most three, the same one once, two voices on one engine both kept, never a key', () => {
  assert.equal(MAX_FALLBACKS, 3);
  const list = normaliseFallbacks([
    { ...gemini('Kore'), options: { ...gemini('Kore').options, apiKey: 'secret' } },
    { engine: 'gemini', options: { voice: 'Kore', model: 'gemini-3.8-flash-tts' } }, // the first, in another order
    gemini('Wren'),
    { engine: 'nope' },
    'kokoro',
    kokoro,
    system,
  ]);
  assert.deepEqual(list, [gemini('Kore'), gemini('Wren'), kokoro]);
  assert.equal(JSON.stringify(list).includes('secret'), false);
  assert.deepEqual(normaliseFallbacks(undefined), []);
  assert.deepEqual(DEFAULT_SETTINGS.fallbacks, []);
});

test('Backups: they take over for failures another voice can get past, and nothing else', () => {
  // Only Narro's own facts about a failure count (diagnostics.js), as the offscreen document sends them.
  const cases = [
    [{ cancelled: true, code: 'network' }, null], // stopped, or moved on
    [{ code: 'locked' }, null], // the background decides
    [{ code: 'unreadable' }, null],
    [{ code: 'missing-key' }, 'no-key'],
    [{ status: 401 }, 'auth'],
    [{ status: 403 }, 'auth'],
    [{ status: 400 }, null], // a request the voice turned down
    [{ code: 'bad-request', status: 400 }, null],
    [{ status: 402 }, 'credit'],
    [{ code: 'quota', status: 429 }, 'credit'], // engines.js marks an out-of-credit 429
    [{ status: 429 }, 'rate-limit'], // already retried by engines.js
    [{ status: 500 }, 'server'],
    [{ status: 503 }, 'server'],
    [{ status: 408 }, 'server'],
    [{ code: 'timeout', timedOut: true }, 'server'],
    [{ code: 'bad-response' }, 'server'], // no audio in the answer
    [{ code: 'network' }, 'unreachable'],
    [{ code: 'local-voice' }, 'unavailable'],
    [{ code: 'playback' }, null],
    [{ code: 'no-text' }, null],
    [{ code: 'from-the-server' }, null], // not one of Narro's codes
    [{}, null],
  ];
  for (const [facts, reason] of cases) assert.equal(failureReason(facts, { engine: 'openai' }), reason, JSON.stringify(facts));
  assert.equal(failureReason({ code: 'network' }, { engine: 'openai', online: false }), 'offline');
});

test("Backups: engines mark a missing key, so a backup can read on", async () => {
  const error = await synthesize(settings({ engine: 'gemini' }), 'Hi').catch((e) => e);
  assert.equal(error.code, 'missing-key');
  assert.equal(failureReason({ code: error.code }, { engine: 'gemini' }), 'no-key');
});

test('Backups: the next one is the first usable one in order, skipping those tried and those that can’t be used', async () => {
  const saved = settings({ engine: 'openai', fallbacks: [gemini('Kore'), kokoro, system] });
  const codes = { gemini: 'locked' };
  const canUse = async (voice) => (codes[voice.engine] ? { ok: false, code: codes[voice.engine] } : { ok: true });
  const first = await nextFallback({ settings: saved, tried: [voiceIdentity(saved)], canUse });
  assert.equal(first.next.index, 1);
  assert.equal(first.next.settings.engine, 'kokoro');
  assert.deepEqual(first.skipped, [{ index: 0, code: 'locked' }]);

  // Kokoro failed too: on to the computer's voice, which needs no key.
  const second = await nextFallback({ settings: saved, after: 1, tried: [voiceIdentity(saved), voiceIdentity(first.next.settings)], canUse });
  assert.equal(second.next.settings.engine, 'system');
  assert.equal((await nextFallback({ settings: saved, after: 2, canUse })).next, null);

  // A saved local server that has since been removed.
  const gone = settings({ engine: 'openai', fallbacks: [{ engine: 'localServer', profile: 'gone' }, kokoro] });
  const afterGone = await nextFallback({ settings: gone, canUse });
  assert.equal(afterGone.next.index, 1);
  assert.deepEqual(afterGone.skipped, [{ index: 0, code: 'gone' }]);

  // A backup equal to the main voice is skipped.
  const same = settings({ engine: 'kokoro', kokoro: { voice: 'af_heart', device: 'auto' }, fallbacks: [kokoro] });
  const result = await nextFallback({ settings: same, tried: [voiceIdentity(same)], canUse: ok });
  assert.deepEqual(result, { next: null, skipped: [{ index: 0, code: 'tried' }] });
  // A check that fails counts as unusable, not as a crash.
  assert.equal((await nextFallback({ settings: saved, canUse: async () => { throw new Error('boom'); } })).next, null);
});

test('Backups: a backup reads with its own saved voice, whatever the main settings say now', async () => {
  const saved = settings({ engine: 'openai', gemini: { model: 'gemini-3.8-flash-tts', voice: 'Puck' }, fallbacks: [gemini('Kore')] });
  const { next } = await nextFallback({ settings: saved, canUse: ok });
  assert.equal(next.settings.gemini.voice, 'Kore');
  assert.equal(next.settings.rate, saved.rate);
});

test('Backups: the player says which voice took over and why', () => {
  assert.equal(fallbackNotice({ from: 'OpenAI', to: 'Kokoro', reason: 'credit' }), 'Using backup: Kokoro (OpenAI is out of credit)');
  assert.equal(fallbackNotice({ from: 'Gemini', to: 'System voice', reason: 'offline' }), "Using backup: System voice (you're offline)");
  assert.equal(fallbackNotice({ from: 'X', to: 'Y', reason: 'other' }), 'Using backup: Y');
});

// --- The decision the background makes on a failure -------------------------------------------

// These readers agreed in advance to backups that cost money (askPaid off); asking first is below.
const agreed = { askPaid: false };
const reading = (overrides = {}) => ({
  tabId: 7,
  event: { seq: 4, event: 'error', message: 'OpenAI 429: You exceeded your current quota', reason: 'credit' },
  settings: settings({ engine: 'openai', fallbacks: [gemini('Kore'), kokoro], fallbackPrefs: agreed }),
  readerTab: 7,
  speaking: { tabId: 7, seq: 4 },
  saved: undefined,
  canUse: ok,
  ...overrides,
});

test('Backups: a failure the backup can get past starts it, from the same sentence', async () => {
  const plan = await planFallback(reading());
  assert.equal(plan.send.event, 'fallback');
  assert.equal(plan.send.seq, 4, 'for the sentence that failed: the reader replays it');
  assert.equal(plan.send.notice, 'Using backup: Gemini (OpenAI is out of credit)');
  assert.deepEqual(plan.send.voice, { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore', apiKey: undefined } });
  assert.equal(JSON.stringify(plan).includes('apiKey"'), false, 'no key in the event or the saved state');
  assert.equal(plan.state.index, 0);
  assert.deepEqual(plan.state.target, gemini('Kore'));
  assert.equal(plan.state.primaryError.reason, 'credit');
});

test('Backups: never after a stop, for another tab or an older sentence, or for a failure with no reason', async () => {
  for (const overrides of [
    { speaking: undefined }, // stopped: the background cleared it
    { speaking: { tabId: 7, seq: 5 } }, // the reader moved on
    { readerTab: 9 }, // another tab took over
    { event: { seq: 4, event: 'error', message: 'cancelled', reason: null } },
  ]) {
    const plan = await planFallback(reading(overrides));
    assert.equal(plan.send.event, 'error', JSON.stringify(overrides));
    assert.equal(plan.state, undefined, 'the saved state is left alone');
  }
  // Stopped while the backups were being checked: nothing at all.
  assert.deepEqual(await planFallback(reading({ stillSpeaking: async () => false })), { send: null, state: undefined });
});

test('Backups: when one fails the next takes over; when none is left the main voice\'s error is shown', async () => {
  const first = await planFallback(reading());
  const second = await planFallback(reading({
    saved: first.state,
    event: { seq: 6, event: 'error', message: 'Gemini 503: overloaded', reason: 'server' },
    speaking: { tabId: 7, seq: 6 },
  }));
  assert.equal(second.send.event, 'fallback');
  assert.equal(second.send.notice, 'Using backup: Kokoro (Gemini is having problems)');
  assert.equal(second.state.index, 1);

  const last = await planFallback(reading({
    saved: second.state,
    event: { seq: 8, event: 'error', message: 'Kokoro: failed', reason: 'unavailable' },
    speaking: { tabId: 7, seq: 8 },
  }));
  assert.equal(last.send.event, 'error');
  assert.equal(last.send.message, 'OpenAI 429: You exceeded your current quota', "the main voice's error");
  assert.equal(last.send.reason, 'credit');
  assert.deepEqual(last.send.fallbacks, { used: 2, skipped: [] });
  assert.equal(last.state, null, 'cleared: the next reading starts with the main voice');
});

test('Backups: unusable ones are skipped, and with none usable the error shows at once', async () => {
  const plan = await planFallback(reading({ canUse: async (voice) => (voice.engine === 'gemini' ? { ok: false, code: 'locked' } : { ok: true }) }));
  assert.equal(plan.send.notice, 'Using backup: Kokoro (OpenAI is out of credit)');
  assert.deepEqual(plan.state.skipped, [{ index: 0, code: 'locked' }]);

  const none = await planFallback(reading({ canUse: async () => ({ ok: false, code: 'no-key' }) }));
  assert.equal(none.send.event, 'error');
  assert.deepEqual(none.send.fallbacks, { used: 0, skipped: [{ index: 0, code: 'no-key' }, { index: 1, code: 'no-key' }] });
  // One backup read, then the next can't be used: one used, one skipped.
  let usable = true;
  const canUse = async (voice) => (voice.engine === 'kokoro' && !usable ? { ok: false, code: 'no-access' } : { ok: true });
  const first = await planFallback(reading({ canUse }));
  usable = false;
  const out = await planFallback(reading({ canUse, saved: first.state, event: { seq: 5, event: 'error', message: 'Gemini 500', reason: 'server' }, speaking: { tabId: 7, seq: 5 } }));
  assert.deepEqual(out.send.fallbacks, { used: 1, skipped: [{ index: 1, code: 'no-access' }] });

  const noBackups = await planFallback(reading({ settings: settings({ engine: 'openai' }) }));
  assert.equal(noBackups.send.event, 'error');
  assert.equal(noBackups.send.fallbacks, undefined, 'nothing about backups when there are none');
});

test('Backups: a changed main voice starts afresh; two backups on the main engine are named by voice', async () => {
  const first = await planFallback(reading());
  const changed = await planFallback(reading({ saved: first.state, settings: settings({ engine: 'elevenlabs', fallbacks: [gemini('Kore')], fallbackPrefs: agreed }) }));
  assert.equal(changed.state.index, 0, 'a saved state for another main voice is not carried over');

  const sameEngine = await planFallback(reading({
    settings: settings({ engine: 'gemini', gemini: { model: 'gemini-3.8-flash-tts', voice: 'Puck' }, fallbacks: [gemini('Kore')], fallbackPrefs: agreed }),
    event: { seq: 4, event: 'error', message: 'Gemini 429: slow down', reason: 'rate-limit' },
  }));
  assert.equal(sameEngine.send.notice, 'Using backup: Gemini · Kore (Gemini is limiting requests)');
});

test('Backups: while keys are locked, a backup that needs no locked key reads on', async () => {
  const locked = async (voice) => (['gemini', 'openai', 'elevenlabs', 'openrouter'].includes(voice.engine) ? { ok: false, code: 'locked' } : { ok: true });
  const event = { seq: 4, event: 'error', message: 'Keys are locked.', reason: 'locked' };
  const plan = await planFallback(reading({ event, canUse: locked }));
  assert.equal(plan.send.event, 'fallback');
  assert.equal(plan.send.notice, 'Using backup: Kokoro (keys are locked)');
  assert.deepEqual(plan.state.skipped, [{ index: 0, code: 'locked' }]);

  // No backup that can read without a key: the error stays (background.js then offers to unlock).
  const none = await planFallback(reading({ event, canUse: locked, settings: settings({ engine: 'openai', fallbacks: [gemini('Kore')] }) }));
  assert.equal(none.send.event, 'error');
  assert.equal(none.send.reason, 'locked');
  assert.equal(none.state, null);
  assert.equal(failureReason(Object.assign(new Error('locked'), { code: 'locked' })), null, 'the player never decides this itself');
});

test('Backups: saved servers are named by their own names, so two servers can be told apart', async () => {
  const server = (id, name, port) => ({ id, name, baseUrl: `http://127.0.0.1:${port}/v1`, model: 'kokoro', voices: '', voice: 'af_heart' });
  const saved = settings({
    engine: 'localServer',
    localServer: server('a', 'Laptop', 1),
    localServerProfiles: [server('a', 'Laptop', 1), server('b', '', 2)],
    activeLocalProfile: 'a',
    fallbacks: [{ engine: 'localServer', profile: 'b', options: { model: 'kokoro', voice: 'af_heart' } }],
    fallbackPrefs: agreed,
  });
  const plan = await planFallback(reading({ settings: saved, event: { seq: 4, event: 'error', message: 'Local server 401', reason: 'auth' } }));
  assert.equal(plan.send.notice, 'Using backup: 127.0.0.1:2 (Laptop turned down the API key)', 'an unnamed server goes by its address');
});

// --- Asking first: a backup that costs money, or may --------------------------------------------

const COSTS = {
  gemini: { 'gemini-3.8-flash-tts': { prices: [{ perMinute: 0.0135 }] } },
  elevenlabs: { eleven_flash_v2_5: { prices: [{ perMinute: 0.05, per1kCharacters: 0.05 }] } },
};
let ids = 0;
const asking = (overrides = {}) => reading({
  settings: settings({ engine: 'openai', fallbacks: [gemini('Kore'), kokoro] }), // askPaid: on by default
  consent: (voice) => consentFacts(voice, { costs: COSTS }),
  newId: () => `ask-${++ids}`,
  ...overrides,
});

test('Asking first: on by default; how much a voice costs, and who gets the text', () => {
  assert.deepEqual(fallbackPrefs({}), { goBack: 'page', notify: true, askPaid: true });
  assert.deepEqual(fallbackPrefs({ fallbackPrefs: { goBack: 'manual', notify: false, askPaid: false } }), { goBack: 'manual', notify: false, askPaid: false });
  assert.deepEqual(fallbackPrefs({ fallbackPrefs: { goBack: 'never', notify: 'yes', askPaid: 0 } }), { goBack: 'page', notify: true, askPaid: true });
  assert.deepEqual(['kokoro', 'supertonic', 'piper', 'kitten', 'system', 'openai', 'gemini', 'elevenlabs', 'openrouter', 'localServer'].map((engine) => costTier({ engine })),
    ['free', 'free', 'free', 'free', 'free', 'paid', 'paid', 'paid', 'paid', 'unknown']);
  const s = settings();
  assert.deepEqual(consentFacts({ ...s, engine: 'gemini', gemini: { model: 'gemini-3.8-flash-tts' } }, { costs: COSTS }), { tier: 'paid', receiver: 'Google', price: 'about $0.0135 a minute' });
  assert.deepEqual(consentFacts({ ...s, engine: 'elevenlabs', elevenlabs: { model: 'eleven_flash_v2_5' } }, { costs: COSTS }), { tier: 'paid', receiver: 'ElevenLabs', price: '$0.05 per 1,000 characters' }, 'billed by the text: its own rate');
  assert.deepEqual(consentFacts({ ...s, engine: 'openrouter', openrouter: { model: 'x' } }, { costs: COSTS }), { tier: 'paid', receiver: 'OpenRouter', price: '' }, 'no price is made up');
  assert.deepEqual(consentFacts({ ...s, engine: 'localServer', localServer: { baseUrl: 'http://garage.lan:8880/v1' } }), { tier: 'unknown', receiver: 'garage.lan:8880', price: '' });
  assert.equal(consentFacts({ ...s, engine: 'kokoro' }).tier, 'free');
});

test('Asking first: a backup that costs money waits for the reader; until then nothing reads with it', async () => {
  const plan = await planFallback(asking());
  assert.equal(plan.send.event, 'fallback-ask');
  assert.equal(plan.send.seq, 4);
  assert.deepEqual([plan.send.to, plan.send.from, plan.send.why, plan.send.tier, plan.send.receiver, plan.send.price],
    ['Gemini', 'OpenAI', 'OpenAI is out of credit', 'paid', 'Google', 'about $0.0135 a minute']);
  assert.equal(plan.state.pending.id, plan.send.ask);
  assert.equal(plan.state.target, undefined, 'no backup reading yet');
  assert.equal(activeBackup(plan.state, asking().settings, 7), null, 'its sentences still go to the main voice');
  assert.equal(JSON.stringify(plan).includes('apiKey"'), false);
  // A free backup first: no question.
  const free = await planFallback(asking({ settings: settings({ engine: 'openai', fallbacks: [kokoro, gemini('Kore')] }) }));
  assert.equal(free.send.event, 'fallback');
  // A server: its cost is unknown, so it's asked about too, naming where the text goes.
  const server = { id: 'g', name: 'Garage', baseUrl: 'http://garage.lan:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' };
  const toServer = await planFallback(asking({ settings: settings({ engine: 'openai', localServerProfiles: [server], fallbacks: [{ engine: 'localServer', profile: 'g', options: { model: 'kokoro', voice: 'af_heart' } }] }) }));
  assert.deepEqual([toServer.send.event, toServer.send.tier, toServer.send.receiver, toServer.send.to], ['fallback-ask', 'unknown', 'garage.lan:8880', 'Garage']);
});

test('Asking first: agreed, that backup reads the sentence again; declined, the next one is tried', async () => {
  const base = asking();
  const asked = await planFallback(base);
  const use = await decideFallback({ ...base, id: asked.send.ask, choice: 'use', saved: asked.state });
  assert.equal(use.send.event, 'fallback');
  assert.equal(use.send.seq, 4, 'the sentence that failed, read again');
  assert.equal(use.send.notice, 'Using backup: Gemini (OpenAI is out of credit)');
  assert.equal(use.state.pending, undefined);
  assert.deepEqual(activeBackup(use.state, base.settings, 7), gemini('Kore'));
  // Agreed once this reading: the same backup isn't asked about again after the main voice is tried again.
  const again = await planFallback({ ...base, saved: backToMain(use.state) });
  assert.equal(again.send.event, 'fallback');

  const skip = await decideFallback({ ...base, id: asked.send.ask, choice: 'skip', saved: asked.state });
  assert.equal(skip.send.event, 'fallback');
  assert.equal(skip.send.notice, 'Using backup: Kokoro (OpenAI is out of credit)');
  assert.deepEqual(skip.state.skipped, [{ index: 0, code: 'declined' }]);
  assert.deepEqual(activeBackup(skip.state, base.settings, 7), kokoro);
  // Declining the only backup: the main voice's error, saying it was declined.
  const only = asking({ settings: settings({ engine: 'openai', fallbacks: [gemini('Kore')] }) });
  const q = await planFallback(only);
  const none = await decideFallback({ ...only, id: q.send.ask, choice: 'skip', saved: q.state });
  assert.equal(none.send.event, 'error');
  assert.equal(none.send.message, 'OpenAI 429: You exceeded your current quota');
  assert.deepEqual(none.send.fallbacks, { used: 0, skipped: [{ index: 0, code: 'declined' }] });
  assert.equal(none.state, null);
  // Agreed, but its key locked meanwhile: skipped, as it can't be used, for the next.
  const lockedNow = await decideFallback({ ...base, id: asked.send.ask, choice: 'use', saved: asked.state, canUse: async (v) => (v.engine === 'gemini' ? { ok: false, code: 'locked' } : { ok: true }) });
  assert.deepEqual([lockedNow.send.event, lockedNow.send.notice], ['fallback', 'Using backup: Kokoro (OpenAI is out of credit)']);
  assert.deepEqual(lockedNow.state.skipped, [{ index: 0, code: 'locked' }]);
});

test('a pending paid fallback asks again if its displayed price changes at midnight', async () => {
  const costs = { gemini: { 'gemini-3.8-flash-tts': { prices: [
    { perMinute: 0.0135 }, { from: '2027-01-01', perMinute: 0.027 },
  ] } } };
  let today = new Date(2026, 11, 31, 23, 59);
  const base = asking({ consent: (voice) => consentFacts(voice, { costs, today }) });
  const first = await planFallback(base);
  assert.match(first.send.price, /0\.0135/);
  today = new Date(2027, 0, 1);
  const changed = await decideFallback({ ...base, id: first.send.ask, choice: 'use', saved: first.state });
  assert.equal(changed.send.event, 'fallback-ask');
  assert.match(changed.send.price, /0\.027/);
  assert.notEqual(changed.send.ask, first.send.ask);
  assert.deepEqual(changed.state.approved, []);
  const accepted = await decideFallback({ ...base, id: changed.send.ask, choice: 'use', saved: changed.state });
  assert.equal(accepted.send.event, 'fallback');
});

test('Asking first: an answer counts only for the question still open', async () => {
  const base = asking();
  const asked = await planFallback(base);
  const answer = (overrides) => decideFallback({ ...base, id: asked.send.ask, choice: 'use', saved: asked.state, ...overrides });
  for (const [why, overrides] of [
    ['another question', { id: 'ask-0' }],
    ['another tab', { tabId: 8 }],
    ['another tab reading now', { readerTab: 9 }],
    ['the main voice changed', { settings: settings({ engine: 'elevenlabs', fallbacks: [gemini('Kore'), kokoro] }) }],
    ['that backup was removed', { settings: settings({ engine: 'openai', fallbacks: [kokoro] }) }],
    ['another voice in its place', { settings: settings({ engine: 'openai', fallbacks: [gemini('Puck'), kokoro] }) }],
    ['not an answer', { choice: 'maybe' }],
    ['stopped: nothing saved', { saved: null }],
  ]) {
    const out = await answer(overrides);
    assert.equal(out.send.event, 'fallback-void', why);
    assert.equal(out.state?.target, undefined, why);
  }
  // A new failure (the reader played on) makes the open question void too.
  const later = await planFallback({ ...base, saved: asked.state, event: { ...base.event, seq: 6 }, speaking: { tabId: 7, seq: 6 } });
  assert.notEqual(later.state.pending.id, asked.state.pending.id);
});

test('Asking first: a backup reads only while it is still what was chosen and agreed to', async () => {
  const base = asking();
  const asked = await planFallback(base);
  const { state } = await decideFallback({ ...base, id: asked.send.ask, choice: 'use', saved: asked.state });
  assert.deepEqual(activeBackup(state, base.settings, 7), gemini('Kore'));
  assert.equal(activeBackup(state, base.settings, 8), null, 'another tab');
  assert.equal(activeBackup(state, settings({ engine: 'openai', fallbacks: [kokoro] }), 7), null, 'removed from the backups');
  assert.equal(activeBackup(state, settings({ engine: 'elevenlabs', fallbacks: [gemini('Kore')] }), 7), null, 'another main voice');
  // Agreed to in advance (asking off), then asking turned back on: it needs the reader's yes again.
  const silent = await planFallback(reading());
  assert.deepEqual(activeBackup(silent.state, reading().settings, 7), gemini('Kore'));
  assert.equal(activeBackup(silent.state, settings({ engine: 'openai', fallbacks: [gemini('Kore'), kokoro] }), 7), null);
  // A free backup needs no yes.
  const free = await planFallback(asking({ settings: settings({ engine: 'openai', fallbacks: [kokoro] }) }));
  assert.deepEqual(activeBackup(free.state, settings({ engine: 'openai', fallbacks: [kokoro] }), 7), kokoro);
  assert.equal(backToMain(free.state), null, 'nothing agreed to: nothing kept');
});

test('Asking first: the question says who gets the text and what it costs, and never guesses', () => {
  const paid = fallbackQuestion({ from: 'OpenAI', to: 'ElevenLabs', reason: 'credit', tier: 'paid', receiver: 'ElevenLabs', price: '$0.05 per 1,000 characters' });
  assert.equal(paid.title, 'OpenAI is out of credit. Read on with ElevenLabs?');
  assert.equal(paid.body, 'ElevenLabs costs money: the text would go to ElevenLabs, at $0.05 per 1,000 characters. Nothing is sent to it unless you choose it.');
  assert.deepEqual(paid.actions.map((a) => a.action), ['fallback-use', 'fallback-skip', 'fallback-settings']);
  assert.equal(paid.actions[0].label, 'Use ElevenLabs');
  const noPrice = fallbackQuestion({ from: 'Gemini', to: 'OpenRouter', reason: 'offline', tier: 'paid', receiver: 'OpenRouter', price: '' });
  assert.equal(noPrice.title, "You're offline. Read on with OpenRouter?");
  assert.match(noPrice.body, /Narro doesn't know its price\./);
  const server = fallbackQuestion({ from: 'OpenAI', to: 'Garage', reason: 'server', tier: 'unknown', receiver: 'garage.lan:8880', price: '' });
  assert.equal(server.body, "Garage may cost money: the text would go to garage.lan:8880, and Narro doesn't know what it charges. If it runs free, mark it Free in Settings. Nothing is sent to it unless you choose it.");
});

test('Backups: the note says when the main voice reads again, and offers to stay or go back', () => {
  const page = fallbackCard({ from: 'Gemini', to: 'Kokoro', main: 'Gemini', reason: 'offline', goBack: 'page' });
  assert.equal(page.title, "You're offline, so Narro switched to Kokoro");
  assert.equal(page.body, 'Reading carries on with Kokoro, and goes back to Gemini at the next page.');
  assert.deepEqual(page.actions.map((a) => [a.action, a.label]), [['ok', 'OK'], ['fallback-stay', 'Stay with Kokoro'], ['fallback-settings', 'Fallback settings']]);
  assert.match(fallbackCard({ from: 'Gemini', to: 'Kokoro', main: 'Gemini', reason: 'offline', goBack: 'paragraph' }).body, /at the next paragraph\.$/);
  const manual = fallbackCard({ from: 'OpenAI', to: 'Kokoro', main: 'OpenAI', reason: 'credit', goBack: 'manual' });
  assert.equal(manual.body, 'Reading carries on with Kokoro, and stays with it until you go back to OpenAI.');
  assert.deepEqual(manual.actions[1], { action: 'main-voice', label: 'Back to OpenAI' });
});

test('Backups: one kept past its reading reads on in the next tab, and fails over from itself', async () => {
  const first = await planFallback(reading());
  const kept = { ...first.state, sticky: true };
  assert.deepEqual(activeBackup(kept, reading().settings, 9), gemini('Kore'), 'any tab');
  // It fails in tab 9: the next backup, named as taking over from it.
  const next = await planFallback(reading({ tabId: 9, readerTab: 9, speaking: { tabId: 9, seq: 4 }, saved: kept, event: { ...reading().event, reason: 'offline' } }));
  assert.equal(next.send.event, 'fallback');
  assert.equal(next.send.from, 'Gemini');
  assert.equal(next.send.to, 'Kokoro');
  assert.equal(next.state.tabId, 9);
  // Not kept: another tab starts with the main voice.
  assert.equal(activeBackup(first.state, reading().settings, 9), null);
});

test('Backups: "Only when I choose" keeps the backup past the end of the reading', async () => {
  const manual = settings({ engine: 'openai', fallbacks: [gemini('Kore'), kokoro], fallbackPrefs: { askPaid: false, goBack: 'manual' } });
  const plan = await planFallback(reading({ settings: manual }));
  assert.equal(plan.send.event, 'fallback');
  assert.equal(plan.send.sticky, true, 'the player offers "Back to …"');
  assert.equal(plan.state.sticky, true, 'background.js keeps it when the reading stops');
  assert.deepEqual(activeBackup(plan.state, manual, 9), gemini('Kore'), 'and the next reading, in any tab, carries on with it');
  assert.equal(backToMain(plan.state), null, 'until the reader goes back');
  const page = await planFallback(reading());
  assert.equal(page.state.sticky, undefined);
  assert.equal(page.send.sticky, false);
});

// A saved server said to cost `cost` on this computer (local-profiles.js setServerCost: "free" is
// said for its endpoint); a value Narro doesn't know is written as it is.
const costed = (profile, cost) => {
  const copy = { ...profile };
  if (!setServerCost(copy, cost) && cost !== undefined) copy.cost = cost;
  return copy;
};

test('Asking first: a server the reader marked free isn’t asked about; one marked paid is, as paid', async () => {
  const server = (cost) => costed({ id: 'g', name: 'Garage', baseUrl: 'http://garage.lan:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' }, cost);
  const target = { engine: 'localServer', profile: 'g', options: { model: 'kokoro', voice: 'af_heart' } };
  const withServer = (cost) => settings({ engine: 'openai', localServerProfiles: [server(cost)], fallbacks: [target] });
  assert.equal((await planFallback(asking({ settings: withServer('free') }))).send.event, 'fallback', 'marked free: reads on');
  const paid = await planFallback(asking({ settings: withServer('paid') }));
  assert.deepEqual([paid.send.event, paid.send.tier, paid.send.receiver], ['fallback-ask', 'paid', 'garage.lan:8880']);
  assert.equal((await planFallback(asking({ settings: withServer() }))).send.tier, 'unknown');
  assert.equal((await planFallback(asking({ settings: withServer('cheap') }))).send.tier, 'unknown', 'only free or paid count');
  // Free counts only as said of a saved server at the endpoint reading goes to; paid, wherever it's said.
  assert.equal(costTier({ engine: 'localServer', localServer: { cost: 'free' } }), 'unknown', 'not on the server in use alone');
  assert.equal(costTier({ engine: 'localServer', localServer: { cost: 'paid' } }), 'paid');
  const stale = withServer('free');
  stale.localServerProfiles[0].baseUrl = 'http://garage.lan:8881/v1';
  assert.equal((await planFallback(asking({ settings: stale }))).send.tier, 'unknown', 'free was said of another address');
});

test('Backups: a Kitten TTS 2 backup keeps its model, language and weights, and is named as the player names it', async () => {
  const yuki = { engine: 'kitten', options: { model: 'kitten-2-mini', language: 'ja', weights: 'int4', voice: 'yuki' } };
  assert.deepEqual(normaliseFallbacks([yuki]), [yuki], 'the target as chosen');
  // The main voice is the Mini too, in German: the backup's name alone wouldn't tell them apart.
  const main = settings({
    engine: 'kitten', kitten: { model: 'kitten-2-mini', language: 'de', weights: 'int8', voice: 'greta' }, fallbacks: [yuki], fallbackPrefs: agreed,
  });
  const failure = { seq: 4, event: 'error', message: "Kitten TTS 2 Mini: couldn't start", reason: 'unavailable' };
  const plan = await planFallback(reading({ settings: main, event: failure }));
  assert.equal(plan.send.event, 'fallback');
  assert.equal(plan.send.notice, "Using backup: Kitten TTS 2 Mini · Yuki (Kitten TTS 2 Mini couldn't start)");
  assert.deepEqual(plan.send.voice, { engine: 'kitten', options: yuki.options });
  // Behind another main voice, the model is name enough.
  const other = await planFallback(reading({ settings: { ...main, engine: 'kokoro' }, event: failure }));
  assert.equal(other.send.notice, "Using backup: Kitten TTS 2 Mini (Kokoro couldn't start)");
});

// --- The spending limit (spending.js) ----------------------------------------------------------

test('Spending limit: a backup reads past it only when the reader chose that, and never for a stop', () => {
  for (const code of ['budget-reached', 'budget-unavailable']) {
    assert.equal(failureReason({ code }, { engine: 'openai' }), null, `${code}: no choice made`);
    assert.equal(failureReason({ code }, { engine: 'openai', whenReached: 'stop' }), null, `${code}: set to stop`);
    assert.equal(failureReason({ code }, { engine: 'openai', whenReached: 'warn' }), null, code);
    assert.equal(failureReason({ code, cancelled: true }, { engine: 'openai', whenReached: 'fallback' }), null, 'stopped');
  }
  assert.equal(failureReason({ code: 'budget-reached' }, { engine: 'openai', whenReached: 'fallback' }), 'budget');
  assert.equal(failureReason({ code: 'budget-unavailable' }, { engine: 'openai', whenReached: 'fallback' }), 'budget-unchecked');
});

test('Spending limit: only a free backup reads on; a paid or unknown-cost one is skipped, never asked about', async () => {
  const event = { seq: 4, event: 'error', message: 'This month\'s spending limit of $5.00 is reached', code: 'budget-reached', reason: 'budget' };
  // Agreed in advance to paid backups: still skipped at the limit, for the free one after it.
  const plan = await planFallback(reading({ event }));
  assert.equal(plan.send.event, 'fallback');
  assert.equal(plan.send.notice, "Using backup: Kokoro (this month's spending limit is reached)");
  assert.deepEqual(plan.state.skipped, [{ index: 0, code: 'budget' }]);
  const card = fallbackCard({ from: 'OpenAI', to: 'Kokoro', main: 'OpenAI', reason: 'budget', goBack: 'paragraph' });
  assert.equal(card.title, "This month's spending limit is reached, so Narro switched to Kokoro");
  assert.equal(card.body, 'Reading carries on with Kokoro to the end of this reading. OpenAI makes no new speech until next month, unless you raise the limit.');
  assert.deepEqual(card.actions.map((a) => a.action), ['ok', 'usage-settings', 'fallback-settings'], 'no hand-back at a paragraph to offer');
  // The main voice a saved server not marked paid: held back only as Narro can't price it, and the
  // card says how to mark it free. One marked paid is held back like any paid voice.
  for (const mainCost of ['unknown', 'free']) {
    const server = fallbackCard({ from: 'Desk', to: 'Kokoro', main: 'Desk', reason: 'budget', goBack: 'paragraph', mainCost });
    assert.equal(server.title, "This month's spending limit is reached, so Narro switched to Kokoro");
    assert.equal(server.body, "Reading carries on with Kokoro to the end of this reading. Desk makes no new speech until next month: Narro can't tell what it costs, so the limit holds it back like a paid voice. If it runs free, mark it Free under Voices in Settings.");
    assert.deepEqual(server.actions.map((a) => [a.action, a.label]), [['ok', 'OK'], ['settings', 'Set its cost in settings'], ['usage-settings', 'Open Usage & spend']]);
  }
  assert.deepEqual(fallbackCard({ from: 'Desk', to: 'Kokoro', main: 'Desk', reason: 'budget', goBack: 'paragraph', mainCost: 'paid' }),
    fallbackCard({ from: 'Desk', to: 'Kokoro', main: 'Desk', reason: 'budget', goBack: 'paragraph' }));
  assert.match(fallbackCard({ from: 'Desk', to: 'Kokoro', main: 'Desk', reason: 'credit', goBack: 'page', mainCost: 'unknown' }).body, /^Reading carries on with Kokoro, and goes back to Desk at the next page\.$/, 'only the limit\'s card changes');
  // Asking first: a paid backup isn't offered at the limit; the free one reads without a question.
  const asked = await planFallback(asking({ event }));
  assert.equal(asked.send.event, 'fallback');
  assert.equal(asked.send.notice, "Using backup: Kokoro (this month's spending limit is reached)");
  // The limit couldn't be checked: the same, free voices only.
  const unchecked = await planFallback(reading({ event: { ...event, code: 'budget-unavailable', reason: 'budget-unchecked' } }));
  assert.deepEqual([unchecked.send.event, unchecked.state.skipped], ['fallback', [{ index: 0, code: 'budget' }]]);

  // Only voices that may cost money: none reads, and the main voice's spending-limit error shows.
  const server = { id: 'g', name: 'Garage', baseUrl: 'http://garage.lan:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' };
  const paidServer = { ...server, id: 'p', cost: 'paid' };
  const onlyPaid = settings({
    engine: 'openai', fallbackPrefs: agreed, localServerProfiles: [server, paidServer],
    fallbacks: [gemini('Kore'), { engine: 'localServer', profile: 'g' }, { engine: 'localServer', profile: 'p' }],
  });
  let checked = 0;
  const none = await planFallback(reading({ event, settings: onlyPaid, canUse: async () => { checked++; return { ok: true }; } }));
  assert.equal(none.send.event, 'error');
  assert.equal(none.send.code, 'budget-reached');
  assert.deepEqual(none.send.fallbacks.skipped, [{ index: 0, code: 'budget' }, { index: 1, code: 'budget' }, { index: 2, code: 'budget' }]);
  assert.equal(checked, 0, 'not even checked: nothing is asked of a voice that may cost money');
  // A server the reader marked free counts as free.
  const freeServer = settings({ ...onlyPaid, localServerProfiles: [costed(server, 'free')], fallbacks: [{ engine: 'localServer', profile: 'g' }] });
  assert.equal((await planFallback(reading({ event, settings: freeServer }))).send.event, 'fallback');
  // Another failure (not the limit) is unchanged: the paid backup reads.
  assert.equal((await planFallback(reading())).send.notice, 'Using backup: Gemini (OpenAI is out of credit)');
});

test('Spending limit: hasFreeFallback says whether one of the backups is free', async () => {
  const { hasFreeFallback } = await import('../src/fallback.js');
  assert.equal(hasFreeFallback(settings({ fallbacks: [] })), false);
  assert.equal(hasFreeFallback(settings({ fallbacks: [gemini('Kore')] })), false);
  assert.equal(hasFreeFallback(settings({ fallbacks: [gemini('Kore'), kokoro] })), true);
  const server = { id: 'g', name: 'Garage', baseUrl: 'http://garage.lan:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' };
  assert.equal(hasFreeFallback(settings({ localServerProfiles: [server], fallbacks: [{ engine: 'localServer', profile: 'g' }] })), false, 'cost unknown');
  assert.equal(hasFreeFallback(settings({ localServerProfiles: [costed(server, 'free')], fallbacks: [{ engine: 'localServer', profile: 'g' }] })), true);
  assert.equal(hasFreeFallback(settings({ localServerProfiles: [{ ...server, cost: 'free' }], fallbacks: [{ engine: 'localServer', profile: 'g' }] })), false,
    'free without the endpoint it was said for counts for nothing');
  assert.equal(hasFreeFallback(settings({ fallbacks: [{ engine: 'localServer', profile: 'gone' }] })), false, 'a server no longer saved');
});
