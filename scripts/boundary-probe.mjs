#!/usr/bin/env node
// boundary-probe.mjs — KP1 (MASTER-PLAN Phase 1 "Know Thyself", system 1 of 5).
// Knowledge-boundary tags via discrete semantic entropy (Kuhn et al. 2023;
// research Recommendation A). LOCAL-ONLY.
//
// For each open question in the 5E question funnel (state queued|asked), asks the
// box-local thinker (qwen2.5:1.5b via Ollama on 127.0.0.1) the question N=5 times,
// clusters the answers by meaning with a deterministic algorithm, computes discrete
// semantic entropy, and tags the question known|shaky|unknown-zone. unknown-zone
// questions stage a demand proposal through the E2 proposal convention
// (inbox/proposals/, status proposed) — the demand autogate decides; this module
// never writes demands directly.
//
// INVARIANTS:
//  (1) writes happen ONLY in .brain/boundary-tags.jsonl, .brain/boundary-log.jsonl,
//      inbox/proposals/boundary-*.json — zero writes to knowledge/, core/, portal/,
//      the question store, or any demand file;
//  (2) model failure never fails the run benignly: probe-false before sampling ->
//      exit 0 skipped, zero writes; a sample throwing mid-run -> exit 2
//      MODEL_UNAVAILABLE, zero writes;
//  (3) no network except loopback 127.0.0.1:11434 — any other destination refused;
//  (4) clustering is 100% deterministic: same inputs -> same clusters/tags;
//  (5) every function takes {root}; nothing pins the real repo;
//  (6) refusals are {ok:false, code, reason} and leave no partial state.
// PRIVACY: question text reaches ONLY the on-box Ollama sink (127.0.0.1), and only
// after assertEgressAllowed(..., 'local-model') passes. The sink allows general +
// personal (on-box; his decision #9 approves personal content for ML use); the
// sensitive tiers (third-party/family/health/financial) are refused from every
// non-local sink per the tested node-merge-canary invariant — refused questions are
// skipped and counted (n_skipped), never sent. Data never leaves the box.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { POLICY } from './core.mjs';
import { assertEgressAllowed } from './classify.mjs';
import { readQuestions } from './question-store.mjs';

export const PROBE_VERSION = '1.0.0';
export const OLLAMA_MODEL = 'qwen2.5:1.5b';
export const SAMPLE_N = 5;
export const SAMPLE_TEMPERATURE = 0.7;
export const SAMPLE_MAX_TOKENS = 60;
export const SAMPLE_TIMEOUT_MS = 30000;
export const PROBE_TIMEOUT_MS = 5000;
export const CLUSTER_SIM_THRESHOLD = 0.55;
export const TAG_KNOWN_MAX = 0.6;      // H < 0.6  -> known
export const TAG_SHAKY_MAX = 1.2;      // H <= 1.2 -> shaky, else unknown-zone
export const PROMOTE_DEDUP_DAYS = 7;
export const TAGS_FILE = '.brain/boundary-tags.jsonl';
export const LOG_FILE = '.brain/boundary-log.jsonl';
export const PROPOSALS_DIR = 'inbox/proposals';

export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

export const BOUNDARY_TAGS = ['known', 'shaky', 'unknown-zone'];
const QID_RE = /^Q-\d{4,}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

export const BOUNDARY_TAG_KEYS = ['qid', 'tag', 'entropy', 'clusters', 'n_samples', 'model', 'sampled_at'];
export const BOUNDARY_LOG_KEYS = ['run_id', 'started_at', 'n_open', 'n_tagged', 'n_skipped', 'n_promoted', 'model_ok', 'ms'];
export const BOUNDARY_PROPOSAL_KEYS = ['kind', 'qid', 'entropy', 'tag', 'basis', 'status', 'created_at'];

// Canonical English stopwords (~50, fixed list — A1: inlined so clustering is reproducible).
const STOPWORDS = new Set(('the,is,at,which,on,and,a,an,of,to,in,it,that,this,for,with,as,are,was,were,be,been,by,or,from,has,have,had,he,she,they,we,you,i,not,but,what,when,where,who,how,why,do,does,did,can,will,would,should,could,there,their,them,his,her,its,our,your').split(','));

export class BoundaryProbeError extends Error {
  constructor(code, reason) { super(reason); this.name = 'BoundaryProbeError'; this.code = code; }
}
const refuse = (code, reason) => { throw new BoundaryProbeError(code, reason); };

// Feature flag: env override or POLICY key. Default OFF — flag off means the probe never
// runs and core-think's guarded annotation block is never entered (byte-identical behavior).
export function boundaryProbeEnabled() {
  return process.env.BOUNDARY_PROBE_ENABLED === '1' || POLICY.boundary_probe_enabled === true;
}

// ---------- deterministic semantic clustering ----------
const normalize = (s) => String(s).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const tokenSet = (s) => new Set(normalize(s).split(' ').filter((t) => t.length >= 3 && !STOPWORDS.has(t)));
function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1; // identical empties
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

// Greedy single-link agglomerative clustering. Deterministic: pair iteration order is
// fixed, and ties break by (smaller min answer-index first, then larger) — A2.
// clusters are arrays of original answer indices, kept sorted.
export function clusterAnswers(answers) {
  const n = answers.length;
  if (n === 0) return { clusters: [], entropy: 0 };
  const toks = answers.map((a) => tokenSet(a));
  let clusters = answers.map((_, i) => [i]);
  for (;;) {
    let best = null;
    for (let x = 0; x < clusters.length; x++) {
      for (let y = x + 1; y < clusters.length; y++) {
        const A = clusters[x]; const B = clusters[y];
        let sim = 0;
        for (const i of A) for (const j of B) sim = Math.max(sim, jaccard(toks[i], toks[j]));
        const ka = A[0]; const kb = B[0]; // clusters sorted -> [0] is the min index
        const lo = Math.min(ka, kb); const hi = Math.max(ka, kb);
        if (!best || sim > best.sim || (sim === best.sim && (lo < best.lo || (lo === best.lo && hi < best.hi)))) {
          best = { x, y, sim, lo, hi };
        }
      }
    }
    if (!best || best.sim < CLUSTER_SIM_THRESHOLD) break;
    const merged = [...clusters[best.x], ...clusters[best.y]].sort((a, b) => a - b);
    clusters = clusters.filter((_, i) => i !== best.x && i !== best.y);
    clusters.push(merged);
  }
  let H = 0;
  for (const c of clusters) { const p = c.length / n; H -= p * Math.log(p); }
  const entropy = Math.round(H * 1000) / 1000; // M3: round immediately — closes the float-determinism gap
  return { clusters: clusters.map((c) => c.map((i) => answers[i])), entropy };
}

export function tagFor(entropy) {
  if (entropy < TAG_KNOWN_MAX) return 'known';
  if (entropy <= TAG_SHAKY_MAX) return 'shaky';
  return 'unknown-zone';
}

// ---------- strict row validators (M2) ----------
function checkKeys(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return 'row is not an object';
  for (const k of Object.keys(obj)) if (!keys.includes(k)) return `unknown key "${k}"`;
  return null;
}
const isoOk = (s) => typeof s === 'string' && ISO_RE.test(s) && !Number.isNaN(Date.parse(s));

export function validateBoundaryTagRow(r) {
  const k = checkKeys(r, BOUNDARY_TAG_KEYS); if (k) return { ok: false, error: k };
  if (typeof r.qid !== 'string' || !QID_RE.test(r.qid)) return { ok: false, error: 'qid must match Q-NNNN' };
  if (!BOUNDARY_TAGS.includes(r.tag)) return { ok: false, error: 'tag must be known|shaky|unknown-zone' };
  if (typeof r.entropy !== 'number' || r.entropy < 0 || r.entropy > 1.61) return { ok: false, error: 'entropy must be 0..1.61' };
  if (!Number.isInteger(r.clusters) || r.clusters < 1) return { ok: false, error: 'clusters must be int >= 1' };
  if (!Number.isInteger(r.n_samples) || r.n_samples < 1) return { ok: false, error: 'n_samples must be int >= 1' };
  if (typeof r.model !== 'string' || !r.model) return { ok: false, error: 'model must be a non-empty string' };
  if (!isoOk(r.sampled_at)) return { ok: false, error: 'sampled_at must be ISO' };
  return { ok: true };
}
export function validateBoundaryLogRow(r) {
  const k = checkKeys(r, BOUNDARY_LOG_KEYS); if (k) return { ok: false, error: k };
  const ints = ['n_open', 'n_tagged', 'n_skipped', 'n_promoted', 'ms'];
  for (const f of ints) if (!Number.isInteger(r[f]) || r[f] < 0) return { ok: false, error: `${f} must be int >= 0` };
  if (typeof r.run_id !== 'string' || !r.run_id.startsWith('bp-')) return { ok: false, error: 'run_id must start with bp-' };
  if (!isoOk(r.started_at)) return { ok: false, error: 'started_at must be ISO' };
  if (typeof r.model_ok !== 'boolean') return { ok: false, error: 'model_ok must be boolean' };
  return { ok: true };
}
export function validateBoundaryProposalRow(r) {
  const k = checkKeys(r, BOUNDARY_PROPOSAL_KEYS); if (k) return { ok: false, error: k };
  if (r.kind !== 'boundary-unknown-promotion') return { ok: false, error: 'kind must be boundary-unknown-promotion' };
  if (typeof r.qid !== 'string' || !QID_RE.test(r.qid)) return { ok: false, error: 'qid must match Q-NNNN' };
  if (typeof r.entropy !== 'number' || r.entropy <= TAG_SHAKY_MAX) return { ok: false, error: 'proposal entropy must be unknown-zone range' };
  if (r.tag !== 'unknown-zone') return { ok: false, error: 'proposal tag must be unknown-zone' };
  if (r.basis !== 'boundary-probe') return { ok: false, error: 'basis must be boundary-probe' };
  if (r.status !== 'proposed') return { ok: false, error: 'status must be proposed' };
  if (!isoOk(r.created_at)) return { ok: false, error: 'created_at must be ISO' };
  return { ok: true };
}

// ---------- inputs ----------
// Reads through the sanctioned question-store reader (strict, fail-closed).
// Returns only open rows (state queued|asked). STORE_CORRUPT -> CORRUPT_QUESTIONS.
export function readOpenQuestions({ root }) {
  let rows;
  try {
    rows = readQuestions(root);
  } catch (e) {
    if (e && e.code === 'STORE_CORRUPT') refuse('CORRUPT_QUESTIONS', e.message);
    throw e;
  }
  return rows.filter((r) => r.state === 'queued' || r.state === 'asked');
}

const tagsPath = (root) => join(root, TAGS_FILE);
export function readLatestTags({ root }) {
  const p = tagsPath(root);
  const latest = new Map();
  if (!existsSync(p)) return latest;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let obj;
    try { obj = JSON.parse(t); } catch { refuse('CORRUPT_TAGS', `unparseable line in ${p}`); }
    const v = validateBoundaryTagRow(obj);
    if (!v.ok) refuse('CORRUPT_TAGS', `invalid tag row: ${v.error}`);
    latest.set(obj.qid, obj); // last-write-wins
  }
  return latest;
}

// ---------- model (loopback only) ----------
// The Ollama endpoint is a build constant on 127.0.0.1. BOUNDARY_PROBE_OLLAMA may only
// switch the PORT on 127.0.0.1 (test stubs); anything else -> SINK_REFUSED, zero writes.
function ollamaEndpoint() {
  const raw = process.env.BOUNDARY_PROBE_OLLAMA || '127.0.0.1:11434';
  const m = /^127\.0\.0\.1:(\d+)$/.exec(raw);
  if (!m) refuse('SINK_REFUSED', `ollama endpoint must be 127.0.0.1:<port>, got "${raw}"`);
  return { host: '127.0.0.1', port: Number(m[1]) };
}

function httpJson({ host, port, path, method, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = httpRequest({
      host, port, path, method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`http ${res.statusCode}`));
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json from model')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    if (payload) req.write(payload);
    req.end();
  });
}

// M4: probe-false (model absent) is benign -> caller exits 0 skipped. Never throws for
// absence; throws only on programming/config errors (SINK_REFUSED).
export async function probeModel({ timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const { host, port } = ollamaEndpoint();
  try {
    const tags = await httpJson({ host, port, path: '/api/tags', method: 'GET', timeoutMs });
    const models = Array.isArray(tags.models) ? tags.models : [];
    return models.some((m) => m && (m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL));
  } catch {
    return false;
  }
}

// M1: egress assert BEFORE any sampling — a refused question is skipped and never sent.
// sampleFn is injectable (tests); the assert runs regardless of the sampler.
export async function sampleAnswers(questionRow, { n = SAMPLE_N, temperature = SAMPLE_TEMPERATURE, sampleFn } = {}) {
  assertEgressAllowed(
    { id: questionRow.id, text: questionRow.question, user_tag: questionRow.class },
    'local-model',
  );
  const sampler = sampleFn || (async (prompt) => {
    const { host, port } = ollamaEndpoint();
    const out = await httpJson({
      host, port, path: '/api/generate', method: 'POST', timeoutMs: SAMPLE_TIMEOUT_MS,
      body: { model: OLLAMA_MODEL, prompt, stream: false, options: { temperature, num_predict: SAMPLE_MAX_TOKENS } },
    });
    if (!out || typeof out.response !== 'string') throw new Error('empty model response');
    return out.response;
  });
  const prompt = `Answer in one short sentence, no preamble:\n\n${questionRow.question}`;
  const answers = [];
  for (let i = 0; i < n; i++) answers.push(await sampler(prompt, i));
  return answers;
}

// ---------- main probe ----------
// Collects ALL results before writing anything, so a mid-run failure leaves zero writes.
export async function probeQuestions({ root, limit = Infinity, force = false, dryRun = false, sampleFn } = {}) {
  const t0 = Date.now();
  const started_at = new Date().toISOString();
  const run_id = `bp-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
  const open = readOpenQuestions({ root });           // throws CORRUPT_QUESTIONS
  const existing = readLatestTags({ root });          // throws CORRUPT_TAGS
  let candidates = open.filter((q) => force || !existing.has(q.id));
  if (Number.isFinite(limit)) candidates = candidates.slice(0, Math.max(0, limit));

  const finish = (partial) => ({ ok: true, run_id, ...partial });

  if (candidates.length === 0) {
    const logRow = { run_id, started_at, n_open: open.length, n_tagged: 0, n_skipped: 0, n_promoted: 0, model_ok: true, ms: Date.now() - t0 };
    if (!dryRun) appendValidated(root, LOG_FILE, logRow, validateBoundaryLogRow);
    return finish({ status: 'nothing-to-do', n_open: open.length, n_tagged: 0, n_skipped: 0, n_promoted: 0, tags: [] });
  }

  // M4: probe-false before sampling -> benign skip, exit 0, ZERO writes.
  const modelOk = await probeModel();
  if (!modelOk) {
    return finish({ status: 'skipped', reason: 'MODEL_UNAVAILABLE', n_open: open.length, n_tagged: 0, n_skipped: candidates.length, n_promoted: 0, tags: [] });
  }

  const tagged = [];
  let n_skipped = 0;
  for (const q of candidates) {
    let answers;
    try {
      answers = await sampleAnswers(q, { sampleFn });
    } catch (e) {
      if (e && (e.name === 'EgressError' || e.code === 'EGRESS_REFUSED')) { n_skipped++; continue; }
      // M4: a sample throwing mid-run is a partial failure -> exit 2, zero writes.
      return { ok: false, code: 'MODEL_UNAVAILABLE', reason: `sampling failed for ${q.id}: ${e.message}`, n_open: open.length };
    }
    const { clusters, entropy } = clusterAnswers(answers);
    const tag = tagFor(entropy);
    const row = { qid: q.id, tag, entropy, clusters: clusters.length, n_samples: answers.length, model: OLLAMA_MODEL, sampled_at: new Date().toISOString() };
    const v = validateBoundaryTagRow(row);
    if (!v.ok) return { ok: false, code: 'ROW_INVALID', reason: v.error, n_open: open.length };
    tagged.push(row);
  }

  // Promotion staging (unknown-zone -> E2 proposals). Dedup M5: read existing proposal
  // BODIES for qids; any malformed file -> CORRUPT_PROPOSALS, exit 2, zero writes.
  const staged = [];
  const unknown = tagged.filter((r) => r.tag === 'unknown-zone');
  if (unknown.length) {
    const seen = readProposalQids({ root }); // throws CORRUPT_PROPOSALS
    const now = Date.now();
    for (const r of unknown) {
      if (seen.has(r.qid)) continue;
      const prev = existing.get(r.qid);
      if (prev && prev.tag === 'unknown-zone' && now - Date.parse(prev.sampled_at) < PROMOTE_DEDUP_DAYS * 864e5) continue;
      const created_at = new Date().toISOString();
      const sha16 = createHash('sha256').update(`${r.qid}|${created_at}`).digest('hex').slice(0, 16); // A3
      const proposal = { kind: 'boundary-unknown-promotion', qid: r.qid, entropy: r.entropy, tag: r.tag, basis: 'boundary-probe', status: 'proposed', created_at };
      const v = validateBoundaryProposalRow(proposal);
      if (!v.ok) return { ok: false, code: 'ROW_INVALID', reason: v.error, n_open: open.length };
      staged.push({ filename: `boundary-${r.qid}-${sha16}.json`, proposal });
    }
  }

  if (dryRun) {
    return finish({ status: 'dry-run', n_open: open.length, n_tagged: tagged.length, n_skipped, n_promoted: staged.length, tags: tagged.map((r) => ({ qid: r.qid, tag: r.tag, entropy: r.entropy })) });
  }

  // Write order: proposals -> tags -> log (convergent on crash; dedup replays safely).
  const propDir = join(root, PROPOSALS_DIR);
  mkdirSync(propDir, { recursive: true });
  for (const s of staged) writeFileSync(join(propDir, s.filename), JSON.stringify(s.proposal, null, 2) + '\n');
  for (const r of tagged) appendValidated(root, TAGS_FILE, r, validateBoundaryTagRow);
  appendValidated(root, LOG_FILE, { run_id, started_at, n_open: open.length, n_tagged: tagged.length, n_skipped, n_promoted: staged.length, model_ok: true, ms: Date.now() - t0 }, validateBoundaryLogRow);
  return finish({ status: 'ok', n_open: open.length, n_tagged: tagged.length, n_skipped, n_promoted: staged.length, tags: tagged.map((r) => ({ qid: r.qid, tag: r.tag, entropy: r.entropy })) });
}

function appendValidated(root, rel, row, validator) {
  const v = validator(row);
  if (!v.ok) refuse('ROW_INVALID', v.error);
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(row) + '\n');
}

// M5: dedup by reading proposal bodies (never filenames). Malformed -> CORRUPT_PROPOSALS.
export function readProposalQids({ root }) {
  const dir = join(root, PROPOSALS_DIR);
  const qids = new Set();
  if (!existsSync(dir)) return qids;
  for (const f of readdirSync(dir).sort()) {
    if (!f.startsWith('boundary-') || !f.endsWith('.json')) continue;
    const p = join(dir, f);
    let obj;
    try { obj = JSON.parse(readFileSync(p, 'utf8')); } catch { refuse('CORRUPT_PROPOSALS', `unparseable proposal ${f}`); }
    if (!obj || typeof obj.qid !== 'string' || !QID_RE.test(obj.qid)) refuse('CORRUPT_PROPOSALS', `proposal ${f} missing qid`);
    qids.add(obj.qid);
  }
  return qids;
}

// ---------- CLI ----------
export function parseArgs(argv) {
  const o = { json: false, limit: Infinity, force: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--force') o.force = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--limit') { const n = Number(argv[++i]); if (!Number.isInteger(n) || n < 0) return { error: '--limit needs a non-negative integer' }; o.limit = n; }
    else return { error: `unknown arg "${a}"` };
  }
  return o;
}

export async function runProbe(opts) {
  const root = opts.root || process.env.BRAIN_ROOT || join(dirname(new URL(import.meta.url).pathname), '..');
  try {
    const r = await probeQuestions({ root, limit: opts.limit, force: opts.force, dryRun: opts.dryRun });
    if (!r.ok) return { exitCode: EXIT_REFUSED, output: r, text: `boundary-probe: ${r.code}: ${r.reason}` };
    return { exitCode: EXIT_OK, output: r, text: renderText(r) };
  } catch (e) {
    const code = e && e.code ? e.code : 'FAILED';
    return { exitCode: EXIT_REFUSED, output: { ok: false, code, reason: e.message }, text: `boundary-probe: ${code}: ${e.message}` };
  }
}

function renderText(r) {
  const lines = [`boundary-probe: ${r.status} (open=${r.n_open} tagged=${r.n_tagged} skipped=${r.n_skipped} promoted=${r.n_promoted})`];
  for (const t of r.tags || []) lines.push(`  ${t.qid}  ${t.tag}  H=${t.entropy.toFixed(3)}`);
  return lines.join('\n');
}
export function renderJson(r) { return JSON.stringify(r, null, 2); }
export const BOUNDARY_PROBE_USAGE = 'usage: brain boundary-probe [--json] [--limit N] [--force] [--dry-run]';
