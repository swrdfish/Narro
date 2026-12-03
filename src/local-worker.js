// Runs the in-browser voices (Kokoro, Supertonic, Piper, Kitten) off the main thread, so generation never
// blocks playback or pause/stop. One model is kept loaded at a time.
import { KokoroTTS, env as kokoroEnv } from 'kokoro-js';
import { pipeline, env as transformersEnv } from '@huggingface/transformers';
import * as ort from 'onnxruntime-web';
import { workerQueue } from './local-host.js';
import { downloadProgress } from './progress.js';
import { KITTEN_REPO, KITTEN_SAMPLE_RATE, KITTEN_TRIM_SAMPLES, KITTEN_VOICE_IDS, kittenChunks, kittenSpeed, kittenStyle, kittenTokens, readNpz } from './kitten.js';
import { KITTEN2_MODELS, isKitten2, joinKitten2, kitten2Files, kitten2Frontend, kitten2Languages, kitten2Pins, kitten2Style, kitten2Tokens, trimKitten2 } from './kitten2.js';
import { createVerifiedFetch, pinnedUrl, NO_CACHE } from './model-integrity.js';
import MODEL_PINS from './model-pins.json';
import { espeakNg as allLanguagesEspeak, phonemize } from './espeak-phonemizer.js';
import { plainPhonemes, punctuatedPhonemes } from './espeak-g2p.js';
import { loadJapanese } from './japanese-dictionary.js';

// The generated pins, plus Kitten TTS 2's from its catalog (the same SHA-256 and size checks).
const PINS = { ...MODEL_PINS, repos: { ...MODEL_PINS.repos, ...kitten2Pins() } };

const ENGINE_NAMES = { kokoro: 'Kokoro', supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS' };

// Keep chrome://extensions → Errors for real problems. ONNX Runtime warns, for example, when a few
// model nodes run on the CPU under WebGPU (expected, "to improve perf"), and Transformers.js warns
// when a download has no Content-Length header (it grows its buffer instead). Neither affects speech.
ort.env.logLevel = 'error';
const consoleWarn = console.warn.bind(console);
console.warn = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('Unable to determine content-length')) return;
  consoleWarn(...args);
};

const status = (text) => postMessage({ type: 'status', status: text });

// Every model file comes from its pinned upstream commit and is checked against its SHA-256 before
// anything parses it (see model-integrity.js). The libraries fetch with the global fetch(), so it's
// replaced here; their own caches are switched off or given a cache that holds nothing, so a cached
// copy can't skip the check (the verified fetch keeps its own cache, and checks it too).
let reportProgress = null; // the download progress of the model being loaded
const verifiedFetch = createVerifiedFetch({
  pins: PINS,
  fetch: self.fetch.bind(self),
  caches: self.caches,
  isLocal: (url) => new URL(url, self.location.href).origin === self.location.origin,
  onProgress: (event) => reportProgress?.(event),
});
// A failed external-data download can leave Transformers.js's model promise pending. Propagate
// that download failure to the matching model load even when the library loses the rejection.
let rejectLoad;
self.fetch = async (input, init) => {
  const fail = rejectLoad;
  try {
    return await verifiedFetch(input, init);
  } catch (error) {
    fail?.(error);
    throw error;
  }
};
Object.defineProperty(self, 'caches', { configurable: true, value: { open: async () => NO_CACHE, has: async () => false, delete: async () => false, keys: async () => [], match: async () => undefined } });
transformersEnv.useBrowserCache = false;
transformersEnv.useCustomCache = false;
transformersEnv.allowLocalModels = false;

const verifiedBytes = async (url) => (await verifiedFetch(url)).arrayBuffer();

async function useWebGpu(device) {
  return device === 'webgpu' || (device === 'auto' && 'gpu' in navigator && !!(await navigator.gpu.requestAdapter()));
}

const progressReporter = (label) => downloadProgress(label, status);

// Loads a model with `label`'s download progress reported.
async function withProgress(label, load) {
  reportProgress = progressReporter(label);
  const downloadFailed = new Promise((_, reject) => { rejectLoad = reject; });
  try {
    return await Promise.race([load(), downloadFailed]);
  } finally {
    rejectLoad = null;
    reportProgress = null;
  }
}

// --- Kokoro ---------------------------------------------------------------------------------------

async function loadKokoro({ device }) {
  const gpu = await useWebGpu(device);
  const tts = await withProgress('Kokoro model', () => KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
    // q8 is fastest on CPU; WebGPU needs fp32 for correct output.
    dtype: gpu ? 'fp32' : 'q8',
    device: gpu ? 'webgpu' : 'wasm',
  }));
  return async (text, { voice }) => {
    const audio = await tts.generate(text, { voice });
    return { samples: audio.audio, sampleRate: audio.sampling_rate };
  };
}

// --- Supertonic (Supertone, via the Transformers.js text-to-speech pipeline) ---------------------

const SUPERTONIC = 'onnx-community/Supertonic-TTS-2-ONNX';

async function loadSupertonic({ device }) {
  const gpu = await useWebGpu(device);
  const tts = await withProgress('Supertonic model', () => pipeline('text-to-speech', SUPERTONIC, {
    dtype: 'fp32',
    device: gpu ? 'webgpu' : 'wasm',
  }));
  return async (text, { voice, language }) => {
    const out = await tts(`<${language}>${text}</${language}>`, {
      speaker_embeddings: pinnedUrl(PINS, SUPERTONIC, `voices/${voice}.bin`),
      num_inference_steps: 5, // the model card's recommended quality/speed balance
      speed: 1, // playback speed is applied by the player
    });
    return { samples: out.audio, sampleRate: out.sampling_rate };
  };
}

// --- Piper (rhasspy/piper voices: espeak phonemes → VITS model) ----------------------------------

const PIPER_VOICES = 'rhasspy/piper-voices';

// "en_US-lessac-medium" → "en/en_US/lessac/medium/en_US-lessac-medium"
function piperPath(name) {
  const parts = name.split('-');
  const [lang, quality] = [parts[0], parts.at(-1)];
  const speaker = parts.slice(1, -1).join('-');
  return `${lang.split('_')[0]}/${lang}/${speaker}/${quality}/${name}`;
}

// eSpeak NG (espeak-phonemizer.js) gives the phonemes of every language but Japanese, English
// included (kokoro-js reaches it through phonemize() too). It's loaded once, while the first model
// that needs it loads (see needsEspeak below).

// Japanese for Kitten TTS 2 (japanese-dictionary.js): UniDic and misaki's word list, shipped with
// Narro in japanese/ and checked against their pins as they're read, then kept in memory until a
// model that isn't reading Japanese is loaded.
let japaneseG2P = null;
async function bundledFile(path) {
  const res = await fetch(new URL(path, import.meta.url));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.arrayBuffer();
}
function japanese() {
  if (!japaneseG2P) {
    status('Loading the Japanese dictionary, which takes a few seconds…');
    const pending = loadJapanese(bundledFile);
    japaneseG2P = pending;
    pending.catch(() => { if (japaneseG2P === pending) japaneseG2P = null; });
  }
  return japaneseG2P;
}

// eSpeak phonemes for Piper and Kitten TTS Nano 0.8, punctuation kept in place: English voices
// through phonemize() (phoneme lines as the `phonemizer` package gave them before), the others
// through eSpeak NG's text-to-phonemes.
async function espeakPhonemes(text, espeakVoice) {
  if (/^en\b/i.test(espeakVoice)) return punctuatedPhonemes(text, async (piece) => (await phonemize(piece, espeakVoice)).join(' '));
  const espeak = await allLanguagesEspeak();
  return punctuatedPhonemes(text, async (piece) => plainPhonemes(espeak(piece, espeakVoice)));
}

async function loadPiper({ voice }) {
  const path = piperPath(voice);
  const config = JSON.parse(new TextDecoder().decode(await verifiedBytes(pinnedUrl(PINS, PIPER_VOICES, `${path}.onnx.json`))));
  const model = await withProgress(`Piper voice ${voice}`, () => verifiedBytes(pinnedUrl(PINS, PIPER_VOICES, `${path}.onnx`)));
  status('Loading Piper voice…');
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  const ids = config.phoneme_id_map;
  const { noise_scale: noise = 0.667, length_scale: length = 1, noise_w: noiseW = 0.8 } = config.inference || {};
  return async (text) => {
    const phonemes = await espeakPhonemes(text, config.espeak?.voice || 'en-us');
    // Piper's encoding: ^ then each phoneme followed by the pad symbol, then $.
    const sequence = [...ids['^'], ...ids._];
    for (const symbol of phonemes) {
      if (!ids[symbol]) continue;
      sequence.push(...ids[symbol], ...ids._);
    }
    sequence.push(...ids.$);
    const feeds = {
      input: new ort.Tensor('int64', BigInt64Array.from(sequence, BigInt), [1, sequence.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(sequence.length)]), [1]),
      scales: new ort.Tensor('float32', Float32Array.from([noise, length, noiseW]), [3]),
    };
    if (config.num_speakers > 1) feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
    const output = await session.run(feeds);
    return { samples: Float32Array.from(output.output.data), sampleRate: config.audio.sample_rate };
  };
}

// --- Kitten TTS Nano (KittenML; espeak phonemes → StyleTTS 2-style model, see kitten.js) ----------

async function loadKitten() {
  const voices = readNpz(await verifiedBytes(pinnedUrl(PINS, KITTEN_REPO, 'voices.npz')));
  const model = await withProgress('Kitten TTS model', () => verifiedBytes(pinnedUrl(PINS, KITTEN_REPO, 'kitten_tts_nano_v0_8.onnx')));
  status('Loading Kitten TTS…');
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
  return async (text, { voice }) => {
    const id = KITTEN_VOICE_IDS[voice] || voice;
    if (!voices[id]) throw new Error(`no voice named ${voice}`);
    // Like the reference: one sentence at a time, joined, each with its end silence trimmed.
    const parts = [];
    for (const chunk of kittenChunks(text)) {
      const tokens = kittenTokens(await espeakPhonemes(chunk, 'en-us'));
      const output = await session.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
        style: new ort.Tensor('float32', Float32Array.from(kittenStyle(voices[id], chunk.length)), [1, voices[id].shape[1]]),
        speed: new ort.Tensor('float32', Float32Array.from([kittenSpeed(id)]), [1]),
      });
      const audio = output[session.outputNames[0]].data;
      parts.push(audio.subarray(0, Math.max(0, audio.length - KITTEN_TRIM_SAMPLES)));
    }
    const samples = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
    let offset = 0;
    for (const part of parts) { samples.set(part, offset); offset += part.length; }
    return { samples, sampleRate: KITTEN_SAMPLE_RATE };
  };
}

// --- Kitten TTS 2 Nano and Mini (KittenML; see kitten2.js and kitten2-catalog.js) ----------------

// Every file comes from the model repository at its pinned revision and passes the same verified
// fetch as the other voices (see model-integrity.js) before it's parsed or kept.
async function loadKitten2({ model, language = 'en', weights = 'int8' }) {
  const spec = KITTEN2_MODELS[model];
  if (!kitten2Languages(model).includes(language)) throw new Error(`${spec.name} can't speak "${language}" in the browser (no phonemizer for it)`);
  const files = kitten2Files(model, language, weights);
  const get = (file) => verifiedBytes(pinnedUrl(PINS, spec.repo, file.file));
  const text = async (file) => JSON.parse(new TextDecoder().decode(await get(file)));
  const vocab = await text(files.vocab);
  // English needs the CMUdict lexicon and English eSpeak, Japanese its dictionary, other languages
  // eSpeak NG in that language.
  const lexicon = files.lexicon ? await text(files.lexicon) : null;
  const espeakNg = language === 'en' || language === 'ja' ? null : await allLanguagesEspeak();
  const japaneseNg = language === 'ja' ? await japanese() : null;
  const voices = readNpz(await get(files.voices));
  const bytes = await withProgress(spec.name, () => get(files.model));
  status(`Loading ${spec.name}…`);
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  const frontend = kitten2Frontend(model, {
    vocab, lexicon, language, espeakNg, japanese: japaneseNg, espeak: async (word) => (await phonemize(word, 'en-us')).join(' '),
  });
  return async (input, { voice }) => {
    const pack = voices[voice];
    if (!pack) throw new Error(`${spec.name} has no voice "${voice}" in ${language}`);
    const parts = [];
    for (const [i, phonemes] of (await frontend(input)).entries()) {
      const tokens = kitten2Tokens(phonemes, vocab);
      const output = await session.run({
        input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
        style: new ort.Tensor('float32', Float32Array.from(kitten2Style(pack, tokens.length)), [1, pack.shape[1]]),
        speed: new ort.Tensor('float32', Float32Array.from([1]), [1]),
      });
      parts.push(trimKitten2(output.waveform.data, output.durations.data, i === 0));
    }
    return { samples: joinKitten2(parts, spec.sampleRate), sampleRate: spec.sampleRate };
  };
}

// --- Dispatch -----------------------------------------------------------------------------------

// Every voice but Supertonic and Kitten TTS 2's Japanese reads eSpeak's phonemes.
const needsEspeak = (engine, options) => engine !== 'supertonic' && !(engine === 'kitten' && isKitten2(options.model) && options.language === 'ja');

const LOADERS = {
  kokoro: loadKokoro,
  supertonic: loadSupertonic,
  piper: loadPiper,
  // Kitten TTS Nano 0.8 unless a Kitten 2 model is chosen (settings.kitten.model).
  kitten: (options) => (isKitten2(options.model) ? loadKitten2(options) : loadKitten()),
};
// What determines a reload: switching engine, device, (for Piper) voice, or (for Kitten) model,
// language or weights; Kitten 2 keeps one voice pack per language.
function modelKey(engine, options) {
  const which = engine === 'piper' ? options.voice
    : engine === 'kitten' && isKitten2(options.model) ? [options.model, options.language, options.weights] : '';
  return JSON.stringify([engine, options.device, which]);
}

let loaded = null; // { key, generate: Promise<fn> }
// Requests are handled one at a time; one cancelled before its turn is answered without running.
self.onmessage = workerQueue(async (data) => {
  const { id, engine, text, options, wasmPaths } = data;
  // Kitten TTS 2 by its model's name, since its models differ ("Kitten TTS 2 Mini: …").
  const name = engine === 'kitten' && isKitten2(options?.model) ? KITTEN2_MODELS[options.model].name : ENGINE_NAMES[engine] || engine;
  try {
    kokoroEnv.wasmPaths = wasmPaths; // shared ONNX Runtime settings, also used by Supertonic and Piper
    ort.env.wasm.wasmPaths = wasmPaths;
    const key = modelKey(engine, options);
    if (loaded?.key !== key) {
      status(`Loading ${name}…`);
      // The Japanese dictionary takes about 120 MB; it's let go with the last model that read Japanese.
      if (!(engine === 'kitten' && options.language === 'ja')) japaneseG2P = null;
      // eSpeak NG loads beside the model, not after it; a failure shows when phonemes are needed.
      if (needsEspeak(engine, options)) allLanguagesEspeak().catch(() => {});
      const generate = LOADERS[engine](options);
      loaded = { key, generate };
      generate.catch(() => { if (loaded?.generate === generate) loaded = null; });
    }
    const generate = await loaded.generate;
    status('');
    const { samples, sampleRate } = await generate(text, options);
    postMessage({ type: 'result', id, samples, sampleRate }, [samples.buffer]);
  } catch (e) {
    postMessage({ type: 'result', id, error: `${name}: ${e.message}` });
  }
}, postMessage);
