// Content script: builds the reading list, drives sentence-by-sentence playback,
// highlights the current sentence and shows the floating player.
import { buildSentences, findContentRoot, sentenceAt, sentencesIn } from './text.js';
import { getSettings, speechFields, GEMINI_VOICES, KITTEN_VOICES, KOKORO_VOICES, OPENAI_VOICES, SUPERTONIC_VOICES } from './settings.js';
import { createKindleReader, isKindleUrl, visualSentenceAt } from './kindle.js';
import { chunkBounds, chunkEnd, chunkLimits, chunkText, sentenceAtFraction, sentenceEndFraction, startsNewBlock } from './chunks.js';
import { pageKey, loadPosition, savePosition, clearPosition, findPosition } from './positions.js';
import { PAGE_SHORTCUTS } from './shortcuts.js';
import { charOffsets, paragraphStart, paragraphsOf, readingPosition } from './paragraphs.js';
import { browserFacts, classifyError, diagnosticFacts, diagnosticsText, httpStatus } from './diagnostics.js';
import { createPlayer } from './player.js';
import { fallbackPrefs, fallbackCard, fallbackQuestion } from './fallback.js';
import { serverCost } from './local-profiles.js';
import MODELS from './models.json';

// Seconds of the second-to-last sentence left when a Kindle page is turned early (as in offscreen.js).
const EARLY_TURN_LEAD = 1.5;
// Clips synthesized ahead of the one playing (up to 16 sentences, usually a minute or more), so a
// slow or briefly lost connection doesn't stop the reading.
const PREFETCH_CHUNKS = 4;
// Clips of one sentence when starting or jumping. The second is ready long before the first ends,
// and the full clip after it is synthesized while that plays, so there's no wait between them.
const QUICK_START_CLIPS = 2;

if (!window.__aiReader) {
  window.__aiReader = true;
  main();
}

function main() {
  const state = {
    sentences: [],
    idx: 0,
    seq: 0,
    chunk: null, // { start, end }: sentences in the clip being spoken
    status: 'idle', // idle | loading | playing | paused
    rate: 1,
    settings: null,
    picking: false, // choosing a start sentence with the mouse
    preparing: false,
    sourceInfo: '',
    quick: 0, // one-sentence clips still to come after a start or jump
    selectionOnly: false, // reading just the selected text, not the page
    error: null, // { category, status } of the problem the player shows, for its report
    disconnected: false, // Narro was updated or reloaded: this player can only close
    fallback: null, // { engine, options, notice, sticky }: a backup voice reading on (background.js)
    decision: null, // { ask, card }: a question about a backup that may cost money, waiting for the reader
    toMain: false, // the next clip goes back to the main voice (fallback.js fallbackPrefs goBack)
  };
  // The reading list as paragraphs (paragraphs.js), worked out again only when the list changes.
  let layoutCache = { sentences: null, paragraphs: [], offsets: [0] };
  function layout() {
    if (layoutCache.sentences !== state.sentences) {
      layoutCache = { sentences: state.sentences, paragraphs: paragraphsOf(state.sentences), offsets: charOffsets(state.sentences) };
    }
    return layoutCache;
  }
  let preparation;
  // The user turned the page (or resized the window) themselves. The reader's own page turn is
  // handled by nextKindlePage(), which clears this monitor before pressing Next.
  const kindle = isKindleUrl(location.href) ? createKindleReader(() => {
    cancelPick();
    const reading = state.status === 'playing' || state.status === 'loading' || state.preparing || newPageTimer !== null;
    stop({ report: false }); // carrying on with the new page isn't a stop for the badge or popup
    if (reading) readNewPage();
    else {
      ui.setInfo('Kindle page changed — press Play to read it.'); // paused: stay quiet
      reportStatus();
    }
  }) : null;

  // Starts reading the page now showing, after a short pause so rapid page flips settle on the
  // last one. Resumes at the remembered sentence if it's the same page (e.g. after a resize).
  let newPageTimer = null;
  let newPageRetries = 0;
  function readNewPage() {
    clearTimeout(newPageTimer);
    ui.show();
    ui.setInfo('Reading the new page…');
    newPageTimer = setTimeout(() => {
      newPageTimer = null;
      start();
    }, 400);
    reportStatus();
  }

  // --- Highlighting -----------------------------------------------------------------------------

  const style = document.createElement('style');
  style.textContent = `
    ::highlight(ai-reader-sentence) { background-color: #ffe066; color: #111; }
    ::highlight(ai-reader-block) { background-color: rgba(255, 224, 102, 0.22); }
    ::highlight(ai-reader-pick) { background-color: rgba(96, 165, 250, 0.35); }
    html.ai-reader-picking, html.ai-reader-picking * { cursor: crosshair !important; }
  `;
  document.head.append(style);

  function highlight(i) {
    const s = state.sentences[i];
    if (kindle) return kindle.highlight(upcoming ? null : s);
    if (!s || !globalThis.CSS?.highlights) return;
    const block = document.createRange();
    block.selectNodeContents(s.el);
    const blockHl = new Highlight(block);
    const sentenceHl = new Highlight(s.range);
    sentenceHl.priority = 1;
    CSS.highlights.set('ai-reader-block', blockHl);
    CSS.highlights.set('ai-reader-sentence', sentenceHl);
    if (state.settings?.autoScroll) scrollToRange(s.range);
  }

  function clearHighlight() {
    kindle?.clear();
    CSS.highlights?.delete('ai-reader-sentence');
    CSS.highlights?.delete('ai-reader-block');
  }

  // Absent in test DOMs.
  const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  function scrollToRange(range) {
    const rect = range.getBoundingClientRect();
    const margin = 80;
    if (rect.top < margin || rect.bottom > innerHeight - margin - 80) {
      scrollBy({ top: rect.top - innerHeight / 3, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }
  }

  // --- Reading list -----------------------------------------------------------------------------

  const pageLang = () => document.documentElement.lang || navigator.language || 'en';

  function build() {
    const root = findContentRoot();
    state.sentences = buildSentences(root, { lang: pageLang(), skipIncompleteLast: state.settings.skipIncompleteLast });
  }

  // Just the selected text. Its sentences come from the part of the page around it rather than the
  // main article, so text in a sidebar or a post can be read too; a sentence it only partly covers
  // is cut to the selection. A last sentence without a full stop is kept: it was chosen.
  function buildSelection(selection) {
    let root = selection.commonAncestorContainer;
    if (root.nodeType !== Node.ELEMENT_NODE) root = root.parentElement;
    root = root?.closest('p, blockquote, li, dd, td, th, div, article, section, main') || document.body;
    state.sentences = sentencesIn(buildSentences(root, { lang: pageLang(), skipIncompleteLast: false }), selection);
  }

  // The selected text on the page, as a Range, or null.
  function selectedRange() {
    const sel = getSelection();
    return sel && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null;
  }

  function firstVisibleSentence() {
    if (kindle) return 0;
    for (let i = 0; i < state.sentences.length; i++) {
      const r = state.sentences[i].range.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight && r.width > 0) return i;
    }
    return 0;
  }

  function selectionStart() {
    if (kindle) return -1;
    const sel = getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return -1;
    const r = sel.getRangeAt(0);
    return sentenceAt(state.sentences, r.startContainer, r.startOffset);
  }

  // --- Playback ---------------------------------------------------------------------------------

  // After the extension is updated or reloaded (Chrome does this while it's idle), this script can
  // no longer reach it: sendMessage would throw, leaving the player stuck.
  const connected = () => !!chrome.runtime?.id;
  function send(msg) {
    if (!connected()) return Promise.resolve({ error: 'Narro was updated or reloaded.', code: 'disconnected' });
    return chrome.runtime.sendMessage(msg).catch((e) => ({ error: e.message, code: connected() ? undefined : 'disconnected' }));
  }

  // Stops this player for good and says how to carry on: the toolbar button or a shortcut starts
  // the updated Narro, which replaces it. Only closing it is left.
  function disconnected() {
    state.disconnected = true;
    fail('Narro was updated. Start reading again from its toolbar button.', { code: 'disconnected' });
  }

  // --- Where reading left off on this page ---
  const positionKey = () => pageKey(location, kindle ? new URL(location.href).searchParams.get('asin') : null);

  function rememberPosition() {
    // On Kindle the page may already have turned under the old page's last sentence; the new
    // page's first sentence is saved when it starts.
    if (!state.sentences[state.idx] || (kindle && upcoming) || state.selectionOnly) return;
    savePosition(chrome.storage.local, positionKey(), state.sentences, state.idx).catch(() => {});
  }

  function forgetPosition() {
    clearPosition(chrome.storage.local, positionKey()).catch(() => {});
  }

  const BLOCK_PAUSE_MS = 250; // silence between blocks of text

  // The voice reading: a backup's once one has taken over (its engine and speech settings, no key).
  const readingSettings = () => (state.fallback && state.settings
    ? { ...state.settings, engine: state.fallback.engine, [state.fallback.engine]: state.fallback.options }
    : state.settings);
  // System voices don't report playback progress, so they get one sentence per request.
  const singleSentence = () => readingSettings()?.engine === 'system';
  const limits = () => chunkLimits(readingSettings());

  // The next `count` chunks starting at sentence `from`, as text; the first `quick` are one sentence.
  function chunksFrom(sentences, from, count, quick = 0) {
    const texts = [];
    for (let start = from; texts.length < count && start < sentences.length;) {
      const end = chunkEnd(sentences, start, { first: texts.length < quick, single: singleSentence(), limits: limits() });
      texts.push(chunkText(sentences, start, end));
      start = end + 1;
    }
    return texts;
  }

  // Speaks sentences from `i` as one clip (a chunk); the highlight follows playback progress.
  // `first`: starting or jumping, so begin with single sentences (QUICK_START_CLIPS) for a quick start.
  // Open while reading: when this page is refreshed or closed, Chrome closes the port and the
  // background stops the audio. Reconnects if the background restarted in the meantime.
  let lifeline = null;
  function holdLifeline() {
    if (lifeline) return;
    try {
      lifeline = chrome.runtime.connect({ name: 'reader' });
    } catch {
      return; // extension reloaded; nothing to keep alive
    }
    lifeline.onDisconnect.addListener(() => {
      lifeline = null;
      if (state.status !== 'idle' || state.preparing) holdLifeline();
    });
  }

  async function play(i, { first = true } = {}) {
    if (!connected()) return disconnected();
    if (state.preparing) return;
    holdLifeline();
    if (kindle && i === state.sentences.length && i > 0 && state.settings?.autoTurnPages) return nextKindlePage();
    if (i < 0 || i >= state.sentences.length) return finish();
    state.idx = i;
    voidDecision(); // reading moved on: a question about a backup no longer applies
    clearError();
    rememberPosition();
    const quick = first || state.quick > 0;
    state.quick = first ? QUICK_START_CLIPS - 1 : Math.max(0, state.quick - 1);
    let start = i;
    let end = chunkEnd(state.sentences, i, { first: quick, single: singleSentence(), limits: limits() });
    state.chunk = { start, end };
    const seq = ++state.seq;
    ui.newClip();
    if (first) ui.setBuffer({ total: 1 }); // empty until the offscreen document reports
    setStatus('loading');
    highlight(i);
    if (first && !singleSentence()) {
      // Jumping into a clip that's still cached (going back, say): play it from this sentence.
      const clip = await cachedClip(i);
      if (seq !== state.seq) return;
      if (clip) {
        [start, end] = clip;
        state.quick = 0; // the clips after a cached one are likely cached too
      }
      state.chunk = { start, end };
    }
    const startAt = start < i ? sentenceEndFraction(state.sentences, start, end, i - 1) : 0;
    const prefetch = chunksFrom(state.sentences, end + 1, PREFETCH_CHUNKS, state.quick);
    const main = state.toMain;
    state.toMain = false;
    const res = await send({ type: 'speak', seq, text: chunkText(state.sentences, start, end), prefetch, startAt, main });
    if (res?.error && seq === state.seq) {
      if (res.code === 'disconnected') disconnected();
      else fail(res.error, { code: res.code });
    } else if (res && seq === state.seq) {
      syncBackup(res.backup);
    }
  }

  // --- Backup voices (fallback.js; background.js decides which voice reads) ---

  const text = (value) => (typeof value === 'string' ? value : '');

  // A backup reads (a 'fallback' event, or the 'speak' reply naming one): sentences are grouped for
  // it, and the player says so unless the reader turned that off. `announce`: with the note's card.
  function backupReads(backup, { announce = false } = {}) {
    const voice = backup?.voice;
    if (!voice || typeof voice.engine !== 'string') return false;
    const prefs = fallbackPrefs(state.settings);
    const sticky = backup.sticky === true;
    state.fallback = {
      engine: voice.engine,
      options: voice.options && typeof voice.options === 'object' ? voice.options : {},
      notice: prefs.notify ? text(backup.notice) : '',
      sticky,
      // Took over at the spending limit: the main voice would only be held back again, so this
      // backup reads to the end of the reading (the next reading tries the main voice first).
      held: backup.reason === 'budget',
    };
    if (announce && prefs.notify) {
      ui.showNotice(fallbackCard({
        from: text(backup.from), to: text(backup.to), main: text(backup.main), reason: backup.reason,
        goBack: sticky ? 'manual' : prefs.goBack,
        // The main voice is a saved server: what it was said to cost, for how the card explains the limit.
        mainCost: state.settings?.engine === 'localServer' ? serverCost(state.settings) : undefined,
      }));
    }
    return true;
  }

  // The voice the background read the last clip with: a backup kept from an earlier reading starts
  // reading here, or the one this page thought was reading no longer does.
  function syncBackup(backup) {
    if (backup && !state.fallback) {
      // Not why it took over, long ago: only that it reads, and how to go back.
      backupReads({ ...backup, reason: null }, { announce: backup.sticky === true });
      ui.render();
    } else if (!backup && state.fallback) {
      state.fallback = null;
      ui.clearNotice();
      ui.render();
    }
  }

  // Back to the main voice from the next clip (background.js applies it with that 'speak').
  function backToMainVoice() {
    state.fallback = null;
    state.toMain = true;
    ui.clearNotice();
    ui.setInfo('');
  }

  // A paragraph or page starts: back to the main voice if the reader's preference says so here.
  function goBackAt(boundary) {
    if (!state.fallback || state.fallback.sticky || state.fallback.held) return;
    const { goBack } = fallbackPrefs(state.settings);
    if (goBack === 'paragraph' || (goBack === 'page' && boundary === 'page')) backToMainVoice();
  }

  // A question about a backup that may cost money ('fallback-ask'): the reading waits, paused, for
  // the reader's answer. Nothing has gone to that voice; background.js sends nothing until 'use'.
  function askAboutBackup(msg) {
    if (typeof msg.ask !== 'string') return;
    const card = fallbackQuestion({
      from: text(msg.from), to: text(msg.to), reason: msg.reason, tier: msg.tier, receiver: text(msg.receiver), price: text(msg.price),
    });
    state.decision = { ask: msg.ask, card };
    setStatus('paused');
    ui.show();
    ui.showNotice({ ...card, dismissible: false });
  }

  function voidDecision() {
    if (!state.decision) return;
    state.decision = null;
    ui.clearNotice();
  }

  async function answerBackup(choice) {
    const { decision } = state;
    if (!decision) return;
    state.decision = null;
    const seq = state.seq;
    setStatus('loading');
    const reply = await send({ type: 'fallback-decision', ask: decision.ask, choice });
    if (seq !== state.seq || state.status !== 'loading') return; // the reader moved on meanwhile
    // 'fallback' (it reads), another question, or the main voice's error when none is left.
    if (reply?.event && reply.event !== 'fallback-void' && reply.seq === seq) speechEvent(reply);
    else setStatus('paused'); // play reads on with the main voice
  }

  function stayWithBackup() {
    if (!state.fallback) return;
    state.fallback.sticky = true;
    send({ type: 'fallback-stay' });
  }

  function useMainVoice() {
    send({ type: 'fallback-back' });
    backToMainVoice();
    if (state.status === 'playing' || state.status === 'loading') play(state.idx);
  }

  // A cached clip holding sentence `i` ([start, end]), preferring the one that starts nearest it:
  // the regular clip, or one that began after a jump inside it.
  async function cachedClip(i) {
    const [first, end] = chunkBounds(state.sentences, i, limits());
    const clips = [];
    for (let start = i; start >= first; start--) clips.push([start, end]);
    const res = await send({ type: 'cached', texts: clips.map(([start]) => chunkText(state.sentences, start, end)) });
    return clips[res?.index] ?? null;
  }

  function followProgress(time, duration) {
    const { chunk } = state;
    if (!chunk || chunk.start === chunk.end || !(duration > 0)) return;
    const i = sentenceAtFraction(state.sentences, chunk.start, chunk.end, time / duration);
    if (i !== state.idx) {
      state.idx = i;
      highlight(i);
      ui.render();
      rememberPosition();
      reportStatus(); // the popup follows the sentence
    }
    // When the page's last two sentences share this clip there is no clip boundary between them:
    // turn the page when the second-to-last sentence has about EARLY_TURN_LEAD seconds left.
    const last = state.sentences.length - 1;
    if (kindle && chunk.end === last && chunk.start < last) {
      const secondLastEnds = sentenceEndFraction(state.sentences, chunk.start, chunk.end, last - 1) * duration;
      if ((secondLastEnds - time) / (state.rate || 1) <= EARLY_TURN_LEAD) turnEarly();
    }
  }

  function pause() {
    if (state.status !== 'playing' && state.status !== 'loading') return;
    setStatus('paused');
    send({ type: 'pause' });
  }

  async function resume() {
    if (state.status !== 'paused') return;
    if (state.decision) return ui.showNotice({ ...state.decision.card, dismissible: false }); // answer first
    setStatus('loading');
    const res = await send({ type: 'resume', seq: state.seq });
    if (!res?.resumed) play(state.idx); // audio was lost (e.g. offscreen page closed while paused)
  }

  // End of a Kindle page: turn it and keep reading. Text cut off at the turn is carried over.
  // Next Kindle page, possibly started early while the last sentence was still playing.
  let upcoming = null; // { controller, promise }

  function kindleStatus(message) {
    if (message.startsWith('Kindle:')) state.sourceInfo = message;
    ui.setInfo(message);
  }

  // Turns the page and reads it without touching the current reading list.
  // Resolves { sentences } | { end: true } | { error } | null if aborted.
  async function loadNextKindlePage(signal) {
    try {
      kindle.highlight(null);
      ui.setInfo('Turning page…');
      const turned = await kindle.turnPage(signal, { onWaiting: () => ui.setInfo('Turning the page when the Kindle tab is visible again…') });
      if (!turned) return { end: true };
      const sentences = await kindle.read({ lang: 'en', skipIncompleteLast: state.settings.skipIncompleteLast }, signal,
        kindleStatus, (hidden) => ui.captureHidden(hidden));
      signal.throwIfAborted();
      if (!sentences.length) return { error: 'No readable English text found. Try a larger font and a text page rather than the cover.', code: 'no-text' };
      // Have the voice ready for the new page by the time the current sentence ends.
      send({ type: 'prefetch', texts: chunksFrom(sentences, 0, 2) });
      return { sentences };
    } catch (error) {
      return signal.aborted ? null : { error: error.message, pageChanged: !!error.pageChanged, code: 'kindle' };
    }
  }

  function startNextKindlePage() {
    if (!upcoming) {
      const controller = new AbortController();
      upcoming = { controller, promise: loadNextKindlePage(controller.signal) };
    }
    return upcoming;
  }

  // Turn the page while the page's last sentence is still to be heard, so turning, OCR and voice
  // prefetch overlap playback. Called when a clip nearly ends, and (via followProgress) when the
  // second-to-last sentence nearly ends inside a clip that also holds the last one. Only clips
  // that reach the second-to-last sentence qualify; a one-sentence page turns on that one.
  function turnEarly() {
    if (!kindle || upcoming || state.preparing || !state.settings?.autoTurnPages || !state.settings.earlyPageTurn) return;
    if (state.chunk && state.chunk.end >= Math.max(0, state.sentences.length - 2)) startNextKindlePage();
  }

  // End of a Kindle page: continue on the next one. Text cut off at the turn is carried over.
  async function nextKindlePage() {
    const seq = ++state.seq; // ignore late events from the last sentence
    const pending = startNextKindlePage();
    preparation = pending.controller;
    state.preparing = true;
    setStatus('loading');
    const result = await pending.promise;
    if (upcoming === pending) upcoming = null;
    if (preparation === pending.controller) {
      preparation = null;
      state.preparing = false;
    }
    if (seq !== state.seq || !result) return; // stopped meanwhile
    if (result.end) {
      setStatus('idle');
      clearHighlight();
      forgetPosition();
      ui.setInfo('Reached the end of the book.');
      return;
    }
    if (result.pageChanged) return readNewPage(); // the user turned the page during our own turn
    if (result.error) return fail(result.error, { code: result.code });
    state.sentences = result.sentences;
    state.quick = 0;
    goBackAt('page');
    play(0, { first: false }); // its first chunk was prefetched while the last page finished
  }

  // `selection`: read just this Range instead of the page.
  async function prepare({ selection = null } = {}) {
    preparation?.abort();
    const controller = new AbortController();
    preparation = controller;
    state.preparing = true;
    reportStatus();
    let prepared = false;
    try {
      state.settings = await getSettings();
      controller.signal.throwIfAborted();
      state.rate = state.settings.rate;
      if (kindle) {
        state.sentences = [];
        state.sourceInfo = '';
        kindle.clear();
        ui.show();
        state.sentences = await kindle.read({ lang: 'en', skipIncompleteLast: state.settings.skipIncompleteLast }, controller.signal,
          kindleStatus, (hidden) => ui.captureHidden(hidden));
      } else if (selection) buildSelection(selection);
      else build();
      controller.signal.throwIfAborted();
      state.selectionOnly = !!selection;
      if (state.sentences.length) {
        newPageRetries = 0;
        prepared = true;
        return true;
      }
      fail(kindle ? 'No readable English text found. Try a larger font and a text page rather than the cover.'
        : selection ? 'No readable text in the selection.' : 'No readable text found on this page.', { code: 'no-text' });
      return false;
    } catch (error) {
      if (controller.signal.aborted) return false;
      // The page changed again while it was being recognized: read the latest one instead.
      if (error.pageChanged && newPageRetries++ < 3) {
        kindle.clear(); // stop the old page's change monitor; the new read starts its own
        readNewPage();
        return false;
      }
      fail(error.message, { code: kindle ? 'kindle' : error.code });
      return false;
    } finally {
      if (preparation === controller) {
        state.preparing = false;
        preparation = null;
        ui.render();
        if (!prepared) reportStatus(); // on success, playing starts next: no "stopped" in between
      }
    }
  }

  async function start(fromSelection = false) {
    if (!connected()) return disconnected();
    if (!(await prepare())) return;
    let i = selectionStart();
    let resumed = false;
    if (i < 0 && !fromSelection) {
      // Resume where reading stopped on this page. Websites can fall back to the saved position;
      // Kindle needs the same sentence on the page that's open.
      const saved = await loadPosition(chrome.storage.local, positionKey()).catch(() => null);
      i = findPosition(state.sentences, saved, { allowIndex: !kindle });
      resumed = i >= 0;
    }
    if (i < 0) i = fromSelection ? 0 : firstVisibleSentence();
    ui.show();
    play(i);
    if (resumed && i > 0) ui.setInfo('Resuming where you left off');
  }

  // Reads the selected text and stops at its end.
  async function readSelection() {
    if (!connected()) return disconnected();
    const selection = kindle ? null : selectedRange();
    if (!selection) {
      ui.show();
      showProblem(kindle ? "Kindle Cloud Reader pages can't be read by selection." : 'Select some text on the page first.', { code: 'no-text' });
      return;
    }
    if (!(await prepare({ selection }))) return;
    ui.show();
    play(0);
  }

  function stop({ report = true } = {}) {
    clearTimeout(newPageTimer);
    newPageTimer = null;
    preparation?.abort();
    upcoming?.controller.abort();
    upcoming = null;
    state.preparing = false;
    state.seq++;
    state.chunk = null;
    state.fallback = null; // the next reading starts with the main voice (unless one is kept)
    voidDecision();
    ui.clearNotice(); // a note about a backup was about this reading
    if (!kindle || state.status !== 'idle') send({ type: 'stop' });
    if (kindle) state.sentences = [];
    setStatus('idle', { report });
    clearHighlight();
  }

  function finish() {
    stop();
    state.idx = 0;
    if (!state.selectionOnly) forgetPosition(); // read to the end: next time starts afresh
    ui.setInfo('Finished');
  }

  // Stops, and shows what went wrong with what can be done about it (diagnostics.js). `code`,
  // `status` and `timedOut` are Narro's own facts about the error; `message` and `detail` may hold a
  // server's words, which the player shows but never puts in a report.
  function fail(message, facts = {}) {
    stop();
    ui.show();
    showProblem(message, facts);
  }

  function showProblem(message, { detail = '', code, status, timedOut } = {}) {
    const category = classifyError({ code, status, timedOut, engine: state.settings?.engine, online: navigator.onLine });
    state.error = { category, status: httpStatus(status) };
    ui.showError({ category, message: String(message || ''), detail: typeof detail === 'string' ? detail : '' });
  }

  function clearError() {
    if (!state.error) return;
    state.error = null;
    ui.clearError();
  }

  function toggle() {
    if (state.preparing) stop();
    else if (state.status === 'playing' || state.status === 'loading') pause();
    else if (state.status === 'paused') resume();
    else if (state.sentences.length && ui.visible) play(state.idx);
    else start();
  }

  function next() {
    if (state.idx + 1 < state.sentences.length) play(state.idx + 1);
  }

  function prev() {
    play(Math.max(0, state.idx - 1));
  }

  // From the player's position bar or the popup: read from the start of a paragraph (0-based, as
  // reported in reportStatus). Checked against the paragraphs being read now, which may have changed
  // since the popup asked (a Kindle page turned, say).
  function seekParagraph(paragraphIndex) {
    if (state.preparing || state.disconnected || !state.sentences.length) return { error: 'Nothing to jump to yet.' };
    const start = paragraphStart(layout().paragraphs, paragraphIndex);
    if (start < 0) return { error: 'There is no such paragraph.' };
    if (state.picking) cancelPick();
    play(start);
    return { ok: true };
  }

  // The player's "Switch to … (free)" after a voice failed: the service worker picks the voice (see
  // diagnostics.js freeVoiceFor) and saves it as the voice to use; then reading carries on.
  async function useFreeVoice() {
    const res = await send({ type: 'use-free-voice' });
    if (res?.error) return fail(res.error, { code: res.code });
    state.settings = await getSettings();
    ui.render();
    if (state.sentences.length) play(state.idx);
    else start();
  }

  function setRate(rate) {
    state.rate = Math.round(Math.min(3, Math.max(0.5, rate)) * 10) / 10;
    ui.render();
    send({ type: 'rate', rate: state.rate });
    send({ type: 'save-rate', rate: state.rate }); // saved by the service worker
  }

  // --- Choosing where to start -----------------------------------------------------------------

  let hoverFrame = 0; // pending requestAnimationFrame for the hover preview

  async function startPick() {
    if (!connected()) return disconnected();
    if (state.preparing) return;
    if (state.picking) return cancelPick();
    // Keep the current reading list while reading so the position stays valid.
    if (state.status === 'idle' && !(await prepare())) return;
    state.picking = true;
    kindle?.picking(true);
    document.documentElement.classList.add('ai-reader-picking');
    ui.show();
    ui.setInfo('Click a sentence to start reading · Esc to cancel');
  }

  function cancelPick() {
    state.picking = false;
    cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    document.documentElement.classList.remove('ai-reader-picking');
    CSS.highlights?.delete('ai-reader-pick');
    kindle?.picking(false);
    ui.setInfo('');
    ui.render();
  }

  function sentenceAtPoint(x, y) {
    if (kindle) return visualSentenceAt(state.sentences, x, y);
    const pos = document.caretPositionFromPoint?.(x, y);
    let node = pos?.offsetNode;
    let offset = pos?.offset;
    if (!node) {
      const r = document.caretRangeFromPoint?.(x, y);
      node = r?.startContainer;
      offset = r?.startOffset;
    }
    if (!node) return -1;
    const i = sentenceAt(state.sentences, node, offset, { exact: true });
    if (i < 0) return -1;
    // The caret APIs snap to the nearest text even far away; require the pointer to be on it.
    const pad = 3;
    const onText = [...state.sentences[i].range.getClientRects()].some(
      (r) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad,
    );
    return onText ? i : -1;
  }

  const onPlayer = (e) => e.target?.id === 'ai-reader-host';

  document.addEventListener('mousemove', (e) => {
    if (!state.picking || hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (!state.picking) return;
      const i = onPlayer(e) ? -1 : sentenceAtPoint(e.clientX, e.clientY);
      if (kindle) kindle.preview(state.sentences[i]);
      else if (i >= 0) CSS.highlights.set('ai-reader-pick', new Highlight(state.sentences[i].range));
      else CSS.highlights.delete('ai-reader-pick');
    });
  }, { passive: true });

  // While picking, swallow presses so links and page handlers don't fire.
  for (const type of ['pointerdown', 'mousedown', 'mouseup']) {
    document.addEventListener(type, (e) => {
      if (state.picking && !onPlayer(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  document.addEventListener('click', (e) => {
    if (onPlayer(e)) return;
    // Alt+click jumps while the player is open; pick mode takes a plain click.
    if (!state.picking && !(e.altKey && ui.visible)) return;
    if (!state.sentences.length) return;
    const i = sentenceAtPoint(e.clientX, e.clientY);
    if (state.picking) {
      e.preventDefault();
      e.stopPropagation();
      if (i < 0) return; // keep picking until a sentence is hit
      cancelPick();
    } else if (i < 0) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    play(i);
  }, true);

  // Typing in a field keeps its own keys (⌥⇧← / ⌥⇧→ select by word on macOS).
  const isEditable = (target) => target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]') || target?.isContentEditable;

  // The player's shortcuts, only in the tab that's reading (playing, loading or paused). A tab whose
  // player still shows after reading moved to another tab, or stopped, leaves the keys to the page.
  const isReading = () => ui.visible && (state.preparing || state.status !== 'idle');
  document.addEventListener('keydown', (e) => {
    if (!isReading() || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.repeat) return;
    const shortcut = PAGE_SHORTCUTS.find((s) => s.code === e.code);
    if (!shortcut || isEditable(e.composedPath()[0])) return;
    e.preventDefault();
    e.stopPropagation();
    controls[shortcut.action]();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (kindle && (state.preparing || state.status !== 'idle') && !state.picking && !e.altKey && !onPlayer(e)
      && ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) stop();
    if (state.picking && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelPick();
    }
  }, true);

  document.addEventListener('wheel', (event) => {
    if (kindle && (state.preparing || state.status !== 'idle') && !state.picking && !onPlayer(event)) stop();
  }, { capture: true, passive: true });

  function setStatus(status, { report = true } = {}) {
    state.status = status;
    ui.render();
    if (report) reportStatus();
  }

  // Tells the background (toolbar badge, popup controls) how this tab is reading, and where: the
  // sentence and paragraph, 0-based, with their counts, once there is a reading list (see
  // reader-state.js). Sent only when something in it changes.
  let reported = JSON.stringify({ type: 'reader-state', status: 'idle' });
  function reportStatus() {
    const status = state.preparing || newPageTimer !== null ? 'loading' : state.status;
    const position = status === 'idle' || state.preparing ? null
      : readingPosition(layout().paragraphs, state.sentences.length, state.idx);
    const report = { type: 'reader-state', status, ...position };
    const key = JSON.stringify(report);
    if (key === reported) return;
    reported = key;
    send(report);
  }

  // --- Messages ---------------------------------------------------------------------------------

  // Controls from the popup, context menu, Chrome shortcuts and the page shortcuts.
  const controls = {
    toggle, next, prev,
    pick: startPick,
    stop: () => { cancelPick(); stop(); ui.hide(); },
    'from-selection': () => { stop(); start(true); },
    selection: () => { cancelPick(); stop(); readSelection(); },
    'seek-paragraph': (msg) => seekParagraph(msg?.paragraphIndex),
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'ping') {
      sendResponse({ pong: true });
      return;
    }
    if (msg.type === 'control') {
      const result = Object.hasOwn(controls, msg.action) ? controls[msg.action](msg) : { error: 'Unknown control.' };
      sendResponse(result?.error ? { error: result.error } : { ok: true });
      return;
    }
    if (msg.type === 'tts-event') speechEvent(msg);
  });

  // What the voice reports (via background.js), and its answers about backups.
  function speechEvent(msg) {
    if (msg.event === 'preempted') {
      if (state.status !== 'idle') stop();
      return;
    }
    if (msg.seq !== state.seq) return; // stale event from an earlier sentence
    switch (msg.event) {
      case 'started':
        if (state.status !== 'paused') setStatus('playing');
        ui.setInfo(state.fallback?.notice ? '' : state.sourceInfo); // '': a backup's notice shows
        break;
      case 'nearly-ended':
        if (state.status === 'playing') turnEarly();
        break;
      case 'progress':
        ui.clipTime(msg.time);
        followProgress(msg.time, msg.duration);
        break;
      case 'levels':
        ui.setLevels(msg.levels);
        break;
      case 'buffer':
        ui.setBuffer(msg);
        break;
      case 'ended': {
        if (state.status === 'paused') break;
        const next = state.chunk.end + 1;
        if (!startsNewBlock(state.sentences, next)) {
          play(next, { first: false });
          break;
        }
        // A short pause between blocks (heading to paragraph, paragraph to paragraph…), like a reader takes.
        goBackAt('paragraph');
        const seq = state.seq;
        setTimeout(() => {
          if (seq === state.seq && state.status !== 'paused' && state.status !== 'idle') play(next, { first: false });
        }, BLOCK_PAUSE_MS);
        break;
      }
      case 'status':
        ui.setInfo(msg.status);
        break;
      case 'error':
        fail(msg.message, { detail: msg.detail, code: msg.code, status: msg.status, timedOut: msg.timedOut === true });
        break;
      case 'fallback':
        // The voice failed in a way a backup can get past (background.js chose it): read this clip
        // again from its first sentence with the backup, which reads on until the main voice is
        // tried again (fallbackPrefs goBack).
        if (!backupReads(msg, { announce: true })) break;
        ui.setInfo(''); // shows the notice ("Using backup: …") in place of any status
        play(state.chunk?.start ?? state.idx);
        break;
      case 'fallback-ask':
        askAboutBackup(msg);
        break;
    }
  }

  chrome.storage.onChanged.addListener((changes) => {
    if (!changes.settings) return;
    const prevEngine = state.settings?.engine;
    getSettings().then((s) => {
      state.settings = s;
      // Another voice, other backups or preferences: a question about a backup no longer applies.
      const { oldValue = {}, newValue = {} } = changes.settings;
      const differs = (key) => JSON.stringify(oldValue[key]) !== JSON.stringify(newValue[key]);
      if (state.decision && (prevEngine !== s.engine || differs(s.engine) || differs('fallbacks') || differs('fallbackPrefs'))) voidDecision();
      if (s.rate !== state.rate) {
        state.rate = s.rate;
        send({ type: 'rate', rate: s.rate });
      }
      // Switching voice/engine mid-read takes effect from the current sentence, with the main voice.
      if (state.status === 'playing' || state.status === 'loading') {
        const voiceChanged = JSON.stringify(speechFields(changes.settings.newValue, s.engine)) !== JSON.stringify(speechFields(changes.settings.oldValue, s.engine));
        if (prevEngine !== s.engine || voiceChanged) {
          state.fallback = null;
          play(state.idx);
        }
      }
      ui.render();
    });
  });

  // A script left from before an update gives way to this one: the old player goes, quietly.
  document.dispatchEvent(new CustomEvent('narro-replaced'));
  document.querySelectorAll('#ai-reader-host').forEach((old) => old.remove()); // older versions
  document.addEventListener('narro-replaced', () => {
    cancelPick();
    stop({ report: false });
    ui.hide();
  });

  // --- Floating player --------------------------------------------------------------------------

  const ui = createPlayer({
    onToggle: toggle,
    onPrev: prev,
    onNext: next,
    onClose: () => { cancelPick(); stop(); ui.hide(); },
    onPick: startPick,
    onSlower: () => setRate(state.rate - 0.1),
    onFaster: () => setRate(state.rate + 0.1),
    onSettings: (section) => send({ type: 'open-options', section }),
    // The voice line: the picker is the extension's own page; the page here sends only the request.
    onVoice: () => send({ type: 'open-voice-picker' }),
    onFallbackChoice: answerBackup,
    onStayWithBackup: stayWithBackup,
    onMainVoice: useMainVoice,
    // Try again from the sentence that failed (a Kindle page is recognised again).
    onRetry: () => (state.sentences.length ? play(state.idx) : start()),
    onSeekParagraph: seekParagraph,
    onFreeVoice: useFreeVoice,
    getState: () => state,
    getLayout: layout,
    // What a bug report may say: only the facts diagnostics.js lets through.
    getReport: () => {
      const s = state.settings || {};
      const engine = s.engine;
      return diagnosticsText(diagnosticFacts({
        version: chrome.runtime.getManifest?.().version,
        ...browserFacts(navigator),
        engine,
        model: s[engine]?.model,
        voice: s[engine]?.voice,
        category: state.error?.category,
        status: state.error?.status,
        source: kindle ? 'kindle' : state.selectionOnly ? 'selection' : 'page',
        online: navigator.onLine,
        date: new Date(),
      }, { knownModels: KNOWN_MODELS, knownVoices: KNOWN_VOICES }));
    },
  });
}

// Model names and voice ids on Narro's own lists: the only ones a bug report may name.
const KNOWN_MODELS = {
  openai: Object.keys(MODELS.openai || {}),
  elevenlabs: Object.keys(MODELS.elevenlabs || {}),
  gemini: Object.keys(MODELS.gemini || {}),
};
const KNOWN_VOICES = {
  openai: OPENAI_VOICES,
  gemini: GEMINI_VOICES,
  kokoro: Object.keys(KOKORO_VOICES),
  supertonic: Object.keys(SUPERTONIC_VOICES),
  kitten: Object.keys(KITTEN_VOICES),
  piper: Object.keys(MODELS.piper || {}),
};
