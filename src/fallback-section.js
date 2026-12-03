// The settings page's Fallbacks section (settings-sections.js): the main voice, then up to three
// voices tried in order when it fails (voice-picker-host.js attachFallbackChain), and how a fallback
// behaves: when reading goes back to the first voice, whether the player says so, and whether a
// fallback that may cost money asks first (fallback.js fallbackPrefs). Words from the approved design.
//
// The page gives `page`: { settings() → the page's own settings, save() → saves them as its other
// fields do, sources() → { models, live, today }, ready → settles once they've loaded }, so a
// change here and one in another section are saved together and never undo each other. A
// `refresh` event on the panel draws it again (the settings changed elsewhere, or the date did).

import { fallbackPrefs } from './fallback.js';
import { attachFallbackChain } from './voice-picker-host.js';

const GO_BACK = [['paragraph', 'At the next paragraph'], ['page', 'At the next page'], ['manual', 'Only when I choose']];

export const FALLBACK_SECTION = {
  id: 'fallbacks',
  label: 'Fallbacks',
  icon: 'layers',
  before: 'reading',
  mount(panel, { page }) {
    page.ready.then(() => draw(panel, page));
  },
};

function draw(panel, page) {
  const doc = panel.ownerDocument;
  panel.innerHTML = `
    <header class="panel-head">
      <h2>Fallbacks</h2>
      <p class="lead">If the voice in use fails (no credit, offline, a server that doesn't answer, locked keys), Narro carries on with the next voice here, in order, and tells you. Up to three.</p>
    </header>
    <ol class="chain" aria-label="Voices, in the order Narro tries them"></ol>
    <p class="sr-only" role="status"></p>
    <div class="group">
      <label class="field"><span>Go back to the first voice</span><select data-pref="goBack"></select></label>
      <label class="switch-row"><span>Tell me when a fallback is used<span class="sub">A short note on the player, which can be dismissed.</span></span><input type="checkbox" role="switch" data-pref="notify"></label>
      <label class="switch-row"><span>Ask before falling back to a paid voice<span class="sub">So a free voice failing never starts spending. Servers you haven't marked free are asked about too. Nothing is sent to it until you agree.</span></span><input type="checkbox" role="switch" data-pref="askPaid"></label>
    </div>`;
  const goBack = panel.querySelector('[data-pref="goBack"]');
  goBack.append(...GO_BACK.map(([value, text]) => Object.assign(doc.createElement('option'), { value, textContent: text })));

  const setPrefs = (change) => {
    const settings = page.settings();
    settings.fallbackPrefs = { ...fallbackPrefs(settings), ...change };
    page.save();
  };
  goBack.addEventListener('change', () => setPrefs({ goBack: goBack.value }));
  for (const name of ['notify', 'askPaid']) {
    const box = panel.querySelector(`[data-pref="${name}"]`);
    box.addEventListener('change', () => setPrefs({ [name]: box.checked }));
  }
  function showPrefs() {
    const prefs = fallbackPrefs(page.settings());
    goBack.value = prefs.goBack;
    panel.querySelector('[data-pref="notify"]').checked = prefs.notify;
    panel.querySelector('[data-pref="askPaid"]').checked = prefs.askPaid;
  }

  const chain = attachFallbackChain(panel.querySelector('.chain'), panel.querySelector('[role=status]'), {
    getSettings: page.settings,
    models: () => page.sources().models,
    save(fallbacks) {
      page.settings().fallbacks = fallbacks;
      page.save();
    },
  });
  showPrefs();
  panel.addEventListener('refresh', () => {
    showPrefs();
    chain.refresh();
  });
}
