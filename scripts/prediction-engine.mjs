#!/usr/bin/env node
// prediction-engine.mjs — MASTER-PLAN Part 1 Phase 2 "Want to Know More",
// system 3 of 3. The brain's deterministic multi-version prediction track
// (his decision #4, 2026-10-17: "Predict bhi kare, ek se zyada version
// multiple factors par. Sirf storage na bana rahe.").
//
// For key nodes (top-K degree centrality + config/prediction-interests.json),
// `brain prediction --generate` writes 2-3 scenario rows (baseline /
// favorable / adverse; personal-tier -> continuation only), each with
// predicted outcome, contributing factors (weight + confidence per factor),
// and a time horizon. `brain prediction --resolve` scores scenarios against
// deterministic ground truth (hit / miss / expired); misses append to the
// prediction mistake bank. `brain prediction --report` prints hit-rate,
// Brier scores, and an ASCII calibration table.
//
// Spec: hidden_files/prediction-engine-spec-v1.md (stage-3 review
// APPROVE-WITH-CHANGES, M1-M5 applied). LOCAL-ONLY.
//
// INVARIANTS:
//  (1) writes happen ONLY in .brain/predictions.jsonl +
//      .brain/prediction-mistakes.jsonl — zero writes to knowledge/, core/,
//      portal/, inbox/, or any demand/question store (E2);
//  (2) predictions are NOT proposals: the verdict-ledger kind gate never
//      sees them; they never enter inbox/proposals/;
//  (3) zero model calls, zero network, zero new deps;
//  (4) fully deterministic: 3dp score strings, lexicographic orders,
//      seeded fixtures in tests only (no Math.random anywhere);
//  (5) refusals are {ok:false, code, reason} with zero partial writes
//      (rows staged to tmp, renamed on success);
//  (6) advisory only — no beat, daemon, or core-think path consumes
//      predictions in this scene (MASTER-PLAN weight-0 safety);
//  (7) expired scenarios are never scored into accuracy; the 20+ gate
//      counts resolved (hit/miss) predictions only.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readDemands } from './demands.mjs';
import { readQuestions } from './question-store.mjs';
import { readLatestTags } from './boundary-probe.mjs';
import { TAG_CONFIDENCE_MAP } from './calibration-tracker.mjs';
import { parseMesh } from './surprise-v2.mjs';
import { matchPerson } from './emotional-weight.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT_DEFAULT = process.cwd();

export const PREDICTIONS_FILE = '.brain/predictions.jsonl';
export const MISTAKES_FILE = '.brain/prediction-mistakes.jsonl';
export const INTERESTS_FILE = 'config/prediction-interests.json';
export const SEKA_FILE = '.brain/seka-anomalies.jsonl';
export const SCORES_FILE = '.brain/surprise-scores.jsonl';
export const VERDICT_FILE = '.brain/verdict-ledger.jsonl';
export const FACTS_FILE = 'core/facts.jsonl';
export const EMOTIONAL_MIN = 0.9;          // personal-tier guard threshold (KP5 registry weight)
export const TOP_K = 10;                   // default key-node cap
export const TARGET_RESOLVED = 20;         // MASTER-PLAN done-when gate
export const CONFLICT_TYPES = new Set(['CONTRADICTS', 'CHALLENGES']); // tick.mjs canonical set
export const IMPERATIVE_RE = /\b(you should|the owner must|he must)\b/i;  // constitution check: predictions describe, never instruct
export const HORIZON_BY_KIND = { demand: 30, contradiction: 90, anomaly: 90, boundary: 30, structural: 180 };
export const FRAMES = ['baseline', 'favorable', 'adverse'];

const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const nowISO = () => nowDate().toISOString();
const q3 = (n) => (Math.round(Number(n) * 1000) / 1000).toFixed(3);
const sha12 = (s) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12);

class PredictionError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuse = (code, message) => { throw new PredictionError(code, message); };

const fidsOf = (ev) => {
  const out = new Set();
  for (const e of (ev || [])) {
    const s = typeof e === 'string' ? e : (e && e.fact_id) || '';
    for (const m of String(s).matchAll(/([A-Z]+-\d+)/g)) out.add(m[1]);
  }
  return out;
};

function readJsonl(path, { strict = true, code = 'PREDICTION_INPUT_CORRUPT' } = {}) {
  const rows = [];
  let raw;
  try { raw = readFileSync(path, 'utf8'); } catch { return rows; } // missing -> empty, never an error
  let n = 0;
  for (const line of raw.split('\n')) {
    n++;
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t)); }
    catch { if (strict) refuse(code, `${path}:${n} unparseable; refusing rather than skipping rows`); }
  }
  return rows;
}

function readCoreStores({ root }) {
  // Demands + questions are READ-ONLY; their validators are the fail-closed gate.
  let demands, questions;
  try { demands = readDemands(root); }
  catch (e) { refuse('PREDICTION_INPUT_CORRUPT', `demand store refused: ${e.message || e}`); }
  try { questions = readQuestions(root); }
  catch (e) { refuse('PREDICTION_INPUT_CORRUPT', `question store refused: ${e.message || e}`); }
  return { demands, questions };
}

function latestScores({ root }) {
  // .brain/surprise-scores.jsonl: latest row per demand_id wins (surprise-v2 precedent).
  const rows = readJsonl(join(root, SCORES_FILE), { strict: false });
  const out = new Map();
  for (const r of rows) {
    if (!r || typeof r.demand_id !== 'string') continue; // corrupt-shape row -> skip+count below
    out.set(r.demand_id, r);
  }
  return { scores: out, present: existsSync(join(root, SCORES_FILE)) };
}

function latestTags({ root }) {
  // readLatestTags refuses on corrupt rows — the fail-closed gate.
  return readLatestTags({ root });
}

function readInterests({ root }) {
  const p = join(root, INTERESTS_FILE);
  if (!existsSync(p)) return { nodes: [], note: 'file absent (empty until he flags interests)' };
  let obj;
  try { obj = JSON.parse(readFileSync(p, 'utf8')); }
  catch { refuse('PREDICTION_INPUT_CORRUPT', `${INTERESTS_FILE} unparseable`); }
  if (!obj || !Array.isArray(obj.nodes) || !obj.nodes.every((x) => typeof x === 'string'))
    refuse('PREDICTION_INPUT_CORRUPT', `${INTERESTS_FILE} schema-invalid (want {nodes: [F-id...]})`);
  return { nodes: [...new Set(obj.nodes)], note: obj.note || '' };
}

function personalTierOf({ root, factLine }) {
  // KP5 guard trigger: the emotional-weight REGISTRY row (weight >= 0.9),
  // matched via matchPerson on the fact's statement text (review M2).
  // The registry is the live source of truth (his word to change); the
  // seed constants are the fallback when the registry is unreadable.
  try {
    const hit = matchPerson(String(factLine || ''));
    if (!hit) return null;
    let weight = Number(hit.emotional_weight);
    try {
      const reg = JSON.parse(readFileSync(join(root, '.brain/emotional-weights.json'), 'utf8'));
      const row = reg && reg.people && reg.people[hit.person_key];
      if (row && Number.isFinite(Number(row.weight))) weight = Number(row.weight);
    } catch { /* registry unreadable -> seed weight, never exit 2 here */ }
    if (weight >= EMOTIONAL_MIN) return { tier: hit.tier, person: hit.person_key, weight: q3(weight) };
  } catch { /* never exit 2 here */ }
  return null;
}

export function selectKeyNodes({ root, limit = TOP_K }) {
  const { facts, edges, degree } = parseMesh({ root });
  const interests = readInterests({ root });
  const byDegree = [...degree.entries()]
    .filter(([id]) => facts.has(id))
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const picked = new Map();
  for (const [id, deg] of byDegree.slice(0, limit)) picked.set(id, { id, degree: deg, interests_listed: false });
  let personal_tier_skipped = 0;
  for (const id of interests.nodes) {
    if (!facts.has(id)) continue;
    if (!picked.has(id)) picked.set(id, { id, degree: degree.get(id) || 0, interests_listed: true });
    else picked.get(id).interests_listed = true;
  }
  const nodes = [...picked.values()].map((n) => {
    const line = facts.get(n.id)?.line || '';
    const pt = personalTierOf({ root, factLine: line });
    if (pt) personal_tier_skipped++;
    return { ...n, personal_tier: pt };
  });
  return { nodes, personal_tier_skipped, interests_note: interests.note };
}

export function assembleEvidence({ root, node }) {
  const degraded = [];
  const { edges } = parseMesh({ root });
  const { demands, questions } = readCoreStores({ root });
  const nodeFids = new Set([node]);

  const relations = edges.filter((e) => e.from === node || e.to === node);
  const contradictions = relations
    .filter((e) => CONFLICT_TYPES.has(e.type))
    .map((e) => ({ type: e.type, a: e.from, b: e.to, other: e.from === node ? e.to : e.from }));

  const openDemands = [];
  for (const d of (demands.rows || demands)) {
    if (!d || typeof d !== 'object') continue;
    if (d.status !== 'proposed') continue;
    const fids = fidsOf(d.ev);
    if ([...fids].some((f) => nodeFids.has(f))) openDemands.push(d);
  }

  let surprise = { scores: new Map(), present: false };
  try { surprise = latestScores({ root }); }
  catch (e) { if (e instanceof PredictionError) throw e; degraded.push('surprise-scores'); }
  if (!surprise.present) degraded.push('surprise-scores');

  const sekaRows = readJsonl(join(root, SEKA_FILE), { strict: false });
  const anomalies = sekaRows.filter((r) => r && r.edge && (r.edge.from === node || r.edge.to === node));

  let tags = new Map();
  try { tags = latestTags({ root }); } catch (e) { if (e instanceof PredictionError) throw e; degraded.push('boundary-tags'); }
  const nodeQuestions = [];
  for (const q of (questions.rows || questions)) {
    if (!q || typeof q !== 'object') continue;
    if (q.state === 'answered') continue;
    const fids = fidsOf(q.ev);
    if ([...fids].some((f) => nodeFids.has(f)) && tags.has(q.id)) nodeQuestions.push({ q, tag: tags.get(q.id) });
  }

  // Verdict-ledger contradiction rows feed the continuation material-change
  // check; they are part of the evidence fingerprint (a new contradiction
  // verdict is new evidence -> new version). Corrupt -> refuse (ground-truth
  // store, curiosity-ledger precedent); missing -> empty.
  const verdictContradictions = readJsonl(join(root, VERDICT_FILE))
    .filter((r) => r && r.verdict === 'contradiction')
    .map((r) => ({ verdict_id: r.verdict_id, decided_at: r.decided_at || r.at || null, subject: r.subject || null }));

  return { relations, contradictions, openDemands, surprise, anomalies, nodeQuestions, verdictContradictions, degraded };
}

function factorList({ node, degree, evidence }) {
  // Graph-derived evidence lines. weight = normalized source strength
  // (3dp); confidence = KP2-corrected when the factor maps to a calibrated
  // confidence, TAG_CONFIDENCE_MAP for boundary tags, else explicit 0.500
  // "uninformed-prior" — never invented precision, always labeled.
  const raw = [];
  for (const d of evidence.openDemands) {
    const s = evidence.surprise.scores.get(d.id);
    const v2 = s && s.v2 != null ? Number(s.v2) : 0.10; // 0.10 gravity floor (curiosity-ledger precedent)
    raw.push({
      id: `demand:${d.id}`, kind: 'demand', strength: v2, confidence: Number.isFinite(v2) ? v2 : 0.5,
      basis: s ? `surprise-v2 ${q3(v2)}` : 'unscored demand (0.10 floor)',
    });
  }
  for (const c of evidence.contradictions) {
    raw.push({
      id: `contradiction:${c.a}-${c.type}-${c.b}`, kind: 'contradiction', strength: 1.0, confidence: 0.5,
      basis: `open ${c.type} pair ${c.a} vs ${c.b} (uninformed-prior)`,
    });
  }
  for (const a of evidence.anomalies) {
    raw.push({
      id: `anomaly:SEKA-${a.edge.from}-${a.edge.type}-${a.edge.to}`, kind: 'anomaly', strength: 1.0, confidence: 0.5,
      basis: `SEKA-lite anomaly, jaccard ${a.jaccard} (uninformed-prior)`,
    });
  }
  for (const { q, tag } of evidence.nodeQuestions) {
    const conf = TAG_CONFIDENCE_MAP[tag.tag] ?? 0.5;
    raw.push({
      id: `boundary:${q.id}:${tag.tag}`, kind: 'boundary', strength: 1.0, confidence: conf,
      basis: `boundary tag ${tag.tag} (KP2 TAG_CONFIDENCE_MAP ${q3(conf)})`,
    });
  }
  raw.push({
    id: `structural:degree-${degree}`, kind: 'structural', strength: 0.5, confidence: 0.5,
    basis: `degree ${degree} (uninformed-prior)`,
  });
  const total = raw.reduce((s, f) => s + f.strength, 0) || 1;
  return raw.map((f) => ({
    id: f.id, kind: f.kind,
    weight: q3(f.strength / total),
    confidence: q3(f.confidence),
    basis: f.basis,
  }));
}

function dominantKind(factors) {
  // Highest normalized weight; weight ties -> lexicographically smallest
  // factor id (review M3, deterministic).
  const sorted = [...factors].sort((a, b) =>
    (Number(b.weight) - Number(a.weight)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted[0].kind;
}

function horizonFor(kind) { return HORIZON_BY_KIND[kind] ?? 180; }

export function checkImperative(text) { return IMPERATIVE_RE.test(String(text || '')); }

function outcomeFor({ frame, node, evidence, horizon }) {
  const c0 = evidence.contradictions[0];
  const d0 = evidence.openDemands[0];
  const q0 = evidence.nodeQuestions[0]?.q;
  const deg = evidence.degree;
  if (frame === 'baseline')
    return `${node} current state holds through ${horizon}d (degree ${deg}, ${evidence.contradictions.length} open contradiction(s), ${evidence.openDemands.length} open demand(s))`;
  if (frame === 'favorable') {
    if (c0) return `${c0.a} vs ${c0.b} ${c0.type} resolves on the ${c0.a === node ? c0.a : c0.b} side within ${horizon}d (open pair, evidence to be re-weighed)`;
    if (d0) return `${d0.id} is acquired within ${horizon}d (open demand on ${node})`;
    if (q0) return `${q0.id} is answered within ${horizon}d (open question on ${node})`;
    return `new corroborating evidence lands for ${node} within ${horizon}d (centrality ${deg}, structural growth)`;
  }
  // adverse
  if (c0) return `${c0.a} vs ${c0.b} ${c0.type} remains unresolved through ${horizon}d (open pair persists)`;
  if (d0) return `${d0.id} is demoted within ${horizon}d (open demand on ${node} stalls)`;
  return `supporting context for ${node} weakens within ${horizon}d (no corroboration lands)`;
}

function resolutionKey({ frame, node, evidence }) {
  // What the resolver must observe for hit/miss — the deterministic
  // ground-truth contract (review M1). Never the generator re-judging.
  const c0 = evidence.contradictions[0];
  const d0 = evidence.openDemands[0];
  const q0 = evidence.nodeQuestions[0]?.q;
  if (frame === 'baseline' || frame === 'continuation')
    return { kind: 'continuation', node };
  if (frame === 'favorable') {
    if (c0) return { kind: 'contradiction', pair: [c0.a, c0.b], winner: c0.a === node ? c0.a : c0.b };
    if (d0) return { kind: 'demand', demand_id: d0.id, expected: 'acquired' };
    if (q0) return { kind: 'question', qid: q0.id };
    return { kind: 'continuation', node }; // structural-growth favorable ~= continuation with growth; scored as continuation
  }
  if (c0) return { kind: 'contradiction-persists', pair: [c0.a, c0.b] }; // adverse claims the pair stays open
  if (d0) return { kind: 'demand', demand_id: d0.id, expected: 'demoted' };
  return { kind: 'continuation', node };
}

export function generateForNode({ root, node, evidence, degree, nextId, version, at }) {
  const frames = node.personal_tier ? ['continuation'] : FRAMES;
  const factors = factorList({ node: node.id, degree, evidence: { ...evidence, degree } });
  const horizon = horizonFor(dominantKind(factors));
  const horizonAt = new Date(nowDate().getTime() + horizon * 86400000).toISOString();
  const rows = [];
  const evidenceSha = sha12(JSON.stringify({
    rel: evidence.relations.length, con: evidence.contradictions.map((c) => [c.a, c.type, c.b]),
    dem: evidence.openDemands.map((d) => d.id), ano: evidence.anomalies.map((a) => [a.edge.from, a.edge.type, a.edge.to]),
    qs: evidence.nodeQuestions.map(({ q, tag }) => [q.id, tag.tag]),
    vc: (evidence.verdictContradictions || []).map((v) => v.verdict_id),
  }));
  let refused_imperative = 0;
  for (const frame of frames) {
    const outcome = outcomeFor({ frame, node: node.id, evidence: { ...evidence, degree }, horizon });
    if (IMPERATIVE_RE.test(outcome)) { refused_imperative++; continue; } // constitution check: predictions describe, never instruct
    const prob = factors.reduce((s, f) => s + Number(f.weight) * Number(f.confidence), 0);
    rows.push({
      kind: 'scenario', at, id: nextId(), node: node.id, version, frame,
      horizon_days: horizon, horizon_at: horizonAt,
      probability: q3(prob),
      factors: factors.map((f) => ({ id: f.id, weight: f.weight, confidence: f.confidence, basis: f.basis })),
      outcome,
      resolution_key: resolutionKey({ frame, node: node.id, evidence }),
      evidence_sha: evidenceSha,
      basis: {
        degree, interests_listed: node.interests_listed, personal_tier: node.personal_tier ? node.personal_tier.tier : null,
        degraded: evidence.degraded, refused_imperative,
      },
    });
  }
  return { rows, evidence_sha: evidenceSha, refused_imperative };
}

function loadPredictions({ root }) {
  return readJsonl(join(root, PREDICTIONS_FILE));
}

function nextIdFactory(existing) {
  let n = 0;
  for (const r of existing) {
    const m = /^prediction\/P-(\d+)$/.exec(r.id || '');
    if (m) n = Math.max(n, Number(m[1]));
  }
  return () => `prediction/P-${String(++n).padStart(4, '0')}`;
}

function atomicAppend({ root, file, rows }) {
  if (!rows.length) return;
  const dir = join(root, '.brain');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.tmp-${sha12(file + nowISO())}.jsonl`);
  const prior = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '';
  writeFileSync(tmp, prior + rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  renameSync(tmp, join(root, file));
}

export function runGenerate({ root, limit = TOP_K }) {
  const at = nowISO();
  const { nodes } = selectKeyNodes({ root, limit });
  const existing = loadPredictions({ root });
  const resolved = new Set(existing.filter((r) => r.kind === 'resolution').map((r) => `${r.id}@${r.version}`));
  const latestUnresolved = new Map(); // node -> { version, evidence_sha }
  for (const r of existing) {
    if (r.kind !== 'scenario' || resolved.has(`${r.id}@${r.version}`)) continue;
    const cur = latestUnresolved.get(r.node);
    if (!cur || r.version > cur.version) latestUnresolved.set(r.node, { version: r.version, evidence_sha: r.evidence_sha });
  }
  const nextId = nextIdFactory(existing);
  const out = { generated: 0, skipped: 0, personal_tier: 0, refused_imperative: 0, degraded: [] };
  const newRows = [];
  for (const node of nodes) {
    const evidence = assembleEvidence({ root, node: node.id });
    const { rows, evidence_sha, refused_imperative } = generateForNode({
      root, node, evidence, degree: node.degree, nextId,
      version: (latestUnresolved.get(node.id)?.version || 0) + 1, at,
    });
    out.refused_imperative += refused_imperative;
    for (const d of evidence.degraded) if (!out.degraded.includes(d)) out.degraded.push(d);
    if (node.personal_tier) out.personal_tier++;
    const cur = latestUnresolved.get(node.id);
    if (cur && cur.evidence_sha === evidence_sha) { out.skipped++; continue; } // idempotent: same evidence, nothing new
    newRows.push(...rows);
    out.generated += rows.length;
  }
  atomicAppend({ root, file: PREDICTIONS_FILE, rows: newRows });
  return { ok: true, output: out, exitCode: 0 };
}

function factValidity({ root }) {
  // Ground truth for contradiction frames: core/facts.jsonl bi-temporal
  // fields (C3 precedent). A side with non-null valid_to lost.
  const map = new Map();
  for (const r of readJsonl(join(root, FACTS_FILE), { strict: false })) {
    if (r && typeof r.id === 'string') map.set(r.id, r.valid_to ?? null);
  }
  return map;
}

function materialChange({ root, node, since }) {
  // Precise definition (review M1): ANY of these since the scenario's `at`.
  const sinceMs = Date.parse(since);
  const verdicts = readJsonl(join(root, VERDICT_FILE)); // corrupt -> refuse (ground truth store)
  for (const r of verdicts) {
    if (r.verdict !== 'contradiction') continue;
    const at = Date.parse(r.decided_at || r.at || '');
    if (!Number.isFinite(at) || at <= sinceMs) continue;
    const fids = new Set([...(r.fact_ids || []), ...(typeof r.subject === 'string' ? [r.subject] : [])]);
    if (fids.has(node)) return { kind: 'verdict-contradiction', evidence: `${r.verdict_id || r.proposal_id} decided ${r.decided_at || r.at}` };
  }
  const { demands, questions } = readCoreStores({ root });
  for (const d of (demands.rows || demands)) {
    if (!d || typeof d !== 'object') continue;
    const at = Date.parse(d.created_at || '');
    if (!Number.isFinite(at) || at <= sinceMs) continue;
    if ([...fidsOf(d.ev)].includes(node)) return { kind: 'demand', evidence: `${d.id} created ${d.created_at}` };
  }
  for (const a of readJsonl(join(root, SEKA_FILE), { strict: false })) {
    const at = Date.parse(a.at || '');
    if (!Number.isFinite(at) || at <= sinceMs) continue;
    if (a.edge && (a.edge.from === node || a.edge.to === node))
      return { kind: 'anomaly', evidence: `SEKA-${a.edge.from}-${a.edge.type}-${a.edge.to} at ${a.at}` };
  }
  for (const q of (questions.rows || questions)) {
    if (!q || typeof q !== 'object' || q.state !== 'answered') continue;
    const at = Date.parse(q.answered_at || '');
    if (!Number.isFinite(at) || at <= sinceMs) continue;
    if ([...fidsOf(q.ev)].includes(node)) return { kind: 'question-answered', evidence: `${q.id} answered ${q.answered_at}` };
  }
  return null;
}

export function runResolve({ root, force = false }) {
  const nowMs = nowDate().getTime();
  const existing = loadPredictions({ root });
  const done = new Set(existing.filter((r) => r.kind === 'resolution').map((r) => `${r.id}@${r.version}`));
  const validity = factValidity({ root });
  const { demands, questions } = readCoreStores({ root });
  const demandById = new Map((demands.rows || demands).filter(Boolean).map((d) => [d.id, d]));
  const questionById = new Map((questions.rows || questions).filter(Boolean).map((q) => [q.id, q]));
  const out = { resolved: 0, hit: 0, miss: 0, expired: 0, skipped: 0, mistakes: 0 };
  const resRows = [];
  const misRows = [];
  for (const r of existing) {
    if (r.kind !== 'scenario' || done.has(`${r.id}@${r.version}`)) continue;
    if (!force && Date.parse(r.horizon_at || '') > nowMs) { out.skipped++; continue; }
    const key = r.resolution_key || {};
    let outcome, evidence;
    if (key.kind === 'contradiction') {
      const [a, b] = key.pair || [];
      const aTo = validity.get(a), bTo = validity.get(b);
      if (aTo == null && bTo == null) { outcome = 'expired'; evidence = `${a} vs ${b} pair still open (no valid_to set)`; }
      else {
        const winner = aTo == null ? a : b; // side whose window stayed open survived
        outcome = key.winner === winner ? 'hit' : 'miss';
        evidence = `${a} valid_to=${aTo ?? 'open'}; ${b} valid_to=${bTo ?? 'open'} — ${winner} side survived`;
      }
    } else if (key.kind === 'contradiction-persists') {
      // The adverse frame claimed the pair would stay open: open -> hit,
      // resolved -> the claim was wrong -> miss.
      const [a, b] = key.pair || [];
      const aTo = validity.get(a), bTo = validity.get(b);
      if (aTo == null && bTo == null) { outcome = 'hit'; evidence = `${a} vs ${b} pair still open at horizon`; }
      else { outcome = 'miss'; evidence = `${a} valid_to=${aTo ?? 'open'}; ${b} valid_to=${bTo ?? 'open'} — pair resolved, persistence claim wrong`; }
    } else if (key.kind === 'demand') {
      const d = demandById.get(key.demand_id);
      const st = d ? d.status : 'unknown';
      if (st === 'proposed' || st === 'unknown') { outcome = 'expired'; evidence = `${key.demand_id} status ${st} (no movement)`; }
      else {
        const hitSide = st === 'acquired' || st === 'approved' ? 'acquired' : st === 'demoted' ? 'demoted' : null;
        outcome = hitSide === key.expected ? 'hit' : 'miss';
        evidence = `${key.demand_id} status ${st}`;
      }
    } else if (key.kind === 'question') {
      const q = questionById.get(key.qid);
      const st = q ? q.state : 'unknown';
      if (st === 'answered') { outcome = 'hit'; evidence = `${key.qid} answered ${q.answered_at || ''}`.trim(); }
      else if (st === 'unknown') { outcome = 'expired'; evidence = `${key.qid} not found`; }
      else { outcome = 'expired'; evidence = `${key.qid} still ${st}`; }
    } else {
      const mc = materialChange({ root, node: r.node, since: r.at });
      if (mc) { outcome = 'miss'; evidence = `material change: ${mc.kind} — ${mc.evidence}`; }
      else { outcome = 'hit'; evidence = 'no material change in neighborhood since generation'; }
    }
    const res = { kind: 'resolution', at: nowISO(), id: r.id, version: r.version, outcome, evidence };
    if (outcome === 'hit' || outcome === 'miss') {
      const p = Number(r.probability);
      res.brier = q3((p - (outcome === 'hit' ? 1 : 0)) ** 2);
    }
    resRows.push(res);
    out.resolved++; out[outcome]++;
    if (outcome === 'miss') {
      out.mistakes++;
      const missed = (r.factors || [])
        .filter((f) => (outcome === 'miss') === (Number(f.confidence) >= 0.5))
        .map((f) => f.id);
      misRows.push({
        at: nowISO(), id: r.id, version: r.version, frame: r.frame,
        probability: r.probability, evidence: res.evidence, missed_factors: missed,
      });
    }
  }
  atomicAppend({ root, file: PREDICTIONS_FILE, rows: resRows });
  atomicAppend({ root, file: MISTAKES_FILE, rows: misRows });
  return { ok: true, output: out, exitCode: 0 };
}

export function runReport({ root }) {
  const existing = loadPredictions({ root });
  const scenarios = existing.filter((r) => r.kind === 'scenario');
  const resolutions = existing.filter((r) => r.kind === 'resolution');
  const resByKey = new Map(resolutions.map((r) => [`${r.id}@${r.version}`, r]));
  const tracked = scenarios.length;
  let resolved = 0, pending = 0, expired = 0;
  const perFrame = {};
  let brierSum = 0, brierN = 0;
  const perFrameBrier = {};
  const buckets = [0, 0, 0, 0, 0].map(() => ({ n: 0, hits: 0 }));
  let factorAbsErr = 0, factorN = 0;
  for (const s of scenarios) {
    const res = resByKey.get(`${s.id}@${s.version}`);
    const f = perFrame[s.frame] || (perFrame[s.frame] = { n: 0, hits: 0, brierSum: 0 });
    if (!res) { pending++; continue; }
    if (res.outcome === 'expired') { expired++; continue; }
    resolved++; f.n++;
    if (res.outcome === 'hit') { f.hits++; }
    if (res.brier != null) {
      brierSum += Number(res.brier); brierN++;
      f.brierSum += Number(res.brier);
    }
    const p = Number(s.probability);
    const bi = Math.min(4, Math.floor(p / 0.2));
    buckets[bi].n++; if (res.outcome === 'hit') buckets[bi].hits++;
    for (const fac of (s.factors || [])) {
      factorAbsErr += Math.abs(Number(fac.confidence) - (res.outcome === 'hit' ? 1 : 0));
      factorN++;
    }
  }
  const hitRate = (f) => f.n ? q3(f.hits / f.n) : null;
  const frameStats = {};
  for (const [frame, f] of Object.entries(perFrame))
    frameStats[frame] = { n: f.n, hit_rate: hitRate(f), low_n: f.n < 5, mean_brier: f.n ? q3(f.brierSum / f.n) : null };
  const calTable = buckets.map((b, i) => ({
    bucket: `${q3(i * 0.2)}-${q3((i + 1) * 0.2)}`,
    n: b.n, observed_hit_rate: b.n ? q3(b.hits / b.n) : null, low_n: b.n < 5,
  }));
  const mistakes = readJsonl(join(root, MISTAKES_FILE), { strict: false });
  const missedFactorCounts = {};
  for (const m of mistakes) for (const fid of (m.missed_factors || [])) missedFactorCounts[fid] = (missedFactorCounts[fid] || 0) + 1;
  const topMissed = Object.entries(missedFactorCounts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
  return {
    ok: true,
    output: {
      tracked, resolved, pending, expired, target_resolved: TARGET_RESOLVED,
      gate: resolved >= TARGET_RESOLVED ? 'met' : 'open',
      per_frame: frameStats,
      mean_brier: brierN ? q3(brierSum / brierN) : null,
      factor_mean_abs_error: factorN ? q3(factorAbsErr / factorN) : null,
      calibration_table: calTable,
      top_missed_factors: topMissed.map(([id, n]) => ({ id, misses: n })),
    },
    exitCode: 0,
  };
}

export function runPrediction({ root, args }) {
  if (args.report || (!args.generate && !args.resolve)) return runReport({ root });
  if (args.generate) return runGenerate({ root, limit: args.limit });
  return runResolve({ root, force: args.force });
}

export function parseArgs(argv) {
  const a = { json: false, generate: false, resolve: false, force: false, report: false, limit: TOP_K, help: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--generate') a.generate = true;
    else if (t === '--resolve') a.resolve = true;
    else if (t === '--force') a.force = true;
    else if (t === '--report') a.report = true;
    else if (t === '--limit') { const n = Number(argv[++i]); if (!Number.isInteger(n) || n < 1) { a.error = '--limit needs a positive integer'; break; } a.limit = n; }
    else if (t === '--help' || t === '-h') a.help = true;
    else { a.error = `unknown flag ${t}`; break; }
  }
  if (a.generate && a.resolve) a.error = '--generate and --resolve are mutually exclusive';
  return a;
}

export const PREDICTION_USAGE = `brain prediction [--json|--generate|--resolve|--force|--report] [--limit N]
Phase-2 multi-version prediction track (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
--generate writes 2-3 scenario rows per key node (baseline/favorable/adverse;
personal-tier -> continuation only) with factors, weights, confidences, horizons.
--resolve scores scenarios against deterministic ground truth (hit/miss/expired).
--report (default) prints hit-rate, Brier scores, calibration table, mistake bank.
Writes ONLY .brain/predictions.jsonl + .brain/prediction-mistakes.jsonl.
Predictions are NOT facts and NOT proposals. Exit 0 ok, 1 usage, 2 refused/corrupt.`;

export function renderJson(output) { return JSON.stringify(output, null, 2); }

export function renderText(output) {
  const L = [];
  if (output.tracked != null) {
    // --report shape (checked first: it shares `resolved` with the resolve shape)
    L.push(`prediction-engine: ${output.tracked} tracked, ${output.resolved} resolved, ${output.pending} pending, ${output.expired} expired — gate ${output.gate} (target ${output.target_resolved} resolved)`);
    for (const [frame, f] of Object.entries(output.per_frame || {}))
      L.push(`  ${frame}: n=${f.n} hit_rate=${f.hit_rate ?? 'n/a'}${f.low_n ? ' (low-n)' : ''} mean_brier=${f.mean_brier ?? 'n/a'}`);
    if (output.mean_brier != null) L.push(`  mean_brier=${output.mean_brier} factor_mean_abs_error=${output.factor_mean_abs_error}`);
    L.push('  calibration (bucket: n, observed hit-rate):');
    for (const b of (output.calibration_table || []))
      L.push(`    ${b.bucket}: n=${b.n} hit=${b.observed_hit_rate ?? 'n/a'}${b.low_n ? ' (low-n)' : ''}`);
    if ((output.top_missed_factors || []).length)
      L.push(`  top missed factors: ${output.top_missed_factors.map((t) => `${t.id}x${t.misses}`).join(', ')}`);
  } else if (output.generated != null) {
    L.push(`prediction-engine: ${output.generated} scenario row(s) generated, ${output.skipped} skipped (same evidence), ${output.personal_tier} personal-tier node(s)`);
    if (output.refused_imperative) L.push(`  refused_imperative: ${output.refused_imperative} (constitution check)`);
    if (output.degraded.length) L.push(`  degraded: ${output.degraded.join(', ')}`);
  } else {
    L.push(`prediction-engine: ${output.resolved} resolved (${output.hit} hit, ${output.miss} miss, ${output.expired} expired), ${output.skipped} pending horizon, ${output.mistakes} mistake(s) banked`);
  }
  return L.join('\n');
}
