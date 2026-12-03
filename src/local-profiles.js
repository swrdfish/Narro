// Saved local servers ("profiles"). Each holds a server's address, model, voice list and chosen
// voice; its API key is kept by secrets.js under profileSecretId(profile.id). settings.localServer stays the server in use, so reading needs nothing else; the
// profiles sit beside it in settings.localServerProfiles, with settings.activeLocalProfile naming
// the one in use. Only the settings page changes them.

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

/**
 * What reading with the server in use costs, as the reader marked it on the saved server (or on
 * settings.localServer): 'free' or 'paid', else 'unknown'. Narro can't tell on its own: a server may
 * run on this computer or be a paid service behind an OpenAI-compatible address.
 */
export function serverCost(settings) {
  const marked = activeProfile(settings || {})?.cost ?? settings?.localServer?.cost;
  return marked === 'free' || marked === 'paid' ? marked : 'unknown';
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
  return changed;
}

/** After the server in use is edited: the active profile follows it. */
export function updateActiveProfile(settings) {
  const active = activeProfile(settings);
  if (active && settings.localServer) setServerFields(active, settings.localServer);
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
