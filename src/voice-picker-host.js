// Narro's pages and the voice picker (voice-picker-view.js): which voices to offer, the lists that must be
// loaded, previews through the background, and the fallback chain. A page (the popup, the settings
// page, or a new one) gives its settings and saves what's chosen; nothing here imports a page.
//
// Nothing here asks Chrome for access or unlocks keys. A voice is offered when it can be used as it
// is: in-browser voices and the computer's own always; a cloud voice or saved server once Chrome's
// access is granted and, for those that need one, a key is saved (keys locked counts: choosing a
// voice doesn't read keys). The engine in use is always offered, so the main voice is listed.

import { CATALOG_ENGINES, catalogFor, chosenKey, engineName, targetKey } from './voice-catalog.js';
import { canReadWith, normaliseTarget, targetSettings, voiceTarget } from './voice-targets.js';
import { secrets } from './secrets.js';
import { previewPrefs } from './previews.js';
import { createVoicePicker, openVoicePickerDialog } from './voice-picker-view.js';
import { ORDINALS, chainRows, moveFallback, placeFallback, removeFallback } from './fallback-chain.js';

const hasAccess = (origins) => chrome.permissions.contains({ origins }).catch(() => false);
const OK_CODES = new Set(['locked']); // can be chosen now; reading will offer to unlock

/**
 * The engines, and saved servers, whose voices can be chosen now with nothing to ask. Resolves
 * { engines, servers: Set of profile ids, left: engines not offered }.
 */
export async function choosable(settings, { keyState = () => secrets.state(), access = hasAccess } = {}) {
  const state = await Promise.resolve().then(keyState).catch(() => ({ unreadable: true }));
  const check = (voice) => canReadWith(voice, { hasAccess: access, keyState: () => state })
    .then((r) => r.ok || OK_CODES.has(r.code), () => false);
  const engines = [];
  const left = [];
  const servers = new Set();
  for (const engine of CATALOG_ENGINES) {
    if (engine === 'localServer') {
      const profiles = (Array.isArray(settings?.localServerProfiles) ? settings.localServerProfiles : [])
        .filter((p) => p && typeof p.id === 'string' && p.id);
      const ids = profiles.length ? profiles.map((p) => p.id) : ['default'];
      for (const id of ids) {
        const server = profiles.find((p) => p.id === id) || settings?.localServer || {};
        const voice = targetSettings(settings, normaliseTarget({ engine, profile: id, options: { model: server.model, voice: server.voice } }));
        if (voice && (await check(voice))) servers.add(id);
      }
      const inUse = settings?.engine === 'localServer';
      if (inUse) servers.add(profiles.find((p) => p.id === settings.activeLocalProfile)?.id || ids[0]);
      (servers.size ? engines : left).push(engine);
      continue;
    }
    const usable = engine === settings?.engine || (await check(targetSettings(settings, voiceTarget(settings, engine))));
    (usable ? engines : left).push(engine);
  }
  return { engines, servers, left };
}

/** The entries to offer, the engine in use first. Resolves { entries, left }. */
export async function pickerEntries(settings, { models = {}, lists = {}, ...options } = {}) {
  const { engines, servers, left } = await choosable(settings, options);
  const ordered = [...engines.filter((e) => e === settings.engine), ...engines.filter((e) => e !== settings.engine)];
  const entries = catalogFor(settings, { engines: ordered, models, lists })
    .filter((e) => e.engine !== 'localServer' || servers.has(e.target.profile));
  return { entries, left };
}

/** A line naming the engines not offered, for under the list. */
export function leftNote(left, { popup = false } = {}) {
  const names = left.filter((e) => e !== 'localServer').map(engineName);
  if (left.includes('localServer')) names.push('your servers');
  if (!names.length) return '';
  return `Not listed until set up${popup ? ' in Settings' : ''}: ${names.join(', ')}. Each needs Chrome's access, and most an API key.`;
}

// Lists loaded once per page: the computer's voices, and Gemini's library (only while Gemini is the
// engine in use: loading it may read the Gemini key; the background never asks for access).
const loaded = { system: null, geminiLibrary: null };
export async function loadLists(settings) {
  if (!loaded.system) loaded.system = chrome.tts?.getVoices ? chrome.tts.getVoices().catch(() => []) : Promise.resolve([]);
  if (!loaded.geminiLibrary && settings?.engine === 'gemini') {
    loaded.geminiLibrary = chrome.runtime.sendMessage({ type: 'gemini-voices' })
      .then((res) => (Array.isArray(res?.voices) ? res.voices : []), () => []);
  }
  return { system: await loaded.system, geminiLibrary: loaded.geminiLibrary ? await loaded.geminiLibrary : [] };
}

/** Previews through the background ('preview', 'preview-stop'), and word when one ends. */
export function previewChannel() {
  const ended = new Set();
  const listener = (msg) => {
    if (msg?.target === 'pages' && msg.type === 'preview-ended') for (const fn of ended) fn();
  };
  chrome.runtime.onMessage.addListener(listener);
  return {
    play: (entry, trigger) => chrome.runtime.sendMessage({ type: 'preview', target: entry.target, trigger, sampleUrl: entry.sampleUrl }),
    stop: () => chrome.runtime.sendMessage({ type: 'preview-stop' }).catch(() => {}),
    onEnded(fn) {
      ended.add(fn);
      return () => ended.delete(fn);
    },
    close: () => chrome.runtime.onMessage.removeListener(listener),
  };
}

/**
 * The picker for the main voice, inline in `host`. `getSettings()`: the page's settings now;
 * `models()`: models.json; `lists()`: lists the page has loaded itself ({ elevenlabs, openrouter,
 * serverVoices }); `onChoose(entry)`: save it as the main voice. Returns { refresh, sync, destroy }:
 * refresh after the engines or lists change, sync after the voice changes elsewhere.
 */
export function attachVoicePicker(host, { getSettings, models = () => ({}), lists = () => ({}), onChoose, onPreviewSettings, popup = false }) {
  const channel = previewChannel();
  const settings = getSettings();
  const picker = createVoicePicker(host, {
    entries: [], chosen: chosenKey(settings), prefs: previewPrefs(settings), label: 'Voices', note: 'Loading voices…',
    onChoose, onPreview: channel.play, onStopPreview: channel.stop, onPreviewSettings,
  });
  const off = channel.onEnded(() => picker.previewEnded());
  let latest = 0;
  async function refresh() {
    const mine = ++latest;
    const now = getSettings();
    const { entries, left } = await pickerEntries(now, { models: models(), lists: { ...(await loadLists(now)), ...lists() } });
    if (mine !== latest) return;
    picker.update({ entries, chosen: chosenKey(getSettings()), prefs: previewPrefs(getSettings()), note: leftNote(left, { popup }) });
  }
  refresh();
  return {
    refresh,
    sync: () => picker.update({ chosen: chosenKey(getSettings()), prefs: previewPrefs(getSettings()) }),
    stopPreview: () => picker.stopPreview(),
    destroy() {
      off();
      channel.close();
      picker.destroy();
    },
  };
}

const el = (doc, tag, props = {}, children = []) => {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (name === 'text') node.textContent = value;
    else if (name === 'className') node.className = value;
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children);
  return node;
};

/**
 * The fallback chain in `list` (an <ol>), with `status` (a role=status element) for what changed.
 * `save(fallbacks)`: store the new settings.fallbacks. Returns { refresh }.
 */
export function attachFallbackChain(list, status, { getSettings, models = () => ({}), lists = () => ({}), save }) {
  const doc = list.ownerDocument;
  let entries = [];
  let left = [];
  const say = (text) => { status.textContent = text; };

  function render(focus) {
    const settings = getSettings();
    const rows = chainRows(settings, entries);
    list.replaceChildren(...rows.map((row) => {
      const pos = row.kind === 'main' ? '★' : String(row.index + 1);
      const tags = [row.label, row.costLabel].filter(Boolean).map((text, i) => el(doc, 'span', { className: i ? `chain-tag ${row.cost}` : 'chain-label', text }));
      const actions = [];
      if (row.kind === 'fallback') {
        const count = rows.filter((r) => r.kind === 'fallback').length;
        actions.push(
          el(doc, 'button', { type: 'button', className: 'chain-icon', 'data-act': 'up', 'aria-label': `Move ${row.name} up`, disabled: row.index === 0 }, ['↑']),
          el(doc, 'button', { type: 'button', className: 'chain-icon', 'data-act': 'down', 'aria-label': `Move ${row.name} down`, disabled: row.index === count - 1 }, ['↓']),
          el(doc, 'button', { type: 'button', className: 'secondary', 'data-act': 'change', 'aria-label': `Change the ${row.label}`, text: 'Change' }),
          el(doc, 'button', { type: 'button', className: 'secondary', 'data-act': 'remove', 'aria-label': `Remove ${row.name}`, text: 'Remove' }),
        );
      } else if (row.kind === 'empty') {
        actions.push(el(doc, 'button', { type: 'button', className: 'secondary', 'data-act': 'change', 'aria-label': `Choose the ${row.label}`, text: 'Choose…' }));
      }
      return el(doc, 'li', { className: `chain-${row.kind}${row.usable || row.kind === 'empty' ? '' : ' unusable'}`, 'data-index': row.index }, [
        el(doc, 'span', { className: 'chain-pos', 'aria-hidden': 'true', text: pos }),
        el(doc, 'span', { className: 'chain-text' }, [
          el(doc, 'span', { className: 'chain-name', text: row.name }),
          el(doc, 'span', { className: 'chain-sub' }, [...tags, ...(row.details ? [el(doc, 'span', { text: row.details })] : [])]),
        ]),
        el(doc, 'span', { className: 'chain-acts' }, actions),
      ]);
    }));
    if (focus) {
      const [index, act] = focus;
      const li = list.querySelector(`[data-index="${index}"]`);
      // The same button again; at the top or bottom, the other arrow of the same voice.
      const other = { up: 'down', down: 'up' }[act];
      (li?.querySelector(`[data-act="${act}"]:not([disabled])`) || (other && li?.querySelector(`[data-act="${other}"]:not([disabled])`))
        || li?.querySelector('[data-act="change"]') || list.querySelector('[data-act="change"]'))?.focus();
    }
  }

  let latest = 0;
  async function refresh() {
    const mine = ++latest;
    const settings = getSettings();
    const found = await pickerEntries(settings, { models: models(), lists: { ...(await loadLists(settings)), ...lists() } });
    if (mine !== latest) return; // a later refresh has newer settings
    ({ entries, left } = found);
    render();
  }

  function store(next, message, focus) {
    save(next);
    render(focus);
    say(message);
  }

  async function choose(index) {
    const settings = getSettings();
    const current = settings.fallbacks?.[index];
    const channel = previewChannel(); // only while the dialog is open
    const { done, picker } = openVoicePickerDialog(doc, {
      title: `Choose the ${ORDINALS[index]}`, doneLabel: 'Use this voice',
      entries, chosen: current ? targetKey(current) : '', prefs: previewPrefs(settings), note: leftNote(left),
      onPreview: channel.play, onStopPreview: channel.stop,
    });
    const off = channel.onEnded(() => picker.previewEnded());
    const entry = await done;
    off();
    channel.stop();
    channel.close();
    if (!entry) return render([index, 'change']);
    const placed = placeFallback(getSettings(), index, entry.target);
    if (placed.error) {
      render([index, 'change']);
      return say(placed.error);
    }
    const at = Math.min(index, placed.list.length - 1);
    store(placed.list, `${entry.group} · ${entry.name} is now the ${ORDINALS[at]}.`, [at, 'change']);
  }

  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-act]');
    if (!button) return;
    const index = Number(button.closest('[data-index]').dataset.index);
    const settings = getSettings();
    const rows = chainRows(settings, entries);
    const row = rows.find((r) => r.kind !== 'main' && r.index === index);
    const act = button.dataset.act;
    if (act === 'up' || act === 'down') {
      const to = index + (act === 'up' ? -1 : 1);
      store(moveFallback(settings.fallbacks, index, act === 'up' ? -1 : 1), `${row.name} is now the ${ORDINALS[to]}.`, [to, act]);
    } else if (act === 'remove') {
      const next = removeFallback(settings.fallbacks, index);
      store(next, `${row.name} removed.${next.length ? '' : ' No fallbacks now: if the main voice fails, reading stops.'}`, [Math.min(index, next.length), 'change']);
    } else {
      choose(index);
    }
  });

  refresh();
  return { refresh };
}
