/**
 * test/portal-chat-thread-behaviour.test.mjs
 *
 * Chat-bar behaviour lane — coordinator QA, written BEFORE the build;
 * the builder may not edit this file. Owner order 2026-11-20 ~21:16 MST:
 * two chat/smart-bar behaviour fixes in portal/app.js.
 *
 * Fix 1 — AUTO-SCROLL TO LATEST. The god-thread box (#askbar-thread)
 * must show the LATEST turn by default: scrolled to the bottom when the
 * thread opens/renders and when a turn is appended. Sending a question
 * always brings the view to the latest; an arriving turn keeps the view
 * pinned only while the user is at/near the bottom — a user who has
 * deliberately scrolled up to read history is never yanked down. This
 * mirrors the Updates feed pattern already in the file (isUpdatesAtBottom
 * / initUpdatesAutoScroll, 24px threshold).
 *
 * Fix 2 — ENTER SENDS. In the smart-bar input (#askbar-input), Enter
 * sends the question; Shift+Enter inserts a newline. An Enter that
 * confirms an IME composition (event.isComposing, or keyCode 229) must
 * NOT send.
 *
 * portal/app.js is a browser script and cannot be imported in isolation,
 * so this suite follows the wiring-pin precedent of
 * test/portal-ask-self-state-frontend.test.mjs: it extracts the shipped
 * askBar helper sources verbatim and evaluates THAT code against fake
 * DOM boxes/events, then pins the call-site wiring in the surrounding
 * functions.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');

// Extract an `askBar.<name> = [async] function ... { ... }` assignment
// verbatim by brace matching (string-aware enough for small helpers).
function extractAskBarFn(src, name) {
  // Match the definition site only: `askBar.<name> = [async] function`.
  // (A looser `askBar.<name> =` marker also matches `typeof askBar.<name>
  // === 'function'` checks elsewhere and extracts the wrong body.)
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

// Extract a plain `function <name>(...) { ... }` declaration verbatim.
function extractPlainFn(src, name) {
  const marker = `function ${name}(`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `portal/app.js must define function ${name}`);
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

// Evaluate the shipped scroll/keydown helpers, exactly as written,
// against a fake thread box and a submit spy.
function makeHarness() {
  const state = { box: null, submits: 0 };
  const $ = (sel) => (sel === '#askbar-thread' ? state.box : null);
  const askBar = { threadPinned: true };
  askBar.submit = () => { state.submits++; };
  const src = `
    "use strict";
    ${extractAskBarFn(app, 'threadNearBottom')}
    ${extractAskBarFn(app, 'noteThreadScroll')}
    ${extractAskBarFn(app, 'wireThreadScroll')}
    ${extractAskBarFn(app, 'scrollThreadToLatest')}
    ${extractAskBarFn(app, 'inputKeydown')}
    return askBar;
  `;
  new Function('$', 'askBar', src)($, askBar);
  return { askBar, state };
}

function fakeBox({ scrollHeight = 1000, clientHeight = 200, scrollTop = 0 } = {}) {
  const listeners = {};
  return {
    scrollHeight,
    clientHeight,
    scrollTop,
    addEventListener: (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); },
    _fire: (type) => { (listeners[type] || []).forEach((fn) => fn()); },
    _count: (type) => (listeners[type] || []).length,
  };
}

function fakeKey(props) {
  const ev = { prevented: 0, preventDefault() { ev.prevented++; }, ...props };
  return ev;
}

describe('fix 1: threadNearBottom — the near-bottom test (24px, as the Updates feed)', () => {
  const { askBar } = makeHarness();
  it('at the very bottom counts as near', () => {
    assert.equal(askBar.threadNearBottom(fakeBox({ scrollTop: 800 })), true);
  });
  it('23px above the bottom still counts as near', () => {
    assert.equal(askBar.threadNearBottom(fakeBox({ scrollTop: 777 })), true);
  });
  it('24px above the bottom no longer counts as near', () => {
    assert.equal(askBar.threadNearBottom(fakeBox({ scrollTop: 776 })), false);
  });
  it('scrolled far up is not near', () => {
    assert.equal(askBar.threadNearBottom(fakeBox({ scrollTop: 0 })), false);
  });
  it('a missing box counts as near (nothing to protect)', () => {
    assert.equal(askBar.threadNearBottom(null), true);
  });
});

describe('fix 1: scrollThreadToLatest — pinned unless forced', () => {
  it('scrolls to the latest when pinned', () => {
    const { askBar, state } = makeHarness();
    state.box = fakeBox({ scrollTop: 800 });
    askBar.threadPinned = true;
    askBar.scrollThreadToLatest();
    assert.equal(state.box.scrollTop, 1000);
  });
  it('does NOT yank a user who scrolled up to read history', () => {
    const { askBar, state } = makeHarness();
    state.box = fakeBox({ scrollTop: 100 });
    askBar.threadPinned = false;
    askBar.scrollThreadToLatest();
    assert.equal(state.box.scrollTop, 100);
  });
  it('force always scrolls, and re-pins', () => {
    const { askBar, state } = makeHarness();
    state.box = fakeBox({ scrollTop: 100 });
    askBar.threadPinned = false;
    askBar.scrollThreadToLatest(true);
    assert.equal(state.box.scrollTop, 1000);
    assert.equal(askBar.threadPinned, true);
  });
  it('no box: no throw', () => {
    const { askBar, state } = makeHarness();
    state.box = null;
    askBar.scrollThreadToLatest(true);
  });
});

describe('fix 1: noteThreadScroll + wireThreadScroll — the pin follows the user', () => {
  it('noteThreadScroll records near-bottom as pinned, scrolled-up as unpinned', () => {
    const { askBar, state } = makeHarness();
    state.box = fakeBox({ scrollTop: 790 });
    askBar.noteThreadScroll();
    assert.equal(askBar.threadPinned, true);
    state.box.scrollTop = 50;
    askBar.noteThreadScroll();
    assert.equal(askBar.threadPinned, false);
  });
  it('wireThreadScroll wires one scroll listener, once', () => {
    const { askBar, state } = makeHarness();
    state.box = fakeBox({ scrollTop: 800 });
    askBar.wireThreadScroll();
    askBar.wireThreadScroll();
    assert.equal(state.box._count('scroll'), 1);
    state.box.scrollTop = 10;
    state.box._fire('scroll');
    assert.equal(askBar.threadPinned, false);
  });
  it('the pin starts true (the thread opens on the latest turn)', () => {
    assert.match(app, /askBar\.threadPinned = true;/);
  });
  it('wireThreadScroll is actually called somewhere', () => {
    const calls = app.match(/askBar\.wireThreadScroll\(\)/g) || [];
    assert.ok(calls.length >= 1, 'askBar.wireThreadScroll() must be invoked, not just defined');
  });
});

describe('fix 1: wiring — every render/append path keeps the latest in view', () => {
  it('opening the thread (revealThread) forces the latest into view', () => {
    assert.ok(extractAskBarFn(app, 'revealThread').includes('scrollThreadToLatest(true)'));
  });
  it('the initial render (restoreThread) lands on the latest turn', () => {
    assert.ok(extractAskBarFn(app, 'restoreThread').includes('scrollThreadToLatest(true)'));
  });
  it('sending a question (beginTurn) always brings the view to the latest', () => {
    assert.ok(extractAskBarFn(app, 'beginTurn').includes('scrollThreadToLatest(true)'));
  });
  it('archiving a turn into the thread (archiveLive) scrolls, guardedly', () => {
    assert.ok(extractAskBarFn(app, 'archiveLive').includes('scrollThreadToLatest()'));
  });
  it('a background thread sync (syncThread) scrolls, guardedly — never a yank', () => {
    assert.ok(extractAskBarFn(app, 'syncThread').includes('scrollThreadToLatest()'));
  });
  it('an ops refresh re-render (refreshOps) scrolls, guardedly', () => {
    assert.ok(extractAskBarFn(app, 'refreshOps').includes('scrollThreadToLatest()'));
  });
  it('a brain-initiated turn (maybeBrainInitiate) scrolls, guardedly', () => {
    assert.ok(extractPlainFn(app, 'maybeBrainInitiate').includes('scrollThreadToLatest()'));
  });
});

describe('fix 2: inputKeydown — Enter sends, Shift+Enter newline, IME safe', () => {
  it('plain Enter sends and swallows the newline', () => {
    const { askBar, state } = makeHarness();
    const ev = fakeKey({ key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 });
    askBar.inputKeydown(ev);
    assert.equal(state.submits, 1);
    assert.equal(ev.prevented, 1);
  });
  it('Shift+Enter does not send and keeps the newline', () => {
    const { askBar, state } = makeHarness();
    const ev = fakeKey({ key: 'Enter', shiftKey: true, isComposing: false, keyCode: 13 });
    askBar.inputKeydown(ev);
    assert.equal(state.submits, 0);
    assert.equal(ev.prevented, 0);
  });
  it('an Enter confirming an IME composition does not send', () => {
    const { askBar, state } = makeHarness();
    const ev = fakeKey({ key: 'Enter', shiftKey: false, isComposing: true, keyCode: 13 });
    askBar.inputKeydown(ev);
    assert.equal(state.submits, 0);
    assert.equal(ev.prevented, 0);
  });
  it('keyCode 229 (composition in flight) does not send', () => {
    const { askBar, state } = makeHarness();
    const ev = fakeKey({ key: 'Enter', shiftKey: false, keyCode: 229 });
    askBar.inputKeydown(ev);
    assert.equal(state.submits, 0);
    assert.equal(ev.prevented, 0);
  });
  it('other keys never send', () => {
    const { askBar, state } = makeHarness();
    askBar.inputKeydown(fakeKey({ key: 'a', shiftKey: false, keyCode: 65 }));
    askBar.inputKeydown(fakeKey({ key: 'Escape', shiftKey: false, keyCode: 27 }));
    assert.equal(state.submits, 0);
  });
  it('the input element is wired to inputKeydown', () => {
    assert.match(
      app,
      /addEventListener\('keydown',\s*\(e\)\s*=>\s*\{\s*askBar\.inputKeydown\(e\)/,
      'the smart-bar input must route its keydown through askBar.inputKeydown',
    );
  });
});
