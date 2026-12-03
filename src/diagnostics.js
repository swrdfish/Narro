// What went wrong when a voice fails, what to offer about it, and the details a bug report may
// carry. Pure logic: no DOM, no chrome.* APIs.
//
// Two rules keep reports private:
// - A problem's category comes only from structured facts that Narro sets itself (an error code
//   from its own throw sites, an HTTP status number, a time-out flag); the player never reads the
//   wording of a server's message. One code is chosen with the help of that wording, in engines.js:
//   'quota', for an HTTP 401/402/403/429 whose body mentions quota, as OpenAI and ElevenLabs answer
//   when an account is out of credit. Only the code goes on, never the words.
// - The report is built from allowlisted facts only: enums, small numbers and version strings
//   checked against fixed patterns or lists. Nothing free-form goes in: no server text, keys,
//   addresses, page text, saved-server names or ids, file paths, or settings typed in by hand.

import { ENGINES } from './settings.js';

/** Every category a problem can fall into. */
export const ERROR_CATEGORIES = [
  'keys-locked', 'keys-unreadable', 'key-missing', 'key-rejected', 'out-of-credit', 'rate-limited',
  'offline', 'unreachable', 'timed-out', 'service-error', 'bad-request', 'voice-unavailable',
  'playback', 'no-text', 'kindle', 'disconnected', 'budget-reached', 'budget-unavailable', 'unknown',
];

/**
 * Error codes Narro's own code puts on errors (error.code), and what each means. Anything else,
 * such as a code copied from a server's answer, is ignored.
 */
const CODES = {
  locked: 'keys-locked', // SecretsLockedError
  unreadable: 'keys-unreadable', // SecretsUnreadableError
  'missing-key': 'key-missing',
  'key-rejected': 'key-rejected',
  quota: 'out-of-credit',
  'rate-limit': 'rate-limited',
  network: 'unreachable',
  timeout: 'timed-out',
  'bad-response': 'service-error',
  'bad-request': 'bad-request',
  'local-voice': 'voice-unavailable',
  playback: 'playback',
  'no-text': 'no-text',
  kindle: 'kindle',
  disconnected: 'disconnected',
  'budget-reached': 'budget-reached', // spending.js: this month's limit stops paid voices
  'budget-unavailable': 'budget-unavailable', // spending.js: the limit couldn't be checked, so nothing paid was sent
};

/** The error codes that may cross from the speech side to the page (see classifyError). */
export const ERROR_CODES = Object.keys(CODES);

/** An error code fit to send in a message, or undefined. */
export function errorCode(error) {
  return typeof error?.code === 'string' && Object.hasOwn(CODES, error.code) ? error.code : undefined;
}

/** An HTTP status fit to send in a message, or undefined. */
export function httpStatus(value) {
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
}

const NETWORK = new Set(['unreachable', 'timed-out', 'service-error', 'unknown']);
const ONLINE_ONLY = new Set(['openai', 'elevenlabs', 'gemini', 'openrouter']);

/**
 * The category of a problem: one of ERROR_CATEGORIES.
 * `code`: an error code Narro set (see CODES); `status`: the HTTP status, if a server answered;
 * `timedOut`: no answer in time; `engine`: the engine in use; `online`: navigator.onLine, so a
 * cloud voice that can't be reached while the browser is offline is reported as offline.
 */
export function classifyError({ code, status, timedOut = false, engine, online = true } = {}) {
  let category = (typeof code === 'string' && Object.hasOwn(CODES, code)) ? CODES[code] : null;
  if (!category && timedOut === true) category = 'timed-out';
  const http = httpStatus(status);
  if (!category && http) {
    if (http === 401 || http === 403) category = 'key-rejected';
    else if (http === 402) category = 'out-of-credit';
    else if (http === 429) category = 'rate-limited';
    else if (http === 408 || http === 504) category = 'timed-out';
    else if (http >= 500) category = 'service-error';
    else if (http >= 400) category = 'bad-request';
  }
  category ||= 'unknown';
  if (online === false && ONLINE_ONLY.has(engine) && NETWORK.has(category)) return 'offline';
  return category;
}

// --- What to offer -------------------------------------------------------------------------------

const IN_BROWSER = new Set(['kokoro', 'supertonic', 'piper', 'kitten']);

/**
 * The free voice that runs on this computer to offer instead of `engine`, or null: Kokoro, Narro's
 * default, for a cloud voice or a server; the system voice for a failing in-browser voice.
 */
export function freeVoiceFor(engine) {
  if (ONLINE_ONLY.has(engine) || engine === 'localServer') return 'kokoro';
  if (IN_BROWSER.has(engine)) return 'system';
  return null;
}

// Categories where another voice would help: the trouble is with this voice, not the page.
const VOICE_TROUBLE = new Set([
  'keys-locked', 'keys-unreadable', 'key-missing', 'key-rejected', 'out-of-credit', 'rate-limited',
  'offline', 'unreachable', 'timed-out', 'service-error', 'bad-request', 'voice-unavailable', 'unknown',
  'budget-reached', 'budget-unavailable',
]);

const FREE_VOICE_NAMES = { kokoro: 'Kokoro', system: 'the system voice' };

/**
 * What the player shows for a problem: { tone, title, body, actions }. `tone` is 'error', 'lock'
 * or 'info'; `actions` lists { action, label } in order of usefulness, the first being the main
 * one. An action is 'retry', 'settings', 'usage-settings' (Usage & spend) or 'free-voice'. `name` is the voice's name for people, as
 * it reads mid-sentence ("OpenAI", "your server"). A free voice is offered only when one is (freeVoiceFor) and the voice
 * is at fault.
 */
export function recoveryFor(category, { engine, name = 'the voice', serverCost } = {}) {
  const Name = name.charAt(0).toUpperCase() + name.slice(1); // at the start of a sentence
  const free = VOICE_TROUBLE.has(category) ? freeVoiceFor(engine) : null;
  const retry = { action: 'retry', label: 'Try again' };
  const settings = (label = 'Open settings') => ({ action: 'settings', label });
  const usage = { action: 'usage-settings', label: 'Open Usage & spend' };
  const switchFree = free ? { action: 'free-voice', label: `Switch to ${FREE_VOICE_NAMES[free]} (free)`, voice: free } : null;
  const advice = {
    'keys-locked': ['lock', 'Your API keys are locked', `Unlock them in Narro's settings, then press Try again to carry on from this sentence.`, [settings('Unlock in settings'), retry, switchFree]],
    'keys-unreadable': ['error', "Narro can't read your saved API keys", 'They may have been saved by another version of Narro. Enter them again in the settings.', [settings('Open settings'), switchFree]],
    'key-missing': ['error', `${Name} needs an API key`, `Add one in Narro's settings, or switch to a voice that doesn't need one.`, [settings('Add a key in settings'), switchFree]],
    'key-rejected': ['error', `${Name} didn't accept the API key`, 'The key may be mistyped, revoked or expired, or not allowed to use this model. Check it in the settings.', [settings('Check the key in settings'), switchFree, retry]],
    'out-of-credit': ['error', `${Name} is out of credit`, 'The account has used its credit or reached its limit, so nothing more can be read with it until that changes.', [switchFree, settings(), retry]],
    'rate-limited': ['error', `${Name} is busy`, 'It asked Narro to slow down. Narro already tried again; wait a moment, then try once more.', [retry, switchFree]],
    offline: ['error', "You're offline", `${Name} needs the internet. Try again once you're connected, or use a voice that runs on this computer.`, [retry, switchFree]],
    unreachable: ['error', `Narro couldn't reach ${name}`, 'Check the internet connection. For your own server, check that it is running and its address is right.', [retry, switchFree, settings()]],
    'timed-out': ['error', `${Name} didn't answer in time`, 'Narro waited and tried again. It may be busy or still loading; try again in a moment.', [retry, switchFree, settings()]],
    'service-error': ['error', `${Name} had a problem on its side`, 'This usually passes. Try again in a moment.', [retry, switchFree]],
    'bad-request': ['error', `${Name} couldn't read with these settings`, "It may not offer the chosen voice or model. Check them in Narro's settings.", [settings('Check voice settings'), switchFree, retry]],
    'voice-unavailable': ['error', `${Name} couldn't start`, "Its model may not have finished downloading, or this computer can't run it. Try again, or switch voice.", [retry, switchFree, settings()]],
    playback: ['error', "The audio couldn't play", 'Try again. If it keeps happening, restart the browser.', [retry]],
    'no-text': ['info', 'Nothing to read here', '', []],
    kindle: ['error', "This Kindle page couldn't be read", '', [retry]],
    disconnected: ['info', 'Narro was updated', "This page's player stopped. Start reading again from Narro's toolbar button.", []],
    // A server (`serverCost`, local-profiles.js) is held back unless it was marked free.
    'budget-reached': engine === 'localServer' && serverCost !== 'paid'
      ? ['info', "This month's spending limit is reached", `So ${name} makes no new speech until next month: Narro can't tell what it costs, so the limit holds it back like a paid voice. If it runs free, mark it Free under Voices in Settings. Or switch to a free voice, or change the limit.`, [settings('Set its cost in settings'), switchFree, usage]]
      : ['info', "This month's spending limit is reached", `So ${name} makes no new speech until next month, as set in Usage & spend. Switch to a free voice, add one to Fallbacks, or change the limit.`, [switchFree, usage]],
    'budget-unavailable': ['error', "Narro couldn't check your spending limit", `So nothing was sent to ${name}. Try again in a moment; if it keeps happening, switch to a free voice or check Usage & spend.`, [retry, switchFree, usage]],
    unknown: ['error', 'Something went wrong', 'Try again. If it keeps happening, copy the details below into a bug report.', [retry, switchFree, settings()]],
  }[ERROR_CATEGORIES.includes(category) ? category : 'unknown'];
  const [tone, title, body, actions] = advice;
  return { tone, title, body, actions: actions.filter(Boolean) };
}

// --- The report ----------------------------------------------------------------------------------

const PLATFORMS = ['Windows', 'macOS', 'Linux', 'Chrome OS', 'ChromeOS', 'Android'];
const SOURCES = ['page', 'selection', 'kindle'];
const VERSION = /^\d{1,4}(\.\d{1,5}){0,3}$/;
// Model names and voice ids from Narro's own lists look like these; one typed in by hand is checked
// against the list it must be on, so the pattern only keeps out the odd characters.
const LISTED_NAME = /^[\w.:+-]{1,64}$/;

/**
 * The facts a report may carry, checked one by one; any that fails is left out. Model and voice
 * are kept only when they are on Narro's own lists for that engine (`knownModels`, `knownVoices`:
 * arrays by engine), never for a saved server or anything typed in.
 */
export function diagnosticFacts(input = {}, { knownModels = {}, knownVoices = {} } = {}) {
  const facts = {};
  if (typeof input.version === 'string' && VERSION.test(input.version)) facts.version = input.version;
  if (Number.isInteger(input.browserMajor) && input.browserMajor > 0 && input.browserMajor < 1000) facts.browserMajor = input.browserMajor;
  if (PLATFORMS.includes(input.platform)) facts.platform = input.platform === 'ChromeOS' ? 'Chrome OS' : input.platform;
  const engine = typeof input.engine === 'string' && Object.hasOwn(ENGINES, input.engine) ? input.engine : null;
  if (engine) {
    facts.engine = engine;
    facts.engineKind = ENGINES[engine].kind;
    const listed = (lists, value) => typeof value === 'string' && LISTED_NAME.test(value)
      && Array.isArray(lists?.[engine]) && lists[engine].includes(value);
    if (listed(knownModels, input.model)) facts.model = input.model;
    if (listed(knownVoices, input.voice)) facts.voice = input.voice;
  }
  if (ERROR_CATEGORIES.includes(input.category)) facts.category = input.category;
  const status = httpStatus(input.status);
  if (status) facts.status = status;
  if (SOURCES.includes(input.source)) facts.source = input.source;
  if (typeof input.online === 'boolean') facts.online = input.online;
  if (input.date instanceof Date && Number.isFinite(input.date.getTime())) facts.date = input.date.toISOString().slice(0, 10);
  return facts;
}

const SOURCE_NAMES = { page: 'a web page', selection: 'selected text', kindle: 'a Kindle page' };

/** The report as text, from diagnosticFacts' result: what Copy puts on the clipboard. */
export function diagnosticsText(facts) {
  const lines = [];
  const narro = facts.version ? `Narro ${facts.version}` : 'Narro';
  const browser = facts.browserMajor ? ` on Chrome ${facts.browserMajor}` : '';
  lines.push(`${narro}${browser}${facts.platform ? ` (${facts.platform})` : ''}`);
  if (facts.engine) {
    const extras = [facts.model && `model ${facts.model}`, facts.voice && `voice ${facts.voice}`].filter(Boolean);
    lines.push(`Voice engine: ${facts.engine} (${facts.engineKind})${extras.length ? `, ${extras.join(', ')}` : ''}`);
  }
  if (facts.category) lines.push(`Problem: ${facts.category}${facts.status ? ` (HTTP ${facts.status})` : ''}`);
  const reading = [facts.source && SOURCE_NAMES[facts.source], facts.online === false ? 'browser offline' : facts.online === true ? 'browser online' : null].filter(Boolean);
  if (reading.length) lines.push(`Reading: ${reading.join('; ')}`);
  if (facts.date) lines.push(`Date: ${facts.date}`);
  return lines.join('\n');
}

/** The browser's major version and platform from navigator.userAgentData, else the user agent. */
export function browserFacts(navigator) {
  const data = navigator?.userAgentData;
  const brand = data?.brands?.find((b) => /^(Google Chrome|Chromium)$/.test(b.brand));
  let browserMajor = Number.parseInt(brand?.version, 10);
  if (!Number.isInteger(browserMajor)) browserMajor = Number.parseInt(/Chrome\/(\d+)/.exec(navigator?.userAgent || '')?.[1], 10);
  let platform = data?.platform;
  if (!PLATFORMS.includes(platform)) {
    const ua = navigator?.userAgent || '';
    platform = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'Chrome OS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : undefined;
  }
  return { browserMajor: Number.isInteger(browserMajor) ? browserMajor : undefined, platform };
}
