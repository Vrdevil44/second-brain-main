/**
 * test/portal-growth-events.test.mjs
 *
 * Phase 7, task T7.2 — coordinator QA, written BEFORE the build; the
 * builder may not edit this file.
 *
 * The law (breakdown T7.2): growth is shown at the fact/relation level.
 * A fact landing inside an EXISTING node is visible as growth without a
 * new node appearing; a relation born between two existing nodes is a
 * visible event; merges and garbage-cleaning are named in the event
 * stream as growth of order.
 *
 * Mechanism found by the coordinator (read-only): the live channel's
 * convergeGraph applies deltas via applyGraphDelta, which reports
 * addedIds + updatedIds but SILENTLY DROPS the added_edges list — so a
 * new relation between existing nodes never surfaces, and updatedIds
 * (facts settled into existing nodes) get only a fresh glow, no event
 * packet and no named event. This suite pins the fix:
 *  (a) applyGraphDelta also returns the edges it actually added;
 *  (b) convergeGraph fires event packets for updated nodes and for
 *      relations born between existing nodes, and names the growth on
 *      the HUD through a BrainUniverse growthEvent export;
 *  (c) the consolidation merge event in the backend stream names
 *      duplicate-cleaning as order growth (the pinned phrase
 *      "N facts merged" stays intact).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeEvent } from '../backend/process-events.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

// Brace-matching extractor (the portal-live-channel-frontend precedent).
function extractFn(src, name) {
  const at = src.indexOf('function ' + name);
  assert.ok(at !== -1, name + ' is defined');
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  throw new Error('unbalanced braces extracting ' + name);
}

const J = (x) => JSON.parse(JSON.stringify(x));

function loadDelta() {
  const ctx = {};
  vm.createContext(ctx);
  const node = (id, facts) => ({ id, facts: Array.from({ length: facts }, (_, i) => ({ id: id + '-f' + i })) });
  ctx.__node = node;
  vm.runInContext(`
    let graphData = {
      nodes: [__node('A', 2), __node('B', 1)],
      edges: [{ source: 'A', target: 'B', type: 'DOMAIN' }],
    };
    ${extractFn(APP, 'applyGraphDelta')}
    globalThis.__apply = applyGraphDelta;
    globalThis.__data = () => graphData;
  `, ctx);
  return ctx;
}

// ---------- (a) applyGraphDelta reports added edges ------------------------------

test('delta: an updated node (facts settled in) is reported and replaced in place', () => {
  const ctx = loadDelta();
  const r = J(ctx.__apply({ updated_nodes: [{ id: 'A', facts: [{ id: 'A-f0' }, { id: 'A-f1' }, { id: 'A-f2' }] }] }));
  assert.deepEqual(r.updatedIds, ['A']);
  assert.deepEqual(r.addedIds, []);
  assert.equal(ctx.__data().nodes.length, 2, 'no new node appears when a fact lands inside an existing node');
  assert.equal(ctx.__data().nodes.find((n) => n.id === 'A').facts.length, 3, 'the node now carries the new fact');
});

test('delta: a relation born between two existing nodes is reported as an added edge', () => {
  const ctx = loadDelta();
  const r = J(ctx.__apply({ added_edges: [{ source: 'A', target: 'B', type: 'RELATES' }] }));
  assert.deepEqual(r.addedIds, [], 'no node is born');
  assert.equal(r.addedEdges.length, 1, 'the born relation is reported, got ' + JSON.stringify(r.addedEdges));
  assert.equal(r.addedEdges[0].type, 'RELATES');
  assert.equal(ctx.__data().edges.length, 2, 'the edge joined the graph');
  const r2 = J(ctx.__apply({ added_edges: [{ source: 'A', target: 'B', type: 'RELATES' }] }));
  assert.equal(r2.addedEdges.length, 0, 'the same relation arriving twice is not re-reported (no fake rebirth)');
  assert.equal(ctx.__data().edges.length, 2);
});

test('delta: a new node with its first relation reports both the node and the edge', () => {
  const ctx = loadDelta();
  const r = J(ctx.__apply({
    added_nodes: [{ id: 'C', facts: [{ id: 'C-f0' }] }],
    added_edges: [{ source: 'B', target: 'C', type: 'RELATES' }],
  }));
  assert.deepEqual(r.addedIds, ['C']);
  assert.equal(r.addedEdges.length, 1);
});

test('delta: removals still hold (regression)', () => {
  const ctx = loadDelta();
  ctx.__apply({ removed_ids: ['B'] });
  assert.deepEqual(J(ctx.__data().nodes.map((n) => n.id)), ['A']);
  assert.equal(ctx.__data().edges.length, 0, 'edges touching a removed node go with it');
});

// ---------- (b) convergeGraph wires growth events --------------------------------

test('convergeGraph: updated nodes and born relations become events, named as growth', () => {
  const body = extractFn(APP, 'convergeGraph');
  assert.ok(body.includes('addedEdges'), 'convergeGraph consumes the delta addedEdges');
  assert.ok(body.includes('growthEvent'), 'convergeGraph names the growth through BrainUniverse.growthEvent');
  const updAt = body.indexOf('updatedIds');
  assert.ok(updAt !== -1 && body.indexOf('eventPacket', updAt) !== -1,
    'updated nodes (facts settled into existing nodes) fire event packets');
});

test('universe: growthEvent export names thickening and relation birth on the HUD', () => {
  assert.ok(/growthEvent\s*:/.test(UNI) || /growthEvent\s*\(/.test(UNI), 'BrainUniverse exposes growthEvent');
  assert.ok(UNI.includes('thickened'), 'the HUD wording names node thickening');
  assert.ok(UNI.includes('born'), 'the HUD wording names relation birth');
  assert.ok(UNI.includes('growth:'), 'growth lines carry the growth: prefix (the sync: precedent)');
});

// ---------- (c) merges named as growth of order ----------------------------------

test('merge event: duplicate cleaning is named as order growth, pinned phrase intact', () => {
  const e = mergeEvent({ at: '2026-11-21T02:15:00Z', ids: ['F-1', 'F-2'], merged: 2, duplicates: 3, rejected: 0 });
  assert.ok(e, 'merge event built');
  assert.match(e.label, /2 facts merged/, 'the pinned phrase stays');
  assert.match(e.label, /order grew/, 'cleaning is named as growth of order');
  const clean = mergeEvent({ at: '2026-11-21T02:15:00Z', ids: ['F-1'], merged: 1, duplicates: 0, rejected: 0 });
  assert.ok(!/order grew/.test(clean.label), 'a merge with nothing cleaned does not claim order growth');
});
