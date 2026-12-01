// The cost of a minute of speech from each cloud model, shown under the model in the picker.
// The figures come from models.json "cost".

const money = (usd) => '$' + String(Number(usd.toPrecision(3)));
const shortDate = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
// A price takes effect at the start of its date, local time.
const startsOn = (price) => (price.from ? new Date(`${price.from}T00:00:00`) : -Infinity);

/** The price in force on `today`, and the next scheduled one if there is it. */
export function priceInForce(entry, today = new Date()) {
  const inForce = [...entry.prices].sort((a, b) => startsOn(a) - startsOn(b)).filter((price) => startsOn(price) <= today).at(-1);
  return { perMinute: inForce?.perMinute, next: entry.prices.find((price) => startsOn(price) > today) };
}

/** "About $0.024 a minute ($1.44 an hour)", with any scheduled change and estimate marked. */
export function costText(entry, today = new Date()) {
  if (!entry) return '';
  const { perMinute, next } = priceInForce(entry, today);
  if (!perMinute) return '';
  let text = `About ${money(perMinute)} a minute (${money(perMinute * 60)} an hour)`;
  if (entry.estimated) text += ', an estimate';
  if (next) text += `, then ${money(next.perMinute)} from ${shortDate(next.from)}`;
  return text;
}
