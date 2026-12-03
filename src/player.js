// The on-page player, in a closed shadow root so the page's styles and scripts leave it alone.
// Full: move handle (pressed, it opens Position: the bottom centre or a corner), previous / play /
// next sentence, speed, the voice and status line, choose a start, settings, minimise and close, and
// under them the position bar, split into the page's paragraphs. Minimised: a round play button that
// shows how much has been read, the handle, and a button to show the full player again. When a voice fails, a card above the player says what
// happened, offers what can be done, and holds the details for a bug report (diagnostics.js).
//
// The reading itself is content.js's: `h` gives the state and the actions (see createPlayer).

import { ENGINES, KITTEN2_MODEL_IDS, KITTEN_MODEL_NAMES, KITTEN_VOICES, KOKORO_VOICES, SUPERTONIC_VOICES } from './settings.js';
import { levelsAt } from './levels.js';
import { barSegments, layoutKey, paragraphIndexAt, readingFraction, segmentFills, segmentIndexOf, segmentKeyTarget, segmentLabel } from './paragraphs.js';
import { recoveryFor } from './diagnostics.js';
import { serverCost } from './local-profiles.js';
import { anchoredResize, clampPosition, fromStored, isStored, nudge, presetOf, presetSpot, siteKey, storedPlacement, toStored } from './player-placement.js';

const ENGINE_NAMES = {
  openai: 'OpenAI', elevenlabs: 'ElevenLabs', gemini: 'Gemini', openrouter: 'OpenRouter', kokoro: 'Kokoro',
  supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS', localServer: 'your server', system: 'the system voice',
};

// Problems whose message is Narro's own explanation, shown as the card's text. For the others the
// message may carry a server's words: they are shown apart, under "What OpenAI said" (or whichever
// voice it was), and never copied into a report.
const OWN_WORDS = new Set(['no-text', 'kindle']);
// Problems whose card already says it all: their message isn't shown again.
const SAID_IN_FULL = new Set(['keys-locked', 'keys-unreadable', 'key-missing', 'disconnected']);

/**
 * The voice reading now, as the reader's state has it (content.js): a backup while one reads
 * (`fallback`: its engine and speech options, never a key), else the saved main voice. Only the
 * label follows it: the settings, and so the voice chooser and the next reading, keep the main voice.
 */
export function readingVoice(state) {
  const backup = state?.fallback;
  if (!state?.settings || !backup || typeof backup.engine !== 'string') return state?.settings;
  return { ...state.settings, engine: backup.engine, [backup.engine]: backup.options && typeof backup.options === 'object' ? backup.options : {} };
}

export function voiceLabel(settings) {
  if (!settings) return '';
  const engine = settings.engine;
  // Kitten TTS 2 by its model ("Kitten TTS 2 Mini · Yuki"); Nano 0.8 as before ("Kitten TTS · Jasper").
  const kitten2 = engine === 'kitten' && KITTEN2_MODEL_IDS.includes(settings.kitten?.model);
  const name = kitten2 ? KITTEN_MODEL_NAMES[settings.kitten.model]
    : { openai: 'OpenAI', elevenlabs: 'ElevenLabs', gemini: 'Gemini', openrouter: 'OpenRouter', kokoro: 'Kokoro', supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS', localServer: 'Local server', system: 'System voice' }[engine] || engine;
  const voice = {
    openai: settings.openai?.voice,
    gemini: settings.gemini?.voice,
    openrouter: settings.openrouter?.voice,
    kokoro: KOKORO_VOICES[settings.kokoro?.voice]?.replace(/ \(.*\)$/, ''),
    supertonic: SUPERTONIC_VOICES[settings.supertonic?.voice],
    piper: settings.piper?.voice?.split('-').slice(1, -1).join(' ').replace(/_/g, ' '),
    // Kitten TTS 2's voice keys are their names in lower case; its catalog stays out of the page.
    kitten: kitten2
      ? settings.kitten.voice && settings.kitten.voice[0].toUpperCase() + settings.kitten.voice.slice(1)
      : KITTEN_VOICES[settings.kitten?.voice]?.replace(/ \(.*\)$/, ''),
    localServer: settings.localServer?.voice,
    system: settings.system?.voiceName,
  }[engine];
  return voice ? `${name} · ${voice}` : name;
}

const ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>',
  loading: '<svg class="spin" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-6-6z"/></svg>',
  grip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm8 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm-8 5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm8 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm-8 5a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm8 0a2 2 0 1 1 0 4 2 2 0 0 1 0-4z"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7l-1.4-1.4L9.2 12 2.9 5.7l1.4-1.4 6.3 6.3 6.3-6.3z" transform="translate(1.4 0)"/></svg>',
  error: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zm-6 9a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm3.1-9H8.9V6a3.1 3.1 0 0 1 6.2 0v2z"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>',
  tick: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>',
};

// The Position menu's places (player-placement.js PRESETS), in its order, as they're named.
const PLACES = [
  ['bottom-center', 'Bottom centre'],
  ['bottom-left', 'Bottom left'],
  ['bottom-right', 'Bottom right'],
  ['top-right', 'Top right'],
  ['top-left', 'Top left'],
];

const STYLE = `
  :host { color-scheme: light dark; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  /* Narro's colours, as in the redesign: ink and paper with the logo's green. */
  .full, .mini, .card, .menu {
    --bg: #ffffff; --fg: #1a1917; --muted: #625f59; --field: #f7f6f2; --hover: #efede7;
    --border: #e4e1d9; --border-strong: #cfcbc1; --track: #e4e1d9; --green: #4fb56e; --green-text: #2c7a44;
    --ink: #1a1917; --focus: #2c7a44; --error: #b93d0b; --lock: #8a6a00;
    --shadow: 0 12px 32px rgba(26, 25, 23, .16);
    font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fg); text-align: left;
  }
  @media (prefers-color-scheme: dark) {
    .full, .mini, .card, .menu {
      --bg: #1a1917; --fg: #f7f6f2; --muted: #a8a49c; --field: #24221f; --hover: #2c2a26;
      --border: #34312d; --border-strong: #4a4640; --track: #3a3732; --green-text: #7fd39a;
      --focus: #7fd39a; --error: #fb923c; --lock: #e0b84a; --shadow: 0 12px 32px rgba(0, 0, 0, .5);
    }
  }
  @media (prefers-contrast: more) {
    .full, .mini, .card, .menu { --muted: #3d3a35; --border: #6f6a62; --border-strong: #3d3a35; --track: #8f8a80; }
  }
  @media (prefers-contrast: more) and (prefers-color-scheme: dark) {
    .full, .mini, .card, .menu { --muted: #dcd8d0; --border: #a8a49c; --border-strong: #dcd8d0; --track: #8f8a80; }
  }

  button {
    all: unset; box-sizing: border-box; cursor: pointer; display: grid; place-items: center; flex: none;
    width: 32px; height: 32px; border-radius: 8px; color: inherit;
  }
  button.icon:hover, .grip:hover { background: var(--hover); }
  button:focus-visible, summary:focus-visible, .info:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  button[aria-disabled="true"] { opacity: .4; cursor: default; }
  button.icon[aria-disabled="true"]:hover { background: none; }
  svg { width: 18px; height: 18px; fill: currentColor; }

  /* --- Full player --- */
  .full {
    display: grid; gap: 4px; width: min(640px, calc(100vw - 24px)); padding: 6px 10px 8px;
    background: var(--bg); border: 1px solid var(--border-strong); border-radius: 18px; box-shadow: var(--shadow);
    touch-action: none; user-select: none;
  }
  .row { display: flex; align-items: center; gap: 2px; min-width: 0; }
  .grip { width: 22px; color: var(--muted); cursor: grab; }
  .grip svg { width: 15px; height: 15px; }
  .dragging, .dragging * { cursor: grabbing !important; }
  /* The Narro logo's colours: green with ink (white on this green would be too low-contrast). */
  .play { width: 38px; height: 38px; border-radius: 50%; background: var(--green); color: var(--ink); }
  .play:hover, .pick:hover { filter: brightness(1.06); }
  /* Choosing where to start is the main thing to do besides play, so it shares the play button's green. */
  .pick { border-radius: 50%; background: var(--green); color: var(--ink); }
  .pick[aria-pressed="true"] { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--green); }
  .small { width: 26px; height: 26px; }
  .small svg { width: 14px; height: 14px; }
  .rate { min-width: 34px; text-align: center; font-variant-numeric: tabular-nums; font-weight: 650; }
  .sep { flex: none; width: 1px; height: 20px; margin: 0 4px; background: var(--border); }
  /* Voice visualizer: bars follow the loudness of the clip in a few frequency bands. */
  .viz { display: flex; align-items: center; justify-content: center; gap: 2px; width: 24px; height: 32px; margin-left: 2px; flex: none; }
  .viz i { width: 3px; height: 18px; border-radius: 2px; background: var(--green); transform: scaleY(.17); transform-origin: center; }
  /* Buffer gauge: how much of what comes next is ready, filling from the bottom. */
  .buffer { position: relative; flex: none; width: 4px; height: 18px; margin: 0 1px 0 4px; border-radius: 2px; background: var(--border); overflow: hidden; }
  .buffer b { position: absolute; left: 0; right: 0; bottom: 0; height: 0; background: var(--muted); transition: height .3s ease; }
  .buffer.off { visibility: hidden; }
  /* The voice, or what's happening: takes the room that's left, so a status never resizes the player. */
  .info { flex: 1 1 auto; min-width: 0; height: 32px; padding: 0 6px; display: flex; align-items: center; color: var(--muted); font-size: 12px; line-height: 1.3; transition: opacity .14s ease; }
  .info .text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  .info.fading { opacity: 0; }
  .info.placeholder { opacity: .85; }
  .info.placeholder.fading { opacity: 0; }
  .info.problem { color: var(--fg); font-weight: 600; cursor: pointer; border-radius: 6px; }
  .info.problem.error { color: var(--error); }
  .info.problem.lock { color: var(--lock); }
  .info.problem:hover .text { text-decoration: underline; text-underline-offset: 2px; }
  /* With nothing wrong, the line is the way to the voice picker (the extension's own page). */
  .info.voice { cursor: pointer; border-radius: 6px; }
  .info.voice:hover .text { text-decoration: underline; text-underline-offset: 2px; }

  /* The position bar, split into the page's paragraphs: each part jumps to the start of its paragraph. */
  .seek { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 8px; align-items: center; padding: 0 4px; font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .pos, .para { white-space: nowrap; min-width: 44px; }
  .para { text-align: right; }
  .pbar { display: flex; gap: 2px; align-items: center; min-width: 0; height: 22px; }
  .pbar:empty { height: 6px; border-radius: 3px; background: var(--track); opacity: .6; }
  .pseg { flex: 1 1 0; min-width: 3px; width: auto; height: 22px; padding: 0; border-radius: 4px; display: flex; align-items: center; }
  .ptrack { display: block; width: 100%; height: 6px; border-radius: 3px; background: var(--track); overflow: hidden; transition: height .12s ease; }
  .pfill { display: block; width: 0; height: 100%; background: var(--green); }
  .pseg:not([aria-disabled="true"]):hover .ptrack, .pseg:focus-visible .ptrack { height: 10px; }
  .pseg[aria-current="true"] .ptrack { box-shadow: inset 0 0 0 1px var(--green-text); }
  .pseg[aria-disabled="true"] { opacity: .5; }

  /* --- Minimised: play with progress, the handle, and the way back --- */
  .mini {
    display: flex; align-items: center; gap: 2px; padding: 4px; background: var(--bg);
    border: 1px solid var(--border-strong); border-radius: 999px; box-shadow: var(--shadow); touch-action: none; user-select: none;
  }
  .ring { --p: 0%; position: relative; width: 42px; height: 42px; border-radius: 50%; background: conic-gradient(var(--green-text) var(--p), var(--track) 0); color: var(--ink); }
  .ring::before { content: ''; position: absolute; inset: 4px; border-radius: 50%; background: var(--green); }
  .ring svg { position: relative; }

  /* --- Position: the handle's menu of places, above the player (below it near the top of the window) --- */
  .menu {
    position: absolute; left: 0; bottom: calc(100% + 8px); z-index: 1; width: 190px; max-width: calc(100vw - 24px);
    display: grid; gap: 1px; padding: 6px; background: var(--bg); border: 1px solid var(--border-strong); border-radius: 12px; box-shadow: var(--shadow);
  }
  .menu.below { bottom: auto; top: calc(100% + 8px); }
  .menu-head { padding: 2px 8px 6px; font-weight: 650; font-size: 12.5px; }
  .menu-note { display: block; color: var(--muted); font-weight: 400; font-size: 12px; }
  .menu-note:empty { display: none; }
  .menu button { width: auto; height: 32px; padding: 0 10px 0 4px; display: flex; justify-content: flex-start; gap: 4px; border-radius: 8px; white-space: nowrap; }
  .menu button:hover { background: var(--hover); }
  .tick { display: grid; place-items: center; width: 22px; color: var(--green-text); visibility: hidden; }
  .tick svg { width: 16px; height: 16px; }
  .menu [aria-checked="true"] { font-weight: 650; }
  .menu [aria-checked="true"] .tick { visibility: visible; }

  /* --- What went wrong, above the player (below it near the top of the window) --- */
  .card {
    position: absolute; left: 0; bottom: calc(100% + 8px); width: min(440px, calc(100vw - 24px)); max-height: min(60vh, 460px); overflow: auto;
    display: grid; gap: 10px; padding: 12px 14px; background: var(--bg); border: 1px solid var(--border-strong); border-left: 4px solid var(--error);
    border-radius: 12px; box-shadow: var(--shadow); font-size: 13px; line-height: 1.45; user-select: text;
  }
  .card.below { bottom: auto; top: calc(100% + 8px); }
  .card.tone-lock { border-left-color: var(--lock); }
  .card.tone-info { border-left-color: var(--green); }
  .card-head { display: flex; gap: 10px; align-items: flex-start; }
  .card-icon { flex: none; color: var(--error); margin-top: 1px; }
  .card.tone-lock .card-icon { color: var(--lock); }
  .card.tone-info .card-icon { color: var(--green-text); }
  .card-text { flex: 1; min-width: 0; }
  .card h2 { margin: 0; font-size: 14.5px; line-height: 1.3; font-weight: 650; }
  .card-body { margin: 3px 0 0; overflow-wrap: anywhere; }
  .card-body:empty { display: none; }
  .dismiss { width: 28px; height: 28px; margin: -4px -6px 0 0; }
  .dismiss svg { width: 14px; height: 14px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .actions:empty { display: none; }
  .text-button {
    width: auto; height: auto; min-height: 30px; padding: 4px 12px; display: inline-flex; align-items: center;
    border-radius: 8px; border: 1px solid var(--border-strong); font-weight: 600; font-size: 12.5px;
  }
  .text-button:hover { background: var(--hover); }
  .text-button.primary { background: var(--fg); color: var(--bg); border-color: var(--fg); }
  .text-button.primary:hover { background: var(--fg); filter: brightness(1.15); }
  details { border-top: 1px solid var(--border); padding-top: 8px; }
  summary { cursor: pointer; font-weight: 600; font-size: 12.5px; border-radius: 4px; }
  .said-text { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  pre {
    margin: 8px 0 0; padding: 8px 10px; max-height: 160px; overflow: auto; border-radius: 8px; background: var(--field);
    font: 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .report-row { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; margin-top: 8px; }
  .hint { color: var(--muted); font-size: 12px; }

  .spin { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  /* A narrow window keeps play, the sentence steps, the speed shown, minimise and close. */
  @media (max-width: 560px) {
    .sep, .slower, .faster, .viz, .buffer { display: none; }
    .full { padding: 6px 8px 8px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .spin { animation: none; }
    .info, .buffer b, .ptrack { transition: none; }
  }
  /* Windows high contrast and other forced colours: system colours, and borders where fills carry meaning. */
  @media (forced-colors: active) {
    .full, .mini, .card, .menu { border: 1px solid CanvasText; box-shadow: none; }
    .card { border-left-width: 4px; }
    .play, .pick { border: 1px solid ButtonText; }
    .pick[aria-pressed="true"] { outline: 2px solid Highlight; box-shadow: none; }
    .menu button:hover { outline: 1px solid CanvasText; }
    .tick { color: CanvasText; }
    button[aria-disabled="true"] { color: GrayText; opacity: 1; }
    button:focus-visible, summary:focus-visible, .info:focus-visible { outline: 2px solid Highlight; }
    .ring { forced-color-adjust: none; background: conic-gradient(Highlight var(--p), Canvas 0); border: 1px solid ButtonText; color: ButtonText; }
    .ring::before { background: ButtonFace; }
    .ptrack, .pfill, .viz i, .buffer, .buffer b, .sep, .pbar:empty { forced-color-adjust: none; }
    .ptrack { background: Canvas; border: 1px solid CanvasText; }
    .pfill { background: Highlight; }
    .pseg[aria-current="true"] .ptrack { outline: 2px solid Highlight; outline-offset: 1px; box-shadow: none; }
    .viz i, .buffer b, .sep { background: CanvasText; }
    .buffer, .pbar:empty { background: Canvas; border: 1px solid CanvasText; }
  }
`;

const TEMPLATE = `
  <div class="card" id="card" role="group" aria-labelledby="card-title" hidden>
    <div class="card-head">
      <span class="card-icon"></span>
      <div class="card-text"><h2 id="card-title"></h2><p class="card-body"></p></div>
      <button type="button" class="icon dismiss" aria-label="Dismiss" title="Dismiss">${ICONS.close}</button>
    </div>
    <div class="actions"></div>
    <details class="said" hidden><summary class="said-title">What the voice said</summary><p class="said-text"></p><pre class="said-raw" hidden></pre></details>
    <details class="report"><summary>Details for a bug report</summary>
      <pre class="report-text"></pre>
      <div class="report-row"><button type="button" class="text-button copy">Copy details</button><span class="hint copy-status" role="status">Only these facts are copied: never API keys, addresses, or what you're reading.</span></div>
    </details>
  </div>
  <div class="full" role="region" aria-label="Narro player">
    <div class="row">
      <button type="button" class="grip" aria-label="Move player" aria-describedby="grip-help" aria-haspopup="menu" aria-expanded="false" aria-controls="place-menu" title="Drag, or use the arrow keys · click for Position · double-click to reset">${ICONS.grip}</button>
      <button type="button" class="icon prev" aria-label="Previous sentence" title="Previous sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg></button>
      <button type="button" class="play" aria-label="Play" title="Play"></button>
      <button type="button" class="icon next" aria-label="Next sentence" title="Next sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg></button>
      <span class="sep"></span>
      <button type="button" class="icon small slower" aria-label="Slower" title="Slower"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11h14v2H5z"/></svg></button>
      <span class="rate"></span>
      <button type="button" class="icon small faster" aria-label="Faster" title="Faster"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg></button>
      <span class="sep"></span>
      <span class="viz" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <span class="buffer" role="meter" aria-label="Buffered speech" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0"><b></b></span>
      <span class="info"><span class="text"></span></span>
      <button type="button" class="pick" aria-label="Choose where to start" aria-pressed="false" title="Choose where to start: click any sentence"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 2h2v4h-2zm0 16h2v4h-2zM2 11h4v2H2zm16 0h4v2h-4zm-6-4a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg></button>
      <button type="button" class="icon settings" aria-label="Settings" title="Settings"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.4 13a7.5 7.5 0 0 0 0-2l2.1-1.6-2-3.4-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3.3h-4l-.4 2.7c-.6.3-1.2.6-1.7 1l-2.5-1-2 3.4L6.6 11a7.5 7.5 0 0 0 0 2l-2.1 1.6 2 3.4 2.5-1c.5.4 1.1.7 1.7 1l.4 2.7h4l.4-2.7c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.4zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" transform="translate(-1 0)"/></svg></button>
      <button type="button" class="icon min" aria-label="Minimise player" title="Minimise"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 17h12v2H6z"/></svg></button>
      <button type="button" class="icon close" aria-label="Close player" title="Close (stops reading)">${ICONS.close}</button>
    </div>
    <div class="seek">
      <span class="pos" aria-hidden="true"></span><span class="sr pos-long"></span>
      <div class="pbar" role="group" aria-label="Jump to a paragraph"></div>
      <span class="para" aria-hidden="true"></span>
    </div>
  </div>
  <div class="mini" role="region" aria-label="Narro player, minimised" hidden>
    <button type="button" class="ring" aria-label="Play" title="Play"></button>
    <button type="button" class="grip" aria-label="Move player" aria-describedby="grip-help" aria-haspopup="menu" aria-expanded="false" aria-controls="place-menu" title="Drag, or use the arrow keys · click for Position · double-click to reset">${ICONS.grip}</button>
    <button type="button" class="icon expand" aria-label="Show full player" title="Show full player"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3h7v7h-2V6.4l-5.3 5.3-1.4-1.4L17.6 5H14zM3 14h2v3.6l5.3-5.3 1.4 1.4L6.4 19H10v2H3z"/></svg></button>
  </div>
  <div class="menu" id="place-menu" role="menu" aria-label="Position" hidden>
    <div class="menu-head" aria-hidden="true"><span class="menu-title">Position</span><span class="menu-note"></span></div>
    ${PLACES.map(([name, label]) => `<button type="button" role="menuitemradio" aria-checked="false" tabindex="-1" data-preset="${name}"><span class="tick">${ICONS.tick}</span>${label}</button>`).join('')}
  </div>
  <span id="grip-help" class="sr">Use the arrow keys to move the player; hold Shift for bigger steps. Press Enter for Position, to put it at the bottom centre or in a corner. Home puts it back in its usual place.</span>
  <div class="sr announce" aria-live="assertive" aria-atomic="true"></div>`;

// Keys the player uses itself stop at the player while it has the focus, so the page doesn't scroll
// and its usual listeners (bubbling up to the document or window) don't act on them: a Kindle book
// would turn its page on an arrow key. A page listener that captures keys on the window or document
// runs before the player and still sees them; nothing in the page can prevent that.
const PLAYER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ', 'Escape']);

/**
 * Builds the player. `h` holds the reading's actions (onToggle, onPrev, onNext, onClose, onPick,
 * onSlower, onFaster, onSettings(section?), onVoice (the voice line: choose another voice), onRetry,
 * onSeekParagraph, onFreeVoice; for a backup voice
 * onFallbackChoice('use' | 'skip'), onStayWithBackup, onMainVoice) and what it shows:
 * getState() (content.js's state), getLayout() ({ paragraphs, offsets }, see paragraphs.js) and
 * getReport() (the text a bug report may carry, see diagnostics.js).
 */
export function createPlayer(h) {
  const host = document.createElement('div');
  host.id = 'ai-reader-host';
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; left: 50%; bottom: 20px; transform: translateX(-50%);';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${STYLE}</style>${TEMPLATE}`;
  const $ = (sel) => root.querySelector(sel);
  const $$ = (sel) => [...root.querySelectorAll(sel)];
  const focused = () => root.activeElement; // the focused element inside the player, if any

  // A button marked aria-disabled stays focusable (so the focus isn't lost when, say, the last
  // sentence disables Next), but does nothing.
  const isDisabled = (el) => el.getAttribute('aria-disabled') === 'true';
  function setDisabled(el, disabled) {
    if (disabled) el.setAttribute('aria-disabled', 'true');
    else el.removeAttribute('aria-disabled');
  }
  function onPress(el, handler) {
    el.addEventListener('click', (event) => {
      if (isDisabled(el)) return;
      handler(event);
    });
  }

  onPress($('.play'), () => h.onToggle());
  onPress($('.ring'), () => h.onToggle());
  onPress($('.prev'), () => h.onPrev());
  onPress($('.next'), () => h.onNext());
  onPress($('.close'), () => h.onClose());
  onPress($('.slower'), () => h.onSlower());
  onPress($('.faster'), () => h.onFaster());
  onPress($('.settings'), () => h.onSettings());
  onPress($('.pick'), () => h.onPick());
  onPress($('.min'), () => setMinimized(true));
  onPress($('.expand'), () => setMinimized(false));

  root.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return; // the page shortcuts (Alt+Shift…) go on
    if (event.key === 'Escape' && !$('.card').hidden && event.composedPath().includes($('.card'))) {
      event.preventDefault();
      closeCard({ restoreFocus: true });
    }
    if (PLAYER_KEYS.has(event.key)) event.stopPropagation();
  });

  // --- Where it is: dragged, moved with the arrow keys, kept in the window, remembered per site ---

  // Positions are kept by the service worker (player-placement.js createPlacementStore), which
  // takes the site from this page's address itself.
  const site = siteKey(location.href); // null: a page whose position isn't saved
  let saved = null; // the full player's saved position for this site ({ cx, cy[, preset] }), or null for the default
  let shared = null; // the position kept for every site before 1.7, if any: where a site without its own goes
  let miniAt = null; // the minimised player's { left, top }, when it isn't at the default place
  let fullSize = { width: 640, height: 92 }; // the full player's size when last shown
  let minimized = false;
  let moved = false; // moved before the saved position loaded: that one doesn't apply
  const grips = $$('.grip'); // the full player's handle and the minimised one's
  const menu = $('.menu'); // Position, opened from either handle
  const placeItems = $$('.menu [data-preset]');
  let menuOpener = null; // the handle it was opened from

  function viewport() {
    const standards = document.compatMode === 'CSS1Compat';
    const el = document.documentElement;
    return {
      width: standards && el.clientWidth ? Math.min(innerWidth, el.clientWidth) : innerWidth,
      height: standards && el.clientHeight ? Math.min(innerHeight, el.clientHeight) : innerHeight,
    };
  }
  const rectOf = () => {
    const r = host.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  };
  function place({ left, top }) {
    Object.assign(host.style, { left: `${left}px`, top: `${top}px`, bottom: 'auto', transform: 'none' });
  }
  function placeDefault() {
    Object.assign(host.style, { left: '50%', top: 'auto', bottom: '20px', transform: 'translateX(-50%)' });
  }

  function applyPosition() {
    if (!host.isConnected) return;
    const vp = viewport();
    const size = rectOf();
    if (!minimized && size.width > 0) fullSize = { width: size.width, height: size.height };
    if (saved?.preset === 'bottom-center') {
      placeDefault();
    } else if (saved?.preset) {
      // A place chosen from Position stays against its edges, full or minimised, whatever the window.
      place(presetSpot(saved.preset, size, vp));
    } else if (minimized) {
      if (!miniAt && saved) {
        const full = fromStored(saved, fullSize, vp);
        miniAt = anchoredResize({ ...full, ...fullSize }, size, vp);
      }
      if (miniAt) {
        miniAt = clampPosition(miniAt, size, vp);
        place(miniAt);
      } else placeDefault();
    } else if (saved) {
      place(fromStored(saved, size, vp));
    } else {
      placeDefault();
    }
    positionCard();
    positionMenu();
  }

  // Saves this site's position (null forgets it) at once, not after a pause: the page may be
  // reloaded or left right after a move, and the message is on its way before that.
  function persist(value) {
    if (!site || !chrome.runtime?.id) return; // not a web page, or Narro was updated: nothing to save to
    try {
      chrome.runtime.sendMessage({ type: 'save-player-placement', placement: value }).catch(() => {});
    } catch {}
  }

  // After a drag or an arrow key: remember where it is now, as the full player's position.
  function commitPosition() {
    moved = true;
    const vp = viewport();
    const r = rectOf();
    if (minimized) {
      miniAt = { left: r.left, top: r.top };
      saved = toStored({ ...anchoredResize(r, fullSize, vp), ...fullSize }, vp);
    } else {
      saved = toStored(r, vp);
    }
    persist(saved);
  }

  // A place from the Position menu, for this site. Where it is now is saved too, for the record.
  function choosePlace(name) {
    const vp = viewport();
    const spot = presetSpot(name, fullSize, vp);
    if (!spot) return;
    moved = true;
    miniAt = null;
    saved = { ...(toStored({ ...spot, ...fullSize }, vp) ?? { cx: 0.5, cy: 0.5 }), preset: name };
    applyPosition();
    persist(saved);
  }

  // Forgets this site's own position: the player goes where a site without one goes. Other sites'
  // positions, and the one kept for every site before 1.7, stay as they are.
  function resetPosition() {
    moved = true;
    saved = shared;
    miniAt = null;
    applyPosition();
    persist(null);
  }

  (async () => {
    try {
      // Read through the service worker, after any move this site's last page saved on its way out.
      const res = await chrome.runtime.sendMessage({ type: 'player-placement' });
      shared = isStored(res?.shared) ? { cx: res.shared.cx, cy: res.shared.cy } : null;
      if (!moved) saved = storedPlacement(res?.placement);
      applyPosition();
    } catch {} // Narro was updated, or the page went away meanwhile: the default place stays
  })();
  addEventListener('resize', applyPosition);
  // The player's own size changes too (a narrow window drops some controls): keep it in the window.
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => applyPosition()).observe(host);

  let dragged = false; // a drag just ended: the click that follows it isn't one
  for (const area of [$('.full'), $('.mini')]) {
    area.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const control = e.target.closest('button, .pbar, .info.problem');
      if (control && !control.classList.contains('grip')) return;
      e.preventDefault();
      const start = rectOf();
      const dx = e.clientX - start.left;
      const dy = e.clientY - start.top;
      let dragging = false;
      const move = (ev) => {
        // Start only after a small movement so clicks and double-clicks still reach their target.
        if (!dragging) {
          if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
          dragging = true;
          area.setPointerCapture?.(e.pointerId);
          area.classList.add('dragging');
          closeMenu();
        }
        place(clampPosition({ left: ev.clientX - dx, top: ev.clientY - dy }, start, viewport()));
        positionCard();
      };
      const end = () => {
        removeEventListener('pointermove', move, true);
        removeEventListener('pointerup', end, true);
        removeEventListener('pointercancel', end, true);
        if (!dragging) return;
        area.classList.remove('dragging');
        dragged = true;
        setTimeout(() => { dragged = false; });
        commitPosition();
      };
      // On window: before capture starts, a fast first move can already be outside the player.
      addEventListener('pointermove', move, true);
      addEventListener('pointerup', end, true);
      addEventListener('pointercancel', end, true);
    });
  }

  for (const grip of grips) {
    // Pressing the handle (a click, Enter or Space) opens Position. A drag isn't a press, and the
    // second click of a double-click is the reset's.
    grip.addEventListener('click', (e) => {
      if (dragged || e.detail > 1) return;
      if (menu.hidden) openMenu(grip);
      else closeMenu({ focusGrip: true });
    });
    grip.addEventListener('dblclick', () => {
      closeMenu({ focusGrip: true });
      resetPosition();
    });
    grip.addEventListener('keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'Home') {
        e.preventDefault();
        closeMenu();
        resetPosition();
        return;
      }
      const to = nudge(rectOf(), e.key, { large: e.shiftKey }, viewport());
      if (!to) return;
      e.preventDefault();
      closeMenu();
      place(to);
      positionCard();
      commitPosition();
    });
  }

  // --- Position: the handle's menu of places (Bottom centre, the corners) ---

  // Above the player, or below it when there's more room there, starting at the handle.
  function positionMenu() {
    if (menu.hidden || !host.isConnected) return;
    const vp = viewport();
    const r = host.getBoundingClientRect();
    const from = (menuOpener ?? $('.full .grip')).getBoundingClientRect();
    const width = menu.offsetWidth;
    const left = clampPosition({ left: from.left, top: 0 }, { width, height: 0 }, vp, 12).left;
    menu.style.left = `${Math.round(left - r.left)}px`;
    menu.classList.toggle('below', r.top < vp.height - r.bottom);
  }

  function openMenu(opener) {
    closeCard();
    // Only a place chosen here is ticked: where it was dragged to is none of them, even near one.
    const current = presetOf(saved);
    for (const item of placeItems) item.setAttribute('aria-checked', String(item.dataset.preset === current));
    const title = site ? 'Position on this site' : 'Position'; // a page whose place isn't saved has no site
    const note = current ? '' : 'Now where you moved it';
    $('.menu-title').textContent = title;
    $('.menu-note').textContent = note;
    menu.setAttribute('aria-label', note ? `${title}, ${note.toLowerCase()}` : title);
    menuOpener = opener;
    for (const grip of grips) grip.setAttribute('aria-expanded', String(grip === opener));
    menu.hidden = false;
    positionMenu();
    (placeItems.find((item) => item.dataset.preset === current) ?? placeItems[0]).focus();
  }

  function closeMenu({ focusGrip = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    for (const grip of grips) grip.setAttribute('aria-expanded', 'false');
    if (focusGrip && host.isConnected) $(minimized ? '.mini .grip' : '.full .grip').focus();
  }

  menu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-preset]');
    if (!item) return;
    choosePlace(item.dataset.preset);
    closeMenu({ focusGrip: true });
    $('.announce').textContent = '';
    $('.announce').textContent = `Player moved to the ${item.textContent.toLowerCase()}.`;
  });
  menu.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu({ focusGrip: true });
      return;
    }
    // Tab leaves the menu as if from the handle: back to it, and on from there.
    if (e.key === 'Tab') {
      closeMenu({ focusGrip: true });
      return;
    }
    const at = placeItems.indexOf(focused());
    const last = placeItems.length - 1;
    const to = { ArrowDown: at < last ? at + 1 : 0, ArrowUp: at > 0 ? at - 1 : last, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    placeItems[to].focus();
  });
  // The focus going anywhere else, or a press elsewhere in the player, puts it away.
  menu.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (!to || (!menu.contains(to) && !grips.includes(to))) closeMenu();
  });
  root.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !e.composedPath().some((el) => el === menu || grips.includes(el))) closeMenu();
  });

  // --- Minimise and show again, keeping the edge nearest the window's side where it was ---

  function setMinimized(min) {
    if (min === minimized) return;
    const hadFocus = !!focused();
    const vp = viewport();
    const before = rectOf();
    closeMenu();
    if (min) closeCard();
    minimized = min;
    $('.full').hidden = min;
    $('.mini').hidden = !min;
    if (min) {
      fullSize = { width: before.width, height: before.height };
      // A chosen place keeps its edges; anywhere else keeps the edge nearest the window's side.
      miniAt = saved && !saved.preset ? anchoredResize(before, rectOf(), vp) : null;
      applyPosition();
    } else {
      miniAt = null;
      applyPosition();
    }
    ui.render();
    if (hadFocus) (min ? $('.expand') : $('.min')).focus();
  }

  // --- Play button icon ---

  let shownIcon = 'play';
  let spinnerTimer = null;
  function setIcon(name) {
    shownIcon = name;
    for (const button of [$('.play'), $('.ring')]) {
      if (button.dataset.icon === name) continue; // re-creating the SVG would restart the spinner
      button.dataset.icon = name;
      button.innerHTML = ICONS[name];
      const label = name === 'pause' ? 'Pause' : name === 'loading' ? 'Loading, press to stop' : 'Play';
      button.setAttribute('aria-label', label);
      button.title = name === 'pause' ? 'Pause' : 'Play';
    }
  }

  // --- The position bar ---

  const bar = $('.pbar');
  let segments = [];
  let barKey = null;

  function renderBar(s, { paragraphs, offsets }, busy) {
    const count = s.sentences.length;
    const next = count ? barSegments(paragraphs) : [];
    const key = `${paragraphs.length}|${layoutKey(next)}`;
    const parts = () => [...bar.children];
    if (key !== barKey) {
      // The paragraphs changed (a new page or selection): new parts, keeping the focus on the bar.
      const hadFocus = bar.contains(focused());
      const wasAt = parts().indexOf(focused());
      barKey = key;
      segments = next;
      bar.replaceChildren(...segments.map((segment, k) => {
        const part = document.createElement('button');
        part.type = 'button';
        part.className = 'pseg';
        part.dataset.k = String(k);
        part.tabIndex = -1;
        part.style.flexGrow = String(segment.chars);
        const label = segmentLabel(segment, paragraphs.length);
        part.setAttribute('aria-label', label);
        part.title = label;
        part.innerHTML = '<span class="ptrack"><span class="pfill"></span></span>';
        return part;
      }));
      if (hadFocus && segments.length) parts()[Math.min(Math.max(wasAt, 0), segments.length - 1)].focus();
    }
    const current = count ? segmentIndexOf(segments, paragraphIndexAt(paragraphs, s.idx)) : -1;
    const fills = segmentFills(segments, offsets, s.idx);
    const keyboardOnBar = bar.contains(focused());
    parts().forEach((part, k) => {
      part.firstChild.firstChild.style.width = `${(fills[k] * 100).toFixed(2)}%`;
      if (k === current) part.setAttribute('aria-current', 'true');
      else part.removeAttribute('aria-current');
      setDisabled(part, busy);
      // One tab stop: it follows the paragraph being read, unless the keyboard is on the bar.
      if (!keyboardOnBar) part.tabIndex = k === Math.max(current, 0) ? 0 : -1;
    });
  }

  bar.addEventListener('click', (e) => {
    const part = e.target.closest('.pseg');
    if (!part || isDisabled(part)) return;
    const segment = segments[Number(part.dataset.k)];
    if (segment) h.onSeekParagraph(segment.first);
  });
  bar.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const parts = [...bar.children];
    const to = segmentKeyTarget(e.key, parts.indexOf(focused()), parts.length);
    if (to === null) return;
    e.preventDefault();
    parts.forEach((part, k) => { part.tabIndex = k === to ? 0 : -1; });
    parts[to].focus();
  });

  // --- The status line: the voice, what's happening, or what went wrong ---

  let info = { text: '' };
  let problem = null; // { category, message, detail, advice } while a problem shows

  function placeholder() {
    const s = h.getState();
    if (s.fallback?.notice && s.status !== 'idle') return s.fallback.notice; // "Using backup: …"
    if (s.sourceInfo && s.status !== 'idle') return s.sourceInfo;
    return voiceLabel(readingVoice(s)) || 'Ready';
  }

  let infoTimer = null;
  let fadeTimer = null;
  // Cross-fades the status text to the latest message (or the placeholder).
  function paintInfo() {
    const box = $('.info');
    const text = problem ? problem.advice.title : info.text || placeholder();
    const tone = problem?.advice.tone;
    const classes = { problem: !!problem, error: tone === 'error', lock: tone === 'lock', placeholder: !problem && !info.text, voice: !problem && !!h.onVoice };
    const same = box.dataset.shown === text && Object.entries(classes).every(([name, on]) => box.classList.contains(name) === on);
    if (problem) box.setAttribute('aria-expanded', String(!$('.card').hidden));
    if (same) return;
    box.dataset.shown = text;
    const apply = () => {
      box.querySelector('.text').textContent = text;
      for (const [name, on] of Object.entries(classes)) box.classList.toggle(name, on);
      box.classList.remove('fading');
      if (problem) {
        box.setAttribute('role', 'button');
        box.setAttribute('aria-controls', 'card');
        box.setAttribute('aria-expanded', String(!$('.card').hidden));
        box.tabIndex = 0;
        box.removeAttribute('aria-label');
        box.title = problem.notice ? 'Show more' : 'Show what went wrong';
      } else if (h.onVoice) {
        // The voice, or what's happening: either way, a way to choose another voice.
        for (const name of ['aria-controls', 'aria-expanded']) box.removeAttribute(name);
        box.setAttribute('role', 'button');
        box.setAttribute('aria-label', `${text}. Change voice`);
        box.tabIndex = 0;
        box.title = 'Change voice';
      } else {
        for (const name of ['role', 'aria-controls', 'aria-expanded', 'aria-label', 'tabindex']) box.removeAttribute(name);
        box.title = text;
      }
    };
    clearTimeout(fadeTimer);
    const shown = box.querySelector('.text').textContent;
    if (!shown || problem || box.classList.contains('problem')) return apply(); // first paint and problems: no fade
    // A progress update ("…41%" → "…42%") changes in place; fading every step would flicker.
    const shape = (value) => value.replace(/\d+/g, '#');
    if (shape(shown) === shape(text) && !box.classList.contains('placeholder') === !classes.placeholder) return apply();
    box.classList.add('fading');
    fadeTimer = setTimeout(apply, 140);
  }

  $('.info').addEventListener('click', () => {
    if (!problem) return h.onVoice?.();
    if ($('.card').hidden) openCard();
    else closeCard();
  });
  $('.info').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (!problem && !h.onVoice) return;
    e.preventDefault();
    if (!problem) h.onVoice();
    else if ($('.card').hidden) openCard({ focus: true });
    else closeCard();
  });

  // --- The problem card ---

  function openCard({ focus = false } = {}) {
    if (!problem) return;
    $('.report-text').textContent = h.getReport(); // the facts as they are now
    $('.card').hidden = false;
    positionCard();
    paintInfo();
    if (focus) $('.dismiss').focus();
  }

  function closeCard({ restoreFocus = false } = {}) {
    if ($('.card').hidden) return;
    const hadFocus = $('.card').contains(focused());
    $('.card').hidden = true;
    paintInfo();
    if (restoreFocus || hadFocus) {
      if (problem && !minimized) $('.info').focus();
      else if (!minimized) $('.play').focus();
    }
  }

  // Above the player, or below it when there's more room there; never past the window's sides.
  function positionCard() {
    const card = $('.card');
    if (card.hidden || !host.isConnected) return;
    const vp = viewport();
    const r = host.getBoundingClientRect();
    const width = card.offsetWidth;
    const left = clampPosition({ left: r.left + r.width / 2 - width / 2, top: 0 }, { width, height: 0 }, vp, 12).left;
    card.style.left = `${Math.round(left - r.left)}px`;
    const below = r.top < vp.height - r.bottom;
    card.classList.toggle('below', below);
    card.style.maxHeight = `${Math.max(140, Math.min(460, (below ? vp.height - r.bottom : r.top) - 20))}px`;
  }

  function runAction(action) {
    const fromCard = $('.card').contains(focused());
    if (action === 'settings' || action === 'fallback-settings' || action === 'usage-settings') {
      h.onSettings({ 'fallback-settings': 'fallbacks', 'usage-settings': 'usage' }[action]);
      return;
    }
    // A backup voice (content.js): the reader's answer to a question, or what to do once one reads.
    if (NOTICE_ACTIONS.has(action)) {
      ui.clearNotice();
      if (action === 'fallback-use' || action === 'fallback-skip') h.onFallbackChoice?.(action === 'fallback-use' ? 'use' : 'skip');
      else if (action === 'fallback-stay') h.onStayWithBackup?.();
      else if (action === 'main-voice') h.onMainVoice?.();
      return;
    }
    closeCard();
    if (fromCard && !minimized) $('.play').focus();
    if (action === 'retry') h.onRetry();
    else if (action === 'free-voice') h.onFreeVoice();
  }
  const NOTICE_ACTIONS = new Set(['ok', 'fallback-use', 'fallback-skip', 'fallback-stay', 'main-voice']);

  // Dismissing a note that a backup reads clears it; a question stays open, one click away.
  $('.dismiss').addEventListener('click', () => (problem?.dismissible ? ui.clearNotice() : closeCard({ restoreFocus: true })));
  $('.actions').addEventListener('click', (e) => {
    const button = e.target.closest('button[data-action]');
    if (button && !isDisabled(button)) runAction(button.dataset.action);
  });
  $('.copy').addEventListener('click', async () => {
    const text = h.getReport();
    $('.report-text').textContent = text; // exactly what goes on the clipboard
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Some pages don't allow the clipboard: select the text, so it can be copied by hand.
      try {
        getSelection()?.selectAllChildren($('.report-text'));
        copied = document.execCommand('copy');
      } catch {}
    }
    $('.copy-status').textContent = copied ? 'Copied. Only these facts were copied.' : 'Copy failed: select the text above and copy it.';
  });
  // A press elsewhere on the page puts the card away (the status line brings it back), and Position.
  document.addEventListener('pointerdown', (e) => {
    if (e.composedPath().includes(host)) return;
    closeCard();
    closeMenu();
  }, true);

  // --- Voice visualizer ---
  // The offscreen document sends each clip's levels; the clip's time comes from its progress events
  // and runs on between them at the playback rate. Voices with no audio to measure (system voices),
  // or a clip whose levels haven't arrived, get a gentle made-up movement while playing.
  const bars = $$('.viz i');
  const REST = 0.17;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)'); // absent in test DOMs
  let clip = { levels: null, time: 0, at: null };
  let shown = bars.map(() => REST);
  let vizFrame = 0;

  function clipNow(now) {
    return clip.time + (clip.at === null ? 0 : ((now - clip.at) / 1000) * (h.getState().rate || 1));
  }

  function drawViz(now) {
    vizFrame = 0;
    const playing = h.getState().status === 'playing';
    // Hold the clock while not playing, and restart it from where it stopped.
    if (!playing && clip.at !== null) [clip.time, clip.at] = [clipNow(now), null];
    if (playing && clip.at === null) clip.at = now;
    let targets = bars.map(() => REST);
    if (playing && reducedMotion?.matches) targets = [0.45, 0.7, 0.55, 0.4, 0.3];
    else if (playing && clip.levels) targets = levelsAt(clip.levels, clipNow(now)).map((v) => REST + v * (1 - REST));
    else if (playing) targets = bars.map((_, i) => REST + 0.3 * (1 + Math.sin(now / 180 + i * 1.3)) * (0.6 + 0.4 * Math.sin(now / 530 + i)));
    // Rise quickly, fall back a little slower, like a level meter.
    shown = shown.map((v, i) => v + (targets[i] - v) * (targets[i] > v ? 0.6 : 0.25));
    bars.forEach((el, i) => { el.style.transform = `scaleY(${shown[i].toFixed(3)})`; });
    const settled = shown.every((v, i) => Math.abs(v - targets[i]) < 0.005);
    if (ui.visible && !minimized && (playing || !settled)) vizFrame = requestAnimationFrame(drawViz);
  }

  function animateViz() {
    if (!vizFrame && ui.visible && !minimized) vizFrame = requestAnimationFrame(drawViz);
  }

  // Where the focus was on the page before it came into the player, to give it back on closing.
  let pageFocus = null;
  document.addEventListener('focusin', (e) => {
    if (e.target !== host) pageFocus = e.target;
  }, true);

  const ui = {
    visible: false,
    newClip() {
      clip = { levels: null, time: 0, at: null };
    },
    setLevels(levels) {
      clip.levels = levels;
      animateViz();
    },
    clipTime(time) {
      clip.time = time;
      if (clip.at !== null) clip.at = performance.now();
    },
    // `ready` of the `total` clips after the playing one are ready, holding `seconds` of speech.
    setBuffer({ ready = 0, total = 0, seconds = 0 } = {}) {
      const gauge = $('.buffer');
      const fraction = total ? ready / total : 1; // nothing after this clip: all of it is ready
      gauge.querySelector('b').style.height = `${Math.round(fraction * 100)}%`;
      const text = !total ? 'Buffered to the end'
        : `Buffered ahead: ${Math.round(seconds)} s of speech${ready < total ? ', loading more' : ''}`;
      gauge.title = text;
      gauge.setAttribute('aria-valuenow', fraction.toFixed(2));
      gauge.setAttribute('aria-valuetext', text);
    },
    show() {
      if (!host.isConnected) document.documentElement.append(host);
      ui.visible = true;
      ui.render();
      applyPosition();
    },
    hide() {
      const hadFocus = !!focused();
      closeCard();
      closeMenu();
      cancelAnimationFrame(vizFrame);
      vizFrame = 0;
      // The player comes back full size next time, where it was saved.
      minimized = false;
      miniAt = null;
      $('.full').hidden = false;
      $('.mini').hidden = true;
      host.remove();
      ui.visible = false;
      // Closing the player from inside it gives the focus back to where it was on the page.
      if (hadFocus && pageFocus?.isConnected && !host.contains(pageFocus)) pageFocus.focus?.({ preventScroll: true });
    },
    captureHidden(hidden) {
      host.style.visibility = hidden ? 'hidden' : '';
    },
    render() {
      const s = h.getState();
      const layout = h.getLayout();
      if (s.picking && minimized) setMinimized(false); // its hint and the pick button show in the full player
      animateViz(); // starts with playback, settles back down after it
      // Show the spinner only if loading lasts; between prefetched sentences it would just flash.
      const loading = s.preparing || s.status === 'loading';
      if (!loading) {
        clearTimeout(spinnerTimer);
        spinnerTimer = null;
        shownIcon = s.status === 'playing' ? 'pause' : 'play';
      } else if (!spinnerTimer && shownIcon !== 'loading') {
        spinnerTimer = setTimeout(() => {
          spinnerTimer = null;
          const now = h.getState();
          if (now.preparing || now.status === 'loading') setIcon('loading');
        }, 250);
      }
      setIcon(shownIcon);

      const count = s.sentences.length;
      const busy = s.preparing || s.disconnected;
      const paragraphCount = layout.paragraphs.length;
      const paragraph = count ? paragraphIndexAt(layout.paragraphs, s.idx) : -1;
      $('.pos').textContent = count ? `${s.idx + 1} / ${count}` : '– / –';
      $('.pos-long').textContent = count ? `Sentence ${s.idx + 1} of ${count}` : 'No sentences yet';
      $('.para').textContent = paragraph >= 0 ? `¶ ${paragraph + 1} / ${paragraphCount}` : '';
      $('.rate').textContent = `${s.rate.toFixed(1)}×`;
      $('.pick').setAttribute('aria-pressed', String(!!s.picking));
      $('.buffer').classList.toggle('off', s.settings?.engine === 'system'); // speaks as it goes
      if (s.settings) $('.settings').title = `Settings (voice: ${ENGINES[s.settings.engine]?.label})`;

      // Each control says whether it can do anything now.
      setDisabled($('.prev'), busy || !(count && s.idx > 0));
      setDisabled($('.next'), busy || !(count && s.idx + 1 < count));
      setDisabled($('.play'), !!s.disconnected);
      setDisabled($('.ring'), !!s.disconnected);
      setDisabled($('.slower'), !!s.disconnected || s.rate <= 0.5 + 1e-9);
      setDisabled($('.faster'), !!s.disconnected || s.rate >= 3 - 1e-9);
      setDisabled($('.pick'), !!s.disconnected);
      setDisabled($('.settings'), !!s.disconnected);
      for (const button of $$('.actions button')) setDisabled(button, !!s.disconnected);
      renderBar(s, layout, busy);

      const fraction = count ? readingFraction(layout.offsets, s.idx) : 0;
      $('.ring').style.setProperty('--p', `${(fraction * 100).toFixed(1)}%`);
      $('.ring').title = `${$('.ring').getAttribute('aria-label')} · ${Math.round(fraction * 100)}% read`;
      if (!info.text || problem) paintInfo(); // the placeholder may have changed
    },
    setInfo(text) {
      info = { text: text || '' };
      // Coalesce bursts of status updates.
      if (!infoTimer) {
        infoTimer = setTimeout(() => {
          infoTimer = null;
          paintInfo();
        }, 120);
      }
    },
    // Shows a problem: `category` from diagnostics.js, `message` and `detail` as received.
    showError({ category, message = '', detail = '' }) {
      const s = h.getState();
      const engine = s.settings?.engine;
      const advice = recoveryFor(category, { engine, name: ENGINE_NAMES[engine] || 'the voice', serverCost: engine === 'localServer' ? serverCost(s.settings) : undefined });
      showCard({ category, message, detail, advice });
    },
    /**
     * Shows a note in the same card, not a problem: a question to answer before a backup voice that
     * costs money reads, or that a backup is reading. { title, body, actions: [{ action, label }],
     * dismissible }: a question isn't dismissible (closing the card leaves it open on the status
     * line). The card opens without taking the focus, and nothing from it goes in a bug report.
     */
    showNotice({ title, body = '', actions = [], dismissible = true }) {
      showCard({ category: 'notice', message: '', detail: '', notice: true, dismissible, advice: { title, body, tone: 'info', actions } });
    },
    clearNotice() {
      if (problem?.notice) ui.clearError();
    },
    clearError() {
      if (!problem) return;
      const hadFocus = $('.card').contains(focused()) || focused() === $('.info');
      problem = null;
      $('.card').hidden = true;
      $('.announce').textContent = '';
      paintInfo();
      if (hadFocus && !minimized) $('.play').focus();
    },
  };

  function showCard(shown) {
    const { category, message, detail, advice } = shown;
    const s = h.getState();
    const engine = s.settings?.engine;
    problem = shown;
    const card = $('.card');
    card.classList.toggle('tone-lock', advice.tone === 'lock');
    card.classList.toggle('tone-info', advice.tone === 'info');
    $('.card-icon').innerHTML = ICONS[advice.tone === 'lock' ? 'lock' : advice.tone === 'info' ? 'info' : 'error'];
    $('#card-title').textContent = advice.title;
    const body = OWN_WORDS.has(category) && message ? message : advice.body;
    $('.card-body').textContent = body;
    $('.actions').replaceChildren(...advice.actions.map(({ action, label }, k) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `text-button${k === 0 ? ' primary' : ''}`;
      button.dataset.action = action;
      button.textContent = label;
      if (action === 'free-voice') button.title = "Saves it as your voice. Change it back in Narro's popup.";
      return button;
    }));
    const said = $('.said');
    $('.said-title').textContent = `What ${ENGINE_NAMES[engine] || 'the voice'} said`;
    said.hidden = !message || OWN_WORDS.has(category) || SAID_IN_FULL.has(category);
    said.open = false;
    $('.said-text').textContent = said.hidden ? '' : message;
    $('.said-raw').hidden = said.hidden || !detail;
    $('.said-raw').textContent = said.hidden ? '' : detail;
    $('.report').open = false;
    $('.report').hidden = !!shown.notice; // a note is no problem to report
    $('.copy-status').textContent = 'Only these facts are copied: never API keys, addresses, or what you\'re reading.';
    clearTimeout(infoTimer);
    infoTimer = null;
    // The full player shows the card; the focus moves there only if it was in the minimised one.
    if (minimized) {
      const hadFocus = !!focused();
      setMinimized(false);
      if (hadFocus) $('.play').focus();
    }
    ui.render();
    openCard();
    // Said once, without taking the focus from where it is.
    $('.announce').textContent = '';
    $('.announce').textContent = [advice.title, body].filter(Boolean).join('. ');
  }
  return ui;
}
