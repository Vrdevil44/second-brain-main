// seat-budget.test.mjs — fail-first tests for scripts/seat-budget.mjs
// (Phase D, d4: the learn-budget split enforced in code). Drafted by the
// non-builder Claude API seat; pinned by the lane coordinator.
//
// Contract pinned here:
// - The 30/day Claude-seat cap splits 5 ask / 15 nightly / 10 self-work.
//   SEAT_TOTAL must equal the ask bundle's ASK_LIMITS.seatDailyCap (asserted
//   against the real bundle below) and the split must sum to it.
// - seatDecision is pure. Legacy rows (no cat) and rows with an unrecognised
//   cat count toward the total only. Refusal order: unknown-category,
//   total-cap, bucket-cap, then signal rules.
// - Research rule (hard): 'self_confidence' is never a verifier signal —
//   escalation requires citation_check / self_consistency / sufficiency /
//   quality_gate / scheduled, and the ask bucket spends only on
//   'owner_request'. Automated cats accept any VERIFIER_SIGNALS member.
// Wiring (built with this module, verified in the ask-drift and runtime
// suites): the ask path's cap check delegates to seatDecision with
// cat 'ask' + signal 'owner_request' and tags its ledger rows; the local-max
// runtime mirrors the constants (it cannot import this module — its bundle
// is a verbatim copy) and tags wake rows cat 'self'; a CLI status surface
// prints per-bucket used/remaining from a seat ledger directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SEAT_SPLIT, SEAT_TOTAL, VERIFIER_SIGNALS, seatDecision, countSeatRows } from '../scripts/seat-budget.mjs';
import { ASK_LIMITS } from '../local-max/ask/v1/ask.mjs';

test('Constants: SEAT_SPLIT structure and values', () => {
  assert.deepEqual(SEAT_SPLIT, { ask: 5, nightly: 15, self: 10 });
  assert.equal(Object.isFrozen(SEAT_SPLIT), true);
});

test('Constants: SEAT_TOTAL equals sum of SEAT_SPLIT and ASK_LIMITS.seatDailyCap', () => {
  const sum = SEAT_SPLIT.ask + SEAT_SPLIT.nightly + SEAT_SPLIT.self;
  assert.equal(SEAT_TOTAL, 30);
  assert.equal(sum, 30);
  assert.equal(SEAT_TOTAL, ASK_LIMITS.seatDailyCap);
});

test('Constants: VERIFIER_SIGNALS contains exactly six signals, excluding self_confidence', () => {
  const expected = ['owner_request', 'citation_check', 'self_consistency', 'sufficiency', 'quality_gate', 'scheduled'];
  assert.deepEqual(VERIFIER_SIGNALS, expected);
  assert.equal(Object.isFrozen(VERIFIER_SIGNALS), true);
  assert.equal(VERIFIER_SIGNALS.includes('self_confidence'), false);
});

test('Empty rows: ask call with owner_request signal is allowed', () => {
  const result = seatDecision({
    rows: [],
    cat: 'ask',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, null);
  assert.deepEqual(result.used, { ask: 0, nightly: 0, self: 0, total: 0 });
  assert.deepEqual(result.remaining, { ask: 5, nightly: 15, self: 10, total: 30 });
});

test('Legacy rows count toward total only: 30 legacy rows exhaust total', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    date: '2024-01-15',
  }));
  const result = seatDecision({
    rows,
    cat: 'ask',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'total-cap');
});

test('Legacy rows count toward total only: 29 legacy rows leaves room for one more', () => {
  const rows = Array.from({ length: 29 }, (_, i) => ({
    date: '2024-01-15',
  }));
  const result = seatDecision({
    rows,
    cat: 'ask',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, null);
  assert.equal(result.used.total, 29);
  assert.equal(result.remaining.total, 1);
});

test('Bucket cap: 5 ask rows exhaust ask bucket, 6th ask call refused', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    date: '2024-01-15',
    cat: 'ask',
  }));
  const result = seatDecision({
    rows,
    cat: 'ask',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'bucket-cap');
});

test('Bucket cap: ask bucket full but nightly bucket still independent', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    date: '2024-01-15',
    cat: 'ask',
  }));
  const result = seatDecision({
    rows,
    cat: 'nightly',
    signal: 'citation_check',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, null);
});

test('Bucket cap: 15 nightly rows exhaust nightly bucket', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    date: '2024-01-15',
    cat: 'nightly',
  }));
  const result = seatDecision({
    rows,
    cat: 'nightly',
    signal: 'citation_check',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'bucket-cap');
});

test('Bucket cap: 10 self rows exhaust self bucket', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    date: '2024-01-15',
    cat: 'self',
  }));
  const result = seatDecision({
    rows,
    cat: 'self',
    signal: 'quality_gate',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'bucket-cap');
});

test('Date filtering: rows from other dates are ignored', () => {
  const rows = [
    { date: '2024-01-14', cat: 'ask' },
    { date: '2024-01-16', cat: 'ask' },
    { date: '2024-01-15', cat: 'ask' },
  ];
  const result = seatDecision({
    rows,
    cat: 'ask',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, null);
  assert.equal(result.used.ask, 1);
  assert.equal(result.remaining.ask, 4);
});

test('Unknown category refused before cap logic', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    date: '2024-01-15',
  }));
  const result = seatDecision({
    rows,
    cat: 'unknown',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'unknown-category');
});

test('Signal rules for automated cats (nightly): no signal -> signal-required', () => {
  const result = seatDecision({
    rows: [],
    cat: 'nightly',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'signal-required');
});

test('Signal rules for automated cats (nightly): self_confidence -> self-confidence-not-a-verifier', () => {
  const result = seatDecision({
    rows: [],
    cat: 'nightly',
    signal: 'self_confidence',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'self-confidence-not-a-verifier');
});

test('Signal rules for automated cats (nightly): bogus signal -> unknown-signal', () => {
  const result = seatDecision({
    rows: [],
    cat: 'nightly',
    signal: 'bogus',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'unknown-signal');
});

test('Signal rules for automated cats (nightly): valid verifier signals allowed', () => {
  const validSignals = ['citation_check', 'self_consistency', 'sufficiency', 'quality_gate', 'scheduled'];
  for (const signal of validSignals) {
    const result = seatDecision({
      rows: [],
      cat: 'nightly',
      signal,
      date: '2024-01-15',
    });
    assert.equal(result.allowed, true, `signal ${signal} should be allowed for nightly`);
    assert.equal(result.reason, null);
  }
});

test('Signal rules for automated cats (self): valid verifier signals allowed', () => {
  const validSignals = ['citation_check', 'self_consistency', 'sufficiency', 'quality_gate', 'scheduled'];
  for (const signal of validSignals) {
    const result = seatDecision({
      rows: [],
      cat: 'self',
      signal,
      date: '2024-01-15',
    });
    assert.equal(result.allowed, true, `signal ${signal} should be allowed for self`);
    assert.equal(result.reason, null);
  }
});

test('Signal rules for ask: no signal -> signal-required', () => {
  const result = seatDecision({
    rows: [],
    cat: 'ask',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'signal-required');
});

test('Signal rules for ask: requires owner_request, citation_check -> signal-required', () => {
  const result = seatDecision({
    rows: [],
    cat: 'ask',
    signal: 'citation_check',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'signal-required');
});

test('Signal rules for ask: self_confidence -> self-confidence-not-a-verifier', () => {
  const result = seatDecision({
    rows: [],
    cat: 'ask',
    signal: 'self_confidence',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'self-confidence-not-a-verifier');
});

test('Signal rules for ask: owner_request is allowed', () => {
  const result = seatDecision({
    rows: [],
    cat: 'ask',
    signal: 'owner_request',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, true);
  assert.equal(result.reason, null);
});

test('Rule order: total cap checked before signals', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({
    date: '2024-01-15',
  }));
  const result = seatDecision({
    rows,
    cat: 'ask',
    signal: 'bogus',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'total-cap');
});

test('Rule order: bucket cap checked before signals', () => {
  const rows = Array.from({ length: 5 }, (_, i) => ({
    date: '2024-01-15',
    cat: 'ask',
  }));
  const result = seatDecision({
    rows,
    cat: 'ask',
    signal: 'bogus',
    date: '2024-01-15',
  });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'bucket-cap');
});

test('countSeatRows: empty rows', () => {
  const result = countSeatRows([], '2024-01-15');
  assert.deepEqual(result, { ask: 0, nightly: 0, self: 0, total: 0 });
});

test('countSeatRows: counts only matching date', () => {
  const rows = [
    { date: '2024-01-14', cat: 'ask' },
    { date: '2024-01-15', cat: 'ask' },
    { date: '2024-01-15', cat: 'nightly' },
    { date: '2024-01-15' },
  ];
  const result = countSeatRows(rows, '2024-01-15');
  assert.deepEqual(result, { ask: 1, nightly: 1, self: 0, total: 3 });
});

test('countSeatRows: legacy rows increment total', () => {
  const rows = [
    { date: '2024-01-15', cat: 'ask' },
    { date: '2024-01-15' },
    { date: '2024-01-15' },
  ];
  const result = countSeatRows(rows, '2024-01-15');
  assert.deepEqual(result, { ask: 1, nightly: 0, self: 0, total: 3 });
});

test('countSeatRows: rows with an unrecognised cat count toward total only', () => {
  const rows = [
    { date: '2024-01-15', cat: 'bogus' },
    { date: '2024-01-15', cat: 'self' },
  ];
  const result = countSeatRows(rows, '2024-01-15');
  assert.deepEqual(result, { ask: 0, nightly: 0, self: 1, total: 2 });
});

test('Signal rules for automated cats: owner_request is a verifier signal and is accepted', () => {
  const result = seatDecision({ rows: [], cat: 'nightly', signal: 'owner_request', date: '2024-01-15' });
  assert.equal(result.allowed, true);
});
