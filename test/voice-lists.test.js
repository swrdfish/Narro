import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  voiceChoices, modelChoices, chooseVoice, chooseModel, describeVoice, savedVoice, VOICE_PATHS, loadLocalServerLists, loadElevenLabsVoices,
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
  const fetch = async () => ({ ok: true, json: async () => ({ voices: [{ voice_id: 'v1', name: 'George', labels: { accent: 'British', gender: 'male' } }, { name: 'no id' }] }) });
  assert.deepEqual(await loadElevenLabsVoices('key', { fetch }), [{ value: 'v1', label: 'George', detail: 'British · male' }]);
  await assert.rejects(loadElevenLabsVoices('bad', { fetch: async () => ({ ok: false, status: 401 }) }), /ElevenLabs 401/);
});
