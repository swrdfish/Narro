import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingsPatch, applySettingsPatch, rebaseSettings } from '../src/settings-patch.js';
import { serverCost, setServerCost } from '../src/local-profiles.js';

// Settings as a page holds them: three saved servers, the second in use.
function settings() {
  return {
    engine: 'localServer',
    rate: 1,
    openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin', instructions: 'Read well.' },
    kokoro: { voice: 'af_heart', device: 'auto' },
    localServer: { baseUrl: 'http://gpu.lan:8000/v1', model: 'kokoro', voices: '', voice: 'af_sky' },
    localServerProfiles: [
      { id: 'desk', name: 'Desk', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
      { id: 'gpu', name: 'GPU box', baseUrl: 'http://gpu.lan:8000/v1', model: 'kokoro', voices: '', voice: 'af_sky' },
      { id: 'laptop', name: 'Laptop', baseUrl: 'http://laptop.lan:8880/v1', model: 'orpheus', voices: 'tara', voice: 'tara' },
    ],
    activeLocalProfile: 'gpu',
  };
}

const SERVER = ['baseUrl', 'model', 'voices', 'voice'];
// settings.localServer is always a copy of the saved server in use.
function assertInUse(s) {
  const active = s.localServerProfiles.find((p) => p.id === s.activeLocalProfile);
  assert.ok(active, 'the server in use is a saved server');
  for (const field of SERVER) assert.equal(s.localServer[field], active[field], `localServer.${field} follows ${active.id}`);
}

// Two pages took the same settings; each saves its own edits onto what's stored when it saves.
function twoPages(edit1, edit2) {
  const stored = settings();
  const one = structuredClone(stored);
  const two = structuredClone(stored);
  edit1(one);
  edit2(two);
  applySettingsPatch(stored, settingsPatch(settings(), one));
  applySettingsPatch(stored, settingsPatch(settings(), two));
  return stored;
}

test('a patch holds only what was edited, compared field by field', () => {
  const base = settings();
  assert.deepEqual(settingsPatch(base, structuredClone(base)), [], 'nothing edited, nothing to save');
  const edited = structuredClone(base);
  edited.rate = 1.4;
  edited.openai.voice = 'cedar';
  edited.history = ['kept whole'];
  delete edited.kokoro.device;
  assert.deepEqual(settingsPatch(base, edited), [
    { op: 'set', path: ['rate'], value: 1.4 },
    { op: 'set', path: ['openai', 'voice'], value: 'cedar' },
    { op: 'unset', path: ['kokoro', 'device'] },
    { op: 'set', path: ['history'], value: ['kept whole'] },
  ]);
});

test('API keys are never compared or written', () => {
  const base = settings();
  const edited = structuredClone(base);
  edited.openai.apiKey = 'sk-typed-here';
  edited.localServer.apiKey = 'sk-server';
  edited.localServerProfiles[0].apiKey = 'sk-profile';
  edited.elevenlabs = { model: 'eleven_v3', apiKey: 'xi-new' };
  const patch = settingsPatch(base, edited);
  assert.doesNotMatch(JSON.stringify(patch), /sk-|xi-/);
  const stored = applySettingsPatch(settings(), [...patch, { op: 'set', path: ['openai', 'apiKey'], value: 'sk-forged' }]);
  assert.doesNotMatch(JSON.stringify(stored), /sk-|xi-/);
  assert.equal(stored.elevenlabs.model, 'eleven_v3');
});

test('two pages that edit different settings both keep their edits; the same setting, the later save', () => {
  const stored = twoPages((s) => { s.rate = 1.6; s.openai.voice = 'cedar'; }, (s) => { s.engine = 'openai'; s.openai.instructions = 'Calm.'; });
  assert.equal(stored.rate, 1.6);
  assert.equal(stored.openai.voice, 'cedar');
  assert.equal(stored.engine, 'openai');
  assert.equal(stored.openai.instructions, 'Calm.');
  assert.equal(twoPages((s) => { s.rate = 1.6; }, (s) => { s.rate = 0.8; }).rate, 0.8);
});

test('an edit to a server deleted elsewhere is dropped, and the server stays deleted', () => {
  // Page one edits the server in use (gpu); page two deletes it, which switches to the first.
  const stored = twoPages((s) => { s.localServer.model = 'orpheus'; s.localServerProfiles[1].model = 'orpheus'; }, (s) => {
    s.localServerProfiles.splice(1, 1);
    s.activeLocalProfile = 'desk';
    Object.assign(s.localServer, { baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' });
  });
  assert.deepEqual(stored.localServerProfiles.map((p) => p.id), ['desk', 'laptop']);
  assertInUse(stored);
  assert.equal(stored.localServer.baseUrl, 'http://localhost:8880/v1');

  // The other order: the deletion saved first, then the edit.
  const later = settings();
  const deleting = structuredClone(later);
  deleting.localServerProfiles.splice(1, 1);
  deleting.activeLocalProfile = 'desk';
  Object.assign(deleting.localServer, deleting.localServerProfiles[0]);
  delete deleting.localServer.id;
  delete deleting.localServer.name;
  const editing = structuredClone(later);
  editing.localServer.model = 'orpheus';
  editing.localServerProfiles[1].model = 'orpheus';
  applySettingsPatch(later, settingsPatch(settings(), deleting));
  applySettingsPatch(later, settingsPatch(settings(), editing));
  assert.deepEqual(later.localServerProfiles.map((p) => p.id), ['desk', 'laptop']);
  assert.ok(!later.localServerProfiles.some((p) => p.model === 'orpheus' && p.id !== 'laptop'), 'no other server gets the edit');
  assertInUse(later);
});

test('an edit to the server in use goes to the server it was, even after another page switched', () => {
  // Page one edits gpu (in use when it loaded) through localServer only; page two switched to laptop.
  const stored = twoPages((s) => { s.localServer.voice = 'af_bella'; }, (s) => {
    s.activeLocalProfile = 'laptop';
    Object.assign(s.localServer, { baseUrl: 'http://laptop.lan:8880/v1', model: 'orpheus', voices: 'tara', voice: 'tara' });
  });
  assert.equal(stored.activeLocalProfile, 'laptop');
  assert.equal(stored.localServerProfiles.find((p) => p.id === 'gpu').voice, 'af_bella');
  assert.equal(stored.localServer.voice, 'tara', "laptop's voice, not gpu's");
  assertInUse(stored);
});

test('switching to a server another page just edited shows its edit; servers added on two pages are both kept', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const base = settings();
    const switching = structuredClone(base);
    switching.activeLocalProfile = 'laptop';
    Object.assign(switching.localServer, { baseUrl: 'http://laptop.lan:8880/v1', model: 'orpheus', voices: 'tara', voice: 'tara' });
    const editing = structuredClone(base);
    editing.localServerProfiles[2].model = 'orpheus-3b';
    const stored = settings();
    const patches = [settingsPatch(base, switching), settingsPatch(base, editing)];
    for (const i of order) applySettingsPatch(stored, patches[i]);
    assert.equal(stored.activeLocalProfile, 'laptop');
    assert.equal(stored.localServer.model, 'orpheus-3b', `order ${order}`);
    assertInUse(stored);
  }

  const stored = twoPages((s) => {
    s.localServerProfiles.push({ id: 'one', name: 'One', baseUrl: 'http://one.lan/v1', model: 'm', voices: '', voice: 'v' });
    s.activeLocalProfile = 'one';
    Object.assign(s.localServer, { baseUrl: 'http://one.lan/v1', model: 'm', voices: '', voice: 'v' });
  }, (s) => {
    s.localServerProfiles.push({ id: 'two', name: 'Two', baseUrl: 'http://two.lan/v1', model: 'm', voices: '', voice: 'v' });
  });
  assert.deepEqual(stored.localServerProfiles.map((p) => p.id), ['desk', 'gpu', 'laptop', 'one', 'two']);
  assert.equal(stored.activeLocalProfile, 'one');
  assertInUse(stored);
});

test('deleting on two pages never leaves no server; a switch to a deleted server is dropped', () => {
  const two = settings();
  two.localServerProfiles.pop();
  const one = structuredClone(two);
  const other = structuredClone(two);
  one.localServerProfiles.splice(0, 1); // desk
  other.localServerProfiles.splice(1, 1); // gpu, in use
  other.activeLocalProfile = 'desk';
  Object.assign(other.localServer, { baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' });
  const stored = structuredClone(two);
  applySettingsPatch(stored, settingsPatch(two, one));
  applySettingsPatch(stored, settingsPatch(two, other));
  assert.equal(stored.localServerProfiles.length, 1);
  assertInUse(stored);

  const base = settings();
  const switching = structuredClone(base);
  switching.activeLocalProfile = 'laptop';
  const deleting = structuredClone(base);
  deleting.localServerProfiles.pop();
  const after = settings();
  applySettingsPatch(after, settingsPatch(base, deleting));
  applySettingsPatch(after, settingsPatch(base, switching));
  assert.equal(after.activeLocalProfile, 'gpu');
  assertInUse(after);
});

test('a patch is the same applied twice, and never reaches the object prototypes', () => {
  const base = settings();
  const edited = structuredClone(base);
  edited.rate = 2;
  edited.localServerProfiles.push({ id: 'new', name: 'New', baseUrl: 'http://new/v1', model: '', voices: '', voice: '' });
  const patch = settingsPatch(base, edited);
  const once = applySettingsPatch(settings(), patch);
  assert.deepEqual(applySettingsPatch(structuredClone(once), patch), once);

  applySettingsPatch(settings(), [
    { op: 'set', path: ['__proto__', 'polluted'], value: true },
    { op: 'set', path: ['openai', 'constructor'], value: true },
    { op: 'set', path: ['kokoro'], value: JSON.parse('{"__proto__": {"polluted": true}, "voice": "x"}') },
    { op: 'add-server', server: { id: '__proto__' } },
  ]);
  assert.equal({}.polluted, undefined);
});

test('settings from before saved servers are patched as ordinary settings, and a saved server follows', () => {
  const base = { engine: 'localServer', localServer: { baseUrl: 'http://a/v1', model: 'm', voices: '', voice: 'v' } };
  const edited = structuredClone(base);
  edited.localServer.voice = 'w';
  const patch = settingsPatch(base, edited);
  assert.deepEqual(patch, [{ op: 'set', path: ['localServer', 'voice'], value: 'w' }]);
  // Meanwhile another page made the first saved server.
  const stored = { ...structuredClone(base), localServerProfiles: [{ id: 'default', name: 'a', baseUrl: 'http://a/v1', model: 'm', voices: '', voice: 'v' }], activeLocalProfile: 'default' };
  applySettingsPatch(stored, patch);
  assertInUse(stored);
  assert.equal(stored.localServer.voice, 'w');
});

test('a page moved onto settings stored elsewhere keeps what it changed and takes the rest', () => {
  const base = settings();
  const page = structuredClone(base);
  page.rate = 1.8; // typed here, not yet saved
  page.localServerProfiles[0].name = 'Desk (renamed)';
  const incoming = settings();
  incoming.openai.voice = 'cedar'; // saved by the popup
  incoming.localServerProfiles.splice(0, 1); // desk deleted in another tab
  const next = rebaseSettings(base, page, incoming);
  assert.equal(next.rate, 1.8);
  assert.equal(next.openai.voice, 'cedar');
  assert.deepEqual(next.localServerProfiles.map((p) => p.id), ['gpu', 'laptop']);
  assert.equal(incoming.rate, 1, 'the incoming settings are left alone');
  // Its own save coming back changes nothing.
  const saved = applySettingsPatch(structuredClone(incoming), settingsPatch(base, page));
  assert.deepEqual(rebaseSettings(base, next, saved), next);
});

test('backup voices are one list: a removal in one tab survives another tab saving something else, and the later list wins whole', () => {
  const a = { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } };
  const b = { engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } };
  const c = { engine: 'piper', options: { voice: 'en_US-lessac-medium' } };
  const base = () => ({ ...settings(), fallbacks: [a, b] });
  const run = (edit1, edit2) => {
    const stored = base();
    const one = structuredClone(stored);
    const two = structuredClone(stored);
    edit1(one);
    edit2(two);
    applySettingsPatch(stored, settingsPatch(base(), one));
    applySettingsPatch(stored, settingsPatch(base(), two));
    return stored;
  };
  // Tab one removes a backup; tab two, opened before, changes the speed.
  let stored = run((s) => { s.fallbacks = [b]; }, (s) => { s.rate = 1.4; });
  assert.deepEqual([stored.fallbacks, stored.rate], [[b], 1.4]);
  assert.deepEqual(settingsPatch(base(), { ...base(), rate: 1.4 }), [{ op: 'set', path: ['rate'], value: 1.4 }], 'no list in a patch that left it alone');
  // Both edit the list: the later save's list, never a mix of the two.
  stored = run((s) => { s.fallbacks = [b]; }, (s) => { s.fallbacks = [a, b, c]; });
  assert.deepEqual(stored.fallbacks, [a, b, c]);
  stored = run((s) => { s.fallbacks = [a, b, c]; }, (s) => { s.fallbacks = [b]; });
  assert.deepEqual(stored.fallbacks, [b]);
});

// --- What a saved server costs travels with it between pages, and only for its address ---

const freeAt = (s, id) => {
  const server = s.localServerProfiles.find((p) => p.id === id);
  setServerCost(server, 'free');
  return server;
};
const costOf = (s, id) => {
  const server = s.localServerProfiles.find((p) => p.id === id);
  return [server.cost, server.costAt];
};

test('cost: marked on one page, it reaches the stored settings and the other page; Unknown stores nothing', () => {
  const stored = settings();
  const page = structuredClone(stored);
  freeAt(page, 'gpu');
  const other = structuredClone(stored);
  applySettingsPatch(stored, settingsPatch(settings(), page));
  assert.deepEqual(costOf(stored, 'gpu'), ['free', 'http://gpu.lan:8000/v1']);
  assert.equal(serverCost(stored), 'free');
  const shown = rebaseSettings(settings(), other, stored);
  assert.equal(serverCost(shown), 'free', 'the other page takes it');
  // Back to Unknown on the other page: nothing is left of it.
  setServerCost(shown.localServerProfiles.find((p) => p.id === 'gpu'), 'unknown');
  applySettingsPatch(stored, settingsPatch(structuredClone(stored), shown));
  assert.deepEqual(costOf(stored, 'gpu'), [undefined, undefined]);
  assert.equal(Object.hasOwn(stored.localServerProfiles[1], 'cost'), false);
});

test('cost: "free" marked on a page for an address another page has changed since is Unknown once saved', () => {
  const base = settings();
  const stored = structuredClone(base);
  // Page B moves the GPU box and saves first.
  const b = structuredClone(base);
  b.localServer.baseUrl = 'http://gpu.lan:8001/v1';
  applySettingsPatch(stored, settingsPatch(base, b));
  // Page A, still showing the old address, marks it free and saves after.
  const a = structuredClone(base);
  freeAt(a, 'gpu');
  applySettingsPatch(stored, settingsPatch(base, a));
  assert.equal(stored.localServer.baseUrl, 'http://gpu.lan:8001/v1');
  assert.deepEqual(costOf(stored, 'gpu'), [undefined, undefined], 'said of the old address: dropped');
  assert.equal(serverCost(stored), 'unknown');
  // And page A, moved onto what's stored, shows Unknown too.
  assert.equal(serverCost(rebaseSettings(base, a, stored)), 'unknown');
});

test('cost: an address changed on a page after "free" was saved elsewhere takes the free mark with it', () => {
  const base = settings();
  freeAt(base, 'gpu');
  const stored = structuredClone(base);
  const a = structuredClone(base);
  a.localServer.baseUrl = 'http://elsewhere.lan:8000/v1';
  applySettingsPatch(stored, settingsPatch(base, a));
  assert.deepEqual(costOf(stored, 'gpu'), [undefined, undefined]);
  // Through an edit of settings.localServer alone too (a page that keeps the saved server as it was).
  const flatOnly = structuredClone(base);
  const store2 = structuredClone(base);
  flatOnly.localServer.baseUrl = 'http://elsewhere.lan:8000/v1';
  applySettingsPatch(store2, settingsPatch(base, flatOnly));
  assert.deepEqual([store2.localServerProfiles[1].baseUrl, ...costOf(store2, 'gpu')], ['http://elsewhere.lan:8000/v1', undefined, undefined]);
  // An edit that leaves the address alone keeps it.
  const renamed = structuredClone(base);
  renamed.localServerProfiles[1].name = 'GPU';
  const store3 = structuredClone(base);
  applySettingsPatch(store3, settingsPatch(base, renamed));
  assert.deepEqual(costOf(store3, 'gpu'), ['free', 'http://gpu.lan:8000/v1']);
});

test('cost: a server added on a page arrives with what it was said to cost; paid stays paid when moved elsewhere', () => {
  const base = settings();
  const page = structuredClone(base);
  page.localServerProfiles.push({ id: 'rented', name: 'Rented', baseUrl: 'https://tts.example/v1', model: 'm', voices: '', voice: 'v', cost: 'paid' });
  const stored = structuredClone(base);
  applySettingsPatch(stored, settingsPatch(base, page));
  assert.deepEqual(costOf(stored, 'rented'), ['paid', undefined]);
  const moved = structuredClone(stored);
  moved.localServerProfiles.find((p) => p.id === 'rented').baseUrl = 'https://other.example/v1';
  applySettingsPatch(stored, settingsPatch(structuredClone(stored), moved));
  assert.deepEqual(costOf(stored, 'rented'), ['paid', undefined]);
  // Junk in a patch is never kept as a cost.
  applySettingsPatch(stored, [{ op: 'edit-server', id: 'desk', field: 'cost', value: 'free' }]);
  assert.deepEqual(costOf(stored, 'desk'), [undefined, undefined], 'free without the endpoint it was said for');
});
