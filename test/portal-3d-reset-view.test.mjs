// Phase 1 R1 acceptance guards — PRE-WRITTEN by the coordinator
// (non-builder, QA separation). The builder RUNS this file
// (`node --test test/portal-3d-reset-view.test.mjs`), never edits it.
// Plan: ~/workspace/.d6r1-plan.md (Claude-reviewed).
//
// Defect: the 3D `.u-controls` row (holds the "Reset view" button) collides
// with the round search FAB (`.onebar-toggle`) at desktop widths — at 1920x999
// the button's right half is covered ("view" hidden, only the left part
// clickable); at 1400x900 the label is partly covered. These guards pin the
// static geometry contract: the controls row's right edge must clear the FAB
// by >= 12px, the row must stay fully inside the viewport, the mobile rule
// must survive, and the button must still exist.
//
// LIMIT (review pt 3): static pins cannot catch real-render regressions (row
// width, wrapping, a `right` override from another stylesheet). The T3 live
// bounding-box measurement on the published door is the real proof; these pins
// only stop the known bad geometry from coming back. The per-resolution loop
// below is a guard against future width-dependent rules — W cancels in the
// rect math, so it is not per-resolution coverage of a width-dependent layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSS = readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

// Brace-match from the first '{' at/after `from`, skipping strings + comments.
function bodyOf(src, from) {
  const start = src.indexOf('{', from);
  assert.ok(start !== -1, 'opening brace found');
  let depth = 0, i = start, mode = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (mode === 'line') { if (c === '\n') mode = null; }
    else if (mode === 'block') { if (c === '*' && n === '/') { mode = null; i++; } }
    else if (mode === "'" || mode === '"' || mode === '`') { if (c === '\\') i++; else if (c === mode) mode = null; }
    else if (c === '/' && n === '/') mode = 'line';
    else if (c === '/' && n === '*') mode = 'block';
    else if (c === "'" || c === '"' || c === '`') mode = c;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
    i++;
  }
  assert.fail('unbalanced braces');
}

// Find every `selector { ... }` block (exact selector, outside strings/comments
// is not guaranteed — the selectors used here are unique enough that a plain
// scan is sound; the rule bodies are verified by the property assertions).
function ruleBodies(src, selector) {
  const out = [];
  let at = 0;
  for (;;) {
    const idx = src.indexOf(selector, at);
    if (idx === -1) break;
    const after = src.slice(idx + selector.length).trimStart();
    if (after.startsWith('{')) out.push(bodyOf(src, idx));
    at = idx + selector.length;
  }
  return out;
}

// Evaluate a CSS length used for an edge offset: a bare `Npx`, or a
// `calc()` of px terms added together. env()/max() wrappers take their first
// px term (the safe-area fallback is >= the px value, so the px term is the
// tightest case for overlap). GUARD (review pt 2): anything with %, vw/vh/
// em/rem, or a px subtraction inside calc() is no longer statically
// computable — fail loudly instead of parsing spuriously.
function pxValue(decl) {
  assert.ok(
    !/%|vw|vh|vmin|vmax|em|rem|ch|ex/.test(decl),
    'statically computable geometry only, got "' + decl + '"'
  );
  assert.ok(
    !/calc\([^)]*-/.test(decl),
    'no px subtraction inside calc(), got "' + decl + '"'
  );
  const terms = [...decl.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((m) => parseFloat(m[1]));
  assert.ok(terms.length > 0, 'px term found in "' + decl + '"');
  return terms.reduce((a, b) => a + b, 0);
}

function prop(body, name) {
  const m = body.match(new RegExp(name + '\\s*:\\s*([^;]+);'));
  assert.ok(m, 'property ' + name + ' present in rule');
  return m[1].trim();
}

// ---- The geometry under test -----------------------------------------------
// Base `.u-controls` rule = the one that sets `right:` (the ≤640px block only
// sets `display`). Base `.onebar-toggle` rule = the one that sets right/bottom/
// width/height (the `body:not(.view-3d)` variant only moves it in 2D, where the
// universe overlay — and .u-controls with it — is not shown).
const controlsRules = ruleBodies(CSS, '.u-controls');
const controlsBase = controlsRules.find((b) => /right\s*:/.test(b));
assert.ok(controlsBase, 'base .u-controls rule with right: exists');
const fabRules = ruleBodies(CSS, '.onebar-toggle');
const fabBase = fabRules.find((b) => /right\s*:/.test(b) && /width\s*:/.test(b));
assert.ok(fabBase, 'base .onebar-toggle rule with right:/width: exists');

const CONTROLS_RIGHT = pxValue(prop(controlsBase, 'right'));
const CONTROLS_BOTTOM = pxValue(prop(controlsBase, 'bottom'));
const FAB_RIGHT = pxValue(prop(fabBase, 'right'));
const FAB_BOTTOM = pxValue(prop(fabBase, 'bottom'));
const FAB_W = pxValue(prop(fabBase, 'width'));
const FAB_H = pxValue(prop(fabBase, 'height'));
// .u-btn height = the controls row height (both buttons are .u-btn).
const btnRules = ruleBodies(CSS, '.u-btn');
const btnBase = btnRules.find((b) => /height\s*:/.test(b));
const ROW_H = pxValue(prop(btnBase, 'height'));

// The row's right edge is the Reset view button's right edge (last child, no
// row padding). The FAB's left edge is W - FAB_RIGHT - FAB_W. The vertical
// bands overlap (row: bottom 18..52px; FAB: bottom 20..64px), so horizontal
// separation is the only guard: the row's right edge must sit at least 12px
// left of the FAB's left edge, i.e. CONTROLS_RIGHT >= FAB_RIGHT + FAB_W + 12.
const MIN_CLEARANCE = 12;
const REQUIRED_RIGHT = FAB_RIGHT + FAB_W + MIN_CLEARANCE;

function rectsAt(W, H) {
  const fab = { x0: W - FAB_RIGHT - FAB_W, x1: W - FAB_RIGHT, y0: H - FAB_BOTTOM - FAB_H, y1: H - FAB_BOTTOM };
  const row = { x1: W - CONTROLS_RIGHT, y0: H - CONTROLS_BOTTOM - ROW_H, y1: H - CONTROLS_BOTTOM };
  return { fab, row };
}

for (const [W, H] of [[1920, 999], [1400, 900]]) {
  test(`R1 (a): controls row clears the search FAB at ${W}x${H}`, () => {
    const { fab, row } = rectsAt(W, H);
    assert.ok(
      CONTROLS_RIGHT >= REQUIRED_RIGHT,
      `controls right ${CONTROLS_RIGHT}px must be >= FAB right ${FAB_RIGHT}px + width ${FAB_W}px + ${MIN_CLEARANCE}px gap = ${REQUIRED_RIGHT}px (got row right edge ${row.x1}, FAB left edge ${fab.x0})`
    );
    // Rects must not intersect (row ends left of the FAB's left edge).
    assert.ok(row.x1 <= fab.x0, `row right edge ${row.x1} must be <= FAB left edge ${fab.x0}`);
    // Row fully inside the viewport vertically.
    assert.ok(row.y0 >= 0 && row.y1 <= H, `row vertical band ${row.y0}..${row.y1} inside viewport height ${H}`);
    assert.ok(fab.x0 >= 0 && fab.y0 >= 0, 'FAB inside viewport');
  });
}

test('R1 (b): on mobile the controls row survives when it holds Reset view', () => {
  assert.ok(
    /\.u-controls:has\(\.u-reset-view\)\s*\{\s*display:\s*flex\s*!important;?\s*\}/.test(CSS),
    'mobile :has(.u-reset-view) display:flex rule present'
  );
  assert.ok(
    /\.u-controls \.u-btn:not\(\.u-reset-view\)\s*\{\s*display:\s*none\s*!important;?\s*\}/.test(CSS),
    'mobile rule hiding the other buttons still present'
  );
});

test('R1 (c): the "Reset view" button still exists in universe.js', () => {
  assert.ok(UNI.includes("'Reset view'"), 'button label present');
  assert.ok(/u-reset-view/.test(UNI), 'button carries the u-reset-view class');
  assert.ok(/resetView3D/.test(UNI), 'resetView3D handler present');
});

test('R1 (d): the base controls row is still a visible flex row', () => {
  assert.ok(/display:\s*flex/.test(controlsBase), 'base .u-controls is display:flex');
});

// ---- R1-mobile: the phone-width bottom stack must not eat the button ------
// Live-measured (375x667): #bottom-stack is a fixed full-width box (351px)
// whose only visible child is the 84px Updates toggle; the rest of its box
// is empty but pointer-events:auto, so it covers the controls row (same
// bottom band) and a real click at the button's centre never reaches it.
// The fix: pointer-events:none on the stack (mobile block only) with auto
// restored on its interactive children. Static pin: the rule pair must exist
// inside a @media (max-width: 640px) block. The live proof is the T3
// 375x667 run (centreHit = button + a real click landing on it).
function media640Blocks(src) {
  const out = [];
  let at = 0;
  for (;;) {
    const idx = src.indexOf('@media (max-width: 640px)', at);
    if (idx === -1) break;
    out.push(bodyOf(src, idx));
    at = idx + 1;
  }
  return out;
}

test('R1 (e): on phones the bottom stack lets taps through to Reset view', () => {
  const blocks = media640Blocks(CSS);
  assert.ok(blocks.length > 0, 'a max-width:640px media block exists');
  const joined = blocks.join('\n');
  assert.ok(
    /#bottom-stack\s*\{[^}]*pointer-events:\s*none;?[^}]*\}/.test(joined),
    '#bottom-stack { pointer-events: none } present in a mobile block'
  );
  // Tightened (review pt 1): ONE rule whose selector list names all four
  // interactive children (each prefixed #bottom-stack) and whose body restores
  // pointer-events:auto — the two halves must not be decoupled across rules.
  const needed = ['.updates-toggle', '.updates-log', '.hud', '.pills-row'];
  let restored = false;
  for (const m of joined.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1], body = m[2];
    if (/pointer-events:\s*auto/.test(body) && needed.every((n) => sel.includes('#bottom-stack ' + n))) restored = true;
  }
  assert.ok(restored, 'one mobile rule restores pointer-events:auto on toggle + log + hud + pills-row');
});
