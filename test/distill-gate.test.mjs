/**
 * test/distill-gate.test.mjs
 *
 * Phase 5 (g5) QA checks for the frozen-eval gate logic
 * (scripts/distill-gate.mjs), authored by the non-builder QA seat BEFORE
 * the build (QA separation).
 *
 * T5.7 rules, exactly: the candidate must match or beat the incumbent on
 * the sealed everyday set (same set size), and baseline perplexity on
 * the generic holdout must not degrade by more than 5%. Anything else,
 * including malformed input, is a rejection. The gate never loosens.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate } from '../scripts/distill-gate.mjs';

const INC = { everyday_pass: 12, everyday_total: 15, holdout_ppl: 20.0 };

describe('distill frozen-eval gate (T5.7)', () => {
  it('passes a candidate that matches everyday and holds perplexity', () => {
    const v = evaluateGate({ everyday_pass: 12, everyday_total: 15, holdout_ppl: 20.5 }, INC);
    assert.equal(v.pass, true, JSON.stringify(v));
    assert.deepEqual(v.reasons, []);
  });

  it('passes a candidate that improves both measures', () => {
    const v = evaluateGate({ everyday_pass: 14, everyday_total: 15, holdout_ppl: 18.0 }, INC);
    assert.equal(v.pass, true);
  });

  it('rejects any everyday regression, even with better perplexity', () => {
    const v = evaluateGate({ everyday_pass: 11, everyday_total: 15, holdout_ppl: 10.0 }, INC);
    assert.equal(v.pass, false);
    assert.ok(v.reasons.some((r) => /everyday/i.test(r)), JSON.stringify(v.reasons));
  });

  it('rejects perplexity degradation beyond 5 percent', () => {
    const v = evaluateGate({ everyday_pass: 15, everyday_total: 15, holdout_ppl: 21.2 }, INC);
    assert.equal(v.pass, false);
    assert.ok(v.reasons.some((r) => /perplexity/i.test(r)), JSON.stringify(v.reasons));
  });

  it('allows exactly 5 percent perplexity degradation (not more than 5)', () => {
    const v = evaluateGate({ everyday_pass: 12, everyday_total: 15, holdout_ppl: 21.0 }, INC);
    assert.equal(v.pass, true, JSON.stringify(v));
  });

  it('rejects a different everyday set size (the seal must be the same set)', () => {
    const v = evaluateGate({ everyday_pass: 16, everyday_total: 16, holdout_ppl: 19.0 }, INC);
    assert.equal(v.pass, false);
  });

  it('rejects malformed input instead of guessing', () => {
    for (const bad of [null, {}, { everyday_pass: '12', everyday_total: 15, holdout_ppl: 20 },
      { everyday_pass: 12, everyday_total: 15 }, { everyday_pass: -1, everyday_total: 15, holdout_ppl: 20 },
      { everyday_pass: 12, everyday_total: 15, holdout_ppl: 0 }]) {
      const v = evaluateGate(bad, INC);
      assert.equal(v.pass, false, `input ${JSON.stringify(bad)} must not pass`);
      assert.ok(v.reasons.length > 0);
    }
    const v2 = evaluateGate({ everyday_pass: 12, everyday_total: 15, holdout_ppl: 20 }, null);
    assert.equal(v2.pass, false);
  });
});
