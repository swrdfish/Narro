// Unlocking passphrase-protected API keys from a small banner: the popup's recovery when the voice
// in use needs a key and the keys are locked. Only unlocking: setting a passphrase, the idle lock and
// reset stay on the settings page (key-storage.js).
//
// It needs a source with three of the key vault's methods (key-storage.js KeyVaultAdapter):
// getStatus(), unlock(passphrase) and subscribe(listener), as keyVaultAdapter() gives them. Keys that
// can't be read with a passphrase count as locked (the adapter says so), so the banner offers
// "Forgot your passphrase?" for them too.

import { normaliseStatus, keyErrorText } from './key-modes.js';
import { icon, addRevealButtons } from './ui.js';

let instances = 0;

/**
 * Draws the unlock banner into `root` (an empty element). Shown while the keys are locked and
 * `needsKey(status)` says the voice in use needs one. After an unlock it says so until closed.
 * Returns { refresh(), render(), status(), isLocked(), focus() }.
 */
export function setUpKeyUnlock(root, source, {
  needsKey = () => true, why = () => '', onStatus = () => {}, openSettings = null,
} = {}) {
  const n = ++instances;
  let status = null;
  let justUnlocked = false;
  let busy = false;
  root.classList.add('banner', 'lock');
  root.innerHTML = `
    <span class="banner-icon">${icon('lock')}</span>
    <form class="b-body" novalidate>
      <p><strong id="unlock-title-${n}">Your API keys are locked.</strong> <span class="unlock-why"></span></p>
      <div class="unlock-row">
        <label class="sr-only" for="unlock-passphrase-${n}">Passphrase</label>
        <div class="secret"><input id="unlock-passphrase-${n}" type="password" data-secret-name="passphrase" autocomplete="current-password" spellcheck="false" placeholder="Passphrase" aria-describedby="unlock-error-${n}"></div>
        <button type="submit" class="btn primary">Unlock</button>
      </div>
      <p class="key-error" id="unlock-error-${n}" role="alert"></p>
      ${openSettings ? '<button type="button" class="link unlock-forgot">Forgot your passphrase?</button>' : ''}
    </form>`;
  root.setAttribute('role', 'region');
  root.setAttribute('aria-labelledby', `unlock-title-${n}`);
  addRevealButtons(root);
  const $ = (selector) => root.querySelector(selector);
  const input = $('input');
  const form = $('form');

  const showError = (text) => {
    $('.key-error').textContent = text;
    input.setAttribute('aria-invalid', String(!!text));
  };

  function render() {
    const locked = !!status?.locked;
    if (justUnlocked && !locked) {
      root.hidden = false;
      root.classList.replace('lock', 'info');
      $('.banner-icon').innerHTML = icon('unlock');
      form.hidden = true;
      $('.unlock-done')?.remove();
      const done = root.ownerDocument.createElement('p');
      done.className = 'b-body unlock-done';
      done.innerHTML = '<span><strong>Keys unlocked.</strong></span>';
      root.append(done);
      return;
    }
    root.classList.replace('info', 'lock');
    $('.banner-icon').innerHTML = icon('lock');
    $('.unlock-done')?.remove();
    form.hidden = false;
    root.hidden = !(locked && needsKey(status));
    $('.unlock-why').textContent = why(status);
    root.setAttribute('aria-busy', String(busy));
  }

  function take(next, reason) {
    const previous = status;
    status = { ...normaliseStatus(next), unreadable: !!next?.unreadable };
    if (status.locked) justUnlocked = false;
    render();
    onStatus(status, reason, previous);
  }

  async function refresh(reason = 'load') {
    try {
      take(await source.getStatus(), reason);
    } catch {
      if (!status) root.hidden = true;
    }
    return status;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!input.value) {
      showError('Enter your passphrase.');
      input.focus();
      return;
    }
    busy = true;
    render();
    try {
      await source.unlock(input.value);
    } catch (error) {
      busy = false;
      showError(keyErrorText(error, 'unlock your keys'));
      render();
      input.focus();
      input.select();
      return;
    }
    busy = false;
    input.value = '';
    input.dispatchEvent(new root.ownerDocument.defaultView.Event('conceal'));
    showError('');
    justUnlocked = true;
    await refresh('unlock');
  });
  input.addEventListener('input', () => showError(''));
  $('.unlock-forgot')?.addEventListener('click', () => openSettings());

  try {
    source.subscribe?.((next) => take(next, 'external'));
  } catch {
    // Without updates the banner still works; it just won't see a lock made elsewhere until reopened.
  }
  const ready = refresh('load');
  return {
    ready,
    refresh,
    render,
    status: () => status,
    isLocked: () => !!status?.locked,
    focus() {
      render();
      if (!root.hidden && !form.hidden) input.focus();
    },
  };
}
