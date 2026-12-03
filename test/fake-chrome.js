// Stand-ins for the parts of Chrome the key tests need: storage areas, the extension's IndexedDB
// (for the device key) and a clock. Not a test file itself (the tests are test/*.test.js).

// Chrome keeps stored objects with their keys sorted, so what's read back isn't in the order written.
const sortedKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys(value[key])]));
};

/**
 * A chrome.storage area: values are copied in and out, keys sorted, as Chrome does, and every write
 * is recorded. Listeners get (changes, areaName), as chrome.storage.onChanged's do.
 */
export function storageArea(name = 'local') {
  const data = new Map();
  const listeners = new Set();
  const copy = (value) => (value === undefined ? undefined : sortedKeys(JSON.parse(JSON.stringify(value))));
  const writes = [];
  const notify = (changes) => listeners.forEach((listener) => listener(changes, name));
  return {
    data,
    writes,
    async get(keys) {
      const list = keys == null ? [...data.keys()] : [].concat(keys);
      return Object.fromEntries(list.filter((key) => data.has(key)).map((key) => [key, copy(data.get(key))]));
    },
    async set(items) {
      writes.push(Object.keys(items).sort());
      const changes = {};
      for (const [key, value] of Object.entries(items)) {
        changes[key] = { oldValue: copy(data.get(key)), newValue: copy(value) };
        data.set(key, copy(value));
      }
      notify(changes);
    },
    async remove(keys) {
      const changes = {};
      for (const key of [].concat(keys)) {
        if (!data.has(key)) continue;
        changes[key] = { oldValue: copy(data.get(key)) };
        data.delete(key);
      }
      if (Object.keys(changes).length) notify(changes);
    },
    clear() { data.clear(); }, // Chrome closing, for chrome.storage.session
    onChanged: { addListener: (l) => listeners.add(l), removeListener: (l) => listeners.delete(l) },
  };
}

/** chrome.storage.onChanged over several areas. */
export function combinedOnChanged(...areas) {
  return {
    addListener: (l) => areas.forEach((area) => area.onChanged.addListener(l)),
    removeListener: (l) => areas.forEach((area) => area.onChanged.removeListener(l)),
  };
}

/** Device keys kept in memory; `lose()` is the key database being cleared. */
export function memoryDeviceKeys() {
  let key = null;
  return {
    async get() { return key; },
    async getOrCreate() {
      key ??= await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      return key;
    },
    lose() { key = null; },
  };
}

/**
 * Just enough IndexedDB for secrets.js indexedDbDeviceKeys: one database of object stores, with get
 * and add (add of an existing key fails with ConstraintError), and events in Chrome's order.
 */
export function fakeIndexedDB() {
  const stores = new Map();
  const later = (fn) => setTimeout(fn, 0);
  const db = {
    createObjectStore(name) { stores.set(name, new Map()); },
    transaction(name) {
      const data = stores.get(name);
      const transaction = { error: null, oncomplete: null, onabort: null, onerror: null };
      transaction.objectStore = () => ({
        get(id) {
          const request = {};
          later(() => {
            request.result = data.get(id);
            request.onsuccess?.();
          });
          return request;
        },
        add(value, id) {
          if (!data.has(id)) data.set(id, value);
          else later(() => {
            transaction.error = { name: 'ConstraintError' };
            transaction.onerror?.({ preventDefault() {} });
          });
        },
      });
      later(() => later(() => transaction.oncomplete?.())); // after its requests
      return transaction;
    },
    close() {},
  };
  return {
    open() {
      const request = { result: db };
      later(() => {
        if (!stores.size) request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    },
  };
}

/** A clock the test moves, and a one-shot timer like chrome.alarms that records what was asked. */
export function fakeClock(start = Date.UTC(2026, 11, 3, 10)) {
  let time = start;
  const alarm = { at: null, scheduled: [], cancelled: 0 };
  return {
    now: () => time,
    advance(ms) { time += ms; },
    alarm,
    wake: {
      schedule(at) {
        alarm.at = at;
        alarm.scheduled.push(at);
      },
      cancel() {
        alarm.at = null;
        alarm.cancelled++;
      },
    },
  };
}
