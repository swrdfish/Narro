import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originsFor, ENGINE_ORIGINS } from '../src/settings.js';
import { testSpeech, TEST_SENTENCE } from '../src/engines.js';
import { startMockServer } from '../scripts/mock-speech-server.mjs';

// --- The access a server needs -------------------------------------------------------------------

const local = (baseUrl) => ({ engine: 'localServer', localServer: { baseUrl } });

test("a local server needs access to its address's host, on any port", () => {
  assert.deepEqual(originsFor(local('http://localhost:8880/v1')), ['http://localhost/*']);
  assert.deepEqual(originsFor(local('http://192.168.1.20:8880/v1')), ['http://192.168.1.20/*']);
  assert.deepEqual(originsFor(local('https://tts.example.ts.net/v1/')), ['https://tts.example.ts.net/*']);
  assert.deepEqual(originsFor(local('http://Mac-Studio.local:8000')), ['http://mac-studio.local/*'], 'host names are lower case');
});

test('an address that is not http:// or https:// asks for no access, rather than an empty list', () => {
  for (const address of ['', 'localhost:8880', 'not a url', 'ftp://host/v1', 'file:///C:/x']) {
    assert.equal(originsFor(local(address)), null, JSON.stringify(address));
  }
  assert.equal(originsFor({ engine: 'localServer' }), null);
});

test('other engines need their fixed access, or none', () => {
  assert.deepEqual(originsFor({ engine: 'openai' }), ENGINE_ORIGINS.openai);
  assert.deepEqual(originsFor({ engine: 'localServer', localServer: { baseUrl: 'http://x:1/v1' } }, 'gemini'), ENGINE_ORIGINS.gemini);
  assert.equal(originsFor({ engine: 'kokoro' }), null);
  assert.equal(originsFor(undefined), null);
});

// --- The Test button, against a stand-in server ----------------------------------------------------

const fields = (url, overrides = {}) => ({ baseUrl: url, apiKey: '', model: 'kokoro', voice: 'af_heart', ...overrides });

test('a working server: reached, then speaks the test sentence once with the model and voice', async () => {
  const mock = await startMockServer();
  try {
    const stages = [];
    const audio = await testSpeech(fields(`${mock.url}/`), { onStage: (stage) => stages.push(stage) });
    assert.ok(audio.size > 44, 'a WAV with sound');
    assert.deepEqual(stages, ['reaching', 'speaking']);
    assert.deepEqual(mock.requests.map((r) => `${r.method} ${r.path}`), ['GET /v1/models', 'POST /v1/audio/speech']);
    assert.ok(TEST_SENTENCE.length > 10);
  } finally {
    await mock.close();
  }
});

test("a wrong voice or model shows the server's own message, after one attempt", async () => {
  const mock = await startMockServer();
  try {
    await assert.rejects(testSpeech(fields(mock.url, { voice: 'af_nobody' })), { message: "Local server 400: Voice 'af_nobody' not found" });
    await assert.rejects(testSpeech(fields(mock.url, { model: 'tts-9' })), { message: "Local server 400: Model 'tts-9' not found" });
    assert.equal(mock.requests.filter((r) => r.path === '/v1/audio/speech').length, 2, 'no retries');
  } finally {
    await mock.close();
  }
});

test('a server that needs a key gets it, and says so without one', async () => {
  const mock = await startMockServer({ key: 'local-secret' });
  try {
    await assert.rejects(testSpeech(fields(mock.url)), { message: 'Local server 401: Invalid API key' });
    assert.ok((await testSpeech(fields(mock.url, { apiKey: 'local-secret' }))).size > 44);
    assert.ok(mock.requests.slice(-2).every((r) => r.auth === 'Bearer local-secret'));
  } finally {
    await mock.close();
  }
});

test('a server without /models still counts as reached', async () => {
  const mock = await startMockServer();
  try {
    // Under /missing the mock answers 404 for /models too: that's an answer, so the test goes on to
    // ask for speech, and reports what the server said to that.
    const stages = [];
    await assert.rejects(testSpeech(fields(`${mock.url}/missing`), { onStage: (stage) => stages.push(stage) }), /^Error: Local server 404: Not Found$/);
    assert.deepEqual(stages, ['reaching', 'speaking']);
  } finally {
    await mock.close();
  }
});

test("an address where nothing answers says it couldn't reach it", async () => {
  const mock = await startMockServer();
  const { url } = mock;
  await mock.close(); // nothing listens there now
  await assert.rejects(testSpeech(fields(url)), /^Error: Local server: couldn't reach 127\.0\.0\.1:\d+ \(/);
});

test('an address without http:// or https:// is refused before anything is sent', async () => {
  await assert.rejects(testSpeech(fields('localhost:8880/v1')), /enter an address starting with http:\/\/ or https:\/\//);
});

test('Cancel stops a slow sample at once', async () => {
  const mock = await startMockServer({ delay: 5000 });
  try {
    const controller = new AbortController();
    const started = Date.now();
    const pending = testSpeech(fields(mock.url), {
      signal: controller.signal,
      onStage: (stage) => stage === 'speaking' && setTimeout(() => controller.abort(), 100),
    });
    await assert.rejects(pending, (error) => error.cancelled === true && /cancelled/.test(error.message));
    assert.ok(Date.now() - started < 3000, 'without waiting for the server');
  } finally {
    await mock.close();
  }
});

test('a sample that takes longer than allowed times out, without a retry', async () => {
  const mock = await startMockServer({ delay: 2000 });
  try {
    await assert.rejects(testSpeech(fields(mock.url), { timeouts: { response: 300, idle: 300 } }), /no response for 0 seconds/);
    assert.equal(mock.requests.filter((r) => r.path === '/v1/audio/speech').length, 1);
  } finally {
    await mock.close();
  }
});
