// Where the settings page finds the key vault: the one place the key controls (key-storage.js) meet
// the key store (secrets.js). It turns the store into the KeyVaultAdapter documented in
// key-storage.js: what the controls are shown is the store's own state, and its refusals carry the
// codes the controls put into words (key-modes.js keyErrorText).
//
// Nothing here ever holds or passes on a key: the adapter only reports and changes how keys are kept.

import { secrets } from './secrets.js';
import { normaliseStatus } from './key-modes.js';

// The longest a page timer can wait (about 24.8 days); the idle lock is at most a day.
const MAX_TIMER = 2 ** 31 - 1;
// A little after the deadline, so the store finds it passed.
const LATE = 250;

/**
 * A KeyVaultAdapter over `keys` (secrets.js's API: state, setMode, unlock, lock, reset, setIdleLock,
 * onChange). `setTimer`, `clearTimer` and `now` are the page's clock, replaced in tests.
 * @returns {import('./key-storage.js').KeyVaultAdapter}
 */
export function createKeyVaultAdapter(keys, { setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now() } = {}) {
  const listeners = new Set();
  let timer = null;
  let stopWatching = null;

  // While unlocked with an idle lock running, the page looks again once it's due, so it shows the
  // keys locking even if nothing else changes. Looking never counts as use (see secrets.js state).
  function plan(status) {
    clearTimer(timer);
    timer = null;
    if (!listeners.size || status.locked || status.lockAt === null) return;
    timer = setTimer(emit, Math.min(MAX_TIMER, Math.max(0, status.lockAt - now()) + LATE));
  }

  async function getStatus() {
    const state = await keys.state();
    if (state.mode === null) {
      throw Object.assign(new Error("Your saved API keys can't be read by this version of Narro."), { code: 'unreadable' });
    }
    const status = normaliseStatus({
      mode: state.mode,
      // Passphrase-protected keys that can't be opened behave as locked, so "Forgot your passphrase?"
      // and its reset stay within reach.
      locked: state.locked || (state.mode === 'passphrase' && state.unreadable),
      hasKeys: state.hasKeys,
      idleLockMinutes: state.idleLockMinutes,
      savedIds: state.ids,
      lockAt: state.lockAt,
    });
    plan(status);
    return status;
  }

  // Tells every listener the status, once per burst of changes.
  let running = null;
  let again = false;
  function emit() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        let status;
        try {
          status = await getStatus();
        } catch {
          continue; // the page keeps what it shows; the next change tries again
        }
        for (const listener of [...listeners]) listener(status);
      } while (again && listeners.size);
    })().finally(() => (running = null));
    return running;
  }

  // The store's errors keep their codes. A passphrase it refuses for its length is, when unlocking,
  // simply not the passphrase, and when setting one, too short.
  const coded = (rangeCode) => (error) => {
    if (!error?.code && error instanceof RangeError && rangeCode) throw Object.assign(new Error(error.message), { code: rangeCode });
    throw error;
  };

  return {
    getStatus,
    setMode: (mode, { passphrase } = {}) => keys.setMode(mode, mode === 'passphrase' ? { passphrase } : {}).catch(coded('weak-passphrase')),
    unlock: (passphrase) => keys.unlock(passphrase).catch(coded('wrong-passphrase')),
    lock: () => keys.lock(),
    reset: () => keys.reset(),
    setIdleLockMinutes: (minutes) => keys.setIdleLock(minutes).catch(coded(null)),
    subscribe(listener) {
      listeners.add(listener);
      stopWatching ??= keys.onChange(emit);
      return () => {
        listeners.delete(listener);
        if (listeners.size) return;
        stopWatching?.();
        stopWatching = null;
        clearTimer(timer);
        timer = null;
      };
    },
  };
}

/** The key vault for Narro's pages. */
export async function keyVaultAdapter() {
  return createKeyVaultAdapter(secrets);
}
