// portal-kb-console.test.mjs — KB live build (2026-11-16): the KB tab grows
// from a dashboard into a console: a living circuitry diagram, a data
// lifecycle strip with a worked example, a stage detail drawer, an activity
// monitoring board with real liveness, and a growth chart whose series is
// portal/graph-history.jsonl and nothing else.
//
// Written BEFORE the build (QA separation). Honesty contract: liveness comes
// from fields the live state already carries (beat, throughput_1h,
// queue_depth); stage counts come from the same FEED blocks the dashboard
// already reads; the chart series is validated snapshot rows only, and the
// model carries null history until real rows are handed to it.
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

function loadModel() {
  const slice = kbSlice();
  const counter = fnBody(slice, 'faceCounts');
  const body = fnBody(slice, 'kbDashboardModel');
  assert.ok(counter.length > 0 && body.length > 0, 'KB slice must define faceCounts and kbDashboardModel');
  const fn = vm.runInNewContext(counter + '\n' + body + '\nkbDashboardModel;', Object.create(null));
  return (...args) => JSON.parse(JSON.stringify(fn(...args)));
}

const graphFx = {
  nodes: [
    { id: 'thing-a', facts: ['f1', 'f2'] },
    { id: 'dict-x', facts: ['f3'] },
    { id: 'skill-y', facts: [] },
  ],
  edges: [
    { type: 'DOMAIN' }, { type: 'CONTEXT' }, { type: 'CONTEXT' },
  ],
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
    { t: '2026-11-16T17:04:00.000Z', kind: 'ask', label: 'Ask answered · 2 citations' },
  ],
};

test('model carries liveness from the live state fields that already exist', () => {
  const model = loadModel();
  const m = model(graphFx, censusFx, stFx, null);
  assert.ok(m.liveness, 'liveness block exists');
  assert.equal(m.liveness.beat, 2310);
  assert.equal(m.liveness.throughput1h, 42);
  assert.equal(m.liveness.queueDepth, 3);
  const m2 = model(graphFx, censusFx, null, null);
  assert.equal(m2.liveness, null, 'no live state, no liveness: absence, not zeroes');
});

test('model carries the eight lifecycle stages with counts from their one source each', () => {
  const model = loadModel();
  const m = model(graphFx, censusFx, stFx, null);
  assert.ok(Array.isArray(m.stages), 'stages array exists');
  assert.deepEqual(m.stages.map((s) => s.id),
    ['arrive', 'validate', 'merge', 'graph', 'semantic', 'retrieval', 'enhancement', 'restructure']);
  const byId = Object.fromEntries(m.stages.map((s) => [s.id, s]));
  assert.equal(byId.arrive.count.n, 5, 'arrive counts the inbox');
  assert.equal(byId.validate.count.n, 130, 'validate counts the rejected pile');
  assert.equal(byId.merge.count.n, 11, 'merge counts the last consolidation');
  assert.equal(byId.retrieval.count.n, 8, 'retrieval counts asks today');
  assert.equal(byId.restructure.count.n, 12, 'restructure counts superseded facts');
  assert.ok(typeof byId.semantic.schedule === 'string' && byId.semantic.schedule.length > 0,
    'the batch stage states its schedule in words instead of faking a live count');
  for (const s of m.stages) {
    assert.ok(s.inLine && s.transform && s.outLine, s.id + ' carries in, transformation and out');
  }
});

test('model validates the growth history: real snapshot rows only, sorted, else null', () => {
  const model = loadModel();
  const m = model(graphFx, censusFx, stFx, null);
  assert.equal(m.history, null, 'no history handed in, no series invented');
  const rows = [
    { at: '2026-11-16T12:39:56.565Z', nodes: 123, edges: 255 },
    { at: '2026-10-16T09:37:13-07:00', nodes: 574, edges: 351 },
    { at: 'not-a-date', nodes: 5, edges: 5 },
    { at: '2026-11-01T00:00:00.000Z', nodes: 'many', edges: 9 },
    null,
  ];
  const m2 = model(graphFx, censusFx, stFx, null, rows);
  assert.equal(m2.history.length, 2);
  assert.equal(m2.history[0].nodes, 574, 'sorted oldest first');
  assert.equal(m2.history[1].edges, 255);
});

test('increment 1 pieces exist: headline strip and history loader in the KB slice', () => {
  const slice = kbSlice();
  assert.match(slice, /function kbRenderHeadlines/, 'headline numbers strip renderer');
  assert.match(slice, /function kbLoadHistory/, 'growth history loader');
  assert.match(slice, /graph-history\.jsonl/, 'the history loader names its source file');
  const css = srcOf(CSS);
  assert.match(css, /\.kb-headlines/, 'headline strip styles');
  assert.match(css, /\.kb-tile-source/, 'every tile names its source');
});

test('new console copy carries no em-dash characters', () => {
  const slice = kbSlice();
  for (const name of ['kbRenderHeadlines', 'kbLoadHistory']) {
    const body = fnBody(slice, name);
    assert.ok(body.length > 0, name + ' exists');
    assert.ok(!body.includes('—'), name + ' copy must not use em-dashes');
  }
});

test('increment 2 pieces exist: lifecycle, activity board and growth chart', () => {
  const slice = kbSlice();
  assert.match(slice, /function kbRenderLifecycle/, 'data lifecycle renderer');
  assert.match(slice, /function kbRenderActivity/, 'activity monitoring renderer');
  assert.match(slice, /function kbRenderChart/, 'growth chart renderer');
  assert.match(slice, /Data Lifecycle/, 'lifecycle block title');
  assert.match(slice, /Activity Monitoring/, 'activity board title');
  assert.match(slice, /F-2288/, 'the worked example traces the real ISRC fact');
  assert.match(slice, /thing-node restructure/, 'the chart caption explains the restructure drop in its own series');
  const css = srcOf(CSS);
  assert.match(css, /\.kb-life-card/, 'lifecycle card styles');
  assert.match(css, /\.kb-chart/, 'chart styles');
});

test('increment 2 copy carries no em-dash characters', () => {
  const slice = kbSlice();
  for (const name of ['kbRenderLifecycle', 'kbRenderActivity', 'kbRenderChart', 'kbExampleSteps']) {
    const body = fnBody(slice, name);
    assert.ok(body.length > 0, name + ' exists');
    assert.ok(!body.includes('—'), name + ' copy must not use em-dashes');
  }
});

test('increment 3 pieces exist: the living circuit board and the stage drawer', () => {
  const slice = kbSlice();
  assert.match(slice, /function kbRenderCircuit/, 'circuit diagram renderer');
  assert.match(slice, /function kbOpenStage/, 'stage drawer opener');
  assert.match(slice, /function kbStageInfo/, 'stage information table');
  assert.match(slice, /function kbRenderStageDrawer/, 'stage drawer renderer');
  const css = srcOf(CSS);
  assert.match(css, /\.kb-circuit/, 'circuit styles');
  assert.match(css, /\.kb-stage-drawer/, 'drawer styles');
  assert.match(srcOf(HTML), /id="kb-stage-drawer"/, 'drawer container in the KB panel');
});

test('increment 3 copy carries no em-dash characters', () => {
  const slice = kbSlice();
  for (const name of ['kbRenderCircuit', 'kbStageInfo', 'kbRenderStageDrawer']) {
    const body = fnBody(slice, name);
    assert.ok(body.length > 0, name + ' exists');
    assert.ok(!body.includes('—'), name + ' copy must not use em-dashes');
  }
});
