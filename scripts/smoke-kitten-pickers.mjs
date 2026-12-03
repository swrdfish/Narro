// Kitten's model, language and weights pickers in Chrome for Testing, on the built extension: the
// settings page's Kitten card and the popup's voice chooser, starting from settings saved by 1.7
// (a voice and nothing else). Japanese is offered with Kitten TTS 2 Mini only; every choice is
// saved and shows in the other place; choosing downloads nothing (a model downloads when it reads).
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-kitten-pickers.mjs [dist]
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv[2] || 'dist');
const step = (text) => console.log(`- ${text}`);

const browser = await puppeteer.launch({ executablePath, headless: true, pipe: true, enableExtensions: true });
try {
  const id = await browser.installExtension(dist);
  const own = `chrome-extension://${id}/`;
  const outside = [];
  const watch = (page) => page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(own) && !url.startsWith('data:') && !url.startsWith('blob:')) outside.push(url);
  });

  const setup = await browser.newPage();
  await setup.goto(`${own}manifest.json`);
  await setup.evaluate(() => chrome.storage.local.set({ settings: { engine: 'kitten', kitten: { voice: 'Bruno' } } }));
  const kittenSaved = () => setup.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings.kitten));

  // 1. The settings page: 1.7's settings show Nano 0.8, with no language or weights to choose.
  const options = await browser.newPage();
  watch(options);
  await options.goto(`${own}options.html`);
  await options.waitForFunction(() => document.querySelector('#kitten-model')?.options.length === 3, { timeout: 10000, polling: 100 });
  const card = () => options.evaluate(() => ({
    model: document.querySelector('#kitten-model').value,
    languageShown: !document.querySelector('#kitten-language-field').hidden,
    languages: [...document.querySelector('#kitten-language').options].map((o) => o.value),
    language: document.querySelector('#kitten-language').value,
    weightsShown: !document.querySelector('#kitten-weights-field').hidden,
    weights: document.querySelector('#kitten-weights').value,
    voices: [...document.querySelector('#kitten-voices').options].map((o) => o.value),
    voice: document.querySelector('#kitten-voices').value,
    specs: document.querySelector('#kitten-specs').textContent,
    download: document.querySelector('.card[data-engine="kitten"] .f-download')?.textContent || '',
  }));
  let now = await card();
  assert.deepEqual([now.model, now.languageShown, now.weightsShown, now.voice], ['nano-0.8', false, false, 'Bruno']);
  step(`1.7's settings: Nano 0.8, voice Bruno; card download "${now.download}"`);

  // 2. Kitten TTS 2 Nano: 8 languages, no Japanese. Then the Mini: Japanese, its voices, 4-bit.
  await options.select('#kitten-model', 'kitten-2-nano');
  now = await card();
  assert.equal(now.languageShown, true);
  assert.equal(now.languages.length, 8);
  assert.equal(now.languages.includes('ja'), false, 'no Japanese with the Nano');
  await options.select('#kitten-model', 'kitten-2-mini');
  assert.equal((await card()).languages.length, 16);
  await options.select('#kitten-language', 'ja');
  await options.select('#kitten-weights', 'int4');
  now = await card();
  assert.deepEqual(now.voices, ['yuki', 'sakura', 'haruka', 'aoi', 'haruto']);
  assert.equal(now.voice, 'yuki');
  assert.match(now.specs, /\d+ MB for Japanese, 4-bit weights/);
  assert.match(now.specs, /Comes with Narro/);
  step(`Mini, Japanese, 4-bit: voices ${now.voices.join(', ')}; specs "${now.specs}"; card "${now.download}"`);
  let saved = null;
  for (let i = 0; i < 50 && saved?.language !== 'ja'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    saved = await kittenSaved();
  }
  assert.deepEqual([saved.model, saved.language, saved.weights, saved.voice], ['kitten-2-mini', 'ja', 'int4', 'yuki']);
  step('saved: kitten-2-mini, ja, int4, yuki');

  // 3. The popup's chooser shows the same choice, and changes it.
  const popup = await browser.newPage();
  watch(popup);
  await popup.goto(`${own}popup.html`);
  await popup.waitForFunction(() => document.querySelector('#voice') && !document.querySelector('#voice').disabled, { timeout: 10000, polling: 100 });
  const line = await popup.evaluate(() => `${document.querySelector('#voice-name').textContent} / ${document.querySelector('#voice-detail').textContent}`);
  assert.match(line, /^Yuki \/ Kitten TTS 2 Mini · Japanese · female/);
  await popup.click('#voice');
  await popup.waitForFunction(() => document.querySelector('#voice-dialog')?.open && document.querySelector('#voice-dialog .vp-list input:checked'), { timeout: 10000, polling: 100 });
  const chooser = () => popup.evaluate(() => {
    const field = (name) => document.querySelector(`#voice-dialog .dialog-${name}`);
    const select = (name) => field(name).querySelector('select');
    return {
      model: select('model').value,
      language: field('language').hidden ? null : select('language').value,
      languages: [...select('language').options].map((o) => o.value),
      weights: field('weights').hidden ? null : select('weights').value,
      voices: [...document.querySelectorAll('#voice-dialog .vp-list input[type=radio]')].map((r) => JSON.parse(r.value).options.voice),
    };
  });
  now = await chooser();
  assert.deepEqual([now.model, now.language, now.weights], ['kitten-2-mini', 'ja', 'int4']);
  assert.deepEqual(now.voices, ['yuki', 'sakura', 'haruka', 'aoi', 'haruto']);
  step(`popup: "${line}"; the chooser on Mini, Japanese, 4-bit`);
  await popup.select('#voice-dialog .dialog-model select', 'kitten-2-nano');
  await popup.waitForFunction(() => !document.querySelector('#voice-dialog .dialog-language select option[value="ja"]'), { timeout: 5000, polling: 100 });
  now = await chooser();
  assert.equal(now.language, 'en', 'the Nano reads English, not Japanese');
  saved = await kittenSaved();
  assert.deepEqual([saved.model, saved.language], ['kitten-2-nano', 'en']);
  await popup.select('#voice-dialog .dialog-model select', 'nano-0.8');
  await popup.waitForFunction(() => document.querySelector('#voice-dialog .dialog-language').hidden, { timeout: 5000, polling: 100 });
  saved = await kittenSaved();
  assert.deepEqual([saved.model, saved.voice], ['nano-0.8', 'Bruno'], 'Nano 0.8 gets its voice back');
  step('popup: Nano reads English; Nano 0.8 gets Bruno back');

  // 4. The settings page follows the popup.
  await options.waitForFunction(() => document.querySelector('#kitten-model').value === 'nano-0.8', { timeout: 5000, polling: 100 });
  assert.equal((await card()).voice, 'Bruno');
  assert.deepEqual(outside, [], 'choosing downloads nothing');
  step('the settings page follows; no request left the extension');
  console.log('PASS: Kitten\'s model, language and weights pickers on the settings page and in the popup\'s chooser, from 1.7\'s settings; Japanese with the Mini only; nothing downloaded by choosing.');
} finally {
  await browser.close();
}
