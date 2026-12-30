#!/usr/bin/env node
// curiosity-ledger.mjs — MASTER-PLAN Part 1 Phase 2 "Want to Know More",
// system 2 of 3. The brain's deterministic intrinsic-reward bookkeeper
// (RND framing: prediction error IS the curiosity signal).
//
// Per knowledge domain: `brain curiosity --predict` records where the
// brain's model said attention would pay off (predicted focus score from
// open-demand tension + unresolved SEKA anomalies + unknown-zone items);
// `brain curiosity --record` closes the window with where resolutions
// actually landed (demand resolutions + verdict decisions + answered
// items), normalized against the PREDICTION's denominators, and the
// allocation error = |predicted - actual|. `brain curiosity --steer`
// ranks domains by allocation error so the next beat focuses on the
// highest-uncertainty domain first.
//
// Spec: hidden_files/curiosity-ledger-spec-v1.md (stage-3 review
// APPROVE-WITH-CHANGES, M1-M6 applied). LOCAL-ONLY.
//
// INVARIANTS:
//  (1) writes happen ONLY in .brain/curiosity-ledger.jsonl +
//      .brain/curiosity-state.json — zero writes to knowledge/, core/,
//      portal/, inbox/, or any demand/question store (E2);
//  (2) the demand + question stores are READ-ONLY (readDemands /
//      readQuestions reused; their validators gate);
//  (3) zero model calls, zero network, zero new deps;
//  (4) reads only ids/statuses/timestamps/scores — NEVER statement,
//      rationale, question, or answer text (source-scan test enforces);
//  (5) fully deterministic: 3dp score strings, lexicographic domain order,
//      lexicographic-max window selection, seeded fixtures in tests only;
//  (6) refusals are {ok:false, code, reason} with zero partial writes
//      (prediction rows + state file staged to tmp, renamed on success);
//  (7) advisory only — no beat, daemon, or core-think path consumes the
//      steering in this scene (MASTER-PLAN curiosity weight 0).
//  (8) every function takes {root}; nothing pins the real repo.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDemands } from './demands.mjs';
import { readQuestions } from './question-store.mjs';
import { readLatestTags } from './boundary-probe.mjs';
import { readLedger as readVerdictLedger } from './verdict-ledger.mjs';

export const CURIOSITY_VERSION = '1.0.0';
// Predicted-focus weights (tunable constants, documented in spec §5).
export const W_P1 = 0.5; // open-demand tension (the brain's own prioritized work)
export const W_P2 = 0.3; // unresolved SEKA anomalies (machine flags)
export const W_P3 = 0.2; // unknown-zone items (human-answered, slowest loop)
export const GRAVITY_FLOOR = 0.10; // core-gravity's floor, surprise-v2 precedent
export const DEMOTE_WEIGHT = 0.5;  // a demoted demand still resolved uncertainty (spec §6 A1)
export const VERDICT_WEIGHT = 0.5; // event-counted channels (spec §6 A2/A3)
export const QUESTION_WEIGHT = 0.5;
export const LEDGER_FILE = '.brain/curiosity-ledger.jsonl';
export const STATE_FILE = '.brain/curiosity-state.json';
export const SURPRISE_SCORES_FILE = '.brain/surprise-scores.jsonl';
export const SEKA_FILE = '.brain/seka-anomalies.jsonl';
export const TAGS_FILE = '.brain/boundary-tags.jsonl';
export const PROPOSALS_DIR = 'inbox/proposals';
export const WINDOW_RE = /^\d{4}-\d{2}-\d{2}$/;

export const EXIT_OK = 0;
export const EXIT_WARN = 1;   // success with warnings (spec §4a M4)
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

const FID_RE = /F-\d+/g;
const FACT_LINE_RE = /^\[(F-\d+)\]/;
// Frontmatter identity-ish keys whose values may carry fact ids (spec §6 A2;
// SEKA proposals carry edge_from/edge_to, KP5 carries fact_id).
const FM_ID_KEYS = new Set(['fact_id', 'fact_ids', 'evidence', 'edge_from', 'edge_to', 'node_a', 'node_b', 'subject']);

class CuriosityError extends Error { constructor(code, message) { super(message); this.code = code; } }
const refuse = (code, message) => { throw new CuriosityError(code, message); };
const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const nowISO = () => nowDate().toISOString();
const todayWindow = () => nowISO().slice(0, 10);
// Spec §4a/§10: every score field is a 3dp string ("0.100", never 0.1).
const q3 = (n) => (Math.round(Number(n) * 1000) / 1000).toFixed(3);
const num = (s) => Number(s);

// ---------- stores (read-only; validators are the fail-closed gate) --------
function mustReadDemands(root) {
  try { return readDemands(root); }
  catch (e) { refuse('CURIOSITY_INPUT_CORRUPT', `core/demands.jsonl refused: ${e.code || '?'} ${e.message}`); }
}
function mustReadQuestions(root) {
  try { return readQuestions(root); }
  catch (e) { refuse('CURIOSITY_INPUT_CORRUPT', `question store refused: ${e.code || '?'} ${e.message}`); }
}
function mustReadTags(root) {
  try { return readLatestTags({ root }); }
  catch (e) { refuse('CURIOSITY_INPUT_CORRUPT', `.brain/boundary-tags.jsonl refused: ${e.code || '?'} ${e.message}`); }
}
function mustReadVerdicts(root) {
  try {
    const r = readVerdictLedger({ root });
    if (!r.ok) refuse('CURIOSITY_INPUT_CORRUPT', `.brain/verdict-ledger.jsonl refused: ${r.code} ${r.reason || ''}`);
    return r.rows;
  } catch (e) {
    if (e instanceof CuriosityError) throw e;
    refuse('CURIOSITY_INPUT_CORRUPT', `.brain/verdict-ledger.jsonl refused: ${e.code || '?'} ${e.message}`);
  }
}

// ---------- fact -> domain map (lexicographic scan, spec §3) ---------------
export function buildFactDomainMap({ root }) {
  const map = new Map(); // F-id -> domain
  const domains = [];
  let dupFactIds = 0;
  const kdir = join(root, 'knowledge');
  if (existsSync(kdir)) {
    for (const name of readdirSync(kdir).sort()) {
      let st;
      try { st = statSync(join(kdir, name)); } catch { continue; }
      if (!st.isDirectory()) continue;
      domains.push(name);
      for (const f of readdirSync(join(kdir, name)).sort()) {
        if (!f.endsWith('.md') || f.startsWith('_')) continue;
        let content;
        try { content = readFileSync(join(kdir, name, f), 'utf8'); } catch { continue; }
        for (const line of content.split('\n')) {
          const m = FACT_LINE_RE.exec(line);
          if (!m) continue;
          const id = m[1];
          if (map.has(id)) { dupFactIds++; continue; } // first lexicographic file wins
          map.set(id, name);
        }
      }
    }
  }
  return { map, domains, dupFactIds };
}
const domainsOf = (factMap, ev) => {
  const out = new Set();
  let unmapped = 0;
  for (const id of (Array.isArray(ev) ? ev : [])) {
    const d = factMap.get(id);
    if (d) out.add(d); else unmapped++;
  }
  return { domains: [...out].sort(), unmapped };
};

// ---------- auxiliary sidecars (degrade-with-count, never exit 2) ----------
function readSurpriseScores(root, degraded) {
  const p = join(root, SURPRISE_SCORES_FILE);
  const latest = new Map(); // demand_id -> v2 number
  // Spec §5: a MISSING sidecar means no score data at all — P1 contributes 0
  // for every demand (available=false). An existing file with gaps uses the
  // 0.10 gravity floor per unscored demand (surprise-v2 precedent).
  if (!existsSync(p)) { degraded.push('surprise-scores.jsonl:missing'); return { scores: latest, available: false }; }
  let bad = 0;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { bad++; continue; }
    if (typeof r.demand_id !== 'string' || typeof r.v2 !== 'string' || Number.isNaN(Number(r.v2))) { bad++; continue; }
    latest.set(r.demand_id, Number(r.v2)); // last row wins
  }
  if (bad) degraded.push(`surprise-scores.jsonl:${bad}-bad-lines-skipped`);
  return { scores: latest, available: true };
}
function readSekaAnomalies(root, degraded) {
  const p = join(root, SEKA_FILE);
  const rows = [];
  if (!existsSync(p)) { degraded.push('seka-anomalies.jsonl:missing'); return rows; }
  let bad = 0;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { bad++; continue; }
    if (!r.edge || typeof r.edge.from !== 'string' || typeof r.edge.type !== 'string' || typeof r.edge.to !== 'string') { bad++; continue; }
    rows.push(r);
  }
  if (bad) degraded.push(`seka-anomalies.jsonl:${bad}-bad-lines-skipped`);
  return rows;
}
const sekaProposalFile = (a) => `SEKA-${a.edge.from}-${a.edge.type}-${a.edge.to}.md`;
function sekaUnresolved(anomalies, verdictRows) {
  // A verdict row resolves an anomaly only when it names the SEKA proposal
  // file (or id) AND decided something (verdict !== 'needs-more').
  const decided = new Set();
  for (const v of verdictRows) {
    if (v.verdict === 'needs-more') continue;
    if (typeof v.filepath === 'string') decided.add(basename(v.filepath));
    if (typeof v.proposal_id === 'string') decided.add(v.proposal_id + '.md');
  }
  return anomalies.filter((a) => !decided.has(sekaProposalFile(a)));
}

// ---------- proposal frontmatter -> fact ids (spec §6 A2) -------------------
function parseFrontmatterIds(root, filepath) {
  // Returns {ids:[...]} or {unmapped:true} — never throws (caller counts).
  let text;
  try { text = readFileSync(join(root, filepath), 'utf8'); } catch { return { unmapped: true }; }
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { unmapped: true };
  const ids = new Set();
  for (const line of m[1].split('\n')) {
    if (!line.trim()) continue;
    const mm = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!mm || !FM_ID_KEYS.has(mm[1])) continue;
    for (const f of mm[2].matchAll(FID_RE)) ids.add(f[0]);
  }
  if (!ids.size) return { unmapped: true };
  return { ids: [...ids].sort() };
}

// ---------- ledger + state IO ----------------------------------------------
function readLedgerRows(root) {
  const p = join(root, LEDGER_FILE);
  if (!existsSync(p)) return [];
  const rows = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { refuse('CURIOSITY_INPUT_CORRUPT', `${LEDGER_FILE} unparseable line`); }
    if (r.kind !== 'prediction' && r.kind !== 'outcome') refuse('CURIOSITY_INPUT_CORRUPT', `${LEDGER_FILE} bad row kind`);
    rows.push(r);
  }
  return rows;
}
function appendLedgerRows(root, rows) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, LEDGER_FILE), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
function writeStateFile(root, state) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  const p = join(root, STATE_FILE);
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, p);
}
function readStateFile(root) {
  const p = join(root, STATE_FILE);
  if (!existsSync(p)) return null;
  let s;
  try { s = JSON.parse(readFileSync(p, 'utf8')); }
  catch { refuse('CURIOSITY_STATE_CORRUPT', `${STATE_FILE} unparseable`); }
  const ok = s && typeof s === 'object' && typeof s.window === 'string' &&
    Array.isArray(s.domains) && s.demands && typeof s.demands === 'object' &&
    s.questions && typeof s.questions === 'object' &&
    Number.isInteger(s.verdict_rows) && s.norm && typeof s.norm === 'object' &&
    ['p1', 'p2', 'p3'].every((k) => s.norm[k] && typeof s.norm[k].min === 'number' && typeof s.norm[k].max === 'number');
  if (!ok) refuse('CURIOSITY_STATE_CORRUPT', `${STATE_FILE} schema-invalid`);
  return s;
}
const predictionWindows = (rows) => [...new Set(rows.filter((r) => r.kind === 'prediction').map((r) => r.window))].sort();

// ---------- normalization ----------------------------------------------------
function normOf(raw, min, max) {
  // Degenerate (max==min): no signal — 0 unless raw exceeds the flat line (spec §6).
  if (max === min) return raw > max ? 1 : 0;
  const v = (raw - min) / (max - min);
  return v < 0 ? 0 : v > 1 ? 1 : v; // clamp; caller counts clamps
}

// ---------- predict ----------------------------------------------------------
export function predict({ root, window }) {
  const W = window || todayWindow();
  if (!WINDOW_RE.test(W)) refuse('CURIOSITY_BAD_WINDOW', `--window must be YYYY-MM-DD, got ${W}`);
  const rows = readLedgerRows(root);
  if (rows.some((r) => r.kind === 'prediction' && r.window === W)) {
    refuse('CURIOSITY_WINDOW_ALREADY_PREDICTED', `window ${W} already has prediction rows; a new baseline is a new window id`);
  }
  const { map: factMap, domains, dupFactIds } = buildFactDomainMap({ root });
  const degraded = [];
  const { scores, available: scoresAvailable } = readSurpriseScores(root, degraded);
  const anomalies = readSekaAnomalies(root, degraded);
  const verdictRows = mustReadVerdicts(root);      // strict: corrupt -> exit 2
  const tags = mustReadTags(root);                // strict: corrupt -> exit 2
  const questions = mustReadQuestions(root);      // strict: corrupt -> exit 2
  const demands = mustReadDemands(root);          // strict: corrupt -> exit 2
  const qById = new Map(questions.map((q) => [q.id, q]));

  const raw = {};
  for (const d of domains) raw[d] = { p1: 0, p2: 0, p3: 0 };
  const basis = { unmapped_ev: 0, empty_ev_demands: 0, dup_fact_ids: dupFactIds, degraded, orphan_tags: 0 };

  // P1: open-demand tension, score-weighted (surprise-v2 latest-wins).
  const demandScores = {}; // id -> {status, v2} for the snapshot
  let unscored = 0;
  for (const dm of demands) {
    const v2 = !scoresAvailable ? 0 : (scores.has(dm.id) ? scores.get(dm.id) : GRAVITY_FLOOR);
    if (scoresAvailable && !scores.has(dm.id)) unscored++;
    demandScores[dm.id] = { status: dm.status, v2: q3(v2) };
    if (dm.status !== 'proposed') continue;
    const ev = Array.isArray(dm.ev) ? dm.ev : [];
    if (!ev.length) { basis.empty_ev_demands++; continue; }
    const { domains: ds, unmapped } = domainsOf(factMap, ev);
    basis.unmapped_ev += unmapped;
    for (const d of ds) raw[d].p1 += v2;
  }
  if (unscored) degraded.push(`surprise-scores.jsonl:${unscored}-demands-unscored-floor`);

  // P2: unresolved SEKA anomalies.
  for (const a of sekaUnresolved(anomalies, verdictRows)) {
    const d = factMap.get(a.edge.from);
    if (!d) { basis.unmapped_ev++; continue; }
    raw[d].p2 += 1;
  }

  // P3: unknown-zone items still open.
  for (const tag of tags.values()) {
    if (tag.tag !== 'unknown-zone') continue;
    const q = qById.get(tag.qid);
    if (!q) { basis.orphan_tags++; continue; }
    if (q.state !== 'queued' && q.state !== 'asked') continue; // answered = yield realized
    const { domains: ds, unmapped } = domainsOf(factMap, Array.isArray(q.ev) ? q.ev : []);
    basis.unmapped_ev += unmapped;
    for (const d of ds) raw[d].p3 += 1;
  }

  // Independent per-component min-max normalization (surprise-v2 M1).
  const compMinMax = {};
  for (const c of ['p1', 'p2', 'p3']) {
    const vals = domains.map((d) => raw[d][c]);
    // Empty domain set: degenerate {0,0} -> all components 0, never NaN.
    compMinMax[c] = vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : { min: 0, max: 0 };
  }
  const at = nowISO();
  const predRows = domains.map((d) => {
    const n1 = normOf(raw[d].p1, compMinMax.p1.min, compMinMax.p1.max);
    const n2 = normOf(raw[d].p2, compMinMax.p2.min, compMinMax.p2.max);
    const n3 = normOf(raw[d].p3, compMinMax.p3.min, compMinMax.p3.max);
    const openDemands = demands.filter((dm) => dm.status === 'proposed' && (Array.isArray(dm.ev) ? dm.ev : []).some((id) => factMap.get(id) === d)).length;
    return {
      kind: 'prediction', at, window: W, domain: d,
      predicted: q3(W_P1 * n1 + W_P2 * n2 + W_P3 * n3),
      components: { p1: q3(n1), p2: q3(n2), p3: q3(n3) },
      basis: {
        open_demands: openDemands,
        seka_unresolved: Math.round(raw[d].p2),
        unknown_zone_q: Math.round(raw[d].p3),
        unmapped_ev: basis.unmapped_ev, empty_ev_demands: basis.empty_ev_demands,
        dup_fact_ids: basis.dup_fact_ids, orphan_tags: basis.orphan_tags,
        degraded: [...degraded],
      },
    };
  });

  // State snapshot FIRST (tmp-file + rename = atomic), rows appended after:
  // a crash between the two leaves state-without-rows, which record()
  // detects via state.domains and reports as corruption with a clean
  // recovery (delete the state file, re-run --predict). Rows-without-state
  // (the reverse order's failure mode) would wedge the window: re-predict
  // refuses on the rows while record refuses on the missing state.
  const state = {
    window: W, at, domains,
    demands: demandScores,
    questions: Object.fromEntries(questions.map((q) => [q.id, q.state])),
    verdict_rows: verdictRows.length,
    norm: compMinMax,
  };
  writeStateFile(root, state);
  if (predRows.length) appendLedgerRows(root, predRows);
  return { ok: true, window: W, domains: predRows.map((r) => ({ domain: r.domain, predicted: r.predicted })), degraded };
}

// ---------- record -----------------------------------------------------------
export function record({ root, window }) {
  const W = window || todayWindow();
  if (!WINDOW_RE.test(W)) refuse('CURIOSITY_BAD_WINDOW', `--window must be YYYY-MM-DD, got ${W}`);
  const state = readStateFile(root); // null / throws
  if (!state) refuse('CURIOSITY_NO_SNAPSHOT', `no ${STATE_FILE}; run --predict --window ${W} first`);
  if (state.window !== W) refuse('CURIOSITY_NO_SNAPSHOT', `${STATE_FILE} holds window ${state.window}, not ${W}`);
  const rows = readLedgerRows(root);
  const predByDomain = new Map(rows.filter((r) => r.kind === 'prediction' && r.window === W).map((r) => [r.domain, r]));
  if (predByDomain.size === 0) {
    // Disambiguate via state.domains: empty domains = honest empty window;
    // non-empty domains with no rows = crash between state-write and
    // row-append (state is written first) — report with recovery.
    if (state.domains.length > 0) {
      refuse('CURIOSITY_INPUT_CORRUPT', `state holds ${state.domains.length} domains but no prediction rows for window ${W} (crash between writes); delete ${STATE_FILE} and re-run --predict`);
    }
    return { ok: true, window: W, recorded: 0, note: 'no domains in window', exitCode: EXIT_OK };
  }
  if (rows.some((r) => r.kind === 'outcome' && r.window === W)) {
    return { ok: true, window: W, recorded: 0, note: 'window already closed', exitCode: EXIT_OK };
  }

  const { map: factMap } = buildFactDomainMap({ root });
  const demands = mustReadDemands(root);
  const questions = mustReadQuestions(root);
  const verdictRows = mustReadVerdicts(root);
  const dById = new Map(demands.map((d) => [d.id, d]));
  const qById = new Map(questions.map((q) => [q.id, q]));

  const raw = {};
  for (const d of predByDomain.keys()) raw[d] = { a1: 0, a2: 0, a3: 0 };
  const basis = { demands_resolved: 0, demoted: 0, demoted_without_verdict: 0, verdicts_decided: 0, questions_answered: 0, unmapped_proposals: 0, clamped_actual: 0, degenerate_actual: false };
  const warnings = [];

  // A1: demand resolutions, score-weighted by the PREDICT-time v2 (M2a).
  for (const [id, snap] of Object.entries(state.demands)) {
    if (snap.status !== 'proposed') continue;
    const cur = dById.get(id);
    if (!cur) refuse('CURIOSITY_INPUT_CORRUPT', `demand ${id} vanished from core/demands.jsonl (rows are never deleted)`);
    if (cur.status === 'proposed') continue;
    const w = num(snap.v2) * (cur.status === 'demoted' ? DEMOTE_WEIGHT : 1);
    const { domains: ds, unmapped } = domainsOf(factMap, Array.isArray(cur.ev) ? cur.ev : []);
    // unmapped ev on a resolved demand: the resolution still counts globally;
    // per-domain it lands nowhere — counted, never guessed.
    basis.demands_resolved++;
    if (cur.status === 'demoted') {
      basis.demoted++;
      // Audit (review A2): did any decided verdict touch this demand's facts?
      const evSet = new Set(Array.isArray(cur.ev) ? cur.ev : []);
      const touched = verdictRows.some((v) => {
        if (v.verdict === 'needs-more') return false;
        const pr = parseFrontmatterIds(root, v.filepath);
        return pr.ids && pr.ids.some((f) => evSet.has(f));
      });
      if (!touched) basis.demoted_without_verdict++;
    }
    for (const d of ds) { if (raw[d]) raw[d].a1 += w; }
  }

  // A2: verdict decisions since the snapshot (append-only -> diff by count).
  if (verdictRows.length < state.verdict_rows) {
    refuse('CURIOSITY_INPUT_CORRUPT', `.brain/verdict-ledger.jsonl shrank (${state.verdict_rows} -> ${verdictRows.length}); append-only violated`);
  }
  for (const v of verdictRows.slice(state.verdict_rows)) {
    if (v.verdict === 'needs-more') continue;
    basis.verdicts_decided++;
    const pr = parseFrontmatterIds(root, v.filepath);
    if (pr.unmapped) { basis.unmapped_proposals++; continue; }
    const { domains: ds } = domainsOf(factMap, pr.ids);
    for (const d of ds) { if (raw[d]) raw[d].a2 += VERDICT_WEIGHT; }
  }

  // A3: questions answered since the snapshot.
  for (const [qid, oldState] of Object.entries(state.questions)) {
    if (oldState === 'answered') continue;
    const cur = qById.get(qid);
    if (!cur) refuse('CURIOSITY_INPUT_CORRUPT', `question ${qid} vanished from the question store (rows are never deleted)`);
    if (cur.state !== 'answered') continue;
    basis.questions_answered++;
    const { domains: ds } = domainsOf(factMap, Array.isArray(cur.ev) ? cur.ev : []);
    for (const d of ds) { if (raw[d]) raw[d].a3 += QUESTION_WEIGHT; }
  }

  // Normalize actuals against the PREDICTION denominators (review M1).
  const at = nowISO();
  const outRows = [];
  for (const [d, pred] of predByDomain) {
    const a1n = normOf(raw[d].a1, state.norm.p1.min, state.norm.p1.max);
    const a2n = normOf(raw[d].a2, state.norm.p2.min, state.norm.p2.max);
    const a3n = normOf(raw[d].a3, state.norm.p3.min, state.norm.p3.max);
    for (const [rn, mm] of [[raw[d].a1, state.norm.p1], [raw[d].a2, state.norm.p2], [raw[d].a3, state.norm.p3]]) {
      if (mm.max === mm.min && rn > mm.max) { basis.degenerate_actual = true; }
      else if (mm.max !== mm.min && (rn < mm.min || rn > mm.max)) basis.clamped_actual++;
    }
    const actual = q3(W_P1 * a1n + W_P2 * a2n + W_P3 * a3n);
    const err = q3(Math.abs(num(pred.predicted) - num(actual)));
    outRows.push({
      kind: 'outcome', at, window: W, domain: d,
      actual, allocation_error: err,
      components: { a1: q3(a1n), a2: q3(a2n), a3: q3(a3n) },
      basis: {
        demands_resolved: basis.demands_resolved, demoted: basis.demoted,
        demoted_without_verdict: basis.demoted_without_verdict,
        verdicts_decided: basis.verdicts_decided, questions_answered: basis.questions_answered,
        unmapped_proposals: basis.unmapped_proposals, clamped_actual: basis.clamped_actual,
        degenerate_actual: basis.degenerate_actual, predicted: pred.predicted,
        warnings: [...warnings],
      },
    });
  }
  if (basis.unmapped_proposals > 0) {
    const w = `unmapped_proposals:${basis.unmapped_proposals}`;
    for (const r of outRows) r.basis.warnings.push(w);
    warnings.push(w);
  }
  appendLedgerRows(root, outRows);
  return {
    ok: true, window: W, recorded: outRows.length,
    domains: outRows.map((r) => ({ domain: r.domain, actual: r.actual, allocation_error: r.allocation_error })),
    warnings, exitCode: warnings.length ? EXIT_WARN : EXIT_OK,
  };
}

// ---------- steer ------------------------------------------------------------
export function steer({ root }) {
  const rows = readLedgerRows(root);
  const windows = predictionWindows(rows);
  if (!windows.length) refuse('CURIOSITY_NO_DATA', 'no prediction rows yet; run --predict first');
  const isClosed = (w) => {
    const ps = rows.filter((r) => r.kind === 'prediction' && r.window === w);
    const os = new Set(rows.filter((r) => r.kind === 'outcome' && r.window === w).map((r) => r.domain));
    return ps.length > 0 && ps.every((p) => os.has(p.domain));
  };
  const closedWindows = windows.filter(isClosed);
  // Spec §7 (review M6): prefer the latest CLOSED window; cold-start on the
  // latest predictions only when no window is closed yet. Lexicographic max
  // on YYYY-MM-DD == chronological latest — no wall-clock leak.
  const W = closedWindows.length ? closedWindows[closedWindows.length - 1] : windows[windows.length - 1];
  const closed = closedWindows.length > 0 && closedWindows[closedWindows.length - 1] === W;
  const preds = rows.filter((r) => r.kind === 'prediction' && r.window === W);
  const outs = new Map(rows.filter((r) => r.kind === 'outcome' && r.window === W).map((r) => [r.domain, r]));
  let ranking;
  let steeringBasis;
  if (closed) {
    steeringBasis = 'allocation_error (closed window)';
    ranking = preds.map((p) => ({ domain: p.domain, allocation_error: outs.get(p.domain).allocation_error, predicted: p.predicted }))
      .sort((a, b) => num(b.allocation_error) - num(a.allocation_error) || (a.domain < b.domain ? -1 : 1));
  } else {
    // Cold start: fall back to predicted (spec §7).
    steeringBasis = 'predicted (no outcomes yet)';
    ranking = preds.map((p) => ({ domain: p.domain, allocation_error: null, predicted: p.predicted, cold_start: true }))
      .sort((a, b) => num(b.predicted) - num(a.predicted) || (a.domain < b.domain ? -1 : 1));
  }
  return { ok: true, window: W, steering_basis: steeringBasis, ranking };
}

// ---------- CLI --------------------------------------------------------------
export const CURIOSITY_USAGE = `brain curiosity [--json] [--predict] [--record] [--steer] [--window YYYY-MM-DD]
Phase-2 system 2 of 3 (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
Intrinsic-reward bookkeeper: predicted-vs-actual focus per knowledge domain.
  --predict   score predicted focus per domain for the window (default: today);
              writes .brain/curiosity-ledger.jsonl + .brain/curiosity-state.json
  --record    close the window: actual focus + allocation error per domain
  --steer     rank domains by allocation error (advisory; nothing consumes it yet)
  --window W  window id (default today UTC); must be YYYY-MM-DD
  --json      machine-readable output
Writes ONLY .brain/curiosity-ledger.jsonl + .brain/curiosity-state.json.
Exit 0 ok, 1 usage or success-with-warnings, 2 refused/corrupt.`;

export function parseArgs(argv) {
  const a = { json: false, predict: false, record: false, steer: false, window: null, help: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--predict') a.predict = true;
    else if (t === '--record') a.record = true;
    else if (t === '--steer') a.steer = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else if (t === '--window') { a.window = argv[++i]; if (!a.window) { a.error = '--window needs a value'; break; } }
    else { a.error = `unknown arg ${t}`; break; }
  }
  if ([a.predict, a.record, a.steer].filter(Boolean).length > 1) a.error = 'pick one of --predict, --record, --steer';
  if (a.window && !WINDOW_RE.test(a.window)) a.error = `--window must be YYYY-MM-DD, got ${a.window}`;
  return a;
}

export function renderJson(v) { return JSON.stringify(v, null, 2); }
export function renderText(v) {
  if (v.mode === 'predict') {
    const lines = [`curiosity predictions window=${v.window}`];
    for (const d of v.domains) lines.push(`  ${d.domain.padEnd(10)} predicted=${d.predicted}`);
    if (v.degraded.length) lines.push(`degraded: ${v.degraded.join('; ')}`);
    return lines.join('\n');
  }
  if (v.mode === 'record') {
    const lines = [`curiosity outcomes window=${v.window} recorded=${v.recorded}`];
    for (const d of v.domains) lines.push(`  ${d.domain.padEnd(10)} actual=${d.actual} allocation_error=${d.allocation_error}`);
    if (v.warnings.length) lines.push(`warnings: ${v.warnings.join('; ')}`);
    if (v.note) lines.push(v.note);
    return lines.join('\n');
  }
  if (v.mode === 'steer') {
    const lines = [`curiosity steer window=${v.window} basis=${v.steering_basis}`];
    v.ranking.forEach((r, i) => lines.push(`  ${i + 1}. ${r.domain.padEnd(10)} ${r.allocation_error !== null ? 'error=' + r.allocation_error : 'predicted=' + r.predicted + ' (cold)'}`));
    return lines.join('\n');
  }
  // default: latest window summary
  const lines = [`curiosity window=${v.window} basis=${v.steering_basis}`];
  for (const r of v.ranking) {
    const p = v.predictions[r.domain];
    lines.push(`  ${r.domain.padEnd(10)} predicted=${p ? p.predicted : '?'} ${r.allocation_error !== null ? 'error=' + r.allocation_error : '(open)'}`);
  }
  return lines.join('\n');
}

export function runCuriosity({ root, args }) {
  if (args.predict) {
    const r = predict({ root, window: args.window });
    return { ok: true, exitCode: EXIT_OK, output: { mode: 'predict', ...r } };
  }
  if (args.record) {
    const r = record({ root, window: args.window });
    return { ok: true, exitCode: r.exitCode, output: { mode: 'record', ...r } };
  }
  if (args.steer) {
    const r = steer({ root });
    return { ok: true, exitCode: EXIT_OK, output: { mode: 'steer', ...r } };
  }
  // default: latest window summary (predictions + outcomes + steer)
  const s = steer({ root });
  const rows = readLedgerRows(root);
  const predictions = {};
  for (const r of rows.filter((r) => r.kind === 'prediction' && r.window === s.window)) predictions[r.domain] = { predicted: r.predicted };
  return { ok: true, exitCode: EXIT_OK, output: { mode: 'summary', ...s, predictions } };
}

export function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.error) { console.error(a.error + '\n' + CURIOSITY_USAGE); process.exit(EXIT_USAGE); }
  if (a.help) { console.log(CURIOSITY_USAGE); return; }
  const root = process.env.BRAIN_ROOT || process.cwd();
  try {
    const r = runCuriosity({ root, args: a });
    console.log(a.json ? renderJson(r.output) : renderText(r.output));
    process.exit(r.exitCode);
  } catch (e) {
    if (e instanceof CuriosityError) { console.error(`${e.code}: ${e.message}`); process.exit(EXIT_REFUSED); }
    console.error(`CURIOSITY_FAILED: ${e.message}`);
    process.exit(EXIT_REFUSED);
  }
}

const isMain = process.argv[1] && process.argv[1].endsWith('curiosity-ledger.mjs');
if (isMain) main();
