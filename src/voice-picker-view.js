// The voice picker: search, filters, and a list of voices to choose from, each with a Preview
// button. It shows entries from voice-catalog.js and leaves the rest to its host: saving a choice,
// playing a preview, loading lists (voice-picker-host.js does that for Narro's pages). No chrome.*
// here, and no HTML strings: names come from servers and voice libraries, so they're set as text.
//
// createVoicePicker(host, options) mounts one inline; openVoicePickerDialog(options) shows one in a
// modal dialog and resolves the entry chosen ("Use this voice") or null. Options:
//   entries       catalog entries; chosen: the chosen entry's key
//   prefs         settings.previews ({ autoFree, autoPaid, autoUnknown }): which voices preview by
//                 themselves when chosen. The background decides again from the saved settings.
//   onChoose(entry)            a voice was chosen (in the dialog: picked, not yet used)
//   onPreview(entry, trigger)  resolves the background's answer to a 'preview' message
//   onStopPreview()
//   onPreviewSettings()        optional: shows where automatic previews are turned on
//   label         the list's accessible name; note: a line under the list (say, what's left out)
//   maxShown      rows shown at once (a voice library has thousands); the chosen one always is

import { facetsOf, filterEntries } from './voice-catalog.js';
import { previewDecision } from './previews.js';

const COST_WORDS = { free: 'free', paid: 'paid', unknown: 'cost unknown' };
const COST_CHIPS = [['free', 'Free'], ['paid', 'Paid'], ['unknown', 'Cost unknown']];
const DWELL_MS = 700; // a pause on a voice before it previews by itself, so arrowing through is quiet
let pickers = 0;

const el = (doc, tag, props = {}, children = []) => {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name === 'text') node.textContent = value;
    else if (name === 'className') node.className = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children);
  return node;
};

const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** What plays by itself, in a sentence, from the preview settings. */
export function autoPreviewHint(prefs) {
  if (!prefs?.autoFree) return 'Voices preview only when you press Preview.';
  // A server marked free or paid previews as one; the others are of unknown cost.
  const own = ['Free voices', prefs.autoPaid && 'paid voices', prefs.autoUnknown && 'servers of unknown cost'].filter(Boolean);
  const wait = [!prefs.autoPaid && 'paid voices', !prefs.autoUnknown && 'servers of unknown cost'].filter(Boolean);
  const rest = listed(wait);
  return `${listed(own)} preview when you stop on them.${rest ? ` ${rest[0].toUpperCase()}${rest.slice(1)} wait for you to press Preview.` : ''}`;
}

/** Words for a preview that didn't play, from the background's answer; '' when it played. */
export function previewProblem(result) {
  if (!result || result.ok) return '';
  const said = {
    reading: 'Previews wait while reading plays. Pause it to hear one.',
    'no-key': 'This voice has no API key yet.',
    locked: 'Your API keys are locked. Unlock them to hear this voice.',
    unreadable: "Narro can't read your API keys.",
    'no-access': 'Narro has no access to this voice yet.',
    'unknown-voice': 'That voice is no longer available.',
    // The spending limit (spending.js): a preview a paid voice makes is held to it like reading.
    'budget-reached': "This month's spending limit is reached, so paid voices, and servers not marked free, make no new previews. Ones you've heard before still play.",
    'budget-unavailable': "Narro couldn't check your spending limit, so nothing was sent. Try again in a moment.",
    cancelled: '',
  };
  if (Object.hasOwn(said, result.code)) return said[result.code];
  return result.error ? `Couldn't play the preview: ${result.error}` : "Couldn't play the preview.";
}

export function createVoicePicker(host, options) {
  const doc = host.ownerDocument;
  const n = ++pickers;
  let opts = { maxShown: 150, label: 'Voices', ...options };
  let entries = opts.entries || [];
  let chosen = opts.chosen || '';
  const filters = { query: '', language: '', accent: '', cost: '' };
  let playing = null; // the key whose preview plays
  let dwell = null;

  const search = el(doc, 'input', { type: 'search', id: `vp-${n}-search`, placeholder: 'Search by name, accent or language', autocomplete: 'off', spellcheck: 'false' });
  const costChips = COST_CHIPS.map(([cost, text]) => el(doc, 'button', { type: 'button', className: 'vp-chip', 'aria-pressed': 'false', 'data-cost': cost, text }));
  const language = el(doc, 'select', { 'aria-label': 'Language' });
  const accent = el(doc, 'select', { 'aria-label': 'Accent' });
  const filterRow = el(doc, 'div', { className: 'vp-filters', role: 'group', 'aria-label': 'Filter voices' }, [...costChips, language, accent]);
  const list = el(doc, 'div', { className: 'vp-list', role: 'radiogroup', 'aria-label': opts.label });
  const hint = el(doc, 'p', { className: 'vp-hint' });
  const hintText = el(doc, 'span');
  const settingsLink = el(doc, 'button', { type: 'button', className: 'vp-link', text: 'Change' });
  hint.append(hintText, ' ', settingsLink);
  const note = el(doc, 'p', { className: 'vp-note' });
  const count = el(doc, 'span', { role: 'status' });
  const chosenLine = el(doc, 'span', { className: 'vp-chosen' });
  const status = el(doc, 'p', { className: 'vp-status', role: 'status' });
  const root = el(doc, 'div', { className: 'vp' }, [
    el(doc, 'div', { className: 'vp-search' }, [el(doc, 'label', { className: 'vp-sr', for: search.id, text: 'Search voices' }), search]),
    filterRow, list, note, hint, el(doc, 'div', { className: 'vp-foot' }, [count, chosenLine]), status,
  ]);
  host.replaceChildren(root);

  const byKey = () => new Map(entries.map((e) => [e.key, e]));
  const playsByItself = (entry) => previewDecision(entry.tier, 'auto', { autoFree: true, autoPaid: false, autoUnknown: false, ...opts.prefs }).allowed;

  function fillSelect(select, values, current, anyText) {
    select.replaceChildren(el(doc, 'option', { value: '', text: anyText }), ...values.map((v) => el(doc, 'option', { value: v, text: v })));
    select.value = values.includes(current) ? current : '';
    select.hidden = values.length < 2; // a filter that can't narrow anything isn't offered
    return select.value;
  }

  function renderFilters() {
    const facets = facetsOf(entries);
    filters.language = fillSelect(language, facets.language, filters.language, 'Any language');
    filters.accent = fillSelect(accent, facets.accent, filters.accent, 'Any accent');
    for (const chip of costChips) {
      chip.hidden = facets.cost.length < 2 || !facets.cost.includes(chip.dataset.cost);
      if (chip.hidden && filters.cost === chip.dataset.cost) filters.cost = '';
      chip.setAttribute('aria-pressed', String(filters.cost === chip.dataset.cost));
    }
    filterRow.hidden = [...costChips, language, accent].every((c) => c.hidden);
  }

  function previewButton(entry) {
    const words = COST_WORDS[entry.tier] === 'free' ? '' : `, ${COST_WORDS[entry.tier]}`;
    const button = el(doc, 'button', {
      type: 'button', className: 'vp-preview', 'aria-pressed': String(playing === entry.key),
      'aria-label': `Preview ${entry.name} (${entry.group})${words}`, title: entry.previewNote, 'data-key': entry.key,
    }, [el(doc, 'span', { className: 'vp-wave', 'aria-hidden': 'true' }, [doc.createElement('i'), doc.createElement('i'), doc.createElement('i'), doc.createElement('i')]),
      el(doc, 'span', { className: 'vp-pv-text', text: playing === entry.key ? 'Stop' : 'Preview' })]);
    return button;
  }

  function row(entry) {
    const radio = el(doc, 'input', { type: 'radio', name: `vp-${n}`, value: entry.key });
    radio.checked = entry.key === chosen;
    const description = [entry.details, entry.costLabel].filter(Boolean).join(' · ');
    return el(doc, 'div', { className: 'vp-voice', 'data-cost': entry.cost }, [
      el(doc, 'label', {}, [radio, el(doc, 'span', { className: 'vp-name', text: entry.name }), el(doc, 'span', { className: 'vp-desc', text: description, title: description })]),
      previewButton(entry),
    ]);
  }

  function renderList() {
    const matched = filterEntries(entries, filters);
    let shown = matched.slice(0, opts.maxShown);
    const mine = matched.find((e) => e.key === chosen);
    if (mine && !shown.includes(mine)) shown = [mine, ...shown.slice(0, -1)];
    const groups = [];
    for (const entry of shown) {
      let group = groups.at(-1);
      if (group?.name !== entry.group) groups.push(group = { name: entry.group, rows: [] });
      group.rows.push(entry);
    }
    // Drawn again (a list loaded, the settings changed): the keyboard stays on the voice it was on.
    const active = list.contains(doc.activeElement) ? doc.activeElement : null;
    const was = active && { key: active.value || active.dataset?.key, preview: active.classList.contains('vp-preview') };
    list.replaceChildren(...groups.map((g, i) => {
      const id = `vp-${n}-g${i}`;
      return el(doc, 'div', { role: 'group', 'aria-labelledby': id }, [el(doc, 'div', { className: 'vp-group', id, text: g.name }), ...g.rows.map(row)]);
    }));
    if (was?.key) {
      const same = [...list.querySelectorAll(was.preview ? '.vp-preview' : 'input[type=radio]')]
        .find((node) => (was.preview ? node.dataset.key : node.value) === was.key);
      same?.focus();
    }
    // One voice stays reachable with Tab even when the chosen one is filtered out.
    if (!list.querySelector('input:checked')) {
      const first = list.querySelector('input');
      if (first) first.tabIndex = 0;
    }
    const total = matched.length;
    count.textContent = !total ? 'No voices match. Try fewer filters.'
      : shown.length < total ? `Showing ${shown.length} of ${total.toLocaleString('en')} voices. Search or filter to narrow them.`
        : `${total} voice${total === 1 ? '' : 's'}`;
  }

  function renderChosen() {
    const entry = byKey().get(chosen);
    // A voice that waits for Preview says why, so silence isn't taken for a fault.
    const waits = entry && opts.prefs?.autoFree !== false && !playsByItself(entry) ? ` · ${COST_WORDS[entry.tier]}: press Preview to hear it` : '';
    chosenLine.textContent = entry ? `Chosen: ${entry.name} (${entry.group})${waits}` : 'None chosen yet';
    hintText.textContent = autoPreviewHint({ autoFree: true, ...opts.prefs });
    settingsLink.hidden = !opts.onPreviewSettings;
    note.textContent = opts.note || '';
    note.hidden = !opts.note;
  }

  function render() {
    renderFilters();
    renderList();
    renderChosen();
  }

  function setPlaying(key) {
    playing = key;
    for (const button of list.querySelectorAll('.vp-preview')) {
      const on = button.dataset.key === key;
      button.setAttribute('aria-pressed', String(on));
      button.querySelector('.vp-pv-text').textContent = on ? 'Stop' : 'Preview';
    }
  }

  async function preview(entry, trigger) {
    status.textContent = '';
    setPlaying(entry.key);
    let result;
    try {
      result = await opts.onPreview?.(entry, trigger);
    } catch (error) {
      result = { error: error.message };
    }
    if (result?.ok) return; // stays pressed until the host says it ended (previewEnded)
    if (playing === entry.key) setPlaying(null);
    // An automatic preview not agreed to is no fault: the chosen line already says to press Preview.
    if (result?.allowed === false) return;
    status.textContent = previewProblem(result);
  }

  function stopPreview() {
    clearTimeout(dwell);
    if (playing) opts.onStopPreview?.();
    setPlaying(null);
  }

  search.addEventListener('input', () => {
    filters.query = search.value;
    renderList();
  });
  language.addEventListener('change', () => {
    filters.language = language.value;
    renderList();
  });
  accent.addEventListener('change', () => {
    filters.accent = accent.value;
    renderList();
  });
  for (const chip of costChips) {
    chip.addEventListener('click', () => {
      filters.cost = filters.cost === chip.dataset.cost ? '' : chip.dataset.cost;
      for (const c of costChips) c.setAttribute('aria-pressed', String(filters.cost === c.dataset.cost));
      renderList();
    });
  }
  settingsLink.addEventListener('click', () => opts.onPreviewSettings?.());

  list.addEventListener('change', (event) => {
    const entry = byKey().get(event.target.value);
    if (!entry) return;
    stopPreview();
    status.textContent = '';
    chosen = entry.key;
    renderChosen();
    opts.onChoose?.(entry);
    if (!playsByItself(entry) || opts.prefs?.autoFree === false) return;
    dwell = setTimeout(() => {
      if (chosen === entry.key) preview(entry, 'auto');
    }, DWELL_MS);
  });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('.vp-preview');
    if (!button) return;
    clearTimeout(dwell);
    const entry = byKey().get(button.dataset.key);
    if (!entry) return;
    if (playing === entry.key) stopPreview();
    else preview(entry, 'explicit');
  });

  render();
  return {
    element: root,
    /** New entries, a new chosen key, new preview settings or note: shown without losing the search. */
    update(next = {}) {
      opts = { ...opts, ...next };
      if (next.entries) entries = next.entries;
      if (next.chosen !== undefined) chosen = next.chosen;
      if (next.entries) render();
      else {
        for (const radio of list.querySelectorAll('input[type=radio]')) radio.checked = radio.value === chosen;
        renderChosen();
      }
    },
    /** The host heard that the preview finished ('preview-ended'). */
    previewEnded() {
      setPlaying(null);
    },
    stopPreview,
    focus() {
      search.focus();
    },
    get chosen() {
      return byKey().get(chosen) || null;
    },
    destroy() {
      stopPreview();
      host.replaceChildren();
    },
  };
}

/**
 * The picker in a modal dialog. Resolves the entry chosen with the done button, or null when the
 * dialog is closed or cancelled. `title`, `doneLabel` ("Use this voice"), and the picker's options.
 * Returns { done: Promise, picker, dialog }.
 */
export function openVoicePickerDialog(doc, { title = 'Choose a voice', doneLabel = 'Use this voice', ...options }) {
  const n = ++pickers;
  const body = el(doc, 'div');
  const done = el(doc, 'button', { type: 'button', className: 'primary', text: doneLabel, disabled: true });
  const cancel = el(doc, 'button', { type: 'button', className: 'secondary', text: 'Cancel' });
  const close = el(doc, 'button', { type: 'button', className: 'vp-close', 'aria-label': 'Close', text: '×' });
  const dialog = el(doc, 'dialog', { className: 'vp-dialog', 'aria-labelledby': `vp-d${n}` }, [
    el(doc, 'div', { className: 'vp-dialog-head' }, [el(doc, 'h2', { id: `vp-d${n}`, text: title }), close]),
    body,
    el(doc, 'div', { className: 'vp-dialog-foot' }, [cancel, done]),
  ]);
  doc.body.append(dialog);
  let pick = null;
  const picker = createVoicePicker(body, {
    ...options,
    onChoose: (entry) => {
      pick = entry;
      done.disabled = false;
      options.onChoose?.(entry);
    },
  });
  const result = new Promise((resolve) => {
    let answer = null;
    done.addEventListener('click', () => {
      answer = pick;
      dialog.close();
    });
    cancel.addEventListener('click', () => dialog.close());
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      picker.destroy();
      dialog.remove();
      resolve(answer);
    }, { once: true });
  });
  dialog.showModal();
  picker.focus();
  return { done: result, picker, dialog };
}
