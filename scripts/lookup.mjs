#!/usr/bin/env node
// lookup — THE RETRIEVAL DOOR (Wave 4). Fused retrieval over the fact corpus.
//
// ANSWER CONTRACT (the one definition; docs/retrieval-door.md restates it):
//   input   a query string
//   output  ranked ACTIVE facts, each cited by its F-ID, or the literal "Unrecorded".
//   status  only active facts answer. Superseded and dormant facts never answer by default
//           (--history adds superseded facts, labelled, in a separate `history` list). Pointer stubs
//           (Moved:/Pointer only:) never answer on their own: the stub's canonical TARGET is ranked
//           instead and inherits the stub's score (via_pointer); an unresolvable stub is labelled
//           pointer and ranks below every real fact. Echo facts and facts outside their valid window
//           surface only when nothing else matches, labelled echo / stale (same rule as ask).
//   floor   below the relevance floor (retrieval-core UNRECORDED) the door answers "Unrecorded" —
//           it never returns its nearest neighbours as if they were an answer.
//   output  --contract : {status:"ok"|"unrecorded", hits:[{id,text,status,score,via_pointer?,stale?,echo?,
//                         window_note?,pointer?,rerank_score?}], degraded:[codes], history?:[...]}
//           `score` is the deterministic fusion score (what Wave 7's overlap gate thresholds on);
//           rerank_score is separate and only present when the rerank stage ran.
//           --json : the legacy array [{id,score,fusion_score,rerank_score,text}] (text = the fact line), unchanged.
//           text   : "F-ID  score  preview" lines, or "Unrecorded".
//   degrade an engine that is down never fails the answer: no embeddings / Ollama down / rerank down /
//           corrupt embeddings index each fall back to the engines that remain; the codes go to stderr
//           (as always), to the `degraded` list, and to .brain/door-log.jsonl — never into answer text.
//           SECURITY REFUSALS stay FAIL-CLOSED (exit 2): EMBED_REMOTE_REFUSED, RERANK_REMOTE_REFUSED.
//   reach   reads knowledge/**/*.md fact lines, core/facts.jsonl, knowledge/library/aliases.json and
//           .brain/embeddings.jsonl — exactly what the ask bundle reads. Nothing else. Writes nothing
//           except the call log (.brain/door-log.jsonl, failure-safe).
//
// Stage 1+2: the shared ranking core (scripts/retrieval-core.mjs — the same code the ask bundle runs):
//          keyword + semantic legs, reciprocal rank fusion (k=60), literal-coverage blend, relative floor,
//          alias expansion. NOTE: the keyword leg is the core's scorer over the fact lines, NOT FTS5.
//          FTS (search.mjs) now carries fact ids too, but it also indexes inbox/ pending facts (reach!),
//          needs a write (reindex) on every call, and scores 10/34 alone on the golden set, so it is not a leg.
// Stage 3: LLM pointwise reranker (cross-encoder substitute): the box-local qwen2.5:1.5b scores
//          (query, document) pairs via Ollama /api/generate. The box has no BERT-style cross-encoder; this is NOT one.
//
// LOCAL-ONLY, zero-dep (node built-ins only). Loopback Ollama only (asserted).
// Advisory read tool: no core-think change, no POLICY flag.
//
// Exit codes: 0 ok (incl. fail-open warnings and "Unrecorded"); 1 usage; 2 fail-closed named code.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  ROOT_DEFAULT, loadIndex, embedBatch, cosine, resolveEmbedUrl, embedTimeoutMs,
  scanCorpus, assertLoopbackUrl, SEM_MAX_CHARS, TEXT_PREVIEW_CHARS,
} from './semantic-retrieval.mjs';
import * as core from './retrieval-core.mjs';
import { scan } from './nn.mjs';
import { logDoor } from './door-log.mjs';

export const RRF_K = 60;
export const K1 = 30;
export const K2 = 30;
export const RERANK_TOP_DEFAULT = 10;
export const TOP_DEFAULT = 10;
export const RERANK_DOC_CAP = 4000;

const RERANK_MODEL_DEFAULT = 'qwen2.5:1.5b';
const RERANK_TIMEOUT_DEFAULT_MS = 30000;

export const LOOKUP_USAGE = `Usage: brain lookup "query" [options]
  --top N          results to return (default ${TOP_DEFAULT})
  --json           machine-readable output (full text)
  --no-rerank      skip the LLM rerank stage (pure fusion order)
  --rerank-top M   rerank the fused top M (default ${RERANK_TOP_DEFAULT})
  --fusion rrf     fusion algorithm (only rrf in v1)
  --contract       door contract JSON: {status:"ok"|"unrecorded", hits:[{id,text,status,score,...}], degraded:[...]}
  --history        with --contract: also list matching superseded facts, labelled, under "history"
Stages: keyword + semantic (cosine) -> RRF fusion + coverage floor (shared core) -> LLM pointwise
reranker (cross-encoder substitute, box-local qwen2.5:1.5b). Answers from active facts only, or "Unrecorded".
Writes nothing (except the failure-safe call log .brain/door-log.jsonl).
Exit: 0 ok · 1 usage · 2 fail-closed named code`;

class LookupError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

// ---------- pure helpers ----------
// Echo path: RRF fuses RANKS (1/(k+rank)), never vectors or scores, so it is
// model-agnostic by construction — the keyword list and the semantic list may come
// from different spaces, and the semantic tier may use either the base or the tuned
// embedding model. defaultSemanticQuery below loads ONLY the active model's index
// rows (loadIndex) and embeds the query with that same model (embedBatch), so
// cosine never crosses vector spaces.
// lists: array of arrays of ids (rank order). Returns [{id, fusion_score}].
export function fuseRRF(lists) {
  const score = new Map();
  for (const list of lists) {
    const seen = new Set();
    let rank = 0;
    for (const id of list) {
      if (seen.has(id)) continue;
      seen.add(id);
      rank++;
      score.set(id, (score.get(id) || 0) + 1 / (RRF_K + rank));
    }
  }
  return [...score.entries()]
    .map(([id, fusion_score]) => ({ id, fusion_score }))
    .sort((a, b) => (b.fusion_score - a.fusion_score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// M8: document first (capped), instruction ALWAYS last.
export function buildRerankPrompt(query, doc) {
  return `Document: ${String(doc).slice(0, RERANK_DOC_CAP)}\nQuery: ${query}\n`
    + 'Rate how relevant the document is to the query as an integer 0-10. Reply with ONLY the integer.';
}

// M9: first digit run that is not part of a decimal or a negative number; <=10.
export function parseRerankScore(text) {
  const m = /(?<![\d.\-])(\d+)(?![\d]|\.\d)/.exec(String(text ?? ''));
  if (!m) return null;
  const v = parseInt(m[1], 10);
  return v <= 10 ? v : null;
}

// ---------- default deps ----------
// Legacy corpus keyword scorer (rarity-weighted term overlap over scanCorpus lines, deterministic).
// Since Wave 4 the door's default path ranks with retrieval-core; this scorer remains as the default
// keyword engine of the INJECTED-ENGINE path (deps.keywordSearch / semanticQuery / textFor), which the
// existing tests and embedders use. (Historical note, verified Wave 4: the FTS index used to carry zero
// fact ids because listPages was non-recursive; search.mjs now walks recursively and does carry ids,
// but the door still does not use FTS — see the header.)
const TOK = (s) => (s.toLowerCase().match(/[a-z0-9]{2,}/g) || []);
export function keywordCorpus(query, corpus, k = K1) {
  const qt = [...new Set(TOK(query))];
  if (!qt.length || !corpus.length) return [];
  const docs = corpus.map((f) => ({ id: f.id, toks: new Set(TOK(f.text || '')) }));
  const N = docs.length;
  const df = new Map(qt.map((t) => [t, docs.reduce((n, d) => n + (d.toks.has(t) ? 1 : 0), 0)]));
  return docs
    .map((d) => ({
      id: d.id,
      score: qt.reduce((s, t) => s + (d.toks.has(t) ? Math.log(1 + N / Math.max(1, df.get(t))) : 0), 0),
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, k);
}

async function defaultSemanticQuery({ root, query, k, env }) {
  const rows = loadIndex(root);
  if (!rows.length) throw new LookupError('INDEX_EMPTY', 'no embeddings indexed — run: brain semantic --index');
  const endpoint = resolveEmbedUrl(env);
  const [qv] = await embedBatch([query], { url: endpoint, timeoutMs: embedTimeoutMs(env) });
  return rows
    .map((r) => ({ id: r.id, score: +cosine(qv, r.embedding).toFixed(6) }))
    .sort((a, b) => (b.score - a.score) || (a.id < b.id ? -1 : 1))
    .slice(0, k);
}

async function defaultRerankOne({ query, text, env = process.env }) {
  const base = (env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  assertLoopbackUrl(base, { code: 'RERANK_REMOTE_REFUSED', strict: true });
  const ms = parseInt(env.RERANK_TIMEOUT_MS || '', 10);
  const timeout = Number.isFinite(ms) && ms > 0 ? ms : RERANK_TIMEOUT_DEFAULT_MS;
  const model = env.RERANK_MODEL || RERANK_MODEL_DEFAULT;
  let res;
  try {
    res = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({
        model, prompt: buildRerankPrompt(query, text), stream: false,
        options: { temperature: 0, seed: 0, num_predict: 8, num_ctx: 4096 },
      }),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    throw new LookupError('MODEL_UNAVAILABLE', `rerank request failed (${e && e.cause ? e.cause.code || e.cause.message : e && e.message})`);
  }
  if (!res.ok) throw new LookupError('MODEL_UNAVAILABLE', `ollama /api/generate -> HTTP ${res.status}`);
  let body;
  try { body = await res.json(); } catch { throw new LookupError('MODEL_UNAVAILABLE', 'non-JSON response from /api/generate'); }
  return parseRerankScore(body && body.response);
}

// ---------- arg parsing ----------
function parseArgs(argv) {
  const o = { top: TOP_DEFAULT, rerankTop: RERANK_TOP_DEFAULT, json: false, contract: false, history: false, rerank: true, fusion: 'rrf', help: false };
  const pos = [];
  const intArg = (name, v) => {
    if (v === undefined || !/^\d+$/.test(v) || parseInt(v, 10) < 1) return `${name} needs an integer >= 1`;
    return null;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--json') o.json = true;
    else if (a === '--contract') o.contract = true;
    else if (a === '--history') o.history = true;
    else if (a === '--no-rerank') o.rerank = false;
    else if (a === '--top' || a === '--rerank-top') {
      const v = argv[++i];
      const bad = intArg(a, v);
      if (bad) return { error: bad };
      if (a === '--top') o.top = parseInt(v, 10); else o.rerankTop = parseInt(v, 10);
    } else if (a === '--fusion') {
      const v = argv[++i];
      if (v !== 'rrf') return { error: `--fusion supports only rrf (got ${v === undefined ? 'nothing' : `"${v}"`})` };
      o.fusion = v;
    } else if (a.startsWith('--')) return { error: `unknown option ${a}` };
    else pos.push(a);
  }
  o.query = pos.join(' ').trim();
  if (o.history && !o.contract) return { error: '--history needs --contract' };
  if (o.json && o.contract) return { error: '--json and --contract are mutually exclusive' };
  return { opts: o };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------- stage 3 + ordering (shared by the door and the injected-engine path) ----------
// Reranks rows[0..rerankTop) in place, sequentially; the first failure aborts the whole stage (M2/M7).
// Returns a fail-closed stderr string for a security refusal, else null.
async function rerankStage({ rows, o, env, rerankOne, warn }) {
  let scored = 0, fallback = 0, aborted = false;
  for (const row of rows.slice(0, o.rerankTop)) {
    if (!row.text) continue;
    let v;
    try { v = await rerankOne({ query: o.query, text: row.text, env }); }
    catch (e) {
      if (e && e.code === 'RERANK_REMOTE_REFUSED') return `RERANK_REMOTE_REFUSED: ${e.message}\n`;
      aborted = true;
      warn.push(`RERANK_UNAVAILABLE: ${e && e.message ? e.message : 'rerank request failed'}, fusion order returned`);
      break;
    }
    if (Number.isInteger(v)) { row.rerank_score = v; scored++; } else fallback++;
  }
  if (aborted) for (const row of rows) row.rerank_score = null;
  else warn.push(`rerank: reranked=${scored} parse_fallback=${fallback}`);
  if (!aborted && fallback) warn.push(`RERANK_PARSE_FALLBACK: ${fallback}`);
  return null;
}
// M1 tiered ordering: reranked rows first (by rerank, then fusion), then the rest by fusion.
function tieredOrder(rows) {
  const tierA = rows.filter((r) => r.rerank_score !== null)
    .sort((a, b) => (b.rerank_score - a.rerank_score) || (b.fusion_score - a.fusion_score) || cmp(a.id, b.id));
  const tierB = rows.filter((r) => r.rerank_score === null)
    .sort((a, b) => (b.fusion_score - a.fusion_score) || cmp(a.id, b.id));
  return [...tierA, ...tierB];
}

// ---------- the door (default path) ----------
function walkMd(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
// Every fact line in knowledge/**/*.md plus core/facts.jsonl rows, ALL statuses, parsed by the shared
// core. Exactly the reach of the ask bundle's repo layout; nothing else is read. `line` is the fact as
// the legacy output printed it (the raw line for markdown facts, the row text for facts.jsonl).
export function loadDoorFacts(root) {
  const kdir = join(root, 'knowledge');
  if (!existsSync(kdir)) throw new LookupError('CORPUS_UNAVAILABLE', 'knowledge/ missing');
  const facts = [];
  for (const p of walkMd(kdir).sort()) {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const r = core.parseFactLine(line);
      if (r) facts.push({ ...r, line });
    }
  }
  const cj = join(root, 'core', 'facts.jsonl');
  if (existsSync(cj)) {
    for (const line of readFileSync(cj, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const r = core.parseFactJsonRow(line);
      if (r) facts.push({ ...r, line: r.text });
    }
  }
  return facts;
}
function loadDoorAliases(root) {
  try { return core.aliasGroupsFrom(JSON.parse(readFileSync(join(root, 'knowledge', 'library', 'aliases.json'), 'utf8'))); }
  catch { return []; }
}

async function runDoor({ root, o, env, deps }) {
  const t0 = performance.now();
  const out = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });
  const warn = [];
  const degraded = [];
  const rerankOne = deps.rerankOne || defaultRerankOne;
  const embed = deps.embedBatch || embedBatch;
  const now = typeof deps.now === 'string' ? deps.now : undefined;
  let result;
  try {
    const all = loadDoorFacts(root);
    // Answerable pool: not inactive, first occurrence of an id wins. Pointer stubs stay IN the pool so
    // they compete in the same fusion; they are replaced by their targets below.
    const seen = new Set();
    const pool = all.filter((f) => !core.INACTIVE.has(f.status) && !seen.has(f.fid) && seen.add(f.fid));
    const poolById = new Map(pool.map((f) => [f.fid, f]));
    const byId = new Map();
    for (const f of all) if (!byId.has(f.fid) || (core.INACTIVE.has(byId.get(f.fid).status) && !core.INACTIVE.has(f.status))) byId.set(f.fid, f);
    const aliases = loadDoorAliases(root);

    // Semantic leg: degrades, never fails the answer (security refusals excepted).
    let queryVec = null, rowsMap = null, wantSemantic = false;
    try {
      const rows = loadIndex(root);
      if (!rows.length) { warn.push('SEMANTIC_INDEX_EMPTY: no embedding index, keyword-only'); degraded.push('SEMANTIC_INDEX_EMPTY'); }
      else {
        const endpoint = resolveEmbedUrl(env);
        const text = core.expandQueryText(o.query.slice(0, SEM_MAX_CHARS), aliases);
        const [qv] = await embed([text], { url: endpoint, timeoutMs: embedTimeoutMs(env) });
        rowsMap = new Map(rows.map((r) => [r.id, r.embedding]));
        queryVec = qv; wantSemantic = true;
      }
    } catch (e) {
      const code = e && e.code;
      if (code === 'EMBED_REMOTE_REFUSED') return out(2, '', `${code}: ${e.message}\n`);
      if (code === 'INDEX_CORRUPT') { warn.push(`INDEX_CORRUPT: ${e.message}, keyword-only`); degraded.push('INDEX_CORRUPT'); }
      else if (typeof code === 'string' && /^(MODEL_|EMBED_)/.test(code)) { warn.push(`SEMANTIC_UNAVAILABLE: ${e.message}, keyword-only`); degraded.push('SEMANTIC_UNAVAILABLE'); }
      else throw e;
    }

    const slack = o.top + o.rerankTop;
    const ranked = scan(o.query, pool, {
      topK: Math.max(o.top, o.rerankTop) + slack, now, aliases, queryVec, wantSemantic, getRows: () => rowsMap, snippetChars: Infinity,
    });
    const nowD = now || core.localDate();
    const flags = (f) => {
      const x = {};
      if (core.isEchoFact(f.text)) x.echo = true;
      if (core.isStaleAt(f.window, nowD)) {
        x.stale = true;
        x.window_note = f.window.to !== null && nowD > f.window.to ? `until ${f.window.to}` : `from ${f.window.from}`;
      }
      return x;
    };

    // Unrecorded gate on what the fusion actually matched (stub text included: it is what matched).
    let bestCosine = null;
    if (wantSemantic) for (const f of pool) { const v = rowsMap.get(f.fid); if (v && v.length === queryVec.length) { const c = cosine(queryVec, v); if (bestCosine === null || c > bestCosine) bestCosine = c; } }
    const matched = ranked.hits.map((h) => poolById.get(h.fid));
    const verdict = matched.length ? core.unrecordedVerdict(o.query, pool, matched, { bestCosine }) : { unrecorded: true, coverage: 0 };

    // Pointer stubs: rank the TARGET. A target not otherwise retrieved is ADDED with the stub's score;
    // one already retrieved keeps the higher of the two scores (dedupe on the target's F-ID) and is
    // labelled via_pointer only when the stub's score won. Unresolvable stubs go last, labelled pointer.
    // An ACTIVE fact that opens "Superseded ..." without naming a canonical id (20 in knowledge/ today,
    // e.g. F-1284) is a closed note pointing at its replacement: it is treated like an unresolvable
    // pointer, not as a current answer. Door-only; the status field is the fact layer's, left untouched.
    const real = new Map();
    const pointers = [];
    const put = (f, score, extra = {}) => {
      const cur = real.get(f.fid);
      if (cur && cur.score >= score) return;
      real.set(f.fid, { id: f.fid, text: f.text, line: f.line, status: 'active', score, ...flags(f), ...extra });
    };
    const closedNote = (f) => /^Superseded\b/.test(f.text) && !core.isStubText(f.text);
    if (!verdict.unrecorded) {
      for (const h of ranked.hits) {
        const f = poolById.get(h.fid);
        if (closedNote(f)) { pointers.push({ id: f.fid, text: f.text, line: f.line, status: 'active', score: h.score, pointer: true }); continue; }
        if (!core.isStubText(f.text)) { put(f, h.score); continue; }
        const target = core.resolvePointer(f, byId, 3);
        const tf = target && poolById.get(target.fid);
        if (tf) put(tf, h.score, { via_pointer: f.fid });
        else pointers.push({ id: f.fid, text: f.text, line: f.line, status: 'active', score: h.score, pointer: true });
      }
    }
    const order = (a, b) => (b.score - a.score) || cmp(a.id, b.id);
    let rows = [...real.values()].sort(order).map((r) => ({ ...r, fusion_score: r.score, rerank_score: null }));

    if (o.rerank && rows.length) {
      const refused = await rerankStage({ rows, o, env, rerankOne, warn });
      if (refused) return out(2, '', refused);
      if (warn.some((w) => w.startsWith('RERANK_UNAVAILABLE'))) degraded.push('RERANK_UNAVAILABLE');
    }
    rows = tieredOrder(rows);
    const hits = [...rows, ...pointers.sort(order).map((r) => ({ ...r, fusion_score: r.score, rerank_score: null }))].slice(0, o.top);
    const unrecorded = verdict.unrecorded || hits.length === 0;
    if (!ranked.hits.length) warn.push('NO_CANDIDATES: empty candidate pool');

    let history;
    if (o.history) {
      const hseen = new Set();
      const sup = all.filter((f) => f.status === 'superseded' && !hseen.has(f.fid) && hseen.add(f.fid));
      history = scan(o.query, sup, { topK: 5, now, aliases, wantSemantic: false, snippetChars: Infinity }).hits
        .map((h) => ({ id: h.fid, text: sup.find((f) => f.fid === h.fid).text, status: 'superseded', score: h.score }));
    }
    result = { unrecorded, hits: unrecorded ? [] : hits, coverage: verdict.coverage, history };
  } catch (e) {
    return out(2, '', `${(e && e.code) || 'UNEXPECTED'}: ${e && e.message}\n`);
  }

  const ms = Math.round(performance.now() - t0);
  logDoor(root, { via: 'lookup', q: o.query, n_hits: result.hits.length, status: result.unrecorded ? 'unrecorded' : 'ok', degraded, ms });
  const stderr = warn.length ? warn.join('\n') + '\n' : '';
  const trimmed = (r) => r.text.replace(/\s+/g, ' ');
  if (o.contract) {
    const body = {
      status: result.unrecorded ? 'unrecorded' : 'ok',
      hits: result.hits.map((r) => {
        const h = { id: r.id, text: r.text, status: r.status, score: r.score };
        if (r.rerank_score !== null && r.rerank_score !== undefined) h.rerank_score = r.rerank_score;
        for (const k of ['via_pointer', 'stale', 'echo', 'window_note', 'pointer']) if (r[k] !== undefined) h[k] = r[k];
        return h;
      }),
      degraded,
    };
    if (result.history) body.history = result.history;
    return out(0, JSON.stringify(body) + '\n', stderr);
  }
  if (o.json) {
    const legacy = result.hits.map((r) => ({ id: r.id, score: r.rerank_score ?? r.fusion_score, fusion_score: r.fusion_score, rerank_score: r.rerank_score, text: r.line }));
    return out(0, JSON.stringify(legacy) + '\n', stderr);
  }
  if (result.unrecorded) return out(0, 'Unrecorded\n', stderr);
  return out(0, result.hits.map((r) => {
    const s = r.rerank_score !== null && r.rerank_score !== undefined ? String(r.rerank_score) : r.fusion_score.toFixed(4);
    const label = r.pointer ? ' [pointer]' : r.via_pointer ? ` [via ${r.via_pointer}]` : '';
    return `${r.id}  ${s}  ${trimmed({ text: r.line }).slice(0, TEXT_PREVIEW_CHARS)}${label}`;
  }).join('\n') + '\n', stderr);
}

// ---------- command ----------
export async function runLookupCmd({ root = ROOT_DEFAULT, args = [], env = process.env, deps = {} } = {}) {
  const out = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });
  const warn = [];

  const parsed = parseArgs(args);
  if (parsed.error) return out(1, '', `USAGE: ${parsed.error}\n${LOOKUP_USAGE}\n`);
  const o = parsed.opts;
  if (o.help) return out(0, LOOKUP_USAGE + '\n');
  if (!o.query) return out(1, '', `USAGE: lookup needs a non-blank query\n${LOOKUP_USAGE}\n`);

  // M4: loopback check FIRST, before any stage, only when rerank is on.
  if (o.rerank) {
    try { assertLoopbackUrl(env.OLLAMA_URL || 'http://127.0.0.1:11434', { code: 'RERANK_REMOTE_REFUSED', strict: true }); }
    catch (e) { return out(2, '', `RERANK_REMOTE_REFUSED: ${e.message}\n`); }
  }

  // Default path = the door. The injected-engine path below (deps.keywordSearch / semanticQuery /
  // textFor) is the pre-door two-list pipeline, kept byte-for-byte for the tests and embedders that inject engines.
  if (!(deps.keywordSearch || deps.semanticQuery || deps.textFor)) return runDoor({ root, o, env, deps });
  if (o.contract) return out(1, '', `USAGE: --contract needs the door (no injected engines)\n${LOOKUP_USAGE}\n`);

  // Shared corpus scan (keyword stage + text resolution use the same corpus).
  let corpusCache = null;
  const getCorpus = () => {
    if (!corpusCache) {
      corpusCache = [];
      for (const f of scanCorpus(root)) corpusCache.push({ id: f.id, text: f.text });
    }
    return corpusCache;
  };
  let textMap = null;
  const keywordSearch = deps.keywordSearch || ((q) => keywordCorpus(q, getCorpus(), K1));
  const semanticQuery = deps.semanticQuery || defaultSemanticQuery;
  const rerankOne = deps.rerankOne || defaultRerankOne;
  const textFor = deps.textFor || ((id) => {
    if (!textMap) {
      textMap = new Map();
      for (const f of getCorpus()) if (!textMap.has(f.id)) textMap.set(f.id, f.text);
    }
    return textMap.get(id);
  });

  try {
    // Stage 1
    const kwHits = (await keywordSearch(o.query, { tier: 'fts' })) || [];
    const kwIds = kwHits.map((h) => h && h.id).filter(Boolean).slice(0, K1);

    let semIds = [];
    try {
      const semHits = (await semanticQuery({ root, query: o.query.slice(0, SEM_MAX_CHARS), k: K2, env })) || [];
      semIds = semHits.map((h) => h && h.id).filter(Boolean).slice(0, K2);
    } catch (e) {
      const code = e && e.code;
      if (code === 'INDEX_EMPTY') warn.push('SEMANTIC_INDEX_EMPTY: no embedding index, keyword-only');
      else if (code === 'INDEX_CORRUPT' || code === 'EMBED_REMOTE_REFUSED') {
        return out(2, '', `${code}: ${e.message}\n`);
      } else if (typeof code === 'string' && /^(MODEL_|EMBED_)/.test(code)) {
        warn.push(`SEMANTIC_UNAVAILABLE: ${e.message}, keyword-only`);
      } else throw e;
    }

    // Stage 2
    let fused = fuseRRF([kwIds, semIds]);

    // Text resolution (M6): drop unresolved ids with a warning.
    const resolved = fused.map((r) => ({ ...r, text: textFor(r.id) }));
    const withText = resolved.filter((r) => typeof r.text === 'string');
    for (const r of resolved) if (typeof r.text !== 'string') warn.push(`TEXT_UNRESOLVED ${r.id}`);
    // Deviation: if NO id resolves (resolver wholly empty), keep rows with empty text
    // rather than returning nothing; the warnings above still fire.
    fused = (withText.length ? withText : resolved).map((r) => ({ ...r, text: r.text ?? '' }));

    if (!fused.length) {
      warn.push('NO_CANDIDATES: empty candidate pool');
      return out(0, o.json ? '[]\n' : '', warn.join('\n') + '\n');
    }

    // Stage 3 (sequential; first failure aborts the whole stage, M2/M7)
    const rows = fused.map((r) => ({ id: r.id, fusion_score: r.fusion_score, rerank_score: null, text: r.text }));
    if (o.rerank) {
      const refused = await rerankStage({ rows, o, env, rerankOne, warn });
      if (refused) return out(2, '', refused);
    }

    // M1 tiered ordering
    const final = tieredOrder(rows).slice(0, o.top)
      .map((r) => ({ id: r.id, score: r.rerank_score ?? r.fusion_score, fusion_score: r.fusion_score, rerank_score: r.rerank_score, text: r.text }));

    let stdout;
    if (o.json) stdout = JSON.stringify(final) + '\n';
    else {
      stdout = final.map((r) => {
        const s = r.rerank_score !== null ? String(r.rerank_score) : r.fusion_score.toFixed(4);
        return `${r.id}  ${s}  ${r.text.replace(/\s+/g, ' ').slice(0, TEXT_PREVIEW_CHARS)}`;
      }).join('\n') + '\n';
    }
    return out(0, stdout, warn.length ? warn.join('\n') + '\n' : '');
  } catch (e) {
    return out(2, '', `${(e && e.code) || 'UNEXPECTED'}: ${e && e.message}\n`);
  }
}

// Direct CLI: node scripts/lookup.mjs "query" ...
import { pathToFileURL } from 'node:url';
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const r = await runLookupCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: process.argv.slice(2) });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  process.exitCode = r.code;
}
