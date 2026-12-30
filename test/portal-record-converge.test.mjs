/**
 * test/portal-record-converge.test.mjs
 *
 * Phase A item 4 (count convergence, audit 2026-11-13 family): the Record
 * card ('The record', renderRecordCard) renders once from loadCensus()
 * with the baked graph.json count. When the live backend delivers a newer
 * graph, convergeGraph() swaps graphData (resync path) or applies a delta
 * and calls renderGraphMeta() — the header meta line re-renders (255
 * relations) — but renderRecordCard() is never called again, so the Record
 * card keeps the baked graph's count (254). The KB dashboard re-renders on
 * every live-state beat, so it stays current; the Record card is the odd
 * one out. Fix: call renderRecordCard() in convergeGraph() after the graph
 * changes. Census facts (total/live/superseded/dormant) stay valid across
 * a converge; only nodes/relations refresh from loadedGraphCounts().
 *
 * Drafted by the Claude API seat (Haiku), reviewed by Max. Written BEFORE
 * the build; the builder may not edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end, a === -1 ? 0 : a);
  assert.ok(a !== -1 && b > a, `slice markers present: ${begin} -> ${end}`);
  return src.slice(a, b);
}

const converge = sliceOf(APP, 'async function convergeGraph(', 'async function loadLiveStateLive()');
const record = sliceOf(APP, 'function renderRecordCard()', 'async function loadLiveState()');

test('convergeGraph re-renders the Record card after the graph changes', () => {
  assert.ok(converge.includes('renderRecordCard()'), 'convergeGraph must call renderRecordCard()');
});

test('the Record re-render sits with the header re-render on the shared tail', () => {
  // Both paths (resync swap and delta apply) flow through the shared
  // renderGraphMeta() line, so a renderRecordCard() call after it is
  // reached by both.
  const metaIdx = converge.indexOf('renderGraphMeta()');
  const recordIdx = converge.indexOf('renderRecordCard()');
  assert.ok(metaIdx !== -1, 'convergeGraph must call renderGraphMeta()');
  assert.ok(recordIdx !== -1, 'convergeGraph must call renderRecordCard()');
  assert.ok(recordIdx > metaIdx, 'renderRecordCard() must appear after renderGraphMeta()');
});

test('renderRecordCard reads fresh counts at render time', () => {
  assert.ok(record.includes('loadedGraphCounts()'), 'renderRecordCard must call loadedGraphCounts()');
  for (const stale of ['cachedCounts', 'lastCounts', 'staleCounts', 'cachedEdges', 'lastEdges']) {
    assert.ok(!record.includes(stale), `renderRecordCard must not reference ${stale}`);
  }
});

test('the Record Relations row uses the one graph source', () => {
  assert.ok(record.includes("['Relations', g.edges]"), 'Relations row reads g.edges');
  assert.ok(record.includes("['Nodes', g.nodes]"), 'Nodes row reads g.nodes');
  assert.ok(record.includes('const g = loadedGraphCounts()'), 'g comes from loadedGraphCounts()');
});

test('the header meta line still re-renders on converge (no regression)', () => {
  assert.ok(converge.includes('renderGraphMeta()'), 'convergeGraph must still call renderGraphMeta()');
});
