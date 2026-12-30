/**
 * test/portal-header-live-facts.test.mjs
 *
 * Phase A item 4 (count convergence, audit 2026-11-13 family), remaining
 * step: the portal header meta line (renderGraphMeta) shows
 * faceCounts(graphData).facts — facts inside things, 1,419 — while the
 * Knowledge Base dashboard shows the paired census facts.live — 1,601 live
 * facts. The owner decided the header must show the same 1,601 live facts
 * as the KB ("Header bhi KB jaisa 1,601 live facts dikhaye"), and the
 * general rule is one number everywhere. Fix: renderGraphMeta() uses
 * pairedCensus.facts.live (labelled "live facts") when a paired census
 * exists and falls back to faceCounts facts (labelled "facts") when none;
 * loadCensus() calls renderGraphMeta() after the census arrives so the
 * header updates without waiting for a converge.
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

const meta = sliceOf(APP, 'function renderGraphMeta()', 'let graph2dBuilt = false;');
const census = sliceOf(APP, 'async function loadCensus(graphText)', 'function withCensusFacts');

test('renderGraphMeta reads the paired census live count when one exists', () => {
  assert.ok(meta.includes('pairedCensus'), 'renderGraphMeta must reference pairedCensus');
  assert.match(meta, /pairedCensus\.facts\.live/, 'renderGraphMeta must read pairedCensus.facts.live');
});

test('renderGraphMeta labels the census-backed number "live facts"', () => {
  assert.match(meta, /'live facts'|"live facts"/, 'renderGraphMeta must label census facts as "live facts"');
});

test('loadCensus re-renders the header after the census is set', () => {
  assert.ok(census.includes('renderGraphMeta()'), 'loadCensus must call renderGraphMeta()');
  const renderIdx = census.indexOf('renderGraphMeta()');
  const lastAssignIdx = census.lastIndexOf('pairedCensus =');
  assert.ok(lastAssignIdx !== -1, 'loadCensus must assign pairedCensus');
  assert.ok(renderIdx > lastAssignIdx, 'renderGraphMeta() must come after the last pairedCensus assignment');
});

test('renderGraphMeta falls back to faceCounts facts when no paired census', () => {
  assert.ok(meta.includes('faceCounts'), 'renderGraphMeta must still reference faceCounts for the fallback');
  assert.match(meta, /fc\.facts/, 'renderGraphMeta must still read fc.facts on the fallback path');
  assert.match(meta, /' facts'|" facts"/, 'renderGraphMeta must label fallback facts as "facts"');
});

test('renderGraphMeta reads the count fresh at render time', () => {
  for (const stale of ['cachedCounts', 'lastCounts', 'staleCounts', 'cachedFacts', 'lastFacts']) {
    assert.ok(!meta.includes(stale), `renderGraphMeta must not reference ${stale}`);
  }
});
