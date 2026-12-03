// Small pieces both of Narro's pages use: icons, the show/hide button on secret fields, filling a
// dropdown from a list of choices, and the speed slider's filled track. No settings or Chrome calls.

// Line icons (24 × 24, drawn with the stroke) and filled ones (FILLED), from the approved mockup.
const PATHS = {
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.7-1.5"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 13l9 5 9-5"/>',
  warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  cloud: '<path d="M17.5 19H8a5 5 0 1 1 .9-9.9A6 6 0 0 1 20 11.5a4 4 0 0 1-2.5 7.5z"/>',
  offline: '<path d="M5 12.6a10 10 0 0 1 14 0M8.5 16.1a5 5 0 0 1 7 0M12 19.5h.01"/>',
  download: '<path d="M12 3v12m0 0-4-4m4 4 4-4M4 19h16"/>',
  coin: '<circle cx="12" cy="12" r="9"/><path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6.5v11"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M16 7l3 3M14 9l2 2"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  voice: '<path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
};
const FILLED = {
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
};

/** An inline SVG icon, hidden from assistive technology; its button or text carries the name. */
export function icon(name, className = '') {
  const filled = Object.hasOwn(FILLED, name);
  const body = filled ? FILLED[name] : PATHS[name];
  if (!body) throw new Error(`No icon called ${name}`);
  return `<svg class="i${filled ? ' f' : ''}${className ? ` ${className}` : ''}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;
}

const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1M6.6 6.6A17.4 17.4 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

/**
 * Adds a show/hide button inside each `.secret input` under `root` that hasn't one yet. Each is named
 * for what it shows (data-secret-name, else "API key"). The field's `conceal` event hides it again.
 */
export function addRevealButtons(root) {
  const doc = root.ownerDocument ?? root;
  for (const input of root.querySelectorAll('.secret input')) {
    if (input.nextElementSibling?.classList.contains('reveal')) continue;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'reveal';
    const secret = input.dataset.secretName || 'API key';
    const render = () => {
      const shown = input.type === 'text';
      button.innerHTML = shown ? EYE_OFF : EYE;
      button.setAttribute('aria-label', shown ? `Hide ${secret}` : `Show ${secret}`);
      button.setAttribute('aria-pressed', String(shown));
      button.title = button.getAttribute('aria-label');
    };
    button.addEventListener('click', () => {
      input.type = input.type === 'password' ? 'text' : 'password';
      render();
    });
    input.addEventListener('conceal', () => {
      input.type = 'password';
      render();
    });
    render();
    input.after(button);
  }
}

/**
 * Puts `choices` ([{ value, label, detail?, group? }]) into a <select>, in groups where given, and
 * selects `current`. A current value missing from the choices is added first, so a saved choice is
 * never changed unasked. Returns the select.
 */
export function fillChoices(select, choices, current) {
  const doc = select.ownerDocument;
  const win = doc.defaultView;
  const option = ({ value, label, detail }) => {
    const element = new win.Option(label, value);
    if (detail) element.dataset.detail = detail;
    return element;
  };
  const nodes = [];
  const groups = new Map();
  for (const choice of choices) {
    if (!choice.group) {
      nodes.push(option(choice));
      continue;
    }
    if (!groups.has(choice.group)) {
      const group = doc.createElement('optgroup');
      group.label = choice.group;
      groups.set(choice.group, group);
      nodes.push(group);
    }
    groups.get(choice.group).append(option(choice));
  }
  const known = choices.some((choice) => choice.value === current);
  if (current != null && !known) nodes.unshift(option({ value: current, label: current || 'Default' }));
  select.replaceChildren(...nodes);
  select.value = current ?? '';
  return select;
}

/** The speed slider's green fill follows its value. */
export function updateRangeFill(range) {
  const { min, max, value } = range;
  range.style.setProperty('--fill', `${((value - min) / (max - min)) * 100}%`);
}

/** A speed as Narro shows it: "1.2×". */
export const rateText = (rate) => `${Number(rate).toFixed(1)}×`;

/** A speed kept to Narro's range and steps: 0.5× to 3×, in tenths. */
export const clampRate = (rate) => Math.round(Math.min(3, Math.max(0.5, Number(rate) || 1)) * 10) / 10;

/** How long reading `words` takes at `rate`, in words: about 155 words a minute at 1×, so an estimate. */
export function readingTime(words, rate = 1) {
  const seconds = Math.max(1, Math.round((words / (155 * clampRate(rate))) * 60));
  if (seconds < 60) return `about ${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.round(seconds / 60);
  return `about ${minutes} minute${minutes === 1 ? '' : 's'}`;
}
