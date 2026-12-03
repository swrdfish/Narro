// The on-page player in a real Chrome: the position bar, moving and minimising, the popup's jump to
// a paragraph (by message, and by a click on the popup's own bar while the tab reads), and a failed
// voice's card with its bug report. Run against a built checkout:
//
//   CHROME_FOR_TESTING=/path/to/chrome node scripts/smoke-player.mjs [dist] [screenshot folder]
//
// Puppeteer makes a temporary browser profile. Only a synthetic article and the loopback mock
// speech server are used; every other host name fails to resolve, so nothing leaves this computer.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const extensionPath = resolve(process.argv[2] || 'dist');
const shots = process.argv[3] ? resolve(process.argv[3]) : null;
if (shots) mkdirSync(shots, { recursive: true });

// Things the bug report must never carry: in the page's address, its text, the server's address and words.
const CANARY = 'canary-otter';
const PARAGRAPHS = 60; // more than the bar's 40 parts, so some parts stand for two paragraphs
const article = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const body = Array.from({ length: PARAGRAPHS }, (_, i) => `<p>Paragraph ${i + 1} begins about the ${CANARY} river. It bends past the mill. The water runs on.</p>`).join('\n');
  res.end(`<!doctype html><html lang="en"><head><title>Harbour notes</title></head><body><main><h1>Harbour notes</h1>${body}</main></body></html>`);
}).listen(0, '127.0.0.1');
await new Promise((done) => article.once('listening', done));
const pageUrl = `http://127.0.0.1:${article.address().port}/private/${CANARY}-diary?profile=${CANARY}-profile`;

const open = await startMockServer({});
const keyed = await startMockServer({ key: 'smoke-test-credential' }); // answers 401 "Invalid API key" without it

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, label, timeout = 10000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await check().catch((e) => e);
    if (last && !(last instanceof Error)) return last;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`);
}

let browser;
try {
  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true, defaultViewport: { width: 1280, height: 800 },
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  const id = await browser.installExtension(extensionPath);
  const extension = (await browser.extensions()).get(id);
  // Access to the loopback servers, as if allowed once before, so the popup's Read button needn't ask:
  // headless Chrome closes the popup for the prompt and never answers it. Only this host, only for
  // the extension just installed in this temporary profile.
  const manager = await browser.newPage();
  await manager.goto('chrome://extensions/');
  await manager.evaluate((extensionId) => chrome.developerPrivate.addHostPermission(extensionId, 'http://127.0.0.1/*'), id);
  await manager.close();
  // An extension page to set things up and to send the popup's controls from.
  const control = await browser.newPage();
  await control.goto(`chrome-extension://${id}/manifest.json`);
  const popupUrl = await control.evaluate(() => chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup));
  const useServer = (baseUrl) => control.evaluate((url) => chrome.storage.local.set({
    settings: { engine: 'localServer', localServer: { baseUrl: url, model: 'kokoro', voice: 'af_heart' } },
  }), baseUrl);
  await useServer(open.url);
  const readerState = () => control.evaluate(async () => (await chrome.storage.session.get('readerState')).readerState ?? null);
  // Every reading state written, for a failure message: when (ms on this page's clock) and what.
  await control.evaluate(() => {
    window.stateWrites = [];
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'session' || !('readerState' in changes)) return;
      const state = changes.readerState.newValue;
      window.stateWrites.push(`${Math.round(performance.now())} ${state ? `${state.status} p${state.paragraphIndex}/${state.paragraphCount} s${state.sentenceIndex}` : 'cleared'}`);
    });
  });
  const lastWrites = () => control.evaluate(() => `${window.stateWrites.slice(-8).join(' | ')} (now ${Math.round(performance.now())})`).catch((e) => String(e));
  const remote = (message) => control.evaluate((m) => chrome.runtime.sendMessage({ type: 'remote-control', ...m }), message);
  const local = (key) => control.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);

  // Page listeners like a Kindle book's, which turns the page on arrow keys: one where most pages
  // listen (bubbling up to the document), one capturing on the window before anything else sees a key.
  const listenForKeys = () => {
    window.pageKeys = [];
    window.capturedKeys = [];
    document.addEventListener('keydown', (e) => window.pageKeys.push(e.key));
    window.addEventListener('keydown', (e) => window.capturedKeys.push(e.key), true);
  };
  const page = await browser.newPage();
  await browser.defaultBrowserContext().overridePermissions(new URL(pageUrl).origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  await page.goto(pageUrl);
  await page.evaluate(listenForKeys);

  // The toolbar button's popup (popup.html), opened over the article as a person opens it.
  async function openPopup() {
    await page.bringToFront();
    const popupTarget = browser.waitForTarget((t) => t.url() === popupUrl, { timeout: 10000 });
    await page.triggerExtensionAction(extension);
    return (await popupTarget).asPage();
  }

  // Reading starts the way a person starts it: the popup's Read button, which closes the popup once
  // reading has started.
  async function startFromPopup() {
    const popup = await openPopup();
    await popup.waitForFunction(() => document.querySelector('#rate-out').textContent !== '');
    await popup.click('#read');
    await until(async () => popup.isClosed() || (await popup.$eval('#status', (el) => (el.textContent ? new Error(el.textContent) : false))), 'the popup to start reading and close');
    await page.bringToFront();
  }

  // The player's shadow root is closed: reach into it through the DevTools protocol.
  let client = await page.createCDPSession();
  async function inPlayer(selector, fn, ...args) {
    const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (n) => (n.attributes?.includes('ai-reader-host') ? n : (n.children || []).map(find).find(Boolean));
    const shadow = find(root)?.shadowRoots?.[0];
    if (!shadow) throw new Error('no player');
    const { nodeId } = await client.send('DOM.querySelector', { nodeId: shadow.nodeId, selector });
    if (!nodeId) throw new Error(`no ${selector} in the player`);
    const { object } = await client.send('DOM.resolveNode', { nodeId });
    const { result, exceptionDetails } = await client.send('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  const centre = (selector) => inPlayer(selector, function () { const r = this.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const press = async (selector) => { const { x, y } = await centre(selector); await page.mouse.click(x, y); };
  const focused = () => inPlayer('.full', function () { const a = this.getRootNode().activeElement; return a ? `${a.className}|${a.getAttribute('aria-label') || ''}` : null; });
  const hostBox = () => page.$eval('#ai-reader-host', (el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; });
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };

  await startFromPopup();
  const state = await until(async () => { const s = await readerState(); return s?.status === 'playing' && s.paragraphCount ? s : null; }, 'reading with a position');
  assert.equal(state.paragraphCount, PARAGRAPHS + 1);
  assert.equal(state.sentenceCount, PARAGRAPHS * 3 + 1);
  assert.equal(state.paragraphIndex, 0);
  console.log('PASS: the reading state carries the 0-based position:', JSON.stringify({ ...state, tabId: undefined, title: undefined }));
  const light = () => page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await light();
  await shot('player-light');
  await page.emulateMediaFeatures([]);

  // --- The position bar ---
  const parts = await inPlayer('.pbar', function () { return [...this.children].map((p) => [p.tabIndex, p.getAttribute('aria-label')]); });
  assert.equal(parts.length, 40);
  assert.equal(parts.filter(([tab]) => tab === 0).length, 1, 'one Tab stop');
  assert.equal(parts[0][1], 'Paragraph 1 of 61');
  assert.ok(parts.some(([, label]) => /^Paragraphs \d+ to \d+ of 61$/.test(label)), 'some parts hold two paragraphs');
  assert.deepEqual(await remote({ action: 'toggle' }), { ok: true }); // pause, so the bar holds still
  await until(async () => (await readerState())?.status === 'paused', 'paused');
  // Tab from the page reaches the player's controls in order; the bar is one stop.
  await inPlayer('.pseg[tabindex="0"]', function () { this.focus(); });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  await page.keyboard.press('PageUp');
  // Part 0, two right, End (part 39), then Page Up (four back): part 35, which is paragraph 54 alone.
  assert.match(await focused(), /pseg\|Paragraph 54 of 61/);
  await page.keyboard.press('Enter');
  const jumped = await until(async () => { const s = await readerState(); return s?.paragraphIndex === 53 && s.status !== 'paused' ? s : null; }, 'the jump');
  assert.ok(jumped.sentenceIndex >= 1 + 52 * 3 && jumped.sentenceIndex < 1 + 53 * 3, "from the paragraph's start");
  assert.equal(await page.evaluate(() => window.pageKeys.length), 0, "the bar's keys never reached the page");
  console.log(`PASS: the bar moves with the arrow keys, PageUp and End, jumps on Enter; its keys don't bubble to the page (a window capture listener, which runs first, saw ${await page.evaluate(() => window.capturedKeys.length)})`);

  // Previous and next still step one sentence.
  const before = (await readerState()).sentenceIndex;
  await press('.next');
  await until(async () => (await readerState())?.sentenceIndex === before + 1, 'next sentence');
  await press('.prev');
  await until(async () => (await readerState())?.sentenceIndex === before, 'previous sentence');
  console.log('PASS: previous and next step one sentence');

  // --- The popup's jump ---
  assert.deepEqual(await remote({ action: 'seek-paragraph', paragraphIndex: 7 }), { ok: true });
  await until(async () => (await readerState())?.paragraphIndex === 7, 'paragraph 8');
  assert.ok((await readerState()).sentenceIndex >= 1 + 6 * 3, 'from its first sentence');
  for (const bad of [61, -1, 2.5, '3', null]) assert.ok((await remote({ action: 'seek-paragraph', paragraphIndex: bad })).error, `refused ${bad}`);
  assert.ok((await remote({ action: 'nonsense' })).error);
  assert.deepEqual(await remote({ action: 'toggle' }), { ok: true });
  await until(async () => (await readerState())?.status === 'paused', 'paused again');
  console.log('PASS: the popup jumps to a paragraph; out-of-range and unknown requests are refused');

  // The popup itself, opened over the tab that's reading (paused, so the bar holds still): its bar is
  // drawn from the reading tab's own state (nothing is written to it here), and a click on a part
  // jumps there.
  const opened = await control.evaluate(() => Math.round(performance.now()));
  const popup = await openPopup();
  const reading = await readerState();
  const shown = await until(() => popup.evaluate(() => {
    const now = document.querySelector('#now');
    const parts = [...now.querySelectorAll('.pbar .pseg')];
    if (now.hidden || now.querySelector('.seek').hidden || !parts.length) return null;
    return { parts: parts.length, current: parts.findIndex((part) => part.getAttribute('aria-current') === 'true'), title: now.querySelector('.now-title').textContent };
  }), "the popup's bar").catch(async (error) => {
    // What the popup shows next to what's stored, so a bar left on an older state is told apart
    // from one that was never drawn.
    const seen = await popup.$eval('#now', (now) => ({ hidden: now.hidden, status: now.querySelector('.now-status').textContent, bar: !now.querySelector('.seek').hidden })).catch((e) => String(e));
    // And the reading tab's own player, which tells a reading that stopped from one still paused.
    const tab = await inPlayer('.play', function () {
      const root = this.getRootNode();
      return {
        play: this.getAttribute('aria-label'), info: root.querySelector('.info')?.textContent.trim(), card: !root.querySelector('.card')?.hidden,
        parts: root.querySelector('.pbar')?.children.length ?? 0, report: root.querySelector('.report')?.textContent.replace(/\s+/g, ' ').trim().slice(0, 600),
      };
    }).catch((e) => String(e));
    throw new Error(`${error.message}; the popup shows ${JSON.stringify(seen)}, stored ${JSON.stringify(await readerState())}; `
      + `the reading tab's player ${JSON.stringify(tab)}; opened at ${opened}, reading states written (as this page heard them): ${await lastWrites()}`);
  });
  assert.deepEqual(shown, { parts: reading.paragraphCount, current: reading.paragraphIndex, title: 'Harbour notes' }, 'one part a paragraph, the one being read marked');
  const aim = 41; // Paragraph 42 of 61
  assert.equal(await popup.$eval(`#now .pseg:nth-child(${aim + 1})`, (part) => part.getAttribute('aria-label')), 'Paragraph 42 of 61');
  // Chrome sizes the toolbar popup to its content: full width, nothing to scroll sideways.
  const size = await popup.evaluate(() => ({ width: document.querySelector('.popup').getBoundingClientRect().width, sideways: document.documentElement.scrollWidth > innerWidth }));
  assert.deepEqual(size, { width: 360, sideways: false }, 'the popup at its full width');
  if (shots) await popup.screenshot({ path: join(shots, 'popup-reading.png') });
  await popup.click(`#now .pseg:nth-child(${aim + 1})`);
  const seeked = await until(async () => { const s = await readerState(); return s?.paragraphIndex === aim && s.status !== 'paused' ? s : null; }, "the popup bar's jump");
  assert.ok(seeked.sentenceIndex >= 1 + (aim - 1) * 3 && seeked.sentenceIndex < 1 + aim * 3, "from the paragraph's start");
  await until(() => popup.$eval(`#now .pseg:nth-child(${aim + 1})`, (part) => part.getAttribute('aria-current') === 'true'), 'the popup to mark it');
  assert.equal(await popup.$eval('#status', (el) => el.textContent), '', 'no error');
  await popup.close().catch(() => {});
  await page.bringToFront();
  assert.deepEqual(await remote({ action: 'toggle' }), { ok: true });
  await until(async () => (await readerState())?.status === 'paused', 'paused once more');
  console.log(`PASS: the popup opened over the reading tab shows its ${shown.parts} paragraphs from the tab's own state; a click on paragraph 42 jumps there`);

  // --- Moving: drag, keys, kept per site and inside the window ---
  const start = await hostBox();
  const grip = await centre('.full .grip');
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x - 200, grip.y - 400, { steps: 8 });
  await page.mouse.up();
  const dragged = await hostBox();
  assert.ok(Math.abs(dragged.left - (start.left - 200)) <= 2 && Math.abs(dragged.top - (start.top - 400)) <= 2, `dragged to ${JSON.stringify(dragged)}`);
  await inPlayer('.full .grip', function () { this.focus(); });
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.up('Shift');
  const nudged = await hostBox();
  assert.equal(nudged.left, dragged.left - 20);
  assert.equal(nudged.top, dragged.top + 80);
  const placements = await until(async () => { const p = await local('playerPlacements'); return p?.['127.0.0.1'] ? p : null; }, 'the saved position');
  assert.deepEqual(Object.keys(placements), ['127.0.0.1'], 'the host name only');
  assert.ok(!JSON.stringify(placements).includes(CANARY), 'never the path or query');
  for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowUp');
  assert.equal((await hostBox()).top, 8, 'stops at the window edge');
  assert.deepEqual(await page.evaluate(() => window.pageKeys.filter((k) => k !== 'Shift')), [], 'only a bare Shift reaches the page');
  console.log('PASS: dragging and the arrow keys move the player, within the window, saved for the host name only');

  await page.setViewport({ width: 700, height: 500 });
  await sleep(200);
  const small = await hostBox();
  assert.ok(small.left >= 8 && small.left + small.width <= 700 - 8 && small.top >= 8 && small.top + small.height <= 500 - 8, `inside after resize: ${JSON.stringify(small)}`);
  await page.setViewport({ width: 1280, height: 800 });
  console.log('PASS: a smaller window keeps the player inside it');

  // --- Minimise and show again ---
  await inPlayer('.min', function () { this.focus(); });
  await page.keyboard.press('Enter');
  assert.equal(await inPlayer('.full', function () { return this.hidden; }), true);
  assert.match(await focused(), /expand/);
  const mini = await hostBox();
  assert.ok(mini.width < 200, `minimised: ${JSON.stringify(mini)}`);
  await shot('player-mini');
  await page.keyboard.press('Enter');
  assert.equal(await inPlayer('.mini', function () { return this.hidden; }), true);
  assert.match(await focused(), /min\|/);
  console.log('PASS: minimise and show again, with the focus following');

  // --- Remembered after a reload ---
  const saved = await hostBox();
  await page.reload();
  await page.evaluate(listenForKeys);
  client = await page.createCDPSession();
  await startFromPopup();
  await until(async () => (await readerState())?.status === 'playing', 'reading again');
  await sleep(300);
  const reloaded = await hostBox();
  assert.ok(Math.abs(reloaded.left - saved.left) <= 2 && Math.abs(reloaded.top - saved.top) <= 2, `same place after reload: ${JSON.stringify({ saved, reloaded })}`);
  console.log('PASS: the position is the same after a reload');
  await inPlayer('.full .grip', function () { this.focus(); });
  await page.keyboard.press('Home');
  await until(async () => !(await local('playerPlacements'))?.['127.0.0.1'], 'the position forgotten');
  console.log('PASS: Home on the handle puts the player back and forgets the position');

  // --- A failed voice: the card, the actions, and a report with nothing private ---
  await useServer(keyed.url); // no key: the server answers 401 "Invalid API key"
  await until(() => inPlayer('.card', function () { return !this.hidden; }), 'the problem card');
  assert.equal(await inPlayer('#card-title', function () { return this.textContent; }), "Your server didn't accept the API key");
  const actions = await inPlayer('.actions', function () { return [...this.children].map((b) => b.textContent); });
  assert.deepEqual(actions, ['Check the key in settings', 'Switch to Kokoro (free)', 'Try again']);
  assert.match(await inPlayer('.said-text', function () { return this.textContent; }), /Invalid API key/, "the server's words can be read");
  await inPlayer('.report', function () { this.open = true; });
  await light();
  await shot('player-error-light');
  await page.emulateMediaFeatures([]);
  await press('.copy');
  await until(() => inPlayer('.copy-status', function () { return this.textContent.startsWith('Copied') || this.textContent.startsWith('Copy failed'); }), 'the copy');
  const report = await inPlayer('.report-text', function () { return this.textContent; });
  const clipboard = await page.evaluate(() => navigator.clipboard.readText()).catch(() => null);
  // Windows' clipboard turns line ends into CRLF.
  if (clipboard !== null) assert.equal(clipboard.replace(/\r\n/g, '\n'), report, 'the clipboard holds exactly the report shown');
  assert.match(report, /^Narro \d+\.\d+\.\d+ on Chrome \d+/);
  assert.match(report, /Voice engine: localServer \(local\)$/m, 'no model or voice for a server');
  assert.match(report, /Problem: key-rejected \(HTTP 401\)/);
  for (const secret of [CANARY, '127.0.0.1', String(keyed.url), 'Invalid API key', 'af_heart', 'kokoro', 'private', 'profile', 'smoke-test-credential', '://']) {
    assert.ok(!report.toLowerCase().includes(secret.toLowerCase()), `the report holds "${secret}":\n${report}`);
  }
  console.log(`PASS: a 401 shows the card with its actions; ${clipboard === null ? 'the report' : 'the copied report'} holds only allowlisted facts:\n${report.replace(/^/gm, '    ')}`);

  // Escape closes the card back to the status line; the settings action opens Narro's settings.
  await inPlayer('.dismiss', function () { this.focus(); });
  await page.keyboard.press('Escape');
  assert.equal(await inPlayer('.card', function () { return this.hidden; }), true);
  assert.match(await focused(), /info/);
  await page.keyboard.press('Enter');
  assert.equal(await inPlayer('.card', function () { return this.hidden; }), false);
  const optionsTarget = browser.waitForTarget((t) => t.url().startsWith(`chrome-extension://${id}/options.html`) && !t.url().includes('popup'), { timeout: 10000 });
  await press('.actions button');
  await optionsTarget;
  console.log('PASS: Escape and Enter close and reopen the card; "Check the key in settings" opens the settings');

  // --- How it looks: dark, forced colours, reduced motion ---
  await page.bringToFront();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await shot('player-dark');
  await page.emulateMediaFeatures([{ name: 'forced-colors', value: 'active' }]);
  await shot('player-forced-colors');
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }, { name: 'prefers-contrast', value: 'more' }]);
  assert.equal(await inPlayer('.info', function () { return getComputedStyle(this).transitionDuration; }), '0s', 'no fades with reduced motion');
  await shot('player-reduced-motion-contrast');
  await page.emulateMediaFeatures([]);

  // "Switch to Kokoro (free)": the service worker saves Kokoro as the voice and reading goes on with
  // it. Its model can't download here (every other host is blocked), so the card that follows shows
  // an error code from the in-browser engine, carried through offscreen and the service worker.
  await press('.actions [data-action="free-voice"]');
  await until(async () => (await local('settings'))?.engine === 'kokoro', 'Kokoro saved as the voice');
  const kokoroTitle = await until(() => inPlayer('.card', function () {
    const title = this.querySelector('#card-title').textContent;
    return !this.hidden && title.includes('Kokoro') ? title : null;
  }), "Kokoro's problem", 60000);
  const kokoroReport = await inPlayer('.report-text', function () { return this.textContent; });
  assert.match(kokoroReport, /Voice engine: kokoro \(local\), voice af_heart/, 'a listed voice is named');
  const category = /^Problem: ([\w-]+)/m.exec(kokoroReport)?.[1];
  assert.ok(category && category !== 'unknown', `a code reached the page: ${category}`);
  const offered = await inPlayer('.actions', function () { return [...this.children].map((b) => b.textContent); });
  console.log(`PASS: the free voice was saved and used; with no network for its model: "${kokoroTitle}" (${category}), offering ${offered.join(', ')}`);

  // Closing stops the reading.
  await press('.close');
  await until(async () => (await readerState()) === null, 'the reading state cleared');
  assert.equal(await page.$('#ai-reader-host'), null);
  console.log('PASS: closing stops reading and removes the player');
  console.log(`PASS: all player checks in Chrome; speech requests to the mock: ${open.requests.filter((r) => r.method === 'POST').length} + ${keyed.requests.filter((r) => r.method === 'POST').length}`);
} finally {
  try { await browser?.close(); } finally {
    article.close();
    await open.close();
    await keyed.close();
  }
}
