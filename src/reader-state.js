// Which tab is reading and how, for the toolbar badge and the popup's "Now reading" controls.
// Kept in chrome.storage.session as `readerState`, or absent:
//   { tabId, status, title, sentenceIndex?, sentenceCount?, paragraphIndex?, paragraphCount? }
// The four position fields are present together, and only while known: indexes are 0-based and
// always below their count. See paragraphs.js for what a paragraph is.

export const READER_STATE_KEY = 'readerState';

/** The controls Narro's own pages (the popup, the offscreen player's media keys) may send a reading tab. */
export const REMOTE_ACTIONS = ['toggle', 'stop', 'prev', 'next', 'seek-paragraph'];

// Large enough for any page or book; a count past it is refused as nonsense.
const MAX_COUNT = 1_000_000;
const isCount = (value) => Number.isInteger(value) && value > 0 && value <= MAX_COUNT;
const isIndexBelow = (value, count) => Number.isInteger(value) && value >= 0 && value < count;

/**
 * A tab's report of where it is reading, checked: { sentenceIndex, sentenceCount, paragraphIndex,
 * paragraphCount } with whole numbers in range, or null if any is missing or wrong.
 */
export function readerPosition(report) {
  const { sentenceIndex, sentenceCount, paragraphIndex, paragraphCount } = report || {};
  if (!isCount(sentenceCount) || !isCount(paragraphCount) || paragraphCount > sentenceCount) return null;
  if (!isIndexBelow(sentenceIndex, sentenceCount) || !isIndexBelow(paragraphIndex, paragraphCount)) return null;
  return { sentenceIndex, sentenceCount, paragraphIndex, paragraphCount };
}

/**
 * Applies a status report from a tab ('playing' | 'loading' | 'paused' | 'idle'), with its
 * position when known (see readerPosition). A report without one clears the old position.
 */
export function nextReaderState(current, { tabId, status, title, ...report }) {
  if (status === 'idle') return current?.tabId === tabId ? null : current; // another tab may be reading
  return {
    tabId,
    status,
    title: title || (current?.tabId === tabId ? current.title : '') || '',
    ...readerPosition(report),
  };
}

/**
 * The paragraph a remote "seek-paragraph" asks for, if the reading state allows it: a whole number
 * below the reading tab's paragraph count. Otherwise null.
 */
export function seekTarget(state, paragraphIndex) {
  const position = readerPosition(state);
  return position && isIndexBelow(paragraphIndex, position.paragraphCount) ? paragraphIndex : null;
}

// A play triangle; U+FE0E asks for the plain text glyph rather than a coloured emoji.
export const PLAYING_BADGE = '▶︎';

/** The toolbar badge: red with a white play symbol while speech is playing or about to. */
export function badgeFor(state) {
  const active = !!state && (state.status === 'playing' || state.status === 'loading');
  return active ? { text: PLAYING_BADGE, color: '#e5484d', textColor: '#ffffff' } : { text: '', color: null, textColor: null };
}
