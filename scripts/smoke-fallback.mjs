// Backup voices in Chrome for Testing, end to end: a page read by the real content script, whose
// main voice (a loopback server) runs out of credit partway through. A backup on another host
// without access is skipped without asking; the next backup reads the failed clip again, from its
// first sentence, and on to the end, and the player says so. Stop, then Play: the main voice is
// asked first again.
//
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-fallback.mjs [dist] [--kitten]
// --kitten: the backup that reads is Kitten TTS 2 Nano, in the browser (downloads its pinned files).
//
// The built extension is copied to a temporary folder whose manifest makes http://127.0.0.1/* a
// required host permission, so the content script can be injected without a click. Otherwise only
// loopback servers and a synthetic page are used, with a temporary browser profile.
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const args = process.argv.slice(2);
const kitten = args.includes('--kitten');
const dist = resolve(args.find((a) => !a.startsWith('--')) || 'dist');

const ARTICLE = ['The river bent twice before it reached the old mill.', 'A heron stood in the shallows and did not move.',
  'Further down, the water ran fast over the stones.', 'By evening the mill wheel had stopped turning.'];
const page = `<!doctype html><meta charset="utf-8"><title>Mill</title><article><h1>The Mill</h1>${ARTICLE.map((s) => `<p>${s}</p>`).join('')}</article>`;
const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page));
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const siteUrl = `http://127.0.0.1:${site.address().port}/mill.html`;

const main = await startMockServer({ fail: (text) => (text?.includes('heron') ? 402 : 0) }); // "out of credit" from paragraph 2
const backup = await startMockServer();
const elsewhere = await startMockServer(); // reached as localhost, which has no access granted
const copy = await mkdtemp(join(tmpdir(), 'narro-smoke-'));
let browser;
const until = async (what, check, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const posts = (server) => server.requests.filter((r) => r.method === 'POST' && r.path === '/v1/audio/speech');
try {
  await cp(dist, copy, { recursive: true });
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));

  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  const id = await browser.installExtension(copy);
  const settingsPage = await browser.newPage();
  await settingsPage.goto(`chrome-extension://${id}/manifest.json`);
  const server = (sid, name, baseUrl) => ({ id: sid, name, baseUrl, model: 'kokoro', voices: '', voice: 'af_heart' });
  const servers = [
    server('main', 'Desk', main.url),
    server('backup', 'Garage', backup.url),
    server('elsewhere', 'Attic', elsewhere.url.replace('127.0.0.1', 'localhost')),
  ];
  const reader = kitten
    ? { engine: 'kitten', options: { model: 'kitten-2-nano', language: 'en', weights: 'int8', voice: 'iris' } }
    : { engine: 'localServer', profile: 'backup', options: { model: 'kokoro', voice: 'af_heart' } };
  await settingsPage.evaluate((servers, reader) => chrome.storage.local.set({ settings: {
    engine: 'localServer',
    localServer: servers[0],
    localServerProfiles: servers,
    activeLocalProfile: 'main',
    fallbacks: [{ engine: 'localServer', profile: 'elsewhere', options: { model: 'kokoro', voice: 'af_heart' } }, reader],
    // This reader agreed in advance to backups whose cost is unknown (the servers); the question
    // asked otherwise is covered by smoke-fallback-consent.mjs.
    fallbackPrefs: { askPaid: false },
  } }), servers, reader);
  await settingsPage.goto(`chrome-extension://${id}/options.html`);

  const article = await browser.newPage();
  await article.goto(siteUrl);
  const tabId = await settingsPage.evaluate((url) => chrome.tabs.query({ url }).then(([tab]) => tab.id), siteUrl);
  const control = (mode) => settingsPage.evaluate((tabId, mode) => chrome.runtime.sendMessage({ type: 'start-reading', tabId, mode }), tabId, mode);
  // The player's status line ({ text, error }), from its closed shadow root (DevTools sees through it).
  const cdp = await article.createCDPSession();
  const info = async () => {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const text = (node) => (node.nodeType === 3 ? node.nodeValue : (node.children || []).map(text).join(''));
    const classes = (node) => (node.attributes?.[node.attributes.indexOf('class') + 1] || '').split(' ');
    const find = (node) => {
      if (node.nodeType === 1 && node.attributes?.includes('class') && classes(node).includes('info')) return node;
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const box = find(root);
    return box ? { text: text(box).trim(), error: classes(box).includes('error') } : null;
  };

  // 1. Reading starts with the main voice, which reads the heading and the first paragraph, then fails.
  await control('toggle');
  const failed = await until('the main voice to fail', () => posts(main).find((r) => r.input?.includes('heron')));
  console.log('main voice read:', JSON.stringify(posts(main).filter((r) => r !== failed).map((r) => r.input)), 'then failed on:', JSON.stringify(failed.input));
  assert.ok(posts(main)[0].input.startsWith('The Mill'), 'the main voice read first');
  // 2. The backup reads that clip again, from its first sentence.
  if (kitten) {
    const notice = await until('the backup note', async () => (await info())?.text.match(/switched to .*/) && (await info()).text);
    console.log('player:', notice);
    assert.equal(notice, 'Desk is out of credit, so Narro switched to Kitten TTS 2 Nano'); // by its model, as the player names it
    // In the browser: a first download, then the clip and the rest of the page.
    const end = await until('Kitten TTS 2 Nano to read to the end', async () => {
      const now = await info();
      return now?.error || now?.text === 'Finished' ? now : null;
    }, 240000);
    console.log('player at the end:', JSON.stringify(end));
    assert.deepEqual(end, { text: 'Finished', error: false });
  } else {
    const replay = await until('the backup voice', () => posts(backup)[0]);
    console.log('backup asked for:', JSON.stringify(replay.input));
    assert.ok(replay.input.startsWith(ARTICLE[1]), 'the backup starts at the failed clip\'s first sentence');
    // The note that a backup reads (the player's card; its title on the status line).
    const notice = await until('the backup note', async () => (await info())?.text.match(/switched to .*/) && (await info()).text);
    console.log('player:', notice);
    assert.equal(notice, 'Desk is out of credit, so Narro switched to Garage');
    await until('the backup to read on to the next clip', () => posts(backup).some((r) => r.input?.includes(ARTICLE.at(-1))), 30000);
  }
  assert.equal(elsewhere.requests.length, 0, 'the backup without access was skipped, never asked');
  assert.equal(await settingsPage.evaluate(() => chrome.permissions.contains({ origins: ['http://localhost/*'] })), false, 'nothing was asked for');

  // 3. Stop, then Play: the main voice first again.
  await control('stop');
  await until('the reading to end', async () => !(await settingsPage.evaluate(() => chrome.storage.session.get('readingFallback'))).readingFallback);
  const before = posts(main).length;
  await control('toggle');
  await until('the main voice again', () => posts(main).length > before);
  await control('stop');
  console.log(`PASS: the backup read the failed clip again${kitten ? ' (Kitten TTS 2 Nano)' : ''}, the player said so, a backup without access was skipped without asking, and the next reading started with the main voice.`);
} finally {
  try { await browser?.close(); } finally {
    await Promise.all([main.close(), backup.close(), elsewhere.close(), new Promise((done) => site.close(done))]);
    await rm(copy, { recursive: true, force: true });
  }
}
