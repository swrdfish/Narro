// The on-page player's place on each site, in a real Chrome. A place is kept through a reload or a move
// to another page made straight after moving the player. Two sites moved at the same moment both keep
// theirs. Home forgets one site's place only. The handle's Position menu, by keyboard and mouse, in a
// wide and a narrow window. Run against a built checkout:
//
//   CHROME_FOR_TESTING=/path/to/chrome node scripts/smoke-placement.mjs [dist] [rounds]
//
// Puppeteer makes a temporary browser profile. Only a synthetic article (as two sites: 127.0.0.1 and
// localhost) and the loopback mock speech server are used. Every other host name fails to resolve, so
// nothing leaves this computer.
import assert from 'node:assert/strict';
import http from 'node:http';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const extensionPath = resolve(process.argv[2] || 'dist');
const ROUNDS = Number(process.argv[3] || 4);

const VIEWPORT = { width: 1280, height: 800 };
const SHARED = { cx: 0.3, cy: 0.3 }; // the one place kept for every site before 1.7
const article = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  const body = Array.from({ length: 30 }, (_, i) => `<p>Paragraph ${i + 1} runs along the quay. It passes the boats. Then it ends.</p>`).join('\n');
  res.end(`<!doctype html><html lang="en"><head><title>Quay notes</title></head><body><main><h1>Quay notes</h1>${body}</main></body></html>`);
}).listen(0, '127.0.0.1');
await new Promise((done) => article.once('listening', done));
const port = article.address().port;
const mock = await startMockServer({ delay: 400 }); // slow enough that reading is still going on

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(check, label, timeout = 10000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await check().catch((e) => e);
    if (last && !(last instanceof Error)) return last;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}${last instanceof Error ? `: ${last.message}` : ''}`);
}

let browser;
try {
  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true, defaultViewport: VIEWPORT,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'],
  });
  const id = await browser.installExtension(extensionPath);
  const extension = (await browser.extensions()).get(id);
  const control = await browser.newPage();
  await control.goto(`chrome-extension://${id}/manifest.json`);
  const popupUrl = await control.evaluate(() => chrome.runtime.getURL(chrome.runtime.getManifest().action.default_popup));
  await control.evaluate((url, shared) => chrome.storage.local.set({
    settings: { engine: 'localServer', localServer: { baseUrl: url, model: 'kokoro', voice: 'af_heart' } },
    playerPosition: shared,
  }), mock.url, SHARED);
  const local = (key) => control.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
  const placements = async () => (await local('playerPlacements')) ?? {};

  // Open the toolbar popup declared by this build and send its read command.
  async function startReading(page) {
    await page.bringToFront();
    const popupTarget = browser.waitForTarget((t) => t.url() === popupUrl, { timeout: 10000 });
    await page.triggerExtensionAction(extension);
    const popup = await (await popupTarget).asPage();
    const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url)?.id, page.url());
    const reply = await popup.evaluate((tab) => chrome.runtime.sendMessage({ type: 'start-reading', tabId: tab, mode: 'toggle' }), tabId);
    assert.ok(!reply?.error, reply?.error);
    await popup.close().catch(() => {});
    await until(() => page.$('#ai-reader-host'), 'the player');
  }

  // Focuses the player's handle, inside its closed shadow root, and gives its centre.
  async function grip(page) {
    const client = await page.createCDPSession();
    try {
      const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
      const find = (n) => (n.attributes?.includes('ai-reader-host') ? n : (n.children || []).map(find).find(Boolean));
      const shadow = find(root)?.shadowRoots?.[0];
      if (!shadow) throw new Error('no player');
      const { nodeId } = await client.send('DOM.querySelector', { nodeId: shadow.nodeId, selector: '.full .grip' });
      if (!nodeId) throw new Error('no handle in the player');
      const { object } = await client.send('DOM.resolveNode', { nodeId });
      const { result } = await client.send('Runtime.callFunctionOn', {
        objectId: object.objectId, returnByValue: true,
        functionDeclaration: 'function () { this.focus(); const r = this.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }',
      });
      return result.value;
    } finally {
      await client.detach().catch(() => {});
    }
  }
  // Runs `fn` (a function's source) on an element in the player's closed shadow root, by its selector.
  async function inPlayer(page, selector, fn) {
    const client = await page.createCDPSession();
    try {
      const { root } = await client.send('DOM.getDocument', { depth: -1, pierce: true });
      const find = (n) => (n.attributes?.includes('ai-reader-host') ? n : (n.children || []).map(find).find(Boolean));
      const shadow = find(root)?.shadowRoots?.[0];
      if (!shadow) throw new Error('no player');
      const { nodeId } = await client.send('DOM.querySelector', { nodeId: shadow.nodeId, selector });
      if (!nodeId) throw new Error(`no ${selector} in the player`);
      const { object } = await client.send('DOM.resolveNode', { nodeId });
      const { result, exceptionDetails } = await client.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    } finally {
      await client.detach().catch(() => {});
    }
  }
  const box = (page) => page.$eval('#ai-reader-host', (el) => {
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  });
  const same = (a, b) => a.left === b.left && a.top === b.top;
  const where = (b) => `left ${b.left}, top ${b.top} (${b.width}×${b.height})`;
  // Waits for the player to settle where it should be; the place is read after the player appears.
  async function settled(page, expected, label) {
    try {
      return await until(async () => { const b = await box(page); return same(b, expected) ? b : null; }, label, 5000);
    } catch {
      throw new Error(`${label}: expected ${where(expected)}, found ${where(await box(page))}`);
    }
  }
  // The stored centre of a box, as the player saves it.
  const centre = (b) => ({ cx: (b.left + b.width / 2) / VIEWPORT.width, cy: (b.top + b.height / 2) / VIEWPORT.height });
  const near = (stored, b) => !!stored && Math.abs(stored.cx - centre(b).cx) < 0.001 && Math.abs(stored.cy - centre(b).cy) < 0.001;

  // Site A: with no place of its own, the player sits where it sat on every site before.
  const a = await browser.newPage();
  await a.goto(`http://127.0.0.1:${port}/story`);
  await startReading(a);
  const size = await box(a);
  const sharedBox = {
    left: Math.round(Math.min(Math.max(SHARED.cx * VIEWPORT.width - size.width / 2, 8), VIEWPORT.width - size.width - 8)),
    top: Math.round(Math.min(Math.max(SHARED.cy * VIEWPORT.height - size.height / 2, 8), VIEWPORT.height - size.height - 8)),
    width: size.width,
    height: size.height,
  };
  await settled(a, sharedBox, 'the shared place on a site with none of its own');

  // Arrow keys, then a reload at once: nothing waits for a quiet moment before saving.
  for (let i = 0; i < ROUNDS; i++) {
    const start = await box(a);
    await grip(a);
    const key = ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'][i % 4];
    for (let k = 0; k < 3; k++) await a.keyboard.press(key);
    const moved = await box(a);
    assert.ok(!same(moved, start), `${key} moved the player`);
    await a.reload();
    await startReading(a);
    await settled(a, moved, `round ${i + 1}: the place after the arrow keys and an immediate reload`);
  }
  console.log(`PASS: arrow keys then an immediate reload keep the place (${ROUNDS} of ${ROUNDS})`);

  // A drag, then another page of the same site at once.
  for (let i = 0; i < ROUNDS; i++) {
    const start = await box(a);
    const { x, y } = await grip(a);
    const sign = i % 2 ? -1 : 1;
    await a.mouse.move(x, y);
    await a.mouse.down();
    await a.mouse.move(x + sign * (60 + i * 10), y + sign * 50, { steps: 4 });
    await a.mouse.up();
    const moved = await box(a);
    assert.ok(!same(moved, start), 'the drag moved the player');
    await a.goto(`http://127.0.0.1:${port}/story-${i + 2}?part=${i}`);
    await startReading(a);
    await settled(a, moved, `round ${i + 1}: the place after a drag and an immediate move to another page`);
  }
  console.log(`PASS: a drag then an immediate move to another page keeps the place (${ROUNDS} of ${ROUNDS})`);

  // Site B: A's place is A's only.
  const b = await browser.newPage();
  await b.goto(`http://localhost:${port}/story`);
  await startReading(b);
  await settled(b, sharedBox, "another site doesn't take the first site's place");
  console.log("PASS: another site keeps the shared place, not the first site's");

  // Both sites moved at the same moment: both places are kept.
  for (let i = 0; i < ROUNDS; i++) {
    const [startA, startB] = await Promise.all([box(a), box(b)]);
    await Promise.all([grip(a), grip(b)]);
    await Promise.all([a.keyboard.press(i % 2 ? 'ArrowRight' : 'ArrowLeft'), b.keyboard.press(i % 2 ? 'ArrowUp' : 'ArrowDown')]);
    const [movedA, movedB] = await Promise.all([box(a), box(b)]);
    assert.ok(!same(movedA, startA) && !same(movedB, startB), 'both players moved');
    await until(async () => { const p = await placements(); return near(p['127.0.0.1'], movedA) && near(p.localhost, movedB); },
      `round ${i + 1}: both sites' places saved`, 5000).catch(async (e) => {
      throw new Error(`${e.message}; stored ${JSON.stringify(await placements())}, expected A ${JSON.stringify(centre(movedA))}, B ${JSON.stringify(centre(movedB))}`);
    });
  }
  const stored = await placements();
  assert.deepEqual(Object.keys(stored).sort(), ['127.0.0.1', 'localhost'], 'host names only');
  assert.ok(!JSON.stringify(stored).includes(String(port)) && !/story|part/.test(JSON.stringify(stored)), 'no port, path or query is kept');
  console.log(`PASS: two sites moved at the same moment both keep their places (${ROUNDS} of ${ROUNDS}); stored by host name only`);

  // Home on site A, then a reload at once: A goes back to the shared place, and B's place and the
  // shared one are left as they were.
  const placeB = stored.localhost;
  const boxB = await box(b);
  await grip(a);
  await a.keyboard.press('Home');
  await settled(a, sharedBox, 'Home puts the player back in the shared place');
  await a.reload();
  await startReading(a);
  await settled(a, sharedBox, 'the shared place after Home and an immediate reload');
  const after = await until(async () => { const p = await placements(); return p['127.0.0.1'] ? null : p; }, "A's place forgotten", 5000);
  assert.deepEqual(after, { localhost: placeB }, "B's place is untouched");
  assert.deepEqual(await local('playerPosition'), SHARED, 'the shared place is kept for the other sites');
  await b.reload();
  await startReading(b);
  await settled(b, boxB, "B's place after Home on A");
  console.log("PASS: Home forgets one site's place only, through an immediate reload; the other site and the shared place are kept");

  // --- Position: the handle's menu ---
  await a.bringToFront();
  const menuState = (page) => inPlayer(page, '.menu', `function () {
    const root = this.getRootNode();
    const active = root.activeElement;
    const r = this.getBoundingClientRect();
    return {
      open: !this.hidden, label: this.getAttribute('aria-label'),
      checked: [...this.querySelectorAll('[aria-checked="true"]')].map((i) => i.dataset.preset),
      focus: active ? active.dataset.preset || active.className : null,
      expanded: root.querySelector('.full .grip').getAttribute('aria-expanded'),
      miniExpanded: root.querySelector('.mini .grip').getAttribute('aria-expanded'),
      focusIn: active?.closest('.mini') ? 'mini' : active?.closest('.full') ? 'full' : active?.closest('.menu') ? 'menu' : null,
      announce: root.querySelector('.announce').textContent,
      left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), below: this.classList.contains('below'),
    };
  }`);
  const windowOf = (page) => page.evaluate(() => ({
    width: Math.min(innerWidth, document.documentElement.clientWidth), height: Math.min(innerHeight, document.documentElement.clientHeight), scrollY,
  }));
  // Where a place from the menu puts a box of the player's size now: 20px from its edges, centred
  // across a window too narrow for a gap on both sides.
  async function spotOf(page, name) {
    const { width, height } = await windowOf(page);
    const b = await box(page);
    const room = width - b.width;
    let left = room / 2;
    if (room >= 40 && name.endsWith('left')) left = 20;
    if (room >= 40 && name.endsWith('right')) left = room - 20;
    const top = name.startsWith('top') ? 20 : height - b.height - 20;
    const fit = (v, size, whole) => (whole - size - 8 < 8 ? 8 : Math.min(Math.max(v, 8), whole - size - 8)); // 8px from the edges
    return { left: fit(left, b.width, width), top: fit(top, b.height, height), width: b.width, height: b.height };
  }
  async function settledAt(page, name, label) {
    try {
      return await until(async () => {
        const [b, want] = [await box(page), await spotOf(page, name)];
        return Math.abs(b.left - want.left) <= 1 && Math.abs(b.top - want.top) <= 1 ? b : null;
      }, label, 5000);
    } catch {
      throw new Error(`${label}: expected ${where(await spotOf(page, name))}, found ${where(await box(page))}`);
    }
  }
  const ownPlace = async () => (await placements())['127.0.0.1'];
  const othersKept = async () => {
    assert.deepEqual((await placements()).localhost, placeB, "B's place is untouched");
    assert.deepEqual(await local('playerPosition'), SHARED, 'the shared place is kept');
  };

  // By keyboard: Enter on the handle opens it; nothing is ticked over the shared place, which is the user's own.
  await grip(a);
  await a.keyboard.press('Enter');
  let menu = await until(async () => { const m = await menuState(a); return m.open ? m : null; }, 'Position open');
  assert.deepEqual([menu.focus, menu.checked, menu.label, menu.expanded], ['bottom-center', [], 'Position on this site, now where you moved it', 'true']);
  const travel = [['ArrowDown', 'bottom-left'], ['ArrowUp', 'bottom-center'], ['ArrowUp', 'top-left'], ['Home', 'bottom-center'], ['End', 'top-left']];
  for (const [key, expected] of travel) {
    await a.keyboard.press(key);
    assert.equal((await menuState(a)).focus, expected, `${key} in the menu`);
  }
  assert.ok(same(await box(a), sharedBox), 'going through the menu moves nothing');
  assert.equal((await windowOf(a)).scrollY, 0, "the menu's keys don't scroll the page");
  await a.keyboard.press('Escape');
  menu = await menuState(a);
  assert.deepEqual([menu.open, menu.focus, menu.expanded], [false, 'grip', 'false'], 'Escape closes it and gives the focus back to the handle');
  // Tab leaves it as if from the handle: on to the next control, and Shift+Tab back to the handle.
  await a.keyboard.press('Enter');
  await until(async () => (await menuState(a)).open, 'Position open');
  await a.keyboard.press('Tab');
  menu = await menuState(a);
  assert.deepEqual([menu.open, menu.focus], [false, 'icon prev'], 'Tab closes it and goes on to the next control');
  await a.keyboard.down('Shift');
  await a.keyboard.press('Tab');
  await a.keyboard.up('Shift');
  assert.equal((await menuState(a)).focus, 'grip', 'Shift+Tab is back on the handle');
  assert.equal(await ownPlace(), undefined, 'nothing chosen, nothing saved');
  console.log('PASS: Position opens from the handle with Enter; the arrow keys, Home and End go through it; Escape and Tab close it');

  // Bottom centre over the shared place, for this site only, through a reload at once.
  await a.keyboard.press('Enter');
  await until(async () => (await menuState(a)).open, 'Position open');
  await a.keyboard.press('Enter');
  await settledAt(a, 'bottom-center', 'Bottom centre');
  menu = await menuState(a);
  assert.deepEqual([menu.open, menu.focus, menu.announce], [false, 'grip', 'Player moved to the bottom centre.']);
  assert.equal((await until(ownPlace, "A's chosen place saved")).preset, 'bottom-center');
  await othersKept();
  await a.reload();
  await startReading(a);
  await settledAt(a, 'bottom-center', 'Bottom centre after an immediate reload');
  console.log('PASS: Bottom centre chosen over the shared place stays for this site, through a reload; B and the shared place are kept');

  // Top right: kept in its corner minimised and after a reload.
  await grip(a);
  await a.keyboard.press('Enter');
  menu = await until(async () => { const m = await menuState(a); return m.open ? m : null; }, 'Position open');
  assert.deepEqual([menu.focus, menu.checked, menu.label], ['bottom-center', ['bottom-center'], 'Position on this site'], 'it opens on the chosen place');
  for (let k = 0; k < 3; k++) await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Enter');
  await settledAt(a, 'top-right', 'Top right');
  const minimise = await inPlayer(a, '.min', 'function () { const r = this.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }');
  await a.mouse.click(minimise.x, minimise.y);
  await settledAt(a, 'top-right', 'Top right, minimised');
  const expand = await inPlayer(a, '.expand', 'function () { const r = this.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }');
  await a.mouse.click(expand.x, expand.y);
  await settledAt(a, 'top-right', 'Top right, shown again');
  await a.reload();
  await startReading(a);
  await settledAt(a, 'top-right', 'Top right after an immediate reload');
  console.log('PASS: Top right stays in its corner minimised, shown again and after a reload');

  // By mouse: a click on the handle opens and closes it; a drag doesn't, and is the user's own place,
  // which nothing in the menu claims; Home forgets it.
  let at = await grip(a);
  await a.mouse.click(at.x, at.y);
  assert.ok((await until(async () => (await menuState(a)).open, 'Position open by a click')));
  await a.mouse.click(at.x, at.y);
  assert.equal((await menuState(a)).open, false, 'a second click closes it');
  await a.mouse.move(at.x, at.y);
  await a.mouse.down();
  await a.mouse.move(at.x - 120, at.y + 150, { steps: 5 });
  await a.mouse.up();
  await sleep(100);
  assert.equal((await menuState(a)).open, false, 'a drag opens nothing');
  const dragged = await box(a);
  await until(async () => { const own = await ownPlace(); return own && !own.preset && near(own, dragged); }, 'the dragged place saved, as no place in the menu');
  await grip(a);
  await a.keyboard.press('Enter');
  menu = await until(async () => { const m = await menuState(a); return m.open ? m : null; }, 'Position open');
  assert.deepEqual([menu.checked, menu.label], [[], 'Position on this site, now where you moved it'], 'a dragged place is announced as none of the places');
  await a.keyboard.press('Escape');
  await a.keyboard.press('Home');
  await settled(a, sharedBox, 'Home after a drag');
  await until(async () => (await ownPlace()) === undefined, "A's place forgotten");
  await othersKept();
  console.log("PASS: a click opens and closes Position; a drag opens nothing and isn't announced as a place; Home forgets it");

  // A double-click forgets a chosen place too.
  await grip(a);
  await a.keyboard.press('Enter');
  await until(async () => (await menuState(a)).open, 'Position open');
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Enter');
  await settledAt(a, 'bottom-left', 'Bottom left');
  at = await grip(a);
  await a.mouse.click(at.x, at.y, { count: 2 });
  await settled(a, sharedBox, 'a double-click on the handle');
  assert.equal((await menuState(a)).open, false, 'and leaves Position closed');
  await until(async () => (await ownPlace()) === undefined, "A's chosen place forgotten");
  await othersKept();
  console.log('PASS: a double-click on the handle forgets a chosen place, back to the shared place');

  // A narrow window: the menu and the player fit, and every control still fits in the row.
  await a.setViewport({ width: 360, height: 640 });
  await sleep(200);
  await grip(a);
  await a.keyboard.press('Enter');
  menu = await until(async () => { const m = await menuState(a); return m.open ? m : null; }, 'Position open in a narrow window');
  assert.ok(menu.left >= 0 && menu.right <= 360, `the menu fits the window (${menu.left}–${menu.right})`);
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Enter');
  const narrow = await settledAt(a, 'bottom-right', 'Bottom right in a narrow window');
  assert.ok(narrow.left >= 8 && narrow.left + narrow.width <= 352, `the player fits the window (${where(narrow)})`);
  const row = await inPlayer(a, '.row', 'function () { return { scroll: this.scrollWidth, client: this.clientWidth }; }');
  assert.ok(row.scroll <= row.client, `every control fits in the row (${row.scroll} > ${row.client})`);
  await a.setViewport(VIEWPORT);
  await settledAt(a, 'bottom-right', 'Bottom right when the window is wide again');
  console.log(`PASS: in a 360px window the menu and the player fit (player ${where(narrow)}); Bottom right is back in its corner when wide again`);

  // From the minimised player: its handle opens Position too; a place keeps it minimised in that
  // corner, with the menu inside the window above or below it; Home forgets a chosen place.
  const centreOf = (selector) => inPlayer(a, selector, 'function () { const r = this.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }');
  const inWindow = async (m) => {
    const { width, height } = await windowOf(a);
    return m.left >= 0 && m.top >= 0 && m.right <= width && m.bottom <= height;
  };
  let target = await centreOf('.min');
  await a.mouse.click(target.x, target.y);
  await settledAt(a, 'bottom-right', 'Bottom right, minimised');
  await inPlayer(a, '.mini .grip', 'function () { this.focus(); }');
  await a.keyboard.press('Enter');
  menu = await until(async () => { const m = await menuState(a); return m.open ? m : null; }, 'Position open from the minimised handle');
  assert.deepEqual([menu.focus, menu.checked, menu.miniExpanded, menu.below], ['bottom-right', ['bottom-right'], 'true', false]);
  assert.ok(await inWindow(menu), `the menu fits the window above the minimised player (${JSON.stringify(menu)})`);
  await a.keyboard.press('Escape');
  menu = await menuState(a);
  assert.deepEqual([menu.open, menu.focusIn, menu.miniExpanded], [false, 'mini', 'false'], 'Escape gives the focus back to the minimised handle');
  await a.keyboard.press('Enter');
  await until(async () => (await menuState(a)).open, 'Position open');
  await a.keyboard.press('ArrowDown');
  await a.keyboard.press('Enter');
  await settledAt(a, 'top-right', 'Top right, chosen while minimised');
  menu = await menuState(a);
  assert.deepEqual([menu.open, menu.focusIn], [false, 'mini'], 'still minimised, the focus on its handle');
  await a.keyboard.press('Enter');
  menu = await until(async () => { const m = await menuState(a); return m.open ? m : null; }, 'Position open at the top right');
  assert.ok(menu.below && await inWindow(menu), `the menu opens below, inside the window (${JSON.stringify(menu)})`);
  target = await centreOf('.menu [data-preset="top-left"]');
  await a.mouse.click(target.x, target.y);
  await settledAt(a, 'top-left', 'Top left, clicked');
  menu = await menuState(a);
  assert.deepEqual([menu.open, menu.focusIn, menu.announce], [false, 'mini', 'Player moved to the top left.']);
  assert.equal((await until(ownPlace, "A's chosen place")).preset, 'top-left');
  await a.keyboard.press('Home');
  await until(async () => (await ownPlace()) === undefined, "A's chosen place forgotten by Home");
  await othersKept();
  target = await centreOf('.expand');
  await a.mouse.click(target.x, target.y);
  await settled(a, sharedBox, 'the shared place, shown again after Home');
  console.log('PASS: the minimised handle opens Position; a place keeps it minimised in that corner, the menu inside the window; Home forgets a chosen place');

  console.log('PASS: all placement checks in Chrome');
} finally {
  await browser?.close();
  article.close();
  await mock.close();
}
