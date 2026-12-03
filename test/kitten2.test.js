import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KITTEN2_MODELS, KITTEN_LEGACY_MODEL, MAX_PHONEMES, chooseKittenModel, espeakToMisaki, fold, foldExtra, joinKitten2, kitten2Chunks,
  kitten2Files, kitten2Frontend, kitten2Languages, kitten2Style, kitten2Tokens, kitten2Url, kitten2Voices, kittenUpToDate, lexiconLookup,
  kitten2Pins, normalizeEnglish, phonemizeEnglish, sha256Hex, trimKitten2,
} from '../src/kitten2.js';
import { createVerifiedFetch, pinnedUrl, resolvePin } from '../src/model-integrity.js';
import MODEL_PINS from '../src/model-pins.json' with { type: 'json' };
import { DEFAULT_SETTINGS, KITTEN2_MODEL_IDS, KITTEN_MODEL_NAMES, KITTEN_VOICES, speechFields } from '../src/settings.js';
import { voiceLabel } from '../src/player.js';
import { voiceName } from '../src/fallback.js';

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

test('the catalog pins each model to a commit and every file to its SHA-256 and size', () => {
  assert.deepEqual(Object.keys(KITTEN2_MODELS), ['kitten-2-nano', 'kitten-2-mini']);
  for (const [id, spec] of Object.entries(KITTEN2_MODELS)) {
    assert.match(spec.revision, HEX40, id);
    assert.match(spec.repo, /^KittenML\/kitten-tts-2-(nano|mini)$/);
    assert.equal(spec.sampleRate, 24000);
    const files = [spec.vocab, spec.lexicon];
    for (const [lang, entry] of Object.entries(spec.languages)) {
      assert.ok(entry.voices.length > 0, `${id} ${lang} voices`);
      for (const [key, name] of entry.voices) assert.ok(key && name, `${id} ${lang} ${key}`);
      files.push(entry.voicePack, ...Object.values(entry.models));
    }
    for (const file of files) {
      assert.match(file.sha256, HEX64, file.file);
      assert.ok(Number.isInteger(file.bytes) && file.bytes > 0, file.file);
    }
  }
  // Values checked against downloads of the files at these revisions.
  assert.equal(KITTEN2_MODELS['kitten-2-nano'].revision, '0843ae614780b04e4260c91b601e374c4b81250d');
  assert.equal(KITTEN2_MODELS['kitten-2-mini'].revision, '8e89ae2a718ee4bb893c67d67657e520e6112faf');
  assert.equal(KITTEN2_MODELS['kitten-2-nano'].lexicon.sha256, 'ae564e1a76df3501058a5ec99d135d016759c9475042fb6c3811374daee1ef04');
});

test('file addresses use the pinned revision, never a branch', () => {
  assert.equal(
    kitten2Url('kitten-2-nano', 'g2p/cmu_misaki_us.json'),
    'https://huggingface.co/KittenML/kitten-tts-2-nano/resolve/0843ae614780b04e4260c91b601e374c4b81250d/g2p/cmu_misaki_us.json',
  );
  assert.doesNotMatch(kitten2Url('kitten-2-mini', 'kitten_tts_2_mini.onnx'), /\/main\//);
});

test('the files a reading needs: model by weights, the language\'s voices, vocab, and for English the lexicon', () => {
  const nano = kitten2Files('kitten-2-nano', 'en', 'int4');
  assert.equal(nano.model.file, 'kitten_tts_2_nano_en_int4.onnx');
  assert.equal(nano.voices.file, 'voices_en.npz');
  assert.equal(nano.lexicon.file, 'g2p/cmu_misaki_us.json');
  assert.equal(kitten2Files('kitten-2-mini', 'de').lexicon, undefined);
  assert.equal(kitten2Files('kitten-2-mini', 'de').model.file, 'kitten_tts_2_mini.onnx', 'one Mini model for every language');
  assert.throws(() => kitten2Files('kitten-2-nano', 'ja'), /no language/);
  assert.throws(() => kitten2Files('kitten-2-nano', 'en', 'fp16'), /no fp16/);
});

test('only languages Narro can phonemize are offered', () => {
  assert.deepEqual(kitten2Languages('kitten-2-nano'), Object.keys(KITTEN2_MODELS['kitten-2-nano'].languages), 'every Nano language');
  assert.deepEqual(kitten2Languages('kitten-2-mini'), Object.keys(KITTEN2_MODELS['kitten-2-mini'].languages), 'every Mini language, Japanese too');
  assert.throws(() => kitten2Frontend('kitten-2-mini', { vocab: {}, language: 'ja', espeakNg: () => '' }), /needs its phonemizer/, 'Japanese isn\'t read by eSpeak');
  assert.throws(() => kitten2Frontend('kitten-2-mini', { vocab: {}, language: 'zh', espeakNg: () => '' }), /can't speak "zh"/);
  assert.deepEqual(kitten2Languages('nano-0.8'), []);
  const voices = kitten2Voices('kitten-2-nano', 'en');
  assert.equal(voices.length, 10);
  assert.deepEqual(Object.keys(voices[0]), ['key', 'name', 'description']);
  assert.deepEqual(kitten2Voices('kitten-2-nano', 'xx'), []);
});

// A few of the real vocab's entries (vocab.json at the pinned revisions).
const VOCAB = { ';': 1, ':': 2, ',': 3, '.': 4, '!': 5, '?': 6, '—': 9, '…': 10, '"': 11, '(': 12, ')': 13, ' ': 16, A: 24, O: 31, T: 36, h: 50, l: 54, 'ə': 83, 'ˈ': 156 };

test('tokens: 0, one id per known symbol, then the end token 10 and 0', () => {
  assert.deepEqual(kitten2Tokens('həlˈO.', VOCAB), [0, 50, 83, 54, 156, 31, 4, 10, 0]);
  assert.deepEqual(kitten2Tokens('h¶l', VOCAB), [0, 50, 54, 10, 0], 'unknown symbols are dropped');
  assert.deepEqual(kitten2Tokens('(h)', VOCAB), [0, 12, 50, 13, 10, 0]);
  assert.deepEqual(kitten2Tokens('(h)', { h: 50, ',': 3 }), [0, 3, 50, 3, 10, 0], 'brackets a vocab lacks read as commas');
});

test('style: the voice pack row of the token count less one, capped at the last row', () => {
  const pack = { shape: [3, 2], data: Float32Array.from([1, 2, 3, 4, 5, 6]) };
  assert.deepEqual([...kitten2Style(pack, 1)], [1, 2]);
  assert.deepEqual([...kitten2Style(pack, 2)], [3, 4]);
  assert.deepEqual([...kitten2Style(pack, 400)], [5, 6]);
});

test('trimming: the first token\'s frames (after the first chunk) and the end token\'s frames, as the reference', () => {
  const wave = Float32Array.from({ length: 100 }, (_, i) => (i === 50 ? 3 : 0.5));
  // 10 frames over 100 samples: 10 samples per frame. Lead (2-1)*10, trail (5-1)*10.
  const later = trimKitten2(wave, BigInt64Array.from([2n, 3n, 5n]), false);
  assert.equal(later.length, 50);
  assert.equal(later[40], 1, 'clipped to 1');
  assert.equal(later[0], 0, 'faded in');
  assert.equal(later.at(-1), 0, 'faded out');
  assert.equal(later[25], 0.5);
  assert.equal(trimKitten2(wave, [2, 3, 5], true).length, 60, 'the first chunk keeps its start');
  assert.equal(trimKitten2(Float32Array.from({ length: 30 }, () => 0.5), [20, 20], false).length, 30, 'too short to trim: kept whole');
});

test('chunks are joined with 0.15 s of silence', () => {
  const joined = joinKitten2([Float32Array.from([1, 1]), Float32Array.from([2])], 20);
  assert.deepEqual([...joined], [1, 1, 0, 0, 0, 2]);
  assert.equal(joinKitten2([new Float32Array(10), new Float32Array(10)]).length, 20 + 3600);
});

test('chunking: one chunk up to 350 phonemes; longer text by sentence, packed, cut at spaces if it must', async () => {
  const g2p = async (text) => text.toLowerCase(); // a stand-in: one "phoneme" per character
  assert.deepEqual(await kitten2Chunks('Short. Text.', g2p), ['short. text.']);
  assert.deepEqual(await kitten2Chunks('', g2p), []);
  const sentence = `${'word '.repeat(30).trim()}.`; // 150 characters
  const chunks = await kitten2Chunks(`${sentence} ${sentence} ${sentence} ${sentence}`, g2p);
  assert.equal(chunks.length, 2);
  for (const chunk of chunks) assert.ok(chunk.length <= MAX_PHONEMES);
  const long = await kitten2Chunks(`${'abc '.repeat(200)}end.`, g2p);
  assert.ok(long.length >= 3 && long.every((chunk) => chunk.length <= MAX_PHONEMES && !chunk.startsWith(' ')));
});

test('eSpeak\'s US English becomes misaki\'s alphabet, as misaki\'s own eSpeak fallback converts it', () => {
  // Inputs are what the bundled eSpeak NG (npm phonemizer, en-us) gives; expected values match the
  // model's own lexicon (g2p/cmu_misaki_us.json) for these words.
  for (const [ipa, misaki] of [
    ['həlˈoʊ', 'həlˈO'], ['hˈaʊ', 'hˈW'], ['ˈɑːɹ', 'ˈɑɹ'], ['jˈuː', 'jˈu'], ['bˈɛɾɚ', 'bˈɛTəɹ'], ['tʃˈɜːtʃ', 'ʧˈɜɹʧ'],
    ['dʒˈʌdʒ', 'ʤˈʌʤ'], ['bˈɔɪ', 'bˈY'], ['ɐbˈaʊt', 'əbˈWt'], ['wˈɔːɾɚ', 'wˈɔTəɹ'], ['bˈɜːd', 'bˈɜɹd'], ['ɡˈoʊ', 'ɡˈO'],
    ['tədˈeɪ', 'tədˈA'],
  ]) assert.equal(espeakToMisaki(ipa), misaki, ipa);
  assert.equal(espeakToMisaki('bˈʌʔn̩'), 'bˈʌtn', 'glottal stop and syllabic n, as misaki');
});

test('folding: the reference\'s FOLD tables', () => {
  assert.equal(fold('ɫɭɵε{x}¡'), 'lløɛx');
  assert.equal(fold("g'·«x»", 'v1'), "g'·«x»");
  assert.equal(fold("g'·«x»", 'v2'), 'ɡx');
  assert.equal(foldExtra('a\tb c'), 'a b c');
});

const LEXICON = { the: 'ðə', cat: 'kˈæt', bus: 'bˈʌs', dog: 'dˈɔɡ', well: 'wˈɛl', known: 'nˈOn', cafe: 'kæfˈA' };

test('lexicon look-ups: case, possessives, hyphenated words and accents', () => {
  assert.equal(lexiconLookup(LEXICON, 'The'), 'ðə');
  assert.equal(lexiconLookup(LEXICON, "cat's"), 'kˈæts');
  assert.equal(lexiconLookup(LEXICON, 'bus’s'), 'bˈʌsᵻz');
  assert.equal(lexiconLookup(LEXICON, "dog's"), 'dˈɔɡz');
  assert.equal(lexiconLookup(LEXICON, 'well-known'), 'wˈɛl nˈOn');
  assert.equal(lexiconLookup(LEXICON, 'café'), 'kæfˈA');
  assert.equal(lexiconLookup(LEXICON, 'zyx'), null);
});

test('English: lexicon words, eSpeak for the rest, punctuation the model knows kept in place', async () => {
  const asked = [];
  const espeak = async (word) => { asked.push(word); return { kevin: 'kˈɛvɪn', hello: 'həlˈoʊ' }[word.toLowerCase()] ?? ''; };
  assert.equal(await phonemizeEnglish('Hello, the cat; Kevin!', { lexicon: LEXICON, espeak }), 'həlˈO, ðə kˈæt; kˈɛvɪn!');
  assert.deepEqual(asked, ['Hello', 'Kevin'], 'only words the lexicon lacks go to eSpeak');
  assert.equal(await phonemizeEnglish('The "cat" (dog).', { lexicon: LEXICON, espeak }), 'ðə "kˈæt" (dˈɔɡ).');
});

test('English: numbers with separators or decimals are one word for eSpeak, without the commas', async () => {
  const asked = [];
  const espeak = async (word) => { asked.push(word); return 'n'; };
  const out = await phonemizeEnglish('In 2024, 1,250 people; 3.5 or the 21st.', { lexicon: LEXICON, espeak });
  assert.deepEqual(asked, ['In', '2024', '1250', 'people', '3.5', 'or', '21st']);
  assert.equal(out, 'n n, n n; n n ðə n.', 'no full stop or comma inside a number');
});

test('long English text is normalized once, then split, as the reference does', async () => {
  // "Dr." must still read as "Doctor" when the text is long enough to be split at sentence ends.
  const lexicon = { doctor: 'dˈɑktəɹ', smith: 'smˈɪθ', word: 'wˈɜɹd' };
  const vocab = Object.fromEntries([...new Set([...'dˈɑktəɹsmɪθwɜ .'])].map((c, i) => [c, i + 1]));
  const espeak = async (word) => { throw new Error(`eSpeak asked for "${word}"`); };
  const frontend = kitten2Frontend('kitten-2-nano', { vocab, lexicon, espeak });
  const filler = `${'word '.repeat(40).trim()}.`;
  const chunks = await frontend(`${filler} Dr. Smith word. ${filler}`);
  assert.ok(chunks.length >= 2, 'long enough to be split');
  assert.match(chunks.join(' '), /dˈɑktəɹ smˈɪθ wˈɜɹd\./);
  assert.deepEqual(await frontend('Dr. Smith word.'), ['dˈɑktəɹ smˈɪθ wˈɜɹd.'], 'the same as short text');
});

test('English text normalization: titles, money, times and symbols spelled out', () => {
  assert.equal(normalizeEnglish('Dr. Smith met Mrs. Jones'), 'Doctor Smith met Missus Jones');
  assert.equal(normalizeEnglish('It cost $5.50, not $1.'), 'It cost 5 dollars and 50 cents, not 1 dollar.');
  assert.equal(normalizeEnglish('At 3:05 pm or 7:00.'), 'At 3 oh 5 P M or 7 o\'clock.', 'letters apart, so each is read as a letter');
  assert.equal(normalizeEnglish('Up 10% & more'), 'Up 10 percent and more');
  assert.equal(normalizeEnglish('Main St. is 2024-05-01'), 'Main St. is 2024-05-01', 'left alone where a reading would be a guess');
});

test('the front end: the Mini folds again, English drops the Mini\'s extra symbol', async () => {
  const vocab = { ...VOCAB, 'ɡ': 92, 'ʉ': 29, k: 53, 'æ': 72, t: 62 };
  const espeak = async () => 'ɡʉ';
  const lexicon = { cat: 'kˈæt' };
  assert.deepEqual(await kitten2Frontend('kitten-2-nano', { vocab, lexicon, espeak })('Cat, gu.'), ['kˈæt, ɡ.']);
  assert.deepEqual(await kitten2Frontend('kitten-2-mini', { vocab, lexicon, espeak })('Cat, gu.'), ['kˈæt, ɡ.']);
  assert.throws(() => kitten2Frontend('nano-0.8', { vocab, lexicon, espeak }), /no model/);
});

test('switching model is reversible: each model gets back its own voice and language', () => {
  const start = { model: 'nano-0.8', voice: 'Bella', language: 'en', weights: 'int8' };
  const two = chooseKittenModel(start, 'kitten-2-nano', KITTEN_VOICES);
  assert.equal(two.model, 'kitten-2-nano');
  assert.equal(two.language, 'en');
  assert.equal(two.voice, kitten2Voices('kitten-2-nano', 'en')[0].key, 'a new model starts with its first voice');
  assert.equal(start.model, 'nano-0.8', 'the input is left as it was');

  const picked = { ...two, voice: kitten2Voices('kitten-2-nano', 'en')[3].key };
  const back = chooseKittenModel(picked, 'nano-0.8', KITTEN_VOICES);
  assert.deepEqual([back.model, back.voice], ['nano-0.8', 'Bella']);
  const again = chooseKittenModel(back, 'kitten-2-nano', KITTEN_VOICES);
  assert.equal(again.voice, picked.voice);

  const mini = chooseKittenModel(again, 'kitten-2-mini', KITTEN_VOICES);
  assert.ok(kitten2Voices('kitten-2-mini', 'en').some((v) => v.key === mini.voice));
  assert.equal(chooseKittenModel(mini, 'nope', KITTEN_VOICES).model, KITTEN_LEGACY_MODEL, 'an unknown model means Nano 0.8');

  // Another language is remembered per model too; a model without it falls back to its first.
  const german = { ...mini, language: 'de', voice: kitten2Voices('kitten-2-mini', 'de')[1].key };
  const old = chooseKittenModel(german, 'nano-0.8', KITTEN_VOICES);
  assert.deepEqual([old.language, old.voice], ['en', 'Bella']);
  const mini2 = chooseKittenModel(old, 'kitten-2-mini', KITTEN_VOICES);
  assert.deepEqual([mini2.language, mini2.voice], ['de', german.voice]);
  const danish = { ...mini2, language: 'da', voice: kitten2Voices('kitten-2-mini', 'da')[0].key };
  const nano = chooseKittenModel(danish, 'kitten-2-nano', KITTEN_VOICES);
  assert.equal(nano.language, 'en', 'Nano has no Danish: back to its English choice');
  assert.equal(chooseKittenModel(nano, 'kitten-2-mini', KITTEN_VOICES).language, 'da');
});

test('saved Kitten settings are pointed at something that exists', () => {
  const legacy = { voice: 'Hugo' };
  assert.deepEqual(kittenUpToDate(legacy, KITTEN_VOICES), { voice: 'Hugo' }, 'settings saved before Kitten 2 are left alone');
  assert.deepEqual(kittenUpToDate({ model: 'kitten-9', voice: 'zzz' }, KITTEN_VOICES), { model: 'nano-0.8', voice: 'Jasper' });
  const fixed = kittenUpToDate({ model: 'kitten-2-nano', language: 'ja', weights: 'fp32', voice: 'zzz' }, KITTEN_VOICES);
  assert.deepEqual([fixed.language, fixed.weights, fixed.voice], ['en', 'int8', kitten2Voices('kitten-2-nano', 'en')[0].key]);
  const japanese = kittenUpToDate({ model: 'kitten-2-mini', language: 'ja', weights: 'fp32', voice: 'zzz' }, KITTEN_VOICES);
  assert.deepEqual([japanese.language, japanese.weights, japanese.voice], ['ja', 'int8', kitten2Voices('kitten-2-mini', 'ja')[0].key]);
  const kept = kittenUpToDate({ model: 'kitten-2-nano', language: 'en', weights: 'int4', voice: 'x' }, KITTEN_VOICES);
  assert.equal(kept.weights, 'int4');
});

test('settings.js knows the Kitten 2 model ids without loading the catalog', () => {
  assert.deepEqual(KITTEN2_MODEL_IDS, Object.keys(KITTEN2_MODELS));
  for (const id of KITTEN2_MODEL_IDS) assert.equal(KITTEN_MODEL_NAMES[id], KITTEN2_MODELS[id].name, 'and their names');
});

test('the player and backup notices name Kitten TTS 2 by its model; Nano 0.8 as in 1.7', () => {
  const mini = { engine: 'kitten', kitten: { model: 'kitten-2-mini', language: 'ja', weights: 'int4', voice: 'yuki' } };
  assert.equal(voiceLabel(mini), 'Kitten TTS 2 Mini · Yuki');
  assert.equal(voiceName(mini), 'Kitten TTS 2 Mini');
  assert.equal(voiceName({ engine: 'kitten', kitten: { ...mini.kitten, model: 'kitten-2-nano', language: 'en', voice: 'eleanor' } }), 'Kitten TTS 2 Nano');
  for (const kitten of [{ voice: 'Jasper' }, { model: 'nano-0.8', voice: 'Jasper' }]) {
    assert.equal(voiceLabel({ engine: 'kitten', kitten }), 'Kitten TTS · Jasper');
    assert.equal(voiceName({ engine: 'kitten', kitten }), 'Kitten TTS');
  }
});

test('speech settings: Nano 0.8 is keyed by voice alone (as before); Kitten 2 by model, language, weights and voice', () => {
  const s = structuredClone(DEFAULT_SETTINGS);
  assert.deepEqual(speechFields(s, 'kitten'), { voice: 'Jasper' });
  s.kitten = { ...s.kitten, model: 'kitten-2-mini', voice: 'v', remembered: { 'nano-0.8': { voice: 'Jasper' } } };
  assert.deepEqual(speechFields(s, 'kitten'), { model: 'kitten-2-mini', language: 'en', weights: 'int8', voice: 'v' });
});

test('SHA-256 as hex', async () => {
  assert.equal(await sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('Kitten 2 files go through the same pins and verified fetch as the other voices', async () => {
  const repos = kitten2Pins();
  const pins = { ...MODEL_PINS, repos: { ...MODEL_PINS.repos, ...repos } };
  // Its repositories are new ones: nothing the generated pins already cover is replaced.
  for (const repo of Object.keys(repos)) assert.equal(Object.hasOwn(MODEL_PINS.repos, repo), false);
  for (const model of Object.keys(KITTEN2_MODELS)) {
    const { repo, revision } = KITTEN2_MODELS[model];
    for (const [language, weights] of kitten2Languages(model).flatMap((lang) => [[lang, 'int8'], [lang, 'int4']])) {
      for (const file of Object.values(kitten2Files(model, language, weights))) {
        const url = pinnedUrl(pins, repo, file.file);
        assert.equal(url, kitten2Url(model, file.file));
        assert.deepEqual(resolvePin(pins, url).entry, { sha256: file.sha256, size: file.bytes });
        assert.equal(resolvePin(pins, url).revision, revision);
      }
    }
  }
  // Bytes that don't match the catalog are refused, as for every other model file.
  const vocab = KITTEN2_MODELS['kitten-2-nano'].vocab;
  const fetchFake = async () => new Response(new Uint8Array(vocab.bytes));
  const caches = { open: async () => ({ match: async () => undefined, put: async () => {}, delete: async () => true }), has: async () => false };
  const verified = createVerifiedFetch({ pins, fetch: fetchFake, caches });
  await assert.rejects(verified(kitten2Url('kitten-2-nano', vocab.file)), { code: 'model-integrity' });
});
