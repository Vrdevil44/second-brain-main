// Phase 1 / DEFECT-6 acceptance guards — PRE-WRITTEN by the coordinator
// (non-builder, QA separation). The builder RUNS this file
// (`node --test test/portal-3d-form.test.mjs`), never edits it.
// Plan: ~/workspace/.d6-plan.md (Claude-reviewed, APPROVE-WITH-CHANGES, all adopted).
//
// Defect: the settled 3D cloud is a hollow shell with an empty interior — the
// brainGravity force pulled every node to ONE exact shell radius per gravity
// value, so the graph reads as a flat ring/disc. These guards pin the CONTRACT:
// per-node volume-filling targets, gravity ordering, a core-surface floor,
// a tamed rotation speed, and a working always-visible Reset view control.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');
const CSS = readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');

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

// ---- Extract the real code under test --------------------------------------
const hash01At = UNI.indexOf('function hash01(');
assert.ok(hash01At !== -1, 'module-level hash01 exists');
const hash01 = new Function('return function hash01' + UNI.slice(hash01At + 'function hash01'.length, UNI.indexOf('{', hash01At)) + bodyOf(UNI, hash01At))();

const gravAt = UNI.indexOf("d3Force('brainGravity',");
assert.ok(gravAt !== -1, 'brainGravity force is registered');
const gravCbSrc = '(alpha) =>' + bodyOf(UNI, UNI.indexOf('(alpha) =>', gravAt));
function makeForce(nodes) {
  const S = { graph: { graphData: () => ({ nodes }) } };
  return new Function('S', 'hash01', 'return (' + gravCbSrc + ');')(S, hash01);
}
// Implied target radius of one node: bisect the radius where the force's
// radial velocity change flips sign. Sign-only => alpha- and strength-free.
function impliedTarget(id, gravity, alpha = 1) {
  const node = { id, gravity, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  const force = makeForce([node]);
  const signAt = (r) => {
    node.x = r; node.y = 0; node.z = 0; node.vx = 0; node.vy = 0; node.vz = 0;
    force(alpha);
    return Math.sign(node.vx);
  };
  let lo = 1, hi = 600;
  assert.equal(signAt(lo), 1, id + ': inside any sane target, the force pushes outward');
  assert.equal(signAt(hi), -1, id + ': beyond any sane target, the force pulls inward');
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (signAt(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
const ids = (n, prefix) => Array.from({ length: n }, (_, i) => prefix + '-' + i);
const SHELL = (g) => 70 + (1 - g) * 320;

// ---- The force contract -----------------------------------------------------
test('D6 (a): equal-gravity nodes get DIFFERENT targets — the single shell is gone', () => {
  const targets = ids(200, 'fact').map((id) => impliedTarget(id, 0.10));
  const spread = Math.max(...targets) - Math.min(...targets);
  assert.ok(spread >= 100, 'target spread across 200 same-gravity nodes >= 100, got ' + spread.toFixed(1));
});

test('D6 (b): a real share of low-gravity targets fill the interior', () => {
  const targets = ids(200, 'fact').map((id) => impliedTarget(id, 0.10));
  const interior = targets.filter((t) => t <= 0.6 * SHELL(0.10)).length / targets.length;
  assert.ok(interior >= 0.30, '>= 30% of g=0.10 targets at <= 60% of the shell radius, got ' + (interior * 100).toFixed(0) + '%');
});

test('D6 (c): gravity ordering holds on means (hubs inner, facts outer)', () => {
  const mean = (g) => ids(200, 'n' + g).map((id) => impliedTarget(id, g)).reduce((a, b) => a + b, 0) / 200;
  const m9 = mean(0.9), m5 = mean(0.5), m1 = mean(0.1);
  assert.ok(m9 < m5 - 30 && m5 < m1 - 30, `mean targets g0.9=${m9.toFixed(0)} < g0.5=${m5.toFixed(0)} < g0.1=${m1.toFixed(0)} with >= 30 gaps`);
});

test('D6 (d): the pull is restoring — inward beyond the target, outward inside it', () => {
  const t = impliedTarget('fact-7', 0.10);
  const node = { id: 'fact-7', gravity: 0.10, x: t + 120, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  makeForce([node])(1);
  assert.ok(node.vx < 0, 'node beyond target is pulled inward');
  node.x = Math.max(5, t - 60); node.vx = 0;
  makeForce([node])(1);
  assert.ok(node.vx > 0, 'node inside target is pushed outward');
});

test('D6 (e): the core node is never touched by the force', () => {
  const core = { id: 'core', gravity: 1, x: 300, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  makeForce([core])(1);
  assert.equal(core.vx, 0); assert.equal(core.vy, 0); assert.equal(core.vz, 0);
});

test('D6 (f): no target sits inside the core surface (floor ~70)', () => {
  for (const g of [0.1, 0.3, 0.5, 0.9]) {
    for (const id of ids(60, 'f' + g)) {
      const t = impliedTarget(id, g);
      assert.ok(t >= 68, `target for ${id} (g=${g}) is ${t.toFixed(1)} — inside the core visual`);
    }
  }
});

test('D6 (g): targets are deterministic per id and independent of alpha', () => {
  const a = impliedTarget('fact-42', 0.10, 1);
  const b = impliedTarget('fact-42', 0.10, 1);
  const c = impliedTarget('fact-42', 0.10, 0.37);
  assert.ok(Math.abs(a - b) < 1 && Math.abs(a - c) < 2, `same id, same target (a=${a.toFixed(1)} b=${b.toFixed(1)} c=${c.toFixed(1)})`);
});

// ---- Untouched neighbours (plan declares them; pins guard them) -------------
test('D6 guards: link strengths + charge are unchanged', () => {
  const linkAt = UNI.indexOf("d3Force('link')");
  assert.ok(linkAt !== -1, 'link force present');
  const sAt = UNI.indexOf('link.strength(', linkAt);
  const cbSrc = '(l) =>' + bodyOf(UNI, UNI.indexOf('(l) =>', sAt));
  const strength = new Function('return (' + cbSrc + ');')();
  assert.equal(strength({ type: 'DOMAIN' }), 0.05, 'DOMAIN links stay whisper-weak');
  assert.equal(strength({ type: 'domain' }), 0.05, 'type match stays case-insensitive');
  assert.equal(strength({ type: 'CONTEXT' }), 1.0, 'relation links stay full strength');
  assert.ok(/charge\.strength\(-110\)/.test(UNI), 'charge stays -110');
});

test('D6 guards: pure void background and sparks survive', () => {
  assert.ok(UNI.includes(".backgroundColor('rgba(0,0,0,0)')"), 'transparent canvas over the void');
  assert.ok(/sparksFrame/.test(UNI), 'sparks engine still present');
});

// ---- Rotation ---------------------------------------------------------------
test('D6: self-rotation is tamed (ROTATE_SPEED in (0, 0.3])', () => {
  const m = UNI.match(/const ROTATE_SPEED = ([\d.]+)/);
  assert.ok(m, 'ROTATE_SPEED const present');
  const v = Number(m[1]);
  assert.ok(v > 0 && v <= 0.3, 'ROTATE_SPEED = ' + v);
});

// ---- Reset view --------------------------------------------------------------
test('D6: a "Reset view" button lives in the 3D controls row, always visible', () => {
  assert.ok(UNI.includes("'Reset view'"), 'button label present');
  assert.ok(/resetViewBtn/.test(UNI), 'button is held on S as resetViewBtn');
  assert.ok(/u-reset-view/.test(UNI), 'button carries the u-reset-view class (mobile CSS keys on it)');
  assert.ok(!/resetViewBtn\.hidden\s*=\s*true/.test(UNI), 'button is NOT hidden-gated (unlike the isolation Reset)');
  assert.ok(/controls\.append\([^;]*resetViewBtn/.test(UNI), 'button is appended into the .u-controls row');
  assert.ok(/resetViewBtn\.addEventListener\('click',\s*resetView3D\)/.test(UNI), 'click wired to resetView3D');
  assert.ok(/S\.resetBtn = h\('button', 'u-btn', 'Reset'\)/.test(UNI), 'the isolation Reset button still exists, untouched');
});

test('D6: resetView3D moves ONLY the camera (stub-graph behaviour)', () => {
  const at = UNI.indexOf('function resetView3D(');
  assert.ok(at !== -1, 'resetView3D function exists');
  const fnSrc = 'function resetView3D' + UNI.slice(at + 'function resetView3D'.length, UNI.indexOf('{', at)) + bodyOf(UNI, at);
  const calls = { cameraPosition: [], zoomToFit: [], stop: 0, resume: 0 };
  const nodes = [{ id: 'a' }, { id: 'b' }];
  const S = {
    data: { nodes },
    selected: 'node-9', isolated: 'node-9', hiddenKinds: new Set(['x']),
    graph: {
      graphData: () => ({ nodes }),
      camera: () => ({ position: { x: 300, y: 200, z: 400 } }),
      controls: () => ({ target: { x: 10, y: 0, z: 0 } }),
      cameraPosition: (pos, tgt, ms) => calls.cameraPosition.push([pos, tgt, ms]),
      zoomToFit: (ms, pad) => calls.zoomToFit.push([ms, pad]),
    },
  };
  const fn = new Function('S', 'stopRotation', 'armResume',
    fnSrc + '; return resetView3D;')(S, () => calls.stop++, () => calls.resume++);
  fn();
  assert.equal(calls.cameraPosition.length, 1, 'camera snapped exactly once');
  const [pos, tgt, ms] = calls.cameraPosition[0];
  assert.deepEqual(tgt, { x: 0, y: 0, z: 0 }, 'look-at returns to the origin');
  assert.equal(pos.x, 0); assert.equal(pos.y, 0);
  assert.ok(Math.abs(pos.z - Math.hypot(290, 200, 400)) < 1.5, 'snap keeps the current distance, front direction (z=' + pos.z + ')');
  assert.equal(ms, 0, 'snap is instant');
  assert.deepEqual(calls.zoomToFit, [[800, 40]], 'then the settle framing: zoomToFit(800, 40)');
  assert.equal(S.selected, 'node-9', 'selection untouched');
  assert.equal(S.isolated, 'node-9', 'isolation untouched');
  assert.ok(S.hiddenKinds.has('x') && S.hiddenKinds.size === 1, 'filters untouched');
});

test('D6: resetView3D is a no-op on a degenerate graph', () => {
  const at = UNI.indexOf('function resetView3D(');
  assert.ok(at !== -1, 'resetView3D function exists');
  const fnSrc = 'function resetView3D' + UNI.slice(at + 'function resetView3D'.length, UNI.indexOf('{', at)) + bodyOf(UNI, at);
  const calls = [];
  const S = {
    data: { nodes: [] },
    graph: {
      graphData: () => ({ nodes: [] }),
      camera: () => ({ position: { x: 0, y: 0, z: 5 } }),
      controls: () => ({ target: { x: 0, y: 0, z: 0 } }),
      cameraPosition: (...a) => calls.push(a),
      zoomToFit: (...a) => calls.push(a),
    },
  };
  const fn = new Function('S', 'stopRotation', 'armResume', fnSrc + '; return resetView3D;')(S, () => {}, () => {});
  fn();
  assert.equal(calls.length, 0, 'no camera calls when there is nothing to frame');
});

test('D6: on mobile the controls row survives when it holds Reset view', () => {
  assert.ok(/\.u-controls:has\(\.u-reset-view\)\s*\{\s*display:\s*flex\s*!important;?\s*\}/.test(CSS),
    'media query re-shows .u-controls when it holds the reset-view button');
  assert.ok(/\.u-controls \.u-btn:not\(\.u-reset-view\)\s*\{\s*display:\s*none\s*!important;?\s*\}/.test(CSS),
    'other row buttons stay hidden on mobile');
});
