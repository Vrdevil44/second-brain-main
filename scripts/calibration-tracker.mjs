// calibration-tracker — MASTER-PLAN Part 1 "Know Thyself", system 2 of 5 (KP2).
// Bin the brain's confidence scores, track hit-rate per bin, output corrected
// confidence alongside raw. Pure arithmetic: $0, no model calls, no network.
// Research: consciousness-growth-research.md Recommendation B.
// Design: spec kp2-calibration-spec-v1.md (hidden_files), API-seat Sonnet
// stage-3 APPROVE-WITH-CHANGES (M1-M7 applied, A2/A4/A5/A6 adopted).
//
// Every confidence the brain assigns is recorded as a prediction; each prediction
// resolves against a DETERMINISTIC external outcome (never the brain judging
// itself). Hit-rate per confidence bin -> correction curve in
// .brain/calibration.json. Raw confidence is never modified anywhere; the curve
// is a separate file. Rollback = delete the three new files (they carry a header
// saying exactly that); the brain never reads them in KP2.
//
// INVARIANTS (9): (1) zero writes outside .brain/; (2) raw stores (gravity.json,
// boundary-tags.jsonl, the question store, facts.jsonl, requirements.md)
// byte-identical after any command; (3) corrupt state -> refuse with code, zero
// writes; (4) look-ahead ban: never track a prediction whose outcome is already
// decided at track time; (5) deterministic: same fixture + evidence ->
// byte-identical outputs; (6) outcome rows are {0,1} ground truth only —
// "abstain" is rejected by design (review M6), stale predictions stay open;
// (7) .brain/calibration.json is valid JSON (the safe-to-delete note is its
// first "_note" field); (8) every write run holds .brain/calibration.lock for
// the WHOLE run; (9) post-fix history is never rewritten — outcome rows already
// in calibration-outcomes.jsonl (including pre-KP2-fix TTL-expiry zeros, a known
// caveat kept as history) are append-only and never edited or deleted.
//
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 refused/corrupt.
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { readLatestTags, TAGS_FILE } from './boundary-probe.mjs';
import { readQuestions } from './question-store.mjs';
import { acquireLock } from './node-observer-state.mjs';

export const CALIBRATION_VERSION = '1.0.0';
export const PREDICTIONS_FILE = '.brain/calibration-predictions.jsonl';
export const OUTCOMES_FILE = '.brain/calibration-outcomes.jsonl';
export const CURVE_FILE = '.brain/calibration.json';
export const LOCK_FILE = '.brain/calibration.lock';
// The fixed heartbeat path — read-only, same constant core-gravity.mjs uses.
export const HB_DIR = join(homedir(), 'workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat');
export const REQUIREMENTS_FILE = join(HB_DIR, 'requirements.md');

// A6: every file we write says it is safe to delete.
export const FILE_NOTE = 'KP2 calibration-tracker — derived data, safe to delete; the brain ignores these files if absent';
export const FILE_HEADER = `# ${FILE_NOTE}`; // jsonl ledgers keep the '#' header; calibration.json carries FILE_NOTE as "_note" (valid JSON)

export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

// M1+A2: the tag->confidence mapping IS the prediction. Arbitrary seed values;
// KP-future may derive from tag+entropy. Named + auditable, fixed forever.
export const TAG_CONFIDENCE_MAP = { known: 0.85, shaky: 0.50, 'unknown-zone': 0.15 };

export const KINDS = ['fact', 'question-tag'];
export const PREDICTION_KEYS = ['predict_id', 'kind', 'subject_id', 'confidence', 'recorded_at', 'basis'];
export const OUTCOME_KEYS = ['predict_id', 'outcome', 'resolved_at', 'basis'];
export const MIN_BIN_N = 5; // bins with n < MIN_BIN_N are provisional: correction forced to 0

const PRED_ID_RE = /^C-(fact|question-tag)-[A-Z]-\d{4,}-\d{8}$/;
const FID_RE = /\bF-\d{4,}\b/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

export class CalibrationError extends Error { constructor(code, reason) { super(reason); this.name = 'CalibrationError'; this.code = code; } }
const refuse = (code, reason) => { throw new CalibrationError(code, reason); };

const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const dayStamp = (d) => `${String(d.getUTCFullYear()).padStart(4, '0')}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
const round3 = (n) => Math.round(n * 1000) / 1000;
const sha12 = (s) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12);
const iso = (d) => d.toISOString();

function atomicAppend(p, lines) {
  mkdirSync(dirname(p), { recursive: true });
  const cur = existsSync(p) ? readFileSync(p, 'utf8') : '';
  const head = cur === '' ? `${FILE_HEADER}\n` : cur;
  const tail = cur && !cur.endsWith('\n') ? '\n' : '';
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, head + tail + lines.join('\n') + '\n');
  renameSync(tmp, p);
}

// ---------- validation ----------
// validatePredictionRow(r) -> {ok:true} | {ok:false, error}; strict, unknown keys refused.
export function validatePredictionRow(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'row is not an object' };
  for (const k of Object.keys(r)) if (!PREDICTION_KEYS.includes(k)) return { ok: false, error: `unknown key "${k}"` };
  if (typeof r.predict_id !== 'string' || !PRED_ID_RE.test(r.predict_id)) return { ok: false, error: 'predict_id must match C-<kind>-<S>-NNNN-YYYYMMDD' };
  if (!KINDS.includes(r.kind)) return { ok: false, error: 'kind must be fact|question-tag' };
  if (typeof r.subject_id !== 'string' || !/^([FQ]-\d{4,})$/.test(r.subject_id)) return { ok: false, error: 'subject_id must be F-NNNN or Q-NNNN' };
  if (typeof r.confidence !== 'number' || !(r.confidence >= 0.01 && r.confidence <= 0.99)) return { ok: false, error: 'confidence must be a number in [0.01, 0.99]' };
  if (typeof r.recorded_at !== 'string' || !ISO_RE.test(r.recorded_at) || Number.isNaN(Date.parse(r.recorded_at))) return { ok: false, error: 'recorded_at must be an ISO date' };
  // M5: basis is a bounded pointer, never text.
  if (typeof r.basis !== 'string' || r.basis.length > 80 || !/^(gravity\.json(@\S{1,24})?|boundary-tags\.jsonl:[0-9a-f]{8})$/.test(r.basis)) return { ok: false, error: 'basis must be a bounded pointer (gravity.json[@…] or boundary-tags.jsonl:<sha8>)' };
  return { ok: true };
}

export function validateOutcomeRow(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'row is not an object' };
  for (const k of Object.keys(r)) if (!OUTCOME_KEYS.includes(k)) return { ok: false, error: `unknown key "${k}"` };
  if (typeof r.predict_id !== 'string' || !PRED_ID_RE.test(r.predict_id)) return { ok: false, error: 'predict_id must match C-<kind>-<S>-NNNN-YYYYMMDD' };
  if (r.outcome !== 0 && r.outcome !== 1) return { ok: false, error: 'outcome must be 0 or 1' };
  if (typeof r.resolved_at !== 'string' || !ISO_RE.test(r.resolved_at) || Number.isNaN(Date.parse(r.resolved_at))) return { ok: false, error: 'resolved_at must be an ISO date' };
  // M3: basis carries the evidence hash/timestamp that made the outcome authoritative.
  if (typeof r.basis !== 'string' || r.basis.length > 80 || !/^(requirements\.md@[0-9a-f]{12}|facts\.jsonl@[0-9a-f]{12}|questions:[0-9a-f]{12})$/.test(r.basis)) return { ok: false, error: 'basis must be requirements.md@<sha12>|facts.jsonl@<sha12>|questions:<sha12>' };
  return { ok: true };
}

// ---------- readers ----------
function readRows(p, validate, corruptCode) {
  if (!existsSync(p)) return [];
  const rows = [];
  for (const [i, line] of readFileSync(p, 'utf8').split('\n').entries()) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    let obj;
    try { obj = JSON.parse(t); } catch { refuse(corruptCode, `unparseable line ${i + 1} in ${p}; refusing rather than skipping rows`); }
    const v = validate(obj);
    if (!v.ok) refuse(corruptCode, `invalid row ${i + 1} in ${p}: ${v.error}`);
    rows.push(obj);
  }
  return rows;
}

export function readPredictions({ root }) {
  const rows = readRows(join(root, PREDICTIONS_FILE), validatePredictionRow, 'CALIBRATION_CORRUPT');
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.predict_id)) refuse('CALIBRATION_CORRUPT', `duplicate prediction ${r.predict_id}; predictions are the ledger, history must not fork`);
    seen.add(r.predict_id);
  }
  return rows;
}

export function readOutcomes({ root }) {
  const m = new Map();
  for (const r of readRows(join(root, OUTCOMES_FILE), validateOutcomeRow, 'CALIBRATION_CORRUPT')) {
    if (m.has(r.predict_id)) refuse('CALIBRATION_CORRUPT', `duplicate outcome for ${r.predict_id}; outcomes are the ledger, history must not fork`);
    m.set(r.predict_id, r);
  }
  return m;
}

const predictId = (kind, subjectId, d) => `C-${kind}-${subjectId}-${dayStamp(d)}`;

function readGravity({ root }) {
  const p = join(root, '.brain', 'gravity.json');
  if (!existsSync(p)) return null;
  let g;
  try { g = JSON.parse(readFileSync(p, 'utf8')); } catch { refuse('CALIBRATION_CORRUPT', '.brain/gravity.json unparseable'); }
  if (!g || typeof g !== 'object' || !g.weights || typeof g.weights !== 'object') refuse('CALIBRATION_CORRUPT', '.brain/gravity.json has no weights map');
  return g;
}

// ---------- track ----------
// Pure: computes the rows to append and the run result; writes nothing (F5).
// `predictions` may be passed in so a caller that already read the ledger does not re-read it.
function planTrack({ root, hbDir = HB_DIR, now = nowDate(), predictions = readPredictions({ root }) }) {
  const existing = new Set(predictions.map((r) => r.predict_id));
  // F3: one prediction per (kind, subject_id) for life. The predict_id's day-stamp is only a
  // recorded-at marker; existing.has(pid) is still kept so a pid can never be duplicated.
  const subjects = new Set(predictions.map((r) => `${r.kind}:${r.subject_id}`));
  const added = [];
  const skipped = [];
  const stamp = dayStamp(now);
  const when = iso(now);
  const take = (row) => { added.push(row); existing.add(row.predict_id); subjects.add(`${row.kind}:${row.subject_id}`); };
  const tracked = (kind, id, pid) => existing.has(pid) || subjects.has(`${kind}:${id}`);

  // kind fact: every gravity weight is a confidence prediction, EXCEPT facts whose outcome is
  // already decided at track time (invariant 4, look-ahead ban): a fact in requirements.md
  // UNACCEPTABLE (outcome 0) or confirmed in core/facts.jsonl (outcome 1) is skipped with reason
  // 'outcome-already-decided' — recorded in the returned run result only, never persisted.
  // KP2-fix F1: this SUPERSEDES spec M4 ("a contradicted fact still generates a prediction"),
  // which contradicted invariant 4 and let trivial same-run resolutions inflate the hit-rate.
  // Deliberate (A2): a fact merely cross-referenced by another fact's origin/ev in a confirmed
  // row also counts as confirmed (same matcher as resolve) and is likewise suppressed.
  const g = readGravity({ root });
  if (g) {
    const gBasis = `gravity.json${g.updated ? `@${g.updated.slice(0, 10)}` : ''}`;
    const candidates = [];
    for (const [fid, w] of Object.entries(g.weights)) {
      if (!FID_RE.test(fid) || typeof w !== 'number') continue;
      const pid = predictId('fact', fid, now);
      if (tracked('fact', fid, pid)) { skipped.push({ predict_id: pid, reason: 'already-tracked' }); continue; }
      candidates.push([fid, w, pid]);
    }
    // M6: evidence files are read only when there is a fact candidate to check.
    let contra = null, confirmed = null;
    if (candidates.length) { contra = readContradictionSet(hbDir); confirmed = readConfirmedSet({ root }); }
    for (const [fid, w, pid] of candidates) {
      if (contra.fids.has(fid) || confirmed.fids.has(fid)) { skipped.push({ predict_id: pid, reason: 'outcome-already-decided' }); continue; }
      take({ predict_id: pid, kind: 'fact', subject_id: fid, confidence: round3(Math.min(0.99, Math.max(0.01, w))), recorded_at: when, basis: gBasis });
    }
  }

  // kind question-tag: the tag->confidence map IS the prediction (M1). Look-ahead ban: skip
  // questions already answered at track time. TTL expiry is NOT a decided outcome (F2): the
  // question store has no expired state, so unanswered questions are tracked whether or not
  // created_at + ttl_days has passed.
  let tags;
  try { tags = readLatestTags({ root }); }
  catch (e) { refuse('CORRUPT_TAGS', `boundary tags unreadable: ${e.message}`); }
  if (tags.size) {
    let questions;
    try { questions = readQuestions(root); }
    catch (e) { refuse('CORRUPT_QUESTIONS', `question store unreadable: ${e.message}`); }
    const byId = new Map(questions.map((q) => [q.id, q]));
    for (const [qid, tag] of tags) {
      const pid = predictId('question-tag', qid, now);
      const q = byId.get(qid);
      if (!q) { skipped.push({ predict_id: pid, reason: 'question-absent' }); continue; }
      if (q.state === 'answered') { skipped.push({ predict_id: pid, reason: 'already-answered' }); continue; }
      if (tracked('question-tag', qid, pid)) { skipped.push({ predict_id: pid, reason: 'already-tracked' }); continue; }
      const conf = TAG_CONFIDENCE_MAP[tag.tag];
      if (conf === undefined) { skipped.push({ predict_id: pid, reason: 'unknown-tag' }); continue; }
      // M5: basis is the row hash only, never text.
      take({ predict_id: pid, kind: 'question-tag', subject_id: qid, confidence: conf, recorded_at: when, basis: `boundary-tags.jsonl:${sha12(JSON.stringify(tag)).slice(0, 8)}` });
    }
  }

  for (const r of added) {
    const v = validatePredictionRow(r);
    if (!v.ok) refuse('CALIBRATION_INTERNAL', `generated invalid prediction row: ${v.error}`);
  }
  return { added, result: { ok: true, tracked: added.length, skipped, tracked_ids: added.map((r) => r.predict_id), stamp } };
}

const appendRows = (root, file, rows) => { if (rows.length) atomicAppend(join(root, file), rows.map((r) => JSON.stringify(r))); };

// F8: acquireLock is non-reentrant (O_EXCL), so only the exported wrappers and runCalibration
// take it; the internal plan*/curve functions never do. Fail-closed like the sibling stores.
function withCalibrationLock(root, fn) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  const release = acquireLock(join(root, LOCK_FILE));
  if (!release) refuse('CALIBRATION_LOCKED', `${LOCK_FILE} held by a running calibration; it is safe to remove ${LOCK_FILE} only if no brain calibration process is running (a crashed or killed run leaves it behind)`);
  try { return fn(); } finally { release(); }
}

export function trackPredictions({ root, hbDir = HB_DIR, now = nowDate() } = {}) {
  return withCalibrationLock(root, () => {
    const { added, result } = planTrack({ root, hbDir, now });
    appendRows(root, PREDICTIONS_FILE, added);
    return result;
  });
}

// ---------- resolve ----------
function readContradictionSet(hbDir) {
  const p = join(hbDir, 'requirements.md');
  if (!existsSync(p)) return { fids: new Set(), hash: null };
  const text = readFileSync(p, 'utf8');
  const fids = new Set();
  for (const line of text.split('\n')) {
    if (/UNACCEPTABLE/.test(line)) for (const m of line.matchAll(/\bF-\d{4,}\b/g)) fids.add(m[0]);
  }
  return { fids, hash: sha12(text) };
}

function readConfirmedSet({ root }) {
  const p = join(root, 'core', 'facts.jsonl');
  if (!existsSync(p)) return { fids: new Set(), hash: null };
  const text = readFileSync(p, 'utf8');
  const fids = new Set();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { refuse('CALIBRATION_CORRUPT', 'core/facts.jsonl unparseable'); }
    if (r.state === 'confirmed') {
      const hay = `${r.origin ?? ''} ${(r.ev ?? '')}`;
      for (const m of hay.matchAll(/\bF-\d{4,}\b/g)) fids.add(m[0]);
    }
  }
  return { fids, hash: sha12(text) };
}

// M6: outcomes are ground truth {0,1} only; stale predictions stay open forever.
// F2: TTL expiry NEVER resolves a prediction — the question store has no expired state
// (answerQuestion still accepts expired questions), so expiry is not ground truth.
// Pre-fix expiry zeros already in calibration-outcomes.jsonl stay as history (never rewritten).
function planResolve({ root, hbDir = HB_DIR, now = nowDate(), predictions = readPredictions({ root }), done = readOutcomes({ root }) }) {
  const open = predictions.filter((p) => !done.has(p.predict_id));
  const resolved = [];
  const when = iso(now);
  let contra = null, confirmed = null, questions = null;

  const needFact = open.some((p) => p.kind === 'fact');
  const needQ = open.some((p) => p.kind === 'question-tag');
  if (needFact) {
    contra = readContradictionSet(hbDir);
    confirmed = readConfirmedSet({ root });
  }
  if (needQ) {
    try { questions = readQuestions(root); }
    catch (e) { refuse('CORRUPT_QUESTIONS', `question store unreadable: ${e.message}`); }
  }
  const qById = questions ? new Map(questions.map((q) => [q.id, q])) : null;

  for (const p of open) {
    let outcome = null, basis = null;
    if (p.kind === 'fact') {
      if (contra.fids.has(p.subject_id)) { outcome = 0; basis = `requirements.md@${contra.hash}`; } // A3: contradiction-wins
      else if (confirmed.fids.has(p.subject_id)) { outcome = 1; basis = `facts.jsonl@${confirmed.hash}`; }
    } else if (p.kind === 'question-tag') {
      const q = qById.get(p.subject_id);
      if (!q) continue; // question vanished: stay open (never synthesize)
      if (q.state === 'answered') { outcome = 1; basis = `questions:${sha12(q.id + q.state)}`; }
    }
    if (outcome === null) continue;
    resolved.push({ predict_id: p.predict_id, outcome, resolved_at: when, basis });
  }

  for (const r of resolved) {
    const v = validateOutcomeRow(r);
    if (!v.ok) refuse('CALIBRATION_INTERNAL', `generated invalid outcome row: ${v.error}`);
  }
  return { resolved, result: { ok: true, resolved: resolved.length, resolved_ids: resolved.map((r) => r.predict_id), still_open: open.length - resolved.length } };
}

export function resolveOutcomes({ root, hbDir = HB_DIR, now = nowDate() } = {}) {
  return withCalibrationLock(root, () => {
    const { resolved, result } = planResolve({ root, hbDir, now });
    appendRows(root, OUTCOMES_FILE, resolved);
    return result;
  });
}

// ---------- curve ----------
export function computeCurve({ root } = {}) {
  return curveFrom(readPredictions({ root }), readOutcomes({ root }));
}

function curveFrom(predictions, outcomes) {
  const bins = Array.from({ length: 10 }, (_, i) => ({ lo: round3(i / 10), hi: round3((i + 1) / 10), n: 0, hits: 0, confSum: 0, hit_rate: null, mean_conf: null, correction: 0, provisional: true }));
  let resolved = 0;
  for (const p of predictions) {
    const o = outcomes.get(p.predict_id);
    if (!o) continue;
    resolved++;
    // M1: question-tag rows are tracked but EXCLUDED from bins/ECE. With TTL expiry no longer
    // an outcome (F2) the only possible question-tag outcome is 1 (QUESTION_STATES has no
    // negative terminal state), so including them would right-censor hit_rate toward 1.0 — the
    // phantom-0 distortion in reverse. "Stale predictions stay open" (M6) and unbiased
    // calibration conflict for questions; revisit once the store has a real negative state.
    if (p.kind === 'question-tag') continue;
    const bi = Math.min(9, Math.floor(p.confidence * 10));
    const b = bins[bi];
    b.n++; b.hits += o.outcome; b.confSum += p.confidence;
  }
  for (const b of bins) {
    if (!b.n) { b.hit_rate = 0; b.mean_conf = round3((b.lo + b.hi) / 2); b.provisional = true; b.correction = 0; continue; }
    b.hit_rate = round3(b.hits / b.n);
    b.mean_conf = round3(b.confSum / b.n);
    b.provisional = b.n < MIN_BIN_N;
    b.correction = b.provisional ? 0 : round3(b.hit_rate - b.mean_conf);
  }
  // A4: ECE is a number, never an interpretation.
  const total = bins.reduce((a, b) => a + b.n, 0);
  const ece = total ? round3(bins.reduce((a, b) => a + Math.abs(b.hit_rate - b.mean_conf) * (b.n / total), 0)) : 0;
  return { ok: true, curve: { version: CALIBRATION_VERSION, min_bin_n: MIN_BIN_N, samples: predictions.length, resolved, unresolved: predictions.length - resolved, ece, bins: bins.map(({ hits, confSum, ...rest }) => rest) } };
}

// M7: INTERNAL — reserved for KP-future consumption. KP2's report reads the curve
// directly; this helper exists only so the correction math is testable in one place.
export function _internal_correctedFor(raw, curve, weight = 1) {
  if (!curve || !curve.bins) return { raw, corrected: raw, bin: null, provisional: true };
  const bi = Math.min(9, Math.floor(raw * 10));
  const b = curve.bins[bi];
  if (!b || b.provisional) return { raw, corrected: raw, bin: b ? `[${b.lo},${b.hi})` : null, provisional: true };
  const corrected = Math.min(0.99, Math.max(0.01, round3(raw + weight * b.correction)));
  return { raw, corrected, bin: `[${b.lo},${b.hi})`, provisional: false };
}

export function renderReport({ curve }) {
  const lines = [
    `calibration report — ${curve.resolved}/${curve.samples} resolved, ECE=${curve.ece.toFixed(3)}, min_bin_n=${curve.min_bin_n}`,
    `bin         n   hit    mean   corr   flag`,
  ];
  for (const b of curve.bins) {
    const label = `${b.lo.toFixed(1)}-${b.hi.toFixed(1)}`;
    const corr = (b.correction >= 0 ? '+' : '') + b.correction.toFixed(3);
    lines.push(`${label}   ${String(b.n).padStart(3)}  ${b.hit_rate.toFixed(3)}  ${b.mean_conf.toFixed(3)}  ${corr}  ${b.provisional ? 'provisional' : ''}`);
  }
  return lines.join('\n');
}

// F6: pure JSON; the safe-to-delete note is the FIRST field, added at write time only.
function writeCurveFile(root, curve) {
  const p = join(root, CURVE_FILE);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ _note: FILE_NOTE, ...curve, updated: iso(nowDate()) }, null, 2)}\n`);
  renameSync(tmp, p);
}

export function writeCurve({ root }) {
  return withCalibrationLock(root, () => {
    const { curve } = computeCurve({ root });
    writeCurveFile(root, curve);
    return curve;
  });
}

// ---------- CLI ----------
export const CALIBRATION_USAGE = 'usage: brain calibration [--json] [--track] [--resolve] [--report]';

export function parseArgs(argv) {
  const a = { json: false, track: false, resolve: false, report: false };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--track') a.track = true;
    else if (t === '--resolve') a.resolve = true;
    else if (t === '--report') a.report = true;
    else return { error: `unknown flag ${t}` };
  }
  if (!a.track && !a.resolve && !a.report) { a.track = true; a.resolve = true; a.report = true; }
  return a;
}

export function renderJson(r) { return JSON.stringify(r, null, 2); }

// A5: default runs track+resolve+report and exit with the WORST step code
// (2 if any step refused, 0 only if all succeeded).
// F5: every step is computed IN MEMORY first (reads gated on the step flags and the
// existing per-step conditions, M6); only if nothing refused are the rows appended and the
// curve written. Any refusal -> exit 2, zero writes. F8: one lock around the whole run.
export function runCalibration(opts) {
  const root = opts.root || process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
  const hbDir = opts.hbDir || HB_DIR;
  const now = nowDate();
  let step = 'lock';
  try {
    return withCalibrationLock(root, () => {
      const steps = {};
      const needPreds = opts.track || opts.resolve || opts.report;
      step = needPreds ? 'read' : step;
      let predictions = needPreds ? readPredictions({ root }) : [];
      let done = opts.resolve || opts.report ? readOutcomes({ root }) : new Map();
      let newPreds = [], newOutcomes = [];
      if (opts.track) {
        step = 'track';
        const t = planTrack({ root, hbDir, now, predictions });
        newPreds = t.added; steps.track = t.result;
        predictions = [...predictions, ...newPreds];
      }
      if (opts.resolve) {
        step = 'resolve';
        const r = planResolve({ root, hbDir, now, predictions, done });
        newOutcomes = r.resolved; steps.resolve = r.result;
        done = new Map(done); for (const o of newOutcomes) done.set(o.predict_id, o);
      }
      let curve = null;
      if (opts.report) { step = 'report'; curve = curveFrom(predictions, done).curve; }
      step = 'write';
      appendRows(root, PREDICTIONS_FILE, newPreds);
      appendRows(root, OUTCOMES_FILE, newOutcomes);
      if (curve) { writeCurveFile(root, curve); steps.report = { ok: true, curve }; }
      return { ok: true, exitCode: EXIT_OK, steps, text: steps.report ? renderReport({ curve }) : summaryText(steps) };
    });
  } catch (e) { return fail(e, step); }
}

function fail(e, step) {
  const code = e instanceof CalibrationError ? e.code : 'UNEXPECTED';
  // Refused and unexpected errors share one code; a non-Calibration error here is a programmer bug.
  return { ok: false, exitCode: EXIT_REFUSED, step, code, reason: e.message, text: `calibration ${step} refused (${code}): ${e.message}` };
}

function summaryText(steps) {
  const parts = [];
  if (steps.track) parts.push(`tracked ${steps.track.tracked} predictions (${steps.track.skipped.length} skipped)`);
  if (steps.resolve) parts.push(`resolved ${steps.resolve.resolved} outcomes (${steps.resolve.still_open} still open)`);
  return parts.join('; ');
}
