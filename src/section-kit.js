// What the settings sections a feature adds (usage-section.js, backup-section.js) share: building
// their markup inside an empty panel, their styles, a file to save, and spoken status.
//
// A section is mounted into a panel the settings page made for it and knows nothing else of the
// page: it finds its controls inside the panel, names its elements after the panel's id (so two
// sections never share an id), and sets every text with textContent.

import { DATA_SECTIONS_CSS } from './section-styles.js';

const STYLE_ID = 'narro-data-sections-style';
let unnamed = 0;

/** A prefix for the ids of a panel's elements: the panel's own id, or a new one if it has none. */
export function idPrefix(panel) {
  if (!panel.id) panel.id = `narro-section-${++unnamed}`;
  return panel.id;
}

/** Adds the sections' styles to the page once (one <style>; extension pages allow inline styles). */
export function addSectionStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = DATA_SECTIONS_CSS;
  doc.head.append(style);
}

/**
 * An element: `h(doc, 'p', { class: 'note', id: 'x' }, 'Some text', child)`. Attributes are set with
 * setAttribute (`hidden: true` sets the boolean attribute; false, null or undefined leave it out);
 * strings among the children become text nodes, so nothing here is ever parsed as HTML.
 */
export function h(doc, tag, attributes = {}, ...children) {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attributes ?? {})) {
    if (value === false || value === null || value === undefined) continue;
    node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? doc.createTextNode(child) : child);
  }
  return node;
}

/** Hands the viewer a file to save. */
export function downloadFile(doc, name, text, type) {
  const win = doc.defaultView;
  const url = win.URL.createObjectURL(new win.Blob([text], { type: `${type};charset=utf-8` }));
  const a = doc.createElement('a');
  a.href = url;
  a.download = name;
  a.hidden = true;
  doc.body.append(a);
  a.click();
  a.remove();
  win.setTimeout(() => win.URL.revokeObjectURL(url), 10_000);
}

/** Sets a status line's text, marked as an error or not. */
export function say(node, text, error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
}

/**
 * A password field with a Show/Hide button of its own. The settings page's reveal buttons go only to
 * its own `.secret input` fields; a section's field sits in `.ds-secret`, so it never gets a second
 * one, whenever the section is mounted. Returns { field, input }.
 */
export function secretField(doc, { id, label, autocomplete = 'off', describedBy }) {
  const input = h(doc, 'input', {
    id, type: 'password', autocomplete, spellcheck: 'false', 'aria-describedby': describedBy,
  });
  const toggle = h(doc, 'button', { type: 'button', class: 'secondary ds-reveal', 'aria-pressed': 'false', 'aria-controls': id }, 'Show');
  toggle.addEventListener('click', () => {
    const shown = input.type === 'password';
    input.type = shown ? 'text' : 'password';
    toggle.textContent = shown ? 'Hide' : 'Show';
    toggle.setAttribute('aria-pressed', String(shown));
  });
  // Emptied when used: hidden again too.
  input.addEventListener('conceal', () => {
    input.type = 'password';
    toggle.textContent = 'Show';
    toggle.setAttribute('aria-pressed', 'false');
  });
  const field = h(doc, 'div', { class: 'field' }, h(doc, 'label', { for: id }, label), h(doc, 'div', { class: 'ds-secret' }, input, toggle));
  return { field, input };
}

/** Empties passphrase fields and hides what they showed. */
export function forget(...inputs) {
  for (const input of inputs) {
    input.value = '';
    input.dispatchEvent(new input.ownerDocument.defaultView.Event('conceal'));
  }
}

/** Runs `run` with `button` busy, so a second click while it runs does nothing. */
export async function busy(button, run) {
  if (button.disabled) return undefined;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await run();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/** "3 preferences", "1 saved server". */
export const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "a, b and c". */
export const and = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/**
 * Listeners added through `on` (DOM) and `watch` (chrome.storage.onChanged) are all removed by `off`,
 * so a section can be taken off the page cleanly.
 */
export function listeners() {
  const offs = [];
  return {
    on(target, type, handler) {
      target.addEventListener(type, handler);
      offs.push(() => target.removeEventListener(type, handler));
    },
    watch(onChanged, handler) {
      if (!onChanged?.addListener) return;
      onChanged.addListener(handler);
      offs.push(() => onChanged.removeListener?.(handler));
    },
    off() {
      for (const remove of offs.splice(0)) remove();
    },
  };
}
