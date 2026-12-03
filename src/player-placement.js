// Where the on-page player sits: moved by dragging or with the arrow keys, kept inside the window
// when it's resized, and remembered per site. Pure logic: no DOM, no chrome.* APIs (the store at
// the end is given its storage).
//
// A position is saved as the player's centre in fractions of the window ({ cx, cy }, 0–1), so it
// adapts to the window's size; no saved position means the default, bottom centre.

/** chrome.storage.local keys: the positions by site, and the one position kept for every site before 1.7. */
export const PLACEMENTS_KEY = 'playerPlacements';
export const LEGACY_POSITION_KEY = 'playerPosition';

export const EDGE_MARGIN = 8; // pixels kept between the player and the window's edges
export const KEY_STEP = 20; // pixels an arrow key moves the player
export const KEY_STEP_LARGE = 80; // with Shift
export const MAX_SITES = 100; // sites whose position is remembered, the most recently used kept
export const PRESET_GAP = 20; // a chosen place's distance from its edges, as the default's from the bottom

/**
 * The places that can be chosen from the Position menu, in its order. A saved position may name one
 * ({ cx, cy, preset }): the player is then kept against those edges of the window, whatever its size
 * or the window's. `cx`/`cy` are still saved, where it was when chosen.
 */
export const PRESETS = Object.freeze({
  'bottom-center': Object.freeze({ x: 'center', y: 'bottom' }),
  'bottom-left': Object.freeze({ x: 'left', y: 'bottom' }),
  'bottom-right': Object.freeze({ x: 'right', y: 'bottom' }),
  'top-right': Object.freeze({ x: 'right', y: 'top' }),
  'top-left': Object.freeze({ x: 'left', y: 'top' }),
});

const finite = (...values) => values.every((v) => typeof v === 'number' && Number.isFinite(v));

/** Whether `name` is one of the places in the Position menu. */
export function isPreset(name) {
  return typeof name === 'string' && Object.hasOwn(PRESETS, name);
}

/** `left`/`top` moved as little as needed for a box of `size` to fit inside `viewport`. */
export function clampPosition({ left, top }, { width, height }, viewport, margin = EDGE_MARGIN) {
  const fit = (value, size, room) => {
    const lo = margin;
    const hi = room - size - margin;
    // A box wider than the room keeps its start edge in view.
    return hi < lo ? lo : Math.min(Math.max(value, lo), hi);
  };
  return { left: Math.round(fit(left, width, viewport.width)), top: Math.round(fit(top, height, viewport.height)) };
}

/** A box's position as saved: its centre in fractions of the viewport, or null if it can't be. */
export function toStored({ left, top, width, height }, viewport) {
  if (!finite(left, top, width, height, viewport?.width, viewport?.height) || viewport.width <= 0 || viewport.height <= 0) return null;
  const round = (v) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
  return { cx: round((left + width / 2) / viewport.width), cy: round((top + height / 2) / viewport.height) };
}

/** Whether a saved value is a position (it comes from storage, so anything may be there). */
export function isStored(value) {
  return !!value && typeof value === 'object' && finite(value.cx, value.cy)
    && value.cx >= 0 && value.cx <= 1 && value.cy >= 0 && value.cy <= 1;
}

/** Where a box of `size` goes for a saved position, kept inside the viewport; null for none. */
export function fromStored(stored, size, viewport, margin = EDGE_MARGIN) {
  if (!isStored(stored) || !finite(size?.width, size?.height)) return null;
  return clampPosition({ left: stored.cx * viewport.width - size.width / 2, top: stored.cy * viewport.height - size.height / 2 }, size, viewport, margin);
}

/**
 * Where a box of `size` goes for the place called `name`: `gap` from its edges, kept inside the
 * viewport; null for an unknown name. A box too wide for a gap on both sides is centred, since a
 * corner would only put it a little off-centre.
 */
export function presetSpot(name, size, viewport, gap = PRESET_GAP, margin = EDGE_MARGIN) {
  if (!isPreset(name) || !finite(size?.width, size?.height, viewport?.width, viewport?.height)) return null;
  const { x, y } = PRESETS[name];
  const room = viewport.width - size.width;
  let left = room / 2;
  if (room >= 2 * gap && x === 'left') left = gap;
  else if (room >= 2 * gap && x === 'right') left = room - gap;
  const top = y === 'top' ? gap : viewport.height - size.height - gap;
  return clampPosition({ left, top }, size, viewport, margin);
}

/**
 * The place in the Position menu a saved position is: its name; 'bottom-center' for none saved (the
 * default); null for anywhere else, such as where it was dragged, even if that happens to be a corner.
 */
export function presetOf(stored) {
  if (!stored) return 'bottom-center';
  return isPreset(stored.preset) ? stored.preset : null;
}

/** A clean copy of a saved position ({ cx, cy }, with its place's name if it has one), or null. */
export function storedPlacement(value) {
  if (!isStored(value)) return null;
  return isPreset(value.preset) ? { cx: value.cx, cy: value.cy, preset: value.preset } : { cx: value.cx, cy: value.cy };
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The position an arrow key moves a box at `rect` to, or null for any other key. */
export function nudge(rect, key, { large = false } = {}, viewport, margin = EDGE_MARGIN) {
  const d = ARROWS[key];
  if (!d) return null;
  const step = large ? KEY_STEP_LARGE : KEY_STEP;
  return clampPosition({ left: rect.left + d[0] * step, top: rect.top + d[1] * step }, rect, viewport, margin);
}

/**
 * Where a box at `rect` goes when its size changes to `size` (minimising, or showing the full player
 * again), so the edge nearest the window's side stays put: the right edge for a box in the right
 * third, the left edge in the left third, the centre in between; the bottom edge for a box in the
 * lower half, the top edge in the upper half.
 */
export function anchoredResize(rect, size, viewport, margin = EDGE_MARGIN) {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  let left = cx - size.width / 2;
  if (cx < viewport.width / 3) left = rect.left;
  else if (cx > (viewport.width * 2) / 3) left = rect.left + rect.width - size.width;
  const top = cy > viewport.height / 2 ? rect.top + rect.height - size.height : rect.top;
  return clampPosition({ left, top }, size, viewport, margin);
}

/** The site a position is remembered for: the host name of a web page; null elsewhere. Never a path. */
export function siteKey(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname ? parsed.hostname.toLowerCase() : null;
}

/**
 * The saved position for `site`: its own, else the one saved before positions were kept per site
 * (`legacy`), else null for the default.
 */
export function placementFor(saved, site, legacy) {
  const own = site && saved && typeof saved === 'object' && Object.hasOwn(saved, site) ? saved[site] : null;
  if (isStored(own)) return storedPlacement(own);
  return isStored(legacy) ? { cx: legacy.cx, cy: legacy.cy } : null;
}

/**
 * The saved positions with `site`'s set to `stored` (or removed, for null), keeping the
 * `max` most recently used. Doesn't change `saved`.
 */
export function rememberPlacement(saved, site, stored, now = Date.now(), max = MAX_SITES) {
  const all = {};
  for (const [key, value] of Object.entries(saved && typeof saved === 'object' ? saved : {})) {
    if (key !== '__proto__' && isStored(value) && finite(value.at)) all[key] = { ...storedPlacement(value), at: value.at };
  }
  if (site) {
    delete all[site];
    if (isStored(stored)) all[site] = { ...storedPlacement(stored), at: now };
  }
  const keep = Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(0, max);
  return Object.fromEntries(keep.map((key) => [key, all[key]]));
}

/**
 * The saved positions, read and changed one step at a time. The service worker keeps the only one,
 * so every page's moves go through it in the order they were made:
 * - a move is saved as soon as it's made, and a page loaded straight after (a reload) reads it, as
 *   its read waits for the writes before it;
 * - two sites moving at once both keep their positions: changes are never read and written over
 *   each other.
 * Moves that arrive while a write is waiting are written together, in one read and one write.
 * `storage`: chrome.storage.local, or anything with the same promise-based get and set.
 */
export function createPlacementStore(storage, { now = Date.now } = {}) {
  let chain = Promise.resolve();
  const after = (step) => {
    const run = chain.then(step);
    chain = run.catch(() => {});
    return run;
  };
  const waiting = new Map(); // site → { cx, cy[, preset] }, or null to forget the site's own position
  let queued = null; // the write that will take `waiting`, until it starts

  return {
    /** Saves `site`'s position, or forgets it for null; resolves once it's written. */
    save(site, stored) {
      if (!site) return Promise.resolve();
      waiting.set(site, storedPlacement(stored));
      queued ??= after(async () => {
        queued = null;
        const writes = [...waiting];
        waiting.clear();
        let all = (await storage.get(PLACEMENTS_KEY))?.[PLACEMENTS_KEY];
        for (const [key, value] of writes) all = rememberPlacement(all, key, value, now());
        await storage.set({ [PLACEMENTS_KEY]: all });
      });
      return queued;
    },
    /**
     * Where the player goes on `site` ({ placement }, see placementFor), and the position kept for
     * every site before 1.7 ({ shared }), where it goes back to when the site's own is forgotten.
     */
    load(site) {
      return after(async () => {
        const stored = await storage.get([PLACEMENTS_KEY, LEGACY_POSITION_KEY]);
        const legacy = stored?.[LEGACY_POSITION_KEY];
        return { placement: placementFor(stored?.[PLACEMENTS_KEY], site, legacy), shared: placementFor(null, null, legacy) };
      });
    },
  };
}
