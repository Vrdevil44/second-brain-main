#!/usr/bin/env node
// bench-ppr-relsearch — Wave 4 (C12): measure ppr-retrieval.mjs and relsearch.mjs against the door so the
// keep / shim / delete decision is numbers, not taste. Read-only (spawns the real CLIs; ppr's FTS seeding
// refreshes .brain/brain.db exactly as it always does).
//
//   node scripts/bench-ppr-relsearch.mjs [--json]
//
// ppr-retrieval  : full golden set, same pass rules as golden-run (kind-aware), CLI wall time per query.
// relsearch      : NOT a free-text retriever, so it is judged only on the relation queries (b*) and by the
//                  relation-specific check: given "what contradicts F-0792", does the door return what
//                  `relsearch --fact F-0792` returns?
// Decision rule (brief): delete ONLY IF strict subset AND no box caller AND owner-visible in the report;
// keep as engine if it answers any golden query the door misses; otherwise keep as shim.
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadQueries, judge, summarize, runEngine } from './golden-run.mjs';
import { loadDoorFacts } from './lookup.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.BRAIN_ROOT || join(HERE, '..'));
const queries = loadQueries(join(ROOT, '.brain/eval/golden-queries.jsonl'));
const env = { ...process.env, BRAIN_ROOT: ROOT, BRAIN_CALLER: 'bench' };
const texts = new Map(loadDoorFacts(ROOT).map((f) => [f.fid, f.line]));
const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : null; };

function runPpr(q) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [join(HERE, 'ppr-retrieval.mjs'), '--query', q, '--top', '10'], { cwd: ROOT, encoding: 'utf8', env, timeout: 120000 });
  const ms = Math.round(performance.now() - t0);
  let hits = [];
  try { hits = JSON.parse(r.stdout || '[]').map((h) => ({ fid: /^F-\d+$/.test(h.id) ? h.id : null, text: texts.get(h.id) || '', node: h.id })); } catch { /* error -> no hits */ }
  return { ms, hits, error: r.status ? (r.stderr || '').trim().split('\n')[0] : null };
}

const pprRows = queries.map((q) => {
  const res = runPpr(q.q);
  const j = judge(q, res.hits);
  return { id: q.id, kind: q.kind, pass: j.pass, top_fid: j.top_fid, ms: res.ms, n: res.hits.length, error: res.error };
});
const doorRows = await runEngine('door', queries, { rerank: false });
const doorPass = new Map(doorRows.map((r) => [r.id, r.pass]));
const counted = queries.filter((q) => q.kind !== 'ambiguous');
const pprPass = counted.filter((q) => pprRows.find((r) => r.id === q.id).pass === true).map((q) => q.id);
const doorPassIds = counted.filter((q) => doorPass.get(q.id) === true).map((q) => q.id);
const pprOnly = pprPass.filter((id) => !doorPassIds.includes(id));
const doorOnly = doorPassIds.filter((id) => !pprPass.includes(id));

// ---- relsearch ------------------------------------------------------------------------------
const rel = (args) => {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, [join(HERE, 'relsearch.mjs'), ...args, '--json'], { cwd: ROOT, encoding: 'utf8', env });
  return { ms: Math.round(performance.now() - t0), out: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
};
const relCheck = [];
for (const [fid, q] of [['F-0792', 'what contradicts F-0792'], ['F-0758', 'what does F-0758 support'], ['F-0008', 'what does F-0008 cause'], ['F-0761', 'what relations does F-0761 have']]) {
  const rs = rel(['--fact', fid]);
  const neighbours = new Set((rs.out || []).map((e) => (e.from === fid ? e.to : e.from)));
  const d = spawnSync(process.execPath, [join(HERE, 'lookup.mjs'), q, '--contract', '--no-rerank', '--top', '10'], { cwd: ROOT, encoding: 'utf8', env });
  const doorIds = new Set((JSON.parse(d.stdout || '{"hits":[]}').hits || []).map((h) => h.id));
  const found = [...neighbours].filter((n) => doorIds.has(n));
  relCheck.push({ fact: fid, query: q, relsearch_neighbours: [...neighbours], door_returned_self: doorIds.has(fid), door_returned_neighbours: found, recall: neighbours.size ? found.length / neighbours.size : null });
}
const relQueries = queries.filter((q) => q.kind === 'relation');
const relDoor = relQueries.map((q) => doorPass.get(q.id));

const report = {
  ppr: {
    passing: pprPass.length, of: counted.length, pass_ids: pprPass,
    latency_ms: { median: pct(pprRows.map((r) => r.ms), 0.5), p95: pct(pprRows.map((r) => r.ms), 0.95) },
    answers_that_door_does_not: pprOnly, door_answers_that_ppr_does_not: doorOnly, strict_subset_of_door: pprOnly.length === 0,
    errors: pprRows.filter((r) => r.error).length,
    by_kind: summarize(pprRows.map((r) => ({ id: r.id, pass: r.pass })), queries).by_kind,
  },
  door: {
    passing: doorPassIds.length, of: counted.length,
    latency_ms: { median: pct(doorRows.map((r) => r.latency_ms), 0.5), p95: pct(doorRows.map((r) => r.latency_ms), 0.95) },
  },
  relsearch: {
    note: 'not a free-text retriever; judged only on relation queries and a relation-specific check',
    free_text_relation_queries: { door_passes: relDoor.filter(Boolean).length, of: relQueries.length },
    relation_check: relCheck,
    latency_ms_single_call: rel(['--types']).ms,
  },
};
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  const p = report.ppr;
  console.log(`ppr-retrieval : ${p.passing}/${p.of} golden  latency median ${p.latency_ms.median}ms p95 ${p.latency_ms.p95}ms  errors ${p.errors}`);
  console.log(`door          : ${report.door.passing}/${report.door.of} golden  latency median ${report.door.latency_ms.median}ms p95 ${report.door.latency_ms.p95}ms`);
  console.log(`ppr answers the door misses: [${p.answers_that_door_does_not}]  door answers ppr misses: ${p.door_answers_that_ppr_does_not.length}  strict subset of door: ${p.strict_subset_of_door}`);
  for (const r of report.relsearch.relation_check) console.log(`relsearch ${r.fact}: ${r.relsearch_neighbours.length} neighbour(s) [${r.relsearch_neighbours}], door "${r.query}" returned self=${r.door_returned_self} neighbours=[${r.door_returned_neighbours}]`);
  console.log(`relsearch free-text relation queries the door passes: ${report.relsearch.free_text_relation_queries.door_passes}/${report.relsearch.free_text_relation_queries.of}`);
}
