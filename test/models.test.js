// models.json is edited by hand; catch mistakes before they reach the settings page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SETTINGS, SHUTS_DOWN } from '../src/settings.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));

for (const engine of ['openai', 'elevenlabs', 'gemini', 'piper']) {
  test(`models.json lists ${engine} models as { id: label }`, () => {
    const list = models[engine];
    assert.ok(list && typeof list === 'object' && !Array.isArray(list), `"${engine}" must be an object`);
    assert.ok(Object.keys(list).length > 0, `"${engine}" must list at least one model`);
    for (const [id, label] of Object.entries(list)) {
      assert.match(id, /^\S+$/, `model id "${id}" must not contain spaces`);
      assert.equal(typeof label, 'string', `label for "${id}" must be a string`);
      assert.ok(label.trim(), `label for "${id}" must not be empty`);
    }
  });

  test(`models.json includes the default ${engine} ${engine === 'piper' ? 'voice' : 'model'}`, () => {
    const id = engine === 'piper' ? DEFAULT_SETTINGS.piper.voice : DEFAULT_SETTINGS[engine].model;
    assert.ok(id in models[engine], `default "${id}" is missing`);
  });
}

test('Piper voice ids follow piper-voices naming (lang-speaker-quality)', () => {
  for (const id of Object.keys(models.piper)) assert.match(id, /^[a-z]{2,3}_[A-Z]{2}-[a-z0-9_]+-(x_low|low|medium|high)$/, id);
});

test('models.json gives every current cloud speech model a cost per minute', () => {
  assert.ok(models.cost, 'the "cost" section is missing');
  for (const engine of ['openai', 'gemini', 'elevenlabs']) {
    for (const id of Object.keys(models[engine])) {
      const entry = models.cost[engine]?.[id];
      assert.ok(entry, `cost.${engine}["${id}"] is missing`);
      assert.ok(Array.isArray(entry.prices) && entry.prices.length > 0, `cost.${engine}["${id}"].prices`);
      for (const price of entry.prices) {
        assert.ok(Number.isFinite(price.perMinute) && price.perMinute > 0, `cost.${engine}["${id}"]: perMinute`);
        if (price.from) assert.match(price.from, /^\d{4}-\d{2}-\d{2}$/, `cost.${engine}["${id}"]: from`);
      }
    }
  }
});

test('ElevenLabs offers Eleven v4 and v4 Turbo, and not the deprecated Turbo models', () => {
  // elevenlabs.io/docs/overview/models: eleven_v4 and eleven_v4_turbo are current; eleven_turbo_v2_5
  // and eleven_turbo_v2 are deprecated in favour of Flash. Per-minute costs from elevenlabs.io/pricing/api.
  assert.ok('eleven_v4' in models.elevenlabs);
  assert.ok('eleven_v4_turbo' in models.elevenlabs);
  assert.equal('eleven_turbo_v2_5' in models.elevenlabs, false);
  assert.equal('eleven_turbo_v2' in models.elevenlabs, false);
  assert.equal(models.cost.elevenlabs.eleven_v4.prices[0].perMinute, 0.08);
  assert.equal(models.cost.elevenlabs.eleven_v4_turbo.prices[0].perMinute, 0.04);
  for (const entry of Object.values(models.cost.elevenlabs)) assert.equal(entry.estimated, true, 'ElevenLabs bills per character');
});

test('every ElevenLabs price gives the rate it bills per 1,000 characters, for working out spending', () => {
  // elevenlabs.io/pricing/api, 3 December 2026: $0.08 for v4, v3 and Multilingual v2; $0.04 for v4 Turbo and Flash.
  const billed = { eleven_v4: 0.08, eleven_v4_turbo: 0.04, eleven_v3: 0.08, eleven_multilingual_v2: 0.08, eleven_flash_v2_5: 0.04 };
  for (const id of Object.keys(models.elevenlabs)) {
    const prices = models.cost.elevenlabs[id]?.prices;
    assert.ok(Array.isArray(prices) && prices.length > 0, `cost.elevenlabs["${id}"].prices`);
    for (const price of prices) {
      assert.ok(Number.isFinite(price.per1kCharacters) && price.per1kCharacters > 0, `cost.elevenlabs["${id}"]: per1kCharacters`);
      // perMinute is ElevenLabs' own approximation, about 1,000 characters a minute; the picker shows that pace.
      assert.equal(Math.round((1000 * price.perMinute) / price.per1kCharacters), 1000, `cost.elevenlabs["${id}"]: about 1,000 characters a minute`);
    }
    if (id in billed) assert.equal(prices[0].per1kCharacters, billed[id], `cost.elevenlabs["${id}"]: ElevenLabs' published rate`);
  }
});

test('every price in the cost section has a rate: a positive perMinute or per1kCharacters', () => {
  for (const [engine, entries] of Object.entries(models.cost)) {
    if (engine.startsWith('_')) continue;
    for (const [id, entry] of Object.entries(entries)) {
      if (id.startsWith('_')) continue;
      for (const price of entry.prices) {
        const rates = ['perMinute', 'per1kCharacters'].filter((unit) => unit in price);
        assert.ok(rates.length > 0, `cost.${engine}["${id}"]: a price needs perMinute or per1kCharacters`);
        for (const unit of rates) assert.ok(Number.isFinite(price[unit]) && price[unit] > 0, `cost.${engine}["${id}"]: ${unit}`);
      }
    }
  }
});

test('every model with a shutdown date is listed, with a plain date', () => {
  for (const [engine, dates] of Object.entries(SHUTS_DOWN)) {
    for (const [id, date] of Object.entries(dates)) {
      assert.ok(id in models[engine], `"${id}" shuts down but isn't listed under ${engine}`);
      assert.match(date, /^\d{4}-\d{2}-\d{2}$/, date);
    }
  }
});

test('models.json gives the download size and memory of every in-browser model', () => {
  const sizes = (entry, name) => {
    assert.ok(entry, `${name} is missing`);
    for (const field of ['downloadMB', 'memoryMB']) assert.ok(Number.isFinite(entry[field]) && entry[field] > 0, `${name}.${field}`);
  };
  for (const engine of ['kokoro', 'supertonic']) {
    const spec = models.local[engine];
    assert.ok(typeof spec?.parameters === 'string' && spec.parameters, `local.${engine}.parameters`);
    for (const device of ['wasm', 'webgpu']) sizes(spec[device], `local.${engine}.${device}`);
  }
  for (const id of Object.keys(models.piper)) sizes(models.local.piper[id], `local.piper["${id}"]`);
});

test('models.json gives Kitten TTS its download size, memory and parameters', () => {
  const kitten = models.local.kitten;
  assert.ok(kitten.downloadMB > 0 && kitten.memoryMB > 0 && kitten.parameters, 'local.kitten');
});
