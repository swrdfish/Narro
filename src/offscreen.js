// Offscreen document: synthesizes and plays audio. Driven by the background service worker.
import { synthesize, cacheKey, cancelLocalSpeech, hideKey } from './engines.js';
import { previewText, previewKey, safeSampleUrl } from './previews.js';
import { failureReason } from './fallback.js';
import { recognizeKindle, cancelKindle } from './kindle-ocr.js';
import { LEVEL_BANDS, bandLevels, quietestTime } from './levels.js';
import { errorCode, httpStatus } from './diagnostics.js';
import { synthesizeCounted, wavDurationMs, estimateMs, playedMilliseconds, newRecordId, usageModel } from './usage.js';
import { withinBudget, budgetSettings } from './spending.js';

// Clips kept so going back (or reading on after a jump) replays them instead of synthesizing
// again: a few pages' worth, and at most CACHE_BYTES of audio (in-browser voices make WAV, about
// 3 MB a minute). The least recently played go first.
const CACHE_LIMIT = 80;
const CACHE_BYTES = 64 * 1024 * 1024;
// Seconds of audio (at the current speed) left when 'nearly-ended' is sent, so the reader can
// prepare what comes next (e.g. turn a Kindle page) while the sentence finishes.
const NEARLY_ENDED_LEAD = 1.5;
const cache = new Map(); // key -> Promise<Blob>, least recently used first
const sizes = new Map(); // key -> bytes, once the clip is ready
const durations = new Map(); // key -> seconds, once the clip is decoded
const keyOf = (settings, text) => `${cacheKey(settings)}|${text}`;

const audio = new Audio();
audio.preservesPitch = true;

// Chrome gives the media keys only to audio at least 5 s long, and a one-sentence clip is often
// shorter. A silent loop that plays and pauses with the speech keeps the keys with Narro.
const keysHolder = new Audio(URL.createObjectURL(silence(10)));
keysHolder.loop = true;

function silence(seconds, sampleRate = 8000) {
  const length = seconds * sampleRate;
  const wav = new DataView(new ArrayBuffer(44 + length));
  const text = (offset, value) => [...value].forEach((c, i) => wav.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  wav.setUint32(4, 36 + length, true);
  text(8, 'WAVEfmt ');
  wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); // PCM
  wav.setUint16(22, 1, true); // mono
  wav.setUint32(24, sampleRate, true);
  wav.setUint32(28, sampleRate, true); // bytes per second
  wav.setUint16(32, 1, true); // bytes per frame
  wav.setUint16(34, 8, true); // bits per sample
  text(36, 'data');
  wav.setUint32(40, length, true);
  for (let i = 0; i < length; i++) wav.setUint8(44 + i, 128); // 8-bit silence
  return new Blob([wav], { type: 'audio/wav' });
}

// Chrome takes artwork only from http(s), data and blob URLs, not chrome-extension:// ones.
let artwork = null;
fetch('icons/icon-128.png')
  .then((response) => response.blob())
  .then((blob) => (artwork = URL.createObjectURL(blob)), () => {});

// What macOS's Now Playing (and other system media controls) show: the page being read, rather
// than this document's address and the silent loop's progress.
function showNowPlaying(title) {
  navigator.mediaSession.metadata = new MediaMetadata({
    title: title ? `Narro: ${title}` : 'Narro',
    artist: 'Narro',
    artwork: artwork ? [{ src: artwork, sizes: '128x128', type: 'image/png' }] : [],
  });
}

function showPosition() {
  if (!Number.isFinite(audio.duration)) return;
  try {
    navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: Math.min(audio.currentTime, audio.duration) });
  } catch {}
}

let current = null; // { tabId, seq, url, ahead: keys of the clips that follow }
let rate = 1;
// Stop warming queued clips when a reading stops or its credentials change.
let prefetchGeneration = 0;

function emit(tabId, seq, event, extra = {}) {
  chrome.runtime.sendMessage({ target: 'background', type: 'tts-event', tabId, seq, event, ...extra });
}

// Media keys (and Chrome's media controls) act on this document's audio. Left to Chrome they'd
// pause it behind the reader's back, so hand them to the reading tab like its own buttons.
const MEDIA_ACTIONS = { play: 'toggle', pause: 'toggle', stop: 'stop', previoustrack: 'prev', nexttrack: 'next' };
for (const [key, action] of Object.entries(MEDIA_ACTIONS)) {
  navigator.mediaSession?.setActionHandler(key, () => {
    if (current) chrome.runtime.sendMessage({ type: 'remote-control', action });
  });
}

// The voice being read with, and a way to cancel everything synthesizing for it: stopping, or
// switching to another voice (a settings change, another tab taking over), cancels its requests,
// unanswered ones and those waiting to retry included, so none is paid for or retried after.
let session = newSession(null);

function newSession(voice) {
  return { voice, controller: new AbortController(), pending: new Set() };
}

function endSession() {
  const ended = session;
  session = newSession(null);
  ended.controller.abort();
  // Their clips are going: drop them now, so a new request for the same text starts afresh
  // instead of being handed the cancelled one.
  for (const key of ended.pending) forget(key);
}

/** The session for reading with `settings`: the current one, or a new one if the voice changed. */
function sessionFor(settings) {
  const voice = cacheKey(settings);
  if (session.voice !== voice) {
    endSession();
    session.voice = voice;
  }
  return session;
}

// --- Usage: each clip synthesized, reported to the service worker (see usage.js) -------------------
// This document can't reach chrome.storage, so records go by message. One that isn't answered is sent
// again a few times; the service worker applies each record id once.

const outbox = new Map(); // record id -> record, until the service worker has it
const REPORT_RETRIES = [1000, 4000, 15_000, 60_000];

function report(record) {
  outbox.set(record.id, record);
  deliver(record.id, 0);
}

function deliver(id, tries) {
  const record = outbox.get(id);
  if (!record) return;
  const retry = () => {
    if (tries >= REPORT_RETRIES.length) outbox.delete(id);
    else setTimeout(() => deliver(id, tries + 1), REPORT_RETRIES[tries]);
  };
  chrome.runtime.sendMessage({ target: 'background', type: 'usage-record', record }).then((answer) => {
    // Kept, kept before, or refused for good: either way, done.
    if (answer?.ok || answer?.duplicate || answer?.rejected) outbox.delete(id);
    else retry();
  }, retry);
}

// Each speak gets its own blob URL, even on a cache hit. A pause reports playback so far;
// ending or replacing that same clip reports only the part heard since its last pause.
function reportHeard(token) {
  if (!token?.ready || audio.currentSrc !== token.url) return;
  const playedMs = playedMilliseconds(audio.played);
  const heardMs = playedMs - token.reportedMs;
  if (heardMs <= 0) return;
  token.reportedMs = playedMs;
  report({ id: newRecordId(), kind: 'heard', engine: token.engine, model: token.model, startedAt: Date.now(), heardMs });
}

// The clip's length: from a WAV header when it has one, else from the decoded audio, else guessed
// from its characters.
async function clipMs(blob, chars) {
  try {
    const fromHeader = wavDurationMs(await blob.arrayBuffer());
    if (fromHeader !== null) return { ms: fromHeader, estimated: false };
  } catch {}
  try {
    const levels = await clipLevels(blob);
    return { ms: Math.round((levels.data.length / levels.bands / levels.fps) * 1000), estimated: false };
  } catch {
    return { ms: estimateMs(chars), estimated: true };
  }
}

// --- The monthly spending limit (see spending.js) ------------------------------------------------
// An unanswered check times out. withinBudget applies the chosen stop or warning policy.

const BUDGET_CHECK_TIMEOUT = 3000;

// `quiet`: a preview's check, which never takes the month's notice (the player shows it, and a
// settings page has no player), so the next reading still tells it.
function askBudget({ engine }, { quiet = false } = {}) {
  return Promise.race([
    chrome.runtime.sendMessage({ target: 'background', type: 'budget-check', engine, quiet }),
    new Promise((resolve) => setTimeout(() => resolve(null), BUDGET_CHECK_TIMEOUT)),
  ]);
}

// Shown on the player of the reading in progress, like the other status lines.
function tellBudget(text) {
  if (current) emit(current.tabId, current.seq, 'status', { status: text });
}

function getAudio(settings, text, onStatus) {
  const key = keyOf(settings, text);
  let p = cache.get(key);
  if (p) {
    cache.delete(key); // move to the most recent end
  } else {
    const owner = sessionFor(settings);
    p = withinBudget(settings, () => synthesizeCounted(synthesize, settings, text, { onStatus, signal: owner.controller.signal, measure: clipMs, report }), {
      check: askBudget,
      onNotice: tellBudget,
    });
    owner.pending.add(key);
    p.finally(() => owner.pending.delete(key)).catch(() => {});
    p.then((blob) => {
      if (cache.get(key) !== p) return;
      sizes.set(key, blob.size);
      trimCache();
      reportBuffer();
      // Its length, for the buffer gauge; the levels are kept for when it plays.
      clipLevels(blob).then((levels) => {
        if (cache.get(key) !== p) return;
        durations.set(key, levels.data.length / levels.bands / levels.fps);
        reportBuffer();
      }, () => {});
    }, () => cache.get(key) === p && forget(key));
  }
  cache.set(key, p);
  trimCache();
  return p;
}

function forget(key) {
  cache.delete(key);
  sizes.delete(key);
  durations.delete(key);
}

// Tells the reader how much of what follows the playing clip is ready: clips in a row from the
// next one, and their seconds of speech.
function reportBuffer() {
  const token = current;
  if (!token?.ahead) return;
  let ready = 0;
  let seconds = 0;
  for (const key of token.ahead) {
    if (!sizes.has(key)) break;
    ready++;
    seconds += durations.get(key) || 0;
  }
  emit(token.tabId, token.seq, 'buffer', { ready, total: token.ahead.length, seconds });
}

function trimCache() {
  let bytes = 0;
  for (const size of sizes.values()) bytes += size;
  for (const key of cache.keys()) {
    if (cache.size <= CACHE_LIMIT && bytes <= CACHE_BYTES) break;
    if (cache.size === 1) break; // the clip just asked for stays, however large
    bytes -= sizes.get(key) || 0;
    forget(key);
  }
}

/** Index of the first of `texts` that is cached (or being synthesized), or -1. */
function firstCached(settings, texts) {
  return texts.findIndex((text) => cache.has(keyOf(settings, text)));
}

// The visualizer's levels for a clip: decoded and band-pass filtered offline, so the audio element
// plays as before. Kept per clip, since cached clips are played again (previous sentence, resume).
const levelCache = new WeakMap(); // Blob -> Promise<levels>
function clipLevels(blob) {
  let p = levelCache.get(blob);
  if (!p) {
    p = (async () => {
      const decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
      const context = new OfflineAudioContext(LEVEL_BANDS.length, decoded.length, decoded.sampleRate);
      const source = context.createBufferSource();
      source.buffer = decoded;
      const merger = context.createChannelMerger(LEVEL_BANDS.length);
      LEVEL_BANDS.forEach((frequency, band) => {
        const filter = context.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = Math.min(frequency, decoded.sampleRate / 2 - 100);
        filter.Q.value = 1.2;
        source.connect(filter).connect(merger, 0, band);
      });
      merger.connect(context.destination);
      source.start();
      const rendered = await context.startRendering();
      return bandLevels(LEVEL_BANDS.map((_, band) => rendered.getChannelData(band)), rendered.sampleRate);
    })();
    p.catch(() => levelCache.delete(blob));
    levelCache.set(blob, p);
  }
  return p;
}

function stopAudio() {
  audio.onended = null;
  audio.onerror = null;
  audio.ontimeupdate = null;
  audio.pause();
  keysHolder.pause();
  reportHeard(current);
  if (current?.url) URL.revokeObjectURL(current.url);
  current = null;
}

// A pause or a different clip can arrive while either native play() promise is pending.
// Only the latest start of the current clip can publish playback state.
async function startPlayback(clip) {
  const attempt = Symbol();
  clip.startAttempt = attempt;
  const active = () => current === clip && clip.startAttempt === attempt;
  try {
    // Start the silent loop first so Chrome holds the media keys for short clips.
    await keysHolder.play().catch(() => {});
    if (!active()) return;
    await audio.play();
    if (!active()) return;
    showNowPlaying(clip.title);
    showPosition();
    emit(clip.tabId, clip.seq, 'started');
  } catch {
    if (active()) playbackFailed(clip);
  }
}

function playbackFailed(clip) {
  if (current !== clip || clip.failed) return;
  clip.failed = true;
  emit(clip.tabId, clip.seq, 'error', { message: 'Audio playback failed.', code: 'playback' });
}

// `startAt` (0–1): start partway into the clip, at the pause nearest that point, when a jump lands
// on a sentence inside a cached clip.
async function speak({ tabId, seq, text, prefetch = [], settings, startAt = 0, title }) {
  stopAudio();
  stopPreview(); // reading starts: a preview playing gives way
  sessionFor(settings); // another voice than before: what was synthesizing for the old one stops
  current = {
    tabId, seq, title, ready: false, ahead: prefetch.map((t) => keyOf(settings, t)),
    engine: settings.engine, model: usageModel(settings.engine, settings[settings.engine]?.model), reportedMs: 0,
  };
  const token = current;
  rate = settings.rate;
  const generation = prefetchGeneration;
  // A server may echo the key in an error; the reading page never sees it.
  const onStatus = (status) => emit(tabId, seq, 'status', { status: hideKey(status, settings) });
  reportBuffer();
  // Not ready yet (starting, or synthesis fell behind): buffer before playing, below.
  const buffering = !sizes.has(keyOf(settings, text)) && prefetch.length > 0;
  if (buffering) onStatus('Buffering…');
  try {
    const blob = await getAudio(settings, text, onStatus);
    if (current !== token) return; // superseded while synthesizing
    // Warm the cache for the next sentences, one at a time to stay under rate limits.
    (async () => {
      for (const t of prefetch) {
        if (current !== token || generation !== prefetchGeneration) return;
        await getAudio(settings, t).catch(() => {});
      }
    })();
    // Wait for the clip after this one too, so playback doesn't stop again as soon as this ends.
    if (buffering) {
      await getAudio(settings, prefetch[0]).catch(() => {});
      if (current !== token) return;
    }
    token.url = URL.createObjectURL(blob);
    audio.src = token.url;
    // Usually ready before the clip starts; if not, the bars join in when it is.
    clipLevels(blob).then((levels) => current === token && emit(tabId, seq, 'levels', { levels }), () => {});
    audio.playbackRate = rate;
    audio.onended = () => {
      if (current !== token) return;
      reportHeard(token);
      emit(tabId, seq, 'ended');
    };
    audio.onerror = () => playbackFailed(token);
    audio.ontimeupdate = () => {
      if (current !== token || !Number.isFinite(audio.duration)) return;
      // Lets the reader move the highlight through a clip that holds several sentences.
      emit(tabId, seq, 'progress', { time: audio.currentTime, duration: audio.duration });
      showPosition();
      if (token.nearlyEnded) return;
      if ((audio.duration - audio.currentTime) / audio.playbackRate <= NEARLY_ENDED_LEAD) {
        token.nearlyEnded = true;
        emit(tabId, seq, 'nearly-ended');
      }
    };
    if (startAt > 0) {
      await new Promise((resolve) => {
        audio.addEventListener('loadedmetadata', resolve, { once: true });
        audio.addEventListener('error', resolve, { once: true });
      });
      const levels = await clipLevels(blob).catch(() => null);
      if (current !== token) return;
      const time = startAt * audio.duration;
      if (Number.isFinite(time)) audio.currentTime = levels ? quietestTime(levels, time) : time;
    }
    token.ready = true;
    if (!token.paused && !token.failed) void startPlayback(token);
  } catch (e) {
    // Only Narro's own facts about the error go with its message: its code, an HTTP status, a
    // time-out (see diagnostics.js). The player shows the message; a report never includes it.
    if (current === token) emit(tabId, seq, 'error', { message: hideKey(e.message, settings), detail: hideKey(e.detail, settings), code: errorCode(e), status: httpStatus(e.status), timedOut: e.timedOut === true,
      // `reason`: set when a backup voice could read on (fallback.js); the background decides.
      reason: failureReason({ code: errorCode(e), status: httpStatus(e.status), timedOut: e.timedOut === true, cancelled: e.cancelled === true },
        { engine: settings.engine, online: navigator.onLine, whenReached: budgetSettings(settings).whenReached }) });
  }
}

// --- Voice previews (see previews.js) ---------------------------------------------------------------
// A preview plays on an element of its own, so the reading's clip and position are left alone. It
// doesn't play over a reading that's audible. Paid and unknown-cost previews are kept across
// restarts (made once, then free to hear again); free ones only while this document lives.

const previewAudio = new Audio();
const PREVIEW_CACHE = 'narro-previews-v1';
const PREVIEW_CACHE_LIMIT = 100;
const freePreviews = new Map(); // previewKey -> Blob, the most recent last
let preview = null; // { controller, url }

function stopPreview() {
  preview?.controller.abort();
  previewAudio.pause();
  previewAudio.removeAttribute('src');
  if (preview?.url) URL.revokeObjectURL(preview.url);
  preview = null;
}

async function cacheUrl(key) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  return `https://narro-preview.invalid/${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function keptPreview(key) {
  const cache = await caches.open(PREVIEW_CACHE);
  const hit = await cache.match(await cacheUrl(key));
  return hit ? hit.blob() : null;
}

async function keepPreview(key, blob) {
  const cache = await caches.open(PREVIEW_CACHE);
  await cache.put(await cacheUrl(key), new Response(blob, { headers: { 'content-type': blob.type || 'audio/wav' } }));
  const keys = await cache.keys();
  for (const old of keys.slice(0, Math.max(0, keys.length - PREVIEW_CACHE_LIMIT))) await cache.delete(old);
}

// Resolves { ok, kept? } once the preview starts, or { error, code }: 'reading', 'cancelled',
// 'playback', a synthesis error's code, or with `keptOnly` (settings without a key), 'not-kept' when
// the preview hasn't been made before.
async function playPreview({ settings, sampleUrl, persist, keptOnly = false }) {
  if (current && !audio.paused) return { error: 'Reading is playing.', code: 'reading' };
  stopPreview();
  const mine = { controller: new AbortController() };
  preview = mine;
  const sample = safeSampleUrl(sampleUrl);
  let kept = false;
  if (sample) {
    previewAudio.src = sample;
  } else {
    const text = previewText(settings); // in the voice's language, for Kitten TTS 2
    const key = previewKey(settings, text);
    let blob = freePreviews.get(key) || (persist ? await keptPreview(key).catch(() => null) : null);
    kept = !!blob;
    if (!blob && keptOnly) {
      if (preview === mine) preview = null;
      return { code: 'not-kept' };
    }
    if (!blob) {
      try {
        // A preview a voice makes is speech like any other: counted, and held to the limit.
        blob = await withinBudget(settings, () => synthesizeCounted(synthesize, settings, text, { signal: mine.controller.signal, measure: clipMs, report }), {
          check: (voice) => askBudget(voice, { quiet: true }),
        });
      } catch (error) {
        if (preview === mine) preview = null;
        return { error: error.message, code: error.cancelled ? 'cancelled' : error.code, detail: error.detail };
      }
      if (persist) await keepPreview(key, blob).catch(() => {});
      else {
        freePreviews.delete(key);
        freePreviews.set(key, blob);
        while (freePreviews.size > 20) freePreviews.delete(freePreviews.keys().next().value);
      }
    }
    if (preview !== mine) return { error: 'Preview replaced.', code: 'cancelled' };
    mine.url = URL.createObjectURL(blob);
    previewAudio.src = mine.url;
  }
  try {
    await previewAudio.play();
  } catch (error) {
    if (preview === mine) stopPreview();
    return { error: `Couldn't play the preview (${error.message}).`, code: 'playback' };
  }
  return { ok: true, kept };
}

previewAudio.onended = () => {
  if (preview?.url) URL.revokeObjectURL(preview.url);
  preview = null;
  // To Narro's pages, so a Preview button can show it has finished.
  chrome.runtime.sendMessage({ target: 'pages', type: 'preview-ended' }).catch(() => {});
};

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;
  switch (msg.cmd) {
    case 'preview':
      playPreview(msg).then(sendResponse, (error) => sendResponse({ error: error.message }));
      return true;
    case 'preview-stop':
      stopPreview();
      break;
    case 'kindle-cancel':
      cancelKindle(msg);
      break;
    case 'kindle-extract':
      recognizeKindle(msg).then(sendResponse, (error) => sendResponse({ error: error.message }));
      return true;
    case 'speak':
      speak(msg);
      break;
    case 'cached':
      sendResponse({ index: firstCached(msg.settings, msg.texts) });
      return;
    case 'prefetch': {
      // Warm the cache, one at a time, without interrupting what's playing.
      const generation = prefetchGeneration;
      (async () => {
        for (const text of msg.texts) {
          if (generation !== prefetchGeneration) return;
          await getAudio(msg.settings, text).catch(() => {});
        }
      })();
      break;
    }
    case 'drop-keys':
      prefetchGeneration++;
      // A Gemini voice someone made belongs to the account whose key made its audio
      // (gemini-voices.js): after a change of keys, no Gemini audio held here plays again.
      for (const key of [...cache.keys()]) if (key.startsWith('gemini|')) forget(key);
      for (const key of [...freePreviews.keys()]) if (key.startsWith('gemini|')) freePreviews.delete(key);
      break;
    case 'pause':
      if (current) {
        current.paused = true;
        current.startAttempt = null;
      }
      audio.pause();
      keysHolder.pause();
      reportHeard(current);
      break;
    case 'resume':
      // If the document was recreated (or the sentence is gone), the caller must re-speak.
      if (current && current.seq === msg.seq) {
        const c = current;
        if (c.paused) {
          c.paused = false;
          if (c.ready && !c.failed) void startPlayback(c);
        }
        sendResponse({ resumed: true });
      } else {
        sendResponse({ resumed: false });
      }
      return;
    case 'rate':
      rate = msg.rate;
      audio.playbackRate = rate;
      showPosition();
      break;
    case 'stop':
      prefetchGeneration++;
      stopAudio();
      // Speech still being made for the stopped reading isn't needed: once it's dropped, an
      // in-browser voice's worker can go idle and free its model.
      cancelLocalSpeech();
      endSession(); // and what was being made for the stopped reading, cloud voices too
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.setPositionState();
      break;
    case 'clear-cache':
      cache.clear();
      break;
  }
  sendResponse({ ok: true });
});
