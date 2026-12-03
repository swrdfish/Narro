import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODEL_IDLE_MINUTES, MODEL_IDLE_MAX_MINUTES, MODEL_IDLE_CHOICES, modelIdleMinutes, modelIdleText, modelIdleOptions,
} from '../src/model-idle.js';
import { getSettings, DEFAULT_SETTINGS } from '../src/settings.js';

function stored(saved) {
  globalThis.chrome = { storage: { local: { get: async () => ({ settings: saved }) } } };
}

test('a new install unloads an in-browser voice model after five minutes without reading', async () => {
  assert.equal(DEFAULT_MODEL_IDLE_MINUTES, 5);
  assert.equal(DEFAULT_SETTINGS.modelIdleMinutes, 5);
  stored(undefined);
  assert.equal((await getSettings()).modelIdleMinutes, 5);
});

test('a saved wait is used only when it is a number of minutes from 0 to 240', async () => {
  for (const minutes of [0, 1, 5, 45, 2.5, MODEL_IDLE_MAX_MINUTES]) assert.equal(modelIdleMinutes(minutes), minutes);
  for (const junk of [undefined, null, '0', '15', -1, 241, NaN, Infinity, true, {}]) {
    assert.equal(modelIdleMinutes(junk), DEFAULT_MODEL_IDLE_MINUTES, `${String(junk)} is the default`);
  }
  stored({ modelIdleMinutes: 0 });
  assert.equal((await getSettings()).modelIdleMinutes, 0, 'never is kept');
  stored({ modelIdleMinutes: '0' });
  assert.equal((await getSettings()).modelIdleMinutes, 5, 'text is not a number of minutes');
  stored({ modelIdleMinutes: 9999 });
  assert.equal((await getSettings()).modelIdleMinutes, 5);
});

test('the choices run from a minute to an hour, then never; a saved wait outside them is kept', () => {
  assert.deepEqual(modelIdleOptions(5).map(([value]) => value), [1, 5, 15, 30, 60, 0]);
  assert.deepEqual(modelIdleOptions(120).map(([value]) => value), [1, 5, 15, 30, 60, 120, 0]);
  assert.equal(MODEL_IDLE_CHOICES[0], 'Never: keep it loaded');
  assert.equal(modelIdleText(1), 'After 1 minute without reading');
  assert.equal(modelIdleText(120), 'After 2 hours without reading');
  assert.equal(modelIdleText(45), 'After 45 minutes without reading');
  // Worded apart from the API key lock, which says "without use".
  for (const text of Object.values(MODEL_IDLE_CHOICES)) assert.doesNotMatch(text, /use|lock/i);
});
