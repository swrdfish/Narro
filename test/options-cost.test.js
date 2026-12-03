// The cost line under each cloud model in the picker, on the settings page as built, with the
// model lists from models.json as shipped and as older or hand-edited copies may have them.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';

const script = (await build({
  entryPoints: ['src/options.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116',
})).outputFiles[0].text;
const OPTIONS_HTML = readFileSync(new URL('../src/options.html', import.meta.url), 'utf8');
const MODELS = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Closed at the end, which stops their timers (the page checks the date at midnight) so the run ends.
const pages = [];
after(() => { for (const window of pages) window.close(); });

const V4 = 'About $0.08 a minute ($4.80 an hour), an estimate\n$0.08 per 1,000 characters, at about 1,000 a minute';
const V4_TURBO = 'About $0.04 a minute ($2.40 an hour), an estimate\n$0.04 per 1,000 characters, at about 1,000 a minute';

// The settings page with ElevenLabs chosen and no key, reading `models` as its models.json.
async function picker(models, elevenlabs = { model: 'eleven_v4' }) {
  const dom = new JSDOM(OPTIONS_HTML, { url: 'chrome-extension://narro-test/options.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  pages.push(window);
  const stored = { settings: { engine: 'elevenlabs', elevenlabs } };
  const area = (data) => ({
    get: async (keys) => {
      if (keys == null) return structuredClone(data);
      const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
      return Object.fromEntries(names.filter((name) => name in data).map((name) => [name, structuredClone(data[name])]));
    },
    set: async () => {}, remove: async () => {},
  });
  window.structuredClone = structuredClone;
  window.fetch = async (url) => {
    if (url === 'models.json') return { ok: true, json: async () => structuredClone(models) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  window.chrome = {
    storage: { local: area(stored), session: area({}), onChanged: { addListener() {} } },
    runtime: { getURL: (path) => path, getPlatformInfo: async () => ({ os: 'win' }), openOptionsPage() {}, sendMessage: async () => ({}) },
    commands: { getAll: async () => [] },
    permissions: { contains: async () => true, request: async () => true },
    tabs: { query: async () => [{ id: 1, url: 'https://example.com/story' }], create() {}, update: async () => null },
    scripting: { executeScript: async () => [{ result: false }] },
    tts: { getVoices: async () => [] },
    windows: { update: async () => {} },
  };
  window.eval(script);
  const $ = (selector) => window.document.querySelector(selector);
  // Settled once the model lists are filled and the piper list, filled after the costs, is too.
  for (let i = 0; i < 100 && !($('#elevenlabs-models').options.length > 1 && $('#piper-voices').options.length > 1); i++) await wait(20);
  await wait(20);
  const details = (engine) => Object.fromEntries([...$(`#${engine}-models`).options].map((option) => [option.value, option.dataset.detail]));
  // What the styled dropdown shows under each model: its second, quieter line.
  const shown = (engine) => Object.fromEntries([...$(`#${engine}-models`).closest('.custom-select').querySelectorAll('.cs-option')]
    .map((el, i) => [$(`#${engine}-models`).options[i].value, el.querySelector('.cs-detail')?.textContent]));
  return { $, details, shown };
}

test('the ElevenLabs picker shows each model\'s cost a minute, the rate it bills and the pace that assumes', async () => {
  const { $, details, shown } = await picker(MODELS);
  assert.equal($('#elevenlabs-models').value, 'eleven_v4');
  assert.equal(details('elevenlabs').eleven_v4, V4);
  assert.equal(details('elevenlabs').eleven_v4_turbo, V4_TURBO);
  for (const id of Object.keys(MODELS.elevenlabs)) assert.match(details('elevenlabs')[id], /^About \$0\.0[48] a minute \(\$(2\.40|4\.80) an hour\), an estimate\n\$0\.0[48] per 1,000 characters, at about 1,000 a minute$/, id);
  assert.equal(shown('elevenlabs').eleven_v4, V4, 'drawn in the dropdown');
  assert.equal(shown('elevenlabs').eleven_v4_turbo, V4_TURBO);
  assert.equal(details('openai')['gpt-realtime-2.1-mini'], 'About $0.024 a minute ($1.44 an hour)', 'the other engines as before');
});

test('older or hand-edited cost entries show what they give, and never a made-up rate', async () => {
  const listed = { ...MODELS.elevenlabs, eleven_turbo_v2_5: 'Turbo v2.5 · fast, higher quality' };
  // As 1.5.0 had it: no ElevenLabs costs at all.
  const { cost: { elevenlabs: _, ...without } } = MODELS;
  let page = await picker({ ...MODELS, elevenlabs: listed, cost: without });
  assert.deepEqual(Object.values(page.details('elevenlabs')).filter(Boolean), [], 'no cost line without a rate');
  assert.equal(page.details('openai')['gpt-realtime-2.1-mini'], 'About $0.024 a minute ($1.44 an hour)');

  // Per-minute approximations only, and a rate only: each shows what it has.
  page = await picker({ ...MODELS, cost: { ...MODELS.cost, elevenlabs: {
    eleven_v4: { prices: [{ perMinute: 0.08 }], estimated: true },
    eleven_v4_turbo: { prices: [{ per1kCharacters: 0.04 }] },
  } } });
  assert.equal(page.details('elevenlabs').eleven_v4, 'About $0.08 a minute ($4.80 an hour), an estimate');
  assert.equal(page.details('elevenlabs').eleven_v4_turbo, '$0.04 per 1,000 characters');
  assert.equal(page.details('elevenlabs').eleven_v3, undefined);

  // A broken entry leaves its model without a cost line and the rest of the page working.
  page = await picker({ ...MODELS, cost: { ...MODELS.cost,
    openai: { ...MODELS.cost.openai, 'gpt-realtime-2.1-mini': { estimated: true } },
    elevenlabs: { ...MODELS.cost.elevenlabs, eleven_v3: { prices: [{ perMinute: 0 }] } },
  } });
  assert.equal(page.details('openai')['gpt-realtime-2.1-mini'], undefined);
  assert.equal(page.details('elevenlabs').eleven_v3, undefined);
  assert.equal(page.details('elevenlabs').eleven_v4, V4);
  assert.ok(page.$('#piper-voices').options.length > 1, 'the page carried on after the costs');
});

test('a saved model missing from the list stays chosen, with no cost line', async () => {
  const { $, details } = await picker(MODELS, { model: 'eleven_custom' });
  assert.equal($('#elevenlabs-models').value, 'eleven_custom');
  assert.equal(details('elevenlabs').eleven_custom, undefined);
  assert.equal(details('elevenlabs').eleven_v4, V4);
});
