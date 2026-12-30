// portal-sparks-backend-events.test.mjs — tonight chain item 6, backend half.
// The gesture/citation wiring is pinned by portal-sparks-events.test.mjs.
// This file pins the BACKEND-event half: a live-state activity entry that
// names the facts a beat processed must fire packets on those facts'
// things (strongest real edge each, at most two), once per new entry.
// BrainUniverse.eventPacket validates edges against the rendered set and
// enforces the calm caps. The __sparks payload gains an eventPackets
// total so the wiring is provable from a script, not by eyeballing canvas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

function loadPicker() {
  const m = APP.match(/const activitySparkEdges = \(state, graph\) => \{[\s\S]*?\n  \};/);
  assert.ok(m, 'activitySparkEdges is defined in portal/app.js');
  const ctx = {
    strongestEdgeFor: (id) => (id === 'person-a' ? { source: 'person-a', target: 'place-x', type: 'CONTEXT' }
      : id === 'topic-b' ? { source: 'topic-b', target: 'core', type: 'DOMAIN' } : null),
  };
  vm.createContext(ctx);
  vm.runInContext(`activitySparkEdges = ${m[0].replace('const activitySparkEdges = ', '')}`, ctx);
  return ctx.activitySparkEdges;
}

const graph = {
  nodes: [
    { id: 'person-a', facts: [{ id: 'F-0101' }, { id: 'F-0102' }] },
    { id: 'topic-b', facts: [{ id: 'F-0201' }] },
    { id: 'place-x', facts: [] },
  ],
  edges: [],
};

test('activitySparkEdges: newest activity entry fids map to their things strongest edges', () => {
  const pick = loadPicker();
  const state = { activity: [
    { t: '2026-11-16T05:00:00Z', kind: 'beat', beat: 100, fids: ['F-0201'] },
    { t: '2026-11-16T05:15:00Z', kind: 'beat', beat: 101, fids: ['F-0101', 'F-0102', 'F-0201'] },
  ] };
  const edges = JSON.parse(JSON.stringify(pick(state, graph))); // vm-realm -> plain data
  assert.equal(edges.length, 2, 'at most two packets per beat, one per thing');
  assert.deepEqual(edges.map((e) => e.source).sort(), ['person-a', 'topic-b'],
    'the newest entry wins; two fids on one thing still earn one packet');
});

test('activitySparkEdges: silent when the beat touched no facts', () => {
  const pick = loadPicker();
  assert.deepEqual(JSON.parse(JSON.stringify(pick({ activity: [{ t: '2026-11-16T05:15:00Z', kind: 'beat', beat: 101, fids: [] }] }, graph))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(pick({ activity: [] }, graph))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(pick({}, graph))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(pick(null, graph))), []);
});

test('the state path fires activity sparks once per new activity entry', () => {
  assert.ok(APP.includes('lastActivitySparkKey'), 'a dedupe key is tracked');
  const hook = APP.slice(APP.indexOf('function storeSseState'));
  assert.ok(hook.slice(0, 1600).includes('activitySparkEdges'), 'storeSseState runs the picker');
  assert.ok(hook.slice(0, 1600).includes('eventPacket'), 'picked edges go to BrainUniverse.eventPacket');
});

test('fireEventPacket counts successful event packets into __sparks', () => {
  const fire = UNI.slice(UNI.indexOf('function fireEventPacket'));
  assert.ok(fire.slice(0, 2400).includes('eventPacketsFiredTotal++'), 'the counter increments on a fired packet');
  assert.ok(UNI.includes('eventPackets: eventPacketsFiredTotal'), 'the __sparks payload publishes the total');
});
