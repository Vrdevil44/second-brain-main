// portal-kb-redesign.test.mjs — KB visual redesign (2026-11-16): the
// presentation layer added over the shipped KB console. Governing rule
// from the owner: additive, not replacement. Every board text stays;
// these tests pin the added layer: layout room and the docs collapse,
// the anchor rail, the circuit legibility repair, the live Data Flow
// view (motion only on real events), the additive charts and meters,
// the Global Standing research panel, and the feed stream panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const CSS = path.join(ROOT, 'portal', 'styles.css');
const HTML = path.join(ROOT, 'portal', 'index.html');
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
  const open = src.indexOf('{', i);
  let d = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}') { d--; if (!d) return src.slice(i, j + 1); }
  }
  return '';
}

test('layout room: the dash is no longer capped at 40vh and the docs collapse exists', () => {
  const css = srcOf(CSS);
  const dashRule = css.slice(css.indexOf('.kb-dash {'), css.indexOf('}', css.indexOf('.kb-dash {')));
  assert.ok(!dashRule.includes('40vh'), 'the 40vh squeeze cap is gone');
  assert.ok(/flex:\s*1\.6/.test(dashRule), 'the dash flexes to the larger share of the panel');
  assert.ok(/max-height/.test(dashRule) && /overflow-y:\s*auto/.test(dashRule),
    'the dash still caps and scrolls (portal law)');
  assert.ok(css.includes('.kb-panel.kb-docs-hidden .kb-layout'), 'docs hidden state styles exist');
  assert.ok(/\.kb-panel\.kb-docs-hidden \.kb-layout\s*\{\s*display:\s*none/.test(css),
    'the hidden state removes the docs panel from layout');
  const html = srcOf(HTML);
  assert.ok(html.includes('id="kb-docs-toggle"'), 'the toggle button lives in the panel head');
  const slice = kbSlice();
  assert.ok(slice.includes('kbWireDocsToggle'), 'the toggle wiring exists in the KB slice');
  assert.ok(slice.includes('kb-docs-hidden'), 'the toggle drives the panel class');
});

test('anchor rail: chips are links, boards carry anchor ids', () => {
  const slice = kbSlice();
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(renderBody.includes('kb-rail'), 'the rail renders');
  assert.ok(renderBody.includes("el('a'"), 'rail chips are anchor elements, never buttons');
  assert.ok(renderBody.includes("'kb-sec-' + rid"), 'chips target board anchor ids');
  assert.ok(renderBody.includes("['flowview', 'Data Flow'"), 'the rail carries the Data Flow board');
  assert.ok(renderBody.includes("['standing', 'Global Standing'"), 'the rail carries Global Standing');
  assert.ok(slice.split("id: 'kb-sec-' + id").length - 1 >= 2,
    'both section builders stamp anchor ids');
  assert.ok(slice.includes("id: 'kb-sec-circuit'"), 'the circuit board carries its anchor id');
  assert.ok(slice.includes("id: 'kb-sec-growth'"), 'the growth chart carries its anchor id');
  assert.ok(slice.includes("id: 'kb-sec-flowview'"), 'the flow view carries its anchor id');
  assert.ok(slice.includes("id: 'kb-sec-' + id") && fnBody(slice, 'kbBlock').includes('kb-sec-'),
    'kbBlock boards carry anchor ids');
});

test('circuit legibility repair: zone bands, responsive scaling, moved questions label', () => {
  const slice = kbSlice();
  const circuit = fnBody(slice, 'kbRenderCircuit');
  assert.ok(circuit.includes('kb-circuit-zoneband'), 'zone header bands are drawn');
  assert.ok(circuit.includes('kb-circuit-scroll'), 'the board sits in its wrapper');
  assert.ok(!circuit.includes("tlabel(180, 236, 'questions')"),
    'the questions label no longer overlaps the Rejected Pile');
  assert.ok(circuit.includes("'questions'"), 'the questions label still exists, moved');
  const css = srcOf(CSS);
  const svgRule = css.slice(css.indexOf('.kb-circuit-svg {'), css.indexOf('}', css.indexOf('.kb-circuit-svg {')));
  assert.ok(!/min-width/.test(svgRule), 'the board scales to the panel width, no scroll well at laptop width');
  assert.ok(/width: 100%/.test(svgRule), 'the board fills its container');
  assert.ok(/@media \(max-width: 700px\)[\s\S]*?\.kb-circuit-svg \{ min-width: 640px; \}/.test(css),
    'below 700px the scroll well returns so phone labels stay legible');
  const zoneRule = css.slice(css.indexOf('.kb-circuit-zone {'), css.indexOf('}', css.indexOf('.kb-circuit-zone {')));
  assert.ok(zoneRule.includes('letter-spacing'), 'zone labels are quieter, spaced headers');
});

// ---- Data Flow view: behavioural, in a stub DOM ----
const elStub = (tag, attrs, ...kids) => ({
  tag, attrs: attrs || {}, kids: kids.filter((k) => k !== null && k !== undefined),
});
const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const k of node.kids || []) walk(k, fn);
};
const countTag = (root, tag) => { let n = 0; walk(root, (x) => { if (x.tag === tag) n++; }); return n; };
const hitCount = (root) => {
  let n = 0;
  walk(root, (x) => { if (String(x.attrs.class || '').includes('kb-flow-hit')) n++; });
  return n;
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

function loadFlow(reduced) {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  const model = fnBody(slice, 'kbDashboardModel');
  const flow = fnBody(slice, 'kbRenderFlowView');
  assert.ok(counter && model && flow, 'model and flow view must exist in the slice');
  const prelude = 'let kbFlowSig = \'\'; let kbFlowPrev = {}; let kbBeatPulse = 0; let kbBeatCircuit = 0; let kbBeatFlow = 0; const reducedMotion = '
    + (reduced ? 'true' : 'false') + '; function kbOpenStage() {}\n';
  const api = vm.runInNewContext(
    prelude + counter + '\n' + model + '\n' + flow
    + '\n({ model: kbDashboardModel, flow: kbRenderFlowView });',
    { el: elStub, nf: new Intl.NumberFormat('en-CA') });
  return {
    model: (...args) => JSON.parse(JSON.stringify(api.model(...args))),
    flow: (m) => api.flow(m),
  };
}

test('data flow view: quiet when idle, one journey per real new event', () => {
  const { model, flow } = loadFlow(false);
  const m1 = model(graphFx, censusFx, stFx, null, null);
  const first = flow(m1);
  assert.ok(first, 'the flow view renders');
  assert.equal(countTag(first, 'animateMotion'), 0,
    'first render primes the signature: no travel without a new event');
  let rings = 0;
  walk(first, (x) => { if (String(x.attrs.class || '').includes('kb-flow-ring')) rings++; });
  assert.equal(rings, 5, 'all five stages render');

  const st2 = {
    ...stFx,
    activity: [...stFx.activity,
      { t: '2026-11-16T17:06:00.000Z', kind: 'ask', label: 'Ask answered, 1 citation' }],
  };
  const second = flow(model(graphFx, censusFx, st2, null, null));
  assert.equal(countTag(second, 'animateMotion'), 1,
    'a new ask event sends exactly one dot on the graph to ask hop');

  const third = flow(model(graphFx, censusFx, st2, null, null));
  assert.equal(countTag(third, 'animateMotion'), 0,
    'the same state again sends nothing: the signature is consumed');

  const st3 = { ...st2, inbox: 9 };
  const fourth = flow(model(graphFx, censusFx, st3, null, null));
  assert.equal(countTag(fourth, 'animateMotion'), 0, 'a count change alone sends no dot');
  assert.ok(hitCount(fourth) >= 1, 'a real count change lights the stage it belongs to');
});

test('data flow view: reduced motion suppresses travel', () => {
  const { model, flow } = loadFlow(true);
  flow(model(graphFx, censusFx, stFx, null, null));
  const st2 = {
    ...stFx,
    activity: [...stFx.activity,
      { t: '2026-11-16T17:06:00.000Z', kind: 'arrival', label: 'Capture landed' }],
  };
  const out = flow(model(graphFx, censusFx, st2, null, null));
  assert.equal(countTag(out, 'animateMotion'), 0, 'no travel under reduced motion');
});

test('data flow view: no timers, no em-dash, guarded from the dashboard', () => {
  const slice = kbSlice();
  const flow = fnBody(slice, 'kbRenderFlowView');
  assert.ok(!/setInterval|requestAnimationFrame/.test(flow), 'the flow view never ticks on its own');
  assert.ok(!flow.includes('—'), 'no em-dash in the flow view');
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(renderBody.includes("typeof kbRenderFlowView === 'function'"),
    'the dashboard guards the flow view like the other console boards');
});

test('additive visuals: donut, mix bars, meters and chart dots draw real fields only', () => {
  const slice = kbSlice();
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(renderBody.includes('kb-donut-seg'), 'facts donut segments render');
  assert.ok(renderBody.includes('Facts by state'), 'the donut names what it draws');
  assert.ok(renderBody.includes('Relations by origin'), 'the relations mix names what it draws');
  assert.ok(renderBody.includes('kb-mix-seg'), 'stacked mix segments render');
  assert.ok(renderBody.includes('retrieval share of the last answer'),
    'the ask meter captions the ratio it draws');
  assert.ok(renderBody.includes('new facts toward the next refresh'),
    'the refresh meter captions the ratio it draws');
  assert.ok(fnBody(slice, 'kbRenderHeadlines').includes('kbTilePrev'),
    'headline tiles tick only on real change');
  const chart = fnBody(slice, 'kbRenderChart');
  assert.ok(chart.includes("el('title'"), 'growth chart snapshots carry their values as tooltips');
  const activity = fnBody(slice, 'kbRenderActivity');
  assert.ok(activity.includes('kb-bar-fill'), 'activity per kind bars render');
  const css = srcOf(CSS);
  for (const cls of ['.kb-viz-row', '.kb-donut', '.kb-mix', '.kb-meter', '.kb-bars', '.kb-tile-spark']) {
    assert.ok(css.includes(cls), 'styles exist for ' + cls);
  }
});

test('global standing: sourced research panel, honest about comparability', () => {
  const slice = kbSlice();
  const body = fnBody(slice, 'kbRenderGlobalStanding');
  assert.ok(body.length > 0, 'the Global Standing renderer exists');
  for (const want of ['McKinsey', 'Brynjolfsson', 'METR', 'IT Glue', 'Data Bridge',
    'Not yet comparable', 'no global ranking is claimed', '23 of 24', '70 ms']) {
    assert.ok(body.includes(want), 'the panel carries: ' + want);
  }
  assert.ok(!body.includes('—'), 'no em-dash in the standing panel');
  assert.ok(!/world.s best|number one|#1/i.test(body), 'no invented supremacy claims');
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(renderBody.includes("typeof kbRenderGlobalStanding === 'function'"),
    'the dashboard guards the standing panel');
});

test('feed stream panel: kind dots, seconds, caption, mono styling', () => {
  const slice = kbSlice();
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(renderBody.includes('kb-dash-feed-dot'), 'feed rows carry a kind dot');
  assert.ok(renderBody.includes('kb-dash-feed-cap'), 'the feed carries its count caption');
  assert.ok(renderBody.includes('slice(11, 19)'), 'feed times carry seconds');
  assert.ok(renderBody.includes('kb-dash-feed-scroll'),
    'the real entry gated scroll behaviour is untouched');
  const css = srcOf(CSS);
  const feedRule = css.slice(css.indexOf('.kb-dash-feed {'), css.indexOf('}', css.indexOf('.kb-dash-feed {')));
  assert.ok(feedRule.includes('var(--mono)'), 'the stream panel is mono, terminal style');
  assert.ok(feedRule.includes('var(--surface-solid)'), 'the stream panel is a solid dark well');
  for (const cls of ['.kb-feed-dot-arrival', '.kb-feed-dot-merge', '.kb-feed-dot-ask', '.kb-feed-dot-training']) {
    assert.ok(css.includes(cls), 'kind dot colour exists for ' + cls);
  }
});
