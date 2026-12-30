// portal-growth-single-source.test.mjs — T2.6 QA seat.
// The growth chart's last snapshot row can lag the live graph by one beat
// (hover card 254 relations vs header 255). Contract: kbChartModel(rows,
// liveCounts?) reconciles the LAST row to the live {nodes, edges}, returns
// the reconciled `series`, and never mutates the input rows. Without
// liveCounts the snapshot values stand.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const srcOf = (p) => readFileSync(p, 'utf8');

function fnBody(src, name) {
  const i = src.indexOf('function ' + name);
  if (i === -1) return '';
  const paren = src.indexOf('(', i);
  let pd = 0;
  let j = paren;
  for (; j < src.length; j++) {
    if (src[j] === '(') pd++;
    else if (src[j] === ')') { pd--; if (!pd) break; }
  }
  const open = src.indexOf('{', j);
  let d = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); }
  }
  return '';
}

function loadModel() {
  const app = srcOf(APP);
  const body = fnBody(app, 'kbChartModel');
  assert.ok(body, 'kbChartModel must exist in app.js');
  return vm.runInNewContext('"use strict";\n' + body + '\nkbChartModel;', {});
}

// Single regime segment: no row halves the previous one's nodes.
const fixture = () => [
  { at: '2026-11-17T00:00:00.000Z', nodes: 118, edges: 240 },
  { at: '2026-11-18T00:00:00.000Z', nodes: 121, edges: 248 },
  { at: '2026-11-19T00:00:00.000Z', nodes: 123, edges: 254 },
];

const lastOf = (a) => a[a.length - 1];
const val = (entry, key) => entry.values.find((v) => v.key === key).value;

test('live counts reconcile the last hover entry, legend and series', () => {
  const model = loadModel();
  const rows = fixture();
  const m = model(rows, { nodes: 123, edges: 255 });
  const hl = lastOf(m.hover);
  assert.equal(val(hl, 'edges'), 255, 'hover Relations follows the live graph');
  assert.equal(val(hl, 'nodes'), 123);
  const edgesLegend = m.legend.find((e) => e.key === 'edges');
  assert.equal(edgesLegend.to, 255, 'legend relations end at the live count');
  assert.ok(Array.isArray(m.series), 'series is returned');
  assert.equal(lastOf(m.series).edges, 255);
  assert.equal(lastOf(m.series).nodes, 123);
  const h0 = m.hover[0];
  assert.equal(val(h0, 'nodes'), 118, 'earlier hover entries are untouched');
  assert.equal(val(h0, 'edges'), 240);
});

test('without liveCounts the snapshot values stand and series is still returned', () => {
  const model = loadModel();
  const m = model(fixture());
  assert.equal(val(lastOf(m.hover), 'edges'), 254);
  assert.ok(Array.isArray(m.series), 'series is always returned');
  assert.equal(lastOf(m.series).edges, 254);
});

test('input rows are never mutated', () => {
  const model = loadModel();
  const rows = fixture();
  model(rows, { nodes: 123, edges: 255 });
  assert.equal(lastOf(rows).edges, 254, 'live reconcile does not write back to rows');
  model(rows);
  assert.equal(lastOf(rows).edges, 254);
  assert.equal(lastOf(rows).nodes, 123);
});

test('live equal to the last row changes nothing', () => {
  const model = loadModel();
  const m = model(fixture(), { nodes: 123, edges: 254 });
  assert.equal(val(lastOf(m.hover), 'edges'), 254);
});

test('source: kbRenderChart passes live counts as a second argument', () => {
  const app = srcOf(APP);
  assert.ok(app.includes('liveCounts'), 'app.js names liveCounts');
  const render = fnBody(app, 'kbRenderChart');
  assert.ok(render, 'kbRenderChart must exist');
  assert.match(render, /kbChartModel\(rows, [^)]+\)/, 'kbChartModel is called with two arguments');
});
