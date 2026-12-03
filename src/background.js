// Service worker: routes messages between the page (content script), the offscreen audio
// player, and chrome.tts. Kept stateless apart from chrome.storage.session so it survives restarts.
import { getSettings, updateSettings, originsFor } from './settings.js';
import { createEngineAccess } from './engine-choice.js';
import { secrets, withEngineKey, SecretsLockedError, KEY_LOCK_ALARM } from './secrets.js';
import { KEYS_LOCKED_MESSAGE } from './key-modes.js';
import { READER_STATE_KEY, REMOTE_ACTIONS, nextReaderState, badgeFor, seekTarget } from './reader-state.js';
import { errorCode, freeVoiceFor } from './diagnostics.js';
import { createPlacementStore, siteKey } from './player-placement.js';
import { geminiLibrary, geminiPersonalVoices, isCatalogVoice, GEMINI_LIBRARY_KEY, GEMINI_PERSONAL_KEY } from './gemini-voices.js';
import { PREVIEW_TEXT, previewTier, previewDecision, previewPrefs, safeSampleUrl } from './previews.js';
import { targetSettings, canReadWith } from './voice-targets.js';
import { planFallback, decideFallback, activeBackup, backToMain, consentFacts, chunkingVoice } from './fallback.js';
import MODELS from './models.json' with { type: 'json' };
import { requestVoicePicker } from './voice-picker-request.js';
import { captureKindle } from './kindle-capture.js';
import { isKindleUrl } from './kindle-data.js';
import { recordUsage, newRecordId, loadUsage, USAGE_LOCK } from './usage.js';
import { pricing, budgetStatus, budgetOn, admit, budgetNotice, paidVoice } from './spending.js';
import { withLock } from './locks.js';
import { reconcile, reconciler, retryAfter, SYNC_ITEM, SYNC_STATE_KEY, SYNC_RETRY_ALARM } from './pref-sync.js';

let creatingOffscreen = null;
const kindleRequests = new Map();

// Keys in chrome.storage.session are for Narro's pages and this worker only (Chrome's default); make
// sure nothing has opened them to content scripts. Then move any keys an older Narro left in the
// settings, now rather than at the first save.
chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {});
secrets.migrate().catch((error) => console.error('Narro: moving API keys out of the settings failed.', error));

// The idle lock (Passphrase mode): the alarm wakes this worker when the keys are due to lock. Reads
// find them locked from the deadline on anyway; this removes the unlocked key, which every page sees.
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === KEY_LOCK_ALARM) secrets.expire().catch(() => {});
});
secrets.expire().catch(() => {}); // after a restart of the worker, an alarm may be due already

// When the keys change, lock or are reset, the player stops warming clips with the key it was given,
// and a key looked up meanwhile is looked up again.
let keyChanges = 0;
secrets.onChange(() => {
  keyChanges++;
  toOffscreen({ cmd: 'drop-keys' }, { create: false }).catch(() => {});
  // Voices someone made belong to the account whose key listed them (gemini-voices.js); a list is
  // also checked against the key it's shown with, but there's no reason to keep it past a change.
  chrome.storage.session.remove(GEMINI_PERSONAL_KEY).catch(() => {});
});

// The settings with the engine's key, for the player, as they are now: if the keys change while it's
// looked up, it's looked up again. While locked, says so in the words the player shows.
async function speechSettings(settings) {
  for (let tries = 0; ; tries++) {
    const changes = keyChanges;
    let speech;
    try {
      speech = await withEngineKey(settings);
    } catch (error) {
      if (error instanceof SecretsLockedError) throw new SecretsLockedError(KEYS_LOCKED_MESSAGE);
      throw error;
    }
    if (changes === keyChanges || tries >= 2) return speech;
  }
}

// The newest speak or stop: a speak whose key lookup is overtaken doesn't start after all.
let speechTurn = 0;

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({ url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK', 'WORKERS'], justification: 'Play synthesized speech; run local Kokoro and Kindle OCR workers; process Kindle page images' })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

async function toOffscreen(msg, { create = true } = {}) {
  if (create) await ensureOffscreen();
  else if (!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length) return null;
  return chrome.runtime.sendMessage({ target: 'offscreen', ...msg });
}

function toTab(tabId, msg) {
  return chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

async function claimTab(tabId) {
  const { readerTab } = await chrome.storage.session.get('readerTab');
  await chrome.storage.session.set({ readerTab: tabId });
  if (readerTab != null && readerTab !== tabId) {
    await endReading(); // that tab's backup voice, if any, isn't this one's
    toTab(readerTab, { type: 'tts-event', event: 'preempted' });
  }
}

async function stopSpeech() {
  chrome.tts.stop();
  await toOffscreen({ cmd: 'stop' }, { create: false });
  await endReading();
}

// --- Backup voices (see fallback.js) ------------------------------------------------------------
// In chrome.storage.session, so a restarted service worker carries on:
// - SPEAKING_KEY: the sentence being read ({ tabId, seq }), so a failure that arrives after a stop
//   or for an older sentence never starts a backup;
// - FALLBACK_KEY: the backup reading this tab's reading, from the first failure until the reading
//   stops: { tabId, primary, target, index, tried, skipped, primaryError, approved, pending?,
//   sticky?, shown }. `pending`: a question about a backup that may cost money, still open;
//   `sticky`: kept past the end of the reading, until the reader goes back to the main voice.

const SPEAKING_KEY = 'readingSpeech';
const FALLBACK_KEY = 'readingFallback';

// The reading ends (a stop, or another tab reads): its backup goes, and any question still open
// with it, unless the reader chose to stay with that backup (then only the question goes).
async function endReading() {
  const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
  await chrome.storage.session.remove(SPEAKING_KEY);
  if (saved?.sticky && saved.target) {
    const { pending: _, ...kept } = saved;
    await chrome.storage.session.set({ [FALLBACK_KEY]: kept });
  } else {
    await chrome.storage.session.remove(FALLBACK_KEY);
  }
}

/**
 * The voice to read `tabId`'s sentences with: its backup while one reads (fallback.js activeBackup:
 * still listed, the same main voice, and agreed to if it may cost money), else the main one. Every
 * request for the reading's audio (speaking, prefetching, looking in the cache) goes through here,
 * so a backup still waiting for the reader's answer gets nothing.
 */
async function readingVoice(tabId, settings) {
  const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
  const target = activeBackup(saved, settings, tabId);
  return (target && targetSettings(settings, target)) || settings;
}

/** What the player shows of the backup reading `tabId`'s sentences ('speak' reply), or null. */
async function backupShown(tabId, settings, voice) {
  if (voice === settings) return null;
  const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
  return { voice: chunkingVoice(voice), ...(saved?.shown || {}), sticky: !!saved?.sticky };
}

// Parts of the settings page the player may open it at.
const OPTION_SECTIONS = ['fallbacks', 'usage'];

// Who receives the text, and about what it costs, before a backup that may cost money reads.
const consent = (voice) => consentFacts(voice, { costs: MODELS.cost });

// A backup that costs money (spending.js paidVoice) is skipped while the monthly limit holds paid
// voices back, whatever the main voice's failure: never asked about, as it would be refused. The
// offscreen document checks the limit again before any request.
async function usable(voice) {
  if (paidVoice(voice) && budgetOn(voice)) {
    const status = await Promise.resolve().then(async () => budgetStatus(await loadUsage(chrome.storage.local), voice)).catch(() => undefined);
    if (status === undefined || admit(status, { engine: voice.engine, paid: true }).allow === false) return { ok: false, code: 'budget' };
  }
  return canReadWith(voice, {
    hasAccess: (origins) => chrome.permissions.contains({ origins }),
    keyState: () => secrets.state(),
  });
}

/**
 * A sentence failed with `event` ({ seq, message, detail, reason }). If a backup can take over, the
 * tab is told to read the sentence again ('fallback') and its next sentences go to the backup;
 * otherwise the error goes to the tab (unless `sendError` is false), with the backups tried or
 * skipped (fallback.js planFallback). Resolves whether a backup took over.
 */
async function speechFailed(tabId, event, { sendError = true } = {}) {
  const session = await chrome.storage.session.get([SPEAKING_KEY, FALLBACK_KEY, 'readerTab']);
  const plan = await planFallback({
    tabId,
    event,
    settings: event.reason ? await getSettings() : null,
    readerTab: session.readerTab,
    speaking: session[SPEAKING_KEY],
    saved: session[FALLBACK_KEY],
    canUse: usable,
    consent,
    stillSpeaking: async () => {
      const now = (await chrome.storage.session.get(SPEAKING_KEY))[SPEAKING_KEY];
      return now?.tabId === tabId && now.seq === event.seq;
    },
  });
  if (plan.state === null) await chrome.storage.session.remove(FALLBACK_KEY);
  else if (plan.state) await chrome.storage.session.set({ [FALLBACK_KEY]: plan.state });
  // A question for the reader counts as handled, like a backup taking over: the reading waits for it.
  const tookOver = plan.send?.event === 'fallback' || plan.send?.event === 'fallback-ask';
  if (plan.send && (tookOver || sendError)) await toTab(tabId, { type: 'tts-event', ...plan.send });
  return tookOver;
}

/** The reader's answer to a backup question (msg: { ask, choice }); see fallback.js decideFallback. */
async function fallbackDecided(tabId, msg) {
  const session = await chrome.storage.session.get([FALLBACK_KEY, 'readerTab']);
  const plan = await decideFallback({
    tabId,
    id: msg.ask,
    choice: msg.choice,
    settings: await getSettings(),
    readerTab: session.readerTab,
    saved: session[FALLBACK_KEY],
    canUse: usable,
    consent,
  });
  // Only while that question is still the one saved: a stop or a new failure meanwhile wins.
  const now = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
  if (now?.pending?.id !== msg.ask) return { event: 'fallback-void' };
  if (plan.state === null) await chrome.storage.session.remove(FALLBACK_KEY);
  else if (plan.state) await chrome.storage.session.set({ [FALLBACK_KEY]: plan.state });
  return plan.send;
}

// --- Reading state: toolbar badge and the popup's remote controls -------------------------------

async function setReaderState(state) {
  if (state) await chrome.storage.session.set({ [READER_STATE_KEY]: state });
  else await chrome.storage.session.remove(READER_STATE_KEY);
  const badge = badgeFor(state);
  if (badge.color) await chrome.action.setBadgeBackgroundColor({ color: badge.color });
  if (badge.textColor) await chrome.action.setBadgeTextColor?.({ color: badge.textColor });
  await chrome.action.setBadgeText({ text: badge.text });
}

// Each change reads the state and writes it back, and a reading tab reports every sentence: one at
// a time, so a late position report can't bring back a reading that has just stopped.
let stateChanges = Promise.resolve();
function changeReaderState(change) {
  const run = stateChanges.then(async () => {
    const current = (await chrome.storage.session.get(READER_STATE_KEY))[READER_STATE_KEY] ?? null;
    const next = change(current);
    if (next !== current) await setReaderState(next);
  });
  stateChanges = run.catch(() => {});
  return run;
}

const STATUSES = ['playing', 'loading', 'paused', 'idle'];

function reportState(tab, { status, sentenceIndex, sentenceCount, paragraphIndex, paragraphCount }) {
  if (!STATUSES.includes(status)) return Promise.reject(new Error('Unknown reading status.'));
  return changeReaderState((current) => nextReaderState(current, {
    tabId: tab.id, status, title: tab.title, sentenceIndex, sentenceCount, paragraphIndex, paragraphCount,
  }));
}

function clearReaderState(tabId) {
  return changeReaderState((current) => (current?.tabId === tabId ? null : current));
}

// From Narro's popup or settings page, or the offscreen player's media keys: a control for
// whichever tab is reading. Only known actions are passed on; a jump to a paragraph only to one the
// reading tab reported having (the tab checks it again against what it's reading now).
async function remoteControl(msg) {
  if (!REMOTE_ACTIONS.includes(msg.action)) return { error: 'Unknown control.' };
  const { [READER_STATE_KEY]: state } = await chrome.storage.session.get(READER_STATE_KEY);
  if (!state) return { error: 'Nothing is being read.' };
  const control = { type: 'control', action: msg.action };
  if (msg.action === 'seek-paragraph') {
    const paragraphIndex = seekTarget(state, msg.paragraphIndex);
    if (paragraphIndex === null) return { error: 'There is no such paragraph.' };
    control.paragraphIndex = paragraphIndex;
  }
  const reply = await chrome.tabs.sendMessage(state.tabId, control).catch(() => {
    clearReaderState(state.tabId);
    return null;
  });
  return reply?.error ? { error: String(reply.error) } : { ok: true };
}

chrome.tabs.onRemoved.addListener((tabId) => clearReaderState(tabId));

// The reading page holds a port open while reading. Chrome closes it when the page is refreshed,
// navigated away or closed, so the audio stops with it instead of playing on in the background.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'reader' || !port.sender?.tab) return;
  const tabId = port.sender.tab.id;
  port.onDisconnect.addListener(async () => {
    const { readerTab } = await chrome.storage.session.get('readerTab');
    await clearReaderState(tabId);
    if (readerTab !== tabId) return; // another tab is reading now
    await chrome.storage.session.remove('readerTab');
    await stopSpeech();
  });
});

// --- Usage (see usage.js) -----------------------------------------------------------------------

// Only the offscreen document reports clips: it has no storage of its own.
const fromOffscreen = (sender) => !sender.tab && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('offscreen.html');

// The prices in models.json "cost", read once per run of the worker. If they can't be read, clips
// are counted as unpriced rather than lost, and the next clip tries again.
let pricesLoading = null;
function prices() {
  pricesLoading ??= fetch(chrome.runtime.getURL('models.json'))
    .then((response) => response.json())
    .then((models) => models?.cost ?? {})
    .catch(() => {
      pricesLoading = null;
      return {};
    });
  return pricesLoading;
}

function countUsage(record) {
  return recordUsage(chrome.storage.local, record, { extra: prices().then(pricing) });
}

// The level of spending last told to the reader this month, so each is told once (session storage:
// told again after Chrome restarts).
const BUDGET_TOLD_KEY = 'budgetTold';

/**
 * Whether the offscreen document may synthesize a clip with `engine`, under the monthly limit
 * (see spending.js). Under the usage lock, so records that arrived first are counted first.
 */
function checkBudget(engine, paid, { quiet = false } = {}) {
  return withLock(USAGE_LOCK, async () => {
    const status = budgetStatus(await loadUsage(chrome.storage.local), await getSettings());
    // `paid`: the offscreen document asks only for a paid voice (spending.js paidVoice), which may be
    // a saved server marked paid; otherwise a cloud voice counts as paid.
    const answer = admit(status, paid === true ? { engine, paid } : engine);
    // `quiet` (a preview): the decision only, and the notice stays untold for the next reading.
    if (!status || status.level === 'under' || quiet) return answer;
    // The notice can be shown again if session storage is unavailable. Its delivery
    // must never override a decision already made from the ledger.
    try {
      const { [BUDGET_TOLD_KEY]: told } = await chrome.storage.session.get(BUDGET_TOLD_KEY);
      const notice = budgetNotice(status, told);
      if (notice) {
        answer.notice = notice.text;
        await chrome.storage.session.set({ [BUDGET_TOLD_KEY]: notice.told });
      }
    } catch {
      // The next check will try to deliver the notice again.
    }
    return answer;
  });
}

// --- System voices (chrome.tts) -----------------------------------------------------------------

function systemSpeak(tabId, seq, text, settings) {
  const startedAt = Date.now();
  // Time heard: the time spent speaking, between start or resume and pause or the end, at the speed
  // read, so it's in the same terms as a clip's own seconds.
  let speakingSince = null;
  let spokenMs = 0;
  let told = false;
  const stopClock = () => {
    if (speakingSince !== null) spokenMs += Date.now() - speakingSince;
    speakingSince = null;
  };
  const tellHeard = () => {
    stopClock();
    if (told || spokenMs < 100) return;
    told = true;
    countUsage({ id: newRecordId(), kind: 'heard', engine: 'system', startedAt: Date.now(), heardMs: spokenMs * (settings.rate || 1) }).catch(() => {});
  };
  chrome.tts.speak(text, {
    voiceName: settings.system.voiceName || undefined,
    rate: settings.rate,
    enqueue: false,
    onEvent: (e) => {
      if (e.type === 'pause') stopClock();
      else if (e.type === 'resume') speakingSince = Date.now();
      else if (['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) tellHeard();
      if (e.type === 'start') {
        // System voices are free and report no length; a sentence is counted made when it starts.
        speakingSince = Date.now();
        countUsage({ id: newRecordId(), engine: 'system', startedAt, ok: true, chars: [...text].length, ms: 0, attempts: 1 }).catch(() => {});
        toTab(tabId, { type: 'tts-event', seq, event: 'started' });
      } else if (e.type === 'end') toTab(tabId, { type: 'tts-event', seq, event: 'ended' });
      else if (e.type === 'error') speechFailed(tabId, { seq, event: 'error', message: e.errorMessage, code: 'local-voice', reason: 'unavailable' });
    },
  });
}

// --- Message handling ---------------------------------------------------------------------------

async function handleFromTab(msg, tabId, title) {
  if (['pause', 'resume', 'rate', 'stop'].includes(msg.type)) {
    const { readerTab } = await chrome.storage.session.get('readerTab');
    if (readerTab != null && readerTab !== tabId) return { ok: true, resumed: false };
  }
  const settings = await getSettings();
  switch (msg.type) {
    case 'speak': {
      await claimTab(tabId);
      await chrome.storage.session.set({ [SPEAKING_KEY]: { tabId, seq: msg.seq } });
      const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
      if (saved) {
        // A new sentence: a question still open is void. `main`: the reader goes back to the main
        // voice here (the next paragraph or page, or chosen), keeping what was agreed to.
        const { pending: _, ...rest } = saved;
        const next = msg.main === true ? backToMain(saved) : saved.pending ? rest : saved;
        if (next === null) await chrome.storage.session.remove(FALLBACK_KEY);
        else if (next !== saved) await chrome.storage.session.set({ [FALLBACK_KEY]: next });
      }
      const voice = await readingVoice(tabId, settings); // a backup, once one has taken over
      const backup = await backupShown(tabId, settings, voice);
      if (voice.engine === 'system') {
        await toOffscreen({ cmd: 'stop' }, { create: false });
        systemSpeak(tabId, msg.seq, msg.text, voice);
        return { ok: true, backup };
      } else {
        chrome.tts.stop();
        const turn = ++speechTurn;
        // Only the key of the voice in use goes to the player. While keys are locked, a backup that
        // needs none of them reads on; with none, the page offers to unlock, as before.
        let speech;
        try {
          speech = await speechSettings(voice);
        } catch (error) {
          const event = { seq: msg.seq, event: 'error', message: error.message, code: 'locked', reason: 'locked' };
          if (error instanceof SecretsLockedError && await speechFailed(tabId, event, { sendError: false })) return { ok: true };
          throw error;
        }
        if (turn !== speechTurn) return { ok: true }; // stopped, or another sentence asked for, meanwhile
        await toOffscreen({ cmd: 'speak', tabId, seq: msg.seq, text: msg.text, prefetch: msg.prefetch, startAt: msg.startAt, title, settings: speech });
      }
      return { ok: true, backup }; // the voice reading, so the player can say so
    }
    case 'fallback-decision':
      return fallbackDecided(tabId, msg);
    case 'fallback-stay': {
      // "Stay with …": the backup reading now reads on past this reading, until the reader goes back.
      const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
      if (saved?.tabId === tabId && activeBackup(saved, settings, tabId)) {
        await chrome.storage.session.set({ [FALLBACK_KEY]: { ...saved, sticky: true } });
      }
      return { ok: true };
    }
    case 'fallback-back': {
      // "Back to …": the main voice reads from the next sentence, in this tab or (a backup kept
      // past its reading) any.
      const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
      if (saved && (saved.tabId === tabId || saved.sticky)) {
        const next = backToMain({ ...saved, tabId });
        if (next) await chrome.storage.session.set({ [FALLBACK_KEY]: next });
        else await chrome.storage.session.remove(FALLBACK_KEY);
      }
      return { ok: true };
    }
    case 'cached': {
      const voice = await readingVoice(tabId, settings);
      if (voice.engine === 'system' || !Array.isArray(msg.texts)) return { index: -1 };
      return (await toOffscreen({ cmd: 'cached', texts: msg.texts, settings: voice }, { create: false })) ?? { index: -1 };
    }
    case 'prefetch':
      if (Array.isArray(msg.texts)) {
        const voice = await readingVoice(tabId, settings);
        if (voice.engine === 'system') return { ok: true };
        const changes = keyChanges;
        const speech = await withEngineKey(voice).catch((error) => {
          if (error instanceof SecretsLockedError) return null; // nothing to warm while locked
          throw error;
        });
        if (speech && changes === keyChanges) await toOffscreen({ cmd: 'prefetch', texts: msg.texts.slice(0, 3), settings: speech });
      }
      return { ok: true };
    case 'pause':
      chrome.tts.pause();
      await toOffscreen({ cmd: 'pause' }, { create: false });
      return { ok: true };
    case 'resume':
      if ((await readingVoice(tabId, settings)).engine === 'system') {
        chrome.tts.resume();
        return { resumed: await chrome.tts.isSpeaking() };
      }
      return (await toOffscreen({ cmd: 'resume', seq: msg.seq }, { create: false })) ?? { resumed: false };
    case 'rate':
      await toOffscreen({ cmd: 'rate', rate: msg.rate }, { create: false });
      return { ok: true };
    case 'save-rate': {
      // The player's speed buttons: the content script can't save settings itself.
      const rate = Number(msg.rate);
      if (!Number.isFinite(rate)) return { error: 'Invalid speed.' };
      await updateSettings((s) => { s.rate = Math.round(Math.min(3, Math.max(0.5, rate)) * 10) / 10; });
      return { ok: true };
    }
    case 'stop':
      speechTurn++;
      await stopSpeech();
      return { ok: true };
    case 'open-options':
      // `section`: a part of the settings to open at (the player's "Fallback settings").
      if (OPTION_SECTIONS.includes(msg.section)) await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${msg.section}`) });
      else chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'open-voice-picker':
      // The player's voice line. Nothing is taken from the message: the settings page shows the
      // picker on the saved main voice, with lists only the extension's own pages load.
      await requestVoicePicker(chrome.storage.session).catch(() => {});
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'use-free-voice': {
      // The player's "Switch to … (free)" after a voice failed. The page doesn't choose the voice:
      // it's the one diagnostics.js offers for the engine in use, which runs on this computer.
      const engine = freeVoiceFor(settings.engine);
      if (!engine) return { error: 'There is no free voice to switch to.' };
      await engineAccess.choose(engine, settings);
      return { ok: true, engine };
    }
  }
  return null;
}

// Where the on-page player sits on each site. Every page's moves are saved here, one change at a
// time, so none is lost to a reload straight after it or to another site saving at the same moment.
const placements = createPlacementStore(chrome.storage.local);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen' || msg.target === 'pages') return; // not for us
  if (msg.target === 'background' && msg.type === 'usage-record') {
    if (!fromOffscreen(sender)) return;
    // Answered only once saved, so the offscreen document sends again if this worker stops first.
    countUsage(msg.record).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'budget-check') {
    if (!fromOffscreen(sender)) return;
    checkBudget(msg.engine, msg.paid, { quiet: msg.quiet === true }).then(sendResponse, () => sendResponse({ unavailable: true }));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'tts-event') {
    const { tabId, target, type, ...rest } = msg;
    // A failure a backup voice could get past (rest.reason) is decided here first.
    if (rest.event === 'error' && rest.reason) speechFailed(tabId, rest).catch(() => toTab(tabId, { type: 'tts-event', ...rest }));
    else toTab(tabId, { type: 'tts-event', ...rest });
    return;
  }
  if (msg.type === 'reader-state' && sender.tab) {
    reportState(sender.tab, msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  // From Narro's popup or settings page (which can also be open in a tab), or the offscreen player.
  if (msg.type === 'remote-control' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    remoteControl(msg).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  // Gemini's voice library, for Narro's own pages: from the copy kept for a day, or loaded with
  // the saved key. Never asks for access: without it the page is told so (code 'no-access'); while
  // keys are locked, code 'locked'. A kept copy is answered either way. `personal`: the voices the
  // key's account made, too, as { personal: { voices } | { error, code } }: only with that key.
  if (msg.type === 'gemini-voices' && isNarroPage(sender)) {
    loadGeminiLibrary({ refresh: msg.refresh === true, personal: msg.personal === true }).then(sendResponse, (e) => sendResponse({ error: e.message, code: e.code }));
    return true;
  }
  // A voice preview, from Narro's pages. msg: { target?: { engine, options }, trigger: 'auto' |
  // 'explicit', sampleUrl? }. Whether an automatic one may cost money comes from the saved settings.
  if (msg.type === 'preview' && isNarroPage(sender)) {
    playPreview(msg).then(sendResponse, (e) => sendResponse({ error: e.message, code: e.code }));
    return true;
  }
  if (msg.type === 'preview-stop' && isNarroPage(sender)) {
    stopPreview().then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.type === 'start-reading') {
    startReading(msg.tabId, msg.mode).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.type === 'kindle-extract') {
    if (!sender.tab || sender.frameId !== 0 || !isKindleUrl(sender.url) || typeof msg.requestId !== 'string' || msg.requestId.length > 80) {
      sendResponse({ error: 'Invalid Kindle extraction request.' });
      return;
    }
    const key = `${sender.tab.id}:${msg.requestId}`;
    const request = { cancelled: false };
    kindleRequests.set(key, request);
    captureKindle(msg, sender).then(async (capture) => {
      await toTab(sender.tab.id, { type: 'kindle-captured', requestId: msg.requestId });
      if (request.cancelled) throw new Error('Kindle extraction cancelled.');
      await ensureOffscreen();
      if (request.cancelled) throw new Error('Kindle extraction cancelled.');
      return chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'kindle-extract', tabId: sender.tab.id, requestId: msg.requestId, ...capture });
    }).then(sendResponse, (error) => sendResponse({ error: error.message })).finally(() => kindleRequests.delete(key));
    return true;
  }
  if (msg.type === 'kindle-cancel') {
    if (!sender.tab || sender.frameId !== 0 || !isKindleUrl(sender.url) || typeof msg.requestId !== 'string' || msg.requestId.length > 80) return;
    const request = kindleRequests.get(`${sender.tab.id}:${msg.requestId}`);
    if (request) request.cancelled = true;
    toOffscreen({ cmd: 'kindle-cancel', tabId: sender.tab.id, requestId: msg.requestId }, { create: false })
      .then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true;
  }
  // The player's position for the page's site: the site is the sending page's host name, never one
  // the page names, and nothing else of its address is kept.
  if (msg.type === 'player-placement' || msg.type === 'save-player-placement') {
    if (!sender.tab || sender.frameId !== 0) return;
    const site = siteKey(sender.url);
    const work = msg.type === 'player-placement'
      ? placements.load(site)
      : placements.save(site, msg.placement).then(() => ({ ok: true }));
    work.then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (sender.tab) {
    // With the message, only Narro's own code for the error (see diagnostics.js), such as 'locked'.
    handleFromTab(msg, sender.tab.id, sender.tab.title).then(sendResponse, (e) => sendResponse({ error: e.message, code: errorCode(e) }));
    return true;
  }
});

// Narro's popup or settings page (which can be open in a tab), never a web page's content script.
const isNarroPage = (sender) => !!sender.url?.startsWith(chrome.runtime.getURL(''));

async function loadGeminiLibrary({ refresh, personal }) {
  const settings = await getSettings();
  // Only when Google must be asked: access already granted, then the Gemini key and no other. While
  // keys are locked, secrets.get throws SecretsLockedError (code 'locked').
  const geminiKey = async () => {
    const origins = originsFor(settings, 'gemini');
    if (!(await chrome.permissions.contains({ origins }).catch(() => false))) {
      throw Object.assign(new Error('Narro has no access to Google Gemini yet.'), { code: 'no-access' });
    }
    return secrets.get('gemini');
  };
  const library = await geminiLibrary(geminiKey, { storage: chrome.storage.local, refresh });
  if (!personal) return library;
  const own = await geminiPersonalVoices(geminiKey, { storage: chrome.storage.session, refresh })
    .then(({ voices, stale, error, code }) => ({ voices, stale, error, code }), (error) => ({ voices: [], error: error.message, code: error.code }));
  return { ...library, personal: own };
}

// --- Voice previews (see previews.js) -------------------------------------------------------------

let systemPreview = false; // a preview is speaking through chrome.tts

async function playPreview(msg) {
  const settings = await getSettings();
  const voice = msg.target ? targetSettings(settings, msg.target) : settings;
  if (!voice) return { error: 'That voice is no longer available.', code: 'unknown-voice' };
  const sampleUrl = voice.engine === 'elevenlabs' ? safeSampleUrl(msg.sampleUrl) : null;
  const tier = previewTier(voice, { sampleUrl });
  const decision = previewDecision(tier, msg.trigger === 'auto' ? 'auto' : 'explicit', previewPrefs(settings));
  if (!decision.allowed) return { allowed: false, code: decision.code, tier };
  // Never over a reading that's playing or about to, whichever voice reads it: the player only
  // knows its own audio, not the computer's voice.
  const state = (await chrome.storage.session.get(READER_STATE_KEY))[READER_STATE_KEY];
  if (state && state.status !== 'paused') return { allowed: true, tier, code: 'reading', error: 'Reading is playing.' };
  await stopPreview();
  if (voice.engine === 'system') {
    // Not while the computer's voice holds a paused reading either: chrome.tts.speak would end it.
    if (state && settings.engine === 'system') return { allowed: true, tier, code: 'reading', error: 'Reading is playing.' };
    systemPreview = true;
    chrome.tts.speak(PREVIEW_TEXT, {
      voiceName: voice.system?.voiceName || undefined,
      rate: voice.rate,
      enqueue: false,
      onEvent: (e) => {
        if (!['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) return;
        systemPreview = false;
        chrome.runtime.sendMessage({ target: 'pages', type: 'preview-ended' }).catch(() => {});
      },
    });
    return { allowed: true, ok: true, tier };
  }
  // A Gemini voice that isn't Google's own may be one an account made: its preview is made with the
  // key in use each time, and never kept on disk, so another account can't hear it.
  const ownVoice = voice.engine === 'gemini'
    && !isCatalogVoice(voice.gemini?.voice, (await chrome.storage.local.get(GEMINI_LIBRARY_KEY))[GEMINI_LIBRARY_KEY]?.voices);
  const persist = tier !== 'free' && !ownVoice;
  // A sample recording, or a preview made before, plays with no key: first ask for that.
  const kept = ownVoice ? { code: 'not-kept' } : await toOffscreen({ cmd: 'preview', settings: voice, sampleUrl, persist, keptOnly: true });
  if (kept?.code !== 'not-kept') return { allowed: true, tier, ...kept };
  // To make one, the voice's key must be saved and readable, and its access already granted: a
  // preview never asks Chrome for access. Then only this voice's key goes to the player.
  const access = await canReadWith(voice, {
    hasAccess: (origins) => chrome.permissions.contains({ origins }),
    keyState: () => secrets.state(),
  });
  if (!access.ok) return { allowed: true, tier, code: access.code, error: PREVIEW_ACCESS_ERRORS[access.code] || 'This voice can\'t be used now.' };
  const speech = await withEngineKey(voice);
  const result = await toOffscreen({ cmd: 'preview', settings: speech, persist });
  return { allowed: true, tier, ...result };
}

const PREVIEW_ACCESS_ERRORS = {
  'no-key': 'No API key for this voice.',
  locked: "Your API keys are locked. Unlock them in Narro's settings.",
  unreadable: "Narro can't read your API keys.",
  'no-access': 'Narro has no access to this voice yet.',
};

async function stopPreview() {
  if (systemPreview) {
    systemPreview = false;
    chrome.tts.stop();
  }
  await toOffscreen({ cmd: 'preview-stop' }, { create: false });
}

// --- Entry points: popup, keyboard shortcuts, context menu --------------------------------------

async function ensureContent(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'ping' });
    if (res?.pong) return;
  } catch {}
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
}

async function startReading(tabId, mode = 'toggle') {
  await ensureContent(tabId);
  return chrome.tabs.sendMessage(tabId, { type: 'control', action: mode });
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  // Global shortcuts have no default keys; people can set them at chrome://extensions/shortcuts.
  const action = { 'play-pause': 'toggle', 'pick-start': 'pick' }[command];
  if (action && tab?.id != null) startReading(tab.id, action).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'read-selection', title: 'Read selection aloud', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'read-from-here', title: 'Read aloud from here', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'pick-start', title: 'Choose where to start reading…', contexts: ['page'] });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null) return;
  const mode = { 'read-selection': 'selection', 'read-from-here': 'from-selection', 'pick-start': 'pick' }[info.menuItemId];
  if (mode) startReading(tab.id, mode).catch(() => {});
});

// Choosing a cloud engine or a local server asks for access to it, and Chrome closes the popup
// while it asks. Once access is granted, switch to the engine chosen, if it's still the latest
// choice and still fits the settings (see engine-choice.js). Also on every start of this worker: a
// grant may have come while it was stopped part-way.
const engineAccess = createEngineAccess({
  permissions: chrome.permissions,
  session: chrome.storage.session,
  getSettings,
  updateSettings,
});
const settleEngineChoice = () => engineAccess.settle().catch((error) => console.error('Narro: the engine chosen could not be applied.', error));
chrome.permissions.onAdded.addListener(settleEngineChoice);
settleEngineChoice();

// --- Preference sync (pref-sync.js) ---
// Off unless turned on in the settings. A reconcile runs a second after the settings or the synced
// copy change, and once each time the worker starts (so nothing is missed while it slept). With sync
// off, it reads only its own state in chrome.storage.local and never touches chrome.storage.sync.
// One that fails (Chrome sync unavailable, a write refused, the settings not saved) is tried again
// by an alarm, later after each failure in a row (retryAfter), so a change made here never waits for
// the next one to reach the synced copy; the alarm follows the sync state each reconcile saves.
const syncSoon = reconciler(() => reconcile({
  local: chrome.storage.local,
  sync: chrome.storage.sync,
  hasAccess: (origins) => chrome.permissions.contains({ origins }),
}).catch((error) => {
  // Failed before it could say so in its state: tried again in a minute.
  chrome.alarms?.create(SYNC_RETRY_ALARM, { delayInMinutes: 1 });
  throw error;
}));
function followSyncState(state) {
  const minutes = retryAfter(state);
  if (minutes) chrome.alarms?.create(SYNC_RETRY_ALARM, { delayInMinutes: minutes });
  else Promise.resolve(chrome.alarms?.clear(SYNC_RETRY_ALARM)).catch(() => {});
}
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'local' && 'settings' in changes) || (area === 'sync' && SYNC_ITEM in changes)) syncSoon();
  if (area === 'local' && SYNC_STATE_KEY in changes) followSyncState(changes[SYNC_STATE_KEY].newValue);
});
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_RETRY_ALARM) syncSoon();
});
syncSoon();
