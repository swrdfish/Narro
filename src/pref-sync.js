// Chrome sync for preferences: off unless turned on, and then only the preferences preferences.js
// marks for sync (voices, models, speed, reading options). Saved local servers only if also chosen,
// on each computer, and then without keys and with addresses as serverAddress gives them. Never API
// keys, usage, reading positions, the voice in use, hardware choices or the spending limit.
//
// While off, chrome.storage.sync is never read or written. When on, the synced copy is one item,
// SYNC_ITEM, in chrome.storage.sync:
//   { v: 1, rev: 12, at: 1796300000000, prefs: { 'path': value, … },
//     servers?: { profiles: [{ id, name, baseUrl, model, voice, voices }] } }
// and this computer keeps, in chrome.storage.local under SYNC_STATE_KEY, whether sync is on (and for
// servers), and the preferences and servers as last agreed (`base`, `baseServers`). Each reconcile
// compares this computer's preferences and the synced ones with that base, setting by setting (the
// server list counts as one setting):
//   - changed here only: sent; changed elsewhere only: taken; changed in both: the synced one wins,
//     so every computer settles on the same value.
// A synced value is checked like a backup's before it's used. Settings a newer Narro adds to the
// synced copy, and values this version can't read, are kept when writing it; a copy written in a
// newer format is left alone.
//
// Every reconcile runs under SYNC_LOCK, so the service worker and settings pages take turns. What
// it takes goes into the settings with one updateSettingsAndKeys (settings.js), compare-and-set: a
// setting is taken only if it still holds the value the merge was worked out from, so an edit made
// on a settings page meanwhile is kept, and sent by the next reconcile. Taking servers forgets, in
// the same hold, the key of every saved server they move to another endpoint, add or remove
// (bindServerKeys); while the keys are locked the vault notes them as gone, and while they can't be
// read at all, servers wait (`held: 'unreadable'`) and preferences are still taken.
//
// A reconcile that fails (Chrome sync unavailable or refusing the write, or the settings here not
// taking the synced values) leaves what was agreed where it was, so nothing is lost, and counts the
// failures in a row (`failures`); the service worker tries again after retryAfter(state) minutes,
// longer each time, rather than waiting for the next change.

import {
  readPreferences, checkPreferences, applyPreferences, preferencePaths, readServers, checkServers, applyServers,
} from './preferences.js';
import { getSettings, updateSettingsAndKeys, originsFor } from './settings.js';
import { syncProfiles } from './local-profiles.js';
import { SecretsUnreadableError } from './secrets.js';
import { withLock, defaultLocks } from './locks.js';

export const SYNC_ITEM = 'narroPrefs'; // chrome.storage.sync
export const SYNC_STATE_KEY = 'prefSync'; // chrome.storage.local
export const SYNC_LOCK = 'narro-sync';
/** The chrome.alarms name the service worker tries a failed reconcile again with. */
export const SYNC_RETRY_ALARM = 'narro-sync-retry';
// Minutes before trying again after 1, 2, 3… failures in a row.
const RETRY_MINUTES = [1, 2, 5, 15, 30, 60];
export const SYNC_VERSION = 1;
/** chrome.storage.sync.QUOTA_BYTES_PER_ITEM, for when the area doesn't say. */
const DEFAULT_ITEM_QUOTA = 8192;

export class SyncError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
    Object.assign(this, extra);
  }
}

// Compares values as JSON with object keys in a fixed order, so the order settings were written in
// never makes two equal sets of preferences look different (and cause a write).
const canonical = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));
const same = (a, b) => canonical(a) === canonical(b);
const quotaOf = (sync) => sync.QUOTA_BYTES_PER_ITEM || DEFAULT_ITEM_QUOTA;
/** A server list, or undefined for none: an empty list never travels, so it can't empty another computer's. */
const serverList = (profiles) => (Array.isArray(profiles) && profiles.length ? profiles : undefined);

// --- State on this computer -------------------------------------------------------------------------

function cleanState(raw) {
  const state = {
    enabled: false, servers: false, base: null, baseServers: null, syncedAt: 0, error: null, failures: 0, left: [], held: null, needsAccess: null,
  };
  if (!raw || typeof raw !== 'object') return state;
  state.enabled = raw.enabled === true;
  state.servers = state.enabled && raw.servers === true;
  if (raw.base && typeof raw.base === 'object') state.base = checkPreferences(raw.base, 'sync').values;
  if (Array.isArray(raw.baseServers)) state.baseServers = serverList(checkServers({ profiles: raw.baseServers }).profiles) ?? null;
  if (Number.isFinite(raw.syncedAt)) state.syncedAt = raw.syncedAt;
  if (typeof raw.error === 'string') state.error = raw.error;
  if (state.error && Number.isInteger(raw.failures) && raw.failures > 0) state.failures = raw.failures;
  if (raw.held === 'unreadable') state.held = 'unreadable';
  if (Array.isArray(raw.left)) state.left = raw.left.filter((path) => typeof path === 'string' && (path === 'servers' || preferencePaths('sync').includes(path)));
  if (Array.isArray(raw.needsAccess?.origins)) {
    state.needsAccess = { engine: 'localServer', origins: raw.needsAccess.origins.filter((origin) => typeof origin === 'string') };
  }
  return state;
}

async function readState(local) {
  return cleanState((await local.get(SYNC_STATE_KEY))[SYNC_STATE_KEY]);
}

// The failures in a row once a reconcile ends with `error` (none: back to 0).
const failuresAfter = (previous, error) => (error ? Math.min((previous.error ? previous.failures : 0) + 1, 1000) : 0);

/**
 * Minutes until a failed reconcile is tried again, by the sync state as stored (SYNC_STATE_KEY), or
 * null when there's nothing to try again: sync off, in step, or a copy from a newer Narro (which
 * waits for an update here).
 */
export function retryAfter(rawState) {
  const state = cleanState(rawState);
  if (!state.enabled || !state.error || state.error === 'newer-version') return null;
  return RETRY_MINUTES[Math.min(Math.max(state.failures, 1), RETRY_MINUTES.length) - 1];
}

async function saveState(local, state, previous) {
  if (previous && same(state, previous)) return;
  await local.set({ [SYNC_STATE_KEY]: state });
}

/**
 * Whether sync is on (and for saved servers), when it last agreed, and any problem: `error` is
 * 'newer-version' (another computer's Narro is newer), 'quota' (Chrome refused the write: too
 * many, or too large), 'unavailable', or 'settings' (the synced values couldn't be saved here). `left` lists what was left out of the synced copy because
 * it would be too large ('servers', or preference paths). `held: 'unreadable'` says saved servers
 * wait because the API keys can't be read. `needsAccess: { engine, origins }` says the server in
 * use moved to a host Chrome hasn't given access to.
 */
export async function syncStatus(local) {
  const { enabled, servers, syncedAt, error, left, held, needsAccess } = await readState(local);
  return { enabled, servers, syncedAt, error, left, held, needsAccess };
}

// --- The synced copy ---------------------------------------------------------------------------------

/** The synced item, sorted into: absent, newer (don't touch), or ours with checked prefs and servers. */
function readRemote(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.v) || raw.v < 1) return { kind: 'absent', raw: null, prefs: {}, servers: undefined };
  if (raw.v > SYNC_VERSION) return { kind: 'newer', raw };
  return {
    kind: 'ours',
    raw,
    prefs: checkPreferences(raw.prefs, 'sync').values,
    servers: raw.servers === undefined ? undefined : serverList(checkServers(raw.servers).profiles),
  };
}

/** A settings object's synced preferences, and saved servers if `servers`. */
function readHere(settings, servers) {
  return { prefs: readPreferences(settings, 'sync'), servers: servers ? serversOf(settings) : undefined };
}

// The saved servers as the settings page would list them: the server in use is one of them.
function serversOf(settings) {
  const hasProfiles = Array.isArray(settings.localServerProfiles) && settings.localServerProfiles.length > 0;
  const hasServer = typeof settings.localServer?.baseUrl === 'string' && settings.localServer.baseUrl !== '';
  if (!hasProfiles && !hasServer) return undefined;
  const copy = structuredClone(settings);
  syncProfiles(copy);
  return serverList(readServers(copy).profiles);
}

/**
 * The item to write: the merged preferences (and servers) over whatever the synced copy holds that
 * this version doesn't know or can't read, the revision moved on. If it's too large for one sync
 * item, the servers are left out first, then the longest free-text preferences; `left` names them.
 */
function itemToWrite(remote, merged, servers, keep, now, quota) {
  const known = new Set(preferencePaths('sync'));
  const unknown = {};
  const rawPrefs = remote.raw?.prefs && typeof remote.raw.prefs === 'object' ? remote.raw.prefs : {};
  for (const [path, value] of Object.entries(rawPrefs)) if (!known.has(path)) unknown[path] = value;
  const prefs = { ...unknown, ...merged, ...keep };
  const item = { ...(remote.raw ?? {}), v: SYNC_VERSION, rev: (Number.isInteger(remote.raw?.rev) ? remote.raw.rev : 0) + 1, at: now, prefs };
  if (servers !== undefined) item.servers = { profiles: servers };
  const size = () => SYNC_ITEM.length + JSON.stringify(item).length;
  const left = [];
  if (size() > quota && item.servers !== undefined) {
    delete item.servers;
    left.push('servers');
  }
  const byLength = Object.keys(merged).filter((path) => typeof merged[path] === 'string' && !(path in keep))
    .sort((a, b) => merged[b].length - merged[a].length);
  for (const path of byLength) {
    if (size() <= quota) break;
    delete prefs[path];
    left.push(path);
  }
  return size() <= quota ? { item, left } : { item: null, left };
}

async function writeRemote(sync, item) {
  try {
    await sync.set({ [SYNC_ITEM]: item });
    return null;
  } catch (error) {
    // Quota or rate limit: not retried here; the service worker tries again later (retryAfter).
    return /quota|MAX_WRITE/i.test(error?.message ?? '') ? 'quota' : 'unavailable';
  }
}

/**
 * Takes synced preferences, and a synced server list (replacing this computer's), into the settings,
 * each only if it still holds what `here` read: { applied: paths, servers: taken?, movedTo: origins
 * the server in use moved to, if it's the voice in use, else null, held: 'unreadable' | null }.
 * Keys never come from sync; a server moved, added or removed loses its key in the same hold.
 */
async function takeIntoSettings(values, servers, here) {
  const result = { applied: [], servers: false, movedTo: null, held: null };
  if (!Object.keys(values).length && !servers) return result;
  const take = (withServers) => updateSettingsAndKeys((settings) => {
    result.applied = [];
    result.servers = false;
    result.movedTo = null;
    const now = readPreferences(settings, 'sync');
    for (const [path, value] of Object.entries(values)) {
      if (!same(now[path], here.prefs[path])) continue; // changed here meanwhile: sent next time
      applyPreferences(settings, { [path]: value });
      result.applied.push(path);
    }
    if (withServers && same(serversOf(settings), here.servers)) {
      const before = settings.localServer?.baseUrl;
      syncProfiles(settings);
      applyServers(settings, { profiles: servers, active: settings.activeLocalProfile }, { replace: true });
      result.servers = true;
      if (settings.engine === 'localServer' && settings.localServer.baseUrl !== before) result.movedTo = originsFor(settings, 'localServer');
    }
  }, { bindServerKeys: true });
  try {
    await take(!!servers);
  } catch (error) {
    if (!(error instanceof SecretsUnreadableError) || !servers) throw error;
    // The keys can't be read, so a moved server's key can't be forgotten: servers wait.
    await take(false);
    result.held = 'unreadable';
  }
  return result;
}

const mergeValue = (mine, theirs, agreed) => {
  if (theirs === undefined || same(mine, theirs)) return mine;
  if (same(mine, agreed)) return theirs; // changed elsewhere only
  if (same(theirs, agreed)) return mine; // changed here only
  return theirs; // changed in both: the synced one wins everywhere
};

/**
 * The three-way merge: for each preference, this computer's value, the synced one, and the last
 * agreed. A value missing from the synced copy (an older Narro's copy) leaves this computer's.
 */
export function mergePreferences(here, synced, base) {
  const merged = {};
  for (const path of preferencePaths('sync')) {
    const value = mergeValue(here[path], synced[path], base?.[path]);
    if (value !== undefined) merged[path] = value;
  }
  return merged;
}

/** Synced values this version can't read, for settings not changed here: kept as they are when writing. */
function unreadable(remote, here, base) {
  const keep = {};
  const rawPrefs = remote.kind === 'ours' && remote.raw.prefs && typeof remote.raw.prefs === 'object' ? remote.raw.prefs : {};
  for (const path of preferencePaths('sync')) {
    if (Object.hasOwn(rawPrefs, path) && !Object.hasOwn(remote.prefs, path) && same(here[path], base?.[path])) keep[path] = rawPrefs[path];
  }
  return keep;
}

const asked = async (hasAccess, origins) => !!(hasAccess && (await hasAccess(origins).catch(() => false)));

// --- Turning sync on and off -----------------------------------------------------------------------

/**
 * Turns sync on, or changes whether saved servers sync too (`servers`, off by default, this
 * computer only). If preferences (or servers) are already synced from another computer and differ
 * from this computer's, `prefer` must say which to keep: 'this-computer' (send these) or 'synced'
 * (take those); without it this throws SyncError code 'choose', with `synced: { count, servers, at }`
 * to show. Throws SyncError 'newer-version' if the synced copy is from a newer Narro.
 */
export function enableSync({ local, sync, prefer, servers = false, hasAccess = null, now = Date.now(), locks = defaultLocks() }) {
  return withLock(SYNC_LOCK, async () => {
    const previous = await readState(local);
    const remote = readRemote((await sync.get(SYNC_ITEM))[SYNC_ITEM]);
    if (remote.kind === 'newer') throw new SyncError('newer-version', 'Preferences were synced by a newer version of Narro. Update Narro on this computer first.');
    const here = readHere(await getSettings(), servers);
    const theirServers = servers ? remote.servers : undefined;
    const differs = remote.kind === 'ours' && (Object.entries(remote.prefs).some(([path, value]) => !same(here.prefs[path], value))
      || (theirServers !== undefined && here.servers !== undefined && !same(here.servers, theirServers)));
    if (differs && prefer !== 'this-computer' && prefer !== 'synced') {
      throw new SyncError('choose', 'Preferences are already synced from another computer. Choose which to keep.', {
        synced: {
          count: Object.keys(remote.prefs).length,
          servers: theirServers?.length ?? 0,
          at: Number.isFinite(remote.raw.at) ? remote.raw.at : 0,
        },
      });
    }
    const keepThis = remote.kind !== 'ours' || (differs && prefer === 'this-computer');
    // Taking: the synced values for everything they hold, this computer's for anything else.
    const prefs = keepThis ? here.prefs : mergePreferences(here.prefs, remote.prefs, here.prefs);
    const list = keepThis ? here.servers : mergeValue(here.servers, theirServers, here.servers);
    let needsAccess = null;
    let held = null;
    if (!keepThis) {
      const take = Object.fromEntries(Object.entries(prefs).filter(([path, value]) => !same(here.prefs[path], value)));
      const takeServers = list !== undefined && !same(here.servers, list) ? list : null;
      // A setting changed here while this ran keeps that value, and counts as changed here: the next
      // reconcile sends it.
      const taken = await takeIntoSettings(take, takeServers, here);
      held = taken.held;
      if (taken.movedTo && !(await asked(hasAccess, taken.movedTo))) needsAccess = { engine: 'localServer', origins: taken.movedTo };
    }
    const keep = keepThis ? {} : unreadable(remote, here.prefs, here.prefs);
    let left = [];
    let error = null;
    const unchanged = remote.kind === 'ours' && same(remote.prefs, prefs) && (list === undefined || same(theirServers, list));
    if (!unchanged) {
      const write = itemToWrite(remote, prefs, list, keep, now, quotaOf(sync));
      left = write.left;
      error = write.item ? await writeRemote(sync, write.item) : 'quota';
    }
    // After a failed write, the synced copy (if any) is what was last agreed, so this computer's
    // preferences are sent by the next reconcile rather than overwritten by it.
    const agreed = error && remote.kind === 'ours' ? { prefs: remote.prefs, servers: theirServers } : { prefs, servers: list };
    const state = {
      enabled: true, servers, base: agreed.prefs, baseServers: servers && !held ? agreed.servers ?? null : null,
      syncedAt: error ? previous.syncedAt : now, error, failures: failuresAfter(previous.enabled ? previous : { error: null }, error), left, held, needsAccess,
    };
    await saveState(local, state, null);
    return { enabled: true, servers, error, left, held, needsAccess };
  }, locks);
}

/**
 * Turns sync off on this computer. With `forget`, the synced copy is removed from Chrome sync too
 * (other computers that still sync will send theirs again).
 */
export function disableSync({ local, sync, forget = false, locks = defaultLocks() }) {
  return withLock(SYNC_LOCK, async () => {
    if (forget) await sync.remove(SYNC_ITEM);
    await local.set({ [SYNC_STATE_KEY]: cleanState(null) });
    return { enabled: false };
  }, locks);
}

// --- Keeping in step -----------------------------------------------------------------------------

/**
 * Brings this computer's preferences (and servers, if chosen) and the synced copy into step, if
 * sync is on; with sync off it returns at once without touching chrome.storage.sync. Writes only
 * what differs, so two computers settle after one write each, and a reconcile with nothing new
 * writes nothing.
 *
 * @param {object} options
 * @param {(origins: string[]) => Promise<boolean>} [options.hasAccess]  chrome.permissions.contains.
 * @returns {Promise<{ off: true } | { taken: string[], sent: boolean, error: string | null }>}
 */
export function reconcile({ local, sync, hasAccess = null, now = Date.now(), locks = defaultLocks() }) {
  return withLock(SYNC_LOCK, async () => {
    const previous = await readState(local);
    if (!previous.enabled) return { off: true };
    const state = { ...previous };
    let remote;
    try {
      remote = readRemote((await sync.get(SYNC_ITEM))[SYNC_ITEM]);
    } catch {
      state.error = 'unavailable';
      state.failures = failuresAfter(previous, state.error);
      await saveState(local, state, previous);
      return { taken: [], sent: false, error: state.error };
    }
    if (remote.kind === 'newer') {
      state.error = 'newer-version';
      state.failures = 0;
      await saveState(local, state, previous);
      return { taken: [], sent: false, error: state.error };
    }
    if (state.needsAccess && (await asked(hasAccess, state.needsAccess.origins))) state.needsAccess = null;

    const here = readHere(await getSettings(), state.servers);
    const base = previous.base ?? here.prefs;
    const merged = mergePreferences(here.prefs, remote.prefs, base);
    const take = Object.fromEntries(Object.entries(merged).filter(([path, value]) => !same(here.prefs[path], value)));
    const list = state.servers ? mergeValue(here.servers, remote.servers, previous.baseServers ?? undefined) : undefined;
    const takeServers = list !== undefined && !same(here.servers, list) ? list : null;
    // Everything taken is the synced value, so what's written leaves it as it is. A setting changed
    // here while this ran keeps that value, and the synced one counts as agreed for it (below), so the
    // next reconcile sends the new value rather than taking the old one again.
    let taken;
    try {
      taken = await takeIntoSettings(take, takeServers, here);
    } catch (problem) {
      // Nothing was taken (one write, or none) and nothing is sent: what was agreed stays, so the
      // next try works the same merge out again.
      console.error('Narro: synced preferences could not be saved here.', problem);
      state.error = 'settings';
      state.failures = failuresAfter(previous, state.error);
      await saveState(local, state, previous);
      return { taken: [], sent: false, error: state.error };
    }
    state.held = taken.held;
    if (taken.movedTo && !(await asked(hasAccess, taken.movedTo))) state.needsAccess = { engine: 'localServer', origins: taken.movedTo };

    let sent = false;
    state.error = null;
    const keep = unreadable(remote, here.prefs, base);
    const inStep = remote.kind === 'ours' && same(remote.prefs, merged) && (list === undefined || same(remote.servers, list));
    if (!inStep) {
      const write = itemToWrite(remote, merged, list, keep, now, quotaOf(sync));
      // A copy that already holds this (less what doesn't fit) needs no write.
      const unchanged = remote.kind === 'ours' && write.item && same(remote.raw.prefs, write.item.prefs)
        && same(remote.raw.servers, write.item.servers);
      state.left = write.left;
      if (!write.item) state.error = 'quota';
      else if (!unchanged) {
        state.error = await writeRemote(sync, write.item);
        sent = !state.error;
      }
    } else {
      state.left = [];
    }
    // What was agreed moves on only as far as the synced copy did: after a failed write, a change
    // made here must still look made here, or the next reconcile would take the older synced value.
    // Servers that wait for the keys keep the last agreed list, so they're taken once they can be.
    const written = !state.error;
    state.base = written ? merged : { ...base, ...take };
    if (state.servers && !state.held && (written || takeServers)) state.baseServers = list ?? null;
    if (!state.error) state.syncedAt = now;
    state.failures = failuresAfter(previous, state.error);
    const takenNames = [...taken.applied, ...(taken.servers ? ['servers'] : [])];
    if (!takenNames.length && !sent && same({ ...state, syncedAt: 0 }, { ...previous, syncedAt: 0 })) return { taken: takenNames, sent: false, error: state.error };
    await saveState(local, state, previous);
    return { taken: takenNames, sent, error: state.error };
  }, locks);
}

/**
 * A reconcile that runs at most once at a time, `delay` ms after the last call, and once more if
 * called again while it ran. For the service worker's storage listener and its start.
 */
export function reconciler(run, { delay = 1000 } = {}) {
  let timer = null;
  let running = false;
  let again = false;
  const start = async () => {
    timer = null;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await run();
    } catch {}
    running = false;
    if (again) {
      again = false;
      schedule();
    }
  };
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(start, delay);
  }
  return schedule;
}
