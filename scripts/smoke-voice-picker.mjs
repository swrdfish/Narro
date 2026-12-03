// The player's voice line and the popup's voice button, in Chrome for Testing: both open the one
// voice chooser on Narro's own pages, on the voice in use, and a voice chosen there is the one the
// reading uses next. The article's content script only asks for the chooser: it gets no keys, voice
// lists or catalog.
//
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-voice-picker.mjs [dist]
//
// The built extension is copied to a temporary folder whose manifest makes http://127.0.0.1/* a
// required host permission, so the content script can be injected without a click. Only a loopback
// speech server, a synthetic page and a temporary browser profile are used.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || 'dist');

const ARTICLE = ['The river bent twice before it reached the old mill.', 'A heron stood in the shallows and did not move.',
  'Further down, the water ran fast over the stones.', 'By evening the mill wheel had stopped turning.'];
const html = `<!doctype html><meta charset="utf-8"><title>Mill</title><article><h1>The Mill</h1>${ARTICLE.map((s) => `<p>${s}</p>`).join('')}</article>`;
const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const siteUrl = `http://127.0.0.1:${site.address().port}/mill.html`;

const desk = await startMockServer({ delay: 400 });
const copy = await mkdtemp(join(tmpdir(), 'narro-smoke-'));
let browser;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, check, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
};
const step = (text) => console.log(`- ${text}`);
const posts = () => desk.requests.filter((r) => r.method === 'POST' && r.path === '/v1/audio/speech');
const voiceOf = (value) => JSON.parse(value).options.voice;
try {
  // What the article's script is made of: none of the chooser, the catalog or the voice lists.
  const content = await readFile(join(dist, 'content.js'), 'utf8');
  for (const name of ['createVoicePicker', 'catalogFor', 'loadElevenLabsVoices', 'gemini-voices']) {
    assert.equal(content.includes(name), false, `content.js holds no ${name}`);
  }

  await cp(dist, copy, { recursive: true });
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));

  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  const id = await browser.installExtension(copy);
  const extension = (await browser.extensions?.())?.get?.(id) ?? id;
  const worker = await browser.newPage();
  await worker.goto(`chrome-extension://${id}/manifest.json`);
  const server = { id: 'desk', name: 'Desk', baseUrl: desk.url, model: 'kokoro', voices: '', voice: 'af_heart' };
  await worker.evaluate((server) => chrome.storage.local.set({ settings: {
    engine: 'localServer', localServer: server, localServerProfiles: [server], activeLocalProfile: 'desk',
  } }), server);
  const settings = () => worker.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings));

  const article = await browser.newPage();
  await article.goto(siteUrl);
  const tabId = await worker.evaluate((url) => chrome.tabs.query({ url }).then(([tab]) => tab.id), siteUrl);
  const control = (mode) => worker.evaluate((tabId, mode) => chrome.runtime.sendMessage({ type: 'start-reading', tabId, mode }), tabId, mode);

  // The player's voice line, from its closed shadow root (DevTools sees through it).
  const cdp = await article.createCDPSession();
  async function inPlayer(selector, fn) {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const find = (n) => (n.attributes?.includes('ai-reader-host') ? n : (n.children || []).map(find).find(Boolean));
    const shadow = find(root)?.shadowRoots?.[0];
    if (!shadow) return null;
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: shadow.nodeId, selector });
    if (!nodeId) return null;
    const { object } = await cdp.send('DOM.resolveNode', { nodeId });
    const { result } = await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn.toString(), returnByValue: true });
    return result.value;
  }

  // 1. Reading with Desk: the voice line names it and offers to change it.
  await control('toggle');
  await until('Desk to read', () => posts()[0]);
  const line = await until('the voice line', () => inPlayer('.info.voice', function () {
    const r = this.getBoundingClientRect();
    return { text: this.textContent.trim(), role: this.getAttribute('role'), label: this.getAttribute('aria-label'), x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }));
  console.log('  voice line:', JSON.stringify({ text: line.text, role: line.role, label: line.label }));
  assert.equal(line.role, 'button');
  assert.match(line.label, /Change voice$/);
  step('the player shows the voice in use as a button: "Change voice"');

  // 2. A click on it opens the settings page with the chooser, on the voice in use.
  const opened = browser.waitForTarget((t) => t.url().startsWith(`chrome-extension://${id}/options.html`), { timeout: 10000 });
  await article.bringToFront();
  await article.mouse.click(line.x, line.y);
  const options = await (await opened).asPage();
  await options.waitForFunction(() => document.querySelector('#voice-dialog')?.open && document.querySelector('#voice-dialog .vp-list input:checked'), { timeout: 15000, polling: 100 });
  const focused = await options.evaluate(() => document.activeElement === document.querySelector('#voice-dialog .vp-list input:checked'));
  // The server's own list, asked for by the page once the chooser is open.
  await options.waitForFunction(() => document.querySelectorAll('#voice-dialog .vp-list input[type=radio]').length > 1, { timeout: 15000, polling: 100 });
  const shown = await options.evaluate(() => ({
    section: [...document.querySelectorAll('[id^=section-]')].filter((s) => !s.hidden).map((s) => s.id),
    checked: document.querySelector('#voice-dialog .vp-list input:checked').value,
    voices: [...document.querySelectorAll('#voice-dialog .vp-list input[type=radio]')].map((r) => r.value),
  }));
  console.log('  chooser:', JSON.stringify({ section: shown.section, checked: voiceOf(shown.checked), voices: shown.voices.map(voiceOf) }));
  assert.deepEqual(shown.section, ['section-voices']);
  assert.equal(voiceOf(shown.checked), 'af_heart');
  assert.ok(focused, 'the focus on the voice in use');
  assert.ok(shown.voices.map(voiceOf).includes('am_adam'), 'the server\'s own list');
  assert.equal((await options.evaluate(() => chrome.storage.session.get('openVoicePicker'))).openVoicePicker, undefined, 'the request taken');
  step('the voice line opened the settings page\'s chooser, at Voices, on Desk\'s af_heart, with the server\'s voices');

  // 3. Choosing a voice saves it; the reading uses it from the next clip.
  const adam = shown.voices.find((v) => voiceOf(v) === 'am_adam');
  await options.click(`#voice-dialog .vp-list input[value='${adam.replaceAll("'", "\\'")}']`);
  await until('am_adam to be saved', async () => (await settings())?.localServer?.voice === 'am_adam');
  await options.click('#voice-dialog .dialog-done');
  await options.waitForFunction(() => !document.querySelector('#voice-dialog').open, { timeout: 5000, polling: 100 });
  await control('stop');
  const before = posts().length;
  await control('toggle');
  const next = await until('the next reading', () => posts()[before]);
  console.log('  read with:', next.voice);
  assert.equal(next.voice, 'am_adam');
  await control('stop');
  step('am_adam chosen in the chooser is saved, and the next reading uses it');

  // 4. A request the page didn't take in time is dropped: an old one doesn't open the chooser.
  await options.evaluate(() => chrome.storage.session.set({ openVoicePicker: { at: Date.now() - 5 * 60_000 } }));
  await sleep(500);
  assert.equal(await options.evaluate(() => document.querySelector('#voice-dialog').open), false);
  step('an old request is dropped');

  // 5. The popup's voice button opens the same chooser.
  await article.bringToFront();
  const popupTarget = browser.waitForTarget((t) => t.url() === `chrome-extension://${id}/popup.html`, { timeout: 10000 });
  await article.triggerExtensionAction(extension);
  const popup = await (await popupTarget).asPage();
  await popup.waitForFunction(() => document.querySelector('#voice') && !document.querySelector('#voice').disabled, { timeout: 10000, polling: 100 });
  await popup.click('#voice');
  await popup.waitForFunction(() => document.querySelector('#voice-dialog')?.open && document.querySelector('#voice-dialog .vp-list input:checked'), { timeout: 10000, polling: 100 });
  const inPopup = await popup.evaluate(() => ({
    checked: document.querySelector('#voice-dialog .vp-list input:checked').value,
    search: !!document.querySelector('#voice-dialog .vp-search, #voice-dialog input[type=search]'),
    previews: document.querySelectorAll('#voice-dialog .vp-preview').length,
  }));
  console.log('  popup chooser:', JSON.stringify({ ...inPopup, checked: voiceOf(inPopup.checked) }));
  assert.equal(voiceOf(inPopup.checked), 'am_adam');
  assert.ok(inPopup.previews > 0, 'with a Preview button');
  step('the popup\'s voice button opens the same chooser, on am_adam');

  console.log('PASS: the player\'s voice line and the popup\'s voice button open the one chooser on Narro\'s own pages, on the voice in use; a voice chosen there reads next; the content script holds no catalog or lists.');
} finally {
  try { await browser?.close(); } finally {
    await Promise.all([desk.close(), new Promise((done) => site.close(done))]);
    await rm(copy, { recursive: true, force: true });
  }
}
