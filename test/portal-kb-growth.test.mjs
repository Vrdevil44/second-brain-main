// portal-kb-growth.test.mjs — KB Growth chart, facts series + regime
// re-baseline (2026-11-18, owner finding: "the growth graph shows zero
// growth, zero refinement and zero consolidation" while facts grew).
//
// Drafted by the non-builder Claude API seat; reviewed and rewritten by
// the coordinator on the proven portal-kb-chart harness (the draft's
// hand-rolled el() stub and model-first chart call did not match the
// real interface: kbRenderChart takes the dashboard model and reads
// m.history). Assertions and fixtures are the draft's; the harness and
// the render expectations follow the shipped chart's real geometry.
//
// Contract under test (diagnosis growth-panel-diagnosis-2026-11-18.md):
// 1. Facts series: metrics.facts_live / facts_total are plotted in their
//    own lane, beginning EXACTLY at the first row carrying each metric.
//    Never seeded, never back-filled.
// 2. Scale re-baseline: the Nov 15-16 thing-node restructure is a regime
//    break. Nodes/relations draw as two segments, each on its own shared
//    scale; no line crosses the break; the current-regime scale never
//    carries the Oct 28 peak (1,931).
// 3. Legend: per-series first-to-last WITHIN the visible range's current
//    regime, never across the restructure.
// The consolidation trace (merged_last) is deliberately NOT plotted:
// merged_last is a snapshot value repeated across rows, not a per-run
// series, so markers would invent runs that did not happen.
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

function loadGrowth() {
  const app = srcOf(APP);
  const elBody = fnBody(app, 'el');
  assert.ok(elBody, 'el() must exist in app.js');
  const slice = kbSlice();
  const model = fnBody(slice, 'kbChartModel');
  assert.ok(model, 'kbChartModel must exist in the KB slice');
  const chart = fnBody(slice, 'kbRenderChart');
  assert.ok(chart, 'kbRenderChart must exist in the KB slice');
  const api = vm.runInNewContext(
    '"use strict";\n'
    + app.slice(app.indexOf('const SVG_NS'), app.indexOf('function el')) + elBody
    + '\nlet kbHistoryState = \'ready\';\n' + model + '\n' + chart
    + '\n({ model: kbChartModel, chart: kbRenderChart });',
    { document: documentStub, nf: new Intl.NumberFormat('en-US') });
  return api;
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
const svgs = (board) => findAll(board, (x) => x.tag === 'svg');
const factsSvg = (board) => svgs(board).find((s) => String(s.attrs['aria-label'] || '').includes('facts per snapshot'));
const mainSvg = (board) => svgs(board).find((s) => String(s.attrs['aria-label'] || '').startsWith('Graph growth chart: nodes'));
const pointsOf = (line) => String(line.attrs.points || '').split(' ').filter(Boolean);

// Real-data-shaped fixture: Oct climb + Oct 28 peak, the Nov 15-16
// restructure drop, then metrics rows from Nov 17 (the first day the
// capture recorded facts). x(i) = 8 + (i/9)*584 for 10 rows.
const REAL = [
  { at: '2026-10-16T00:00:00.000Z', nodes: 574, edges: 351 },
  { at: '2026-10-28T00:00:00.000Z', nodes: 1073, edges: 1931 },
  { at: '2026-11-10T00:00:00.000Z', nodes: 1093, edges: 1916 },
  { at: '2026-11-15T00:00:00.000Z', nodes: 1093, edges: 1916 },
  { at: '2026-11-16T05:10:00.000Z', nodes: 121, edges: 247 },
  { at: '2026-11-16T12:39:00.000Z', nodes: 123, edges: 255 },
  { at: '2026-11-17T00:39:00.000Z', nodes: 123, edges: 254, metrics: { facts_live: 1576, facts_total: 2375, merged_last: 8 } },
  { at: '2026-11-17T09:15:00.000Z', nodes: 123, edges: 255, metrics: { facts_live: 1601, facts_total: 2402, merged_last: 8 } },
  { at: '2026-11-18T00:39:00.000Z', nodes: 123, edges: 255, metrics: { facts_live: 1601, facts_total: 2402, merged_last: 8 } },
  { at: '2026-11-18T09:17:00.000Z', nodes: 123, edges: 255, metrics: { facts_live: 1628, facts_total: 2431, merged_last: 9 } },
];

// Rows after the cut with NO drop: the cut alone must not invent a break.
const NODROP = [
  { at: '2026-11-17T00:00:00.000Z', nodes: 1000, edges: 500 },
  { at: '2026-11-17T12:00:00.000Z', nodes: 1010, edges: 505 },
  { at: '2026-11-18T00:00:00.000Z', nodes: 1005, edges: 502 },
  { at: '2026-11-18T12:00:00.000Z', nodes: 1015, edges: 510 },
];

// Exactly one facts_live point, no facts_total anywhere.
const SINGLEFACT = [
  { at: '2026-11-17T00:00:00.000Z', nodes: 100, edges: 50 },
  { at: '2026-11-18T00:00:00.000Z', nodes: 110, edges: 55, metrics: { facts_live: 500 } },
];

// Metrics arrive per key at different times: facts_total first, live later.
const PARTIAL = [
  { at: '2026-11-16T05:10:00.000Z', nodes: 121, edges: 247 },
  { at: '2026-11-17T00:39:00.000Z', nodes: 123, edges: 254, metrics: { facts_total: 2400 } },
  { at: '2026-11-18T00:39:00.000Z', nodes: 123, edges: 255, metrics: { facts_live: 1600, facts_total: 2430 } },
];

test('model: facts points begin exactly at the first row carrying each metric', () => {
  const { model } = loadGrowth();
  const m = model(REAL);
  assert.ok(m.facts, 'facts exist when metrics rows are present');
  assert.equal(m.facts.live.length, 4, 'one live point per metrics row, none before');
  assert.equal(m.facts.total.length, 4, 'one total point per metrics row, none before');
  assert.equal(m.facts.live[0].i, 6, 'the first live point sits on the first metrics row (index 6)');
  assert.equal(m.facts.live[0].v, 1576);
  assert.equal(m.facts.live[0].at, REAL[6].at);
  assert.equal(m.facts.since, REAL[6].at, 'since names the day facts recording began');
  assert.equal(m.facts.min, 1576, 'the facts lane scale spans both keys: min is the smallest live value');
  assert.equal(m.facts.max, 2431, 'the facts lane scale spans both keys: max is the largest total value');
});

test('model: facts keys are tracked independently, never back-filled', () => {
  const { model } = loadGrowth();
  const m = model(PARTIAL);
  assert.equal(m.facts.total.length, 2, 'total has both of its rows');
  assert.equal(m.facts.live.length, 1, 'live has only the row that carries it');
  assert.equal(m.facts.live[0].i, 2, 'the single live point is on the last row, not stretched back');
  assert.equal(m.facts.since, PARTIAL[1].at, 'since is the earliest facts point of either key');
  const bare = model(NODROP);
  assert.equal(bare.facts, null, 'no metrics anywhere means no facts series at all');
});

test('model: regime segment scale excludes the pre-restructure peak', () => {
  const { model } = loadGrowth();
  const m = model(REAL);
  assert.equal(m.breakIndex, 4, 'the break lands on the first post-restructure row');
  assert.equal(m.segments.length, 2, 'two segments, split at the break');
  const pre = m.segments.find((s) => !s.regime);
  const regime = m.segments.find((s) => s.regime);
  assert.equal(pre.start, 0); assert.equal(pre.end, 3);
  assert.equal(pre.max, 1931, 'the pre-break segment keeps its own peak on its own scale');
  assert.equal(regime.start, 4); assert.equal(regime.end, 9);
  assert.equal(regime.min, 121, 'regime scale starts at the post-restructure floor');
  assert.equal(regime.max, 255, 'regime scale tops at 255: the Oct 28 peak (1,931) never enters it');
});

test('model: legend reads within the visible regime, never across the restructure', () => {
  const { model } = loadGrowth();
  const m = model(REAL);
  const byKey = Object.fromEntries(m.legend.map((e) => [e.key, e]));
  assert.equal(byKey.nodes.from, 121, 'nodes read from the first regime row, not 574 or 1,093');
  assert.equal(byKey.nodes.to, 123);
  assert.equal(byKey.edges.from, 247, 'relations read from the first regime row, not 351 or 1,931');
  assert.equal(byKey.edges.to, 255);
  assert.equal(byKey.facts_live.from, 1576);
  assert.equal(byKey.facts_live.to, 1628);
  assert.equal(byKey.facts_total.from, 2375);
  assert.equal(byKey.facts_total.to, 2431);
  assert.equal(m.legend.map((e) => e.key).join(','), 'facts_live,facts_total,nodes,edges',
    'legend order: facts first (the growth story), then nodes and relations');
});

test('model: break guard — no real drop after the cut means no break', () => {
  const { model } = loadGrowth();
  const m = model(NODROP);
  assert.equal(m.breakIndex, -1, 'rows after the cut with no drop are one regime, not a break');
  assert.equal(m.segments.length, 1, 'a single segment spans all rows');
  assert.equal(m.segments[0].regime, true);
  assert.equal(m.segments[0].min, 500, 'the single scale spans every row');
  assert.equal(m.segments[0].max, 1015);
  const byKey = Object.fromEntries(m.legend.map((e) => [e.key, e]));
  assert.equal(byKey.nodes.from, 1000, 'with no break the legend is plain first-to-last');
});

test('render: facts lane plots only the metrics rows, at their own x positions', () => {
  const { chart } = loadGrowth();
  const board = chart({ history: REAL });
  assert.ok(board, 'the chart renders');
  const lane = factsSvg(board);
  assert.ok(lane, 'a facts lane renders beside the main lane');
  const lines = findAll(lane, (x) => x.tag === 'polyline');
  assert.equal(lines.length, 2, 'facts live and facts total each draw a line');
  const total = lines.find((l) => l.style.stroke === 'var(--kb-blue)');
  const live = lines.find((l) => l.style.stroke === 'var(--kb-green)');
  assert.ok(total && live, 'facts lines take the tile colours: total blue, live green');
  assert.deepEqual(pointsOf(live).map((p) => p.split(',')[0]), ['397.3', '462.2', '527.1', '592.0'],
    'live points sit exactly on the four metrics rows (indices 6-9), nowhere earlier');
  assert.equal(pointsOf(live)[0], '397.3,80.0', 'the first live point (1,576, the lane minimum) sits on the lane baseline');
  assert.equal(pointsOf(total)[3], '592.0,8.0', 'the last total point (2,431, the lane maximum) touches the lane top');
  const dots = findAll(lane, (x) => x.tag === 'circle');
  assert.equal(dots.length, 8, 'one dot per facts point');
  const titles = findAll(lane, (x) => x.tag === 'title').map((t) => textOf(t));
  assert.ok(titles.some((t) => t.includes('1,576 facts live')), 'live dots carry their real values');
  assert.ok(titles.some((t) => t.includes('2,431 facts in total')), 'total dots carry their real values');
});

test('render: no main-lane line crosses the break, and the break is marked', () => {
  const { chart } = loadGrowth();
  const board = chart({ history: REAL });
  const main = mainSvg(board);
  assert.ok(main, 'the main lane renders');
  const lines = findAll(main, (x) => x.tag === 'polyline');
  assert.equal(lines.length, 4, 'two series times two segments');
  const counts = lines.map((l) => pointsOf(l).length).sort((a, b) => a - b);
  assert.deepEqual(counts, [4, 4, 6, 6], 'pre-break lines carry 4 points, regime lines 6; nothing spans all 10 rows');
  const regimeEdges = lines.find((l) => pointsOf(l).length === 6 && l.style.stroke === 'var(--accent)');
  assert.equal(pointsOf(regimeEdges)[0], '267.6,18.5',
    'the regime relations line starts at the break row on the REGIME scale (247 of 121..255)');
  const preEdges = lines.find((l) => pointsOf(l).length === 4 && l.style.stroke === 'var(--accent)');
  assert.ok(pointsOf(preEdges).includes('72.9,10.0'),
    'the Oct 28 peak (1,931, row 1) tops the PRE-break segment scale only');
  const mark = findAll(main, (x) => x.tag === 'line' && x.attrs['class'] === 'kb-chart-break');
  assert.equal(mark.length, 1, 'one break marker');
  assert.equal(mark[0].attrs.x1, '267.6', 'the marker stands at the first regime row');
  assert.ok(mark[0].attrs['stroke-dasharray'], 'the marker is dashed, a break not a data line');
  const markTitle = findAll(mark[0], (x) => x.tag === 'title').map((t) => textOf(t)).join(' ');
  assert.ok(markTitle.includes('restructure'), 'the marker names the restructure');
});

test('render: a single facts point draws a dot and no line, legend in single-value form', () => {
  const { chart } = loadGrowth();
  const board = chart({ history: SINGLEFACT });
  const lane = factsSvg(board);
  assert.ok(lane, 'the facts lane still renders for one point');
  assert.equal(findAll(lane, (x) => x.tag === 'polyline').length, 0, 'one point never becomes a line');
  assert.equal(findAll(lane, (x) => x.tag === 'circle').length, 1, 'the point itself is drawn');
  const legend = findAll(board, (x) => x.className === 'kb-chart-legend');
  assert.equal(textOf(legend[0]), 'Facts live 500 · Nodes 100 to 110 · Relations 50 to 55',
    'a one-point series reads as a single value, not a range');
});

test('render: legend and caption tell the regime story honestly', () => {
  const { chart } = loadGrowth();
  const board = chart({ history: REAL });
  const legend = findAll(board, (x) => x.className === 'kb-chart-legend');
  assert.equal(textOf(legend[0]),
    'Facts live 1,576 to 1,628 · Facts in total 2,375 to 2,431 · Nodes 121 to 123 · Relations 247 to 255',
    'the legend leads with the facts growth and reads nodes/relations inside the regime');
  const caption = findAll(board, (x) => x.className === 'kb-chart-caption');
  const cap = textOf(caption[0]);
  assert.ok(cap.includes('The sharp drop at the end is the Nov 15 to 16 thing-node restructure'),
    'the original restructure explanation stays');
  assert.ok(cap.includes('scale restarts'), 'the caption states the scale restarts at the break');
  assert.ok(cap.includes('Facts are recorded from Nov 17, 2026'),
    'the caption names the day facts recording began, so the short facts line reads as honest, not missing');
});

test('render: no metrics anywhere means no facts lane and the old two-line chart', () => {
  const { chart } = loadGrowth();
  const board = chart({ history: NODROP });
  assert.equal(factsSvg(board), undefined, 'no facts lane is invented without metrics');
  const main = mainSvg(board);
  assert.equal(findAll(main, (x) => x.tag === 'polyline').length, 2, 'nodes and relations only');
  assert.equal(findAll(main, (x) => x.attrs['class'] === 'kb-chart-break').length, 0, 'no break marker without a break');
});
