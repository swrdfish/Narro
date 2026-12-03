import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyVaultAdapter, keyVaultAdapter } from '../src/key-vault-adapter.js';
import { createSecretStore, inProcessLocks, STORE_KEY, SESSION_KEY, profileSecretId } from '../src/secrets.js';
import { storageArea, combinedOnChanged, memoryDeviceKeys, fakeClock } from './fake-chrome.js';

const PASS = 'correct horse battery';
const MINUTE = 60_000;
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

// The real key store over stand-in storage, a clock the test moves, and a page timer the test fires.
function setup() {
  const local = storageArea('local');
  const session = storageArea('session');
  const clock = fakeClock();
  const store = createSecretStore({
    local, session, deviceKeys: memoryDeviceKeys(), locks: inProcessLocks(), onChanged: combinedOnChanged(local, session),
    now: clock.now, wake: clock.wake, kdf: { defaultIterations: 2000, minIterations: 1000 },
  });
  const timers = [];
  const adapter = createKeyVaultAdapter(store, {
    now: clock.now,
    setTimer: (fn, ms) => {
      const timer = { fn, at: clock.now() + ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      if (timer) timer.cleared = true;
    },
  });
  const pending = () => timers.filter((timer) => !timer.cleared);
  return { local, session, clock, store, adapter, pending };
}

test('Narro\'s pages get a vault: the adapter is connected', async () => {
  const vault = await keyVaultAdapter();
  assert.ok(vault);
  for (const method of ['getStatus', 'setMode', 'unlock', 'lock', 'reset', 'setIdleLockMinutes', 'subscribe']) assert.equal(typeof vault[method], 'function', method);
});

test('the status is the store\'s, and never holds a key', async () => {
  const { store, adapter } = setup();
  assert.deepEqual(await adapter.getStatus(), { mode: 'remember', locked: false, hasKeys: false, idleLockMinutes: 0, savedIds: [], lockAt: null });
  await store.set('openai', 'sk-secret-1');
  await store.set(profileSecretId('p1'), 'local-secret');
  await adapter.setMode('passphrase', { passphrase: PASS });
  await adapter.lock();
  const status = await adapter.getStatus();
  assert.deepEqual(status, { mode: 'passphrase', locked: true, hasKeys: true, idleLockMinutes: 0, savedIds: ['openai', 'profile:p1'], lockAt: null });
  assert.doesNotMatch(JSON.stringify(status), /secret/);
});

test('each mode works through the adapter, and the keys move with it', async () => {
  const { store, adapter, session } = setup();
  await store.set('openai', 'sk-1');
  await adapter.setMode('session');
  assert.equal((await adapter.getStatus()).mode, 'session');
  assert.equal(await store.get('openai'), 'sk-1');
  await adapter.setMode('passphrase', { passphrase: PASS });
  assert.deepEqual([(await adapter.getStatus()).mode, (await adapter.getStatus()).locked], ['passphrase', false]);
  await adapter.lock();
  await assert.rejects(store.get('openai'), { code: 'locked' });
  await adapter.unlock(PASS);
  assert.equal(await store.get('openai'), 'sk-1');
  await adapter.setMode('remember');
  session.clear();
  assert.equal(await store.get('openai'), 'sk-1', 'remembered through a restart');
});

test('refusals carry the codes the page puts into words', async () => {
  const { adapter } = setup();
  await assert.rejects(adapter.setMode('passphrase', { passphrase: 'short' }), { code: 'weak-passphrase' });
  await adapter.setMode('passphrase', { passphrase: PASS });
  await adapter.lock();
  await assert.rejects(adapter.unlock('not the passphrase'), { code: 'wrong-passphrase' });
  await assert.rejects(adapter.unlock('short'), { code: 'wrong-passphrase' }, 'too short to be one is simply not the passphrase');
  await assert.rejects(adapter.setMode('remember'), { code: 'locked' });
  await assert.rejects(adapter.setIdleLockMinutes(-1), RangeError);
});

test('keys that can\'t be opened: passphrase ones show as locked, so a reset is in reach', async () => {
  const { adapter, local } = setup();
  await adapter.setMode('passphrase', { passphrase: PASS });
  const saved = local.data.get(STORE_KEY);
  local.data.set(STORE_KEY, { ...saved, box: { ...saved.box, ct: btoa('damaged') } });
  assert.equal((await adapter.getStatus()).locked, true);
  await adapter.reset();
  assert.deepEqual(await adapter.getStatus(), { mode: 'remember', locked: false, hasKeys: false, idleLockMinutes: 0, savedIds: [], lockAt: null });

  local.data.set(STORE_KEY, { v: 99, mode: 'remember' });
  await assert.rejects(adapter.getStatus(), { code: 'unreadable' }, 'saved by a newer Narro: nothing is drawn from it');
});

test('a change anywhere reaches the page once; an unsubscribed page hears nothing', async () => {
  const { store, adapter } = setup();
  const seen = [];
  const stop = adapter.subscribe((status) => seen.push(status));
  await store.set('openai', 'sk-1');
  await store.set('gemini', 'g-1');
  await settled();
  assert.ok(seen.length >= 1 && seen.length <= 2, 'a burst of changes is told at most once more');
  assert.deepEqual(seen.at(-1).savedIds, ['gemini', 'openai']);
  stop();
  const before = seen.length;
  await store.set('openrouter', 'o-1');
  await settled();
  assert.equal(seen.length, before);
});

test('the page looks again when the idle lock is due, and sees the keys lock', async () => {
  const { adapter, clock, pending, session } = setup();
  const seen = [];
  adapter.subscribe((status) => seen.push(status));
  await adapter.setMode('passphrase', { passphrase: PASS });
  await adapter.setIdleLockMinutes(1);
  const status = await adapter.getStatus();
  assert.equal(status.lockAt, clock.now() + MINUTE);
  const [timer] = pending();
  assert.ok(timer, 'a timer for when the lock is due');
  assert.equal(timer.at, status.lockAt + 250);

  for (let i = 0; i < 5; i++) await adapter.getStatus();
  assert.equal((await adapter.getStatus()).lockAt, status.lockAt, 'looking never starts the time again');

  clock.advance(MINUTE + 250);
  await timer.fn();
  await settled();
  assert.equal(seen.at(-1).locked, true, 'the page shows the keys locked');
  assert.equal(session.data.has(SESSION_KEY), false, 'and the unlocked key is gone');
  assert.equal(pending().length, 0, 'nothing to wait for while locked');
});

test('with the default idle time, no timer runs', async () => {
  const { adapter, pending } = setup();
  adapter.subscribe(() => {});
  await adapter.setMode('passphrase', { passphrase: PASS });
  const status = await adapter.getStatus();
  assert.deepEqual([status.idleLockMinutes, status.lockAt], [0, null]);
  assert.equal(pending().length, 0);
});
