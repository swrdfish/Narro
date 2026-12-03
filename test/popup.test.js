import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import { OPEN_SECTION_KEY } from '../src/settings-sections.js';
import { PENDING_ENGINE_KEY } from '../src/settings.js';

const starts = (page) => page.record.messages.filter((message) => message.type === 'start-reading');
const controls = (page) => page.record.messages.filter((message) => message.type === 'remote-control');

// --- Reading ---

test('Read this page starts reading the active tab and closes the popup', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'kokoro' } });
  await wait();
  assert.equal(page.$('#read').textContent.trim(), 'Read this page');
  assert.equal(page.$('#read-page').hidden, true);
  page.$('#read').click();
  await wait();
  assert.deepEqual(starts(page), [{ type: 'start-reading', tabId: 7, mode: 'toggle' }]);
  assert.equal(page.record.closed, 1);

  page.$('#pick').click();
  await wait();
  assert.equal(starts(page).at(-1).mode, 'pick');
});

test('with text selected, the main button reads just that and says how long it takes', async () => {
  const page = await openPage('popup.html', { selectionWords: 310, settings: { rate: 1 } });
  await wait();
  assert.equal(page.$('#read').textContent.trim(), 'Read selection');
  assert.equal(page.$('#selection-note').hidden, false);
  assert.equal(page.$('#selection-note').textContent.trim(), '310 words selected · about 2 minutes');
  assert.equal(page.$('#read-page').hidden, false);
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).at(-1).mode, 'selection');
  page.$('#read-page').click();
  await wait();
  assert.equal(starts(page).at(-1).mode, 'toggle');
});

test('a page Chrome keeps extensions out of says so, and nothing starts', async () => {
  const page = await openPage('popup.html', { tab: { id: 3, url: 'chrome://settings/' } });
  await wait();
  page.$('#read').click();
  await wait();
  assert.equal(page.$('#notice').hidden, false);
  assert.match(page.$('#notice-text').textContent, /Chrome doesn't let extensions read this page/);
  assert.equal(starts(page).length, 0);
  assert.equal(page.record.closed, 0);
});

// --- Recoveries ---

test('a cloud voice with no key says so on opening, with the way to add one', async () => {
  const profile = await browserProfile({ settings: { engine: 'openai' } });
  const page = await openPage('popup.html', { profile });
  await wait(60);
  assert.equal(page.$('#notice').hidden, false);
  assert.equal(page.$('#notice-text').textContent, 'OpenAI needs an API key before it can read.');
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 0);

  const add = page.$('#notice-actions button');
  assert.equal(add.textContent, 'Add it in Settings');
  add.click();
  await wait();
  assert.equal((await profile.session.get(OPEN_SECTION_KEY))[OPEN_SECTION_KEY], 'voices');
  assert.equal(page.record.opened, 1);
  assert.equal(page.record.closed, 1);
});

test('locked keys: the popup offers to unlock instead of starting, then reads', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  await wait(60);
  const banner = page.$('#unlock');
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Your API keys are locked\./);
  assert.match(banner.textContent, /OpenAI needs its key to read\./);

  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 0);
  assert.equal(page.$('#status').textContent, 'Unlock your API keys to read with this voice.');
  const field = banner.querySelector('input[type=password]');
  assert.equal(page.document.activeElement, field);

  field.value = 'correct horse';
  page.submit(banner.querySelector('form'));
  // The real key derivation takes a moment, longer with other tests running.
  await until(() => page.$('#status').textContent === 'Keys unlocked.', 'the popup to announce the unlock');
  assert.equal(page.document.activeElement, page.$('#read'));
  assert.equal(banner.querySelector('form').hidden, true);
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 1);

  // "Forgot your passphrase?" goes to API keys.
  const again = await openPage('popup.html', { settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  await wait(60);
  again.$('#unlock .link').click();
  await wait();
  assert.equal((await again.profile.session.get(OPEN_SECTION_KEY))[OPEN_SECTION_KEY], 'keys');
});

test('an in-browser voice reads with the keys locked: nothing to unlock', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'kokoro' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  await wait(60);
  assert.equal(page.$('#unlock').hidden, true);
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 1);
});

test('access refused: Allow access asks again, then reading starts', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, granted: [], grant: false });
  await wait(60);
  assert.equal(page.$('#notice-text').textContent, 'Narro needs access to OpenAI to use this voice.', 'said on opening');
  page.$('#read').click();
  await wait();
  assert.deepEqual(page.access.requests, [['https://api.openai.com/*']]);
  assert.equal(starts(page).length, 0);
  assert.equal(page.$('#notice-text').textContent, 'Narro needs access to OpenAI to use this voice.');
  // Reading isn't choosing an engine: nothing is left for the service worker to apply.
  assert.equal((await page.profile.session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY], undefined, 'no engine choice left');

  page.access.grant = true;
  const allow = page.$('#notice-actions button');
  assert.equal(allow.textContent, 'Allow access');
  allow.click();
  await wait();
  assert.equal(page.$('#notice').hidden, true);
  assert.equal(starts(page).length, 1);
});

// --- Now reading, and jumping to a paragraph ---

test('now reading: status, play/pause, stop, and the paragraph bar', async () => {
  const readerState = { tabId: 12, status: 'playing', title: 'Rivers', paragraphIndex: 2, paragraphCount: 6, sentenceIndex: 4, sentenceCount: 30 };
  const page = await openPage('popup.html', { readerState });
  await wait();
  const now = page.$('#now');
  assert.equal(now.hidden, false);
  assert.equal(now.querySelector('.now-status').textContent, 'Reading · sentence 5 of 30');
  assert.equal(now.querySelector('.now-title').textContent, 'Rivers');
  assert.equal(now.querySelector('.now-toggle').getAttribute('aria-label'), 'Pause reading');
  assert.equal(page.$('#reading-hint').hidden, false);
  assert.equal(page.$('#read-actions').hidden, false, 'another tab is reading: this one can still start');

  const parts = [...now.querySelectorAll('.pseg')];
  assert.equal(parts.length, 6);
  assert.deepEqual(parts.map((part) => part.getAttribute('aria-label')), [1, 2, 3, 4, 5, 6].map((n) => `Paragraph ${n} of 6`));
  assert.equal(parts[2].getAttribute('aria-current'), 'true');
  assert.deepEqual(parts.map((part) => part.classList.contains('done')), [true, true, false, false, false, false]);
  assert.deepEqual(parts.map((part) => part.tabIndex), [-1, -1, 0, -1, -1, -1], 'one tab stop, on the paragraph being read');
  assert.equal(now.querySelector('.pbar').getAttribute('role'), 'group');

  parts[2].focus();
  page.press('ArrowRight');
  page.press('ArrowRight');
  assert.equal(page.document.activeElement, parts[4]);
  assert.equal(controls(page).length, 0, 'moving along the bar doesn\'t jump');
  page.press('Home');
  assert.equal(page.document.activeElement, parts[0]);
  page.press('End');
  page.document.activeElement.click();
  await wait();
  assert.deepEqual(controls(page), [{ type: 'remote-control', action: 'seek-paragraph', paragraphIndex: 5 }]);

  now.querySelector('.now-toggle').click();
  now.querySelector('.now-stop').click();
  await wait();
  assert.deepEqual(controls(page).slice(1).map((message) => message.action), ['toggle', 'stop']);

  // It follows the reading tab as it goes on, from any tab.
  await page.profile.session.set({ readerState: { ...readerState, status: 'paused', paragraphIndex: 3 } });
  await wait();
  assert.equal(now.querySelector('.now-status').textContent, 'Paused · sentence 5 of 30');
  assert.equal(now.querySelector('.now-toggle').getAttribute('aria-label'), 'Resume reading');
  assert.equal(parts[3].getAttribute('aria-current'), 'true');
  await page.profile.session.remove('readerState');
  await wait();
  assert.equal(now.hidden, true);
  assert.equal(page.$('#reading-hint').hidden, true);
});

test('without paragraph positions there is no bar to jump with', async () => {
  const page = await openPage('popup.html', { readerState: { tabId: 12, status: 'playing', title: 'Rivers' } });
  await wait();
  assert.equal(page.$('#now .seek').hidden, true);
  assert.equal(page.$('#now .now-status').textContent, 'Reading');
  const bad = await openPage('popup.html', { readerState: { tabId: 12, status: 'playing', title: 'Rivers', paragraphIndex: 9, paragraphCount: 4 } });
  await wait();
  assert.equal(bad.$('#now .seek').hidden, true, 'an index past the end is ignored');
});

test('while this tab is the one reading, Now reading is its control', async () => {
  const page = await openPage('popup.html', { readerState: { tabId: 7, status: 'playing', title: 'This page' } });
  await wait();
  assert.equal(page.$('#read-actions').hidden, true);
});

// --- Voice and speed ---

test('the voice line names the voice, its engine and its cost; a local server\'s cost is unknown', async () => {
  const kokoro = await openPage('popup.html', { settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' } } });
  await wait();
  assert.equal(kokoro.$('#voice-name').textContent, 'Heart');
  assert.equal(kokoro.$('#voice-detail').textContent, 'Kokoro · US English · female · free, offline');

  const server = await openPage('popup.html', { settings: { engine: 'localServer', localServer: { baseUrl: 'http://localhost:8880/v1', voice: 'af_bella' } } });
  await wait();
  assert.equal(server.$('#voice-name').textContent, 'af_bella');
  assert.match(server.$('#voice-detail').textContent, /cost unknown$/);
  assert.doesNotMatch(server.$('#voice-detail').textContent, /free/);
  assert.equal(server.$('#foot-hint').textContent, 'Servers are added in Settings');
});

test('the voice chooser changes the voice at once and saves only that', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' }, rate: 1.3 } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  assert.equal(dialog.hasAttribute('open'), true);
  // The 1.8 picker: the engine in use's voices, searchable, each with a Preview button.
  assert.deepEqual([...dialog.querySelectorAll('.vp-group')].map((group) => group.textContent), ['Kokoro']);
  assert.ok(dialog.querySelector('.vp-search input[type=search]'));
  const voiceOf = (radio) => JSON.parse(radio.value).options.voice; // a radio's value is its voice's key
  const radios = [...dialog.querySelectorAll('.vp-list input[type=radio]')];
  assert.equal(radios.length, 25, 'every Kokoro voice');
  assert.equal(radios.every((radio) => radio.closest('.vp-voice').querySelector('.vp-preview')), true, 'a Preview button on each');
  assert.equal(page.document.activeElement, radios.find((radio) => voiceOf(radio) === 'af_heart'), 'the keyboard starts on the voice in use');
  assert.equal(dialog.querySelector('.dialog-model').hidden, true, 'Kokoro has no model to choose');

  const other = radios.find((radio) => voiceOf(radio) !== 'af_heart');
  other.dispatchEvent(new page.window.Event('pointerdown', { bubbles: true }));
  other.click();
  await wait(60);
  const saved = (await profile.local.get('settings')).settings;
  assert.equal(saved.kokoro.voice, voiceOf(other));
  assert.equal(saved.rate, 1.3, 'the rest as it was');
  assert.equal(page.$('#voice-name').textContent, other.parentElement.querySelector('.vp-name').textContent);

  dialog.querySelector('.dialog-done').click();
  await wait();
  assert.equal(dialog.hasAttribute('open'), false);
  assert.equal(page.document.activeElement, page.$('#voice'), 'the focus goes back');
});

test('a voice reached with the arrow keys is saved after a moment, or when the chooser closes', async () => {
  const profile = await browserProfile({ settings: { engine: 'kitten' } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const radios = [...dialog.querySelectorAll('.vp-list input[type=radio]')];
  const next = radios.find((radio) => !radio.checked);
  const voice = JSON.parse(next.value).options.voice;
  next.checked = true;
  next.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(60);
  assert.notEqual((await profile.local.get('settings')).settings.kitten?.voice, voice, 'not yet');
  dialog.querySelector('.dialog-close').click();
  await wait(60);
  assert.equal((await profile.local.get('settings')).settings.kitten.voice, voice);
});

test('OpenAI\'s chooser offers its models; a model without the voice moves to the default voice', async () => {
  const profile = await browserProfile({ settings: { engine: 'openai', openai: { model: 'gpt-4o-mini-tts', voice: 'nova' } }, keys: { openai: 'sk-1' } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const model = dialog.querySelector('.dialog-model select');
  assert.equal(dialog.querySelector('.dialog-model').hidden, false);
  assert.ok([...model.options].some((option) => option.value === 'gpt-realtime-2.1-mini'));
  model.value = 'gpt-realtime-2.1-mini';
  model.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(60);
  const saved = (await profile.local.get('settings')).settings;
  assert.equal(saved.openai.model, 'gpt-realtime-2.1-mini');
  assert.equal(saved.openai.voice, 'marin', 'nova isn\'t a realtime voice');
});

test('Kitten\'s chooser offers its models, then a Kitten TTS 2 model\'s languages and weights; Japanese with the Mini only', async () => {
  const profile = await browserProfile({ settings: { engine: 'kitten', kitten: { voice: 'Bruno' } } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const field = (name) => dialog.querySelector(`.dialog-${name}`);
  const values = (name) => [...field(name).querySelector('select').options].map((option) => option.value);
  const choose = async (name, value) => {
    const select = field(name).querySelector('select');
    select.value = value;
    select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
    await wait(60);
  };
  const voices = () => [...dialog.querySelectorAll('.vp-list input[type=radio]')].map((radio) => JSON.parse(radio.value).options.voice);
  const saved = async () => (await profile.local.get('settings')).settings.kitten;

  assert.equal(field('model').hidden, false);
  assert.equal(field('model').querySelector('select').value, 'nano-0.8', '1.7\'s settings: Nano 0.8');
  assert.deepEqual(values('model'), ['nano-0.8', 'kitten-2-nano', 'kitten-2-mini']);
  assert.equal(field('language').hidden, true);
  assert.equal(field('weights').hidden, true);
  assert.deepEqual(await saved(), { voice: 'Bruno' }, 'nothing saved by opening it');

  await choose('model', 'kitten-2-nano');
  assert.equal(field('language').hidden, false);
  assert.equal(values('language').includes('ja'), false);
  await choose('model', 'kitten-2-mini');
  assert.equal(values('language').includes('ja'), true);
  await choose('language', 'ja');
  assert.deepEqual(voices(), ['yuki', 'sakura', 'haruka', 'aoi', 'haruto']);
  assert.equal(field('weights').hidden, false);
  await choose('weights', 'int4');
  const kitten = await saved();
  assert.deepEqual([kitten.model, kitten.language, kitten.weights, kitten.voice], ['kitten-2-mini', 'ja', 'int4', 'yuki']);
  assert.equal(page.$('#voice-name').textContent, 'Yuki');
  assert.equal(page.$('#voice-detail').textContent.startsWith('Kitten TTS 2 Mini · Japanese'), true);

  await choose('model', 'nano-0.8');
  assert.equal((await saved()).voice, 'Bruno', 'Nano 0.8 gets its voice back');
  assert.equal(field('language').hidden, true);
  dialog.querySelector('.dialog-done').click();
  await wait();
});

test('speed: the slider, its buttons and the presets save the speed', async () => {
  const profile = await browserProfile({ settings: { rate: 1 } });
  const page = await openPage('popup.html', { profile });
  await wait();
  assert.equal(page.$('#rate-out').textContent, '1.0×');
  assert.equal(page.$('[data-preset="1"]').getAttribute('aria-pressed'), 'true');
  page.$('[data-preset="1.5"]').click();
  await wait(60);
  assert.equal((await profile.local.get('settings')).settings.rate, 1.5);
  assert.equal(page.$('[data-preset="1.5"]').getAttribute('aria-pressed'), 'true');
  page.$('#faster').click();
  page.$('#faster').click();
  await wait(250);
  assert.equal((await profile.local.get('settings')).settings.rate, 1.7);
  assert.equal(page.$('#rate').getAttribute('aria-valuetext'), '1.7 times');
  for (let i = 0; i < 30; i += 1) page.$('#slower').click();
  await wait(250);
  assert.equal((await profile.local.get('settings')).settings.rate, 0.5, 'never below 0.5×');
});

test('saved servers: the popup switches between them and asks for the new address', async () => {
  const profile = await browserProfile({
    settings: {
      engine: 'localServer',
      localServer: { baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
      activeLocalProfile: 'a',
      localServerProfiles: [
        { id: 'a', name: 'Desktop', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
        { id: 'b', name: 'Laptop', baseUrl: 'http://192.168.1.20:5005/v1', model: 'orpheus', voices: '', voice: 'tara' },
      ],
    },
    granted: ['http://localhost/*'], // Chrome's match patterns leave out the port
  });
  const page = await openPage('popup.html', { profile });
  await wait(60);
  assert.equal(page.$('#server-field').hidden, false);
  assert.deepEqual([...page.$('#server').options].map((option) => option.text), ['Desktop', 'Laptop']);
  page.$('#server').value = 'b';
  page.$('#server').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(60);
  const saved = (await profile.local.get('settings')).settings;
  assert.equal(saved.activeLocalProfile, 'b');
  assert.equal(saved.localServer.baseUrl, 'http://192.168.1.20:5005/v1');
  assert.deepEqual(page.access.requests.at(-1), ['http://192.168.1.20/*']);
  assert.equal(page.$('#voice-name').textContent, 'tara');

  const one = await openPage('popup.html', { settings: { engine: 'localServer' } });
  await wait();
  assert.equal(one.$('#server-field').hidden, true, 'no list with one server');
});

test('changes made elsewhere show in the popup at once', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' }, rate: 1 } });
  const page = await openPage('popup.html', { profile });
  await wait();
  const settings = (await profile.local.get('settings')).settings;
  await profile.local.set({ settings: { ...settings, engine: 'piper', rate: 2 } });
  await wait(60);
  assert.match(page.$('#voice-detail').textContent, /^Piper/);
  assert.equal(page.$('#rate-out').textContent, '2.0×');
});

test('All settings opens the settings page', async () => {
  const page = await openPage('popup.html');
  await wait();
  assert.equal(page.$('#settings').getAttribute('aria-label'), 'All settings');
  page.$('#settings').click();
  await wait();
  assert.equal(page.record.opened, 1);
  assert.equal(page.record.closed, 1);
});
