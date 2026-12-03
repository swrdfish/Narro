import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { setUpKeyStorage } from '../src/key-storage.js';
import {
  KEY_MODES, DEFAULT_KEY_MODE, DEFAULT_IDLE_LOCK_MINUTES, IDLE_LOCK_CHOICES, MIN_PASSPHRASE_LENGTH,
  normaliseStatus, passphraseProblem, keyErrorText, lockStateText, idleLockText,
} from '../src/key-modes.js';

const OPTIONS_HTML = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A vault that keeps its state in memory and records each call. `refuse` makes the next call of
// that name fail with the given error; `hold` keeps the next call of that name waiting.
class FakeVault {
  constructor(status = {}) {
    this.state = { mode: 'remember', locked: false, hasKeys: true, idleLockMinutes: 5, ...status };
    this.passphrase = 'correct horse';
    this.calls = [];
    this.refuse = {};
    this.holds = {};
    this.listeners = new Set();
  }

  /** The next call of `name` waits until the returned function is called. */
  hold(name) {
    let release;
    this.holds[name] = new Promise((resolve) => { release = resolve; });
    return release;
  }

  async run(name, args, change) {
    this.calls.push([name, ...args]);
    const held = this.holds[name];
    if (held) {
      delete this.holds[name];
      await held;
    }
    if (this.refuse[name]) {
      const error = this.refuse[name];
      delete this.refuse[name];
      throw error;
    }
    change?.();
  }

  getStatus() { return Promise.resolve({ ...this.state }); }

  setMode(mode, options) {
    return this.run('setMode', options ? [mode, options] : [mode], () => {
      if (this.state.locked) throw Object.assign(new Error('locked'), { code: 'locked' });
      if (mode === 'passphrase') this.passphrase = options.passphrase;
      this.state.mode = mode;
    });
  }

  unlock(passphrase) {
    return this.run('unlock', [passphrase], () => {
      if (passphrase !== this.passphrase) throw Object.assign(new Error('bad'), { code: 'wrong-passphrase' });
      this.state.locked = false;
    });
  }

  lock() { return this.run('lock', [], () => { this.state.locked = true; }); }

  reset() { return this.run('reset', [], () => { this.state = { ...this.state, mode: 'remember', locked: false, hasKeys: false }; }); }

  setIdleLockMinutes(minutes) { return this.run('setIdleLockMinutes', [minutes], () => { this.state.idleLockMinutes = minutes; }); }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // A change made elsewhere, such as the idle lock in the background.
  external(change) {
    Object.assign(this.state, change);
    for (const listener of this.listeners) listener({ ...this.state });
  }
}

async function setup(vault, options = {}) {
  const dom = new JSDOM(OPTIONS_HTML, { pretendToBeVisual: true });
  const { document } = dom.window;
  if (options.popup) document.body.classList.add('popup');
  const root = document.getElementById('key-storage');
  // The settings page shows its API keys section (options.js draws the tabs; not loaded here).
  root.closest('[role=tabpanel]').hidden = false;
  const statuses = [];
  const storage = setUpKeyStorage(root, vault, { ...options, onStatus: (status, reason, previous) => statuses.push({ status, reason, previous }) });
  await storage.ready;
  const $ = (id) => document.getElementById(id);
  const visible = (id) => {
    for (let el = $(id); el && el !== document.body; el = el.parentElement) if (el.hidden) return false;
    return true;
  };
  const checked = () => document.querySelector('input[name="key-mode"]:checked')?.value;
  const choose = async (mode) => {
    const input = document.querySelector(`input[name="key-mode"][value="${mode}"]`);
    input.checked = true;
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await settle();
  };
  const click = async (id) => {
    $(id).click();
    await settle();
  };
  const type = (id, value) => {
    $(id).value = value;
    $(id).dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };
  const submitUnlock = async () => {
    $('key-unlock').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
  };
  return { dom, document, root, storage, statuses, $, visible, checked, choose, click, type, submitUnlock };
}

// --- The defaults and the words ---------------------------------------------------------------------

test('keys are remembered by default, and Passphrase asks once a session: it locks when the browser closes', () => {
  assert.equal(DEFAULT_KEY_MODE, 'remember');
  assert.equal(DEFAULT_IDLE_LOCK_MINUTES, 0);
  assert.equal(IDLE_LOCK_CHOICES[0], 'Only when the browser closes');
  assert.equal(IDLE_LOCK_CHOICES[5], 'After 5 minutes without use');
  assert.deepEqual(Object.values(KEY_MODES).map((mode) => mode.label), ['Remember', 'Until the browser closes', 'Passphrase']);
  assert.deepEqual(normaliseStatus(undefined), { mode: 'remember', locked: false, hasKeys: false, idleLockMinutes: 0, savedIds: null, lockAt: null });
});

test('a status the vault reports is made safe to draw', () => {
  assert.equal(normaliseStatus({ mode: 'nonsense' }).mode, 'remember');
  assert.equal(normaliseStatus({ mode: '__proto__' }).mode, 'remember');
  assert.equal(normaliseStatus({ mode: 'remember', locked: true }).locked, false, 'only Passphrase mode can be locked');
  assert.equal(normaliseStatus({ mode: 'passphrase', locked: true }).locked, true);
  assert.equal(normaliseStatus({ idleLockMinutes: -3 }).idleLockMinutes, 0);
  assert.equal(normaliseStatus({ idleLockMinutes: 15 }).idleLockMinutes, 15);
  assert.deepEqual(normaliseStatus({ savedIds: ['openai', 3, null] }).savedIds, ['openai'], 'names only');
  assert.equal(normaliseStatus({ savedIds: 'openai' }).savedIds, null);
  assert.equal(normaliseStatus({ lockAt: 1234 }).lockAt, 1234);
  assert.equal(normaliseStatus({ lockAt: null }).lockAt, null);
  assert.equal(normaliseStatus({ lockAt: 'soon' }).lockAt, null);
});

test('the page says the same as key-modes.js', () => {
  const { document } = new JSDOM(OPTIONS_HTML).window;
  for (const [mode, { label, note }] of Object.entries(KEY_MODES)) {
    const card = document.querySelector(`input[name="key-mode"][value="${mode}"]`).closest('label');
    assert.equal(card.querySelector('.key-mode-name').textContent, label);
    assert.equal(card.querySelector('.key-mode-note').textContent, note);
  }
  assert.match(document.getElementById('key-setup-hint').textContent, new RegExp(`At least ${MIN_PASSPHRASE_LENGTH} characters`));
});

test('no field in the key section is saved with the settings', () => {
  const { document } = new JSDOM(OPTIONS_HTML).window;
  const section = document.getElementById('key-storage');
  assert.equal(section.querySelectorAll('[data-key]').length, 0, 'a data-key field would be saved to chrome.storage.local');
  assert.ok(section.hidden, 'hidden until the vault answers');
  assert.equal(section.closest('[role=tabpanel]').id, 'section-keys', 'in the API keys section of the settings page, never in the popup');
  // The idle select is named by its label's span, as the styled dropdowns expect.
  assert.equal(document.getElementById('key-idle').closest('label').querySelector(':scope > span').textContent, 'Lock again');
});

test('a new passphrase needs 8 characters, typed the same twice', () => {
  assert.deepEqual(passphraseProblem('', ''), { field: 'passphrase', text: 'Enter a passphrase.' });
  assert.deepEqual(passphraseProblem('short', 'short'), { field: 'passphrase', text: 'Use at least 8 characters.' });
  assert.deepEqual(passphraseProblem('long enough', 'long enougH'), { field: 'confirmation', text: "The two passphrases don't match." });
  assert.equal(passphraseProblem('long enough', 'long enough'), null);
  assert.equal(passphraseProblem('🔑🔑🔑🔑🔑🔑🔑🔑', '🔑🔑🔑🔑🔑🔑🔑🔑'), null, 'counted in characters');
});

test('vault errors are put into words', () => {
  assert.equal(keyErrorText({ code: 'wrong-passphrase' }, 'unlock your keys'), "That passphrase isn't right.");
  assert.equal(keyErrorText(new Error('disk full'), 'reset your keys'), "Couldn't reset your keys: disk full");
  assert.equal(keyErrorText({}, 'lock your keys'), "Couldn't lock your keys.");
  assert.equal(keyErrorText({ code: 'toString' }, 'lock your keys'), "Couldn't lock your keys.");
  assert.equal(lockStateText({ locked: false, idleLockMinutes: 5 }), 'Unlocked. Locks again after 5 minutes without use.');
  assert.equal(lockStateText({ locked: false, idleLockMinutes: 1 }), 'Unlocked. Locks again after 1 minute without use.');
  assert.equal(lockStateText({ locked: false, idleLockMinutes: 60 }), 'Unlocked. Locks again after 1 hour without use.');
  assert.equal(lockStateText({ locked: false, idleLockMinutes: 0 }), 'Unlocked until the browser closes.');
  assert.match(lockStateText({ locked: true, idleLockMinutes: 5 }), /^Locked\./);
  assert.equal(idleLockText(120), 'After 2 hours without use');
});

// --- Without a vault -----------------------------------------------------------------------------

test("if the vault can't be reached at all, the section stays hidden and nothing counts as locked", async () => {
  const { root, storage } = await setup(null);
  assert.ok(root.hidden);
  assert.equal(storage.isLocked(), false);
});

// --- Choosing a mode --------------------------------------------------------------------------------

test('the page shows the vault\'s mode, with the lock controls only for Passphrase', async () => {
  const { root, checked, visible, statuses } = await setup(new FakeVault());
  assert.equal(root.hidden, false);
  assert.equal(checked(), 'remember');
  assert.equal(visible('key-lock'), false);
  assert.equal(visible('key-setup'), false);
  assert.equal(statuses[0].reason, 'load');
});

test('Remember and Until the browser closes switch at once', async () => {
  const vault = new FakeVault();
  const { choose, checked, $ } = await setup(vault);
  await choose('session');
  assert.deepEqual(vault.calls, [['setMode', 'session']]);
  assert.equal(checked(), 'session');
  assert.equal($('key-status').textContent, 'API keys: Until the browser closes.');
});

test('when the vault refuses a change, the page goes back to what the vault has', async () => {
  const vault = new FakeVault();
  vault.refuse.setMode = new Error('storage is full');
  const { choose, checked, $ } = await setup(vault);
  await choose('session');
  assert.equal(checked(), 'remember', 'drawn from the vault, not the click');
  assert.equal(vault.state.mode, 'remember');
  assert.equal($('key-status').textContent, "Couldn't change how your keys are kept: storage is full");
});

test('choosing Passphrase changes nothing until a passphrase is set', async () => {
  const vault = new FakeVault();
  const { choose, checked, visible, $, click, type, document } = await setup(vault);
  await choose('passphrase');
  assert.deepEqual(vault.calls, [], 'not yet');
  assert.equal(checked(), 'passphrase', 'the choice shows while its panel is open');
  assert.ok(visible('key-setup'));
  assert.equal(document.activeElement, $('key-new'));

  type('key-new', 'correct horse');
  type('key-confirm', 'correct hor');
  await click('key-setup-save');
  assert.deepEqual(vault.calls, []);
  assert.equal($('key-setup-error').textContent, "The two passphrases don't match.");
  assert.equal($('key-setup-error').getAttribute('role'), 'alert');
  assert.equal($('key-confirm').getAttribute('aria-invalid'), 'true');
  assert.equal(document.activeElement, $('key-confirm'));

  type('key-new', 'short');
  type('key-confirm', 'short');
  await click('key-setup-save');
  assert.equal($('key-setup-error').textContent, 'Use at least 8 characters.');
  assert.equal($('key-new').getAttribute('aria-invalid'), 'true');
  assert.equal($('key-confirm').hasAttribute('aria-invalid'), false);

  type('key-new', 'battery staple');
  type('key-confirm', 'battery staple');
  await click('key-setup-save');
  assert.deepEqual(vault.calls, [['setMode', 'passphrase', { passphrase: 'battery staple' }]]);
  assert.equal(visible('key-setup'), false);
  assert.equal($('key-new').value, '', 'the passphrase leaves the page');
  assert.equal($('key-confirm').value, '');
  assert.ok(visible('key-lock'));
  assert.equal($('key-state-text').textContent, 'Unlocked. Locks again after 5 minutes without use.');
  assert.ok(visible('key-lock-now'));
  assert.equal(visible('key-unlock'), false);
});

test('cancelling the passphrase goes back to the mode in use', async () => {
  const vault = new FakeVault({ mode: 'session' });
  const { choose, checked, visible, $, click, type, document, dom } = await setup(vault);
  await choose('passphrase');
  type('key-new', 'something long');
  await click('key-setup-cancel');
  assert.equal(checked(), 'session');
  assert.equal(visible('key-setup'), false);
  assert.equal($('key-new').value, '');
  assert.equal(document.activeElement.value, 'session', 'focus returns to the mode in use');

  await choose('passphrase');
  $('key-new').dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(checked(), 'session', 'Escape cancels too');
  assert.deepEqual(vault.calls, []);
});

test('turning the passphrase off asks first, and only works while unlocked', async () => {
  const vault = new FakeVault({ mode: 'passphrase' });
  const { choose, checked, visible, $, click } = await setup(vault);
  await choose('remember');
  assert.deepEqual(vault.calls, []);
  assert.ok(visible('key-off'));
  assert.match($('key-off-text').textContent, /without a passphrase/);
  await click('key-off-cancel');
  assert.equal(checked(), 'passphrase');

  await choose('session');
  assert.match($('key-off-text').textContent, /forgotten when the browser closes/);
  await click('key-off-confirm');
  assert.deepEqual(vault.calls, [['setMode', 'session']]);
  assert.equal(checked(), 'session');
  assert.equal(visible('key-lock'), false);
});

// --- Locking and unlocking -----------------------------------------------------------------------------

test('while locked, the modes are disabled and the passphrase unlocks', async () => {
  const vault = new FakeVault({ mode: 'passphrase', locked: true });
  const { $, visible, storage, type, submitUnlock, statuses, document } = await setup(vault);
  assert.equal(storage.isLocked(), true);
  assert.equal($('key-modes').disabled, true);
  assert.ok(visible('key-modes-locked'));
  assert.ok(visible('key-unlock'));
  assert.equal(visible('key-lock-now'), false);
  assert.ok(visible('key-forgot'));
  assert.match($('key-state-text').textContent, /^Locked/);

  await submitUnlock();
  assert.deepEqual(vault.calls, [], 'an empty passphrase is not sent');
  assert.equal($('key-unlock-error').textContent, 'Enter your passphrase.');

  type('key-passphrase', 'wrong guess');
  await submitUnlock();
  assert.equal(storage.isLocked(), true, 'a wrong passphrase leaves the keys locked');
  assert.equal($('key-unlock-error').textContent, "That passphrase isn't right.");
  assert.equal($('key-unlock-error').getAttribute('role'), 'alert');
  assert.equal($('key-passphrase').getAttribute('aria-invalid'), 'true');
  assert.equal(document.activeElement, $('key-passphrase'));

  type('key-passphrase', 'correct horse');
  assert.equal($('key-unlock-error').textContent, '', 'typing clears the complaint');
  await submitUnlock();
  assert.equal(storage.isLocked(), false);
  assert.equal($('key-passphrase').value, '', 'the passphrase leaves the page');
  assert.equal($('key-modes').disabled, false);
  assert.equal(visible('key-unlock'), false);
  assert.ok(visible('key-lock-now'));
  assert.equal(document.activeElement, $('key-lock-now'));
  const last = statuses.at(-1);
  assert.equal(last.reason, 'unlock');
  assert.equal(last.previous.locked, true);
  assert.equal(last.status.locked, false);
});

test('Lock now locks, and the unlock form takes the focus', async () => {
  const vault = new FakeVault({ mode: 'passphrase' });
  const { $, click, storage, visible, document, statuses } = await setup(vault);
  await click('key-lock-now');
  assert.deepEqual(vault.calls, [['lock']]);
  assert.equal(storage.isLocked(), true);
  assert.ok(visible('key-unlock'));
  assert.equal(document.activeElement, $('key-passphrase'));
  assert.equal($('key-status').textContent, 'Keys locked.');
  assert.equal(statuses.at(-1).reason, 'lock');
});

test('Lock now pressed while a new lock time is on its way locks once that is done', async () => {
  const vault = new FakeVault({ mode: 'passphrase', idleLockMinutes: 5 });
  const { $, dom, click, storage, root } = await setup(vault);
  const release = vault.hold('setIdleLockMinutes');
  $('key-idle').value = '15';
  $('key-idle').dispatchEvent(new dom.window.Event('change'));
  await settle();
  assert.equal(root.getAttribute('aria-busy'), 'true');
  assert.ok(!$('key-unlocked-actions').hidden, 'Lock now is still shown');
  await click('key-lock-now');
  assert.deepEqual(vault.calls, [['setIdleLockMinutes', 15]], 'nothing more until the time is set');
  release();
  await settle();
  await settle();
  assert.deepEqual(vault.calls, [['setIdleLockMinutes', 15], ['lock']]);
  assert.equal(storage.isLocked(), true);
  assert.equal($('key-status').textContent, 'Keys locked.');
  assert.equal($('key-lock').dataset.locked, 'true');
});

test('Lock now pressed as an unlock shows locks once the unlock is done, and only once', async () => {
  const vault = new FakeVault({ mode: 'passphrase', locked: true });
  const { $, dom, click, type, submitUnlock, storage } = await setup(vault);
  const release = vault.hold('unlock');
  type('key-passphrase', 'correct horse');
  await submitUnlock();
  // The vault has unlocked and says so to its listeners before the unlock call returns.
  vault.external({ locked: false });
  assert.ok(!$('key-unlocked-actions').hidden, 'Lock now shows');
  const said = [];
  new dom.window.MutationObserver(() => said.push($('key-status').textContent))
    .observe($('key-status'), { childList: true, characterData: true, subtree: true });
  await click('key-lock-now');
  await click('key-lock-now');
  release();
  for (let i = 0; i < 4; i++) await settle();
  assert.deepEqual(vault.calls, [['unlock', 'correct horse'], ['lock']], 'both presses, one lock');
  assert.equal(storage.isLocked(), true);
  assert.deepEqual(said, ['Keys unlocked.', 'Keys locked.'], 'said in the order it happened');
});

test('Lock now waiting on a change that the keys locked meanwhile does nothing more', async () => {
  const vault = new FakeVault({ mode: 'passphrase' });
  const { $, dom, click, storage } = await setup(vault);
  const release = vault.hold('setIdleLockMinutes');
  $('key-idle').value = '1';
  $('key-idle').dispatchEvent(new dom.window.Event('change'));
  await settle();
  await click('key-lock-now');
  vault.external({ locked: true }); // the idle lock, from the background
  release();
  for (let i = 0; i < 3; i++) await settle();
  assert.deepEqual(vault.calls, [['setIdleLockMinutes', 1]]);
  assert.equal(storage.isLocked(), true);
});

test('Lock now waiting while the passphrase is turned off does nothing more, and says nothing about locking', async () => {
  const vault = new FakeVault({ mode: 'passphrase' });
  const { $, choose, click, storage } = await setup(vault);
  await choose('remember');
  const release = vault.hold('setMode');
  await click('key-off-confirm');
  await click('key-lock-now'); // still shown while the change is on its way
  release();
  for (let i = 0; i < 4; i++) await settle();
  assert.deepEqual(vault.calls, [['setMode', 'remember']]);
  assert.equal(storage.status().mode, 'remember');
  assert.equal(storage.isLocked(), false);
  assert.equal($('key-status').textContent, 'Passphrase turned off. API keys: Remember.');
});

test('the idle lock time is the vault\'s, and a refused change goes back', async () => {
  const vault = new FakeVault({ mode: 'passphrase', idleLockMinutes: 5 });
  const { $, dom } = await setup(vault);
  const select = $('key-idle');
  assert.equal(select.value, '5');
  assert.deepEqual([...select.options].map((option) => option.value), ['1', '5', '15', '30', '60', '0'], 'shortest first, "only when the browser closes" last');
  select.value = '15';
  select.dispatchEvent(new dom.window.Event('change'));
  await settle();
  assert.deepEqual(vault.calls, [['setIdleLockMinutes', 15]]);
  assert.equal($('key-state-text').textContent, 'Unlocked. Locks again after 15 minutes without use.');
  assert.equal($('key-status').textContent, 'Keys lock after 15 minutes without use.');

  vault.refuse.setIdleLockMinutes = new Error('nope');
  select.value = '0';
  select.dispatchEvent(new dom.window.Event('change'));
  await settle();
  assert.equal(select.value, '15');
});

test('an idle time set elsewhere that isn\'t a choice is kept, not changed', async () => {
  const { $ } = await setup(new FakeVault({ mode: 'passphrase', idleLockMinutes: 10 }));
  assert.equal($('key-idle').value, '10');
  assert.equal($('key-idle').selectedOptions[0].text, 'After 10 minutes without use');
});

test('a lock from elsewhere (the idle lock) shows at once and closes a waiting panel', async () => {
  const vault = new FakeVault({ mode: 'passphrase' });
  const { choose, visible, storage, statuses, checked } = await setup(vault);
  await choose('remember');
  assert.ok(visible('key-off'));
  vault.external({ locked: true });
  assert.equal(storage.isLocked(), true);
  assert.equal(visible('key-off'), false);
  assert.equal(checked(), 'passphrase');
  assert.ok(visible('key-unlock'));
  assert.equal(statuses.at(-1).reason, 'external');
});

// --- Reset ---------------------------------------------------------------------------------------------

test('reset needs the box ticked, deletes once, and goes back to Remember', async () => {
  const vault = new FakeVault({ mode: 'passphrase', locked: true });
  const { $, click, visible, checked, statuses, storage, document } = await setup(vault);
  assert.equal(visible('key-reset'), false);
  await click('key-forgot');
  assert.ok(visible('key-reset'));
  assert.equal(visible('key-forgot'), false);
  assert.equal(document.activeElement, $('key-reset-consent'));
  assert.equal($('key-reset-confirm').disabled, true, 'disabled until consent');
  await click('key-reset-confirm');
  assert.deepEqual(vault.calls, []);

  $('key-reset-consent').click(); // ticks it and fires change
  await settle();
  assert.equal($('key-reset-confirm').disabled, false);
  $('key-reset-consent').click(); // unticked again
  await settle();
  assert.equal($('key-reset-confirm').disabled, true);
  $('key-reset-consent').click();
  await settle();

  await click('key-reset-confirm');
  assert.deepEqual(vault.calls, [['reset']], 'once');
  assert.equal(storage.isLocked(), false);
  assert.equal(checked(), 'remember');
  assert.equal(visible('key-reset'), false);
  assert.equal($('key-reset-consent').checked, false, 'consent is never carried over');
  assert.match($('key-status').textContent, /deleted/);
  assert.equal(statuses.at(-1).reason, 'reset');
});

test('cancelling a reset leaves the box unticked and the keys alone', async () => {
  const vault = new FakeVault({ mode: 'passphrase', locked: true });
  const { $, click, visible, document } = await setup(vault);
  await click('key-forgot');
  $('key-reset-consent').click();
  await settle();
  await click('key-reset-cancel');
  assert.equal(visible('key-reset'), false);
  assert.equal($('key-reset-consent').checked, false);
  assert.equal(document.activeElement, $('key-forgot'));
  assert.deepEqual(vault.calls, []);
});

// --- The popup -------------------------------------------------------------------------------------------

test('the popup shows only the unlock form, only while locked, and only for a voice that needs a key', async () => {
  let needs = true;
  const vault = new FakeVault({ mode: 'passphrase', locked: true });
  let opened = 0;
  const popup = await setup(vault, { popup: true, needsKey: () => needs, openSettings: () => { opened += 1; } });
  assert.equal(popup.root.hidden, false);
  assert.ok(popup.visible('key-unlock'));

  needs = false;
  popup.storage.render();
  assert.equal(popup.root.hidden, true, 'nothing to unlock for an in-browser voice');

  needs = true;
  popup.storage.render();
  await popup.click('key-forgot');
  assert.equal(opened, 1, 'resetting happens on the settings page');
  assert.equal(popup.visible('key-reset'), false);

  popup.type('key-passphrase', 'correct horse');
  await popup.submitUnlock();
  assert.equal(popup.root.hidden, true, 'gone once unlocked');

  const unlocked = await setup(new FakeVault({ mode: 'passphrase' }), { popup: true });
  assert.equal(unlocked.root.hidden, true);
  const remember = await setup(new FakeVault(), { popup: true });
  assert.equal(remember.root.hidden, true);
});

test('a vault that can\'t be read keeps the section hidden and says why', async () => {
  const vault = new FakeVault();
  vault.getStatus = () => Promise.reject(Object.assign(new Error('x'), { code: 'unavailable' }));
  const { root, $ } = await setup(vault);
  assert.equal(root.hidden, true);
  assert.equal($('key-status').textContent, "Narro couldn't reach where it keeps your keys. Try again.");
});
