import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  voiceChoices, modelChoices, chooseVoice, chooseModel, describeVoice, savedVoice, VOICE_PATHS, loadLocalServerLists, loadElevenLabsVoices,
  savedModel, savedLanguage, savedWeights, languageChoices, weightChoices, applyChoice,
} from '../src/voice-lists.js';
import { DEFAULT_SETTINGS, KOKORO_VOICES } from '../src/settings.js';
import { ENGINE_ORDER } from '../src/engine-info.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const fresh = (change = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...change });

test('every engine lists its voices, with the saved one always among them', () => {
  for (const engine of ENGINE_ORDER) assert.ok(VOICE_PATHS[engine], engine);
  const settings = fresh({ kokoro: { ...DEFAULT_SETTINGS.kokoro, voice: 'retired_voice' } });
  const choices = voiceChoices('kokoro', settings, { models });
  assert.equal(choices[0].value, 'retired_voice', 'never changed unasked');
  assert.equal(choices.length, Object.keys(KOKORO_VOICES).length + 1);
  assert.equal(new Set(choices.map((choice) => choice.value)).size, choices.length, 'no repeats');
  const heart = choices.find((choice) => choice.value === 'af_heart');
  assert.deepEqual(heart, { value: 'af_heart', label: 'Heart', detail: 'US English · female', group: 'US English' });
});

test('a local server offers the names typed for it, then those it reports', () => {
  const settings = fresh({ localServer: { ...DEFAULT_SETTINGS.localServer, voices: 'af_bella, af_bella+af_sky', voice: 'af_bella' } });
  const choices = voiceChoices('localServer', settings, { live: { localServer: ['am_adam', 'af_bella'] } });
  assert.deepEqual(choices.map((choice) => choice.value), ['af_bella', 'af_bella+af_sky', 'am_adam']);
  assert.equal(choices.at(-1).detail, 'Listed by your server');
});

test('models come with what they cost a minute; engines without a model choice give null', () => {
  const choices = modelChoices('openai', fresh(), { models, today: new Date('2026-12-03T12:00:00') });
  const mini = choices.find((choice) => choice.value === 'gpt-realtime-2.1-mini');
  assert.match(mini.detail, /About \$0\.024 a minute/);
  assert.equal(modelChoices('kokoro', fresh(), { models }), null);
  assert.equal(modelChoices('localServer', fresh(), { models }), null, 'typed on the settings page');
  // A model past its shutdown is left out.
  const after = modelChoices('openai', fresh({ openai: { ...DEFAULT_SETTINGS.openai, model: 'gpt-realtime-2.1' } }), { models, today: new Date('2027-02-01T12:00:00') });
  assert.equal(after.some((choice) => choice.value === 'gpt-4o-mini-tts'), false);
});

test('choosing a model keeps the voice if the model has it, and otherwise moves to its default', () => {
  const settings = fresh({ openai: { ...DEFAULT_SETTINGS.openai, model: 'gpt-4o-mini-tts', voice: 'coral' } });
  chooseModel(settings, 'openai', 'gpt-realtime-2.1-mini');
  assert.equal(settings.openai.voice, 'coral', 'both have coral');
  chooseModel(settings, 'openai', 'gpt-4o-mini-tts');
  chooseVoice(settings, 'openai', 'nova');
  chooseModel(settings, 'openai', 'gpt-realtime-2.1-mini');
  assert.equal(settings.openai.voice, DEFAULT_SETTINGS.openai.voice);

  const router = fresh({ openrouter: { ...DEFAULT_SETTINGS.openrouter, model: 'a', voice: 'x' } });
  chooseModel(router, 'openrouter', 'b', { live: { openrouter: { b: { name: 'B', voices: ['y', 'z'] } } } });
  assert.equal(router.openrouter.voice, 'y');
  chooseVoice(router, 'openrouter', 'z');
  assert.equal(savedVoice(router, 'openrouter'), 'z');
});

test('the voice in words, for the popup', () => {
  assert.deepEqual(describeVoice(fresh({ engine: 'kokoro', kokoro: { ...DEFAULT_SETTINGS.kokoro, voice: 'af_heart' } }), { models }), {
    engine: 'kokoro', engineName: 'Kokoro', name: 'Heart', detail: 'Kokoro · US English · female · free, offline', cost: 'free', icon: 'chip',
  });
  const openai = describeVoice(fresh({ engine: 'openai', openai: { ...DEFAULT_SETTINGS.openai, model: 'gpt-realtime-2.1-mini', voice: 'marin' } }), { models });
  assert.equal(openai.detail, 'OpenAI · gpt-realtime-2.1-mini · paid');
  const server = describeVoice(fresh({ engine: 'localServer', localServer: { ...DEFAULT_SETTINGS.localServer, baseUrl: 'http://box:8880/v1', voice: 'v' } }), {});
  assert.equal(server.cost, 'unknown');
  assert.match(server.detail, /cost unknown$/);
});

test('a local server\'s lists: its key only when it has one, empty lists when it can\'t answer', async () => {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push([url, init.headers]);
    if (url.endsWith('/audio/voices')) return { ok: true, json: async () => ({ voices: ['af_heart', 'am_adam'] }) };
    return { ok: true, json: async () => ({ data: [{ id: 'kokoro' }] }) };
  };
  assert.deepEqual(await loadLocalServerLists({ baseUrl: 'http://box:8880/v1/', apiKey: '' }, { fetch }), { voices: ['af_heart', 'am_adam'], models: ['kokoro'] });
  assert.deepEqual(asked.map(([url]) => url).sort(), ['http://box:8880/v1/audio/voices', 'http://box:8880/v1/models']);
  assert.deepEqual(asked[0][1], {});
  await loadLocalServerLists({ baseUrl: 'http://box:8880/v1', apiKey: 'k' }, { fetch });
  assert.equal(asked.at(-1)[1].Authorization, 'Bearer k');
  const down = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await loadLocalServerLists({ baseUrl: 'http://box/v1' }, { fetch: down }), { voices: [], models: [] });
  assert.deepEqual(await loadLocalServerLists({ baseUrl: '' }, { fetch: down }), { voices: [], models: [] });
});

test('ElevenLabs\' voices, named and described', async () => {
  const labels = { accent: 'British', gender: 'male' };
  const fetch = async () => ({ ok: true, json: async () => ({ voices: [{ voice_id: 'v1', name: 'George', labels, preview_url: 'https://example.invalid/g.mp3' }, { name: 'no id' }] }) });
  // The labels and ElevenLabs' sample go to the voice picker, whose preview of a sample is free.
  assert.deepEqual(await loadElevenLabsVoices('key', { fetch }), [{ value: 'v1', label: 'George', detail: 'British · male', labels, sampleUrl: 'https://example.invalid/g.mp3' }]);
  await assert.rejects(loadElevenLabsVoices('bad', { fetch: async () => ({ ok: false, status: 401 }) }), /ElevenLabs 401/);
});

// --- Kitten TTS: Nano 0.8, or Kitten TTS 2 Nano or Mini in one of their languages ---

// Kitten settings as Narro 1.7 saved them: a voice and nothing else.
const kitten17 = () => fresh({ engine: 'kitten', kitten: { voice: 'Bruno' } });

test('Kitten: settings saved before Kitten TTS 2 read as Nano 0.8, with no language or weights to choose', () => {
  const settings = kitten17();
  assert.equal(savedModel(settings), 'nano-0.8');
  assert.equal(savedLanguage(settings), '');
  assert.equal(savedWeights(settings), '');
  assert.equal(languageChoices('kitten', settings), null);
  assert.equal(weightChoices('kitten', settings), null);
  assert.equal(voiceChoices('kitten', settings).length, 8, 'its 8 English voices');
  assert.deepEqual(modelChoices('kitten', settings).map(({ value, label, detail }) => [value, `${label} · ${detail}`]), [
    ['nano-0.8', 'Kitten TTS Nano 0.8 · English · 8 voices'],
    ['kitten-2-nano', 'Kitten TTS 2 Nano · 8 languages'],
    ['kitten-2-mini', 'Kitten TTS 2 Mini · 16 languages, Japanese included'],
  ]);
});

test('Kitten: Japanese is offered with the Mini only; choosing it gives Japanese voices', () => {
  const settings = kitten17();
  applyChoice(settings, { model: 'kitten-2-nano' });
  assert.equal(languageChoices('kitten', settings).length, 8);
  assert.equal(languageChoices('kitten', settings).some((choice) => choice.value === 'ja'), false, 'not the Nano\'s');
  applyChoice(settings, { language: 'ja' });
  assert.equal(settings.kitten.language, 'en', 'a language the model can\'t read changes nothing');

  applyChoice(settings, { model: 'kitten-2-mini' });
  const languages = languageChoices('kitten', settings);
  assert.equal(languages.length, 16);
  assert.deepEqual(languages.find((choice) => choice.value === 'ja'), { value: 'ja', label: 'Japanese' });
  const labels = languages.map((choice) => choice.label);
  assert.deepEqual(labels, [...labels].sort((a, b) => a.localeCompare(b, 'en')), 'in alphabetical order');

  applyChoice(settings, { language: 'ja' });
  assert.deepEqual([settings.kitten.model, settings.kitten.language, settings.kitten.voice], ['kitten-2-mini', 'ja', 'yuki']);
  assert.deepEqual(voiceChoices('kitten', settings).map(({ value, label, detail }) => `${value} ${label} · ${detail}`), [
    'yuki Yuki · Japanese · female', 'sakura Sakura · Japanese · female', 'haruka Haruka · Japanese · female',
    'aoi Aoi · Japanese · female', 'haruto Haruto · Japanese · male',
  ]);
  const described = describeVoice(settings);
  assert.equal(described.name, 'Yuki');
  assert.equal(described.detail, 'Kitten TTS 2 Mini · Japanese · female · free, offline');
});

test('Kitten: the weights, each with its download; the 4-bit ones are smaller, and stay with the language', () => {
  const settings = kitten17();
  applyChoice(settings, { model: 'kitten-2-mini', language: 'ja' });
  const weights = weightChoices('kitten', settings);
  assert.deepEqual(weights.map((choice) => choice.label), ['Standard (8-bit)', 'Smaller (4-bit)']);
  const [standard, smaller] = weights.map((choice) => Number(/^(\d+) MB download$/.exec(choice.detail)[1]));
  assert.ok(smaller > 0 && smaller < standard, `${smaller} MB < ${standard} MB`);
  assert.equal(savedWeights(settings), 'int8', 'standard unless chosen');
  applyChoice(settings, { weights: 'int4' });
  assert.equal(settings.kitten.weights, 'int4');
  applyChoice(settings, { weights: 'fp16' });
  assert.equal(settings.kitten.weights, 'int4', 'only the weights offered');
  applyChoice(settings, { language: 'de' });
  assert.equal(settings.kitten.weights, 'int4');
  assert.equal(settings.kitten.voice, voiceChoices('kitten', settings)[0].value, 'German\'s first voice');
});

test('Kitten: from the Mini in Japanese, the Nano reads English; each model gets its own choice back', () => {
  const settings = kitten17();
  applyChoice(settings, { model: 'kitten-2-mini', language: 'ja' });
  applyChoice(settings, { voice: 'haruto' });
  applyChoice(settings, { model: 'kitten-2-nano' });
  assert.equal(settings.kitten.language, 'en');
  assert.ok(voiceChoices('kitten', settings).some((choice) => choice.value === settings.kitten.voice), 'a voice the Nano has');
  applyChoice(settings, { model: 'nano-0.8' });
  assert.deepEqual([savedModel(settings), settings.kitten.voice], ['nano-0.8', 'Bruno'], 'the 1.7 voice back');
  applyChoice(settings, { model: 'kitten-2-mini' });
  assert.deepEqual([settings.kitten.language, settings.kitten.voice], ['ja', 'haruto']);
});

test('a choice for another engine than Kitten is as before: model first, then the voice', () => {
  const settings = fresh({ engine: 'openai', openai: { ...DEFAULT_SETTINGS.openai, model: 'gpt-4o-mini-tts', voice: 'nova' } });
  applyChoice(settings, { model: 'gpt-realtime-2.1-mini' });
  assert.equal(settings.openai.voice, 'marin');
  applyChoice(settings, { voice: 'cedar' });
  assert.equal(settings.openai.voice, 'cedar');
  const supertonic = fresh({ engine: 'supertonic' });
  applyChoice(supertonic, { language: 'ko' });
  assert.equal(supertonic.supertonic.language, 'ko');
  applyChoice(supertonic, { language: 'xx' });
  assert.equal(supertonic.supertonic.language, 'ko', 'only its languages');
  assert.equal(weightChoices('supertonic', supertonic), null);
});
