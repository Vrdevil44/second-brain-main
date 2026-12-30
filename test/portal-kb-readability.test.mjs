// portal-kb-readability.test.mjs — KB Growth chart readability
// (2026-11-18, owner add-on: "growth graph me kuch pata nahi chalta dots
// kya hai, colours kya hai, koi date number ki koi x-y axis nahi hai" —
// plus his ask for a hover card carrying the hovered snapshot's info).
//
// Drafted by the non-builder Claude API seat; reviewed and rewritten by
// the coordinator on the proven portal-kb-growth harness (the draft's
// fnBody returned a bare body instead of the function text, its style
// stub reassigned a const, its date expectations carried weekday names
// the contract never had, and it matched SVG classes via className,
// which el() never sets on SVG nodes — SVG class goes through
// setAttribute, so these tests read attrs.class there). Assertions and
// fixtures are the draft's, corrected to the contract below.
//
// Contract under test (brief growth-chart-readability-2026-11-18.md,
// Claude CLI review amendments folded in):
// 1. Axes: the model exposes tick VALUES — factsTicks on the facts
//    scale, segmentTicks per regime segment ([min, max] plus the
//    rounded mid only when it sits strictly between them, so a label
//    never duplicates a bound and always sits at its own true height),
//    and xTicks (up to 5 snapshot indices, first and last always, with
//    UTC date labels from the rows' own timestamps; a tick whose label
//    repeats the previous kept tick's is dropped, except the first and
//    last indices are never dropped). Both lanes share ONE viewBox
//    (-48 0 696 H) so the same snapshot lines up across lanes; the
//    pre-break segment's scale labels sit in the left gutter, the
//    current regime's in the right gutter, so the scale restart at the
//    break is visible instead of hidden.
// 2. Hover: the model exposes one payload per row (date, beat when the
//    row carries one, all four series values or an honest null, and
//    the restructure note at/after the break). The render draws one
//    shared card, hidden until a pointer move/down on a lane's hit
//    overlay fills it from the payload of the nearest snapshot;
//    pointer-leave hides it; a second tap on the same snapshot toggles
//    it off. Nothing is seeded or invented: axis ticks and card values
//    come from the history rows themselves.
//
// Coordinator correction after the build (2026-11-18, reason recorded):
// the model runs inside a vm realm, so the arrays it returns carry
// that realm's Array prototype and deepStrictEqual rejects them
// against host literals even when the contents are identical (the
// same trap portal-kb-growth's 6378faf correction hit). The model
// assertions below therefore spread vm arrays into host arrays (or
// join them) before comparing. No expected value changed.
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
    listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
    append(...cs) { this.children.push(...cs); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 696, height: 170 }; },
    set textContent(v) { this.children.length = 0; this._text = String(v); },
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
// el() sets class as className on HTML nodes and via setAttribute on
// SVG nodes; a class predicate has to read both.
const hasClass = (n, c) => n.className === c || (n.attrs && n.attrs.class === c);
const svgs = (board) => findAll(board, (x) => x.tag === 'svg');
const factsSvg = (board) => svgs(board).find((s) => String(s.attrs['aria-label'] || '').includes('facts per snapshot'));
const mainSvg = (board) => svgs(board).find((s) => String(s.attrs['aria-label'] || '').startsWith('Graph growth chart: nodes'));
const axisTexts = (svg) => findAll(svg, (x) => x.tag === 'text' && hasClass(x, 'kb-chart-axis'));
const near = (a, b) => Math.abs(parseFloat(a) - b) < 0.15;
const fire = (node, type, ev) => { for (const fn of node.listeners[type] || []) fn(ev); };

// Same real-data shape as portal-kb-growth.test.mjs: Oct climb + Oct 28
// peak, the Nov 15-16 restructure drop, metrics rows from Nov 17.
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

// Rows that carry a beat: the payload passes it through untouched.
const BEAT = [
  { at: '2026-11-17T00:39:00.000Z', beat: 2346, nodes: 123, edges: 254, metrics: { facts_live: 1576 } },
  { at: '2026-11-18T00:39:00.000Z', beat: 2442, nodes: 123, edges: 255 },
];

// Six snapshots across two days: the date-label dedupe must collapse
// the five index-spread candidates to the first and last rows.
const SAMEDAY = [
  { at: '2026-11-17T00:00:00.000Z', nodes: 100, edges: 50 },
  { at: '2026-11-17T06:00:00.000Z', nodes: 101, edges: 51 },
  { at: '2026-11-17T12:00:00.000Z', nodes: 102, edges: 52 },
  { at: '2026-11-17T18:00:00.000Z', nodes: 103, edges: 53 },
  { at: '2026-11-18T00:00:00.000Z', nodes: 104, edges: 54 },
  { at: '2026-11-18T06:00:00.000Z', nodes: 105, edges: 55 },
];

// No break, no metrics (same fixture as portal-kb-growth.test.mjs).
const NODROP = [
  { at: '2026-11-17T00:00:00.000Z', nodes: 1000, edges: 500 },
  { at: '2026-11-17T12:00:00.000Z', nodes: 1010, edges: 505 },
  { at: '2026-11-18T00:00:00.000Z', nodes: 1005, edges: 502 },
  { at: '2026-11-18T12:00:00.000Z', nodes: 1015, edges: 510 },
];

test('model: facts ticks are the scale bounds plus a strictly-inside mid', () => {
  const { model } = loadChart();
  const m = model(REAL);
  assert.deepEqual([...m.axes.factsTicks], [1576, 2004, 2431],
    'facts ticks: min 1,576, rounded mid 2,004 (of 2,003.5), max 2,431');
});

test('model: segment ticks ride each regime scale separately', () => {
  const { model } = loadChart();
  const m = model(REAL);
  assert.equal(m.axes.segmentTicks.length, 2, 'one tick set per segment');
  assert.deepEqual([...m.axes.segmentTicks[0]], [351, 1141, 1931],
    'pre-break ticks on the pre-break scale, peak included');
  assert.deepEqual([...m.axes.segmentTicks[1]], [121, 188, 255],
    'regime ticks on the regime scale only, never the 1,931 peak');
});

test('model: x ticks spread over the rows with date labels from their own timestamps', () => {
  const { model } = loadChart();
  const m = model(REAL);
  assert.deepEqual([...m.axes.xTicks].map((t) => t.i), [0, 2, 5, 7, 9],
    'five spread indices, first and last always present');
  assert.deepEqual([...m.axes.xTicks].map((t) => t.label),
    ['Oct 16', 'Nov 10', 'Nov 16', 'Nov 17', 'Nov 18'],
    'short UTC dates, no year while the range stays inside one year');
  assert.equal(m.axes.xTicks[0].at, REAL[0].at, 'a tick carries its row timestamp');
});

test('model: hover payload for a pre-metrics, pre-break row is honestly empty of facts', () => {
  const { model } = loadChart();
  const m = model(REAL);
  assert.equal(m.hover.length, REAL.length, 'one payload per row');
  const h = m.hover[0];
  assert.equal(h.date, 'Oct 16, 2026');
  assert.equal(h.beat, null, 'no beat on the row means null, never a guess');
  assert.equal(h.note, null, 'no restructure note before the break');
  assert.equal([...h.values].map((v) => [v.key, v.label, v.color, String(v.value)].join(':')).join(' | '),
    'facts_live:Facts live:--kb-green:null | facts_total:Facts in total:--kb-blue:null'
    + ' | nodes:Nodes:--text-2:574 | edges:Relations:--accent:351',
    'four series in legend order with legend names and tile colours; facts are null before recording began');
});

test('model: hover payload at the break carries the restructure note', () => {
  const { model } = loadChart();
  const h = model(REAL).hover[4];
  assert.equal(h.date, 'Nov 16, 2026');
  assert.equal(h.note, 'Nov 15 to 16 thing-node restructure: the scale restarts here',
    'the note matches the break marker title already on the chart');
  assert.equal(h.values[2].value, 121);
  assert.equal(h.values[0].value, null, 'facts still unrecorded on the break row itself');
});

test('model: hover payload on a metrics row carries the real facts values', () => {
  const { model } = loadChart();
  const h = model(REAL).hover[6];
  assert.equal(h.date, 'Nov 17, 2026');
  assert.deepEqual([...h.values].map((v) => v.value), [1576, 2375, 123, 254],
    'facts live, facts in total, nodes, relations — the row’s own numbers');
  assert.equal(h.note, 'Nov 15 to 16 thing-node restructure: the scale restarts here',
    'rows after the break keep the note');
});

test('model: beat passes through when a row carries one', () => {
  const { model } = loadChart();
  const m = model(BEAT);
  assert.equal(m.hover[0].beat, 2346);
  assert.equal(m.hover[1].beat, 2442);
  assert.equal(m.hover[1].values[0].value, null,
    'a row without metrics keeps honest null facts even with a beat');
});

test('model: same-day snapshots collapse the x tick labels to first and last', () => {
  const { model } = loadChart();
  const m = model(SAMEDAY);
  assert.deepEqual([...m.axes.xTicks].map((t) => t.i), [0, 5],
    'repeated date labels are dropped; the last index replaces its same-label predecessor');
  assert.deepEqual([...m.axes.xTicks].map((t) => t.label), ['Nov 17', 'Nov 18']);
});

test('model: no break and no metrics — null facts ticks, one segment, no notes', () => {
  const { model } = loadChart();
  const m = model(NODROP);
  assert.equal(m.axes.factsTicks, null, 'no metrics anywhere means no facts ticks');
  assert.equal(m.axes.segmentTicks.map((t) => [...t].join(',')).join('|'), '500,758,1015',
    'the single segment ticks on its own scale');
  assert.deepEqual([...m.axes.xTicks].map((t) => t.i), [0, 3]);
  assert.ok(m.hover.every((h) => h.note === null), 'no break means no restructure notes');
});

test('render: both lanes share one viewBox and the wrap holds chart, card and lanes', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  assert.equal(mainSvg(board).attrs.viewBox, '-48 0 696 170',
    'main lane viewBox gains 48-unit gutters on both sides; point coordinates do not move');
  assert.equal(factsSvg(board).attrs.viewBox, '-48 0 696 96',
    'facts lane shares the same horizontal span so snapshots line up across lanes');
  const wrap = findAll(board, (x) => hasClass(x, 'kb-chart-wrap'));
  assert.equal(wrap.length, 1, 'exactly one chart wrap');
  assert.equal(svgs(wrap[0]).length, 2, 'the wrap holds both lanes');
  const tip = findAll(wrap[0], (x) => hasClass(x, 'kb-chart-tip'));
  assert.equal(tip.length, 1, 'exactly one hover card, inside the wrap');
  assert.equal(tip[0].style.display, 'none', 'the card starts hidden');
  assert.ok(findAll(board, (x) => x.className === 'kb-chart-legend').length === 1,
    'legend and caption survive the restructure of the chart body');
});

test('render: facts lane y labels read its own scale in the left gutter', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  const lane = factsSvg(board);
  const yF = (v) => 8 + (1 - (v - 1576) / (2431 - 1576)) * 72;
  const labels = axisTexts(lane).filter((t) => parseFloat(t.attrs.x) === -6);
  assert.deepEqual(labels.map((t) => textOf(t)).sort(), ['1,576', '2,004', '2,431'],
    'the facts scale reads 1,576 to 2,431 with its mid, formatted like the tiles');
  for (const t of labels) {
    assert.equal(t.attrs['text-anchor'], 'end', 'gutter labels anchor end, into the margin');
    const v = Number(textOf(t).replace(/,/g, ''));
    assert.ok(near(t.attrs.y, yF(v) + 3), 'each label sits at its own value’s height');
    assert.equal(t.style.fill, 'var(--text-3)', 'axis labels take the muted text colour');
  }
  assert.equal(findAll(lane, (x) => x.tag === 'line' && hasClass(x, 'kb-chart-tick')).length, 3,
    'one tick mark per facts label');
});

test('render: main lane labels the old scale on the left and the regime scale on the right', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  const main = mainSvg(board);
  const yMain = (min, max, v) => 10 + (1 - (v - min) / (max - min)) * 142;
  const left = axisTexts(main).filter((t) => parseFloat(t.attrs.x) === -6);
  assert.deepEqual(left.map((t) => textOf(t)).sort(), ['1,141', '1,931', '351'],
    'left gutter: the pre-break scale, peak included');
  for (const t of left) {
    const v = Number(textOf(t).replace(/,/g, ''));
    assert.ok(near(t.attrs.y, yMain(351, 1931, v) + 3), 'left labels sit on the pre-break scale');
  }
  const right = axisTexts(main).filter((t) => parseFloat(t.attrs.x) === 606);
  assert.deepEqual(right.map((t) => textOf(t)).sort(), ['121', '188', '255'],
    'right gutter: the current regime scale only — the restart is visible, not hidden');
  for (const t of right) {
    assert.equal(t.attrs['text-anchor'], 'start');
    const v = Number(textOf(t).replace(/,/g, ''));
    assert.ok(near(t.attrs.y, yMain(121, 255, v) + 3), 'right labels sit on the regime scale');
  }
  assert.equal(findAll(main, (x) => x.tag === 'line' && hasClass(x, 'kb-chart-tick')).length, 6,
    'tick marks on both gutters');
});

test('render: date labels run along the bottom of both lanes', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  const want = ['Oct 16', 'Nov 10', 'Nov 16', 'Nov 17', 'Nov 18'];
  const mainLabels = axisTexts(mainSvg(board)).filter((t) => parseFloat(t.attrs.y) === 166);
  assert.deepEqual(mainLabels.map((t) => textOf(t)), want,
    'main lane bottom carries the spread dates in order');
  assert.equal(mainLabels[0].attrs['text-anchor'], 'start');
  assert.equal(mainLabels[mainLabels.length - 1].attrs['text-anchor'], 'end');
  assert.equal(mainLabels[1].attrs['text-anchor'], 'middle');
  assert.ok(near(mainLabels[0].attrs.x, 8) && near(mainLabels[4].attrs.x, 592),
    'first and last labels sit on the first and last snapshots');
  const factsLabels = axisTexts(factsSvg(board)).filter((t) => parseFloat(t.attrs.y) === 93);
  assert.deepEqual(factsLabels.map((t) => textOf(t)), want,
    'facts lane bottom carries the same dates on the same x positions');
});

test('render: the break divider gains a plain scale-restarts label', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  const main = mainSvg(board);
  const mark = findAll(main, (x) => x.tag === 'line' && hasClass(x, 'kb-chart-break'));
  assert.equal(mark.length, 1, 'the dashed break marker is still there');
  const label = axisTexts(main).find((t) => textOf(t) === 'scale restarts');
  assert.ok(label, 'a plain-words label sits at the divider');
  assert.ok(parseFloat(label.attrs.x) > parseFloat(mark[0].attrs.x1),
    'the label stands just right of the break line, where the new scale begins');
});

test('render: no break — one scale, left gutter only, no restarts label', () => {
  const { chart } = loadChart();
  const board = chart({ history: NODROP });
  assert.equal(factsSvg(board), undefined, 'no facts lane without metrics');
  const main = mainSvg(board);
  const left = axisTexts(main).filter((t) => parseFloat(t.attrs.x) === -6);
  assert.deepEqual(left.map((t) => textOf(t)).sort(), ['1,015', '500', '758'],
    'the single scale labels in the left gutter');
  assert.equal(axisTexts(main).filter((t) => parseFloat(t.attrs.x) === 606).length, 0,
    'no right gutter labels without a second segment');
  assert.equal(axisTexts(main).filter((t) => textOf(t) === 'scale restarts').length, 0,
    'no restarts label without a break');
});

test('render: hit overlays cap both lanes and the axes add no dots', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  for (const svg of [mainSvg(board), factsSvg(board)]) {
    const last = svg.children[svg.children.length - 1];
    assert.equal(last.tag, 'rect', 'the overlay is the topmost element of each lane');
    assert.ok(hasClass(last, 'kb-chart-hit'));
    assert.equal(last.attrs.width, '696', 'the overlay spans the whole viewBox width');
  }
  assert.equal(findAll(mainSvg(board), (x) => x.tag === 'circle').length, 20,
    'still exactly one dot per snapshot per series in the main lane');
  assert.equal(findAll(factsSvg(board), (x) => x.tag === 'circle').length, 8,
    'still exactly one dot per facts point');
});

test('render: pointer on the main overlay fills the card from the nearest snapshot payload', () => {
  const { chart } = loadChart();
  const board = chart({ history: REAL });
  const main = mainSvg(board);
  const overlay = main.children[main.children.length - 1];
  const tip = findAll(board, (x) => hasClass(x, 'kb-chart-tip'))[0];
  // The stub rect is 696 wide at left 0, so clientX 640 is viewBox
  // x 592: the last snapshot (index 9, Nov 18).
  fire(overlay, 'pointermove', { clientX: 640, clientY: 20 });
  assert.equal(tip.style.display, 'block', 'the card shows on hover');
  const txt = textOf(tip);
  assert.ok(txt.includes('Nov 18, 2026'), 'the card names the snapshot date');
  assert.ok(txt.includes('Facts live') && txt.includes('1,628'),
    'the card carries the series names and the row’s real values');
  assert.ok(txt.includes('Relations') && txt.includes('255'), 'all four series ride the card');
  assert.ok(txt.includes('scale restarts here'), 'the post-break note rides the card');
  fire(overlay, 'pointerleave', {});
  assert.equal(tip.style.display, 'none', 'the card hides when the pointer leaves');
  fire(overlay, 'pointerdown', { clientX: 640, clientY: 20 });
  assert.equal(tip.style.display, 'block', 'a tap shows the card');
  fire(overlay, 'pointerdown', { clientX: 640, clientY: 20 });
  assert.equal(tip.style.display, 'none', 'a second tap on the same snapshot hides it again');
});
