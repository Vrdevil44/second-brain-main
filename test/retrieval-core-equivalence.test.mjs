import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retrieveFacts } from '../local-max/ask/v1/ask.mjs';
import * as core from '../scripts/retrieval-core.mjs';
import { makeFixtureRoot } from './helpers-retrieval-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// test/fixtures/retrieval-core-before-wave4.json was generated from the PRE-extraction ask.mjs
// (git tag audit-wave4-before) over this same fixture. Whole results are compared, debug included.
const BEFORE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'retrieval-core-before-wave4.json'), 'utf8'));

test('ask retrieveFacts on the shared core is byte-equivalent to the pre-extraction ask.mjs (keyword, vector, alias, echo/stale reserve, stub, widen)', () => {
  const root = makeFixtureRoot();
  for (const { q, o, res } of BEFORE) {
    const got = retrieveFacts(q, { root, now: '2026-11-09', ...o });
    assert.deepEqual(got, res, `query "${q}" ${JSON.stringify(o)}`);
  }
});

test('ask hit shape is frozen: {fid, snippet, score} plus optional confidence/echo/stale/window_note only', () => {
  const root = makeFixtureRoot();
  const allowed = new Set(['fid', 'snippet', 'score', 'confidence', 'echo', 'stale', 'window_note']);
  for (const q of ['chrysler bumper', 'nightly consolidate', 'insurance auto-pays']) {
    for (const h of retrieveFacts(q, { root, now: '2026-11-09' }).hits) for (const k of Object.keys(h)) assert.ok(allowed.has(k), k);
  }
});

test('retrieval-core is dependency-free: no import statements, so it cannot widen what a consumer reaches', () => {
  const src = readFileSync(join(HERE, '..', 'scripts', 'retrieval-core.mjs'), 'utf8');
  assert.equal(/^\s*import\s/m.test(src), false);
  assert.equal(/require\(|process\.|node:/.test(src.replace(/\/\/.*$/gm, '')), false);
});

test('pointer resolution: chain depth cap 3, cycles and missing targets are unresolved, inactive targets are unresolved', () => {
  const f = (fid, text, status = 'active') => ({ fid, text, status });
  const by = new Map([
    f('F-1', 'Moved: a (canonical F-2)'), f('F-2', 'Moved: b (canonical F-3)'), f('F-3', 'Moved: c (canonical F-4)'),
    f('F-4', 'Moved: d (canonical F-5)'), f('F-5', 'real content'),
    f('F-6', 'Moved: loop (canonical F-7)'), f('F-7', 'Moved: loop (canonical F-6)'),
    f('F-8', 'Moved: gone (canonical F-9)'), f('F-9', 'old', 'superseded'),
    f('F-10', 'Pointer only: lives outside the brain'),
  ].map((x) => [x.fid, x]));
  assert.equal(core.resolvePointer(by.get('F-3'), by)?.fid, 'F-5', 'two hops resolves');
  assert.equal(core.resolvePointer(by.get('F-2'), by)?.fid, 'F-5', 'three hops is the cap and still resolves');
  assert.equal(core.resolvePointer(by.get('F-1'), by), null, 'four hops exceeds the cap');
  assert.equal(core.resolvePointer(by.get('F-6'), by), null, 'cycle');
  assert.equal(core.resolvePointer(by.get('F-8'), by), null, 'superseded target');
  assert.equal(core.resolvePointer(by.get('F-10'), by), null, 'no canonical id');
});
