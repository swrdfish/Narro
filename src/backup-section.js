// The settings page's backups section, as a section a settings page mounts (see backupsSection
// below): download and restore a backup of preferences (and saved servers, if chosen), Chrome sync
// of preferences, and a passphrase-encrypted file of API keys.
//
// The least sensitive choice is always the default: saved servers are left out of backups and of
// sync until chosen, sync is off until turned on (Chrome sync isn't read or written until then), and
// keys go only in a file of their own, encrypted, when asked for. Keys, usage and the pages read are
// never in a backup or in sync (preferences.js).
//
// The section builds its own markup inside the empty panel it's given and touches nothing else on
// the page. Settings change only through backup.js, pref-sync.js and key-export.js, each of which
// changes only its own settings, with the keys that go with them, in one hold of the key vault
// (settings.js updateSettingsAndKeys); so an edit made meanwhile on the page, or anywhere else, stays.

import { ENGINES } from './settings.js';
import { createEngineAccess } from './engine-choice.js';
import { PASSPHRASE_MIN_LENGTH } from './secrets.js';
import {
  createBackup, backupText, backupFileName, parseBackup, restoreBackup, looserInBackup, BackupError, MAX_BACKUP_BYTES,
} from './backup.js';
import {
  syncStatus, enableSync, disableSync, reconcile, SyncError, SYNC_STATE_KEY,
} from './pref-sync.js';
import {
  exportKeys, keysFileName, readKeys, importKeys, KeyFileError, KEYS_FORMAT,
} from './key-export.js';
import {
  h, idPrefix, addSectionStyles, downloadFile, say, secretField, forget, busy, plural, and, listeners,
} from './section-kit.js';

const MAX_KEYS_FILE_BYTES = 1024 * 1024;

const dateText = (iso) => {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
};
const timeText = (time) => new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
// 'http://192.168.1.5/*' → '192.168.1.5'
const hostOf = (origin) => {
  try {
    return new URL(origin.replace(/\/\*$/, '/')).host;
  } catch {
    return origin;
  }
};
const engineName = (engine) => (Object.hasOwn(ENGINES, engine) ? ENGINES[engine].label : engine);
const accessLabel = ({ engine, origins }) => (engine === 'localServer'
  ? `Allow access to ${and(origins.map(hostOf))}`
  : `Allow access to ${engineName(engine)}`);
const accessWords = (needs) => (needs.engine === 'localServer'
  ? `Narro needs your permission to reach ${and(needs.origins.map(hostOf))} before it uses that server.`
  : `Narro keeps the voice it was using until you allow access to ${engineName(needs.engine)}.`);

// What a backup would let Narro spend without asking on this computer (backup.js looserInBackup),
// said as the person would turn it on: each waits for the box under the preview.
const LOOSER_WORDS = {
  'previews.autoPaid': () => 'paid voices playing previews by themselves',
  'previews.autoUnknown': () => 'servers of unknown cost playing previews by themselves',
  'fallbackPrefs.askPaid': () => 'backup voices that cost money reading without asking first',
  fallbacks: () => 'new backup voices that may cost money, reading without asking first',
  'budget.monthlyLimit': (value) => (value === 0 ? 'no monthly spending limit' : `a higher monthly spending limit ($${value.toFixed(2)})`),
  'budget.whenReached': () => 'only a warning when the spending limit is reached',
};

const SYNC_ERRORS = {
  'newer-version': 'Another computer synced these with a newer Narro. Update Narro here to keep syncing.',
  quota: 'Chrome sync refused the last change (too large, or too many changes at once). Narro tries again shortly.',
  unavailable: "Chrome sync isn't available right now. Narro tries again shortly.",
  settings: "Narro couldn't save the synced preferences on this computer. It tries again shortly.",
};

/**
 * Builds the section in `panel`.
 *
 * @param {HTMLElement} panel  An empty element the settings page made for the section.
 * @param {{ getSettings: () => Promise<object>, updateSettings: (change: Function) => Promise<void>,
 *   setStatus?: (text: string, isError?: boolean) => void }} context  From the settings page
 *   (settings-sections.js).
 * @param {object} [deps]  Chrome's parts, for tests: { local, sync, session, onChanged, permissions,
 *   download, version, now, locks, keyFileIterations, engineAccess }.
 * @returns {{ ready: Promise<void>, destroy: () => void }}
 */
export function mountBackups(panel, context, deps = {}) {
  const chrome = globalThis.chrome;
  const doc = panel.ownerDocument;
  const {
    local = chrome?.storage?.local, sync = chrome?.storage?.sync, session = chrome?.storage?.session,
    onChanged = chrome?.storage?.onChanged, permissions = chrome?.permissions,
    download = (name, text, type) => downloadFile(doc, name, text, type),
    version = chrome?.runtime?.getManifest?.().version ?? '', now = Date.now, locks,
    keyFileIterations, // tests only: fewer rounds than a real keys file's
    // The voice engine is chosen, and access to a server asked for, as everywhere else: engine-choice.js,
    // over the locks every page and the service worker share.
    engineAccess = createEngineAccess({
      permissions, session, getSettings: context.getSettings, updateSettings: context.updateSettings, ...(locks ? { locks } : {}),
    }),
  } = deps;
  const withLocks = locks ? { locks } : {};
  const p = idPrefix(panel);
  const id = (name) => `${p}-${name}`;
  const x = (tag, attributes, ...children) => h(doc, tag, attributes, ...children);
  const hasAccess = (origins) => Promise.resolve(permissions?.contains({ origins })).then((granted) => granted === true, () => false);

  addSectionStyles(doc);
  panel.classList.add('data-section');

  // --- Markup ----------------------------------------------------------------------------------

  const el = {};
  const keep = (name, node) => {
    el[name] = node;
    return node;
  };
  const check = (name, label, sub) => x('label', { class: 'check-row' },
    keep(name, x('input', { type: 'checkbox', id: id(name) })),
    x('span', {}, label, sub ? x('span', { class: 'ds-sub' }, sub) : null));
  const status = (name, attributes = {}) => keep(name, x('p', { class: 'ds-status', role: 'status', id: id(name), ...attributes }));
  const error = (name) => keep(name, x('p', { class: 'ds-error', id: id(name), role: 'alert' }));
  const pass = secretField(doc, { id: id('keys-pass'), label: 'Passphrase for this file', autocomplete: 'new-password', describedBy: `${id('keys-hint')} ${id('export-error')}` });
  const pass2 = secretField(doc, { id: id('keys-pass2'), label: 'Type it again', autocomplete: 'new-password', describedBy: id('export-error') });
  const importPass = secretField(doc, { id: id('import-pass'), label: 'Its passphrase', describedBy: id('import-error') });
  el.pass = pass.input;
  el.pass2 = pass2.input;
  el.importPass = importPass.input;

  panel.replaceChildren(
    x('header', { class: 'panel-head ds-head' },
      x('h2', { id: id('title') }, 'Backups and sync'),
      x('p', { class: 'lead note' }, 'Your preferences in a file, or kept in step by Chrome sync. API keys never go in either: only in a file of their own, encrypted with a passphrase, if you ask for one.')),

    x('div', { class: 'group ds-group', role: 'group', 'aria-labelledby': id('download-title') },
      x('h3', { id: id('download-title') }, 'Download a backup'),
      x('p', { class: 'note' }, 'A file of your preferences: voices, models, speed, reading options and spending limit. Never API keys, the pages you\'ve read, or usage.'),
      check('backupServers', 'Include saved servers', 'Names, addresses, models and voice lists. No keys, and no user name, password or token in an address.'),
      x('div', { class: 'ds-buttons' }, keep('backupDownload', x('button', { type: 'button', class: 'primary', 'data-action': 'backup' }, 'Download backup'))),
      status('backupStatus', { class: 'note' })),

    x('div', { class: 'group ds-group', role: 'group', 'aria-labelledby': id('restore-title') },
      x('h3', { id: id('restore-title') }, 'Restore'),
      keep('drop', x('div', { class: 'ds-drop' },
        keep('file', x('input', { type: 'file', id: id('restore-file'), accept: '.json,application/json', class: 'ds-file' })),
        x('label', { for: id('restore-file'), class: 'ds-drop-label' }, 'Drop a Narro backup here, or ', x('span', { class: 'ds-link' }, 'choose a file')),
        x('span', { class: 'ds-sub' }, 'Nothing changes until you\'ve seen what it holds and pressed Restore.'))),
      error('restoreError'),
      keep('preview', x('div', { class: 'ds-panel', role: 'group', 'aria-labelledby': id('preview-title'), hidden: true },
        keep('previewTitle', x('p', { class: 'ds-panel-title', id: id('preview-title'), tabindex: '-1' })),
        keep('previewText', x('p', { class: 'note' })),
        x('label', { class: 'check-row' }, keep('restorePreferences', x('input', { type: 'checkbox', id: id('restore-preferences') })),
          keep('restorePreferencesLabel', x('span', {}, 'Preferences'))),
        keep('restoreServersRow', x('label', { class: 'check-row' }, keep('restoreServers', x('input', { type: 'checkbox', id: id('restore-servers') })),
          x('span', {}, keep('restoreServersLabel', x('span', {}, 'Saved servers')),
            x('span', { class: 'ds-sub' }, 'Each replaces the same saved server here, if there is one; the others are added. A server whose address changed keeps no key.')))),
        keep('restoreLooserRow', x('label', { class: 'check-row', hidden: true },
          keep('restoreLooser', x('input', { type: 'checkbox', id: id('restore-looser') })),
          x('span', {}, keep('restoreLooserLabel', x('span', {})),
            x('span', { class: 'ds-sub' }, 'Left unticked, these stay as they are on this computer, and the rest is restored.')))),
        x('div', { class: 'ds-buttons' },
          keep('restoreConfirm', x('button', { type: 'button', class: 'primary', 'data-action': 'restore' }, 'Restore')),
          keep('restoreCancel', x('button', { type: 'button', class: 'secondary' }, 'Cancel'))))),
      status('restoreStatus'),
      keep('restoreAccess', x('button', { type: 'button', class: 'secondary ds-access', hidden: true }))),

    x('div', { class: 'group ds-group', role: 'group', 'aria-labelledby': id('sync-title') },
      x('h3', { id: id('sync-title') }, 'Chrome sync'),
      x('label', { class: 'switch-row' }, 'Sync preferences with Chrome ',
        keep('syncOn', x('input', { type: 'checkbox', role: 'switch', id: id('sync-on'), 'aria-describedby': id('sync-help') }))),
      x('p', { class: 'note', id: id('sync-help') }, 'Voices, models, speed and reading options follow you to every computer signed in to Chrome with sync on. Never API keys, usage, the pages you\'ve read, the voice in use on each computer, or the spending limit.'),
      keep('syncServersRow', x('label', { class: 'switch-row', hidden: true }, 'Also sync saved servers ',
        keep('syncServers', x('input', { type: 'checkbox', role: 'switch', id: id('sync-servers'), 'aria-describedby': id('sync-servers-help') })))),
      keep('syncServersHelp', x('p', { class: 'note', id: id('sync-servers-help'), hidden: true }, 'On this computer only. Addresses, names and models; never their keys. A server whose address changes elsewhere keeps no key here.')),
      keep('choose', x('div', { class: 'ds-panel', role: 'group', 'aria-labelledby': id('choose-title'), hidden: true },
        x('p', { class: 'ds-panel-title', id: id('choose-title') }, 'Preferences are already synced from another computer'),
        keep('chooseText', x('p', { class: 'note' })),
        x('div', { class: 'ds-buttons' },
          keep('take', x('button', { type: 'button', class: 'primary', 'data-action': 'sync-take' }, 'Use the synced ones')),
          keep('send', x('button', { type: 'button', class: 'secondary', 'data-action': 'sync-send' }, 'Keep this computer\'s')),
          keep('chooseCancel', x('button', { type: 'button', class: 'secondary' }, 'Cancel'))))),
      keep('offPanel', x('div', { class: 'ds-panel', role: 'group', 'aria-labelledby': id('off-title'), hidden: true },
        x('p', { class: 'ds-panel-title', id: id('off-title') }, 'Turn off sync on this computer?'),
        x('p', { class: 'note' }, 'Your preferences stay as they are here.'),
        check('forget', 'Also delete the synced copy from Chrome', 'Other computers that still sync will send theirs again.'),
        x('div', { class: 'ds-buttons' },
          keep('offConfirm', x('button', { type: 'button', class: 'primary', 'data-action': 'sync-off' }, 'Turn off sync')),
          keep('offCancel', x('button', { type: 'button', class: 'secondary' }, 'Cancel'))))),
      status('syncStatus'),
      keep('syncAccess', x('button', { type: 'button', class: 'secondary ds-access', hidden: true }))),

    keep('keysFile', x('details', { class: 'group ds-group ds-keys' },
      x('summary', {}, x('h3', {}, 'API keys file')),
      x('p', { class: 'note' }, 'Your API keys in a file of their own, encrypted with a passphrase you choose, for moving them to another computer. Anyone with the file and the passphrase can use your keys. Narro can\'t recover a forgotten passphrase.'),
      x('div', { class: 'ds-sub-group', role: 'group', 'aria-labelledby': id('export-title') },
        x('h4', { id: id('export-title') }, 'Export'),
        check('keysServers', 'Include saved servers\' keys', 'Each with the address it was entered for; it goes only to a server at that address.'),
        pass.field, pass2.field,
        x('p', { class: 'note', id: id('keys-hint') }, `At least ${PASSPHRASE_MIN_LENGTH} characters. Narro can't recover it.`),
        error('exportError'),
        x('div', { class: 'ds-buttons' }, keep('exportButton', x('button', { type: 'button', class: 'primary', 'data-action': 'keys-export' }, 'Download encrypted keys'))),
        status('exportStatus', { class: 'note' })),
      x('div', { class: 'ds-sub-group', role: 'group', 'aria-labelledby': id('import-title') },
        x('h4', { id: id('import-title') }, 'Import'),
        x('div', { class: 'field' }, x('label', { for: id('keys-file') }, 'Keys file'),
          keep('keysFileInput', x('input', { type: 'file', id: id('keys-file'), accept: '.json,application/json' }))),
        importPass.field,
        error('importError'),
        x('div', { class: 'ds-buttons' }, keep('importButton', x('button', { type: 'button', class: 'secondary', 'data-action': 'keys-import' }, 'Import keys'))),
        status('importStatus', { class: 'note' })))),
  );

  let preview = null;
  const pendingAccess = { restore: null, sync: null };
  let wantServers = false; // the servers choice behind a 'choose' question
  let destroyed = false;
  const events = listeners();
  const { on } = events;
  const failed = (what) => (problem) => context.setStatus?.(`${what}: ${problem?.message ?? problem}`, true);

  // --- Download a backup ------------------------------------------------------------------------

  on(el.backupDownload, 'click', () => busy(el.backupDownload, async () => {
    try {
      const at = now();
      const { backup, notes } = createBackup(await context.getSettings(), { servers: el.backupServers.checked, now: at, version });
      download(backupFileName(at), backupText(backup), 'application/json');
      const parts = [plural(Object.keys(backup.preferences).length, 'preference')];
      if (backup.servers) parts.push(plural(backup.servers.profiles.length, 'saved server'));
      say(el.backupStatus, `Downloaded a backup of ${and(parts)}.${notes.length ? ` ${notes.join(' ')}` : ''}`);
    } catch (problem) {
      say(el.backupStatus, `Narro couldn't make a backup (${problem?.message ?? problem}).`, true);
    }
  }));

  // --- Restore ----------------------------------------------------------------------------------

  function clearPreview() {
    preview = null;
    el.preview.hidden = true;
    el.file.value = '';
  }

  async function readBackup(file) {
    say(el.restoreError, '');
    say(el.restoreStatus, '');
    showAccess(el.restoreAccess, 'restore', null);
    clearPreview();
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new BackupError('too-large', 'This file is too large to be a Narro backup.');
      const text = await file.text();
      let format;
      try {
        format = JSON.parse(text)?.format;
      } catch {} // parseBackup says what's wrong with it
      if (format === KEYS_FORMAT) throw new BackupError('keys-file', 'This is a file of API keys, not a backup. Import it under API keys file, below.');
      preview = parseBackup(text);
    } catch (problem) {
      say(el.restoreError, problem instanceof BackupError ? problem.message : "This file can't be read.");
      return;
    }
    const made = dateText(preview.createdAt);
    el.previewTitle.textContent = made ? `Backup from ${made}` : 'Backup';
    const holds = [plural(preview.counts.preferences, 'preference')];
    if (preview.counts.servers) holds.push(plural(preview.counts.servers, 'saved server'));
    el.previewText.textContent = `It holds ${and(holds)}${preview.narro ? `, from Narro ${preview.narro}` : ''}.`
      + (preview.skipped ? ` ${plural(preview.skipped, 'value')} that this version can't use will be left out.` : '');
    el.restorePreferences.checked = preview.counts.preferences > 0;
    el.restorePreferences.disabled = preview.counts.preferences === 0;
    el.restorePreferencesLabel.textContent = `Preferences (${preview.counts.preferences})`;
    el.restoreServersRow.hidden = !preview.counts.servers;
    el.restoreServers.checked = false; // saved servers only when chosen
    el.restoreServersLabel.textContent = `Saved servers (${preview.counts.servers})`;
    el.restoreLooser.checked = false; // spending more is never agreed for the person
    settingsNow = await context.getSettings().catch(() => null);
    updateRestoreButton();
    el.preview.hidden = false;
    el.previewTitle.focus();
  }

  let settingsNow = null; // the settings as the preview was shown, to say what would spend more
  let looser = [];

  function updateRestoreButton() {
    el.restoreConfirm.disabled = !(el.restorePreferences.checked || el.restoreServers.checked);
    // What this file would let Narro spend without asking here, with the parts chosen. Worked out
    // again at the restore itself, on the settings then (backup.js).
    const before = looser.join();
    looser = preview && settingsNow
      ? looserInBackup(preview, settingsNow, { preferences: el.restorePreferences.checked, servers: el.restoreServers.checked }) : [];
    el.restoreLooserRow.hidden = !looser.length;
    if (looser.join() !== before) el.restoreLooser.checked = false; // a yes is to what it listed
    el.restoreLooserLabel.textContent = looser.length
      ? `Also allow ${and(looser.map((path) => LOOSER_WORDS[path](preview.preferences[path])))}, as this backup has it` : '';
  }

  on(el.file, 'change', () => readBackup(el.file.files?.[0]));
  on(el.drop, 'dragover', (event) => {
    event.preventDefault();
    el.drop.classList.add('over');
  });
  on(el.drop, 'dragleave', () => el.drop.classList.remove('over'));
  on(el.drop, 'drop', (event) => {
    event.preventDefault();
    el.drop.classList.remove('over');
    readBackup(event.dataTransfer?.files?.[0]);
  });
  on(el.restorePreferences, 'change', updateRestoreButton);
  on(el.restoreServers, 'change', updateRestoreButton);
  on(el.restoreCancel, 'click', () => {
    clearPreview();
    el.file.focus();
  });
  on(el.restoreConfirm, 'click', () => busy(el.restoreConfirm, async () => {
    if (!preview) return;
    say(el.restoreError, '');
    let result;
    try {
      result = await restoreBackup(preview, {
        preferences: el.restorePreferences.checked, servers: el.restoreServers.checked, hasAccess,
        chooseEngine: async (engine, settings) => (await engineAccess.choose(engine, settings)).status,
        // Only what the box listed: anything else that would spend more by then is held back.
        allowLooser: !el.restoreLooserRow.hidden && el.restoreLooser.checked ? looser : [],
      });
    } catch (problem) {
      say(el.restoreError, problem instanceof BackupError ? problem.message : "Narro couldn't restore this backup. Nothing was changed.");
      return;
    }
    const parts = [];
    if (result.restored.preferences) parts.push(plural(result.restored.preferences, 'preference'));
    if (result.restored.servers) parts.push(plural(result.restored.servers, 'saved server'));
    const done = !result.written ? 'Nothing needed changing.' : `Restored ${and(parts)}.`;
    const keysNote = result.forgotten.length ? ` ${plural(result.forgotten.length, 'server key')} went with a server whose address changed.` : '';
    const heldNote = result.held?.length
      ? ` ${result.held.length === 1 ? 'One setting that would let Narro spend more without asking was kept as it is' : `${result.held.length} settings that would let Narro spend more without asking were kept as they are`} here.` : '';
    const leftNote = result.left
      ? ` ${result.left === 1 ? 'A backup voice on a saved server was' : `${result.left} backup voices on saved servers were`} left out, as saved servers weren't restored.` : '';
    say(el.restoreStatus, `${done}${heldNote}${leftNote}${keysNote}${result.needsAccess ? ` ${accessWords(result.needsAccess)}` : ''}`);
    clearPreview();
    showAccess(el.restoreAccess, 'restore', result.needsAccess);
    (result.needsAccess ? el.restoreAccess : el.file).focus();
  }));

  // --- Access to a voice's host, asked from a click ------------------------------------------------

  function showAccess(button, which, needs) {
    pendingAccess[which] = needs;
    button.hidden = !needs;
    if (needs) button.textContent = accessLabel(needs);
  }

  // Chrome asks only from a click. A voice the restore wanted is chosen as an engine card chooses it
  // (engine-choice.js choose: the latest choice anywhere wins, and the service worker applies it if
  // this page closes while Chrome asks); a server that moved under the voice in use only needs access
  // (ensure), which never changes the engine.
  async function askAccess(which, button, line) {
    const needs = pendingAccess[which];
    if (!needs) return;
    let answer;
    try {
      const settings = await context.getSettings();
      answer = needs.choose ? await engineAccess.choose(needs.engine, settings) : await engineAccess.ensure(needs.engine, settings);
    } catch (problem) {
      answer = { status: 'failed', error: problem };
    }
    if (answer.status === 'available' || answer.status === 'granted') {
      showAccess(button, which, null);
      say(line, !needs.choose ? 'Access given.' : `Access given. Narro now reads with ${engineName(needs.engine)}.`);
    } else if (answer.status === 'superseded') {
      showAccess(button, which, null);
      say(line, 'Another voice was chosen meanwhile, so Narro keeps that one.');
    } else if (answer.status === 'denied') {
      say(line, 'Access not given. Narro keeps the voice it was using.', true);
    } else {
      say(line, `Chrome couldn't ask for access (${answer.error?.message ?? 'unknown error'}).`, true);
    }
  }
  on(el.restoreAccess, 'click', () => askAccess('restore', el.restoreAccess, el.restoreStatus));
  on(el.syncAccess, 'click', () => askAccess('sync', el.syncAccess, el.syncStatus));

  // --- Chrome sync -------------------------------------------------------------------------------

  async function renderSync() {
    const state = await syncStatus(local);
    if (destroyed) return;
    el.syncOn.checked = state.enabled;
    el.syncServersRow.hidden = !state.enabled;
    el.syncServersHelp.hidden = !state.enabled;
    el.syncServers.checked = state.servers;
    const lines = [];
    if (state.enabled) lines.push(state.syncedAt ? `On. In step since ${timeText(state.syncedAt)}.` : 'On.');
    if (state.error) lines.push(SYNC_ERRORS[state.error] ?? SYNC_ERRORS.unavailable);
    if (state.held === 'unreadable') lines.push("Synced servers aren't taken here: Narro can't read your saved API keys, so it can't keep a key from going to an address it wasn't entered for. Reset your keys under API keys to take them.");
    if (state.left?.length) {
      const servers = state.left.includes('servers');
      const prefs = state.left.filter((path) => path !== 'servers').length;
      const parts = [servers ? 'saved servers' : '', prefs ? plural(prefs, 'preference') : ''].filter(Boolean);
      lines.push(`Left out of the synced copy, which would be too large: ${and(parts)}.`);
    }
    if (state.needsAccess) lines.push(accessWords(state.needsAccess));
    say(el.syncStatus, lines.join(' '), Boolean(state.error));
    showAccess(el.syncAccess, 'sync', state.needsAccess);
  }

  async function turnOn({ servers, prefer }) {
    say(el.syncStatus, '');
    try {
      await enableSync({ local, sync, prefer, servers, hasAccess, now: now(), ...withLocks });
      el.choose.hidden = true;
    } catch (problem) {
      if (problem instanceof SyncError && problem.code === 'choose') {
        wantServers = servers;
        const { count, servers: synced, at } = problem.synced;
        const what = [plural(count, 'preference')];
        if (synced) what.push(plural(synced, 'saved server'));
        el.chooseText.textContent = `The synced copy has ${and(what)}${at ? `, last changed ${timeText(at)}` : ''}. Choose which to keep on every computer.`;
        el.choose.hidden = false;
        el.take.focus();
        return;
      }
      el.choose.hidden = true;
      await renderSync();
      say(el.syncStatus, problem instanceof SyncError ? problem.message : "Narro couldn't turn on sync.", true);
      return;
    }
    await renderSync();
  }

  on(el.syncOn, 'change', () => {
    if (el.syncOn.checked) {
      el.syncOn.checked = false; // on once it is
      el.offPanel.hidden = true;
      busy(el.syncOn, () => turnOn({ servers: false })).catch(failed("Couldn't turn on sync"));
    } else {
      el.syncOn.checked = true; // off once confirmed
      el.choose.hidden = true;
      el.forget.checked = false;
      el.offPanel.hidden = false;
      el.offCancel.focus();
    }
  });
  on(el.take, 'click', () => busy(el.take, () => turnOn({ servers: wantServers, prefer: 'synced' })).catch(failed("Couldn't turn on sync")));
  on(el.send, 'click', () => busy(el.send, () => turnOn({ servers: wantServers, prefer: 'this-computer' })).catch(failed("Couldn't turn on sync")));
  on(el.chooseCancel, 'click', async () => {
    el.choose.hidden = true;
    await renderSync().catch(() => {});
    el.syncOn.focus();
  });
  on(el.offCancel, 'click', () => {
    el.offPanel.hidden = true;
    el.syncOn.focus();
  });
  on(el.offConfirm, 'click', () => busy(el.offConfirm, async () => {
    try {
      await disableSync({ local, sync, forget: el.forget.checked, ...withLocks });
      el.offPanel.hidden = true;
      await renderSync();
      say(el.syncStatus, el.forget.checked ? 'Sync is off, and the synced copy is deleted.' : 'Sync is off on this computer.');
      el.syncOn.focus();
    } catch {
      say(el.syncStatus, "Narro couldn't turn off sync. Try again.", true);
    }
  }));
  on(el.syncServers, 'change', () => {
    const servers = el.syncServers.checked;
    el.syncServers.checked = !servers; // changed once it is
    busy(el.syncServers, async () => {
      // In step first, so nothing waiting on either side is mistaken for a difference to choose over.
      await reconcile({ local, sync, hasAccess, now: now(), ...withLocks }).catch(() => {});
      await turnOn({ servers });
    }).catch(failed("Couldn't change what syncs"));
  });

  // --- The API keys file ---------------------------------------------------------------------------

  const keyError = (problem, fallback) => (problem instanceof KeyFileError ? problem.message : fallback);

  on(el.exportButton, 'click', () => busy(el.exportButton, async () => {
    say(el.exportError, '');
    say(el.exportStatus, '');
    if (el.pass.value !== el.pass2.value) {
      say(el.exportError, "The passphrases don't match.");
      el.pass2.focus();
      return;
    }
    let result;
    try {
      el.exportButton.textContent = 'Encrypting…';
      result = await exportKeys(el.pass.value, { servers: el.keysServers.checked, now: now(), ...(keyFileIterations ? { iterations: keyFileIterations } : {}) });
    } catch (problem) {
      say(el.exportError, keyError(problem, "Narro couldn't encrypt your keys."));
      if (problem?.code === 'weak-passphrase') el.pass.focus();
      return;
    } finally {
      el.exportButton.textContent = 'Download encrypted keys';
    }
    forget(el.pass, el.pass2);
    download(keysFileName(now()), `${JSON.stringify(result.file, null, 2)}\n`, 'application/json');
    const parts = [];
    if (result.counts.keys) parts.push(plural(result.counts.keys, 'API key'));
    if (result.counts.servers) parts.push(plural(result.counts.servers, 'server key'));
    say(el.exportStatus, `Downloaded ${and(parts)}, encrypted. Keep the file and its passphrase apart.`);
  }));

  on(el.importButton, 'click', () => busy(el.importButton, async () => {
    say(el.importError, '');
    say(el.importStatus, '');
    const file = el.keysFileInput.files?.[0];
    if (!file) {
      say(el.importError, 'Choose a keys file first.');
      el.keysFileInput.focus();
      return;
    }
    let result;
    try {
      el.importButton.textContent = 'Decrypting…';
      if (file.size > MAX_KEYS_FILE_BYTES) throw new KeyFileError('not-keys', "This file isn't a file of Narro's API keys.");
      result = await importKeys(await readKeys(await file.text(), el.importPass.value));
    } catch (problem) {
      say(el.importError, keyError(problem, "Narro couldn't import these keys. Nothing was changed."));
      if (problem?.code === 'wrong-passphrase') el.importPass.focus();
      return;
    } finally {
      el.importButton.textContent = 'Import keys';
    }
    forget(el.importPass);
    el.keysFileInput.value = '';
    const parts = [];
    if (result.keys) parts.push(plural(result.keys, 'API key'));
    if (result.servers) parts.push(plural(result.servers, 'server key'));
    const unmatched = result.unmatched
      ? ` ${plural(result.unmatched, 'server key')} had no saved server at the same address here, so ${result.unmatched === 1 ? 'it was' : 'they were'} left out.` : '';
    say(el.importStatus, `${parts.length ? `Imported ${and(parts)}.` : 'No keys were imported.'}${unmatched}`);
  }));

  // --- Following changes ---------------------------------------------------------------------------

  events.watch(onChanged, (changes, area) => {
    if (area === 'local' && SYNC_STATE_KEY in changes) renderSync().catch(() => {});
    // Settings changed elsewhere while a backup is shown: what it would spend more on is said anew.
    if (area === 'local' && 'settings' in changes && preview) {
      context.getSettings().then((now) => {
        if (destroyed || !preview) return;
        settingsNow = now;
        updateRestoreButton();
      }, () => {});
    }
  });

  return {
    ready: renderSync().catch(failed("Couldn't show Chrome sync")),
    destroy() {
      destroyed = true;
      events.off();
    },
  };
}

/** The section, as a settings page lists it (settings-sections.js EXTRA_SECTIONS). */
export const backupsSection = Object.freeze({
  id: 'backups',
  label: 'Backups & sync',
  icon: 'download',
  mount: (panel, context) => mountBackups(panel, context),
});
