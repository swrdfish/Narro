import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EDGE_MARGIN, KEY_STEP, KEY_STEP_LARGE, MAX_SITES, PRESETS, anchoredResize, clampPosition, createPlacementStore, fromStored,
  isStored, nudge, placementFor, presetOf, presetSpot, rememberPlacement, siteKey, storedPlacement, toStored,
} from '../src/player-placement.js';

const viewport = { width: 1000, height: 800 };
const size = { width: 600, height: 90 };

test('the player is kept inside the window, with a margin', () => {
  assert.deepEqual(clampPosition({ left: 100, top: 100 }, size, viewport), { left: 100, top: 100 });
  assert.deepEqual(clampPosition({ left: -50, top: -5 }, size, viewport), { left: EDGE_MARGIN, top: EDGE_MARGIN });
  assert.deepEqual(clampPosition({ left: 900, top: 900 }, size, viewport), { left: 1000 - 600 - EDGE_MARGIN, top: 800 - 90 - EDGE_MARGIN });
  assert.deepEqual(clampPosition({ left: 300, top: 10 }, { width: 1200, height: 90 }, viewport), { left: EDGE_MARGIN, top: 10 }, 'too wide: its start stays in view');
});

test('a position is saved as the centre in fractions of the window, and adapts to a new window size', () => {
  const stored = toStored({ left: 200, top: 600, width: 600, height: 90 }, viewport);
  assert.deepEqual(stored, { cx: 0.5, cy: 0.8063 });
  assert.ok(isStored(stored));
  assert.deepEqual(fromStored(stored, size, viewport), { left: 200, top: 600 });
  // A smaller window: still centred, and still inside.
  assert.deepEqual(fromStored(stored, size, { width: 640, height: 400 }), { left: 20, top: 278 });
  assert.deepEqual(fromStored({ cx: 1, cy: 1 }, size, viewport), { left: 392, top: 702 }, 'never past the edge');
  assert.equal(fromStored(null, size, viewport), null);
  assert.equal(toStored({ left: 0, top: 0, width: 1, height: 1 }, { width: 0, height: 0 }), null);
});

test('anything else found in storage is not a position', () => {
  for (const bad of [null, {}, { cx: 0.5 }, { cx: '0.5', cy: 0.5 }, { cx: 2, cy: 0.5 }, { cx: -0.1, cy: 0.5 }, { cx: NaN, cy: 0.5 }, 'x', [0.5, 0.5]]) {
    assert.equal(isStored(bad), false, JSON.stringify(bad));
  }
});

test('arrow keys move the player a step, Shift a bigger one, never out of the window', () => {
  const rect = { left: 100, top: 100, ...size };
  assert.deepEqual(nudge(rect, 'ArrowRight', {}, viewport), { left: 100 + KEY_STEP, top: 100 });
  assert.deepEqual(nudge(rect, 'ArrowUp', { large: true }, viewport), { left: 100, top: 100 - KEY_STEP_LARGE });
  assert.deepEqual(nudge({ ...rect, left: EDGE_MARGIN }, 'ArrowLeft', {}, viewport), { left: EDGE_MARGIN, top: 100 });
  assert.equal(nudge(rect, 'Enter', {}, viewport), null);
});

test('minimising keeps the edge nearest the side where it was', () => {
  const mini = { width: 140, height: 52 };
  // Bottom centre: centred, bottom edge kept.
  assert.deepEqual(anchoredResize({ left: 200, top: 700, ...size }, mini, viewport), { left: 430, top: 738 });
  // Left third, top half: left and top edges kept.
  assert.deepEqual(anchoredResize({ left: 8, top: 20, width: 300, height: 90 }, mini, viewport), { left: 8, top: 20 });
  // Right third: right edge kept.
  assert.deepEqual(anchoredResize({ left: 600, top: 20, width: 392, height: 90 }, mini, viewport), { left: 852, top: 20 });
  // And back: the full player is kept inside.
  assert.deepEqual(anchoredResize({ left: 852, top: 20, ...mini }, size, viewport), { left: 392, top: 20 });
});

test('positions are kept per site by host name only, never a path, and only for web pages', () => {
  assert.equal(siteKey('https://News.Example.com/2026/12/a-private-article?id=1#x'), 'news.example.com');
  assert.equal(siteKey('http://localhost:8080/a'), 'localhost');
  assert.equal(siteKey('file:///C:/Users/canary/book.html'), null);
  assert.equal(siteKey('chrome-extension://abc/page.html'), null);
  assert.equal(siteKey('not a url'), null);
});

test("a site's own position wins; otherwise the one saved before positions were per site; otherwise the default", () => {
  const saved = { 'a.com': { cx: 0.2, cy: 0.3, at: 1 } };
  assert.deepEqual(placementFor(saved, 'a.com', { cx: 0.9, cy: 0.9 }), { cx: 0.2, cy: 0.3 });
  assert.deepEqual(placementFor(saved, 'b.com', { cx: 0.9, cy: 0.9 }), { cx: 0.9, cy: 0.9 });
  assert.equal(placementFor(saved, 'b.com', undefined), null);
  assert.equal(placementFor(saved, null, null), null);
  assert.equal(placementFor({ 'a.com': { cx: 5, cy: 0 } }, 'a.com', null), null, 'a bad value is ignored');
  assert.equal(placementFor(saved, 'constructor', null), null, "not an object's own key");
});

test('remembering keeps at most the most recently used sites, and drops anything malformed', () => {
  let saved = {};
  for (let i = 0; i < MAX_SITES + 5; i++) saved = rememberPlacement(saved, `s${i}.com`, { cx: 0.5, cy: 0.5 }, i);
  assert.equal(Object.keys(saved).length, MAX_SITES);
  assert.ok(!('s0.com' in saved) && 's104.com' in saved, 'the oldest go');
  saved = rememberPlacement(saved, 's104.com', null, 999);
  assert.ok(!('s104.com' in saved), 'null forgets a site');
  const cleaned = rememberPlacement({ ok: { cx: 0.1, cy: 0.1, at: 1 }, bad: { cx: 9, cy: 0, at: 2 }, noTime: { cx: 0.1, cy: 0.1 } }, 'new.com', { cx: 0.4, cy: 0.6, extra: 'x' }, 5);
  assert.deepEqual(cleaned, { 'new.com': { cx: 0.4, cy: 0.6, at: 5 }, ok: { cx: 0.1, cy: 0.1, at: 1 } });
  const polluted = JSON.parse('{"__proto__": {"cx": 0.1, "cy": 0.1, "at": 1}}');
  assert.deepEqual(rememberPlacement(polluted, null, null, 1), {});
  assert.deepEqual(rememberPlacement('garbage', 'a.com', { cx: 0.5, cy: 0.5 }, 1), { 'a.com': { cx: 0.5, cy: 0.5, at: 1 } });
});

// Like chrome.storage.local, but each read and write takes a while, and a read sees what was there
// when it started: two callers that each read, change and write would lose one of their changes.
function slowStorage(initial = {}, delays = [5, 1, 3, 0, 2]) {
  const data = structuredClone(initial);
  const calls = [];
  let turn = 0;
  const pause = () => new Promise((resolve) => setTimeout(resolve, delays[turn++ % delays.length]));
  return {
    data,
    calls,
    failNextSet: false,
    async get(keys) {
      calls.push('get');
      const found = Object.fromEntries([].concat(keys).filter((key) => Object.hasOwn(data, key)).map((key) => [key, structuredClone(data[key])]));
      await pause();
      return found;
    },
    async set(values) {
      calls.push('set');
      await pause();
      if (this.failNextSet) {
        this.failNextSet = false;
        throw new Error('quota');
      }
      Object.assign(data, structuredClone(values));
    },
  };
}

test('moves from several sites at once are all kept, never written over each other', async () => {
  const storage = slowStorage({ playerPlacements: { 'old.com': { cx: 0.5, cy: 0.5, at: 1 } } });
  const store = createPlacementStore(storage, { now: () => 10 });
  const writes = [];
  for (const [i, site] of ['a.com', 'b.com', 'c.com'].entries()) {
    writes.push(store.save(site, { cx: [0.1, 0.2, 0.3][i], cy: 0.5 }));
    await new Promise((resolve) => setTimeout(resolve, 2)); // each arrives while the one before is being written
  }
  writes.push(store.save('d.com', { cx: 0.9, cy: 0.9 }), store.save('e.com', { cx: 0.8, cy: 0.8 }));
  await Promise.all(writes);
  assert.deepEqual(Object.keys(storage.data.playerPlacements).sort(), ['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'old.com']);
  assert.equal(storage.data.playerPlacements['c.com'].cx, 0.3);
});

test('moves made together are written together, the last move of a site winning', async () => {
  const storage = slowStorage();
  const store = createPlacementStore(storage, { now: () => 10 });
  await Promise.all([store.save('a.com', { cx: 0.1, cy: 0.1 }), store.save('a.com', { cx: 0.2, cy: 0.2 }), store.save('b.com', { cx: 0.3, cy: 0.3 })]);
  assert.deepEqual(storage.calls, ['get', 'set'], 'one read and one write');
  assert.deepEqual(storage.data.playerPlacements, { 'a.com': { cx: 0.2, cy: 0.2, at: 10 }, 'b.com': { cx: 0.3, cy: 0.3, at: 10 } });
});

test('a page loaded straight after a move finds it: a read waits for the writes before it', async () => {
  const storage = slowStorage({ playerPosition: { cx: 0.4, cy: 0.4 } });
  const store = createPlacementStore(storage);
  store.save('a.com', { cx: 0.1, cy: 0.9 });
  const { placement, shared } = await store.load('a.com');
  assert.deepEqual({ ...placement }, { cx: 0.1, cy: 0.9 });
  assert.deepEqual({ ...shared }, { cx: 0.4, cy: 0.4 });
  assert.deepEqual({ ...(await store.load('b.com')).placement }, { cx: 0.4, cy: 0.4 }, 'another site still gets the shared position');
});

test("forgetting a site's own position keeps the other sites and the shared position", async () => {
  const storage = slowStorage({
    playerPosition: { cx: 0.4, cy: 0.4 },
    playerPlacements: { 'a.com': { cx: 0.1, cy: 0.1, at: 1 }, 'b.com': { cx: 0.2, cy: 0.2, at: 2 } },
  });
  const store = createPlacementStore(storage, { now: () => 10 });
  await Promise.all([store.save('a.com', null), store.save('c.com', { cx: 0.3, cy: 0.3 })]);
  assert.deepEqual(Object.keys(storage.data.playerPlacements).sort(), ['b.com', 'c.com']);
  assert.deepEqual(storage.data.playerPosition, { cx: 0.4, cy: 0.4 });
  assert.deepEqual({ ...(await store.load('a.com')).placement }, { cx: 0.4, cy: 0.4 });
});

test('nothing is saved without a site, and a failed write does not stop the next', async () => {
  const storage = slowStorage();
  const store = createPlacementStore(storage, { now: () => 10 });
  await store.save(null, { cx: 0.5, cy: 0.5 });
  assert.deepEqual(storage.calls, []);
  assert.deepEqual(await store.load(null), { placement: null, shared: null });
  storage.failNextSet = true;
  await assert.rejects(store.save('a.com', { cx: 0.5, cy: 0.5 }), /quota/);
  await store.save('b.com', { cx: 0.6, cy: 0.6 });
  assert.deepEqual(Object.keys(storage.data.playerPlacements), ['b.com']);
  await store.save('c.com', { cx: 7, cy: 0 });
  assert.deepEqual(Object.keys(storage.data.playerPlacements), ['b.com'], 'a bad position forgets, never stores');
});

test('a place from Position is kept against its edges; a player too wide for a corner is centred', () => {
  const vp = { width: 1280, height: 800 };
  const full = { width: 640, height: 80 };
  assert.deepEqual(Object.keys(PRESETS), ['bottom-center', 'bottom-left', 'bottom-right', 'top-right', 'top-left'], "the menu's order");
  assert.deepEqual(presetSpot('bottom-center', full, vp), { left: 320, top: 700 }, 'where the default is');
  assert.deepEqual(presetSpot('bottom-left', full, vp), { left: 20, top: 700 });
  assert.deepEqual(presetSpot('bottom-right', full, vp), { left: 620, top: 700 });
  assert.deepEqual(presetSpot('top-right', full, vp), { left: 620, top: 20 });
  assert.deepEqual(presetSpot('top-left', full, vp), { left: 20, top: 20 });
  assert.deepEqual(presetSpot('bottom-right', { width: 130, height: 50 }, vp), { left: 1130, top: 730 }, 'minimised, in the same corner');
  assert.deepEqual(presetSpot('top-right', full, { width: 900, height: 600 }), { left: 240, top: 20 }, 'a smaller window: still its corner');
  // A narrow window, which the player nearly fills: left and right are the middle too, top and bottom still apply.
  assert.deepEqual(presetSpot('bottom-left', { width: 336, height: 92 }, { width: 360, height: 640 }), { left: 12, top: 528 });
  assert.deepEqual(presetSpot('top-right', { width: 336, height: 92 }, { width: 360, height: 640 }), { left: 12, top: 20 });
  assert.deepEqual(presetSpot('bottom-right', full, { width: 300, height: 60 }), { left: 8, top: 8 }, 'never out of a tiny window');
  for (const name of ['middle', 'toString', '__proto__', '', null]) assert.equal(presetSpot(name, full, vp), null, String(name));
});

test('only a place chosen from Position counts as one; where it was dragged never does, even in a corner', () => {
  assert.equal(presetOf(null), 'bottom-center', 'nothing saved: the default place');
  assert.equal(presetOf({ cx: 0.5, cy: 0.9125 }), null, "dragged to just where the default is: still the user's own place");
  assert.equal(presetOf({ cx: 0.2656, cy: 0.075, preset: 'top-left' }), 'top-left');
  assert.equal(presetOf({ cx: 0.2656, cy: 0.075, preset: 'constructor' }), null);
  assert.deepEqual(storedPlacement({ cx: 0.2, cy: 0.3, preset: 'top-left', at: 4, url: 'https://x.example/a' }), { cx: 0.2, cy: 0.3, preset: 'top-left' });
  assert.deepEqual(storedPlacement({ cx: 0.2, cy: 0.3, preset: 'middle' }), { cx: 0.2, cy: 0.3 });
  assert.equal(storedPlacement({ preset: 'top-left' }), null, 'a place is saved with its position');
  assert.deepEqual(placementFor({ 'a.com': { cx: 0.5, cy: 0.9, preset: 'bottom-center', at: 1 } }, 'a.com', { cx: 0.3, cy: 0.3 }),
    { cx: 0.5, cy: 0.9, preset: 'bottom-center' }, "a site's chosen place wins over the shared position");
  const kept = rememberPlacement({ 'a.com': { cx: 0.5, cy: 0.9, preset: 'bottom-center', at: 1 } }, 'b.com', { cx: 0.1, cy: 0.1, preset: 'nope' }, 2);
  assert.deepEqual(kept, { 'b.com': { cx: 0.1, cy: 0.1, at: 2 }, 'a.com': { cx: 0.5, cy: 0.9, preset: 'bottom-center', at: 1 } });
});

test('a chosen place is saved for its site only, over the shared position, until Home forgets it', async () => {
  const storage = slowStorage({ playerPosition: { cx: 0.3, cy: 0.3 }, playerPlacements: { 'b.com': { cx: 0.9, cy: 0.1, at: 1 } } });
  const store = createPlacementStore(storage, { now: () => 10 });
  await store.save('a.com', { cx: 0.5, cy: 0.9, preset: 'bottom-center' });
  assert.deepEqual(storage.data.playerPlacements['a.com'], { cx: 0.5, cy: 0.9, preset: 'bottom-center', at: 10 });
  assert.deepEqual({ ...(await store.load('a.com')).placement }, { cx: 0.5, cy: 0.9, preset: 'bottom-center' });
  assert.deepEqual({ ...(await store.load('b.com')).placement }, { cx: 0.9, cy: 0.1 });
  assert.deepEqual({ ...(await store.load('c.com')).placement }, { cx: 0.3, cy: 0.3 }, 'other sites keep the shared position');
  await store.save('c.com', { cx: 0.2, cy: 0.2 });
  assert.equal(storage.data.playerPlacements['a.com'].preset, 'bottom-center', "another site's save keeps it");
  await store.save('a.com', { cx: 0.5, cy: 0.9, preset: 'nowhere' });
  assert.deepEqual(storage.data.playerPlacements['a.com'], { cx: 0.5, cy: 0.9, at: 10 }, 'an unknown place is only a position');
  await store.save('a.com', null);
  assert.deepEqual(Object.keys(storage.data.playerPlacements).sort(), ['b.com', 'c.com']);
  assert.deepEqual(storage.data.playerPosition, { cx: 0.3, cy: 0.3 });
});
