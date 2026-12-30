/**
 * test/window-steps.test.mjs
 *
 * Phase 7, task T7.4 — coordinator QA, written BEFORE the build; the
 * builder may not edit this file.
 *
 * The law (breakdown T7.4): when the outward window runs, the activity
 * view shows WHERE it is searching, WHAT it is fetching, and WHICH
 * claims are in progress — a live run is watchable step by step.
 *
 * Mechanism found by the coordinator (read-only): scripts/
 * window-pull.mjs runs the queue sequentially and appends one log row
 * per finished item (.brain/window-pulls.jsonl); nothing is emitted
 * while a run is in flight, and backend/window-block.mjs can only show
 * completed pulls. This suite pins the step stream:
 *  - runWindowPull emits ordered steps (open → searching → fetching →
 *    claims → done → close) through an injectable onStep sink, with a
 *    default sink appending to .brain/window-steps.jsonl (never on a
 *    dry run);
 *  - buildWindowBlock surfaces the steps and reads a run in flight
 *    (open with no close, fresh) as state 'active' — but never
 *    overrides the owner's OFF;
 *  - the portal panel model carries the steps and the renderer draws
 *    them (the panel markup already exists; the list is built by
 *    app.js, no index.html change);
 *  - the backend reads the steps artefact and feeds the block.
 *
 * All fetches are test doubles. The owner's switch is never touched:
 * every fixture lives in a temp root.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildWindowBlock } from '../backend/window-block.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

let windowPull;
test.before(async () => { windowPull = await import('../scripts/window-pull.mjs'); });

const demandRow = (over = {}) => ({
  id: 'D-0001', kind: 'research', statement: 'Paris France', rationale: 'test rationale',
  ev: [], class: 'general', asks_him: false, budget_usd: 1, spent_usd: 0,
  status: 'approved', source: 'max', created_at: '2025-01-10T10:00:00Z',
  history: [{ state: 'approved', at: '2025-01-10T10:00:00Z', note: 'test' }], ...over,
});

function writeDemands(root, rows) {
  const dir = join(root, 'core');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'demands.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
}

const wikiStub = async () => ({
  ok: true,
  text: async () => JSON.stringify(['Paris', ['Paris'], ['Capital of France'], ['https://en.wikipedia.org/wiki/Paris']]),
});

// ---------- the step stream -------------------------------------------------------

test('runWindowPull emits the full step sequence for a pulled item, in order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wsteps-'));
  writeDemands(root, [demandRow()]);
  const steps = [];
  const result = await windowPull.runWindowPull({
    root, fetch: wikiStub, now: new Date('2025-01-15T10:00:00Z'), limit: 5,
    sleep: async () => {}, onStep: (s) => steps.push(s),
  });
  assert.equal(result.outcome, 'pulled');
  const kinds = steps.map((s) => s.step);
  assert.deepEqual(kinds, ['open', 'searching', 'fetching', 'claims', 'done', 'close'],
    'a watchable run: open, searching, fetching, claims, done, close — got ' + kinds.join(','));
  const searching = steps.find((s) => s.step === 'searching');
  assert.equal(searching.domain, 'en.wikipedia.org', 'searching names where it is searching');
  assert.match(searching.detail, /Paris/, 'searching carries the query it derived');
  const fetching = steps.find((s) => s.step === 'fetching');
  assert.equal(fetching.domain, 'en.wikipedia.org', 'fetching names what it is fetching from');
  const claims = steps.find((s) => s.step === 'claims');
  assert.match(claims.detail, /1/, 'claims reports how many claims are in progress');
  const done = steps.find((s) => s.step === 'done');
  assert.equal(done.detail, 'pulled');
  for (const s of steps) assert.ok(typeof s.ts === 'string' && !Number.isNaN(Date.parse(s.ts)), 'every step is timestamped');
});

test('default sink: steps land in .brain/window-steps.jsonl; a dry run writes none', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wsteps-'));
  writeDemands(root, [demandRow()]);
  await windowPull.runWindowPull({ root, fetch: wikiStub, now: new Date('2025-01-15T10:00:00Z'), limit: 5, sleep: async () => {} });
  const p = join(root, '.brain', 'window-steps.jsonl');
  assert.ok(existsSync(p), 'the steps artefact exists after a real run');
  const rows = readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows[0].step, 'open');
  assert.equal(rows[rows.length - 1].step, 'close');

  const root2 = mkdtempSync(join(tmpdir(), 'wsteps-'));
  writeDemands(root2, [demandRow()]);
  await windowPull.runWindowPull({ root: root2, fetch: wikiStub, now: new Date('2025-01-15T10:00:00Z'), limit: 5, dryRun: true, sleep: async () => {} });
  assert.ok(!existsSync(join(root2, '.brain', 'window-steps.jsonl')), 'a dry run writes no steps artefact');
});

// ---------- the window block surfaces steps ----------------------------------------

const stepRow = (over = {}) => ({ ts: '2026-11-21T05:00:00Z', step: 'searching', itemRef: 'Q-1', domain: 'en.wikipedia.org', detail: 'Paris France', ...over });
const NOW = Date.parse('2026-11-21T05:05:00Z');

test('buildWindowBlock maps steps (newest last, capped at 8) with source and detail', () => {
  const steps = Array.from({ length: 10 }, (_, i) => stepRow({ ts: `2026-11-21T05:0${i}:00Z`, step: 'fetching', detail: 'd' + i }));
  const b = buildWindowBlock({ enabled: true, pulls: [], questions: [], steps, now: NOW });
  assert.equal(b.steps.length, 8, 'steps capped at 8');
  assert.equal(b.steps[b.steps.length - 1].detail, 'd9', 'the freshest step is last (reading order = run order)');
  assert.equal(b.steps[0].source, 'en.wikipedia.org');
  assert.equal(b.steps[0].step, 'fetching');
  assert.ok(typeof b.steps[0].at === 'string' && b.steps[0].at.startsWith('2026-11-21'), 'step carries its time');
});

test('a run in flight reads as active with a watch-it why; the owner OFF still wins', () => {
  const steps = [stepRow({ step: 'open', ts: '2026-11-21T05:04:30Z', detail: '3' }), stepRow({ ts: '2026-11-21T05:04:45Z' })];
  const live = buildWindowBlock({ enabled: true, pulls: [], questions: [], steps, now: NOW });
  assert.equal(live.state, 'active', 'an open run with no close yet is active');
  assert.match(live.why, /running now/i, 'the why says a run is in flight');
  const off = buildWindowBlock({ enabled: false, pulls: [], questions: [], steps, now: NOW });
  assert.equal(off.state, 'off', 'the owner switch OFF is never overridden by an in-flight run');
  const closed = buildWindowBlock({ enabled: true, pulls: [], questions: [], steps: [...steps, stepRow({ step: 'close', ts: '2026-11-21T05:04:59Z', detail: 'pulled' })], now: NOW });
  assert.notEqual(closed.why, live.why, 'once closed, the running-now why is gone');
});

// ---------- portal + server wiring --------------------------------------------------

test('portal: the outward panel model carries steps and the renderer draws them', () => {
  const APP = readFileSync(join(repoRoot, 'portal', 'app.js'), 'utf8');
  const m = APP.match(/function outwardPanelModel\(win\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'outwardPanelModel is defined');
  assert.ok(m[0].includes('steps'), 'the panel model passes the steps through');
  assert.ok(APP.includes('outward-steps'), 'the renderer draws a steps list into the existing panel');
});

test('server: the backend reads the steps artefact and feeds the window block', () => {
  const server = readFileSync(join(repoRoot, 'backend', 'server.mjs'), 'utf8');
  assert.ok(server.includes('window-steps.jsonl'), 'server reads the steps artefact');
  assert.ok(/buildWindowBlock\(\{[^}]*steps/.test(server), 'server passes steps into buildWindowBlock');
});
