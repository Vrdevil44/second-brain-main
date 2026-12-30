/**
 * test/portal-2d-perf.test.mjs
 *
 * Wave D DEFECT-3 (owner complaint 2026-11-13 ~10:08 PT): the 2D view pans
 * and settles with visible jank. Code profile of draw(): a NEW
 * CanvasGradient was allocated for every one of the ~1,218 edges on every
 * frame, two rgba() strings were built per edge per frame, and edges were
 * never viewport-culled (nodes were). The fix precomputes per-edge stroke
 * colours at graph build, keeps gradients only for the handful of focused
 * edges, and culls off-screen edges.
 * Written by the coordinator (QA) BEFORE the build; the builder may not
 * edit this file. Source-level guards (the smoothness verdict itself is a
 * real-browser judgement, per the chain's division of lanes).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, `slice markers present: ${begin}`);
  return src.slice(a, b);
}
const BUILD = sliceOf(APP, 'function buildGraph(data)', '// ---- Force simulation');
const DRAW = sliceOf(APP, 'function draw() {', '// ---- Tier shapes');

test('edge stroke colours are precomputed once at graph build', () => {
  for (const field of ['cNorm', 'cDim', 'cFocusA', 'cFocusB']) {
    assert.ok(new RegExp(`\\.${field}\\s*=`).test(BUILD), `buildGraph assigns e.${field}`);
  }
});

test('the draw edge loop builds no gradient on the normal path', () => {
  const grads = [...DRAW.matchAll(/createLinearGradient/g)];
  assert.ok(grads.length <= 1, `at most one gradient site in draw(), found ${grads.length}`);
  if (grads.length === 1) {
    assert.ok(/if\s*\([^{]*inFocus[^{]*\)\s*\{[^}]*createLinearGradient/.test(DRAW),
      'the one gradient site sits inside an inFocus block (today every edge builds one)');
  }
});

test('the draw edge loop does not build rgba strings per frame', () => {
  const loop = sliceOf(DRAW, 'for (const e of graph.edges)', '// Nodes + labels');
  assert.ok(!/rgba\(/.test(loop), 'no rgba() construction inside the edge loop');
  assert.ok(/\.cNorm/.test(loop) && /\.cDim/.test(loop), 'the loop strokes with the precomputed colours');
});

test('edges are viewport-culled by a bbox over both endpoints and the bend control point', () => {
  const loop = sliceOf(DRAW, 'for (const e of graph.edges)', '// Nodes + labels');
  for (const v of ['minX', 'maxX', 'minY', 'maxY']) assert.ok(loop.includes(v), `the cull computes ${v}`);
  const kindAt = loop.indexOf('isKindHidden');
  const cullAt = loop.search(/if\s*\([^)]*maxX|if\s*\([^)]*minX/);
  const pathAt = loop.indexOf('beginPath');
  assert.ok(cullAt > kindAt, 'the cull sits after the kind filter');
  assert.ok(cullAt !== -1 && cullAt < pathAt, 'the cull sits before the stroke');
  assert.ok(/continue/.test(loop.slice(cullAt, cullAt + 200)), 'the cull skips via continue');
});
