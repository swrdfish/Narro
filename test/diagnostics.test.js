import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ERROR_CATEGORIES, ERROR_CODES, browserFacts, classifyError, diagnosticFacts, diagnosticsText, errorCode, freeVoiceFor, httpStatus, recoveryFor,
} from '../src/diagnostics.js';

test("a problem's category comes from Narro's code first, then the HTTP status, then a time-out", () => {
  assert.equal(classifyError({ code: 'quota', status: 429 }), 'out-of-credit', 'the code beats the status');
  assert.equal(classifyError({ code: 'locked' }), 'keys-locked');
  assert.equal(classifyError({ code: 'local-voice' }), 'voice-unavailable');
  assert.equal(classifyError({ status: 401 }), 'key-rejected');
  assert.equal(classifyError({ status: 403 }), 'key-rejected');
  assert.equal(classifyError({ status: 402 }), 'out-of-credit');
  assert.equal(classifyError({ status: 429 }), 'rate-limited');
  assert.equal(classifyError({ status: 504 }), 'timed-out');
  assert.equal(classifyError({ status: 503 }), 'service-error');
  assert.equal(classifyError({ status: 422 }), 'bad-request');
  assert.equal(classifyError({ timedOut: true }), 'timed-out');
  assert.equal(classifyError({}), 'unknown');
  assert.equal(classifyError(), 'unknown');
});

test('codes and statuses from elsewhere are ignored', () => {
  assert.equal(classifyError({ code: 'insufficient_quota' }), 'unknown', "a server's own code");
  assert.equal(classifyError({ code: '__proto__' }), 'unknown');
  assert.equal(classifyError({ code: 'toString' }), 'unknown');
  assert.equal(classifyError({ status: '401' }), 'unknown', 'not a number');
  assert.equal(classifyError({ status: 99 }), 'unknown');
  assert.equal(classifyError({ timedOut: 'yes' }), 'unknown');
  assert.equal(errorCode({ code: 'quota' }), 'quota');
  assert.equal(errorCode({ code: 'ECONNRESET' }), undefined);
  assert.equal(errorCode(null), undefined);
  assert.equal(httpStatus(404), 404);
  assert.equal(httpStatus(404.5), undefined);
  assert.equal(httpStatus('404'), undefined);
  for (const code of ERROR_CODES) assert.ok(ERROR_CATEGORIES.includes(classifyError({ code })), code);
});

test('a cloud voice that cannot be reached while the browser is offline is "offline"', () => {
  assert.equal(classifyError({ code: 'network', engine: 'openai', online: false }), 'offline');
  assert.equal(classifyError({ status: 503, engine: 'gemini', online: false }), 'offline');
  assert.equal(classifyError({ code: 'network', engine: 'openai', online: true }), 'unreachable');
  assert.equal(classifyError({ code: 'network', engine: 'localServer', online: false }), 'unreachable', 'a server may be on this network');
  assert.equal(classifyError({ code: 'quota', engine: 'openai', online: false }), 'out-of-credit');
});

test('the free voice offered: Kokoro for cloud voices and servers, the system voice for in-browser ones', () => {
  for (const engine of ['openai', 'elevenlabs', 'gemini', 'openrouter', 'localServer']) assert.equal(freeVoiceFor(engine), 'kokoro', engine);
  for (const engine of ['kokoro', 'supertonic', 'piper', 'kitten']) assert.equal(freeVoiceFor(engine), 'system', engine);
  assert.equal(freeVoiceFor('system'), null);
  assert.equal(freeVoiceFor('nonsense'), null);
});

test('the spending limit: its own codes and cards, a free voice and Usage & spend offered, never "something went wrong"', () => {
  assert.equal(classifyError({ code: 'budget-reached', engine: 'openai' }), 'budget-reached');
  assert.equal(classifyError({ code: 'budget-unavailable', engine: 'openai' }), 'budget-unavailable');
  const reached = recoveryFor('budget-reached', { engine: 'openai', name: 'OpenAI' });
  assert.equal(reached.title, "This month's spending limit is reached");
  assert.deepEqual(reached.actions.map((a) => a.action), ['free-voice', 'usage-settings']);
  // A server of unknown cost is held back like a paid voice: the card says so, and how to mark it free.
  const server = recoveryFor('budget-reached', { engine: 'localServer', name: 'your server', serverCost: 'unknown' });
  assert.match(server.body, /^So your server makes no new speech until next month: Narro can't tell what it costs, so the limit holds it back like a paid voice\. If it runs free, mark it Free under Voices in Settings\./);
  assert.deepEqual(server.actions.map((a) => [a.action, a.label]), [['settings', 'Set its cost in settings'], ['free-voice', 'Switch to Kokoro (free)'], ['usage-settings', 'Open Usage & spend']]);
  assert.deepEqual(recoveryFor('budget-reached', { engine: 'localServer', name: 'your server' }).actions.map((a) => a.action), ['settings', 'free-voice', 'usage-settings'], 'not said: unknown');
  const paidServer = recoveryFor('budget-reached', { engine: 'localServer', name: 'your server', serverCost: 'paid' });
  assert.match(paidServer.body, /^So your server makes no new speech until next month, as set in Usage & spend\./, 'marked paid: no claim that its cost is unknown');
  const unchecked = recoveryFor('budget-unavailable', { engine: 'gemini', name: 'Gemini' });
  assert.equal(unchecked.title, "Narro couldn't check your spending limit");
  assert.match(unchecked.body, /nothing was sent to Gemini/);
  assert.deepEqual(unchecked.actions.map((a) => a.action), ['retry', 'free-voice', 'usage-settings']);
});

test('every category has advice, and actions only from retry, settings, usage-settings and free-voice', () => {
  for (const category of ERROR_CATEGORIES) {
    const advice = recoveryFor(category, { engine: 'openai', name: 'OpenAI' });
    assert.ok(['error', 'lock', 'info'].includes(advice.tone), category);
    assert.ok(advice.title, category);
    for (const { action, label } of advice.actions) {
      assert.ok(['retry', 'settings', 'usage-settings', 'free-voice'].includes(action), `${category}: ${action}`);
      assert.ok(label);
    }
  }
  assert.deepEqual(recoveryFor('nonsense'), recoveryFor('unknown'));
});

test('advice names the voice, capitalised where a sentence starts', () => {
  assert.equal(recoveryFor('key-missing', { engine: 'localServer', name: 'your server' }).title, 'Your server needs an API key');
  assert.equal(recoveryFor('unreachable', { engine: 'localServer', name: 'your server' }).title, "Narro couldn't reach your server");
  assert.equal(recoveryFor('rate-limited', { engine: 'elevenlabs', name: 'ElevenLabs' }).title, 'ElevenLabs is busy');
  assert.equal(recoveryFor('timed-out').title, "The voice didn't answer in time");
});

test('the free voice is offered only when another voice would help', () => {
  const actions = (category, engine) => recoveryFor(category, { engine }).actions.map((a) => a.action);
  assert.ok(actions('out-of-credit', 'openai').includes('free-voice'));
  assert.equal(recoveryFor('out-of-credit', { engine: 'openai' }).actions[0].label, 'Switch to Kokoro (free)');
  assert.equal(recoveryFor('voice-unavailable', { engine: 'kokoro' }).actions.find((a) => a.action === 'free-voice').label, 'Switch to the system voice (free)');
  assert.ok(!actions('voice-unavailable', 'system').includes('free-voice'), 'nothing freer than the system voice');
  assert.ok(!actions('no-text', 'openai').includes('free-voice'), "the page isn't the voice's fault");
  assert.ok(!actions('playback', 'openai').includes('free-voice'));
  assert.deepEqual(actions('disconnected', 'openai'), []);
  assert.equal(recoveryFor('keys-locked', { engine: 'openai' }).actions[0].label, 'Unlock in settings');
});

const KNOWN = {
  knownModels: { openai: ['gpt-4o-mini-tts'], elevenlabs: ['eleven_flash_v2_5'] },
  knownVoices: { openai: ['alloy'], kokoro: ['af_heart'] },
};

test('a report keeps only allowlisted facts', () => {
  const facts = diagnosticFacts({
    version: '1.5.0', browserMajor: 155, platform: 'Windows', engine: 'openai', model: 'gpt-4o-mini-tts', voice: 'alloy',
    category: 'out-of-credit', status: 429, source: 'page', online: true, date: new Date('2026-12-03T10:00:00Z'),
  }, KNOWN);
  assert.deepEqual(facts, {
    version: '1.5.0', browserMajor: 155, platform: 'Windows', engine: 'openai', engineKind: 'cloud', model: 'gpt-4o-mini-tts',
    voice: 'alloy', category: 'out-of-credit', status: 429, source: 'page', online: true, date: '2026-12-03',
  });
  assert.equal(diagnosticsText(facts), [
    'Narro 1.5.0 on Chrome 155 (Windows)',
    'Voice engine: openai (cloud), model gpt-4o-mini-tts, voice alloy',
    'Problem: out-of-credit (HTTP 429)',
    'Reading: a web page; browser online',
    'Date: 2026-12-03',
  ].join('\n'));
});

test('nothing free-form gets into a report: canaries in every field are dropped', () => {
  const canaries = {
    version: '1.5.0 sk-proj-CANARY', browserMajor: '155', platform: 'C:\\Users\\canary', engine: 'https://canary.example',
    model: 'canary-model', voice: 'canary-clone', category: 'insufficient_quota', status: 'HTTP 429 canary', source: 'https://example.com/canary',
    online: 'canary', date: 'canary', message: 'canary message', detail: 'canary detail', url: 'https://example.com/canary', apiKey: 'sk-canary',
  };
  const facts = diagnosticFacts(canaries, KNOWN);
  assert.deepEqual(facts, {});
  assert.equal(diagnosticsText(facts), 'Narro');
});

test("model and voice are named only when on Narro's list for that engine", () => {
  const facts = (input) => diagnosticFacts(input, KNOWN);
  assert.equal(facts({ engine: 'openai', model: 'ft:gpt-4o:canary-org' }).model, undefined, 'a fine-tune typed in');
  assert.equal(facts({ engine: 'elevenlabs', voice: 'canaryCloneVoiceId123' }).voice, undefined, 'a voice clone');
  assert.equal(facts({ engine: 'localServer', model: 'gpt-4o-mini-tts', voice: 'alloy' }).voice, undefined, "a server's voice, even one sharing a name");
  assert.equal(facts({ engine: 'localServer', model: 'gpt-4o-mini-tts' }).model, undefined);
  assert.equal(facts({ engine: 'system', voice: 'Microsoft Canary Online (Natural)' }).voice, undefined);
  assert.equal(facts({ engine: 'kokoro', voice: 'af_heart' }).voice, 'af_heart');
  assert.equal(facts({ engine: 'openai', voice: 'alloy' }, {}).voice, 'alloy');
  assert.equal(diagnosticFacts({ engine: 'openai', voice: 'alloy' }).voice, undefined, 'no lists, no names');
  assert.equal(facts({ engine: '__proto__' }).engine, undefined);
});

test('browser facts come from the user agent data, else the user agent string', () => {
  assert.deepEqual(browserFacts({ userAgentData: { brands: [{ brand: 'Not A Brand', version: '99' }, { brand: 'Google Chrome', version: '155' }], platform: 'macOS' } }), { browserMajor: 155, platform: 'macOS' });
  assert.deepEqual(browserFacts({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36' }), { browserMajor: 154, platform: 'Linux' });
  assert.deepEqual(browserFacts({}), { browserMajor: undefined, platform: undefined });
});
