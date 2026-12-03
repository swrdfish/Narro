import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalogFor, chosenKey, facetsOf, filterEntries, languageName, regionName, targetFor, targetKey } from '../src/voice-catalog.js';
import { DEFAULT_SETTINGS, GEMINI_VOICES, KITTEN_VOICES } from '../src/settings.js';
import { targetSettings } from '../src/voice-targets.js';
import { setServerCost } from '../src/local-profiles.js';
import { PREVIEW_TEXT } from '../src/previews.js';
import { priceEntryInForce } from '../src/cost.js';
import { kitten2Files, kitten2Voices } from '../src/kitten2.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const settings = (overrides = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...overrides });
const today = new Date('2026-12-03T12:00:00');
const byName = (entries, name) => entries.find((e) => e.name === name);

test('Catalog: the Gemini studio voices first, in order, then the library, each listed once', () => {
  const geminiLibrary = [
    { id: 'Kore', name: 'Kore', language: 'en-US', gender: 'female', description: 'Firm', studio: true },
    { id: 'lib-ana', name: 'Ana', language: 'pt-BR', accent: '', gender: 'female', persona: 'Warm storyteller' },
    { id: 'lib-bo', name: 'Bo', language: 'en-GB', accent: 'Scottish', gender: 'male' },
  ];
  const entries = catalogFor(settings(), { engines: ['gemini'], models, lists: { geminiLibrary }, today });
  assert.deepEqual(entries.slice(0, GEMINI_VOICES.length).map((e) => e.name), GEMINI_VOICES);
  assert.deepEqual(entries.slice(GEMINI_VOICES.length).map((e) => [e.name, e.group, e.language, e.accent]), [
    ['Ana', 'Google Gemini · voice library', 'Portuguese', 'Brazil'],
    ['Bo', 'Google Gemini · voice library', 'English', 'Scottish'],
  ]);
  assert.equal(byName(entries, 'Kore').gender, 'female', 'a studio voice takes what the library says of it');
  assert.equal(byName(entries, 'Kore').details, 'Studio voice · Firm · gemini-3.8-flash-tts');
  assert.equal(entries.filter((e) => e.name === 'Kore').length, 1);
  // Without the library, the studio voices alone.
  assert.equal(catalogFor(settings(), { engines: ['gemini'], models, today }).length, GEMINI_VOICES.length);
});

test('Catalog: keys are stable identities; choosing an entry saves a key-free target', () => {
  const saved = settings({ engine: 'gemini', gemini: { ...DEFAULT_SETTINGS.gemini, voice: 'Puck', apiKey: 'secret' } });
  const entries = catalogFor(saved, { engines: ['gemini', 'kokoro'], models, today });
  assert.equal(entries.find((e) => e.key === chosenKey(saved))?.name, 'Puck', 'the main voice is found among the entries');
  const kore = byName(entries, 'Kore');
  assert.notEqual(kore.key, byName(entries, 'Puck').key, 'two voices on one engine are two choices');
  assert.equal(kore.key, targetKey({ options: { ...kore.target.options }, engine: 'gemini' }), 'the same target in another order is the same');
  assert.equal(JSON.stringify(entries).includes('secret'), false);
  // The target reads with that voice and the engine's other settings as saved.
  const reading = targetSettings(saved, kore.target);
  assert.equal(reading.gemini.voice, 'Kore');
  assert.equal(reading.gemini.model, saved.gemini.model);
  assert.equal(targetKey(targetFor(saved, 'gemini', 'Puck')), chosenKey(saved));
});

test('Catalog: what reading costs and what a preview costs are told apart, truthfully', () => {
  const elevenlabs = [
    { voice_id: 'with-sample', name: 'Sarah', labels: { accent: 'american', gender: 'female' }, preview_url: 'https://example.invalid/s.mp3' },
    { voice_id: 'no-sample', name: 'Clone', labels: {} },
    { voice_id: 'bad-sample', name: 'Odd', preview_url: 'http://example.invalid/s.mp3' },
  ];
  const entries = catalogFor(settings(), { engines: ['openai', 'gemini', 'elevenlabs', 'openrouter', 'kokoro', 'localServer', 'system'], models, lists: { elevenlabs }, today });
  const of = (engine, name) => entries.find((e) => e.engine === engine && (!name || e.name === name));
  assert.deepEqual([of('kokoro').cost, of('kokoro').costLabel, of('kokoro').tier], ['free', 'Free · offline', 'free']);
  assert.match(of('kokoro').previewNote, /^Free preview; the first one downloads 92.4 MB$/);
  assert.deepEqual([of('openai').cost, of('openai').costLabel, of('openai').tier], ['paid', '$0.024/min', 'paid']);
  assert.match(of('openai').previewNote, /^Preview costs about \$0\.0016; kept once made/);
  assert.deepEqual([of('gemini').costLabel, of('gemini').tier], ['$0.0135/min', 'paid']);
  // ElevenLabs: paid to read; free to hear when it has a sample (https only), else paid.
  assert.deepEqual([of('elevenlabs', 'Sarah').cost, of('elevenlabs', 'Sarah').tier, of('elevenlabs', 'Sarah').sampleUrl], ['paid', 'free', 'https://example.invalid/s.mp3']);
  assert.equal(of('elevenlabs', 'Sarah').costLabel, 'Paid · from your plan');
  assert.equal(of('elevenlabs', 'Clone').tier, 'paid');
  // Without a sample: the preview's exact characters at the ElevenLabs rate in force (models.json).
  const rate = priceEntryInForce(models.cost.elevenlabs[settings().elevenlabs.model], today).price.per1kCharacters;
  const price = Number(((PREVIEW_TEXT.length / 1000) * rate).toPrecision(3));
  assert.equal(of('elevenlabs', 'Clone').previewNote,
    `Preview costs about $${price}: ${PREVIEW_TEXT.length} characters of your ElevenLabs plan; kept once made, so hearing it again costs nothing`);
  // With one: ElevenLabs' recording is played as it is, so the preview costs nothing.
  assert.equal(of('elevenlabs', 'Sarah').previewNote, 'Free preview: ElevenLabs’ own sample recording');
  assert.equal(of('elevenlabs', 'Odd').tier, 'paid', 'a sample not over https is not played');
  assert.match(of('openrouter').previewNote, /priced by OpenRouter/);
  // A server's cost can't be known: never called free.
  assert.deepEqual([of('localServer').cost, of('localServer').costLabel, of('localServer').tier], ['unknown', 'Cost unknown', 'unknown']);
  assert.deepEqual([of('system').cost, of('system').tier, of('system').name], ['free', 'free', 'Default']);
});

test('Catalog: a server is free or paid only when marked so; a voice with no rate has no price', () => {
  const server = (id, cost) => {
    const profile = { id, name: id, baseUrl: 'http://127.0.0.1:1/v1', model: 'kokoro', voices: 'af_heart', voice: 'af_heart' };
    if (cost) setServerCost(profile, cost);
    return profile;
  };
  const moved = { ...server('moved', 'free'), baseUrl: 'http://127.0.0.1:2/v1' };
  const saved = settings({ engine: 'localServer', localServerProfiles: [server('plain'), server('home', 'free'), server('rented', 'paid'), moved], activeLocalProfile: 'plain' });
  const entries = catalogFor(saved, { engines: ['localServer'], models, today });
  const of = (id) => entries.find((e) => e.target.profile === id);
  assert.deepEqual([of('plain').cost, of('plain').tier, of('plain').costLabel], ['unknown', 'unknown', 'Cost unknown']);
  assert.match(of('plain').previewNote, /can't know/);
  assert.deepEqual([of('home').cost, of('home').tier, of('home').previewNote], ['free', 'free', 'Free preview, made by your server']);
  assert.deepEqual([of('rented').cost, of('rented').tier], ['paid', 'paid']);
  assert.deepEqual([of('moved').cost, of('moved').tier], ['unknown', 'unknown'], 'free was said of its old address');
  assert.doesNotMatch(of('rented').previewNote, /\$/, 'no rate for a server: no price shown');
  // A provider Narro has no rate for (OpenRouter) is paid, with no price made up.
  const openrouter = catalogFor(settings(), { engines: ['openrouter'], models, today })[0];
  assert.equal(openrouter.tier, 'paid');
  assert.doesNotMatch(openrouter.previewNote, /\$|[Ff]ree/);
});

test('Catalog: Kitten TTS 2 lists the voices of its language, with its pinned files’ size', () => {
  const nano = (kitten) => settings({ engine: 'kitten', kitten: { ...DEFAULT_SETTINGS.kitten, model: 'kitten-2-nano', language: 'en', weights: 'int8', voice: 'eleanor', ...kitten } });
  const english = catalogFor(nano(), { engines: ['kitten'], models, today });
  assert.deepEqual(english.map((e) => e.target.options.voice), kitten2Voices('kitten-2-nano', 'en').map((v) => v.key));
  assert.equal(english[0].language, 'English');
  assert.equal(english[0].gender, 'female');
  const bytes = Object.values(kitten2Files('kitten-2-nano', 'en', 'int8')).reduce((sum, file) => sum + file.bytes, 0);
  assert.equal(english[0].download, Math.round(bytes / 1e5) / 10);
  assert.equal(english[0].tier, 'free');
  assert.equal(english.find((e) => e.key === chosenKey(nano()))?.name, 'Eleanor', 'the voice in use is the main voice');
  const german = catalogFor(nano({ language: 'de', voice: 'anna' }), { engines: ['kitten'], models, today });
  assert.deepEqual(german.map((e) => e.target.options.voice), kitten2Voices('kitten-2-nano', 'de').map((v) => v.key));
  assert.ok(german.every((e) => e.target.options.language === 'de'));
  // Japanese is the Mini's only: its five voices there; the Nano has none, so a saved 'ja' lists English.
  const mini = catalogFor(nano({ model: 'kitten-2-mini', language: 'ja', voice: 'yuki' }), { engines: ['kitten'], models, today });
  assert.deepEqual(mini.map((e) => e.target.options.voice), kitten2Voices('kitten-2-mini', 'ja').map((v) => v.key));
  assert.ok(mini.every((e) => e.language === 'Japanese'));
  const nanoJa = catalogFor(nano({ language: 'ja' }), { engines: ['kitten'], models, today });
  assert.ok(nanoJa.length && nanoJa.every((e) => e.language === 'English'));
  // Kitten TTS Nano 0.8 as before.
  const legacy = catalogFor(settings(), { engines: ['kitten'], models, today });
  assert.deepEqual(legacy.map((e) => e.name), Object.keys(KITTEN_VOICES));
  // Each listed under the model it's from, as the model is named where it's chosen.
  assert.deepEqual([english, mini, legacy].map((list) => [...new Set(list.map((e) => e.group))]),
    [['Kitten TTS 2 Nano'], ['Kitten TTS 2 Mini'], ['Kitten TTS Nano 0.8']]);
});

test("Catalog: each saved server's voices, under its own name, saved with that server", () => {
  const server = (id, name, port, voices) => ({ id, name, baseUrl: `http://127.0.0.1:${port}/v1`, model: 'kokoro', voices, voice: voices.split(',')[0] });
  const saved = settings({
    engine: 'localServer',
    localServer: server('a', 'Desk', 1, 'af_heart, af_bella'),
    localServerProfiles: [server('a', 'Desk', 1, 'af_heart, af_bella'), server('b', '', 2, 'af_heart')],
    activeLocalProfile: 'a',
  });
  const entries = catalogFor(saved, { engines: ['localServer'], models, lists: { serverVoices: { b: ['am_adam'] } }, today });
  assert.deepEqual(entries.map((e) => [e.group, e.name, e.target.profile]), [
    ['Your server · Desk', 'af_heart', 'a'], ['Your server · Desk', 'af_bella', 'a'],
    ['Your server · 127.0.0.1:2', 'af_heart', 'b'], ['Your server · 127.0.0.1:2', 'am_adam', 'b'],
  ]);
  assert.equal(entries[0].key, chosenKey(saved), "the server in use and its voice is the main voice");
  assert.notEqual(entries[0].key, entries[2].key, 'one voice on two servers is two choices');
});

test('Catalog: languages and accents come from what each voice list says, and filters only offer those', () => {
  assert.equal(languageName('de_DE'), 'German');
  assert.equal(regionName('en_GB'), 'UK');
  assert.equal(regionName('en-US'), 'US');
  assert.equal(regionName('pt_BR'), 'Brazil');
  assert.equal(languageName(''), '');
  const system = [{ voiceName: 'Google Deutsch', lang: 'de-DE', remote: true }, { voiceName: 'Hazel', lang: 'en-GB' }];
  const entries = catalogFor(settings(), { engines: ['kokoro', 'piper', 'system', 'openai'], models, lists: { system }, today });
  assert.deepEqual([byName(entries, 'Thorsten').language, byName(entries, 'Thorsten').accent], ['German', 'Germany']);
  assert.deepEqual([byName(entries, 'Heart').language, byName(entries, 'Heart').accent, byName(entries, 'Heart').gender], ['English', 'US', 'female']);
  assert.deepEqual([byName(entries, 'Hazel').language, byName(entries, 'Hazel').accent], ['English', 'UK']);
  assert.equal(byName(entries, 'marin').language, '', 'OpenAI says nothing of language: none is made up');
  const facets = facetsOf(entries);
  assert.ok(facets.language.includes('German') && facets.language.includes('Hindi'));
  assert.ok(facets.accent.includes('UK') && facets.accent.includes('US'));
  assert.deepEqual(facets.cost, ['free', 'paid']);
  assert.deepEqual(facetsOf(catalogFor(settings(), { engines: ['openai'], models, today })).language, [], 'no language filter for OpenAI alone');
});

test('Catalog: search matches the start of words anywhere; filters combine', () => {
  const entries = catalogFor(settings(), { engines: ['kokoro', 'piper', 'openai'], models, today });
  const names = (found) => found.map((e) => e.name);
  assert.ok(names(filterEntries(entries, { query: 'uk fem' })).includes('Emma'));
  assert.equal(filterEntries(entries, { query: 'male' }).some((e) => e.gender === 'female'), false, '"male" is not "female"');
  assert.deepEqual(names(filterEntries(entries, { language: 'German' })), ['Thorsten']);
  assert.deepEqual(names(filterEntries(entries, { accent: 'UK', query: 'george' })), ['George']);
  assert.equal(filterEntries(entries, { cost: 'paid' }).every((e) => e.engine === 'openai'), true);
  assert.equal(filterEntries(entries, { query: 'nothing-like-this' }).length, 0);
});
