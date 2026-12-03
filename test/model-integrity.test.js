import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createVerifiedFetch, resolvePin, pinnedUrl, CACHE_NAME, LEGACY_CACHES } from '../src/model-integrity.js';
import { KOKORO_VOICES, SUPERTONIC_VOICES, DEFAULT_SETTINGS } from '../src/settings.js';
import { KITTEN_REPO } from '../src/kitten.js';

const PINS = JSON.parse(readFileSync(new URL('../src/model-pins.json', import.meta.url), 'utf8'));
const MODELS = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));

// --- A tiny pinned repository, with a network and a Cache API to match --------------------------

const REV = 'a'.repeat(40);
const good = new TextEncoder().encode('the pinned bytes');
const evil = new TextEncoder().encode('tampered  bytes!'); // same length, different content
const hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pins = {
  repos: {
    'org/model': {
      revision: REV,
      files: { 'onnx/model.onnx': { sha256: hex(good), size: good.length } },
      absent: ['preprocessor_config.json'],
    },
  },
};
const MAIN_URL = 'https://huggingface.co/org/model/resolve/main/onnx/model.onnx';
const PINNED_URL = `https://huggingface.co/org/model/resolve/${REV}/onnx/model.onnx`;

function fakeCaches(initial = {}) {
  const stores = new Map();
  const store = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      match: async (url) => (map.has(url) ? new Response(map.get(url)) : undefined),
      put: async (url, response) => { map.set(url, new Uint8Array(await response.arrayBuffer())); },
      delete: async (url) => map.delete(url),
    };
  };
  for (const [name, entries] of Object.entries(initial)) {
    stores.set(name, new Map(Object.entries(entries)));
  }
  return {
    stores,
    has: async (name) => stores.has(name),
    open: async (name) => store(name),
    entry: (name, url) => stores.get(name)?.get(url),
  };
}

function fakeNetwork(bodies) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(String(url));
    const body = bodies[String(url)];
    if (!body) return new Response(null, { status: 404 });
    return new Response(body, { headers: { 'content-length': String(body.length) } });
  };
  return { fetch, calls };
}

const bytesOf = async (response) => new Uint8Array(await response.arrayBuffer());

test('a "main" URL is downloaded from the pinned commit, verified, and cached', async () => {
  const net = fakeNetwork({ [PINNED_URL]: good });
  const caches = fakeCaches();
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches });
  assert.deepEqual(await bytesOf(await fetch(MAIN_URL)), good);
  assert.deepEqual(net.calls, [PINNED_URL]);
  assert.deepEqual(caches.entry(CACHE_NAME, PINNED_URL), good);
});

test('downloaded bytes that do not match the pin are refused and never cached', async () => {
  const net = fakeNetwork({ [PINNED_URL]: evil });
  const caches = fakeCaches();
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches });
  await assert.rejects(fetch(MAIN_URL), { code: 'model-integrity' });
  assert.equal(caches.entry(CACHE_NAME, PINNED_URL), undefined);
  assert.equal(net.calls.length, 1, 'no retry after a bad download');
});

test('integrity uses the decoded size when the transfer was compressed', async () => {
  const fetch = createVerifiedFetch({
    pins, caches: fakeCaches(),
    fetch: async () => new Response(good, { headers: { 'content-encoding': 'gzip', 'content-length': '36' } }),
  });
  assert.deepEqual(await bytesOf(await fetch(PINNED_URL)), good);
});

test('a download longer than the pinned size is cut off and refused', async () => {
  const long = new Uint8Array(good.length + 10);
  const fetch = createVerifiedFetch({
    pins,
    caches: fakeCaches(),
    fetch: async () => new Response(new ReadableStream({ start(c) { c.enqueue(long); c.close(); } })),
  });
  await assert.rejects(fetch(PINNED_URL), { code: 'model-integrity' });
});

test('a verified cached copy is used without the network', async () => {
  const net = fakeNetwork({});
  const caches = fakeCaches({ [CACHE_NAME]: { [PINNED_URL]: good } });
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches });
  assert.deepEqual(await bytesOf(await fetch(MAIN_URL)), good);
  assert.equal(net.calls.length, 0);
});

test('a matching legacy voice stays available offline when the new cache cannot open', async () => {
  const name = 'kokoro-voices';
  const caches = fakeCaches({ [name]: { [MAIN_URL]: good } });
  const open = caches.open;
  caches.open = async (key) => {
    if (key === CACHE_NAME) throw new Error('storage unavailable');
    return open(key);
  };
  const net = fakeNetwork({});
  const fetch = createVerifiedFetch({ pins, caches, fetch: net.fetch });
  assert.deepEqual(await bytesOf(await fetch(MAIN_URL)), good);
  assert.deepEqual(caches.entry(name, MAIN_URL), good);
  assert.deepEqual(net.calls, []);
});

test('an unreadable cache entry does not prevent a verified download when eviction also fails', async () => {
  const caches = fakeCaches();
  const open = caches.open;
  caches.open = async (key) => ({
    ...await open(key),
    match: async () => ({ arrayBuffer: async () => { throw new Error('read failed'); } }),
    delete: async () => { throw new Error('read-only'); },
  });
  const net = fakeNetwork({ [PINNED_URL]: good });
  const fetch = createVerifiedFetch({ pins, caches, fetch: net.fetch });
  assert.deepEqual(await bytesOf(await fetch(MAIN_URL)), good);
  assert.deepEqual(net.calls, [PINNED_URL]);
  assert.deepEqual(caches.entry(CACHE_NAME, PINNED_URL), good);
});

test('a cached copy that no longer matches is evicted and downloaded again, once', async () => {
  const net = fakeNetwork({ [PINNED_URL]: good });
  const caches = fakeCaches({ [CACHE_NAME]: { [PINNED_URL]: evil } });
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches });
  assert.deepEqual(await bytesOf(await fetch(MAIN_URL)), good);
  assert.equal(net.calls.length, 1);
  assert.deepEqual(caches.entry(CACHE_NAME, PINNED_URL), good, 'the bad copy was replaced');
});

test('a bad cached copy and a bad download fail closed after one download', async () => {
  const net = fakeNetwork({ [PINNED_URL]: evil });
  const caches = fakeCaches({ [CACHE_NAME]: { [PINNED_URL]: evil } });
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches });
  await assert.rejects(fetch(MAIN_URL), { code: 'model-integrity' });
  assert.equal(net.calls.length, 1);
  assert.equal(caches.entry(CACHE_NAME, PINNED_URL), undefined, 'the bad copy is gone');
});

test('older caches are used only when they match, and are emptied either way', async () => {
  const [first, second] = LEGACY_CACHES;
  const net = fakeNetwork({ [PINNED_URL]: good });
  const caches = fakeCaches({ [first]: { [MAIN_URL]: good } });
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches });
  assert.deepEqual(await bytesOf(await fetch(MAIN_URL)), good);
  assert.equal(net.calls.length, 0, 'a matching older copy is adopted');
  assert.equal(caches.entry(first, MAIN_URL), undefined);
  assert.deepEqual(caches.entry(CACHE_NAME, PINNED_URL), good);

  const net2 = fakeNetwork({ [PINNED_URL]: good });
  const caches2 = fakeCaches({ [second]: { [MAIN_URL]: evil } });
  const fetch2 = createVerifiedFetch({ pins, fetch: net2.fetch, caches: caches2 });
  assert.deepEqual(await bytesOf(await fetch2(MAIN_URL)), good);
  assert.equal(net2.calls.length, 1, 'a mismatching older copy is downloaded instead');
  assert.equal(caches2.entry(second, MAIN_URL), undefined, 'and dropped');
});

test('files the pins do not list are refused without touching the network', async () => {
  const net = fakeNetwork({});
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches: fakeCaches() });
  for (const url of [
    'https://huggingface.co/org/model/resolve/main/onnx/model_fp16.onnx', // not pinned
    `https://huggingface.co/org/model/resolve/${'b'.repeat(40)}/onnx/model.onnx`, // another commit
    'https://huggingface.co/org/model/resolve/v2/onnx/model.onnx', // a tag
    'https://huggingface.co/other/repo/resolve/main/model.onnx', // another repository
    'http://huggingface.co/org/model/resolve/main/onnx/model.onnx', // not https
    'https://example.com/model.onnx', // another host
  ]) {
    await assert.rejects(fetch(url), { code: 'model-integrity' }, url);
  }
  assert.equal(net.calls.length, 0);
});

test('a file the pinned commit lacks gets a local 404; the extension\'s own files pass through', async () => {
  const net = fakeNetwork({ 'chrome-extension://narro/ort/ort.wasm': good });
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches: fakeCaches(), isLocal: (url) => url.startsWith('chrome-extension://narro/') });
  assert.equal((await fetch('https://huggingface.co/org/model/resolve/main/preprocessor_config.json')).status, 404);
  assert.deepEqual(await bytesOf(await fetch('chrome-extension://narro/ort/ort.wasm')), good);
  assert.deepEqual(net.calls, ['chrome-extension://narro/ort/ort.wasm']);
});

test('requests for one file at once share one download', async () => {
  const net = fakeNetwork({ [PINNED_URL]: good });
  const fetch = createVerifiedFetch({ pins, fetch: net.fetch, caches: fakeCaches() });
  const [a, b] = await Promise.all([fetch(MAIN_URL), fetch(PINNED_URL)]);
  assert.deepEqual(await bytesOf(a), good);
  assert.deepEqual(await bytesOf(b), good);
  assert.equal(net.calls.length, 1);
});

// --- The real pins ---------------------------------------------------------------------------------

test('every repository is pinned to a full commit id, with a SHA-256 and size for each file', () => {
  for (const [repo, spec] of Object.entries(PINS.repos)) {
    assert.match(spec.revision, /^[0-9a-f]{40}$/, repo);
    for (const [path, entry] of Object.entries(spec.files)) {
      assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${repo}/${path}`);
      assert.ok(Number.isInteger(entry.size) && entry.size > 0, `${repo}/${path}`);
    }
  }
});

function piperPath(name) {
  const parts = name.split('-');
  return `${parts[0].split('_')[0]}/${parts[0]}/${parts.slice(1, -1).join('-')}/${parts.at(-1)}/${name}`;
}

test('every voice and model file Narro can ask for is pinned', () => {
  const has = (repo, path) => assert.ok(resolvePin(PINS, `https://huggingface.co/${repo}/resolve/main/${path}`)?.entry, `${repo}/${path}`);
  const kokoro = 'onnx-community/Kokoro-82M-v1.0-ONNX';
  for (const path of ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model.onnx', 'onnx/model_quantized.onnx']) has(kokoro, path);
  for (const voice of Object.keys(KOKORO_VOICES)) has(kokoro, `voices/${voice}.bin`);

  const supertonic = 'onnx-community/Supertonic-TTS-2-ONNX';
  for (const path of ['config.json', 'tokenizer.json', 'tokenizer_config.json']) has(supertonic, path);
  for (const part of ['text_encoder', 'latent_denoiser', 'voice_decoder']) {
    has(supertonic, `onnx/${part}.onnx`);
    has(supertonic, `onnx/${part}.onnx_data`);
  }
  for (const voice of Object.keys(SUPERTONIC_VOICES)) has(supertonic, `voices/${voice}.bin`);
  assert.equal(resolvePin(PINS, `https://huggingface.co/${supertonic}/resolve/main/preprocessor_config.json`).absent, true);

  for (const voice of Object.keys(MODELS.piper)) {
    has('rhasspy/piper-voices', `${piperPath(voice)}.onnx`);
    has('rhasspy/piper-voices', `${piperPath(voice)}.onnx.json`);
  }
  assert.ok(DEFAULT_SETTINGS.piper.voice in MODELS.piper);

  has(KITTEN_REPO, 'kitten_tts_nano_v0_8.onnx');
  has(KITTEN_REPO, 'voices.npz');
  assert.match(pinnedUrl(PINS, KITTEN_REPO, 'voices.npz'), new RegExp(`/resolve/${PINS.repos[KITTEN_REPO].revision}/voices\\.npz$`));
});

test('the worker downloads only through the verified fetch, with the libraries\' caches off', () => {
  const worker = readFileSync(new URL('../src/local-worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(worker, /resolve\/main/, 'no unpinned URLs');
  assert.doesNotMatch(worker, /caches\.open\(/, 'no cache read that skips verification');
  assert.match(worker, /return await verifiedFetch\(input, init\)/);
  assert.match(worker, /useBrowserCache = false/);
  assert.match(worker, /defineProperty\(self, 'caches'/);
});
