import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceList, voiceChoices, voiceNamesFrom, modelIdsFrom } from '../src/local-server.js';

test('the Voices field is split on commas, trimmed, without blanks or repeats, in the order typed', () => {
  assert.deepEqual(parseVoiceList(' af_heart, af_bella ,,am_adam, af_heart ,  '), ['af_heart', 'af_bella', 'am_adam']);
  assert.deepEqual(parseVoiceList('af_bella+af_sky, M1'), ['af_bella+af_sky', 'M1'], 'a blend is one name');
  assert.deepEqual(parseVoiceList(''), []);
  assert.deepEqual(parseVoiceList(undefined), [], 'settings saved before the field existed');
});

test('the Voice list: the saved voice if neither list has it, then the typed names, then the server\'s others', () => {
  assert.deepEqual(voiceChoices('old_voice', ['M1', 'F1'], ['F1', 'af_heart']), ['old_voice', 'M1', 'F1', 'af_heart']);
  assert.deepEqual(voiceChoices('F1', ['M1', 'F1'], ['af_heart']), ['M1', 'F1', 'af_heart'], 'a listed voice keeps its place');
  assert.deepEqual(voiceChoices('af_heart', ['M1'], ['af_heart', 'af_bella']), ['M1', 'af_heart', 'af_bella']);
  assert.deepEqual(voiceChoices('af_heart', [], []), ['af_heart'], 'nothing listed: the saved voice still shows');
  assert.deepEqual(voiceChoices('', [], []), []);
});

test('the Voice list keeps names that look like numbers or object properties, in order', () => {
  assert.deepEqual(voiceChoices('', ['b', '1', 'constructor', 'toString', '__proto__'], ['0']), ['b', '1', 'constructor', 'toString', '__proto__', '0']);
  assert.deepEqual(voiceChoices('constructor', ['a'], []), ['constructor', 'a'], "the saved voice isn't mistaken for a listed one");
});

test("a server's voices are read from the shapes servers send", () => {
  assert.deepEqual(voiceNamesFrom({ voices: ['af_heart', 'am_adam'] }), ['af_heart', 'am_adam'], 'Kokoro-FastAPI');
  assert.deepEqual(voiceNamesFrom({ voices: [{ id: 'M1' }, { name: 'F1' }, { voice_id: 'x' }] }), ['M1', 'F1', 'x']);
  assert.deepEqual(voiceNamesFrom({ data: [{ id: 'tara' }] }), ['tara']);
  assert.deepEqual(voiceNamesFrom(['a', ' b ', '', null, 'a', 3]), ['a', 'b']);
  assert.deepEqual(voiceNamesFrom({ voices: 'af_heart' }), [], 'not a list');
  assert.deepEqual(voiceNamesFrom(null), []);
  assert.deepEqual(voiceNamesFrom({ detail: 'Not Found' }), []);
});

test("a server's models are read from its /models answer", () => {
  assert.deepEqual(modelIdsFrom({ object: 'list', data: [{ id: 'kokoro' }, { id: 'tts-1' }, {}] }), ['kokoro', 'tts-1']);
  assert.deepEqual(modelIdsFrom({ data: null }), []);
  assert.deepEqual(modelIdsFrom(undefined), []);
});
