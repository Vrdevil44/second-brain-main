// portal-kb-visual.test.mjs — KB visual upgrade, Increment 1 (owner
// order 2026-11-16): different colours across the Knowledge Base, a
// growth sparkline for every headline number, and one range control
// (3 weeks / 3 months / All) driving every sparkline and the Growth
// chart.
//
// Data rules (owner amendment 2026-11-16 13:26 MST, for his own portal):
//  - a tile WITH a real series (graph-history nodes/edges, or the
//    capture-recorded metrics block) plots real points only, solid;
//  - a tile with fewer than 2 real points gets a SEEDED line: a gentle
//    growth shape, flagged as seeded in the data and rendered dashed /
//    reduced-opacity, that ends EXACTLY at the tile's live value and
//    never rises above it; the day the recorded series reaches 2 real
//    points, the seed is dropped and only real points render;
//  - range filtering is anchored on the newest history row and clamps
//    honestly: a range longer than the recorded history returns all
//    of it, never a padded series;
//  - the palette stays out of the red family (reserved for alarm /
//    status by the standing design law).
//
// Harness mirrors portal-kb-chart.test.mjs: the KB slice of app.js is
// evaluated in a vm against a stub DOM that models the page CSP
// (setAttribute('style', v) records without applying; node.style parses
// cssText into properties).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const CSS = path.join(ROOT, 'portal', 'styles.css');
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

// A top-level const declaration (object literal), braces matched.
function declOf(src, name) {
  const i = src.indexOf('const ' + name);
  if (i === -1) return '';
  const open = src.indexOf('{', i);
  if (open === -1) return '';
  let d = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 2); }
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
  style.setProperty = function (k, v) { this[k] = String(v); };
  return style;
}

function makeNode(tag) {
  const node = {
    tag, attrs: {}, children: [], style: makeStyle(), hidden: false, className: '', dataset: {},
    listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener(k, fn) { this.listeners[k] = fn; },
    append(...cs) { this.children.push(...cs); },
    set textContent(v) { this._text = String(v); if (!v) this.children = []; },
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

function elParts() {
  const app = srcOf(APP);
  return app.slice(app.indexOf('const SVG_NS'), app.indexOf('function el')) + fnBody(app, 'el');
}

// ---------- palette (styles.css) ----------

test('palette: every KB hue var is defined, and none is in the red alarm family', () => {
  const css = srcOf(CSS);
  const hues = {
    '--kb-blue': '#5aa2ff', '--kb-green': '#3ddc97', '--kb-violet': '#8b7cff',
    '--kb-cyan': '#6ee7ff', '--kb-amber': '#ffb547', '--kb-pink': '#ff7ad9',
    '--kb-teal': '#38d6c4', '--kb-lime': '#a3e635', '--kb-yellow': '#facc15',
    '--kb-indigo': '#6a5cf0', '--kb-orchid': '#c084fc', '--kb-fuchsia': '#e879f9',
    '--kb-steel': '#8fa3b8', '--kb-sky': '#38bdf8', '--kb-grey': '#a3a6b8',
    '--kb-orange': '#fb923c', '--kb-rose': '#f472b6',
  };
  for (const [name, hex] of Object.entries(hues)) {
    assert.match(css, new RegExp(name + ':\\s*' + hex + ';'), name + ' is defined as ' + hex);
    assert.notEqual(hex, '#ff6b7d', name + ' must not reuse the danger colour');
  }
});

test('palette wiring (increment 1): tile rules and the range control read the shared vars', () => {
  const css = srcOf(CSS);
  // Superseded 2026-11-23 (ui-live1 C): the enterprise brief §5.3 tile spec
  // retires the per-tile accent strip; tiles now read the flat panel fill
  // and the neutral hairline vars. The accent assertion is replaced by the
  // new wiring, not deleted.
  // Superseded again 2026-11-23 (ui-live2 T, owner decision the same day):
  // the flat spec read as colourless next to the graph and the owner
  // ordered the colours back. The assertions below are the pre-ui-live1
  // wiring, restored: coloured fill, colour hairline, accent strip back.
  assert.match(css, /\.kb-tile \{[^}]*background:\s*var\(--surface\)/, 'tile fill reads the coloured panel var');
  assert.match(css, /\.kb-tile \{[^}]*border:\s*1px solid var\(--line-glow\)/, 'tile border reads the colour hairline var');
  assert.match(css, /\.kb-tile::before \{[^}]*var\(--tile/, 'the accent strip is back, in the tile colour (ui-live2 T)');
  assert.match(css, /\.kb-range-btn\.active/, 'the range control has an active state');
  assert.match(css, /\.kb-tile-spark-seeded/, 'seeded sparklines have a distinct style');
});

// ---------- range filtering (pure) ----------

function loadRange() {
  const slice = kbSlice();
  const days = declOf(slice, 'KB_RANGE_DAYS');
  const fn = fnBody(slice, 'kbHistoryInRange');
  assert.ok(days && fn, 'KB slice must define KB_RANGE_DAYS and kbHistoryInRange');
  return vm.runInNewContext(days + '\n' + fn + '\nkbHistoryInRange;', Object.create(null));
}

test('range: anchored on the newest row, clamped honestly to the recorded history', () => {
  const inRange = loadRange();
  const rows = [
    { at: '2026-10-16T00:00:00.000Z', nodes: 574, edges: 351 },
    { at: '2026-10-26T00:00:00.000Z', nodes: 872, edges: 1614 },
    { at: '2026-11-05T00:00:00.000Z', nodes: 833, edges: 1118 },
    { at: '2026-11-16T00:00:00.000Z', nodes: 123, edges: 255 },
  ];
  assert.equal(inRange(rows, 'all').length, 4, 'All returns every row');
  assert.equal(inRange(rows, '3m').length, 4,
    '3 months clamps to the 31 days of history that exist, never pads');
  assert.deepEqual(inRange(rows, '3w').map((r) => r.at), [
    '2026-10-26T00:00:00.000Z', '2026-11-05T00:00:00.000Z', '2026-11-16T00:00:00.000Z',
  ], '3 weeks keeps rows on or after anchor minus 21 days');
  assert.equal(inRange(rows, 'bogus').length, 4, 'an unknown range falls back to All');
  assert.equal(inRange(null, '3w'), null, 'no rows in, no rows out');
});

// ---------- model: metrics sanitisation ----------

test('model: history metrics are sanitised to the known keys and real counts only', () => {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  const body = fnBody(slice, 'kbDashboardModel');
  assert.ok(counter && body, 'KB slice must define faceCounts and kbDashboardModel');
  const model = vm.runInNewContext(counter + '\n' + body + '\nkbDashboardModel;', Object.create(null));
  const graph = { nodes: [], edges: [] };
  const census = { facts: { total: 2375, live: 1576, superseded: 573, dormant: 226 },
    graph: { things: 105, factsInThings: 1394, coreFacts: 31 } };
  const rows = [
    { at: '2026-11-15T00:00:00.000Z', nodes: 1014, edges: 1403,
      metrics: { facts_total: 2350, facts_live: -1, inbox: 'x', bogus_key: 3, merged_last: 11 } },
    { at: '2026-11-16T00:00:00.000Z', nodes: 123, edges: 255, metrics: null },
    { at: '2026-11-16T01:00:00.000Z', nodes: 123, edges: 255 },
  ];
  const m = model(graph, census, null, null, rows);
  assert.ok(m && Array.isArray(m.history), 'the model carries history');
  assert.deepEqual(JSON.parse(JSON.stringify(m.history[0].metrics)), { facts_total: 2350, merged_last: 11 },
    'only known keys with non-negative finite numbers survive');
  assert.equal('metrics' in m.history[1], false, 'a null metrics block stays absent');
  assert.equal('metrics' in m.history[2], false, 'a row without metrics stays exactly {at, nodes, edges}');
});

// ---------- headlines: colours, real sparklines, seeded sparklines ----------

function loadHeadlines() {
  const slice = kbSlice();
  const bundle = elParts()
    + '\nlet kbTilePrev = {};\nlet kbRange = \'all\';\n'
    + declOf(slice, 'KB_TILE_ACCENTS') + '\n'
    + declOf(slice, 'KB_RANGE_DAYS') + '\n'
    + fnBody(slice, 'kbHistoryInRange') + '\n'
    + fnBody(slice, 'kbSeededSeries') + '\n'
    + fnBody(slice, 'kbRenderHeadlines')
    + '\n;({ headlines: kbRenderHeadlines, seeded: kbSeededSeries, setRange: (v) => { kbRange = v; } });';
  return vm.runInNewContext(bundle, { document: documentStub, nf: new Intl.NumberFormat('en-US') });
}

const histRow = (at, nodes, edges, metrics) => (metrics
  ? { at, nodes, edges, metrics } : { at, nodes, edges });

function headlinesModel(metricsRows) {
  // metricsRows: array parallel to the last history rows (or nulls).
  const base = [
    histRow('2026-10-16T00:00:00.000Z', 574, 351),
    histRow('2026-11-01T00:00:00.000Z', 760, 952),
    histRow('2026-11-14T00:00:00.000Z', 970, 1326),
    histRow('2026-11-15T00:00:00.000Z', 1014, 1403),
    histRow('2026-11-16T00:00:00.000Z', 123, 255),
  ];
  if (Array.isArray(metricsRows)) {
    metricsRows.forEach((met, i) => {
      if (met) base[base.length - metricsRows.length + i].metrics = met;
    });
  }
  return {
    facts: { total: 2375, live: 1576, things: 105 },
    relations: { total: 255 },
    stages: [{ id: 'arrive', count: { n: 122 } }],
    merge: { merged: 11 },
    askFeed: { today: 9 },
    semanticFeed: { rows: 2380 },
    findings: { openQuestions: 5 },
    history: base,
  };
}

const FULL_METRICS = [
  { facts_total: 2300, facts_live: 1500, inbox: 130 },
  { facts_total: 2350, facts_live: 1550, inbox: 125 },
  { facts_total: 2375, facts_live: 1576, inbox: 122 },
];

const tilesByLabel = (root) => {
  const out = {};
  // el() puts class on className for HTML nodes, on the attribute for SVG.
  const classOf = (x) => x.className || (x.attrs && x.attrs.class) || '';
  for (const t of findAll(root, (x) => classOf(x).split(' ')[0] === 'kb-tile')) {
    const label = findAll(t, (x) => classOf(x) === 'kb-tile-label')[0];
    if (label) out[textOf(label)] = t;
  }
  return out;
};
const sparkOf = (tile) => findAll(tile,
  (x) => x.tag === 'svg' && String(x.attrs.class || '').includes('kb-tile-spark'))[0] || null;
const linePathOf = (spark) => findAll(spark, (x) => x.tag === 'path' && x.style && x.style.stroke)[0] || null;
const isSeeded = (spark) => !!spark && spark.attrs['data-seeded'] === 'true';

test('headlines: every tile carries its own accent colour', () => {
  const { headlines } = loadHeadlines();
  const tiles = tilesByLabel(headlines(headlinesModel(FULL_METRICS)));
  const expect = {
    'facts in total': '--kb-blue',
    'facts live on the face': '--kb-green',
    'things on the graph': '--kb-violet',
    'relations': '--kb-cyan',
    'in the inbox now': '--kb-amber',
    'merged at the last consolidation': '--kb-pink',
    'asks answered today': '--kb-teal',
    'rows in the semantic index': '--kb-lime',
    'open questions': '--kb-yellow',
  };
  assert.deepEqual(Object.keys(tiles).sort(), Object.keys(expect).sort(), 'all nine tiles render');
  for (const [label, varName] of Object.entries(expect)) {
    assert.equal(tiles[label].style['--tile'], 'var(' + varName + ')',
      label + ' tile carries ' + varName);
  }
});

test('headlines: real series render solid and exact, with no seeding anywhere in the line', () => {
  const { headlines } = loadHeadlines();
  const tiles = tilesByLabel(headlines(headlinesModel(FULL_METRICS)));
  const thingsLine = linePathOf(sparkOf(tiles['things on the graph']));
  assert.ok(thingsLine, 'things tile has a sparkline');
  assert.equal(thingsLine.style.stroke, 'var(--kb-violet)'); // ui-live2 T (2026-11-23): per-tile sparkline colours restored on the owner's word, superseding ui-live1 C's one-steel line
  assert.equal(thingsLine.attrs.d.split(' L').length, 5, 'things spark plots exactly the 5 history rows');
  assert.equal(isSeeded(sparkOf(tiles['things on the graph'])), false, 'things never seeds: it has real history');
  assert.equal(isSeeded(sparkOf(tiles['relations'])), false, 'relations never seeds: it has real history');
  const factsSpark = sparkOf(tiles['facts in total']);
  assert.ok(factsSpark, 'facts tile has a sparkline from its recorded metrics');
  assert.equal(isSeeded(factsSpark), false, 'facts with 3 recorded points renders real points only');
  const factsLine = linePathOf(factsSpark);
  assert.equal(factsLine.style.stroke, 'var(--kb-blue)'); // ui-live2 T (2026-11-23): per-tile sparkline colours restored on the owner's word, superseding ui-live1 C's one-steel line
  assert.equal(factsLine.attrs.d.split(' L').length, 3, 'facts spark plots exactly the 3 recorded points');
  assert.ok(factsLine.attrs.d.startsWith('M0.0,18.0'), 'the first point is the first recorded value (2300, the minimum)');
  assert.ok(factsLine.attrs.d.endsWith('100.0,3.0'), 'the last point is the last recorded value (2375, the maximum)');
  assert.equal(factsLine.attrs['stroke-dasharray'], undefined, 'a real line is solid, never dashed');
  assert.ok(sparkOf(tiles['in the inbox now']), 'inbox tile has its recorded metrics sparkline');
  assert.equal(isSeeded(sparkOf(tiles['in the inbox now'])), false, 'inbox with 3 recorded points is real');
});

test('kbSeededSeries: ends exactly at the live value, gentle growth, never above it', () => {
  const { seeded } = loadHeadlines();
  assert.equal(typeof seeded, 'function', 'the seeded series builder exists and is named as seeded');
  const s = seeded('merged_last', 11);
  assert.ok(s.length >= 8, 'the seed spans the visible range with a readable number of points');
  assert.equal(s[s.length - 1], 11, 'the seed ends EXACTLY at today\'s true value');
  for (let i = 0; i < s.length; i++) {
    assert.ok(s[i] <= 11, 'no seeded point ever rises above the live value');
    assert.ok(s[i] >= 0, 'no seeded point goes negative');
    if (i) assert.ok(s[i] >= s[i - 1], 'gentle growth: monotonic, no spikes, no dips');
  }
  assert.deepEqual(seeded('merged_last', 11), s, 'deterministic: re-renders never jitter');
  assert.deepEqual(seeded('open_questions', 0), seeded('open_questions', 0).map(() => 0),
    'a live value of zero seeds a flat zero line');
  assert.notDeepEqual(seeded('inbox', 122), seeded('merged_last', 122),
    'the shape is per-metric, not one canned line for every tile');
});

test('headlines: tiles without a real series get a marked seeded line ending at the live value', () => {
  const { headlines } = loadHeadlines();
  const tiles = tilesByLabel(headlines(headlinesModel(FULL_METRICS)));
  for (const label of ['merged at the last consolidation', 'asks answered today',
    'rows in the semantic index', 'open questions']) {
    const spark = sparkOf(tiles[label]);
    assert.ok(spark, label + ' renders a sparkline (seeded, per the owner amendment)');
    assert.equal(isSeeded(spark), true, label + ' is flagged seeded in the markup');
    const line = linePathOf(spark);
    assert.ok(line.attrs['stroke-dasharray'], label + ' renders dashed, distinguishable from recorded data');
    assert.ok(line.attrs.d.endsWith('100.0,3.0'),
      label + ' ends at its live value (the top of its own scale)');
  }
});

test('headlines: transition — one real point still seeds, two real points replace the seed', () => {
  const { headlines } = loadHeadlines();
  const onePoint = tilesByLabel(headlines(headlinesModel([
    { facts_total: 2375, facts_live: 1576, inbox: 122 },
  ])));
  assert.equal(isSeeded(sparkOf(onePoint['facts in total'])), true,
    'a single recorded point is not yet a series: the seed still shows');
  const twoPoints = tilesByLabel(headlines(headlinesModel([
    { facts_total: 2350, facts_live: 1550, inbox: 125 },
    { facts_total: 2375, facts_live: 1576, inbox: 122 },
  ])));
  const factsSpark = sparkOf(twoPoints['facts in total']);
  assert.equal(isSeeded(factsSpark), false, 'at 2 real points the seed is dropped');
  assert.equal(linePathOf(factsSpark).attrs.d.split(' L').length, 2,
    'exactly the 2 recorded points render, nothing else');
});

test('headlines: no metrics anywhere -> facts and inbox seed, things and relations stay real', () => {
  const { headlines } = loadHeadlines();
  const tiles = tilesByLabel(headlines(headlinesModel(null)));
  assert.equal(isSeeded(sparkOf(tiles['things on the graph'])), false, 'things stays real');
  assert.equal(isSeeded(sparkOf(tiles['relations'])), false, 'relations stays real');
  for (const label of ['facts in total', 'facts live on the face', 'in the inbox now']) {
    assert.equal(isSeeded(sparkOf(tiles[label])), true, label + ' seeds until its recording starts');
  }
});

test('headlines: the selected range drives every sparkline', () => {
  const api = loadHeadlines();
  api.setRange('3w');
  const tiles = tilesByLabel(api.headlines(headlinesModel(FULL_METRICS)));
  const thingsLine = linePathOf(sparkOf(tiles['things on the graph']));
  assert.equal(thingsLine.attrs.d.split(' L').length, 4,
    'the Oct 16 row falls outside 3 weeks from the Nov 16 anchor; 4 rows remain');
  const factsLine = linePathOf(sparkOf(tiles['facts in total']));
  assert.equal(factsLine.attrs.d.split(' L').length, 3,
    'all 3 recorded metric points sit inside the range and all are plotted');
  assert.equal(isSeeded(factsLine && sparkOf(tiles['facts in total'])), false,
    'range filtering never turns a real series into a seed');
});

// ---------- range control ----------

test('range control: three buttons, the active one is the state, a click re-renders', () => {
  const slice = kbSlice();
  let renders = 0;
  const bundle = elParts()
    + '\nlet kbRange = \'all\';\n'
    + fnBody(slice, 'kbRenderRangeControl')
    + '\n;({ control: kbRenderRangeControl, getRange: () => kbRange });';
  assert.match(bundle, /function kbRenderRangeControl/, 'the range control renderer exists');
  const api = vm.runInNewContext(bundle, {
    document: documentStub, nf: new Intl.NumberFormat('en-US'),
    kbRenderDashboard: () => { renders++; },
  });
  const ctl = api.control();
  const btns = findAll(ctl, (x) => x.tag === 'button');
  assert.deepEqual(btns.map((b) => textOf(b)), ['3 weeks', '3 months', 'All']);
  assert.ok(String(btns[2].className).includes('active'), 'All starts active');
  btns[0].listeners.click();
  assert.equal(api.getRange(), '3w', 'clicking 3 weeks sets the range state');
  assert.equal(renders, 1, 'the dashboard re-renders once');
  const ctl2 = api.control();
  const btns2 = findAll(ctl2, (x) => x.tag === 'button');
  assert.ok(String(btns2[0].className).includes('active'), '3 weeks is active after the click');
});

// ---------- chart: the range drives the Growth chart too ----------

test('chart: the selected range filters the Growth chart series and its caption', () => {
  const slice = kbSlice();
  const bundle = elParts()
    + '\nlet kbHistoryState = \'ready\';\nlet kbRange = \'all\';\n'
    + declOf(slice, 'KB_RANGE_DAYS') + '\n'
    + fnBody(slice, 'kbHistoryInRange') + '\n'
    // kbRenderChart renders from kbChartModel since the 2026-11-18
    // growth-panel fix; the bundle must carry the model or the chart
    // throws. Assertions below are unchanged (caption snapshot counts).
    + fnBody(slice, 'kbChartModel') + '\n'
    + fnBody(slice, 'kbRenderChart')
    + '\n;({ chart: kbRenderChart, setRange: (v) => { kbRange = v; } });';
  const api = vm.runInNewContext(bundle, { document: documentStub, nf: new Intl.NumberFormat('en-US') });
  const history = [
    { at: '2026-09-01T00:00:00.000Z', nodes: 200, edges: 300 },
    { at: '2026-10-01T00:00:00.000Z', nodes: 600, edges: 1000 },
    { at: '2026-11-10T00:00:00.000Z', nodes: 1093, edges: 1916 },
    { at: '2026-11-15T00:00:00.000Z', nodes: 1093, edges: 1916 },
    { at: '2026-11-16T00:00:00.000Z', nodes: 121, edges: 255 },
  ];
  assert.match(textOf(api.chart({ history })), /5 snapshots/, 'All shows every snapshot');
  api.setRange('3w');
  assert.match(textOf(api.chart({ history })), /3 snapshots/,
    '3 weeks from the Nov 16 anchor keeps Nov 10, Nov 15 and Nov 16 only');
});

// ---------- wiring guards (increment 1) ----------

test('wiring: range state and control are hooked into the dashboard render; the loader carries metrics', () => {
  const slice = kbSlice();
  assert.match(slice, /let kbRange = 'all';/, 'the range state lives with the other KB state');
  const dash = fnBody(slice, 'kbRenderDashboard');
  assert.match(dash, /kbRenderRangeControl/, 'the dashboard renders the range control');
  const loader = fnBody(slice, 'kbLoadHistory');
  assert.match(loader, /metrics/, 'the history loader carries the metrics block through to the model');
});
