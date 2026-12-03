// The cost of a minute of speech from each cloud model, shown under the model in the picker.
// The figures come from models.json "cost". Each price gives perMinute, the figure shown. A provider
// that bills the text rather than the audio (ElevenLabs) also gives per1kCharacters, the rate it
// bills; perMinute is then its approximation of a minute's worth, and the text shows both.

/** Three significant figures, and whole cents when there's a part of a dollar: $0.0135, $0.08, $4.80. */
export const money = (usd) => '$' + String(Number(usd.toPrecision(3))).replace(/\.\d$/, (tenths) => tenths + '0');
// A date in models.json ("2027-01-01") is the start of that day, local time, as the shutdown dates in
// settings.js are. (A bare date given to new Date() would be midnight UTC: the day before, west of it.)
const startOfDay = (iso) => new Date(`${iso}T00:00:00`);
/** A models.json date as that day: "1 Jan 2027". */
export const shortDate = (iso) => startOfDay(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
// A price takes effect at the start of its date.
const startsOn = (price) => (price.from ? startOfDay(price.from) : -Infinity);
/** A rate is a positive number; anything else counts as no rate (undefined), and nothing is shown for it. */
export const rate = (value) => (Number.isFinite(value) && value > 0 ? value : undefined);

/**
 * The price in force on `today` as written in models.json ({ perMinute, per1kCharacters, from }),
 * and the next scheduled one if there is one. An entry without a list of prices has neither.
 */
export function priceEntryInForce(entry, today = new Date()) {
  const prices = (Array.isArray(entry?.prices) ? entry.prices : [])
    .filter((price) => price && typeof price === 'object')
    .sort((a, b) => startsOn(a) - startsOn(b));
  return { price: prices.filter((price) => startsOn(price) <= today).at(-1), next: prices.find((price) => startsOn(price) > today) };
}

/** The price a minute in force on `today`, and the next scheduled one if there is it. */
export function priceInForce(entry, today = new Date()) {
  const { price, next } = priceEntryInForce(entry, today);
  return { perMinute: price?.perMinute, next };
}

/**
 * "About $0.024 a minute ($1.44 an hour)", with any scheduled change and estimate marked. A price
 * billed per character is an estimate a minute, with a second line giving the rate and the reading
 * pace the estimate assumes:
 *   About $0.08 a minute ($4.80 an hour), an estimate
 *   $0.08 per 1,000 characters, at about 1,000 a minute
 * Without a per-minute figure only the rate is shown: a figure a minute is never made up.
 */
export function costText(entry, today = new Date()) {
  const { price, next } = priceEntryInForce(entry, today);
  const perMinute = rate(price?.perMinute);
  const per1k = rate(price?.per1kCharacters);
  if (!perMinute && !per1k) return '';
  if (!perMinute) return `${money(per1k)} per 1,000 characters` + later(next, 'characters');
  let text = `About ${money(perMinute)} a minute (${money(perMinute * 60)} an hour)`;
  if (entry.estimated || per1k) text += ', an estimate';
  text += later(next, 'minute');
  if (per1k) text += `\n${characterRateText(per1k, perMinute)}`;
  return text;
}

/**
 * What a provider billing the text charges, and the reading pace its estimate a minute assumes:
 * "$0.08 per 1,000 characters, at about 1,000 a minute". Without a figure a minute, just the rate.
 */
export function characterRateText(per1kCharacters, perMinute) {
  const text = `${money(per1kCharacters)} per 1,000 characters`;
  if (!rate(perMinute)) return text;
  const pace = Math.round((1000 * perMinute) / per1kCharacters).toLocaleString('en-GB');
  return `${text}, at about ${pace} a minute`;
}

// ", then $0.027 from 1 Jan 2027", in the unit the current price is shown in, or with its unit
// named when the later price only has the other one.
function later(next, unit) {
  const perMinute = rate(next?.perMinute);
  const per1k = rate(next?.per1kCharacters);
  let amount;
  if (unit === 'minute') amount = perMinute ? money(perMinute) : per1k && `${money(per1k)} per 1,000 characters`;
  else amount = per1k ? money(per1k) : perMinute && `${money(perMinute)} a minute`;
  return amount ? `, then ${amount} from ${shortDate(next.from)}` : '';
}
