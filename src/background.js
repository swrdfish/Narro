// Service worker: routes messages between the page (content script), the offscreen audio
// player, and chrome.tts. Kept stateless apart from chrome.storage.session so it survives restarts.
import { getSettings, updateSettings } from './settings.js';
import { createEngineAccess } from './engine-choice.js';
import { secrets, withEngineKey, SecretsLockedError, KEY_LOCK_ALARM } from './secrets.js';
import { KEYS_LOCKED_MESSAGE } from './key-modes.js';
import { READER_STATE_KEY, REMOTE_ACTIONS, nextReaderState, badgeFor, seekTarget } from './reader-state.js';
import { errorCode, freeVoiceFor } from './diagnostics.js';
import { createPlacementStore, siteKey } from './player-placement.js';
import { captureKindle } from './kindle-capture.js';
import { isKindleUrl } from './kindle-data.js';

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
  if (readerTab != null && readerTab !== tabId) toTab(readerTab, { type: 'tts-event', event: 'preempted' });
}

async function stopSpeech() {
  chrome.tts.stop();
  await toOffscreen({ cmd: 'stop' }, { create: false });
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

// --- System voices (chrome.tts) -----------------------------------------------------------------

function systemSpeak(tabId, seq, text, settings) {
  chrome.tts.speak(text, {
    voiceName: settings.system.voiceName || undefined,
    rate: settings.rate,
    enqueue: false,
    onEvent: (e) => {
      if (e.type === 'start') toTab(tabId, { type: 'tts-event', seq, event: 'started' });
      else if (e.type === 'end') toTab(tabId, { type: 'tts-event', seq, event: 'ended' });
      else if (e.type === 'error') toTab(tabId, { type: 'tts-event', seq, event: 'error', message: e.errorMessage, code: 'local-voice' });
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
  const system = settings.engine === 'system';
  switch (msg.type) {
    case 'speak':
      await claimTab(tabId);
      if (system) {
        await toOffscreen({ cmd: 'stop' }, { create: false });
        systemSpeak(tabId, msg.seq, msg.text, settings);
      } else {
        chrome.tts.stop();
        const turn = ++speechTurn;
        // Only the key of the engine in use goes to the player; while keys are locked, the page says so.
        const speech = await speechSettings(settings);
        if (turn !== speechTurn) return { ok: true }; // stopped, or another sentence asked for, meanwhile
        await toOffscreen({ cmd: 'speak', tabId, seq: msg.seq, text: msg.text, prefetch: msg.prefetch, startAt: msg.startAt, title, settings: speech });
      }
      return { ok: true };
    case 'cached':
      if (system || !Array.isArray(msg.texts)) return { index: -1 };
      return (await toOffscreen({ cmd: 'cached', texts: msg.texts, settings }, { create: false })) ?? { index: -1 };
    case 'prefetch':
      if (!system && Array.isArray(msg.texts)) {
        const changes = keyChanges;
        const speech = await withEngineKey(settings).catch((error) => {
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
      if (system) {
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
      chrome.runtime.openOptionsPage();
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
  if (msg.target === 'offscreen') return; // not for us
  if (msg.target === 'background' && msg.type === 'tts-event') {
    const { tabId, target, type, ...rest } = msg;
    toTab(tabId, { type: 'tts-event', ...rest });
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
