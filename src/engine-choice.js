// Access to an engine's servers, and the engine chosen while Chrome asks for it.
//
// Choosing a cloud engine or a local server asks Chrome for access to it, and Chrome closes the
// toolbar popup while it asks, so the page that asked may never see the answer. The choice is left
// in one slot in chrome.storage.session (PENDING_ENGINE_KEY), and the service worker applies it once
// access is granted (settle, on chrome.permissions.onAdded and whenever the worker starts).
//
// The slot holds the latest engine choice from any page, and only that one:
// - a newer choice replaces it, whether or not that choice needs access, so an older choice's grant
//   arriving late never overrides it;
// - the choice remembers what access was asked for (its origins) and, for a local server, which saved
//   server it was, so it's applied only if the settings still name that server at that address (not
//   after the address was edited, the server switched or deleted from the list);
// - it remembers the engine in use when it was made: if the engine has changed since (the settings
//   page, the player's free voice), the choice has been overtaken and isn't applied;
// - a choice made more than PENDING_TTL_MS ago isn't applied from a grant: Chrome reports no answer
//   when access is refused or the prompt dismissed, so a refused choice would otherwise wait for any
//   later grant (one made on chrome://extensions, say).
// A choice that has been dealt with stays in the slot, marked done with how, until the next one, so a
// page still waiting on Chrome's answer can tell whether its own choice is still the latest.
//
// Asking for access without choosing an engine (reading, testing a server, switching saved servers)
// leaves the slot alone: a grant for those never changes the engine.

import { ENGINES, originsFor, PENDING_ENGINE_KEY } from './settings.js';
import { inProcessLocks } from './secrets.js';

export const PENDING_TTL_MS = 10 * 60_000;
export const ACCESS_LOCK = 'narro-engine-access';
const FORMAT = 1;

// How a choice was dealt with (record.done). Choices that were overtaken or no longer fit the settings
// count as not applied: a page still waiting for its answer doesn't apply them either.
export const DONE = Object.freeze({
  applied: 'applied', // the service worker switched to the engine
  already: 'already', // the engine was already in use
  denied: 'denied',
  failed: 'failed', // Chrome couldn't ask
  replaced: 'replaced', // a choice that needed no access came after it
  expired: 'expired',
  superseded: 'superseded', // the engine in use changed after the choice
  moved: 'moved', // the local server's address no longer matches what access was asked for
  switched: 'switched', // another saved server is in use
  removed: 'removed', // the saved server was deleted
});
function serverOrigin(settings) {
  try { return new URL(settings.localServer.baseUrl).origin; } catch { return null; }
}

/**
 * The saved server that settings.localServer is, resolved as local-profiles.js syncProfiles (and
 * secrets.js) do: the active profile, else the first, else "default" before there are any.
 */
export function serverIdOf(settings) {
  const profiles = Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [];
  const valid = profiles.filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id !== '');
  const active = valid.find((p) => p.id === settings?.activeLocalProfile) || valid[0];
  return active ? active.id : 'default';
}

const hasServer = (settings, id) => id === 'default' && !settings?.localServerProfiles?.length
  || (Array.isArray(settings?.localServerProfiles) && settings.localServerProfiles.some((p) => p?.id === id));

const sameList = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

/** The slot's value for choosing `engine` over `settings` (the settings as they are when asking). */
export function pendingChoice(settings, engine, { id, at }) {
  return {
    v: FORMAT,
    id,
    engine,
    origins: originsFor(settings, engine),
    from: settings?.engine ?? null,
    serverOrigin: engine === 'localServer' ? serverOrigin(settings) : null,
    server: engine === 'localServer' ? serverIdOf(settings) : null,
    at,
    done: null,
  };
}

/** The slot's value if it's a choice, else null (nothing, junk, or 1.6's bare engine name). */
export function readChoice(value) {
  if (!value || typeof value !== 'object' || value.v !== FORMAT) return null;
  const { id, engine, origins, at, done } = value;
  if (typeof id !== 'string' || !id || !Number.isFinite(at) || !Object.hasOwn(ENGINES, engine)) return null;
  if (done === null && !(Array.isArray(origins) && origins.length && origins.every((o) => typeof o === 'string'))) return null;
  return value;
}

/**
 * What to do with a choice whose access has been granted, given the settings now: 'apply', or a
 * DONE reason for leaving the engine as it is.
 */
export const isExpired = (choice, now) => !(now - choice.at < PENDING_TTL_MS) || now < choice.at - 60_000;

export function verdict(choice, settings, now) {
  if (isExpired(choice, now)) return DONE.expired;
  if (choice.engine === 'localServer') {
    if (serverOrigin(settings) !== choice.serverOrigin) return DONE.moved;
    if (!hasServer(settings, choice.server)) return DONE.removed;
    if (serverIdOf(settings) !== choice.server) return DONE.switched;
  }
  if (!sameList(originsFor(settings, choice.engine), choice.origins)) return DONE.moved;
  if (settings?.engine === choice.engine) return DONE.already;
  return settings?.engine === choice.from ? 'apply' : DONE.superseded;
}

// All surfaces use the same two locks in the same order: engine choice, then settings.
export function createEngineAccess({
  permissions, session, getSettings, updateSettings,
  locks = globalThis.navigator?.locks ?? inProcessLocks(),
  now = () => Date.now(), randomId = () => crypto.randomUUID(),
}) {
  const withLock = (act) => locks.request(ACCESS_LOCK, act);
  const readSlot = async () => (await session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY];
  const writeSlot = (value) => session.set({ [PENDING_ENGINE_KEY]: value });
  const has = (origins) => permissions.contains({ origins }).catch(() => false);
  const success = (result) => result === DONE.applied || result === DONE.already;

  // Called under ACCESS_LOCK. A grant and the browser returning focus can arrive in either
  // order. Both finish the same stored choice here, including if the settings page is gone.
  async function settle(expectedId) {
    const raw = await readSlot();
    if (raw === undefined) return 'none';
    const choice = readChoice(raw);
    if (!choice) {
      await session.remove(PENDING_ENGINE_KEY);
      return 'none';
    }
    if (expectedId && choice.id !== expectedId) return DONE.superseded;
    if (choice.done !== null) return expectedId ? choice.done : 'none';
    let result = DONE.expired;
    if (!isExpired(choice, now())) {
      if (!(await has(choice.origins))) return 'waiting';
      result = verdict(choice, await getSettings(), now());
      if (result === 'apply') {
        await updateSettings((s) => {
          result = verdict(choice, s, now());
          if (result === 'apply') {
            s.engine = choice.engine;
            result = DONE.applied;
          }
        });
      }
    }
    await writeSlot({ ...choice, done: result });
    return result;
  }

  async function request(origins) {
    try {
      return { status: await permissions.request({ origins }) ? 'granted' : 'denied' };
    } catch (error) {
      return { status: 'failed', error };
    }
  }

  return {
    // Reading or testing a server asks for host access without selecting another engine.
    async ensure(engine, settings, { beforeAsk } = {}) {
      const origins = originsFor(settings, engine);
      if (!origins || await has(origins)) return { status: 'available' };
      await beforeAsk?.();
      return request(origins);
    },

    // choose owns the engine write. Callers can refresh their display from storage on success.
    async choose(engine, settings, { beforeAsk } = {}) {
      if (!Object.hasOwn(ENGINES, engine)) return { status: 'superseded' };
      const choice = pendingChoice(settings, engine, { id: randomId(), at: now() });
      const immediate = await withLock(async () => {
        if (!choice.origins || await has(choice.origins)) {
          const previous = readChoice(await readSlot());
          if (previous?.done === null) await writeSlot({ ...previous, done: DONE.replaced });
          let applied = false;
          await updateSettings((s) => {
            if (engine === 'localServer' && (serverIdOf(s) !== choice.server || serverOrigin(s) !== choice.serverOrigin)) return;
            s.engine = engine;
            applied = true;
          });
          return { status: applied ? 'available' : 'superseded' };
        }
        await beforeAsk?.();
        choice.from = (await getSettings()).engine;
        await writeSlot(choice);
        return null;
      });
      if (immediate) return immediate;
      // Release the lock before showing Chrome's prompt. Other pages must remain free to
      // choose a different engine or finish this choice while the prompt is on screen.
      const response = await request(choice.origins);
      return withLock(async () => {
        if (response.status === 'granted') {
          const outcome = await settle(choice.id);
          return { status: success(outcome) ? 'granted' : 'superseded' };
        }
        const latest = readChoice(await readSlot());
        if (latest?.id !== choice.id) return { status: 'superseded' };
        if (latest.done === null) await writeSlot({ ...latest, done: response.status === 'failed' ? DONE.failed : DONE.denied });
        return response;
      });
    },
    settle: () => withLock(() => settle()),
  };
}
