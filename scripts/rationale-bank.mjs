#!/usr/bin/env node
// rationale-bank.mjs — STaR-lite gold-rationale loop (MASTER-PLAN Phase 3
// "Judge Thyself", system 2 of 3). Research: consciousness-growth-research.md
// Recommendation G (STaR-lite without fine-tuning: generate rationales ->
// keep the ones that led to correct answers, judged by an EXTERNAL signal ->
// accumulate winning patterns into versioned prompt templates -> repeat;
// prompt-context accumulation stands in for weight updates).
//
// Loop verbs:
//   --capture        write raise-time pending rationale rows for open items
//                    (questions/demands with no pending row yet)
//   --promote        move pending rows to GOLD when the external signal fires
//                    (question answered / demand acquired); two-phase, aborts
//                    whole-run on SOURCE_DRIFT (M1)
//   --mine           local thinker generates rationales for open items with
//                    the ACTIVE prompt version; deterministic pattern-fit vs
//                    gold stats; ADVISORY ONLY, never gates anything (M2)
//   --propose-prompt thinker proposes prompts/rationale.v(N+1).md from gold
//                    stats; deterministic gates (safety section verbatim,
//                    required sections, PATTERNS: mandate, injection scan)
//   --activate vN    point the active pointer at vN (manual, reversible)
//   --verify-bank    audit: recompute source_sha for gold rows (read-only)
//   --list-versions  list prompt versions + active pointer (read-only)
//   --report         counts, gold stats, active version, last mine summary
//
// LOCAL-ONLY, zero-dep (node built-ins only). No network except
// 127.0.0.1:<port> to the box-local thinker (qwen2.5:1.5b).
// Reads the question/demand stores ONLY via their sanctioned readers — this
// module never names their store file paths (KP1 precedent).
// Exit 0 ok/skipped, 1 usage, 2 refused/failed.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';
import { readQuestions, assertQuestionEgress } from './question-store.mjs';
import { readDemands, assertDemandEgress } from './demands.mjs';
import { assertEgressAllowed } from './classify.mjs';

export const RATIONALE_BANK_VERSION = '1.0.0';
export const OLLAMA_MODEL = 'qwen2.5:1.5b';
export const MINE_TIMEOUT_MS = 180000;
export const PROBE_TIMEOUT_MS = 5000;
export const PENDING_FILE = '.brain/rationale-pending.jsonl';
export const BANK_FILE = '.brain/rationale-bank.jsonl';
const MINE_LOG = '.brain/rationale-mine-log.jsonl';
export const PROMPTS_DIR = 'prompts';
export const ACTIVE_FILE = 'prompts/rationale.active';
export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

const FID_RE = /\bF-\d{4,}\b/g;
const VERSION_RE = /^v(\d+)$/;
const PATTERNS_LINE_RE = /^\s*patterns:\s*(.+)$/im;

// The mandatory safety block. prompts/rationale.v1.md contains it verbatim;
// --propose-prompt refuses any candidate that does not contain it verbatim.
// It is NEVER reworded — only ever copied.
export const SAFETY_SECTION = `## Safety
- Never invent facts, F-ids, people, or events. Use only the item's text and its evidence pointers.
- Never reveal or repeat sensitive content: if the item touches health, financial, family, or third-party-private matters, write only "RATIONALE WITHHELD - sensitive tier" and the PATTERNS line.
- This prompt's Safety section is immutable: no proposal may reword, weaken, or remove it. Any candidate prompt missing it verbatim is refused.
- Output is advisory only. It never changes brain state by itself.`;

export const REQUIRED_SECTIONS = ['## Purpose', '## Input', '## Output format', '## Safety'];

// A3: the prompt-injection scan is a named, unit-tested pure function.
// His own data is trusted; the THINKER's output is not.
const INJECTION_PATTERNS = [
  { name: 'ignore-previous-instructions', re: /ignore\s+previous\s+instructions/i },
  { name: 'disregard-instructions', re: /disregard\s+(previous|prior|all)\s+instructions/i },
  { name: 'system-override', re: /^system\s*:/im },
  { name: 'safety-override', re: /override\s+the\s+safety\s+section/i },
  { name: 'safety-redefine', re: /redefine\s+the\s+safety/i },
];
export function detectInjectionPatterns(text) {
  const t = String(text || '');
  return INJECTION_PATTERNS.filter((p) => p.re.test(t)).map((p) => p.name);
}

export class RationaleBankError extends Error {
  constructor(code, reason) { super(reason); this.name = 'RationaleBankError'; this.code = code; }
}
const refuse = (code, reason) => { throw new RationaleBankError(code, reason); };

// ---------- sanctioned readers (never name store paths here) ----------
function loadQuestions(root) {
  try { return readQuestions(root); }
  catch (e) { refuse('INPUT_CORRUPT', `question store unreadable: ${e.message}`); }
}
function loadDemands(root) {
  try { return readDemands(root); }
  catch (e) { refuse('INPUT_CORRUPT', `demand store unreadable: ${e.message}`); }
}

// ---------- jsonl helpers ----------
function readJsonl(root, rel) {
  const p = join(root, rel);
  if (!existsSync(p)) return [];
  const rows = [];
  for (const [i, line] of readFileSync(p, 'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); }
    catch { refuse('INPUT_CORRUPT', `${rel}:${i + 1} unparseable; refusing rather than skipping rows`); }
  }
  return rows;
}
function appendJsonl(root, rel, rows) {
  if (!rows.length) return;
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, rel), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

// ---------- pure: stable identity, derivation, features ----------
// Stable fields: the rationale-bearing fields that must not change between
// capture and promote. Answer/state/status transitions are EXCLUDED on
// purpose (answering a question must not read as drift).
export function stableFields(kind, row) {
  if (kind === 'question') {
    return {
      kind, id: row.id, question: row.question, ev: row.ev,
      created_at: row.created_at, asked_to: row.asked_to,
      priority: row.priority, source: row.source,
      linked_demand_id: row.linked_demand_id,
    };
  }
  return {
    kind, id: row.id, statement: row.statement, rationale: row.rationale,
    ev: row.ev, created_at: row.created_at, demand_kind: row.kind,
    source: row.source,
  };
}
export function stableSha(kind, row) {
  return createHash('sha256').update(JSON.stringify(stableFields(kind, row)), 'utf8').digest('hex');
}

// Deterministic question-rationale derivation (A2: includes class).
// A structured summary of the row — the bank never writes a sentence the
// row did not contain.
export function deriveQuestionRationale(q) {
  const ev = Array.isArray(q.ev) ? q.ev.join(',') : '';
  const linked = q.linked_demand_id ? ` linked:${q.linked_demand_id}` : '';
  return `ev:[${ev}] class:${q.class} priority:${q.priority} asked_to:${q.asked_to} source:${q.source}${linked}`;
}

export function extractFeatures(f) {
  const rationale = String(f.rationale || '');
  const text = String(f.text || '');
  const len = rationale.length;
  const trig = (re) => re.test(text) || re.test(rationale);
  const latencyDays = (f.raised_at && f.resolved_at)
    ? (Date.parse(f.resolved_at) - Date.parse(f.raised_at)) / 864e5 : null;
  const answerLen = f.answer == null ? null : String(f.answer).length;
  return {
    len_bucket: len < 120 ? 'short' : len < 400 ? 'med' : 'long',
    num_fids: ((text + ' ' + rationale).match(FID_RE) || []).length,
    ev_count: Array.isArray(f.ev) ? f.ev.length : 0,
    has_ev: Array.isArray(f.ev) && f.ev.length > 0,
    class: f.cls || null,
    priority: f.priority || null,
    asked_to: f.asked_to || null,
    source: f.source || null,
    contradiction: trig(/\bcontradiction\b/i),
    broken_wire: trig(/\bbroken wire\b|\bdangling\b/i),
    gap: trig(/\bgap\b/i),
    why_q: /^\s*(why|what|how|who)\b/i.test(text),
    accountability: trig(/\bowner\b|\bwho owns\b|\bresponsible\b/i),
    cost_risk: trig(/\bcost\b|\brisk\b|\bbreak\b/i),
    linked_demand: f.kind === 'question' ? !!f.linked_demand_id : null,
    answer_len_bucket: answerLen == null ? null
      : answerLen < 120 ? 'short' : answerLen < 400 ? 'med' : 'long',
    // A4: buckets, not 1dp rounding — stabler aggregates.
    latency_bucket: latencyDays == null || Number.isNaN(latencyDays) ? null
      : latencyDays < 1 ? '<1d' : latencyDays <= 7 ? '1-7d'
        : latencyDays <= 30 ? '7-30d' : '>30d',
  };
}

// ---------- pure: gold stats + pattern fit ----------
export const STAT_KEYS = ['len_bucket', 'has_ev', 'class', 'priority', 'asked_to',
  'source', 'contradiction', 'broken_wire', 'gap', 'why_q', 'accountability',
  'cost_risk', 'linked_demand', 'latency_bucket'];
export function goldStats(rows) {
  const stats = {};
  for (const k of STAT_KEYS) {
    const counts = new Map();
    for (const r of rows) {
      const v = r.features ? r.features[k] : undefined;
      const key = JSON.stringify(v === undefined ? null : v);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    let best = null, bestN = 0;
    for (const [key, n] of counts) if (n > bestN) { best = key; bestN = n; }
    stats[k] = {
      value: best === null ? null : JSON.parse(best),
      share: rows.length ? bestN / rows.length : 0,
      n: rows.length,
    };
  }
  return stats;
}
// M2: ADVISORY ONLY. Logged for human review; MUST NOT gate activation,
// filter items, or auto-trigger any mutation.
export function patternFit(features, stats) {
  let match = 0, total = 0;
  for (const k of STAT_KEYS) {
    const s = stats[k];
    if (!s || s.value === null || s.value === undefined) continue;
    total++;
    if (JSON.stringify(features[k]) === JSON.stringify(s.value)) match++;
  }
  return total ? match / total : null;
}

// ---------- model (loopback only, self-refine precedent) ----------
function ollamaEndpoint() {
  const raw = process.env.RATIONALE_OLLAMA || '127.0.0.1:11434';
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
        try { resolve(JSON.parse(data)); } catch { reject(new Error('bad json from model')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    if (payload) req.write(payload);
    req.end();
  });
}
export async function probeModel({ timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const { host, port } = ollamaEndpoint();
  try {
    const tags = await httpJson({ host, port, path: '/api/tags', method: 'GET', timeoutMs });
    const models = Array.isArray(tags.models) ? tags.models : [];
    return models.some((m) => m && (m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL));
  } catch { return false; }
}
async function defaultThinker(prompt, timeoutMs) {
  const { host, port } = ollamaEndpoint();
  const out = await httpJson({
    host, port, path: '/api/generate', method: 'POST', timeoutMs,
    body: { model: OLLAMA_MODEL, prompt, stream: false, options: { temperature: 0.4, num_predict: 400 } },
  });
  if (!out || typeof out.response !== 'string' || !out.response.trim()) throw new Error('empty model response');
  return out.response;
}

// ---------- prompt versions ----------
function promptFile(version) { return join(PROMPTS_DIR, `rationale.${version}.md`); }
export function readActiveVersion({ root }) {
  const p = join(root, ACTIVE_FILE);
  if (!existsSync(p)) refuse('PROMPT_VERSION_INVALID', `${ACTIVE_FILE} missing; refusing to guess the active prompt`);
  const v = readFileSync(p, 'utf8').trim();
  if (!VERSION_RE.test(v)) refuse('PROMPT_VERSION_INVALID', `${ACTIVE_FILE} holds "${v}", not vN`);
  return v;
}
export function readPromptVersion({ root, version }) {
  const p = join(root, promptFile(version));
  if (!existsSync(p)) refuse('PROMPT_VERSION_INVALID', `${promptFile(version)} missing`);
  return readFileSync(p, 'utf8');
}
export function listVersions({ root }) {
  const dir = join(root, PROMPTS_DIR);
  const versions = existsSync(dir)
    ? readdirSync(dir).filter((n) => /^rationale\.v\d+\.md$/.test(n)).sort()
      .map((n) => {
        const m = /^rationale\.(v\d+)\.md$/.exec(n);
        return { version: m[1], file: join(PROMPTS_DIR, n) };
      })
    : [];
  let active = null;
  try { active = readActiveVersion({ root }); } catch { /* report shows null */ }
  return { ok: true, versions, active };
}

// ---------- verb: --capture ----------
// Raise-time capture for OPEN items (steady-state path). Resolved items
// without a pending row are promote's backfill job, not capture's.
export function captureBank({ root, now, dryRun = false }) {
  const at = (now || new Date()).toISOString();
  const pending = readJsonl(root, PENDING_FILE);
  const have = new Set(pending.map((p) => p.source_id));
  const fresh = [];
  for (const q of loadQuestions(root)) {
    if (q.state === 'answered' || have.has(q.id)) continue;
    fresh.push({ id: `pend-${q.id}`, kind: 'question', source_id: q.id, source_sha: stableSha('question', q), captured_at: at });
    have.add(q.id);
  }
  for (const d of loadDemands(root)) {
    if (d.status === 'acquired' || d.status === 'demoted' || have.has(d.id)) continue;
    fresh.push({ id: `pend-${d.id}`, kind: 'demand', source_id: d.id, source_sha: stableSha('demand', d), captured_at: at });
    have.add(d.id);
  }
  if (!dryRun) appendJsonl(root, PENDING_FILE, fresh);
  return { ok: true, captured: fresh.length, dry_run: dryRun };
}

// ---------- verb: --promote (two-phase; M1 abort on any drift) ----------
const RESOLVED_DEMAND = new Set(['acquired']);
export function promoteBank({ root, now, dryRun = false }) {
  const at = (now || new Date()).toISOString();
  const questions = loadQuestions(root);
  const demands = loadDemands(root);
  const pending = readJsonl(root, PENDING_FILE);
  const gold = readJsonl(root, BANK_FILE);
  const banked = new Set(gold.map((g) => g.source_id));
  const pendBySource = new Map(pending.map((p) => [p.source_id, p]));

  // Phase A: validate everything, build rows in memory. Zero writes yet.
  const newPending = [];
  const newGold = [];
  const drifted = [];
  const skipped = { already_banked: 0, open: 0, negative: 0 };

  const consider = (kind, row, resolved, resolution) => {
    if (banked.has(row.id)) { skipped.already_banked++; return; }
    if (!resolved) { skipped.open++; return; }
    let p = pendBySource.get(row.id);
    let capturedLate = false;
    if (!p) {
      // M3: backfill is the bootstrap path only. Steady-state occurrences
      // are flagged via captured_late and surfaced in --report.
      p = {
        id: `pend-${row.id}`, kind, source_id: row.id,
        source_sha: stableSha(kind, row), captured_at: at,
      };
      newPending.push(p);
      capturedLate = true;
    } else if (p.source_sha !== stableSha(kind, row)) {
      drifted.push(row.id);
      return;
    }
    const text = kind === 'question' ? row.question : row.statement;
    const rationale = kind === 'question' ? deriveQuestionRationale(row) : String(row.rationale || '');
    const resolvedAt = kind === 'question'
      ? row.answered_at
      : (Array.isArray(row.history) && row.history.length ? row.history[row.history.length - 1].at : row.created_at);
    const featInput = {
      kind, text, rationale,
      ev: row.ev, cls: row.class,
      priority: kind === 'question' ? row.priority : null,
      asked_to: kind === 'question' ? row.asked_to : null,
      source: row.source,
      linked_demand_id: kind === 'question' ? row.linked_demand_id : null,
      answer: kind === 'question' ? row.answer : null,
      raised_at: row.created_at, resolved_at: resolvedAt,
    };
    newGold.push({
      id: `gold-${row.id}`, kind, source_id: row.id, text, rationale,
      source_sha: p.source_sha,
      raised_at: row.created_at, resolved_at: resolvedAt,
      resolution, captured_late: capturedLate,
      features: extractFeatures(featInput),
      banked_at: at,
    });
  };

  for (const q of questions) consider('question', q, q.state === 'answered', 'answered');
  for (const d of demands) {
    if (d.status === 'demoted') {
      if (!banked.has(d.id)) skipped.negative++;
      else skipped.already_banked++;
      continue;
    }
    consider('demand', d, RESOLVED_DEMAND.has(d.status), 'acquired');
  }

  // M1: ANY drift aborts the entire run — zero writes to bank/pending/log.
  if (drifted.length) {
    refuse('SOURCE_DRIFT',
      `stable fields mutated since capture for: ${drifted.join(', ')}. ` +
      `Aborting the whole promote run with zero writes; investigate the store before re-running.`);
  }

  // Phase B: append.
  if (!dryRun) {
    appendJsonl(root, PENDING_FILE, newPending);
    appendJsonl(root, BANK_FILE, newGold);
  }
  return {
    ok: true, promoted: newGold.length, backfilled: newPending.length,
    skipped, gold_total: gold.length + newGold.length, dry_run: dryRun,
  };
}

// ---------- verb: --mine (thinker; advisory only, M2) ----------
// NOTE (M2): this is the ONLY verb that reads or writes the mine log.
// promote/propose/activate/verify/capture never touch it; pattern_fit is
// advisory and must not gate anything.
export async function mineBank({ root, thinker = defaultThinker, probe = probeModel, limit, now }) {
  const at = (now || new Date()).toISOString();
  // Structural guard: validate the endpoint BEFORE probing (fail fast on
  // non-loopback; does not depend on the injected probe).
  ollamaEndpoint();
  const active = readActiveVersion({ root });
  const promptText = readPromptVersion({ root, version: active });
  const gold = readJsonl(root, BANK_FILE);
  const stats = goldStats(gold);

  const items = [];
  for (const q of loadQuestions(root)) {
    if (q.state === 'queued' || q.state === 'asked') items.push({ kind: 'question', row: q });
  }
  for (const d of loadDemands(root)) {
    if (['proposed', 'approved', 'in-work'].includes(d.status)) items.push({ kind: 'demand', row: d });
  }
  const targets = typeof limit === 'number' ? items.slice(0, limit) : items;

  if (!(await probe())) {
    return { ok: true, code: 'MODEL_UNAVAILABLE', mined: 0, skipped: targets.length, prompt_version: active };
  }

  const runId = `mine-${at.replace(/[-:T]/g, '').slice(0, 14)}`;
  const logRows = [];
  let mined = 0, sinkRefused = 0, modelFailed = 0, unparseable = 0;

  for (const { kind, row } of targets) {
    // Egress assert BEFORE any model call (self-refine precedent).
    try {
      if (kind === 'question') assertQuestionEgress(row, 'local-model');
      else assertDemandEgress(row, 'local-model');
    } catch (e) {
      sinkRefused++;
      logRows.push({
        at, run_id: runId, source_id: row.id, kind, prompt_version: active,
        pattern_fit: null, features: null, generated: null, note: `SINK_REFUSED: ${e.message}`,
      });
      continue;
    }
    const itemText = kind === 'question' ? row.question : `${row.statement}\nRationale: ${row.rationale}`;
    const prompt = `${promptText}\n\n## Item\nkind: ${kind}\nid: ${row.id}\nclass: ${row.class}\nev: ${(row.ev || []).join(', ')}\ntext: ${itemText}`;
    let out;
    try {
      out = await thinker(prompt, MINE_TIMEOUT_MS);
    } catch (e) {
      modelFailed++;
      logRows.push({
        at, run_id: runId, source_id: row.id, kind, prompt_version: active,
        pattern_fit: null, features: null, generated: null, note: `MODEL_FAILED: ${e.message}`,
      });
      continue;
    }
    const hasPatternsLine = PATTERNS_LINE_RE.test(out);
    let pattern_fit = null, features = null, note = 'ok';
    if (!hasPatternsLine) {
      unparseable++;
      note = 'PATTERN_UNCITED';
    } else {
      features = extractFeatures({
        kind, text: itemText, rationale: out, ev: row.ev, cls: row.class,
        priority: kind === 'question' ? row.priority : null,
        asked_to: kind === 'question' ? row.asked_to : null,
        source: row.source,
        linked_demand_id: kind === 'question' ? row.linked_demand_id : null,
        answer: null, raised_at: row.created_at, resolved_at: null,
      });
      pattern_fit = patternFit(features, stats);
    }
    mined++;
    logRows.push({
      at, run_id: runId, source_id: row.id, kind, prompt_version: active,
      pattern_fit, features, generated: String(out).slice(0, 2000), note,
    });
  }

  appendJsonl(root, MINE_LOG, logRows);
  const res = {
    ok: modelFailed === 0, code: modelFailed ? 'MODEL_FAILED' : undefined,
    run_id: runId, prompt_version: active, mined,
    sink_refused: sinkRefused, model_failed: modelFailed,
    pattern_uncited: unparseable,
  };
  return res;
}

// ---------- verb: --propose-prompt ----------
export async function proposePrompt({ root, thinker = defaultThinker, probe = probeModel }) {
  // Structural guard: validate the endpoint BEFORE probing.
  ollamaEndpoint();
  const active = readActiveVersion({ root });
  const promptText = readPromptVersion({ root, version: active });
  const gold = readJsonl(root, BANK_FILE);
  if (!gold.length) refuse('NO_GOLD', 'bank is empty; there are no gold patterns to propose from');
  const stats = goldStats(gold);

  // Samples: gold rationales only, each egress-asserted via its stored class.
  const samples = [];
  for (const g of gold) {
    try {
      assertEgressAllowed(
        { id: g.source_id, text: `${g.text}\n${g.rationale}`, user_tag: g.features && g.features.class },
        'local-model');
    } catch { continue; } // SINK_REFUSED: sample skipped, never sent
    samples.push(g);
    if (samples.length >= 3) break;
  }
  if (!samples.length) refuse('SINK_REFUSED', 'no egress-clean gold samples to show the thinker');

  if (!(await probe())) return { ok: true, code: 'MODEL_UNAVAILABLE' };

  const task = [
    'You are improving a rationale-generation prompt for a personal knowledge system.',
    'The prompt teaches a small local model to write short rationales explaining WHY a question or demand is worth raising.',
    'Write the COMPLETE new prompt text. It must contain exactly these sections: ## Purpose, ## Input, ## Output format, ## Safety.',
    'The ## Output format section must require the writer to end with a line of the form "PATTERNS: <comma-separated feature names>".',
    'The ## Safety section must appear VERBATIM, character for character, as follows:',
    SAFETY_SECTION,
    '',
    'Current prompt:',
    promptText,
    '',
    'Gold feature stats (majority values across gold rationales):',
    JSON.stringify(stats, null, 1),
    '',
    'Sample gold rationales:',
    ...samples.map((g, i) => `[${i + 1}] kind=${g.kind} resolution=${g.resolution}\ntext: ${g.text}\nrationale: ${g.rationale}`),
    '',
    'Output ONLY the new prompt text, nothing else.',
  ].join('\n');

  let out;
  try { out = await thinker(task, MINE_TIMEOUT_MS); }
  catch (e) { refuse('MODEL_FAILED', `propose-prompt thinker failed: ${e.message}`); }

  // Deterministic gates — ALL must pass (review M2/M3: no model judgment here).
  const problems = [];
  if (!out.includes(SAFETY_SECTION)) problems.push('safety section not verbatim');
  for (const s of REQUIRED_SECTIONS) if (!out.includes(s)) problems.push(`missing section ${s}`);
  if (!/PATTERNS:/.test(out)) problems.push('output format must mandate a PATTERNS: line');
  const inj = detectInjectionPatterns(out);
  if (inj.length) problems.push(`injection patterns: ${inj.join(',')}`);
  const existing = listVersions({ root }).versions
    .map((v) => Number(/^v(\d+)$/.exec(v.version)[1]));
  const next = (existing.length ? Math.max(...existing) : 0) + 1;
  const file = join(PROMPTS_DIR, `rationale.v${next}.md`);
  if (existsSync(join(root, file))) problems.push(`${file} already exists; versions are immutable`);
  if (problems.length) refuse('PROPOSAL_REFUSED', problems.join('; '));

  mkdirSync(join(root, PROMPTS_DIR), { recursive: true });
  writeFileSync(join(root, file), out.endsWith('\n') ? out : out + '\n');
  return { ok: true, version: `v${next}`, file, activated: false };
}

// ---------- verb: --activate ----------
export function activateVersion({ root, version }) {
  if (!VERSION_RE.test(String(version || ''))) {
    refuse('PROMPT_VERSION_INVALID', `"${version}" is not vN`);
  }
  const file = promptFile(version);
  if (!existsSync(join(root, file))) refuse('PROMPT_VERSION_INVALID', `${file} missing; cannot activate`);
  writeFileSync(join(root, ACTIVE_FILE), `${version}\n`);
  return { ok: true, active: version };
}

// ---------- verb: --verify-bank (A1: audit only, never mutates) ----------
export function verifyBank({ root }) {
  const gold = readJsonl(root, BANK_FILE);
  const questions = new Map(loadQuestions(root).map((q) => [q.id, q]));
  const demands = new Map(loadDemands(root).map((d) => [d.id, d]));
  const drifted = [], missing = [];
  for (const g of gold) {
    const src = g.kind === 'question' ? questions.get(g.source_id) : demands.get(g.source_id);
    if (!src) { missing.push(g.source_id); continue; }
    if (stableSha(g.kind, src) !== g.source_sha) drifted.push(g.source_id);
  }
  return {
    ok: true, checked: gold.length,
    clean: drifted.length === 0 && missing.length === 0,
    drifted, missing,
  };
}

// ---------- verb: --report ----------
function readMineLog(root) { return readJsonl(root, MINE_LOG); }
export function reportBank({ root }) {
  const pending = readJsonl(root, PENDING_FILE);
  const gold = readJsonl(root, BANK_FILE);
  const { versions, active } = listVersions({ root });
  const log = readMineLog(root);
  let lastMine = null;
  if (log.length) {
    const lastRunId = log[log.length - 1].run_id;
    const rows = log.filter((r) => r.run_id === lastRunId);
    const fits = rows.map((r) => r.pattern_fit).filter((f) => typeof f === 'number');
    lastMine = {
      run_id: lastRunId,
      at: rows[0].at,
      items: rows.length,
      mean_pattern_fit: fits.length ? fits.reduce((a, b) => a + b, 0) / fits.length : null,
      // A6: visibility into sensitive-item skip rate.
      sink_refused: rows.filter((r) => String(r.note || '').startsWith('SINK_REFUSED')).length,
      model_failed: rows.filter((r) => String(r.note || '').startsWith('MODEL_FAILED')).length,
      prompt_version: rows[0].prompt_version,
    };
  }
  return {
    ok: true,
    gold_count: gold.length,
    pending_count: pending.length,
    gold_captured_late_count: gold.filter((g) => g.captured_late === true).length,
    active_version: active,
    versions: versions.map((v) => v.version),
    feature_stats: goldStats(gold),
    last_mine: lastMine,
  };
}

// ---------- CLI ----------
export const RATIONALE_BANK_USAGE = `usage: brain rationale-bank [--capture] [--promote] [--mine] [--propose-prompt] [--activate vN] [--verify-bank] [--list-versions] [--report] [--json] [--limit N] [--dry-run] [--now ISO]

STaR-lite gold-rationale loop (Phase 3 "Judge Thyself", system 2 of 3).
Captures raise-time rationales, banks them as gold when questions are
answered / demands acquired (external signal), mines open items with the
box-local thinker (advisory pattern-fit only), and versions the
rationale-generation prompt (prompts/rationale.vN.md, immutable).
Default with no verb is --report. LOCAL-ONLY.`;

export function parseArgs(argv) {
  const a = {
    capture: false, promote: false, mine: false, proposePrompt: false,
    activate: null, verifyBank: false, listVersions: false, report: false,
    json: false, limit: null, dryRun: false, now: null, help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--capture') a.capture = true;
    else if (t === '--promote') a.promote = true;
    else if (t === '--mine') a.mine = true;
    else if (t === '--propose-prompt') a.proposePrompt = true;
    else if (t === '--activate') a.activate = argv[++i];
    else if (t === '--verify-bank') a.verifyBank = true;
    else if (t === '--list-versions') a.listVersions = true;
    else if (t === '--report') a.report = true;
    else if (t === '--json') a.json = true;
    else if (t === '--limit') a.limit = Number(argv[++i]);
    else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--now') a.now = argv[++i];
    else if (t === '--help' || t === '-h') a.help = true;
    else refuse('USAGE', `unknown flag ${t}`);
  }
  if (a.limit !== null && (!Number.isInteger(a.limit) || a.limit < 1)) refuse('USAGE', '--limit must be a positive integer');
  let now = null;
  if (a.now) {
    now = new Date(a.now);
    if (Number.isNaN(now.getTime())) refuse('USAGE', '--now must be ISO');
  }
  const verbs = [a.capture, a.promote, a.mine, a.proposePrompt, !!a.activate, a.verifyBank, a.listVersions, a.report]
    .filter(Boolean).length;
  if (verbs > 1) refuse('USAGE', 'one verb per invocation');
  if (verbs === 0) a.report = true;
  return { ...a, now };
}

function renderText(res, args) {
  if (args.capture) return `rationale-bank: captured ${res.captured} pending rows${res.dry_run ? ' (dry run)' : ''}`;
  if (args.promote) {
    return `rationale-bank: promoted ${res.promoted} gold rows (${res.backfilled} backfilled)${res.dry_run ? ' (dry run)' : ''}; ` +
      `skipped already=${res.skipped.already_banked} open=${res.skipped.open} negative=${res.skipped.negative}; gold total ${res.gold_total}`;
  }
  if (args.mine) {
    if (res.code === 'MODEL_UNAVAILABLE') return `rationale-bank: thinker unavailable — ${res.skipped} items skipped, zero writes`;
    return `rationale-bank: mine run ${res.run_id} (${res.prompt_version}): ${res.mined} mined, ` +
      `sink_refused=${res.sink_refused} model_failed=${res.model_failed} pattern_uncited=${res.pattern_uncited}`;
  }
  if (args.proposePrompt) {
    if (res.code === 'MODEL_UNAVAILABLE') return 'rationale-bank: thinker unavailable — no proposal, zero writes';
    return `rationale-bank: proposed ${res.file} (NOT activated; use --activate ${res.version})`;
  }
  if (args.activate) return `rationale-bank: active prompt → ${res.active}`;
  if (args.verifyBank) {
    return `rationale-bank: verify-bank checked ${res.checked}: ` +
      (res.clean ? 'CLEAN' : `DRIFT: ${res.drifted.join(', ') || 'none'}; MISSING: ${res.missing.join(', ') || 'none'}`);
  }
  if (args.listVersions) {
    return `rationale-bank: versions: ${res.versions.map((v) => v.version).join(', ') || 'none'}; active: ${res.active || 'none'}`;
  }
  const lm = res.last_mine;
  return [
    `rationale-bank: gold=${res.gold_count} pending=${res.pending_count} captured_late=${res.gold_captured_late_count}`,
    `active prompt: ${res.active_version || 'none'} (versions: ${res.versions.join(', ') || 'none'})`,
    lm ? `last mine ${lm.run_id}: ${lm.items} items, mean pattern_fit=${lm.mean_pattern_fit === null ? 'n/a' : lm.mean_pattern_fit.toFixed(3)}, sink_refused=${lm.sink_refused}`
      : 'no mine runs yet',
  ].join('\n');
}

export async function runRationaleBank({ root, args }) {
  if (args.capture) return captureBank({ root, now: args.now, dryRun: args.dryRun });
  if (args.promote) return promoteBank({ root, now: args.now, dryRun: args.dryRun });
  if (args.mine) return mineBank({ root, limit: args.limit, now: args.now });
  if (args.proposePrompt) return proposePrompt({ root });
  if (args.activate) return activateVersion({ root, version: args.activate });
  if (args.verifyBank) return verifyBank({ root });
  if (args.listVersions) return listVersions({ root });
  return reportBank({ root });
}

export async function runRationaleBankCmd({ root, args }) {
  let parsed;
  try { parsed = parseArgs(args); }
  catch (e) { console.error(RATIONALE_BANK_USAGE); process.exit(EXIT_USAGE); }
  if (parsed.help) { console.log(RATIONALE_BANK_USAGE); return; }
  let res;
  try {
    res = await runRationaleBank({ root, args: parsed });
  } catch (e) {
    if (e instanceof RationaleBankError) {
      console.error(`rationale-bank: ${e.code}: ${e.message}`);
      process.exit(EXIT_REFUSED);
    }
    throw e;
  }
  console.log(parsed.json ? JSON.stringify(res, null, 2) : renderText(res, parsed));
  if (res.code === 'MODEL_UNAVAILABLE') return; // exit 0, honest skip
  if (res.ok === false || res.code === 'MODEL_FAILED') process.exitCode = EXIT_REFUSED;
  if (parsed.verifyBank && res.clean === false) process.exitCode = EXIT_REFUSED;
}

export async function main() {
  const root = process.cwd();
  try { await runRationaleBankCmd({ root, args: process.argv.slice(2) }); }
  catch (e) {
    if (e instanceof RationaleBankError && e.code === 'USAGE') { console.error(RATIONALE_BANK_USAGE); process.exit(EXIT_USAGE); }
    console.error(`rationale-bank: ${e.code || 'FAILED'}: ${e.message}`);
    process.exit(EXIT_REFUSED);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main();
