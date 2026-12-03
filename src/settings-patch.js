// Saving only what was edited.
//
// A settings page (or the popup) holds a copy of the settings, taken from storage at some moment: its
// base. What the person has changed since is the difference between that base and the page's copy, a
// patch. Saving applies the patch to the settings as they're stored now, under the settings lock
// (settings.js saveSettingsChanges), so a change made elsewhere meanwhile to another setting is kept:
// another tab, the popup, the player's speed, a restore, Chrome sync. Where two places change the same
// setting, the later save wins, as it always has.
//
// Settings are compared field by field, into objects within objects; a list is one value. The saved
// local servers are the exception, matched by id rather than by their place in the list:
// - a server added here is added there (given this page's fields if it's there already);
// - a server deleted here is deleted there, and one deleted there stays deleted whatever was edited
//   here (the list always keeps at least one);
// - an edit to the server in use (settings.localServer) is an edit to the saved server it was when the
//   page had it, and reaches settings.localServer only while that server is still the one in use;
// - choosing another server here chooses it there, if it still exists.
// So settings.localServer always stays a copy of the saved server in use, and a server's fields never
// land on another server (its API key, kept by its id in secrets.js, follows the id).
// - what a server costs (local-profiles.js: `cost`, and `costAt` for "free") goes with it like its
//   other fields, and once a patch is applied every saved server's cost is made coherent with its
//   address: "free" said in one tab for an address another tab has changed since is Unknown.
//
// API keys are never part of a patch: a field named apiKey is neither compared nor written.
//
// Plain data in, plain data out: no storage here, so any settings page can use it.

import { settleServerCost } from './local-profiles.js';

const SERVER_FIELDS = ['baseUrl', 'model', 'voices', 'voice'];
const PROFILE_FIELDS = ['name', ...SERVER_FIELDS];
// Kept only when set: a server never said to cost anything has neither.
const COST_FIELDS = ['cost', 'costAt'];
const SERVERS = new Set(['localServer', 'localServerProfiles', 'activeLocalProfile']);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype', 'apiKey']);

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' ? value : '');

// JSON with object keys in a fixed order: chrome.storage hands objects back with their keys sorted.
const canonical = (value) => JSON.stringify(value, (_key, v) => (isObject(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
const same = (a, b) => canonical(a) === canonical(b);

// A copy without API keys or keys that would reach the built-in prototypes.
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !UNSAFE.has(key)).map(([key, v]) => [key, clean(v)]));
}

const profilesOf = (settings) => (Array.isArray(settings?.localServerProfiles)
  ? settings.localServerProfiles.filter((p) => isObject(p) && typeof p.id === 'string' && p.id !== '') : []);

function diffValues(base, current, path, patch) {
  if (isObject(base) && isObject(current)) {
    for (const key of new Set([...Object.keys(base), ...Object.keys(current)])) {
      if (UNSAFE.has(key)) continue;
      if (!Object.hasOwn(current, key)) patch.push({ op: 'unset', path: [...path, key] });
      else if (!Object.hasOwn(base, key)) patch.push({ op: 'set', path: [...path, key], value: clean(current[key]) });
      else diffValues(base[key], current[key], [...path, key], patch);
    }
  } else if (!same(base, current)) {
    patch.push({ op: 'set', path, value: clean(current) });
  }
}

/**
 * The changes from `base` to `current` (both whole settings objects, as a page holds them), as a
 * list of operations for applySettingsPatch. Empty when nothing was changed.
 */
export function settingsPatch(base, current) {
  const patch = [];
  const before = isObject(base) ? base : {};
  const after = isObject(current) ? current : {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (UNSAFE.has(key) || SERVERS.has(key)) continue;
    if (!Object.hasOwn(after, key)) patch.push({ op: 'unset', path: [key] });
    else if (!Object.hasOwn(before, key)) patch.push({ op: 'set', path: [key], value: clean(after[key]) });
    else diffValues(before[key], after[key], [key], patch);
  }

  const baseServers = new Map(profilesOf(before).map((p) => [p.id, p]));
  const servers = profilesOf(after);
  if (!baseServers.size && !servers.length) {
    // Settings from before saved servers: the server in use is an ordinary group of settings.
    diffValues(isObject(before.localServer) ? before.localServer : {}, isObject(after.localServer) ? after.localServer : {}, ['localServer'], patch);
    return patch;
  }
  const ids = new Set(servers.map((p) => p.id));
  const adds = [];
  const edits = [];
  for (const server of servers) {
    const was = baseServers.get(server.id);
    if (!was) {
      const cost = Object.fromEntries(COST_FIELDS.filter((f) => text(server[f])).map((f) => [f, text(server[f])]));
      adds.push({ op: 'add-server', server: { id: server.id, ...Object.fromEntries(PROFILE_FIELDS.map((f) => [f, text(server[f])])), ...cost } });
      continue;
    }
    for (const field of [...PROFILE_FIELDS, ...COST_FIELDS]) {
      if (text(server[field]) !== text(was[field])) edits.push({ op: 'edit-server', id: server.id, field, value: text(server[field]) });
    }
  }
  // An edit to the server in use is an edit to the saved server it was. (A page keeps the two the
  // same, but a page that edited only settings.localServer is understood too.)
  const active = before.activeLocalProfile;
  if (after.activeLocalProfile === active && baseServers.has(active) && ids.has(active)) {
    for (const field of SERVER_FIELDS) {
      const value = text(after.localServer?.[field]);
      if (value === text(before.localServer?.[field])) continue;
      if (edits.some((e) => e.id === active && e.field === field)) continue;
      edits.push({ op: 'edit-server', id: active, field, value });
    }
  }
  const deletes = [...baseServers.keys()].filter((id) => !ids.has(id)).map((id) => ({ op: 'delete-server', id }));
  patch.push(...adds, ...edits, ...deletes);
  if (after.activeLocalProfile !== active && ids.has(after.activeLocalProfile)) patch.push({ op: 'use-server', id: after.activeLocalProfile });
  return patch;
}

function setAt(settings, path, value) {
  if (!path.length || path.some((key) => typeof key !== 'string' || UNSAFE.has(key))) return;
  let target = settings;
  for (const key of path.slice(0, -1)) {
    if (!isObject(target[key])) target[key] = {};
    target = target[key];
  }
  target[path.at(-1)] = clean(value);
}

function unsetAt(settings, path) {
  if (!path.length || path.some((key) => typeof key !== 'string' || UNSAFE.has(key))) return;
  let target = settings;
  for (const key of path.slice(0, -1)) {
    if (!isObject(target[key])) return;
    target = target[key];
  }
  delete target[path.at(-1)];
}

/**
 * Applies `patch` (from settingsPatch) to `settings` in place: the settings as stored now, which may
 * have changed since the patch's base. Operations on settings changed elsewhere since are applied as
 * described at the top of this file; operations on servers deleted elsewhere are dropped.
 * Returns `settings`.
 */
export function applySettingsPatch(settings, patch) {
  const servers = () => {
    if (!Array.isArray(settings.localServerProfiles)) settings.localServerProfiles = [];
    return settings.localServerProfiles;
  };
  const find = (id) => profilesOf(settings).find((p) => p.id === id);
  const inUse = (server) => {
    if (!isObject(settings.localServer)) settings.localServer = {};
    for (const field of SERVER_FIELDS) settings.localServer[field] = text(server[field]);
  };
  const setCost = (saved, field, value) => {
    if (text(value)) saved[field] = text(value);
    else delete saved[field];
  };
  for (const op of Array.isArray(patch) ? patch : []) {
    switch (op?.op) {
      case 'set':
        setAt(settings, op.path, op.value);
        // Settings from before saved servers, applied to settings with them: the saved server in use follows.
        if (op.path.length === 2 && op.path[0] === 'localServer' && SERVER_FIELDS.includes(op.path[1])) {
          const active = find(settings.activeLocalProfile);
          if (active) active[op.path[1]] = text(op.value);
        }
        break;
      case 'unset':
        unsetAt(settings, op.path);
        break;
      case 'add-server': {
        const server = op.server;
        if (!isObject(server) || typeof server.id !== 'string' || !server.id) break;
        let saved = find(server.id);
        if (!saved) {
          saved = { id: server.id };
          servers().push(saved);
        }
        for (const field of PROFILE_FIELDS) saved[field] = text(server[field]);
        for (const field of COST_FIELDS) setCost(saved, field, server[field]);
        if (saved.id === settings.activeLocalProfile) inUse(saved);
        break;
      }
      case 'edit-server': {
        const saved = find(op.id);
        if (!saved) break; // deleted elsewhere: stays deleted
        if (COST_FIELDS.includes(op.field)) setCost(saved, op.field, op.value);
        else if (!PROFILE_FIELDS.includes(op.field)) break;
        else saved[op.field] = text(op.value);
        if (op.id === settings.activeLocalProfile && SERVER_FIELDS.includes(op.field)) inUse(saved);
        break;
      }
      case 'delete-server': {
        const list = servers();
        const index = list.findIndex((p) => p?.id === op.id);
        if (index < 0 || profilesOf(settings).length < 2) break;
        list.splice(index, 1);
        if (settings.activeLocalProfile === op.id) {
          const first = profilesOf(settings)[0];
          settings.activeLocalProfile = first.id;
          inUse(first);
        }
        break;
      }
      case 'use-server': {
        const saved = find(op.id);
        if (!saved) break; // deleted elsewhere: the server in use there stays
        settings.activeLocalProfile = saved.id;
        inUse(saved);
        break;
      }
    }
  }
  // A cost said for an address that has changed since, here or elsewhere, no longer holds.
  for (const saved of profilesOf(settings)) settleServerCost(saved);
  return settings;
}

/**
 * A page's copy of the settings moved onto `incoming` (the settings just stored, by this page or
 * another): what the page has changed since `base` stays changed, everything else is as stored.
 * The page then takes `incoming` as its new base.
 */
export function rebaseSettings(base, current, incoming) {
  return applySettingsPatch(structuredClone(incoming), settingsPatch(base, current));
}
