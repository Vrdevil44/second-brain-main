// KB dashboard build-out (tonight chain item 9, PORTAL scene) — written
// BEFORE the build (QA separation). Spec: portal-face-design-2026-11-15.md
// sections 7 and 8. The v1 dashboard (portal-kb-dashboard.test.mjs) grows
// into eight collapsible sections whose values come from the backend FEED
// blocks shipped in ccf21265 (health.merge / health.gate / health.semantic /
// health.ask / health.processes, the top-level training block, and the
// window block from item 7) plus the graph/census sources v1 already used.
// health.audit is ABSENT BY DESIGN (no doctor artefact exists): the model
// never carries it and the renderer shows its honest absence as copy.
// One number = one name = one source, field by field: a value with no
// payload field renders an absence line, never an invented number.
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
  const open = src.indexOf('{', i);
  let d = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === '{') d++;
    else if (src[j] === '}') { d--; if (!d) return src.slice(i, j + 1); }
  }
  return '';
}

function loadModel() {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  const body = fnBody(slice, 'kbDashboardModel');
  assert.ok(counter.length > 0 && body.length > 0, 'KB slice must define faceCounts and kbDashboardModel');
  const fn = vm.runInNewContext(counter + '\n' + body + '\nkbDashboardModel;', Object.create(null));
  // vm-realm trap: JSON round-trip before deepStrictEqual (see v1 test).
  return (...args) => JSON.parse(JSON.stringify(fn(...args)));
}

// ---- fixtures: every source carries decoys that must NOT leak ----
const graphFx = {
  nodes: [
    { id: 'a', facts: ['f1', 'f2', 'f3'] },
    { id: 'b', facts: ['f4'] },
    { id: 'c' },
    { id: 'd', facts: ['f5', 'f6', 'f7'] },
    { id: 'dict-test', facts: [{ id: 'F-9001' }, { id: 'F-9002' }] },
    { id: 'skill-one' },
    { id: 'skill-two' },
  ],
  edges: [
    { source: 'a', target: 'b', type: 'DOMAIN' },
    { source: 'a', target: 'd', type: 'CONTEXT' },
  ],
};
const censusFx = {
  facts: { total: 15, live: 10, active: 10, superseded: 3, dormant: 2, contested: 0 },
  graph: { nodes: 999, edges: 888, things: 4, factsInThings: 9, coreFacts: 2 },
};
const stFx = {
  beat: 43, ts: '2026-11-16T04:38:24Z', nodes: 555, fail: 3, inbox: 2,
  core: { open_questions: 3, last_think: '2026-11-16T04:08:27.520Z', focus: [] },
  demands: ['DECOY demand (demands_top wins)'],
  demands_top: ['Demand one', 'Demand two'], demands_open: 2,
  activity: [
    { t: '2026-11-16T04:23:24Z', kind: 'beat', label: 'beat 42, inbox 0', fids: [] },
    { t: '2026-11-16T04:31:19Z', kind: 'merge', label: 'Consolidation: 1 fact merged', fids: ['F-2326'] },
  ],
  window: {
    enabled: true, state: 'active', why: 'A research pull landed within the last day.',
    pulls: [{ at: '2026-11-16T01:00:00Z', source: 'example.com', outcome: 'pulled' }],
    questions_open: 2, questions: [{ text: 'Q one', status: 'queued', source: '' }],
  },
  training: { facts_since_refresh: 12, next_outer_date: '2026-11-23T00:00:00.000Z' },
  health: {
    backend_uptime_s: 90, sync_age_s: 120,
    training: { stamp: '2026-11-16d', at: '2026-11-16T01:13:57Z', gate: 'pass', wired: true },
    merge: { at: '2026-11-16T04:31:19.668Z', merged: 1, rejected: 0, duplicates: 0, facts: 29 },
    gate: { rejected_last_run: 0, pile: 130 },
    semantic: { rows: 2380, facts: 1376, stamp: 'brain-minilm-refresh-20261116d', at: '2026-11-16T01:19:15.391Z' },
    ask: { last_at: '2026-11-16T04:36:00.000Z', last_total_ms: 671, last_retrieval_ms: 381, today: 2 },
    processes: { total: 3, by_kind: { merge: 2, training: 1 }, last_at: '2026-11-16T02:00:00.000Z', last_kind: 'merge' },
    audit: { errors: 99, warnings: 99 },
  },
};

test('feed blocks map verbatim from their one payload source', () => {
  const m = loadModel()(graphFx, censusFx, stFx);
  assert.deepEqual(m.merge, { at: '2026-11-16T04:31:19.668Z', merged: 1, rejected: 0, duplicates: 0, facts: 29 });
  assert.deepEqual(m.gateFeed, { rejectedLastRun: 0, pile: 130 }, 'zero rejections is a real value');
  assert.deepEqual(m.semanticFeed, {
    rows: 2380, facts: 1376, stamp: 'brain-minilm-refresh-20261116d', at: '2026-11-16T01:19:15.391Z',
  });
  assert.deepEqual(m.askFeed, { lastAt: '2026-11-16T04:36:00.000Z', lastTotalMs: 671, lastRetrievalMs: 381, today: 2 });
  assert.deepEqual(m.processes, {
    total: 3, byKind: [{ kind: 'merge', n: 2 }, { kind: 'training', n: 1 }],
    lastAt: '2026-11-16T02:00:00.000Z', lastKind: 'merge',
  });
  assert.deepEqual(m.trainingFeed, { factsSinceRefresh: 12, nextOuterDate: '2026-11-23T00:00:00.000Z' });
  assert.equal(m.audit, null, 'health.audit is absent by design: even a decoy payload block is never carried');
});

test('window block normalises both the shipped shape and the design shape', () => {
  const M = loadModel();
  const m = M(graphFx, censusFx, stFx);
  assert.deepEqual(m.windowFeed, {
    enabled: true, state: 'active', why: 'A research pull landed within the last day.',
    lastPull: { at: '2026-11-16T01:00:00Z', source: 'example.com', outcome: 'pulled' },
    pullsToday: null, queued: 2,
  }, 'the shipped window block: pulls[] gives the last pull, questions_open the queue; pulls_today is not invented from a 5-row tail');
  const design = M(graphFx, censusFx, {
    ...stFx,
    window: { enabled: false, last_pull: { at: '2026-11-15T10:00:00Z', domain: 'x.org', outcome: 'refused' }, pulls_today: 4, queued_questions: 1 },
  });
  assert.deepEqual(design.windowFeed, {
    enabled: false, state: null, why: null,
    lastPull: { at: '2026-11-15T10:00:00Z', source: 'x.org', outcome: 'refused' },
    pullsToday: 4, queued: 1,
  });
  assert.equal(M(graphFx, censusFx, { ...stFx, window: null }).windowFeed, null);
  assert.equal(M(graphFx, censusFx, { ...stFx, window: 'open' }).windowFeed, null);
});

test('findings, log and library come from demands, activity and the graph', () => {
  const m = loadModel()(graphFx, censusFx, stFx);
  assert.deepEqual(m.findings, {
    demands: ['Demand one', 'Demand two'], demandsOpen: 2, openQuestions: 3, contested: 0,
  }, 'demands_top wins over the baked demands[] decoy');
  assert.deepEqual(m.log, [
    { t: '2026-11-16T04:23:24Z', kind: 'beat', label: 'beat 42, inbox 0' },
    { t: '2026-11-16T04:31:19Z', kind: 'merge', label: 'Consolidation: 1 fact merged' },
  ]);
  assert.deepEqual(m.library, { dictionaries: 1, dictTerms: 2, skills: 2 },
    'dictionaries and skills are counted from the loaded graph nodes (dict- / skill- ids), never from census decoys');
  const baked = loadModel()(graphFx, censusFx, { ...stFx, demands_top: undefined, demands: ['Baked demand'] });
  assert.deepEqual(baked.findings.demands, ['Baked demand'], 'the baked live-state shape (demands[]) still reads');
});

test('flow stages light only on fresh real signals, and carry feed stats', () => {
  const M = loadModel();
  const m = M(graphFx, censusFx, stFx);
  const byId = Object.fromEntries(m.flow.map((s) => [s.id, s]));
  assert.deepEqual(byId.merge.stat, [{ n: 1, text: 'merged last run' }]);
  assert.deepEqual(byId.ask.stat, [{ n: 2, text: 'asks today' }]);
  assert.deepEqual(byId.gate.stat, [
    { n: 2, text: 'in gate queue' }, { n: 130, text: 'in the rejected pile' },
  ]);
  assert.equal(byId.gate.active, true, 'gate queue waiting lights the gate');
  assert.equal(byId.capture.active, true, 'arrivals waiting lights capture');
  assert.equal(byId.merge.active, true, 'a merge inside the current beat window lights consolidation');
  assert.equal(byId.ask.active, true, 'a fresh ask lights ask');
  assert.equal(m.flowActive, true);
  assert.equal(m.loopStep, 3, 'the loop ring step is the beat modulo its four steps (43 % 4)');

  const stale = M(graphFx, censusFx, {
    ...stFx, inbox: 0,
    health: {
      ...stFx.health,
      gate: { rejected_last_run: 0, pile: 0 },
      merge: { ...stFx.health.merge, at: '2026-11-10T04:31:19.668Z' },
      ask: { ...stFx.health.ask, last_at: '2026-11-10T04:36:00.000Z' },
    },
  });
  const sById = Object.fromEntries(stale.flow.map((s) => [s.id, s]));
  assert.equal(sById.gate.active, false);
  assert.equal(sById.merge.active, false, 'an old merge is history, not activity');
  assert.equal(sById.ask.active, false);
  assert.equal(stale.flowActive, false, 'at rest, nothing flows');
});

test('feed fields degrade one by one and never coerce strings', () => {
  const M = loadModel();
  const bare = M(graphFx, censusFx, { beat: 1, ts: stFx.ts, core: {} });
  assert.equal(bare.merge, null);
  assert.equal(bare.gateFeed, null);
  assert.equal(bare.semanticFeed, null);
  assert.equal(bare.askFeed, null);
  assert.equal(bare.processes, null);
  assert.equal(bare.trainingFeed, null);
  assert.equal(bare.windowFeed, null);
  assert.deepEqual(bare.findings.demands, []);
  assert.deepEqual(bare.log, []);

  const junk = M(graphFx, censusFx, {
    ...stFx,
    health: {
      ...stFx.health,
      merge: { at: '2026-11-16T04:31:19.668Z', merged: '1', rejected: 0, duplicates: 0, facts: 29 },
      gate: { rejected_last_run: 0, pile: '130' },
      semantic: { rows: '2380', facts: 1376, stamp: 's', at: null },
    },
    training: { facts_since_refresh: '12', next_outer_date: '2026-11-23T00:00:00.000Z' },
  });
  assert.equal(junk.merge.merged, null, 'a string count is not coerced');
  assert.equal(junk.merge.facts, 29, 'the rest of the block survives');
  assert.equal(junk.gateFeed.pile, null);
  assert.equal(junk.semanticFeed.rows, null);
  assert.equal(junk.trainingFeed.factsSinceRefresh, null);
  assert.equal(junk.trainingFeed.nextOuterDate, '2026-11-23T00:00:00.000Z');
});

// ---- renderer against a DOM stub that records attrs and classes ----
function makeNode(tag) {
  const node = {
    tag, children: [], _text: '', hidden: false, attrs: {}, dataset: {}, className: '',
    append(...kids) { for (const k of kids.flat(9)) if (k != null) node.children.push(k); },
    setAttribute(k, v) { node.attrs[k] = String(v); },
    addEventListener() {},
  };
  Object.defineProperty(node, 'textContent', {
    get() { return node._text + node.children.map((c) => (typeof c === 'object' ? c.textContent : String(c))).join(''); },
    set(v) { node._text = String(v); node.children = []; },
  });
  return node;
}

// Deterministic Date for the renderer sandbox: construction and parsing
// delegate to the real Date; only now() is pinned, so fmtDay() and
// Date.parse() keep working on the fixture timestamps.
const FIXED_NOW_MS = Date.parse('2026-11-16T04:40:00Z');
function FixedDate(...args) {
  return args.length === 0 ? new Date(FIXED_NOW_MS) : new Date(...args);
}
FixedDate.now = () => FIXED_NOW_MS;
FixedDate.parse = Date.parse;
FixedDate.UTC = Date.UTC;
FixedDate.prototype = Date.prototype;

function loadRenderer(state) {
  const slice = kbSlice();
  const counterBody = fnBody(slice, 'faceCounts');
  const modelBody = fnBody(slice, 'kbDashboardModel');
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(counterBody.length > 0 && modelBody.length > 0 && renderBody.length > 0,
    'KB slice must define faceCounts, kbDashboardModel and kbRenderDashboard');
  const dash = makeNode('div');
  dash.hidden = true;
  const sandbox = {
    graphData: state.graphData, pairedCensus: state.pairedCensus, kbLiveState: state.kbLiveState,
    kbPhases: state.kbPhases || null,
    // Deterministic wall clock: without it the renderer's ageOf() reads the
    // live clock and the '!text.includes(99)' decoy assertion flakes
    // whenever a rendered age in seconds contains '99' (CI run 43823123488
    // failed while the suite ran inside such a window). Pinned now keeps
    // every rendered age fixed: st.ts 96s, merge.at 520s, lastThink 1892s.
    Date: FixedDate,
    kbDashOpen: {}, kbDashLogSig: '', kbDashFeedSig: '',
    $: (sel) => (sel === '#kb-dash' ? dash : null),
    el: (tag, attrs, ...kids) => {
      const n = makeNode(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.startsWith('on')) n.addEventListener();
        else n.setAttribute(k, v === true ? '' : v);
      }
      n.append(...kids);
      return n;
    },
    nf: { format: (n) => Number(n).toLocaleString('en-US') },
    fmtFreshAge: (ms) => Math.max(0, Math.round(ms / 1000)) + 's old',
  };
  const render = vm.runInNewContext(
    counterBody + '\n' + modelBody + '\n' + renderBody + '\nkbRenderDashboard;', sandbox);
  return { render, dash, sandbox };
}

function walk(node, out = []) {
  out.push(node);
  for (const c of node.children) if (typeof c === 'object') walk(c, out);
  return out;
}

test('renderer builds eight collapsible sections with real button headers', () => {
  const { render, dash } = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stFx });
  render();
  const nodes = walk(dash);
  const heads = nodes.filter((n) => n.tag === 'button');
  assert.equal(heads.length, 10, 'one real button header per section (8 base + Live Feed + The Build)');
  for (const h of heads) assert.ok('aria-expanded' in h.attrs, 'every header carries aria-expanded');
  const text = dash.textContent;
  for (const want of ['Flow', 'Live Feed', 'The Loop', 'Facts & Relations', 'Findings', 'Changes',
    'System', 'Outward Window', 'Log', 'The Build']) {
    assert.ok(text.includes(want), 'section present: ' + want);
  }
  for (const intro of ['Every note takes the same journey a letter takes through a good post office',
    'Between answers, the brain does its housekeeping rounds',
    'every fact lives inside exactly one thing, like one book on one shelf',
    "The brain's honest scratchpad",
    'Stored facts are never deleted',
    'Under the floorboards: the engine room gauges',
    'One guarded window to the public library of the web',
    "The ship's log"]) {
    assert.ok(text.includes(intro), 'plain-words intro present: ' + intro);
  }
});

test('renderer shows the feed values in their sections, GPU line in final form', () => {
  const { render, dash } = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stFx });
  render();
  const text = dash.textContent;
  for (const want of [
    'GPU training: last run Nov 16, 2026 · gate pass · wired live · next refresh at 50 new facts (12 since last run) or by Nov 23, 2026',
    'Semantic index: 2,380 rows over 1,376 facts',
    'brain-minilm-refresh-20261116d',
    'Last answer 671 ms · retrieval 381 ms',
    '3 pipeline events · latest merge',
    'Audit results are not stored yet',
    '130 waiting in the rejected pile',
    'Demand one', 'Demand two',
    'example.com', '2 open',
    'Consolidation: 1 fact merged',
    '1 dictionaries · 2 terms', '2 skills',
    'Backend up', 'Sync: last relay',
  ]) {
    assert.ok(text.includes(want), 'dashboard must show: ' + want);
  }
  assert.ok(!text.includes('2026-11-16d'), 'the GPU line never shows the raw build stamp');
  assert.ok(!text.includes('DECOY'), 'decoy fields never render');
  assert.ok(!text.includes('99'), 'the decoy audit numbers never render');
  for (const junk of ['undefined', 'NaN', '[object', '—']) {
    assert.ok(!text.includes(junk), 'dashboard must never print: ' + junk);
  }
});

test('renderer marks flow activity from the model, and rest when idle', () => {
  const live = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stFx });
  live.render();
  const liveNodes = walk(live.dash);
  const flowLive = liveNodes.filter((n) => (n.className || '').includes('kb-dash-flow-live'));
  assert.equal(flowLive.length, 1, 'the pipeline animation class is on while a stage is active');
  const activeStages = liveNodes.filter((n) => (n.className || '').includes('kb-dash-stage-active'));
  assert.ok(activeStages.length >= 3, 'gate, consolidation and ask stages glow while fresh');

  const idleSt = { ...stFx, inbox: 0, health: { ...stFx.health, gate: { rejected_last_run: 0, pile: 0 },
    merge: { ...stFx.health.merge, at: '2026-11-10T04:31:19.668Z' },
    ask: { ...stFx.health.ask, last_at: '2026-11-10T04:36:00.000Z' } } };
  const idle = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: idleSt });
  idle.render();
  const idleNodes = walk(idle.dash);
  assert.equal(idleNodes.filter((n) => (n.className || '').includes('kb-dash-flow-live')).length, 0,
    'no stage active, the pipeline rests');
  assert.equal(idleNodes.filter((n) => (n.className || '').includes('kb-dash-stage-active')).length, 0);
});

test('renderer is honest when the feed has not landed', () => {
  const bare = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: { beat: 1, ts: stFx.ts, core: {} } });
  bare.render();
  const text = bare.dash.textContent;
  for (const want of [
    'Consolidation detail arrives with the next backend update',
    'Write gate detail arrives with the next backend update',
    'Semantic corpus detail arrives with the next backend update',
    'Ask timing detail arrives with the next backend update',
    'Audit results are not stored yet',
    'The outward window has not reported yet',
    'No activity has been recorded in this state yet',
    'No demands right now',
  ]) {
    assert.ok(text.includes(want), 'honest absence line present: ' + want);
  }
  for (const junk of ['undefined', 'NaN', '[object', '—', 'null']) {
    assert.ok(!text.includes(junk), 'absence render must never print: ' + junk);
  }
});

test('presentation laws: state-driven motion only, reduced motion, phone rules', () => {
  const slice = kbSlice();
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  const modelBody = fnBody(slice, 'kbDashboardModel');
  assert.ok(!/setInterval|requestAnimationFrame/.test(renderBody),
    'the dashboard never ticks or animates on a timer of its own');
  assert.ok(!modelBody.includes('—') && !renderBody.includes('—'), 'no em-dash in dashboard copy');

  const css = srcOf(CSS);
  const start = css.indexOf('.kb-dash {');
  assert.ok(start !== -1, 'styles.css defines .kb-dash');
  const block = css.slice(start, css.indexOf('.kb-layout'));
  assert.ok(/max-height/.test(block) && /overflow-y:\s*auto/.test(block), 'the dash stays capped and scrolls');
  assert.ok(block.includes('.kb-dash-section-head'), 'section header styles exist');
  assert.ok(block.includes(':focus-visible'), 'section headers carry a focus ring');
  assert.ok(block.includes('@keyframes'), 'state-driven keyframes exist for flow and log entry');
  assert.ok(block.includes('prefers-reduced-motion'), 'reduced motion freezes presentational motion');
  assert.ok(!/background-image|url\(/.test(block), 'no imagery in the dash rules (pure void)');
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block.replace(/var\(--[a-z-]+\)/g, '')),
    'no new palette colours are invented in the dash rules');
});

// ---- OWNER AMENDMENT 2026-11-15 23:08 PT: KB as the selling surface ----
const phasesFx = {
  project: 'Second Brain (dream-brain)',
  snapshot_date: '2026-11-15',
  snapshot_label: 'Snapshot of 2026-11-15, late evening PT.',
  building_blocks: [
    { id: 'capture-inbox', name: 'Capture and Inbox (sense)', note: 'n1', status: 'done' },
    { id: 'dictionaries', name: 'Dictionaries (language layer)', note: 'n2', status: 'running' },
    { id: 'portal-face', name: 'Portal Face', note: 'n3', status: 'next' },
  ],
  phases: [
    { id: 'P0', name: 'Phase 0: Foundation and Body', status: 'done', gate_status: 'passed', blocks: ['capture-inbox'] },
    { id: 'P4', name: 'Phase 4: The Selling Surface', status: 'running', gate_state: 'open', blocks: ['portal-face'] },
  ],
  tasks: [
    { id: 'T01', title: 'One', status: 'done', phase: 'P4' },
    { id: 'T02', title: 'Two', status: 'done', phase: 'P4' },
    { id: 'T03', title: 'Three', status: 'running', phase: 'P4' },
    { id: 'T04', title: 'Four', status: 'next', phase: 'P4' },
    { id: 'T05', title: 'Five', status: 'parked', phase: 'P4' },
  ],
};

test('activity feed model: latest 50 real entries, never padded', () => {
  const M = loadModel();
  const m = M(graphFx, censusFx, stFx);
  assert.equal(m.feed.length, 2);
  assert.deepEqual(m.feed[1], { t: '2026-11-16T04:31:19Z', kind: 'merge', label: 'Consolidation: 1 fact merged' });
  const many = { ...stFx, activity: Array.from({ length: 60 }, (_, i) => (
    { t: '2026-11-16T00:00:00Z', kind: 'beat', label: 'entry ' + i, fids: [] })) };
  const big = M(graphFx, censusFx, many);
  assert.equal(big.feed.length, 50, 'the feed caps at the latest 50');
  assert.equal(big.feed[49].label, 'entry 59', 'the newest entries are the ones kept');
  assert.equal(big.feed[0].label, 'entry 10');
  assert.equal(M(graphFx, censusFx, { ...stFx, activity: [] }).feed.length, 0,
    'an empty activity array stays empty: no filler is invented');
});

test('tracker model: structure from the render copy, status truth from the graph node', () => {
  const M = loadModel();
  const gProj = { ...graphFx, nodes: [...graphFx.nodes,
    { id: 'proj-second-brain', facts: [{ date: '2026-11-14' }, { date: '2026-11-15' }, { date: '2026-11-13' }] }] };
  const m = M(gProj, censusFx, stFx, phasesFx);
  assert.equal(m.tracker.project, 'Second Brain (dream-brain)');
  assert.equal(m.tracker.snapshotDate, '2026-11-15');
  assert.deepEqual(m.tracker.blocks, [
    { name: 'Capture and Inbox (sense)', status: 'done' },
    { name: 'Dictionaries (language layer)', status: 'running' },
    { name: 'Portal Face', status: 'next' },
  ]);
  assert.deepEqual(m.tracker.phases, [
    { id: 'P0', name: 'Phase 0: Foundation and Body', status: 'done', gate: 'passed' },
    { id: 'P4', name: 'Phase 4: The Selling Surface', status: 'running', gate: 'open' },
  ], 'gate reads gate_status first, then gate_state (both spellings exist in the source)');
  assert.deepEqual(m.tracker.taskCounts, { done: 2, running: 1, next: 1, parked: 1, total: 5 });
  assert.equal(m.tracker.projectFacts, 3, 'tracker facts counted on proj-second-brain in the loaded graph');
  assert.equal(m.tracker.projectLatest, '2026-11-15');
  const noProj = M(graphFx, censusFx, stFx, phasesFx);
  assert.equal(noProj.tracker.projectFacts, null, 'no project node, no invented fact count');
  assert.ok(noProj.tracker.blocks.length, 'the structure still renders without graph tracker facts');
  assert.equal(M(graphFx, censusFx, stFx, null).tracker, null, 'no render copy, no tracker');
  assert.equal(M(graphFx, censusFx, stFx, { building_blocks: 'nope' }).tracker, null);
});

test('renderer ships the Live Feed and The Build sections with honest freshness', () => {
  const { render, dash } = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stFx, kbPhases: phasesFx });
  render();
  const text = dash.textContent;
  for (const want of ['Live Feed', 'Consolidation: 1 fact merged', 'merge',
    'The Build', 'Capture and Inbox (sense)', 'Dictionaries (language layer)',
    'Phase 0: Foundation and Body', 'gate passed',
    'Tasks: 2 done · 1 running · 1 next · 1 parked of 5',
    'Freshness: snapshot of Nov 15, 2026', 'not in real time',
    'The workshop board']) {
    assert.ok(text.includes(want), 'dashboard must show: ' + want);
  }
  assert.ok(!/real-time|real time updates|live tracker/i.test(text.replace('not in real time', '')),
    'the tracker never claims to be real time');

  const noCopy = loadRenderer({ graphData: graphFx, pairedCensus: censusFx, kbLiveState: stFx, kbPhases: null });
  noCopy.render();
  assert.ok(noCopy.dash.textContent.includes('The build tracker render copy has not landed'),
    'a missing render copy renders its absence line, not a blank section');
});

test('feed scroll is a presentational loop over real entries only', () => {
  const css = srcOf(CSS);
  const start = css.indexOf('.kb-dash {');
  const block = css.slice(start, css.indexOf('.kb-layout'));
  assert.ok(block.includes('.kb-dash-feed'), 'feed viewport styles exist');
  assert.ok(block.includes('@keyframes kb-dash-feedscroll'), 'the slow scroll keyframes exist');
  assert.ok(block.includes('.kb-dash-feed-scroll'), 'scrolling is gated on a class the renderer sets only when entries overflow');
  const slice = kbSlice();
  const renderBody = fnBody(slice, 'kbRenderDashboard');
  assert.ok(renderBody.includes('kb-dash-feed-scroll'), 'the renderer sets the scroll class from the real entry count');
  assert.ok(!/feed\.concat|concat\(m\.feed/.test(renderBody),
    'the feed list is never duplicated in the DOM to fake a seamless loop');
});

test('SSE states refresh the open dashboard (feed updates as events land)', () => {
  const app = srcOf(APP);
  const store = fnBody(app, 'storeSseState');
  assert.ok(store.includes('kbOnLiveState'), 'storeSseState hands fresh states to the KB dashboard');
  const hook = fnBody(kbSlice(), 'kbOnLiveState');
  assert.ok(hook.length > 0, 'the KB slice defines kbOnLiveState');
  assert.ok(hook.includes('kb-panel') && hook.includes('hidden'),
    'the hook only re-renders while the KB panel is open');
  assert.ok(hook.includes('kbLiveState') && hook.includes('kbRenderDashboard'),
    'the hook stores the state and re-renders');
  const load = fnBody(kbSlice(), 'kbLoadPhases');
  assert.ok(load.includes('phases.json'), 'the tracker render copy loads from portal/phases.json');
  const reset = fnBody(kbSlice(), 'kbReset');
  assert.ok(reset.includes('kbPhases'), 'kbReset clears the tracker copy');
});

test('portal/phases.json is the committed render copy of the scope tracker', () => {
  const raw = readFileSync(path.join(ROOT, 'portal', 'phases.json'), 'utf8');
  const copy = JSON.parse(raw);
  assert.ok(Array.isArray(copy.building_blocks) && copy.building_blocks.length >= 10, 'building blocks ship');
  assert.ok(Array.isArray(copy.phases) && copy.phases.length >= 5, 'phases ship');
  assert.ok(Array.isArray(copy.tasks) && copy.tasks.length >= 10, 'tasks ship');
  assert.equal(typeof copy.snapshot_date, 'string', 'the snapshot date ships for the freshness label');
  for (const b of copy.building_blocks) {
    assert.equal(typeof b.name, 'string');
    assert.equal(typeof b.status, 'string');
  }
  const wf = readFileSync(path.join(ROOT, '.github', 'workflows', 'publish-portal.yml'), 'utf8');
  assert.ok(wf.includes('cp src/portal/phases.json site/phases.json'),
    'the Publish workflow ships the render copy beside the portal');
});
