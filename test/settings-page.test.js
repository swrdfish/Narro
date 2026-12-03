import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until, MODELS } from './page-fixture.js';
import { ENGINE_ORDER, ENGINE_NAMES } from '../src/engine-info.js';
import { OPEN_SECTION_KEY } from '../src/settings-sections.js';

const SAVE_DELAY = 300; // saves wait 250 ms for more edits
const card = (page, engine) => page.$(`.card[data-engine="${engine}"]`);
const checked = (page) => page.$$('.card[aria-checked="true"]').map((el) => el.dataset.engine);

// --- Sections ---

test('the sections are tabs: one shown at a time, the arrow keys move between them, and the address follows', async () => {
  const page = await openPage('options.html');
  await wait();
  const tabs = page.$$('[role=tab]');
  assert.deepEqual(tabs.map((tab) => tab.querySelector('.tab-label').textContent), ['Voices', 'Fallbacks', 'Reading', 'API keys', 'Shortcuts & help', 'Usage & spend', 'Backups & sync']);
  assert.equal(page.$('#tabs').getAttribute('aria-orientation'), 'vertical');
  const shown = () => page.$$('[role=tabpanel]').filter((panel) => !panel.hidden).map((panel) => panel.id);
  assert.deepEqual(shown(), ['section-voices']);
  assert.deepEqual(tabs.map((tab) => tab.tabIndex), [0, -1, -1, -1, -1, -1, -1], 'one tab stop');

  tabs[0].focus();
  page.press('ArrowDown');
  assert.equal(page.document.activeElement, tabs[1]);
  assert.deepEqual(shown(), ['section-fallbacks']);
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  assert.equal(page.window.location.hash, '#fallbacks');
  page.press('End');
  assert.deepEqual(shown(), ['section-backups']);
  page.press('ArrowRight'); // the tabs run across a narrow window
  assert.deepEqual(shown(), ['section-voices'], 'wraps round');
  for (const tab of tabs) assert.equal(page.$(`#${tab.getAttribute('aria-controls')}`).getAttribute('aria-labelledby'), tab.id);
});

test('the skip link goes to the content without changing the section', async () => {
  const page = await openPage('options.html', { hash: '#reading' });
  await wait();
  assert.equal(page.$('a.skip').getAttribute('href'), '#content');
  page.window.location.hash = '#content';
  await wait();
  assert.equal(page.$('#section-reading').hidden, false, 'still Reading');
  assert.equal(page.$('#section-voices').hidden, true);
  page.window.location.hash = '#keys'; // a link to a section still opens it
  await wait();
  assert.equal(page.$('#section-keys').hidden, false);
});

test('a link or the popup can open a section', async () => {
  const linked = await openPage('options.html', { hash: '#keys' });
  await wait();
  assert.equal(linked.$('#section-keys').hidden, false);
  assert.equal(linked.$('#section-voices').hidden, true);

  // The popup leaves the section to open in session storage, then opens (or focuses) this page.
  const profile = await browserProfile();
  const page = await openPage('options.html', { profile });
  await wait();
  await profile.session.set({ [OPEN_SECTION_KEY]: 'keys' });
  await wait();
  assert.equal(page.$('#section-keys').hidden, false);
  assert.equal(page.document.activeElement, page.$('#tab-keys'));
  assert.equal((await profile.session.get(OPEN_SECTION_KEY))[OPEN_SECTION_KEY], undefined, 'used once');
});

// --- Engine cards ---

test('each engine is a card saying what it costs, whether it works offline and what it downloads', async () => {
  const page = await openPage('options.html', { settings: { engine: 'kokoro' } });
  await wait();
  const cards = page.$$('#engine-cards [role=radio]');
  assert.deepEqual(cards.map((el) => el.dataset.engine), ENGINE_ORDER);
  assert.deepEqual(checked(page), ['kokoro']);
  for (const el of cards) {
    const engine = el.dataset.engine;
    assert.equal(el.querySelector('.card-name').textContent, ENGINE_NAMES[engine]);
    // Named by the engine, described by its kind and facts.
    assert.equal(page.document.getElementById(el.getAttribute('aria-labelledby')).textContent, ENGINE_NAMES[engine]);
    const described = el.getAttribute('aria-describedby').split(' ').map((id) => page.document.getElementById(id).textContent).join(' ');
    assert.match(described, /Cost/);
    assert.match(described, /Offline/);
    assert.match(described, /Download/);
  }
  // Prices from models.json, never copied into the page.
  const openai = card(page, 'openai').querySelector('.f-price').textContent;
  assert.match(openai, /^(About )?\$[\d.]+ a minute/);
  assert.match(openai, /With gpt-realtime/);
  assert.equal(card(page, 'kokoro').querySelector('.f-price').textContent, 'Free');
  assert.match(card(page, 'kokoro').querySelector('.f-download').textContent, /MB once/);
  assert.match(card(page, 'openai').querySelector('.f-offline').textContent, /Needs the internet/);
});

test('a local server is never called free: its cost is unknown', async () => {
  const page = await openPage('options.html');
  await wait();
  const server = card(page, 'localServer');
  assert.match(server.querySelector('.f-price').textContent, /^Cost unknown/);
  assert.match(server.querySelector('.f-price').textContent, /can't tell which/);
  assert.match(server.querySelector('.f-offline').textContent, /only if the server is on your network/);
  assert.equal(server.querySelector('.f-download').textContent.startsWith('Nothing in Chrome'), true);

  page.$('[data-filter="free"]').click();
  assert.equal(server.hidden, true, 'not under Free');
  assert.equal(card(page, 'openai').hidden, true);
  assert.equal(card(page, 'kokoro').hidden, false);
  assert.match(page.$('#engine-status').textContent, /^\d+ engines shown\./);
  page.$('[data-filter="offline"]').click();
  assert.equal(server.hidden, false, 'works offline on your network');
  assert.equal(card(page, 'gemini').hidden, true);
  page.$('[data-filter="cloud"]').click();
  assert.deepEqual(page.$$('.card').filter((el) => !el.hidden).map((el) => el.dataset.engine), ['openai', 'gemini', 'elevenlabs', 'openrouter']);
  assert.equal(page.$('[data-filter="cloud"]').getAttribute('aria-pressed'), 'true');
  assert.equal(page.$('[data-filter="all"]').getAttribute('aria-pressed'), 'false');
});

test('the arrow keys only look through the cards; Space or Enter chooses one', async () => {
  const page = await openPage('options.html', { settings: { engine: 'kokoro' }, granted: [] });
  await wait(SAVE_DELAY);
  const kokoro = card(page, 'kokoro');
  assert.equal(kokoro.tabIndex, 0, 'the engine in use is the tab stop');
  assert.ok(page.$$('.card').filter((el) => el !== kokoro).every((el) => el.tabIndex === -1));
  kokoro.focus();
  page.press('ArrowLeft');
  page.press('ArrowUp');
  assert.equal(page.document.activeElement, card(page, 'elevenlabs'));
  assert.deepEqual(checked(page), ['kokoro'], 'moving changes nothing');
  assert.equal(page.access.requests.length, 0, 'and asks Chrome for nothing');
  assert.equal((await page.stored()).engine, 'kokoro');

  page.press('ArrowDown');
  page.press('ArrowDown');
  page.press('ArrowDown');
  assert.equal(page.document.activeElement, card(page, 'piper'));
  page.press(' ');
  await wait();
  assert.deepEqual(checked(page), ['piper']);
  assert.equal((await page.stored()).engine, 'piper');
  assert.equal(page.$('.engine.active').dataset.engine, 'piper');
  assert.equal(page.$('#engine-settings-title').textContent, 'Piper');
  assert.equal(page.$('#engine-status').textContent, 'Piper chosen.');

  page.press('End');
  page.press('Enter');
  await wait();
  assert.deepEqual(checked(page), ['system']);
});

test('choosing a cloud voice asks Chrome for access; refused, the engine in use stays', async () => {
  const page = await openPage('options.html', { settings: { engine: 'kokoro' }, granted: [], grant: false });
  await wait(SAVE_DELAY);
  card(page, 'openai').click();
  await wait();
  assert.deepEqual(page.access.requests, [['https://api.openai.com/*']]);
  assert.deepEqual(checked(page), ['kokoro']);
  assert.equal((await page.stored()).engine, 'kokoro');
  assert.equal(page.$('#engine-status').textContent, 'Narro needs access to OpenAI to use this voice.');
  assert.ok(page.$('#engine-status').classList.contains('error'));
  assert.equal(page.$('.engine.active').dataset.engine, 'kokoro');

  page.access.grant = true;
  card(page, 'openai').click();
  await wait();
  assert.deepEqual(checked(page), ['openai']);
  assert.equal((await page.stored()).engine, 'openai');
  assert.equal(page.$('#engine-status').textContent, 'OpenAI chosen. Enter your OpenAI API key below to read with it.');
  assert.equal(page.$('#cloud-disclosure').hidden, false, 'says where the text goes');
});

test('while Chrome is asking, the page says so, and another card can still be chosen', async () => {
  let answer;
  const page = await openPage('options.html', {
    settings: { engine: 'kokoro' }, granted: [],
    grant: () => new Promise((resolve) => { answer = resolve; }), // Chrome's prompt, not yet answered
  });
  await wait(SAVE_DELAY);
  card(page, 'localServer').click();
  await wait();
  assert.equal(card(page, 'localServer').getAttribute('aria-busy'), 'true');
  assert.equal(page.$('#engine-status').textContent, 'Chrome is asking for access to localhost:8880.');
  const waiting = (await page.profile.session.get('pendingEngine')).pendingEngine;
  assert.deepEqual([waiting.engine, waiting.done], ['localServer', null], 'for the background, if the answer comes later');

  card(page, 'piper').click(); // no answer yet: a voice that needs no access is chosen instead
  await wait();
  assert.deepEqual(checked(page), ['piper']);
  assert.equal(card(page, 'localServer').hasAttribute('aria-busy'), false);
  assert.equal((await page.profile.session.get('pendingEngine')).pendingEngine.done, 'replaced', "so the background won't switch to it");

  answer(true); // a late yes changes nothing
  await wait();
  assert.deepEqual(checked(page), ['piper']);
  assert.equal((await page.stored()).engine, 'piper');
  assert.equal(page.$('#engine-status').textContent, 'Piper chosen.');
});

test('the price follows the model chosen', async () => {
  const page = await openPage('options.html', { settings: { engine: 'openai' } });
  await wait(SAVE_DELAY);
  const models = Object.keys(MODELS.openai);
  const other = models.find((id) => id !== 'gpt-realtime-2.1-mini' && MODELS.cost?.openai?.[id]);
  const before = card(page, 'openai').querySelector('.f-price').textContent;
  page.input(page.$('#openai-models'), other);
  const after = card(page, 'openai').querySelector('.f-price').textContent;
  assert.notEqual(after, before);
  assert.ok(after.includes(`With ${String(MODELS.openai[other]).split(' · ')[0]}.`));
  await wait(SAVE_DELAY);
  assert.equal((await page.stored()).openai.model, other);
});

test('the voice lists are the shared ones: grouped, with details, and a saved voice kept', async () => {
  const page = await openPage('options.html', { settings: { engine: 'kokoro', piper: { voice: 'not-a-listed-voice' } } });
  await wait();
  const kokoro = page.$('#kokoro-voices');
  assert.deepEqual([...kokoro.querySelectorAll('optgroup')].map((group) => group.label), ['US English', 'UK English']);
  assert.match(kokoro.selectedOptions[0].dataset.detail, /English · (female|male)/);
  assert.equal(page.$('#piper-voices').value, 'not-a-listed-voice', 'never changed unasked');
});

// --- In-browser voices: unloading the model ---

test('the wait before an in-browser voice unloads its model shows only for those voices', async () => {
  const page = await openPage('options.html', { settings: { engine: 'openai' } });
  await wait();
  assert.equal(page.$('#model-idle').hidden, true, 'not under a cloud voice');
  assert.equal(page.$('#model-idle').closest('#section-keys'), null, 'kept apart from the API key controls');
  const shownFor = {};
  for (const engine of ['kokoro', 'supertonic', 'piper', 'kitten', 'localServer', 'system', 'gemini']) {
    card(page, engine).click();
    await wait();
    shownFor[engine] = !page.$('#model-idle').hidden;
  }
  assert.deepEqual(shownFor, { kokoro: true, supertonic: true, piper: true, kitten: true, localServer: false, system: false, gemini: false });
});

// --- API keys ---

test('a key typed with its engine is kept by the key store, never in the settings', async () => {
  const page = await openPage('options.html', { settings: { engine: 'openai' } });
  await wait();
  page.input(page.$('#openai-key'), ' sk-test-123 ');
  page.$('#openai-key').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(SAVE_DELAY);
  assert.equal(await page.profile.keyStore.get('openai'), 'sk-test-123');
  assert.equal(JSON.stringify(await page.stored()).includes('sk-test-123'), false);
});

test('API keys lists every saved key without showing it, and deletes one when asked', async () => {
  const page = await openPage('options.html', {
    hash: '#keys', settings: { engine: 'openai' }, keys: { openai: 'sk-secret-openai', gemini: 'secret-gemini' },
  });
  await until(() => page.$$('#saved-keys tr').length > 4 && page.$('#key-storage').dataset.mode, 'the keys to be listed');
  const rows = page.$$('#saved-keys tr').map((row) => [...row.cells].map((cell) => cell.textContent.trim()));
  assert.deepEqual(rows.slice(0, 4), [
    ['OpenAI', 'Saved', 'Delete'], ['ElevenLabs', 'Not set', ''], ['Google Gemini', 'Saved', 'Delete'], ['OpenRouter', 'Not set', ''],
  ]);
  assert.equal(rows[4][0].endsWith('Your server'), true, 'each saved server has a row');
  assert.equal(page.document.body.innerHTML.includes('sk-secret-openai'), false);
  assert.equal(page.$('#key-storage').hidden, false, 'with how the keys are kept, from the key vault');
  assert.equal(page.$('#key-storage').dataset.mode, 'remember');

  const remove = page.$$('#saved-keys button').find((button) => button.getAttribute('aria-label') === 'Delete the Google Gemini API key');
  remove.click();
  await until(() => page.$('#saved-keys-status').textContent !== '', 'the key to be deleted');
  assert.equal(page.record.confirms.length, 1);
  assert.equal(await page.profile.keyStore.get('gemini'), '');
  assert.equal(await page.profile.keyStore.get('openai'), 'sk-secret-openai', 'only that one');
  assert.equal(page.$('#saved-keys-status').textContent, 'Google Gemini API key deleted.');
  assert.equal(page.$$('#saved-keys tr')[2].cells[1].textContent, 'Not set');

  // Not without saying yes.
  const kept = await openPage('options.html', { hash: '#keys', keys: { openai: 'sk-1' }, confirm: () => false });
  await until(() => !!kept.$('#saved-keys button'), 'the keys to be listed');
  kept.$('#saved-keys button').click();
  await wait();
  assert.equal(await kept.profile.keyStore.get('openai'), 'sk-1');
});

test('with the keys locked, API keys says so, and unlocking there fills the key fields again', async () => {
  const page = await openPage('options.html', { hash: '#keys', settings: { engine: 'openai' }, keys: { openai: 'sk-locked' }, passphrase: 'correct horse' });
  const locked = () => page.$('#key-lock').dataset.locked === 'true';
  await until(() => locked() && page.$$('#saved-keys tr').length > 0, 'the keys to show locked');
  assert.equal(page.$('#tab-keys .badge').hidden, false);
  assert.equal(page.$('#tab-keys .badge').textContent, 'Locked');
  assert.equal(page.$('#openai-key').disabled, true);
  assert.equal(page.$('#openai-key').value, '');
  assert.equal(page.$('#openai-key').placeholder, 'Locked. Unlock your keys under API keys.', 'where to unlock them');
  assert.equal(page.$$('#saved-keys tr')[0].cells[1].textContent, 'Locked');
  assert.equal(page.$('#status').textContent, '', "said once, where they're unlocked");
  assert.equal(page.$('#key-unlock').closest('[role=tabpanel]').id, 'section-keys');
  assert.equal(page.$('#openai-key').title, '');

  page.$('#key-passphrase').value = 'wrong one!';
  page.submit(page.$('#key-unlock'));
  await until(() => page.$('#key-unlock-error').textContent !== '', 'the wrong passphrase to be refused');
  assert.equal(page.$('#key-unlock-error').textContent, "That passphrase isn't right.");

  page.$('#key-passphrase').value = 'correct horse';
  page.submit(page.$('#key-unlock'));
  await until(() => !locked() && page.$('#openai-key').value === 'sk-locked', 'the keys to unlock');
  assert.equal(page.$('#openai-key').disabled, false);
  await until(() => page.$('#tab-keys .badge').hidden && page.$$('#saved-keys tr')[0].cells[1].textContent === 'Saved', 'the list to follow');
  assert.equal(page.$('#status').textContent, '');
});

// --- Following changes made elsewhere ---

test('a voice or speed changed in the popup shows here at once', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' } } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  const popup = await openPage('popup.html', { profile });
  await wait();
  popup.$('[data-preset="1.5"]').click();
  await wait(SAVE_DELAY);
  assert.equal(page.$('input[data-key=rate]').value, '1.5');
  assert.equal(page.$('#rate-out').textContent, '1.5×');

  const other = Object.keys((await import('../src/settings.js')).KOKORO_VOICES).find((id) => id !== 'af_heart');
  await profile.keyStore.writeSettings((s) => ({ ...s, kokoro: { ...s.kokoro, voice: other } }));
  await wait(60);
  assert.equal(page.$('#kokoro-voices').value, other);
});

// --- Kitten TTS: model, language and weights ---

test('Kitten: settings from 1.7 show Nano 0.8 with their voice, and keep meaning that when the page saves', async () => {
  const page = await openPage('options.html', { settings: { engine: 'kitten', kitten: { voice: 'Bruno' } } });
  await wait(SAVE_DELAY);
  assert.equal(page.$('#kitten-model').value, 'nano-0.8');
  assert.deepEqual([...page.$('#kitten-model').options].map((option) => option.value), ['nano-0.8', 'kitten-2-nano', 'kitten-2-mini']);
  assert.equal(page.$('#kitten-language-field').hidden, true, 'Nano 0.8 reads English only');
  assert.equal(page.$('#kitten-weights-field').hidden, true);
  assert.equal(page.$('#kitten-weights-note').hidden, true);
  assert.equal(page.$('#kitten-voices').value, 'Bruno');
  assert.match(page.$('#kitten-specs').textContent, /all 8 voices/);
  // The page saves the settings it opened with: for Kitten, the same choice spelled out.
  const saved = (await page.stored()).kitten;
  assert.deepEqual([saved.model ?? 'nano-0.8', saved.voice], ['nano-0.8', 'Bruno']);
});

test('Kitten: the Mini in Japanese with 4-bit weights, chosen on the card and saved with its voice', async () => {
  const page = await openPage('options.html', { settings: { engine: 'kitten', kitten: { voice: 'Bruno' } } });
  await wait();
  const choose = (select, value) => {
    select.value = value;
    select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  };
  const values = (select) => [...select.options].map((option) => option.value);

  choose(page.$('#kitten-model'), 'kitten-2-nano');
  assert.equal(page.$('#kitten-language-field').hidden, false);
  assert.equal(values(page.$('#kitten-language')).includes('ja'), false, 'not the Nano\'s');
  assert.equal(page.$('#kitten-weights-field').hidden, false);
  assert.equal(page.$('#kitten-weights-note').hidden, false);

  choose(page.$('#kitten-model'), 'kitten-2-mini');
  assert.equal(values(page.$('#kitten-language')).length, 16);
  choose(page.$('#kitten-language'), 'ja');
  assert.deepEqual(values(page.$('#kitten-voices')), ['yuki', 'sakura', 'haruka', 'aoi', 'haruto']);
  assert.equal(page.$('#kitten-voices').value, 'yuki');
  assert.deepEqual([...page.$('#kitten-weights').options].map((option) => option.textContent.split(' · ')[0]), ['Standard (8-bit)', 'Smaller (4-bit)']);
  choose(page.$('#kitten-weights'), 'int4');
  const specs = page.$('#kitten-specs').textContent;
  assert.match(specs, /\d+ MB for Japanese, 4-bit weights/);
  assert.match(specs, /Comes with Narro; about 120 MB more memory while reading Japanese/);
  assert.match(card(page, 'kitten').querySelector('.f-download').textContent, /^\d+ MB once/);

  await wait(SAVE_DELAY);
  const saved = (await page.stored()).kitten;
  assert.deepEqual([saved.model, saved.language, saved.weights, saved.voice], ['kitten-2-mini', 'ja', 'int4', 'yuki']);

  choose(page.$('#kitten-model'), 'nano-0.8');
  assert.equal(page.$('#kitten-voices').value, 'Bruno', 'Nano 0.8 gets its voice back');
  assert.equal(page.$('#kitten-language-field').hidden, true);
  await wait(SAVE_DELAY);
  assert.equal((await page.stored()).kitten.model, 'nano-0.8');
});
