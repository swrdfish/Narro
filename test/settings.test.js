import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getSettings, saveSettings, updateSettings, bringUpToDate, isShutDown, speechFields, DEFAULT_SETTINGS, SHUTS_DOWN, isRealtimeModel, openaiVoicesFor, OPENAI_VOICES, OPENAI_REALTIME_VOICES, GEMINI_VOICES,
} from '../src/settings.js';

// Makes chrome.storage.local answer with these saved settings.
function stored(saved) {
  globalThis.chrome = { storage: { local: { get: async () => ({ settings: saved }) } } };
}

test('saved choices follow retired models to their replacements, and drop voices the model lacks', async () => {
  stored({
    openai: { model: 'tts-1-hd', voice: 'fable', apiKey: 'sk-keep' },
    gemini: { model: 'gemini-2.5-pro-preview-tts', voice: 'Puck' },
    elevenlabs: { model: 'eleven_turbo_v2_5', voiceId: 'my-voice' },
  });
  const settings = await getSettings();
  assert.equal(settings.openai.model, 'gpt-realtime-2.1-mini');
  assert.equal(settings.elevenlabs.model, 'eleven_flash_v2_5', 'deprecated Turbo v2.5 → Flash v2.5, its named replacement');
  assert.equal(settings.elevenlabs.voiceId, 'my-voice');
  assert.equal(settings.openai.voice, 'marin', "fable isn't a Realtime voice");
  assert.equal(settings.openai.instructions, DEFAULT_SETTINGS.openai.instructions, 'the rest of the settings are kept');
  assert.equal('apiKey' in settings.openai, false, 'a key left in old settings is never handed out (see secrets.js)');
  assert.equal(settings.gemini.model, 'gemini-3.8-flash-tts');
  assert.equal(settings.gemini.voice, 'Puck', 'a voice the model still has is kept');
});

test('a Realtime model never keeps a voice from the speech endpoint that it lacks', async () => {
  stored({ openai: { model: 'gpt-realtime-2.1', voice: 'nova' } });
  assert.equal((await getSettings()).openai.voice, 'marin');
});

test('choices that are still offered are left alone', async () => {
  stored({ openai: { model: 'gpt-4o-mini-tts', voice: 'nova' }, gemini: { model: 'gemini-3.8-flash-lite-tts', voice: 'Aoede' }, elevenlabs: { model: 'eleven_v4' } });
  const settings = await getSettings();
  assert.equal(settings.elevenlabs.model, 'eleven_v4');
  assert.equal(settings.openai.model, 'gpt-4o-mini-tts');
  assert.equal(settings.openai.voice, 'nova');
  assert.equal(settings.gemini.model, 'gemini-3.8-flash-lite-tts');
  assert.equal(settings.gemini.voice, 'Aoede');
});

test('without saved settings, the defaults have a voice each model has', async () => {
  stored(undefined);
  const settings = await getSettings();
  assert.equal(settings.openai.model, DEFAULT_SETTINGS.openai.model);
  assert.ok(isRealtimeModel(settings.openai.model));
  assert.ok(OPENAI_REALTIME_VOICES.includes(settings.openai.voice));
  assert.equal(settings.gemini.model, 'gemini-3.8-flash-tts');
  assert.equal(settings.openai.voice, 'marin');
  assert.equal(settings.gemini.voice, 'Leda');
  assert.equal(settings.openrouter.voice, 'Leda', 'OpenRouter starts on the same Gemini model and voice');
  assert.ok(GEMINI_VOICES.includes(settings.gemini.voice));
});

test('the two OpenAI model families have their own voices', () => {
  assert.deepEqual(openaiVoicesFor('gpt-realtime-2.1-mini'), OPENAI_REALTIME_VOICES);
  assert.deepEqual(openaiVoicesFor('gpt-4o-mini-tts'), OPENAI_VOICES);
  for (const voice of ['fable', 'nova', 'onyx']) {
    assert.ok(OPENAI_VOICES.includes(voice) && !OPENAI_REALTIME_VOICES.includes(voice), voice);
  }
});

test('a saved GPT-Live choice moves to gpt-realtime-2.1-mini, and a voice only GPT-Live had to the default', async () => {
  stored({ openai: { model: 'gpt-live-1.1', voice: 'halo', apiKey: 'sk-keep' } });
  let settings = await getSettings();
  assert.equal(settings.openai.model, 'gpt-realtime-2.1-mini');
  assert.equal(settings.openai.voice, 'marin');
  assert.equal('apiKey' in settings.openai, false);

  stored({ openai: { model: 'gpt-live-1', voice: 'cedar' } });
  settings = await getSettings();
  assert.equal(settings.openai.model, 'gpt-realtime-2.1-mini');
  assert.equal(settings.openai.voice, 'cedar', 'a voice the Realtime models share is kept');
});

// --- Models that shut down on a set date -----------------------------------------------------------------

test('a model is offered until the day it shuts down, and not after', () => {
  assert.equal(isShutDown('openai', 'gpt-4o-mini-tts', new Date('2027-01-05T23:59:59')), false);
  assert.equal(isShutDown('openai', 'gpt-4o-mini-tts', new Date('2027-01-06T00:00:00')), true, 'from the start of the day');
  assert.equal(isShutDown('openai', 'gpt-realtime-2.1-mini', new Date('2030-01-01')), false, 'a model with no shutdown date stays');
  assert.equal(isShutDown('gemini', 'gpt-4o-mini-tts', new Date('2030-01-01')), false, 'dates belong to their engine');
  assert.equal(isShutDown('openai', 'constructor', new Date('2030-01-01')), false);
});

test('on its shutdown day, a saved choice moves to the default model, with a voice that model has', () => {
  const saved = { openai: { model: 'gpt-4o-mini-tts', voice: 'nova', apiKey: 'sk-keep' } };
  const before = bringUpToDate(structuredClone(saved), new Date('2027-01-05T12:00:00'));
  assert.equal(before.openai.model, 'gpt-4o-mini-tts', 'still offered the day before');
  assert.equal(before.openai.voice, 'nova');

  const after = bringUpToDate(structuredClone(saved), new Date('2027-01-06T09:00:00'));
  assert.equal(after.openai.model, DEFAULT_SETTINGS.openai.model);
  assert.equal(after.openai.voice, DEFAULT_SETTINGS.openai.voice, "nova isn't a Realtime voice");
  assert.equal(after.openai.apiKey, 'sk-keep');
});

test("saved settings can't reach the object prototypes", async () => {
  stored(JSON.parse('{"__proto__": {"pollutedByNarro": true}, "openai": {"constructor": {"prototype": {"x": 1}}, "voice": "cedar"}}'));
  const settings = await getSettings();
  assert.equal(({}).pollutedByNarro, undefined, 'a saved __proto__ key is ignored');
  assert.equal(Object.prototype.pollutedByNarro, undefined);
  assert.equal(settings.openai.voice, 'cedar', 'the rest is kept');
  assert.equal(settings.openai.constructor, Object, 'constructor is left alone');
});

test('settings saved before the Voices field existed get an empty voice list, keeping the rest', async () => {
  stored({ engine: 'localServer', localServer: { baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voice: 'af_sky' } });
  const settings = await getSettings();
  assert.equal(settings.localServer.voices, '');
  assert.equal(settings.localServer.voice, 'af_sky');
});

test("the settings that change an engine's sound: the local server's address, model and voice only", () => {
  const settings = {
    engine: 'localServer',
    localServer: { baseUrl: 'http://localhost:8880/v1', apiKey: 'k', model: 'kokoro', voice: 'af_sky', voices: 'af_sky, af_bella' },
    gemini: { apiKey: 'g', model: 'gemini-3.8-flash-tts', voice: 'Kore' },
  };
  assert.deepEqual(speechFields(settings), { baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voice: 'af_sky' });
  assert.deepEqual(speechFields(settings, 'gemini'), { apiKey: undefined, model: 'gemini-3.8-flash-tts', voice: 'Kore' });
  // A settings change can arrive without a previous value, or without the engine's settings.
  assert.deepEqual(speechFields(undefined, 'localServer'), {});
  assert.deepEqual(speechFields({ engine: 'piper' }), {});
});

test("the content script can read settings but never save them, and never sees a key", async () => {
  stored({ engine: 'gemini', gemini: { apiKey: 'left-by-1.5', model: 'gemini-3.8-flash-tts' }, localServer: { apiKey: 'k' } });
  const settings = await getSettings();
  assert.equal('apiKey' in settings.gemini, false);
  assert.equal('apiKey' in settings.localServer, false);
  // Outside Narro's own pages (no chrome-extension: location), saving is refused.
  await assert.rejects(saveSettings(settings), /only be used from its own pages/);
  await assert.rejects(updateSettings((s) => { s.rate = 2; }), /only be used from its own pages/);
});
