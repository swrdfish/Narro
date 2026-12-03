// Kitten TTS 2 Mini reading Japanese through the offscreen engine, as a reading does: the model's
// files come from their pinned Hugging Face addresses and the Japanese dictionary from Narro itself
// (dist/japanese), nothing from anywhere else; then the idle worker unloads, freeing the dictionary.
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-kitten-japanese.mjs [dist]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const browser = await puppeteer.launch({
  executablePath, headless: true, pipe: true, enableExtensions: true, protocolTimeout: 260000,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});

const SETTINGS = {
  engine: 'kitten', kitten: { model: 'kitten-2-mini', language: 'ja', weights: 'int4', voice: 'yuki' }, rate: 1, modelIdleMinutes: 0.2,
};

try {
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const player = await browser.newPage();
  const requested = [];
  player.on('request', (request) => requested.push(request.url()));
  await player.goto(`chrome-extension://${id}/offscreen.html`);
  const controller = await browser.newPage();
  await controller.goto(`chrome-extension://${id}/options.html`);
  const cdp = await browser.target().createCDPSession();
  async function rendererMiB() {
    if (process.platform !== 'win32') return null;
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const ids = processInfo.filter((p) => p.type === 'renderer').map((p) => p.id);
    assert.ok(ids.length && ids.every((pid) => Number.isSafeInteger(pid) && pid > 0));
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-Process -Id ${ids.join(',')} | Measure-Object -Property PrivateMemorySize64 -Sum).Sum`],
    { windowsHide: true });
    return Math.round(Number(stdout.trim()) / 1048576);
  }

  // Speaks `text`; resolves with the statuses shown before it started.
  function speak(seq, text) {
    return controller.evaluate(async (seq, text, settings) => {
      const tabId = (await chrome.tabs.getCurrent()).id;
      const statuses = [];
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error(`Speech timed out after: ${statuses.join(' | ')}`)), 240000);
        function finish(error) {
          clearTimeout(timer);
          chrome.runtime.onMessage.removeListener(handle);
          if (error) reject(error);
          else resolve(statuses);
        }
        function handle(event) {
          if (event.type !== 'tts-event' || event.seq !== seq || event.tabId !== tabId) return;
          if (event.event === 'status' && event.status && statuses.at(-1) !== event.status) statuses.push(event.status);
          if (event.event === 'error') finish(new Error(event.message));
          if (event.event === 'started') finish();
        }
        chrome.runtime.onMessage.addListener(handle);
        chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'speak', tabId, seq, text, settings }).catch(finish);
      });
    }, seq, text, SETTINGS);
  }
  const localWorker = () => player.workers().find((w) => w.url().endsWith('/local-worker.js'));
  // The statuses shown, with a download's percentages as their first and last.
  const brief = (list) => list.filter((status, i) => !/ \d+%$/.test(status) || !/ \d+%$/.test(list[i - 1] || '') || !/ \d+%$/.test(list[i + 1] || '')).join(' | ');

  const baseline = await rendererMiB();
  const started = Date.now();
  const statuses = await speak(1, 'こんにちは。今日はいい天気ですね。');
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const worker = localWorker();
  assert.ok(worker, 'expected a loaded model worker during playback');
  // What the worker asked for over the network (its resource timing, which leaves out the
  // extension's own files) and every request the page saw, the worker's included.
  const fetched = await worker.evaluate(() => performance.getEntriesByType('resource').map((entry) => entry.name));
  const loaded = await rendererMiB();

  // Narro's downloads: the Mini's files at their pinned commit. Over the network besides: Hugging
  // Face's redirects to its own CDN, so Hugging Face hosts only. The Japanese dictionary comes from
  // the extension. blob: URLs never leave Chrome.
  const own = `chrome-extension://${id}/`;
  const remote = fetched.filter((url) => !url.startsWith(own));
  assert.ok(remote.length > 0, 'the model was downloaded');
  for (const url of remote) {
    assert.match(url, /^https:\/\/huggingface\.co\/KittenML\/kitten-tts-2-mini\/resolve\/[0-9a-f]{40}\/[^/]+$/, 'the Mini\'s pinned files only');
  }
  const everything = [...new Set([...fetched, ...requested])];
  const network = everything.filter((url) => !url.startsWith(own) && !url.startsWith('blob:'));
  const hosts = [...new Set(network.map((url) => new URL(url).host))].sort();
  assert.ok(hosts.every((host) => host === 'huggingface.co' || host.endsWith('.hf.co')), `Hugging Face hosts only: ${hosts.join(', ')}`);
  assert.equal(everything.some((url) => /pypi|pythonhosted/i.test(url)), false, 'nothing from PyPI');
  const extension = everything.filter((url) => url.startsWith(own));
  for (const file of ['sys.dic.gz', 'matrix.bin.gz', 'char.bin.gz', 'unk.dic.gz', 'ja_words.txt.gz']) {
    assert.ok(extension.some((url) => url.endsWith(`/japanese/${file}`)), `the dictionary's ${file} from Narro: ${extension.join(', ')}`);
  }
  assert.ok(statuses.includes('Loading the Japanese dictionary, which takes a few seconds…'), statuses.join(' | '));
  console.log(`PASS: Kitten TTS 2 Mini read Japanese after ${seconds} s. Statuses: ${brief(statuses)}`);
  console.log(`Narro downloaded: ${remote.map((url) => url.split('/').pop()).join(', ')} (pinned); japanese/ came from the extension.`);
  console.log(`Hosts on the network: ${hosts.join(', ')}.`);

  const deadline = Date.now() + 30000;
  while (localWorker() && Date.now() < deadline) await delay(200);
  assert.equal(localWorker(), undefined, 'the idle worker was still running');
  await delay(1200);
  const unloaded = await rendererMiB();
  console.log('PASS: the worker, with the Japanese dictionary, unloaded after 12 idle seconds.');

  const again = await speak(2, 'もう一度読みます。');
  assert.ok(localWorker() && localWorker() !== worker, 'a fresh worker reads the next sentence');
  console.log(`PASS: a fresh worker read the next sentence. Statuses: ${brief(again)}`);
  if (loaded !== null) console.log(`Renderer private memory in MiB: baseline ${baseline}, loaded ${loaded}, after unloading ${unloaded}.`);
} finally {
  await browser.close();
}
