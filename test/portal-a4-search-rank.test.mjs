/**
 * test/portal-a4-search-rank.test.mjs
 *
 * A4 portal search ranking (Audit Fix Program 2026-10-26): current
 * facts rank above the brain's own echo entries, which rank above
 * superseded facts — in universe searchNodes AND in the app.js
 * merged (alias-expanded) results. Demotion, never removal.
 * Static-contract + extracted-helper style like the R3 suite.
 * Written by Max BEFORE the build (QA separation); the builder
 * may not edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

function loadHelper(src, fname, fileLabel) {
  const start = src.indexOf(`function ${fname}(`);
  assert.ok(start >= 0, `${fileLabel} defines ${fname}`);
  const end = src.indexOf('\n}\n', start);
  assert.ok(end > start, `${fname} is a top-level function ending at column 0`);
  return new Function(`${src.slice(start, end + 3)}; return ${fname};`)();
}

for (const [src, label] of [[APP, 'app.js'], [UNI, 'universe.js']]) {
  test(`A4 rank rule in ${label}: current 0, echo 1, superseded 2`, () => {
    const rankOf = loadHelper(src, 'searchRankOf', label);
    assert.equal(rankOf({ status: 'active', name: 'Car bumper' }), 0);
    assert.equal(rankOf({ status: '', name: 'Plain node' }), 0);
    assert.equal(rankOf({}), 0);
    assert.equal(rankOf({ status: 'active', name: '[total-echo — run output] Mesh echo' }), 1);
    assert.equal(rankOf({ status: 'active', label: '[total-echo — run output] Mesh echo' }), 1);
    assert.equal(rankOf({ status: 'superseded', name: 'Old car fact' }), 2);
    assert.equal(rankOf({ status: 'superseded', name: '[total-echo — run output] Old echo' }), 2);
  });
}

test('A4 universe searchNodes sorts by rank before score', () => {
  const start = UNI.indexOf('searchNodes: (q) => {');
  assert.ok(start >= 0, 'searchNodes exists');
  const body = UNI.slice(start, start + 2400);
  assert.ok(body.includes('searchRankOf('), 'searchNodes uses searchRankOf');
  assert.ok(/sort\(/.test(body), 'searchNodes sorts');
  assert.ok(body.includes('slice(0, 20)'), 'cap stays 20 (demotion, not removal)');
});

test('A4 app.js expandedSearch re-sorts merged nodes by rank before slicing', () => {
  const start = APP.indexOf('function expandedSearch(');
  assert.ok(start >= 0, 'expandedSearch exists');
  const body = APP.slice(start, start + 2600);
  assert.ok(body.includes('searchRankOf('), 'expandedSearch re-sorts via searchRankOf');
  assert.ok(body.includes('slice(0, 20)'), 'merged cap stays 20');
});

test('A4 merge behaviour: a current fact from a later variant beats a superseded one from an earlier variant', () => {
  const rankOf = loadHelper(APP, 'searchRankOf', 'app.js');
  const vStart = APP.indexOf('function expandQueryVariants(');
  const vEnd = APP.indexOf('\n}\n', vStart);
  const variantsSrc = APP.slice(vStart, vEnd + 3);
  const sStart = APP.indexOf('function expandedSearch(');
  assert.ok(sStart >= 0, 'expandedSearch exists');
  // expandedSearch lives inside the app IIFE (indented), so extract by
  // brace matching from its opening brace instead of a column-0 close.
  const openBrace = APP.indexOf('{', sStart);
  let depth = 0, sEnd = -1;
  for (let i = openBrace; i < APP.length; i++) {
    if (APP[i] === '{') depth++;
    else if (APP[i] === '}') { depth--; if (depth === 0) { sEnd = i; break; } }
  }
  assert.ok(sEnd > sStart, 'expandedSearch is extractable by brace matching');
  const searchSrc = APP.slice(sStart, sEnd + 1);
  const graphData = {
    nodes: [
      { id: 'F-OLD', label: 'Car colour was red', status: 'superseded' },
      { id: 'F-NEW', label: 'Car colour is blue', status: 'active' },
    ],
  };
  const U = {
    searchNodes: (v) => (v === 'red' ? [{ id: 'F-OLD', label: 'Car colour was red', score: 3 }] : [{ id: 'F-NEW', label: 'Car colour is blue', score: 3 }]),
    searchRelations: () => [],
  };
  const factory = new Function('window', 'aliasGroups', 'graphData', 'searchRankOf',
    `${variantsSrc}\n${searchSrc}; return expandedSearch;`);
  const expandedSearch = factory({ BrainUniverse: U }, [['red', 'blue']], graphData, rankOf);
  const out = expandedSearch('red');
  assert.equal(out.nodes[0].id, 'F-NEW', 'current fact must lead the merged results');
  assert.equal(out.nodes[1].id, 'F-OLD', 'superseded fact still appears, below (demotion, not removal)');
});
