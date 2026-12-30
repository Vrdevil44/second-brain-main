#!/usr/bin/env node
// surprise-v2.mjs — MASTER-PLAN Phase 2 "Want to Know More", system 1 of 3.
// Information-gain ranking for open demand proposals + SEKA-lite 2-hop
// path-pattern anomaly detection on new/changed relation edges.
// Research: Recommendation C (Sakana AI multi-layered review — 73.43%
// contradiction catch rate, system design > model; SEKA path-based KG anomaly
// detection). Spec: hidden_files/surprise-v2-spec-v1.md (stage-3 review
// APPROVE-WITH-CHANGES, M1-M6 applied). LOCAL-ONLY.
//
// Outputs TWO scores per open demand: legacy (authoritative — the gravity
// ranking core-think uses today, reproduced per-fact-floor-then-max) + v2
// (experimental = (severity x centrality) + novelty, components normalized
// independently). Legacy stays the sort key everywhere until v2 wins the
// seeded benchmark (Phase-2 gate). SEKA-lite flags pattern-breaking new
// edges as E2 proposals (inbox/proposals/, kind seka-anomaly).
//
// INVARIANTS:
//  (1) writes happen ONLY in .brain/surprise-scores.jsonl,
//      .brain/seka-anomalies.jsonl, inbox/proposals/SEKA-*.md — zero writes to
//      knowledge/, core/, portal/, or the demand store;
//  (2) zero model calls, zero network, zero new deps;
//  (3) the scorer reads only id/ev/status/kind/class/created_at from demand
//      rows — never statement/rationale (created_at: temporal filtering only);
//  (4) fully deterministic: same inputs -> same rows (spec §4f);
//  (5) every function takes {root}; nothing pins the real repo;
//  (6) refusals are {ok:false, code, reason} and leave no partial state.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POLICY } from './core.mjs';
import { readDemands } from './demands.mjs';

export const SURPRISE_VERSION = '1.0.0';
export const SEKA_NEW_DAYS = 30;
export const JACCARD_THRESHOLD = 0.5;
export const SUPPORT_MIN_FRAC = 0.15;   // dominant signature must cover >=15% of the type's edges (M3)
export const SUPPORT_MIN_ABS = 5;       // ...and >=5 absolute
export const SEVERITY_SATURATION = 3;    // >=3 distinct contradiction involvements saturate severity (A1)
export const GRAVITY_FLOOR = 0.10;      // core-gravity's floor, reproduced per-fact (M2)
export const SCORES_FILE = '.brain/surprise-scores.jsonl';
export const ANOMALIES_FILE = '.brain/seka-anomalies.jsonl';
export const PROPOSALS_DIR = 'inbox/proposals';

export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

const FID_RE = /F-\d+/g;
const FID_EXACT_RE = /^F-\d+$/;
const REL_RE = /→\s*([A-Z]+(?:-[A-Z]+)*)\s*\[(F-\d+)\]/g;
const FACT_LINE_RE = /^\[(F-\d+)\]/;
const DOMAINS = ['people', 'projects', 'topics', 'places', 'patterns', 'library'];
const CONFLICT_TYPES = new Set(['CONTRADICTS', 'CHALLENGES']); // tick.mjs scanGraph precedent
const HOME = process.env.HOME || '/home/hatch';
const HB_DEFAULT = join(HOME, 'workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat');
// Test-overridable (env read at call time; production default = the real heartbeat dir).
const heartbeatDir = () => process.env.BRAIN_HEARTBEAT_DIR || HB_DEFAULT;

class SurpriseError extends Error { constructor(code, message) { super(message); this.code = code; } }
const refuse = (code, message) => { throw new SurpriseError(code, message); };
const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const nowISO = () => nowDate().toISOString();
// M4: every score field is a 3dp string ("0.100", never 0.1)
const q3 = (n) => (Math.round(Number(n) * 1000) / 1000).toFixed(3);

// Feature flag: env override or POLICY key. Default OFF.
export function surpriseV2Enabled() {
  return process.env.SURPRISE_V2_ENABLED === '1' || POLICY.surprise_v2_enabled === true;
}

// ---------- mesh parse (same shape as core-gravity loadMesh; kept local so
// core-gravity.mjs is never refactored by this scene) --------------------------
export function parseMesh({ root }) {
  const facts = new Map(); // id -> { recorded: 'YYYY-MM-DD'|null, line }
  const edges = [];        // { from, type, to }
  const degree = new Map();
  for (const domain of DOMAINS) {
    const dir = join(root, 'knowledge', domain);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) { // M4: lexicographic, never raw readdir order
      if (!name.endsWith('.md') || name.startsWith('_')) continue;
      let content;
      try { content = readFileSync(join(dir, name), 'utf8'); } catch { continue; }
      for (const line of content.split('\n')) {
        const m = FACT_LINE_RE.exec(line);
        if (!m) continue;
        const id = m[1];
        if (facts.has(id)) continue;
        const d = line.match(/recorded:(\d{4}-\d{2}-\d{2})/);
        facts.set(id, { recorded: d ? d[1] : null, line: line.slice(0, 500) });
        for (const rm of line.matchAll(REL_RE)) {
          const e = { from: id, type: rm[1], to: rm[2] };
          edges.push(e);
          degree.set(id, (degree.get(id) || 0) + 1);
          degree.set(rm[2], (degree.get(rm[2]) || 0) + 1);
        }
      }
    }
  }
  return { facts, edges, degree };
}

export function readCanonicalTypes({ root }) {
  const p = join(root, 'relations-registry.json');
  let r;
  try { r = JSON.parse(readFileSync(p, 'utf8')); }
  catch { refuse('SURPRISE_INPUT_CORRUPT', `relations-registry.json missing or unparseable: ${p}`); }
  const types = r && r.types && typeof r.types === 'object' ? Object.keys(r.types) : [];
  if (!types.length) refuse('SURPRISE_INPUT_CORRUPT', 'relations-registry.json has no types');
  return new Set(types);
}

export function readGravity({ root }) {
  const p = join(root, '.brain', 'gravity.json');
  let g;
  try { g = JSON.parse(readFileSync(p, 'utf8')); }
  catch { refuse('SURPRISE_INPUT_CORRUPT', `.brain/gravity.json missing or unparseable: ${p}`); }
  if (!g || typeof g.weights !== 'object') refuse('SURPRISE_INPUT_CORRUPT', '.brain/gravity.json schema-invalid (no weights object)');
  return g.weights;
}

function readDemandsStrict({ root }) {
  try { return readDemands(root); }
  catch (e) { refuse('SURPRISE_STORE_CORRUPT', e.message || 'demand store unreadable'); }
  return [];
}

// ---------- contradiction severity sources (deterministic, existing precedents)
export function severitySources({ root }) {
  const degraded = [];
  const unacceptable = new Set();
  const reqPath = join(heartbeatDir(), 'requirements.md');
  if (!existsSync(reqPath)) {
    degraded.push('requirements.md:missing');
  } else {
    let text;
    try { text = readFileSync(reqPath, 'utf8'); }
    catch { refuse('SURPRISE_INPUT_CORRUPT', `cannot read ${reqPath}`); }
    for (const line of text.split('\n')) {
      if (!/UNACCEPTABLE/.test(line)) continue;
      for (const m of line.matchAll(FID_RE)) unacceptable.add(m[0]);
    }
  }
  const conflict = new Set();
  const gPath = join(root, 'portal', 'graph.json');
  if (!existsSync(gPath)) {
    degraded.push('portal/graph.json:missing');
  } else {
    let g;
    try { g = JSON.parse(readFileSync(gPath, 'utf8')); }
    catch { refuse('SURPRISE_INPUT_CORRUPT', 'portal/graph.json unparseable'); }
    const edges = g && (g.edges ?? g.links);
    if (!g || typeof g !== 'object' || !Array.isArray(edges)) {
      refuse('SURPRISE_INPUT_CORRUPT', 'portal/graph.json schema-invalid (no edges/links array)');
    }
    for (const e of edges) {
      if (!CONFLICT_TYPES.has(e.type ?? e.rel)) continue;
      for (const id of [e.source, e.target]) {
        if (typeof id === 'string' && FID_EXACT_RE.test(id)) conflict.add(id);
      }
    }
  }
  // (3) verdict-ledger R-3 hits — auxiliary signal: a corrupt line degrades
  // (counted), it never fails the run (documented in the verify report).
  const ledgerR3 = new Set();
  const lPath = join(root, '.brain', 'verdict-ledger.jsonl');
  if (!existsSync(lPath)) {
    degraded.push('verdict-ledger.jsonl:missing');
  } else {
    let corrupt = 0;
    for (const line of readFileSync(lPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { corrupt++; continue; }
      if (Array.isArray(r.rules_fired) && r.rules_fired.includes('R-3')) {
        const fids = r.basis && r.basis.rule_inputs && r.basis.rule_inputs.contradicted_fids;
        if (Array.isArray(fids)) for (const id of fids) if (FID_EXACT_RE.test(id)) ledgerR3.add(id);
      }
    }
    if (corrupt) degraded.push(`verdict-ledger.jsonl:${corrupt}-corrupt-lines-skipped`);
  }
  return { unacceptable, conflict, ledgerR3, degraded };
}

// ---------- scoring -----------------------------------------------------------
// Demand ev entries are bare fact ids OR page-path pointers (demands.mjs EV_RE, e.g. people/x.md#F-0016).
// Scoring keys on F-ids only: extract them (bounded: an alnum run like SELF-1 or XF-0001 never matches;
// a trailing alpha still extracts the F-id, e.g. F-12x.md -> F-12, so prefer #F-id form in page paths).
// Order-preserving, deduped. A page path with no #F-id is not an error. Deliberately NOT FID_RE (different purpose).
const EV_FID_RE = /(?<![A-Za-z0-9])F-\d+(?![0-9])/g;
export function normEv(entries) {
  const out = new Set();
  for (const e of Array.isArray(entries) ? entries : []) {
    if (typeof e !== 'string') continue;
    for (const m of e.matchAll(EV_FID_RE)) out.add(m[0]);
  }
  return [...out];
}

export function legacyScore(ev, weights) {
  // M2: per-fact floor, then max — mirrors core-think's g(id) exactly.
  let s = GRAVITY_FLOOR;
  for (const id of ev) {
    const w = weights[id];
    s = Math.max(s, typeof w === 'number' ? w : GRAVITY_FLOOR);
  }
  return s;
}

export function severityRaw(ev, src) {
  const hit = new Set();
  for (const id of ev) {
    if (src.unacceptable.has(id) || src.conflict.has(id) || src.ledgerR3.has(id)) hit.add(id);
  }
  return Math.min(1, hit.size / SEVERITY_SATURATION);
}

export function centralityRaw(ev, degree) {
  let d = 0;
  for (const id of ev) d = Math.max(d, degree.get(id) || 0);
  return d;
}

export function noveltyRaw(demand, allDemands) {
  const ev = new Set(normEv(demand.ev));
  if (!ev.size) return 1; // no facts referenced -> nothing prior can overlap
  let n = 0;
  for (const o of allDemands) {
    if (o.id === demand.id) continue; // self-exclusion
    if (normEv(o.ev).some((id) => ev.has(id))) n++;
  }
  return 1 / (1 + n);
}

// Independent min-max per component (M1). Degenerate (max=min) -> 0 for all:
// ranking is unaffected since a constant component carries no signal.
export function normalizeComponents(raws) {
  const cols = ['severity', 'centrality', 'novelty'];
  const out = raws.map(() => ({}));
  for (const c of cols) {
    const vals = raws.map((r) => r[c]);
    const mn = Math.min(...vals), mx = Math.max(...vals);
    raws.forEach((r, i) => { out[i][c] = mx === mn ? 0 : (r[c] - mn) / (mx - mn); });
  }
  return out;
}

export function scoreDemands({ root }) {
  const all = readDemandsStrict({ root });
  const candidates = all
    .filter((d) => d.status === 'proposed')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // M4: id order
  if (!candidates.length) return { candidates: [], degraded: [] };
  const weights = readGravity({ root });
  const src = severitySources({ root });
  const { degree } = parseMesh({ root });
  const raws = candidates.map((d) => {
    const ev = normEv(d.ev);
    return {
      demand: d, ev,
      legacy: legacyScore(ev, weights),
      severity: severityRaw(ev, src),
      centrality: centralityRaw(ev, degree),
      novelty: noveltyRaw(d, all),
    };
  });
  const normed = normalizeComponents(raws);
  const rows = raws.map((r, i) => {
    const n = normed[i];
    const v2 = n.severity * n.centrality + n.novelty;
    return {
      at: nowISO(),
      demand_id: r.demand.id,
      legacy: q3(r.legacy),
      v2: q3(v2),
      components: { severity: q3(n.severity), centrality: q3(n.centrality), novelty: q3(n.novelty) },
      seka_anomaly: false,
      basis: {
        ev: Array.isArray(r.demand.ev) ? r.demand.ev.filter((id) => typeof id === 'string') : [], // verbatim as stored
        ev_ids: r.ev, // normalized F-ids (what scoring and seka_anomaly key on)
        ev_missing: r.ev.filter((id) => !(id in weights)),
        sources_degraded: src.degraded,
        new_edge_count: 0,
        new_edge_age_p50_days: null,
      },
    };
  });
  return { candidates: rows, degraded: src.degraded };
}

export function appendScores({ root }, rows) {
  if (!rows.length) return 0;
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, SCORES_FILE), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return rows.length;
}

export function readLatestScores({ root }) {
  const p = join(root, SCORES_FILE);
  if (!existsSync(p)) return new Map();
  const out = new Map();
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { refuse('SURPRISE_INPUT_CORRUPT', `${SCORES_FILE} has an unparseable row`); }
    if (!r || typeof r.demand_id !== 'string') refuse('SURPRISE_INPUT_CORRUPT', `${SCORES_FILE} has a schema-invalid row`);
    out.set(r.demand_id, r); // append-only: last row wins
  }
  return out;
}

// ---------- SEKA-lite: 2-hop path-pattern anomaly detection -------------------
export function contextSignature(edge, edges) {
  const types = new Set();
  for (const e of edges) {
    if (e.from === edge.from && e.type === edge.type && e.to === edge.to) continue; // exclude self
    if (e.from === edge.from || e.to === edge.from || e.from === edge.to || e.to === edge.to) {
      types.add(e.type);
    }
  }
  return [...types].sort();
}

export function jaccard(a, b) {
  const sa = new Set(a), sb = new Set(b);
  if (!sa.size && !sb.size) return 1;
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}

export function sekaLite({ root }) {
  const { facts, edges } = parseMesh({ root });
  const canonical = readCanonicalTypes({ root });
  const canon = edges.filter((e) => canonical.has(e.type));
  const byType = new Map();
  for (const e of canon) {
    if (!byType.has(e.type)) byType.set(e.type, []);
    byType.get(e.type).push(e);
  }
  const nowMs = nowDate().getTime();
  const anomalies = [];
  const skipped = [];
  const newEdges = [];
  for (const [type, list] of [...byType.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (list.length < SUPPORT_MIN_ABS) { skipped.push({ type, reason: 'under-5-edges', n: list.length }); continue; }
    // dominant signature: most frequent context signature; ties -> lexicographically smallest
    const counts = new Map();
    const sigOf = new Map();
    for (const e of list) {
      const sig = contextSignature(e, canon);
      const key = sig.join('|');
      sigOf.set(e, sig);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    let domKey = null, domCount = 0;
    for (const [k, c] of counts) {
      if (c > domCount || (c === domCount && (domKey === null || k < domKey))) { domKey = k; domCount = c; }
    }
    const supportFrac = domCount / list.length;
    // M3 support gate: dominant signature must be authoritative
    if (domCount < SUPPORT_MIN_ABS || supportFrac < SUPPORT_MIN_FRAC) {
      skipped.push({ type, reason: 'no-dominant-support', n: list.length, domCount, support: +supportFrac.toFixed(3) });
      continue;
    }
    const domSig = domKey === '' ? [] : domKey.split('|');
    for (const e of list) {
      const f = facts.get(e.from);
      if (!f || !f.recorded) continue;
      const ageDays = Math.floor((nowMs - Date.parse(`${f.recorded}T00:00:00Z`)) / 86400000);
      if (!Number.isFinite(ageDays) || ageDays < 0 || ageDays > SEKA_NEW_DAYS) continue;
      newEdges.push({ edge: e, ageDays });
      const j = jaccard(sigOf.get(e), domSig);
      if (j < JACCARD_THRESHOLD) {
        anomalies.push({
          at: nowISO(),
          edge: { from: e.from, type: e.type, to: e.to },
          dominant_signature: domSig,
          jaccard: +j.toFixed(3),
          support: domCount,
          age_days: ageDays,
        });
      }
    }
  }
  return { anomalies, skipped, newEdges };
}

export function appendAnomalies({ root }, anomalies) {
  if (!anomalies.length) return 0;
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, ANOMALIES_FILE), anomalies.map((a) => JSON.stringify(a)).join('\n') + '\n');
  return anomalies.length;
}

function proposalIdFor(a) {
  return `SEKA-${a.edge.from}-${a.edge.type}-${a.edge.to}`;
}

function proposalExists({ root }, id) {
  const dir = join(root, PROPOSALS_DIR);
  if (!existsSync(dir)) return false;
  if (existsSync(join(dir, `${id}.md`))) return true;
  // M6: also scan frontmatter proposal_id (a renamed file must not duplicate)
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.md')) continue;
    let head = '';
    try { head = readFileSync(join(dir, name), 'utf8').split('\n').slice(0, 12).join('\n'); } catch { continue; }
    if (new RegExp(`^proposal_id:\\s*${id}\\s*$`, 'm').test(head)) return true;
  }
  return false;
}

export function stageSekaProposals({ root }, anomalies) {
  mkdirSync(join(root, PROPOSALS_DIR), { recursive: true });
  let staged = 0, skipped = 0;
  for (const a of anomalies) {
    const id = proposalIdFor(a);
    if (proposalExists({ root }, id)) { skipped++; continue; } // M6 id-check dedup
    const body = [
      '---',
      `proposal_id: ${id}`,
      'kind: seka-anomaly',
      'status: proposed',
      'proposed_by: surprise-v2',
      `edge_from: ${a.edge.from}`,
      `edge_type: ${a.edge.type}`,
      `edge_to: ${a.edge.to}`,
      `dominant_signature: ${a.dominant_signature.join(',') || '(empty)'}`,
      `jaccard: ${a.jaccard}`,
      `support: ${a.support}`,
      '---',
      '',
      `# SEKA-lite anomaly: ${a.edge.from} -${a.edge.type}-> ${a.edge.to}`,
      '',
      'A new/changed relation edge whose 2-hop context breaks the dominant',
      `path pattern for ${a.edge.type} (Jaccard ${a.jaccard} < ${JACCARD_THRESHOLD}).`,
      'Additive flag only — the edge and both facts are untouched. A human or',
      'the E2 validation gate decides whether the pattern-break is meaningful.',
      '',
      `- dominant signature: ${a.dominant_signature.join(', ') || '(empty)'}`,
      `- support: ${a.support} edges of this type`,
      `- edge age: ${a.age_days} days (recorded:)`,
      '',
    ].join('\n');
    writeFileSync(join(root, PROPOSALS_DIR, `${id}.md`), body);
    staged++;
  }
  return { staged, skipped };
}

// ---------- runner ------------------------------------------------------------
export const SURPRISE_V2_USAGE = `brain surprise-v2 [--json] [--score] [--anomalies] [--limit N]
Phase-2 system 1 of 3 (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
Scores open demand proposals two ways: legacy (authoritative gravity rank,
reproduced per-fact-floor-then-max) and v2 (experimental = (contradiction
severity x node centrality) + novelty). --score (default) writes
.brain/surprise-scores.jsonl. --anomalies runs SEKA-lite 2-hop path-pattern
anomaly detection on new/changed relation edges, appends
.brain/seka-anomalies.jsonl and stages E2 proposals (kind seka-anomaly).
Zero writes to knowledge/, core/, portal/, or the demand store. Exit 0 ok,
1 usage, 2 refused/corrupt.`;

export function parseArgs(argv) {
  const a = { json: false, score: false, anomalies: false, limit: 0, help: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--score') a.score = true;
    else if (t === '--anomalies') a.anomalies = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else if (t === '--limit') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) return { error: '--limit needs a non-negative integer' };
      a.limit = n;
    } else return { error: `unknown flag ${t}` };
  }
  return a;
}

export function runSurpriseV2(root, args) {
  const doScore = args.score || !args.anomalies; // --score is the default
  const doSeka = args.anomalies;
  const out = { version: SURPRISE_VERSION, at: nowISO(), scored: 0, anomalies: 0, proposals_staged: 0, proposals_skipped: 0, degraded: [] };
  let rows = [];
  try {
    let seka = null;
    if (doSeka) {
      seka = sekaLite({ root });
      out.anomalies = appendAnomalies({ root }, seka.anomalies);
      out.seka_skipped_types = seka.skipped;
      out.new_edge_count = seka.newEdges.length;
      out.new_edge_age_p50_days = p50(seka.newEdges.map((e) => e.ageDays));
      const st = stageSekaProposals({ root }, seka.anomalies);
      out.proposals_staged = st.staged;
      out.proposals_skipped = st.skipped;
      if (!doScore) out.rows = seka.anomalies;
    }
    if (doScore) {
      const s = scoreDemands({ root });
      rows = s.candidates;
      out.degraded = s.degraded;
      if (seka && rows.length) {
        const anomFrom = new Set(seka.anomalies.map((x) => x.edge.from));
        for (const r of rows) {
          r.seka_anomaly = r.basis.ev_ids.some((id) => anomFrom.has(id));
          r.basis.new_edge_count = seka.newEdges.length;
          r.basis.new_edge_age_p50_days = p50(seka.newEdges.map((e) => e.ageDays));
        }
      }
      if (rows.length) {
        // rank view: legacy desc (authoritative), v2 shown beside
        rows.sort((a, b) => parseFloat(b.legacy) - parseFloat(a.legacy) || (a.demand_id < b.demand_id ? -1 : 1));
        out.scored = appendScores({ root }, rows);
      }
      out.rows = args.limit > 0 ? rows.slice(0, args.limit) : rows;
    }
  } catch (e) {
    if (e instanceof SurpriseError) return { ok: false, code: e.code, reason: e.message, output: out, text: `${e.code}: ${e.message}`, exitCode: EXIT_REFUSED };
    throw e;
  }
  const text = renderText(out, args);
  return { ok: true, output: out, text, exitCode: EXIT_OK };
}

function p50(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function renderJson(output) {
  return JSON.stringify(output, null, 2);
}

export function renderText(output, args = {}) {
  const L = [];
  if (output.rows && args.anomalies && !args.score) {
    L.push(`surprise-v2: ${output.anomalies} anomal${output.anomalies === 1 ? 'y' : 'ies'}, ${output.proposals_staged} proposal(s) staged (${output.proposals_skipped} skipped as dupes)`);
    for (const a of output.rows) {
      L.push(`  ${a.edge.from} -${a.edge.type}-> ${a.edge.to}  jaccard=${a.jaccard} support=${a.support}`);
    }
  } else {
    L.push(`surprise-v2: ${output.scored} demand(s) scored (legacy authoritative, v2 experimental)`);
    for (const r of output.rows || []) {
      const c = r.components;
      L.push(`  ${r.demand_id}  legacy=${r.legacy}  v2=${r.v2}  (sev=${c.severity} cen=${c.centrality} nov=${c.novelty})${r.seka_anomaly ? '  [seka-anomaly]' : ''}`);
    }
    if (output.anomalies) L.push(`  seka: ${output.anomalies} anomalies, ${output.proposals_staged} staged`);
  }
  if (output.degraded && output.degraded.length) L.push(`  degraded sources: ${output.degraded.join('; ')}`);
  return L.join('\n');
}

// node CLI entry (brain.mjs imports the functions above; this keeps the file runnable standalone)
const isMain = process.argv[1] && process.argv[1].endsWith('surprise-v2.mjs');
if (isMain) {
  const a = parseArgs(process.argv.slice(2));
  if (a.error) { console.error(a.error); console.error(SURPRISE_V2_USAGE); process.exitCode = EXIT_USAGE; }
  else if (a.help) { console.log(SURPRISE_V2_USAGE); }
  else {
    const root = process.env.BRAIN_ROOT || process.cwd();
    const r = runSurpriseV2(root, a);
    console.log(a.json ? renderJson(r.output) : r.text);
    process.exitCode = r.exitCode;
  }
}
