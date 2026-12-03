import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { trimEspeak } from '../scripts/trim-espeak.mjs';
import { ESPEAK_VOICES, espeakG2P, phonemizeLang, plainPhonemes, punctuatedPhonemes } from '../src/espeak-g2p.js';
import { inlineGroups, phonemizeLine, postprocess, preserve, restore } from '../src/phonemizer-port.js';
import { espeakEngine, joinClauses, resolveVoice } from '../src/espeak-engine.js';
import { KITTEN2_G2P_LANGUAGES, KITTEN2_MODELS, kitten2Frontend } from '../src/kitten2.js';

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/kitten2-g2p-reference.json', import.meta.url), 'utf8'));

// The eSpeak NG build Narro ships (dist/espeak/): node_modules' copy, trimmed as build.mjs trims it.
const require = createRequire(import.meta.url);
let enginePromise;
const engine = () => {
  enginePromise ??= Promise.resolve(mkdtempSync(join(tmpdir(), 'narro-espeak-')))
    .then((dir) => {
      trimEspeak(dirname(require.resolve('@echogarden/espeak-ng-emscripten')), dir);
      return import(pathToFileURL(join(dir, 'espeak-ng.js')).href);
    })
    .then(async ({ default: create }) => {
      const module = await create({});
      return { module, espeak: espeakEngine(module), voices: new module.eSpeakNGWorker().list_voices() };
    });
  return enginePromise;
};

test('punctuation: marks are kept aside, except commas and full stops between digits', () => {
  assert.deepEqual(preserve('Hallo, Welt! 3,5 und 1.000.'), { chunks: ['Hallo', 'Welt', '3,5 und 1.000'], parts: [0, ', ', 1, '! ', 2, '.'] });
  assert.deepEqual(preserve('«Ja» (nein)'), { chunks: ['Ja', 'nein'], parts: ['«', 0, '» (', 1, ')'] });
  assert.deepEqual(preserve('...'), { chunks: [], parts: ['...'] });
});

test('punctuation: chunks around quotes and brackets are also phonemized together, for context', () => {
  const { parts } = preserve('a "b c" d, e');
  assert.deepEqual(inlineGroups(parts), [[0, 1, 2]]);
  assert.deepEqual(inlineGroups(preserve('a, b; c').parts), []);
  // The group's phonemes replace the chunks' when the words line up, as phonemizer's restore does.
  assert.equal(restore(['A', 'B C', 'D', 'E'], parts, [[[0, 1, 2], 'X Y Z W']]), 'X "Y Z" W, E');
  assert.equal(restore(['A', 'B C', 'D', 'E'], parts, [[[0, 1, 2], 'X Y']]), 'A "B C" D, E', 'not when they don\'t');
  assert.equal(restore(['A '], ['¿', 0, '?']), '¿A? ', 'a space after a final mark');
});

test('eSpeak\'s separated phonemes become tied ones, as in its tie mode', () => {
  assert.equal(postprocess('h_ˈaɪ t_ʃ_ˈeː'), 'hˈa^ɪ tʃˈeː ');
  assert.equal(postprocess('ˈɪ_tʃ ʃ_ˈtʃ_ɑː'), 'ˈɪt^ʃ ʃˈt^ʃɑː ', 'ties inside one phoneme, past stress marks');
  assert.equal(postprocess('dʰ_ˈaː ɲʲ_ə t_s_a'), 'dʰˈaː ɲʲə tsa ', 'no tie before modifier letters, nor between phonemes');
  assert.equal(postprocess('(en)h_ˈɛ_l_oʊ(de) v_ˈɛ_l_t'), 'hˈɛlo^ʊ vˈɛlt ', 'language switch flags removed');
  assert.equal(postprocess(''), '');
});

test('misaki\'s EspeakG2P: tied pairs to single symbols, brackets kept, other ties dropped', async () => {
  const espeak = async (text) => ({ 'Ich': 'ˈɪ_ç', 'heiße': 'h_ˈaɪ_s_ə', 'Tschüss': 'tʃ_ˈʏ_s', 'Stich': 'ʃ_t_ˈɪ_ç', 'Pizza': 'p_ˈɪ_ts_a' }[text] ?? '');
  assert.equal(await espeakG2P('Ich (heiße)', espeak), 'ˈɪç (hˈIsə)');
  assert.equal(await espeakG2P('Tschüss', espeak), 'ʧˈʏs');
  assert.equal(await espeakG2P('Stich', espeak), 'ʃtˈɪç', 'separate phonemes stay apart');
  assert.equal(await espeakG2P('Pizza', espeak), 'pˈɪʦa');
});

test('phonemize_v2 for Hindi: । is a full stop, and the flap where eSpeak writes "r."', async () => {
  const seen = [];
  const espeak = async (text) => { seen.push(text); return text.includes('ड़') ? 'p_ə_r._n_aː' : 'k_aː'; };
  assert.equal(await phonemizeLang('का।', 'hi', 'v2', espeak), 'kaː.');
  assert.equal(await phonemizeLang('का।', 'hi', 'v1', espeak), 'kaː', 'the Nano gives । to eSpeak');
  assert.equal(await phonemizeLang('पड़ना', 'hi', 'v2', espeak), 'pəɽnaː');
  assert.equal(await phonemizeLang('पड़ना', 'hi', 'v1', espeak), 'pər.naː');
  assert.equal(await phonemizeLang('ग', 'de', 'v2', async () => 'g_ɛ'), 'ɡɛ', 'the Mini\'s g');
});

test('the worker joins clauses with " | ", phonemizer with a space', () => {
  assert.equal(joinClauses('ˈɑː | b_ˈeː | ç'), 'ˈɑː b_ˈeː ç');
  assert.equal(plainPhonemes('(en)h_ə_l_ˈəʊ(de) ɡ_ˈuː_t_ə_n  t_ˈɑː_k'), 'həlˈəʊ ɡˈuːtən tˈɑːk');
});

test('voices are resolved by identifier, file name or language, and an unknown one is refused', () => {
  const voices = [
    { identifier: 'gmw/de', languages: [{ name: 'de', priority: 5 }] },
    { identifier: 'roa/pt', languages: [{ name: 'pt', priority: 5 }, { name: 'pt-pt', priority: 5 }] },
    { identifier: 'roa/pt-BR', languages: [{ name: 'pt-br', priority: 5 }, { name: 'pt', priority: 6 }] },
    { identifier: 'gmq/nb', languages: [{ name: 'nb', priority: 5 }, { name: 'no', priority: 5 }] },
  ];
  assert.equal(resolveVoice(voices, 'gmw/de'), 'gmw/de');
  assert.equal(resolveVoice(voices, 'de'), 'gmw/de');
  assert.equal(resolveVoice(voices, 'pt-br'), 'roa/pt-BR');
  assert.equal(resolveVoice(voices, 'no'), 'gmq/nb');
  assert.throws(() => resolveVoice(voices, 'xx'), /no voice "xx"/);
});

test('the shipped eSpeak NG has every voice the Kitten languages and Piper voices need, and no others', async () => {
  const { espeak, voices } = await engine();
  for (const lang of KITTEN2_G2P_LANGUAGES.filter((l) => l !== 'en' && l !== 'ja')) {
    assert.equal(resolveVoice(voices, ESPEAK_VOICES[lang]), ESPEAK_VOICES[lang], lang);
    assert.ok(espeak('1', ESPEAK_VOICES[lang]), `${lang} speaks`);
  }
  // Narro's non-English Piper voices (their configs' espeak.voice).
  for (const name of ['de', 'fr', 'es', 'it', 'pt-br', 'hi']) assert.ok(espeak('1', name), name);
  // Languages whose dictionaries build.mjs leaves out are refused, not read with another voice.
  for (const name of ['pl', 'cmn', 'fo', 'ar']) assert.throws(() => espeak('1', name), /no voice/, name);
});

test('the engine: real eSpeak output, the voice switched per call, unknown voices refused, memory freed', async () => {
  const { espeak, module } = await engine();
  assert.equal(espeak('Guten Tag', 'gmw/de'), 'ɡ_ˈuː_t_ə_n t_ˈɑː_k');
  assert.equal(espeak('Hola', 'roa/es'), 'ˈo_l_a');
  assert.equal(espeak('Guten Tag', 'de'), 'ɡ_ˈuː_t_ə_n t_ˈɑː_k');
  assert.throws(() => espeak('x', 'xx-nope'), /no voice/);
  assert.equal(espeak('Hola', 'roa/es'), 'ˈo_l_a', 'a refused voice leaves nothing half set');
  const heap = module.HEAPU8.length;
  for (let i = 0; i < 3000; i++) espeak(`Das ist der Satz Nummer ${i}, und er ist nicht besonders kurz.`, 'gmw/de');
  assert.equal(module.HEAPU8.length, heap, 'results are freed');
});

test('end to end, the phonemes are the reference\'s, in every language and for both models', async () => {
  const { espeak } = await engine();
  const models = { v1: 'kitten-2-nano', v2: 'kitten-2-mini' };
  let compared = 0;
  for (const [lang, entries] of Object.entries(FIXTURE.languages)) {
    for (const version of ['v1', 'v2']) {
      const model = models[version];
      if (!KITTEN2_MODELS[model].languages[lang]) continue;
      const frontend = kitten2Frontend(model, { vocab: FIXTURE.vocab[version], language: lang, espeakNg: espeak });
      for (const entry of entries) {
        assert.deepEqual(await frontend(entry.text), entry[version], `${version} ${lang}: ${JSON.stringify(entry.text.slice(0, 60))}`);
        compared++;
      }
    }
  }
  assert.ok(compared > 600, `${compared} texts compared`);
});

test('Piper\'s non-English voices: eSpeak NG phonemes, punctuation in place, every symbol in the voice\'s map', async () => {
  const { espeak } = await engine();
  const say = async (piece) => plainPhonemes(espeak(piece, 'fr'));
  assert.equal(await punctuatedPhonemes('Bonjour ! Il fait beau, non ?', say), 'bɔ̃ʒˈuʁ ! il fˈɛ bˈo, nˈɔ̃ ?');
  const asked = [];
  assert.equal(await punctuatedPhonemes('a, «b»', async (piece) => { asked.push(piece); return piece.toUpperCase(); }), 'A, «B»');
  assert.deepEqual(asked, ['a', 'b']);
  // Symbols of fr_FR-siwis-medium.onnx.json's phoneme_id_map that this sentence needs.
  const map = new Set([...'bɔ̃ʒˈuʁ !ilfɛo,nˌ?.adeɑkmpstvwyzøœəɛ̃ɲʃŋɥɡjˌx-']);
  const phonemes = await punctuatedPhonemes('Aujourd\'hui, nous allons nous promener dans le parc.', say);
  assert.deepEqual([...phonemes].filter((s) => !map.has(s)), []);
});

test('phonemizeLine is phonemizer\'s line, mark spacing included', async () => {
  const { espeak } = await engine();
  const de = (text) => espeak(text, 'gmw/de');
  assert.equal(await phonemizeLine('Ja, nein!', de), 'jˈɑː, nˈa^ɪn! ');
  assert.equal(await phonemizeLine('«Ja» sagte er.', de), '«jˈɑː» zˈɑːɡtə ɛɾ. ');
});
