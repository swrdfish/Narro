// Backups: a file of Narro's preferences, and optionally its saved local servers, to keep or to move
// to another computer. Never in a backup: API keys, reading positions (the pages read) and usage.
//
// A backup is built from the allowlist in preferences.js, not by copying the settings and removing
// what mustn't go, so a setting added later stays out until it's added there. Restoring checks every
// value again, applies only what passes, and changes nothing else. Nothing changes until
// restoreBackup is called with what parseBackup read, so a page can show what a file holds first.
//
// A restore is one updateSettingsAndKeys (settings.js): it changes only the paths it restores, on the
// settings as stored at that moment, so an edit made meanwhile on a settings page stays, and a page's
// later save (only what it edited: settings-patch.js) can't undo the restore. A restored server
// whose endpoint isn't the one saved here, or that is new here, has no key: its key is forgotten in
// the same hold (bindServerKeys), also while the keys are locked (secrets.js keeps a note, and the
// next unlock removes it).
//
// Backup voices (settings.fallbacks) on a saved server name it by id, so they go only with the saved
// servers: left out of a backup without them, and restored only with the server they name from the
// same file, never onto another server that happens to have that id here.
//
// A restore never agrees to spend for the person (preferences.js looserPreferences): turning on
// previews of paid voices by themselves, backups that cost money reading without a question, or a
// looser spending limit waits for their yes on this computer (`allowLooser`); without it those stay
// as they are here, and the rest is restored.
//
//   {
//     "format": "narro-backup", "version": 1, "createdAt": "2026-12-03T12:00:00.000Z", "narro": "1.9.0",
//     "preferences": { "rate": 1.2, "openai.voice": "marin", … },
//     "servers": { "profiles": [{ "id", "name", "baseUrl", "model", "voice", "voices" }], "active": "id" }
//   }

import {
  readPreferences, checkPreferences, applyPreferences, readServers, checkServers, applyServers, looserPreferences,
} from './preferences.js';
import { getSettings, updateSettingsAndKeys, originsFor } from './settings.js';
import { syncProfiles } from './local-profiles.js';
import { SecretsUnreadableError } from './secrets.js';

export const BACKUP_FORMAT = 'narro-backup';
export const BACKUP_VERSION = 1;
/** A backup is a few kilobytes; anything far larger isn't one. */
export const MAX_BACKUP_BYTES = 512 * 1024;

export class BackupError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BackupError';
    this.code = code;
  }
}

/**
 * A backup of `settings` (as getSettings gives them). `servers` (off by default) adds the saved local
 * servers, without keys, and with any user name, password, query or fragment removed from their
 * addresses.
 *
 * @returns {{ backup: object, notes: string[] }}  `notes` says what was left out on the way.
 */
export function createBackup(settings, { servers = false, now = Date.now(), version = '' } = {}) {
  const backup = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date(now).toISOString(),
    narro: typeof version === 'string' ? version : '',
    preferences: readPreferences(settings ?? {}, 'backup'),
  };
  const notes = [];
  const onServers = (backup.preferences.fallbacks || []).filter((target) => target.engine === 'localServer');
  if (!servers && onServers.length) {
    backup.preferences.fallbacks = backup.preferences.fallbacks.filter((target) => target.engine !== 'localServer');
    notes.push(`${onServers.length === 1 ? 'A backup voice on a saved server was' : `${onServers.length} backup voices on saved servers were`} left out, as saved servers aren't included.`);
  }
  if (servers) {
    const copy = structuredClone(settings ?? {});
    if (copy.localServer || Array.isArray(copy.localServerProfiles)) syncProfiles(copy); // the server in use is saved too
    const saved = readServers(copy);
    if (saved.profiles.length) backup.servers = { profiles: saved.profiles, active: saved.active };
    if (saved.changed) notes.push('A saved server address had a user name, password, query or fragment, which were left out.');
  }
  return { backup, notes };
}

/** The backup as the text of a file. */
export const backupText = (backup) => `${JSON.stringify(backup, null, 2)}\n`;

/** A file name for a backup made at `now`, such as narro-backup-2026-12-03.json (local date). */
export function backupFileName(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `narro-backup-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

/**
 * Reads a backup file's text and checks everything in it, changing nothing. Throws a BackupError
 * with code 'too-large', 'not-json', 'not-narro' or 'newer-version'. Values that don't pass their
 * check are left out and counted in `skipped`; keys and anything else unknown are ignored.
 *
 * @returns {{ createdAt: string, narro: string, preferences: object, servers: { profiles, active } | null,
 *   skipped: number, counts: { preferences: number, servers: number } }}
 */
export function parseBackup(textOrBytes) {
  const text = typeof textOrBytes === 'string' ? textOrBytes : new TextDecoder().decode(textOrBytes);
  if (text.length > MAX_BACKUP_BYTES) throw new BackupError('too-large', 'This file is too large to be a Narro backup.');
  let raw;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new BackupError('not-json', "This file isn't a Narro backup: it can't be read.");
  }
  if (!raw || typeof raw !== 'object' || raw.format !== BACKUP_FORMAT) throw new BackupError('not-narro', "This file isn't a Narro backup.");
  if (!Number.isInteger(raw.version) || raw.version < 1) throw new BackupError('not-narro', "This file isn't a Narro backup.");
  if (raw.version > BACKUP_VERSION) throw new BackupError('newer-version', 'This backup was made by a newer version of Narro. Update Narro, then restore it.');

  const preferences = checkPreferences(raw.preferences, 'backup');
  const servers = raw.servers === undefined ? null : checkServers(raw.servers);
  const createdAt = typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? new Date(raw.createdAt).toISOString() : '';
  const narro = typeof raw.narro === 'string' && /^[0-9][0-9.]{0,20}$/.test(raw.narro) ? raw.narro : '';
  return {
    createdAt,
    narro,
    preferences: preferences.values,
    servers: servers && servers.profiles.length ? { profiles: servers.profiles, active: servers.active } : null,
    skipped: preferences.skipped + (servers?.skipped ?? 0),
    counts: { preferences: Object.keys(preferences.values).length, servers: servers?.profiles.length ?? 0 },
  };
}

// What a restore of `preview` takes: the saved servers when chosen, and the preferences with the
// engine apart (chosen as an engine card chooses it) and backup voices on a saved server kept only
// with that server from this file (`left`: how many weren't).
function restorable(preview, { preferences = true, servers = true } = {}) {
  const serverPart = servers && preview.servers ? preview.servers : null;
  const { engine, ...rest } = preferences ? preview.preferences : {};
  let left = 0;
  if (Array.isArray(rest.fallbacks)) {
    const ids = new Set(serverPart?.profiles.map((p) => p.id) ?? []);
    const kept = rest.fallbacks.filter((target) => target.engine !== 'localServer' || ids.has(target.profile));
    left = rest.fallbacks.length - kept.length;
    rest.fallbacks = kept;
  }
  return { serverPart, engine, rest, left };
}

/**
 * What restoring `preview` over `settings` (as they are now) would let Narro spend that this computer
 * didn't agree to, with the same choices as restoreBackup: the preference paths (preferences.js
 * looserPreferences) that wait for the person's yes (restoreBackup's `allowLooser`). Empty when
 * there is nothing to ask.
 */
export function looserInBackup(preview, settings, { preferences = true, servers = true } = {}) {
  const { rest } = restorable(preview, { preferences, servers });
  return looserPreferences(settings ?? {}, rest, { agreed: true });
}

/**
 * Restores what parseBackup read: the preferences, and the saved servers when `servers` is true and
 * the file has some. Keys are never taken from a file; a restored server keeps the key saved for its
 * id only when its endpoint is unchanged.
 *
 * The voice engine is chosen the way an engine card chooses it (engine-choice.js), with
 * `chooseEngine(engine, settings)` (createEngineAccess's choose), after the other settings are
 * restored, and only if Chrome has already given the access it needs: the voice in use otherwise
 * stays, and `needsAccess` ({ engine, origins, choose: true }) says what to ask for, from a click,
 * with that same choose. Without `chooseEngine` the engine isn't restored. A server address changed
 * under the voice in use without access to its host gives `needsAccess` with `choose: false`: only
 * access to ask for (engine-choice.js ensure), no engine to choose. Chrome is asked (`hasAccess`)
 * before the change, about the settings as they would be then.
 *
 * Throws BackupError 'keys-unreadable' when saved servers would move but the API keys can't be read
 * (so a moved server's key can't be forgotten): nothing changes, and restoring only the preferences
 * still works.
 *
 * Preferences that would spend where this computer didn't agree to (preferences.js
 * looserPreferences, judged on the settings at the moment of the restore) are restored only when
 * `allowLooser` names them (the paths the person was shown and agreed to: looserInBackup), or is
 * true; otherwise they stay as they are, and `held` lists them. Backup voices on a saved
 * server are restored only with that server from the file; `left` counts those left out.
 *
 * @param {object} preview  From parseBackup.
 * @param {object} [options]
 * @param {boolean} [options.preferences=true]
 * @param {boolean} [options.servers=true]
 * @param {(origins: string[]) => Promise<boolean>} [options.hasAccess]  chrome.permissions.contains.
 * @param {string[]|boolean} [options.allowLooser=false]  What the person agreed would spend more here.
 * @returns {Promise<{ restored: { preferences: number, servers: number }, needsAccess: null | { engine: string, origins: string[] },
 *   written: boolean, forgotten: string[], held: string[], left: number }>}
 */
export async function restoreBackup(preview, {
  preferences = true, servers = true, hasAccess = async () => false, chooseEngine = null, allowLooser = false,
} = {}) {
  const { serverPart, engine, rest, left } = restorable(preview, { preferences, servers });
  // What is placed, worked out again on the settings each time (the hold's are the ones that count).
  const place = (settings) => {
    if (serverPart) {
      syncProfiles(settings); // the server in use is a saved server, as when the settings page opens
      applyServers(settings, serverPart);
    }
    const agreed = Array.isArray(allowLooser) ? allowLooser : allowLooser === true || [];
    const held = looserPreferences(settings, rest, { agreed }).filter((path) => agreed !== true && !agreed.includes(path));
    const values = Object.fromEntries(Object.entries(rest).filter(([path]) => !held.includes(path)));
    applyPreferences(settings, values);
    return { held, count: Object.keys(values).length };
  };

  // What the restore needs access for, worked out on the settings as they are now; Chrome is asked
  // here, as nothing may wait inside the hold below.
  const draft = await getSettings();
  const inUseBefore = draft.localServer?.baseUrl;
  place(draft);
  const asked = new Map();
  const ask = async (origins) => {
    if (!origins) return;
    const key = JSON.stringify(origins);
    if (!asked.has(key)) asked.set(key, await hasAccess(origins).catch(() => false));
  };
  if (serverPart && draft.localServer?.baseUrl !== inUseBefore) await ask(originsFor(draft, 'localServer'));
  const granted = (origins) => !origins || asked.get(JSON.stringify(origins)) === true;

  let outcome;
  let report;
  try {
    report = await updateSettingsAndKeys((settings) => {
      const serverBefore = settings.localServer?.baseUrl;
      const { held, count } = place(settings);
      let needsAccess = null;
      // A server address changed under the voice in use, without access to its host, needs asking.
      if (settings.engine === 'localServer' && settings.localServer?.baseUrl !== serverBefore) {
        const origins = originsFor(settings, 'localServer');
        if (!granted(origins)) needsAccess = { engine: 'localServer', origins, choose: false };
      }
      outcome = {
        restored: { preferences: count, servers: serverPart?.profiles.length ?? 0 },
        needsAccess,
        held,
        left,
      };
    }, { bindServerKeys: true });
  } catch (error) {
    if (error instanceof SecretsUnreadableError) {
      throw new BackupError('keys-unreadable', "Narro can't read your saved API keys, so it can't restore saved servers that would change them. Restore only the preferences, or reset your keys first.");
    }
    throw error;
  }

  // The voice engine, as an engine card would choose it, if Chrome has given what it needs.
  let chosen = false;
  if (engine !== undefined && chooseEngine) {
    const now = await getSettings();
    if (engine !== now.engine) {
      const origins = originsFor(now, engine);
      if (origins && !(await hasAccess(origins).catch(() => false))) {
        outcome.needsAccess = { engine, origins, choose: true };
      } else {
        const status = await chooseEngine(engine, now);
        chosen = status === 'available' || status === 'granted';
        // Not chosen: the settings changed meanwhile (a server moved, say). Access is asked for the
        // settings as they are now, from a click.
        const fresh = chosen ? null : await getSettings();
        const freshOrigins = fresh && fresh.engine !== engine ? originsFor(fresh, engine) : null;
        if (freshOrigins) outcome.needsAccess = { engine, origins: freshOrigins, choose: true };
      }
    }
    if (chosen || engine === now.engine) outcome.restored.preferences += 1;
  }
  return { ...outcome, written: report.written || chosen, forgotten: report.forgotten };
}
