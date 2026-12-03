import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, until, wait } from './page-fixture.js';
import { serverCost, setServerCost } from '../src/local-profiles.js';

// The settings page's Cost for a saved server (local-profiles.js): Unknown, Free or Paid, said on
// this computer for the server as it is now. Every page is a tab of one Chrome profile
// (page-fixture.js); the popup and other tabs change the same storage.
const SAVE_DELAY = 300; // saves wait 250 ms for more edits

// Waits until `check()` resolves true (an async check, such as reading storage).
async function eventually(check, what, timeout = 8000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await wait(10);
  }
}

const ONE = 'http://one.test:8880/v1';
const TWO = 'http://two.test:8880/v1';
const server = (id, baseUrl, cost) => {
  const profile = { id, name: id, baseUrl, model: 'kokoro', voice: 'af_heart', voices: '' };
  if (cost) setServerCost(profile, cost);
  return profile;
};
const servers = (p1Cost, p2Cost, engine = 'kokoro') => ({
  engine, // the server's fields are on the page whatever the engine
  localServer: { baseUrl: ONE, model: 'kokoro', voice: 'af_heart', voices: '' },
  localServerProfiles: [server('p1', ONE, p1Cost), server('p2', TWO, p2Cost)],
  activeLocalProfile: 'p1',
});

async function open(profile) {
  const page = await openPage('options.html', { profile, hash: '#voices' });
  const choose = (value) => {
    page.$('#local-cost').value = value;
    page.$('#local-cost').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  };
  const useServer = (id) => {
    page.$('#local-profile').value = id;
    page.$('#local-profile').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  };
  const costOf = async (id) => {
    const saved = (await page.stored()).localServerProfiles.find((p) => p.id === id);
    return [saved?.cost, saved?.costAt];
  };
  await until(() => page.$('#local-profile').options.length > 0, 'the saved servers to show');
  return { ...page, choose, useServer, costOf, status: () => page.$('#local-cost-status').textContent };
}

test('Cost: Unknown by default; Free and Paid are saved for the server in use, and Unknown stores nothing', async () => {
  const profile = await browserProfile({ settings: servers() });
  const page = await open(profile);
  assert.equal(page.$('#local-cost').value, 'unknown');
  assert.deepEqual([...page.$('#local-cost').options].map((o) => o.textContent), ['Unknown', 'Free', 'Paid']);
  assert.match(page.$('#local-cost-note').textContent, /Free holds only for this address/);
  page.choose('free');
  await wait(SAVE_DELAY);
  assert.deepEqual(await page.costOf('p1'), ['free', ONE]);
  assert.equal(serverCost(await page.stored()), 'free');
  page.choose('paid');
  await wait(SAVE_DELAY);
  assert.deepEqual(await page.costOf('p1'), ['paid', undefined]);
  page.choose('unknown');
  await wait(SAVE_DELAY);
  const saved = (await page.stored()).localServerProfiles.find((p) => p.id === 'p1');
  assert.equal(Object.hasOwn(saved, 'cost') || Object.hasOwn(saved, 'costAt'), false);
  assert.deepEqual(await page.costOf('p2'), [undefined, undefined], 'only the server in use');
});

test('Cost: an address changed on the page takes Free with it, says so, and is saved Unknown; Paid stays', async () => {
  const profile = await browserProfile({ settings: servers('free', 'paid') });
  const page = await open(profile);
  assert.equal(page.$('#local-cost').value, 'free');
  page.$('[data-key="localServer.baseUrl"]').focus();
  page.input(page.$('[data-key="localServer.baseUrl"]'), 'http://one.test:8881/v1');
  assert.equal(page.$('#local-cost').value, 'unknown', 'at once');
  assert.match(page.status(), /^The address changed, so this server's cost is Unknown again\./);
  await wait(SAVE_DELAY);
  assert.deepEqual(await page.costOf('p1'), [undefined, undefined]);
  // Typing the old address back doesn't bring it back: it's said again, or not at all.
  page.input(page.$('[data-key="localServer.baseUrl"]'), ONE);
  await wait(SAVE_DELAY);
  assert.equal(page.$('#local-cost').value, 'unknown');
  // A paid server keeps Paid when its address changes.
  page.useServer('p2');
  await until(() => page.$('#local-cost').value === 'paid', 'p2 to show Paid');
  assert.equal(page.status(), '', 'a note about another server is cleared');
  page.$('[data-key="localServer.baseUrl"]').focus();
  page.input(page.$('[data-key="localServer.baseUrl"]'), 'http://two.test:8881/v1');
  await wait(SAVE_DELAY);
  assert.deepEqual(await page.costOf('p2'), ['paid', undefined]);
  assert.equal(page.status(), '');
});

test('Cost: each saved server shows its own, switched here or in the popup; a server added starts Unknown; deleting shows the next', async () => {
  const profile = await browserProfile({ settings: servers('free', 'paid', 'localServer') });
  const page = await open(profile);
  page.useServer('p2');
  await until(() => page.$('#local-cost').value === 'paid', 'p2');
  page.useServer('p1');
  await until(() => page.$('#local-cost').value === 'free', 'p1');
  // The popup switches: the page follows, and the switch keeps every server's cost.
  const popup = await openPage('popup.html', { profile });
  await until(() => !popup.$('#server-field').hidden, 'the popup\'s server list');
  popup.$('#server').value = 'p2';
  popup.$('#server').dispatchEvent(new popup.window.Event('change', { bubbles: true }));
  await until(() => page.$('#local-cost').value === 'paid', 'the page to follow the popup');
  popup.$('#server').value = 'p1';
  popup.$('#server').dispatchEvent(new popup.window.Event('change', { bubbles: true }));
  await until(() => page.$('#local-cost').value === 'free', 'and back');
  assert.deepEqual([await page.costOf('p1'), await page.costOf('p2')], [['free', ONE], ['paid', undefined]]);
  // Add server: a copy of p1, Unknown until said.
  page.$('#local-add').click();
  await eventually(async () => (await page.stored()).localServerProfiles.length === 3, 'the server to be added');
  const added = (await page.stored()).localServerProfiles.find((p) => !['p1', 'p2'].includes(p.id));
  assert.deepEqual([added.cost, added.costAt], [undefined, undefined]);
  assert.equal(page.$('#local-cost').value, 'unknown');
  // Deleting it shows the server in use after it, with its own cost.
  page.$('#local-delete').click();
  await eventually(async () => (await page.stored()).localServerProfiles.length === 2, 'the server to be deleted');
  assert.equal(page.$('#local-cost').value, 'free', 'p1 again');
});

test('Cost: Free can\'t be said of a server without an http(s) address', async () => {
  const profile = await browserProfile({ settings: servers() });
  const page = await open(profile);
  page.$('[data-key="localServer.baseUrl"]').focus();
  page.input(page.$('[data-key="localServer.baseUrl"]'), 'not an address');
  page.choose('free');
  assert.equal(page.$('#local-cost').value, 'unknown');
  assert.match(page.status(), /^Enter the server's address, starting with http:\/\/ or https:\/\/, before marking it free\./);
  assert.equal(page.$('#local-cost-status').classList.contains('error'), true);
  await wait(SAVE_DELAY);
  assert.deepEqual(await page.costOf('p1'), [undefined, undefined]);
});

test('Cost: marked Free while another tab moves the server, before the choice is saved: Unknown, and the page says why', async () => {
  const profile = await browserProfile({ settings: servers() });
  const a = await open(profile);
  const b = await open(profile);
  a.choose('free'); // waits 250 ms to be saved
  // Meanwhile a restore or Chrome sync moves it (settings.js: under the settings lock, as they do).
  await profile.keyStore.writeSettingsAndKeys((s) => ({
    settings: { ...s, localServer: { ...s.localServer, baseUrl: 'http://moved.test:8880/v1' }, localServerProfiles: s.localServerProfiles.map((p) => (p.id === 'p1' ? { ...p, baseUrl: 'http://moved.test:8880/v1' } : p)) },
  }));
  await wait(SAVE_DELAY + 100);
  assert.deepEqual(await a.costOf('p1'), [undefined, undefined], 'free was said of the old address');
  assert.equal(serverCost(await a.stored()), 'unknown');
  assert.equal(a.$('#local-cost').value, 'unknown');
  assert.match(a.status(), /^This server's address changed elsewhere, so its cost is Unknown again\./);
  assert.equal(b.$('#local-cost').value, 'unknown', 'the other tab too');
  // Said again for the new address, from the other tab: both show it.
  b.choose('free');
  await until(() => a.$('#local-cost').value === 'free', 'the first tab to follow');
  assert.deepEqual(await a.costOf('p1'), ['free', 'http://moved.test:8880/v1']);
});
