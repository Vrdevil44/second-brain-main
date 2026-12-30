/**
 * test/portal-chat-answer-scroll.test.mjs
 *
 * Chat answer-scroll FIX lane — coordinator QA, written BEFORE the build;
 * the builder may not edit this file.
 *
 * THE DEFECT (owner's live tab, 2026-11-21 05:18–05:20 and 05:51–06:05 MST,
 * twice): in the portal chat, after the brain's answer renders, the view
 * does NOT stay pinned to the latest turn — the new turn lands below the
 * visible area of the answer panel and the owner must scroll down by hand.
 * Opening the thread lands on the latest; Enter sends; answers arrive.
 * Only the post-answer pinning fails. The behaviour shipped in cac892b2
 * and passed its suite (portal-chat-thread-behaviour, 26/26) — that suite
 * modelled the thread box in isolation and pinned that scroll CALLS exist
 * on the send/archive/sync paths. It never modelled the panel around the
 * thread, and never drove the answer-completion path.
 *
 * THE LIVE GEOMETRY (read from HEAD below — the shipped tree; the working
 * tree currently carries another lane's UNCOMMITTED styles.css redesign
 * that the portal does not serve, so this suite pins HEAD's geometry):
 *
 *   - TWO nested scrollers. .askbar-panel is max-height:min(52vh,420px)
 *     with overflow-y:auto; inside it, .askbar-thread is max-height:38vh
 *     with overflow-y:auto. Both are bounded; both can scroll.
 *   - The LIVE turn (#askbar-question / #askbar-answer / #askbar-thinker /
 *     #askbar-warnings / #askbar-cites) renders as children of the PANEL,
 *     BELOW the thread (index.html order). Its visibility is governed by
 *     the PANEL's scrollTop — and no shipped code ever writes it.
 *   - Every shipped scroll helper (threadNearBottom / noteThreadScroll /
 *     wireThreadScroll / scrollThreadToLatest) targets #askbar-thread
 *     only: at best they pin the archived list inside its own 38vh box,
 *     which cannot reveal a panel-level sibling below it. The pin listener
 *     also sits on the thread, while the user reads and scrolls the panel.
 *   - The answer-completion path (onResponse -> renderAnswer ->
 *     completeTurn) contains no scroll call at all.
 *
 * So this suite models the live nested geometry — a bounded panel whose
 * scrollHeight grows as turns render, around a bounded thread — drives
 * the shipped functions (beginTurn -> onResponse -> renderAnswer ->
 * completeTurn), and asserts the PANEL's scroll position lands the new
 * turn in view. Red on the unmodified tree for precisely that reason.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');
// The SHIPPED geometry: HEAD's styles.css / index.html, not the working
// tree's (an unrelated lane's uncommitted redesign sits there and is not
// what the portal serves).
const css = execSync('git show HEAD:portal/styles.css', { cwd: root, encoding: 'utf8' });
const html = execSync('git show HEAD:portal/index.html', { cwd: root, encoding: 'utf8' });

// Extract an `askBar.<name> = [async] function ... { ... }` assignment
// verbatim by brace matching (same proven extractor as the cac892b2 suite).
function extractAskBarFn(src, name) {
  let start = src.indexOf(`askBar.${name} = async function`);
  if (start === -1) start = src.indexOf(`askBar.${name} = function`);
  assert.notEqual(start, -1, `portal/app.js must define askBar.${name}`);
  let i = src.indexOf('{', start);
  assert.notEqual(i, -1, `${name} must have a body`);
  let depth = 0;
  let quote = null;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  assert.fail(`${name} body never closes`);
}

function cssRule(selector) {
  const start = css.indexOf(selector + ' {');
  assert.notEqual(start, -1, `styles.css must carry a ${selector} rule`);
  const end = css.indexOf('}', start);
  return css.slice(start, end + 1);
}

// ---- fake DOM with the LIVE nested geometry --------------------------------
// Panel: clientHeight 420 (the min(52vh,420px) cap), scrollHeight grows
// with content, scrollTop clamped to [0, scrollHeight - clientHeight] as
// a browser clamps it. Thread: max-height 38vh modelled as 380px — also a
// real, bounded scroller, rendered inside the panel at its capped height.
class FakeEl {
  constructor(tag, id) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.id = id || '';
    this.children = [];
    this._text = '';
    this.hidden = false;
    this.className = '';
    this._h = 0;
    this.listeners = {};
  }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  set textContent(v) { this.children = []; this._text = String(v == null ? '' : v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  setAttribute() {}
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  _fire(type) { (this.listeners[type] || []).forEach((fn) => fn()); }
  _count(type) { return (this.listeners[type] || []).length; }
}

const PANEL_CLIENT_H = 420;  // min(52vh, 420px) at its cap
const THREAD_MAX_H = 380;    // 38vh at a ~1000px-tall viewport
const HEAD_H = 34;           // .askbar-head row
const PAD_V = 24;            // panel padding 12 top + 12 bottom

function renderedH(el) {
  if (!el || el.hidden) return 0;
  switch (el.id) {
    case 'askbar-question': return el.textContent ? 30 : 0;
    case 'askbar-answer': return el.textContent ? 100 : 0;
    case 'askbar-thinker': return el.textContent ? 20 : 0;
    case 'askbar-warnings': return el.children.length * 18;
    case 'askbar-cites': return el.children.length * 46;
    default: return 0;
  }
}

function clampScroll(el, v) {
  const max = Math.max(0, el.scrollHeight - el.clientHeight);
  return Math.min(Math.max(0, v), max);
}

function makeHarness() {
  const els = {};
  const mk = (tag, id) => { const el = new FakeEl(tag, id); els['#' + id] = el; return el; };
  const panel = mk('div', 'askbar-panel');
  const thread = mk('div', 'askbar-thread');
  mk('span', 'askbar-caption');
  mk('p', 'askbar-question');
  mk('p', 'askbar-answer');
  mk('p', 'askbar-thinker');
  mk('ul', 'askbar-warnings');
  mk('ol', 'askbar-cites');
  panel.hidden = true;

  Object.defineProperties(thread, {
    scrollHeight: { get() { const n = this.children.length; return this.children.reduce((s, c) => s + (c._h || 0), 0) + (n > 1 ? (n - 1) * 10 : 0); } },
    clientHeight: { get() { return Math.min(this.scrollHeight, THREAD_MAX_H); } },
    scrollTop: {
      get() { return this._st || 0; },
      set(v) { this._st = clampScroll(this, v); },
    },
  });
  Object.defineProperties(panel, {
    clientHeight: { value: PANEL_CLIENT_H },
    scrollHeight: {
      get() {
        const t = els['#askbar-thread'];
        const threadPart = t.children.length ? Math.min(t.scrollHeight, THREAD_MAX_H) + 10 : 0;
        const livePart = ['#askbar-question', '#askbar-answer', '#askbar-thinker', '#askbar-warnings', '#askbar-cites']
          .reduce((s, sel) => s + renderedH(els[sel]), 0);
        return PAD_V + HEAD_H + threadPart + livePart;
      },
    },
    scrollTop: {
      get() { return this._st || 0; },
      set(v) { this._st = clampScroll(this, v); },
    },
  });

  const $ = (sel) => els[sel] || null;
  const documentFake = {
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (t) => { const n = new FakeEl('#text'); n._text = String(t); return n; },
    getElementById: (id) => els['#' + id] || null,
  };
  let idN = 0;
  const askBar = {
    thread: [],
    liveId: null,
    pendingTurn: null,
    threadPinned: true,
    lastAnswer: null,
    STAGE_ICONS: {},
    stageKey: () => 'working',
    newThreadId: () => 'turn-' + (++idN),
    turnTags: () => [],
    saveThread: () => {},
    warningWords: (w) => String((w && w.code) || w || ''),
    thinkerWords: (t) => (t === 'self_state' ? "answered by the brain's live state" : "answered by the brain's small local model"),
    thinkerAnswered: (t) => t === 'localmind' || t === 'self_state',
    planLighting: () => ({ lit: [], pulse: [], textOnly: [] }),
    graphIds: () => [],
    stageLine: () => '',
    refusalWords: () => 'the brain could not answer that — try again',
    clearQuote: () => {},
    buildArchivedTurn: () => { const el = new FakeEl('div'); el._h = 120; return el; },
  };
  const src = `
    "use strict";
    ${extractAskBarFn(app, 'openPanel')}
    ${extractAskBarFn(app, 'setCaption')}
    ${extractAskBarFn(app, 'showWords')}
    ${extractAskBarFn(app, 'threadNearBottom')}
    ${extractAskBarFn(app, 'noteThreadScroll')}
    ${extractAskBarFn(app, 'wireThreadScroll')}
    ${extractAskBarFn(app, 'scrollThreadToLatest')}
    ${extractAskBarFn(app, 'archiveLive')}
    ${extractAskBarFn(app, 'beginTurn')}
    ${extractAskBarFn(app, 'completeTurn')}
    ${extractAskBarFn(app, 'renderAnswer')}
    ${extractAskBarFn(app, 'onResponse')}
    return askBar;
  `;
  const svgIcon = () => new FakeEl('svg');
  new Function('$', 'document', 'window', 'askBar', 'svgIcon', 'ASK_UNVERIFIED_WORDS', src)(
    $, documentFake, {}, askBar, svgIcon, 'not backed by a note yet',
  );
  return { askBar, els, panel, thread };
}

// Seed the thread with n archived turns (120px each), panel open, and put
// BOTH scrollers at their bottoms (the user is reading the latest turn).
function seedAtBottom(h, turns = 8) {
  for (let i = 0; i < turns; i++) {
    const t = new FakeEl('div');
    t._h = 120;
    h.thread.appendChild(t);
  }
  h.panel.hidden = false;
  h.thread.scrollTop = h.thread.scrollHeight; // clamps to the thread max
  h.panel.scrollTop = h.panel.scrollHeight;   // clamps to the panel max
  h.askBar.threadPinned = true;
}

const ANSWER_BODY = {
  answer: 'Today is Friday, November 20, 2026.',
  thinker: 'self_state',
  warnings: [],
  citations: [],
  retrieval_debug: { hits: [], history_turns: 0 },
  timings: null,
};

describe('premise: the live geometry (from the shipped HEAD CSS and HTML)', () => {
  it('the panel is a bounded scrolling container (max-height + overflow-y:auto)', () => {
    const rule = cssRule('.askbar-panel');
    assert.match(rule, /max-height:/);
    assert.match(rule, /overflow-y:\s*auto/);
  });
  it('the thread is a bounded INNER scroller (max-height:38vh + overflow-y:auto)', () => {
    const rule = cssRule('.askbar-thread');
    assert.match(rule, /max-height:\s*38vh/);
    assert.match(rule, /overflow-y:\s*auto/);
  });
  it('the live turn renders inside the panel, below the thread', () => {
    const p = html.indexOf('id="askbar-panel"');
    const t = html.indexOf('id="askbar-thread"');
    const q = html.indexOf('id="askbar-question"');
    const a = html.indexOf('id="askbar-answer"');
    assert.ok(p !== -1 && t > p && q > t && a > q, 'panel > thread > question > answer order in index.html');
  });
  it('the two scrollers are independent: bottoming the thread never moves the panel', () => {
    const h = makeHarness();
    seedAtBottom(h);
    assert.ok(h.thread.clientHeight < h.thread.scrollHeight, 'thread content overflows its 38vh box');
    assert.ok(h.panel.clientHeight < h.panel.scrollHeight, 'panel content overflows its cap');
    h.panel.scrollTop = 0;
    h.thread.scrollTop = h.thread.scrollHeight;
    assert.equal(h.thread.scrollTop, h.thread.scrollHeight - h.thread.clientHeight, 'thread at its own bottom');
    assert.equal(h.panel.scrollTop, 0, 'the panel did not move — a thread scroll cannot reveal the live block below it');
  });
});

describe('the defect: an arriving answer must land in view', () => {
  it('after beginTurn + onResponse, the PANEL sits at its bottom (answer visible)', () => {
    const h = makeHarness();
    seedAtBottom(h);
    const before = h.panel.scrollTop;
    h.askBar.beginTurn('What date is today?', null);
    h.askBar.onResponse(true, ANSWER_BODY);
    assert.ok(h.panel.scrollHeight > PANEL_CLIENT_H, 'panel still overflows after the answer');
    assert.equal(
      h.panel.scrollTop,
      h.panel.scrollHeight - h.panel.clientHeight,
      `panel must be pinned to the latest after the answer renders (was ${before}, scrollHeight ${h.panel.scrollHeight})`,
    );
    assert.equal(h.els['#askbar-answer'].textContent, ANSWER_BODY.answer, 'the answer really rendered');
  });
  it('the completion path attempts a scroll (completeTurn wiring)', () => {
    assert.ok(
      extractAskBarFn(app, 'completeTurn').includes('scrollThreadToLatest('),
      'completeTurn must end a turn by re-pinning the view (guarded) — today it never scrolls at all',
    );
  });
});

describe('sending from a scrolled-up position still lands on the latest', () => {
  it('a panel scroll updates the pin (the pin tracks the REAL reading surface)', () => {
    const h = makeHarness();
    seedAtBottom(h);
    h.askBar.wireThreadScroll();
    h.panel.scrollTop = 0;
    h.panel._fire('scroll');
    assert.equal(h.askBar.threadPinned, false, 'scrolling the panel up must unpin');
    h.panel.scrollTop = h.panel.scrollHeight;
    h.panel._fire('scroll');
    assert.equal(h.askBar.threadPinned, true, 'scrolling the panel back to the bottom must re-pin');
  });
  it('beginTurn (send) forces the panel to the latest, then the answer keeps it there', () => {
    const h = makeHarness();
    seedAtBottom(h);
    h.panel.scrollTop = 0;  // user had scrolled the panel up to read history
    h.thread.scrollTop = 0;
    h.askBar.beginTurn('What time is it now?', null);
    assert.equal(
      h.thread.scrollTop,
      h.thread.scrollHeight - h.thread.clientHeight,
      'the shipped force call does bottom the thread — and that alone never revealed the live block',
    );
    assert.equal(
      h.panel.scrollTop,
      h.panel.scrollHeight - h.panel.clientHeight,
      'sending must ALSO bring the panel to the latest, where the live turn renders',
    );
    assert.equal(h.askBar.threadPinned, true);
    h.askBar.onResponse(true, ANSWER_BODY);
    assert.equal(h.panel.scrollTop, h.panel.scrollHeight - h.panel.clientHeight, 'the answer stays in view');
  });
  it('wireThreadScroll wires the panel exactly once (and still wires the thread)', () => {
    const h = makeHarness();
    h.askBar.wireThreadScroll();
    h.askBar.wireThreadScroll();
    assert.equal(h.panel._count('scroll'), 1, 'the panel — where the live turn is read — must carry the pin listener');
    assert.equal(h.thread._count('scroll'), 1, 'the thread listener stays wired once, as shipped');
  });
});

describe('the guard survives: a scrolled-up reader is never yanked down', () => {
  it('a guarded scroll leaves a scrolled-up panel exactly where it was', () => {
    const h = makeHarness();
    seedAtBottom(h);
    h.panel.scrollTop = 10;
    h.askBar.threadPinned = false; // the state a scroll-up produces
    h.askBar.scrollThreadToLatest();
    assert.equal(h.panel.scrollTop, 10);
  });
  it('an arriving answer does not yank a user who scrolled up while waiting', () => {
    const h = makeHarness();
    seedAtBottom(h);
    h.askBar.beginTurn('What date is today?', null);
    // The user scrolls the panel up to re-read history while the brain thinks.
    h.panel.scrollTop = 10;
    h.askBar.threadPinned = false;
    h.askBar.onResponse(true, ANSWER_BODY);
    assert.equal(h.panel.scrollTop, 10, 'the guard must hold on the answer path too');
  });
});

describe('helper targets: the shipped helpers must address the panel as well', () => {
  it('scrollThreadToLatest addresses #askbar-panel', () => {
    assert.ok(extractAskBarFn(app, 'scrollThreadToLatest').includes('#askbar-panel'));
  });
  it('noteThreadScroll reads #askbar-panel', () => {
    assert.ok(extractAskBarFn(app, 'noteThreadScroll').includes('#askbar-panel'));
  });
  it('wireThreadScroll wires #askbar-panel', () => {
    assert.ok(extractAskBarFn(app, 'wireThreadScroll').includes('#askbar-panel'));
  });
});
