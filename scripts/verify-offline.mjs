// Checks the packaged extension offline in a real Chrome (not part of `npm test`), through Narro's
// ordinary speak path: an extension page sends `speak` to the service worker, which hands the
// sentence to the offscreen player, which synthesizes it with engines.js and the local worker and
// plays it. Meant for Chrome for Testing 116 (Narro's minimum) and current, e.g. from
// `npx @puppeteer/browsers install chrome@116.0.5845.96 --path <dir>`.
//   node scripts/verify-offline.mjs --chrome <chrome executable> --work <dir> [--dist <dir>] [--prime] [--asr] [--english]
// The build in --dist (default dist/) is copied to <work>/extension; Chrome's profile is
// <work>/profile. The extension's ID comes from its path, so its cached model files stay usable
// between runs, and between builds tested in the same <work>. With --prime, Chrome first runs
// online to download and cache the model files the checks use (Narro verifies each against its pin).
// Then, with every host name unresolvable (so nothing can be downloaded):
// - in one browser, Kitten TTS 2 Mini in Japanese (two texts) and German, Nano in English, Piper in
//   French; and the Nano asked for Japanese must refuse (asked of the worker directly: through the
//   speak path, saved settings with a language the model lacks are read as English, kitten2.js);
// - the Japanese dictionary damaged three ways in the copy (a flipped byte, a truncated file,
//   altered content gzipped again), each in a new browser: Japanese must refuse, naming the file,
//   and German must still speak;
// - with --english, instead: each English voice (Kokoro US and British, Piper US and British, Kitten
//   TTS Nano 0.8, Kitten TTS 2 Nano and Mini) reads ENGLISH, each voice in a new browser, so its
//   first sentence is a cold start (model from the cache, eSpeak NG loaded).
// Every clip's SHA-256, length and time to start playing go to <work>/clips/<english|languages>-
// <build>.json, for comparing builds.
// Each clip is the WAV the offscreen player plays, taken as it's made, and written to <work>/clips
// under its build's name; with --asr, Whisper (small, through Transformers.js) transcribes them.
// Each session first checks that the Cache API can be written. On Windows, Chrome (116 and 155 alike)
// can't write it when the profile's path is long: its cache files sit 133 characters below the
// profile directory, and past Windows' 259-character limit writes fail ("Entry already exists", or
// an internal error when even the cache's directory is too deep). So <work> must be short (at most
// 118 characters).
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const chrome = option('--chrome');
const work = option('--work') && resolve(option('--work'));
const dist = resolve(option('--dist') ?? 'dist');
const english = args.includes('--english');
if (!chrome || !work) {
  console.error('usage: node scripts/verify-offline.mjs --chrome <chrome executable> --work <dir> [--dist <dir>] [--prime] [--asr] [--english]');
  process.exit(2);
}
const extension = join(work, 'extension');
const profile = join(work, 'profile');
const clips = join(work, 'clips');
if (!existsSync(join(dist, 'japanese/sys.dic.gz'))) throw new Error('build Narro first (npm run build)');
// e.g. <profile>\Default\Service Worker\CacheStorage\<40 hex>\<uuid>\<16 hex>_0
const CACHE_DEPTH = '\\Default\\Service Worker\\CacheStorage\\'.length + 40 + 1 + 36 + 1 + 18;
if (process.platform === 'win32' && profile.length + CACHE_DEPTH > 259) {
  console.error(`--work is too long for Chrome's cache files on Windows (${work.length} characters; at most ${259 - CACHE_DEPTH - '\\profile'.length})`);
  process.exit(2);
}
mkdirSync(work, { recursive: true });
const marker = join(work, '.narro-offline-test');
if (!existsSync(marker)) {
  if (readdirSync(work).length) throw new Error('--work needs an empty folder or one created by this test.');
  writeFileSync(marker, 'Narro offline verification\n', { flag: 'wx' });
}
if (existsSync(extension)) rmSync(extension, { recursive: true });
cpSync(dist, extension, { recursive: true });
mkdirSync(clips, { recursive: true });
// Which build this is, for the English record: its local worker's hash.
const build = createHash('sha256').update(readFileSync(join(extension, 'local-worker.js'))).digest('hex').slice(0, 12);

// A request: the speech settings to read `text` with (engine, then that engine's settings).
const say = (engine, options, text) => ({ engine, options: { device: 'wasm', ...options }, text });
const mini = (language, voice, text) => say('kitten', { model: 'kitten-2-mini', language, weights: 'int4', voice }, text);
const REQUESTS = {
  ja: mini('ja', 'yuki', 'おはようございます。今日はとても天気がいいので、午後は公園へ散歩に行きます。'),
  'ja-short': mini('ja', 'yuki', '東京は日本の首都です。'),
  de: mini('de', 'lena', 'Guten Tag! Das Wetter ist heute schön.'),
  en: say('kitten', { model: 'kitten-2-nano', language: 'en', weights: 'int4', voice: 'eleanor' }, 'Hello there, this is a short test.'),
  'piper-fr': say('piper', { voice: 'fr_FR-siwis-medium' }, "Bonjour ! Aujourd'hui il fait très beau."),
  'nano-ja': { ...say('kitten', { model: 'kitten-2-nano', language: 'ja', weights: 'int4', voice: 'x' }, 'こんにちは'), direct: true },
};
const LANGUAGE = { ja: 'ja', 'ja-short': 'ja', de: 'de', en: 'en', 'piper-fr': 'fr' };

// English: sentences with and without the vowel of "hoarse" (eSpeak NG's US English now gives it as
// in "horse", see src/espeak-phonemizer.js), numbers, symbols, a heteronym, and Kokoro's own name.
const ENGLISH = [
  'The quick brown fox jumps over the lazy dog.',
  'Four more doors opened before the storm reached the shore.',
  'Kokoro reads this page aloud, one sentence at a time.',
  'On Monday, 12 May 2025, it cost $3.50 at 10:30 a.m.',
  'I read the book yesterday, and I will read it again tomorrow.',
  'Please report the score of the sport to the board.',
];
const ENGLISH_VOICES = {
  'kokoro-us': ['kokoro', { voice: 'af_heart' }],
  'kokoro-gb': ['kokoro', { voice: 'bf_emma' }],
  'piper-us': ['piper', { voice: 'en_US-lessac-medium' }],
  'piper-gb': ['piper', { voice: 'en_GB-alba-medium' }],
  'kitten-0.8': ['kitten', { model: 'nano-0.8', voice: 'Jasper' }],
  'kitten-2-nano': ['kitten', { model: 'kitten-2-nano', language: 'en', weights: 'int8', voice: 'eleanor' }],
  'kitten-2-mini': ['kitten', { model: 'kitten-2-mini', language: 'en', weights: 'int4', voice: 'eleanor' }],
};
const englishRequests = (voice) => Object.fromEntries(ENGLISH.map((text, i) => [`${voice}-${i + 1}`, say(...ENGLISH_VOICES[voice], text)]));
Object.assign(REQUESTS, ...Object.keys(ENGLISH_VOICES).map(englishRequests));
for (const name of Object.keys(REQUESTS)) if (/^(kokoro|piper|kitten)-/.test(name) && !LANGUAGE[name]) LANGUAGE[name] = 'en';

let failed = false;
const fail = (message) => { failed = true; console.log(`  FAIL ${message}`); };
const heard = [];
const record = [];

// Kept in the offscreen document: every audio Blob it makes a URL for, i.e. each clip it plays.
function keepClips() {
  if (globalThis.narroClips) return;
  globalThis.narroClips = [];
  const createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    if (object instanceof Blob && object.type === 'audio/wav') globalThis.narroClips.push(object);
    return createObjectURL(object);
  };
}

// One browser session: `names` in turn through the speak path. Returns their results, or null when
// the profile's Cache API can't be written (nothing is run then).
async function session(label, names, { offline = true } = {}) {
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: true, userDataDir: profile, protocolTimeout: 600000,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio',
      ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND'] : [])],
  });
  // The offscreen player is made on the first sentence (a target with no URL, then offscreen.html),
  // long before its first clip; its clips are kept from the start.
  let player = null;
  const watch = (target) => {
    if (player || !target.url().endsWith('/offscreen.html')) return;
    player = target.asPage().then(async (page) => { await page.evaluate(keepClips); return page; });
  };
  browser.on('targetcreated', watch);
  browser.on('targetchanged', watch);
  const results = {};
  try {
    const sw = await browser.waitForTarget((t) => t.type() === 'service_worker' && t.url().startsWith('chrome-extension://'), { timeout: 30000 });
    const page = await browser.newPage();
    await page.goto(`chrome-extension://${new URL(sw.url()).host}/options.html`);
    // An opaque (no-cors) request succeeds whenever the host can be reached.
    const network = await page.evaluate(async () => fetch('https://huggingface.co/', { mode: 'no-cors', cache: 'no-store' }).then(() => 'online', () => 'offline'));
    console.log(`${label}: ${await browser.version()}, ${network}`);
    if (network !== (offline ? 'offline' : 'online')) fail(`${label}: the network should be ${offline ? 'unreachable' : 'reachable'}`);
    const writable = await page.evaluate(async () => {
      try {
        const cache = await caches.open('narro-verify');
        await cache.put('https://narro.invalid/check', new Response('ok'));
        return 'yes';
      } catch (error) {
        return String(error);
      } finally {
        await caches.delete('narro-verify').catch(() => {});
      }
    });
    if (writable !== 'yes') {
      console.log(`  the Cache API can't be written in this profile (${writable})`);
      return null;
    }
    for (const [i, name] of names.entries()) {
      const { engine, options, text, direct } = REQUESTS[name];
      if (direct) {
        const result = await page.evaluate(async ({ engine, options, text }) => {
          const worker = new Worker(chrome.runtime.getURL('local-worker.js'), { type: 'module' });
          const data = await new Promise((done) => {
            worker.onerror = (e) => done({ error: `worker error: ${e.message}` });
            worker.onmessage = ({ data }) => { if (data.type !== 'status') done(data); };
            worker.postMessage({ id: 1, engine, text, options, wasmPaths: chrome.runtime.getURL('ort/') });
          });
          worker.terminate();
          return data.error ? { error: data.error } : { seconds: data.samples.length / data.sampleRate };
        }, { engine, options, text });
        results[name] = result;
        console.log(`  ${name} (worker directly): ${result.error ? `refused: ${result.error}` : `${result.seconds.toFixed(2)} s of audio`}`);
        continue;
      }
      const before = player ? await (await player).evaluate(() => globalThis.narroClips.length) : 0;
      const event = await page.evaluate(async ({ engine, options, text, seq }) => {
        await chrome.storage.local.set({ settings: { engine, [engine]: options, fallbacks: [] } });
        const tabId = (await chrome.tabs.getCurrent()).id;
        const started = performance.now();
        return new Promise((resolve) => {
          const timer = setTimeout(() => finish({ event: 'timeout' }), 300000);
          function finish(result) {
            clearTimeout(timer);
            chrome.runtime.onMessage.removeListener(handle);
            resolve({ ...result, ms: Math.round(performance.now() - started) });
          }
          function handle(message) {
            if (message.type !== 'tts-event' || message.tabId !== tabId || message.seq !== seq) return;
            if (message.event === 'started') finish({ event: 'started' });
            if (message.event === 'error') finish({ event: 'error', error: message.message });
          }
          chrome.runtime.onMessage.addListener(handle);
          chrome.runtime.sendMessage({ type: 'speak', seq, text }).then(
            (reply) => { if (reply?.error) finish({ event: 'error', error: reply.error }); },
            (error) => finish({ event: 'error', error: error.message }),
          );
        });
      }, { engine, options, text, seq: i + 1 });
      if (event.event !== 'started') {
        results[name] = { error: event.error ?? event.event, ms: event.ms };
        console.log(`  ${name}: refused in ${event.ms} ms: ${results[name].error}`);
        continue;
      }
      const wav = player && await (await player).evaluate(async (from) => {
        const blob = globalThis.narroClips[globalThis.narroClips.length - 1];
        if (globalThis.narroClips.length <= from) return null;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let binary = '';
        for (let j = 0; j < bytes.length; j += 0x8000) binary += String.fromCharCode(...bytes.subarray(j, j + 0x8000));
        return btoa(binary);
      }, before);
      if (!wav) {
        results[name] = { error: 'the clip wasn\'t captured', ms: event.ms };
        console.log(`  ${name}: the clip wasn't captured`);
        continue;
      }
      const bytes = Buffer.from(wav, 'base64');
      const rate = bytes.readUInt32LE(24);
      const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset + 44, bytes.byteOffset + bytes.length));
      let sum = 0;
      for (const x of pcm) sum += (x / 32768) ** 2;
      const result = { ms: event.ms, seconds: pcm.length / rate, rms: Math.sqrt(sum / pcm.length), sha256: createHash('sha256').update(bytes).digest('hex') };
      results[name] = result;
      console.log(`  ${name}: ${result.seconds.toFixed(2)} s of audio, RMS ${result.rms.toFixed(3)}, playing after ${result.ms} ms`);
      const file = join(clips, `${build}-${label.replace(/[^\w.-]+/g, '_')}-${name}.wav`);
      writeFileSync(file, bytes);
      heard.push({ file, name, pcm, rate });
      record.push({ session: label, name, engine, options, text, cold: i === 0, ...result, file: basename(file) });
    }
    const cached = await page.evaluate(async () => Promise.all((await caches.keys()).map(async (name) => [name, (await (await caches.open(name)).keys()).length])));
    console.log(`  cached: ${cached.map(([name, n]) => `${name}: ${n} files`).join(', ') || 'nothing'}`);
    await page.close();
    // Online, what was downloaded must have been kept.
    if (!offline && cached.every(([, n]) => n === 0)) {
      console.log('  nothing downloaded was kept in the Cache API');
      return null;
    }
  } finally {
    await browser.close();
  }
  return results;
}

const spoke = (label, results, name) => {
  const r = results[name];
  if (!r || r.error) fail(`${label} ${name}: ${r?.error ?? 'no result'}`);
  else if (r.rms < 0.01 || r.seconds < 0.5) fail(`${label} ${name}: nearly silent or too short`);
};

// Every session but the first, online one is offline and must find what it needs in the cache.
async function offlineSession(label, names) {
  const results = await session(label, names);
  if (!results) {
    fail(`${label}: the profile's Cache API can't be written`);
    return {};
  }
  return results;
}

if (english) {
  const names = (voice) => Object.keys(englishRequests(voice));
  if (args.includes('--prime')) {
    for (const voice of Object.keys(ENGLISH_VOICES)) {
      const primed = await session(`prime ${voice} (online)`, names(voice).slice(0, 1), { offline: false });
      if (!primed) fail(`prime ${voice}: the profile's Cache API can't be written, or kept nothing`);
      else spoke('prime', primed, names(voice)[0]);
    }
  }
  for (const voice of Object.keys(ENGLISH_VOICES)) {
    const results = await offlineSession(`english ${voice}`, names(voice));
    for (const name of names(voice)) spoke('english', results, name);
  }
} else {
  if (args.includes('--prime')) {
    const primed = await session('prime (online)', ['ja', 'de', 'en', 'piper-fr'], { offline: false });
    if (!primed) fail("prime: the profile's Cache API can't be written, or kept nothing");
    else for (const name of ['ja', 'de', 'en', 'piper-fr']) spoke('prime', primed, name);
  }

  const offline = await offlineSession('offline', ['ja', 'ja-short', 'de', 'en', 'piper-fr', 'nano-ja']);
  for (const name of ['ja', 'ja-short', 'de', 'en', 'piper-fr']) spoke('offline', offline, name);
  if (!/can't speak "ja"/.test(offline['nano-ja']?.error ?? '')) fail('offline nano-ja: the Nano should refuse Japanese');

  const dictionary = join(extension, 'japanese');
  const DAMAGE = [
    ['flipped byte', 'matrix.bin.gz', (b) => { const c = Buffer.from(b); c[c.length >> 1] ^= 0x40; return c; }, /matrix\.bin isn't valid gzip/],
    ['truncated', 'sys.dic.gz', (b) => b.subarray(0, b.length >> 1), /sys\.dic isn't valid gzip/],
    ['altered content', 'matrix.bin.gz', (b) => { const raw = gunzipSync(b); raw[1000] ^= 1; return gzipSync(raw); }, /matrix\.bin doesn't match its checksum/],
  ];
  for (const [label, file, damage, expected] of DAMAGE) {
    const path = join(dictionary, file);
    const good = readFileSync(path);
    writeFileSync(path, damage(good));
    try {
      const results = await offlineSession(`damaged (${label})`, ['ja', 'de']);
      if (!expected.test(results.ja?.error ?? '')) fail(`damaged (${label}): Japanese should be refused with ${expected}`);
      spoke(`damaged (${label})`, results, 'de');
    } finally {
      writeFileSync(path, good);
    }
  }
}

const recordFile = join(clips, `${english ? 'english' : 'languages'}-${build}.json`);
const writeRecord = () => writeFileSync(recordFile, JSON.stringify({ build, chrome: basename(resolve(chrome, '..', '..')), clips: record }, null, 1));
writeRecord();
console.log(`record: ${recordFile}`);

if (args.includes('--asr')) {
  const { pipeline } = await import('@huggingface/transformers');
  const whisper = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', { dtype: 'q8' });
  for (const clip of heard) {
    const pcm = new Float32Array(Math.floor((clip.pcm.length * 16000) / clip.rate));
    for (let i = 0; i < pcm.length; i++) {
      const x = (i * clip.rate) / 16000;
      const j = Math.floor(x);
      const a = clip.pcm[j] / 32768;
      pcm[i] = a + (((clip.pcm[j + 1] ?? clip.pcm[j]) / 32768) - a) * (x - j);
    }
    const text = (await whisper(pcm, { language: LANGUAGE[clip.name], task: 'transcribe', chunk_length_s: 30 })).text.trim();
    console.log(`${basename(clip.file)}: Whisper heard "${text}" (said: "${REQUESTS[clip.name].text}")`);
    const entry = record.find((r) => r.file === basename(clip.file));
    if (entry) entry.heard = text;
  }
  writeRecord();
}

console.log(failed ? 'Some checks failed.' : 'All checks passed.');
process.exit(failed ? 1 : 0);
