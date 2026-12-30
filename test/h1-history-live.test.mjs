// h1-history-live.test.mjs — MAX-WRITTEN guards for slice H1 (history
// always live). Written BEFORE the build; the builder runs them and
// must never edit this file. Contract (design:
// hidden_files/factory-2026-10-26/h1-design.md):
//  1. Portal: sliderSleep.assessHistory(rows, graphIds) classifies the
//     history against the graph as 'ready' (exact), 'catching-up'
//     (history is a strict prefix — graph ahead, rows still true), or
//     'invalid' (rows inconsistent, or history names ids the graph
//     lacks). load() may only drop the rows on 'invalid'.
//  2. Backend: backend/history-catchup.mjs exports
//     computeCatchupRow(baseRows, graph, graphBlob) -> row | null:
//     a schema-valid v1 row (per scripts/graph-history.mjs
//     validateRow) recording exactly the graph ids/edges the base
//     history has not recorded, or null when the base head already
//     covers the graph (or the graph is behind — never invent a
//     shrink row). backend/server.mjs wires it into the history
//     route at serve time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : '');

function slice(text, begin, end) {
  const a = text.indexOf(begin);
  if (a < 0) return '';
  const b = text.indexOf(end, a + begin.length);
  return b < 0 ? '' : text.slice(a + begin.length, b);
}
const appJs = read('portal/app.js');
const s5 = slice(appJs, '// ==== S5:begin ====', '// ==== S5:end ====');

function loadSliderSleep() {
  if (!s5.trim()) return null;
  const sandbox = { console, sliderSleep: undefined };
  vm.createContext(sandbox);
  try { vm.runInContext(s5, sandbox, { timeout: 5000 }); } catch { return null; }
  return sandbox.sliderSleep || null;
}

// ---------- fixtures ----------
const BLOB = 'a'.repeat(40);
const baseRows = [
  { v: 1, beat: 1, at: '2026-10-20T00:00:00.000Z', genesis: true, born_nodes: ['F-0001'], died_nodes: [], born_edges: [], counts: { nodes: 1, edges: 0 }, graph_blob: BLOB },
  { v: 1, beat: 2, at: '2026-10-21T00:00:00.000Z', born_nodes: ['F-0002', 'F-0003'], died_nodes: [], born_edges: [['F-0001', 'F-0002', 'CONTEXT']], counts: { nodes: 3, edges: 1 }, graph_blob: BLOB },
];
const graphExact = {
  nodes: [{ id: 'F-0001' }, { id: 'F-0002' }, { id: 'F-0003' }],
  edges: [{ source: 'F-0001', target: 'F-0002', type: 'CONTEXT' }],
};
const graphAhead = {
  nodes: [{ id: 'F-0001' }, { id: 'F-0002' }, { id: 'F-0003' }, { id: 'F-0004' }, { id: 'F-0005' }],
  edges: [
    { source: 'F-0001', target: 'F-0002', type: 'CONTEXT' },
    { source: 'F-0003', target: 'F-0004', type: 'CONTEXT' },
    { source: 'F-0004', target: 'F-0005', type: 'SUPPORTS' },
  ],
};
const ids = (g) => new Set(g.nodes.map((n) => n.id));

// ---------- portal: assessHistory ----------
test('H1 portal: exact history assesses ready', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.assessHistory === 'function', 'sliderSleep.assessHistory must exist');
  const a = ss.assessHistory(baseRows, ids(graphExact));
  assert.equal(a.state, 'ready');
  assert.equal(a.missing, 0);
});

test('H1 portal: graph ahead assesses catching-up, rows kept', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.assessHistory === 'function', 'sliderSleep.assessHistory must exist');
  const a = ss.assessHistory(baseRows, ids(graphAhead));
  assert.equal(a.state, 'catching-up');
  assert.equal(a.missing, 2);
});

test('H1 portal: history naming ids the graph lacks is invalid', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.assessHistory === 'function', 'sliderSleep.assessHistory must exist');
  const a = ss.assessHistory(baseRows, new Set(['F-0001', 'F-0002']));
  assert.equal(a.state, 'invalid');
});

test('H1 portal: a row whose counts lie is invalid', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.assessHistory === 'function', 'sliderSleep.assessHistory must exist');
  const lying = [baseRows[0], { ...baseRows[1], counts: { nodes: 99, edges: 1 } }];
  const a = ss.assessHistory(lying, ids(graphExact));
  assert.equal(a.state, 'invalid');
});

test('H1 portal: load() consults assessHistory and drops rows only on invalid', () => {
  assert.ok(/assessHistory/.test(s5), 'the S5 slice must use assessHistory');
  const loadSrc = slice(s5, 'sliderSleep.load = async function', 'sliderSleep.tick');
  assert.ok(/assessHistory/.test(loadSrc), 'load() must classify via assessHistory');
  assert.ok(/catching/.test(s5), 'the slice must carry an honest catching-up label/state');
});

// ---------- backend: computeCatchupRow ----------
async function loadCatchup() {
  const p = join(ROOT, 'backend/history-catchup.mjs');
  if (!existsSync(p)) return null;
  try { return await import(pathToFileURL(p).href); } catch { return null; }
}

test('H1 backend: no catch-up row when the base head covers the graph', async () => {
  const m = await loadCatchup();
  assert.ok(m && typeof m.computeCatchupRow === 'function', 'backend/history-catchup.mjs must export computeCatchupRow');
  assert.equal(m.computeCatchupRow(baseRows, graphExact, BLOB), null);
});

test('H1 backend: catch-up row records exactly the unrecorded births', async () => {
  const m = await loadCatchup();
  assert.ok(m && typeof m.computeCatchupRow === 'function', 'backend/history-catchup.mjs must export computeCatchupRow');
  const row = m.computeCatchupRow(baseRows, graphAhead, BLOB);
  assert.ok(row, 'a catch-up row must be produced when the graph is ahead');
  assert.equal(row.beat, 3);
  assert.deepEqual(row.born_nodes, ['F-0004', 'F-0005']);
  assert.deepEqual(row.died_nodes, []);
  assert.deepEqual(row.born_edges, [['F-0003', 'F-0004', 'CONTEXT'], ['F-0004', 'F-0005', 'SUPPORTS']]);
  assert.deepEqual(row.counts, { nodes: 5, edges: 3 });
  assert.equal(row.catchup, true);
  const { validateRow } = await import(pathToFileURL(join(ROOT, 'scripts/graph-history.mjs')).href);
  const v = validateRow(row);
  assert.ok(v.ok, 'catch-up row must satisfy the v1 row schema: ' + v.errors.join('; '));
});

test('H1 backend: no catch-up row when the graph is behind the history', async () => {
  const m = await loadCatchup();
  assert.ok(m && typeof m.computeCatchupRow === 'function', 'backend/history-catchup.mjs must export computeCatchupRow');
  const smaller = { nodes: [{ id: 'F-0001' }, { id: 'F-0002' }], edges: [] };
  assert.equal(m.computeCatchupRow(baseRows, smaller, BLOB), null);
});

test('H1 backend: server.mjs wires the catch-up into the history route', () => {
  const src = read('backend/server.mjs');
  assert.ok(/history-catchup/.test(src), 'server.mjs must import the catch-up module');
  assert.ok(/computeCatchupRow/.test(src), 'server.mjs must call computeCatchupRow when serving history');
});
