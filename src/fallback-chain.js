// Editing the backup voices (settings.fallbacks, see fallback.js) from a page: the main voice, then
// up to three fallbacks, tried in that order. The list is kept without gaps: removing the 1st makes
// the 2nd the 1st, and a voice chosen for an empty slot goes after the others. A voice equal to the
// main voice or to another fallback is turned down with a reason, rather than dropped silently later.
// Pure, so it can be tested on its own; voice-picker-host.js draws it.

import { MAX_FALLBACKS, normaliseFallbacks } from './fallback.js';
import { normaliseTarget, targetSettings, voiceIdentity } from './voice-targets.js';
import { VOICE_FIELD, engineName, targetKey } from './voice-catalog.js';
import { profileLabel } from './local-profiles.js';

export const ORDINALS = ['1st fallback', '2nd fallback', '3rd fallback'];

// What the backend compares voices by (fallback.js): the voice as it would read, or, for a saved
// server that's gone, the target itself.
const identity = (settings, target) => {
  const voice = targetSettings(settings, target);
  return voice ? voiceIdentity(voice) : `target:${targetKey(target)}`;
};

/**
 * `target` as fallback number `index` (0-2; at or past the end: added after the others). Resolves
 * { list } with the new settings.fallbacks, or { error } saying why not.
 */
export function placeFallback(settings, index, target) {
  const list = normaliseFallbacks(settings?.fallbacks);
  const clean = normaliseTarget(target);
  if (!clean) return { error: "That voice can't be used as a fallback." };
  const id = identity(settings, clean);
  if (id === voiceIdentity(settings)) return { error: "That's the main voice. A fallback must be another voice." };
  const other = list.findIndex((t, i) => i !== index && identity(settings, t) === id);
  if (other >= 0) return { error: `That voice is already the ${ORDINALS[other]}.` };
  const next = [...list];
  if (index < next.length) next[index] = clean;
  else if (next.length < MAX_FALLBACKS) next.push(clean);
  else return { error: `Up to ${MAX_FALLBACKS} fallbacks.` };
  return { list: next };
}

/** The list with fallback `index` moved one place up (delta -1) or down (+1). */
export function moveFallback(list, index, delta) {
  const next = normaliseFallbacks(list);
  const to = index + delta;
  if (index < 0 || index >= next.length || to < 0 || to >= next.length) return next;
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** The list without fallback `index`. */
export const removeFallback = (list, index) => normaliseFallbacks(list).filter((_, i) => i !== index);

/** A voice's name for a target with no catalog entry (not offered now): engine and voice, or server. */
export function describeTarget(settings, target) {
  const clean = normaliseTarget(target);
  if (!clean) return 'Unknown voice';
  const voice = clean.options?.[VOICE_FIELD[clean.engine]];
  if (clean.engine === 'localServer') {
    const server = (Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : []).find((p) => p?.id === clean.profile);
    const name = server ? profileLabel(server) : 'A removed server';
    return `${name} · ${voice || 'its voice'}`;
  }
  if (clean.engine === 'system') return `${engineName('system')} · ${voice || 'Default'}`;
  return `${engineName(clean.engine)} · ${voice || 'its voice'}`;
}

/**
 * What the chain shows: the main voice, then each fallback, then empty slots up to three. `entries`:
 * the catalog entries offered now; a fallback without one (no key, no access, a removed server) is
 * still shown, marked as skipped while it can't be used.
 * Rows: { kind: 'main' | 'fallback' | 'empty', index, label, name, details, cost, costLabel, usable }.
 */
export function chainRows(settings, entries) {
  const byIdentity = new Map(entries.map((e) => [identity(settings, e.target), e]));
  const describe = (target) => {
    const entry = byIdentity.get(identity(settings, target));
    if (entry) return { name: `${entry.group} · ${entry.name}`, details: entry.details, cost: entry.cost, costLabel: entry.costLabel, usable: true };
    return { name: describeTarget(settings, target), details: 'Not set up now: skipped while reading until it is', cost: '', costLabel: '', usable: false };
  };
  const main = byIdentity.get(voiceIdentity(settings));
  const rows = [{
    kind: 'main', index: -1, label: 'Main voice',
    ...(main ? { name: `${main.group} · ${main.name}`, details: main.details, cost: main.cost, costLabel: main.costLabel, usable: true } : { ...describe({ engine: settings.engine, options: {} }), usable: true }),
  }];
  const list = normaliseFallbacks(settings?.fallbacks);
  // The main voice changed to one of these, say: reading skips it as tried already (fallback.js).
  const ids = list.map((target) => identity(settings, target));
  list.forEach((target, index) => {
    const row = { kind: 'fallback', index, label: ORDINALS[index], ...describe(target) };
    const first = ids.indexOf(ids[index]);
    const same = ids[index] === voiceIdentity(settings) ? 'Now the main voice' : (first < index ? `Same as the ${ORDINALS[first]}` : '');
    if (same) Object.assign(row, { details: `${same}: skipped while reading`, usable: false });
    rows.push(row);
  });
  for (let index = list.length; index < MAX_FALLBACKS; index++) rows.push({ kind: 'empty', index, label: ORDINALS[index], name: 'None', details: '', cost: '', costLabel: '', usable: false });
  return rows;
}
