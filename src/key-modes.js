// How Narro keeps API keys: the three modes, the idle lock, and the words the settings page and
// player use for them. Pure, so the key vault (background) and the settings page (key-storage.js)
// share one set of defaults, and both can be tested without a browser.

/**
 * @typedef {'remember' | 'session' | 'passphrase'} KeyMode
 *
 * What the key vault reports. `locked` is only ever true in Passphrase mode. `hasKeys` says whether
 * any API key is saved, which the vault can tell even while locked. `savedIds` names the keys saved
 * (the names, never the keys: 'openai', 'profile:<id>'), or is null when the vault can't tell.
 * `lockAt` is when the idle lock is due (ms since 1970), or null when no idle lock is running.
 * @typedef {{ mode: KeyMode, locked: boolean, hasKeys: boolean, idleLockMinutes: number,
 *   savedIds: string[] | null, lockAt: number | null }} KeyVaultStatus
 */

export const KEY_MODES = {
  remember: {
    label: 'Remember',
    note: 'Saved on this computer until you delete them. Anyone using this Chrome profile can use them.',
  },
  session: {
    label: 'Until the browser closes',
    note: 'Kept in memory only, never saved to disk. Enter them again each time Chrome starts.',
  },
  passphrase: {
    label: 'Passphrase',
    note: 'Saved encrypted. Unlock them with your passphrase; they lock again when the browser closes, or after a time without use if you set one.',
  },
};

/** A new install, and anything after a reset, keeps keys as Narro always has. */
export const DEFAULT_KEY_MODE = 'remember';

/**
 * Passphrase mode locks the keys after this long without use. 0, the default, means only when the
 * browser closes: the passphrase is asked for once a session.
 */
export const DEFAULT_IDLE_LOCK_MINUTES = 0;

/** The longest idle lock the vault accepts: a day. */
export const MAX_IDLE_LOCK_MINUTES = 24 * 60;

/** Whether `minutes` is an idle lock time the vault can keep: a whole number from 0 to a day. */
export const isIdleLockMinutes = (minutes) => Number.isInteger(minutes) && minutes >= 0 && minutes <= MAX_IDLE_LOCK_MINUTES;

export const IDLE_LOCK_CHOICES = {
  1: 'After 1 minute without use',
  5: 'After 5 minutes without use',
  15: 'After 15 minutes without use',
  30: 'After 30 minutes without use',
  60: 'After 1 hour without use',
  0: 'Only when the browser closes',
};

export const MIN_PASSPHRASE_LENGTH = 8;

/** What the player says when a voice needs a key and the keys are locked. */
export const KEYS_LOCKED_MESSAGE = 'Your API keys are locked. Open Narro from the toolbar and enter your passphrase to unlock them.';

export const isKeyMode = (mode) => typeof mode === 'string' && Object.hasOwn(KEY_MODES, mode);

/**
 * Makes whatever the vault reported safe to draw: an unknown mode is treated as the default, only
 * Passphrase mode can be locked, and a missing or broken idle time is the default.
 * @returns {KeyVaultStatus}
 */
export function normaliseStatus(status) {
  const mode = isKeyMode(status?.mode) ? status.mode : DEFAULT_KEY_MODE;
  const minutes = Number(status?.idleLockMinutes);
  const savedIds = Array.isArray(status?.savedIds) ? status.savedIds.filter((id) => typeof id === 'string') : null;
  const lockAt = Number(status?.lockAt);
  return {
    mode,
    locked: mode === 'passphrase' && status?.locked === true,
    hasKeys: status?.hasKeys === true,
    idleLockMinutes: Number.isFinite(minutes) && minutes >= 0 ? minutes : DEFAULT_IDLE_LOCK_MINUTES,
    savedIds,
    lockAt: status?.lockAt != null && Number.isFinite(lockAt) ? lockAt : null,
  };
}

/** How long until the keys lock, in words, for an idle time not in IDLE_LOCK_CHOICES too. */
export function idleLockText(minutes) {
  if (Object.hasOwn(IDLE_LOCK_CHOICES, minutes)) return IDLE_LOCK_CHOICES[minutes];
  if (minutes % 60 === 0) return `After ${minutes / 60} hours without use`;
  return `After ${minutes} minutes without use`;
}

/** The line under the mode choice in Passphrase mode. */
export function lockStateText({ locked, idleLockMinutes }) {
  if (locked) return 'Locked. Enter your passphrase to use voices that need a key.';
  if (idleLockMinutes === 0) return 'Unlocked until the browser closes.';
  const time = idleLockMinutes === 60 ? '1 hour'
    : idleLockMinutes % 60 === 0 ? `${idleLockMinutes / 60} hours`
      : `${idleLockMinutes} minute${idleLockMinutes === 1 ? '' : 's'}`;
  return `Unlocked. Locks again after ${time} without use.`;
}

/**
 * Why a new passphrase can't be used, and which of the two fields to fix, or null when it can.
 * Length counts characters, not UTF-16 units, so an emoji is one.
 * @returns {{ field: 'passphrase' | 'confirmation', text: string } | null}
 */
export function passphraseProblem(passphrase, confirmation) {
  if (!passphrase) return { field: 'passphrase', text: 'Enter a passphrase.' };
  if ([...passphrase].length < MIN_PASSPHRASE_LENGTH) return { field: 'passphrase', text: `Use at least ${MIN_PASSPHRASE_LENGTH} characters.` };
  if (passphrase !== confirmation) return { field: 'confirmation', text: "The two passphrases don't match." };
  return null;
}

// The vault's error codes, in words. Anything else is shown with what was being done.
const ERROR_MESSAGES = {
  'wrong-passphrase': "That passphrase isn't right.",
  locked: 'Unlock your keys first.',
  'weak-passphrase': `Use a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`,
  unavailable: "Narro couldn't reach where it keeps your keys. Try again.",
};

/** `doing` completes "Couldn't …", e.g. 'unlock your keys'. */
export function keyErrorText(error, doing) {
  if (Object.hasOwn(ERROR_MESSAGES, error?.code ?? '')) return ERROR_MESSAGES[error.code];
  const detail = error?.message ? `: ${error.message}` : '.';
  return `Couldn't ${doing}${detail}`;
}
