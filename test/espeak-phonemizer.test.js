// English phonemes from Narro's eSpeak NG (src/espeak-phonemizer.js) against the `phonemizer` package
// (xenova/phonemizer.js 1.2.1), which Narro bundled for English before. The package stays installed
// as kokoro-js's dependency, so its output is read here as it is now; the build no longer bundles it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { trimEspeak } from '../scripts/trim-espeak.mjs';
import { espeakEngine } from '../src/espeak-engine.js';
import { englishPhonemizer } from '../src/espeak-phonemizer.js';

const require = createRequire(import.meta.url);
const engineDir = mkdtempSync(join(tmpdir(), 'narro-espeak-'));
after(() => rmSync(engineDir, { recursive: true, force: true }));
let buildPromise;
// The eSpeak NG build Narro ships (dist/espeak/): node_modules' copy, trimmed as build.mjs trims it.
// Each call of newEngine() is a separate instance of it.
const newEngine = async () => {
  buildPromise ??= Promise.resolve(engineDir)
    .then((dir) => {
      trimEspeak(dirname(require.resolve('@echogarden/espeak-ng-emscripten')), dir);
      return import(pathToFileURL(join(dir, 'espeak-ng.js')).href);
    });
  const { default: create } = await buildPromise;
  return espeakEngine(await create({}));
};
let espeakPromise;
const espeak = () => {
  espeakPromise ??= newEngine();
  return espeakPromise;
};
const ours = englishPhonemizer(espeak);
const theirs = () => import('phonemizer');

// Made-up sentences (numbers, abbreviations, symbols, heteronyms, names, punctuation), then sentences
// and the distinct words of Narro's own README and changelog.
const CORPUS = readFileSync(new URL('./fixtures/english-phonemes-corpus.txt', import.meta.url), 'utf8')
  .split('\n').map((line) => line.trim()).filter(Boolean);
const SENTENCES = CORPUS.filter((text) => text.includes(' '));

// eSpeak NG's en-US merger of the "hoarse" vowel into the "horse" one (upstream 5b01dd86,
// 2024-04-30), after phonemizer.js's build: oːɹ is now ɔːɹ.
const hoarseHorse = (phonemes) => phonemes.replaceAll('oːɹ', 'ɔːɹ');

async function compare(texts, voice, explain = (p) => p) {
  const { phonemize } = await theirs();
  const report = { same: 0, explained: 0, other: [] };
  for (const text of texts) {
    const a = await phonemize(text, voice);
    const b = await ours.phonemize(text, voice);
    if (JSON.stringify(a) === JSON.stringify(b)) report.same++;
    else if (JSON.stringify(a.map(explain)) === JSON.stringify(b)) report.explained++;
    else report.other.push({ text, phonemizer: a, narro: b });
  }
  return report;
}

test('English: the same voices and languages as phonemizer.js, and the same refusal of others', async () => {
  const { list_voices: theirList, phonemize } = await theirs();
  assert.deepEqual(await ours.list_voices(), await theirList());
  assert.deepEqual(await ours.list_voices('en-gb'), await theirList('en-gb'));
  const refusal = async (call) => call.then(() => null, (error) => error.message);
  assert.equal(await refusal(ours.phonemize('Bonjour', 'fr')), await refusal(phonemize('Bonjour', 'fr')));
  assert.match(await refusal(ours.phonemize('Bonjour', 'fr')), /Invalid language identifier: "fr"/);
});

test('English: every English voice and language name gives phonemizer.js\'s phonemes', async () => {
  const { phonemize } = await theirs();
  const names = [...new Set((await ours.list_voices()).flatMap((v) => [v.identifier, ...v.languages.map((l) => l.name)]))];
  for (const name of names) {
    const text = 'The weather is lovely today, but the forecast says rain.';
    const explain = /us/i.test(name) ? hoarseHorse : (p) => p;
    assert.deepEqual(await ours.phonemize(text, name), (await phonemize(text, name)).map(explain), name);
  }
});

test('US English (Kokoro\'s "a" voices, Kitten TTS, Piper\'s en_US): identical but for the hoarse–horse merger', async () => {
  const report = await compare(CORPUS, 'en-us', hoarseHorse);
  assert.deepEqual(report.other, []);
  assert.ok(report.same > CORPUS.length * 0.9, `${report.same} identical`);
  assert.ok(report.explained > 0, 'the corpus has hoarse words');
  assert.deepEqual(await ours.phonemize('four more doors', 'en-us'), ['fˈɔːɹ mˈɔːɹ dˈɔːɹz']);
});

test('British English (Kokoro\'s "b" voices, Piper\'s en_GB): identical', async () => {
  for (const voice of ['en', 'en-gb-x-rp']) {
    const report = await compare(SENTENCES, voice);
    assert.deepEqual(report.other, [], voice);
    assert.equal(report.same, SENTENCES.length, voice);
  }
});

test('phonemize() takes eSpeak\'s clauses one per string, as phonemizer.js does', async () => {
  const { phonemize } = await theirs();
  const text = 'First clause, second clause; third. Fourth!';
  const lines = await ours.phonemize(text, 'en');
  assert.ok(lines.length > 1);
  assert.deepEqual(lines, await phonemize(text, 'en'));
  assert.deepEqual(await ours.phonemize('', 'en'), await phonemize('', 'en'));
});

test('one engine for every language: English phoneme traces and other languages\' phonemes interleaved come out as on their own', async () => {
  const calls = [
    ['ipa', 'Four more doors, and the quick brown fox.', 'en-us'],
    ['t2p', 'Guten Tag, wie geht es dir?', 'gmw/de'],
    ['ipa', 'The weather is lovely today.', 'en'],
    ['t2p', "Bonjour, aujourd'hui il fait très beau.", 'roa/fr'],
    ['t2p', 'नमस्ते, आप कैसे हैं?', 'inc/hi'],
    ['ipa', 'Please report the score.', 'en-us'],
    ['t2p', 'Hola, ¿cómo estás?', 'roa/es'],
    ['ipa', 'Hello again.', 'en-gb-x-rp'],
  ];
  const run = (engine, [kind, text, voice]) => (kind === 'ipa' ? engine.ipa(text, voice) : engine(text, voice));
  const shared = await newEngine();
  const interleaved = [...calls, ...[...calls].reverse()].map((call) => run(shared, call));
  const alone = [];
  for (const call of [...calls, ...[...calls].reverse()]) alone.push(run(await newEngine(), call));
  assert.deepEqual(interleaved, alone);
  assert.ok(interleaved.every((out) => out.length > 0));
});
