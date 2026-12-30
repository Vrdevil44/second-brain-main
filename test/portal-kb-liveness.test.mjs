// portal-kb-liveness.test.mjs — KB liveness increment (2026-11-16, owner directive
// 10:52 PT): the redesigned KB is live but shows no visible activity. Written
// BEFORE the build (fail-first). Three defects pinned here:
//
// 1. SVG namespace: every KB SVG is built through el() -> document.createElement,
//    which makes HTML-namespace nodes. Shapes never render; <text> children flow
//    as inline sentences. That is the text strip in kb-circuitry.png and the
//    blank donut / growth chart from UI check run #12.
// 2. Beat blindness: SSE 'beat' events (~96 s awake-loop heartbeat) never reach
//    the KB, so in a quiet window nothing moves. A beat must pulse once on the
//    circuit's loop trace and once across the Data Flow strip.
// 3. Frozen ages and first-paint shift: freshness labels are computed once at
//    render and never tick; the Growth chart pops in only after its async load.
//
// Laws: one pulse per real beat, none under reduced motion, no timers in the
// renderers themselves, all numbers from the same model fields, no em-dash.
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
  // Skip the parameter list first: a default like `attrs = {}` holds a
  // brace that is not the body opener.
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

// ---- stub DOM -------------------------------------------------------------
const elStub = (tag, attrs, ...kids) => ({
  tag, attrs: attrs || {}, kids: kids.filter((k) => k !== null && k !== undefined),
});
const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const k of node.kids || []) walk(k, fn);
};
const countTag = (root, tag) => { let n = 0; walk(root, (x) => { if (x.tag === tag) n++; }); return n; };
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
    for (const k of x.kids || []) rec(k);
  };
  rec(node);
  return s;
};

const graphFx = {
  nodes: [
    { id: 'thing-a', facts: ['f1', 'f2'] },
    { id: 'dict-x', facts: ['f3'] },
    { id: 'skill-y', facts: [] },
  ],
  edges: [{ type: 'DOMAIN' }, { type: 'CONTEXT' }, { type: 'CONTEXT' }],
};
const censusFx = {
  facts: { total: 100, live: 80, superseded: 12, dormant: 8, contested: 0 },
  graph: { things: 3, factsInThings: 3, coreFacts: 1 },
};
const stFx = {
  beat: 2310, ts: '2026-11-16T17:05:00.000Z',
  throughput_1h: 42, queue_depth: 3, inbox: 5,
  demands_open: 1, demands_top: ['Which fact is stale?'],
  core: { open_questions: 7 },
  health: {
    merge: { at: '2026-11-16T17:00:00.000Z', merged: 11, rejected: 0, duplicates: 0, facts: 27 },
    gate: { rejected_last_run: 0, pile: 130 },
    semantic: { rows: 2380, facts: 1376, stamp: 'idx', at: '2026-11-16T01:00:00.000Z' },
    ask: { last_at: '2026-11-16T17:04:00.000Z', last_total_ms: 300, last_retrieval_ms: 70, today: 8 },
    processes: { total: 12, by_kind: { merge: 4, ask: 8 }, last_at: '2026-11-16T17:04:00.000Z', last_kind: 'ask' },
  },
  activity: [
    { t: '2026-11-16T17:01:00.000Z', kind: 'council', label: 'Council: 3 verdicts recorded' },
    { t: '2026-11-16T17:04:00.000Z', kind: 'ask', label: 'Ask answered, 2 citations' },
  ],
};

// ---- 1. SVG namespace ------------------------------------------------------
test('el() builds SVG tags in the SVG namespace, HTML tags in the HTML namespace', () => {
  const app = srcOf(APP);
  const body = fnBody(app, 'el');
  assert.ok(body, 'el() must exist in app.js');
  const calls = [];
  const makeNode = (ns, tag) => {
    const node = {
      _ns: ns, tag, attrs: {}, children: [],
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener() {},
      append(...cs) { this.children.push(...cs); },
      set textContent(v) { this._text = String(v); },
      get textContent() {
        // Real DOM textContent includes appended string children.
        return (this._text || '') + this.children.filter((c) => typeof c === 'string').join('');
      },
    };
    // A real SVG element's className is a read-only SVGAnimatedString:
    // assigning to it throws in strict mode. Model that exactly.
    if (ns === 'http://www.w3.org/2000/svg') {
      Object.defineProperty(node, 'className', { get() { return this.attrs.class || ''; } });
    } else {
      node.className = '';
    }
    return node;
  };
  const documentStub = {
    createElement: (tag) => { calls.push(['html', tag]); return makeNode(null, tag); },
    createElementNS: (ns, tag) => { calls.push(['svg', tag]); return makeNode(ns, tag); },
  };
  const api = vm.runInNewContext(
    '"use strict";\n' + app.slice(app.indexOf('const SVG_NS'), app.indexOf('function el')) + body + '\n({ el });',
    { document: documentStub });
  const svg = api.el('svg', { class: 'kb-circuit-svg', viewBox: '0 0 980 330' });
  assert.equal(calls[0][0], 'svg', 'svg is created in the SVG namespace');
  assert.equal(svg.attrs.class, 'kb-circuit-svg', 'class lands on the SVG element without throwing');
  const circle = api.el('circle', { cx: '1', cy: '2', r: '3', class: 'kb-flow-ring' });
  assert.equal(calls[1][0], 'svg', 'circle is created in the SVG namespace');
  const text = api.el('text', { x: '1', y: '2', class: 'kb-flow-name' }, 'Capture');
  assert.equal(calls[2][0], 'svg', 'text is created in the SVG namespace');
  assert.equal(text.textContent, 'Capture', 'text content lands on the SVG text element');
  const motion = api.el('animateMotion', { dur: '1.2s' });
  assert.equal(calls[3][0], 'svg', 'animateMotion is created in the SVG namespace');
  const mpath = api.el('mpath', { href: '#kb-flow-hop' });
  assert.equal(calls[4][0], 'svg', 'mpath is created in the SVG namespace');
  assert.equal(mpath.attrs.href, '#kb-flow-hop', 'mpath href is set');
  const title = api.el('title', {}, 'tip');
  assert.equal(calls[5][0], 'svg', 'title is created in the SVG namespace');
  const div = api.el('div', { class: 'kb-circuit' });
  assert.equal(calls[6][0], 'html', 'div stays an HTML element');
  assert.equal(div.className, 'kb-circuit', 'HTML className still assigned directly');
});

// ---- 2. Circuit beat pulse ---------------------------------------------------
function loadCircuit(reduced) {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  const model = fnBody(slice, 'kbDashboardModel');
  const circuit = fnBody(slice, 'kbRenderCircuit');
  assert.ok(counter && model && circuit, 'model and circuit must exist in the slice');
  const prelude = 'let kbCircuitSig = \'\'; let kbBeatPulse = 0; let kbBeatCircuit = 0; let kbBeatFlow = 0;\n'
    + 'const reducedMotion = ' + (reduced ? 'true' : 'false') + ';\n'
    + 'function kbOpenStage() {} function kbCircuitHover() {}\n'
    + 'function __setBeat(b) { kbBeatPulse = b; }\n';
  const api = vm.runInNewContext(
    prelude + counter + '\n' + model + '\n' + circuit
    + '\n({ model: kbDashboardModel, circuit: kbRenderCircuit, setBeat: __setBeat });',
    { el: elStub, nf: new Intl.NumberFormat('en-CA') });
  return {
    model: (...args) => JSON.parse(JSON.stringify(api.model(...args))),
    circuit: (m) => api.circuit(m),
    setBeat: (b) => api.setBeat(b),
  };
}

test('circuit: one pulse per real beat on the loop trace, then quiet', () => {
  const { model, circuit, setBeat } = loadCircuit(false);
  const first = circuit(model(graphFx, censusFx, stFx, null, null));
  assert.ok(first, 'the circuit renders');
  assert.equal(countTag(first, 'animateMotion'), 0,
    'first render primes signatures: no pulse without a new beat or event');
  assert.equal(countTag(first, 'svg'), 1, 'the board is one real SVG element');
  assert.ok(countTag(first, 'rect') >= 1 && countTag(first, 'path') >= 1,
    'shapes exist in the tree, not just text');

  setBeat(2311);
  const second = circuit(model(graphFx, censusFx, { ...stFx, beat: 2311 }, null, null));
  assert.equal(countTag(second, 'animateMotion'), 1, 'a new beat sends exactly one pulse');
  const dots = findAll(second, (x) => x.tag === 'circle' && String(x.attrs.class || '').includes('kb-circuit-pulse'));
  assert.equal(dots.length, 1, 'one pulse dot');
  const mpaths = findAll(second, (x) => x.tag === 'mpath');
  assert.equal(mpaths.length, 1, 'one motion path');
  assert.equal(mpaths[0].attrs.href, '#kb-tr-loop', 'the beat travels the loop trace');
  const flashed = findAll(second, (x) => String(x.attrs.class || '').includes('kb-circuit-flash'));
  assert.ok(flashed.length >= 1, 'the beat flashes its node');
  const think = findAll(second, (x) => x.attrs && x.attrs['data-id'] === 'think');
  assert.ok(think.some((x) => String(x.attrs.class || '').includes('kb-circuit-flash')),
    'the flashed node is the Think Loop');

  const third = circuit(model(graphFx, censusFx, { ...stFx, beat: 2311 }, null, null));
  assert.equal(countTag(third, 'animateMotion'), 0,
    'the same beat again sends nothing: the beat signature is consumed');
});

test('circuit: a new beat does not steal a feed event pulse, reduced motion stays quiet', () => {
  const { model, circuit, setBeat } = loadCircuit(false);
  circuit(model(graphFx, censusFx, stFx, null, null));
  const st2 = {
    ...stFx,
    activity: [...stFx.activity,
      { t: '2026-11-16T17:06:00.000Z', kind: 'ask', label: 'Ask answered, 1 citation' }],
  };
  const fed = circuit(model(graphFx, censusFx, st2, null, null));
  const mpaths = findAll(fed, (x) => x.tag === 'mpath');
  assert.equal(mpaths.length, 1, 'a feed event still pulses');
  assert.equal(mpaths[0].attrs.href, '#kb-tr-retrieve', 'an ask event travels the retrieve trace');

  const { model: m2, circuit: c2, setBeat: s2 } = loadCircuit(true);
  c2(m2(graphFx, censusFx, stFx, null, null));
  s2(2311);
  const quiet = c2(m2(graphFx, censusFx, { ...stFx, beat: 2311 }, null, null));
  assert.equal(countTag(quiet, 'animateMotion'), 0, 'no travel under reduced motion');
});

// ---- 3. Flow view beat dot -----------------------------------------------------
function loadFlowBeat(reduced) {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  const model = fnBody(slice, 'kbDashboardModel');
  const flow = fnBody(slice, 'kbRenderFlowView');
  assert.ok(counter && model && flow, 'model and flow view must exist in the slice');
  const prelude = 'let kbFlowSig = \'\'; let kbFlowPrev = {}; let kbBeatPulse = 0; let kbBeatCircuit = 0; let kbBeatFlow = 0;\n'
    + 'const reducedMotion = ' + (reduced ? 'true' : 'false') + ';\n'
    + 'function kbOpenStage() {}\n'
    + 'function __setBeat(b) { kbBeatPulse = b; }\n';
  const api = vm.runInNewContext(
    prelude + counter + '\n' + model + '\n' + flow
    + '\n({ model: kbDashboardModel, flow: kbRenderFlowView, setBeat: __setBeat });',
    { el: elStub, nf: new Intl.NumberFormat('en-CA') });
  return {
    model: (...args) => JSON.parse(JSON.stringify(api.model(...args))),
    flow: (m) => api.flow(m),
    setBeat: (b) => api.setBeat(b),
  };
}

test('data flow view: one dot per real beat across the whole track, then quiet', () => {
  const { model, flow, setBeat } = loadFlowBeat(false);
  const first = flow(model(graphFx, censusFx, stFx, null, null));
  assert.ok(first, 'the flow view renders');
  assert.equal(countTag(first, 'animateMotion'), 0, 'first render primes: no dot without a new beat');
  assert.equal(countTag(first, 'svg'), 1, 'the strip is one real SVG element');
  assert.ok(countTag(first, 'path') >= 1 && countTag(first, 'circle') >= 5,
    'track, chevrons and stage rings exist in the tree');

  setBeat(2311);
  const second = flow(model(graphFx, censusFx, { ...stFx, beat: 2311 }, null, null));
  assert.equal(countTag(second, 'animateMotion'), 1, 'a new beat sends exactly one dot');
  const hops = findAll(second, (x) => x.tag === 'path' && x.attrs.id === 'kb-flow-hop');
  assert.equal(hops.length, 1, 'one hop path for the beat');
  assert.ok(hops[0].attrs.d.startsWith('M90 34 H890'), 'the beat dot travels the whole track');

  const third = flow(model(graphFx, censusFx, { ...stFx, beat: 2311 }, null, null));
  assert.equal(countTag(third, 'animateMotion'), 0, 'the same beat again sends nothing');

  const { model: m2, flow: f2, setBeat: s2 } = loadFlowBeat(true);
  f2(m2(graphFx, censusFx, stFx, null, null));
  s2(2311);
  const quiet = f2(m2(graphFx, censusFx, { ...stFx, beat: 2311 }, null, null));
  assert.equal(countTag(quiet, 'animateMotion'), 0, 'no travel under reduced motion');
});

// ---- 4. kbOnBeat: merge, dedupe, re-render --------------------------------------
test('kbOnBeat: merges the beat into live state, pulses once, skips a hidden panel', () => {
  const slice = kbSlice();
  const onBeat = fnBody(slice, 'kbOnBeat');
  assert.ok(onBeat, 'kbOnBeat must exist in the KB slice');
  assert.ok(slice.includes('kbBeatPulse'), 'the beat pulse state exists');
  const panel = { hidden: false };
  const counter = { renders: 0 };
  const liveEl = { textContent: '' };
  const ctx = {
    $: (sel) => (sel === '#kb-panel' ? panel : sel === '#kb-live' ? liveEl : null),
    kbRenderDashboard: () => { counter.renders++; },
    kbLiveState: null,
    kbBeatPulse: 0,
  };
  const api = vm.runInNewContext(
    'let kbLiveState = null; let kbBeatPulse = 0;\n' + onBeat
    + '\n({ onBeat: kbOnBeat, getState: () => ({ kbLiveState, kbBeatPulse }) });',
    ctx);
  const beat = { beat: 2311, ts: '2026-11-16T17:06:36.000Z', inbox: 5,
    health: { merge: { at: '2026-11-16T17:00:00.000Z', merged: 11 } } };
  api.onBeat(beat);
  let s = api.getState();
  assert.equal(s.kbBeatPulse, 2311, 'the beat is recorded for the renderers');
  assert.equal(counter.renders, 1, 'the panel re-renders once for the beat');
  assert.equal(s.kbLiveState.beat, 2311, 'live state carries the new beat');
  assert.equal(s.kbLiveState.health.merge.merged, 11, 'the beat merges, it does not wipe the feed');
  api.onBeat(beat);
  assert.equal(counter.renders, 1, 'the same beat again does not re-render');
  panel.hidden = true;
  api.onBeat({ beat: 2312, ts: '2026-11-16T17:08:12.000Z' });
  assert.equal(counter.renders, 1, 'a hidden panel costs nothing');
  assert.equal(api.getState().kbBeatPulse, 2311, 'a hidden panel records no beat');
});

// ---- 8. kbOnBeat: awake-cycle pulse clock -----------------------------------
test('kbOnBeat: an advanced awake_cycle pulses once while beat is unchanged', () => {
  const slice = kbSlice();
  const onBeat = fnBody(slice, 'kbOnBeat');
  assert.ok(onBeat, 'kbOnBeat must exist in the KB slice');
  const panel = { hidden: false };
  const counter = { renders: 0 };
  const ctx = {
    $: (sel) => (sel === '#kb-panel' ? panel : null),
    kbRenderDashboard: () => { counter.renders++; },
    kbLiveState: null,
    kbBeatPulse: 0,
  };
  const api = vm.runInNewContext(
    'let kbLiveState = null; let kbBeatPulse = 0;\n' + onBeat
    + '\n({ onBeat: kbOnBeat, getState: () => ({ kbLiveState, kbBeatPulse }) });',
    ctx);
  const state1 = { beat: 2311, awake_cycle: 26411, ts: '2026-11-16T17:06:36.000Z', inbox: 5 };
  api.onBeat(state1);
  let s = api.getState();
  assert.equal(s.kbBeatPulse, 26411, 'awake_cycle becomes the pulse key');
  assert.equal(counter.renders, 1, 'the panel re-renders once for the awake_cycle advance');
  assert.equal(s.kbLiveState.awake_cycle, 26411, 'live state carries the new awake_cycle');
  api.onBeat(state1);
  assert.equal(counter.renders, 1, 'the same state again does not re-render');
});

test('kbOnBeat: a repeat of the same awake_cycle spends nothing', () => {
  const slice = kbSlice();
  const onBeat = fnBody(slice, 'kbOnBeat');
  const panel = { hidden: false };
  const counter = { renders: 0 };
  const ctx = {
    $: (sel) => (sel === '#kb-panel' ? panel : null),
    kbRenderDashboard: () => { counter.renders++; },
    kbLiveState: null,
    kbBeatPulse: 0,
  };
  const api = vm.runInNewContext(
    'let kbLiveState = null; let kbBeatPulse = 0;\n' + onBeat
    + '\n({ onBeat: kbOnBeat, getState: () => ({ kbLiveState, kbBeatPulse }) });',
    ctx);
  const state1 = { beat: 2311, awake_cycle: 26411, ts: '2026-11-16T17:06:36.000Z' };
  api.onBeat(state1);
  assert.equal(counter.renders, 1, 'first delivery renders');
  api.onBeat(state1);
  assert.equal(counter.renders, 1, 'repeat of same awake_cycle renders nothing');
  api.onBeat({ beat: 2311, awake_cycle: 26412, ts: '2026-11-16T17:08:12.000Z' });
  assert.equal(counter.renders, 2, 'next awake_cycle renders once more');
});

test('kbOnBeat: no awake_cycle falls back to the beat', () => {
  const slice = kbSlice();
  const onBeat = fnBody(slice, 'kbOnBeat');
  const panel = { hidden: false };
  const counter = { renders: 0 };
  const ctx = {
    $: (sel) => (sel === '#kb-panel' ? panel : null),
    kbRenderDashboard: () => { counter.renders++; },
    kbLiveState: null,
    kbBeatPulse: 0,
  };
  const api = vm.runInNewContext(
    'let kbLiveState = null; let kbBeatPulse = 0;\n' + onBeat
    + '\n({ onBeat: kbOnBeat, getState: () => ({ kbLiveState, kbBeatPulse }) });',
    ctx);
  const state1 = { beat: 2312, ts: '2026-11-16T17:06:36.000Z' };
  api.onBeat(state1);
  let s = api.getState();
  assert.equal(s.kbBeatPulse, 2312, 'beat is recorded as pulse key when no awake_cycle');
  assert.equal(counter.renders, 1, 'the panel re-renders once');
  api.onBeat(state1);
  assert.equal(counter.renders, 1, 'repeat of same beat renders nothing, today behaviour preserved');
});

test('kbOnBeat: a hidden panel records no awake_cycle', () => {
  const slice = kbSlice();
  const onBeat = fnBody(slice, 'kbOnBeat');
  const panel = { hidden: true };
  const counter = { renders: 0 };
  const ctx = {
    $: (sel) => (sel === '#kb-panel' ? panel : null),
    kbRenderDashboard: () => { counter.renders++; },
    kbLiveState: null,
    kbBeatPulse: 0,
  };
  const api = vm.runInNewContext(
    'let kbLiveState = null; let kbBeatPulse = 0;\n' + onBeat
    + '\n({ onBeat: kbOnBeat, getState: () => ({ kbLiveState, kbBeatPulse }) });',
    ctx);
  const state1 = { beat: 2311, awake_cycle: 26411, ts: '2026-11-16T17:06:36.000Z' };
  api.onBeat(state1);
  let s = api.getState();
  assert.equal(counter.renders, 0, 'hidden panel renders nothing');
  assert.equal(s.kbBeatPulse, 0, 'hidden panel records no pulse');
});

// ---- 5. Live ageing ---------------------------------------------------------------
test('kbTickAges: freshness labels tick from their stored timestamps, never from a timer in the renderer', () => {
  const slice = kbSlice();
  const tick = fnBody(slice, 'kbTickAges');
  const liveLineFn = fnBody(slice, 'kbLiveLine');
  assert.ok(tick, 'kbTickAges must exist in the KB slice');
  assert.ok(liveLineFn, 'kbLiveLine must exist in the KB slice');
  const panel = { hidden: false };
  const liveLine = { textContent: '' };
  const ageSpans = [
    { dataset: { ts: '2026-11-16T17:00:00.000Z' }, textContent: 'old' },
    { dataset: { ts: '2026-11-16T17:05:00.000Z' }, textContent: 'old' },
  ];
  const ctx = {
    $: (sel) => (sel === '#kb-panel' ? panel : sel === '#kb-live' ? liveLine : null),
    document: { querySelectorAll: (sel) => (sel === '#kb-panel .kb-age' ? ageSpans : []) },
    kbLiveState: { beat: 2311, ts: '2026-11-16T17:05:00.000Z' },
    liveModeWord: () => 'LIVE',
    fmtFreshAge: (ms) => (ms < 60000 ? 'just now' : Math.round(ms / 60000) + ' min old'),
    Date,
  };
  const realNow = Date.now;
  Date.now = () => Date.parse('2026-11-16T17:06:00.000Z');
  try {
    const api = vm.runInNewContext(
      'let kbLiveState = { beat: 2311, ts: "2026-11-16T17:05:00.000Z" };\n' + liveLineFn + '\n' + tick
      + '\n({ tick: kbTickAges });', ctx);
    api.tick();
    assert.match(liveLine.textContent, /LIVE/, 'the header line names the connection state');
    assert.match(liveLine.textContent, /2311/, 'the header line names the current beat');
    assert.match(liveLine.textContent, /1 min old/, 'the header age counts up live');
    assert.equal(ageSpans[0].textContent, '6 min old', 'older span ticks from its own timestamp');
    assert.equal(ageSpans[1].textContent, '1 min old', 'newer span ticks from its own timestamp');
  } finally {
    Date.now = realNow;
  }
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(!/setInterval|requestAnimationFrame/.test(renderBody),
    'the dashboard itself never ticks on its own');
});

// ---- 7. Responsive scaling: no scroll well at laptop width -------------------
test('circuit and flow SVGs scale to the panel width; the scroll well only returns on phones', () => {
  const css = srcOf(path.join(ROOT, 'portal', 'styles.css'));
  const circuitRule = /\.kb-circuit-svg \{[^}]*\}/.exec(css);
  const flowRule = /\.kb-flowview-svg \{[^}]*\}/.exec(css);
  assert.ok(circuitRule && flowRule, 'both SVG rules exist');
  assert.ok(!/min-width/.test(circuitRule[0]), 'the circuit SVG has no min-width floor');
  assert.ok(!/min-width/.test(flowRule[0]), 'the flow SVG has no min-width floor');
  assert.ok(/width: 100%/.test(circuitRule[0]) && /width: 100%/.test(flowRule[0]),
    'both SVGs scale to their container');
  const mq = /@media \(max-width: 700px\) \{[\s\S]*?\.kb-circuit-svg \{ min-width: 640px; \}[\s\S]*?\.kb-flowview-svg \{ min-width: 600px; \}/.exec(css);
  assert.ok(mq, 'below 700px the scroll well returns so phone labels stay legible');
});

// ---- 6. Growth chart placeholder ---------------------------------------------------
test('growth chart: a loading slot while history loads, an honest absence when it fails', () => {
  const slice = kbSlice();
  const chart = fnBody(slice, 'kbRenderChart');
  assert.ok(chart, 'kbRenderChart must exist in the slice');
  const prelude = 'let kbHistoryState = \'loading\';\n';
  const api = vm.runInNewContext(
    prelude + chart + '\n({ chart: kbRenderChart });',
    { el: elStub, nf: new Intl.NumberFormat('en-CA') });
  const loading = api.chart({ history: null });
  assert.ok(loading, 'the chart slot renders while history loads');
  assert.match(textOf(loading), /loading/i, 'the slot says it is loading');
  const api2 = vm.runInNewContext(
    'let kbHistoryState = \'failed\';\n' + chart + '\n({ chart: kbRenderChart });',
    { el: elStub, nf: new Intl.NumberFormat('en-CA') });
  const failed = api2.chart({ history: null });
  assert.ok(failed, 'the chart slot renders when history fails');
  assert.match(textOf(failed), /not|unavailable|failed/i, 'the slot says the history is absent');
});
