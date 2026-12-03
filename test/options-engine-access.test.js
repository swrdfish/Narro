import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, until, wait } from './page-fixture.js';

// The settings page's engine cards and the popup as built, choosing engines through engine-choice.js
// against Chrome's permissions, which the test answers (or never does: the popup closed while Chrome
// asked). Each profile is one browser; its pages are tabs sharing its storage and locks.
const SAVE_DELAY = 300; // saves wait 250 ms for more edits

// A profile whose permission prompts wait for the test: prompts[i].allow() or .deny().
async function askingProfile(options) {
  const prompts = [];
  const profile = await browserProfile({
    ...options,
    granted: [],
    grant: (origins) => new Promise((resolve) => prompts.push({ origins, allow: () => resolve(true), deny: () => resolve(false) })),
  });
  return { profile, prompts };
}

const card = (page, engine) => page.$(`#engine-cards .card[data-engine="${engine}"]`);
const checked = (page) => page.$$('#engine-cards .card[aria-checked="true"]').map((el) => el.dataset.engine);
const slot = async (profile) => (await profile.session.get('pendingEngine')).pendingEngine;
const stored = (profile) => profile.local.data.get('settings');
// Another tab, the popup or the service worker saves these changes over what's saved now.
const changedElsewhere = (profile, changes) => profile.keyStore.writeSettings((s) => ({ ...s, ...changes }));

test('choosing a cloud engine card: what was edited is saved, then the choice is written, then Chrome asks', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  card(page, 'openai').click();
  await until(() => prompts.length === 1, 'Chrome to ask');
  // Opening the page may also save (the first saved server). The save from this click comes first.
  assert.deepEqual(profile.events.slice(-3), ['save', 'choice', 'ask']);
  const choice = await slot(profile);
  assert.equal(choice.engine, 'openai');
  assert.equal(choice.from, 'kokoro');
  assert.deepEqual(choice.origins, ['https://api.openai.com/*']);
  assert.equal(choice.done, null, 'waiting: the page may close before it hears the answer');
  assert.equal(page.$('#engine-status').textContent, 'Chrome is asking for access to OpenAI.');
  assert.equal(card(page, 'openai').getAttribute('aria-busy'), 'true');
  assert.deepEqual(checked(page), ['kokoro'], 'not chosen until Chrome allows it');
  assert.equal(page.$('#status').textContent, '');
});

test('refused: the card in use stays chosen, the page says why, and nothing is left waiting', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  card(page, 'elevenlabs').click();
  await until(() => prompts.length === 1, 'Chrome to ask');
  prompts[0].deny();
  await until(() => page.$('#engine-status').textContent !== 'Chrome is asking for access to ElevenLabs.', 'the answer');
  assert.deepEqual(checked(page), ['kokoro']);
  assert.equal(page.$('#engine-status').textContent, 'Narro needs access to ElevenLabs to use this voice.');
  assert.ok(page.$('#engine-status').classList.contains('error'));
  assert.equal(card(page, 'elevenlabs').hasAttribute('aria-busy'), false);
  assert.equal((await slot(profile)).done, 'denied');
  assert.equal(stored(profile).engine, 'kokoro');
});

test('granted while the page stays open: the choice saves the engine, and the page shows it without saving it again', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  card(page, 'openai').click();
  await until(() => prompts.length === 1, 'Chrome to ask');
  const before = profile.saves.length;
  prompts[0].allow();
  await until(() => checked(page)[0] === 'openai', 'the card to be chosen');
  await wait(SAVE_DELAY);
  assert.deepEqual(profile.saves.slice(before).map((saved) => saved.engine), ['openai'], 'saved once, by the choice');
  assert.equal((await slot(profile)).done, 'applied', 'the service worker has nothing left to do');
  assert.equal(page.$('#engine-status').textContent, 'OpenAI chosen. Enter your OpenAI API key below to read with it.');
  assert.equal(page.$('#engine-settings-title').textContent, 'OpenAI', "and its settings shown");
});

test('choosing a voice that needs no access replaces a choice still waiting', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  card(page, 'openai').click(); // Chrome asks; no answer yet
  await until(() => prompts.length === 1, 'Chrome to ask');
  card(page, 'piper').click();
  await until(() => checked(page)[0] === 'piper', 'Piper to be chosen');
  assert.equal(stored(profile).engine, 'piper');
  assert.equal((await slot(profile)).done, 'replaced');
  assert.equal(card(page, 'openai').hasAttribute('aria-busy'), false);

  prompts[0].allow(); // a late yes changes nothing
  await wait(SAVE_DELAY);
  assert.deepEqual(checked(page), ['piper']);
  assert.equal(stored(profile).engine, 'piper');
  assert.equal(page.$('#engine-status').textContent, 'Piper chosen.');
});

test('choosing the card already in use goes through the choice too, and says so', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'piper' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  const before = profile.events.length;
  card(page, 'piper').click();
  await until(() => page.$('#engine-status').textContent !== '', 'the answer');
  assert.equal(page.$('#engine-status').textContent, 'Piper is the voice engine in use.');
  assert.deepEqual(profile.events.slice(before), ['save'], 'saved by the choice; nothing to ask');
  assert.equal(prompts.length, 0);
  assert.deepEqual(checked(page), ['piper']);
});

test("reading from the popup with an engine that isn't allowed yet asks, but leaves no choice to apply", async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'openai' }, keys: { openai: 'sk-1' } });
  const page = await openPage('popup.html', { profile });
  await wait(60);
  page.$('#read').click();
  await until(() => prompts.length === 1, 'Chrome to ask');
  assert.equal(await slot(profile), undefined);
  assert.ok(!profile.events.includes('choice'));
  prompts[0].allow();
  await until(() => page.record.messages.some((m) => m.type === 'start-reading'), 'reading to start');
  assert.equal(stored(profile).engine, 'openai');
  assert.equal(await slot(profile), undefined, 'a grant for reading never changes the engine');
});

test('testing a server from the settings page asks, but leaves no choice either', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  page.$('#local-test').click();
  await until(() => prompts.length === 1, 'Chrome to ask');
  prompts[0].deny();
  await wait();
  assert.equal(await slot(profile), undefined);
  assert.equal(stored(profile).engine, 'kokoro');
});

test('an engine switched elsewhere is not saved over by an unrelated edit waiting here', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', rate: 1 } });
  const page = await openPage('options.html', { profile, hash: '#reading' });
  await wait(SAVE_DELAY);
  page.input(page.$('input[data-key="rate"]'), '1.5');
  await changedElsewhere(profile, { engine: 'openai' }); // the service worker applies the popup's choice
  await wait(SAVE_DELAY);
  assert.equal(profile.saves.at(-1).rate, 1.5, "this page's edit is saved");
  assert.equal(profile.saves.at(-1).engine, 'openai', 'and the engine chosen elsewhere is kept');
  assert.deepEqual(checked(page), ['openai']);
  assert.equal(page.$('#engine-settings-title').textContent, 'OpenAI');
});

test('once its choice is saved, the page follows a later engine switch elsewhere', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  card(page, 'piper').click();
  await until(() => stored(profile).engine === 'piper', 'Piper saved');
  await changedElsewhere(profile, { engine: 'openai' });
  await wait(SAVE_DELAY);
  assert.equal(stored(profile).engine, 'openai');
  assert.deepEqual(checked(page), ['openai']);
});

test('granted, but a newer choice was made in another tab while Chrome asked: the card shows the engine in use', async () => {
  const { profile, prompts } = await askingProfile({ settings: { engine: 'kokoro' } });
  const page = await openPage('options.html', { profile });
  const other = await openPage('options.html', { profile });
  await wait(SAVE_DELAY);
  card(page, 'openai').click(); // this tab asks; the prompt stays open
  await until(() => prompts.length === 1, 'Chrome to ask');
  card(other, 'piper').click(); // meanwhile another tab chooses Piper, which needs no access
  await until(() => checked(page)[0] === 'piper', 'this tab to follow');
  prompts[0].allow();
  await until(() => !card(page, 'openai').hasAttribute('aria-busy'), 'the answer');
  await wait(SAVE_DELAY);
  assert.deepEqual(checked(page), ['piper'], 'not the engine from before the choice');
  assert.equal(page.$('#engine-status').textContent, 'Piper is the voice engine in use.');
  assert.equal(page.$('#status').textContent, '');
  assert.ok(profile.saves.every((saved) => saved.engine !== 'openai'), 'the overtaken choice is never saved');
  assert.equal((await slot(profile)).done, 'replaced');
});

test('choosing a cloud card while the keys are locked says to unlock them, not to enter a saved key again', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  const page = await openPage('options.html', { profile });
  await until(() => page.$('#key-lock').dataset.locked === 'true', 'the keys to show locked');
  card(page, 'openai').click();
  await until(() => checked(page)[0] === 'openai', 'OpenAI to be chosen');
  assert.equal(page.$('#engine-status').textContent, 'OpenAI chosen. Unlock your keys under API keys to read with it.');
  // No Gemini key is saved: it's entered once the keys are unlocked.
  card(page, 'gemini').click();
  await until(() => checked(page)[0] === 'gemini', 'Gemini to be chosen');
  assert.equal(page.$('#engine-status').textContent, 'Google Gemini chosen. Unlock your keys under API keys, then enter your Google Gemini API key below.');
});
