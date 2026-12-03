// Backup voices: up to three voices, in order, that read on when the main voice fails partway
// through a reading, from the same sentence. Kept free of the browser so it can be tested on its own;
// background.js keeps the state of a reading's backup, and content.js replays the sentence.
//
// - settings.fallbacks: the backups, as voice targets (voice-targets.js): stable, key-free
//   snapshots of a voice ({ engine, options, profile? }), each in addition to the main voice.
// - A backup takes over only for a failure that another voice could get past (failureReason):
//   no internet, a server that can't be reached or is failing, a rejected or missing key, no credit
//   left, or rate limits still hit after the retries; and while keys are locked (background.js finds
//   that before asking the player, as reason 'locked'), a backup that needs no locked key reads on.
//   Never when reading is stopped or moves on, for a request the voice turned down, or for audio
//   that won't play. With no backup left, keys locked still ends with the offer to unlock.
// - A backup that can't be used now is skipped: no key, keys locked, or no host access granted
//   (nothing is asked for while reading). One equal to a voice already tried is skipped too.
// - A backup that costs money (a cloud voice) or may (a server: its cost is unknown) is asked about
//   first, unless the reader turned that off (settings.fallbackPrefs.askPaid, on by default): the
//   reading waits at the failed clip, and the player says which voice, who receives the text and
//   about what it costs. Until the reader agrees, nothing reaches that voice: no text, no key, no
//   prefetch or cache lookup. Declining skips it for the next. A stop, another tab, a changed main
//   voice or backups, or a new sentence makes a pending question void.
// - Once a backup takes over it reads on until the main voice is tried again: at the next
//   paragraph, at the next page (the default: the next reading, or Kindle's next page), or only
//   when the reader chooses (settings.fallbackPrefs.goBack). The player says a backup is reading
//   unless that's turned off (settings.fallbackPrefs.notify).

import { ENGINES, KITTEN2_MODEL_IDS, KITTEN_MODEL_NAMES, speechFields } from './settings.js';
import { classifyError } from './diagnostics.js';
import { normaliseTarget, targetSettings, voiceIdentity } from './voice-targets.js';
import { hostName, profileLabel, serverCost } from './local-profiles.js';
import { priceEntryInForce } from './cost.js';

export const MAX_FALLBACKS = 3;

// Sorted keys, so a target given in any order is recognised.
const canonical = (value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  : JSON.stringify(value));

/**
 * The saved backups, cleaned: valid targets only (no key), the same one listed twice kept once, at
 * most three. Two voices on one engine are two backups.
 */
export function normaliseFallbacks(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const target = normaliseTarget(raw);
    if (!target) continue;
    const id = canonical(target);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(target);
    if (out.length === MAX_FALLBACKS) break;
  }
  return out;
}

/**
 * Why a voice failed, when it's a failure a backup could get past; null otherwise. From Narro's own
 * facts about the failure only, as the player gets them (diagnostics.js): `code`, `status`,
 * `timedOut`, and `cancelled` for a stop. Never a server's wording. `engine`: the voice that failed;
 * `online`: navigator.onLine. Reasons: 'offline', 'unreachable', 'no-key', 'auth', 'credit',
 * 'rate-limit', 'server', 'unavailable'. Locked keys: null here; the background decides.
 *
 * The spending limit (spending.js): a paid voice held back at the limit ('budget'), or because the
 * limit couldn't be checked ('budget-unchecked'), goes to a backup only when the reader chose that
 * for the limit (`whenReached` 'fallback'), and then only to a free one (planFallback).
 */
export function failureReason({ code, status, timedOut, cancelled } = {}, { engine, online = true, whenReached } = {}) {
  if (cancelled) return null; // stopped or moved on: never a backup
  if (code === 'budget-reached' || code === 'budget-unavailable') {
    if (whenReached !== 'fallback') return null;
    return code === 'budget-reached' ? 'budget' : 'budget-unchecked';
  }
  return REASONS[classifyError({ code, status, timedOut, engine, online })] || null;
}

// The reasons a backup reads because of the spending limit: only a free voice may (costTier), and one
// that may cost money is skipped ('budget'), never asked about.
const BUDGET_REASONS = new Set(['budget', 'budget-unchecked']);
const freeOnly = (canUse) => (voice) => (costTier(voice) === 'free' ? canUse(voice) : { ok: false, code: 'budget' });
const usableFor = (reason, canUse) => (BUDGET_REASONS.has(reason) ? freeOnly(canUse) : canUse);

// The problem categories (diagnostics.js) a backup voice can get past. Not a request the voice
// turned down, audio that won't play, keys locked or unreadable, or what isn't known.
const REASONS = {
  offline: 'offline',
  unreachable: 'unreachable',
  'key-missing': 'no-key',
  'key-rejected': 'auth',
  'out-of-credit': 'credit',
  'rate-limited': 'rate-limit', // already retried by engines.js
  'timed-out': 'server',
  'service-error': 'server',
  'voice-unavailable': 'unavailable',
};

// Short names for the player's notice.
const NAMES = {
  openai: 'OpenAI', elevenlabs: 'ElevenLabs', gemini: 'Gemini', openrouter: 'OpenRouter', kokoro: 'Kokoro',
  supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS', localServer: 'Local server', system: 'System voice',
};

/** A voice's short name: its engine's (see NAMES), or for a local server the saved server's name. */
export function voiceName(settings) {
  if (settings?.engine === 'localServer') {
    const profiles = (Array.isArray(settings.localServerProfiles) ? settings.localServerProfiles : [])
      .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id);
    const server = profiles.find((p) => p.id === settings.activeLocalProfile) || profiles[0];
    return server ? profileLabel(server) : hostName(settings.localServer?.baseUrl);
  }
  // Kitten TTS 2 by its model ("Kitten TTS 2 Mini"), as its models read other languages; Nano 0.8 as before.
  if (settings?.engine === 'kitten' && KITTEN2_MODEL_IDS.includes(settings.kitten?.model)) return KITTEN_MODEL_NAMES[settings.kitten.model];
  return NAMES[settings?.engine] || ENGINES[settings?.engine]?.label || String(settings?.engine || 'Voice');
}

const WHY = {
  offline: () => "you're offline",
  unreachable: (name) => `${name} can't be reached`,
  'no-key': (name) => `${name} has no API key`,
  auth: (name) => `${name} turned down the API key`,
  credit: (name) => `${name} is out of credit`,
  'rate-limit': (name) => `${name} is limiting requests`,
  server: (name) => `${name} is having problems`,
  unavailable: (name) => `${name} couldn't start`,
  locked: () => 'keys are locked',
  budget: () => "this month's spending limit is reached",
  'budget-unchecked': () => "Narro couldn't check the spending limit",
};

/** The player's line when a backup takes over, such as "Using backup: Kokoro (OpenAI is out of credit)". */
export function fallbackNotice({ from, to, reason }) {
  const why = WHY[reason]?.(from);
  return why ? `Using backup: ${to} (${why})` : `Using backup: ${to}`;
}

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const UNTIL = {
  paragraph: (main) => `goes back to ${main} at the next paragraph`,
  page: (main) => `goes back to ${main} at the next page`,
  manual: (main) => `stays with it until you go back to ${main}`,
};

/**
 * The player's note once a backup reads (settings.fallbackPrefs.notify): { title, body, actions }
 * for player.js showNotice. `main`: the main voice's name; `goBack` as in fallbackPrefs; `mainCost`:
 * for a main voice that is a saved server, what it was said to cost (local-profiles.js serverCost).
 */
export function fallbackCard({ from, to, main, reason, goBack, mainCost }) {
  const why = WHY[reason]?.(from);
  const title = why ? `${capital(why)}, so Narro switched to ${to}` : `Narro switched to ${to}`;
  if (reason === 'budget') {
    // The limit holds the main voice back until next month (or a higher limit): the backup reads to
    // the end of this reading, never handing back at a paragraph only to be held back again.
    if (mainCost !== undefined && mainCost !== 'paid') {
      // A server not marked paid is held back only because Narro can't price it: say how to mark it.
      return {
        title,
        body: `Reading carries on with ${to} to the end of this reading. ${main || 'Your server'} makes no new speech until next month: Narro can't tell what it costs, so the limit holds it back like a paid voice. If it runs free, mark it Free under Voices in Settings.`,
        actions: [
          { action: 'ok', label: 'OK' },
          { action: 'settings', label: 'Set its cost in settings' },
          { action: 'usage-settings', label: 'Open Usage & spend' },
        ],
      };
    }
    return {
      title,
      body: `Reading carries on with ${to} to the end of this reading. ${main || 'Your voice'} makes no new speech until next month, unless you raise the limit.`,
      actions: [
        { action: 'ok', label: 'OK' },
        { action: 'usage-settings', label: 'Open Usage & spend' },
        { action: 'fallback-settings', label: 'Fallback settings' },
      ],
    };
  }
  const body = `Reading carries on with ${to}, and ${(UNTIL[goBack] || UNTIL.page)(main || 'your voice')}.`;
  const actions = [
    { action: 'ok', label: 'OK' },
    goBack === 'manual' ? { action: 'main-voice', label: `Back to ${main || 'your voice'}` } : { action: 'fallback-stay', label: `Stay with ${to}` },
    { action: 'fallback-settings', label: 'Fallback settings' },
  ];
  return { title, body, actions };
}

/**
 * The player's question before a backup that may cost money reads ('fallback-ask'): { title, body,
 * actions } for player.js showNotice. Names who receives the text and, when Narro knows it, about
 * what it costs; a server's cost is never guessed.
 */
export function fallbackQuestion({ from, to, reason, tier, receiver, price }) {
  const why = WHY[reason]?.(from);
  const title = why ? `${capital(why)}. Read on with ${to}?` : `Read on with ${to}?`;
  const who = receiver || to;
  const cost = tier === 'unknown'
    ? `${to} may cost money: the text would go to ${who}, and Narro doesn't know what it charges. If it runs free, mark it Free in Settings.`
    : price
      ? `${to} costs money: the text would go to ${who}, at ${price}.`
      : `${to} costs money: the text would go to ${who}. Narro doesn't know its price.`;
  return {
    title,
    body: `${cost} Nothing is sent to it unless you choose it.`,
    actions: [
      { action: 'fallback-use', label: `Use ${to}` },
      { action: 'fallback-skip', label: 'Skip it' },
      { action: 'fallback-settings', label: 'Fallback settings' },
    ],
  };
}

/**
 * The next backup to read with: the first one after index `after` whose voice hasn't been tried
 * (`tried`: voiceIdentity values, the main voice's included) and that `canUse(settings)` (resolving
 * { ok, code? }) accepts. Resolves { next: { index, target, settings } | null, skipped: [{ index,
 * code }] }: skipped backups and why ('gone' for a saved server that no longer exists, 'tried', or
 * canUse's code).
 */
export async function nextFallback({ settings, after = -1, tried = [], canUse }) {
  const fallbacks = normaliseFallbacks(settings?.fallbacks);
  const skipped = [];
  for (let index = after + 1; index < fallbacks.length; index++) {
    const target = fallbacks[index];
    const voice = targetSettings(settings, target);
    if (!voice) {
      skipped.push({ index, code: 'gone' });
      continue;
    }
    if (tried.includes(voiceIdentity(voice))) {
      skipped.push({ index, code: 'tried' });
      continue;
    }
    const usable = await Promise.resolve().then(() => canUse(voice)).catch(() => ({ ok: false, code: 'unknown' }));
    if (!usable?.ok) {
      skipped.push({ index, code: usable?.code || 'unknown' });
      continue;
    }
    return { next: { index, target, settings: voice }, skipped };
  }
  return { next: null, skipped };
}

/**
 * Whether one of the reader's backups is free (costTier), so it can read on at the spending limit
 * when the limit is set to switch to one (spending.js 'fallback').
 */
export function hasFreeFallback(settings) {
  return normaliseFallbacks(settings?.fallbacks).some((target) => {
    const voice = targetSettings(settings, target);
    return !!voice && costTier(voice) === 'free';
  });
}

/** What the reader needs to chunk text for a voice: its engine and speech settings, never a key. */
export const chunkingVoice = (settings) => ({ engine: settings.engine, options: speechFields(settings) });

// --- What the reader decides ------------------------------------------------------------------

/** settings.fallbackPrefs, as saved by the settings page; see fallbackPrefs. */
export const DEFAULT_FALLBACK_PREFS = Object.freeze({ goBack: 'page', notify: true, askPaid: true });
export const GO_BACK = ['paragraph', 'page', 'manual'];

/** The backup preferences, with defaults for anything missing or not valid. */
export function fallbackPrefs(settings) {
  const saved = settings?.fallbackPrefs && typeof settings.fallbackPrefs === 'object' ? settings.fallbackPrefs : {};
  return {
    goBack: GO_BACK.includes(saved.goBack) ? saved.goBack : DEFAULT_FALLBACK_PREFS.goBack,
    notify: typeof saved.notify === 'boolean' ? saved.notify : DEFAULT_FALLBACK_PREFS.notify,
    askPaid: typeof saved.askPaid === 'boolean' ? saved.askPaid : DEFAULT_FALLBACK_PREFS.askPaid,
  };
}

const FREE = new Set(['kokoro', 'supertonic', 'piper', 'kitten', 'system']);
const CLOUD = { openai: 'OpenAI', gemini: 'Google', elevenlabs: 'ElevenLabs', openrouter: 'OpenRouter' };

/**
 * What reading with `voice` costs: 'free' (on this computer), 'paid' (a cloud voice) or, for a
 * server, what its saved settings say (local-profiles.js serverCost: 'free' or 'paid' when the
 * reader marked it), else 'unknown'.
 */
export function costTier(voice) {
  const engine = voice?.engine;
  if (FREE.has(engine)) return 'free';
  if (Object.hasOwn(CLOUD, engine)) return 'paid';
  if (engine === 'localServer') return serverCost(voice);
  return 'unknown';
}

// Three significant figures, as cost.js shows prices.
const money = (usd) => '$' + String(Number(usd.toPrecision(3))).replace(/\.\d$/, (tenths) => tenths + '0');

/**
 * What the reader is told before a backup that may cost money reads: { tier, receiver, price }.
 * `receiver`: who gets the text (the provider, or the server's address); `price`: about what it
 * costs from models.json's prices in force (`costs`: its "cost" table), or '' when Narro has none.
 */
export function consentFacts(voice, { costs, today = new Date() } = {}) {
  const tier = costTier(voice);
  const engine = voice?.engine;
  const receiver = engine === 'localServer' ? hostName(voice.localServer?.baseUrl) : CLOUD[engine] || '';
  let price = '';
  const { price: inForce } = priceEntryInForce(costs?.[engine]?.[voice?.[engine]?.model], today);
  if (inForce?.per1kCharacters > 0) price = `${money(inForce.per1kCharacters)} per 1,000 characters`;
  else if (inForce?.perMinute > 0) price = `about ${money(inForce.perMinute)} a minute`;
  return { tier, receiver, price };
}

/**
 * The names the player uses for the voice that failed, the backup and the main voice: a backup is
 * told apart from either when their names would match.
 */
function names(failed, next, main) {
  const from = voiceName(failed);
  const mainName = voiceName(main);
  let to = voiceName(next);
  if (to === from || to === mainName) {
    const fields = next[next.engine] || {};
    // Kitten TTS 2's voice keys are their names in lower case ("yuki" is Yuki), as the player shows them.
    const voice = next.engine === 'kitten' && KITTEN2_MODEL_IDS.includes(fields.model) && fields.voice
      ? fields.voice[0].toUpperCase() + fields.voice.slice(1) : fields.voice;
    to = `${to} · ${voice || fields.voiceName || fields.model || 'another voice'}`;
  }
  return { from, to, main: mainName };
}

// The main voice's error, which is the voice the reader chose, and what was tried after it.
function lastError(state, settings, event) {
  const main = state.index < 0 && !state.used ? event : { ...event, ...state.primaryError };
  const fallbacks = normaliseFallbacks(settings?.fallbacks).length
    ? { fallbacks: { used: state.used || 0, skipped: state.skipped } }
    : {};
  const { message, detail, reason, code, status, timedOut } = main;
  return { seq: event.seq, event: 'error', message, detail, reason, code, status, timedOut, ...fallbacks };
}

/**
 * The next backup after state.index, for `event` (the failure, or the question just answered):
 * the 'fallback' event and state with it reading, a question first ('fallback-ask') for one that may
 * cost money, or the main voice's error when none is left.
 */
async function takeNext({ state, settings, event, failed, canUse, consent, newId, accepted }) {
  const { next, skipped } = await nextFallback({ settings, after: state.index, tried: [...state.tried, ...(state.declined || [])], canUse });
  state.skipped.push(...skipped);
  if (!next) return { send: lastError(state, settings, event), state: null };
  const { from, to, main } = names(failed, next.settings, settings);
  const prefs = fallbackPrefs(settings);
  const identity = voiceIdentity(next.settings);
  const facts = consent(next.settings);
  if (accepted?.identity === identity && accepted.tier === facts.tier &&
      accepted.receiver === facts.receiver && accepted.price === facts.price) {
    state.approved = [...new Set([...(state.approved || []), identity])];
  }
  if (prefs.askPaid && facts.tier !== 'free' && !(state.approved || []).includes(identity)) {
    // The reading waits here: nothing goes to that voice until the reader agrees.
    state.pending = { id: newId(), seq: event.seq, index: next.index, target: next.target, identity, reason: event.reason,
      tier: facts.tier, receiver: facts.receiver, price: facts.price };
    return {
      send: {
        seq: event.seq, event: 'fallback-ask', ask: state.pending.id, from, to, main, reason: event.reason,
        why: WHY[event.reason]?.(from) || '', tier: facts.tier, receiver: facts.receiver, price: facts.price,
      },
      state,
    };
  }
  delete state.pending;
  const notice = fallbackNotice({ from, to, reason: event.reason });
  // What the player shows of it, kept for later readings while it still reads (backupShown).
  const shown = { from, to, main, reason: event.reason, notice };
  Object.assign(state, { index: next.index, target: next.target, used: (state.used || 0) + 1, shown });
  // "Only when I choose": it reads on past this reading, until the reader goes back.
  if (prefs.goBack === 'manual') state.sticky = true;
  return {
    send: {
      seq: event.seq,
      event: 'fallback',
      voice: chunkingVoice(next.settings), // for the reader's sentence grouping; never a key
      ...shown,
      sticky: state.sticky === true,
    },
    state,
  };
}

/**
 * What to do when a sentence fails (background.js speechFailed), decided from the reading's state:
 * - `event`: the player's error { seq, message, detail, code, status, timedOut, reason }; `reason`
 *   is failureReason's.
 * - `speaking`: the sentence being read ({ tabId, seq }), `readerTab`: the tab reading, and
 *   `saved`: the backup state saved so far ({ tabId, primary, target, index, used, tried, skipped,
 *   declined, approved, pending, primaryError }), or nothing.
 * - `canUse(settings)`: whether a backup can be used now (voice-targets.js canReadWith);
 *   `consent(settings)`: consentFacts for a voice; `newId()`: an id for a question;
 *   `stillSpeaking()`: whether that sentence is still the one being read, once the backups are checked.
 * Resolves { send, state }: `send` is the event for the tab (null: nothing); `state` is the backup
 * state to save, null to clear it, or undefined to leave it.
 */
export async function planFallback({
  tabId, event, settings, readerTab, speaking, saved, canUse, stillSpeaking = async () => true,
  consent = (voice) => ({ tier: costTier(voice), receiver: '', price: '' }), newId = () => crypto.randomUUID(),
}) {
  // Only for the sentence being read now: never after a stop, for another tab, or an older sentence.
  if (!event?.reason || readerTab !== tabId || speaking?.tabId !== tabId || speaking.seq !== event.seq) {
    return { send: event, state: undefined };
  }
  const primary = voiceIdentity(settings);
  // A backup kept past its reading (`sticky`) carries on in whichever tab reads next.
  let state = saved && (saved.tabId === tabId || saved.sticky) && saved.primary === primary ? { ...structuredClone(saved), tabId } : null;
  const failed = (state && state.target && targetSettings(settings, state.target)) || settings;
  state ||= { tabId, primary, index: -1, tried: [], skipped: [], approved: [] };
  delete state.pending; // a question still open is void: this is a new failure
  if (!state.primaryError || failed === settings) {
    const { message, detail, reason, code, status, timedOut } = event;
    state.primaryError ||= { message, detail, reason, code, status, timedOut };
  }
  for (const id of [primary, voiceIdentity(failed)]) if (!state.tried.includes(id)) state.tried.push(id);
  const planned = await takeNext({ state, settings, event, failed, canUse: usableFor(event.reason, canUse), consent, newId });
  if (!(await stillSpeaking())) return { send: null, state: undefined }; // stopped meanwhile
  return planned;
}

/**
 * The reader's answer to a 'fallback-ask' ('use' or 'skip'), for question `id` from tab `tabId`.
 * Only the question still open counts: not after a stop, in another tab, with another main voice, or
 * once that backup is no longer the one listed at its place. Resolves { send, state } as
 * planFallback does; a void answer resolves { send: { event: 'fallback-void' }, state }.
 */
export async function decideFallback({
  tabId, id, choice, settings, readerTab, saved, canUse,
  consent = (voice) => ({ tier: costTier(voice), receiver: '', price: '' }), newId = () => crypto.randomUUID(),
}) {
  const pending = saved?.pending;
  const listed = pending && normaliseFallbacks(settings?.fallbacks)[pending.index];
  const valid = pending && pending.id === id && saved.tabId === tabId && readerTab === tabId
    && saved.primary === voiceIdentity(settings) && listed && targetSettings(settings, listed)
    && voiceIdentity(targetSettings(settings, listed)) === pending.identity && (choice === 'use' || choice === 'skip');
  if (!valid) {
    const state = saved && saved.pending?.id === id ? (({ pending: _, ...rest }) => rest)(saved) : undefined;
    return { send: { event: 'fallback-void' }, state };
  }
  const state = structuredClone(saved);
  delete state.pending;
  const failed = (state.target && targetSettings(settings, state.target)) || settings;
  const event = { ...state.primaryError, seq: pending.seq, reason: pending.reason };
  canUse = usableFor(pending.reason, canUse);
  if (choice === 'use') {
    const voice = targetSettings(settings, listed);
    const usable = await Promise.resolve().then(() => canUse(voice)).catch(() => ({ ok: false, code: 'unknown' }));
    if (usable?.ok) {
      // Recheck what the reader was offered after the asynchronous access check.
      return takeNext({ state, settings, event, failed, canUse, consent, newId, accepted: pending });
    }
    state.skipped.push({ index: pending.index, code: usable?.code || 'unknown' });
  } else {
    state.skipped.push({ index: pending.index, code: 'declined' });
  }
  state.declined = [...new Set([...(state.declined || []), pending.identity])];
  state.index = pending.index;
  return takeNext({ state, settings, event, failed, canUse, consent, newId });
}

/**
 * The backup that reads `tabId`'s sentences now, from the saved state: its target, or null for the
 * main voice. A backup reads only while it's still what was chosen: the same main voice, still one
 * of the backups, and, when asking first is on, agreed to if it may cost money. `sticky`: one kept
 * from an earlier reading (goBack 'manual'), for any tab.
 */
export function activeBackup(state, settings, tabId) {
  if (!state?.target || state.pending) return null;
  if (state.tabId !== tabId && !state.sticky) return null;
  if (state.primary !== voiceIdentity(settings)) return null;
  const voice = targetSettings(settings, state.target);
  if (!voice) return null;
  const identity = voiceIdentity(voice);
  if (!normaliseFallbacks(settings?.fallbacks).some((t) => targetSettings(settings, t) && voiceIdentity(targetSettings(settings, t)) === identity)) return null;
  if (fallbackPrefs(settings).askPaid && costTier(voice) !== 'free' && !(state.approved || []).includes(identity)) return null;
  return state.target;
}

/**
 * The state once the main voice is to be tried again (goBack): no backup reading, nothing pending;
 * what was agreed to this reading is kept, so a backup agreed to isn't asked about twice.
 */
export function backToMain(state) {
  if (!state) return null;
  const { tabId, primary, approved = [] } = state;
  return approved.length ? { tabId, primary, index: -1, tried: [], skipped: [], approved } : null;
}
