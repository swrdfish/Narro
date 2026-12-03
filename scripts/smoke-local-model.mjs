// Downloads real model files into a temporary Chrome profile and runs the shipped worker.
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-local-model.mjs [dist] [engine ...]
// Set NARRO_SMOKE_OPTIONS to JSON engine options when testing a specific model or voice.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const [dist = 'dist', ...selected] = process.argv.slice(2);
const engines = ['kokoro', 'supertonic', 'piper', 'kitten'];
for (const engine of selected) assert.ok(engines.includes(engine), 'Unknown engine: ' + engine);
const overrides = JSON.parse(process.env.NARRO_SMOKE_OPTIONS || '{}');
assert.ok(Object.keys(overrides).length === 0 || selected.length === 1, 'Choose one engine for custom options');
const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');

const browser = await puppeteer.launch({
  executablePath, headless: true, pipe: true, enableExtensions: true, protocolTimeout: 260000,
});
try {
  const id = await browser.installExtension(resolve(dist));
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  for (const engine of selected.length ? selected : engines) {
    const options = { ...DEFAULT_SETTINGS[engine], device: 'wasm', ...overrides };
    try {
      const duration = await page.evaluate(async (engine, options) => {
        const worker = new Worker(chrome.runtime.getURL('local-worker.js'), { type: 'module' });
        let timer;
        let status = '';
        try {
          return await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Timed out during ' + status)), 240000);
            worker.onerror = event => reject(new Error(event.message || 'Worker failed to start'));
            worker.onmessage = ({ data }) => {
              if (data.type === 'status') status = data.status || status;
              if (data.type !== 'result' || data.id !== 1) return;
              if (data.error) return reject(new Error(data.error));
              const { samples, sampleRate } = data;
              if (!(samples instanceof Float32Array) || !Number.isFinite(sampleRate) || sampleRate <= 0 ||
                  !samples.every(Number.isFinite) || !samples.some(n => Math.abs(n) > 0.0001)) {
                return reject(new Error('Expected finite, audible PCM samples'));
              }
              resolve(samples.length / sampleRate);
            };
            worker.postMessage({
              engine, options, id: 1, text: 'A short sample.', wasmPaths: chrome.runtime.getURL('ort/'),
            });
          });
        } finally {
          clearTimeout(timer);
          worker.terminate();
        }
      }, engine, options);
      assert.ok(duration > 0.1);
      console.log(`PASS ${engine}: ${duration.toFixed(2)} seconds of audio`);
    } catch (error) {
      console.error(`FAIL ${engine}: ${error.message.split('\n')[0]}`);
      process.exitCode = 1;
    }
  }
} finally {
  await browser.close();
}
