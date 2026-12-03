import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasSecretFields, STORE_KEY, SESSION_KEY, POLICY_KEY, DEADLINE_KEY } from '../src/secrets.js';
import { openPage, browserProfile, until, wait } from './page-fixture.js';

// The settings page and popup as built, with the real key vault (secrets.js through
// key-vault-adapter.js) over stand-ins for Chrome's storage, the extension's IndexedDB and Web Locks.
// Each test is one Chrome profile; its pages are tabs sharing that profile's storage.
const PASS = 'correct horse battery';

// A page with the helpers these tests use.
async function open(browser, page = 'options.html') {
  const tab = await openPage(page, { profile: browser, hash: page === 'options.html' ? '#voices' : '' });
  const { $, window } = tab;
  const type = (selector, value) => {
    $(selector).value = value;
    $(selector).dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const leave = (selector) => $(selector).dispatchEvent(new window.Event('change', { bubbles: true }));
  const choose = (mode) => {
    const input = $(`input[name="key-mode"][value="${mode}"]`);
    input.checked = true;
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const submit = (selector) => $(selector).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const messages = tab.record.messages;
  const mode = () => $('#key-storage')?.dataset.mode;
  const checked = () => $('input[name="key-mode"]:checked')?.value;
  const locked = () => $('#key-lock')?.dataset.locked === 'true';
  // The settings page is ready once the vault has answered; the popup once openPage says so.
  const ready = () => (page === 'options.html' ? until(() => !!mode(), 'the page to load') : Promise.resolve());
  return { ...tab, type, leave, choose, submit, messages, mode, checked, locked, ready };
}

// Passphrase mode set from the settings page, unlocked.
async function setPassphrase(page) {
  page.choose('passphrase');
  page.$('#key-new').value = PASS;
  page.$('#key-confirm').value = PASS;
  page.$('#key-setup-save').click();
  await until(() => page.mode() === 'passphrase' && !page.locked() && page.$('#key-setup').hidden, 'the passphrase to be set');
}

async function unlock(page) {
  page.$('#key-passphrase').value = PASS;
  page.submit('#key-unlock');
  await until(() => !page.locked(), 'the keys to unlock');
}

test('keys from Narro 1.5 move into the vault and show in their fields, kept the default way', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai', openai: { apiKey: 'sk-legacy-1' } } });
  const page = await open(browser);
  await page.ready();
  await until(() => page.$('#openai-key').value === 'sk-legacy-1', 'the key to show');
  assert.equal(page.$('#key-storage').hidden, false);
  assert.equal(page.checked(), 'remember');
  assert.equal(page.$('#openai-key').disabled, false);
  await until(() => !hasSecretFields(browser.local.data.get('settings')), 'the settings to lose their key');
  assert.doesNotMatch(browser.stored(), /sk-legacy-1/, 'kept encrypted, never in the clear');
  assert.equal(browser.local.data.get(STORE_KEY).mode, 'remember');
  await until(() => page.$$('#saved-keys tr')[0]?.cells[1].textContent === 'Saved', 'API keys to list it');
});

test('a key typed in one tab shows in another, never over a key being typed there', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' } });
  const a = await open(browser);
  const b = await open(browser);
  await Promise.all([a.ready(), b.ready()]);
  a.type('#openai-key', 'sk-from-a');
  await until(() => b.$('#openai-key').value === 'sk-from-a', 'the other tab to show the key');
  assert.doesNotMatch(browser.stored(), /sk-from-a/);

  b.type('#openai-key', 'sk-being-typed-in-b'); // not sent yet
  a.type('#gemini-key', 'g-from-a');
  a.leave('#gemini-key'); // sent at once
  await until(() => b.$('#gemini-key').value === 'g-from-a', 'b to follow a');
  assert.equal(b.$('#openai-key').value, 'sk-being-typed-in-b', 'what b is typing stays');
  await until(() => a.$('#openai-key').value === 'sk-being-typed-in-b', 'b\'s key, once sent, to reach a');
});

test('Until the browser closes: keys are forgotten on restart', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' } });
  const page = await open(browser);
  await page.ready();
  page.type('#openai-key', 'sk-session-only');
  page.leave('#openai-key');
  page.choose('session');
  await until(() => page.mode() === 'session', 'the mode to change');
  assert.equal(browser.local.data.get(STORE_KEY).box, undefined, 'nothing about the keys on disk');
  assert.doesNotMatch(JSON.stringify([...browser.local.data]), /sk-session-only/);
  browser.restart();
  const again = await open(browser);
  await again.ready();
  assert.equal(again.checked(), 'session');
  assert.equal(again.$('#openai-key').value, '');
  assert.equal(again.$('#openai-key').disabled, false, 'and can be entered again');
});

test('Passphrase: set, Lock now (keeping a key typed a moment before), and unlock', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' } });
  const page = await open(browser);
  await page.ready();
  await setPassphrase(page);
  assert.equal(page.$('#key-idle').value, '0', 'by default the keys stay unlocked until the browser closes');
  assert.equal(page.$('#key-state-text').textContent, 'Unlocked until the browser closes.');

  page.type('#openai-key', 'sk-typed-then-locked'); // not sent yet when Lock now is pressed
  page.$('#key-lock-now').click();
  await until(() => page.locked() && page.$('#openai-key').disabled, 'the keys to lock');
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(page.$('#openai-key').placeholder, 'Locked. Unlock your keys under API keys.');
  assert.equal(browser.session.data.has(SESSION_KEY), false);
  assert.doesNotMatch(browser.stored(), /sk-typed-then-locked/);
  assert.deepEqual(browser.local.data.get(STORE_KEY).ids, ['openai'], 'saved before locking');

  await unlock(page);
  await until(() => page.$('#openai-key').value === 'sk-typed-then-locked', 'the key to show again');
  assert.equal(page.$('#openai-key').disabled, false);
  assert.equal(page.$('#openai-key').placeholder, 'sk-…');
});

test('a restart locks the keys; a reset deletes them only once its box is ticked', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' } });
  const first = await open(browser);
  await first.ready();
  first.type('#openai-key', 'sk-to-forget');
  first.leave('#openai-key');
  await setPassphrase(first);

  browser.restart();
  const page = await open(browser);
  await page.ready();
  await until(() => page.locked(), 'the keys to show locked');
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(page.$('#openai-key').disabled, true);

  page.$('#key-forgot').click();
  assert.equal(page.$('#key-reset').hidden, false);
  assert.equal(page.$('#key-reset-confirm').disabled, true, 'not until the box is ticked');
  page.$('#key-reset-confirm').click();
  await wait(50);
  assert.equal(page.mode(), 'passphrase', 'nothing deleted');
  page.$('#key-reset-consent').checked = true;
  page.$('#key-reset-consent').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  page.$('#key-reset-confirm').click();
  await until(() => page.mode() === 'remember' && !page.$('#openai-key').disabled, 'the reset');
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(browser.local.data.get(STORE_KEY).box, null, 'no keys left');
  assert.equal(page.checked(), 'remember');
});

test('switching servers never pairs one server\'s key with another server\'s address', async () => {
  const one = 'http://one.test:8880/v1';
  const two = 'http://two.test:8880/v1';
  const server = (id, baseUrl, apiKey) => ({ id, name: id, baseUrl, model: 'kokoro', voice: 'af_heart', voices: '', apiKey });
  const browser = await browserProfile({ settings: {
    engine: 'localServer',
    localServer: { baseUrl: one, model: 'kokoro', voice: 'af_heart', voices: '', apiKey: 'key-one' },
    localServerProfiles: [server('p1', one, 'key-one'), server('p2', two, 'key-two')],
    activeLocalProfile: 'p1',
  } });
  // Slow storage widens every gap between a switch and the keys being read.
  const get = browser.local.get;
  browser.local.get = async (keys) => {
    await wait(15);
    return get(keys);
  };
  const page = await open(browser);
  await page.ready();
  await until(() => page.$('#local-key').value === 'key-one', 'the first server\'s key');
  for (const id of ['p2', 'p1', 'p2']) {
    page.$('#local-profile').value = id;
    page.$('#local-profile').dispatchEvent(new page.window.Event('change', { bubbles: true }));
    await wait(5);
  }
  await until(() => page.$('#local-key').value === 'key-two', 'the second server\'s key');
  await wait(200);
  const { requests } = page.record;
  const wrong = requests.filter(({ url, auth }) => auth && ((url.startsWith(one) && auth !== 'Bearer key-one') || (url.startsWith(two) && auth !== 'Bearer key-two')));
  assert.deepEqual(wrong, []);
  assert.ok(requests.some(({ url, auth }) => url.startsWith(two) && auth === 'Bearer key-two'), 'the second server is asked with its own key');
});

test('in the popup, a locked cloud voice offers the unlock form; a local server without a key reads anyway', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' } });
  const settingsPage = await open(browser);
  await settingsPage.ready();
  settingsPage.type('#openai-key', 'sk-popup');
  settingsPage.leave('#openai-key');
  await setPassphrase(settingsPage);
  browser.restart();

  const popup = await open(browser, 'popup.html');
  const banner = popup.$('#unlock');
  const passphrase = () => banner.querySelector('input[type=password]');
  await until(() => !banner.hidden, 'the unlock form');
  popup.$('#read').click();
  await wait(30);
  assert.equal(popup.messages.filter((m) => m.type === 'start-reading').length, 0);
  assert.equal(popup.$('#status').textContent, 'Unlock your API keys to read with this voice.');
  assert.equal(popup.document.activeElement, passphrase());

  // The engine is chosen on the settings page (the popup has no engine list): a local server, whose
  // key isn't saved.
  const reopened = await open(browser);
  await reopened.ready();
  reopened.$('.card[data-engine="localServer"]').click();
  await until(() => banner.hidden, 'the unlock form to go: this server has no key');
  popup.$('#read').click();
  await until(() => popup.messages.some((m) => m.type === 'start-reading'), 'reading to start'); // and the popup closes
  assert.equal(popup.record.closed, 1);

  await browser.local.set({ settings: { ...browser.local.data.get('settings'), engine: 'openai' } });
  const next = await open(browser, 'popup.html');
  const nextBanner = next.$('#unlock');
  await until(() => !nextBanner.hidden && !!nextBanner.querySelector('form:not([hidden])'), 'the unlock form again');
  nextBanner.querySelector('input[type=password]').value = PASS;
  next.submit('#unlock form');
  // A storage notification can redraw the unlocked state before the submit handler finishes.
  await until(() => next.$('#status').textContent === 'Keys unlocked.', 'the popup to announce the unlock');
  assert.equal(nextBanner.querySelector('form').hidden, true, 'the form goes');
  assert.match(nextBanner.textContent, /Keys unlocked\./);
  assert.equal(next.document.activeElement, next.$('#read'));
  // The key typed on the settings page is there to read with.
  assert.equal(await browser.keyStore.get('openai'), 'sk-popup');
  next.$('#read').click();
  await until(() => next.messages.some((m) => m.type === 'start-reading'), 'reading to start with the key');
});

test('the idle lock: chosen on the page, and once run out the page shows the keys locked', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' } });
  const page = await open(browser);
  await page.ready();
  page.type('#openai-key', 'sk-idle');
  page.leave('#openai-key');
  await setPassphrase(page);
  page.$('#key-idle').value = '1';
  page.$('#key-idle').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await until(() => browser.local.data.get(POLICY_KEY)?.idleLockMinutes === 1, 'the idle time to be kept');
  // The settings write completes before the page reads the vault again and redraws its status.
  await until(() => page.$('#key-state-text').textContent === 'Unlocked. Locks again after 1 minute without use.', 'the updated lock time to appear');
  const deadline = browser.session.data.get(DEADLINE_KEY);
  assert.ok(Math.abs(deadline.at - (Date.now() + 60_000)) < 5000, 'a minute from now');

  // A minute passes without use; then anything that makes the page look finds the keys locked.
  browser.session.data.set(DEADLINE_KEY, { ...deadline, at: Date.now() - 1 });
  await browser.local.set({ [POLICY_KEY]: { v: 1, idleLockMinutes: 1 } });
  await until(() => page.locked() && page.$('#openai-key').disabled, 'the page to show the keys locked');
  assert.equal(page.$('#openai-key').value, '');
  await until(() => !browser.session.data.has(SESSION_KEY), 'the unlocked key to be removed');
});

test('a passphrase shown while typing is hidden again once used, so the next one isn\'t shown', async () => {
  const browser = await browserProfile({ settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, passphrase: PASS });
  const page = await open(browser);
  await page.ready();
  await until(() => page.locked(), 'the keys to show locked');
  const input = page.$('#key-passphrase');
  const reveal = input.nextElementSibling;
  assert.equal(reveal.getAttribute('aria-label'), 'Show passphrase', 'named for what it shows');
  reveal.click();
  assert.equal(input.type, 'text');
  await unlock(page);
  // Emptied and hidden once the unlock has finished (the vault may say "unlocked" a moment before).
  await until(() => input.value === '', 'the passphrase to be emptied', 3000);
  assert.equal(input.type, 'password');
  assert.equal(reveal.getAttribute('aria-label'), 'Show passphrase');

  // The same for a new passphrase left on show when its panel is cancelled.
  const fresh = await open(await browserProfile({ settings: { engine: 'openai' } }));
  await fresh.ready();
  fresh.choose('passphrase');
  await until(() => !fresh.$('#key-setup').hidden, 'the passphrase panel');
  fresh.$('#key-new').nextElementSibling.click();
  assert.equal(fresh.$('#key-new').type, 'text');
  fresh.$('#key-setup-cancel').click();
  await wait();
  assert.equal(fresh.$('#key-new').type, 'password');
});
