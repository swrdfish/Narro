// Checks the Kitten TTS 2 integration against the real model files (not part of `npm test`: it
// needs about 200 MB of downloads, or 300 MB with --languages):
//   node scripts/verify-kitten2.mjs <dir> [--download] [--asr] [--languages]
// For Nano (int8, int4) and Mini (int8, int4), in English: every file in <dir>/<model>/ (fetched
// from its pinned revision with --download) must match the catalog's size and SHA-256; then two voices
// each speak a sentence through the same code the extension runs (kitten2.js's front end with the
// eSpeak NG Narro ships, ONNX Runtime Web), and the audio must be neither silent, clipped flat, nor of
// an implausible length. The WAVs are written to <dir>. With --asr, Whisper (tiny.en, through
// Transformers.js) transcribes each clip and the word error rate against the text is reported.
// With --languages, instead: every other language each model is offered in (int8), one sentence,
// phonemized by espeak-g2p.js on the eSpeak NG build Narro ships (Japanese: japanese-g2p.js, with
// the dictionary Narro ships, from dist/japanese/); with --asr, multilingual
// Whisper (small) transcribes it in that language and the character error rate is reported.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as ort from 'onnxruntime-web';
import { readNpz } from '../src/kitten.js';
import {
  KITTEN2_MODELS, joinKitten2, kitten2Files, kitten2Frontend, kitten2Style, kitten2Tokens, kitten2Url, kitten2Voices, sha256Hex, trimKitten2,
} from '../src/kitten2.js';
import { toWav } from '../src/engines.js';
import { espeakEngine } from '../src/espeak-engine.js';
import { englishPhonemizer } from '../src/espeak-phonemizer.js';
import { kitten2Languages } from '../src/kitten2.js';
import { loadJapanese } from '../src/japanese-dictionary.js';

const [dir, ...flags] = process.argv.slice(2);
if (!dir) {
  console.error('usage: node scripts/verify-kitten2.mjs <dir> [--download] [--asr]');
  process.exit(2);
}
const download = flags.includes('--download');
const asr = flags.includes('--asr');
const languages = flags.includes('--languages');
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

const TEXT = 'The quick brown fox jumps over the lazy dog. Kevin read forty-two pages of the report before lunch.';
const NUMBERS = 'In 2024, 1,250 people paid $3.50 each, about 3.5 percent more than on the 21st.';
// Over 350 phonemes, so it's spoken in several chunks, trimmed and joined with pauses.
const LONG = 'Morning light crept across the valley as the village slowly woke. Bakers opened their shutters and the smell of fresh bread drifted down the narrow streets. '
  + 'Children ran past the fountain on their way to school, while their parents argued cheerfully about the weather. '
  + 'By noon the market was crowded with farmers selling apples, cheese and honey from the hills. '
  + 'Nobody noticed the stranger who sat quietly by the river, writing in a small notebook until the sun went down.';
const TARGETS = [['kitten-2-nano', 'int8'], ['kitten-2-nano', 'int4'], ['kitten-2-mini', 'int8'], ['kitten-2-mini', 'int4']];
let failed = false;
const fail = (message) => { failed = true; console.log(`  FAIL ${message}`); };

async function file(model, spec) {
  const path = join(dir, model, spec.file);
  if (!existsSync(path)) {
    if (!download) throw new Error(`${path} is missing (pass --download to fetch it)`);
    const res = await fetch(kitten2Url(model, spec.file));
    if (!res.ok) throw new Error(`${spec.file}: HTTP ${res.status}`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, new Uint8Array(await res.arrayBuffer()));
  }
  const bytes = readFileSync(path);
  const digest = await sha256Hex(bytes);
  if (bytes.length !== spec.bytes || digest !== spec.sha256) throw new Error(`${spec.file} doesn't match the catalog (${bytes.length} bytes, ${digest})`);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

let transcribe = null;
if (asr && !languages) {
  const { pipeline } = await import('@huggingface/transformers');
  const whisper = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-tiny.en');
  transcribe = async (samples, rate) => {
    const out = new Float32Array(Math.floor((samples.length * 16000) / rate)); // linear resample to 16 kHz
    for (let i = 0; i < out.length; i++) {
      const x = (i * rate) / 16000;
      const j = Math.floor(x);
      out[i] = samples[j] + ((samples[j + 1] ?? samples[j]) - samples[j]) * (x - j);
    }
    return (await whisper(out)).text.trim();
  };
}
// Whisper writes numbers as digits; the texts' numbers are compared in that form.
const SPOKEN = [[/forty-two/g, '42'], [/\$3\.50|3\.50 dollars|three dollars and fifty cents/g, '3.50'], [/(\d),(\d{3})/g, '$1$2'], [/ percent/g, '%'], [/twenty-first/g, '21st']];
const words = (text) => SPOKEN.reduce((t, [from, to]) => t.replace(from, to), text.toLowerCase()).replace(/[^a-z0-9.%' ]+/g, ' ').replace(/\.(?!\d)/g, ' ').split(/\s+/).filter(Boolean);
function wordErrorRate(reference, hypothesis) {
  const r = words(reference);
  const h = words(hypothesis);
  let row = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    row = next;
  }
  return row[h.length] / r.length;
}

// The eSpeak NG Narro ships (untrimmed here: the same build), as src/espeak-phonemizer.js uses it.
let espeakPromise = null;
const shippedEspeak = () => {
  espeakPromise ??= import('@echogarden/espeak-ng-emscripten').then(async ({ default: create }) => espeakEngine(await create({})));
  return espeakPromise;
};
const { phonemize } = englishPhonemizer(shippedEspeak);

for (const [model, weights] of languages ? [] : TARGETS) {
  const spec = KITTEN2_MODELS[model];
  console.log(`${spec.name} (${weights}) @ ${spec.revision.slice(0, 12)}`);
  try {
    const files = kitten2Files(model, 'en', weights);
    const vocab = JSON.parse(new TextDecoder().decode(await file(model, files.vocab)));
    const lexicon = JSON.parse(new TextDecoder().decode(await file(model, files.lexicon)));
    const voices = readNpz(await file(model, files.voices));
    const session = await ort.InferenceSession.create(new Uint8Array(await file(model, files.model)), { executionProviders: ['wasm'] });
    console.log(`  files match the catalog; inputs ${session.inputNames.join(', ')} -> ${session.outputNames.join(', ')}`);
    const frontend = kitten2Frontend(model, { vocab, lexicon, espeak: async (word) => (await phonemize(word, 'en-us')).join(' ') });
    const chunks = await frontend(TEXT);
    console.log(`  phonemes: ${chunks.join(' | ')}`);
    const catalogVoices = kitten2Voices(model, 'en');
    const missing = catalogVoices.filter((voice) => !voices[voice.key]).map((voice) => voice.key);
    if (missing.length) fail(`voices in the catalog but not in the pack: ${missing.join(', ')}`);
    else console.log(`  all ${catalogVoices.length} English voices are in the pack`);
    const runs = [
      [catalogVoices[0], TEXT, chunks], [catalogVoices.at(-1), TEXT, chunks],
      [catalogVoices[0], NUMBERS, await frontend(NUMBERS)], [catalogVoices[0], LONG, await frontend(LONG)],
    ];
    for (const [voice, text, phonemeChunks] of runs) {
      const pack = voices[voice.key];
      if (!pack) { fail(`no "${voice.key}" in the voice pack`); continue; }
      const started = Date.now();
      const parts = [];
      for (const [i, phonemes] of phonemeChunks.entries()) {
        const tokens = kitten2Tokens(phonemes, vocab);
        const output = await session.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
          style: new ort.Tensor('float32', Float32Array.from(kitten2Style(pack, tokens.length)), [1, pack.shape[1]]),
          speed: new ort.Tensor('float32', Float32Array.from([1]), [1]),
        });
        parts.push(trimKitten2(output.waveform.data, output.durations.data, i === 0));
      }
      const samples = joinKitten2(parts, spec.sampleRate);
      const seconds = samples.length / spec.sampleRate;
      const rms = Math.sqrt(samples.reduce((n, s) => n + s * s, 0) / samples.length);
      const peak = samples.reduce((n, s) => Math.max(n, Math.abs(s)), 0);
      const clipped = samples.filter((s) => Math.abs(s) >= 0.999).length / samples.length;
      const long = text === LONG;
      const suffix = long ? '-long' : text === NUMBERS ? '-numbers' : '';
      const wav = join(dir, `${model}-${weights}-${voice.key}${suffix}.wav`);
      writeFileSync(wav, new Uint8Array(await toWav(samples, spec.sampleRate).arrayBuffer()));
      let line = `  ${voice.name}${long ? `, long text in ${phonemeChunks.length} chunks` : text === NUMBERS ? ', numbers' : ''}: ${seconds.toFixed(2)} s, RMS ${rms.toFixed(3)}, peak ${peak.toFixed(2)}, ${(100 * clipped).toFixed(2)}% clipped, made in ${((Date.now() - started) / 1000).toFixed(1)} s`;
      if (transcribe) {
        const heard = await transcribe(samples, spec.sampleRate);
        const wer = wordErrorRate(text, heard);
        line += `\n    Whisper heard: "${heard}" (WER ${(100 * wer).toFixed(0)}%)`;
        if (wer > 0.25) fail(`${voice.name}: Whisper's transcript is too far from the text`);
      }
      console.log(line);
      const [shortest, longest] = long ? [20, 60] : [3, 15];
      if (seconds < shortest || seconds > longest) fail(`${voice.name}: ${seconds.toFixed(2)} s is not a plausible length for the text`);
      if (rms < 0.01) fail(`${voice.name}: nearly silent`);
      if (clipped > 0.01) fail(`${voice.name}: clipped`);
    }
  } catch (error) {
    fail(error.message);
  }
}
// --- Other languages ------------------------------------------------------------------------------

// One made-up sentence per language, without digits (Whisper writes numbers its own way).
const SENTENCES = {
  de: 'Guten Morgen! Heute ist das Wetter sehr schön, deshalb gehen wir am Nachmittag in den Park.',
  es: 'Buenos días. Hoy hace muy buen tiempo, así que por la tarde vamos a caminar por el parque.',
  it: 'Buongiorno! Oggi il tempo è molto bello, quindi nel pomeriggio andiamo a fare una passeggiata nel parco.',
  pt: 'Bom dia! Hoje o tempo está muito bonito, então à tarde vamos passear no parque.',
  ru: 'Доброе утро! Сегодня очень хорошая погода, поэтому днём мы пойдём гулять в парк.',
  hi: 'सुप्रभात! आज मौसम बहुत अच्छा है, इसलिए दोपहर में हम पार्क में घूमने जाएंगे।',
  fr: "Bonjour ! Aujourd'hui il fait très beau, alors cet après-midi nous allons nous promener dans le parc.",
  da: 'Godmorgen! I dag er vejret meget dejligt, så om eftermiddagen går vi en tur i parken.',
  fi: 'Hyvää huomenta! Tänään on todella kaunis sää, joten iltapäivällä menemme kävelylle puistoon.',
  ko: '좋은 아침입니다! 오늘은 날씨가 아주 좋아서 오후에 공원으로 산책하러 갈 거예요.',
  nl: 'Goedemorgen! Vandaag is het heel mooi weer, dus vanmiddag gaan we wandelen in het park.',
  sv: 'God morgon! I dag är vädret väldigt fint, så i eftermiddag går vi på en promenad i parken.',
  sw: 'Habari za asubuhi! Leo hali ya hewa ni nzuri sana, kwa hiyo mchana tutakwenda kutembea katika bustani.',
  tr: 'Günaydın! Bugün hava çok güzel, bu yüzden öğleden sonra parkta yürüyüşe çıkacağız.',
  ja: 'おはようございます。今日はとても天気がいいので、午後は公園へ散歩に行きます。',
};

// The Japanese dictionary as `npm run build` makes it.
const japaneseFile = async (path) => readFileSync(join('dist', path));
// Over 350 phonemes: phonemized and packed sentence by sentence.
const LONG_DE = 'Am Morgen kroch das Licht langsam über das Tal, während das Dorf erwachte. Die Bäcker öffneten ihre Läden, und der Duft von frischem Brot zog durch die engen Gassen. '
  + 'Kinder liefen auf dem Weg zur Schule am Brunnen vorbei, und ihre Eltern stritten fröhlich über das Wetter. Am Mittag war der Markt voller Bauern, die Äpfel, Käse und Honig verkauften.';

// Characters, ignoring case, punctuation and spacing.
const letters = (text) => [...text.normalize('NFC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')];
function charErrorRate(reference, hypothesis) {
  const r = letters(reference);
  const h = letters(hypothesis);
  let row = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const next = [i];
    for (let j = 1; j <= h.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    row = next;
  }
  return row[h.length] / r.length;
}

if (languages) {
  const espeakNg = await shippedEspeak();
  let whisper = null;
  if (asr) {
    const { pipeline } = await import('@huggingface/transformers');
    whisper = await pipeline('automatic-speech-recognition', 'onnx-community/whisper-small', { dtype: 'q8' });
  }
  const to16k = (samples, rate) => {
    const out = new Float32Array(Math.floor((samples.length * 16000) / rate));
    for (let i = 0; i < out.length; i++) {
      const x = (i * rate) / 16000;
      const j = Math.floor(x);
      out[i] = samples[j] + ((samples[j + 1] ?? samples[j]) - samples[j]) * (x - j);
    }
    return out;
  };
  for (const model of Object.keys(KITTEN2_MODELS)) {
    const spec = KITTEN2_MODELS[model];
    let session = null;
    let sessionFile = null;
    for (const language of kitten2Languages(model).filter((lang) => lang !== 'en')) {
      try {
        const files = kitten2Files(model, language, 'int8');
        const vocab = JSON.parse(new TextDecoder().decode(await file(model, files.vocab)));
        const voices = readNpz(await file(model, files.voices));
        if (sessionFile !== files.model.file) {
          session = await ort.InferenceSession.create(new Uint8Array(await file(model, files.model)), { executionProviders: ['wasm'] });
          sessionFile = files.model.file;
        }
        const catalogVoices = kitten2Voices(model, language);
        const missing = catalogVoices.filter((voice) => !voices[voice.key]).map((voice) => voice.key);
        if (missing.length) fail(`${model} ${language}: voices in the catalog but not in the pack: ${missing.join(', ')}`);
        const japanese = language === 'ja' ? await loadJapanese(japaneseFile) : null;
        const frontend = kitten2Frontend(model, { vocab, language, espeakNg, japanese });
        const texts = language === 'de' ? [SENTENCES.de, LONG_DE] : [SENTENCES[language]];
        for (const text of texts) {
          const voice = catalogVoices[0];
          const chunks = await frontend(text);
          const parts = [];
          for (const [i, phonemes] of chunks.entries()) {
            const tokens = kitten2Tokens(phonemes, vocab);
            if (tokens.length !== [...phonemes].length + 3) fail(`${model} ${language}: a phoneme without a token in "${phonemes}"`);
            const pack = voices[voice.key];
            const output = await session.run({
              input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, tokens.length]),
              style: new ort.Tensor('float32', Float32Array.from(kitten2Style(pack, tokens.length)), [1, pack.shape[1]]),
              speed: new ort.Tensor('float32', Float32Array.from([1]), [1]),
            });
            parts.push(trimKitten2(output.waveform.data, output.durations.data, i === 0));
          }
          const samples = joinKitten2(parts, spec.sampleRate);
          const seconds = samples.length / spec.sampleRate;
          const rms = Math.sqrt(samples.reduce((n, x) => n + x * x, 0) / samples.length);
          const clipped = samples.filter((x) => Math.abs(x) >= 0.999).length / samples.length;
          const long = text === LONG_DE;
          writeFileSync(join(dir, `${model}-int8-${language}-${voice.key}${long ? '-long' : ''}.wav`), new Uint8Array(await toWav(samples, spec.sampleRate).arrayBuffer()));
          let line = `${spec.name} ${language} (${voice.name}${long ? `, long text in ${chunks.length} chunks` : ''}): ${seconds.toFixed(2)} s, RMS ${rms.toFixed(3)}, ${(100 * clipped).toFixed(2)}% clipped\n  phonemes: ${chunks.join(' | ').slice(0, 160)}`;
          if (whisper) {
            const heard = (await whisper(to16k(samples, spec.sampleRate), { language, task: 'transcribe', chunk_length_s: 30 })).text.trim();
            const cer = charErrorRate(text, heard);
            line += `\n  Whisper heard: "${heard}" (CER ${(100 * cer).toFixed(0)}%)`;
            if (cer > 0.5) fail(`${model} ${language}: Whisper's transcript is too far from the text`);
          }
          console.log(line);
          const perChar = seconds / [...text].length;
          if (perChar < 0.02 || perChar > 0.2) fail(`${model} ${language}: ${seconds.toFixed(2)} s is not a plausible length for the text`);
          if (rms < 0.01) fail(`${model} ${language}: nearly silent`);
          if (clipped > 0.01) fail(`${model} ${language}: clipped`);
          if (long && chunks.length < 2) fail(`${model} ${language}: the long text should be in several chunks`);
        }
      } catch (error) {
        fail(`${model} ${language}: ${error.message}`);
      }
    }
  }
}

console.log(failed ? 'Some checks failed.' : 'All checks passed.');
process.exit(failed ? 1 : 0);
