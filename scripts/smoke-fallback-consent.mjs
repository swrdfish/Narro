// Asking before a backup that may cost money, in Chrome for Testing, end to end: the real content
// script reads a page; its main voice (a loopback server) runs out of credit partway through. The
// first backup is ElevenLabs (paid); the second a server without a key (cost unknown). Shows that:
//
// 1. The reading waits with a question naming ElevenLabs, who receives the text and its price; the
//    paid provider receives ZERO requests (no speech, prefetch, cache warming or key) until "Use
//    ElevenLabs" is pressed; then it reads the failed clip, with the key from the real vault.
// 2. A new reading asks again; "Skip it" moves on to the server, which is asked about too (cost
//    unknown, its address named) and gets nothing until it's chosen.
// 3. Stop while a question is open: it's void, and nothing reaches either backup.
// 4. Keys locked (Passphrase, then Lock now): ElevenLabs as the main voice can't read, the keyless
//    server is offered and reads once chosen, and previews it while a cloud key is locked; an
//    ElevenLabs preview is refused as locked, and ElevenLabs still receives nothing.
//
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-fallback-consent.mjs [dist]
//
// No request leaves this computer: api.elevenlabs.io is mapped to a loopback HTTPS stand-in with a
// throwaway self-signed certificate (openssl), and every other host name fails to resolve. Only a
// synthetic key and passphrase are used, with a temporary browser profile and extension copy whose
// manifest makes the loopback host and api.elevenlabs.io required host permissions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer, tone } from './mock-speech-server.mjs';
import { PREVIEW_TEXT } from '../src/previews.js';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const dist = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || 'dist');

const KEY = 'sk-synthetic-elevenlabs-0000';
const PASS = 'synthetic passphrase 4444';
const ARTICLE = ['The river bent twice before it reached the old mill.', 'A heron stood in the shallows and did not move.',
  'Further down, the water ran fast over the stones.', 'By evening the mill wheel had stopped turning.'];
const page = `<!doctype html><meta charset="utf-8"><title>Mill</title><article><h1>The Mill</h1>${ARTICLE.map((s) => `<p>${s}</p>`).join('')}</article>`;
const site = http.createServer((req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(page));
await new Promise((done) => site.listen(0, '127.0.0.1', done));
const siteUrl = `http://127.0.0.1:${site.address().port}/mill.html`;

// The paid provider's stand-in: every request is recorded, whatever it is.
const work = await mkdtemp(join(tmpdir(), 'narro-consent-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=api.elevenlabs.io',
  '-addext', 'subjectAltName=DNS:api.elevenlabs.io', '-keyout', join(work, 'key.pem'), '-out', join(work, 'cert.pem')], { stdio: 'ignore' });
const paid = [];
const audio = tone();
const eleven = https.createServer({ key: await readFile(join(work, 'key.pem')), cert: await readFile(join(work, 'cert.pem')) }, (req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const url = new URL(req.url, 'https://api.elevenlabs.io');
    let text;
    try { text = JSON.parse(body).text; } catch {}
    paid.push({ at: Date.now(), method: req.method, path: url.pathname, key: req.headers['xi-api-key'] || null, text });
    if (req.method === 'GET' && url.pathname === '/v1/voices') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ voices: [{ voice_id: 'v-smoke', name: 'Smoke' }] }));
    }
    if (req.method === 'POST' && url.pathname === '/v1/text-to-speech/v-smoke') return res.writeHead(200, { 'content-type': 'audio/mpeg' }).end(audio);
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"detail":"not found"}');
  });
});
await new Promise((done) => eleven.listen(0, '127.0.0.1', done));

const main = await startMockServer({ fail: (text) => (text?.includes('heron') ? 402 : 0) }); // "out of credit" from paragraph 2
const garage = await startMockServer(); // the keyless server
const copy = join(work, 'extension');
let browser;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (what, check, ms = 20000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(100);
  }
};
const speech = (server) => server.requests.filter((r) => r.method === 'POST' && r.path === '/v1/audio/speech');
const paidSince = (mark) => paid.filter((r) => r.at >= mark);
const step = (text) => console.log(`- ${text}`);
try {
  await cp(dist, copy, { recursive: true });
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json'), 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*', 'https://api.elevenlabs.io/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));

  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true,
    args: [
      '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--ignore-certificate-errors',
      `--host-resolver-rules=MAP api.elevenlabs.io 127.0.0.1:${eleven.address().port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost`,
    ],
  });
  const id = await browser.installExtension(copy);
  const settingsPage = await browser.newPage();
  await settingsPage.goto(`chrome-extension://${id}/manifest.json`);
  const profile = (sid, name, baseUrl) => ({ id: sid, name, baseUrl, model: 'kokoro', voices: '', voice: 'af_heart' });
  const servers = [profile('main', 'Desk', main.url), profile('garage', 'Garage', garage.url)];
  const elevenTarget = { engine: 'elevenlabs', options: { model: 'eleven_flash_v2_5', voiceId: 'v-smoke' } };
  const garageTarget = { engine: 'localServer', profile: 'garage', options: { model: 'kokoro', voice: 'af_heart' } };
  const setSettings = (patch) => settingsPage.evaluate(async (patch) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, ...patch } });
  }, patch);
  await setSettings({
    engine: 'localServer', localServer: servers[0], localServerProfiles: servers, activeLocalProfile: 'main',
    elevenlabs: elevenTarget.options,
    fallbacks: [elevenTarget, garageTarget], // asking first is on by default
  });

  // The ElevenLabs key, typed into the settings page as a person would: it goes to the real vault.
  await settingsPage.goto(`chrome-extension://${id}/options.html#keys`); // API keys: the page shows one section at a time
  await settingsPage.waitForFunction(() => document.querySelector('#key-storage')?.dataset.mode === 'remember', { timeout: 20000, polling: 100 }); // loaded
  await settingsPage.$eval('#elevenlabs-key', (el, key) => {
    el.value = key;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, KEY);
  // Remember mode keeps one encrypted box (the key ids are listed only in Passphrase mode).
  await until('the key in the vault', async () => !!(await settingsPage.evaluate(() => chrome.storage.local.get('secretStore'))).secretStore?.box);
  const stored = JSON.stringify(await settingsPage.evaluate(() => chrome.storage.local.get(null)));
  assert.equal(stored.includes(KEY), false, 'the key is kept encrypted, never in the clear');
  await sleep(1000); // the settings page may list ElevenLabs voices with it (answered by the stand-in)
  step(`key saved in the vault (Remember); the settings page's own requests to the stand-in: ${JSON.stringify(paid.map((r) => `${r.method} ${r.path}`))}`);
  await settingsPage.goto(`chrome-extension://${id}/manifest.json`); // nothing on screen asks ElevenLabs for anything now

  const article = await browser.newPage();
  await article.goto(siteUrl);
  const tabId = await settingsPage.evaluate((url) => chrome.tabs.query({ url }).then(([tab]) => tab.id), siteUrl);
  const control = (mode) => settingsPage.evaluate((tabId, mode) => chrome.runtime.sendMessage({ type: 'start-reading', tabId, mode }), tabId, mode);
  const session = () => settingsPage.evaluate(() => chrome.storage.session.get('readingFallback')).then((s) => s.readingFallback);

  // The player, from its closed shadow root (DevTools sees through it).
  const cdp = await article.createCDPSession();
  const attributes = (node) => {
    const out = {};
    for (let i = 0; i < (node.attributes || []).length; i += 2) out[node.attributes[i]] = node.attributes[i + 1];
    return out;
  };
  const textOf = (node) => (node.nodeType === 3 ? node.nodeValue : (node.children || []).map(textOf).join(''));
  async function find(match) {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const walk = (node) => {
      if (node.nodeType === 1 && match(node, attributes(node))) return node;
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
        const found = walk(child);
        if (found) return found;
      }
      return null;
    };
    return walk(root);
  }
  const card = async () => {
    const box = await find((n, a) => a.class?.split(' ').includes('card'));
    if (!box || attributes(box).hidden !== undefined) return null;
    const title = await find((n, a) => a.id === 'card-title');
    const body = await find((n, a) => a.class === 'card-body');
    const buttons = [];
    const actions = await find((n, a) => a.class === 'actions');
    for (const b of actions?.children || []) buttons.push(attributes(b)['data-action']);
    return { title: textOf(title).trim(), body: textOf(body).trim(), buttons };
  };
  async function press(action) {
    const button = await until(`the "${action}" button`, () => find((n, a) => n.nodeName === 'BUTTON' && a['data-action'] === action));
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: button.backendNodeId });
    await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click(); }' });
  }
  const question = (titleStart) => until(`the question "${titleStart}"`, async () => {
    const shown = await card();
    return shown?.title.startsWith(titleStart) && shown.buttons.includes('fallback-use') ? shown : null;
  });

  // --- 1. Asked first; nothing reaches ElevenLabs until "Use ElevenLabs" ---
  let mark = Date.now();
  await control('toggle');
  await until('the main voice to fail', () => speech(main).find((r) => r.input?.includes('heron')));
  const asked = await question('Desk is out of credit. Read on with ElevenLabs?');
  console.log('  question:', JSON.stringify(asked));
  assert.equal(asked.body, 'ElevenLabs costs money: the text would go to ElevenLabs, at $0.04 per 1,000 characters. Nothing is sent to it unless you choose it.');
  assert.deepEqual(asked.buttons, ['fallback-use', 'fallback-skip', 'fallback-settings']);
  const waiting = await session();
  assert.ok(waiting?.pending?.id, 'a question is open');
  assert.equal(waiting.target, undefined, 'no backup reads yet');
  await sleep(3000); // long enough for any prefetch, cache warming or key lookup to show
  assert.deepEqual(paidSince(mark), [], 'ElevenLabs received nothing before the reader agreed');
  assert.equal(speech(garage).length, 0, 'nor did the next backup');
  step(`question shown; ElevenLabs requests in the ${Date.now() - mark} ms before agreeing: ${paidSince(mark).length}`);

  const agreed = Date.now();
  await press('fallback-use');
  const first = await until('ElevenLabs to read', () => paidSince(agreed).find((r) => r.method === 'POST'));
  console.log('  after "Use ElevenLabs":', JSON.stringify({ ...first, key: first.key === KEY ? '(the synthetic key)' : first.key }));
  assert.equal(first.path, '/v1/text-to-speech/v-smoke');
  assert.equal(first.key, KEY, 'with the key from the vault');
  assert.ok(first.text.startsWith(ARTICLE[1]), 'from the failed clip\'s first sentence');
  assert.equal(paidSince(mark).filter((r) => r.at < agreed).length, 0);
  await until('ElevenLabs to read on to the end', () => paid.some((r) => r.text?.includes(ARTICLE.at(-1))), 30000);
  step(`agreed: ElevenLabs read the failed clip again and on to the end (${paidSince(agreed).length} requests, all after agreeing)`);
  await control('stop');
  await until('the reading to end', async () => !(await session()));

  // --- 2. A new reading asks again; skipped, the server is asked about, then reads ---
  mark = Date.now();
  const mainBefore = speech(main).length;
  await control('toggle');
  await until('the main voice again', () => speech(main).slice(mainBefore).find((r) => r.input?.includes('heron')));
  await question('Desk is out of credit. Read on with ElevenLabs?');
  await press('fallback-skip');
  const toServer = await question('Desk is out of credit. Read on with Garage?');
  console.log('  question:', JSON.stringify(toServer));
  assert.equal(toServer.body, `Garage may cost money: the text would go to 127.0.0.1:${new URL(garage.url).port}, and Narro doesn't know what it charges. If it runs free, mark it Free in Settings. Nothing is sent to it unless you choose it.`);
  await sleep(1500);
  assert.equal(speech(garage).length, 0, 'the server got nothing before it was chosen');
  assert.deepEqual(paidSince(mark), [], 'ElevenLabs, declined, got nothing');
  await press('fallback-use');
  const replay = await until('the server to read', () => speech(garage)[0]);
  assert.ok(replay.input.startsWith(ARTICLE[1]));
  assert.deepEqual(paidSince(mark), []);
  step('a new reading asked again; "Skip it" moved on to the server, asked about too (cost unknown), which read once chosen');
  await control('stop');
  await until('the reading to end', async () => !(await session()));

  // --- 3. Stop while a question is open: void ---
  mark = Date.now();
  const garageBefore = speech(garage).length;
  const mainBefore3 = speech(main).length;
  await control('toggle');
  await until('the main voice again', () => speech(main).slice(mainBefore3).find((r) => r.input?.includes('heron')));
  await question('Desk is out of credit. Read on with ElevenLabs?');
  await control('stop');
  await until('the question to go', async () => !(await session()) && !(await card()));
  await sleep(1500);
  assert.deepEqual(paidSince(mark), []);
  assert.equal(speech(garage).length, garageBefore);
  step('stopped with the question open: it went, and neither backup received anything');

  // --- 4. Keys locked: a keyless server reads and previews; ElevenLabs gets nothing ---
  await settingsPage.goto(`chrome-extension://${id}/options.html#keys`); // API keys: the page shows one section at a time
  await settingsPage.waitForFunction(() => document.querySelector('#key-storage')?.dataset.mode === 'remember', { timeout: 20000, polling: 100 }); // loaded
  await settingsPage.$eval('input[name="key-mode"][value="passphrase"]', (el) => el.click());
  await settingsPage.waitForFunction(() => !document.querySelector('#key-setup').hidden, { timeout: 10000, polling: 100 });
  await settingsPage.type('#key-new', PASS);
  await settingsPage.type('#key-confirm', PASS);
  await settingsPage.$eval('#key-setup-save', (el) => el.click());
  // Set once the page says so (the panel can close a moment earlier, from the vault's own news).
  await settingsPage.waitForFunction(() => document.querySelector('#key-status').textContent.startsWith('Passphrase set.'), { timeout: 20000, polling: 100 });
  await settingsPage.$eval('#key-lock-now', (el) => el.click());
  await settingsPage.waitForFunction(() => document.querySelector('#key-status').textContent === 'Keys locked.' && document.querySelector('#key-lock').dataset.locked === 'true', { timeout: 10000, polling: 100 });
  await sleep(500);
  mark = Date.now();
  // Another voice on the same server, so nothing it says can come from clips kept earlier.
  const garageSky = { ...garageTarget, options: { model: 'kokoro', voice: 'af_sky' } };
  await setSettings({ engine: 'elevenlabs', fallbacks: [garageSky] });
  await settingsPage.goto(`chrome-extension://${id}/manifest.json`);
  const garageBefore4 = speech(garage).length;
  await control('toggle');
  const locked = await question('Keys are locked. Read on with Garage?');
  console.log('  question:', JSON.stringify(locked));
  await sleep(1000);
  assert.equal(speech(garage).length, garageBefore4, 'asked first: its cost is unknown');
  await press('fallback-use');
  const lockedRead = await until('the keyless server to read while keys are locked', () => speech(garage)[garageBefore4]);
  console.log('  the keyless server read:', JSON.stringify(lockedRead.input));
  assert.ok(lockedRead.input.startsWith(ARTICLE[1]), 'the clip the locked voice could not read (reading resumes where it stopped)');
  await control('stop');
  await until('the reading to end', async () => !(await session()));
  const preview = await settingsPage.evaluate((target) => chrome.runtime.sendMessage({ type: 'preview', target, trigger: 'explicit' }), garageSky);
  const previewed = await until('the keyless server preview', () => speech(garage).find((r) => r.input === PREVIEW_TEXT));
  assert.ok(previewed);
  const paidPreview = await settingsPage.evaluate((target) => chrome.runtime.sendMessage({ type: 'preview', target, trigger: 'explicit' }), elevenTarget);
  console.log('  previews while locked:', JSON.stringify({ server: preview, elevenlabs: paidPreview }));
  assert.equal(paidPreview.code, 'locked');
  await sleep(1000);
  assert.deepEqual(paidSince(mark), [], 'ElevenLabs received nothing while its key was locked');
  step('keys locked: the keyless server was offered, read once chosen and previewed; ElevenLabs was refused as locked and received nothing');

  console.log(`PASS: ElevenLabs (paid) received 0 requests before "Use ElevenLabs", ${paid.filter((r) => r.method === 'POST').length} speech requests in all, each after agreeing; the server (cost unknown) was asked about too; a stop made an open question void; with keys locked a keyless server read and previewed.`);
} finally {
  try { await browser?.close(); } finally {
    eleven.closeAllConnections();
    await Promise.all([main.close(), garage.close(), new Promise((done) => eleven.close(done)), new Promise((done) => site.close(done))]);
    await rm(work, { recursive: true, force: true });
  }
}
