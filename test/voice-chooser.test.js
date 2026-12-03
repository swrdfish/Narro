// The 1.8 voice picker in the 1.7 popup and settings page (voice-picker.js over voice-picker-view.js):
// the player's voice line opens it on the settings page, previews go through the background, and an
// ElevenLabs voice keeps its free sample.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import { PICKER_REQUEST_KEY } from '../src/voice-picker-request.js';
import { chooserEntries, entryVoice } from '../src/voice-picker.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { MODELS } from './page-fixture.js';
import { KEYS_LOCKED_MESSAGE } from '../src/key-modes.js';

const voiceOf = (radio) => JSON.parse(radio.value).options;

test('the player\'s request opens the chooser on the settings page, on the main voice, at Voices', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'bf_emma' } } });
  await profile.session.set({ [PICKER_REQUEST_KEY]: { at: Date.now() } });
  const page = await openPage('options.html', { profile, hash: '#keys' });
  const dialog = page.$('#voice-dialog');
  await until(() => dialog.hasAttribute('open'), 'the chooser to open');
  assert.equal(page.$('#section-voices').hidden, false, 'the Voices section behind it');
  const checked = dialog.querySelector('.vp-list input:checked');
  assert.equal(voiceOf(checked).voice, 'bf_emma');
  assert.equal(page.document.activeElement, checked);
  assert.equal((await profile.session.get(PICKER_REQUEST_KEY))[PICKER_REQUEST_KEY], undefined, 'the request is taken');

  // Choosing saves the voice, and the page's own fields follow.
  const other = [...dialog.querySelectorAll('.vp-list input[type=radio]')].find((radio) => voiceOf(radio).voice === 'am_adam');
  other.dispatchEvent(new page.window.Event('pointerdown', { bubbles: true }));
  other.click();
  await until(() => profile.saves.some((saved) => saved.kokoro?.voice === 'am_adam'), 'the voice to be saved');
  dialog.querySelector('.dialog-done').click();
  assert.equal(dialog.hasAttribute('open'), false);

  // A request while the page is open opens it again; a stale one doesn't.
  await profile.session.set({ [PICKER_REQUEST_KEY]: { at: Date.now() } });
  await until(() => dialog.hasAttribute('open'), 'the chooser to open again');
  assert.equal(voiceOf(dialog.querySelector('.vp-list input:checked')).voice, 'am_adam');
  dialog.querySelector('.dialog-close').click();
  await profile.session.set({ [PICKER_REQUEST_KEY]: { at: Date.now() - 5 * 60_000 } });
  await wait(50);
  assert.equal(dialog.hasAttribute('open'), false, 'an old request is dropped');
});

test('a preview asked for in the chooser goes to the background with the voice, and nothing else', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' } } });
  // The background's answer to a preview that plays.
  const page = await openPage('popup.html', { profile, reply: (m) => (m.type === 'preview' ? { ok: true } : {}) });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const button = dialog.querySelector('.vp-preview');
  button.click();
  await wait();
  const asked = page.record.messages.filter((m) => m.type === 'preview');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].trigger, 'explicit');
  assert.equal(asked[0].target.engine, 'kokoro');
  assert.equal(JSON.stringify(asked[0]).includes('apiKey'), false);
  assert.equal(button.getAttribute('aria-pressed'), 'true', 'playing until the background says it ended');
  dialog.querySelector('.dialog-done').click();
  await wait();
  assert.ok(page.record.messages.some((m) => m.type === 'preview-stop'), 'closing stops a preview');
});

test('the chooser\'s entries: the engine in use, its server, and ElevenLabs\' samples kept', () => {
  const settings = structuredClone({ ...DEFAULT_SETTINGS, engine: 'elevenlabs' });
  const live = { elevenlabs: [
    { value: 'v1', label: 'Sarah', labels: { accent: 'american', gender: 'female' }, sampleUrl: 'https://example.invalid/s.mp3' },
    { value: 'v2', label: 'Clone', labels: {} },
  ] };
  const entries = chooserEntries(settings, { models: MODELS, live, today: new Date('2026-12-03T12:00:00') });
  const sarah = entries.find((e) => e.name === 'Sarah');
  assert.deepEqual([sarah.tier, entryVoice(sarah)], ['free', 'v1']);
  assert.equal(entries.find((e) => e.name === 'Clone').tier, 'paid');
  assert.ok(entries.every((e) => e.engine === 'elevenlabs'));

  const server = (id) => ({ id, name: id, baseUrl: `http://127.0.0.1:${id === 'a' ? 1 : 2}/v1`, model: 'kokoro', voices: 'af_heart', voice: 'af_heart' });
  const two = { ...structuredClone(DEFAULT_SETTINGS), engine: 'localServer', localServerProfiles: [server('a'), server('b')], activeLocalProfile: 'b', localServer: server('b') };
  const listed = chooserEntries(two, { models: MODELS, live: { localServer: ['am_adam'] } });
  assert.deepEqual(listed.map((e) => [e.target.profile, entryVoice(e)]), [['b', 'af_heart'], ['b', 'am_adam']], 'the server in use only');
});

test('Fallbacks on the settings page: the chain and how a fallback behaves, saved with the page', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' }, fallbacks: [{ engine: 'piper', options: { voice: 'en_US-lessac-medium' } }] } });
  const page = await openPage('options.html', { profile, hash: '#fallbacks' });
  await until(() => page.$('#section-fallbacks .chain li'), 'the Fallbacks section to show');
  assert.equal(page.$('#section-fallbacks').hidden, false, 'the player\'s "Fallback settings" link opens here');
  assert.equal(page.$('#section-fallbacks h2').textContent, 'Fallbacks');
  await until(() => page.$$('#section-fallbacks .chain li').length === 4, 'the main voice and three places');
  const names = page.$$('#section-fallbacks .chain-name').map((el) => el.textContent);
  assert.ok(names[0].includes('Heart'), names[0]);
  assert.ok(names[1].toLowerCase().includes('lessac'), names[1]);
  // The defaults: back at the next page, a note on the player, and asking before a paid voice.
  const goBack = page.$('[data-pref="goBack"]');
  assert.deepEqual([goBack.value, page.$('[data-pref="notify"]').checked, page.$('[data-pref="askPaid"]').checked], ['page', true, true]);
  assert.deepEqual([...goBack.options].map((o) => o.textContent), ['At the next paragraph', 'At the next page', 'Only when I choose']);
  goBack.value = 'manual';
  goBack.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  const ask = page.$('[data-pref="askPaid"]');
  ask.checked = false;
  ask.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await until(() => profile.saves.some((saved) => saved.fallbackPrefs?.askPaid === false), 'the choices to be saved');
  const saved = (await profile.local.get('settings')).settings;
  assert.deepEqual(saved.fallbackPrefs, { goBack: 'manual', notify: true, askPaid: false });
  assert.equal(saved.fallbacks.length, 1, 'the chain as it was');
});

test('keys locked: the chooser offers the saved ElevenLabs voice, asks ElevenLabs for nothing, and a preview says the keys are locked', async () => {
  const profile = await browserProfile({
    settings: { engine: 'elevenlabs', elevenlabs: { voiceId: 'v-saved', model: 'eleven_flash_v2_5' } },
    keys: { elevenlabs: 'sk-el' }, passphrase: 'correct horse',
  });
  // What the background answers a preview while the keys are locked (smoke-fallback-consent.mjs saw it).
  const reply = (m) => (m.type === 'preview' ? { allowed: true, tier: 'paid', code: 'locked', error: KEYS_LOCKED_MESSAGE } : {});
  const fetch = async () => ({ ok: true, json: async () => ({ voices: [{ voice_id: 'v-other', name: 'Other', labels: {} }] }) });
  const page = await openPage('popup.html', { profile, reply, fetch });
  await wait(60);
  page.$('#voice').click();
  const dialog = page.$('#voice-dialog');
  await until(() => dialog.hasAttribute('open') && dialog.querySelector('.vp-note').hidden, 'the chooser to finish loading');
  const radios = [...dialog.querySelectorAll('.vp-list input[type=radio]')];
  assert.deepEqual(radios.map((r) => JSON.parse(r.value).options.voiceId), ['v-saved'], 'the saved voice, no list without the key');
  assert.equal(radios[0].checked, true);

  const button = dialog.querySelector('.vp-preview');
  button.click();
  await until(() => dialog.querySelector('.vp-status').textContent !== '', 'the preview to answer');
  assert.equal(dialog.querySelector('.vp-status').textContent, 'Your API keys are locked. Unlock them to hear this voice.');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  const asked = page.record.messages.filter((m) => m.type === 'preview');
  assert.deepEqual(asked.map((m) => [m.target.engine, m.target.options.voiceId, m.trigger]), [['elevenlabs', 'v-saved', 'explicit']]);
  assert.equal(JSON.stringify(asked).includes('sk-el'), false, 'the page sends no key');

  const catalogUrl = page.window.chrome.runtime.getURL('models.json');
  assert.deepEqual(new Set(page.record.fetched), new Set([catalogUrl]), 'a locked chooser fetches only the bundled catalog');

  // Unlocked, the same chooser lists the account's voices.
  const open = await openPage('popup.html', {
    profile: await browserProfile({ settings: { engine: 'elevenlabs', elevenlabs: { voiceId: 'v-saved', model: 'eleven_flash_v2_5' } }, keys: { elevenlabs: 'sk-el' } }), reply, fetch,
  });
  await wait(60);
  open.$('#voice').click();
  await until(() => open.$$('#voice-dialog .vp-list input[type=radio]').some((r) => JSON.parse(r.value).options.voiceId === 'v-other'), 'the account\'s voices');
  open.$('#voice-dialog .dialog-done').click();
  await wait(100); // the popup's own load of the same list, started with the page, settles
  assert.deepEqual(new Set(open.record.fetched), new Set([catalogUrl, 'https://api.elevenlabs.io/v1/voices']));
});
