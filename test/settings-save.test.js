import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { STORE_KEY } from '../src/secrets.js';

// A chrome.storage area: values copied in and out, every write counted. (Kept here, so this test
// runs on any branch with the key store.)
function storageArea() {
  const data = new Map();
  const writes = [];
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  return {
    data,
    writes,
    async get(keys) {
      const list = keys == null ? [...data.keys()] : [].concat(keys);
      return Object.fromEntries(list.filter((key) => data.has(key)).map((key) => [key, copy(data.get(key))]));
    },
    async set(items) {
      writes.push(Object.keys(items));
      for (const [key, value] of Object.entries(items)) data.set(key, copy(value));
    },
    async remove(keys) {
      for (const key of [].concat(keys)) data.delete(key);
    },
    clear() { data.clear(); },
  };
}

// settings.js over the real key store (secrets.js), as Narro's pages use it: one Chrome profile.
const local = storageArea();
const session = storageArea();
globalThis.chrome = { storage: { local, session } };
globalThis.location = new URL('chrome-extension://narro/options.html');
const { getSettings, saveSettingsChanges, updateSettings, settingsFrom, settingsCopy } = await import('../src/settings.js');

beforeEach(() => {
  local.clear();
  session.clear();
  local.writes.length = 0;
});

const stored = () => local.data.get('settings');

test('a page saves only its own edits, onto changes saved elsewhere since it loaded', async () => {
  await local.set({ settings: { engine: 'kokoro', rate: 1, openai: { voice: 'marin' } } });
  const base = await getSettings();
  const page = structuredClone(base);
  page.rate = 1.5;
  // The popup switches voice while this page is open, and the player changes the speed of reading.
  await updateSettings((s) => { s.engine = 'openai'; s.openai.voice = 'cedar'; });
  const { patch, changed } = await saveSettingsChanges(base, page);
  assert.deepEqual(patch, [{ op: 'set', path: ['rate'], value: 1.5 }]);
  assert.equal(changed, true);
  assert.equal(stored().engine, 'openai');
  assert.equal(stored().openai.voice, 'cedar');
  assert.equal(stored().rate, 1.5);
});

test('nothing edited, nothing written', async () => {
  await local.set({ settings: { engine: 'kokoro' } });
  const base = await getSettings();
  const writes = local.writes.length;
  assert.deepEqual(await saveSettingsChanges(base, structuredClone(base)), { patch: [], changed: false });
  assert.equal(local.writes.length, writes);
});

test("a key in the page's copy is never saved, in the settings or as a key", async () => {
  await local.set({ settings: { engine: 'openai' } });
  const base = await getSettings();
  const page = structuredClone(base);
  page.openai.apiKey = 'sk-typed-on-the-page';
  page.localServer.apiKey = 'sk-server';
  page.rate = 1.2;
  await saveSettingsChanges(base, page);
  assert.equal(stored().rate, 1.2);
  assert.doesNotMatch(JSON.stringify([...local.data, ...session.data]), /sk-/);
  assert.equal(local.data.get(STORE_KEY), undefined, 'the key store is untouched');
});

test('saves from two pages at the same moment, under the one lock, keep both edits', async () => {
  const desk = { id: 'desk', name: '', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' };
  await local.set({ settings: { engine: 'kokoro', rate: 1, localServerProfiles: [desk], activeLocalProfile: 'desk' } });
  const one = await getSettings();
  const two = await getSettings();
  const a = structuredClone(one);
  const b = structuredClone(two);
  a.rate = 0.9;
  a.localServerProfiles[0].name = 'Desk';
  b.kokoro.voice = 'af_bella';
  b.autoScroll = false;
  await Promise.all([saveSettingsChanges(one, a), saveSettingsChanges(two, b)]);
  const after = settingsFrom(stored());
  assert.equal(after.rate, 0.9);
  assert.equal(after.localServerProfiles[0].name, 'Desk');
  assert.equal(after.kokoro.voice, 'af_bella');
  assert.equal(after.autoScroll, false);
});

test('a page copy never replays an edit over a later change, even when its save changed nothing', async () => {
  await local.set({ settings: { engine: 'kokoro', rate: 1 } });
  const page = settingsCopy(await getSettings());
  let mine = structuredClone(page.base);
  // The popup chose OpenAI while this page was still opening, before it listened for changes, so the
  // page never hears of it. Then the page chooses OpenAI too: its save changes nothing, and Chrome
  // tells no page about a value that didn't change.
  await updateSettings((s) => { s.engine = 'openai'; });
  mine.engine = 'openai';
  const writes = local.writes.length;
  await page.save(mine);
  assert.equal(stored().engine, 'openai');
  // Then the popup chooses Kokoro again; this page takes that, and its next save (of the speed) keeps it.
  await updateSettings((s) => { s.engine = 'kokoro'; });
  mine = page.take(stored(), mine);
  assert.equal(mine.engine, 'kokoro', 'the choice made in the popup shows');
  mine.rate = 1.3;
  await page.save(mine);
  assert.equal(stored().engine, 'kokoro');
  assert.equal(stored().rate, 1.3);
  assert.ok(local.writes.length > writes);
});

test("a page copy keeps edits not yet saved when another page's save arrives, and takes the rest", async () => {
  await local.set({ settings: { engine: 'kokoro', rate: 1, autoScroll: true } });
  const one = settingsCopy(await getSettings());
  const two = settingsCopy(await getSettings());
  let a = structuredClone(one.base);
  let b = structuredClone(two.base);
  a.rate = 1.7; // typed, its save still waiting
  b.autoScroll = false;
  await two.save(b);
  b = two.take(stored(), b);
  a = one.take(stored(), a);
  assert.equal(a.rate, 1.7);
  assert.equal(a.autoScroll, false);
  await one.save(a);
  a = one.take(stored(), a);
  b = two.take(stored(), b);
  assert.deepEqual([stored().rate, stored().autoScroll], [1.7, false]);
  assert.deepEqual([b.rate, b.autoScroll], [1.7, false]);
  assert.deepEqual(settingsFrom(stored()), a);
});
