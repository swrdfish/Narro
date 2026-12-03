import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  listGeminiVoices, geminiLibrary, geminiPersonalVoices, accountTag, isCatalogVoice, filterVoices, voiceFacets, normaliseVoice,
  GEMINI_LIBRARY_KEY, GEMINI_PERSONAL_KEY, LIBRARY_MAX_AGE,
} from '../src/gemini-voices.js';
import { synthesize, geminiVoiceConfig } from '../src/engines.js';

// A fetch that answers with the given pages in turn and records each request.
function pages(...bodies) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const body = bodies[calls.length - 1];
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

test('the voice library redacts an echoed credential before returning a provider or network error', async () => {
  const key = 'fictional-library-key';
  const errorText = 'Service unavailable for ' + key;
  for (const fetch of [
    pages(new Response(errorText, { status: 403 })).fetch,
    async () => { throw new Error(errorText); },
  ]) {
    await assert.rejects(listGeminiVoices(key, { fetch }), error =>
      error.message.includes('Service unavailable for [API key]') && !error.message.includes(key));
  }
});

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(key) { return Object.hasOwn(data, key) ? { [key]: data[key] } : {}; },
    async set(items) { Object.assign(data, items); },
    async remove(key) { delete data[key]; },
  };
}

const libraryVoice = (id, extra = {}) => ({ id, display_name: id, type: 'prebuilt', language_code: 'en-GB', accent: 'British', gender: 'female', pitch: 'medium', persona: 'Narrator', context: 'Audiobook', description: `${id} reads calmly`, ...extra });

test('Library: pages through GET /v1beta/voices with the key in a header, asking for Google\'s catalog only', async () => {
  const { calls, fetch } = pages(
    { voices: [libraryVoice('Wren'), libraryVoice('Kore', { language_code: 'en-US' })], next_page_token: 'p2' },
    { voices: [libraryVoice('Ash'), libraryVoice('Wren')] },
  );
  const voices = await listGeminiVoices('gk', { fetch });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://generativelanguage.googleapis.com/v1beta/voices');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'gk');
  assert.ok(calls.every(({ init }) => init.redirect === 'error'));
  assert.equal(calls[0].url.searchParams.get('key'), null, 'the key never goes in the address');
  assert.deepEqual(calls[0].url.searchParams.getAll('type'), ['prebuilt']);
  assert.equal(calls[0].url.searchParams.get('page_size'), '1000');
  assert.equal(calls[1].url.searchParams.get('page_token'), 'p2');
  assert.deepEqual(voices.map((v) => v.id), ['Kore', 'Ash', 'Wren'], 'studio voices first, then by name, each once');
  assert.equal(voices[0].studio, true);
  assert.equal(voices[1].studio, false);
});

test('Library: reads camelCase answers too, and skips entries without an id', async () => {
  const { fetch } = pages({ voices: [{ id: 'Vale', displayName: 'Vale', languageCode: 'fr-FR', regionCode: 'FR', gender: 'MALE', pitch: 'LOW' }, { displayName: 'nameless' }], nextPageToken: '' });
  const [voice, ...rest] = await listGeminiVoices('gk', { fetch });
  assert.equal(rest.length, 0);
  assert.deepEqual(
    { id: voice.id, language: voice.language, region: voice.region, gender: voice.gender, pitch: voice.pitch },
    { id: 'Vale', language: 'fr-FR', region: 'FR', gender: 'male', pitch: 'low' },
  );
});

test('Library: stops after a fixed number of pages even if Google keeps sending tokens', async () => {
  const fetch = async () => new Response(JSON.stringify({ voices: [], next_page_token: 'again' }), { status: 200 });
  let n = 0;
  await listGeminiVoices('gk', { fetch: (...args) => { n++; return fetch(...args); } });
  assert.equal(n, 20);
});

test('Library: a refused key and a missing key are reported with a status or code', async () => {
  const { fetch } = pages(new Response(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }), { status: 400 }));
  await assert.rejects(listGeminiVoices('bad', { fetch }), (error) => error.status === 400 && /^Gemini 400: API key not valid/.test(error.message));
  await assert.rejects(listGeminiVoices('', { fetch }), (error) => error.code === 'no-key');
});

test('Library: kept for a day, then loaded again; an old copy stands in when Google is unreachable', async () => {
  const storage = memoryStorage();
  let { calls, fetch } = pages({ voices: [libraryVoice('Wren')] });
  const first = await geminiLibrary('gk', { storage, fetch, now: 1000 });
  assert.deepEqual(first.voices.map((v) => v.id), ['Wren']);
  assert.equal(storage.data[GEMINI_LIBRARY_KEY].fetchedAt, 1000);

  ({ calls, fetch } = pages({ voices: [libraryVoice('Ash')] }));
  const cached = await geminiLibrary('gk', { storage, fetch, now: 1000 + LIBRARY_MAX_AGE - 1 });
  assert.equal(calls.length, 0, 'within a day: no request');
  assert.deepEqual(cached.voices.map((v) => v.id), ['Wren']);

  const refreshed = await geminiLibrary('gk', { storage, fetch, now: 1000 + LIBRARY_MAX_AGE });
  assert.equal(calls.length, 1);
  assert.deepEqual(refreshed.voices.map((v) => v.id), ['Ash']);

  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const stale = await geminiLibrary('gk', { storage, fetch: offline, refresh: true, now: 5 * LIBRARY_MAX_AGE });
  assert.equal(stale.stale, true);
  assert.match(stale.error, /couldn't load the voice library/);
  assert.deepEqual(stale.voices.map((v) => v.id), ['Ash']);
  await assert.rejects(geminiLibrary('gk', { storage: memoryStorage(), fetch: offline }), (error) => error.network === true);
});

test('Library: the key is asked for only when Google must be asked, so a kept copy works while keys are locked', async () => {
  const storage = memoryStorage();
  let asked = 0;
  const key = async () => { asked++; return 'gk'; };
  const { fetch } = pages({ voices: [libraryVoice('Wren')] });
  await geminiLibrary(key, { storage, fetch, now: 1000 });
  assert.equal(asked, 1);
  const kept = await geminiLibrary(key, { storage, fetch, now: 2000 });
  assert.equal(asked, 1, 'a kept copy needs no key');
  assert.deepEqual(kept.voices.map((v) => v.id), ['Wren']);

  const locked = async () => { throw Object.assign(new Error('Your API keys are locked.'), { code: 'locked' }); };
  const stale = await geminiLibrary(locked, { storage, fetch, refresh: true, now: 3000 });
  assert.equal(stale.stale, true);
  assert.equal(stale.code, 'locked');
  assert.deepEqual(stale.voices.map((v) => v.id), ['Wren']);
  await assert.rejects(geminiLibrary(locked, { storage: memoryStorage(), fetch }), (error) => error.code === 'locked');
});

test('Library: filters match like ListVoices: any value of one filter, every filter, search in name and description', () => {
  const voices = [
    normaliseVoice(libraryVoice('Wren')),
    normaliseVoice(libraryVoice('Ash', { gender: 'male', accent: 'American', language_code: 'en-US', description: 'Gravelly news anchor', context: 'News' })),
    normaliseVoice(libraryVoice('Lumi', { language_code: 'fi-FI', accent: 'Finnish', pitch: 'high' })),
  ];
  assert.deepEqual(filterVoices(voices, { language: ['en-us', 'EN-GB'] }).map((v) => v.id), ['Wren', 'Ash']);
  assert.deepEqual(filterVoices(voices, { language: ['en-US', 'en-GB'], gender: 'female' }).map((v) => v.id), ['Wren']);
  assert.deepEqual(filterVoices(voices, { search: 'NEWS' }).map((v) => v.id), ['Ash']);
  assert.deepEqual(filterVoices(voices, { context: 'audiobook', pitch: ['high'] }).map((v) => v.id), ['Lumi']);
  assert.deepEqual(filterVoices(voices, { nonsense: 'x', gender: [] }).map((v) => v.id), ['Wren', 'Ash', 'Lumi'], 'unknown and empty filters are ignored');
  const facets = voiceFacets(voices);
  assert.deepEqual(facets.gender, [{ value: 'female', count: 2 }, { value: 'male', count: 1 }]);
  assert.deepEqual(facets.context.map((f) => f.value), ['Audiobook', 'News']);
});

test('Synthesis: a studio voice keeps prebuiltVoiceConfig; a library or designed voice goes in voiceConfig.voice', async () => {
  assert.deepEqual(geminiVoiceConfig('Leda'), { prebuiltVoiceConfig: { voiceName: 'Leda' } });
  assert.deepEqual(geminiVoiceConfig('Wren'), { voice: 'Wren' });
  assert.deepEqual(geminiVoiceConfig('voice_abc123'), { voice: 'voice_abc123' });

  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    const wav = btoa('RIFF$\u0000\u0000\u0000WAVE');
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: wav } }] } }] }), { status: 200 });
  };
  await synthesize({ engine: 'gemini', gemini: { apiKey: 'gk', model: 'gemini-3.8-flash-tts', voice: 'Wren' } }, 'Hello.');
  assert.deepEqual(bodies[0].generationConfig.speechConfig, { voiceConfig: { voice: 'Wren' } });
});

test('Library: only Google\u2019s own catalog is kept for everyone, and it outlasts a change of key', async () => {
  const storage = memoryStorage();
  // An answer (or an older copy) holding a voice someone made: never kept with the catalog.
  const { fetch } = pages({ voices: [libraryVoice('Wren'), libraryVoice('MyVoice', { type: 'PROMPTED' }), libraryVoice('Clone', { type: 'replicated' })] });
  const first = await geminiLibrary('key-of-account-a', { storage, fetch, now: 1000 });
  assert.deepEqual(first.voices.map((v) => v.id), ['Wren']);
  assert.deepEqual(storage.data[GEMINI_LIBRARY_KEY].voices.map((v) => v.id), ['Wren']);
  // Another key, another account: the catalog kept is the same for it, so no request.
  const other = pages({ voices: [] });
  const second = await geminiLibrary('key-of-account-b', { storage, fetch: other.fetch, now: 2000 });
  assert.equal(other.calls.length, 0);
  assert.deepEqual(second.voices.map((v) => v.id), ['Wren']);
  // A copy an older version kept with someone's own voice in it: that voice isn't shown.
  const older = memoryStorage({ [GEMINI_LIBRARY_KEY]: { fetchedAt: 1000, voices: [normaliseVoice(libraryVoice('Wren')), { ...normaliseVoice(libraryVoice('Mine')), type: 'prompted' }] } });
  assert.deepEqual((await geminiLibrary('k', { storage: older, now: 1500 })).voices.map((v) => v.id), ['Wren']);
});

test('Library: voices an account made are shown only with that account\u2019s key, and never kept for another', async () => {
  const session = memoryStorage();
  const made = pages({ voices: [libraryVoice('MyVoice', { type: 'prompted' }), libraryVoice('Wren')] });
  const mine = await geminiPersonalVoices(async () => 'key-of-account-a', { storage: session, fetch: made.fetch, now: 1000 });
  assert.deepEqual(made.calls[0].url.searchParams.getAll('type'), ['prompted', 'replicated']);
  assert.deepEqual(mine.voices.map((v) => [v.id, v.personal]), [['MyVoice', true]], 'only voices someone made, marked');
  const kept = session.data[GEMINI_PERSONAL_KEY];
  assert.equal(kept.account, await accountTag('key-of-account-a'));
  assert.equal(JSON.stringify(kept).includes('key-of-account-a'), false, 'kept under a one-way tag, never the key');
  // The same key: the kept list, no request.
  const again = pages({ voices: [] });
  assert.deepEqual((await geminiPersonalVoices('key-of-account-a', { storage: session, fetch: again.fetch, now: 2000 })).voices.map((v) => v.id), ['MyVoice']);
  assert.equal(again.calls.length, 0);
  // Another key: account A's list is dropped, and B's own are asked for with B's key.
  const b = pages({ voices: [libraryVoice('TheirVoice', { type: 'replicated' })] });
  const theirs = await geminiPersonalVoices('key-of-account-b', { storage: session, fetch: b.fetch, now: 3000 });
  assert.deepEqual(theirs.voices.map((v) => v.id), ['TheirVoice']);
  assert.equal(b.calls[0].init.headers['x-goog-api-key'], 'key-of-account-b');
  // B can't reach Google: A's list never stands in for it.
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const backToA = memoryStorage({ [GEMINI_PERSONAL_KEY]: kept });
  await assert.rejects(geminiPersonalVoices('key-of-account-b', { storage: backToA, fetch: offline, now: 3000 }), (error) => error.network === true);
  assert.equal(backToA.data[GEMINI_PERSONAL_KEY], undefined, 'dropped');
  // Locked or no key: nothing to show, since only the key says whose they are.
  const locked = async () => { throw Object.assign(new Error('Your API keys are locked.'), { code: 'locked' }); };
  await assert.rejects(geminiPersonalVoices(locked, { storage: memoryStorage({ [GEMINI_PERSONAL_KEY]: kept }), now: 1500 }), (error) => error.code === 'locked');
  await assert.rejects(geminiPersonalVoices('', { storage: memoryStorage() }), (error) => error.code === 'no-key');
});

test('Library: only Google’s own voices count as the catalog, whose audio may be kept whoever’s key made it', () => {
  const library = [normaliseVoice(libraryVoice('Wren')), { ...normaliseVoice(libraryVoice('Mine')), type: 'prompted' }];
  assert.equal(isCatalogVoice('Kore', []), true, 'a studio voice');
  assert.equal(isCatalogVoice('Wren', library), true);
  assert.equal(isCatalogVoice('Mine', library), false, 'one an account made');
  assert.equal(isCatalogVoice('Unknown', library), false, 'not known to be Google’s');
  assert.equal(isCatalogVoice('Wren', undefined), false, 'no catalog kept: not assumed');
  assert.equal(isCatalogVoice('', library), false);
});
