/**
 * test/portal-membrane-steady.test.mjs
 *
 * MEMBRANE STEADINESS — written by the coordinator BEFORE the build
 * (QA separation; the builder runs this file, never edits it).
 * Plan: build-plan-2026-11-15.md item 1 (layout finish).
 *
 * Defect (live judging, owner's Chrome, 2026-11-15): the translucent
 * membrane beacon appears right after reload, then vanishes — it pops
 * in and out. Code cause in membraneFx (portal/universe.js): the
 * beacon's visibility is a direct function of the live inbox count
 * (`mesh.visible = m.inbox > 0`, re-evaluated per frame from poll
 * state), so it appears whenever the gate queue is non-empty (typical
 * just after a reload) and vanishes the moment the count drains; it
 * also starts `visible = false` and is only created when a poll finds
 * the glow template ready. The owner's law is a pure void background
 * with no popping: the membrane must be a stably present,
 * barely-visible boundary marker.
 *
 * CONTRACT pinned here:
 *  M1: membraneFx never toggles the beacon's visibility from the inbox
 *      count: no `visible = m.inbox > 0` (or any `inbox > 0` visibility
 *      condition) and no `mesh.visible = false` in membraneFx; the
 *      per-frame update sets `mesh.visible = true` (stable presence).
 *      The inbox count still drives the beacon's SCALE (information
 *      preserved), just never its existence.
 *  M2: the beacon's base opacity is a membrane-specific steady alpha,
 *      FX_MEMBRANE_ALPHA = 0.14, referenced inside membraneFx (the old
 *      0.35 ghost alpha at full pulse read as a solid object).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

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

function membraneBody() {
  const at = UNI.indexOf('function membraneFx(');
  assert.ok(at !== -1, 'membraneFx exists');
  return bodyOf(UNI, at);
}

test('M1a: beacon visibility is never a function of the inbox count', () => {
  const body = membraneBody();
  assert.ok(!/visible\s*=\s*m\.inbox\s*>\s*0/.test(body), 'no `visible = m.inbox > 0` toggle');
  assert.ok(!/mesh\.visible\s*=\s*false/.test(body), 'beacon must not start/be set invisible');
});

test('M1b: the per-frame update holds the beacon steadily visible', () => {
  const body = membraneBody();
  assert.ok(/mesh\.visible\s*=\s*true/.test(body), 'update() must set mesh.visible = true (stable presence)');
});

test('M2: steady membrane alpha constant exists and is used', () => {
  assert.ok(/const\s+FX_MEMBRANE_ALPHA\s*=\s*0\.14\s*;/.test(UNI), 'FX_MEMBRANE_ALPHA = 0.14 declared');
  assert.ok(membraneBody().includes('FX_MEMBRANE_ALPHA'), 'membraneFx must use FX_MEMBRANE_ALPHA');
});
