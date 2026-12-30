#!/usr/bin/env node
// sync-estimate — sync dial v2 (spec rev.2.1 §4b). LOCAL-ONLY, zero-dependency, pure: no network, no writes,
// no clock. History-first ETA: .brain/sync-log.jsonl ok-row durations, then .sync-stats counters, then an honest
// "estimating…". Exported for relay.sh (via the CLI below), the `brain sync-dial` mirror, and tests.
//   node scripts/sync-estimate.mjs --json --bytes N --captures N [--log <sync-log.jsonl>] [--stats <.sync-stats>]
// Exit codes: 0 ok · 2 usage.
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WINDOW = 10;
const NO_HISTORY_WORDS = 'estimating…';

// JS port of relay.sh human_eta() — the mapping table is pinned by a golden test.
export function humanEta(sec) {
  const s = Number.isFinite(sec) ? Math.trunc(sec) : 0;
  if (s <= 5) return 'a few seconds';
  if (s < 90) return `~${s} sec`;
  const m = Math.floor((s + 30) / 60);
  return m === 1 ? '~1 min' : `~${m} min`;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const str = (v) => (typeof v === 'string' ? v : '');

// Single ordering rule: `at` (UTC ISO) ascending, run_id tiebreak. Unknown schema_version rows are ignored.
export function orderOkRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r === 'object' && r.status === 'ok' && r.schema_version === 1)
    .map((r, i) => ({ r, i }))
    .sort((a, b) => str(a.r.at).localeCompare(str(b.r.at)) || str(a.r.run_id).localeCompare(str(b.r.run_id)) || a.i - b.i)
    .map((x) => x.r);
}

// Lower-middle median (even count -> the lower of the two middle values).
export function lowerMedian(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  return s[(s.length - 1) >> 1];
}

// "bytes seconds runs" (relay .sync-stats) -> {bytes, seconds, runs}; garbage -> zeros.
export function parseSyncStats(text) {
  const p = str(text).trim().split(/\s+/).map(Number);
  const [bytes, seconds, runs] = [0, 1, 2].map((i) => (isNum(p[i]) ? p[i] : 0));
  return { bytes, seconds, runs };
}

function statement(pendingCaptures, pendingBytes, avgDur, etaWords, basis) {
  const head = `${pendingCaptures} captures, ${pendingBytes} bytes`;
  if (basis === 'no-history') return `${head} — no sync history yet, estimating… (no-history)`;
  return `${head} — last syncs averaged ${Math.round(avgDur)}s, expecting ~${etaWords.replace(/^~/, '')} (${basis})`;
}

export function estimate({ pendingBytes = 0, pendingCaptures = 0, okRows = [], syncStats = null } = {}) {
  const pb = isNum(pendingBytes) ? Math.trunc(pendingBytes) : 0;
  const pc = isNum(pendingCaptures) ? Math.trunc(pendingCaptures) : 0;
  const win = orderOkRows(okRows).slice(-WINDOW);
  const done = (eta_s, avg_bps, basis, avgDur) => {
    const eta_words = eta_s === null ? NO_HISTORY_WORDS : humanEta(eta_s);
    return { eta_s, eta_words, avg_bps, basis, statement: statement(pc, pb, avgDur, eta_words, basis) };
  };

  // throughput: Σbytes/Σduration over rows carrying both numbers; Σduration=0 or Σbytes=0 -> unusable
  const both = win.filter((r) => isNum(r.bytes) && isNum(r.duration_s));
  const sumB = both.reduce((a, r) => a + r.bytes, 0);
  const sumD = both.reduce((a, r) => a + r.duration_s, 0);
  if (sumD > 0 && sumB > 0) {
    return done(Math.ceil((pb * sumD) / sumB), Math.floor(sumB / sumD), 'throughput', sumD / both.length);
  }

  // history: median duration scaled by pendingCaptures / max(medianCaptures, 1)
  const durs = win.filter((r) => isNum(r.duration_s) && r.duration_s > 0);
  if (durs.length) {
    const medDur = lowerMedian(durs.map((r) => r.duration_s));
    const medCap = lowerMedian(durs.filter((r) => isNum(r.captures)).map((r) => r.captures));
    const eta = Math.ceil((medDur * pc) / Math.max(medCap ?? 0, 1));
    return done(eta, 0, 'history', durs.reduce((a, r) => a + r.duration_s, 0) / durs.length);
  }

  // sync-stats cumulative counters (runs>0), same throughput formula
  const st = syncStats && typeof syncStats === 'object' ? syncStats : null;
  if (st && isNum(st.runs) && st.runs > 0 && isNum(st.bytes) && isNum(st.seconds) && st.bytes > 0 && st.seconds > 0) {
    return done(Math.ceil((pb * st.seconds) / st.bytes), Math.floor(st.bytes / st.seconds), 'sync-stats', st.seconds / st.runs);
  }

  return done(null, 0, 'no-history', 0);
}

// Tolerant jsonl reader: malformed lines skipped (the caller only needs ok rows here).
export function parseJsonl(text) {
  const rows = [];
  let malformed = 0;
  for (const line of str(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === 'object' && !Array.isArray(o)) rows.push(o); else malformed++;
    } catch { malformed++; }
  }
  return { rows, malformed };
}

const readOr = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };

export function main(argv, root = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'))) {
  const opt = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const known = new Set(['--json', '--bytes', '--captures', '--log', '--stats']);
  const flagArgs = argv.filter((a) => a.startsWith('--'));
  const intOpt = (f) => { const v = opt(f); return v === undefined ? 0 : (/^\d+$/.test(v) ? Number(v) : NaN); };
  const pendingBytes = intOpt('--bytes');
  const pendingCaptures = intOpt('--captures');
  if (flagArgs.some((f) => !known.has(f)) || Number.isNaN(pendingBytes) || Number.isNaN(pendingCaptures)) {
    console.error('usage: sync-estimate.mjs [--json] --bytes N --captures N [--log <sync-log.jsonl>] [--stats <.sync-stats>]');
    return 2;
  }
  const okRows = parseJsonl(readOr(opt('--log') || join(root, '.brain', 'sync-log.jsonl'))).rows;
  const syncStats = opt('--stats') ? parseSyncStats(readOr(opt('--stats'))) : null;
  const est = estimate({ pendingBytes, pendingCaptures, okRows, syncStats });
  console.log(argv.includes('--json') ? JSON.stringify(est) : est.statement);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
