// Run against a built checkout using Chrome for Testing. Puppeteer creates a temporary browser
// profile. Only the synthetic sentence and the loopback mock are used.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const server = await startMockServer({ key: 'local-test-credential' });
let browser;
try {
  browser = await puppeteer.launch({
    executablePath, headless: true, pipe: true, enableExtensions: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  // Exercise the production offscreen engine, decoding and playback rather than a fetch stub.
  await page.evaluate(async () => {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK'], justification: 'Test local speech playback',
    });
  });
  const events = await page.evaluate(async (baseUrl) => {
    const tabId = (await chrome.tabs.getCurrent()).id;
    const seq = 123;
    return new Promise((resolve, reject) => {
      const seen = [];
      const timer = setTimeout(() => finish(new Error('Playback timed out: ' + seen.join(', '))), 15000);
      function finish(error) {
        clearTimeout(timer);
        chrome.runtime.onMessage.removeListener(handle);
        if (error) reject(error);
        else resolve(seen);
      }
      function handle(message) {
        if (message.type !== 'tts-event' || message.tabId !== tabId || message.seq !== seq) return;
        seen.push(message.event);
        if (message.event === 'error') finish(new Error(message.message));
        if (message.event === 'ended') finish();
      }
      chrome.runtime.onMessage.addListener(handle);
      chrome.runtime.sendMessage({
        target: 'offscreen', cmd: 'speak', seq, tabId, text: 'A short sample.', settings: {
          engine: 'localServer', rate: 1, localServer: {
            baseUrl, apiKey: 'local-test-credential', model: 'kokoro', voice: 'af_heart',
          },
        },
      }).catch(finish);
    });
  }, server.url);
  assert.ok(events.includes('started'));
  assert.equal(server.requests.filter(r => r.method === 'POST' && r.path === '/v1/audio/speech').length, 1);
  console.log('PASS: unpacked extension synthesised, decoded and finished the sample in Chrome.');
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
