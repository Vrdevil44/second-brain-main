// KP2 calibration-tracker tests — all green required. Fixture-first: no writes
// outside the tmp root; raw stores are diffed before/after for the zero-write
// invariant. Test-honesty: assertions on numbers the spec mandates, never on
// "moving the right direction".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { readdirSync, copyFileSync } from 'node:fs';
import { measureCalibrationEce } from '../scripts/awareness-benchmark.mjs';
import {
  validatePredictionRow, validateOutcomeRow, readPredictions, readOutcomes,
  trackPredictions, resolveOutcomes, computeCurve, renderReport, writeCurve,
  _internal_correctedFor, parseArgs, runCalibration,
  TAG_CONFIDENCE_MAP, MIN_BIN_N, CalibrationError,
} from '../scripts/calibration-tracker.mjs';

process.env.BRAIN_NOW = '2026-10-19T12:00:00Z';
const NOW = '2026-10-19T12:00:00.000Z';

const qrow = (id, state, created, ttl = 14, answer = null) => ({
  id, question: `calibration fixture question ${id}`, answer,
  asked_to: 'max', priority: 'normal', state, ttl_days: ttl,
  created_at: created, answered_at: answer ? created : null,
  linked_demand_id: null, ev: [`F-0001`], class: 'general', source: 'max',
  history: [{ state: 'queued', at: created, note: 'filed' }],
});
const tagrow = (qid, tag, entropy) => ({
  qid, tag, entropy, clusters: 2, n_samples: 5, model: 'qwen2.5:1.5b', sampled_at: NOW,
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kp2-'));
  const hb = mkdtempSync(join(tmpdir(), 'kp2hb-'));
  mkdirSync(join(root, '.brain'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({
    updated: '2026-10-19T11:00:00.000Z',
    weights: { 'F-0001': 0.9, 'F-0002': 0.82, 'F-0003': 0.35, 'F-0004': 0.15, 'F-0005': 0.62, 'F-0006': 0.51 },
  }));
  writeFileSync(join(root, '.brain', 'boundary-tags.jsonl'), [
    tagrow('Q-1001', 'known', 0.2),
    tagrow('Q-1002', 'shaky', 0.8),
    tagrow('Q-1003', 'unknown-zone', 1.5),
    tagrow('Q-1004', 'known', 0.1),
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(root, 'core', 'demand-questions.jsonl'), [
    qrow('Q-1001', 'answered', '2026-10-10', 14, 'yes, answered'),
    qrow('Q-1002', 'queued', '2026-10-18'),          // open
    qrow('Q-1003', 'queued', '2026-09-01'),          // ttl-expired
    qrow('Q-1004', 'queued', '2026-10-18'),          // open
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(root, 'core', 'facts.jsonl'), [
    JSON.stringify({ id: 'C-0001', text: 't1', ev: 'F-0001', conf: 'confirmed', state: 'confirmed', class: 'general', recorded: '2026-10-01', origin: 'F-0001' }),
    JSON.stringify({ id: 'C-0003', text: 't3', ev: 'F-0003', conf: 'inferred', state: 'inferred', class: 'general', recorded: '2026-10-01', origin: 'F-0003' }),
  ].join('\n') + '\n');
  writeFileSync(join(hb, 'requirements.md'),
    '# DEMANDS — beat 1\n- No contradictions this beat.\nUNACCEPTABLE: F-0002 contradicts the record\n');
  return { root, hb };
}

const rawPaths = (root) => [
  join(root, '.brain', 'gravity.json'),
  join(root, '.brain', 'boundary-tags.jsonl'),
  join(root, 'core', 'demand-questions.jsonl'),
  join(root, 'core', 'facts.jsonl'),
];
const snapshot = (root) => new Map(rawPaths(root).map((p) => [p, readFileSync(p, 'utf8')]));
const assertUnchanged = (root, snap, label) => {
  for (const [p, before] of snap) assert.equal(readFileSync(p, 'utf8'), before, `${label}: raw store changed: ${p}`);
};

// ---- validation ----
test('validatePredictionRow: unknown key refused; confidence range enforced', () => {
  const good = { predict_id: 'C-fact-F-0001-20261019', kind: 'fact', subject_id: 'F-0001', confidence: 0.9, recorded_at: NOW, basis: 'gravity.json@2026-10-19' };
  assert.ok(validatePredictionRow(good).ok);
  assert.ok(!validatePredictionRow({ ...good, extra: 1 }).ok);
  assert.ok(!validatePredictionRow({ ...good, confidence: 1.5 }).ok);
  assert.ok(!validatePredictionRow({ ...good, basis: 'some free text note' }).ok);
  assert.ok(validatePredictionRow({ ...good, basis: 'boundary-tags.jsonl:deadbeef' }).ok);
});

test('validateOutcomeRow: basis bounded; abstain rejected', () => {
  const good = { predict_id: 'C-fact-F-0001-20261019', outcome: 0, resolved_at: NOW, basis: 'requirements.md@0123456789ab' };
  assert.ok(validateOutcomeRow(good).ok);
  assert.ok(!validateOutcomeRow({ ...good, outcome: 0.5 }).ok);
  assert.ok(!validateOutcomeRow({ ...good, basis: 'requirements.md' }).ok);
  assert.ok(!validateOutcomeRow({ ...good, basis: 'saw it in chat' }).ok);
});

// ---- track ----
test('track: gravity weights become fact predictions; one per subject for life', () => {
  const { root, hb } = fixture();
  const r = trackPredictions({ root, hbDir: hb });
  assert.equal(r.ok, true);
  // F-0001 confirmed-at-track, F-0002 contradicted-at-track => skipped (2).
  // Tracked: F-0003..F-0006 (4 facts) + Q-1002, Q-1003, Q-1004 (3 question-tags) = 7 total.
  // Q-1001 skipped (answered); Q-1003 now tracked (ttl-expired no longer skipped per F2).
  assert.equal(r.tracked, 4 + 3);
  const preds = readPredictions({ root });
  const facts = preds.filter((p) => p.kind === 'fact');
  assert.equal(facts.length, 4);
  assert.equal(facts.find((p) => p.subject_id === 'F-0003').confidence, 0.35);
  const qt = preds.filter((p) => p.kind === 'question-tag').map((p) => p.subject_id).sort();
  assert.deepEqual(qt, ['Q-1002', 'Q-1003', 'Q-1004']);
  assert.equal(preds.length, 7);
  const skipped = new Map(r.skipped.map((s) => [s.predict_id, s.reason]));
  assert.equal(skipped.get('C-fact-F-0001-20261019'), 'outcome-already-decided');
  assert.equal(skipped.get('C-fact-F-0002-20261019'), 'outcome-already-decided');
  const r2 = trackPredictions({ root, hbDir: hb });
  assert.equal(r2.tracked, 0); // dedupe: one per subject for life
  assert.equal(readPredictions({ root }).length, 7);
});

test('track: look-ahead ban — open questions tracked; ttl-expired now tracked (M2/F2)', () => {
  const { root } = fixture();
  const r = trackPredictions({ root });
  const reasons = new Map(r.skipped.map((s) => [s.predict_id, s.reason]));
  assert.equal(reasons.get('C-question-tag-Q-1001-20261019'), 'already-answered');
  // Q-1003 now tracked per F2 (ttl-expired no longer skipped)
  assert.ok(r.tracked_ids.includes('C-question-tag-Q-1003-20261019'));
  const qt = readPredictions({ root }).filter((p) => p.kind === 'question-tag').map((p) => p.subject_id).sort();
  assert.deepEqual(qt, ['Q-1002', 'Q-1003', 'Q-1004']);
});

test('track: question-tag prediction IS the tag->confidence map (M1)', () => {
  const { root } = fixture();
  trackPredictions({ root });
  const qt = new Map(readPredictions({ root }).filter((p) => p.kind === 'question-tag').map((p) => [p.subject_id, p]));
  assert.equal(qt.get('Q-1002').confidence, TAG_CONFIDENCE_MAP.shaky);
  assert.equal(qt.get('Q-1004').confidence, TAG_CONFIDENCE_MAP.known);
});

test('track: F1 — contradicted-at-track fact skipped (M4 superseded by invariant 4)', () => {
  const { root, hb } = fixture(); // requirements.md already contradicts F-0002
  const r = trackPredictions({ root, hbDir: hb });
  // F-0002 contradicted-at-track must be skipped with 'outcome-already-decided'
  const skipped = r.skipped.find((s) => s.predict_id === 'C-fact-F-0002-20261019');
  assert.ok(skipped);
  assert.equal(skipped.reason, 'outcome-already-decided');
  // Verify F-0002 does NOT appear in predictions
  const preds = readPredictions({ root });
  assert.ok(!preds.find((p) => p.subject_id === 'F-0002'));
});

test('track: corrupt predictions file refuses, zero writes', () => {
  const { root } = fixture();
  writeFileSync(join(root, '.brain', 'calibration-predictions.jsonl'), '# header\nnot-json\n');
  const snap = snapshot(root);
  assert.throws(() => trackPredictions({ root }), (e) => e instanceof CalibrationError && e.code === 'CALIBRATION_CORRUPT');
  assertUnchanged(root, snap, 'corrupt-refuse');
});

test('track: basis is row-hash pointer, never text (M5)', () => {
  const { root } = fixture();
  trackPredictions({ root });
  for (const p of readPredictions({ root }).filter((p) => p.kind === 'question-tag')) {
    assert.match(p.basis, /^boundary-tags\.jsonl:[0-9a-f]{8}$/);
  }
});

// ---- resolve ----
test('resolve: contradiction-wins (A3) for a contradiction that lands AFTER track', () => {
  const { root, hb } = fixture();
  // track with a CLEAN requirements.md: F-0002 is not yet contradicted at track time
  writeFileSync(join(hb, 'requirements.md'), '# DEMANDS — beat 1\n- No contradictions this beat.\n');
  const tr = trackPredictions({ root, hbDir: hb });
  assert.ok(tr.tracked_ids.includes('C-fact-F-0002-20261019'), 'F-0002 tracked before the contradiction');
  // the contradiction lands AFTER track
  writeFileSync(join(hb, 'requirements.md'), '# DEMANDS — beat 1\nUNACCEPTABLE: F-0002 contradicts the record\n');
  const r = resolveOutcomes({ root, hbDir: hb });
  const out = readOutcomes({ root });
  assert.equal(out.get('C-fact-F-0002-20261019').outcome, 0);
  assert.match(out.get('C-fact-F-0002-20261019').basis, /^requirements\.md@[0-9a-f]{12}$/);
  assert.ok(r.resolved >= 1);
});

test('resolve: fact confirmed AFTER track resolves 1', () => {
  const { root, hb } = fixture();
  // remove the confirmed F-0001 row from the fixture facts.jsonl before track
  const fp = join(root, 'core', 'facts.jsonl');
  const rows = readFileSync(fp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  writeFileSync(fp, rows.filter((r) => r.origin !== 'F-0001').map((r) => JSON.stringify(r)).join('\n') + '\n');
  const tr = trackPredictions({ root, hbDir: hb });
  assert.ok(tr.tracked_ids.includes('C-fact-F-0001-20261019'), 'F-0001 tracked before confirmation');
  // the confirmation lands AFTER track
  writeFileSync(fp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  resolveOutcomes({ root, hbDir: hb });
  const out = readOutcomes({ root });
  assert.equal(out.get('C-fact-F-0001-20261019').outcome, 1);
  assert.match(out.get('C-fact-F-0001-20261019').basis, /^facts\.jsonl@[0-9a-f]{12}$/);
});

test('resolve: question-tag answered -> 1, expired unanswered stays open', () => {
  const { root, hb } = fixture();
  // track first, then answer Q-1002 so its outcome resolves
  trackPredictions({ root });
  const qp = join(root, 'core', 'demand-questions.jsonl');
  const rows = readFileSync(qp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  rows.find((q) => q.id === 'Q-1002').state = 'answered';
  rows.find((q) => q.id === 'Q-1002').answer = 'now answered';
  rows.find((q) => q.id === 'Q-1002').history.push({ state: 'answered', at: NOW, note: 'answered' });
  writeFileSync(qp, rows.map((q) => JSON.stringify(q)).join('\n') + '\n');
  resolveOutcomes({ root, hbDir: hb });
  const out = readOutcomes({ root });
  assert.equal(out.get('C-question-tag-Q-1002-20261019').outcome, 1);
  // F2: Q-1003 expired-unanswered -> no outcome row, prediction stays open
  assert.ok(!out.has('C-question-tag-Q-1003-20261019'));
  const preds = readPredictions({ root });
  assert.ok(preds.find((p) => p.predict_id === 'C-question-tag-Q-1003-20261019'));
  // Q-1004 still open -> no outcome row
  assert.ok(!out.has('C-question-tag-Q-1004-20261019'));
});

test('resolve: M3 idempotent — already-resolved predictions are never touched', () => {
  const { root, hb } = fixture();
  trackPredictions({ root, hbDir: hb });
  // answer Q-1002 so the first resolve writes an outcome row
  const qp = join(root, 'core', 'demand-questions.jsonl');
  const rows = readFileSync(qp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  rows.find((q) => q.id === 'Q-1002').state = 'answered';
  rows.find((q) => q.id === 'Q-1002').answer = 'now answered';
  writeFileSync(qp, rows.map((q) => JSON.stringify(q)).join('\n') + '\n');
  resolveOutcomes({ root, hbDir: hb });
  const before = readFileSync(join(root, '.brain', 'calibration-outcomes.jsonl'), 'utf8');
  // change the evidence so F-0002 is no longer contradicted
  writeFileSync(join(hb, 'requirements.md'), '# clean beat\n');
  const r = resolveOutcomes({ root, hbDir: hb });
  assert.equal(r.resolved, 0);
  assert.equal(readFileSync(join(root, '.brain', 'calibration-outcomes.jsonl'), 'utf8'), before);
  assert.equal(readOutcomes({ root }).get('C-question-tag-Q-1002-20261019').outcome, 1); // outcome stands
});

test('resolve: corrupt question store refuses, zero writes', () => {
  const { root, hb } = fixture();
  trackPredictions({ root });
  writeFileSync(join(root, 'core', 'demand-questions.jsonl'), 'broken\n');
  const snap = snapshot(root);
  assert.throws(() => resolveOutcomes({ root, hbDir: hb }), (e) => e instanceof CalibrationError && e.code === 'CORRUPT_QUESTIONS');
  assert.ok(!existsSync(join(root, '.brain', 'calibration-outcomes.jsonl')));
  assertUnchanged(root, snap, 'resolve-refuse');
});

// ---- curve ----
test('curve math: hand-computed bins, ECE, provisional flag', () => {
  const { root } = fixture();
  // craft deterministic outcomes: 10 predictions in bin 0.8-0.9, 6 hits
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push({ predict_id: `C-fact-F-${1000 + i}-20261019`, kind: 'fact', subject_id: `F-${1000 + i}`, confidence: 0.85, recorded_at: NOW, basis: 'gravity.json' });
  writeFileSync(join(root, '.brain', 'calibration-predictions.jsonl'), `# KP2\n${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const outs = rows.map((r, i) => ({ predict_id: r.predict_id, outcome: i < 6 ? 1 : 0, resolved_at: NOW, basis: 'requirements.md@0123456789ab' }));
  writeFileSync(join(root, '.brain', 'calibration-outcomes.jsonl'), `# KP2\n${outs.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const { curve } = computeCurve({ root });
  const b = curve.bins[8];
  assert.equal(b.n, 10);
  assert.equal(b.hit_rate, 0.6);
  assert.equal(b.mean_conf, 0.85);
  assert.equal(b.correction, -0.25);
  assert.equal(b.provisional, false);
  assert.equal(curve.bins[0].provisional, true);
  assert.equal(curve.bins[0].correction, 0);
  assert.equal(curve.ece, 0.25); // only bin 8 populated: |0.6-0.85| * 1
  assert.equal(curve.resolved, 10);
});

test('_internal_correctedFor: correction applied, clamped, weight=0 is identity', () => {
  const curve = { bins: Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 10, hit_rate: 0.6, mean_conf: 0.85, correction: -0.25, provisional: false })) };
  assert.equal(_internal_correctedFor(0.85, curve).corrected, 0.6);
  assert.equal(_internal_correctedFor(0.85, curve, 0).corrected, 0.85); // rollback: weight 0 -> identity
  assert.equal(_internal_correctedFor(0.85, curve, 0).provisional, false);
  const thin = { bins: Array.from({ length: 10 }, (_, i) => ({ lo: i / 10, hi: (i + 1) / 10, n: 2, hit_rate: 0, mean_conf: 0.5, correction: 0, provisional: true })) };
  assert.equal(_internal_correctedFor(0.85, thin).corrected, 0.85); // provisional -> identity
  assert.equal(_internal_correctedFor(0.02, curve).corrected, 0.01); // clamped
  assert.equal(_internal_correctedFor(0.85, null).corrected, 0.85); // no curve -> identity
});

// ---- determinism ----
test('determinism: same fixture -> byte-identical files', () => {
  const mk = () => { const { root, hb } = fixture(); trackPredictions({ root }); resolveOutcomes({ root, hbDir: hb }); writeCurve({ root }); return root; };
  const a = mk(), b = mk();
  for (const f of ['.brain/calibration-predictions.jsonl', '.brain/calibration-outcomes.jsonl', '.brain/calibration.json']) {
    const fa = readFileSync(join(a, f), 'utf8'), fb = readFileSync(join(b, f), 'utf8');
    // timestamps identical via BRAIN_NOW; only the predict-day stamp matters
    assert.equal(fa, fb, `deterministic: ${f}`);
  }
});

// ---- CLI ----
test('CLI: parseArgs + default run; worst-of-steps exit code (A5)', () => {
  assert.deepEqual(parseArgs([]), { json: false, track: true, resolve: true, report: true });
  assert.ok(parseArgs(['--nope']).error);
  const { root } = fixture();
  const r = runCalibration({ root, ...parseArgs([]) });
  assert.equal(r.exitCode, 0);
  assert.ok(existsSync(join(root, '.brain', 'calibration.json')));
  assert.match(r.text, /calibration report/);
});

test('CLI: report renders the bin table', () => {
  const { root } = fixture();
  trackPredictions({ root });
  const curve = writeCurve({ root });
  const txt = renderReport({ curve });
  assert.match(txt, /ECE=/);
  assert.match(txt, /0\.8-0\.9/);
});

// ---- zero-write invariant ----
test('full run: raw stores byte-identical (invariant 1+2)', () => {
  const { root, hb } = fixture();
  const snap = snapshot(root);
  runCalibration({ root, ...parseArgs([]) });
  assertUnchanged(root, snap, 'full-run');
});

// ---- KP2 cloud-findings fixes (F1/F2/M1/F3/F4/F5/F6/F8) ----
test('F1: confirmed-at-track fact skipped with outcome-already-decided', () => {
  const { root, hb } = fixture(); // hb facts.jsonl confirms F-0001 (state=confirmed, origin F-0001)
  const r = trackPredictions({ root, hbDir: hb });
  const skipped = r.skipped.find((s) => s.predict_id === 'C-fact-F-0001-20261019');
  assert.ok(skipped, 'F-0001 must be skipped');
  assert.equal(skipped.reason, 'outcome-already-decided');
  // skips are recorded in the run result only, never persisted (A3)
  assert.ok(!readPredictions({ root }).find((p) => p.subject_id === 'F-0001'));
});

test('F2b: resolve leaves a TTL-expired-unanswered question open', () => {
  const { root, hb } = fixture();
  trackPredictions({ root });
  resolveOutcomes({ root, hbDir: hb });
  const out = readOutcomes({ root });
  assert.ok(!out.has('C-question-tag-Q-1003-20261019'), 'no outcome row for expired-unanswered');
  assert.ok(readPredictions({ root }).find((p) => p.predict_id === 'C-question-tag-Q-1003-20261019'), 'prediction stays open');
});

test('M1: resolved question-tag rows never enter bins/ECE (right-censored)', () => {
  const { root, hb } = fixture();
  trackPredictions({ root, hbDir: hb });
  // answer Q-1002 so its question-tag prediction resolves
  const qp = join(root, 'core', 'demand-questions.jsonl');
  const rows = readFileSync(qp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  rows.find((q) => q.id === 'Q-1002').state = 'answered';
  rows.find((q) => q.id === 'Q-1002').answer = 'now answered';
  writeFileSync(qp, rows.map((q) => JSON.stringify(q)).join('\n') + '\n');
  resolveOutcomes({ root, hbDir: hb });
  const { curve } = computeCurve({ root });
  // one resolved row (the answered question-tag); zero rows may enter bins until a negative terminal state exists
  assert.equal(curve.resolved, 1);
  assert.equal(curve.bins.reduce((a, b) => a + b.n, 0), 0);
});

test('F3a: one prediction per (kind, subject_id) for life across day stamps', () => {
  const { root, hb } = fixture();
  const r1 = trackPredictions({ root, hbDir: hb, now: new Date('2026-10-19T12:00:00Z') });
  assert.equal(r1.tracked, 7); // 4 facts + 3 question-tags (F-0001/F-0002 skipped, Q-1001 answered)
  const r2 = trackPredictions({ root, hbDir: hb, now: new Date('2026-10-20T12:00:00Z') });
  assert.equal(r2.tracked, 0); // new day-stamp, same subjects: nothing re-tracked
});

test('F3b: readPredictions refuses duplicate predict_ids (CALIBRATION_CORRUPT)', () => {
  const { root } = fixture();
  trackPredictions({ root });
  const predFile = join(root, '.brain', 'calibration-predictions.jsonl');
  const first = readFileSync(predFile, 'utf8').split('\n').find((l) => l.trim() && !l.trim().startsWith('#'));
  writeFileSync(predFile, readFileSync(predFile, 'utf8') + first + '\n');
  assert.throws(() => readPredictions({ root }), (e) => e instanceof CalibrationError && e.code === 'CALIBRATION_CORRUPT');
});

test('F4a: module loads from a path containing spaces', () => {
  const spaceDir = join(tmpdir(), 'kp2 space dir');
  mkdirSync(join(spaceDir, 'scripts'), { recursive: true });
  // the module imports siblings (boundary-probe.mjs, question-store.mjs) — copy the whole scripts dir
  const scriptsSrc = new URL('../scripts/', import.meta.url);
  for (const f of readdirSync(scriptsSrc)) copyFileSync(new URL(f, scriptsSrc), join(spaceDir, 'scripts', f));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { pathToFileURL } from 'node:url';\n` +
    `const m = await import(pathToFileURL(${JSON.stringify(join(spaceDir, 'scripts', 'calibration-tracker.mjs'))}));\n` +
    `const v = m.validatePredictionRow({ predict_id: 'C-fact-F-0001-20261019', kind: 'fact', subject_id: 'F-0001', confidence: 0.9, recorded_at: '2026-10-19T12:00:00.000Z', basis: 'gravity.json@2026-10-19' });\n` +
    `if (!v.ok) process.exit(1);`],
    { encoding: 'utf8' });
  assert.equal(r.status, 0, `module must load from spaced path: ${r.stderr}`);
});

test('F4b: source derives the repo root via fileURLToPath(import.meta.url)', () => {
  const src = readFileSync(new URL('../scripts/calibration-tracker.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('fileURLToPath(import.meta.url)'), 'module must use fileURLToPath for path derivation');
});

test('F5a: default run computes in memory — corrupt store refuses with zero writes', () => {
  const { root } = fixture();
  // corrupt facts.jsonl: track succeeds (appends), resolve refuses -> pre-fix writes happened
  writeFileSync(join(root, 'core', 'facts.jsonl'), 'not-json\n');
  const predFile = join(root, '.brain', 'calibration-predictions.jsonl');
  const before = existsSync(predFile) ? readFileSync(predFile, 'utf8') : null;
  const r = runCalibration({ root, track: true, resolve: true });
  assert.equal(r.ok, false);
  assert.equal(r.exitCode, 2);
  const after = existsSync(predFile) ? readFileSync(predFile, 'utf8') : null;
  assert.equal(after, before, 'zero writes on refusal');
});

test('F5b: track-only run is not blocked by a corrupt facts store with no open fact predictions (M6 gating)', () => {
  const { root } = fixture();
  writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({ updated: '2026-10-19T12:00:00.000Z', weights: {} }));
  writeFileSync(join(root, 'core', 'facts.jsonl'), 'not-json\n');
  // M6: with no fact candidates, the F1 evidence sets must not be read — track succeeds
  const r = trackPredictions({ root });
  assert.equal(r.ok, true);
});

test('F6a: writeCurve writes pure JSON with _note first', () => {
  const { root } = fixture();
  trackPredictions({ root });
  writeCurve({ root });
  const raw = readFileSync(join(root, '.brain', 'calibration.json'), 'utf8');
  const parsed = JSON.parse(raw); // throws if a '#' header is present
  assert.ok(!raw.startsWith('#'), 'no comment header');
  assert.equal(Object.keys(parsed)[0], '_note', '_note is the first key');
  assert.ok(parsed._note.includes('safe to delete'), '_note preserves the safe-to-delete message');
});

test('F6b: old #-headed calibration.json still parses through the awareness-benchmark consumer', () => {
  const { root } = fixture();
  writeFileSync(join(root, '.brain', 'calibration.json'), '# KP2 old header\n{"ece": 0.05, "version": "1.0.0"}\n');
  // the consumer strips '#' lines before parsing (its own tested behavior)
  const m = measureCalibrationEce({ root });
  assert.equal(m.status, 'measured');
  assert.equal(m.value, 0.05);
});

test('F8a: held lock refuses the run — CALIBRATION_LOCKED, message names the file + safe removal', () => {
  const { root } = fixture();
  const lockFile = join(root, '.brain', 'calibration.lock');
  writeFileSync(lockFile, 'held');
  const snap = snapshot(root);
  const r = runCalibration({ root, track: true });
  assert.equal(r.ok, false);
  assert.equal(r.exitCode, 2);
  assert.equal(r.code, 'CALIBRATION_LOCKED');
  const msg = `${r.reason} ${r.text}`;
  assert.match(msg, /calibration\.lock/, 'message names the lock file');
  assert.match(msg, /safe to remove|remove when|delete after/i, 'message states when removal is safe');
  assertUnchanged(root, snap, 'locked-run');
});

test('F8b: the lock is released even when a step throws', () => {
  const { root } = fixture();
  writeFileSync(join(root, '.brain', 'calibration-predictions.jsonl'), 'not-json\n');
  const r = runCalibration({ root, track: true });
  assert.equal(r.ok, false); // step threw and was caught
  assert.ok(!existsSync(join(root, '.brain', 'calibration.lock')), 'lock released in finally');
});
