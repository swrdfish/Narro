// Gemini's Extended Voice Library: the voices Google lists at GET /v1beta/voices, beyond the 30
// studio voices in GEMINI_VOICES. Loaded with the user's API key, kept for a day, and filtered here
// on the fields Google gives each voice (language, accent, gender, pitch, persona, context).
//
// See https://ai.google.dev/gemini-api/docs/speech-generation (Extended Voice Library) and the
// ListVoices reference. A library voice's id goes in speechConfig.voiceConfig.voice (engines.js).
// Google has no sample recordings for these voices (sample_audio is only set for voices you
// design), so hearing one costs a speech request: see previews.js.
//
// Whose voices are kept where: Google's own catalog ('prebuilt') is the same for every account, so
// it is kept in chrome.storage.local and survives a change of key. Voices someone made ('prompted',
// 'replicated') belong to the account whose key listed them: they're never kept with the catalog,
// only in chrome.storage.session under a one-way tag of that key (accountTag), and are shown only
// to the same key; another key, a reset or the browser closing drops them.

import { GEMINI_VOICES } from './settings.js';
import { serverMessage } from './engines.js';

export const GEMINI_VOICES_URL = 'https://generativelanguage.googleapis.com/v1beta/voices';
export const GEMINI_LIBRARY_KEY = 'geminiVoiceLibrary'; // chrome.storage.local: Google's catalog only
export const GEMINI_PERSONAL_KEY = 'geminiPersonalVoices'; // chrome.storage.session: one account's own
const PERSONAL_TYPES = ['prompted', 'replicated'];
export const LIBRARY_MAX_AGE = 24 * 60 * 60 * 1000; // refreshed daily
const PAGE_SIZE = 1000; // the most Google returns per page
const MAX_PAGES = 20; // a hard stop, far above the 2,000-odd voices Google lists
const TIMEOUT = 20_000;

// The fields a voice can be filtered on, as Narro names them, and Google's name for each.
export const VOICE_FILTERS = {
  language: 'language_code',
  region: 'region_code',
  accent: 'accent',
  gender: 'gender',
  pitch: 'pitch',
  persona: 'persona',
  context: 'context',
};

const text = (value) => (typeof value === 'string' ? value.trim() : '');

// Google documents snake_case field names; its JSON API also answers in camelCase. Either is read.
const field = (voice, snake) => text(voice?.[snake] ?? voice?.[snake.replace(/_([a-z])/g, (_, c) => c.toUpperCase())]);

/** One voice from Google's answer, in Narro's shape, or null if it has no id. */
export function normaliseVoice(voice) {
  const id = field(voice, 'id');
  if (!id) return null;
  return {
    id,
    name: field(voice, 'display_name') || id,
    type: field(voice, 'type').toLowerCase() || 'prebuilt',
    language: field(voice, 'language_code'),
    region: field(voice, 'region_code'),
    accent: field(voice, 'accent'),
    gender: field(voice, 'gender').toLowerCase(),
    pitch: field(voice, 'pitch').toLowerCase(),
    persona: field(voice, 'persona'),
    context: field(voice, 'context') || field(voice, 'contexts'),
    description: field(voice, 'description'),
    studio: GEMINI_VOICES.includes(id),
  };
}

/** The 30 studio voices first, in their usual order, then the rest by name. */
export function orderVoices(voices) {
  const studio = (v) => GEMINI_VOICES.indexOf(v.id);
  return [...voices].sort((a, b) => {
    if (a.studio !== b.studio) return a.studio ? -1 : 1;
    if (a.studio) return studio(a) - studio(b);
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}

/**
 * Every voice Google lists, page by page. `types`: which kinds, by default only Google's catalog
 * ('prebuilt'); add 'prompted' or 'replicated' for voices the user made. Throws an Error with
 * `status` when Google refuses, and a `cancelled` one when `signal` is aborted.
 */
export async function listGeminiVoices(apiKey, { types = ['prebuilt'], signal, fetch = globalThis.fetch } = {}) {
  if (!apiKey) throw Object.assign(new Error('Gemini: add an API key in the extension settings.'), { code: 'no-key' });
  const voices = new Map();
  let pageToken = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(GEMINI_VOICES_URL);
    url.searchParams.set('page_size', String(PAGE_SIZE));
    for (const type of types) url.searchParams.append('type', type);
    if (pageToken) url.searchParams.set('page_token', pageToken);
    const json = await getJson(url, apiKey, signal, fetch);
    for (const raw of Array.isArray(json?.voices) ? json.voices : []) {
      const voice = normaliseVoice(raw);
      if (voice && !voices.has(voice.id)) voices.set(voice.id, voice);
    }
    pageToken = text(json?.next_page_token ?? json?.nextPageToken);
    if (!pageToken) break;
  }
  return orderVoices([...voices.values()]);
}

async function getJson(url, apiKey, signal, fetch) {
  const timeout = AbortSignal.timeout(TIMEOUT);
  let res;
  try {
    res = await fetch(url.href, {
      headers: { 'x-goog-api-key': apiKey },
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (signal?.aborted) throw Object.assign(new Error('Gemini: cancelled.'), { cancelled: true });
    const why = timeout.aborted ? `no answer within ${TIMEOUT / 1000} seconds` : String(error.message).replaceAll(apiKey, '[API key]');
    throw Object.assign(new Error(`Gemini: couldn't load the voice library (${why}).`), { network: true });
  }
  const body = await res.text().catch(() => '');
  let json = null;
  try { json = JSON.parse(body); } catch {}
  if (!res.ok) {
    const message = (json && serverMessage(json)) || body || res.statusText;
    const detail = String(message).replaceAll(apiKey, '[API key]').slice(0, 1000);
    throw Object.assign(new Error(`Gemini ${res.status}: ${detail}`), { status: res.status });
  }
  if (!json || typeof json !== 'object') throw new Error("Gemini: the voice library wasn't valid JSON.");
  return json;
}

/**
 * The library, from chrome.storage.local if it was loaded within the last day (and `refresh` isn't
 * set), else from Google. `apiKey` is the key, or a function resolving it, called only when Google
 * must be asked: a kept copy needs no key, and works while keys are locked. If Google can't be asked
 * or doesn't answer, an older copy is returned with `stale: true`, the `error` and its `code`.
 * Resolves { voices, fetchedAt, stale?, error?, code? }.
 */
export async function geminiLibrary(apiKey, { storage, refresh = false, now = Date.now(), maxAge = LIBRARY_MAX_AGE, signal, fetch } = {}) {
  const saved = (await storage.get(GEMINI_LIBRARY_KEY))[GEMINI_LIBRARY_KEY];
  const usable = saved && Array.isArray(saved.voices) && Number.isFinite(saved.fetchedAt);
  if (usable && !refresh && now - saved.fetchedAt < maxAge && now >= saved.fetchedAt) {
    return { voices: catalogOnly(saved.voices), fetchedAt: saved.fetchedAt };
  }
  try {
    const key = typeof apiKey === 'function' ? await apiKey() : apiKey;
    const voices = catalogOnly(await listGeminiVoices(key, { signal, fetch }));
    await storage.set({ [GEMINI_LIBRARY_KEY]: { fetchedAt: now, voices } });
    return { voices, fetchedAt: now };
  } catch (error) {
    if (usable && !error.cancelled) return { voices: catalogOnly(saved.voices), fetchedAt: saved.fetchedAt, stale: true, error: error.message, code: error.code };
    throw error;
  }
}

/**
 * Whether `id` is one of Google's own voices (a studio voice, or in the catalog kept by
 * geminiLibrary: `library`, its voices), whose audio may be kept whoever's key made it. Any other
 * voice may be one an account made, so its audio is never kept past a change of key.
 */
export function isCatalogVoice(id, library) {
  if (typeof id !== 'string' || !id) return false;
  if (GEMINI_VOICES.includes(id)) return true;
  return Array.isArray(library) && library.some((voice) => voice?.id === id && voice.type === 'prebuilt');
}

// Only Google's catalog is kept for everyone: anything else in an answer (or an older copy) isn't.
const catalogOnly = (voices) => voices.filter((voice) => voice && typeof voice === 'object' && voice.type === 'prebuilt');

/**
 * Which account a key lists voices for, as far as a kept list goes: a one-way digest of the key
 * (SHA-256, the first 16 bytes in hex), never the key itself.
 */
export async function accountTag(apiKey) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`narro gemini account\n${apiKey}`));
  return [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The voices this key's account made (designed or cloned), each marked `personal`, from
 * `storage` (chrome.storage.session) when kept for this same key within `maxAge`, else from
 * Google. Always needs the key (a function resolving it, or the key), since only the key says
 * whose they are: while keys are locked there are none to show. A list kept for another key is
 * dropped, never shown. Resolves { voices, fetchedAt, stale?, error?, code? } like geminiLibrary.
 */
export async function geminiPersonalVoices(apiKey, { storage, refresh = false, now = Date.now(), maxAge = LIBRARY_MAX_AGE, signal, fetch } = {}) {
  const key = typeof apiKey === 'function' ? await apiKey() : apiKey;
  if (!key) throw Object.assign(new Error('Gemini: add an API key in the extension settings.'), { code: 'no-key' });
  const account = await accountTag(key);
  const saved = (await storage.get(GEMINI_PERSONAL_KEY))[GEMINI_PERSONAL_KEY];
  const ours = saved?.account === account && Array.isArray(saved.voices) && Number.isFinite(saved.fetchedAt);
  if (saved && !ours) await storage.remove(GEMINI_PERSONAL_KEY); // another account's: gone
  if (ours && !refresh && now - saved.fetchedAt < maxAge && now >= saved.fetchedAt) {
    return { voices: saved.voices, fetchedAt: saved.fetchedAt };
  }
  try {
    const listed = await listGeminiVoices(key, { types: PERSONAL_TYPES, signal, fetch });
    const voices = listed.filter((voice) => PERSONAL_TYPES.includes(voice.type)).map((voice) => ({ ...voice, personal: true }));
    await storage.set({ [GEMINI_PERSONAL_KEY]: { account, fetchedAt: now, voices } });
    return { voices, fetchedAt: now };
  } catch (error) {
    if (ours && !error.cancelled) return { voices: saved.voices, fetchedAt: saved.fetchedAt, stale: true, error: error.message, code: error.code };
    throw error;
  }
}

/**
 * The voices matching `filters`, as ListVoices matches them: each filter is a value or a list of
 * values, compared without regard to case, any of which may match (OR); different filters must all
 * match (AND). `search` matches part of the name or description.
 */
export function filterVoices(voices, { search = '', ...filters } = {}) {
  const wanted = Object.entries(filters)
    .filter(([name]) => Object.hasOwn(VOICE_FILTERS, name))
    .map(([name, value]) => [name, (Array.isArray(value) ? value : [value]).map((v) => text(v).toLowerCase()).filter(Boolean)])
    .filter(([, values]) => values.length);
  const query = text(search).toLowerCase();
  return voices.filter((voice) => {
    if (query && !`${voice.name}\n${voice.description}`.toLowerCase().includes(query)) return false;
    return wanted.every(([name, values]) => values.includes(String(voice[name] || '').toLowerCase()));
  });
}

/** For each filter, the values the voices have and how many have each, most common first. */
export function voiceFacets(voices) {
  const facets = {};
  for (const name of Object.keys(VOICE_FILTERS)) {
    const counts = new Map();
    for (const voice of voices) {
      const value = voice[name];
      if (value) counts.set(value, (counts.get(value) || 0) + 1);
    }
    facets[name] = [...counts].map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }
  return facets;
}

/** True for a voice of the library rather than one of the 30 studio voices. */
export const isLibraryVoice = (voice) => !!voice && !GEMINI_VOICES.includes(voice);
