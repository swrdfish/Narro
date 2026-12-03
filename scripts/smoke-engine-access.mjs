// Real settings click and native host-permission API in a disposable Chrome for Testing profile.
// CHROME_FOR_TESTING=<path> node scripts/smoke-engine-access.mjs [dist]
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const executablePath = process.env.CHROME_FOR_TESTING;
if (!executablePath) throw new Error('Set CHROME_FOR_TESTING to the Chrome for Testing executable.');
const origin = 'http://localhost/*';
const browser = await puppeteer.launch({
  executablePath, headless: true, pipe: true, enableExtensions: true,
  args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
});
try {
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    const nativeRequest = chrome.permissions.request.bind(chrome.permissions);
    window.permissionCalls = [];
    chrome.permissions.request = (request) => {
      window.permissionCalls.push({ active: navigator.userActivation.isActive, origins: request.origins });
      return nativeRequest(request);
    };
  });
  await page.goto(`chrome-extension://${id}/options.html`);

  // Chrome can re-grant a previously approved optional host without showing its OS prompt.
  // Set up only this loopback host, only for the freshly installed test extension.
  const manager = await browser.newPage();
  await manager.goto('chrome://extensions/');
  await manager.evaluate(({ id, origin }) => chrome.developerPrivate.addHostPermission(id, origin), { id, origin });
  await manager.close();
  await page.evaluate((host) => chrome.permissions.remove({ origins: [host] }), origin);
  assert.equal(await page.evaluate((host) => chrome.permissions.contains({ origins: [host] }), origin), false);

  await page.bringToFront();
  const card = '#engine-cards [data-engine="localServer"]';
  if (await page.$('#engine-cards')) {
    await page.waitForSelector(card, { visible: true });
    await page.click(card);
  } else {
    // The same coordinator is used by the earlier select-based settings page.
    const button = '.custom-select:has(#engine) .cs-button';
    await page.waitForSelector(button, { visible: true });
    await page.click(button);
    const choice = await page.evaluateHandle(() => {
      const select = document.querySelector('#engine');
      const index = [...select.options].findIndex((option) => option.value === 'localServer');
      return select.closest('.custom-select').querySelectorAll('[role="option"]')[index];
    });
    await choice.asElement().click();
  }
  await page.waitForFunction(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    const { pendingEngine } = await chrome.storage.session.get('pendingEngine');
    return settings?.engine === 'localServer' && pendingEngine?.done === 'applied';
  }, { timeout: 10_000 });
  assert.deepEqual(await page.evaluate(() => window.permissionCalls), [{ active: true, origins: [origin] }]);
  assert.equal(await page.evaluate((host) => chrome.permissions.contains({ origins: [host] }), origin), true);
  console.log('PASS: the settings click kept user activation, requested only localhost and selected the saved server.');
} finally {
  await browser.close();
}
