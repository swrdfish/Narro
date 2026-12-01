import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceInForce, costText } from '../src/cost.js';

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
