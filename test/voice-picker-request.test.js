import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PICKER_REQUEST_KEY, PICKER_REQUEST_MAX_AGE, followVoicePickerRequests, freshRequest, requestVoicePicker, takeVoicePickerRequest,
} from '../src/voice-picker-request.js';

function sessionStorage() {
  const items = {};
  const listeners = [];
  return {
    items,
    onChanged: { addListener: (fn) => listeners.push(fn) },
    async get(key) { return key in items ? { [key]: items[key] } : {}; },
    async set(values) {
      const changes = {};
      for (const [key, value] of Object.entries(values)) { changes[key] = { newValue: value }; items[key] = value; }
      for (const fn of listeners) fn(changes, 'session');
    },
    async remove(key) { delete items[key]; },
  };
}

test('a request for the picker is taken once, and only while fresh', async () => {
  const storage = sessionStorage();
  await requestVoicePicker(storage, 1000);
  assert.deepEqual(storage.items[PICKER_REQUEST_KEY], { at: 1000 });
  assert.equal(await takeVoicePickerRequest(storage, 1500), true);
  assert.equal(await takeVoicePickerRequest(storage, 1600), false, 'taken already');
  await requestVoicePicker(storage, 1000);
  assert.equal(await takeVoicePickerRequest(storage, 1000 + PICKER_REQUEST_MAX_AGE), false, 'too old: the page opened for something else');
  assert.equal(PICKER_REQUEST_KEY in storage.items, false, 'an old request is removed too');
  assert.equal(freshRequest({ at: 'soon' }, 10), false);
  assert.equal(freshRequest({ at: 20 }, 10), false, 'not from the future');
});

test('the settings page opens the picker for a waiting request and for each new one', async () => {
  const storage = sessionStorage();
  let now = 5000;
  await requestVoicePicker(storage, now);
  let opened = 0;
  await followVoicePickerRequests(storage, storage.onChanged, () => { opened++; }, () => now);
  assert.equal(opened, 1, 'the request made before the page loaded');
  now = 9000;
  await requestVoicePicker(storage, now);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(opened, 2, 'a request while the page is open');
});

test('the page asks for the picker with nothing else; the background takes nothing from it', () => {
  const content = readFileSync(new URL('../src/content.js', import.meta.url), 'utf8');
  assert.match(content, /onVoice: \(\) => send\(\{ type: 'open-voice-picker' \}\)/);
  const background = readFileSync(new URL('../src/background.js', import.meta.url), 'utf8');
  const route = background.slice(background.indexOf("case 'open-voice-picker':"), background.indexOf("case 'use-free-voice':"));
  assert.ok(route.includes('requestVoicePicker(chrome.storage.session)'));
  assert.ok(route.includes('openOptionsPage'));
  assert.equal(/msg\./.test(route), false, 'no part of the message is used');
  // The page's bundle gets neither the catalog, nor the libraries, nor the request module.
  for (const module of ['voice-catalog', 'voice-picker-host', 'gemini-voices', 'kitten2', 'voice-picker-request']) {
    assert.equal(new RegExp(`from '\\./${module}\\.js'`).test(content), false, module);
  }
});
