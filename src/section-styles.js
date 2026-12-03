// The styles of the sections a feature adds to the settings page (usage-section.js and
// backup-section.js), added to the page by section-kit.js when one is mounted. Kept in a module rather
// than a stylesheet so a section brings everything it needs, whichever settings page shows it.
//
// Built on the page's own tokens (--fg, --muted, --field, --border, --green, --error…), buttons
// (button.primary, .secondary, .danger, .link-button), fields (.field), notes, switches and panels.
// Every rule is scoped to .data-section, and the few that only fill in for a page without its own
// (headings, groups) use :where(), so the page's rules win wherever it has them.

export const DATA_SECTIONS_CSS = `
.data-section {
  /* The chart's two series: generated green, heard blue, each checked against both page backgrounds
     and for colour-blind readers (the legend and the table carry them as well). */
  --ds-generated: #3f9e5c;
  --ds-heard: #257de0;
  --ds-warning: #b45309;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .data-section { --ds-generated: #4fb56e; --ds-heard: #338ced; --ds-warning: #fbbf24; }
}
:root[data-theme="dark"] .data-section { --ds-generated: #4fb56e; --ds-heard: #338ced; --ds-warning: #fbbf24; }

.data-section[hidden], .data-section [hidden] { display: none !important; }
:where(.data-section) { display: grid; gap: 14px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
:where(.data-section) h2, :where(.data-section) h3, :where(.data-section) h4, :where(.data-section) p { margin: 0; }
:where(.data-section) h2 { font-size: 15px; }
:where(.data-section) h3 { font-size: 13px; }
:where(.data-section) h4 { font-size: 12px; }
/* A grid, whatever the page does with headers (the 1.6 page lays its own out in a row). */
.data-section .ds-head { display: grid; gap: 6px; justify-content: normal; align-items: start; margin: 0; padding: 0; border: 0; }
:where(.data-section .ds-group) { display: grid; gap: 10px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.data-section .ds-group { max-width: 720px; }
.data-section .ds-sub { display: block; font-weight: 400; color: var(--muted); font-size: 12px; line-height: 1.4; }
.data-section .ds-status { margin: 0; }
.data-section .ds-status:empty, .data-section .note:empty { display: none; }
.data-section .ds-status.error, .data-section .note.error { color: var(--error); font-weight: 600; }
.data-section .ds-error { margin: 0; color: var(--error); font-weight: 600; }
.data-section .ds-error:empty { display: none; }
.data-section .sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}
.data-section .ds-buttons { display: flex; flex-wrap: wrap; gap: 6px; }
.data-section .ds-buttons button { min-height: 34px; }
.data-section .ds-panel { display: grid; gap: 10px; padding: 12px; border: 1px solid var(--border-strong); border-radius: 10px; }
.data-section .ds-panel-title { margin: 0; font-weight: 600; }
.ds-sub-group { display: grid; gap: 8px; min-width: 0; padding-top: 10px; border-top: 1px dashed var(--border); }
.ds-row, .ds-filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }

/* Checkboxes and switches with a line of help */
.data-section .check-row { display: flex; align-items: flex-start; gap: 8px; font-weight: 600; cursor: pointer; }
.data-section .check-row input { flex: none; width: 16px; height: 16px; margin: 1px 0 0; accent-color: var(--green); cursor: pointer; }
.data-section .check-row input:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
.data-section .check-row input:disabled + span { opacity: .55; }

/* A passphrase, with its own Show button */
.data-section .ds-secret { display: flex; gap: 6px; min-width: 0; }
.data-section .ds-secret input { flex: 1; min-width: 0; }
.data-section .ds-reveal { flex: none; min-width: 64px; }

/* Figures */
.ds-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 6px; margin: 0; }
.ds-kpis > div { display: grid; align-content: start; gap: 1px; padding: 9px 10px; background: var(--field); border: 1px solid var(--border); border-radius: 8px; }
.ds-kpis dt { font-size: 12px; color: var(--muted); }
.ds-kpis dd { margin: 0; }
.ds-value { font-weight: 600; font-size: 18px; line-height: 1.25; letter-spacing: -0.01em; font-variant-numeric: tabular-nums; }
.ds-kpis .ds-sub { font-size: 11.5px; }
.ds-empty { margin: 0; padding: 14px 12px; text-align: center; color: var(--muted); background: var(--field); border: 1px dashed var(--border-strong); border-radius: 8px; }
.ds-results { display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }

/* The chart: generated and heard, side by side for each day (or month). Drawn at the width it's
   shown at, so its text stays the size of the page's. */
.ds-chart { display: grid; gap: 6px; margin: 0; min-width: 0; max-width: 720px; }
.ds-chart figcaption { font-weight: 600; font-size: 12px; }
.ds-legend { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 0; padding: 0; list-style: none; font-size: 12px; color: var(--fg); }
.ds-key { display: flex; align-items: center; gap: 6px; }
.ds-key::before { content: ''; width: 10px; height: 10px; border-radius: 3px; background: var(--key); }
.ds-key-generated { --key: var(--ds-generated); }
.ds-key-heard { --key: var(--ds-heard); }
.ds-plot { position: relative; min-width: 0; }
.ds-plot svg { display: block; width: 100%; height: auto; overflow: visible; }
.ds-plot text { fill: var(--muted); font-size: 10px; font-family: system-ui, sans-serif; font-variant-numeric: tabular-nums; }
.ds-plot .ds-gridline { stroke: var(--border); stroke-width: 1; shape-rendering: crispEdges; }
.ds-plot .ds-baseline { stroke: var(--border-strong); stroke-width: 1; shape-rendering: crispEdges; }
.ds-plot .ds-bar-generated { fill: var(--ds-generated); }
.ds-plot .ds-bar-heard { fill: var(--ds-heard); }
.ds-plot .ds-hit { fill: transparent; }
.ds-plot .ds-col { outline: none; cursor: default; }
.ds-plot .ds-col:hover .ds-hit, .ds-plot .ds-col.active .ds-hit { fill: var(--field); }
.ds-plot .ds-col:focus-visible .ds-hit { fill: var(--field); stroke: var(--green); stroke-width: 1.5; }
.ds-readout { margin: 0; min-height: 18px; font-size: 12px; font-variant-numeric: tabular-nums; }
.ds-readout b { font-weight: 600; }
.ds-toggle { justify-self: start; margin: 0; }
@media (forced-colors: active) {
  .ds-plot .ds-bar-generated { fill: CanvasText; }
  .ds-plot .ds-bar-heard { fill: Highlight; }
  .ds-key::before { forced-color-adjust: none; }
}

/* Tables */
.ds-table-wrap { min-width: 0; overflow-x: auto; max-width: 720px; }
.ds-table { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
.ds-table caption { text-align: left; font-weight: 600; padding-bottom: 6px; }
.ds-table th, .ds-table td { padding: 5px 6px; text-align: right; border-bottom: 1px solid var(--border); white-space: nowrap; }
.ds-table th:first-child, .ds-table td:first-child { text-align: left; padding-left: 0; white-space: normal; }
.ds-table th:last-child, .ds-table td:last-child { padding-right: 0; }
.ds-table thead th { font-weight: 600; color: var(--muted); }
.ds-table tbody th { font-weight: 400; }
.ds-table .ds-sub { font-size: 11px; }

/* The limit's meter */
.ds-money { position: relative; display: block; }
.ds-money::before { content: '$'; position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--muted); pointer-events: none; }
.ds-money input { padding-left: 22px !important; font-variant-numeric: tabular-nums; }
.ds-meter { height: 8px; border-radius: 999px; background: var(--track, var(--border)); overflow: hidden; }
.ds-meter i { display: block; height: 100%; width: var(--fill, 0%); border-radius: 999px; background: var(--green); }
.ds-meter[data-level="warning"] i { background: var(--ds-warning); }
.ds-meter[data-level="reached"] i { background: var(--error); }
.ds-status[data-level="warning"]::before, .ds-status[data-level="reached"]::before {
  content: '!'; display: inline-grid; place-items: center; width: 15px; height: 15px; margin-right: 6px;
  border-radius: 50%; font-size: 11px; font-weight: 700; color: var(--bg); vertical-align: 1px;
}
.ds-status[data-level="warning"]::before { background: var(--ds-warning); }
.ds-status[data-level="reached"]::before { background: var(--error); }

/* Restore: drop a file, or choose one */
.ds-drop {
  position: relative; display: grid; gap: 4px; justify-items: center; padding: 16px 12px; text-align: center;
  background: var(--field); border: 1.5px dashed var(--border-strong); border-radius: 10px; transition: border-color .15s, background .15s;
}
.ds-drop.over { border-color: var(--green); }
.ds-drop:focus-within { border-color: var(--green); box-shadow: 0 0 0 3px var(--ring); }
.ds-file { position: absolute; width: 1px; height: 1px; opacity: 0; }
.ds-drop-label { font-weight: 600; cursor: pointer; }
.ds-link { text-decoration: underline; text-underline-offset: 2px; }
.data-section .ds-access { justify-self: start; }

/* The keys file, folded away until wanted */
.ds-keys > summary { display: flex; align-items: center; gap: 8px; cursor: pointer; list-style: none; }
.ds-keys > summary::-webkit-details-marker { display: none; }
.ds-keys > summary::before {
  content: ''; width: 7px; height: 7px; margin: 0 2px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0;
  transform: rotate(-45deg); transition: transform .15s;
}
.ds-keys[open] > summary::before { transform: rotate(45deg); }
.ds-keys > summary:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; border-radius: 4px; }
.ds-keys[open] { gap: 12px; }
.ds-keys input[type=file] { min-height: 0; padding: 6px; font-size: 12px; }
`;
