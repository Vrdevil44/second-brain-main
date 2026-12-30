/**
 * test/distill-baseline.test.mjs
 *
 * Phase 5 (g5) QA checks for the box baseline receipt
 * (local-max/distill/v1/baseline-receipt.json), authored by the
 * non-builder QA seat BEFORE the build (QA separation).
 *
 * T5.1: the box's CPU and GPU visibility recorded, no invented figures.
 * T5.2: 1.5B vs 3B measured on the box (tokens/sec, everyday probe
 * quality, ask-path latency), and the adoption decision must follow the
 * measured rule: adopt 3B only if quality does not drop AND latency
 * stays in bar (thinker turns answering within a few seconds, never
 * ~55s). 1.5B is always the pinned fallback; 7B is never adopted here.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECEIPT_PATH = path.join(REPO, 'local-max', 'distill', 'v1', 'baseline-receipt.json');

function load() {
  assert.ok(fs.existsSync(RECEIPT_PATH), 'baseline-receipt.json must exist (T5.1/T5.2)');
  return JSON.parse(fs.readFileSync(RECEIPT_PATH, 'utf8'));
}

describe('distill baseline receipt (T5.1/T5.2)', () => {
  it('records the box hardware as measured', () => {
    const r = load();
    assert.equal(r.version, 1);
    assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof r.box.cpu_model, 'string');
    assert.ok(r.box.cpu_model.length > 3, 'cpu model named');
    assert.ok(Number.isInteger(r.box.cores) && r.box.cores >= 1);
    assert.ok(Number.isInteger(r.box.threads) && r.box.threads >= r.box.cores);
    assert.equal(typeof r.box.gpu_visible, 'boolean');
    assert.equal(typeof r.box.gpu_note, 'string');
    assert.ok(r.box.gpu_note.length > 10, 'gpu note explains how visibility was checked');
    assert.equal(typeof r.box.ollama_version, 'string');
  });

  it('measures both models on the box', () => {
    const r = load();
    for (const name of ['qwen2.5:1.5b', 'qwen2.5:3b']) {
      const m = r.models[name];
      assert.ok(m, `missing model ${name}`);
      assert.equal(m.present, true);
      assert.ok(m.tok_s_median > 0, `${name}: tokens/sec measured`);
      assert.ok(m.probe && m.probe.total >= 20, `${name}: probe set size`);
      assert.ok(m.probe.pass >= 0 && m.probe.pass <= m.probe.total);
      assert.ok(m.ask && m.ask.n >= 15, `${name}: ask runs`);
      assert.ok(m.ask.p95_ms > 0, `${name}: ask p95 measured`);
      assert.ok(m.ask.thinker_max_ms > 0, `${name}: thinker max measured`);
    }
  });

  it('the adoption decision follows the measured rule', () => {
    const r = load();
    const a = r.models['qwen2.5:1.5b'];
    const b = r.models['qwen2.5:3b'];
    assert.equal(r.decision.fallback, 'qwen2.5:1.5b', '1.5B stays the pinned fallback');
    assert.ok(['qwen2.5:1.5b', 'qwen2.5:3b'].includes(r.decision.adopted_base),
      'adopted base is one of the two measured models (7B is never adopted on the test box)');
    assert.equal(typeof r.decision.rule, 'string');
    assert.ok(r.decision.rule.length > 20, 'the rule is stated in the receipt');
    if (r.decision.adopted_base === 'qwen2.5:3b') {
      assert.ok(b.probe.pass >= a.probe.pass,
        '3B adopted only if probe quality does not drop');
      assert.ok(b.ask.thinker_max_ms < 55000,
        '3B adopted only if no thinker turn approaches the 55s failure shape');
    }
  });
});
