// Saved local servers ("profiles"). Each holds a server's address, model, voice list and chosen
// voice; its API key is kept by secrets.js under profileSecretId(profile.id). settings.localServer stays the server in use, so reading needs nothing else; the
// profiles sit beside it in settings.localServerProfiles, with settings.activeLocalProfile naming
// the one in use. Only the settings page changes them.
//
// What a saved server costs is the reader's word, said on this computer (the settings page's Cost):
// `cost: 'paid'`, or `cost: 'free'` with `costAt`, the endpoint (serverEndpoint) it was said for.
// Neither is ever in a backup or Chrome sync. "Free" holds only while the server is at that endpoint
// and reading goes there: an address changed anywhere (here, another tab, a restore, sync, an older
// Narro) makes it Unknown again. "Paid" stays whatever the address, as the safe side. A server added
// here, a copy included, starts Unknown.

const text = (value) => (typeof value === 'string' ? value : '');

/** A server's fields, copied by name: nothing else from `source` comes along. */
export function serverFields(source) {
  return {
    baseUrl: text(source?.baseUrl),
    model: text(source?.model),
    voices: text(source?.voices),
    voice: text(source?.voice),
  };
}

function setServerFields(target, source) {
  const fields = serverFields(source);
  target.baseUrl = fields.baseUrl;
  target.model = fields.model;
  target.voices = fields.voices;
  target.voice = fields.voice;
}

const sameServer = (a, b) => {
  const x = serverFields(a);
  const y = serverFields(b);
  return x.baseUrl === y.baseUrl && x.model === y.model && x.voices === y.voices && x.voice === y.voice;
};

/**
 * A server address fit to leave this computer (a backup, Chrome sync): http:// or https:// only, as
 * the browser's URL parser writes it, without a user name, password, query or fragment, which can
 * hold credentials or tokens. undefined for anything else.
 */
export function serverAddress(address) {
  if (typeof address !== 'string' || address.length > 2000) return undefined;
  let url;
  try {
    url = new URL(address.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.href;
}

/**
 * Where a server is, for telling whether two addresses are the same server: its address as
 * serverAddress gives it, without a closing slash, or null for an address that isn't http:// or
 * https://. Different paths on one host are different servers: a reverse proxy can put independent
 * services on one origin.
 */
export function serverEndpoint(address) {
  return serverAddress(address)?.replace(/\/+$/, '') ?? null;
}

/** A name for a server from its address: its host and port, such as "192.168.1.20:8880". */
export function hostName(baseUrl) {
  try {
    return new URL(baseUrl).host || 'Local server';
  } catch {
    return 'Local server';
  }
}

export const SERVER_COSTS = ['unknown', 'free', 'paid'];

/** What one saved server was said to cost, at its own address: 'free', 'paid' or 'unknown'. */
export function declaredCost(profile) {
  if (!profile || typeof profile !== 'object') return 'unknown';
  if (profile.cost === 'paid') return 'paid';
  const at = serverEndpoint(profile.baseUrl);
  return profile.cost === 'free' && at !== null && profile.costAt === at ? 'free' : 'unknown';
}

/**
 * Says what saved server `profile` costs ('unknown', 'free' or 'paid'), changing it: "free" is said
 * for the endpoint it is at now. Returns false, changing nothing, for anything else, or "free" for a
 * server without an http:// or https:// address. Tests and fixtures declare a server's cost with it too.
 */
export function setServerCost(profile, cost) {
  if (!profile || typeof profile !== 'object' || !SERVER_COSTS.includes(cost)) return false;
  const at = serverEndpoint(profile.baseUrl);
  if (cost === 'free' && at === null) return false;
  delete profile.cost;
  delete profile.costAt;
  if (cost === 'paid') profile.cost = 'paid';
  if (cost === 'free') Object.assign(profile, { cost: 'free', costAt: at });
  return true;
}

/**
 * A saved server's cost made coherent with its address, changing it: a "free" said for another
 * endpoint (or anything not understood) goes, so the server is Unknown again; "paid" stays. Returns
 * whether anything changed.
 */
export function settleServerCost(profile) {
  if (!profile || typeof profile !== 'object' || (!Object.hasOwn(profile, 'cost') && !Object.hasOwn(profile, 'costAt'))) return false;
  const before = [profile.cost, profile.costAt];
  setServerCost(profile, declaredCost(profile));
  return before[0] !== profile.cost || before[1] !== profile.costAt;
}

/**
 * What reading with the server in `settings` costs: 'free', 'paid' or 'unknown'. Narro can't tell on
 * its own: a server may run on this computer or be a paid service behind an OpenAI-compatible
 * address. Speech goes to settings.localServer, so "free" counts only when the saved server in use
 * (settings.activeLocalProfile) was said free for that very endpoint and is still there; settings
 * where the two disagree, or with no such saved server, are 'unknown'. "Paid" on either is 'paid'.
 * Never throws, whatever the settings hold.
 */
export function serverCost(settings) {
  const flat = settings?.localServer && typeof settings.localServer === 'object' ? settings.localServer : {};
  const profiles = Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [];
  const profile = profiles.find((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id !== '' && p.id === settings?.activeLocalProfile);
  if (flat.cost === 'paid' || declaredCost(profile) === 'paid') return 'paid';
  const to = serverEndpoint(flat.baseUrl);
  return declaredCost(profile) === 'free' && to !== null && to === profile.costAt ? 'free' : 'unknown';
}

/** What a profile is called in the list: its name, or its server's address while it has none. */
export const profileLabel = (profile) => profile.name?.trim() || hostName(profile.baseUrl);

export const activeProfile = (settings) => settings.localServerProfiles?.find((profile) => profile.id === settings.activeLocalProfile);

const isProfile = (profile) => profile && typeof profile === 'object' && typeof profile.id === 'string' && profile.id !== '';

/**
 * Brings the profiles in line with the server in use, when the settings page opens:
 * - with no profiles yet, the server in use becomes the first, with the id "default";
 * - an active profile that's missing gives way to the first;
 * - if the server in use differs from the active profile (a version of Narro without profiles
 *   changed it), the server in use wins and the profile is updated.
 * Returns whether anything changed, so the settings can be saved.
 */
export function syncProfiles(settings) {
  const saved = Array.isArray(settings.localServerProfiles) ? settings.localServerProfiles : [];
  const profiles = saved.filter(isProfile);
  let changed = profiles.length !== saved.length || !Array.isArray(settings.localServerProfiles);
  if (!profiles.length) {
    profiles.push({ id: 'default', name: hostName(settings.localServer?.baseUrl), ...serverFields(settings.localServer) });
    changed = true;
  }
  settings.localServerProfiles = profiles;
  let active = activeProfile(settings);
  if (!active) {
    active = profiles[0];
    settings.activeLocalProfile = active.id;
    changed = true;
  }
  if (!sameServer(active, settings.localServer)) {
    setServerFields(active, settings.localServer);
    changed = true;
  }
  for (const profile of profiles) if (settleServerCost(profile)) changed = true;
  return changed;
}

/** After the server in use is edited: the active profile follows it, and its cost with its address. */
export function updateActiveProfile(settings) {
  const active = activeProfile(settings);
  if (active && settings.localServer) {
    setServerFields(active, settings.localServer);
    settleServerCost(active);
  }
}

/**
 * Makes profile `id` the server in use, keeping any edits to the one it replaces. Returns false if
 * there's no such profile.
 */
export function switchProfile(settings, id) {
  const profile = settings.localServerProfiles?.find((p) => p.id === id);
  if (!profile) return false;
  updateActiveProfile(settings);
  settings.activeLocalProfile = profile.id;
  setServerFields(settings.localServer, profile);
  return true;
}

/**
 * Adds a profile copied from the server in use (the same server with another model, say, is a
 * change of one field), names it uniquely, and makes it the one in use. Returns it. The caller copies
 * the API key (secrets.copy).
 */
export function addProfile(settings, id = crypto.randomUUID()) {
  updateActiveProfile(settings);
  const names = new Set(settings.localServerProfiles.map(profileLabel));
  // A copy of "Kokoro (2)" is "Kokoro (3)", not "Kokoro (2) (2)".
  const base = profileLabel(activeProfile(settings) || { baseUrl: settings.localServer.baseUrl }).replace(/ \(\d+\)$/, '');
  let name = base;
  for (let n = 2; names.has(name); n++) name = `${base} (${n})`;
  const profile = { id, name, ...serverFields(settings.localServer) };
  settings.localServerProfiles.push(profile);
  settings.activeLocalProfile = profile.id;
  return profile;
}

/**
 * Deletes profile `id`, unless it's the only one. Deleting the one in use switches to the first
 * that's left. Returns whether it was deleted. The caller deletes its API key (secrets.delete).
 */
export function deleteProfile(settings, id) {
  const profiles = settings.localServerProfiles;
  const index = profiles.findIndex((p) => p.id === id);
  if (index < 0 || profiles.length < 2) return false;
  profiles.splice(index, 1);
  if (settings.activeLocalProfile === id) switchProfile(settings, profiles[0].id);
  return true;
}

/** Renames profile `id`. An empty name shows the server's address instead (see profileLabel). */
export function renameProfile(settings, id, name) {
  const profile = settings.localServerProfiles?.find((p) => p.id === id);
  if (profile) profile.name = text(name);
}
