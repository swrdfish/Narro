// When an in-browser voice (Kokoro, Supertonic, Piper, Kitten) unloads its model to free memory:
// settings.modelIdleMinutes, the minutes with nothing to read before the model is unloaded. 0 keeps it
// loaded. The next sentence loads it again. Pure, so the settings page and the voice worker share
// one set of choices and one check of a saved value.
//
// Not to be confused with the API key lock (key-modes.js): unloading frees memory only, and
// in-browser voices use no key.

export const DEFAULT_MODEL_IDLE_MINUTES = 5;

/** The longest wait a saved value may ask for (4 hours). Longer, or anything not a number, is the default. */
export const MODEL_IDLE_MAX_MINUTES = 240;

export const MODEL_IDLE_CHOICES = {
  1: 'After 1 minute without reading',
  5: 'After 5 minutes without reading',
  15: 'After 15 minutes without reading',
  30: 'After 30 minutes without reading',
  60: 'After 1 hour without reading',
  0: 'Never: keep it loaded',
};

/** A saved value as minutes to use: a number from 0 to MODEL_IDLE_MAX_MINUTES, else the default. */
export function modelIdleMinutes(value) {
  const valid = typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MODEL_IDLE_MAX_MINUTES;
  return valid ? value : DEFAULT_MODEL_IDLE_MINUTES;
}

/** A wait in words, for one that isn't among MODEL_IDLE_CHOICES too. */
export function modelIdleText(minutes) {
  if (Object.hasOwn(MODEL_IDLE_CHOICES, minutes)) return MODEL_IDLE_CHOICES[minutes];
  if (minutes % 60 === 0) return `After ${minutes / 60} hours without reading`;
  return `After ${minutes} minutes without reading`;
}

/** The choices to offer, in order with Never last, keeping a saved wait that isn't one of them. */
export function modelIdleOptions(minutes) {
  const choices = { ...MODEL_IDLE_CHOICES };
  if (!Object.hasOwn(choices, minutes)) choices[minutes] = modelIdleText(minutes);
  return Object.keys(choices).map(Number).sort((a, b) => (a || Infinity) - (b || Infinity))
    .map((value) => [value, choices[value]]);
}
