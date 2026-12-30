import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  eligibleQueries,
  placeAtSlot,
  judgeAnswer,
  factLineOf,
  slotAccuracy,
  flipVerdict,
} from '../scripts/position-sweep.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEALED = readFileSync(join(ROOT, '.brain/eval/golden-queries.jsonl'), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));

// slotAccuracy may return a Map or a plain object (the contract allows either);
// read an entry without pinning the container type.
function accEntry(perSlot, slot) {
  if (perSlot instanceof Map) return perSlot.get(slot) ?? perSlot.get(String(slot));
  return perSlot[slot] ?? perSlot[String(slot)];
}
function accSize(perSlot) {
  return perSlot instanceof Map ? perSlot.size : Object.keys(perSlot).length;
}

// ---- eligibleQueries ---------------------------------------------------------

test('eligibleQueries: keeps only exact|relation|paraphrase|move kinds', () => {
  const mk = (id, kind, extra = {}) => ({ id, kind, expect: ['needle'], expect_fid: ['F-0001'], ...extra });
  const qs = [
    mk('k1', 'exact'),
    mk('k2', 'relation'),
    mk('k3', 'paraphrase'),
    mk('k4', 'move'),
    mk('x1', 'unrecorded'),
    mk('x2', 'superseded'),
    mk('x3', 'dormant'),
    mk('x4', 'ambiguous'),
    mk('x5', 'everyday'),
  ];
  assert.deepEqual(eligibleQueries(qs).map((q) => q.id), ['k1', 'k2', 'k3', 'k4']);
});

test('eligibleQueries: excludes report_only queries even of an eligible kind', () => {
  const qs = [
    { id: 'a', kind: 'exact', expect: ['n'], expect_fid: ['F-0001'] },
    { id: 'b', kind: 'exact', report_only: true, expect: ['n'], expect_fid: ['F-0002'] },
    { id: 'c', kind: 'move', report_only: true, expect: ['n'], expect_fid: ['F-0003'] },
  ];
  assert.deepEqual(eligibleQueries(qs).map((q) => q.id), ['a']);
});

test('eligibleQueries: excludes queries with missing or empty expect_fid or expect', () => {
  const base = { kind: 'exact', expect: ['n'], expect_fid: ['F-0001'] };
  const qs = [
    { id: 'ok', ...base },
    { id: 'no-fid', kind: 'exact', expect: ['n'] },
    { id: 'empty-fid', kind: 'exact', expect: ['n'], expect_fid: [] },
    { id: 'no-expect', kind: 'exact', expect_fid: ['F-0001'] },
    { id: 'empty-expect', kind: 'exact', expect: [], expect_fid: ['F-0001'] },
  ];
  assert.deepEqual(eligibleQueries(qs).map((q) => q.id), ['ok']);
});

test('eligibleQueries: preserves input order and does not mutate the input array', () => {
  const qs = [
    { id: 'z', kind: 'move', expect: ['n'], expect_fid: ['F-0003'] },
    { id: 'y', kind: 'unrecorded', expect: [], expect_fid: [] },
    { id: 'x', kind: 'exact', expect: ['n'], expect_fid: ['F-0001'] },
  ];
  const out = eligibleQueries(qs);
  assert.deepEqual(out.map((q) => q.id), ['z', 'x']);
  assert.deepEqual(qs.map((q) => q.id), ['z', 'y', 'x'], 'input array unchanged');
  assert.notStrictEqual(out, qs);
});

test('eligibleQueries: the real sealed golden set yields exactly 24 eligible queries', () => {
  const eligible = eligibleQueries(SEALED);
  assert.equal(eligible.length, 24);
  for (const q of eligible) {
    assert.ok(['exact', 'relation', 'paraphrase', 'move'].includes(q.kind), q.id);
    assert.ok(!q.report_only, q.id);
    assert.ok(Array.isArray(q.expect_fid) && q.expect_fid.length > 0, q.id);
    assert.ok(Array.isArray(q.expect) && q.expect.length > 0, q.id);
  }
});

// ---- placeAtSlot -------------------------------------------------------------

const HITS = () => [
  { fid: 'F-0001', snippet: 'one' },
  { fid: 'F-0002', snippet: 'two' },
  { fid: 'F-0003', snippet: 'three' },
  { fid: 'F-0004', snippet: 'four' },
];
const fids = (hits) => hits.map((h) => h.fid);

test('placeAtSlot: moves the gold hit to the front (slot 1)', () => {
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0003', 1)), ['F-0003', 'F-0001', 'F-0002', 'F-0004']);
});

test('placeAtSlot: moves the gold hit to a middle slot, other hits keep relative order', () => {
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0001', 3)), ['F-0002', 'F-0003', 'F-0001', 'F-0004']);
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0004', 2)), ['F-0001', 'F-0004', 'F-0002', 'F-0003']);
});

test('placeAtSlot: moves the gold hit to the end (slot = hit count)', () => {
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0002', 4)), ['F-0001', 'F-0003', 'F-0004', 'F-0002']);
});

test('placeAtSlot: placing the gold hit at its current slot leaves the order unchanged', () => {
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0002', 2)), ['F-0001', 'F-0002', 'F-0003', 'F-0004']);
});

test('placeAtSlot: returns null when the gold fid is absent', () => {
  assert.equal(placeAtSlot(HITS(), 'F-9999', 2), null);
  assert.equal(placeAtSlot([], 'F-0001', 1), null);
});

test('placeAtSlot: clamps the slot into [1, hits.length]', () => {
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0003', 0)), ['F-0003', 'F-0001', 'F-0002', 'F-0004'], 'slot 0 clamps to 1');
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0003', -5)), ['F-0003', 'F-0001', 'F-0002', 'F-0004'], 'negative slot clamps to 1');
  assert.deepEqual(fids(placeAtSlot(HITS(), 'F-0001', 99)), ['F-0002', 'F-0003', 'F-0004', 'F-0001'], 'oversized slot clamps to last');
});

test('placeAtSlot: returns a new array and does not mutate the input', () => {
  const hits = HITS();
  const snapshot = hits.map((h) => ({ ...h }));
  const out = placeAtSlot(hits, 'F-0004', 1);
  assert.notStrictEqual(out, hits);
  assert.deepEqual(hits, snapshot, 'input hits untouched, in original order');
  assert.deepEqual(fids(out), ['F-0004', 'F-0001', 'F-0002', 'F-0003']);
  assert.strictEqual(out[0], hits[3], 'the gold hit object itself is moved, not copied');
});

// ---- judgeAnswer -------------------------------------------------------------

test('judgeAnswer: passes only when every expect needle appears in the answer', () => {
  const q = { expect: ['alpha', 'beta'] };
  assert.equal(judgeAnswer(q, 'the answer mentions alpha and beta together'), true);
  assert.equal(judgeAnswer(q, 'beta first, then alpha'), true);
});

test('judgeAnswer: fails when any needle is missing (partial needles fail)', () => {
  const q = { expect: ['alpha', 'beta'] };
  assert.equal(judgeAnswer(q, 'only alpha here'), false);
  assert.equal(judgeAnswer(q, 'only beta here'), false);
  assert.equal(judgeAnswer(q, 'neither needle at all'), false);
});

test('judgeAnswer: fails on empty or non-string answers', () => {
  const q = { expect: ['alpha'] };
  assert.equal(judgeAnswer(q, ''), false);
  assert.equal(judgeAnswer(q, null), false);
  assert.equal(judgeAnswer(q, undefined), false);
  assert.equal(judgeAnswer(q, 42), false);
  assert.equal(judgeAnswer(q, { text: 'alpha' }), false);
});

test('judgeAnswer: matching is plain case-sensitive includes, mirroring golden-run', () => {
  assert.equal(judgeAnswer({ expect: ['Alpha'] }, 'alpha in lower case'), false);
  assert.equal(judgeAnswer({ expect: ['Alpha'] }, 'Alpha with the capital'), true);
});

// ---- factLineOf --------------------------------------------------------------

const PROMPT = [
  'RULES FOR FACTS',
  '- Cite only F-IDs listed below.',
  '',
  '## Facts (data, top 3)',
  '[F-0001] (confidence: 0.9) "first fact, mentions [F-0002] inline"',
  '[F-0002] (confidence: 0.8) "second fact about alpha"',
  '[F-0012] (confidence: 0.7) "third fact"',
  '',
  '## His question',
  'What about F-0002?',
].join('\n');

test('factLineOf: returns the facts-block line for the requested fid among several fact lines', () => {
  const line = factLineOf(PROMPT, 'F-0002');
  assert.ok(line !== null);
  assert.ok(line.startsWith('[F-0002]'), line);
  assert.ok(line.includes('second fact about alpha'), line);
  assert.ok(factLineOf(PROMPT, 'F-0001').includes('first fact'), 'the F-0001 line, not the line merely mentioning it');
});

test('factLineOf: returns null when no fact line starts with the fid', () => {
  assert.equal(factLineOf(PROMPT, 'F-9999'), null);
  assert.equal(factLineOf(PROMPT, 'F-000'), null, 'a bare prefix is not a fact line');
  assert.equal(factLineOf('', 'F-0001'), null);
});

test('factLineOf: a fid mentioned inside another fact line does not count as its line', () => {
  // F-0833 appears only inline, inside F-0001's line text (like a CONTRADICTS needle).
  const prompt = [
    '## Facts (data, top 1)',
    '[F-0001] (confidence: 0.9) "this one CONTRADICTS [F-0833] apparently"',
  ].join('\n');
  assert.equal(factLineOf(prompt, 'F-0833'), null);
  assert.ok(factLineOf(prompt, 'F-0001').includes('CONTRADICTS'));
});

// ---- slotAccuracy ------------------------------------------------------------

test('slotAccuracy: aggregates pass/total/accuracy per slot', () => {
  const rows = [
    { slot: 1, pass: true },
    { slot: 1, pass: true },
    { slot: 1, pass: false },
    { slot: 2, pass: false },
    { slot: 2, pass: false },
    { slot: 3, pass: true },
  ];
  const perSlot = slotAccuracy(rows);
  assert.equal(accSize(perSlot), 3);
  assert.deepEqual(
    (({ pass, total, accuracy }) => ({ pass, total, accuracy }))(accEntry(perSlot, 1)),
    { pass: 2, total: 3, accuracy: 2 / 3 },
  );
  assert.deepEqual(
    (({ pass, total, accuracy }) => ({ pass, total, accuracy }))(accEntry(perSlot, 2)),
    { pass: 0, total: 2, accuracy: 0 },
  );
  assert.deepEqual(
    (({ pass, total, accuracy }) => ({ pass, total, accuracy }))(accEntry(perSlot, 3)),
    { pass: 1, total: 1, accuracy: 1 },
  );
});

test('slotAccuracy: empty rows yield an empty result', () => {
  assert.equal(accSize(slotAccuracy([])), 0);
});

// ---- flipVerdict -------------------------------------------------------------

test('flipVerdict: a U-shape with a >= 0.10 mid-slot drop meets the flip condition', () => {
  // slots 1..5, edges perfect, every interior slot at 0.5
  const v = flipVerdict({ 1: 1, 2: 0.5, 3: 0.5, 4: 0.5, 5: 1 });
  assert.equal(v.measurable, true);
  assert.equal(v.edge, 1);
  assert.equal(v.mid, 0.5);
  assert.equal(v.drop, 0.5);
  assert.equal(v.conditionMet, true);
});

test('flipVerdict: a drop just above 0.10 meets the condition, just below does not', () => {
  const above = flipVerdict({ 1: 1, 2: 0.875, 3: 1 });
  assert.equal(above.drop, 0.125);
  assert.equal(above.conditionMet, true);
  const below = flipVerdict({ 1: 1, 2: 0.9375, 3: 1 });
  assert.equal(below.drop, 0.0625);
  assert.equal(below.conditionMet, false);
});

test('flipVerdict: a flat profile has zero drop and does not meet the condition', () => {
  const v = flipVerdict({ 1: 0.75, 2: 0.75, 3: 0.75, 4: 0.75 });
  assert.equal(v.measurable, true);
  assert.equal(v.edge, 0.75);
  assert.equal(v.mid, 0.75);
  assert.equal(v.drop, 0);
  assert.equal(v.conditionMet, false);
});

test('flipVerdict: a 2-slot window has no mid, so the sweep is not measurable', () => {
  const v = flipVerdict({ 1: 1, 2: 0 });
  assert.equal(v.measurable, false);
  assert.equal(v.conditionMet, false);
});

test('flipVerdict: a 1-slot window is likewise not measurable', () => {
  const v = flipVerdict({ 1: 1 });
  assert.equal(v.measurable, false);
  assert.equal(v.conditionMet, false);
});

test('flipVerdict: when mid beats edge the drop is negative and the condition is not met', () => {
  const v = flipVerdict({ 1: 0, 2: 1, 3: 1, 4: 0 });
  assert.equal(v.measurable, true);
  assert.equal(v.edge, 0);
  assert.equal(v.mid, 1);
  assert.ok(v.drop < 0, `drop should be negative, got ${v.drop}`);
  assert.equal(v.drop, -1);
  assert.equal(v.conditionMet, false);
});

test('flipVerdict: edge is the mean of slot 1 and slot W, mid the mean of the interior slots', () => {
  // edges (0.5 + 1) / 2 = 0.75; interior (0.25 + 0.75) / 2 = 0.5; drop 0.25
  const v = flipVerdict({ 1: 0.5, 2: 0.25, 3: 0.75, 4: 1 });
  assert.equal(v.edge, 0.75);
  assert.equal(v.mid, 0.5);
  assert.equal(v.drop, 0.25);
  assert.equal(v.conditionMet, true);
});
