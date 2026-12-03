// The cost line under each cloud model in the picker, on the settings page as built, with the
// model lists from models.json as shipped and as older or hand-edited copies may have them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, until, wait, MODELS } from './page-fixture.js';

const V4 = 'About $0.08 a minute ($4.80 an hour), an estimate\n$0.08 per 1,000 characters, at about 1,000 a minute';
const V4_TURBO = 'About $0.04 a minute ($2.40 an hour), an estimate\n$0.04 per 1,000 characters, at about 1,000 a minute';

// A model's row is its name, then a quieter line: what models.json says of it, then its cost
// ("most expressive · About $0.08 a minute…"). The cost alone, or undefined when there's none.
function costIn(detail, label) {
  const about = String(label ?? '').split(' · ').slice(1).join(' · ');
  if (!detail || detail === about) return undefined;
  return about && detail.startsWith(`${about} · `) ? detail.slice(about.length + 3) : detail;
}

// The settings page with ElevenLabs chosen and no key, reading `models` as its models.json.
async function picker(models, elevenlabs = { model: 'eleven_v4' }) {
  const page = await openPage('options.html', { models, settings: { engine: 'elevenlabs', elevenlabs } });
  const { $ } = page;
  // Settled once the model lists are filled and the piper list, filled after the costs, is too.
  await until(() => $('#elevenlabs-models').options.length > 1 && $('#piper-voices').options.length > 1, 'the lists');
  await wait(20);
  const label = (engine, id) => models[engine]?.[id];
  const details = (engine) => Object.fromEntries([...$(`#${engine}-models`).options].map((option) => [option.value, costIn(option.dataset.detail, label(engine, option.value))]));
  // What the styled dropdown shows under each model: its second, quieter line.
  const shown = (engine) => Object.fromEntries([...$(`#${engine}-models`).closest('.custom-select').querySelectorAll('.cs-option')]
    .map((el, i) => {
      const id = $(`#${engine}-models`).options[i].value;
      return [id, costIn(el.querySelector('.cs-detail')?.textContent, label(engine, id))];
    }));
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
  // The engine card says what the model chosen costs, with the rate ElevenLabs bills.
  const card = $('.card[data-engine="elevenlabs"] .f-price');
  assert.match(card.textContent, /^About \$0\.08 a minute\$0\.08 per 1,000 characters, at about 1,000 a minute\./);
});

test('older or hand-edited cost entries show what they give, and never a made-up rate', async () => {
  const listed = { ...MODELS.elevenlabs, eleven_turbo_v2_5: 'Turbo v2.5 · fast, higher quality' };
  // As 1.5.0 had it: no ElevenLabs costs at all.
  const { cost: { elevenlabs: _, ...without } } = MODELS;
  let page = await picker({ ...MODELS, elevenlabs: listed, cost: without });
  assert.deepEqual(Object.values(page.details('elevenlabs')).filter(Boolean), [], 'no cost line without a rate');
  assert.equal(page.details('openai')['gpt-realtime-2.1-mini'], 'About $0.024 a minute ($1.44 an hour)');
  assert.equal(page.$('.card[data-engine="elevenlabs"] .f-price').firstChild.textContent, 'Paid', 'the card makes up no price either');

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
