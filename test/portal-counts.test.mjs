/**
 * test/portal-counts.test.mjs
 *
 * Wave D P2a (audit 2026-11-13): the same brain wore four different
 * relation counts (1,218 / 1,220 / 1,275 / 1,282) and the kinds legend
 * summed to 940 against a 948-node header, because displayed numbers were
 * read off renderer working sets whose contents depend on the view mode
 * and build history. One number, one name, one source: every displayed
 * node/relation count reads the raw loaded graph through
 * portalGraphCounts(); the LIVE/FALLBACK mode word also reaches the main
 * (desktop) view, not only the mobile beat pill.
 * Written by the coordinator (QA) BEFORE the build; the builder may not
 * edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');
const INDEX = readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, `slice markers present: ${begin}`);
  return src.slice(a, b);
}

test('one accessor reads the raw loaded graph', () => {
  const fn = sliceOf(APP, 'function portalGraphCounts()', 'function loadedGraphCounts()');
  assert.ok(/graphData\.nodes\.length/.test(fn), 'nodes come from graphData');
  assert.ok(/graphData\.edges\.length/.test(fn), 'edges come from graphData');
});

test('the header meta line no longer prints renderer working-set counts', () => {
  const meta = sliceOf(APP, '// Meta line in the top bar.', "$('#demo-badge')");
  assert.ok(meta.includes('portalGraphCounts()'), 'meta line reads the one source');
  assert.ok(!/graph\.(nodes|edges)\.length/.test(meta), 'no working-set lengths in the meta line');
});

test('loadedGraphCounts delegates to the one source (record card follows)', () => {
  const fn = sliceOf(APP, 'function loadedGraphCounts()', 'function renderRecordCard()');
  assert.ok(fn.includes('portalGraphCounts()'), 'loadedGraphCounts delegates');
  assert.ok(!/graph2dBuilt/.test(fn), 'no view-history dependence');
});

test('vitals relations come from the one source in every view state', () => {
  const read = sliceOf(APP, 'window.__brainVitals = Object.freeze({', 'unlocked: unlocked,');
  assert.ok(!/graph2dBuilt/.test(read), 'the vitals read no longer branches on the 2D build state');
  assert.ok(/relations:/.test(read) && /portalGraphCounts/.test(read), 'relations read the one source');
});

test('the 3D legend counts every node: hubs under their kinds, the core under its own row', () => {
  const legend = sliceOf(UNI, 'function buildLegend()', 'function collapsibleSection');
  assert.ok(!/domain-hub/.test(legend), 'no hub exclusion in the kind counting');
  assert.ok(/core/i.test(legend), 'the core node is accounted in the legend');
  assert.ok(!/legendRow\('domain',\s*'core'/.test(legend),
    'the core row is not a kind toggle (kindOf never yields core, so a toggle would lie)');
  assert.ok(/legend-row-static/.test(legend), 'the core row is a static row');
});

test('the 2D fallback legend counts the same way (hubs in, core accounted, core static)', () => {
  const fb = sliceOf(APP, 'const kCount = new Map();', 'container.appendChild(box);');
  assert.ok(!/domain-hub/.test(fb), 'no hub exclusion in the 2D kind counting');
  assert.ok(/core/i.test(fb), 'the core is accounted in the 2D legend');
  assert.ok(/legend-row-static/.test(fb), 'the 2D core row is static, not a dead toggle');
});

test('every node in the baked graph yields exactly one legend bucket under the counting rule', () => {
  const graph = JSON.parse(readFileSync(path.join(ROOT, 'portal', 'graph.json'), 'utf8'));
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  let counted = 0;
  for (const n of graph.nodes) {
    let k = null;
    if (String(n.id) === 'core') k = 'core';
    else if (n.node === 'domain-hub') k = norm(String(n.id).replace(/^domain-/, '')) || null;
    else { const d = norm(n.domain); k = d && d !== 'core' ? d : null; }
    assert.ok(k, `node ${n.id} yields a legend bucket`);
    counted++;
  }
  assert.equal(counted, graph.nodes.length, 'buckets sum to the node count');
});

test('the 3D header meta comes from the one source (onMeta delegates to renderGraphMeta)', () => {
  // A4 (Phase 2 review): S.data is buildGraph output — it drops
  // missing-endpoint edges and dedups — so the 3D side passes no counts
  // of its own; the handler renders from portalGraphCounts().
  const at = UNI.indexOf('onMeta(');
  assert.ok(at !== -1, 'onMeta call present');
  const call = UNI.slice(at, at + 220);
  assert.ok(!/\.length/.test(call), 'no working-set counts cross the boundary');
  assert.ok(/isolated/.test(call), 'isolation state still crosses the boundary');
  const h = APP.indexOf('onMeta:');
  assert.ok(h !== -1, 'onMeta handler present');
  const handler = APP.slice(h, h + 400);
  assert.ok(/renderGraphMeta\(\)/.test(handler), 'the handler renders from the one source');
  const meta = sliceOf(APP, 'function renderGraphMeta()', 'let graph2dBuilt');
  assert.ok(meta.includes("' nodes'"), 'nodes are called nodes');
  assert.ok(meta.includes("' relations'"), 'relations are called relations');
});

test('the header meta re-renders when live convergence swaps the graph', () => {
  assert.ok(/function renderGraphMeta\(\)/.test(APP), 'renderGraphMeta exists');
  const calls = [...APP.matchAll(/renderGraphMeta\(\)/g)].length;
  assert.ok(calls >= 3, `definition + buildGraph + converge call sites (found ${calls})`);
});

test('the mode word is on the main view, fed by liveModeWord', () => {
  assert.ok(INDEX.includes('id="mode-chip"'), 'index.html carries the chip');
  assert.ok(/function renderModeChip\(\)/.test(APP), 'renderModeChip exists');
  const at = APP.indexOf('function renderModeChip()');
  const fn = APP.slice(at, at + 900);
  assert.ok(fn.includes('liveModeWord()'), 'the chip text is the mode word');
  assert.ok(fn.includes('mode-chip'), 'the chip element is the target');
});
