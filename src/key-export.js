// API keys in a file of their own, encrypted with a passphrase: only when asked for, apart from
// backups (which never hold a key) and never synced.
//
// The file is JSON. Its header says how the key that encrypts it is made from the passphrase
// (PBKDF2-SHA-256, 600,000 rounds, a random salt) and how the keys are encrypted (AES-256-GCM, a
// random IV); the header is authenticated with them, so a changed header fails like a wrong
// passphrase. Inside: the cloud voices' keys by engine, and local servers' keys each with the
// endpoint (local-profiles.js serverEndpoint) it was saved for, never with a server's id alone.
//
//   { "format": "narro-keys", "version": 1, "createdAt": "…",
//     "kdf": { "name": "PBKDF2", "hash": "SHA-256", "iterations": 600000, "salt": "base64" },
//     "cipher": { "name": "AES-GCM", "iv": "base64" }, "data": "base64" }
//
// Keys come from the key vault (secrets.js) and go back into it, kept the way it keeps keys
// (on this device, until the browser closes, or behind its passphrase). Exporting reads each server's
// key with its address in one hold (readSettingsAndKeys), and the slow encryption happens after.
// Importing decrypts first, then matches each server key to the servers here at the same endpoint
// and stores the keys, in one hold (updateSettingsAndKeys). Both are refused while the keys are
// locked: unlock first. A server key goes only to saved servers at the same endpoint: scheme, host,
// port and path.

import { secrets, serverEndpoints, secretIdFor, profileSecretId, ENGINE_SECRET_IDS, PASSPHRASE_MIN_LENGTH, MAX_SECRET_LENGTH, SecretsLockedError, SecretsUnreadableError } from './secrets.js';
import { serverEndpoint } from './local-profiles.js';
import { updateSettingsAndKeys } from './settings.js';
import { MAX_SERVERS } from './preferences.js';

export const KEYS_FORMAT = 'narro-keys';
export const KEYS_VERSION = 1;
/** OWASP's figure for PBKDF2-HMAC-SHA-256 (2023). */
export const KDF_ITERATIONS = 600_000;
const MAX_ITERATIONS = 10_000_000;
const MIN_READ_ITERATIONS = 1_000;
const MAX_FILE_BYTES = 1024 * 1024;

export class KeyFileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'KeyFileError';
    this.code = code;
  }
}

const LOCKED = () => new KeyFileError('locked', 'Your API keys are locked. Unlock them first.');
const UNREADABLE = () => new KeyFileError('unreadable', "Narro can't read your saved API keys. Reset them in the API keys section, then try again.");
// The key vault's own errors, as a keys-file error a page can show.
function asKeyFileError(error) {
  if (error instanceof SecretsLockedError) return LOCKED();
  if (error instanceof SecretsUnreadableError) return UNREADABLE();
  return error;
}

const subtle = () => {
  if (!globalThis.crypto?.subtle) throw new KeyFileError('unavailable', "This browser can't encrypt files.");
  return globalThis.crypto.subtle;
};
const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text) => {
  if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
};
// The header as authenticated: its fields in a fixed order, so formatting the file differently
// doesn't matter, but changing any value does.
const headerBytes = ({ format, version, createdAt, kdf, cipher }) => new TextEncoder().encode(JSON.stringify([
  format, version, createdAt, kdf.name, kdf.hash, kdf.iterations, kdf.salt, cipher.name, cipher.iv,
]));
/** A key the vault would keep: text, one line, not empty, not too long. */
const isKey = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_SECRET_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);

async function deriveKey(passphrase, salt, iterations) {
  const base = await subtle().importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// The saved servers' key names and endpoints, the server in use first (serverEndpoints in secrets.js:
// the server in use wins over its saved copy).
function serverIds(settings) {
  const endpoints = serverEndpoints(settings);
  const inUse = secretIdFor(settings, 'localServer');
  const ids = [...endpoints.keys()].sort((a, b) => (a === inUse ? -1 : b === inUse ? 1 : 0));
  return ids.map((id) => [id, endpoints.get(id)]);
}

/**
 * The keys to put in a file: `{ keys: { engine: key }, servers: [{ endpoint, key }] }`, from the
 * settings and the vault's `values` (by key name). A server key goes with its endpoint; an endpoint
 * is listed once, the server in use first. Addresses that aren't http(s) are left out, and no user
 * name, password, query or fragment from an address ever goes in.
 */
export function collectKeys(settings, values, { servers = true } = {}) {
  const keys = {};
  for (const id of ENGINE_SECRET_IDS) if (isKey(values[id])) keys[id] = values[id];
  const list = [];
  if (servers) {
    for (const [id, endpoint] of serverIds(settings)) {
      if (!endpoint || !isKey(values[id]) || list.some((entry) => entry.endpoint === endpoint)) continue;
      list.push({ endpoint, key: values[id] });
      if (list.length === MAX_SERVERS) break;
    }
  }
  return { keys, servers: list };
}

/**
 * Encrypts the API keys kept in the vault with `passphrase` (at least PASSPHRASE_MIN_LENGTH
 * characters), with each server key's endpoint as saved at that moment. Throws KeyFileError
 * 'weak-passphrase', 'no-keys', 'locked' or 'unreadable'.
 * @returns {Promise<{ file: object, counts: { keys: number, servers: number } }>}
 */
export async function exportKeys(passphrase, { servers = true, now = Date.now(), iterations = KDF_ITERATIONS, keys = secrets } = {}) {
  if (typeof passphrase !== 'string' || [...passphrase].length < PASSPHRASE_MIN_LENGTH) {
    throw new KeyFileError('weak-passphrase', `Use a passphrase of at least ${PASSPHRASE_MIN_LENGTH} characters.`);
  }
  let read;
  try {
    read = await keys.readSettingsAndKeys((settings) => [...ENGINE_SECRET_IDS, ...serverIds(settings).map(([id]) => id)]);
  } catch (error) {
    throw asKeyFileError(error);
  }
  const payload = collectKeys(read.settings, read.values, { servers });
  const counts = { keys: Object.keys(payload.keys).length, servers: payload.servers.length };
  if (!counts.keys && !counts.servers) throw new KeyFileError('no-keys', 'There are no API keys to export.');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const header = {
    format: KEYS_FORMAT,
    version: KEYS_VERSION,
    createdAt: new Date(now).toISOString(),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64(salt) },
    cipher: { name: 'AES-GCM', iv: toBase64(iv) },
  };
  const key = await deriveKey(passphrase, salt, iterations);
  const data = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: headerBytes(header) }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return { file: { ...header, data: toBase64(data) }, counts };
}

/** A file name for exported keys, such as narro-keys-2026-12-03.json (local date). */
export function keysFileName(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  return `narro-keys-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

/**
 * Reads and decrypts a keys file, changing nothing. Throws KeyFileError 'not-keys', 'newer-version'
 * or 'wrong-passphrase' (also for a file changed since it was made). Keys that don't pass their
 * check, and anything else inside, are left out.
 * @returns {Promise<{ createdAt: string, keys: object, servers: Array<{ endpoint: string, key: string }>,
 *   counts: { keys: number, servers: number } }>}
 */
export async function readKeys(textOrBytes, passphrase) {
  const text = typeof textOrBytes === 'string' ? textOrBytes : new TextDecoder().decode(textOrBytes);
  const notKeys = () => new KeyFileError('not-keys', "This file isn't a file of Narro's API keys.");
  if (text.length > MAX_FILE_BYTES) throw notKeys();
  let raw;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw notKeys();
  }
  if (!raw || typeof raw !== 'object' || raw.format !== KEYS_FORMAT || !Number.isInteger(raw.version) || raw.version < 1) throw notKeys();
  if (raw.version > KEYS_VERSION) throw new KeyFileError('newer-version', 'These keys were exported by a newer version of Narro. Update Narro, then import them.');
  const { kdf, cipher } = raw;
  const salt = fromBase64(kdf?.salt);
  const iv = fromBase64(cipher?.iv);
  const data = fromBase64(raw.data);
  if (kdf?.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || !Number.isInteger(kdf.iterations)
    || kdf.iterations < MIN_READ_ITERATIONS || kdf.iterations > MAX_ITERATIONS
    || cipher?.name !== 'AES-GCM' || !salt || salt.length < 16 || !iv || iv.length !== 12 || !data || typeof raw.createdAt !== 'string') {
    throw notKeys();
  }
  let payload;
  try {
    const key = await deriveKey(String(passphrase ?? ''), salt, kdf.iterations);
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv, additionalData: headerBytes(raw) }, key, data);
    payload = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new KeyFileError('wrong-passphrase', "That passphrase doesn't open this file, or the file was changed.");
  }
  const keys = {};
  for (const id of ENGINE_SECRET_IDS) {
    if (payload?.keys && Object.hasOwn(payload.keys, id) && isKey(payload.keys[id])) keys[id] = payload.keys[id];
  }
  const servers = [];
  for (const entry of Array.isArray(payload?.servers) ? payload.servers.slice(0, MAX_SERVERS) : []) {
    if (!entry || !isKey(entry.key) || typeof entry.endpoint !== 'string') continue;
    // Only an endpoint as serverEndpoint writes it: no user name, password, query or fragment.
    if (serverEndpoint(entry.endpoint) !== entry.endpoint || servers.some((s) => s.endpoint === entry.endpoint)) continue;
    servers.push({ endpoint: entry.endpoint, key: entry.key });
  }
  return { createdAt: raw.createdAt, keys, servers, counts: { keys: Object.keys(keys).length, servers: servers.length } };
}

// The key names of the saved servers here at `endpoint`. The server in use counts only where its
// saved copy agrees on the endpoint, so a key never goes to an address that is about to change.
function idsAt(settings, endpoint) {
  const endpoints = serverEndpoints(settings);
  const inUse = secretIdFor(settings, 'localServer');
  const profiles = Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [];
  const saved = profiles.find((p) => p && typeof p.id === 'string' && profileSecretId(p.id) === inUse);
  return [...endpoints].filter(([id, at]) => at === endpoint && (id !== inUse || !saved || serverEndpoint(saved.baseUrl) === endpoint)).map(([id]) => id);
}

/**
 * Stores keys from readKeys in the vault, in one hold with the settings they're matched against:
 * each cloud key under its engine, and each server key under every saved server here at the
 * endpoint it was exported with; endpoints with no server here are counted in `unmatched`. The keys
 * are kept the way the vault keeps keys. Nothing else changes.
 *
 * Refused, changing nothing, with KeyFileError 'locked' while the keys are locked, and 'unreadable'
 * when they can't be read.
 *
 * @returns {Promise<{ keys: number, servers: number, unmatched: number, stored: string[] }>}
 */
export async function importKeys(read) {
  let counts;
  try {
    const report = await updateSettingsAndKeys((settings) => {
      const set = {};
      let keys = 0;
      for (const id of ENGINE_SECRET_IDS) {
        if (!Object.hasOwn(read.keys ?? {}, id) || !isKey(read.keys[id])) continue;
        set[id] = read.keys[id];
        keys++;
      }
      let servers = 0;
      let unmatched = 0;
      for (const { endpoint, key } of read.servers ?? []) {
        if (!isKey(key) || serverEndpoint(endpoint) !== endpoint) continue;
        const ids = idsAt(settings, endpoint);
        for (const id of ids) set[id] = key;
        if (ids.length) servers++;
        else unmatched++;
      }
      counts = { keys, servers, unmatched };
      return { set };
    });
    return { ...counts, stored: report.stored };
  } catch (error) {
    throw asKeyFileError(error);
  }
}
