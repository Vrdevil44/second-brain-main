/**
 * test/portal-record-section.test.mjs
 *
 * Wave D Phase 2 (DEFECT-4 + DEFECT-5): "The record" leaves the graph face
 * and becomes a Record section inside the Updates panel; the visible
 * "KINDS" label becomes DOMAINS; the 3D header reads the one source
 * (portalGraphCounts via renderGraphMeta) instead of the buildGraph
 * working set. Written by the coordinator (QA) BEFORE the build; the
 * builder may not edit this file.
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
const CSS = readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');

function rule(css, selector) {
  const at = css.indexOf(selector);
  assert.ok(at !== -1, `rule present: ${selector}`);
  const open = css.indexOf('{', at);
  const close = css.indexOf('}', open);
  assert.ok(open !== -1 && close > open, `rule braces present: ${selector}`);
  return css.slice(open + 1, close);
}

// Extent of the <aside id="updates-log"> element, honouring one level of
// nested <aside> (the Record section itself).
function updatesLogExtent() {
  const open = INDEX.indexOf('id="updates-log"');
  assert.ok(open !== -1, 'updates-log present');
  const start = INDEX.lastIndexOf('<aside', open);
  let depth = 0;
  let i = start;
  while (i < INDEX.length) {
    const nextOpen = INDEX.indexOf('<aside', i + 1);
    const nextClose = INDEX.indexOf('</aside>', i);
    assert.ok(nextClose !== -1, 'updates-log closes');
    if (nextOpen !== -1 && nextOpen < nextClose) { depth++; i = nextOpen; }
    else if (depth === 0) { return [start, nextClose + '</aside>'.length]; }
    else { depth--; i = nextClose; }
  }
  assert.fail('updates-log extent not found');
}

test('R-a: the Record lives inside the Updates panel, not on the graph face', () => {
  const [start, end] = updatesLogExtent();
  const card = INDEX.indexOf('id="record-card"');
  assert.ok(card !== -1, 'record-card present');
  assert.ok(card > start && card < end, 'record-card is a descendant of #updates-log');
  assert.ok(INDEX.indexOf('id="record-card"') > INDEX.indexOf('id="updates-log"'),
    'no record-card element sits outside the panel');
});

test('R-b: the Record is an in-flow panel section, not a fixed face tile', () => {
  const body = rule(CSS, '.record-card {');
  assert.ok(!/position:\s*fixed/.test(body), 'no fixed face positioning');
  assert.ok(!/(^|[;\s])top\s*:/.test(body), 'no top offset left behind');
  assert.ok(!/(^|[;\s])left\s*:/.test(body), 'no left offset left behind');
  assert.ok(/position:\s*static/.test(body), 'positive in-flow state: position static');
  const hidden = rule(CSS, '.record-card[hidden]');
  assert.ok(/display:\s*none/.test(hidden), '[hidden] still hides the card');
});

test('R-c: the move changes no data — renderRecordCard still builds the same 6 rows', () => {
  const fn = APP.slice(APP.indexOf('function renderRecordCard()'), APP.indexOf('async function loadLiveState()'));
  assert.ok(fn.includes("$('#record-card')"), 'still targets #record-card');
  assert.ok(fn.includes('pairedCensus.facts'), 'fact rows still come from the paired census');
  assert.ok(fn.includes('loadedGraphCounts()'), 'node/relation rows still come from the one source');
  for (const label of ['Fact records', 'Live', 'Superseded', 'Dormant', 'Nodes', 'Relations']) {
    assert.ok(fn.includes(`'${label}'`), `row present: ${label}`);
  }
});

test('R-d: the Updates panel keeps its existing sections', () => {
  for (const id of ['waiting-you', 'processes', 'system-health', 'updates-list']) {
    assert.ok(INDEX.includes(`id="${id}"`), `panel section kept: ${id}`);
  }
});

test('R-vis: the Record is visible exactly when the Updates panel is open', () => {
  // Mechanism pin: the panel is display:none until updates-open/expanded;
  // the browser-level T3 asserts actual visibility with the panel opened.
  assert.ok(/#bottom-stack:not\(\.updates-open\)\s*\.updates-log\s*\{[^}]*display:\s*none/.test(CSS),
    'panel hidden until updates-open');
  assert.ok(/\.updates-log\.expanded\s*\{/.test(CSS), 'expanded state exists (mobile)');
  const [start, end] = updatesLogExtent();
  assert.ok(INDEX.indexOf('id="record-card"') > start && INDEX.indexOf('id="record-card"') < end,
    'card visibility follows the panel because it lives inside it');
});

test('D-a: no visible KINDS label remains — both legend titles say DOMAINS', () => {
  const all = APP + UNI + INDEX;
  assert.ok(!/['"]Kinds['"]/.test(all), 'no quoted Kinds literal anywhere in portal JS/HTML');
  assert.ok(APP.includes("title.textContent = 'Domains'"), '2D legend title is Domains');
  assert.ok(UNI.includes("collapsibleSection('Domains'"), '3D legend section is Domains');
});

test('C-a: the committed census is paired to the committed graph', () => {
  const graph = JSON.parse(readFileSync(path.join(ROOT, 'portal', 'graph.json'), 'utf8'));
  const census = JSON.parse(readFileSync(path.join(ROOT, 'portal', 'census.json'), 'utf8'));
  assert.equal(census.graph.nodes, graph.nodes.length, 'census nodes = graph nodes');
  assert.equal(census.graph.edges, graph.edges.length, 'census relations = graph relations');
});

test('O-a: the 3D header reads the one source — onMeta passes isolation only, the handler renders from portalGraphCounts', () => {
  const at = UNI.indexOf('onMeta(');
  assert.ok(at !== -1, 'onMeta call present');
  const call = UNI.slice(at, at + 220);
  assert.ok(!/\.length/.test(call), 'the 3D side passes no counts of its own');
  assert.ok(/isolated/.test(call), 'isolation state still crosses the boundary');
  const h = APP.indexOf('onMeta:');
  assert.ok(h !== -1, 'onMeta handler present');
  const handler = APP.slice(h, h + 400);
  assert.ok(/renderGraphMeta\(\)/.test(handler), 'the handler renders from the one source');
  assert.ok(!/textContent = text/.test(handler), 'no direct write of a 3D-formatted string');
});

test('L-sum: the 3D legend rows sum to the node count (Core row included)', () => {
  // Static half: rows are built from the full data set and the Core row is
  // appended to them. Data half: portal-counts proves every node in the
  // baked graph yields exactly one bucket under this counting rule.
  const legend = UNI.slice(UNI.indexOf('function buildLegend()'), UNI.indexOf('function size()'));
  assert.ok(/layoutKinds\(S\.data\)/.test(legend), 'kind rows built from the full data set');
  assert.ok(/dRows\.push\(coreRow\)/.test(legend), 'the Core row is appended to the kind rows');
});

test('Compact: the Record dl is a 2-column grid inside the panel', () => {
  const dl = rule(CSS, '.record-card dl {');
  assert.ok(/display:\s*grid/.test(dl), 'dl lays out as a grid');
  assert.ok(/grid-template-columns:\s*(1fr 1fr|repeat\(\s*2)/.test(dl), 'two columns');
});
