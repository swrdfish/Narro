// One change at a time to a piece of stored data, across all of Narro's contexts.
//
// chrome.storage has no transactions: a change is a read, then a write, and two contexts (the
// service worker and a settings tab, say) that interleave those lose one of the changes. Web Locks
// are shared by every context of the extension's origin, so a change made under a named lock waits
// for any other change under that name, wherever it runs. Requests for one name are granted in the
// order they were made.
//
// Where Web Locks are missing (Node, in the tests), an in-process queue gives the same order within
// that process.

/** A Web Locks-like object ({ request(name, callback) }) that queues within this process only. */
export function inProcessLocks() {
  const tails = new Map(); // name -> promise that settles when the last queued holder is done
  return {
    request(name, callback) {
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(() => callback());
      const tail = run.then(() => {}, () => {});
      tails.set(name, tail);
      tail.then(() => {
        if (tails.get(name) === tail) tails.delete(name);
      });
      return run;
    },
  };
}

let fallback = null;

/** The extension-wide Web Locks where the context has them, otherwise one shared in-process queue. */
export function defaultLocks() {
  if (globalThis.navigator?.locks?.request) return globalThis.navigator.locks;
  fallback ??= inProcessLocks();
  return fallback;
}

/** Runs `fn` while holding the lock `name`, and resolves with what it returns. */
export function withLock(name, fn, locks = defaultLocks()) {
  return locks.request(name, () => fn());
}
