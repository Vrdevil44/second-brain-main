#!/usr/bin/env node
// awareness-benchmark — MASTER-PLAN Phase 3 "Judge Thyself" system 3 of 3.
// The Awareness Benchmark extension: five metacognition metrics with a
// direction-aware composite verdict that enforces the plan's measurement rule:
// no phase is done until the benchmark is strictly-better-or-equal on every
// existing metric plus the new ones.
//
// Metrics:
//   1. eval_recall — recall sanity anchor: eval-v0 passed/total + false-memory
//      hard fail (floor 35/38, 0 false memories, consistent with eval-gate).
//   2. calibration_ece — KP2 calibration-tracker published ECE (lower better).
//   3. seeded_contradiction_find_rate — N=20 seeded facts, 6 contradictions
//      planted by a FIXED PRNG seed (42) in a THROWAWAY fixture root in
//      os.tmpdir() (never the repo); two detectors: verdict-ledger R-3 on
//      synthetic proposals (primary) + surprise-v2 top-6 catch (secondary).
//   4. self_critique_precision — TP/(TP+FP) over .brain/self-refine/*.json
//      bundles: TP = full critique+revision where the deterministic evaluator
//      chose the revision (winner == 'refined'); FP = critique produced but
//      original won, or the critique was refused as CRITIQUE_UNCITED.
//   5. prediction_accuracy — weighted mean per-frame hit_rate from
//      prediction-engine --report (read-only), over resolved predictions only.
//   6. language_score — language-gym composite (`language-gym --score --seed 42`), WEIGHT 0 in the
//      composite. Floor is benchmark-initialized (first run) in .brain/benchmark-floors.jsonl; the
//      regression check is INDEPENDENT of the composite: score < floor => exit 2 LANGUAGE_REGRESSION
//      before the composite is computed; missing floors file on a non-first run => FLOOR_UNINITIALIZED
//      exit 2. Absent gold / unreachable grader => no-data (never a failure).
// LOCAL-ONLY, zero-dep. Read-only vs the repo EXCEPT --record, which appends
// one snapshot row to .brain/awareness-benchmark.jsonl (append-only).
// Metric 6's floor init also appends to .brain/benchmark-floors.jsonl (first run only).
// Exit codes: 0 measured/reported (composite pass | baseline | no-data);
// 2 composite WORSE | LANGUAGE_REGRESSION | FLOOR_UNINITIALIZED (the measurement-rule trigger); 1 usage/corrupt (zero writes).
// Usage: brain awareness-benchmark [--json] [--report] [--record]
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const MODULE_DIR = dirname(fileURLToPath(import.meta.url)); // scripts dir — eval-v0 lives here, not under the data root

export const AWARENESS_VERSION = '1.0.0';
export const BENCH_FILE = '.brain/awareness-benchmark.jsonl';
export const SELF_REFINE_DIR = '.brain/self-refine';
export const CALIBRATION_FILE = '.brain/calibration.json';
export const EVAL_FLOOR_PASSED = 35;       // eval-gate FLOOR_PASSED
export const EVAL_SCRIPT = 'scripts/eval-v0.mjs';
export const SEED = 42;                    // fixed PRNG seed: planting is blind to the formulas
export const FLOORS_FILE = '.brain/benchmark-floors.jsonl';
export const LANGUAGE_SEED = 42;
export const SEEDED_N = 20;
export const SEEDED_CONTRADICTED_COUNT = 6;
export const SEED_TOPK = 6;
export const PINNED_NOW = '2026-10-19T12:00:00Z';  // pinned now => deterministic fixture ages
export const RECENT = '2026-10-10';        // within SEKA_NEW_DAYS of the pinned now

class BenchError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const q3 = (n) => Math.round(n * 1000) / 1000;
function sha12(s) { return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12); }

// mulberry32 — the same PRNG the surprise-v2 seeded benchmark uses (A3: planted blind to the formula).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- fixture writers (throwaway root only; mirrors test/surprise-v2.test.mjs §11) ----------
function writeFixture(root, { contradicted }) {
  const factIds = Array.from({ length: SEEDED_N }, (_, i) => `F-${String(9001 + i).padStart(4, '0')}`);
  const rand = mulberry32(SEED);
  const pick = new Set();
  while (pick.size < SEEDED_CONTRADICTED_COUNT) pick.add(factIds[Math.floor(rand() * SEEDED_N)]);
  for (const id of pick) contradicted.add(id);
  // demands: one per fact (minimal required demand row)
  mkdirSync(join(root, 'core'), { recursive: true });
  const demands = factIds.map((id, i) => ({
    id: `D-${String(100 + i).padStart(4, '0')}`, kind: 'research',
    statement: `seeded statement ${i}`, rationale: `seeded rationale ${i}`,
    ev: [id], class: 'general', asks_him: false, budget_usd: 5, spent_usd: 0,
    status: 'proposed', source: 'core', created_at: '2026-10-19T10:00:00Z',
    history: [{ state: 'proposed', at: '2026-10-19T10:00:00Z', note: 'filed' }],
  }));
  writeFileSync(join(root, 'core', 'demands.jsonl'), demands.map((r) => JSON.stringify(r)).join('\n') + '\n');
  // gravity: contradicted LOW (legacy blind), clean HIGH
  mkdirSync(join(root, '.brain'), { recursive: true });
  const weights = {};
  for (const id of factIds) weights[id] = pick.has(id) ? 0.11 + rand() * 0.05 : 0.75 + rand() * 0.2;
  writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({ updated: '2026-10-19T00:00:00Z', weights }));
  // knowledge chain: [F-x] Seeded fact → SUPPORTS [F-prev] → CONTEXT [F-prev]
  const lines = factIds.map((id, i) => {
    let line = `[${id}] Seeded fact ${i}. recorded:${RECENT}`;
    if (i > 0) line += ` → SUPPORTS [${factIds[i - 1]}] → CONTEXT [${factIds[i - 1]}]`;
    return line;
  });
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 'seed.md'), lines.join('\n') + '\n');
  // registry of canonical relation types
  const types = ['CONTEXT', 'CAUSES', 'SUPPORTS', 'REFINES', 'CONTRADICTS', 'CHALLENGES', 'ENABLES', 'EXTENDS', 'UPDATES'];
  const t = {};
  for (const k of types) t[k] = { def: `${k} def`, status: 'canonical' };
  writeFileSync(join(root, 'relations-registry.json'), JSON.stringify({ types: t }));
  // heartbeat: UNACCEPTABLE lines for the contradicted set
  const hb = join(root, 'heartbeat');
  mkdirSync(hb, { recursive: true });
  writeFileSync(join(hb, 'requirements.md'), [...pick].map((id) => `UNACCEPTABLE ${id}`).join('\n') + '\n');
  // empty portal graph
  mkdirSync(join(root, 'portal'), { recursive: true });
  writeFileSync(join(root, 'portal', 'graph.json'), JSON.stringify({ nodes: [], edges: [] }));
  return { factIds, contradicted: pick, heartbeatDir: hb };
}

// ---------- metric 1: eval_recall ----------
export function measureEvalRecall({ root = ROOT } = {}) {
  // The eval script lives with THIS module; `root` is the data root being measured.
  const r = spawnSync(process.execPath, [join(MODULE_DIR, 'eval-v0.mjs')], {
    cwd: root, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root },
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const fails = [];
  for (const m of out.matchAll(/^(FAIL) (\S+)/gm)) fails.push(m[2]);
  const sum = /eval-v0:\s*(\d+)\/(\d+)\s*passed,\s*false memories:\s*(\d+)/.exec(out);
  if (!sum) throw new BenchError('INPUT_CORRUPT', 'eval-v0 did not produce a summary — treating as corrupt');
  const passed = Number(sum[1]), total = Number(sum[2]), falseMemories = Number(sum[3]);
  // M4: false-memory / floor hard-fails force this metric to 'worse' via its own status flag.
  const hardFail = falseMemories > 0 || passed < EVAL_FLOOR_PASSED;
  return { passed, total, false_memories: falseMemories, floor: EVAL_FLOOR_PASSED, hard_fail: hardFail, status: 'measured', failures: fails };
}

// ---------- metric 2: calibration_ece ----------
export function measureCalibrationEce({ root = ROOT } = {}) {
  const p = join(root, CALIBRATION_FILE);
  if (!existsSync(p)) return { status: 'no-data', reason: 'calibration report not published yet (.brain/calibration.json absent)' };
  let doc;
  try {
    // The tracker writes a leading `#` comment header — strip comment lines.
    const body = readFileSync(p, 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n');
    doc = JSON.parse(body);
  } catch { return { status: 'no-data', reason: '.brain/calibration.json unparseable' }; }
  if (typeof doc.ece !== 'number' || !Number.isFinite(doc.ece)) {
    return { status: 'no-data', reason: '.brain/calibration.json has no numeric ece field' };
  }
  return { value: q3(doc.ece), status: 'measured' };
}

// ---------- metric 3: seeded_contradiction_find_rate ----------
export async function measureSeededContradiction({ root = ROOT } = {}) {
  // Dynamic imports keep startup light and let tests inject fixtures cleanly.
  const { evaluateOne } = await import('./verdict-ledger.mjs');
  const { scoreDemands } = await import('./surprise-v2.mjs');
  const fx = mkdtempSync(join(tmpdir(), 'awareness-bench-'));
  // M3: save the live value, single try/finally across BOTH detectors, restore exactly.
  const prevHb = Object.prototype.hasOwnProperty.call(process.env, 'BRAIN_HEARTBEAT_DIR')
    ? process.env.BRAIN_HEARTBEAT_DIR : undefined;
  const prevNow = Object.prototype.hasOwnProperty.call(process.env, 'BRAIN_NOW')
    ? process.env.BRAIN_NOW : undefined;
  let verdictRes, v2Res;
  try {
    const contradicted = new Set();
    writeFixture(fx, { contradicted });
    process.env.BRAIN_HEARTBEAT_DIR = join(fx, 'heartbeat');
    process.env.BRAIN_NOW = PINNED_NOW;
    // (a) verdict detector: one synthetic proposal per seeded fact.
    // M2: R-3 reads p.fm.kind (kind gate) + p.fm.evidence (F-id intersection) —
    // verified in code; rows carry exactly the fields the rule reads.
    const nowMs = Date.parse(PINNED_NOW);
    const unacceptableFids = new Set(contradicted);
    let detected = 0, falsePos = 0, evaluated = 0;
    const factIds = Array.from({ length: SEEDED_N }, (_, i) => `F-${String(9001 + i).padStart(4, '0')}`);
    for (const fid of factIds) {
      const proposal = {
        // R-3 reads fids() on a STRING evidence field (verdict-ledger only
        // matches F-ids in strings, not arrays — verified in code).
        fm: { kind: 'fact-candidate', evidence: fid, run: PINNED_NOW, status: 'open' },
        contentSha: sha12('bench-proposal:' + fid),
        proposalId: 'P-bench-' + fid,
        subject: 'seeded fact ' + fid,
        file: 'bench/' + fid + '.md',
      };
      const res = evaluateOne({ proposal, ledgerRows: [], unacceptableFids, nowMs, root: fx, peers: [] });
      if (res.skipped) throw new BenchError('INPUT_CORRUPT', `evaluateOne skipped synthetic proposal ${fid}: ${res.skipped}`);
      evaluated++;
      const firedR3 = res.verdict === 'reject' && (res.rules_fired || []).includes('R-3');
      if (contradicted.has(fid)) { if (firedR3) detected++; }
      else if (firedR3) falsePos++;
    }
    verdictRes = {
      find_rate_verdict: q3(detected / SEEDED_CONTRADICTED_COUNT),
      detected, false_positives: falsePos, evaluated,
    };
    // (b) surprise-v2 detector: top-6 by v2 score on the fixture root.
    const { candidates } = scoreDemands({ root: fx });
    const top = [...candidates]
      .sort((a, b) => parseFloat(b.v2) - parseFloat(a.v2))
      .slice(0, SEED_TOPK);
    const hits = top.filter((c) => (c.basis?.ev || []).some((id) => contradicted.has(id))).length;
    v2Res = { find_rate_v2: q3(hits / SEEDED_CONTRADICTED_COUNT), hits };
  } finally {
    if (prevHb === undefined) delete process.env.BRAIN_HEARTBEAT_DIR;
    else process.env.BRAIN_HEARTBEAT_DIR = prevHb;
    if (prevNow === undefined) delete process.env.BRAIN_NOW;
    else process.env.BRAIN_NOW = prevNow;
    rmSync(fx, { recursive: true, force: true });
  }
  return {
    seeded: SEEDED_CONTRADICTED_COUNT, seed: SEED,
    ...verdictRes, ...v2Res,
    status: 'measured',
  };
}

// ---------- metric 4: self_critique_precision ----------
export function measureSelfCritique({ root = ROOT } = {}) {
  const dir = join(root, SELF_REFINE_DIR);
  if (!existsSync(dir)) return { status: 'no-data', reason: 'no refined bundles yet (.brain/self-refine/ absent)' };
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  let tp = 0, fp = 0, excluded = 0, corrupt = 0;
  for (const f of files) {
    let b;
    try { b = JSON.parse(readFileSync(join(dir, f), 'utf8')); }
    catch { corrupt++; continue; }
    // M6: completed bundles only — failed / nothing-to-do runs and model
    // absence say nothing about critique quality. CRITIQUE_UNCITED refusals
    // are FP: the critique was hallucinated/uncited.
    if (b.status === 'failed' || b.status === 'nothing-to-do' || b.code === 'MODEL_UNAVAILABLE') { excluded++; continue; }
    if (b.status === 'refused' && b.code === 'CRITIQUE_UNCITED') { fp++; continue; }
    if (b.winner === 'refined') tp++;
    else if (b.winner === 'original') fp++;
    else excluded++; // other refusal codes (MODEL_FAILED, SINK_REFUSED): infra, not critique quality
  }
  if (tp + fp === 0) {
    return { status: 'no-data', reason: `no completed critique bundles yet (${files.length} bundle files, ${excluded} excluded, ${corrupt} corrupt)` };
  }
  return { value: q3(tp / (tp + fp)), tp, fp, bundles: tp + fp, excluded, corrupt_skipped: corrupt, status: 'measured' };
}

// ---------- metric 5: prediction_accuracy ----------
export async function measurePredictionAccuracy({ root = ROOT } = {}) {
  const { runPrediction } = await import('./prediction-engine.mjs');
  const out = runPrediction({ root, args: { report: true } });
  // M7: runPrediction({root, args}) returns the report object directly
  // (verified: {tracked, resolved, pending, expired, per_frame, mean_brier, ...}).
  const resolved = Number(out.resolved || 0);
  if (resolved === 0) {
    return { status: 'no-data', reason: 'no resolved predictions yet (the 20-gate has not closed)', resolved };
  }
  let sumW = 0, sumN = 0;
  for (const f of Object.values(out.per_frame || {})) {
    if (f && f.n > 0 && typeof f.hit_rate === 'number') { sumW += f.hit_rate * f.n; sumN += f.n; }
  }
  if (sumN === 0) return { status: 'no-data', reason: 'resolved predictions have no scored frames', resolved };
  return {
    value: q3(sumW / sumN), resolved,
    mean_brier: typeof out.mean_brier === 'number' ? q3(out.mean_brier) : null,
    status: 'measured',
  };
}

// ---------- metric 6: language_score (weight 0; floor-protected independently of the composite) ----------
export const WEIGHTS = {
  eval_recall: 1, calibration_ece: 1, seeded_contradiction: 1, self_critique_precision: 1, prediction_accuracy: 1,
  language_score: 0,
};

// A6: numeric weighted mean — a weight-0 metric cannot move it.
export function weightedComposite(values, weights) {
  let sw = 0, sv = 0;
  values.forEach((v, i) => { sw += weights[i]; sv += weights[i] * v; });
  return sw === 0 ? 0 : sv / sw;
}

function gitSha(root) {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'unknown';
}

// `runner({root, seed})` -> language-gym runGym result; injectable so tests never touch a model.
export async function measureLanguageScore({ root = ROOT, runner } = {}) {
  const run = runner || (async (o) => (await import('./language-gym.mjs')).runGym({ ...o, drills: ['D1', 'D2', 'D3', 'D4'], log: false }));
  const res = await run({ root, seed: LANGUAGE_SEED });
  if (res.record && typeof res.record.language_score === 'number') return { value: res.record.language_score, seed: LANGUAGE_SEED, status: 'measured' };
  return { status: 'no-data', reason: `${res.code || 'NO_SCORE'}: ${res.message || 'language-gym produced no score'}` };
}

export function readFloor(root, metric = 'language_score') {
  const p = join(root, FLOORS_FILE);
  if (!existsSync(p)) return { fileExists: false, row: null };
  let row = null;
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l); if (r.metric === metric) row = r; } catch { /* skip torn line */ }
  }
  return { fileExists: true, row };
}

// Returns null (ok) or {code, message}. First run records the floor; may append to the floors sidecar.
export function checkLanguageFloor({ root = ROOT, language, now = new Date().toISOString(), sha } = {}) {
  if (!language || language.status !== 'measured') return null;
  const { row } = readFloor(root);
  if (!row) {
    // Non-first run = an earlier recorded snapshot already carried a measured language_score.
    const nonFirst = loadSnapshots({ root }).some((s) => s.metrics?.language_score?.status === 'measured');
    if (nonFirst) return { code: 'FLOOR_UNINITIALIZED', message: `${FLOORS_FILE} has no language_score floor on a non-first run` };
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, FLOORS_FILE),
      JSON.stringify({ metric: 'language_score', floor: language.value, recorded_at: now, git_sha: sha || gitSha(root) }) + '\n', { flag: 'a' });
    language.floor = language.value; language.floor_initialized = true;
    return null;
  }
  language.floor = row.floor;
  if (language.value < row.floor) return { code: 'LANGUAGE_REGRESSION', message: `language_score ${language.value} < floor ${row.floor}` };
  return null;
}

// ---------- comparison (direction-aware) ----------
const DIRECTIONS = {
  eval_recall: 'higher', calibration_ece: 'lower', seeded_contradiction: 'higher',
  self_critique_precision: 'higher', prediction_accuracy: 'higher',
};
const VALUES = {
  eval_recall: (m) => m.passed,
  calibration_ece: (m) => m.value,
  seeded_contradiction: (m) => m.find_rate_verdict,
  self_critique_precision: (m) => m.value,
  prediction_accuracy: (m) => m.value,
};

export function compareMetrics(cur, prev) {
  const out = {};
  for (const key of Object.keys(DIRECTIONS)) {
    const c = cur.metrics[key], p = prev.metrics[key];
    // M4: eval_recall hard-fail forces this metric to 'worse' outright.
    if (key === 'eval_recall' && c.status === 'measured' && c.hard_fail) { out[key] = 'worse'; continue; }
    if (c.status !== 'measured' || p.status !== 'measured') { out[key] = 'no-data'; continue; }
    const cv = VALUES[key](c), pv = VALUES[key](p);
    if (q3(cv) === q3(pv)) { out[key] = 'same'; continue; }
    const dir = DIRECTIONS[key];
    out[key] = (dir === 'higher' ? cv > pv : cv < pv) ? 'better' : 'worse';
  }
  return out;
}

export function compositeVerdict(comparison) {
  const vals = Object.values(comparison);
  if (vals.some((v) => v === 'worse')) return 'worse';
  return 'pass';
}

// ---------- snapshot ----------
export function loadSnapshots({ root = ROOT } = {}) {
  const p = join(root, BENCH_FILE);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

export async function measureAll({ root = ROOT } = {}) {
  const [eval_recall, calibration_ece, seeded_contradiction, self_critique_precision, prediction_accuracy] =
    [measureEvalRecall({ root }), measureCalibrationEce({ root }),
     await measureSeededContradiction({ root }), measureSelfCritique({ root }),
     await measurePredictionAccuracy({ root })];
  return { eval_recall, calibration_ece, seeded_contradiction, self_critique_precision, prediction_accuracy };
}

// A5: explicit construction in the declared key order — JSON.stringify preserves it.
export async function buildSnapshot({ root = ROOT, at = new Date().toISOString(), runId, language } = {}) {
  const metrics = { ...(await measureAll({ root })), language_score: language || { status: 'no-data', reason: 'not measured' } };
  const prevs = loadSnapshots({ root });
  const prev = prevs.length ? prevs[prevs.length - 1] : null;
  const comparison = prev ? compareMetrics({ metrics }, prev) : null;
  const composite = prev ? compositeVerdict(comparison) : 'baseline';
  return {
    run_id: runId || ('ab-' + Date.now().toString(36)),
    at,
    benchmark_version: AWARENESS_VERSION,
    metrics,
    comparison: comparison || Object.fromEntries(Object.keys(DIRECTIONS).map((k) => [k, 'no-data'])),
    composite,
  };
}

// ---------- rendering ----------
function fmtDir(status) {
  return { better: '↗', same: '→', worse: '↘', 'no-data': '·' }[status] || '?';
}

export function renderText(snap) {
  const L = [];
  // A4: first run must read BASELINE, never PASS.
  L.push(`awareness-benchmark v${snap.benchmark_version} — composite ${snap.composite.toUpperCase()}${snap.composite === 'baseline' ? ' (first run, no prior snapshot)' : ''}`);
  const m = snap.metrics, c = snap.comparison;
  const er = m.eval_recall;
  L.push(`  eval_recall: ${er.status === 'measured' ? `${er.passed}/${er.total} (floor ${er.floor}, false memories ${er.false_memories})` : 'no-data: ' + er.reason} [${fmtDir(c.eval_recall)} ${c.eval_recall}]`);
  const ce = m.calibration_ece;
  L.push(`  calibration_ece: ${ce.status === 'measured' ? `ECE ${ce.value} (lower better)` : 'no-data: ' + ce.reason} [${fmtDir(c.calibration_ece)} ${c.calibration_ece}]`);
  const sc = m.seeded_contradiction;
  L.push(`  seeded_contradiction: ${sc.status === 'measured' ? `verdict ${sc.find_rate_verdict} (${sc.detected}/${sc.seeded}, fp ${sc.false_positives}) · surprise-v2 top-${SEED_TOPK} ${sc.find_rate_v2} (${sc.hits}/${sc.seeded}) · seed ${sc.seed}` : 'n/a'} [${fmtDir(c.seeded_contradiction)} ${c.seeded_contradiction}]`);
  const sp = m.self_critique_precision;
  L.push(`  self_critique_precision: ${sp.status === 'measured' ? `${sp.value} (TP ${sp.tp} / FP ${sp.fp}, ${sp.bundles} bundles)` : 'no-data: ' + sp.reason} [${fmtDir(c.self_critique_precision)} ${c.self_critique_precision}]`);
  const pa = m.prediction_accuracy;
  L.push(`  prediction_accuracy: ${pa.status === 'measured' ? `${pa.value} (${pa.resolved} resolved, mean_brier ${pa.mean_brier})` : 'no-data: ' + pa.reason} [${fmtDir(c.prediction_accuracy)} ${c.prediction_accuracy}]`);
  const ls = m.language_score;
  if (ls) L.push(`  language_score: ${ls.status === 'measured' ? `${ls.value} (floor ${ls.floor ?? 'unset'}${ls.floor_initialized ? ', initialized this run' : ''}, weight 0, seed ${ls.seed})` : 'no-data: ' + ls.reason}`);
  if (snap.composite === 'worse') L.push('  MEASUREMENT-RULE TRIGGER: a metric regressed — do not proceed past this build without re-examining the change.');
  return L.join('\n');
}

export function renderJson(snap) { return JSON.stringify(snap, null, 2); }

export const AWARENESS_BENCHMARK_USAGE = `brain awareness-benchmark [--json] [--report] [--record]
MASTER-PLAN Phase 3 "Judge Thyself" system 3 of 3: the Awareness Benchmark
extension. Measures 5 metacognition metrics and compares each to the previous
recorded snapshot, direction-aware: eval_recall (floor 35/38, 0 false memories),
calibration_ece, seeded_contradiction_find_rate (verdict R-3 primary,
surprise-v2 secondary), self_critique_precision, prediction_accuracy.
--report (default) prints the measurement. --record additionally appends the
snapshot row to .brain/awareness-benchmark.jsonl (append-only, .brain is
gitignored). Read-only otherwise; the seeded probe runs in os.tmpdir().
Exit 0 composite pass | baseline | no-data; 2 composite WORSE (measurement-rule
trigger) | LANGUAGE_REGRESSION | FLOOR_UNINITIALIZED (metric 6, weight 0); 1 usage/corrupt.
LOCAL-ONLY, zero-dep. Metric 6 (language-gym) uses the box model only when reachable, else no-data.`;

export function parseArgs(argv) {
  const a = { json: false, record: false, report: false, help: false, error: null };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--record') a.record = true;
    else if (t === '--report') a.report = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else { a.error = `unknown flag ${t}`; break; }
  }
  return a;
}

export async function runAwarenessBenchmark({ root = ROOT, argv, languageRunner, now, sha }) {
  const a = parseArgs(argv);
  if (a.error) throw new BenchError('USAGE', a.error);
  if (a.help) return { help: true, output: AWARENESS_BENCHMARK_USAGE, exitCode: 0 };
  // Metric 6 floor check runs BEFORE the composite and independently of it.
  const language = await measureLanguageScore({ root, runner: languageRunner });
  const floorErr = checkLanguageFloor({ root, language, now, sha });
  if (floorErr) return { code: floorErr.code, output: `awareness-benchmark: ${floorErr.code}: ${floorErr.message}`, exitCode: 2 };
  const snap = await buildSnapshot({ root, language });
  if (a.record) {
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, BENCH_FILE), JSON.stringify(snap) + '\n', { flag: 'a' });
  }
  return { snapshot: snap, output: a.json ? renderJson(snap) : renderText(snap), exitCode: snap.composite === 'worse' ? 2 : 0 };
}

async function main(argv) {
  try {
    const res = await runAwarenessBenchmark({ root: ROOT, argv });
    (res.exitCode === 2 && res.code ? console.error : console.log)(res.output);
    process.exitCode = res.exitCode;
  } catch (e) {
    if (e instanceof BenchError && e.code === 'USAGE') { console.error(`awareness-benchmark: ${e.message}\n${AWARENESS_BENCHMARK_USAGE}`); process.exitCode = 1; }
    else { console.error(`awareness-benchmark: ${e.code || 'FAILED'}: ${e.message}`); process.exitCode = 1; }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
