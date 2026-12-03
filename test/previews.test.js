import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { previewTier, previewDecision, previewPrefs, previewEstimate, previewKey, safeSampleUrl, previewText, DEFAULT_PREVIEWS, PREVIEW_SECONDS, PREVIEW_TEXT, PREVIEW_TEXTS } from '../src/previews.js';
import { kitten2Languages } from '../src/kitten2.js';
import { normaliseTarget, targetSettings, canReadWith, voiceAccess, sameVoice, voiceIdentity, voiceTarget } from '../src/voice-targets.js';
import { withEngineKey } from '../src/secrets.js';
import { DEFAULT_SETTINGS, KITTEN2_MODEL_IDS, SUPERTONIC_LANGUAGES } from '../src/settings.js';
import { setServerCost } from '../src/local-profiles.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const settings = (overrides = {}) => ({ ...structuredClone(DEFAULT_SETTINGS), ...overrides });

test('Previews: in-browser and system voices are free, cloud voices paid, a local server of unknown cost', () => {
  for (const engine of ['kokoro', 'supertonic', 'piper', 'kitten', 'system']) assert.equal(previewTier({ engine }), 'free', engine);
  for (const engine of ['openai', 'gemini', 'openrouter']) assert.equal(previewTier({ engine }), 'paid', engine);
  assert.equal(previewTier({ engine: 'localServer' }), 'unknown');
  assert.equal(previewTier({ engine: 'elevenlabs' }), 'paid', 'no sample recording: a speech request');
  assert.equal(previewTier({ engine: 'elevenlabs' }, { sampleUrl: 'https://storage.example/sample.mp3' }), 'free');
  assert.equal(previewTier({ engine: 'elevenlabs' }, { sampleUrl: 'http://storage.example/sample.mp3' }), 'paid', 'only https samples');
  assert.equal(previewTier({ engine: 'mystery' }), 'unknown');
});

test('Previews: asked-for previews always play; automatic ones play free voices, and others only once agreed to', () => {
  const defaults = previewPrefs({});
  assert.deepEqual(defaults, DEFAULT_PREVIEWS);
  for (const tier of ['free', 'paid', 'unknown']) assert.deepEqual(previewDecision(tier, 'explicit', defaults), { allowed: true }, tier);
  assert.deepEqual(previewDecision('free', 'auto', defaults), { allowed: true });
  assert.deepEqual(previewDecision('paid', 'auto', defaults), { allowed: false, code: 'needs-opt-in' });
  assert.deepEqual(previewDecision('unknown', 'auto', defaults), { allowed: false, code: 'needs-opt-in' });
  // Paid voices and local servers each have their own switch.
  const paidOn = previewPrefs({ previews: { autoPaid: true } });
  assert.deepEqual(previewDecision('paid', 'auto', paidOn), { allowed: true });
  assert.deepEqual(previewDecision('unknown', 'auto', paidOn), { allowed: false, code: 'needs-opt-in' }, 'paid does not include servers');
  const serversOn = previewPrefs({ previews: { autoUnknown: true } });
  assert.deepEqual(previewDecision('unknown', 'auto', serversOn), { allowed: true });
  assert.deepEqual(previewDecision('paid', 'auto', serversOn), { allowed: false, code: 'needs-opt-in' });
  assert.deepEqual(previewDecision('anything', 'auto', paidOn), { allowed: false, code: 'needs-opt-in' }, 'an unknown tier is unknown cost');
  // With previews on switching voice off, none play by themselves, whatever the other switches say.
  const freeOff = previewPrefs({ previews: { autoFree: false, autoPaid: true, autoUnknown: 'yes' } });
  assert.deepEqual(freeOff, { autoFree: false, autoPaid: true, autoUnknown: false }, 'only booleans are taken from the settings');
  for (const tier of ['free', 'paid', 'unknown']) assert.deepEqual(previewDecision(tier, 'auto', freeOff), { allowed: false, code: 'auto-off' }, tier);
  assert.deepEqual(previewDecision('paid', 'explicit', freeOff), { allowed: true }, 'pressing Preview always plays');
  assert.deepEqual(previewDecision('paid', 'anything-else', defaults), { allowed: true }, 'anything not "auto" was asked for');
});

test('Previews: the default settings turn automatic paid previews off', () => {
  assert.deepEqual(DEFAULT_SETTINGS.previews, { autoFree: true, autoPaid: false, autoUnknown: false });
});

test('Previews: a paid preview costs a fraction of a cent, estimated from the per-minute price in force', () => {
  const gemini = { engine: 'gemini', gemini: { model: 'gemini-3.8-flash-tts' } };
  assert.equal(previewEstimate(gemini, models.cost, new Date('2026-12-03T12:00:00')), 0.0135 * PREVIEW_SECONDS / 60);
  assert.equal(previewEstimate(gemini, models.cost, new Date('2027-01-02T12:00:00')), 0.027 * PREVIEW_SECONDS / 60, 'the January price');
  assert.ok(previewEstimate({ engine: 'openai', openai: { model: 'gpt-realtime-2.1-mini' } }, models.cost) < 0.01);
  assert.equal(previewEstimate({ engine: 'openrouter', openrouter: { model: 'google/gemini-3.8-flash-tts' } }, models.cost), null, 'no price known: no figure invented');
  assert.equal(previewEstimate({ engine: 'localServer', localServer: { model: 'kokoro' } }, models.cost), null, 'a server: cost unknown');
  assert.equal(previewEstimate({ engine: 'kokoro', kokoro: { voice: 'af_heart' } }, models.cost), 0);
  // A server the reader marked free previews by itself like an in-browser voice; marked paid, as paid.
  const marked = (cost) => {
    const profile = { id: 'g', baseUrl: 'http://x/v1' };
    if (!setServerCost(profile, cost)) profile.cost = cost;
    return { engine: 'localServer', activeLocalProfile: 'g', localServerProfiles: [profile], localServer: { baseUrl: 'http://x/v1' } };
  };
  assert.deepEqual(['free', 'paid', 'other', undefined].map((cost) => previewTier(marked(cost))), ['free', 'paid', 'unknown', 'unknown']);
  const elsewhere = marked('free');
  elsewhere.localServer.baseUrl = 'http://y/v1';
  assert.equal(previewTier(elsewhere), 'unknown', 'free was said of the saved server, and speech would go elsewhere');
});

test('Previews: ElevenLabs bills the text, so its preview costs the sentence’s characters; a sample costs nothing', () => {
  const eleven = (model) => ({ engine: 'elevenlabs', elevenlabs: { model, voiceId: 'v1' } });
  assert.equal(PREVIEW_TEXT.length, 52);
  // Exactly the characters sent, at the per-1,000-characters rate in force (not a duration estimate).
  assert.equal(previewEstimate(eleven('eleven_flash_v2_5'), models.cost), (52 / 1000) * 0.04);
  assert.equal(previewEstimate(eleven('eleven_v3'), models.cost), (52 / 1000) * 0.08);
  assert.equal(previewEstimate(eleven('eleven_v3'), { elevenlabs: { eleven_v3: { prices: [{ perMinute: 0.08 }] } } }), 0.08 * PREVIEW_SECONDS / 60,
    'with only a per-minute figure, the duration estimate');
  assert.equal(previewEstimate(eleven('eleven_v3'), models.cost, new Date(), { sampleUrl: 'https://storage.googleapis.com/eleven-public-prod/sample.mp3' }), 0,
    'a prerecorded sample is played as it is');
  assert.equal(previewEstimate(eleven('not-a-model'), models.cost), null, 'no rate: unknown, not made up');
});

test('Previews: kept by engine, speech settings and text, never by key', () => {
  const a = previewKey({ engine: 'gemini', gemini: { apiKey: 'one', model: 'm', voice: 'Wren' } });
  const b = previewKey({ engine: 'gemini', gemini: { apiKey: 'two', model: 'm', voice: 'Wren' } });
  assert.equal(a, b);
  assert.doesNotMatch(a, /one/);
  assert.notEqual(a, previewKey({ engine: 'gemini', gemini: { apiKey: 'one', model: 'm', voice: 'Kore' } }));
});

test('Previews: only https sample addresses, without credentials, are played', () => {
  assert.equal(safeSampleUrl('https://cdn.example/a.mp3'), 'https://cdn.example/a.mp3');
  for (const url of ['http://cdn.example/a.mp3', 'javascript:alert(1)', 'data:audio/mp3;base64,AA', 'https://user:pw@cdn.example/a.mp3', '', null]) {
    assert.equal(safeSampleUrl(url), null, String(url));
  }
});

test('Voice targets: only known engines and their own speech fields are kept; never a key', () => {
  assert.equal(normaliseTarget({ engine: '__proto__' }), null);
  assert.equal(normaliseTarget({ engine: 'nope' }), null);
  assert.equal(normaliseTarget('kokoro'), null);
  assert.deepEqual(
    normaliseTarget({ engine: 'gemini', options: { voice: 'Wren', apiKey: 'stolen', model: 'gemini-3.8-flash-tts', bogus: 1, nested: { a: 1 } } }),
    { engine: 'gemini', options: { voice: 'Wren', model: 'gemini-3.8-flash-tts' } },
  );
  assert.deepEqual(
    normaliseTarget({ engine: 'localServer', profile: 'p2', options: { voice: 'af_sky', baseUrl: 'http://evil.example/v1', voices: 'x', apiKey: 'k' } }),
    { engine: 'localServer', options: { voice: 'af_sky' }, profile: 'p2' },
    "a local server's address comes from its saved server, never from a target",
  );
});

test('Voice targets: a target is a snapshot; editing the main voice changes no backup', () => {
  const saved = settings({ engine: 'gemini', gemini: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } });
  const target = voiceTarget(saved);
  assert.deepEqual(target, { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } });
  assert.equal(JSON.stringify(target).includes('apiKey'), false);
  const edited = settings({ engine: 'openai', gemini: { model: 'gemini-3.8-pro-tts', voice: 'Puck' } });
  const voice = targetSettings(edited, target);
  assert.equal(voice.engine, 'gemini');
  assert.deepEqual(voice.gemini, { model: 'gemini-3.8-flash-tts', voice: 'Kore' }, 'the snapshot, not the edited settings');
  assert.equal(voice.rate, edited.rate, 'general settings still come from the settings');
  assert.equal(edited.gemini.voice, 'Puck', 'the settings are left alone');
  assert.deepEqual(targetSettings(edited, { engine: 'gemini', options: { voice: 'Wren' } }).gemini, { ...DEFAULT_SETTINGS.gemini, voice: 'Wren' }, 'missing options are the defaults');
});

test("Voice targets: a saved server is read with its own address and its own key, never the main one's", async () => {
  const profiles = [
    { id: 'desk', name: 'Desk', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voice: 'af_heart', voices: '' },
    { id: 'lab', name: 'Lab', baseUrl: 'http://192.168.1.20:8880/v1', model: 'orpheus', voice: 'tara', voices: '' },
  ];
  const saved = settings({ engine: 'localServer', localServerProfiles: profiles, activeLocalProfile: 'desk', localServer: { ...profiles[0] } });
  const lab = targetSettings(saved, { engine: 'localServer', profile: 'lab', options: { voice: 'leo' } });
  assert.equal(lab.localServer.baseUrl, 'http://192.168.1.20:8880/v1');
  assert.equal(lab.localServer.model, 'orpheus');
  assert.equal(lab.localServer.voice, 'leo');
  assert.equal(lab.activeLocalProfile, 'lab');
  assert.equal(voiceAccess(lab).secretId, 'profile:lab');
  const asked = [];
  const withKey = await withEngineKey(lab, { use: async (id) => { asked.push(id); return 'lab-key'; } });
  assert.deepEqual(asked, ['profile:lab'], "only the backup server's key is read");
  assert.equal(withKey.localServer.apiKey, 'lab-key');
  assert.equal(targetSettings(saved, { engine: 'localServer', profile: 'gone' }), null);
  assert.deepEqual(voiceTarget(saved), { engine: 'localServer', options: { model: 'kokoro', voice: 'af_heart' }, profile: 'desk' });
  // Before any server is saved, the server in use is "default", as secrets.js keys it.
  const fresh = settings({ engine: 'localServer' });
  assert.equal(targetSettings(fresh, { engine: 'localServer', profile: 'default' }).localServer.baseUrl, DEFAULT_SETTINGS.localServer.baseUrl);
});

test('Voice targets: two voices on one engine are different voices; the same voice in another order is not', () => {
  const base = settings();
  const kore = targetSettings(base, { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } });
  const wren = targetSettings(base, { engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Wren' } });
  const koreAgain = targetSettings(base, { engine: 'gemini', options: { voice: 'Kore', model: 'gemini-3.8-flash-tts' } });
  assert.equal(sameVoice(kore, wren), false);
  assert.equal(sameVoice(kore, koreAgain), true);
  assert.equal(voiceIdentity({ ...kore, gemini: { ...kore.gemini, apiKey: 'k' } }), voiceIdentity(kore), 'a key is no part of a voice');
  const profiles = [{ id: 'a', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voice: 'af_heart' }, { id: 'b', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voice: 'af_heart' }];
  const withServers = settings({ localServerProfiles: profiles, activeLocalProfile: 'a' });
  assert.equal(sameVoice(targetSettings(withServers, { engine: 'localServer', profile: 'a' }), targetSettings(withServers, { engine: 'localServer', profile: 'b' })), false, 'two saved servers, two keys');
  assert.equal(voiceIdentity({ engine: 'nope' }), null);
});

test('Voice targets: usable only with its key saved and readable, and access already granted; nothing is requested', async () => {
  const granted = new Set(['https://generativelanguage.googleapis.com/*']);
  const hasAccess = async (origins) => origins.every((o) => granted.has(o));
  let stateReads = 0;
  const keys = (state) => ({ hasAccess, keyState: async () => { stateReads++; return state; } });
  const open = { locked: false, unreadable: false, ids: ['gemini', 'openai'] };
  const base = settings();
  assert.deepEqual(await canReadWith({ ...base, engine: 'kokoro' }, keys(open)), { ok: true });
  assert.deepEqual(await canReadWith({ ...base, engine: 'system' }, keys(open)), { ok: true });
  assert.equal(stateReads, 0, 'a voice without a key never looks at the key store');
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, keys(open)), { ok: true });
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, keys({ ...open, ids: [] })), { ok: false, code: 'no-key' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, keys({ locked: true, ids: null })), { ok: false, code: 'locked' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'kokoro' }, keys({ locked: true, ids: null })), { ok: true }, 'in-browser voices work while keys are locked');
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, keys({ unreadable: true, ids: null })), { ok: false, code: 'unreadable' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, { hasAccess, keyState: async () => { throw new Error('no store'); } }), { ok: false, code: 'unreadable' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'openai' }, keys(open)), { ok: false, code: 'no-access' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'localServer' }, keys(open)), { ok: false, code: 'no-access' }, "a local server's key is optional, but its access isn't");
  assert.deepEqual(await canReadWith({ ...base, engine: 'localServer' }, keys({ locked: true, ids: null })), { ok: false, code: 'locked' }, "its key, if any, can't be read while locked");
  // Locked, the store still lists the saved keys (secrets.js state()): a server without one reads on.
  const loopback = { ...base, engine: 'localServer', localServerProfiles: [{ id: 'desk', name: 'Desk', baseUrl: 'http://127.0.0.1:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' }],
    activeLocalProfile: 'desk', localServer: { ...base.localServer, baseUrl: 'http://127.0.0.1:8880/v1' } };
  const withLoopback = { hasAccess: async () => true, keyState: async () => ({ locked: true, ids: ['gemini', 'profile:garage'] }) };
  assert.equal(voiceAccess(loopback).secretId, 'profile:desk');
  assert.deepEqual(await canReadWith(loopback, withLoopback), { ok: true }, 'a keyless server, while a cloud key is locked');
  assert.deepEqual(await canReadWith({ ...loopback, activeLocalProfile: 'garage', localServerProfiles: [{ ...loopback.localServerProfiles[0], id: 'garage' }] }, withLoopback),
    { ok: false, code: 'locked' }, 'a server whose saved key is locked');
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, { hasAccess: async () => true, keyState: async () => ({ locked: true, ids: ['gemini'] }) }), { ok: false, code: 'locked' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'gemini' }, { hasAccess: async () => true, keyState: async () => ({ locked: true, ids: [] }) }), { ok: false, code: 'no-key' },
    'no key saved for it at all: unlocking would not help');
  assert.deepEqual(await canReadWith({ ...base, engine: 'localServer', localServer: { ...base.localServer, baseUrl: 'ftp://x' } }, keys(open)), { ok: false, code: 'no-access' });
  assert.deepEqual(await canReadWith({ ...base, engine: 'mystery' }, keys(open)), { ok: false, code: 'unknown-engine' });
  assert.deepEqual(voiceAccess({ ...base, engine: 'localServer' }).origins, ['http://localhost/*']);
});

test('Previews: a Kitten TTS 2, Supertonic or Piper voice previews in its own language; every other voice in English', () => {
  const kitten = (model, language) => ({ engine: 'kitten', kitten: { model, language, weights: 'int8', voice: '' } });
  assert.equal(previewText(kitten('kitten-2-mini', 'ja')), 'こんにちは。記事を読み上げると、こんな声になります。');
  assert.equal(previewText(kitten('kitten-2-mini', 'en')), PREVIEW_TEXT);
  assert.equal(previewText({ engine: 'kitten', kitten: { voice: 'Jasper' } }), PREVIEW_TEXT, 'Nano 0.8');
  assert.equal(previewText({ engine: 'openai', kitten: kitten('kitten-2-mini', 'ja').kitten }), PREVIEW_TEXT, 'only the voice in use counts');
  // Supertonic: each of its languages, in that language.
  const supertonic = (language) => ({ ...DEFAULT_SETTINGS, engine: 'supertonic', supertonic: { ...DEFAULT_SETTINGS.supertonic, language } });
  for (const language of Object.keys(SUPERTONIC_LANGUAGES)) {
    assert.equal(previewText(supertonic(language)), language === 'en' ? PREVIEW_TEXT : PREVIEW_TEXTS[language], `Supertonic in ${language}`);
  }
  assert.equal(previewText(supertonic('ko')), '안녕하세요! 기사를 소리 내어 읽으면 이런 목소리가 나요.');
  assert.equal(previewText(supertonic('xx')), PREVIEW_TEXT, 'a language without a sentence: English');
  assert.equal(previewText({ engine: 'openai', supertonic: { language: 'ko' } }), PREVIEW_TEXT);
  // Piper: each voice in its own language, from its name.
  const piper = (voice) => ({ ...DEFAULT_SETTINGS, engine: 'piper', piper: { voice } });
  for (const voice of Object.keys(models.piper)) {
    const language = voice.slice(0, 2);
    assert.equal(previewText(piper(voice)), language === 'en' ? PREVIEW_TEXT : PREVIEW_TEXTS[language], `Piper ${voice}`);
  }
  assert.equal(previewText(piper('de_DE-thorsten-high')), 'Hallo! So klinge ich, wenn ich einen Artikel vorlese.');
  assert.equal(previewText(piper('pt_BR-faber-medium')), PREVIEW_TEXTS.pt);
  assert.equal(previewText(piper('nonsense')), PREVIEW_TEXT);
  const german = piper('de_DE-thorsten-high');
  assert.notEqual(previewKey(german, previewText(german)), previewKey(german, PREVIEW_TEXT), 'kept apart by text');
  for (const model of KITTEN2_MODEL_IDS) {
    for (const language of kitten2Languages(model)) {
      const text = previewText(kitten(model, language));
      if (language === 'en') assert.equal(text, PREVIEW_TEXT);
      else assert.equal(text, PREVIEW_TEXTS[language], `${model} in ${language}`);
    }
  }
  const ja = kitten('kitten-2-mini', 'ja');
  assert.notEqual(previewKey(ja, previewText(ja)), previewKey(ja, PREVIEW_TEXT), 'kept apart by text');
});
