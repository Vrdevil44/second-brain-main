/**
 * test/portal-sparks-events.test.mjs
 *
 * SPARKS EVENT WIRING — written by the coordinator BEFORE the build
 * (QA separation; the builder runs this file, never edits it).
 * Plan: build-plan-2026-11-15.md items 1 + 6 (aliveness / event pulses).
 *
 * Defect (live judging, owner's Chrome, 2026-11-15, three passes): zero
 * sparks/packets on edges in 10 s watches; the graph only drifts. Code
 * cause: fireEventPacket's ONLY caller is the graph-delta path in app.js
 * (added nodes). Ask answers light node halos but never fire an edge
 * packet; hover/selection never fire one either. So in ordinary use no
 * packet can ever spawn. The Nov 12 calm preset stays law: event-only,
 * max 12 alive (EVENT_PACKET_MAX), ~3 s one-way (EVENT_PACKET_MS = 3000),
 * one per relation per 60 s, NO ambient spawning, NO storm revival.
 *
 * CONTRACT pinned here:
 *  E1: a pure planner between // SPARKS-PULSE:begin / :end markers:
 *        sparksPulsePlan(edges, cap) -> array
 *      edges = [{source,target,type}...] (one node's incident edges, any
 *      direction). Returns a NEW array: DOMAIN edges excluded, qualified
 *      relation types first (the SPARKS-QUAL set: CAUSES, CAUSED-BY,
 *      SUPPORTS, ENABLES, REFINES, EXTENDS, CHALLENGES, BLOCKS, UPDATES,
 *      INSTANCE; type compare case-insensitive), stable input order
 *      within each class, length <= cap.
 *  E2: a runtime wrapper pulseNodeRelations(id, cap) exists in
 *      portal/universe.js and is called from ALL THREE event sources:
 *        - tapNode (selection)
 *        - the onNodeHover registration (hover change)
 *        - lightCitationNodes (ask activity: cited nodes)
 *      and is exported as BrainUniverse.pulseNode.
 *  E3: calm guards hold: EVENT_PACKET_MS === 3000; the storm director
 *      stays dead (sparksStrikeTick is never called — definition only);
 *      sparksTick does not call the ambient scheduler (sparksStep).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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

function fnBody(name) {
  const at = UNI.indexOf('function ' + name + '(');
  assert.ok(at !== -1, 'function ' + name + ' exists');
  return bodyOf(UNI, at);
}

function loadPlanner() {
  const a = UNI.indexOf('// SPARKS-PULSE:begin');
  const b = UNI.indexOf('// SPARKS-PULSE:end');
  assert.ok(a !== -1 && b > a, 'SPARKS-PULSE markers present');
  const code = UNI.slice(a, b);
  return new Function(code + '\nreturn sparksPulsePlan;')();
}

const E = (type, i) => ({ source: 'n' + i, target: 'hub', type });

// ---- E1: the pure planner ---------------------------------------------------
test('E1a: planner excludes DOMAIN scaffolding edges', () => {
  const plan = loadPlanner();
  const out = plan([E('DOMAIN', 1), E('CONTEXT', 2), E('DOMAIN', 3)], 12);
  assert.deepEqual(out.map((e) => e.type), ['CONTEXT']);
});

test('E1b: planner puts qualified relations first, stable order within class', () => {
  const plan = loadPlanner();
  const input = [E('CONTEXT', 1), E('REFINES', 2), E('DOMAIN', 3), E('SUPPORTS', 4), E('CONTEXT', 5)];
  const out = plan(input, 12);
  assert.deepEqual(out.map((e) => e.type), ['REFINES', 'SUPPORTS', 'CONTEXT', 'CONTEXT']);
  assert.deepEqual(out.map((e) => e.source), ['n2', 'n4', 'n1', 'n5']);
});

test('E1c: planner respects the cap and tolerates empty input', () => {
  const plan = loadPlanner();
  const many = Array.from({ length: 10 }, (_, i) => E('CONTEXT', i));
  assert.equal(plan(many, 3).length, 3);
  assert.deepEqual(plan([], 4), []);
  assert.deepEqual(plan(null, 4), []);
});

test('E1d: planner does not mutate its input', () => {
  const plan = loadPlanner();
  const input = [E('CONTEXT', 1), E('REFINES', 2)];
  const snapshot = JSON.stringify(input);
  plan(input, 5);
  assert.equal(JSON.stringify(input), snapshot);
});

// ---- E2: wiring -------------------------------------------------------------
test('E2a: pulseNodeRelations exists and fires through fireEventPacket', () => {
  const body = fnBody('pulseNodeRelations');
  assert.ok(body.includes('fireEventPacket('), 'wrapper must fire via fireEventPacket (calm caps/cooldowns live there)');
});

test('E2b: selection (tapNode) pulses the selected node relations', () => {
  assert.ok(fnBody('tapNode').includes('pulseNodeRelations('), 'tapNode must call pulseNodeRelations');
});

test('E2c: hover change pulses the hovered node relations', () => {
  const at = UNI.indexOf('.onNodeHover(');
  assert.ok(at !== -1, 'onNodeHover registration exists');
  const block = UNI.slice(at, at + 2500);
  assert.ok(block.includes('pulseNodeRelations('), 'onNodeHover handler must call pulseNodeRelations');
});

test('E2d: ask citations (lightCitationNodes) pulse the cited node relations', () => {
  assert.ok(fnBody('lightCitationNodes').includes('pulseNodeRelations('), 'lightCitationNodes must call pulseNodeRelations');
});

test('E2e: BrainUniverse exports pulseNode', () => {
  assert.ok(/pulseNode\s*:/.test(UNI) && UNI.includes('pulseNodeRelations'), 'BrainUniverse.pulseNode export expected');
});

// ---- E3: calm guards ----------------------------------------------------------
test('E3a: calm preset intact: EVENT_PACKET_MS === 3000', () => {
  const m = /const\s+EVENT_PACKET_MS\s*=\s*(\d+)\s*;/.exec(UNI);
  assert.ok(m && Number(m[1]) === 3000, 'EVENT_PACKET_MS must stay 3000 (found ' + (m ? m[1] : 'none') + ')');
});

test('E3b: storm director stays dead (defined, never called)', () => {
  const calls = UNI.match(/sparksStrikeTick\s*\(/g) || [];
  assert.equal(calls.length, 1, 'sparksStrikeTick must appear exactly once (its definition); found ' + calls.length);
});

test('E3c: sparksTick drives the wanderer scheduler (owner 2026-11-22 floor; storm director stays retired)', () => {
  // Coordinator amendment, Phase 7 (2026-11-21): the 2026-11-17 ambient
  // re-enable was an INTERIM allowance; the owner's 2026-11-19 real-sparks
  // requirement and breakdown task T7.1 supersede it. Sparks now come only
  // from real events (event packets, user pulses, arrivals). This restores
  // this suite's own header law: NO ambient spawning.
  const body = fnBody('sparksTick');
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.ok(body.includes('sparksStep('), 'sparksTick must drive the wanderer scheduler (sparksStep)');
  const m = UNI.match(/const AMBIENT_CAP\s*=\s*(\d+)/);
  assert.ok(m && Number(m[1]) === 20, 'AMBIENT_CAP must be 20 (wanderer floor ceiling), found ' + (m ? m[1] : 'none'));
});

test('E3d: hover sends packets with its own short per-relation cooldown', () => {
  assert.ok(/pulseNodeRelations\(id, 3, HOVER_PACKET_COOLDOWN_MS\)/.test(UNI), 'hover handler passes HOVER_PACKET_COOLDOWN_MS');
  assert.ok(/lingerNodeEdges\(left\)/.test(UNI), 'hover-off lingers the edges instead of clearing');
});
