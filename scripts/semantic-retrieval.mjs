#!/usr/bin/env node
// semantic-retrieval — MASTER-PLAN Part 3 item 1 of 6 "Local Semantic Retrieval"
// (scene 1: embedding index + cosine top-k engine).
//
// Embeds every fact with all-MiniLM-L6-v2 on the box CPU via the existing
// Ollama (box-local, loopback-only — his fact texts never leave the box;
// the RE privacy rule made mechanical), stores rows in
// .brain/embeddings.jsonl, and serves cosine top-k queries.
// The legacy keyword path (ppr-retrieval/search.mjs) is untouched — the
// plan's "keyword search stays as fallback" holds by construction.
// Scene 2 (separate run): cross-encoder rerank + lookup-skill integration.
//
// LOCAL-ONLY, zero-dep (node built-ins only).
// Writes ONLY .brain/embeddings.jsonl (+ the append-only, capped audit log
// .brain/model-fallback.jsonl when `auto` falls open to the base model).
// NEVER knowledge/, inbox/, portal/. --compare writes nothing at all. No core-think change, no POLICY flag
// (advisory read/query tool, weight 0 — curiosity-ledger precedent).
//
// Exit codes: 0 ok; 2 fail-closed named code (zero writes); 1 usage.
// Usage: brain semantic [--index|--query TEXT|--compare] [--top N] [--json]
//                    [--force] [--limit N] [--rebuild] [--verbose] [--model M]
//
// Echo path (spec echo-path-spec-v1 rev.2): the embedding model is selected by
// BRAIN_EMBED_MODEL=tuned|base|auto (default auto). `tuned` = the fine-tuned
// chunk2 model served by box Ollama as brain-minilm-chunk2; `base` = all-minilm.
// 384-dim spaces are NOT mixable, so every index row carries model+model_sha and
// --query reads only rows of the active model.
import { readFileSync, writeFileSync, appendFileSync, readdirSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname, resolve, extname, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { logDoor } from './door-log.mjs';

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
export const ROOT_DEFAULT = resolve(MODULE_DIR, '..');

export const SEM_MODEL_BASE = 'all-minilm';   // all-MiniLM-L6-v2 via box Ollama
export const SEM_MODEL = SEM_MODEL_BASE;      // scene-1 name, kept for existing importers
export const SEM_MODEL_TUNED_DEFAULT = 'brain-minilm-chunk2'; // chunk2 full fine-tune, GGUF F16 on box Ollama
export const SEM_MODEL_TUNED = SEM_MODEL_TUNED_DEFAULT;
export const tunedModelName = (env = process.env) => (env.BRAIN_EMBED_MODEL_TUNED || '').trim() || SEM_MODEL_TUNED_DEFAULT;
export const EMBED_MODES = ['tuned', 'base', 'auto'];
export const FALLBACK_FILE = '.brain/model-fallback.jsonl';
export const FALLBACK_CAP = 10000;       // M5: FIFO tail on append
export const MODEL_SHA_PREFIX = 26;      // A4: standing 26-char prefix convention
export const COMPARE_FIXTURE = 'test/fixtures/echo-compare-queries.jsonl';
export const COMPARE_MIN_QUERIES = 12;   // M4
export const SEM_DIMS = 384;
export const SEM_BATCH = 32;             // texts per /api/embed request
export const SEM_MAX_CHARS = 2000;       // ~500-token ceiling headroom (M8: 512-token model limit)
export const INDEX_FILE = '.brain/embeddings.jsonl';
export const TEXT_PREVIEW_CHARS = 160;   // text-output truncation (--json returns full text, A10)

export const SEMANTIC_USAGE = `Usage: brain semantic [--index|--query TEXT|--compare] [options]
  --index            embed the whole fact corpus (incremental by (fact, model) + text sha)
  --query TEXT       cosine top-k over the ACTIVE model's index rows (read-only, writes nothing)
  --compare          run the hash-pinned fixture through BOTH models; verdict tuned-wins|base-wins|tie
  --fixture PATH     --compare: fixture path (default ${COMPARE_FIXTURE})
  --model M          tuned|base|auto or an explicit Ollama model name (overrides BRAIN_EMBED_MODEL)
  --top N            results for --query (default 10)
  --force            --index: re-embed everything for the active model (other models' rows untouched)
  --rebuild          --index: skip loading the existing index (recovery path for INDEX_CORRUPT)
  --limit N          --index: first N corpus facts only (testing aid)
  --verbose          list skipped (empty-text) fact ids
  --json             machine-readable output
Env: BRAIN_EMBED_MODEL=tuned|base|auto (default auto; auto fails open to base), BRAIN_EMBED_MODEL_TUNED=<name>
Exit: 0 ok · 1 usage (incl. COMPARE_FIXTURE_CORRUPT / fixture too small) · 2 fail-closed named code (zero writes)`;

class SemError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
function refuse(code, msg) { throw new SemError(code, msg); }

const sha256hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex'); // A4: explicit hex
const q6 = (n) => +n.toFixed(6);

// ---------- embedding transport (box-local Ollama, loopback-only) ----------
// M3: ONLY new URL(url).hostname is tested against the loopback patterns.
export function resolveEmbedUrl(env = process.env) {
  const raw = env.OLLAMA_URL || 'http://127.0.0.1:11434';
  assertLoopbackUrl(raw, { code: 'EMBED_REMOTE_REFUSED' });
  return raw.replace(/\/+$/, '') + '/api/embed'; // M1: singular /api/embed (proven on box ollama 0.40.3)
}

// Loopback assertion, exported for scene-2 lookup (spec M3: one implementation).
// Default (legacy) mode is exactly the scene-1 behaviour. strict:true adds the
// scene-2 hardening: reject userinfo, accept bracketed [::1].
export function assertLoopbackUrl(raw, { code = 'EMBED_REMOTE_REFUSED', strict = false } = {}) {
  let u;
  try { u = new URL(raw); }
  catch { refuse(code, `unparseable OLLAMA_URL: ${raw}`); }
  let host = u.hostname.toLowerCase();
  if (strict) {
    if (u.username || u.password) refuse(code, 'URL userinfo refused');
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  }
  const loopback = host === 'localhost' || host === '::1'
    || host.split('.').length === 4 && host.split('.').every((p) => /^\d+$/.test(p) && +p < 256)
      && host.startsWith('127.');
  if (!loopback) refuse(code, `non-loopback URL refused: ${host}`);
  return raw;
}

export function embedTimeoutMs(env = process.env) { // A5
  const v = parseInt(env.EMBED_TIMEOUT_MS || '', 10);
  return Number.isFinite(v) && v > 0 ? v : 30000;
}

function validateEmbeddingVector(v, ctx) {
  if (!Array.isArray(v) || v.length !== SEM_DIMS) return `dims ${Array.isArray(v) ? v.length : typeof v} != ${SEM_DIMS} (${ctx})`;
  for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x)) return `non-finite value (${ctx})`;
  return null;
}

// ---------- model selection (echo path) ----------
// Mode parsing: env BRAIN_EMBED_MODEL (or --model) -> tuned | base | auto.
export function parseEmbedMode(env = process.env) {
  const raw = env.BRAIN_EMBED_MODEL;
  if (raw == null || String(raw).trim() === '') return 'auto';
  const v = String(raw).trim().toLowerCase();
  if (!EMBED_MODES.includes(v)) refuse('USAGE', `BRAIN_EMBED_MODEL must be tuned|base|auto (got "${raw}")`);
  return v;
}

const modelLabel = (name, env = process.env) =>
  name === SEM_MODEL_BASE ? 'base' : name === tunedModelName(env) ? 'tuned' : 'custom';

// POST /api/show on the SAME loopback host as /api/embed (assertLoopbackUrl untouched).
// 200 -> {found, sha}; 404 -> MODEL_NOT_FOUND; unreachable -> MODEL_OFFLINE.
// A4: the model digest comes from the Modelfile's FROM blob (sha256[:-]<64 hex>),
// prefix-26 stored; 'unknown' when it cannot be read — recorded honestly.
async function showModel(endpoint, model, ms) {
  const url = endpoint.replace(/\/api\/embed$/, '/api/show');
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, name: model }),
      signal: AbortSignal.timeout(ms),
    });
  } catch (e) {
    if (e && e.name === 'AbortError') refuse('MODEL_TIMEOUT', `model lookup timed out after ${ms}ms`);
    refuse('MODEL_OFFLINE', `cannot reach box ollama (${e && e.cause ? e.cause.code || e.cause.message : e && e.message})`);
  }
  if (res.status === 404) refuse('MODEL_NOT_FOUND', `ollama model '${model}' not found`);
  if (!res.ok) refuse('EMBED_HTTP', `ollama /api/show -> HTTP ${res.status}`);
  let body = null;
  try { body = await res.json(); } catch { /* sha stays unknown */ }
  const m = body && typeof body.modelfile === 'string' ? body.modelfile.match(/^FROM\s.*sha256[:-]([a-f0-9]{64})/m) : null;
  return { sha: m ? m[1].slice(0, MODEL_SHA_PREFIX) : 'unknown' };
}

// M5: append-only audit row, FIFO tail -10000 (atomic tmp+rename) when over cap.
export function appendFallbackAudit(root, row, cap = FALLBACK_CAP) {
  const p = join(root, FALLBACK_FILE);
  mkdirSync(join(root, '.brain'), { recursive: true });
  const line = JSON.stringify(row) + '\n';
  if (!existsSync(p)) { appendFileSync(p, line, 'utf8'); return; }
  const lines = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());
  if (lines.length + 1 <= cap) { appendFileSync(p, line, 'utf8'); return; }
  const kept = [...lines, line.trimEnd()].slice(-cap);
  const tmp = p + '.tmp';
  writeFileSync(tmp, kept.join('\n') + '\n', 'utf8');
  renameSync(tmp, p);
}

// resolveModel -> {name, label, sha, mode, fellBack}. `auto` fails OPEN to base on
// MODEL_NOT_FOUND / MODEL_OFFLINE (stderr warning + audit row); explicit `tuned`
// (or a literal name) fails closed.
export async function resolveModel({ root, env = process.env, endpoint, timeoutMs, flag, now = new Date().toISOString(), warn = (m) => console.error(m) }) {
  const tuned = tunedModelName(env);
  let mode;
  let explicit = null;
  if (flag != null) {
    const f = String(flag).trim();
    if (EMBED_MODES.includes(f.toLowerCase())) mode = f.toLowerCase();
    else if (/^[A-Za-z0-9._:\/-]+$/.test(f)) { mode = 'explicit'; explicit = f; }
    else refuse('USAGE', `--model must be tuned|base|auto or a model name (got "${flag}")`);
  } else mode = parseEmbedMode(env);
  const baseShow = async () => {
    try { return (await showModel(endpoint, SEM_MODEL_BASE, timeoutMs)).sha; } catch { return 'unknown'; }
  };
  if (mode === 'base') return { name: SEM_MODEL_BASE, label: 'base', sha: await baseShow(), mode, fellBack: false };
  if (mode === 'explicit') {
    const { sha } = await showModel(endpoint, explicit, timeoutMs);
    return { name: explicit, label: modelLabel(explicit, env), sha, mode, fellBack: false };
  }
  try {
    const { sha } = await showModel(endpoint, tuned, timeoutMs);
    return { name: tuned, label: 'tuned', sha, mode, fellBack: false };
  } catch (e) {
    if (mode === 'tuned' || !(e instanceof SemError) || (e.code !== 'MODEL_NOT_FOUND' && e.code !== 'MODEL_OFFLINE')) throw e;
    warn(`Warning: tuned model ${tuned} unavailable (${e.code}); falling back to base ${SEM_MODEL_BASE}`);
    if (root) {
      try { appendFallbackAudit(root, { ts: now, attempted: tuned, fell_back_to: SEM_MODEL_BASE, reason: e.code }); }
      catch { /* audit is best-effort: retrieval never refuses on a log failure */ }
    }
    return { name: SEM_MODEL_BASE, label: 'base', sha: await baseShow(), mode, fellBack: true };
  }
}

// Implicit model for callers that do not resolve one themselves (lookup.mjs
// calls loadIndex(root) then embedBatch([q], {url, timeoutMs})): loadIndex
// remembers which model's rows it returned and embedBatch defaults to it, so the
// query vector and the rows always share a vector space. auto -> tuned only when
// tuned rows exist in the index, else base.
let implicitModel = null;
function implicitActiveModel(rows, env = process.env) {
  const tuned = tunedModelName(env);
  const mode = parseEmbedMode(env);
  if (mode === 'base') return SEM_MODEL_BASE;
  if (mode === 'tuned') return tuned;
  return rows.some((r) => r.model === tuned) ? tuned : SEM_MODEL_BASE;
}

// embedBatch(texts, {url, timeoutMs, model}) -> array of vectors aligned with inputs.
// Batch POST {model, input: [...]} (M2: verified on box ollama 0.40.3);
// on batch-level validation failure, fall back to per-item embeds (M7) so
// one corrupt response isolates to the single offending text instead of
// discarding the whole batch.
// Echo-path M2: if the response's vectors are all one non-384 length the model
// identity is wrong (not a corrupt item) -> MODEL_IDENTITY_MISMATCH, thrown here
// before any caller can write.
export async function embedBatch(texts, { url, timeoutMs, model } = {}) {
  if (!texts.length) return [];
  const endpoint = url || resolveEmbedUrl();
  const ms = timeoutMs ?? embedTimeoutMs();
  const useModel = model || implicitModel || SEM_MODEL_BASE;
  const post = async (input) => {
    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: useModel, input }),
        signal: AbortSignal.timeout(ms),
      });
    } catch (e) {
      if (e && e.name === 'AbortError') refuse('MODEL_TIMEOUT', `embed request timed out after ${ms}ms (${e.cause ? e.cause.code || e.cause.message : 'timeout'})`);
      refuse('MODEL_OFFLINE', `cannot reach box ollama (${e && e.cause ? e.cause.code || e.cause.message : e && e.message})`);
    }
    if (res.status === 404) refuse('MODEL_NOT_FOUND', `ollama model '${useModel}' not found — run: ollama pull ${useModel}`);
    if (!res.ok) refuse('EMBED_HTTP', `ollama /api/embed -> HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { refuse('EMBED_CORRUPT', 'non-JSON response from /api/embed'); }
    return body;
  };
  const check = (body, input, ctx) => {
    if (!body || !Array.isArray(body.embeddings) || body.embeddings.length !== input.length)
      return `embeddings length ${body && Array.isArray(body.embeddings) ? body.embeddings.length : 'n/a'} != input length ${input.length} (${ctx})`;
    for (let i = 0; i < body.embeddings.length; i++) {
      const bad = validateEmbeddingVector(body.embeddings[i], `${ctx}[${i}]`);
      if (bad) return bad;
    }
    return null;
  };
  const body = await post(texts);
  const bad = check(body, texts, 'batch');
  if (!bad) return body.embeddings;
  const es = body && Array.isArray(body.embeddings) ? body.embeddings : [];
  if (es.length && es.every((v) => Array.isArray(v) && v.length === es[0].length) && es[0].length !== SEM_DIMS)
    refuse('MODEL_IDENTITY_MISMATCH', `model '${useModel}' returned ${es[0].length}-dim vectors, expected ${SEM_DIMS} (MiniLM family) — nothing written`);
  // M7: isolate — retry the batch one item at a time.
  const out = [];
  for (let i = 0; i < texts.length; i++) {
    const one = await post([texts[i]]);
    const badOne = check(one, [texts[i]], `item[${i}]`);
    if (badOne) refuse('EMBED_CORRUPT', badOne);
    out.push(one.embeddings[0]);
  }
  return out;
}

// ---------- corpus ----------
// Inline fact scan (M4a: no coupling to emotional-weight.mjs's export).
// Deterministic: explicit lexicographic sort by relative filepath (M5),
// then fact id.
const FID_RE = /\bF-\d{4,}\b/;
export function scanCorpus(root) {
  const out = [];
  const kdir = join(root, 'knowledge');
  if (!existsSync(kdir)) refuse('SEM_INPUT_CORRUPT', 'knowledge/ missing');
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && extname(p) === '.md') files.push(p);
    }
  };
  walk(kdir);
  files.sort((a, b) => relative(root, a) < relative(root, b) ? -1 : 1);
  for (const p of files) {
    const rel = relative(root, p);
    let inSummary = false;
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      // node-summary block: skip opener..closer inclusive; unclosed skips to EOF (fail closed)
      if (!inSummary && line.includes('<!-- node-summary v1')) inSummary = true;
      if (inSummary) {
        if (line.includes('<!-- /node-summary -->')) inSummary = false;
        continue;
      }
      const fm = line.match(FID_RE);
      if (fm) out.push({ id: fm[0], file: rel, text: line });
    }
  }
  const cj = join(root, 'core', 'facts.jsonl');
  if (existsSync(cj)) {
    for (const line of readFileSync(cj, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { refuse('SEM_INPUT_CORRUPT', 'core/facts.jsonl has a bad JSON line'); }
      if (row.id && typeof row.text === 'string') out.push({ id: row.id, file: 'core/facts.jsonl', text: row.text });
    }
  }
  // dedup by id, first wins (stable corpus order)
  const seen = new Set(), facts = [];
  for (const f of out) if (!seen.has(f.id)) { seen.add(f.id); facts.push(f); }
  return facts;
}

// ---------- index store ----------
function validateRow(row, lineno) {
  const ctx = `line ${lineno}`;
  if (!row || typeof row !== 'object') return `not an object (${ctx})`;
  if (typeof row.id !== 'string' || !row.id) return `bad id (${ctx})`;
  if (typeof row.text_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.text_sha256)) return `bad text_sha256 (${ctx})`;
  if (typeof row.model !== 'string' || !row.model) return `bad model '${row.model}' (${ctx})`;
  if (row.model_sha !== undefined && typeof row.model_sha !== 'string') return `bad model_sha (${ctx})`;
  const bad = validateEmbeddingVector(row.embedding, ctx);
  if (bad) return bad;
  return null;
}

// loadIndex(root, {rebuild, model, all}) -> rows. Validates EVERY row (any model),
// then returns only the rows of `model` (default: the implicit active model, see
// implicitActiveModel). `all:true` returns every model's rows (index writer).
export function loadIndex(root, { rebuild = false, model, all = false } = {}) {
  if (rebuild) return []; // M6 recovery path: skip load entirely
  const p = join(root, INDEX_FILE);
  const rows = [];
  if (existsSync(p)) {
    const lines = readFileSync(p, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      let row;
      try { row = JSON.parse(lines[i]); } catch { refuse('INDEX_CORRUPT', `bad JSON at line ${i + 1} — recovery: brain semantic --index --rebuild`); }
      const bad = validateRow(row, i + 1);
      if (bad) refuse('INDEX_CORRUPT', `${bad} — recovery: brain semantic --index --rebuild`);
      rows.push(row);
    }
  }
  if (all) return rows;
  const active = model || implicitActiveModel(rows);
  implicitModel = active;
  return rows.filter((r) => r.model === active);
}

function atomicWriteJsonl(path, rows) {
  const tmp = path + '.tmp';
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8');
  renameSync(tmp, path);
}

// ---------- cosine ----------
export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb)); // float64 for test determinism (A2)
}

// ---------- commands ----------
async function cmdIndex({ root, args, env = process.env, now = new Date().toISOString(), warn }) {
  const facts = scanCorpus(root);
  const scoped = args.limit != null ? facts.slice(0, args.limit) : facts; // A8: first N, testing aid
  const endpoint = resolveEmbedUrl(env);
  const ms = embedTimeoutMs(env);
  const mdl = await resolveModel({ root, env, endpoint, timeoutMs: ms, flag: args.model, now, warn });
  warn(`Embedding with model: ${mdl.name} (${mdl.label})`); // A1
  const existing = loadIndex(root, { rebuild: args.rebuild, all: true });
  const others = existing.filter((r) => r.model !== mdl.name);      // A5: other models' rows stay, untouched
  const mine = existing.filter((r) => r.model === mdl.name);
  const byId = new Map(mine.map((r) => [r.id, r]));                 // (fact_id, model) pairs
  const skippedEmpty = [];
  const toEmbed = [];   // {id, sha, text}
  const reused = [];
  let truncated = 0;
  for (const f of scoped) {
    if (!f.text.trim()) { skippedEmpty.push(f.id); continue; }
    const sha = sha256hex(f.text); // A4: sha over the FULL text (change detection)
    const row = byId.get(f.id);
    if (row && row.text_sha256 === sha && !args.force) { reused.push(row); continue; }
    let etext = f.text;
    if (etext.length > SEM_MAX_CHARS) { etext = etext.slice(0, SEM_MAX_CHARS); truncated++; } // M8
    toEmbed.push({ id: f.id, sha, text: f.text, etext });
  }
  const fresh = new Map();
  for (let i = 0; i < toEmbed.length; i += SEM_BATCH) {
    const batch = toEmbed.slice(i, i + SEM_BATCH);
    // M2: dims validated inside embedBatch — MODEL_IDENTITY_MISMATCH throws before any write.
    const vecs = await embedBatch(batch.map((b) => b.etext), { url: endpoint, timeoutMs: ms, model: mdl.name });
    batch.forEach((b, j) => fresh.set(b.id, {
      id: b.id, text_sha256: b.sha, model: mdl.name, model_sha: mdl.sha, dims: SEM_DIMS,
      embedding: vecs[j], indexed_at: now,
    }));
  }
  const scopedIds = new Set(scoped.map((f) => f.id));
  const rows = [...others];
  for (const f of scoped) {
    if (!f.text.trim()) continue;
    rows.push(fresh.get(f.id) || byId.get(f.id));
  }
  // prune: this model's rows not in the scoped corpus are dropped by construction
  const pruned = mine.filter((r) => !scopedIds.has(r.id)).length;
  mkdirSync(join(root, '.brain'), { recursive: true });
  atomicWriteJsonl(join(root, INDEX_FILE), rows);
  return {
    exitCode: 0,
    report: {
      model: mdl.name, model_sha: mdl.sha,
      facts: facts.length, scoped: scoped.length, embedded: fresh.size,
      reused: reused.length, pruned, skipped_empty: skippedEmpty.length,
      truncated, skipped_ids: args.verbose ? skippedEmpty : undefined,
      index_rows: rows.length,
    },
  };
}

async function cmdQuery({ root, args, env = process.env, now, warn }) {
  const endpoint = resolveEmbedUrl(env);
  const ms = embedTimeoutMs(env);
  const mdl = await resolveModel({ root, env, endpoint, timeoutMs: ms, flag: args.model, now, warn });
  const all = loadIndex(root, { all: true });
  if (!all.length) refuse('INDEX_EMPTY', 'no embeddings indexed — run: brain semantic --index');
  const rows = all.filter((r) => r.model === mdl.name); // 384-dim spaces are not mixable: active model only
  if (!rows.length) {
    // M6: warn, do not fail — retrieval stays fail-open.
    if (mdl.label === 'tuned')
      warn(`Warning: No embeddings found for tuned model ${mdl.name}; run 'brain semantic --index' first or set BRAIN_EMBED_MODEL=base`);
    else refuse('INDEX_EMPTY', `no embeddings indexed for model ${mdl.name} — run: brain semantic --index`);
    return { exitCode: 0, hits: [] };
  }
  let qtext = args.query;
  if (qtext.length > SEM_MAX_CHARS) qtext = qtext.slice(0, SEM_MAX_CHARS); // M8
  const [qv] = await embedBatch([qtext], { url: endpoint, timeoutMs: ms, model: mdl.name });
  const scored = rows.map((r) => ({ id: r.id, score: q6(cosine(qv, r.embedding)) }));
  // A10: --json carries the full fact text (the scene-2 rerank handoff);
  // text output truncates to a 160-char preview.
  const textById = new Map();
  for (const f of scanCorpus(root)) if (!textById.has(f.id)) textById.set(f.id, f.text);
  scored.sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : 1));
  const top = scored.slice(0, args.top);
  return {
    exitCode: 0,
    hits: top.map((h) => {
      const full = textById.get(h.id) || '';
      return {
        id: h.id,
        score: h.score,
        text: args.json ? full : full.slice(0, TEXT_PREVIEW_CHARS),
      };
    }),
  };
}

// ---------- --compare (eval gate; read-only) ----------
// Fixture rows: {id, query, positive, src}. The candidate pool is the de-duplicated
// set of `positive` texts; a query "hits" top-k when its own positive ranks in the
// first k of the pool. Both models embed the same pool + queries live (loopback).
function loadCompareFixture(path) {
  const shaPath = path + '.sha256';
  if (!existsSync(path)) refuse('COMPARE_FIXTURE_CORRUPT', `fixture missing: ${path}`);
  if (!existsSync(shaPath)) refuse('COMPARE_FIXTURE_CORRUPT', `fixture hash file missing: ${shaPath}`);
  const raw = readFileSync(path, 'utf8');
  const want = readFileSync(shaPath, 'utf8').trim().split(/\s+/)[0].toLowerCase();
  const got = sha256hex(raw).slice(0, MODEL_SHA_PREFIX);
  if (want.length < MODEL_SHA_PREFIX || want.slice(0, MODEL_SHA_PREFIX) !== got)
    refuse('COMPARE_FIXTURE_CORRUPT', `fixture hash mismatch (want ${want.slice(0, MODEL_SHA_PREFIX)}, got ${got})`);
  const items = [];
  raw.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let r;
    try { r = JSON.parse(line); } catch { refuse('COMPARE_FIXTURE_CORRUPT', `bad JSON at fixture line ${i + 1}`); }
    if (!r || typeof r.query !== 'string' || !r.query || typeof r.positive !== 'string' || !r.positive)
      refuse('COMPARE_FIXTURE_CORRUPT', `fixture line ${i + 1} needs string query + positive`);
    items.push({ id: r.id || `q${items.length + 1}`, query: r.query, positive: r.positive });
  });
  if (items.length < COMPARE_MIN_QUERIES)
    refuse('COMPARE_FIXTURE_SMALL', `Comparison fixture too small (n=${items.length}, need >=${COMPARE_MIN_QUERIES})`); // M4
  return items;
}

async function rankWithModel(items, pool, { endpoint, ms, model }) {
  const clip = (t) => (t.length > SEM_MAX_CHARS ? t.slice(0, SEM_MAX_CHARS) : t);
  const embedAll = async (texts) => {
    const out = [];
    for (let i = 0; i < texts.length; i += SEM_BATCH)
      out.push(...await embedBatch(texts.slice(i, i + SEM_BATCH).map(clip), { url: endpoint, timeoutMs: ms, model }));
    return out;
  };
  const pv = await embedAll(pool);
  const qv = await embedAll(items.map((it) => it.query));
  return items.map((it, qi) => {
    const target = pool.indexOf(it.positive);
    const order = pool.map((_, pi) => ({ pi, s: cosine(qv[qi], pv[pi]) }))
      .sort((a, b) => (b.s - a.s) || (a.pi - b.pi));
    const rank = order.findIndex((o) => o.pi === target) + 1;
    return { top1: order[0].pi, hit1: rank === 1, hit5: rank >= 1 && rank <= 5 };
  });
}

export function compareVerdict(t1, t5, b1, b5) {
  if ((t1 > b1 && t5 >= b5) || (t1 === b1 && t5 > b5)) return 'tuned-wins';
  if ((b1 > t1 && b5 >= t5) || (b1 === t1 && b5 > t5)) return 'base-wins';
  return 'tie';
}

async function cmdCompare({ root, args, env = process.env, now, warn }) {
  const items = loadCompareFixture(args.fixture ? resolve(args.fixture) : join(ROOT_DEFAULT, COMPARE_FIXTURE)); // M3/M4 first: zero model contact on failure
  const endpoint = resolveEmbedUrl(env);
  const ms = embedTimeoutMs(env);
  const tunedName = tunedModelName(env);
  await showModel(endpoint, tunedName, ms);       // both models must exist; no fail-open for an eval gate
  await showModel(endpoint, SEM_MODEL_BASE, ms);
  const pool = [...new Set(items.map((it) => it.positive))];
  const tuned = await rankWithModel(items, pool, { endpoint, ms, model: tunedName });
  const base = await rankWithModel(items, pool, { endpoint, ms, model: SEM_MODEL_BASE });
  const n = items.length;
  const sum = (arr, k) => arr.filter((r) => r[k]).length;
  const t1 = sum(tuned, 'hit1'), t5 = sum(tuned, 'hit5'), b1 = sum(base, 'hit1'), b5 = sum(base, 'hit5');
  const wins = (a, b, k) => a.filter((r, i) => r[k] && !b[i][k]).length;
  const agree = tuned.filter((r, i) => r.top1 === base[i].top1).length;
  const disagreements = [];
  for (let i = 0; i < n && disagreements.length < 3; i++) // A3: first 3 in fixture order
    if (tuned[i].top1 !== base[i].top1)
      disagreements.push({ query_text: items[i].query, tuned_top1: pool[tuned[i].top1], base_top1: pool[base[i].top1] });
  const verdict = compareVerdict(t1, t5, b1, b5);
  return {
    exitCode: 0,
    report: {
      n, pool: pool.length, tuned_model: tunedName, base_model: SEM_MODEL_BASE,
      tuned: { top1: t1, top5: t5 }, base: { top1: b1, top5: b5 },
      top1_wins: { tuned: wins(tuned, base, 'hit1'), base: wins(base, tuned, 'hit1') },
      top5_wins: { tuned: wins(tuned, base, 'hit5'), base: wins(base, tuned, 'hit5') },
      agreement_rate: +(agree / n).toFixed(4),
      verdict,
      promotion_eligible: t1 >= b1 && t5 >= b5, // advisory only: never auto-flips BRAIN_EMBED_MODEL
      disagreements,
    },
  };
}

function formatCompare(r) {
  const cut = (t) => (t.length > TEXT_PREVIEW_CHARS ? t.slice(0, TEXT_PREVIEW_CHARS) + '…' : t);
  const lines = [
    `compare: n=${r.n} queries, pool=${r.pool} candidates (${r.tuned_model} vs ${r.base_model})`,
    `top-1 hits: tuned ${r.tuned.top1}/${r.n}  base ${r.base.top1}/${r.n}   (wins: tuned ${r.top1_wins.tuned}, base ${r.top1_wins.base})`,
    `top-5 hits: tuned ${r.tuned.top5}/${r.n}  base ${r.base.top5}/${r.n}   (wins: tuned ${r.top5_wins.tuned}, base ${r.top5_wins.base})`,
    `agreement (same top-1): ${(r.agreement_rate * 100).toFixed(1)}%`,
    `verdict: ${r.verdict}`,
    `promotion: ${r.promotion_eligible ? 'eligible (tuned >= base on top-1, no top-5 regression)' : 'NOT eligible'} — advisory, BRAIN_EMBED_MODEL is not changed`,
  ];
  r.disagreements.forEach((d, i) => lines.push(
    `disagreement ${i + 1}: "${cut(d.query_text)}" tuned_top1="${cut(d.tuned_top1)}" base_top1="${cut(d.base_top1)}"`));
  return lines.join('\n');
}

export function parseSemanticArgs(argv) {
  const a = { top: 10 };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--index') a.index = true;
    else if (t === '--query') { a.query = argv[++i]; if (a.query == null) refuse('USAGE', '--query needs text'); }
    else if (t === '--compare') a.compare = true;
    else if (t === '--fixture') { a.fixture = argv[++i]; if (!a.fixture) refuse('USAGE', '--fixture needs a path'); }
    else if (t === '--model' || t.startsWith('--model=')) {
      a.model = t === '--model' ? argv[++i] : t.slice('--model='.length);
      if (!a.model) refuse('USAGE', '--model needs tuned|base|auto or a model name');
    }
    else if (t === '--top') { a.top = parseInt(argv[++i], 10); if (!Number.isFinite(a.top) || a.top < 1) refuse('USAGE', '--top needs a positive integer'); }
    else if (t === '--force') a.force = true;
    else if (t === '--limit') { a.limit = parseInt(argv[++i], 10); if (!Number.isFinite(a.limit) || a.limit < 1) refuse('USAGE', '--limit needs a positive integer'); }
    else if (t === '--rebuild') a.rebuild = true;
    else if (t === '--verbose') a.verbose = true;
    else if (t === '--json') a.json = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else refuse('USAGE', `unknown flag ${t}`);
  }
  const modes = [a.index, a.query != null, a.compare].filter(Boolean).length;
  if (!modes && !a.help) refuse('USAGE', 'need --index, --query TEXT or --compare');
  if (modes > 1) refuse('USAGE', '--index, --query and --compare are mutually exclusive');
  return a;
}

const CODE_EXIT = { USAGE: 1, COMPARE_FIXTURE_CORRUPT: 1, COMPARE_FIXTURE_SMALL: 1 };

export async function runSemanticCmd({ root = ROOT_DEFAULT, args = [], env = process.env, now, warn = (m) => console.error(m) } = {}) {
  try {
    const a = parseSemanticArgs(args);
    if (a.help) return { exitCode: 0, output: SEMANTIC_USAGE };
    if (a.model == null) parseEmbedMode(env); // garbage BRAIN_EMBED_MODEL -> exit 1 before any I/O
    if (a.compare) {
      const { report } = await cmdCompare({ root, args: a, env, now, warn });
      return { exitCode: 0, output: a.json ? JSON.stringify({ ok: true, ...report }, null, 2) : formatCompare(report) };
    }
    if (a.index) {
      const { report } = await cmdIndex({ root, args: a, env, now, warn });
      const output = a.json ? JSON.stringify({ ok: true, ...report }, null, 2)
        : `semantic: indexed ${report.embedded} new, reused ${report.reused}, pruned ${report.pruned} ` +
          `(corpus ${report.facts}, scoped ${report.scoped}, index rows ${report.index_rows}, ` +
          `skipped_empty ${report.skipped_empty}, truncated ${report.truncated}, model ${report.model})`;
      return { exitCode: 0, output };
    }
    const { hits } = await cmdQuery({ root, args: a, env, now, warn });
    logDoor(root, { via: 'semantic', q: a.query, n_hits: hits.length, status: hits.length ? 'ok' : 'unrecorded' }); // log-only shim (Wave 4): output and exit codes frozen
    const output = a.json ? JSON.stringify({ ok: true, query: a.query, hits }, null, 2)
      : hits.map((h) => `${h.score.toFixed(6)}  ${h.id}`).join('\n') || '(no hits)';
    return { exitCode: 0, output };
  } catch (e) {
    if (e instanceof SemError) return { exitCode: CODE_EXIT[e.code] ?? 2, output: '', error: `${e.code}: ${e.message}` };
    throw e;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSemanticCmd({ root: process.env.BRAIN_ROOT || ROOT_DEFAULT, args: process.argv.slice(2) })
    .then((r) => { if (r.output) console.log(r.output); if (r.error) console.error(`semantic-retrieval: ${r.error}`); process.exitCode = r.exitCode; })
    .catch((e) => { console.error(`semantic-retrieval: UNEXPECTED ${e.message}`); process.exitCode = 2; });
}
