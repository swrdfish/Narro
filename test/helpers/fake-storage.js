// Stand-ins for chrome.storage areas in the tests. Like the real ones, they hand out copies, never
// the stored objects, and every call yields to the event loop before it reads or writes, so two
// read-then-write changes that aren't serialized really do interleave and lose one of the writes.

const tick = () => new Promise((resolve) => setImmediate(resolve));
const copy = (value) => (value === undefined ? undefined : structuredClone(value));

/**
 * @param {object} [initial]  Items already stored.
 * @param {object} [options]
 * @param {number} [options.quotaBytesPerItem]  Like chrome.storage.sync: a set() with a larger item
 *   rejects, and nothing is written.
 * @param {string} [options.name]  The area's name, passed to onChanged listeners.
 */
export function fakeArea(initial = {}, { quotaBytesPerItem, name = 'local' } = {}) {
  const items = new Map(Object.entries(copy(initial)));
  const listeners = new Set();
  let writes = 0;
  const changed = (changes) => {
    if (!Object.keys(changes).length) return;
    for (const listener of listeners) listener(copy(changes), name);
  };
  const area = {
    QUOTA_BYTES_PER_ITEM: quotaBytesPerItem,
    async get(keys) {
      await tick();
      const wanted = keys == null ? [...items.keys()] : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      const out = {};
      for (const key of wanted) if (items.has(key)) out[key] = copy(items.get(key));
      return out;
    },
    async set(values) {
      await tick();
      if (quotaBytesPerItem) {
        for (const [key, value] of Object.entries(values)) {
          if (key.length + JSON.stringify(value).length > quotaBytesPerItem) throw new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
        }
      }
      const changes = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = { oldValue: copy(items.get(key)), newValue: copy(value) };
        items.set(key, copy(value));
      }
      writes++;
      changed(changes);
    },
    async remove(keys) {
      await tick();
      const changes = {};
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        if (!items.has(key)) continue;
        changes[key] = { oldValue: copy(items.get(key)) };
        items.delete(key);
      }
      writes++;
      changed(changes);
    },
    onChanged: {
      addListener: (listener) => listeners.add(listener),
      removeListener: (listener) => listeners.delete(listener),
    },
    /** What is stored now, as a copy, without yielding. */
    peek: (key) => copy(items.get(key)),
    /** How many set() and remove() calls have written. */
    writes: () => writes,
  };
  return area;
}

/** An area whose every call throws: for code that must not touch it. */
export function forbiddenArea(name = 'sync') {
  const refuse = () => {
    throw new Error(`chrome.storage.${name} must not be used here`);
  };
  return { get: refuse, set: refuse, remove: refuse, onChanged: { addListener: refuse, removeListener: refuse } };
}

/** Locks that do nothing: the unserialized control for the concurrency tests. */
export const noLocks = { request: (_name, callback) => callback() };
