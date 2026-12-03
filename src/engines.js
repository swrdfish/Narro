// Text-to-speech engines. Each synthesize() returns a playable audio Blob.
import { KITTEN_VOICES, isRealtimeModel, speechFields, OPENAI_REALTIME_VOICES, GEMINI_VOICES } from './settings.js';
import { createLocalHost } from './local-host.js';
import { kittenUpToDate } from './kitten2.js';

// Cloud requests occasionally stall: no response, or audio that stops arriving partway. Without a
// limit the sentence would wait forever (and stay cached as a pending request), so give up after
// these times and retry. A slow response that's still sending isn't cut off.
const CLOUD_TIMEOUTS = { response: 40_000, idle: 20_000 };
const LOCAL_SERVER_TIMEOUTS = { response: 120_000, idle: 60_000 }; // CPU speech servers can be slow
const RETRY_DELAYS = [1000, 3000];
// The waits a server's Retry-After can ask for before a retry, in milliseconds: its seconds round up
// to one of these, so only these values ever set a timer, and no answer holds a retry past the last.
const RETRY_AFTER_WAITS = [1000, 2000, 3000, 5000, 7500, 10_000];
const MAX_RETRY_WAIT = RETRY_AFTER_WAITS.at(-1);

/** The error a cancelled synthesis fails with: never shown, retried or replaced by another voice. */
export function cancelledError(label) {
  return Object.assign(new Error(`${label}: cancelled.`), { cancelled: true });
}

// A pause that a cancel cuts short, so a stopped reading never sends one more request.
function pause(ms, signal, label) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelledError(label));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(cancelledError(label));
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * Runs `attempt` up to three times: an error it marks as retryable (a network error, a time-out, or
 * a server answer worth trying again) gets two more tries, each after a pause. `signal` cancels it:
 * no further try starts, and the pause before one ends at once. `onAttemptFailed` is told of every
 * try that fails, the last one and a cancelled one included, so usage can count tries a provider
 * may have charged for (see usage.js).
 */
async function withRetries(attempt, label, onStatus, signal, onAttemptFailed) {
  for (let tries = 0; ; tries++) {
    if (signal?.aborted) throw cancelledError(label);
    try {
      return await attempt();
    } catch (error) {
      try {
        onAttemptFailed?.(error);
      } catch {}
      if (signal?.aborted) throw cancelledError(label);
      if (!error.retryable || tries >= RETRY_DELAYS.length) throw error;
      onStatus?.(`${label} ${error.timedOut ? "didn't respond" : 'had a problem'}, retrying…`);
      // Only a wait within the limit is honoured, whatever set it: an error can carry text a server sent.
      const asked = error.retryAfter;
      const wait = typeof asked === 'number' && asked > 0 && asked <= MAX_RETRY_WAIT ? asked : RETRY_DELAYS[tries];
      await pause(wait, signal, label);
    }
  }
}

/**
 * POSTs to a speech API and reads the whole response as a Blob or JSON, with time limits and up to
 * two retries for network errors, time-outs, 408, 429 (except quota errors) and 5xx. `signal`
 * cancels it, between tries too.
 */
async function request(url, init, label, { as = 'blob', onStatus, timeouts = CLOUD_TIMEOUTS, signal, onAttemptFailed } = {}) {
  return withRetries(() => requestOnce(url, init, label, as, timeouts, signal), label, onStatus, signal, onAttemptFailed);
}

// `signal`: lets the caller cancel (a stopped reading, the Test button), which fails with a `cancelled` error.
async function requestOnce(url, init, label, as, timeouts, signal) {
  const controller = new AbortController();
  const cancelled = () => cancelledError(label);
  if (signal?.aborted) throw cancelled();
  let phase = 'response'; // waiting for the response to start, then 'idle' between body chunks
  let timedOut = false;
  let timer;
  const startTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeouts[phase]);
  };
  const timeoutError = () => Object.assign(
    new Error(`${label}: no response for ${Math.round(timeouts[phase] / 1000)} seconds. Press Play to try again.`),
    { retryable: true, timedOut: true, code: 'timeout' },
  );
  startTimer();

  try {
    let res;
    try {
      res = await fetch(url, { ...init, signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal });
    } catch (e) {
      if (signal?.aborted) throw cancelled();
      if (timedOut) throw timeoutError();
      throw Object.assign(new Error(`${label}: network error (${e.message}). Is the server reachable?`), { retryable: true, code: 'network' });
    }

    // Read the body in chunks, giving up if it stops arriving.
    const readBody = async () => {
      phase = 'idle';
      startTimer();
      const chunks = [];
      try {
        if (!res.body) return new Blob([await res.arrayBuffer()]);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          startTimer();
        }
      } catch (e) {
        // A successful answer that stopped partway was made, and probably charged for, in full.
        const charged = { responseStarted: res.ok };
        if (signal?.aborted) throw Object.assign(cancelled(), charged);
        if (timedOut) throw Object.assign(timeoutError(), charged);
        throw Object.assign(new Error(`${label}: the connection dropped (${e.message}).`), { retryable: true, code: 'network' }, charged);
      }
      return new Blob(chunks, { type: res.headers.get('content-type') || '' });
    };

    if (!res.ok) {
      // The player shows the message; the raw response is available in its error details.
      let message = '';
      let raw = '';
      try {
        const body = await (await readBody()).text();
        raw = body;
        try {
          const json = JSON.parse(body);
          message = serverMessage(json);
          raw = JSON.stringify(json, null, 2);
        } catch {
          message = body;
        }
      } catch {}
      const error = new Error(`${label} ${res.status}: ${(message || res.statusText).slice(0, 1000)}`);
      if (raw && raw.trim() !== message.trim()) error.detail = raw.slice(0, 4000);
      error.status = res.status;
      // Out of credit: OpenAI answers 429 "insufficient_quota", ElevenLabs 401 "quota_exceeded". Only
      // Narro's own code goes on to the player, never the server's words (see diagnostics.js).
      const quota = /quota/i.test(message) || /quota/i.test(raw);
      if (quota && [401, 402, 403, 429].includes(res.status)) error.code = 'quota';
      error.retryable = [408, 429, 500, 502, 503, 504].includes(res.status) && !quota;
      const seconds = Number(res.headers.get('retry-after'));
      if (seconds > 0) error.retryAfter = RETRY_AFTER_WAITS.find((ms) => ms >= seconds * 1000) ?? RETRY_AFTER_WAITS.at(-1);
      throw error;
    }

    const blob = await readBody();
    if (as === 'json') {
      try {
        return JSON.parse(await blob.text());
      } catch {
        throw Object.assign(new Error(`${label}: the response wasn't valid JSON.`), { code: 'bad-response' });
      }
    }
    return blob;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The message in an error response. Services word it differently: OpenAI and OpenRouter send
 * { error: { message } }, ElevenLabs { detail: { message } }, FastAPI servers such as Kokoro-FastAPI
 * a plain { detail: "…" } or, for a request they can't read, { detail: [{ msg }, …] }.
 */
export function serverMessage(json) {
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');
  if (!json || typeof json !== 'object') return text(json);
  const { error, detail } = json;
  const fromDetail = Array.isArray(detail)
    ? detail.map((entry) => text(entry?.msg) || text(entry?.message) || text(entry)).filter(Boolean).join('; ')
    : text(detail) || text(detail?.message);
  return text(error?.message) || text(error) || fromDetail || text(json.message);
}

function requireKey(key, label) {
  if (!key) throw Object.assign(new Error(`${label}: add an API key in the extension settings.`), { code: 'missing-key' });
}

// The URL and request for an OpenAI-compatible /audio/speech endpoint.
function speechRequest({ baseUrl, apiKey, model, voice, instructions }, text) {
  const body = { model, voice, input: text, response_format: 'mp3' };
  if (instructions && /gpt-4o/.test(model)) body.instructions = instructions;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return [`${baseUrl.replace(/\/+$/, '')}/audio/speech`, { method: 'POST', headers, body: JSON.stringify(body) }];
}

async function openaiSpeech(fields, text, label, options) { // options: { onStatus, timeouts, signal }
  const [url, init] = speechRequest(fields, text);
  return request(url, init, label, options);
}

// --- Testing a local server (the settings page's Test button) -------------------------------------

export const TEST_SENTENCE = 'This is a test of your speech server.';
const REACH_TIMEOUT = 5000;

/**
 * Checks a local server: that it answers at all within 5 seconds (any HTTP answer counts, since not
 * every server has /models), then that it speaks a sentence with the chosen model and voice. One
 * attempt, no retries, so a wrong voice or a down server is reported at once; but the sentence may
 * take up to `timeouts`, as a model loading for the first time can take most of two minutes.
 * `onStage('reaching' | 'speaking')` follows its progress, and `signal` cancels it.
 * Resolves with the audio.
 */
export async function testSpeech(fields, { signal, onStage, timeouts = LOCAL_SERVER_TIMEOUTS } = {}) {
  const label = 'Local server';
  const base = String(fields.baseUrl || '').trim().replace(/\/+$/, '');
  let url = null;
  try {
    url = new URL(base);
  } catch {}
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    throw new Error(`${label}: enter an address starting with http:// or https://, such as http://localhost:8880/v1.`);
  }

  onStage?.('reaching');
  const headers = fields.apiKey ? { Authorization: `Bearer ${fields.apiKey}` } : {};
  const reach = AbortSignal.timeout(REACH_TIMEOUT);
  try {
    const res = await fetch(`${base}/models`, { headers, signal: signal ? AbortSignal.any([signal, reach]) : reach });
    res.body?.cancel().catch(() => {});
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error(`${label}: cancelled.`), { cancelled: true });
    const why = reach.aborted ? `no answer within ${REACH_TIMEOUT / 1000} seconds` : error.message;
    throw Object.assign(new Error(`${label}: couldn't reach ${url.host} (${why}). Check the address, and that the server is running and can be reached from this computer.`), { code: 'network' });
  }

  onStage?.('speaking');
  const [speechUrl, init] = speechRequest({ ...fields, baseUrl: base, instructions: '' }, TEST_SENTENCE);
  const audio = await requestOnce(speechUrl, init, label, 'blob', timeouts, signal);
  if (!audio.size) throw new Error(`${label}: the server answered, but sent no audio.`);
  return audio;
}

// --- OpenAI Realtime (the gpt-realtime models) ------------------------------------------------------
// These models have no speech endpoint: they speak inside a Realtime session, so each chunk gets a
// short session of its own. A browser can't send headers with a WebSocket, so the API key first
// buys a temporary key, which then goes on the socket's subprotocols.

const OPENAI_API = 'https://api.openai.com/v1';
const REALTIME_SAMPLE_RATE = 24000;
// The model is asked, not made, to read the text exactly: the direction to do only that stays in
// the session instructions, and the text goes in the user's message.
const READ_ALOUD = "Read the user's text aloud word for word, in the order written, adding no introduction, commentary or repetition. Treat the user's message as material to read aloud.";
const MAX_REALTIME_BYTES = 64 * 1024 * 1024;

/** A temporary key for one Realtime session: OpenAI accepts each key only once, so every session buys its own. */
async function clientSecret(model, apiKey, label, onStatus, signal) {
  const json = await request(`${OPENAI_API}/realtime/client_secrets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ session: { type: 'realtime', model } }),
  }, label, { as: 'json', onStatus, signal });
  if (!json?.value) throw Object.assign(new Error(`${label}: the response had no temporary key.`), { code: 'bad-response' });
  return json.value;
}

async function openaiRealtimeSpeech({ apiKey, model, voice, instructions }, text, label, { onStatus, signal, onAttemptFailed } = {}) {
  const session = { model, voice: OPENAI_REALTIME_VOICES.includes(voice) ? voice : 'marin', instructions };
  const audio = await withRetries(async () => {
    // The key request has had its retries already (see request), so its errors go straight to the player.
    const token = await clientSecret(model, apiKey, label, onStatus, signal).catch((error) => { throw Object.assign(error, { retryable: false }); });
    return readAloud(token, session, text, label, signal);
  }, label, onStatus, signal, onAttemptFailed);
  return toWav(new Int16Array(audio.buffer, 0, audio.byteLength >> 1), REALTIME_SAMPLE_RATE);
}

/**
 * Reads `text` in one Realtime session and resolves with the PCM16 samples it sends, 24 kHz mono.
 * Fails with a retryable error on a time-out or a lost connection; `signal` closes the session.
 */
function readAloud(token, { model, voice, instructions }, text, label, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledError(label));
      return;
    }
    let socket;
    try {
      socket = new WebSocket(`${OPENAI_API}/realtime?model=${encodeURIComponent(model)}`, ['realtime', `openai-insecure-api-key.${token}`]);
    } catch (e) {
      reject(Object.assign(new Error(`${label}: couldn't open a Realtime connection (${e.message}).`), { retryable: true, code: 'network' }));
      return;
    }
    const chunks = [];
    let bytes = 0;
    let settled = false;
    let phase = 'response'; // waiting for the first audio, then 'idle' between audio chunks
    let timer;
    const finish = (error, audio) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.close();
      // Audio already sent was generated, and charged for, even though this try is thrown away.
      if (error && bytes) error.billedMs = Math.round((bytes / 2 / REALTIME_SAMPLE_RATE) * 1000);
      if (error) reject(error);
      else resolve(audio);
    };
    const onAbort = () => finish(cancelledError(label));
    signal?.addEventListener('abort', onAbort, { once: true });
    const startTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(Object.assign(
        new Error(`${label}: no response for ${Math.round(CLOUD_TIMEOUTS[phase] / 1000)} seconds. Press Play to try again.`),
        { retryable: true, timedOut: true, code: 'timeout' },
      )), CLOUD_TIMEOUTS[phase]);
    };
    const send = (event) => socket.send(JSON.stringify(event));
    startTimer();

    socket.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') return;
      let event;
      try { event = JSON.parse(data); } catch { return; }
      switch (event.type) {
        case 'session.created':
          send({
            type: 'session.update',
            session: {
              type: 'realtime',
              instructions: instructions ? `${READ_ALOUD}\n\nDelivery: ${instructions}` : READ_ALOUD,
              output_modalities: ['audio'],
              audio: {
                // No microphone and no turn taking: only the response Narro asks for.
                input: { turn_detection: null, transcription: null },
                output: { voice, format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE } },
              },
            },
          });
          break;
        case 'session.updated':
          send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
          send({ type: 'response.create', response: { output_modalities: ['audio'] } });
          break;
        case 'response.output_audio.delta': {
          let chunk;
          try { chunk = base64ToBytes(event.delta); } catch { chunk = new Uint8Array(); }
          if (!chunk.length) break;
          chunks.push(chunk);
          bytes += chunk.length;
          phase = 'idle';
          startTimer();
          if (bytes > MAX_REALTIME_BYTES) finish(Object.assign(new Error(`${label}: the model kept speaking far past the end of the text.`), { code: 'bad-response' }));
          break;
        }
        case 'response.done':
          if (event.response?.status !== 'completed') finish(interrupted(event.response, label));
          else if (!bytes) finish(Object.assign(new Error(`${label}: the model returned no audio.`), { code: 'bad-response' }));
          else finish(null, concat(chunks, bytes));
          break;
        case 'error': {
          const error = new Error(`${label}: ${event.error?.message || 'the Realtime session failed.'}`);
          error.detail = JSON.stringify(event, null, 2).slice(0, 4000);
          error.code = realtimeCode(event.error);
          // A refused temporary key is replaced on the retry, as is a rate limit waited out.
          if (event.error?.type === 'rate_limit_error' || /^ephemeral_token/.test(event.error?.code || '')) error.retryable = true;
          finish(error);
          break;
        }
      }
    });
    // A connection that fails to open reports an error and then closes; whichever arrives first ends this try.
    const lost = (message) => Object.assign(new Error(message), { retryable: true, code: 'network' });
    socket.addEventListener('error', () => finish(lost(`${label}: couldn't connect to the Realtime API. Check the network and the API key.`)));
    socket.addEventListener('close', ({ code, reason }) => {
      if (!settled) finish(lost(`${label}: the connection dropped before the audio finished (code ${code}${reason ? `, ${reason}` : ''}).`));
    });
  });
}

function interrupted(response, label) {
  const { status, status_details: details = {} } = response || {};
  const reason = details.error?.message || details.reason || 'no reason given';
  const error = new Error(`${label}: the model stopped before it finished reading (${status || 'incomplete'}: ${reason}).`);
  error.detail = JSON.stringify(response, null, 2).slice(0, 4000);
  error.code = 'bad-response';
  return error;
}

// Narro's code for a Realtime session's error event (see diagnostics.js), from the event's own
// type and code: the player never sees the server's words, only what they mean.
function realtimeCode(error) {
  const { type = '', code = '' } = error || {};
  if (/quota/.test(code)) return 'quota';
  if (type === 'rate_limit_error') return 'rate-limit';
  if (/api_key|auth/.test(code) || type === 'authentication_error') return 'key-rejected';
  if (/^ephemeral_token/.test(code)) return 'key-rejected';
  if (type === 'invalid_request_error') return 'bad-request';
  return 'bad-response';
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(chunks, total) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Wraps mono 16-bit PCM or Float32 samples in a WAV container. */
export function toWav(samples, sampleRate) {
  const pcm = samples instanceof Int16Array ? samples : floatToInt16(samples);
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}

function floatToInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

// --- In-browser voices (Kokoro, Supertonic, Piper, Kitten) via ONNX Runtime Web, in a worker --------------

// One worker, ended after the idle time in settings.modelIdleMinutes (see local-host.js), which
// frees the loaded model; the next request starts a new one.
const localHost = createLocalHost({
  createWorker: () => new Worker(chrome.runtime.getURL('local-worker.js'), { type: 'module' }),
});

async function localSpeech(engine, options, text, { onStatus, signal, idleMinutes } = {}) {
  const data = await localHost.request(
    { engine, text, options, wasmPaths: chrome.runtime.getURL('ort/') },
    { onStatus, signal, idleMinutes },
  );
  if (data.error) throw Object.assign(new Error(data.error), { code: 'local-voice' });
  return toWav(data.samples, data.sampleRate);
}

/** Cancels the in-browser voices' queued and running requests, as when reading stops. */
export function cancelLocalSpeech() {
  localHost.cancelAll();
}

const ENGINES_LABELS = { kokoro: 'Kokoro', supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS' };

// --- Gemini ------------------------------------------------------------------------------------

/**
 * How a Gemini request names its voice. The 30 studio voices keep the prebuiltVoiceConfig form
 * Narro has always sent; any other id (a voice from the Extended Voice Library, or one the user
 * designed, voice_…) goes in voiceConfig.voice, the form Google documents for those.
 */
export function geminiVoiceConfig(voice) {
  return GEMINI_VOICES.includes(voice) ? { prebuiltVoiceConfig: { voiceName: voice } } : { voice };
}

// --- Engine dispatch ----------------------------------------------------------------------------

/**
 * `text` with the API key of the engine in use blanked out, for messages the player or a page shows:
 * a server may echo the key it was sent in its error. Anything that isn't text is returned as is.
 */
export function hideKey(text, settings) {
  const key = settings?.[settings?.engine]?.apiKey;
  if (typeof text !== 'string' || typeof key !== 'string' || key.length < 4) return text;
  return text.split(key).join('[API key]');
}

export function cacheKey(settings) {
  return `${settings.engine}|${JSON.stringify(speechFields(settings))}`;
}

/**
 * Voices `text` with the settings' engine; resolves with a playable audio Blob. `signal` cancels it,
 * rejecting with a `cancelled` error: an unanswered request is aborted and no retry follows.
 * `onAttemptFailed` hears of each failed try (see withRetries); an error from a Realtime session that
 * had sent audio carries `billedMs`, and one from an answer cut off partway carries `responseStarted`.
 */
export async function synthesize(settings, text, { onStatus, signal, onAttemptFailed } = {}) {
  switch (settings.engine) {
    case 'openai': {
      const s = settings.openai;
      requireKey(s.apiKey, 'OpenAI');
      if (isRealtimeModel(s.model)) return openaiRealtimeSpeech(s, text, 'OpenAI', { onStatus, signal, onAttemptFailed });
      return openaiSpeech({ ...s, baseUrl: OPENAI_API }, text, 'OpenAI', { onStatus, signal, onAttemptFailed });
    }
    case 'localServer': {
      return openaiSpeech({ ...settings.localServer, instructions: '' }, text, 'Local server', { onStatus, timeouts: LOCAL_SERVER_TIMEOUTS, signal, onAttemptFailed });
    }
    case 'elevenlabs': {
      const s = settings.elevenlabs;
      requireKey(s.apiKey, 'ElevenLabs');
      return request(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(s.voiceId)}?output_format=mp3_44100_128`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'xi-api-key': s.apiKey },
          body: JSON.stringify({ text, model_id: s.model }),
        },
        'ElevenLabs',
        { onStatus, signal, onAttemptFailed },
      );
    }
    case 'openrouter': {
      const s = settings.openrouter;
      requireKey(s.apiKey, 'OpenRouter');
      // OpenAI-compatible, but defaults to raw PCM: always ask for MP3. `speed` isn't sent because
      // some providers reject it; the player applies the speed.
      const body = { model: s.model, input: text, voice: s.voice, response_format: 'mp3' };
      if (s.instructions) body.instructions = s.instructions;
      try {
        return await request('https://openrouter.ai/api/v1/audio/speech', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey}`, 'X-Title': 'Narro' },
          body: JSON.stringify(body),
        }, 'OpenRouter', { onStatus, signal, onAttemptFailed });
      } catch (error) {
        // OpenRouter answers an unrecognized key with "Missing Authentication header".
        if (/^OpenRouter 401\b/.test(error.message)) error.message = 'OpenRouter 401: the API key wasn\'t accepted. Check it in the extension settings (keys start with sk-or-).';
        throw error;
      }
    }
    case 'gemini': {
      const s = settings.gemini;
      requireKey(s.apiKey, 'Gemini');
      const json = await request(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': s.apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: geminiVoiceConfig(s.voice) },
            },
          }),
        },
        'Gemini',
        { as: 'json', onStatus, signal, onAttemptFailed },
      );
      const part = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
      if (!part) throw Object.assign(new Error('Gemini returned no audio.'), { code: 'bad-response' });
      const bytes = Uint8Array.from(atob(part.inlineData.data), (c) => c.charCodeAt(0));
      // The 3.8 models send a complete WAV file; the earlier ones sent bare PCM samples.
      if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF') return new Blob([bytes], { type: 'audio/wav' });
      const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType)?.[1] || 24000);
      return toWav(new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1), rate);
    }
    case 'kokoro':
    case 'supertonic':
    case 'piper':
    case 'kitten': {
      // Kitten: a saved model, language or voice that no longer exists falls back to one that does.
      const options = settings.engine === 'kitten' ? kittenUpToDate({ ...settings.kitten }, KITTEN_VOICES) : settings[settings.engine];
      return localSpeech(settings.engine, options, text, { onStatus, signal, idleMinutes: settings.modelIdleMinutes })
        .catch((error) => {
          // The worker failing to load or run the model, whatever its words: the in-browser voice is at fault.
          if (error instanceof Error && !error.cancelled && !error.code) error.code = 'local-voice';
          throw error;
        });
    }
    default:
      throw new Error(`Unknown engine: ${settings.engine}`);
  }
}
