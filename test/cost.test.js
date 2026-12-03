import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceInForce, priceEntryInForce, costText } from '../src/cost.js';

const day = (iso) => new Date(iso);

test('a model with one price shows it per minute and per hour', () => {
  const entry = { prices: [{ perMinute: 0.024 }] };
  assert.equal(costText(entry, day('2026-12-01')), 'About $0.024 a minute ($1.44 an hour)');
  assert.deepEqual(priceInForce(entry, day('2026-12-01')), { perMinute: 0.024, next: undefined });
});

test('a scheduled change is shown with its date, and takes effect on that day', () => {
  const entry = { prices: [{ perMinute: 0.0135 }, { from: '2027-01-01', perMinute: 0.027 }] };
  const before = 'About $0.0135 a minute ($0.81 an hour), then $0.027 from 1 Jan 2027';
  assert.equal(costText(entry, day('2026-12-31T23:59:59')), before, 'the old price until the last second of the year');
  assert.equal(costText(entry, day('2027-01-01T00:00:00')), 'About $0.027 a minute ($1.62 an hour)', 'the new price from local midnight');
  assert.equal(costText(entry, day('2027-06-01')), 'About $0.027 a minute ($1.62 an hour)');
  // The order in the file doesn't matter.
  assert.equal(costText({ prices: [{ from: '2027-01-01', perMinute: 0.027 }, { perMinute: 0.0135 }] }, day('2026-12-01')), before);
});

test('an estimate says so', () => {
  assert.equal(costText({ prices: [{ perMinute: 0.0144 }], estimated: true }, day('2026-12-01')), 'About $0.0144 a minute ($0.864 an hour), an estimate');
});

test('a model without a cost, or with no price in force yet, shows nothing', () => {
  assert.equal(costText(undefined, day('2026-12-01')), '');
  assert.equal(costText({ prices: [{ from: '2027-01-01', perMinute: 0.027 }] }, day('2026-12-01')), '');
});

// ElevenLabs bills per character. models.json gives its rate and its own per-minute approximation.
test('a price billed per character shows the estimate a minute, then the rate and the reading pace it assumes', () => {
  const v4 = { prices: [{ perMinute: 0.08, per1kCharacters: 0.08 }], estimated: true };
  const v4Turbo = { prices: [{ perMinute: 0.04, per1kCharacters: 0.04 }], estimated: true };
  assert.equal(costText(v4, day('2026-12-03')), 'About $0.08 a minute ($4.80 an hour), an estimate\n$0.08 per 1,000 characters, at about 1,000 a minute');
  assert.equal(costText(v4Turbo, day('2026-12-03')), 'About $0.04 a minute ($2.40 an hour), an estimate\n$0.04 per 1,000 characters, at about 1,000 a minute');
  // An estimate whether or not the entry says so, and said once.
  assert.equal(costText({ prices: v4.prices }, day('2026-12-03')), costText(v4, day('2026-12-03')));
  // The pace is the one the two figures imply, so the text always adds up.
  assert.equal(costText({ prices: [{ perMinute: 0.072, per1kCharacters: 0.08 }] }, day('2026-12-03')), 'About $0.072 a minute ($4.32 an hour), an estimate\n$0.08 per 1,000 characters, at about 900 a minute');
  // The rate stays available for working out what was spent.
  assert.deepEqual(priceEntryInForce(v4, day('2026-12-03')), { price: { perMinute: 0.08, per1kCharacters: 0.08 }, next: undefined });
  assert.deepEqual(priceInForce(v4, day('2026-12-03')), { perMinute: 0.08, next: undefined });
});

test('a rate per character without a figure a minute shows the rate alone', () => {
  assert.equal(costText({ prices: [{ per1kCharacters: 0.08 }] }, day('2026-12-03')), '$0.08 per 1,000 characters');
  assert.equal(costText({ prices: [{ per1kCharacters: 0.08 }, { from: '2027-01-01', per1kCharacters: 0.1 }] }, day('2026-12-03')), '$0.08 per 1,000 characters, then $0.10 from 1 Jan 2027');
});

test('a scheduled change to a price billed per character is shown a minute, like the current one', () => {
  const entry = { prices: [{ perMinute: 0.08, per1kCharacters: 0.08 }, { from: '2027-01-01', perMinute: 0.1, per1kCharacters: 0.1 }], estimated: true };
  assert.equal(costText(entry, day('2026-12-03')), 'About $0.08 a minute ($4.80 an hour), an estimate, then $0.10 from 1 Jan 2027\n$0.08 per 1,000 characters, at about 1,000 a minute');
  assert.equal(costText(entry, day('2027-01-01T00:00:00')), 'About $0.10 a minute ($6 an hour), an estimate\n$0.10 per 1,000 characters, at about 1,000 a minute');
  // A later price in the other unit names it.
  assert.equal(costText({ prices: [{ perMinute: 0.08 }, { from: '2027-01-01', per1kCharacters: 0.1 }] }, day('2026-12-03')), 'About $0.08 a minute ($4.80 an hour), then $0.10 per 1,000 characters from 1 Jan 2027');
  assert.equal(costText({ prices: [{ per1kCharacters: 0.08 }, { from: '2027-01-01', perMinute: 0.1 }] }, day('2026-12-03')), '$0.08 per 1,000 characters, then $0.10 a minute from 1 Jan 2027');
});

test('an entry with no usable rate shows nothing, and never throws', () => {
  for (const entry of [{}, { prices: null }, { prices: 'oops' }, { prices: [] }, { prices: [null, 3] }, { prices: [{}] },
    { prices: [{ perMinute: 0 }] }, { prices: [{ perMinute: -0.08 }] }, { prices: [{ perMinute: '0.08' }] }, { prices: [{ per1kCharacters: Number.NaN }] }]) {
    assert.equal(costText(entry, day('2026-12-03')), '', JSON.stringify(entry));
  }
  // The price in force has no rate: an earlier one isn't used in its place.
  assert.equal(costText({ prices: [{ per1kCharacters: 0.08 }, { from: '2026-12-01' }] }, day('2026-12-03')), '');
  // A later price without a rate isn't announced.
  assert.equal(costText({ prices: [{ perMinute: 0.024 }, { from: '2027-01-01' }] }, day('2026-12-03')), 'About $0.024 a minute ($1.44 an hour)');
});
