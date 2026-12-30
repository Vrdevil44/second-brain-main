#!/usr/bin/env node
// golden-run — retrieval-sensitive regression runner (Wave 4, C1-C3).
//
// eval-v0/eval-gate only prove a needle exists somewhere in the repo; they never call a
// retrieval path. This runner executes the REAL entry point for an engine and checks the
// hits it RETURNS against .brain/eval/golden-queries.jsonl.
//
//   node scripts/golden-run.mjs --engine grep|fts|semantic|lookup|door|all [--json]
//        [--rerank on|off]            lookup/door rerank leg (default off: deterministic, no LLM calls)
//        [--queries PATH] [--top N]   needle window (default 3)
//        [--write-baseline PATH]      record every available engine to PATH
//        [--compare PATH]             compare against a baseline; exit 1 on any pass:true -> pass:false
//
// Engines (entry point each one runs):
//   grep      node scripts/brain.mjs search <q> --json      (every-word AND match over fact lines)
//   fts       node scripts/search.mjs <q> --tier fts --json (FTS5, .brain/brain.db)
//   semantic  node scripts/brain.mjs semantic --query <q> --json (cosine over .brain/embeddings.jsonl; needs loopback Ollama)
//   lookup    node scripts/lookup.mjs <q> --json            (keyword + semantic RRF [+ rerank]; the pre-door path)
//   door      node scripts/lookup.mjs <q> --contract        (the Wave 4 contract output)
//   ask       retrieveFacts() from the ask bundle, in-process, keyword-only (evidence for the Option A/B choice; not part of `all`)
//
// Pass rules per kind (needles are checked against the text of the top-N hits, N=3):
//   exact|relation|paraphrase|move  every needle in the top-N text AND top hit's F-ID in expect_fid
//   unrecorded                      zero hits (door: status "unrecorded")
//   superseded|dormant              no forbid F-ID anywhere in the result set; when expect_fid is given it
//                                   must also be present (so an empty result cannot pass by silence)
//   ambiguous                       report-only; never counted in pass_count/total
//
// Read-only for the repo. Known pre-existing side effect, NOT a write violation: search.mjs reindexes on
// every call and writes .brain/brain.db (gitignored, rebuildable); the fts engine therefore touches it.
// Comparison is only valid in the same environment: the availability set must match the baseline's.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scanCorpus } from './semantic-retrieval.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.BRAIN_ROOT || join(HERE, '..'));
export const NEEDLE_TOP_N = 3;
const RESULT_TOP = 10;
const ENGINES = ['grep', 'fts', 'semantic', 'lookup', 'door', 'ask'];
const COUNTED = (q) => q.kind !== 'ambiguous' && !q.report_only;
const FID = /\[?(F-\d{4,})\]?/;

export function loadQueries(path) {
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// ---- pass/fail (pure) ----------------------------------------------------------------------
// hits: [{fid, text}] in rank order. status: door-only "ok"|"unrecorded".
export function judge(q, hits, { status = null, topN = NEEDLE_TOP_N } = {}) {
  const expectFid = q.expect_fid || [];
  const rank = hits.findIndex((h) => h.fid && expectFid.includes(h.fid));
  const rank_of_expected = rank < 0 ? null : rank + 1;
  const top_fid = hits[0] ? hits[0].fid || null : null;
  let pass;
  if (q.kind === 'ambiguous' || q.report_only) pass = null;
  else if (q.kind === 'unrecorded') pass = status ? status === 'unrecorded' : hits.length === 0;
  else if (q.kind === 'superseded' || q.kind === 'dormant') {
    const got = new Set(hits.map((h) => h.fid));
    pass = !(q.forbid || []).some((id) => got.has(id)) && (!expectFid.length || rank_of_expected !== null);
  } else {
    const window = hits.slice(0, topN).map((h) => h.text).join('\n');
    pass = (q.expect || []).every((n) => window.includes(n)) && Boolean(top_fid) && expectFid.includes(top_fid);
  }
  return { pass, top_fid, rank_of_expected };
}

export function summarize(rows, queries) {
  const counted = new Set(queries.filter(COUNTED).map((q) => q.id));
  const by_kind = {};
  let pass_count = 0, total = 0;
  for (const r of rows) {
    if (!counted.has(r.id)) continue;
    const k = queries.find((q) => q.id === r.id).kind;
    by_kind[k] = by_kind[k] || { pass: 0, total: 0 };
    by_kind[k].total++; total++;
    if (r.pass === true) { by_kind[k].pass++; pass_count++; }
  }
  return { pass_count, total, by_kind };
}

// ---- engines (each runs the real entry point) -----------------------------------------------
function run(args, env = {}) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, BRAIN_ROOT: ROOT, BRAIN_CALLER: 'golden-run', ...env },
  });
  return { ...r, ms: Math.round(performance.now() - t0) };
}
const fidOf = (text) => (FID.exec(text) || [])[1] || null;

let _texts = null;
function semanticTexts() { // the semantic CLI returns {id, score}; the judge needs the fact text
  if (!_texts) _texts = new Map(scanCorpus(ROOT).map((f) => [f.id, f.text]));
  return _texts;
}
let _ask = null;
function askRetrieve(q) {
  if (!_ask) throw new Error('ask engine not loaded');
  return _ask.retrieveFacts(q, { root: ROOT, semantic: false });
}

function engineRunner(engine, { rerank }) {
  const script = (n) => join(HERE, n);
  const lookupFlags = rerank ? [] : ['--no-rerank'];
  return (q) => {
    if (engine === 'grep') {
      const r = run([script('brain.mjs'), 'search', q, '--json']);
      const o = JSON.parse(r.stdout || '{}');
      return { ms: r.ms, hits: (o.results || []).slice(0, RESULT_TOP).map((h) => ({ fid: fidOf(h.text.slice(0, 12)), text: h.text })) };
    }
    if (engine === 'fts') {
      const r = run([script('search.mjs'), q, '--tier', 'fts', '--json']);
      const o = JSON.parse(r.stdout || '{}');
      return { ms: r.ms, hits: (o.hits || []).slice(0, RESULT_TOP).map((h) => ({ fid: h.id || null, text: h.text || '' })) };
    }
    if (engine === 'semantic') {
      const r = run([script('brain.mjs'), 'semantic', '--query', q, '--top', String(RESULT_TOP), '--json']);
      if (r.status) throw new Error((r.stderr || 'semantic failed').trim().split('\n')[0]);
      const o = JSON.parse(r.stdout || '{}');
      const texts = semanticTexts();
      return { ms: r.ms, hits: (o.hits || o.results || []).map((h) => ({ fid: h.id || null, text: h.text || texts.get(h.id) || '' })) };
    }
    if (engine === 'lookup') {
      const r = run([script('lookup.mjs'), q, '--json', '--top', String(RESULT_TOP), ...lookupFlags]);
      if (r.status) throw new Error((r.stderr || 'lookup failed').trim().split('\n')[0]);
      return { ms: r.ms, hits: JSON.parse(r.stdout || '[]').map((h) => ({ fid: h.id, text: h.text })) };
    }
    if (engine === 'ask') {
      const t0 = performance.now();
      const r = askRetrieve(q);
      return { ms: Math.round(performance.now() - t0), hits: r.hits.map((h) => ({ fid: h.fid, text: h.snippet })) };
    }
    if (engine === 'door') {
      const r = run([script('lookup.mjs'), q, '--contract', '--top', String(RESULT_TOP), ...lookupFlags]);
      if (r.status) throw new Error((r.stderr || 'door failed').trim().split('\n')[0]);
      const o = JSON.parse(r.stdout || '{}');
      return { ms: r.ms, status: o.status, hits: (o.hits || []).map((h) => ({ fid: h.id, text: h.text })) };
    }
    throw new Error(`unknown engine ${engine}`);
  };
}

// ---- environment (C2) -----------------------------------------------------------------------
export function probeEnv({ rerank = false } = {}) {
  const url = (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const emb = existsSync(join(ROOT, '.brain', 'embeddings.jsonl'));
  let ollama = false, reason = '';
  try {
    const r = spawnSync('curl', ['-s', '-m', '2', `${url}/api/tags`], { encoding: 'utf8' });
    ollama = r.status === 0 && /"models"/.test(r.stdout || '');
    if (!ollama) reason = `ollama not reachable at ${url}`;
  } catch { reason = 'curl unavailable'; }
  const why = (a, b) => [a, b].filter(Boolean).join('; ');
  const sem = emb && ollama;
  return {
    engines_available: {
      grep: true, fts: existsSync(join(HERE, 'search.mjs')), ollama, embeddings_file: emb, semantic: sem, rerank: ollama,
    },
    reasons: {
      grep: 'brain.mjs search, always available',
      fts: 'search.mjs; index rebuilt on every call (.brain/brain.db)',
      semantic: sem ? 'embeddings file present and ollama reachable' : why(!emb && '.brain/embeddings.jsonl absent', !ollama && reason),
      rerank: ollama ? 'ollama reachable' : reason,
    },
    rerank_setting: rerank ? 'on' : 'off',
    node: process.version,
  };
}

function gitSha() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

export async function runEngine(engine, queries, { rerank = false, topN = NEEDLE_TOP_N } = {}) {
  if (engine === 'ask' && !_ask) _ask = await import(pathToFileURL(join(ROOT, 'local-max/ask/v1/ask.mjs')).href);
  const exec = engineRunner(engine, { rerank });
  const rows = [];
  for (const q of queries) {
    let res, error = null;
    try { res = exec(q.q); } catch (e) { error = e.message; res = { ms: 0, hits: [] }; }
    const j = judge(q, res.hits, { status: res.status || null, topN });
    rows.push({ id: q.id, path: engine, pass: error ? (j.pass === null ? null : false) : j.pass, top_fid: j.top_fid, latency_ms: res.ms, rank_of_expected: j.rank_of_expected, ...(error ? { error } : {}) });
  }
  return rows;
}

// ---- compare --------------------------------------------------------------------------------
export function compareToBaseline(baseline, env, rows, queries, basePath) {
  const same = JSON.stringify(Object.entries(baseline.env.engines_available).sort())
    === JSON.stringify(Object.entries(env.engines_available).sort()) && baseline.env.rerank_setting === env.rerank_setting;
  if (!same) return { valid: false, regressions: [], improvements: [] };
  const was = new Map(baseline.queries.filter((r) => r.path === basePath).map((r) => [r.id, r]));
  const regressions = [], improvements = [];
  for (const r of rows) {
    const b = was.get(r.id);
    if (!b || r.pass === null) continue;
    if (b.pass === true && r.pass === false) regressions.push(r.id);
    if (b.pass === false && r.pass === true) improvements.push(r.id);
  }
  return { valid: true, regressions, improvements };
}

// ---- CLI ------------------------------------------------------------------------------------
function parse(argv) {
  const o = { engine: 'lookup', json: false, rerank: false, queries: join(ROOT, '.brain/eval/golden-queries.jsonl'), top: NEEDLE_TOP_N };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--engine') o.engine = argv[++i];
    else if (a === '--rerank') o.rerank = argv[++i] === 'on';
    else if (a === '--queries') o.queries = resolve(argv[++i]);
    else if (a === '--top') o.top = parseInt(argv[++i], 10);
    else if (a === '--write-baseline') o.write = resolve(argv[++i]);
    else if (a === '--compare') o.compare = resolve(argv[++i]);
    else { console.error(`golden-run: unknown argument ${a}`); process.exit(2); }
  }
  if (o.engine !== 'all' && !ENGINES.includes(o.engine)) { console.error('golden-run: --engine grep|fts|semantic|lookup|door|ask|all'); process.exit(2); }
  return o;
}

async function main() {
  const o = parse(process.argv.slice(2));
  const queries = loadQueries(o.queries);
  const env = probeEnv({ rerank: o.rerank });
  const wanted = o.engine === 'all' ? ENGINES.filter((e) => e !== 'door') : [o.engine];
  const out = { recorded_at: new Date().toISOString(), git_sha: gitSha(), env, queries: [], summary: {}, skipped: {} };
  for (const e of wanted) {
    if (e === 'semantic' && !env.engines_available.semantic) { out.skipped[e] = env.reasons.semantic; continue; }
    const rows = await runEngine(e, queries, { rerank: o.rerank, topN: o.top });
    out.queries.push(...rows);
    out.summary[e] = summarize(rows, queries);
  }
  let exit = 0;
  if (o.compare) {
    const baseline = JSON.parse(readFileSync(o.compare, 'utf8'));
    out.compare = {};
    for (const e of wanted) {
      if (!out.summary[e]) continue;
      // door is lookup's successor: it is held to the lookup baseline
      const basePath = e === 'door' ? 'lookup' : e;
      const c = compareToBaseline(baseline, env, out.queries.filter((r) => r.path === e), queries, basePath);
      out.compare[e] = c;
      if (!c.valid) exit = Math.max(exit, 3); else if (c.regressions.length) exit = Math.max(exit, 1);
    }
  }
  if (o.write) writeFileSync(o.write, JSON.stringify(out, null, 2) + '\n');
  if (o.json) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  else {
    console.log(`golden-run @ ${out.git_sha}  rerank=${env.rerank_setting}  engines: ${Object.entries(env.engines_available).map(([k, v]) => `${k}=${v ? 'up' : 'DOWN'}`).join(' ')}`);
    for (const [e, why] of Object.entries(out.skipped)) console.log(`  ${e}: NOT MEASURED (${why})`);
    for (const e of wanted) {
      const s = out.summary[e]; if (!s) continue;
      console.log(`  ${e}: ${s.pass_count}/${s.total}  ${Object.entries(s.by_kind).map(([k, v]) => `${k} ${v.pass}/${v.total}`).join('  ')}`);
      if (out.compare) {
        const c = out.compare[e];
        console.log(c.valid ? `    vs baseline: regressions [${c.regressions.join(' ')}] improvements [${c.improvements.join(' ')}]` : '    vs baseline: INVALID (engine availability set differs from baseline; comparison refused)');
      }
    }
  }
  process.exitCode = exit;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
