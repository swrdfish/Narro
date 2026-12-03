// Exercise Chrome's real play() promise when the reader pauses during startup.
// Run with CHROME_FOR_TESTING set after npm run build. Only loopback receives requests.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startMockServer } from './mock-speech-server.mjs';

if (!process.env.CHROME_FOR_TESTING) throw new Error('Set CHROME_FOR_TESTING to a Chrome for Testing executable.');
const server = await startMockServer();
let browser;
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_FOR_TESTING, headless: true, pipe: true, enableExtensions: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const page = await browser.newPage();
  await page.goto('chrome://extensions/');
  await page.evaluate((id) => chrome.developerPrivate.addHostPermission(id, 'http://127.0.0.1/*'), id);

  // Load the built offscreen document as an extension tab so we can pause it at the
  // exact native play call. Both the message handler and the audio elements are real.
  await page.evaluateOnNewDocument(() => {
    const probe = window.probe = { events: [], settled: [], heardMs: 0, attempts: 0 };
    const listen = chrome.runtime.onMessage.addListener.bind(chrome.runtime.onMessage);
    chrome.runtime.onMessage.addListener = (handler) => {
      probe.command = (cmd, fields = {}) => handler({ target: 'offscreen', cmd, ...fields }, {}, () => {});
      return listen(handler);
    };
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (msg, ...args) => {
      if (msg.type === 'usage-record') {
        if (msg.record.kind === 'heard') probe.heardMs += msg.record.heardMs;
        return Promise.resolve({ ok: true });
      }
      if (msg.type !== 'tts-event') return send(msg, ...args);
      if (['started', 'ended', 'error'].includes(msg.event)) probe.events.push([msg.event, msg.code, msg.message]);
      return Promise.resolve();
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!this.loop) {
        probe.attempts++;
        probe.speech = this;
      }
      if (probe.damageClip && !this.loop) this.src = 'data:audio/wav;base64,AA==';
      const promise = play.call(this);
      if (probe.pauseAt === (this.loop ? 'loop' : 'speech')) {
        probe.pauseAt = null;
        promise.then(() => probe.settled.push('resolved'), (error) => probe.settled.push(error.name));
        probe.command('pause');
      }
      return promise;
    };
    addEventListener('unhandledrejection', (event) => probe.events.push(['unhandled', event.reason.name]));
  });
  await page.goto(`chrome-extension://${id}/offscreen.html`);
  const settings = { engine: 'localServer', rate: 1, localServer: { baseUrl: server.url, model: 'kokoro', voice: 'af_heart' } };
  for (const [i, stage] of ['speech', 'loop'].entries()) {
    const seq = i + 1;
    await page.evaluate(({ stage, seq, settings }) => {
      probe.events.length = 0;
      probe.settled.length = 0;
      probe.attempts = 0;
      probe.pauseAt = stage;
      probe.command('speak', { tabId: 1, seq, text: 'Playback test.', settings });
    }, { stage, seq, settings });
    async function checkPause(boundary, requireAbort = false) {
      await page.waitForFunction(() => probe.settled.length > 0);
      const result = await page.evaluate(() => ({
        events: probe.events, settled: probe.settled, attempts: probe.attempts,
      }));
      if (requireAbort) assert.deepEqual(result.settled, ['AbortError']);
      else assert.ok(['AbortError', 'resolved'].includes(result.settled[0]));
      assert.deepEqual(result.events, [], `Pause during ${boundary}: ${JSON.stringify(result)}`);
      return result.attempts;
    }
    const attempts = await checkPause(stage, stage === 'speech');
    if (stage === 'loop') assert.equal(attempts, 0, 'Pausing the silent loop must keep speech paused');

    // Interrupt the first Resume too, then let the next Resume finish normally.
    await page.evaluate((seq) => {
      probe.settled.length = 0;
      probe.pauseAt = 'speech';
      probe.command('resume', { seq });
    }, seq);
    await checkPause(`resume from ${stage}`);
    await page.evaluate((seq) => probe.command('resume', { seq }), seq);
    await page.waitForFunction(() => probe.events.some(([name]) => name === 'ended'));
    assert.deepEqual(await page.evaluate(() => probe.events.map(([name]) => name)), ['started', 'ended']);
  }
  await page.evaluate((settings) => {
    probe.events.length = 0;
    probe.heardMs = 0;
    probe.command('speak', { tabId: 1, seq: 3, text: 'Playback test.', settings: { ...settings, rate: 0.5 } });
  }, settings);
  await page.waitForFunction(() => {
    if (!probe.events.some(([name]) => name === 'started') || probe.speech.currentTime < 0.12) return false;
    probe.command('pause');
    return true;
  });
  const paused = await page.evaluate(() => ({ reported: probe.heardMs, played: probe.speech.currentTime * 1000 }));
  assert.ok(paused.reported >= 100 && Math.abs(paused.reported - paused.played) < 15,
    `Pausing should record the played part of the clip: ${JSON.stringify(paused)}`);
  await page.evaluate(() => probe.command('resume', { seq: 3 }));
  await page.waitForFunction(() => probe.events.some(([name]) => name === 'ended'));
  const total = await page.evaluate(() => probe.heardMs);
  assert.ok(Math.abs(total - 500) < 15, `Expected the 500 ms clip to be counted once, got ${total} ms`);
  await page.evaluate((settings) => {
    probe.events.length = 0;
    probe.damageClip = true;
    probe.command('speak', { tabId: 1, seq: 4, text: 'Playback test.', settings });
  }, settings);
  await page.waitForFunction(() => probe.events.some(([name]) => name === 'error'));
  assert.deepEqual(await page.evaluate(() => probe.events), [['error', 'playback', 'Audio playback failed.']]);
  assert.equal(server.requests.filter((entry) => entry.method === 'POST').length, 1, 'All resumes reuse the clip');
  console.log('PASS: pause during speech or silent-loop startup, interrupted resume, no duplicate speech request');
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
