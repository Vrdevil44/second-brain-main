// KB dashboard — written by the coordinator BEFORE the build
// (QA separation; the builder runs this file, never edits it).
// Lane: build-plan item 7 follow-up — a live flowchart / dashboard at the
// top of the KB tab, built ONLY from data the portal already holds:
// the loaded graph (graphData), its hash-paired census (pairedCensus),
// and the live state (loadLiveStateLive). One number = one name = one
// source: census.facts.live appears once (facts row, "Live"); the graph
// stage reads the graph arrays, never census.graph; st.inbox is the gate
// queue (universe.js: "the inbox is the gate queue") and is shown once,
// on the Write gate stage. Numbers with no frontend source (semantic
// corpus size, last-merge counts, gate rejections) must NOT appear.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const INDEX = path.join(ROOT, 'portal', 'index.html');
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
  const open = src.indexOf('{', i);
  let d = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}') { d--; if (!d) return src.slice(i, j + 1); }
  }
  return '';
}

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  if (a === -1 || b === -1 || b <= a) return '';
  return src.slice(a, b);
}

function loadModel() {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  assert.ok(counter.length > 0, 'KB slice must define the shared faceCounts counter');
  const body = fnBody(slice, 'kbDashboardModel');
  assert.ok(body.length > 0, 'KB slice must define kbDashboardModel');
  const fn = vm.runInNewContext(counter + '\n' + body + '\nkbDashboardModel;', Object.create(null));
  // The vm realm's prototypes differ from this realm's, which
  // deepStrictEqual rejects even for identical values. A JSON round-trip
  // re-homes the result; the model returns only JSON-shaped data
  // (plain objects, arrays, strings, finite numbers, null).
  return (...args) => JSON.parse(JSON.stringify(fn(...args)));
}

// ---- fixtures: every source carries decoy numbers that must NOT leak ----
// graph arrays say 4 nodes / 6 edges, of which 3 nodes carry facts[]
// (3 + 1 + 3 = 7 facts inside things); census.graph claims 999 / 888;
// st.nodes claims 555 and st.fail is 3. The model must read each value
// from its one named source only.
const graphFx = {
  nodes: [
    { id: 'a', facts: ['f1', 'f2', 'f3'] },
    { id: 'b', facts: ['f4'] },
    { id: 'c' },
    { id: 'd', facts: ['f5', 'f6', 'f7'] },
  ],
  edges: [
    { source: 'a', target: 'b', type: 'DOMAIN' },
    { source: 'a', target: 'c', type: 'DOMAIN' },
    { source: 'b', target: 'c', type: 'DOMAIN' },
    { source: 'a', target: 'd', type: 'CONTEXT' },
    { source: 'b', target: 'd', type: 'CONTEXT' },
    { source: 'c', target: 'd', type: 'SUPPORTS' },
  ],
};
const censusFx = {
  facts: { total: 15, live: 10, active: 10, superseded: 3, dormant: 2, contested: 0 },
  graph: { nodes: 999, edges: 888, things: 4, factsInThings: 9, coreFacts: 2 },
};
const stFx = {
  beat: 42, ts: '2026-11-16T00:38:24Z', nodes: 555, fail: 3, inbox: 7,
  core: { open_questions: 2, last_think: '2026-11-16T00:08:27.520Z', focus: [] },
};

test('model maps each value from its one source', () => {
  const model = loadModel()(graphFx, censusFx, stFx);
  assert.ok(model, 'model must be non-null for a valid graph');
  assert.deepEqual(model.relations, {
    total: 6, domain: 3, semantic: 3, untyped: 0,
    kinds: [
      { type: 'DOMAIN', n: 3 },
      { type: 'CONTEXT', n: 2 },
      { type: 'SUPPORTS', n: 1 },
    ],
  });
  const byId = Object.fromEntries(model.flow.map((s) => [s.id, s]));
  assert.deepEqual(byId.graph.stat, [
    { n: 3, text: 'things' }, { n: 6, text: 'relations' },
  ], 'graph stage reads the shared face counter (things = nodes carrying facts[]), not the raw node count or census.graph (999/888)');
  assert.deepEqual(byId.gate.stat, [{ n: 7, text: 'in gate queue' }],
    'the inbox count appears once, on the gate stage, in universe.js words');
  assert.equal(byId.capture.stat, null, 'capture carries no invented number');
  assert.equal(byId.merge.stat, null, 'consolidation carries no second copy of the live count');
  assert.equal(byId.ask.stat, null, 'ask carries no invented corpus size');
  assert.deepEqual(model.facts, {
    total: 15, live: 10, superseded: 3, dormant: 2, contested: 0,
    things: 4, factsInThings: 9, coreFacts: 2,
  });
  assert.deepEqual(model.loop, {
    beat: 42, lastThink: '2026-11-16T00:08:27.520Z', openQuestions: 2,
    ts: '2026-11-16T00:38:24Z',
  });
  assert.equal(model.health, null, 'no health in the payload, no health in the model');
  assert.equal(model.hasLiveState, true);
});

test('model degrades field by field, never throws', () => {
  const M = loadModel();
  const noCensus = M(graphFx, null, stFx);
  assert.equal(noCensus.facts, null);
  assert.deepEqual(noCensus.flow.find((s) => s.id === 'graph').stat, [
    { n: 3, text: 'things' }, { n: 6, text: 'relations' },
  ], 'graph stat survives a missing census');
  assert.ok(noCensus.loop, 'loop survives a missing census');

  const noState = M(graphFx, censusFx, null);
  assert.equal(noState.loop, null);
  assert.equal(noState.health, null);
  assert.equal(noState.hasLiveState, false);
  assert.equal(noState.flow.find((s) => s.id === 'gate').stat, null);
  assert.ok(noState.facts, 'facts survive a missing live state');

  assert.equal(M(null, censusFx, stFx), null, 'no graph, no model');
  assert.equal(M({}, censusFx, stFx), null, 'graph without arrays, no model');
  assert.equal(M({ nodes: [], edges: 'nope' }, censusFx, stFx), null, 'edges must be an array');
  const empty = M({ nodes: [], edges: [] }, null, null);
  assert.ok(empty, 'an empty graph is a real state, not an error');
  assert.equal(empty.relations.total, 0);
  assert.deepEqual(empty.relations.kinds, []);
});

test('model accepts only finite numbers, never strings or NaN', () => {
  const M = loadModel();
  const gate = (st) => M(graphFx, censusFx, st).flow.find((s) => s.id === 'gate').stat;
  assert.deepEqual(gate({ ...stFx, inbox: 0 }), [{ n: 0, text: 'in gate queue' }],
    'zero waiting is a real value and must show');
  assert.equal(gate({ ...stFx, inbox: '7' }), null, 'a string inbox is not a number');
  assert.equal(gate({ ...stFx, inbox: NaN }), null);
  assert.equal(gate({ ...stFx, inbox: Infinity }), null);

  const badLive = { ...censusFx, facts: { ...censusFx.facts, live: '10' } };
  assert.equal(M(graphFx, badLive, stFx).facts, null,
    'a string facts.live voids the facts block, it is not coerced');
  const noDormant = { ...censusFx, facts: { total: 15, live: 10, superseded: 3, contested: 0 } };
  assert.equal(M(graphFx, noDormant, stFx).facts, null,
    'a partial facts object voids the facts block');

  assert.equal(M(graphFx, censusFx, { ...stFx, beat: '42' }).loop, null,
    'a string beat is not a beat');
  const partialCore = M(graphFx, censusFx, { beat: 5, ts: '2026-11-16T00:38:24Z', core: {} });
  assert.deepEqual(partialCore.loop, {
    beat: 5, lastThink: null, openQuestions: null, ts: '2026-11-16T00:38:24Z',
  }, 'a partial core degrades to null fields');
  const noCore = M(graphFx, censusFx, { beat: 5 });
  assert.deepEqual(noCore.loop, { beat: 5, lastThink: null, openQuestions: null, ts: null });
});

test('untyped edges count in the total only (review ruling)', () => {
  const M = loadModel();
  const g = {
    nodes: [{ id: 'a' }],
    edges: [
      { source: 'a', target: 'a', type: 'DOMAIN' },
      { source: 'a', target: 'a', type: 'CONTEXT' },
      { source: 'a', target: 'a' },
      { source: 'a', target: 'a', type: 7 },
      null,
    ],
  };
  const m = M(g, null, null);
  assert.equal(m.relations.total, 5, 'every edge counts in the total');
  assert.equal(m.relations.domain, 1);
  assert.equal(m.relations.semantic, 1, 'semantic is the sum of typed non-DOMAIN kinds only');
  assert.equal(m.relations.untyped, 3, 'untyped is never silently called semantic');
  assert.deepEqual(m.relations.kinds, [
    { type: 'CONTEXT', n: 1 }, { type: 'DOMAIN', n: 1 },
  ], 'kinds sort by count desc, then type asc');
});

test('health maps only from a live payload health object', () => {
  const M = loadModel();
  const st = {
    ...stFx,
    health: {
      backend_uptime_s: 90, sync_age_s: null,
      training: { stamp: '2026-11-16d', at: '2026-11-16T01:13:57Z', gate: 'pass', wired: true },
    },
  };
  assert.deepEqual(M(graphFx, censusFx, st).health, {
    backendUptimeS: 90, syncKnown: true, syncAgeS: null,
    training: { stamp: '2026-11-16d', at: '2026-11-16T01:13:57Z', gate: 'pass', wired: true },
  });
  const nanUp = { ...stFx, health: { backend_uptime_s: NaN } };
  const hm = M(graphFx, censusFx, nanUp).health;
  assert.equal(hm.backendUptimeS, null, 'NaN uptime degrades to null');
  assert.equal(hm.syncKnown, false, 'an absent sync_age_s is not a sync state');
  assert.equal(hm.training, null, 'no training object, no training row');
  const bareTraining = { ...stFx, health: { training: { stamp: 'x' } } };
  assert.deepEqual(M(graphFx, censusFx, bareTraining).health.training,
    { stamp: 'x', at: null, gate: null, wired: false });
  const noStamp = { ...stFx, health: { training: {} } };
  assert.equal(M(graphFx, censusFx, noStamp).health.training, null,
    'a training object without a stamp is not a training row');
});

test('model is pure: no DOM, no formatters, no outer helpers', () => {
  const body = fnBody(kbSlice(), 'kbDashboardModel');
  assert.ok(body.length > 0, 'kbDashboardModel must exist in the KB slice');
  assert.ok(!/document|innerHTML/.test(body), 'model must not touch the DOM');
  assert.ok(!/\bel\(/.test(body), 'model must not build DOM');
  assert.ok(!/nf\.|fmtFreshAge|\$\(/.test(body), 'model must not format or query');
});

// ---- renderer: run kbRenderDashboard against a minimal DOM stub ----
function makeNode(tag) {
  const node = {
    tag, children: [], _text: '', hidden: false,
    append(...kids) { for (const k of kids.flat(9)) if (k != null) node.children.push(k); },
  };
  Object.defineProperty(node, 'textContent', {
    get() {
      return node._text + node.children.map((c) => (typeof c === 'object' ? c.textContent : String(c))).join('');
    },
    set(v) { node._text = String(v); node.children = []; },
  });
  return node;
}

function loadRenderer({ graphData, pairedCensus, kbLiveState }) {
  const slice = kbSlice();
  const counterBody = fnBody(slice, 'faceCounts');
  const modelBody = fnBody(slice, 'kbDashboardModel');
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(counterBody.length > 0 && modelBody.length > 0 && renderBody.length > 0,
    'KB slice must define faceCounts, kbDashboardModel and kbRenderDashboard');
  const dash = makeNode('div');
  dash.hidden = true;
  const sandbox = {
    graphData, pairedCensus, kbLiveState,
    kbDashOpen: {}, kbDashLogSig: '', kbDashFeedSig: '', kbPhases: null,
    $: (sel) => (sel === '#kb-dash' ? dash : null),
    el: (tag, attrs, ...kids) => {
      const n = makeNode(tag);
      n.append(...kids);
      return n;
    },
    nf: { format: (n) => String(n) },
    fmtFreshAge: (ms) => Math.max(0, Math.round(ms / 1000)) + 's old',
  };
  const render = vm.runInNewContext(
    counterBody + '\n' + modelBody + '\n' + renderBody + '\nkbRenderDashboard;', sandbox);
  return { render, dash };
}

test('renderer shows the real values and no placeholder junk', () => {
  const { render, dash } = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stFx });
  render();
  assert.equal(dash.hidden, false, 'dashboard unhides when the model exists');
  const text = dash.textContent;
  for (const want of ['How the brain works, right now', 'Capture', 'Write gate',
    'in gate queue', 'Consolidation', 'Graph', 'Ask', 'beat 42', 'open questions',
    'Total', 'Live', 'Superseded', 'Dormant', 'CONTEXT', 'System health detail travels']) {
    assert.ok(text.includes(want), 'dashboard must show: ' + want);
  }
  assert.ok(text.includes('facts inside'), 'things line shows factsInThings with things');
  for (const junk of ['undefined', 'NaN', '[object', 'null', 'old old']) {
    assert.ok(!text.includes(junk), 'dashboard must never print: ' + junk);
  }
});

test('renderer shows the health rows from a live payload, ages phrased once', () => {
  const stHealth = {
    ...stFx,
    health: {
      backend_uptime_s: 90, sync_age_s: 120,
      training: { stamp: '2026-11-16d', at: '2026-11-16T01:13:57Z', gate: 'pass', wired: true },
    },
  };
  const { render, dash } = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stHealth });
  render();
  const text = dash.textContent;
  for (const want of ['Backend up', 'Sync: last relay', 'GPU training: last run Nov 16, 2026',
    'gate pass', 'wired live', 'as of data']) {
    assert.ok(text.includes(want), 'health block must show: ' + want);
  }
  assert.ok(!text.includes('2026-11-16d'),
    'the GPU line shows the real calendar date from training.at, never the raw build stamp');
  assert.ok(!text.includes('System health detail travels'),
    'a present health object replaces the absence line');
  assert.ok(!text.includes('old old'), 'ages are phrased once (fmtFreshAge already ends in "old")');
});

test('renderer is honest when sources are missing', () => {
  const bare = loadRenderer({ graphData: graphFx, pairedCensus: null, kbLiveState: null });
  bare.render();
  const text = bare.dash.textContent;
  assert.ok(text.includes('Live state unavailable'), 'missing live state is labelled, not faked');
  assert.ok(!text.includes('in gate queue'), 'no gate number without a live state');
  assert.ok(!text.includes('Superseded'), 'no facts block without a census');
  assert.ok(!text.includes('System health'), 'no health block without a live state');

  const noGraph = loadRenderer({ graphData: null, pairedCensus: censusFx, kbLiveState: stFx });
  noGraph.render();
  assert.equal(noGraph.dash.hidden, true, 'no graph, dashboard stays hidden');
});

test('dashboard wiring: mount, refresh, reset, unavailable, census landing', () => {
  const index = srcOf(INDEX);
  const panel = sliceOf(index, 'id="kb-panel"', 'kb-layout');
  assert.ok(panel.includes('id="kb-dash"'), 'index.html mounts #kb-dash inside the KB panel, above the layout');

  const slice = kbSlice();
  assert.ok(slice.length > 0, 'KB markers required');
  assert.ok(!slice.includes('innerHTML'), 'KB slice must contain no innerHTML, including in comments');

  const refresh = fnBody(slice, 'kbRefreshLive');
  assert.ok(refresh.includes('kbLiveState'), 'kbRefreshLive stores the live state for the dashboard');
  assert.ok(refresh.includes('kbRenderDashboard'), 'kbRefreshLive re-renders the dashboard');

  const open = fnBody(slice, 'openKb');
  assert.ok(open.includes('kbRenderDashboard'), 'openKb renders the dashboard on open');

  const reset = fnBody(slice, 'kbReset');
  assert.ok(reset.includes('kb-dash') && reset.includes('kbLiveState'),
    'kbReset clears the dashboard and its state');

  const unavail = fnBody(slice, 'kbUnavailable');
  assert.ok(unavail.includes('kb-dash'), 'kbUnavailable clears the dashboard too');

  const census = sliceOf(srcOf(APP), 'async function loadCensus', 'function withCensusFacts');
  assert.ok(census.includes('kbRenderDashboard'),
    'when the census lands after first paint, the dashboard re-renders');
});

test('dashboard presentation: state-driven motion only, no em-dash, CSS capped (item 9 sections 7 and 8)', () => {
  const slice = kbSlice();
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  const modelBody = fnBody(slice, 'kbDashboardModel');
  assert.ok(!/setInterval|requestAnimationFrame/.test(renderBody),
    'the dashboard never ticks or animates on a timer of its own');
  assert.ok(!modelBody.includes('—') && !renderBody.includes('—'),
    'no em-dash in dashboard copy');
  assert.ok(renderBody.includes("el('button'") && renderBody.includes('aria-expanded'),
    'sections collapse through real button headers with aria-expanded (item 9 spec, supersedes the v1 no-buttons pin)');

  const css = srcOf(CSS);
  assert.ok(css.includes('.kb-dash'), 'styles.css defines .kb-dash');
  const start = css.indexOf('.kb-dash {');
  const endRule = css.indexOf('.kb-dash-source');
  assert.ok(start !== -1 && endRule > start, 'kb-dash rules are present as a block');
  const block = css.slice(start, css.indexOf('.kb-layout'));
  assert.ok(/max-height/.test(block), 'the dash is height-capped so it cannot crush the layout');
  assert.ok(/overflow-y:\s*auto/.test(block), 'the dash scrolls inside its cap');
  assert.ok(block.includes('kb-dash-flow-live'),
    'pipeline animation is gated on a real active stage, never free-running');
  assert.ok(block.includes('prefers-reduced-motion'),
    'reduced motion freezes presentational motion');
  assert.ok(!/background-image|url\(/.test(block), 'no imagery in the dash rules (pure void)');
});

test('faceCounts: one counter for the header and the KB graph stage (design §6)', () => {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  assert.ok(counter.length > 0, 'KB slice must define faceCounts');
  const F = vm.runInNewContext(counter + '\nfaceCounts;', Object.create(null));
  const wrap = (g) => JSON.parse(JSON.stringify(F(g)));
  assert.deepEqual(wrap(graphFx), { things: 3, facts: 7, relations: 6, carriesFacts: true },
    'things = nodes carrying facts[]; facts = facts inside them; relations = edges');
  assert.deepEqual(wrap({ nodes: [{ id: 'x' }], edges: [] }),
    { things: 0, facts: 0, relations: 0, carriesFacts: false },
    'a graph with no facts[] anywhere is not a thing graph');
  assert.equal(F(null), null, 'no graph, no counts');
  assert.equal(F({ nodes: 'nope', edges: [] }), null, 'nodes must be an array');

  const app = srcOf(APP);
  const header = fnBody(app, 'renderGraphMeta');
  assert.ok(header.includes('faceCounts('), 'the header consumes the shared counter');
  assert.ok(!header.includes('Array.isArray(n.facts)'),
    'the header no longer hand-counts things behind the shared counter');
  const model = fnBody(slice, 'kbDashboardModel');
  assert.ok(model.includes('faceCounts('), 'the KB model consumes the shared counter');
  assert.ok(!model.includes('graph.nodes.length'),
    'the raw node count appears nowhere in the model (one number, one name)');
});
