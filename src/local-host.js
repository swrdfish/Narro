// The in-browser voices' worker, seen from the page that uses it (engines.js). A loaded model holds
// hundreds of megabytes, so once the worker has had nothing to do for a while it's ended, which frees
// the model; the next request starts a new worker, which loads it again. Kept free of the browser so
// it can be tested on its own.

export const DEFAULT_IDLE_MINUTES = 5;
const MAX_IDLE_MINUTES = 24 * 60;

/**
 * Milliseconds of idleness before the worker is ended, from the setting in minutes: 0 keeps it for
 * as long as the page lives, and anything that isn't a number of minutes from 0 to a day gets the
 * default.
 */
export function idleDelay(minutes) {
  const value = typeof minutes === 'string' && minutes.trim() !== '' ? Number(minutes) : minutes;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_IDLE_MINUTES) return DEFAULT_IDLE_MINUTES * 60_000;
  return value === 0 ? null : Math.round(value * 60_000);
}

export const cancelledError = () => Object.assign(new Error('cancelled'), { cancelled: true });

/**
 * `createWorker()` makes a worker that answers each { id, ... } with { type: 'result', id, ... } and
 * understands { type: 'cancel', id }; it may also send { type: 'status' }.
 *
 * The idle countdown starts when every request sent to the worker has been answered, and stops when
 * a new one is made. A cancelled request settles at once for its caller, but counts as work until the
 * worker answers it: a queued one is answered at once, a running one when it finishes.
 */
export function createLocalHost({ createWorker, setTimer = setTimeout, clearTimer = clearTimeout, onReclaim = () => {} }) {
  let worker = null;
  let nextId = 0;
  let idleMs = idleDelay(DEFAULT_IDLE_MINUTES);
  let timer = null;
  const callers = new Map(); // id -> { resolve, reject, onStatus, settle }: requests whose caller still waits
  const outstanding = new Set(); // ids sent to the current worker and not yet answered

  function stopTimer() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function armTimer() {
    stopTimer();
    if (!worker || outstanding.size || idleMs === null) return;
    timer = setTimer(reclaim, idleMs);
  }

  function reclaim() {
    timer = null;
    if (!worker || outstanding.size) return; // work arrived after all
    worker.terminate();
    worker = null;
    onReclaim();
  }

  function fail(error) {
    for (const caller of [...callers.values()]) caller.settle(() => caller.reject(error));
  }

  function start() {
    const w = createWorker();
    // Messages from a worker that has been replaced are ignored.
    w.onmessage = ({ data }) => {
      if (w !== worker) return;
      if (data.type === 'status') {
        for (const caller of callers.values()) caller.onStatus?.(data.status);
        return;
      }
      outstanding.delete(data.id);
      const caller = callers.get(data.id);
      if (caller) caller.settle(() => (data.cancelled ? caller.reject(cancelledError()) : caller.resolve(data)));
      armTimer();
    };
    w.onerror = (event) => {
      if (w !== worker) return;
      worker = null;
      outstanding.clear();
      stopTimer();
      w.terminate();
      fail(new Error(`Local voice worker failed: ${event?.message || 'unknown error'}`));
    };
    worker = w;
    return w;
  }

  /**
   * Sends `message` to the worker, starting one if none is running. Resolves with the worker's
   * answer. `signal` cancels it; `idleMinutes` (the setting) sets the idle time from now on.
   */
  function request(message, { onStatus, signal, idleMinutes } = {}) {
    if (idleMinutes !== undefined) idleMs = idleDelay(idleMinutes);
    if (signal?.aborted) return Promise.reject(cancelledError());
    stopTimer();
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const w = worker || start();
      const onAbort = () => cancel(id);
      const caller = {
        resolve, reject, onStatus,
        settle(how) {
          if (callers.get(id) !== caller) return;
          callers.delete(id);
          signal?.removeEventListener('abort', onAbort);
          how();
        },
      };
      callers.set(id, caller);
      outstanding.add(id);
      signal?.addEventListener('abort', onAbort, { once: true });
      w.postMessage({ ...message, id });
    });
  }

  function cancel(id) {
    const caller = callers.get(id);
    if (!caller) return;
    caller.settle(() => caller.reject(cancelledError()));
    if (worker && outstanding.has(id)) worker.postMessage({ type: 'cancel', id });
  }

  /** Cancels every request still waiting, as when reading stops. */
  function cancelAll() {
    for (const id of [...callers.keys()]) cancel(id);
  }

  return {
    request,
    cancelAll,
    /** For tests: whether a worker is running, and how much work it has. */
    get state() {
      return { running: !!worker, outstanding: outstanding.size, waiting: callers.size, idleTimer: timer !== null };
    },
  };
}

/**
 * The worker's side: runs requests one at a time with `run(data)`, which answers them itself. A
 * request cancelled while it waits its turn is answered { cancelled: true } with `post` when its
 * turn comes, without running; one cancelled while it runs finishes.
 */
export function workerQueue(run, post) {
  let queue = Promise.resolve();
  const queued = new Set();
  const cancelled = new Set();
  return ({ data }) => {
    if (data.type === 'cancel') {
      if (queued.has(data.id)) cancelled.add(data.id);
      return;
    }
    queued.add(data.id);
    queue = queue.then(async () => {
      queued.delete(data.id);
      if (cancelled.delete(data.id)) post({ type: 'result', id: data.id, cancelled: true });
      else await run(data);
    }).catch(() => {}); // `run` answers its own errors; the queue carries on regardless
  };
}
