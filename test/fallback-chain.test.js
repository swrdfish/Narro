import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chainRows, describeTarget, moveFallback, placeFallback, removeFallback } from '../src/fallback-chain.js';
import { catalogFor } from '../src/voice-catalog.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const settings = (overrides = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...overrides });
const entries = (s) => catalogFor(s, { engines: ['openai', 'gemini', 'kokoro', 'system'], models });
const pick = (s, engine, name) => entries(s).find((e) => e.engine === engine && e.name === name).target;

test('Fallback chain: up to three after the main voice, each another voice, kept without gaps', () => {
  let s = settings({ engine: 'openai' });
  const kore = pick(s, 'gemini', 'Kore');
  const puck = pick(s, 'gemini', 'Puck');
  for (const target of [kore, puck, pick(s, 'kokoro', 'Heart')]) {
    const { list, error } = placeFallback(s, s.fallbacks.length, target);
    assert.equal(error, undefined);
    s = { ...s, fallbacks: list };
  }
  assert.deepEqual(s.fallbacks.map((t) => t.options.voice), ['Kore', 'Puck', 'af_heart'], 'two voices on one engine are two fallbacks');
  assert.deepEqual(placeFallback(s, 3, pick(s, 'system', 'Default')), { error: 'Up to 3 fallbacks.' });
  // The same voice twice, or the main voice, is turned down with a reason.
  assert.deepEqual(placeFallback(s, 2, kore), { error: 'That voice is already the 1st fallback.' });
  assert.deepEqual(placeFallback(s, 0, pick(s, 'openai', s.openai.voice)), { error: "That's the main voice. A fallback must be another voice." });
  // Choosing the same voice again for its own slot is fine.
  assert.deepEqual(placeFallback(s, 0, kore).list, s.fallbacks);
  // Changing a slot keeps the rest; stored targets have no keys.
  const changed = placeFallback({ ...s, openai: { ...s.openai, apiKey: 'secret' } }, 1, pick(s, 'system', 'Default')).list;
  assert.deepEqual(changed.map((t) => t.engine), ['gemini', 'system', 'kokoro']);
  assert.equal(JSON.stringify(changed).includes('secret'), false);
});

test('Fallback chain: voices listed from settings that hold keys (as the settings page does) are stored without them', () => {
  const server = { id: 'desk', name: 'Desk', baseUrl: 'http://desk.lan:8880/v1', model: 'kokoro', voices: 'af_heart, M1', voice: 'af_heart', apiKey: 'sk-server-secret' };
  const s = settings({
    engine: 'kokoro',
    openai: { ...DEFAULT_SETTINGS.openai, apiKey: 'sk-openai-secret' },
    gemini: { ...DEFAULT_SETTINGS.gemini, apiKey: 'gemini-secret' },
    elevenlabs: { ...DEFAULT_SETTINGS.elevenlabs, apiKey: 'xi-secret' },
    openrouter: { ...DEFAULT_SETTINGS.openrouter, apiKey: 'or-secret' },
    localServer: server, localServerProfiles: [server], activeLocalProfile: 'desk',
  });
  const offered = catalogFor(s, {
    engines: ['openai', 'gemini', 'elevenlabs', 'openrouter', 'localServer', 'kokoro'], models,
    lists: { elevenlabs: [{ voice_id: 'v1', name: 'Rachel' }] },
  });
  const secret = /secret/;
  assert.ok(offered.length > 10);
  assert.equal(offered.filter((e) => secret.test(JSON.stringify(e))).length, 0, 'no entry carries a key');
  let next = s;
  for (const engine of ['gemini', 'localServer', 'elevenlabs']) {
    const { list } = placeFallback(next, next.fallbacks.length, offered.find((e) => e.engine === engine).target);
    next = { ...next, fallbacks: list };
  }
  assert.deepEqual(next.fallbacks.map((t) => t.engine), ['gemini', 'localServer', 'elevenlabs']);
  assert.equal(secret.test(JSON.stringify(next.fallbacks)), false);
  assert.equal(next.fallbacks[1].profile, 'desk', 'a server voice keeps its server, by id');
});

test('Fallback chain: move and remove', () => {
  const list = [{ engine: 'gemini', options: { voice: 'Kore' } }, { engine: 'kokoro', options: { voice: 'af_heart' } }, { engine: 'system', options: { voiceName: '' } }];
  assert.deepEqual(moveFallback(list, 2, -1).map((t) => t.engine), ['gemini', 'system', 'kokoro']);
  assert.deepEqual(moveFallback(list, 0, -1).map((t) => t.engine), ['gemini', 'kokoro', 'system'], 'the first goes no higher');
  assert.deepEqual(removeFallback(list, 0).map((t) => t.engine), ['kokoro', 'system'], 'the 2nd becomes the 1st');
});

test('Fallback chain: rows show the main voice, each fallback and the empty slots; one that can\'t be used says so', () => {
  const s = settings({
    engine: 'kokoro',
    fallbacks: [{ engine: 'gemini', options: { ...DEFAULT_SETTINGS.gemini, voice: 'Kore' } }, { engine: 'localServer', profile: 'gone', options: { model: 'kokoro', voice: 'af_heart' } }],
  });
  const offered = catalogFor(s, { engines: ['kokoro', 'system'], models }); // Gemini not set up now
  const rows = chainRows(s, offered);
  assert.deepEqual(rows.map((r) => [r.kind, r.label, r.name, r.usable]), [
    ['main', 'Main voice', 'Kokoro · Heart', true],
    ['fallback', '1st fallback', 'Google Gemini · Kore', false],
    ['fallback', '2nd fallback', 'A removed server · af_heart', false],
    ['empty', '3rd fallback', 'None', false],
  ]);
  assert.equal(rows[1].details, 'Not set up now: skipped while reading until it is');
  const usable = chainRows(s, catalogFor(s, { engines: ['kokoro', 'gemini'], models }));
  assert.deepEqual([usable[1].name, usable[1].costLabel, usable[1].usable], ['Google Gemini · Kore', '$0.0135/min', true]);
  assert.equal(describeTarget(s, { engine: 'system', options: { voiceName: '' } }), 'System voices · Default');
});

test('Fallback chain: a fallback the main voice has since become is shown as skipped', () => {
  const s = settings({ engine: 'kokoro', fallbacks: [{ engine: 'gemini', options: { voice: 'Kore' } }, { engine: 'kokoro', options: { voice: 'af_bella' } }] });
  const now = { ...s, kokoro: { ...s.kokoro, voice: 'af_bella' } }; // Bella chosen as the main voice afterwards
  const rows = chainRows(now, catalogFor(now, { engines: ['kokoro', 'gemini'], models }));
  assert.deepEqual(rows.map((r) => [r.name, r.usable]), [['Kokoro · Bella', true], ['Google Gemini · Kore', true], ['Kokoro · Bella', false], ['None', false]]);
  assert.equal(rows[2].details, 'Now the main voice: skipped while reading');
});
