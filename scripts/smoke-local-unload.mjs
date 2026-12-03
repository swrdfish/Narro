// Exercise the offscreen speech engine, its idle timeout, and a second uncached sentence.
// On Windows also sample the private committed memory of this test browser's renderers.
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

try {
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const player = await browser.newPage();
  await player.goto(`chrome-extension://${id}/offscreen.html`);
  const controller = await browser.newPage();
  await controller.goto(`chrome-extension://${id}/options.html`);
  const cdp = await browser.target().createCDPSession();
  async function rendererMiB() {
    if (process.platform !== 'win32') return null;
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const ids = processInfo.filter(p => p.type === 'renderer').map(p => p.id);
    assert.ok(ids.length && ids.every(id => Number.isSafeInteger(id) && id > 0));
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-Process -Id ${ids.join(',')} | Measure-Object -Property PrivateMemorySize64 -Sum).Sum`],
    { windowsHide: true });
    return Math.round(Number(stdout.trim()) / 1048576);
  }

  function speak(seq, text) {
    return controller.evaluate(async (seq, text) => {
      const tabId = (await chrome.tabs.getCurrent()).id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('Speech timed out')), 240000);
        function finish(error) {
          clearTimeout(timer);
          chrome.runtime.onMessage.removeListener(handle);
          if (error) reject(error);
          else resolve();
        }
        function handle(event) {
          if (event.type !== 'tts-event' || event.seq !== seq || event.tabId !== tabId) return;
          if (event.event === 'error') finish(new Error(event.message));
          if (event.event === 'started') finish();
        }
        chrome.runtime.onMessage.addListener(handle);
        chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'speak', tabId, seq, text, settings: {
          engine: 'kokoro', kokoro: { voice: 'af_heart', device: 'wasm' }, rate: 1, modelIdleMinutes: 0.2,
        } }).catch(finish);
      });
    }, seq, text);
  }
  const localWorker = () => player.workers().find(w => w.url().endsWith('/local-worker.js'));
  const baseline = await rendererMiB();
  await speak(1, 'A short sample.');
  const first = localWorker();
  assert.ok(first, 'expected a loaded model worker during playback');
  const loaded = await rendererMiB();
  const deadline = Date.now() + 30000;
  while (localWorker() && Date.now() < deadline) await delay(200);
  assert.equal(localWorker(), undefined, 'the idle worker was still running');
  await delay(1200);
  const unloaded = await rendererMiB();
  await speak(2, 'Reading resumes with a new sentence.');
  assert.ok(localWorker() && localWorker() !== first, 'a fresh worker must synthesise the new sentence');
  console.log('PASS: the worker unloaded after 12 idle seconds and the next sentence played with a new worker.');
  if (loaded !== null) console.log(`Renderer private memory in MiB: baseline ${baseline}, loaded ${loaded}, after unloading ${unloaded}.`);
} finally {
  await browser.close();
}
