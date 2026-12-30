// portal-kb-chart.test.mjs — KB Growth chart (2026-11-16, two owner-flagged
// defects, one file):
//
// 1. Scale honesty (fail-first for the follow-on increment): series()
//    normalised each series to its OWN min/max, so nodes (121..1093) and
//    edges (247..1916) both stretched to full height and the Nov 16
//    restructure drop read as three stray dots on the baseline. Both
//    series must share ONE scale (shared min/max across nodes + edges),
//    so relative size and the end drop read truthfully. Caption, legend,
//    values, dot tooltips and the larger last-snapshot marker stay exact.
//
// SUPERSEDED IN PART (2026-11-18, growth-panel fix, coordinator update
// with the reason recorded): the single whole-range shared scale is
// replaced by the regime model in kbChartModel — the Nov 15-16
// restructure is a scale break, each segment keeps ONE shared scale
// across nodes + edges (the 2026-11-16 rule survives inside each
// segment), no line crosses the break, and the legend reads within the
// current regime instead of first-to-last across the restructure. The
// two assertions that pinned the whole-range scale geometry and the
// cross-restructure legend are rewritten to the new contract below;
// everything else (dots, tooltips, marker size, CSP style routing) is
// unchanged. The full new contract lives in portal-kb-growth.test.mjs.
//
// 2. Colour evidence: the chart hands its strokes and fills to el() as
//    inline style strings ('stroke:var(--accent)', 'fill:var(--text-2)').
//    Under the page CSP (style-src 'self', no 'unsafe-inline') a style
//    ATTRIBUTE is refused, which is why the owner's screenshot showed
//    black dots and invisible lines: SVG fill falls back to black, stroke
//    to none. The el() CSSOM fix (portal-kb-bars) routes styles through
//    the style property; these assertions pin that the chart's colours
//    now land there too.
//
// The stub document models the CSP browser exactly as in
// portal-kb-bars.test.mjs: setAttribute('style', v) records without
// applying; node.style parses cssText into properties.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const srcOf = (p) => readFileSync(p, 'utf8');

function kbSlice() {
  const app = srcOf(APP);
  const a = app.indexOf('// ==== KB:begin ====');
  const b = app.indexOf('// ==== KB:end ====');
  if (a === -1 || b === -1 || b <= a) return '';
  return app.slice(a, b);
}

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

function makeStyle() {
  const style = { width: '' };
  Object.defineProperty(style, 'cssText', {
    get() { return this._css || ''; },
    set(v) {
      this._css = String(v);
      for (const decl of String(v).split(';')) {
        const i = decl.indexOf(':');
        if (i > 0) this[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
      }
    },
  });
  return style;
}

function makeNode(tag) {
  const node = {
    tag, attrs: {}, children: [], style: makeStyle(), hidden: false, className: '',
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener() {},
    append(...cs) { this.children.push(...cs); },
    set textContent(v) { this._text = String(v); },
    get textContent() {
      return (this._text || '') + this.children.filter((c) => typeof c === 'string').join('');
    },
  };
  return node;
}

const documentStub = {
  createElement: (tag) => makeNode(tag),
  createElementNS: (ns, tag) => makeNode(tag),
};

function loadChart() {
  const app = srcOf(APP);
  const elBody = fnBody(app, 'el');
  assert.ok(elBody, 'el() must exist in app.js');
  const chart = fnBody(kbSlice(), 'kbRenderChart');
  assert.ok(chart, 'kbRenderChart must exist in the KB slice');
  // kbRenderChart renders from kbChartModel (2026-11-18 regime model);
  // the loader includes it so the chart can run standalone here.
  const model = fnBody(kbSlice(), 'kbChartModel');
  assert.ok(model, 'kbChartModel must exist in the KB slice');
  const api = vm.runInNewContext(
    '"use strict";\n'
    + app.slice(app.indexOf('const SVG_NS'), app.indexOf('function el')) + elBody
    + '\nlet kbHistoryState = \'ready\';\n' + model + '\n' + chart
    + '\n({ chart: kbRenderChart });',
    { document: documentStub, nf: new Intl.NumberFormat('en-US') });
  return api.chart;
}

const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const c of node.children || []) walk(c, fn);
};
const findAll = (root, pred) => {
  const out = [];
  walk(root, (x) => { if (pred(x)) out.push(x); });
  return out;
};
const textOf = (node) => {
  let s = '';
  const rec = (x) => {
    if (typeof x === 'string') { s += x; return; }
    if (!x || typeof x !== 'object') return;
    for (const c of x.children || []) rec(c);
  };
  rec(node);
  return s;
};

// Fixture in the shape of portal/graph-history.jsonl: a long climb, then
// the restructure drop in the last snapshot. Under the 2026-11-18 regime
// model the last row (Nov 16, nodes 121 after 1,093) opens the current
// regime, so the pre-break segment (rows 0-3) scales on min 200 /
// max 1916 (span 1716) and the regime segment is that single final row.
// Plot geometry in kbRenderChart: W 600, H 170, PT 10, PB 18, so on the
// pre-break segment y(v) is 10 + (1 - (v - 200) / 1716) * 142.
const history = [
  { at: '2026-09-01T00:00:00.000Z', nodes: 200, edges: 300 },
  { at: '2026-10-01T00:00:00.000Z', nodes: 600, edges: 1000 },
  { at: '2026-11-10T00:00:00.000Z', nodes: 1093, edges: 1916 },
  { at: '2026-11-15T00:00:00.000Z', nodes: 1093, edges: 1916 },
  { at: '2026-11-16T00:00:00.000Z', nodes: 121, edges: 255 },
];

test('growth chart: each regime segment shares one scale, and no line crosses the break', () => {
  const chart = loadChart();
  const board = chart({ history });
  assert.ok(board, 'the chart renders');
  const lines = findAll(board, (x) => x.tag === 'polyline');
  assert.equal(lines.length, 2,
    'only the pre-break segment has enough rows for lines; the single-row regime segment draws dots, not a line across the break');
  const edgesPts = lines[0].attrs.points.split(' ');
  const nodesPts = lines[1].attrs.points.split(' ');
  assert.equal(edgesPts.length, 4, 'the edges line stops at the break (4 pre-break rows)');
  assert.equal(nodesPts.length, 4, 'the nodes line stops at the break (4 pre-break rows)');
  assert.equal(edgesPts[2], '300.0,10.0',
    'the edges peak is the segment shared maximum, so it alone touches the top');
  assert.equal(nodesPts[2], '300.0,78.1',
    'the nodes peak (1093) sits at its true segment-scale height, not stretched to the top by a private scale');
});

test('growth chart: dots, tooltips and caption are unchanged; the legend reads within the regime', () => {
  const chart = loadChart();
  const board = chart({ history });
  const dots = findAll(board, (x) => x.tag === 'circle');
  assert.equal(dots.length, 10, 'one dot per snapshot per series');
  const lastNodes = dots[9];
  assert.equal(lastNodes.attrs.r, '3.5', 'the last snapshot marker is larger');
  assert.equal(dots[0].attrs.r, '2.2', 'ordinary snapshots keep the small marker');
  assert.equal(lastNodes.attrs.cy, '152.0', 'the last nodes dot sits at its shared-scale height');
  const titles = findAll(board, (x) => x.tag === 'title').map((t) => textOf(t));
  assert.ok(titles.some((t) => t.includes('1,093 nodes')), 'dot tooltips keep the real values');
  assert.ok(titles.some((t) => t.includes('121 nodes')), 'the dropped value is in a tooltip');
  const legend = findAll(board, (x) => x.className === 'kb-chart-legend');
  assert.equal(textOf(legend[0]), 'Nodes 121 · Relations 255',
    'the legend reads within the current regime (the single post-restructure row), never first-to-last across the break');
  const caption = findAll(board, (x) => x.className === 'kb-chart-caption');
  assert.ok(textOf(caption[0]).includes('The sharp drop at the end is the Nov 15 to 16 thing-node restructure'),
    'the caption text is unchanged');
});

test('growth chart: line strokes and dot fills land on the style property (CSP-safe)', () => {
  const chart = loadChart();
  const board = chart({ history });
  const lines = findAll(board, (x) => x.tag === 'polyline');
  assert.equal(lines[0].style.stroke, 'var(--accent)',
    'the edges stroke reaches the CSSOM; as a refused style attribute the line was invisible');
  assert.equal(lines[1].style.stroke, 'var(--text-2)',
    'the nodes stroke reaches the CSSOM');
  const dots = findAll(board, (x) => x.tag === 'circle');
  assert.equal(dots[0].style.fill, 'var(--accent)', 'edge dots take the accent fill, not the SVG black default');
  assert.equal(dots[9].style.fill, 'var(--text-2)', 'node dots take the text-2 fill, not the SVG black default');
});
