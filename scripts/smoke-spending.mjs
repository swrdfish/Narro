// The monthly spending limit in Chrome for Testing, end to end, with loopback servers only. Saved
// servers marked paid stand in for paid voices (spending.js paidVoice holds them back like a cloud
// voice), and one marked free for a free backup voice; the month's spending is written into storage.
// No real provider, key or account, and a temporary browser profile.
//
// 1. Under the limit (the positive control): the main voice reads, prefetching included, and its
//    clips are counted.
// 2. At the limit, set to switch to a free fallback voice: no request reaches the main voice or the
//    paid backup (prefetch included); the free backup reads to the end, and the player says why.
// 3. At the limit, set to stop: no request reaches any paid voice, no backup reads, and the player's
//    card offers Usage & spend, which opens the settings at that section.
// 4. Previews: at the limit, one a paid voice would make is refused before any request, and the
//    month's notice is left for reading; under it, the same preview is made.
// Every request the offscreen document makes is watched too (CDP), so nothing else is contacted.
//
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-spending.mjs [dist]
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';
import { setServerCost } from '../src/local-profiles.js';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || 'dist');

const ARTICLE = ['The river bent twice before it reached the old mill.', 'A heron stood in the shallows and did not move.',
  'Further down, the water ran fast over the stones.', 'By evening the mill wheel had stopped turning.'];
const page = `<!doctype html><meta charset="utf-8"><title>Mill</title><article><h1>The Mill</h1>${ARTICLE.map((s) => `<p>${s}</p>`).join('')}</article>`;
const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page));
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const siteUrl = `http://127.0.0.1:${site.address().port}/mill.html`;

const main = await startMockServer();
const paidBackup = await startMockServer();
const freeBackup = await startMockServer();
const copy = await mkdtemp(join(tmpdir(), 'narro-smoke-'));
let browser;
const until = async (what, check, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const posts = (server) => server.requests.filter((r) => r.method === 'POST' && r.path === '/v1/audio/speech');
const loopback = new Set([main.url, paidBackup.url, freeBackup.url].map((url) => new URL(url).origin));

try {
  await cp(dist, copy, { recursive: true });
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));

  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  const id = await browser.installExtension(copy);

  // Every request from the offscreen document, whenever it is (re)made.
  const offscreenRequests = [];
  const watched = new WeakSet();
  const watch = async (target) => {
    if (watched.has(target) || !target.url().endsWith('/offscreen.html')) return;
    watched.add(target);
    const session = await target.createCDPSession();
    session.on('Network.requestWillBeSent', ({ request }) => offscreenRequests.push(request.url));
    await session.send('Network.enable');
  };
  browser.on('targetcreated', (target) => watch(target).catch(() => {}));
  browser.on('targetchanged', (target) => watch(target).catch(() => {}));

  const settingsPage = await browser.newPage();
  await settingsPage.goto(`chrome-extension://${id}/manifest.json`);
  // What each server costs, as the settings page's Cost says it: "free" for that server's endpoint.
  const server = (sid, name, baseUrl, cost, voice = 'af_heart') => {
    const profile = { id: sid, name, baseUrl, model: 'kokoro', voices: '', voice };
    assert.ok(setServerCost(profile, cost), `cost ${cost}`);
    return profile;
  };
  const target = (profile) => ({ engine: 'localServer', profile, options: { model: 'kokoro', voice: 'af_heart' } });
  // Each step reads with another of the main server's voices, so no clip comes from the clip cache
  // (a clip played again is already paid for, and is never held back).
  const settingsWith = (budget, voice = 'af_heart') => ({
    engine: 'localServer',
    localServer: { baseUrl: main.url, model: 'kokoro', voices: '', voice },
    localServerProfiles: [
      server('main', 'Desk', main.url, 'paid', voice),
      server('paidb', 'Studio', paidBackup.url, 'paid'),
      server('freeb', 'Garage', freeBackup.url, 'free'),
    ],
    activeLocalProfile: 'main',
    fallbacks: [target('paidb'), target('freeb')],
    // Agreed in advance to paid backups, so only the limit can keep the paid one from reading.
    fallbackPrefs: { askPaid: false, goBack: 'paragraph', notify: true },
    budget: { monthlyLimit: 1, warnAt: 0.8, ...budget },
  });
  const save = (settings) => settingsPage.evaluate((settings) => chrome.storage.local.set({ settings }), settings);
  // This month's spending: $2 on a priced cloud voice, today (local time), over a $1 limit.
  const spend = (micros) => settingsPage.evaluate((micros) => {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const bucket = { clips: 1, failed: 0, attempts: 1, chars: 900, ms: 60_000, lostMs: 0, estimatedMs: 0, heardMs: 0, micros, unpricedMs: 0, estimatedPriceMs: 0 };
    return chrome.storage.local.set({ usage: { format: 1, days: { [day]: { 'gemini|gemini-3.8-flash-tts': bucket } }, recent: [] } });
  }, micros);
  await save(settingsWith({ whenReached: 'fallback' }));

  const article = await browser.newPage();
  await article.goto(siteUrl);
  const tabId = await settingsPage.evaluate((url) => chrome.tabs.query({ url }).then(([tab]) => tab.id), siteUrl);
  const control = (mode) => settingsPage.evaluate((tabId, mode) => chrome.runtime.sendMessage({ type: 'start-reading', tabId, mode }), tabId, mode);
  // The player's closed shadow root, as DevTools sees it.
  const cdp = await article.createCDPSession();
  const tree = async () => (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })).root;
  const text = (node) => (node.nodeType === 3 ? node.nodeValue : [...(node.children || []), ...(node.shadowRoots || [])].map(text).join(''));
  const attr = (node, name) => (node.attributes?.includes(name) ? node.attributes[node.attributes.indexOf(name) + 1] : undefined);
  const find = (node, test) => {
    if (node.nodeType === 1 && test(node)) return node;
    for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
      const found = find(child, test);
      if (found) return found;
    }
    return null;
  };
  const info = async () => {
    const box = find(await tree(), (n) => (attr(n, 'class') || '').split(' ').includes('info'));
    return box ? { text: text(box).trim(), error: (attr(box, 'class') || '').split(' ').includes('error') } : null;
  };
  const finished = () => until('the reading to finish', async () => {
    const now = await info();
    return now?.error || now?.text === 'Finished' ? now : null;
  }, 30000);
  const stopped = async () => {
    await control('stop');
    await until('the reading to stop', async () => !(await settingsPage.evaluate(() => chrome.storage.session.get('readingSpeech'))).readingSpeech);
    await sleep(300);
  };
  const counts = () => ({ main: posts(main).length, paid: posts(paidBackup).length, free: posts(freeBackup).length });

  // 1. Under the limit: the paid main voice reads, prefetch and all, and its clips are counted.
  await control('toggle');
  const end1 = await finished();
  assert.deepEqual(end1, { text: 'Finished', error: false });
  const under = counts();
  console.log('under the limit:', JSON.stringify(under), 'main voice asked for', JSON.stringify(posts(main).map((r) => r.input)));
  assert.ok(under.main >= 2, 'the main voice made the clips, ahead of time too');
  assert.deepEqual([under.paid, under.free], [0, 0]);
  const counted = await until('the clips to be counted', async () => {
    const { usage } = await settingsPage.evaluate(() => chrome.storage.local.get('usage'));
    const buckets = Object.values(usage?.days || {}).flatMap((day) => Object.entries(day));
    return buckets.find(([key, bucket]) => key.startsWith('localServer|') && bucket.clips >= under.main)?.[1];
  });
  console.log('counted for the server:', JSON.stringify({ clips: counted.clips, ms: counted.ms, unpricedMs: counted.unpricedMs }));
  await stopped();

  // 2. At the limit, set to switch to a free fallback: nothing to the paid voices, the free one reads.
  await spend(2_000_000);
  await save(settingsWith({ whenReached: 'fallback' }, 'af_sky'));
  const before2 = counts();
  // What the player says, in order (each change once): the main voice is tried again at each
  // paragraph (goBack 'paragraph'), and each time the limit holds it back before any request.
  const seen = [];
  await control('toggle');
  const end2 = await until('the free backup to read to the end', async () => {
    const now = await info();
    if (now?.text && now.text !== seen.at(-1)) seen.push(now.text);
    return now?.error || now?.text === 'Finished' ? now : null;
  }, 30000);
  const at2 = counts();
  console.log('at the limit, fallback mode:', JSON.stringify({ before: before2, after: at2 }), 'player said:', JSON.stringify(seen));
  assert.deepEqual(end2, { text: 'Finished', error: false });
  assert.equal(at2.main, before2.main, 'no request to the paid main voice, prefetch included');
  assert.equal(at2.paid, before2.paid, 'no request to the paid backup');
  assert.ok(at2.free > before2.free, 'the free backup read');
  assert.ok(posts(freeBackup).some((r) => r.input?.includes(ARTICLE.at(-1))), 'to the end');
  assert.equal(seen.filter((t) => t === "This month's spending limit is reached, so Narro switched to Garage").length, 1,
    'the player says why, once: the backup reads to the end rather than handing back at each paragraph');
  await stopped();

  // 3. At the limit, set to stop: nothing to any paid voice, no backup, and a card for Usage & spend.
  await save(settingsWith({ whenReached: 'stop' }, 'am_adam'));
  const before3 = counts();
  await control('toggle');
  const seen3 = new Set();
  const end3 = await until('the limit to stop the reading', async () => {
    const now = await info();
    if (now?.text) seen3.add(now.text);
    return now?.error || /spending limit/.test(now?.text || '') ? now : null;
  }).catch((error) => { throw new Error(`${error.message}; the player said ${JSON.stringify([...seen3])}`); });
  await sleep(1500); // anything about to be sent would be by now
  const at3 = counts();
  console.log('at the limit, stop mode:', JSON.stringify({ before: before3, after: at3 }), 'player:', JSON.stringify(end3));
  assert.deepEqual(at3, before3, 'no request to any voice');
  assert.equal(end3.text, "This month's spending limit is reached");
  const button = find(await tree(), (n) => n.nodeName === 'BUTTON' && attr(n, 'data-action') === 'usage-settings');
  assert.ok(button, 'the card offers Usage & spend');
  assert.equal(text(button).trim(), 'Open Usage & spend');
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: button.backendNodeId });
  await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click(); }' });
  const opened = await until('the settings to open at Usage & spend', async () => (await browser.pages()).find((p) => p.url().endsWith('/options.html#usage')));
  const tab = await until('the Usage & spend tab', () => opened.evaluate(() => {
    const selected = document.querySelector('[role="tab"][aria-selected="true"]');
    const panel = document.getElementById('section-usage');
    return selected && panel && !panel.hidden ? selected.textContent.trim() : null;
  }).catch(() => null));
  console.log('the card opened:', opened.url().replace(id, '<id>'), 'with the tab', JSON.stringify(tab));
  assert.equal(tab, 'Usage & spend');
  await opened.close();
  await stopped();

  // 4. Previews of a paid voice: refused at the limit before any request, made under it.
  const preview = (voice) => settingsPage.evaluate((target) => chrome.runtime.sendMessage({ type: 'preview', trigger: 'explicit', target }),
    { engine: 'localServer', profile: 'paidb', options: { model: 'kokoro', voice } });
  await save(settingsWith({ whenReached: 'warn' }));
  await settingsPage.evaluate(() => chrome.storage.session.remove('budgetTold'));
  await save(settingsWith({ whenReached: 'stop' }));
  const before4 = counts();
  const refused = await preview('am_adam');
  console.log('preview at the limit:', JSON.stringify(refused));
  assert.equal(refused.code, 'budget-reached');
  assert.deepEqual(counts(), before4, 'no request for the preview');
  const told = await settingsPage.evaluate(() => chrome.storage.session.get('budgetTold'));
  assert.equal(told.budgetTold, undefined, "the month's notice is left for reading");
  const unclassified = settingsWith({ whenReached: 'stop' });
  delete unclassified.localServerProfiles.find((profile) => profile.id === 'paidb').cost;
  await save(unclassified);
  const unknown = await preview('am_adam');
  assert.equal(unknown.code, 'budget-reached', 'a server with no price declaration is held at the limit');
  assert.deepEqual(counts(), before4, 'an unknown-cost preview sends zero speech requests');
  await spend(0);
  const made = await preview('am_adam');
  console.log('preview under the limit:', JSON.stringify(made));
  assert.equal(posts(paidBackup).length, before4.paid + 1, 'the preview was made');
  assert.ok(!made.error, 'and played');

  // Nothing but the loopback servers (and the extension itself) was contacted from the offscreen document.
  const elsewhere = offscreenRequests.filter((url) => !url.startsWith('chrome-extension://') && !url.startsWith('blob:') && !url.startsWith('data:') && !loopback.has(new URL(url).origin));
  console.log(`offscreen requests watched: ${offscreenRequests.length}, to anywhere else: ${JSON.stringify(elsewhere)}`);
  assert.ok(offscreenRequests.length > 0, 'the offscreen document was watched');
  assert.deepEqual(elsewhere, []);
  console.log('PASS: under the limit the paid voice read and was counted; at it, nothing reached a paid voice (prefetch and preview included), a free backup read on in fallback mode, stop mode stopped with a card that opens Usage & spend, and a preview kept the notice for reading.');
} finally {
  try { await browser?.close(); } finally {
    await Promise.all([main.close(), paidBackup.close(), freeBackup.close(), new Promise((done) => site.close(done))]);
    await rm(copy, { recursive: true, force: true });
  }
}
