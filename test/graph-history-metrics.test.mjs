// graph-history-metrics.test.mjs — the capture-recorded metrics block
// (KB visual upgrade, 2026-11-16). Each nightly capture also records
// the headline numbers of that moment (census facts, inbox, last
// merge, open questions, and — when a staged live state carries them —
// asks today and semantic rows) as an optional `metrics` object on the
// history row, so every Knowledge Base tile can grow a real series.
// Rules: known keys only, non-negative integers only, a missing or
// malformed source omits only its own keys, and metrics never fail a
// capture. Written fail-first against scripts/graph-history.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gh from '../scripts/graph-history.mjs';

const BLOB = 'a'.repeat(40);
const baseArgs = (metrics) => ({
  beat: 110, at: '2026-11-16T12:00:00.000Z',
  diff: { born_nodes: [], born_edges: [], died_nodes: [] },
  counts: { nodes: 3, edges: 1 }, graphBlob: BLOB, metrics,
});

test('makeRow: metrics are sanitised to the known keys with real counts only', () => {
  const row = gh.makeRow(baseArgs({ facts_total: 100, inbox: 3, bogus: 1, facts_live: -2, merged_last: 1.5, asks_today: '9' }));
  assert.deepEqual(row.metrics, { facts_total: 100, inbox: 3 },
    'unknown keys, negatives, fractions and strings are dropped');
  assert.equal(gh.validateRow(row).ok, true, 'the sanitised row validates');
});

test('makeRow: no metrics in, no metrics key out (old rows stay byte-compatible)', () => {
  const row = gh.makeRow(baseArgs(undefined));
  assert.equal('metrics' in row, false);
  const allBad = gh.makeRow(baseArgs({ nope: 1, inbox: -1 }));
  assert.equal('metrics' in allBad, false, 'a block with nothing real in it is omitted entirely');
});

test('validateRow: a malformed metrics block refuses the row', () => {
  const good = gh.makeRow(baseArgs({ facts_total: 100, open_questions: 0 }));
  assert.equal(gh.validateRow(good).ok, true, 'a valid metrics block passes (zero is a real count)');
  assert.equal(gh.validateRow({ ...good, metrics: {} }).ok, true, 'an empty block is tolerated');
  for (const bad of [{ inbox: -1 }, { inbox: 1.5 }, { nope: 3 }, { inbox: '7' }]) {
    assert.equal(gh.validateRow({ ...good, metrics: bad }).ok, false,
      'refused: ' + JSON.stringify(bad));
  }
  assert.equal(gh.validateRow({ ...good, metrics: [1, 2] }).ok, false, 'an array is not a metrics block');
});

// ---------- runCapture against a scratch repo ----------

function scratchRepo() {
  const root = mkdtempSync(join(tmpdir(), 'gh-metrics-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
  mkdirSync(join(root, 'portal'), { recursive: true });
  mkdirSync(join(root, '.brain'), { recursive: true });
  return { root, git };
}

const graphJson = (nodes, edges) => JSON.stringify({ nodes, edges });
const node = (id, nFacts) => ({ id, facts: Array.from({ length: nFacts }, (_, i) => id + ':' + i) });

function captureWith(extraFiles) {
  const { root, git } = scratchRepo();
  const gA = graphJson([node('F-0001', 2), node('F-0002', 1)], []);
  writeFileSync(join(root, 'portal', 'graph.json'), gA);
  git('add', '.'); git('commit', '-qm', 'graph A');
  const gB = graphJson(
    [node('F-0001', 2), node('F-0002', 1), node('F-0003', 0)],
    [{ source: 'F-0001', target: 'F-0003', type: 'REL' }]);
  writeFileSync(join(root, 'portal', 'graph.json'), gB);
  for (const [rel, content] of Object.entries(extraFiles)) {
    writeFileSync(join(root, rel), content);
  }
  const prev = process.env.BRAIN_NOW;
  process.env.BRAIN_NOW = '2026-11-16T12:00:00.000Z';
  try {
    return { root, res: gh.runCapture({ root }) };
  } finally {
    if (prev === undefined) delete process.env.BRAIN_NOW; else process.env.BRAIN_NOW = prev;
  }
}

test('runCapture: metrics are recorded from every staged source at capture time', () => {
  const { root, res } = captureWith({
    'portal/live-state.json': JSON.stringify({ beat: 110, inbox: 7 }),
    'portal/census.json': JSON.stringify({ facts: { total: 100, live: 80 } }),
    '.brain/last-merge.json': JSON.stringify({ merged: 11 }),
    '.brain/core-state.json': JSON.stringify({ open_questions: ['q1', 'q2', 'q3'] }),
  });
  assert.equal(res.outcome, 'captured');
  assert.deepEqual(res.row.metrics, {
    facts_total: 100, facts_live: 80, inbox: 7, merged_last: 11, open_questions: 3,
  });
  const line = readFileSync(join(root, 'portal', 'graph-history.jsonl'), 'utf8').trim();
  const written = JSON.parse(line);
  assert.deepEqual(written.metrics, res.row.metrics, 'the metrics land in the written log line');
  assert.equal(gh.validateRow(written).ok, true, 'the written row validates');
});

test('runCapture: asks and semantic rows are recorded when a staged live state carries health', () => {
  const { res } = captureWith({
    'portal/live-state.json': JSON.stringify({
      beat: 110, inbox: 2, health: { ask: { today: 4 }, semantic: { rows: 2380, facts: 1376 } },
    }),
  });
  assert.equal(res.outcome, 'captured');
  assert.deepEqual(res.row.metrics, { inbox: 2, asks_today: 4, semantic_rows: 2380 },
    'only the sources present contribute keys');
});

test('runCapture: malformed sources omit their keys and never fail the capture', () => {
  const { root, res } = captureWith({
    'portal/live-state.json': JSON.stringify({ beat: 110 }),
    'portal/census.json': '{not json',
    '.brain/last-merge.json': JSON.stringify({ merged: 'eleven' }),
  });
  assert.equal(res.outcome, 'captured', 'the capture itself still lands');
  assert.equal('metrics' in res.row, false, 'nothing real was readable, so no metrics block is written');
  assert.ok(existsSync(join(root, 'portal', 'graph-history.jsonl')), 'the row was appended');
});
