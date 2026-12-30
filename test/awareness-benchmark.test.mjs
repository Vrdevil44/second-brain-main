// awareness-benchmark.test.mjs — Phase-3 system 3 of 3. Zero model calls; fixture roots only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const {
  measureEvalRecall, measureCalibrationEce, measureSeededContradiction,
  measureSelfCritique, measurePredictionAccuracy, compareMetrics,
  compositeVerdict, loadSnapshots, runAwarenessBenchmark, parseArgs,
  SEEDED_CONTRADICTED_COUNT, EVAL_FLOOR_PASSED, AWARENESS_VERSION,
} = await import('../scripts/awareness-benchmark.mjs');

const fx = () => mkdtempSync(join(tmpdir(), 'awareness-bench-test-'));
const clean = (root) => rmSync(root, { recursive: true, force: true });

// Minimal eval fixture: N questions whose needles are all present in knowledge/.
function writeEval(root, { n = 1, needles } = {}) {
  mkdirSync(join(root, '.brain', 'eval'), { recursive: true });
  const ns = needles || Array.from({ length: n }, (_, i) => `needle-${i}`);
  const rows = ns.map((needle, i) => JSON.stringify({ id: `T${i + 1}`, q: 'probe?', expect: [needle] }) + '\n');
  writeFileSync(join(root, '.brain', 'eval', 'questions.jsonl'), rows.join(''));
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 't.md'), `# t\n\n${ns.join('\n')}\n`);
}

// ---------- 1. eval_recall ----------
test('eval_recall: measures eval-v0 against the root, parses summary + FAIL lines', () => {
  const root = fx();
  try {
    writeEval(root, { n: 36 });
    const m = measureEvalRecall({ root });
    assert.equal(m.status, 'measured');
    assert.equal(m.passed, 36);
    assert.equal(m.total, 36);
    assert.equal(m.false_memories, 0);
    assert.equal(m.floor, EVAL_FLOOR_PASSED);
    assert.equal(m.hard_fail, false); // 36 >= absolute floor 35
  } finally { clean(root); }
});

test('eval_recall: absolute floor — 34/34 still hard-fails (floor is 35, not a ratio)', () => {
  const root = fx();
  try {
    writeEval(root, { n: 34 });
    const m = measureEvalRecall({ root });
    assert.equal(m.passed, 34);
    assert.equal(m.hard_fail, true);
  } finally { clean(root); }
});

test('eval_recall: failing needles show up in failures; floor breach forces hard_fail', () => {
  const root = fx();
  try {
    writeEval(root, { needles: ['needle-a'] });
    writeFileSync(join(root, 'knowledge', 'topics', 't.md'), '# t\n\nnothing here\n');
    const m = measureEvalRecall({ root });
    assert.equal(m.passed, 0);
    assert.deepEqual(m.failures, ['T1']);
    assert.equal(m.hard_fail, true); // 0 < floor 35
  } finally { clean(root); }
});

// ---------- 2. calibration_ece ----------
test('calibration_ece: reads published ECE, strips # comment header', () => {
  const root = fx();
  try {
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain', 'calibration.json'),
      '# KP2 calibration-tracker — derived data\n{"version":"1.0.0","ece":0.12345}\n');
    const m = measureCalibrationEce({ root });
    assert.equal(m.status, 'measured');
    assert.equal(m.value, 0.123); // toFixed(3) convention
  } finally { clean(root); }
});

test('calibration_ece: absent file is honest no-data, never a fabricated number', () => {
  const root = fx();
  try {
    const m = measureCalibrationEce({ root });
    assert.equal(m.status, 'no-data');
    assert.ok(m.reason);
  } finally { clean(root); }
});

// ---------- 3. seeded_contradiction ----------
test('seeded_contradiction: verdict detector catches all 6 seeded contradictions, 0 fp', async () => {
  const root = fx();
  try {
    const m = await measureSeededContradiction({ root });
    assert.equal(m.status, 'measured');
    assert.equal(m.seeded, SEEDED_CONTRADICTED_COUNT);
    assert.equal(m.seed, 42);
    assert.equal(m.find_rate_verdict, 1);
    assert.equal(m.detected, 6);
    assert.equal(m.false_positives, 0);
    assert.ok(m.find_rate_v2 >= 0 && m.find_rate_v2 <= 1);
  } finally { clean(root); }
});

test('seeded_contradiction: deterministic across runs; tmp fixture cleaned; env restored', async () => {
  const root = fx();
  try {
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith('awareness-bench-'));
    const a = await measureSeededContradiction({ root });
    const b = await measureSeededContradiction({ root });
    assert.equal(a.find_rate_verdict, b.find_rate_verdict);
    assert.equal(a.find_rate_v2, b.find_rate_v2);
    assert.equal(a.detected, b.detected);
    const after = readdirSync(tmpdir()).filter((f) => f.startsWith('awareness-bench-'));
    assert.deepEqual(after, before); // no leaked fixture dirs
    assert.equal(process.env.BRAIN_HEARTBEAT_DIR, undefined);
    assert.equal(process.env.BRAIN_NOW, undefined);
  } finally { clean(root); }
});

// ---------- 4. self_critique_precision ----------
function writeBundles(root, bundles) {
  const dir = join(root, '.brain', 'self-refine');
  mkdirSync(dir, { recursive: true });
  for (const [name, b] of Object.entries(bundles)) {
    writeFileSync(join(dir, name), JSON.stringify(b) + '\n');
  }
}

test('self_critique_precision: TP=refined won, FP=original won or CRITIQUE_UNCITED', () => {
  const root = fx();
  try {
    writeBundles(root, {
      'a.json': { winner: 'refined', status: 'refined' },                       // TP
      'b.json': { winner: 'original', status: 'refined' },                      // FP
      'c.json': { winner: 'original', status: 'refused', code: 'CRITIQUE_UNCITED' }, // FP
      'd.json': { status: 'failed', code: 'MODEL_FAILED' },                     // excluded
      'e.json': { status: 'nothing-to-do' },                                    // excluded
      'f.json': { status: 'refused', code: 'MODEL_UNAVAILABLE' },               // excluded
      'g.json': { status: 'refused', code: 'SINK_REFUSED' },                   // excluded (infra race)
    });
    const m = measureSelfCritique({ root });
    assert.equal(m.status, 'measured');
    assert.equal(m.tp, 1);
    assert.equal(m.fp, 2);
    assert.equal(m.bundles, 3);
    assert.equal(m.value, 0.333);
  } finally { clean(root); }
});

test('self_critique_precision: empty or absent dir is honest no-data, not 0', () => {
  const root = fx();
  try {
    assert.equal(measureSelfCritique({ root }).status, 'no-data');
    writeBundles(root, {});
    assert.equal(measureSelfCritique({ root }).status, 'no-data');
  } finally { clean(root); }
});

// ---------- 5. prediction_accuracy ----------
test('prediction_accuracy: zero resolved is no-data, never 0', async () => {
  const root = fx();
  try {
    const m = await measurePredictionAccuracy({ root });
    assert.equal(m.status, 'no-data');
    assert.equal(m.resolved, 0);
    assert.ok(m.reason);
  } finally { clean(root); }
});

// ---------- 6. comparison + composite ----------
function rowWith(over = {}) {
  return {
    run_id: 'x', at: '2026-10-20T00:00:00Z', benchmark_version: AWARENESS_VERSION,
    metrics: {
      eval_recall: { passed: 35, total: 38, false_memories: 0, floor: 35, hard_fail: false, status: 'measured' },
      calibration_ece: { value: 0.7, status: 'measured' },
      seeded_contradiction: { find_rate_verdict: 1, find_rate_v2: 1, seeded: 6, seed: 42, status: 'measured' },
      self_critique_precision: { value: 0.5, tp: 1, fp: 1, bundles: 2, status: 'measured' },
      prediction_accuracy: { status: 'no-data', reason: 'none yet' },
    },
    ...over,
  };
}

test('compareMetrics: direction-aware; no-data excluded; identical is same', () => {
  const prev = rowWith();
  const cur = rowWith({
    metrics: {
      ...prev.metrics,
      eval_recall: { ...prev.metrics.eval_recall, passed: 36 },
      calibration_ece: { value: 0.6, status: 'measured' },   // lower = better
      seeded_contradiction: { ...prev.metrics.seeded_contradiction, find_rate_verdict: 0.833 },
      self_critique_precision: { ...prev.metrics.self_critique_precision, value: 0.5 },
    },
  });
  const c = compareMetrics(cur, prev);
  assert.equal(c.eval_recall, 'better');
  assert.equal(c.calibration_ece, 'better');
  assert.equal(c.seeded_contradiction, 'worse');
  assert.equal(c.self_critique_precision, 'same');
  assert.equal(c.prediction_accuracy, 'no-data');
});

test('compareMetrics: eval hard_fail forces worse outright', () => {
  const prev = rowWith();
  const cur = rowWith({
    metrics: { ...prev.metrics, eval_recall: { ...prev.metrics.eval_recall, passed: 36, false_memories: 1, hard_fail: true } },
  });
  const c = compareMetrics(cur, prev);
  assert.equal(c.eval_recall, 'worse');
});

test('compositeVerdict: worse iff any worse', () => {
  assert.equal(compositeVerdict({ a: 'better', b: 'same', c: 'no-data' }), 'pass');
  assert.equal(compositeVerdict({ a: 'better', b: 'worse' }), 'worse');
});

// ---------- 7. end-to-end: record twice, regress eval -> composite WORSE, exit 2 ----------
test('end-to-end: baseline then regression — composite worse, exitCode 2', async () => {
  const root = fx();
  try {
    const needles = Array.from({ length: 36 }, (_, i) => `needle-${i}`);
    writeEval(root, { needles }); // 36/36 passing — above the absolute floor 35
    const r1 = await runAwarenessBenchmark({ root, argv: ['--record'] });
    assert.equal(r1.snapshot.composite, 'baseline');
    assert.equal(r1.exitCode, 0);
    assert.equal(loadSnapshots({ root }).length, 1);
    // Regress: delete two needles -> 34/36, a genuine floor breach (34 < 35) => worse
    writeFileSync(join(root, 'knowledge', 'topics', 't.md'), `# t\n\n${needles.slice(0, 34).join('\n')}\n`);
    const r2 = await runAwarenessBenchmark({ root, argv: ['--record'] });
    assert.equal(r2.snapshot.metrics.eval_recall.passed, 34);
    assert.deepEqual(r2.snapshot.metrics.eval_recall.failures, ['T35', 'T36']);
    assert.equal(r2.snapshot.comparison.eval_recall, 'worse');
    assert.equal(r2.snapshot.composite, 'worse');
    assert.equal(r2.exitCode, 2); // measurement-rule trigger
    assert.equal(loadSnapshots({ root }).length, 2);
  } finally { clean(root); }
});

test('end-to-end: json output mirrors the snapshot row', async () => {
  const root = fx();
  try {
    writeEval(root);
    const { runAwarenessBenchmark: run } = await import('../scripts/awareness-benchmark.mjs');
    const r = await run({ root, argv: ['--json'] });
    const parsed = JSON.parse(r.output);
    assert.deepEqual(Object.keys(parsed), ['run_id', 'at', 'benchmark_version', 'metrics', 'comparison', 'composite']); // A5: fixed key order
    assert.equal(parsed.benchmark_version, AWARENESS_VERSION);
  } finally { clean(root); }
});

// ---------- 8. args + wiring ----------
test('parseArgs: unknown flag is USAGE error; --help works', () => {
  assert.equal(parseArgs(['--nope']).error, 'unknown flag --nope');
  const r = parseArgs(['--json', '--record']);
  assert.equal(r.json, true);
  assert.equal(r.record, true);
});

test('wiring: brain CLI exposes awareness-benchmark', async () => {
  const src = (await import('node:fs')).readFileSync(join(REPO, 'scripts', 'brain.mjs'), 'utf8');
  assert.ok(src.includes("'awareness-benchmark': cmdAwarenessBenchmark"), 'COMMANDS entry');
  assert.ok(src.includes('awareness-benchmark  Phase-3 system 3 of 3'), 'short help line');
});
