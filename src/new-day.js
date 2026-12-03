// Notices the date changing while a page stays open, so what it shows for today (the models still
// offered, the prices in force) can follow. It checks at local midnight, and whenever the page comes
// back: shown again, focused, restored from the back/forward cache or resumed after being frozen. A
// timer alone can't be relied on: a sleeping computer or a frozen page runs it late, or not at all.

const dayOf = (date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
// At most an hour between checks, in case the clock or the time zone changes.
const LONGEST_WAIT = 60 * 60 * 1000;

/**
 * Calls `onNewDay(now)` each time the local date is found to differ from the last one seen, starting
 * from `shownFor` (when the page drew what depends on the date). Returns `check`, to check at once
 * (before saving, say), and `stop`.
 */
export function watchForNewDay(onNewDay, { shownFor = new Date(), win = globalThis } = {}) {
  let day = dayOf(shownFor);
  let timer = null;

  function check() {
    const now = new Date();
    if (dayOf(now) !== day) {
      day = dayOf(now);
      onNewDay(now);
    }
    // Again at the next midnight. A timer that fires early, or late, just checks again.
    clearTimeout(timer);
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    timer = setTimeout(check, Math.min(midnight - now, LONGEST_WAIT));
  }

  const events = [[win, 'focus'], [win, 'pageshow'], [win.document, 'visibilitychange'], [win.document, 'resume']];
  for (const [target, type] of events) target.addEventListener(type, check);
  check();

  return {
    check,
    stop() {
      clearTimeout(timer);
      for (const [target, type] of events) target.removeEventListener(type, check);
    },
  };
}
