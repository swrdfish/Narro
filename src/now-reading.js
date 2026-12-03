// "Now reading": the tab that's reading, its title and status, play/pause and stop, and a bar split
// into the page's paragraphs to jump to the start of one. Drawn in the popup and on the settings
// page, from chrome.storage.session `readerState`, and kept live as that changes in any tab.
//
// The reading state's contract (reader-state.js; the reading tab fills it in):
//   { tabId, status: 'playing' | 'loading' | 'paused', title,
//     sentenceIndex?, sentenceCount?, paragraphIndex?, paragraphCount? }   (indexes from 0)
// The four position fields come together, only while the reading tab knows them. The bar shows
// exactly when the background would accept a jump (reader-state.js readerPosition and seekTarget).
//
// Controls go to the background as { type: 'remote-control', action } (reader-state.js
// REMOTE_ACTIONS): 'toggle', 'stop', and 'seek-paragraph' with `paragraphIndex`. A refusal comes back
// as { error } and is passed to onError.

import { READER_STATE_KEY, readerPosition } from './reader-state.js';
import { icon } from './ui.js';

/**
 * The position the state reports, checked as the background checks it:
 * { sentence: { index, count } | null, paragraph: { index, count } | null }.
 */
export function readingPosition(state) {
  const position = readerPosition(state);
  return {
    sentence: position && { index: position.sentenceIndex, count: position.sentenceCount },
    paragraph: position && { index: position.paragraphIndex, count: position.paragraphCount },
  };
}

const STATUS_WORDS = { playing: 'Reading', loading: 'Starting…', paused: 'Paused' };

/** "Reading · sentence 14 of 41", "Paused", "Starting…". */
export function statusText(state) {
  const words = STATUS_WORDS[state?.status] ?? '';
  const { sentence } = readingPosition(state);
  if (!sentence || state.status === 'loading') return words;
  return `${words} · sentence ${sentence.index + 1} of ${sentence.count}`;
}

/** How a paragraph is named, on screen and to a screen reader. */
export const paragraphLabel = (index, count) => `Paragraph ${index + 1} of ${count}`;

// The bar's parts sit closer together as there are more of them, until they meet.
const gapFor = (count) => (count <= 24 ? 3 : count <= 60 ? 1 : 0);

/**
 * Draws "Now reading" into `root` (an empty element) and keeps it up to date. Returns
 * { render(state), state() }. `onError(text)` hears when a control couldn't reach the reading tab;
 * `onChange(state)` hears each new state (null when nothing is reading). `compact` leaves out the bar.
 */
export function setUpNowReading(root, { onError = () => {}, onChange = () => {}, compact = false } = {}) {
  const doc = root.ownerDocument;
  let current = null;
  root.classList.add('now');
  if (compact) root.classList.add('compact');
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Now reading');
  root.innerHTML = `
    <div class="now-top">
      <button type="button" class="now-text" title="Go to the tab that's reading">
        <span class="now-status"></span>
        <span class="now-title"></span>
      </button>
      <button type="button" class="round play now-toggle"></button>
      <button type="button" class="round now-stop" aria-label="Stop reading" title="Stop reading">${icon('stop')}</button>
    </div>
    <div class="seek" hidden>
      <div class="pbar" role="group" aria-label="Jump to the start of a paragraph"></div>
      <span class="seek-label" aria-hidden="true"></span>
    </div>`;
  const $ = (selector) => root.querySelector(selector);
  const bar = $('.pbar');
  let parts = [];

  const send = async (message) => {
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'remote-control', ...message });
      if (reply?.error) onError(reply.error);
    } catch (error) {
      onError(error.message);
    }
  };

  function buildBar(count) {
    bar.style.gap = `${gapFor(count)}px`;
    parts = Array.from({ length: count }, (_, k) => {
      const part = doc.createElement('button');
      part.type = 'button';
      part.className = 'pseg';
      part.tabIndex = -1;
      const label = paragraphLabel(k, count);
      part.setAttribute('aria-label', label);
      part.title = label;
      part.innerHTML = '<span class="ptrack"><span class="pfill"></span></span>';
      part.addEventListener('click', () => send({ action: 'seek-paragraph', paragraphIndex: k }));
      return part;
    });
    bar.replaceChildren(...parts);
  }

  // One tab stop for the whole bar: the arrow keys, Home, End and Page Up/Down move along it, and
  // Enter or Space jumps to the paragraph with the focus.
  bar.addEventListener('keydown', (event) => {
    const k = parts.indexOf(doc.activeElement);
    if (k < 0) return;
    const step = Math.max(1, Math.round(parts.length / 10));
    const to = {
      ArrowLeft: k - 1, ArrowDown: k - 1, ArrowRight: k + 1, ArrowUp: k + 1,
      Home: 0, End: parts.length - 1, PageUp: k + step, PageDown: k - step,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const target = parts[Math.max(0, Math.min(parts.length - 1, to))];
    for (const part of parts) part.tabIndex = part === target ? 0 : -1;
    target.focus();
  });

  function render(state) {
    current = state && STATUS_WORDS[state.status] ? state : null;
    root.hidden = !current;
    onChange(current);
    if (!current) return;
    const status = $('.now-status');
    status.textContent = statusText(current);
    status.dataset.status = current.status;
    $('.now-title').textContent = current.title || 'Untitled page';
    const paused = current.status === 'paused';
    const toggle = $('.now-toggle');
    toggle.innerHTML = icon(paused ? 'play' : 'pause');
    toggle.setAttribute('aria-label', paused ? 'Resume reading' : 'Pause reading');
    toggle.title = toggle.getAttribute('aria-label');

    const { paragraph } = readingPosition(current);
    $('.seek').hidden = !paragraph || compact;
    if (!paragraph || compact) return;
    if (parts.length !== paragraph.count) buildBar(paragraph.count);
    parts.forEach((part, k) => {
      part.classList.toggle('done', k < paragraph.index);
      if (k === paragraph.index) part.setAttribute('aria-current', 'true');
      else part.removeAttribute('aria-current');
    });
    // The tab stop follows the paragraph being read, unless the keyboard is on the bar.
    if (!bar.contains(doc.activeElement)) parts.forEach((part, k) => { part.tabIndex = k === paragraph.index ? 0 : -1; });
    $('.seek-label').textContent = paragraphLabel(paragraph.index, paragraph.count);
  }

  $('.now-toggle').addEventListener('click', () => send({ action: 'toggle' }));
  $('.now-stop').addEventListener('click', () => send({ action: 'stop' }));
  $('.now-text').addEventListener('click', async () => {
    if (!current) return;
    const tab = await chrome.tabs.update(current.tabId, { active: true }).catch(() => null);
    if (tab) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  });

  render(null);
  // A change that arrives before the first read answers is newer than what that read found, so the
  // read is then left out: the bar never goes back to an older state, and nothing waits for it.
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !(READER_STATE_KEY in changes)) return;
    changed = true;
    render(changes[READER_STATE_KEY].newValue);
  });
  chrome.storage.session.get(READER_STATE_KEY).then(
    (items) => changed || render(items?.[READER_STATE_KEY]),
    () => changed || render(null),
  );
  return { render, state: () => current };
}
