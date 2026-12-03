// Checks the packaged extension offline in a real Chrome (not part of `npm test`): Kitten TTS 2 Mini
// in Japanese through the worker and the bundled dictionary, other voices beside it, and that a
// damaged dictionary is refused. Meant for Chrome for Testing 116 (Narro's minimum) and current, e.g.
// from `npx @puppeteer/browsers install chrome@116.0.5845.96 --path <dir>`.
//   node scripts/verify-offline.mjs --chrome <chrome executable> --work <dir> [--prime] [--asr]
// The build in dist/ is copied to <work>/extension; Chrome's profile is <work>/profile. The
// extension's ID comes from its path, so its cached model files stay usable between runs. With
// --prime, Chrome first runs once online to download and cache the model files the checks use
// (Narro verifies each against its pin). Then, with every host name unresolvable (so nothing can be
// downloaded):
// - each request in a new worker (a cold start): Mini in Japanese (two texts) and German, Nano in
//   English, Piper in French; the Nano asked for Japanese must refuse;
// - the dictionary damaged three ways in the copy (a flipped byte, a truncated file, altered content
//   gzipped again): Japanese must refuse, naming the file, and German must still speak.
// The clips are written to <work>/clips; with --asr, Whisper (small, through Transformers.js)
// transcribes them. The script starts local-worker.js itself, from the extension's options page,
// not through engines.js as Narro's offscreen document does.
// Each session first checks that the Cache API can be written. On Windows, Chrome (116 and 155 alike)
// can't write it when the profile's path is long: its cache files sit 133 characters below the
// profile directory, and past Windows' 259-character limit writes fail ("Entry already exists", or
// an internal error when even the cache's directory is too deep). So <work> must be short (at most
// 118 characters).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';
import { toWav } from '../src/engines.js';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const chrome = option('--chrome');
const work = option('--work') && resolve(option('--work'));
if (!chrome || !work) {
  console.error('usage: node scripts/verify-offline.mjs --chrome <chrome executable> --work <dir> [--prime] [--asr]');
  process.exit(2);
}
const extension = join(work, 'extension');
const profile = join(work, 'profile');
const clips = join(work, 'clips');
if (!existsSync('dist/japanese/sys.dic.gz')) throw new Error('build Narro first (npm run build)');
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
cpSync('dist', extension, { recursive: true });
mkdirSync(clips, { recursive: true });

const mini = (language, voice, text) => ({ engine: 'kitten', options: { model: 'kitten-2-mini', language, weights: 'int4', voice, device: 'wasm' }, text });
const REQUESTS = {
  ja: mini('ja', 'yuki', 'おはようございます。今日はとても天気がいいので、午後は公園へ散歩に行きます。'),
  'ja-short': mini('ja', 'yuki', '東京は日本の首都です。'),
  de: mini('de', 'lena', 'Guten Tag! Das Wetter ist heute schön.'),
  en: { engine: 'kitten', options: { model: 'kitten-2-nano', language: 'en', weights: 'int4', voice: 'eleanor', device: 'wasm' }, text: 'Hello there, this is a short test.' },
  'piper-fr': { engine: 'piper', options: { voice: 'fr_FR-siwis-medium', device: 'wasm' }, text: "Bonjour ! Aujourd'hui il fait très beau." },
  'nano-ja': { engine: 'kitten', options: { model: 'kitten-2-nano', language: 'ja', weights: 'int4', voice: 'x', device: 'wasm' }, text: 'こんにちは' },
};

let failed = false;
const fail = (message) => { failed = true; console.log(`  FAIL ${message}`); };
const heard = [];

// One browser session: `requests` in turn, each in a new worker. Returns their results, or null
// when the profile's Cache API can't be written (nothing is run then).
async function session(label, names, { offline = true } = {}) {
  const browser = await puppeteer.launch({
    executablePath: chrome, headless: true, userDataDir: profile,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND'] : [])],
  });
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
    for (const name of names) {
      const result = await page.evaluate(async ({ engine, options, text }) => {
        const worker = new Worker(chrome.runtime.getURL('local-worker.js'), { type: 'module' });
        const started = performance.now();
        const result = await new Promise((done) => {
          worker.onerror = (e) => done({ error: `worker error: ${e.message}` });
          worker.onmessage = ({ data }) => { if (data.type !== 'status') done(data); };
          worker.postMessage({ id: 1, engine, text, options, wasmPaths: chrome.runtime.getURL('ort/') });
        });
        const ms = Math.round(performance.now() - started);
        worker.terminate();
        if (result.error) return { error: result.error, ms };
        let sum = 0;
        for (const x of result.samples) sum += x * x;
        return { ms, seconds: result.samples.length / result.sampleRate, rms: Math.sqrt(sum / result.samples.length), sampleRate: result.sampleRate, samples: Array.from(result.samples) };
      }, REQUESTS[name]);
      results[name] = result;
      if (result.error) console.log(`  ${name}: refused in ${result.ms} ms: ${result.error}`);
      else {
        console.log(`  ${name}: ${result.seconds.toFixed(2)} s of audio, RMS ${result.rms.toFixed(3)}, in ${result.ms} ms`);
        const file = join(clips, `${label}-${name}.wav`);
        writeFileSync(file, new Uint8Array(await toWav(Float32Array.from(result.samples), result.sampleRate).arrayBuffer()));
        heard.push({ file, name, samples: result.samples, rate: result.sampleRate });
      }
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

if (args.includes('--prime')) {
  const primed = await session('prime (online)', ['ja', 'de', 'en', 'piper-fr'], { offline: false });
  if (!primed) fail("prime: the profile's Cache API can't be written, or kept nothing");
  else for (const name of ['ja', 'de', 'en', 'piper-fr']) spoke('prime', primed, name);
}

// Every session from here on is offline and must find what it needs in the cache.
async function offlineSession(label, names) {
  const results = await session(label, names);
  if (!results) {
    fail(`${label}: the profile's Cache API can't be written`);
    return {};
  }
  return results;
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

if (args.includes('--asr')) {
  const { pipeline } = await import('@huggingface/transformers');
  const whisper = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', { dtype: 'q8' });
  const LANGUAGE = { ja: 'ja', 'ja-short': 'ja', de: 'de', en: 'en', 'piper-fr': 'fr' };
  for (const clip of heard) {
    const pcm = new Float32Array(Math.floor((clip.samples.length * 16000) / clip.rate));
    for (let i = 0; i < pcm.length; i++) {
      const x = (i * clip.rate) / 16000;
      const j = Math.floor(x);
      pcm[i] = clip.samples[j] + ((clip.samples[j + 1] ?? clip.samples[j]) - clip.samples[j]) * (x - j);
    }
    const text = (await whisper(pcm, { language: LANGUAGE[clip.name], task: 'transcribe', chunk_length_s: 30 })).text.trim();
    console.log(`${clip.file.split(/[\\/]/).pop()}: Whisper heard "${text}" (said: "${REQUESTS[clip.name].text}")`);
  }
}

console.log(failed ? 'Some checks failed.' : 'All checks passed.');
process.exit(failed ? 1 : 0);
