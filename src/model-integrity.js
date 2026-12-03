// Every file the in-browser voices download from Hugging Face passes through here: it must be one
// listed in model-pins.json, comes from that file's pinned commit, and is handed on only once its
// SHA-256 and size match. That holds for cached copies too: a cached file is hashed before use, and
// one that doesn't match is evicted and downloaded once more; if the download doesn't match either,
// loading fails. Kept free of the worker so it can be tested on its own.

const HUB_HOSTS = new Set(['huggingface.co', 'hf.co']);
// Caches earlier versions of Narro and its libraries filled, keyed by "resolve/main" URLs. A file
// found there is used only if it matches its pin, and is then moved to CACHE_NAME.
export const LEGACY_CACHES = ['transformers-cache', 'kokoro-voices', 'narro-piper', 'narro-kitten'];
export const CACHE_NAME = 'narro-models';

const integrityError = (message) => Object.assign(new Error(message), { code: 'model-integrity' });

/** The pinned URL of `path` in `repo`. Throws if the file isn't pinned. */
export function pinnedUrl(pins, repo, path) {
  const spec = pins.repos[repo];
  if (!spec || !Object.hasOwn(spec.files, path)) throw integrityError(`${repo}/${path} isn't a pinned model file`);
  return `https://huggingface.co/${repo}/resolve/${spec.revision}/${path}`;
}

/**
 * What a Hugging Face URL points at: { repo, path, revision, entry } for a pinned file, or
 * { repo, path, absent: true } for a file the pinned commit doesn't have. Throws for anything else,
 * including another revision than the pinned one (or "main", which means the pinned one here).
 * Returns null for a URL that isn't on the Hub.
 */
export function resolvePin(pins, url) {
  const parsed = new URL(url);
  if (!HUB_HOSTS.has(parsed.hostname)) return null;
  const match = /^\/([^/]+\/[^/]+)\/resolve\/([^/]+)\/(.+)$/.exec(parsed.pathname);
  if (parsed.protocol !== 'https:' || !match) throw integrityError(`refused to download ${url}`);
  const [, repo, revision, rawPath] = match;
  const path = decodeURIComponent(rawPath);
  const spec = pins.repos[repo];
  if (!spec) throw integrityError(`refused to download from ${repo}, which isn't pinned`);
  if (revision !== 'main' && revision !== spec.revision) throw integrityError(`refused ${repo}/${path} at revision ${revision}`);
  if (spec.absent?.includes(path)) return { repo, path, absent: true };
  if (!Object.hasOwn(spec.files, path)) throw integrityError(`refused ${repo}/${path}, which isn't pinned`);
  return { repo, path, revision: spec.revision, entry: spec.files[path] };
}

export async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

const matches = async (bytes, entry) => bytes.byteLength === entry.size && (await sha256Hex(bytes)) === entry.sha256;

/**
 * A fetch() for the worker's libraries. Hub URLs are answered with verified bytes (see above),
 * `isLocal` URLs (the extension's own files) go to `fetch` as they are, and anything else is refused.
 * `onProgress` receives download progress in Transformers.js's shape.
 */
export function createVerifiedFetch({ pins, fetch, caches, isLocal = () => false, onProgress = () => {} }) {
  const inFlight = new Map(); // pinned URL -> Promise<Uint8Array>

  async function download(url, entry) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`couldn't download ${url.split('/').pop()} (HTTP ${res.status})`);
    // Fetch exposes decoded bytes. Content-Length may count compressed bytes on the wire.
    const bytes = new Uint8Array(entry.size);
    let loaded = 0;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (loaded + value.length > entry.size) {
          reader.cancel().catch(() => {});
          throw integrityError(`${url.split('/').pop()} isn't the pinned file (too large)`);
        }
        bytes.set(value, loaded);
        loaded += value.length;
        onProgress({ status: 'progress', file: url, loaded, total: entry.size });
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length > entry.size) throw integrityError(`${url.split('/').pop()} isn't the pinned file (too large)`);
      bytes.set(all);
      loaded = all.length;
    }
    const got = bytes.subarray(0, loaded);
    if (!(await matches(got, entry))) throw integrityError(`${url.split('/').pop()} doesn't match its pinned checksum`);
    return bytes;
  }

  async function cachedBytes(cache, key, entry) {
    // A cache can become unavailable between opening it and reading the response body.
    const hit = await cache?.match(key).catch(() => null);
    if (!hit) return null;
    const buffer = await hit.arrayBuffer().catch(() => null);
    if (buffer) {
      const bytes = new Uint8Array(buffer);
      if (await matches(bytes, entry)) return bytes;
    }
    // Failure to evict an unreadable file must still allow a verified replacement.
    await cache.delete(key).catch(() => {});
    return null;
  }

  async function fromLegacy(cache, url, { repo, path, entry }) {
    const legacyUrl = `https://huggingface.co/${repo}/resolve/main/${path}`;
    for (const name of LEGACY_CACHES) {
      let legacy;
      try {
        if (!(await caches.has(name))) continue;
        legacy = await caches.open(name);
      } catch {
        continue;
      }
      for (const key of [url, legacyUrl]) {
        const bytes = await cachedBytes(legacy, key, entry);
        if (!bytes) continue;
        if (cache) {
          // Keep the older offline copy until the new cache has taken it.
          try {
            await cache.put(url, new Response(bytes));
            await legacy.delete(key);
          } catch {}
        }
        return bytes;
      }
    }
    return null;
  }

  async function verified(url, pin) {
    let cache = null;
    try {
      cache = await caches.open(CACHE_NAME);
    } catch {}
    const cached = await cachedBytes(cache, url, pin.entry);
    if (cached) return cached;
    const adopted = await fromLegacy(cache, url, pin);
    if (adopted) return adopted;
    const bytes = await download(url, pin.entry);
    await cache?.put(url, new Response(bytes)).catch(() => {});
    return bytes;
  }

  return async function verifiedFetch(input, init) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (isLocal(url)) return fetch(input, init);
    const pin = resolvePin(pins, url);
    if (!pin) {
      throw integrityError(`refused to download ${url}`);
    }
    if (pin.absent) return new Response(null, { status: 404, statusText: 'Not Found' });
    const pinned = pinnedUrl(pins, pin.repo, pin.path);
    let pending = inFlight.get(pinned);
    if (!pending) {
      pending = verified(pinned, pin).finally(() => inFlight.delete(pinned));
      inFlight.set(pinned, pending);
    }
    const bytes = await pending;
    // A Response copies the bytes it's given, so callers sharing one download can't affect each other.
    return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.byteLength) } });
  };
}

/** A cache that never holds anything: given to libraries in place of the Cache API (see local-worker.js). */
export const NO_CACHE = {
  match: async () => undefined,
  matchAll: async () => [],
  put: async () => {},
  add: async () => {},
  addAll: async () => {},
  delete: async () => false,
  keys: async () => [],
};
