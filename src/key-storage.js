// The settings page's controls for how API keys are kept: Remember, Until the browser closes, or
// Passphrase (unlock, lock, the idle lock time, and a reset that needs the box ticked).
//
// Everything shown follows what the key vault reports, never what was just clicked: a choice that
// needs confirming (a new passphrase, turning the passphrase off) shows a panel and changes nothing
// until confirmed, and if the vault refuses a change the page goes back to the vault's state.
//
// The vault is reached only through the adapter below (see key-vault-adapter.js). Without one, the
// section stays hidden and keys are kept as before.

import {
  KEY_MODES, IDLE_LOCK_CHOICES, normaliseStatus, idleLockText, lockStateText, passphraseProblem, keyErrorText,
} from './key-modes.js';

/**
 * @typedef {import('./key-modes.js').KeyMode} KeyMode
 * @typedef {import('./key-modes.js').KeyVaultStatus} KeyVaultStatus
 *
 * Errors carry a `code` where the page should say something specific: 'wrong-passphrase',
 * 'locked', 'weak-passphrase' or 'unavailable' (see keyErrorText).
 *
 * @typedef {object} KeyVaultAdapter
 * @property {() => Promise<KeyVaultStatus>} getStatus
 * @property {(mode: KeyMode, options?: { passphrase?: string }) => Promise<void>} setMode
 *   To 'passphrase': `passphrase` is the new one, and the keys stay unlocked. From 'passphrase':
 *   rejects with code 'locked' while locked.
 * @property {(passphrase: string) => Promise<void>} unlock  Rejects with code 'wrong-passphrase'.
 * @property {() => Promise<void>} lock
 * @property {() => Promise<void>} reset  Deletes every saved key and the passphrase; mode becomes Remember.
 * @property {(minutes: number) => Promise<void>} setIdleLockMinutes  0: only when the browser closes.
 * @property {(listener: (status: KeyVaultStatus) => void) => (() => void)} subscribe
 *   Called when the status changes elsewhere (the idle lock, another Narro page); returns an unsubscribe.
 */

/**
 * Why the status changed, passed to `onStatus`: 'load', 'mode', 'unlock', 'lock', 'reset', 'idle'
 * (the lock time), or 'external' (from subscribe, or read again after the vault refused a change).
 * @typedef {'load' | 'mode' | 'unlock' | 'lock' | 'reset' | 'idle' | 'external'} KeyStatusReason
 */

/**
 * @param {HTMLElement} root  The #key-storage section of options.html.
 * @param {KeyVaultAdapter | null} vault
 * @param {object} [options]
 * @param {boolean} [options.popup]  The toolbar popup: only the unlock form, only while locked.
 * @param {(status: KeyVaultStatus) => boolean} [options.needsKey]  Whether the engine in use needs
 *   an API key, so the popup offers to unlock.
 * @param {(status: KeyVaultStatus, reason: KeyStatusReason, previous: KeyVaultStatus | null) => void} [options.onStatus]
 * @param {() => void} [options.openSettings]  "Forgot your passphrase?" in the popup.
 */
export function setUpKeyStorage(root, vault, {
  popup = false, needsKey = () => true, onStatus = () => {}, openSettings = () => {},
} = {}) {
  const $ = (id) => root.querySelector(`#${id}`);
  const radios = [...root.querySelectorAll('input[name="key-mode"]')];
  const radio = (mode) => radios.find((input) => input.value === mode);

  /** @type {KeyVaultStatus | null} */
  let status = null;
  let pending = null; // the mode chosen but not yet confirmed: 'passphrase' (setup) or another (turning it off)
  let resetOpen = false;
  let busy = false;
  let running = null; // the vault change under way (act), settled once the page shows its outcome
  let unsubscribe = () => {};

  if (!vault) {
    root.hidden = true;
    return { refresh: async () => null, render() {}, status: () => null, isLocked: () => false, focusUnlock() {}, destroy() {} };
  }

  const announce = (text) => { $('key-status').textContent = text; };
  // Empties a passphrase field and asks its show/hide button (options.js) to hide it again, so the
  // next passphrase typed there isn't shown.
  const clearSecret = (input) => {
    input.value = '';
    input.dispatchEvent(new root.ownerDocument.defaultView.Event('conceal'));
  };
  const showError = (id, text, input) => {
    $(id).textContent = text;
    input?.setAttribute('aria-invalid', String(!!text));
  };

  // --- Drawing ---

  function fillIdleChoices(minutes) {
    const select = $('key-idle');
    const choices = { ...IDLE_LOCK_CHOICES };
    // A time set elsewhere that isn't one of the choices stays shown, so it's never changed unasked.
    if (!Object.hasOwn(choices, minutes)) choices[minutes] = idleLockText(minutes);
    const order = Object.keys(choices).map(Number).sort((a, b) => (a || Infinity) - (b || Infinity));
    if (select.options.length !== order.length || [...select.options].some((option, i) => Number(option.value) !== order[i])) {
      const win = root.ownerDocument.defaultView;
      select.replaceChildren(...order.map((value) => new win.Option(choices[value], String(value))));
    }
    select.value = String(minutes);
  }

  function render() {
    if (!status) {
      root.hidden = true;
      return;
    }
    const { mode, locked } = status;
    const passphrase = mode === 'passphrase';
    // The popup only needs the section to unlock a voice that needs a key.
    root.hidden = popup && !(locked && needsKey(status));
    root.dataset.mode = mode;
    // While the vault works, controls are ignored rather than disabled, so the keyboard focus stays put.
    root.setAttribute('aria-busy', String(busy));

    // A panel waiting for confirmation shows its choice; otherwise the vault's mode is checked.
    const shown = pending ?? mode;
    for (const input of radios) input.checked = input.value === shown;
    $('key-modes').disabled = locked;
    $('key-modes-locked').hidden = !locked;

    $('key-setup').hidden = pending !== 'passphrase';
    $('key-off').hidden = !(pending && pending !== 'passphrase' && passphrase);
    if (pending && pending !== 'passphrase') {
      $('key-off-text').textContent = pending === 'session'
        ? 'Your keys will be kept in memory without a passphrase, and forgotten when the browser closes.'
        : 'Your keys will be saved on this computer without a passphrase. Anyone using this Chrome profile can use them.';
    }

    $('key-lock').hidden = !passphrase;
    $('key-lock').dataset.locked = String(locked);
    $('key-state-text').textContent = lockStateText(status);
    $('key-unlock').hidden = !locked;
    $('key-unlocked-actions').hidden = locked;
    $('key-forgot').hidden = !locked || resetOpen;
    fillIdleChoices(status.idleLockMinutes);
    $('key-reset').hidden = !(resetOpen && passphrase && !popup);
    // Reset is the one button that waits for consent: the box must be ticked first.
    $('key-reset-confirm').disabled = !$('key-reset-consent').checked;
  }

  function take(next, reason) {
    const previous = status;
    status = normaliseStatus(next);
    if (status.mode !== 'passphrase' || !status.locked) resetOpen = false;
    // A change made elsewhere (another mode, or the idle lock) settles any choice still waiting here.
    if (status.locked || (reason === 'external' && previous && status.mode !== previous.mode)) closePending();
    render();
    onStatus(status, reason, previous);
  }

  async function refresh(reason = 'load') {
    try {
      take(await vault.getStatus(), reason);
    } catch (error) {
      // Nothing is drawn from a status that couldn't be read; the section stays as it was.
      if (!status) root.hidden = true;
      announce(keyErrorText(error, 'read how your keys are kept'));
    }
    return status;
  }

  // Runs one vault call at a time: a refusal leaves everything as the vault has it, and the page
  // then shows what the vault reports. Returns whether it worked; false too if another was running.
  function act(call, reason, doing, options) {
    if (busy) return Promise.resolve(false);
    const work = vaultCall(call, reason, doing, options).finally(() => {
      if (running === work) running = null;
    });
    running = work;
    return work;
  }

  async function vaultCall(call, reason, doing, { onError } = {}) {
    busy = true;
    render();
    try {
      await call();
    } catch (error) {
      busy = false;
      const text = keyErrorText(error, doing);
      if (onError) onError(text, error);
      else announce(text);
      await refresh('external');
      return false;
    }
    busy = false;
    await refresh(reason);
    return true;
  }

  // --- Choosing a mode ---

  function closePending() {
    pending = null;
    for (const id of ['key-new', 'key-confirm']) {
      clearSecret($(id));
      $(id).removeAttribute('aria-invalid');
    }
    showError('key-setup-error', '');
  }

  async function choose(mode) {
    if (!status || status.locked || busy) return render();
    announce('');
    if (mode === status.mode) {
      closePending();
      return render();
    }
    if (mode === 'passphrase' || status.mode === 'passphrase') {
      closePending();
      pending = mode;
      render();
      if (mode === 'passphrase') $('key-new').focus();
      return undefined;
    }
    // Between Remember and Until the browser closes nothing is lost, so it applies at once.
    closePending();
    const done = await act(() => vault.setMode(mode), 'mode', 'change how your keys are kept');
    if (done) announce(`API keys: ${KEY_MODES[status.mode].label}.`);
    return undefined;
  }

  function cancelPending() {
    closePending();
    render();
    radio(status.mode)?.focus();
  }

  async function setPassphrase() {
    if (busy) return;
    const passphrase = $('key-new').value;
    const problem = passphraseProblem(passphrase, $('key-confirm').value);
    for (const id of ['key-new', 'key-confirm']) $(id).removeAttribute('aria-invalid');
    if (problem) {
      const field = problem.field === 'confirmation' ? $('key-confirm') : $('key-new');
      showError('key-setup-error', problem.text, field);
      field.focus();
      return;
    }
    const done = await act(() => vault.setMode('passphrase', { passphrase }), 'mode', 'set the passphrase', {
      onError: (text) => showError('key-setup-error', text, $('key-new')),
    });
    if (!done) {
      if (pending === 'passphrase') $('key-new').focus();
      return;
    }
    closePending();
    render();
    announce('Passphrase set. Your API keys are now saved encrypted.');
    radio('passphrase')?.focus();
  }

  async function turnOff() {
    if (busy || !pending) return;
    const mode = pending;
    const done = await act(() => vault.setMode(mode), 'mode', 'turn off the passphrase');
    closePending();
    render();
    if (done) announce(`Passphrase turned off. API keys: ${KEY_MODES[status.mode].label}.`);
    radio(status.mode)?.focus();
  }

  // --- Locking ---

  async function unlock(event) {
    event.preventDefault();
    if (busy) return;
    const input = $('key-passphrase');
    if (!input.value) {
      showError('key-unlock-error', 'Enter your passphrase.', input);
      input.focus();
      return;
    }
    const done = await act(() => vault.unlock(input.value), 'unlock', 'unlock your keys', {
      onError: (text) => showError('key-unlock-error', text, input),
    });
    if (!done) {
      input.focus();
      input.select();
      return;
    }
    clearSecret(input);
    showError('key-unlock-error', '', input);
    announce('Keys unlocked.');
    // The unlock form has gone; keep the keyboard somewhere sensible.
    if (!popup) $('key-lock-now').focus();
  }

  async function lockNow() {
    // Lock now is never dropped: pressed while another change is on its way (a new lock time, an
    // unlock just made), it locks once that change is shown, unless by then the keys are locked or
    // no longer kept with a passphrase (the passphrase was turned off), when there's nothing to lock.
    while (running) await running;
    if (status?.mode !== 'passphrase' || status.locked) return;
    const done = await act(() => vault.lock(), 'lock', 'lock your keys');
    if (!done) return;
    announce('Keys locked.');
    $('key-passphrase').focus();
  }

  async function setIdle() {
    if (busy) return render();
    const minutes = Number($('key-idle').value);
    const done = await act(() => vault.setIdleLockMinutes(minutes), 'idle', 'change when your keys lock');
    if (done) announce(`Keys lock ${idleLockText(status.idleLockMinutes).replace(/^After/, 'after').replace(/^Only/, 'only')}.`);
  }

  // --- Reset ---

  function openReset() {
    if (popup) {
      openSettings();
      return;
    }
    resetOpen = true;
    $('key-reset-consent').checked = false;
    render();
    $('key-reset-consent').focus();
  }

  function closeReset() {
    resetOpen = false;
    $('key-reset-consent').checked = false;
    render();
    $('key-forgot').focus();
  }

  async function reset() {
    if (busy || !$('key-reset-consent').checked) return;
    const done = await act(() => vault.reset(), 'reset', 'reset your keys');
    if (!done) {
      $('key-reset-consent').focus();
      return;
    }
    resetOpen = false;
    $('key-reset-consent').checked = false;
    render();
    announce('Your saved API keys and passphrase are deleted. Enter a key again to use a voice that needs one.');
    radio(status.mode)?.focus();
  }

  // --- Wiring ---

  const listeners = [
    [radios, 'change', (event) => choose(event.target.value)],
    [[$('key-setup-save')], 'click', setPassphrase],
    [[$('key-setup-cancel'), $('key-off-cancel')], 'click', cancelPending],
    [[$('key-off-confirm')], 'click', turnOff],
    [[$('key-unlock')], 'submit', unlock],
    [[$('key-lock-now')], 'click', lockNow],
    [[$('key-idle')], 'change', setIdle],
    [[$('key-forgot')], 'click', openReset],
    [[$('key-reset-consent')], 'change', render],
    [[$('key-reset-confirm')], 'click', reset],
    [[$('key-reset-cancel')], 'click', closeReset],
  ];
  // Escape closes a panel that's waiting, like a dialog would.
  const onKey = (event) => {
    if (event.key !== 'Escape') return;
    if (resetOpen) closeReset();
    else if (pending) cancelPending();
  };
  for (const [elements, type, listener] of listeners) for (const el of elements) el.addEventListener(type, listener);
  root.addEventListener('keydown', onKey);
  // Typing clears the last complaint about that field.
  for (const id of ['key-new', 'key-confirm']) $(id).addEventListener('input', () => showError('key-setup-error', '', $(id)));
  $('key-passphrase').addEventListener('input', () => showError('key-unlock-error', '', $('key-passphrase')));

  try {
    unsubscribe = vault.subscribe?.((next) => take(next, 'external')) ?? unsubscribe;
  } catch {
    // Without updates from elsewhere the page still works; it just won't see an idle lock until reopened.
  }
  const ready = refresh('load');

  return {
    ready,
    refresh,
    /** Draws again, e.g. after the engine changes, which decides whether the popup shows the section. */
    render,
    status: () => status,
    isLocked: () => !!status?.locked,
    focusUnlock: () => {
      render();
      if (!root.hidden) $('key-passphrase').focus();
    },
    destroy() {
      unsubscribe();
      for (const [elements, type, listener] of listeners) for (const el of elements) el.removeEventListener(type, listener);
      root.removeEventListener('keydown', onKey);
    },
  };
}
