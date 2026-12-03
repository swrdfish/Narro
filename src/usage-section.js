// The settings page's usage and spending section, as a section a settings page mounts (see
// usageSection below): what was generated and heard, what it cost, by day or month and by voice, and
// the optional monthly spending limit. Everything here is counted on this computer only (usage.js);
// this section reads it, downloads it as CSV, or deletes it.
//
// The section builds its own markup inside the empty panel it's given and touches nothing else on
// the page. It reads settings with context.getSettings and saves the limit with
// context.updateSettings, changing only the one limit setting edited: never the whole settings, so a
// change made anywhere else meanwhile (another tab, a restore, Chrome sync) stays.

import { loadUsage, clearUsage, USAGE_KEY } from './usage.js';
import {
  periodChoices, voiceChoices, usageView, limitView, limitFields, durationText, moneyText, dollarsText,
  usageCsv, csvFileName, ALL_VOICES, LAST_12_MONTHS,
} from './usage-view.js';
import { enhanceSelects } from './select.js';
import { hasFreeFallback } from './fallback.js';
import {
  h, idPrefix, addSectionStyles, downloadFile, listeners,
} from './section-kit.js';

const SVG = 'http://www.w3.org/2000/svg';
const MAX_LIMIT = 100_000;
const BUDGET_FIELDS = ['monthlyLimit', 'warnAt', 'whenReached'];

/**
 * Builds the section in `panel` and keeps it up to date as Narro counts.
 *
 * @param {HTMLElement} panel  An empty element the settings page made for the section.
 * @param {{ getSettings: () => Promise<object>, updateSettings: (change: (settings: object) => void) => Promise<void>,
 *   setStatus?: (text: string, isError?: boolean) => void }} context  From the settings page.
 * @param {object} [deps]  Chrome's parts, for tests: { local, onChanged, download, now, locks, styled }.
 * @returns {{ ready: Promise<void>, refresh: () => Promise<void>, destroy: () => void }}
 */
export function mountUsage(panel, context, deps = {}) {
  const chrome = globalThis.chrome;
  const doc = panel.ownerDocument;
  const {
    local = chrome?.storage?.local, onChanged = chrome?.storage?.onChanged,
    download = (name, text, type) => downloadFile(doc, name, text, type), now = Date.now, locks,
    styled = true,
  } = deps;
  const usageLocks = locks ? { locks } : {};
  const { Option } = doc.defaultView;
  const p = idPrefix(panel);
  const id = (name) => `${p}-${name}`;
  const x = (tag, attributes, ...children) => h(doc, tag, attributes, ...children);

  addSectionStyles(doc);
  panel.classList.add('data-section');

  // --- Markup ----------------------------------------------------------------------------------

  const el = {};
  const keep = (name, node) => {
    el[name] = node;
    return node;
  };
  const field = (label, control) => x('label', { class: 'field' }, x('span', {}, label), control);

  panel.replaceChildren(
    x('header', { class: 'panel-head ds-head' },
      x('h2', { id: id('title') }, 'Usage and spending'),
      x('p', { class: 'lead note' }, 'Counted on this computer only, never synced or put in backups. Spending is estimated from each provider\'s published prices; their bill is the final word.')),

    x('div', { class: 'group ds-group' },
      x('div', { class: 'ds-filters' },
        field('Period', keep('period', x('select', { id: id('period') }))),
        field('Voice', keep('voice', x('select', { id: id('voice') })))),
      keep('empty', x('p', { class: 'ds-empty', hidden: true }, 'Nothing counted for this period yet. Usage appears here once Narro has read aloud.')),
      keep('results', x('div', { class: 'ds-results' },
        x('dl', { class: 'ds-kpis' },
          ...[['spend', 'Estimated spend'], ['generated', 'Generated'], ['heard', 'Heard'], ['clips', 'Clips']].map(([name, label]) => x('div', {},
            x('dt', {}, label),
            keep(name, x('dd', { class: 'ds-value', 'data-figure': name })),
            keep(`${name}Sub`, x('dd', { class: 'ds-sub' }))))),
        keep('costNotes', x('p', { class: 'note ds-cost-notes', hidden: true })),
        x('figure', { class: 'ds-chart' },
          keep('chartTitle', x('figcaption', { id: id('chart-title') })),
          x('ul', { class: 'ds-legend', 'aria-label': 'Legend' },
            x('li', { class: 'ds-key ds-key-generated' }, 'Generated: audio made for you'),
            x('li', { class: 'ds-key ds-key-heard' }, 'Heard: audio played')),
          keep('plot', x('div', { class: 'ds-plot', role: 'group', 'aria-labelledby': id('chart-title'), 'aria-describedby': id('chart-help') })),
          x('p', { class: 'sr-only', id: id('chart-help') }, 'Use the arrow keys to move between bars. The same figures are in the table.'),
          keep('readout', x('p', { class: 'ds-readout', 'aria-hidden': 'true' })),
          keep('tableToggle', x('button', { type: 'button', class: 'link-button ds-toggle', 'aria-expanded': 'false', 'aria-controls': id('table-wrap') }, 'Show as a table')),
          keep('tableWrap', x('div', { class: 'ds-table-wrap', id: id('table-wrap'), hidden: true },
            keep('table', x('table', { class: 'ds-table', 'data-table': 'series' },
              keep('tableCaption', x('caption', { class: 'sr-only' })),
              x('thead', {}, x('tr', {},
                keep('tableWhen', x('th', { scope: 'col' }, 'Day')), x('th', { scope: 'col' }, 'Generated'), x('th', { scope: 'col' }, 'Heard'), x('th', { scope: 'col' }, 'Spend'))),
              x('tbody')))))),
        x('div', { class: 'ds-table-wrap' },
          keep('voices', x('table', { class: 'ds-table', 'data-table': 'voices' },
            x('caption', {}, 'By voice'),
            x('thead', {}, x('tr', {}, x('th', { scope: 'col' }, 'Voice'), x('th', { scope: 'col' }, 'Generated'), x('th', { scope: 'col' }, 'Heard'), x('th', { scope: 'col' }, 'Spend'))),
            x('tbody')))))),
      x('div', { class: 'ds-buttons' },
        keep('csv', x('button', { type: 'button', class: 'secondary', 'data-action': 'csv' }, 'Download CSV')),
        keep('reset', x('button', { type: 'button', class: 'secondary', 'data-action': 'reset', 'aria-expanded': 'false', 'aria-controls': id('reset-panel') }, 'Reset usage…'))),
      keep('resetPanel', x('div', { class: 'ds-panel', id: id('reset-panel'), role: 'group', 'aria-labelledby': id('reset-title'), hidden: true },
        x('p', { class: 'ds-panel-title', id: id('reset-title') }, 'Delete all usage counts?'),
        x('p', { class: 'note' }, 'Every count and estimated cost Narro has kept on this computer is deleted, for every month. Your spending limit stays. This can\'t be undone.'),
        x('div', { class: 'ds-buttons' },
          keep('resetConfirm', x('button', { type: 'button', class: 'danger', 'data-action': 'reset-confirm' }, 'Delete usage counts')),
          keep('resetCancel', x('button', { type: 'button', class: 'secondary' }, 'Cancel'))))),
    ),

    x('div', { class: 'group ds-group', role: 'group', 'aria-labelledby': id('limit-title') },
      x('h3', { id: id('limit-title') }, 'Monthly spending limit'),
      x('p', { class: 'note', id: id('limit-help') }, 'Off unless you set one. It counts this calendar month\'s estimated spend on cloud voices with a known price. Set to stop or switch, it also holds back your servers unless you\'ve marked them Free under Voices, as Narro can\'t price them.'),
      x('div', { class: 'ds-row' },
        field('Limit a month', x('span', { class: 'ds-money' }, keep('amount', x('input', {
          id: id('limit-amount'), type: 'number', inputmode: 'decimal', min: '0', max: String(MAX_LIMIT), step: '0.5', placeholder: 'No limit',
          'aria-describedby': `${id('limit-help')} ${id('limit-error')}`,
        })))),
        field('When it\'s reached', keep('action', x('select', { id: id('limit-action') },
          x('option', { value: 'warn' }, 'Only warn me'), x('option', { value: 'stop' }, 'Stop paid voices'),
          x('option', { value: 'fallback' }, 'Switch to a free fallback voice'))))),
      keep('actionNote', x('p', { class: 'note', id: id('limit-action-note'), hidden: true })),
      field('Warn me at', keep('warn', x('select', { id: id('limit-warn') },
        x('option', { value: '0.5' }, 'Half the limit'), x('option', { value: '0.8' }, '80% of the limit'),
        x('option', { value: '0.9' }, '90% of the limit'), x('option', { value: '1' }, 'Only when it\'s reached')))),
      keep('meter', x('div', {
        class: 'ds-meter', role: 'meter', 'aria-labelledby': id('limit-title'), 'aria-valuemin': '0', 'aria-valuemax': '100', hidden: true,
      }, x('i'))),
      keep('limitText', x('p', { class: 'ds-status', 'data-limit-text': '' })),
      keep('limitError', x('p', { class: 'ds-error', id: id('limit-error'), role: 'alert' }))),

    keep('status', x('p', { class: 'sr-only', role: 'status', 'aria-live': 'polite' })),
  );
  if (styled) enhanceSelects(panel);

  // --- Data ------------------------------------------------------------------------------------

  let store = { days: {} };
  let settings = {};
  let view = null;
  let active = -1; // the chart column shown in the readout
  let timer = null;
  let destroyed = false;
  const events = listeners();

  async function refresh() {
    const [usage, current] = await Promise.all([loadUsage(local), context.getSettings()]);
    store = usage;
    settings = current ?? {};
    if (!destroyed) render();
  }

  // Shown on the page's status line: the section stays as it was.
  const failed = (what) => (error) => context.setStatus?.(`${what}: ${error?.message ?? error}`, true);

  // --- Drawing ---------------------------------------------------------------------------------

  function setOptions(select, choices, wanted) {
    const values = choices.map((choice) => choice.value);
    const current = values.includes(wanted) ? wanted : values[0];
    const same = select.options.length === choices.length
      && choices.every((choice, i) => select.options[i].value === choice.value && select.options[i].text === choice.label);
    if (!same) select.replaceChildren(...choices.map((choice) => new Option(choice.label, choice.value)));
    select.value = current; // always, so the styled dropdown shows it too
    return current;
  }

  function render() {
    const at = now();
    const period = setOptions(el.period, periodChoices(store, at), el.period.value);
    const voice = setOptions(el.voice, voiceChoices(store), el.voice.value || ALL_VOICES);
    view = usageView(store, { period, voice, now: at });
    el.empty.hidden = !view.empty;
    el.results.hidden = view.empty;
    el.csv.disabled = view.empty;
    renderFigures();
    renderChart(period);
    renderVoices();
    renderLimit(at);
  }

  function renderFigures() {
    const { totals } = view;
    const spent = totals.spending;
    el.spend.textContent = moneyText(spent.micros);
    el.spendSub.textContent = !spent.complete ? 'Some voices have no known price'
      : spent.estimated ? 'Some at an estimated price' : 'At published prices';
    el.generated.textContent = durationText(totals.generatedMs);
    el.generatedSub.textContent = totals.lostMs > 0 ? `plus ${durationText(totals.lostMs)} made on retries` : 'Audio made for you';
    el.heard.textContent = durationText(totals.heardMs);
    el.heardSub.textContent = totals.generatedMs > 0
      ? `${Math.round((totals.heardMs / totals.generatedMs) * 100)}% of what was generated`
      : 'Audio played';
    el.clips.textContent = totals.clips.toLocaleString('en-US');
    el.clipsSub.textContent = totals.failed ? `${totals.failed.toLocaleString('en-US')} failed` : 'None failed';

    const byKey = Object.fromEntries(view.voices.map((voice) => [voice.key, voice]));
    const named = (keys) => keys.map((key) => byKey[key]?.label ?? key).join(', ');
    const notes = [];
    if (spent.unpriced.length) notes.push(`Not in the spend: ${named(spent.unpriced)}, with no known price (${durationText(spent.unpricedMs)}).`);
    if (spent.servers.length) notes.push(`Your own servers aren't priced: ${durationText(spent.serversMs)} made.`);
    if (spent.estimated) notes.push('Some prices are estimates, until the provider publishes one.');
    el.costNotes.textContent = notes.join(' ');
    el.costNotes.hidden = !notes.length;
  }

  // A round step for the time axis, so it reads 0, 15 min, 30 min rather than 0, 13 min, 26 min.
  const STEPS = [10, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18000, 36000, 72000, 180000].map((s) => s * 1000);
  function axisFor(maxMs) {
    const step = STEPS.find((s) => maxMs / s <= 3) ?? STEPS[STEPS.length - 1] * Math.ceil(maxMs / (STEPS[STEPS.length - 1] * 3));
    return { step, top: Math.max(step, Math.ceil(maxMs / step) * step) };
  }

  const svg = (name, attributes = {}) => {
    const node = doc.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    return node;
  };
  // A bar with its data end rounded, anchored to the baseline.
  function barPath(left, width, top, base) {
    const r = Math.min(2, width / 2, (base - top) / 2);
    return `M${left},${base}V${top + r}Q${left},${top} ${left + r},${top}H${left + width - r}Q${left + width},${top} ${left + width},${top + r}V${base}Z`;
  }

  const pointText = (point) => `${point.longLabel}: generated ${durationText(point.generatedMs)}, heard ${durationText(point.heardMs)}, spend ${moneyText(point.micros)}`;

  // The chart is drawn at the width it's shown at (one unit a pixel), so its text stays the page's size
  // in a narrow page and a wide one alike.
  let drawnWidth = 0;
  const chartWidth = () => Math.round(Math.max(280, Math.min(720, el.plot.clientWidth || 328)));

  function renderChart(period) {
    const byMonth = period === LAST_12_MONTHS;
    const points = view.series;
    el.chartTitle.textContent = byMonth ? 'Generated and heard, by month' : 'Generated and heard, by day';
    el.tableWhen.textContent = byMonth ? 'Month' : 'Day';
    el.tableCaption.textContent = el.chartTitle.textContent;

    const W = chartWidth();
    drawnWidth = W;
    const H = 140;
    const left = 44;
    const right = 2;
    const top = 6;
    const bottom = 18;
    const plotW = W - left - right;
    const base = H - bottom;
    const maxMs = Math.max(0, ...points.map((point) => Math.max(point.generatedMs, point.heardMs)));
    const { step, top: topMs } = axisFor(maxMs || 60_000);
    const y = (ms) => base - (ms / topMs) * (base - top);

    const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, focusable: 'false' });
    const grid = svg('g', { 'aria-hidden': 'true' });
    for (let ms = step; ms <= topMs + 1; ms += step) {
      grid.append(svg('line', { class: 'ds-gridline', x1: left, x2: W - right, y1: y(ms), y2: y(ms) }));
      const label = svg('text', { x: left - 6, y: y(ms) + 3, 'text-anchor': 'end' });
      label.textContent = durationText(ms);
      grid.append(label);
    }
    const zero = svg('text', { x: left - 6, y: base + 3, 'text-anchor': 'end' });
    zero.textContent = '0';
    grid.append(zero, svg('line', { class: 'ds-baseline', x1: left, x2: W - right, y1: base, y2: base }));
    chart.append(grid);

    const slots = Math.max(view.slots, points.length, 1);
    const slot = plotW / slots;
    const gap = 2; // the surface gap between a day's two bars
    const barW = Math.max(1.5, Math.min(12, (slot - gap - Math.max(2, slot * 0.25)) / 2));
    const columns = [];
    points.forEach((point, i) => {
      const x0 = left + i * slot;
      const mid = x0 + slot / 2;
      const col = svg('g', { class: 'ds-col', role: 'img', tabindex: -1, 'aria-label': pointText(point), 'data-key': point.key });
      col.append(svg('rect', { class: 'ds-hit', x: x0, y: top, width: slot, height: base - top + bottom, rx: 3 }));
      for (const [name, cls, at] of [['generatedMs', 'ds-bar-generated', mid - gap / 2 - barW], ['heardMs', 'ds-bar-heard', mid + gap / 2]]) {
        const ms = point[name];
        if (!ms) continue;
        const tall = Math.max(1, base - y(ms)); // a little use still shows
        col.append(svg('path', { class: cls, d: barPath(at, barW, base - tall, base) }));
      }
      col.addEventListener('pointerenter', () => show(i, false));
      col.addEventListener('focus', () => show(i, false));
      columns.push(col);
      chart.append(col);
    });
    // Every month; every seventh day (1, 8, 15, 22, 29), so labels never collide; days to come too.
    for (let i = 0; i < slots; i += byMonth ? 1 : 7) {
      const label = svg('text', { x: left + (i + 0.5) * slot, y: H - 4, 'text-anchor': 'middle', 'aria-hidden': 'true' });
      label.textContent = points[i]?.label ?? String(i + 1);
      grid.append(label);
    }
    chart.addEventListener('pointerleave', () => {
      if (!chart.contains(doc.activeElement)) show(-1, false);
    });
    chart.addEventListener('focusout', (event) => {
      if (!chart.contains(event.relatedTarget)) show(-1, false);
    });
    chart.addEventListener('keydown', (event) => {
      const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 };
      let next = null;
      if (event.key in moves) next = Math.min(columns.length - 1, Math.max(0, active + moves[event.key]));
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = columns.length - 1;
      if (next === null) return;
      event.preventDefault();
      show(next, true);
    });

    // One column takes focus from Tab: today, or the last with any use.
    let entry = points.length - 1;
    for (let i = points.length - 1; i >= 0; i--) {
      if (points[i].generatedMs || points[i].heardMs) {
        entry = i;
        break;
      }
    }
    if (columns[entry]) columns[entry].setAttribute('tabindex', '0');

    function show(i, focus) {
      columns[active]?.classList.remove('active');
      active = i;
      const column = columns[i];
      if (!column) {
        el.readout.textContent = '';
        return;
      }
      for (const other of columns) other.setAttribute('tabindex', other === column ? '0' : '-1');
      column.classList.add('active');
      if (focus) column.focus();
      const point = points[i];
      el.readout.replaceChildren(x('b', {}, point.longLabel), ` · Generated ${durationText(point.generatedMs)} · Heard ${durationText(point.heardMs)} · ${moneyText(point.micros)}`);
    }

    active = -1;
    el.readout.textContent = '';
    el.plot.replaceChildren(chart);

    // The same figures as a table, for every day (or month) with any use.
    const body = el.table.tBodies[0];
    body.replaceChildren();
    for (const point of points) {
      if (!point.generatedMs && !point.heardMs && !point.micros) continue;
      body.append(row(point.longLabel, [durationText(point.generatedMs), durationText(point.heardMs), moneyText(point.micros)]));
    }
  }

  function row(heading, cells, sub = '') {
    return x('tr', {},
      x('th', { scope: 'row' }, heading, sub ? x('span', { class: 'ds-sub' }, sub) : null),
      ...cells.map((text) => x('td', {}, text)));
  }

  const COST_WORDS = { free: 'Free', server: 'Not priced', unpriced: 'No known price' };
  const COST_NOTES = { free: 'Runs on this computer', server: 'Your own server', unpriced: '' };

  function renderVoices() {
    const body = el.voices.tBodies[0];
    body.replaceChildren();
    for (const voice of view.voices) {
      const notes = [COST_NOTES[voice.cost] ?? '', voice.failed ? `${voice.failed} failed` : ''].filter(Boolean).join(' · ');
      body.append(row(voice.label, [
        durationText(voice.generatedMs), durationText(voice.heardMs),
        voice.cost === 'priced' ? moneyText(voice.micros) : COST_WORDS[voice.cost],
      ], notes));
    }
  }

  function renderLimit(at) {
    const fields = limitFields(settings);
    if (doc.activeElement !== el.amount) el.amount.value = fields.monthlyLimit ? dollarsText(fields.monthlyLimit * 1_000_000) : '';
    if (el.action.value !== fields.whenReached) el.action.value = fields.whenReached;
    // Switching to a free fallback needs one: without, reading stops at the limit, as with 'stop'.
    const noFreeFallback = fields.whenReached === 'fallback' && !hasFreeFallback(settings);
    el.actionNote.hidden = !noFreeFallback;
    el.actionNote.textContent = noFreeFallback
      ? 'None of your fallback voices is free yet, so paid voices stop at the limit until you add a free one in Fallbacks. A server counts as free once you mark it Free under Voices.' : '';
    const warn = String(fields.warnAt);
    if (![...el.warn.options].some((option) => option.value === warn)) {
      // A value from elsewhere (a restored backup) that isn't one of the choices: shown as it is.
      el.warn.add(new Option(`${Math.round(fields.warnAt * 100)}% of the limit`, warn));
    }
    if (el.warn.value !== warn) el.warn.value = warn;

    const status = limitView(store, settings, at);
    el.meter.hidden = !status;
    if (!status) {
      el.limitText.textContent = 'No limit set.';
      el.limitText.removeAttribute('data-level');
      return;
    }
    const percent = Math.round(status.fraction * 100);
    const shown = `${moneyText(status.spentMicros)} of ${moneyText(status.limitMicros)}`;
    el.meter.dataset.level = status.level;
    el.meter.style.setProperty('--fill', `${Math.min(100, status.fraction * 100)}%`);
    el.meter.setAttribute('aria-valuenow', String(Math.min(100, percent)));
    el.meter.setAttribute('aria-valuetext', `${shown} used this month`);
    const words = {
      under: `${shown} used this month (${percent}%).`,
      warning: `${shown} used this month (${percent}%): nearing the limit.`,
      reached: {
        stop: `${shown} used this month: limit reached. Paid voices, and servers not marked free, stop until next month.`,
        fallback: `${shown} used this month: limit reached. Paid voices, and servers not marked free, stop until next month; a free fallback voice reads instead.`,
      }[status.whenReached] ?? `${shown} used this month: limit reached. Narro keeps reading.`,
    };
    el.limitText.textContent = `${words[status.level]}${status.complete ? '' : ' Voices with no known price aren\'t counted.'}`;
    if (status.level === 'under') el.limitText.removeAttribute('data-level');
    else el.limitText.dataset.level = status.level;
  }

  // --- The limit -------------------------------------------------------------------------------

  // One limit setting, changed alone on the settings as stored when it's saved: the rest of the
  // settings, and the other limit settings, stay as they are. Resolves with whether it changed.
  async function setBudget(name, value) {
    if (!BUDGET_FIELDS.includes(name)) throw new Error(`Not a limit setting: ${name}`);
    let changed = false;
    await context.updateSettings((stored) => {
      const budget = stored.budget && typeof stored.budget === 'object' && !Array.isArray(stored.budget) ? stored.budget : {};
      changed = budget[name] !== value;
      stored.budget = { ...budget, [name]: value };
    });
    return changed;
  }

  async function saveAmount() {
    const text = el.amount.value.trim();
    el.limitError.textContent = '';
    el.amount.removeAttribute('aria-invalid');
    let value = 0;
    // A number field gives '' for text it can't read; that mustn't turn the limit off.
    if (text !== '' || el.amount.validity?.badInput) {
      value = Number(text);
      if (text === '' || !Number.isFinite(value) || value < 0 || value > MAX_LIMIT) {
        el.limitError.textContent = 'Enter an amount up to $100,000, or leave it empty for no limit.';
        el.amount.setAttribute('aria-invalid', 'true');
        return;
      }
      value = Math.round(value * 100) / 100;
    }
    const changed = await setBudget('monthlyLimit', value);
    el.amount.value = value ? dollarsText(value * 1_000_000) : '';
    if (changed) announce(value ? `Monthly limit set to ${moneyText(value * 1_000_000)}.` : 'Monthly limit turned off.');
    await refresh();
  }

  function announce(text) {
    el.status.textContent = '';
    // Set a moment later, so the same message is read again.
    doc.defaultView.setTimeout(() => {
      el.status.textContent = text;
    }, 30);
  }

  // --- Events ----------------------------------------------------------------------------------

  const { on } = events;
  on(el.period, 'change', () => render());
  on(el.voice, 'change', () => render());
  on(el.tableToggle, 'click', () => {
    const open = el.tableWrap.hidden;
    el.tableWrap.hidden = !open;
    el.tableToggle.setAttribute('aria-expanded', String(open));
    el.tableToggle.textContent = open ? 'Hide the table' : 'Show as a table';
  });
  on(el.csv, 'click', () => {
    const period = el.period.value;
    download(csvFileName(period, now()), usageCsv(store, { period, voice: el.voice.value, now: now() }), 'text/csv');
  });
  on(el.reset, 'click', () => {
    el.resetPanel.hidden = false;
    el.reset.setAttribute('aria-expanded', 'true');
    el.resetCancel.focus();
  });
  const closeReset = () => {
    el.resetPanel.hidden = true;
    el.reset.setAttribute('aria-expanded', 'false');
    el.reset.focus();
  };
  on(el.resetCancel, 'click', closeReset);
  on(el.resetPanel, 'keydown', (event) => {
    if (event.key === 'Escape') closeReset();
  });
  on(el.resetConfirm, 'click', async () => {
    el.resetConfirm.disabled = true;
    try {
      await clearUsage(local, usageLocks);
      closeReset();
      announce('Usage counts deleted.');
      await refresh();
    } catch (error) {
      failed('Couldn\'t delete the usage counts')(error);
    } finally {
      el.resetConfirm.disabled = false;
    }
  });
  const saveAmountShown = () => saveAmount().catch(failed('Couldn\'t save the spending limit'));
  on(el.amount, 'change', saveAmountShown);
  on(el.amount, 'keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      saveAmountShown();
    }
  });
  on(el.action, 'change', async () => {
    try {
      await setBudget('whenReached', el.action.value);
      announce({
        stop: 'Paid voices, and servers not marked free, will stop at the limit.',
        fallback: 'At the limit, a free fallback voice will read instead of paid voices and servers not marked free.',
      }[el.action.value] ?? 'Narro will only warn at the limit.');
      await refresh();
    } catch (error) {
      failed('Couldn\'t save the spending limit')(error);
    }
  });
  on(el.warn, 'change', async () => {
    try {
      await setBudget('warnAt', Number(el.warn.value));
      await refresh();
    } catch (error) {
      failed('Couldn\'t save the spending limit')(error);
    }
  });

  // New counts arrive as Narro reads; settings change from other pages, a restore or sync.
  events.watch(onChanged, (changes, area) => {
    if (area !== 'local' || !(USAGE_KEY in changes || 'settings' in changes)) return;
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(() => {}), 150);
  });
  // Drawn again at its new width when the page is resized.
  const Resize = doc.defaultView.ResizeObserver;
  const resized = Resize ? new Resize(() => {
    if (view && !destroyed && Math.abs(chartWidth() - drawnWidth) > 8) renderChart(el.period.value);
  }) : null;
  resized?.observe(el.plot);

  return {
    ready: refresh().catch((error) => failed('Couldn\'t show usage')(error)),
    refresh,
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      resized?.disconnect();
      events.off();
    },
  };
}

/** The section, as a settings page lists it (settings-sections.js EXTRA_SECTIONS). */
export const usageSection = Object.freeze({
  id: 'usage',
  label: 'Usage & spend',
  icon: 'coin',
  mount: (panel, context) => mountUsage(panel, context),
});
