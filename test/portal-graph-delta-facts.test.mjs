/**
 * test/portal-graph-delta-facts.test.mjs
 *
 * HEADER-DELTA lane — QA, written BEFORE the build; the builder may not
 * edit this file.
 *
 * THE DEFECT (proven live 2026-11-22): the portal header read 4 things
 * where the graph holds 105. backend/server.mjs buildSnapshot sanitises
 * every delta node to NODE_FIELDS (id, label, domain, node, status,
 * date, size, gravity, type — NO facts[]), and portal/app.js
 * applyGraphDelta REPLACES the stored node object wholesale for each
 * updated_nodes entry (`nodes[i] = u`). After the 2026-11-22 merge
 * regenerated graph.json, 101 of 105 thing-nodes arrived as updates;
 * the tab stripped facts[] from all 101.
 *
 * WHY IT MATTERS: faceCounts counts a node as a "thing" only when
 * Array.isArray(n.facts), and sums facts from the same arrays. With
 * facts[] stripped by the delta, faceCounts read 4 things instead of
 * 105 — the header (and the KB slice fed by the same counts) silently
 * under-reported the brain's contents after every large merge.
 *
 * WHAT THIS SUITE PINS: a delta whose updated_nodes are sanitised
 * NODE_FIELDS-only objects must MERGE into the stored nodes, not
 * replace them: (a) each updated node keeps its original facts[]
 * (same contents); (b) faceCounts after the delta still reports the
 * full things count and the full facts total; (c) the incoming changed
 * fields (size / gravity / label) DO take effect — the fix may not
 * "pass" by ignoring updates.
 *
 * HARNESS: applyGraphDelta and faceCounts are extracted from
 * portal/app.js with the brace-matching extractFn (the
 * portal-growth-events.test.mjs precedent) and evaluated in a vm
 * context against a stubbed `graphData` variable, which
 * applyGraphDelta closes over.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');

// Brace-matching extractor (the portal-growth-events.test.mjs precedent).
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

// A thing-node as the tab holds it after the initial snapshot: identity
// fields PLUS the facts[] array faceCounts reads.
const thing = (id, factCount, size) => ({
  id,
  label: 'Label ' + id,
  domain: 'people',
  node: id,
  status: 'live',
  date: '2026-11-01',
  size,
  gravity: 1,
  type: 'thing',
  facts: Array.from({ length: factCount }, (_, i) => ({ id: id + '-F' + (i + 1), text: 'fact ' + (i + 1) + ' about ' + id })),
});

// A delta update exactly as buildSnapshot sanitises it: NODE_FIELDS
// only (id, label, domain, node, status, date, size, gravity, type),
// facts[] gone, with size / gravity / label changed by the merge.
const sanitisedUpdate = (n, size, gravity, label) => ({
  id: n.id, label, domain: n.domain, node: n.node, status: n.status,
  date: n.date, size, gravity, type: n.type,
});

function loadGraph() {
  const ctx = {};
  vm.createContext(ctx);
  const nodes = [thing('N1', 2, 10), thing('N2', 3, 20), thing('N3', 1, 30), thing('N4', 4, 40)];
  ctx.__nodes = nodes;
  ctx.__edges = [
    { source: 'N1', target: 'N2', type: 'RELATES' },
    { source: 'N3', target: 'N4', type: 'DOMAIN' },
  ];
  vm.runInContext(`
    let graphData = { nodes: __nodes, edges: __edges };
    ${extractFn(APP, 'applyGraphDelta')}
    ${extractFn(APP, 'faceCounts')}
    globalThis.__apply = applyGraphDelta;
    globalThis.__counts = () => faceCounts(graphData);
    globalThis.__data = () => graphData;
  `, ctx);
  return ctx;
}

// The 2026-11-22 shape: most thing-nodes arrive as sanitised updates.
function applyRegenDelta(ctx) {
  const data = ctx.__data();
  const updates = data.nodes.slice(0, 3).map((n) =>
    sanitisedUpdate(n, n.size + 100, 9, 'Renamed ' + n.id));
  return J(ctx.__apply({ updated_nodes: updates }));
}

test('delta: sanitised updates preserve each node\'s original facts[]', () => {
  const ctx = loadGraph();
  const before = new Map(J(ctx.__data().nodes).map((n) => [n.id, n.facts]));
  const r = applyRegenDelta(ctx);
  assert.deepEqual(r.updatedIds, ['N1', 'N2', 'N3'], 'the three updates are reported');
  for (const n of ctx.__data().nodes) {
    assert.deepEqual(J(n.facts), before.get(n.id),
      'node ' + n.id + ' still carries its original facts[] after a sanitised delta update');
  }
});

test('delta: faceCounts still reports the full things and facts totals after sanitised updates', () => {
  const ctx = loadGraph();
  const before = J(ctx.__counts());
  assert.equal(before.things, 4);
  assert.equal(before.facts, 10);
  applyRegenDelta(ctx);
  const after = J(ctx.__counts());
  assert.equal(after.things, 4, 'things count survives the delta (stripped facts[] would read fewer)');
  assert.equal(after.facts, 10, 'facts total survives the delta');
  assert.equal(after.relations, 2, 'relations untouched');
  assert.equal(after.carriesFacts, true);
});

test('delta: the incoming changed fields DO take effect (updates are merged, not ignored)', () => {
  const ctx = loadGraph();
  applyRegenDelta(ctx);
  const n1 = ctx.__data().nodes.find((n) => n.id === 'N1');
  assert.equal(n1.size, 110, 'changed size from the sanitised update took effect');
  assert.equal(n1.gravity, 9, 'changed gravity from the sanitised update took effect');
  assert.equal(n1.label, 'Renamed N1', 'changed label from the sanitised update took effect');
  const n4 = ctx.__data().nodes.find((n) => n.id === 'N4');
  assert.equal(n4.size, 40, 'a node not in the delta is untouched');
});
