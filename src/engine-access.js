// Chrome's optional host access for the engines that reach a server (each cloud provider, and a
// local server's address), in the words the popup and the settings page show. Asked for only when
// someone uses the engine, from a click.
//
// The asking itself, and the engine chosen while Chrome asks, are engine-choice.js's: one
// coordinator per page, over the locks every page and the service worker share. Choosing an engine
// saves it there (now, or once Chrome grants access, even if this page has closed by then), so a page
// shows the engine as saved and never saves it itself. Asking for access without choosing (reading,
// testing or switching a server) never changes the engine.

import { getSettings, updateSettings, originsFor } from './settings.js';
import { createEngineAccess } from './engine-choice.js';

const SERVICES = {
  openai: 'OpenAI',
  elevenlabs: 'ElevenLabs',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  localServer: 'your local server',
};

let coordinator = null;
const engineAccess = () => (coordinator ??= createEngineAccess({
  permissions: chrome.permissions, session: chrome.storage.session, getSettings, updateSettings,
}));

/** What Chrome's access prompt is for, in words: a local server is named by its address. */
export function serviceName(settings, engine = settings?.engine) {
  if (engine !== 'localServer') return SERVICES[engine] ?? engine;
  try {
    return new URL(settings.localServer.baseUrl).host || SERVICES.localServer;
  } catch {
    return SERVICES.localServer;
  }
}

/** Whether Narro may already reach what `engine` needs (true when it needs nothing). */
export async function hasEngineAccess(settings, engine = settings?.engine) {
  const origins = originsFor(settings, engine);
  if (!origins) return true; // nothing to ask for; an unusable server address fails when it's used
  return chrome.permissions.contains({ origins }).catch(() => false);
}

// Why access wasn't had: refused (or the prompt dismissed), or Chrome couldn't ask.
function refusal(settings, engine, { status, error }) {
  return status === 'failed'
    ? `Chrome couldn't ask for access to ${serviceName(settings, engine)} (${error?.message ?? 'no reason given'}).`
    : `Narro needs access to ${serviceName(settings, engine)} to use this voice.`;
}

/**
 * Access for using `engine` without choosing it (reading, testing or switching a server): asks Chrome
 * unless it's granted already. Call it from a click. `beforeAsk` runs first (save what's been edited:
 * the popup may close while Chrome asks). Resolves to { granted: true } or { granted: false, message }.
 */
export async function requestEngineAccess(settings, engine = settings?.engine, { beforeAsk } = {}) {
  const answer = await engineAccess().ensure(engine, settings, { beforeAsk });
  if (answer.status === 'available' || answer.status === 'granted') return { granted: true };
  return { granted: false, message: refusal(settings, engine, answer) };
}

/**
 * Chooses `engine` as the one to read with (an engine card, chosen again or not): asks Chrome for its
 * access first if needed, and saves it. Call it from a click; `beforeAsk` as above. Resolves to
 * { status: 'chosen' } once it's saved; { status: 'superseded' } when another choice or change came
 * first (that engine is the one saved); or { status: 'denied' | 'failed', message }, the engine in use
 * staying as it was. Either way, show the engine as saved; never save it from the page.
 */
export async function chooseEngine(settings, engine, { beforeAsk } = {}) {
  const answer = await engineAccess().choose(engine, settings, { beforeAsk });
  if (answer.status === 'available' || answer.status === 'granted') return { status: 'chosen' };
  if (answer.status === 'superseded') return { status: 'superseded' };
  return { status: answer.status, message: refusal(settings, engine, answer) };
}
