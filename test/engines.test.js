import { test } from 'node:test';
import assert from 'node:assert/strict';
import { synthesize, cacheKey, serverMessage, hideKey } from '../src/engines.js';

// Records requests and answers with a fixed response.
function fakeFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    return respond(url, init);
  };
  return calls;
}

const openrouter = (overrides = {}) => ({
  engine: 'openrouter',
  openrouter: { apiKey: 'sk-or-test', model: 'google/gemini-3.8-flash-tts', voice: 'Kore', instructions: '', ...overrides },
});

test('OpenRouter: posts to the speech endpoint, asks for MP3 and never sends speed', async () => {
  const calls = fakeFetch(() => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }));
  const blob = await synthesize(openrouter(), 'Boats left early.');
  assert.equal(blob.size, 3);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/audio/speech');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-or-test');
  assert.deepEqual(calls[0].body, { model: 'google/gemini-3.8-flash-tts', input: 'Boats left early.', voice: 'Kore', response_format: 'mp3' });
});

test('OpenRouter: style instructions are sent only when set', async () => {
  const calls = fakeFetch(() => new Response(new Uint8Array([1]), { status: 200 }));
  await synthesize(openrouter({ instructions: 'Calm narration' }), 'Hello.');
  assert.equal(calls[0].body.instructions, 'Calm narration');
});

test('OpenRouter: a missing key and API errors produce readable messages', async () => {
  fakeFetch(() => { throw new Error('should not be called'); });
  await assert.rejects(synthesize(openrouter({ apiKey: '' }), 'Hello.'), /OpenRouter: add an API key/);

  fakeFetch(() => new Response(JSON.stringify({ error: { message: 'Missing Authentication header', code: 401 } }), { status: 401 }));
  await assert.rejects(synthesize(openrouter(), 'Hello.'), (error) => {
    assert.match(error.message, /OpenRouter 401: the API key wasn't accepted/);
    assert.match(error.detail, /Missing Authentication header/, 'the server response stays in the details');
    return true;
  });

  fakeFetch(() => new Response(JSON.stringify({ error: { code: 402, message: 'Insufficient credits. Add more at https://openrouter.ai/settings/credits' } }), { status: 402 }));
  await assert.rejects(synthesize(openrouter(), 'Hello.'), (error) => {
    assert.match(error.message, /^OpenRouter 402: Insufficient credits/);
    assert.match(error.detail, /"code": 402/);
    return true;
  });
});

// --- Time limits and retries for cloud requests ---------------------------------------------------

const openai = { engine: 'openai', openai: { apiKey: 'sk-test', model: 'gpt-4o-mini-tts', voice: 'nova', instructions: '' } };
const mp3 = () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });

// Never answers, like a stalled connection; rejects when the request is aborted, as fetch does.
const stall = (_url, init) => new Promise((_resolve, reject) => {
  init.signal.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
});

// Starts sending audio, then stops partway.
const stallMidBody = (_url, init) => new Response(new ReadableStream({
  start(controller) {
    controller.enqueue(new Uint8Array([1]));
    init.signal.addEventListener('abort', () => controller.error(new DOMException('The operation was aborted.', 'AbortError')));
  },
}), { status: 200 });

// Runs `promise` to completion with mocked timers, moving the clock forward a second at a time.
async function withClock(t, start) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settled = false;
  const promise = start().finally(() => { settled = true; });
  promise.catch(() => {});
  try {
    for (let i = 0; i < 1000 && !settled; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(1000);
    }
    return await promise;
  } finally {
    t.mock.timers.reset();
  }
}

test('Cloud requests: a request that never responds is retried, then fails instead of waiting forever', async (t) => {
  const calls = fakeFetch(stall);
  const statuses = [];
  await assert.rejects(
    withClock(t, () => synthesize(openai, 'Hello.', { onStatus: (s) => statuses.push(s) })),
    /OpenAI: no response for 40 seconds/,
  );
  assert.equal(calls.length, 3, 'one try plus two retries');
  assert.deepEqual(statuses, ["OpenAI didn't respond, retrying…", "OpenAI didn't respond, retrying…"]);
});

test('Cloud requests: audio that stops arriving is retried, and the retry succeeds', async (t) => {
  let n = 0;
  const calls = fakeFetch((url, init) => (n++ === 0 ? stallMidBody(url, init) : mp3()));
  const blob = await withClock(t, () => synthesize(openai, 'Hello.'));
  assert.equal(blob.size, 3);
  assert.equal(calls.length, 2);
});

test('Cloud requests: 5xx and rate limits are retried, honouring Retry-After', async (t) => {
  let n = 0;
  const calls = fakeFetch(() => (n++ === 0
    ? new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'retry-after': '2' } })
    : mp3()));
  const blob = await withClock(t, () => synthesize(openai, 'Hello.'));
  assert.equal(blob.size, 3);
  assert.equal(calls.length, 2);

  n = 0;
  fakeFetch(() => (n++ === 0 ? new Response('Bad gateway', { status: 502 }) : mp3()));
  assert.equal((await withClock(t, () => synthesize(openai, 'Hello.'))).size, 3);
});

test("Cloud requests: a server's Retry-After rounds up to a set wait, never past 10 seconds", async (t) => {
  for (const [header, expected] of [['3600', 10_000], ['4', 5000], ['0.5', 1000]]) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const waits = [];
    const mocked = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...rest) => { waits.push(ms); return mocked(fn, ms, ...rest); };
    let n = 0;
    fakeFetch(() => (n++ === 0
      ? new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'retry-after': header } })
      : mp3()));
    let settled = false;
    const reading = synthesize(openai, 'Hello.').finally(() => { settled = true; });
    try {
      for (let i = 0; i < 100 && !settled; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        t.mock.timers.tick(1000);
      }
      assert.equal((await reading).size, 3);
      const retryWaits = waits.filter((ms) => ms !== 40_000 && ms !== 20_000); // the request time limits
      assert.deepEqual(retryWaits, [expected], `Retry-After: ${header}`);
    } finally {
      t.mock.timers.reset();
    }
  }
});

test("Cloud requests: errors that a retry can't fix fail at once", async (t) => {
  let calls = fakeFetch(() => new Response(JSON.stringify({ error: { message: 'You exceeded your current quota.' } }), { status: 429 }));
  await assert.rejects(withClock(t, () => synthesize(openai, 'Hello.')), /OpenAI 429: You exceeded your current quota/);
  assert.equal(calls.length, 1);

  calls = fakeFetch(() => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401 }));
  await assert.rejects(withClock(t, () => synthesize(openai, 'Hello.')), /OpenAI 401: Incorrect API key/);
  assert.equal(calls.length, 1);
});

test('Cloud requests: a slow response that keeps sending is not cut off', async (t) => {
  // Five chunks, 15 seconds apart: 75 seconds in all, but never idle for 20.
  fakeFetch(() => new Response(new ReadableStream({
    async pull(controller) {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      controller.enqueue(new Uint8Array([1]));
      if (++this.sent === 5) controller.close();
    },
    sent: 0,
  }), { status: 200 }));
  const blob = await withClock(t, () => synthesize(openai, 'Hello.'));
  assert.equal(blob.size, 5);
});

test('Gemini: the JSON response is read through the same time limits', async (t) => {
  const pcm = btoa(String.fromCharCode(0, 0, 1, 0));
  fakeFetch(() => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: pcm } }] } }] }), { status: 200 }));
  const blob = await withClock(t, () => synthesize({ engine: 'gemini', gemini: { apiKey: 'k', model: 'm', voice: 'Kore' } }, 'Hello.'));
  assert.equal(blob.type, 'audio/wav');
  assert.equal(blob.size, 44 + 4);
});

// --- OpenAI Realtime models: a session over a WebSocket, entered with a temporary key -----------------

const realtime = (overrides = {}) => ({ engine: 'openai', openai: { apiKey: 'sk-test', model: 'gpt-realtime-2.1-mini', voice: 'marin', instructions: '', ...overrides } });
const b64 = (...bytes) => btoa(String.fromCharCode(...bytes));
const tick = () => new Promise((resolve) => setImmediate(resolve));
// Each fetch buys a new temporary key, numbered so tests can tell them apart.
const keyFetch = () => {
  let keys = 0;
  return fakeFetch(() => new Response(JSON.stringify({ value: 'ek_' + ++keys, expires_at: Date.now() / 1000 + 600 }), { status: 200 }));
};
// Has the server accept the session and send a short answer.
const answer = (socket, ...bytes) => {
  socket.receive({ type: 'session.created', session: { id: 'sess_1' } });
  socket.receive({ type: 'session.updated' });
  socket.receive({ type: 'response.output_audio.delta', delta: b64(...bytes) });
  socket.receive({ type: 'response.done', response: { status: 'completed' } });
};

// Replaces the global WebSocket with a stand-in the test scripts; `onOpen` runs for each socket once
// it connects. Returns the restore function.
function fakeWebSocket(onOpen) {
  const real = globalThis.WebSocket;
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = 0;
      this.sent = [];
      this.listeners = new Map();
      sockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.emit('open', {});
        onOpen?.(this, sockets.length - 1);
      });
    }
    addEventListener(type, listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(listener);
    }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() {
      this.readyState = 3;
      this.emit('close', { code: 1000, reason: '' });
    }
    emit(type, event = {}) { for (const listener of this.listeners.get(type) || []) listener(event); }
    receive(event) { this.emit('message', { data: JSON.stringify(event) }); }
  };
  return { sockets, restore: () => { globalThis.WebSocket = real; } };
}

test('OpenAI Realtime: buys a temporary key, reads the text in one session and keeps the audio it sends', async () => {
  const calls = keyFetch();
  const ws = fakeWebSocket();
  try {
    const pending = synthesize(realtime({ instructions: 'Calm narration' }), 'Boats left early.');
    await tick();
    const socket = ws.sockets[0];
    assert.equal(calls[0].url, 'https://api.openai.com/v1/realtime/client_secrets');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test');
    assert.deepEqual(calls[0].body, { session: { type: 'realtime', model: 'gpt-realtime-2.1-mini' } });
    assert.equal(socket.url, 'https://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
    assert.deepEqual(socket.protocols, ['realtime', 'openai-insecure-api-key.ek_1']);

    socket.receive({ type: 'session.created', session: { id: 'sess_1' } });
    const update = socket.sent[0];
    assert.equal(update.type, 'session.update');
    assert.equal(update.session.type, 'realtime');
    assert.deepEqual(update.session.output_modalities, ['audio']);
    assert.deepEqual(update.session.audio.input, { turn_detection: null, transcription: null }, 'no listening and no turn taking');
    assert.deepEqual(update.session.audio.output, { voice: 'marin', format: { type: 'audio/pcm', rate: 24000 } });
    assert.match(update.session.instructions, /^Read the user's text aloud word for word/);
    assert.match(update.session.instructions, /Calm narration$/);
    assert.equal(socket.sent.length, 1, 'the text waits for the session to be confirmed');

    socket.receive({ type: 'session.updated' });
    assert.deepEqual(socket.sent[1], { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Boats left early.' }] } });
    assert.deepEqual(socket.sent[2], { type: 'response.create', response: { output_modalities: ['audio'] } });

    socket.receive({ type: 'response.output_audio.delta', delta: b64(0, 0, 1, 0) });
    socket.receive({ type: 'response.output_audio_transcript.delta', delta: 'Boats' }); // no audio: ignored
    socket.receive({ type: 'response.output_audio.delta', delta: b64(2, 0) });
    socket.receive({ type: 'response.done', response: { status: 'completed' } });

    const blob = await pending;
    assert.equal(blob.type, 'audio/wav');
    assert.equal(blob.size, 44 + 6, 'every audio chunk, in one WAV file');
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer()).slice(44)], [0, 0, 1, 0, 2, 0]);
    assert.equal(socket.readyState, 3, 'the session is closed once the reading ends');
  } finally {
    ws.restore();
  }
});

test('OpenAI Realtime: a voice the model lacks gives way to marin', async () => {
  keyFetch();
  let voice;
  const ws = fakeWebSocket((socket) => {
    socket.receive({ type: 'session.created' });
    voice = socket.sent[0].session.audio.output.voice;
    socket.receive({ type: 'session.updated' });
    socket.receive({ type: 'response.output_audio.delta', delta: b64(0, 0) });
    socket.receive({ type: 'response.done', response: { status: 'completed' } });
  });
  try {
    await synthesize(realtime({ voice: 'nova' }), 'Hello.');
    assert.equal(voice, 'marin');
  } finally {
    ws.restore();
  }
});

test('OpenAI Realtime: each session buys a temporary key of its own, and a key reported as used is replaced', async (t) => {
  const calls = keyFetch();
  const settings = realtime({ apiKey: 'sk-own-key' });
  const ws = fakeWebSocket((socket, index) => {
    if (index === 2) { // OpenAI accepts each temporary key once, and says so when one comes back
      socket.receive({ type: 'error', error: { type: 'invalid_request_error', code: 'ephemeral_token_already_used', message: 'Ephemeral token already used. Create a new realtime client secret and retry.' } });
    } else {
      answer(socket, 0, 0);
    }
  });
  try {
    await synthesize(settings, 'One.');
    await synthesize(settings, 'Two.');
    assert.equal(calls.length, 2, 'one key per reading: a key works only once');
    const statuses = [];
    const blob = await withClock(t, () => synthesize(settings, 'Three.', { onStatus: (s) => statuses.push(s) }));
    assert.equal(blob.size, 44 + 2, 'the reading succeeds on the retry');
    assert.deepEqual(ws.sockets.map((s) => s.protocols[1]), [
      'openai-insecure-api-key.ek_1', 'openai-insecure-api-key.ek_2', 'openai-insecure-api-key.ek_3', 'openai-insecure-api-key.ek_4',
    ]);
    assert.deepEqual(statuses, ['OpenAI had a problem, retrying…']);
  } finally {
    ws.restore();
  }
});

test('OpenAI Realtime: a session that never answers is retried, then fails instead of waiting forever', async (t) => {
  keyFetch();
  const ws = fakeWebSocket(); // connects, then silence
  try {
    const statuses = [];
    await assert.rejects(
      withClock(t, () => synthesize(realtime(), 'Hello.', { onStatus: (s) => statuses.push(s) })),
      /OpenAI: no response for 40 seconds/,
    );
    assert.equal(ws.sockets.length, 3, 'one try plus two retries');
    assert.ok(ws.sockets.every((s) => s.readyState === 3), 'each stalled session is closed');
    assert.deepEqual(statuses, ["OpenAI didn't respond, retrying…", "OpenAI didn't respond, retrying…"]);
  } finally {
    ws.restore();
  }
});

test('OpenAI Realtime: an error the server reports is shown at once, with the response in the details', async () => {
  keyFetch();
  const ws = fakeWebSocket((socket) => socket.receive({ type: 'error', error: { type: 'invalid_request_error', message: 'Unknown voice.' } }));
  try {
    await assert.rejects(synthesize(realtime(), 'Hello.'), (error) => {
      assert.equal(error.message, 'OpenAI: Unknown voice.');
      assert.match(error.detail, /invalid_request_error/);
      return true;
    });
    assert.equal(ws.sockets.length, 1, 'an invalid request is not worth retrying');
  } finally {
    ws.restore();
  }
});

test('OpenAI Realtime: a response that stops short of finished is an error, not a clipped clip', async () => {
  keyFetch();
  const ws = fakeWebSocket((socket) => {
    socket.receive({ type: 'session.created' });
    socket.receive({ type: 'session.updated' });
    socket.receive({ type: 'response.output_audio.delta', delta: b64(0, 0) });
    socket.receive({ type: 'response.done', response: { status: 'incomplete', status_details: { reason: 'max_output_tokens' } } });
  });
  try {
    await assert.rejects(synthesize(realtime(), 'Hello.'), /OpenAI: the model stopped before it finished reading \(incomplete: max_output_tokens\)/);
  } finally {
    ws.restore();
  }
});

// --- Gemini 3.8 ----------------------------------------------------------------------------------

test('Gemini: a WAV file from the 3.8 models is kept as it is; bare PCM from earlier models is wrapped', async () => {
  const header = [...'RIFF'].map((c) => c.charCodeAt(0)).concat(36, 0, 0, 0, [...'WAVE'].map((c) => c.charCodeAt(0)));
  fakeFetch(() => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: b64(...header, 0, 0) } }] } }] }), { status: 200 }));
  const blob = await synthesize({ engine: 'gemini', gemini: { apiKey: 'k', model: 'gemini-3.8-flash-tts', voice: 'Kore' } }, 'Hello.');
  assert.equal(blob.type, 'audio/wav');
  assert.equal(blob.size, header.length + 2, 'no second header is added');
});
// --- Local server ---------------------------------------------------------------------------------

const localServer = (overrides = {}) => ({
  engine: 'localServer',
  localServer: { baseUrl: 'http://localhost:8880/v1/', apiKey: '', model: 'kokoro', voice: 'af_bella+af_sky', voices: 'af_heart, af_bella+af_sky', ...overrides },
});

test('Local server: posts the model and voice, with the key only when there is one', async () => {
  let calls = fakeFetch(() => mp3());
  await synthesize(localServer(), 'Hello.');
  assert.equal(calls[0].url, 'http://localhost:8880/v1/audio/speech');
  assert.deepEqual(calls[0].body, { model: 'kokoro', voice: 'af_bella+af_sky', input: 'Hello.', response_format: 'mp3' }, 'the voice list stays out of the request');
  assert.equal(calls[0].init.headers.Authorization, undefined);

  calls = fakeFetch(() => mp3());
  await synthesize(localServer({ apiKey: 'local-key' }), 'Hello.');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer local-key');
});

test("Local server: a FastAPI server's error text is shown, not just the status", async () => {
  fakeFetch(() => new Response(JSON.stringify({ detail: "Voice 'af_nobody' not found" }), { status: 400 }));
  await assert.rejects(synthesize(localServer(), 'Hello.'), (error) => {
    assert.equal(error.message, "Local server 400: Voice 'af_nobody' not found");
    return true;
  });
});

test('the clip cache key follows what changes the sound, and nothing else', () => {
  const key = cacheKey(localServer());
  assert.equal(cacheKey(localServer({ voices: 'M1, F1' })), key, 'editing the voice list');
  assert.equal(cacheKey(localServer({ apiKey: 'other' })), key, 'changing the key');
  assert.notEqual(cacheKey(localServer({ voice: 'af_heart' })), key);
  assert.notEqual(cacheKey(localServer({ model: 'supertonic-3' })), key);
  assert.notEqual(cacheKey(localServer({ baseUrl: 'http://192.168.1.20:8880/v1' })), key);

  // Other engines are keyed as before: every setting but the key.
  const cloud = { engine: 'openai', openai: { apiKey: 'sk-1', model: 'gpt-4o-mini-tts', voice: 'nova', instructions: 'Calm' } };
  assert.equal(cacheKey(cloud), `openai|${JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'nova', instructions: 'Calm' })}`);
  assert.equal(cacheKey({ ...cloud, openai: { ...cloud.openai, apiKey: 'sk-2' } }), cacheKey(cloud));
  assert.notEqual(cacheKey({ ...cloud, openai: { ...cloud.openai, instructions: 'Lively' } }), cacheKey(cloud));
});

test('error messages are read from the shapes services send', () => {
  assert.equal(serverMessage({ error: { message: 'Incorrect API key provided' } }), 'Incorrect API key provided', 'OpenAI');
  assert.equal(serverMessage({ error: 'model not loaded' }), 'model not loaded');
  assert.equal(serverMessage({ detail: 'Invalid voice: af_nobody' }), 'Invalid voice: af_nobody', 'FastAPI');
  assert.equal(serverMessage({ detail: { status: 'quota_exceeded', message: 'Quota exceeded' } }), 'Quota exceeded', 'ElevenLabs');
  assert.equal(serverMessage({ detail: { error: 'validation_error', message: 'Voice not found', type: 'invalid_request_error' } }), 'Voice not found');
  assert.equal(serverMessage({ detail: [{ loc: ['body', 'voice'], msg: 'Field required' }, { msg: 'Input should be a valid string' }] }), 'Field required; Input should be a valid string', 'FastAPI validation');
  assert.equal(serverMessage({ message: 'Server busy' }), 'Server busy');
  assert.equal(serverMessage({ error: { code: 500 }, message: 'Internal error' }), 'Internal error', 'no [object Object]');
  assert.equal(serverMessage({ error: { code: 500 } }), '');
  assert.equal(serverMessage(null), '');
  assert.equal(serverMessage([1, 2]), '');
  assert.equal(serverMessage('plain text'), 'plain text');
});

test('an error that echoes the API key shows it blanked out', () => {
  const settings = { engine: 'localServer', localServer: { apiKey: 'local-secret-123' } };
  assert.equal(hideKey('Local server 401: bad key local-secret-123 (local-secret-123)', settings), 'Local server 401: bad key [API key] ([API key])');
  assert.equal(hideKey('OpenAI 429: slow down', { engine: 'openai', openai: { apiKey: 'sk-1234' } }), 'OpenAI 429: slow down');
  assert.equal(hideKey(undefined, settings), undefined, 'no detail stays none');
  assert.equal(hideKey('short a', { engine: 'openai', openai: { apiKey: 'a' } }), 'short a', 'too short to be a key');
  assert.equal(hideKey('no key', { engine: 'kokoro' }), 'no key');
});
// --- Error codes: Narro's own facts about a failure, for the player (see diagnostics.js) ----------

test("errors carry Narro's code, the HTTP status and a time-out flag; never a code copied from the server", async (t) => {
  fakeFetch(() => { throw new Error('should not be called'); });
  await assert.rejects(synthesize(openrouter({ apiKey: '' }), 'Hello.'), (error) => error.code === 'missing-key');

  fakeFetch(() => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }), { status: 401 }));
  await assert.rejects(synthesize(openai, 'Hello.'), (error) => {
    assert.equal(error.status, 401);
    assert.equal(error.code, undefined, "the server's own code stays with its words");
    return true;
  });

  // OpenAI's out-of-credit answer: a 429 that mustn't be retried like a rate limit.
  fakeFetch(() => new Response(JSON.stringify({ error: { message: 'You exceeded your current quota.', code: 'insufficient_quota' } }), { status: 429 }));
  await assert.rejects(withClock(t, () => synthesize(openai, 'Hello.')), (error) => {
    assert.equal(error.status, 429);
    assert.equal(error.code, 'quota');
    return true;
  });

  // A rate limit that lasts: retried, then reported by its status.
  fakeFetch(() => new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 }));
  await assert.rejects(withClock(t, () => synthesize(openai, 'Hello.')), (error) => error.status === 429 && error.code === undefined);

  fakeFetch(stall);
  await assert.rejects(withClock(t, () => synthesize(openai, 'Hello.')), (error) => error.code === 'timeout' && error.timedOut === true);

  fakeFetch(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(withClock(t, () => synthesize(openai, 'Hello.')), (error) => error.code === 'network');

  fakeFetch(() => new Response(JSON.stringify({ detail: "Voice 'af_nobody' not found" }), { status: 400 }));
  await assert.rejects(synthesize(localServer(), 'Hello.'), (error) => error.status === 400 && error.code === undefined);
});

test('OpenAI Realtime: the error event becomes one of Narro’s codes', async () => {
  for (const [error, code] of [
    [{ type: 'invalid_request_error', message: 'Unknown voice.' }, 'bad-request'],
    [{ type: 'insufficient_quota', code: 'insufficient_quota', message: 'Out of credit.' }, 'quota'],
    [{ type: 'invalid_request_error', code: 'invalid_api_key', message: 'Bad key.' }, 'key-rejected'],
    [{ type: 'server_error', message: 'Oops.' }, 'bad-response'],
  ]) {
    keyFetch();
    const ws = fakeWebSocket((socket) => socket.receive({ type: 'error', error }));
    try {
      await assert.rejects(synthesize(realtime(), 'Hello.'), (e) => {
        assert.equal(e.code, code, JSON.stringify(error));
        return true;
      });
    } finally {
      ws.restore();
    }
  }
});

// --- Cancelling a synthesis (a stopped reading, another voice) -----------------------------------

test('Cancelling: a request waiting to retry sends nothing more, and fails as cancelled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const calls = fakeFetch(() => new Response('Unavailable', { status: 503 }));
    const controller = new AbortController();
    const statuses = [];
    const reading = synthesize(openai, 'Hello.', { onStatus: (s) => statuses.push(s), signal: controller.signal });
    reading.catch(() => {});
    for (let i = 0; i < 20 && !statuses.length; i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 1, 'the first try failed and a retry is waiting');
    controller.abort();
    await assert.rejects(reading, (error) => error.cancelled === true && /^OpenAI: cancelled\.$/.test(error.message));
    t.mock.timers.tick(60_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 1, 'no retry after the cancel');
  } finally {
    t.mock.timers.reset();
  }
});

test('Cancelling: an unanswered request is aborted at once and not retried', async () => {
  const calls = fakeFetch(stall);
  const controller = new AbortController();
  const reading = synthesize({ engine: 'gemini', gemini: { apiKey: 'k', model: 'gemini-3.8-flash-tts', voice: 'Kore' } }, 'Hello.', { signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(reading, (error) => error.cancelled === true);
  assert.equal(calls.length, 1);
});

test('Cancelling: a synthesis cancelled before it starts sends no request', async () => {
  const calls = fakeFetch(() => mp3());
  await assert.rejects(synthesize(openai, 'Hello.', { signal: AbortSignal.abort() }), (error) => error.cancelled === true);
  await assert.rejects(synthesize(localServer(), 'Hello.', { signal: AbortSignal.abort() }), (error) => error.cancelled === true);
  assert.equal(calls.length, 0);
});

test('Cancelling: an OpenAI Realtime session is closed, and no new key is bought', async () => {
  const calls = keyFetch();
  const ws = fakeWebSocket(); // connects, then silence
  const controller = new AbortController();
  try {
    const reading = synthesize(realtime(), 'Hello.', { signal: controller.signal });
    await tick();
    await tick();
    assert.equal(ws.sockets.length, 1);
    controller.abort();
    await assert.rejects(reading, (error) => error.cancelled === true);
    assert.equal(ws.sockets[0].readyState, 3, 'the session is closed');
    assert.equal(calls.length, 1);
    assert.equal(ws.sockets.length, 1, 'no new session');
  } finally {
    ws.restore();
  }
});

// --- What failed tries cost, for usage (see usage.js) ------------------------------------------------

test('Usage: every failed try is reported, and an answer cut off partway says it had started', async (t) => {
  let n = 0;
  fakeFetch((url, init) => (n++ === 0 ? new Response('Bad gateway', { status: 502 }) : n === 2 ? stallMidBody(url, init) : mp3()));
  const failed = [];
  const blob = await withClock(t, () => synthesize(openai, 'Hello.', { onAttemptFailed: (error) => failed.push(error) }));
  assert.equal(blob.size, 3);
  assert.equal(failed.length, 2);
  assert.equal(failed[0].status, 502);
  assert.ok(!failed[0].responseStarted, 'an error answer made no audio');
  assert.equal(failed[1].responseStarted, true, 'a successful answer that stopped partway was made in full');
});

test('Usage: a failure that ends the synthesis is reported too', async () => {
  fakeFetch(() => new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401 }));
  const failed = [];
  await assert.rejects(synthesize(openai, 'Hello.', { onAttemptFailed: (error) => failed.push(error) }), /OpenAI 401/);
  assert.equal(failed.length, 1);
});

test('Usage: a Realtime session that drops after sending audio reports the audio it had sent', async (t) => {
  keyFetch();
  const ws = fakeWebSocket((socket, index) => {
    socket.receive({ type: 'session.created' });
    socket.receive({ type: 'session.updated' });
    // 0.5 s of 24 kHz 16-bit audio, then the first session drops; the second finishes.
    socket.receive({ type: 'response.output_audio.delta', delta: btoa(String.fromCharCode(...new Uint8Array(24000))) });
    if (index === 0) socket.close();
    else socket.receive({ type: 'response.done', response: { status: 'completed' } });
  });
  try {
    const failed = [];
    await withClock(t, () => synthesize(realtime(), 'Hello.', { onAttemptFailed: (error) => failed.push(error) }));
    assert.equal(failed.length, 1);
    assert.equal(failed[0].billedMs, 500);
  } finally {
    ws.restore();
  }
});
