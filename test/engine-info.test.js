import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { engineFacts, engineCost, ENGINE_ORDER, ENGINE_FILTERS, deviceFor, modelName } from '../src/engine-info.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const settings = structuredClone(DEFAULT_SETTINGS);
const today = new Date('2026-12-03T12:00:00');
const facts = (engine, extra = {}) => engineFacts(engine, { models, settings, today, ...extra });

test('every engine has a card, and a local server is the only one whose cost is unknown', () => {
  assert.equal(new Set(ENGINE_ORDER).size, 10);
  assert.deepEqual(ENGINE_ORDER.filter((engine) => engineCost(engine) === 'unknown'), ['localServer']);
  assert.deepEqual(ENGINE_ORDER.filter((engine) => engineCost(engine) === 'paid'), ['openai', 'gemini', 'elevenlabs', 'openrouter']);
  const server = facts('localServer');
  assert.equal(server.price, 'Cost unknown');
  assert.match(server.priceNotes[0], /Narro can't tell which/);
  assert.equal(server.tags.includes('free'), false, 'never filed under Free');
  assert.equal(server.tags.includes('offline'), true);
  assert.equal(server.needsKey, 'maybe');
});

test('a cloud price is the chosen model\'s, from models.json, with the others and any change to come', () => {
  const gemini = facts('gemini', { settings: { ...settings, gemini: { model: 'gemini-3.8-flash-tts' } } });
  assert.equal(gemini.price, '$0.0135 a minute');
  assert.match(gemini.priceNotes[0], /^With Gemini 3\.8 Flash TTS\. Other models: \$0\.009 a minute\.$/);
  assert.equal(gemini.priceNotes[1], '$0.027 a minute from 1 Jan 2027.');
  // After the change, the new price is the price.
  const later = engineFacts('gemini', { models, settings: { ...settings, gemini: { model: 'gemini-3.8-flash-tts' } }, today: new Date('2027-02-01T12:00:00') });
  assert.equal(later.price, '$0.027 a minute');
  assert.equal(later.priceNotes.length, 1);

  const estimated = facts('openai', { settings: { ...settings, openai: { model: 'gpt-4o-mini-tts' } } });
  assert.match(estimated.price, /^About \$0\.0144 a minute$/, 'an estimate says so');
  assert.equal(facts('openrouter').price, 'Priced per model');
  // ElevenLabs bills the text: its rate, and the pace its estimate a minute assumes, as models.json gives them.
  const eleven = facts('elevenlabs', { settings: { ...settings, elevenlabs: { model: 'eleven_v4' } } });
  assert.equal(eleven.price, 'About $0.08 a minute');
  assert.equal(eleven.priceNotes[0], '$0.08 per 1,000 characters, at about 1,000 a minute.');
  assert.equal(eleven.priceNotes[1], 'With v4. Other models: $0.04 to $0.08 a minute.');
  const turbo = facts('elevenlabs', { settings: { ...settings, elevenlabs: { model: 'eleven_v4_turbo' } } });
  assert.equal(turbo.priceNotes[0], '$0.04 per 1,000 characters, at about 1,000 a minute.');
  // A rate with no figure a minute is shown as the rate, never as a made-up minute.
  const byText = engineFacts('elevenlabs', {
    models: { elevenlabs: { m: 'M' }, cost: { elevenlabs: { m: { prices: [{ per1kCharacters: 0.05 }] } } } },
    settings: { elevenlabs: { model: 'm' } }, today,
  });
  assert.equal(byText.price, '$0.05 per 1,000 characters');
  assert.equal(byText.priceNotes[0], '$0.05 per 1,000 characters.');
  const unpriced = facts('openai', { settings: { ...settings, openai: { model: 'some-new-model' } } });
  assert.equal(unpriced.price, 'Paid');
  assert.match(unpriced.priceNotes[0], /No price listed/);
});

test('downloads follow the device the voice will use', () => {
  const auto = { ...settings, kokoro: { ...settings.kokoro, device: 'auto' } };
  assert.equal(deviceFor(auto, 'kokoro', true), 'webgpu');
  assert.equal(deviceFor(auto, 'kokoro', false), 'wasm');
  assert.equal(deviceFor({ kokoro: { device: 'wasm' } }, 'kokoro', true), 'wasm');
  const gpu = facts('kokoro', { settings: auto, webGpu: true });
  assert.equal(gpu.download, `${Math.round(models.local.kokoro.webgpu.downloadMB)} MB once`);
  assert.ok(gpu.downloadNotes.includes('Auto uses WebGPU on this computer.'));
  const cpu = facts('kokoro', { settings: auto, webGpu: false });
  assert.equal(cpu.download, `${Math.round(models.local.kokoro.wasm.downloadMB)} MB once`);
  assert.match(facts('piper').download, /^\d+(–\d+)? MB per voice$/);
  assert.equal(facts('localServer').download, 'Nothing in Chrome');
  assert.equal(facts('openai').download, 'Nothing to download');
});

test('offline, in words', () => {
  assert.equal(facts('openai').offline, 'Needs the internet');
  assert.equal(facts('kitten').offline, 'Works offline after the download');
  assert.equal(facts('system').offline, 'Mostly; some system voices use the internet');
});

test('the filters', () => {
  const shown = (id) => ENGINE_ORDER.filter((engine) => ENGINE_FILTERS.find(([f]) => f === id)[2](facts(engine)));
  assert.deepEqual(shown('all'), ENGINE_ORDER);
  assert.deepEqual(shown('free'), ['kokoro', 'piper', 'supertonic', 'kitten', 'system']);
  assert.deepEqual(shown('offline'), ['kokoro', 'piper', 'supertonic', 'kitten', 'localServer', 'system']);
  assert.deepEqual(shown('cloud'), ['openai', 'gemini', 'elevenlabs', 'openrouter']);
});

test('a model\'s short name comes from its label', () => {
  assert.equal(modelName('gpt-realtime-2.1-mini · newest, fast', 'x'), 'gpt-realtime-2.1-mini');
  assert.equal(modelName(undefined, 'model-id'), 'model-id');
});
