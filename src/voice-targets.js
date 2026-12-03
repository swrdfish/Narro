// A "voice target" names a voice other than the one being read with: one to preview, or a backup
// to read with when the main voice fails. It is a stable, key-free description of one voice:
//
//   { engine, options, profile? }
//
// - `options`: that engine's speech settings (model, voice…), a full snapshot. A target resolves
//   from the engine's defaults plus this snapshot, never from the engine's saved settings, so editing
//   the main voice doesn't change a backup. voiceTarget() makes one from settings.
// - `profile`: for a local server, the id of a saved server (its address, and its key in the key
//   store). Its options may name the model and voice; the address always comes from the profile.
//
// A target never holds an API key: keys stay in the key store (secrets.js), and only the key of the
// voice actually used is read, when it's used (withEngineKey).

import { DEFAULT_SETTINGS, ENGINES, originsFor, speechFields, updateSpeechModel } from './settings.js';
import { ENGINE_SECRET_IDS, secretIdFor } from './secrets.js';
import { serverFields } from './local-profiles.js';

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const isPlain = (value) => ['string', 'number', 'boolean'].includes(typeof value);
// A local server's options: its address comes from the saved server, and its list of voice names
// changes no speech.
const SERVER_OPTIONS = ['model', 'voice'];

/**
 * A target cleaned of anything unexpected, or null: a known engine, and for options only the
 * engine's own speech fields with plain values (an API key is dropped). A local server may name a
 * saved server as `profile`.
 */
export function normaliseTarget(raw) {
  if (!isObject(raw) || typeof raw.engine !== 'string' || !Object.hasOwn(ENGINES, raw.engine)) return null;
  const { engine } = raw;
  const defaults = DEFAULT_SETTINGS[engine];
  const options = {};
  if (isObject(raw.options) && isObject(defaults)) {
    for (const [name, value] of Object.entries(raw.options)) {
      if (name === 'apiKey' || !Object.hasOwn(defaults, name) || !isPlain(value)) continue;
      if (engine === 'localServer' && !SERVER_OPTIONS.includes(name)) continue;
      options[name] = value;
    }
  }
  const target = { engine, options };
  if (engine === 'localServer' && typeof raw.profile === 'string' && raw.profile) target.profile = raw.profile;
  return target;
}

// The saved server settings.localServer is, as secrets.js decides it for its key: the active profile,
// or the first while the active one is missing, or "default" before there are any.
function activeProfileId(settings) {
  const profiles = Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [];
  const valid = profiles.filter((p) => isObject(p) && typeof p.id === 'string' && p.id !== '');
  return (valid.find((p) => p.id === settings?.activeLocalProfile) || valid[0])?.id || 'default';
}

// The saved server with `id`: a profile, or, before any are saved, the server in use as "default".
function findServer(settings, id) {
  const profiles = Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [];
  const profile = profiles.find((p) => isObject(p) && p.id === id);
  if (profile) return profile;
  return id === 'default' && !profiles.some((p) => isObject(p) && p.id) ? settings?.localServer : null;
}

/**
 * The target for the voice `settings` read with on `engine` (by default the one in use): a snapshot
 * of that engine's speech settings, and for a local server the saved server in use.
 */
export function voiceTarget(settings, engine = settings?.engine) {
  if (engine === 'localServer') {
    const server = settings?.localServer || {};
    return normaliseTarget({ engine, profile: activeProfileId(settings), options: { model: server.model, voice: server.voice } });
  }
  return normaliseTarget({ engine, options: { ...DEFAULT_SETTINGS[engine], ...speechFields(settings, engine) } });
}

/**
 * The full settings for reading with `target`: `settings` (for the speed and other general
 * settings) switched to the target's engine, whose settings are the engine's defaults with the
 * target's options over them. A local server uses its saved server, which is made the active one in
 * the result, so withEngineKey reads that server's key. Null for an unknown engine or a saved server
 * that no longer exists. Never holds an API key.
 */
export function targetSettings(settings, rawTarget, today = new Date()) {
  const target = normaliseTarget(rawTarget);
  if (!target || !isObject(settings)) return null;
  const { engine, options } = target;
  const result = { ...settings, engine };
  if (engine === 'localServer') {
    const id = target.profile || activeProfileId(settings);
    const server = findServer(settings, id);
    if (!server) return null;
    result.activeLocalProfile = id;
    result.localServer = { ...DEFAULT_SETTINGS.localServer, ...serverFields(server), ...options };
  } else if (isObject(DEFAULT_SETTINGS[engine])) {
    result[engine] = { ...structuredClone(DEFAULT_SETTINGS[engine]), ...options };
    updateSpeechModel(engine, result[engine], today);
  }
  return result;
}

// Object keys sorted at every level, so equal settings give equal text.
const canonical = (value) => (isObject(value)
  ? `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`
  : JSON.stringify(value));

/**
 * What makes a voice the same voice: its engine and speech settings, and for a local server the
 * saved server. Two voices on one engine differ; a voice equal to another in all but key order
 * doesn't. Takes resolved settings (targetSettings' result, or the settings in use).
 */
export function voiceIdentity(settings) {
  if (!settings || !Object.hasOwn(ENGINES, settings.engine)) return null;
  const fields = speechFields(settings);
  const server = settings.engine === 'localServer' ? `|${activeProfileId(settings)}` : '';
  return `${settings.engine}${server}|${canonical(fields)}`;
}

/** Whether two resolved settings read with the same voice (see voiceIdentity). */
export function sameVoice(a, b) {
  const identity = voiceIdentity(a);
  return identity !== null && identity === voiceIdentity(b);
}

/**
 * What reading with `settings` needs: `secretId`, where its key is kept (null if it needs none);
 * `needsKey`, whether it can't work without one (a local server's key is optional); and `origins`,
 * the host access Chrome must already have granted. The one place, with secrets.js, that knows
 * where keys are kept.
 */
export function voiceAccess(settings) {
  const engine = settings?.engine;
  return {
    secretId: secretIdFor(settings),
    needsKey: ENGINE_SECRET_IDS.includes(engine),
    origins: originsFor(settings, engine),
  };
}

/**
 * Whether `settings` can be read with right now, asking nothing of the user and reading no key:
 * `keyState()` resolves the key store's state (secrets.state(): which keys are saved, and whether
 * they're locked) and is called only for a voice with a key; `hasAccess(origins)` checks host
 * access (chrome.permissions.contains), and is never a request. Resolves { ok, code? }: code
 * 'unknown-engine', 'locked' (keys are locked: this voice would need one read), 'unreadable',
 * 'no-key' or 'no-access'. While keys are locked the store still lists which are saved: a server
 * with no key saved needs none read (secrets.js use() gives it ''), so it can read; one whose key
 * is saved can't until they're unlocked.
 */
export async function canReadWith(settings, { hasAccess, keyState }) {
  if (!settings || !Object.hasOwn(ENGINES, settings.engine)) return { ok: false, code: 'unknown-engine' };
  const { secretId, needsKey, origins } = voiceAccess(settings);
  if (secretId) {
    // withEngineKey reads the key, even an optional one, and that fails while keys are locked.
    const state = await Promise.resolve().then(keyState).catch(() => ({ unreadable: true }));
    const listed = Array.isArray(state?.ids) ? state.ids : null;
    if (state?.locked && (!listed || listed.includes(secretId))) return { ok: false, code: 'locked' };
    if (state?.unreadable) return { ok: false, code: 'unreadable' };
    if (needsKey && !listed?.includes(secretId)) return { ok: false, code: 'no-key' };
  }
  if (settings.engine === 'localServer' && !origins) return { ok: false, code: 'no-access' };
  if (origins && !(await Promise.resolve().then(() => hasAccess(origins)).catch(() => false))) return { ok: false, code: 'no-access' };
  return { ok: true };
}
