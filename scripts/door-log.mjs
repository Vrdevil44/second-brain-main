#!/usr/bin/env node
// door-log — failure-safe call log for the retrieval door and its logging shims (Wave 4, C9).
//
// WHAT: one JSON line per call of an entry point: the door (lookup) and the old entry points that
// stay callable with frozen output (search.mjs, `brain semantic --query`, `brain search`).
// WHERE: <root>/.brain/door-log.jsonl — gitignored, per-clone, NOT knowledge/. Only written when
// <root>/.brain/ already exists (a log never creates directories). BRAIN_DOOR_LOG=off disables it.
// FIELDS: {v:1, ts, via:'lookup'|'search-fts'|'search-grep'|'semantic', caller, q, n_hits, status, degraded[], ms}
//   caller = env BRAIN_CALLER if the caller set one, else null (box-side callers are unknown today).
//   q is cut to 200 chars. The log is local to the machine that ran the call.
// SAFETY: logDoor never throws, never writes to stdout/stderr, never waits on a lock, and bounds the
// file: past MAX_BYTES it keeps only the newest KEEP_LINES lines (best effort; a lost race loses log lines,
// never an answer). An unwritable path or read-only filesystem changes nothing about the caller.
// WHO READS IT: `node scripts/door-log.mjs --report [--days 30]` (and brain doctor, which warns when the
// door degraded on a corrupt embeddings index).
// RETIRING A SHIM: an old entry point is a retirement candidate when, over a window of >= 30 days of log
// history, it has ZERO calls from callers other than the test suite (caller unset counts as a real caller).
// Until a log has 30 days of history the report says INSUFFICIENT HISTORY, never RETIRABLE. Deleting or
// delegating a shim is an owner decision in a later wave, not something this module does.
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DOOR_LOG_REL = '.brain/door-log.jsonl';
export const MAX_BYTES = 1024 * 1024;
export const KEEP_LINES = 2000;
export const VIAS = ['lookup', 'search-fts', 'search-grep', 'semantic'];

export function logDoor(root, entry) {
  try {
    if (process.env.BRAIN_DOOR_LOG === 'off') return;
    if (!root || !existsSync(join(root, '.brain'))) return;
    const path = join(root, DOOR_LOG_REL);
    const line = JSON.stringify({
      v: 1, ts: new Date().toISOString(), via: entry.via, caller: entry.caller ?? process.env.BRAIN_CALLER ?? null,
      q: String(entry.q ?? '').slice(0, 200), n_hits: entry.n_hits ?? null, status: entry.status ?? null,
      degraded: entry.degraded || [], ms: entry.ms ?? null,
    });
    appendFileSync(path, line + '\n');
    if (statSync(path).size > MAX_BYTES) {
      const tail = readFileSync(path, 'utf8').split('\n').filter(Boolean).slice(-KEEP_LINES);
      const tmp = path + '.tmp';
      writeFileSync(tmp, tail.join('\n') + '\n');
      renameSync(tmp, path);
    }
  } catch { /* a log must never change an exit code or an answer */ }
}

export function readDoorLog(root) {
  try {
    return readFileSync(join(root, DOOR_LOG_REL), 'utf8').split('\n').filter(Boolean).flatMap((l) => {
      try { return [JSON.parse(l)]; } catch { return []; }
    });
  } catch { return []; }
}

// {via: {calls, callers:{name:n}, last, retirable}} + corpus facts about the log itself.
export function reportDoorLog(root, { days = 30, now = Date.now() } = {}) {
  const rows = readDoorLog(root);
  const spanDays = rows.length ? (now - Date.parse(rows[0].ts)) / 86400000 : 0;
  const since = now - days * 86400000;
  const vias = {};
  for (const v of VIAS) vias[v] = { calls: 0, window_calls: 0, window_real_calls: 0, callers: {}, last: null };
  for (const r of rows) {
    const e = vias[r.via] || (vias[r.via] = { calls: 0, window_calls: 0, window_real_calls: 0, callers: {}, last: null });
    e.calls++; e.last = r.ts;
    const c = r.caller || '(unknown)';
    e.callers[c] = (e.callers[c] || 0) + 1;
    if (Date.parse(r.ts) >= since) { e.window_calls++; if (r.caller !== 'test') e.window_real_calls++; }
  }
  const enough = spanDays >= days;
  for (const [via, e] of Object.entries(vias)) {
    e.verdict = via === 'lookup' ? 'door' : !enough ? 'INSUFFICIENT HISTORY' : e.window_real_calls === 0 ? 'RETIRABLE' : 'IN USE';
  }
  return { rows: rows.length, span_days: Number(spanDays.toFixed(1)), window_days: days, vias };
}

// Doctor-visible signal: the door fell back from a corrupt embeddings index recently.
export function doorLogSignals(root, { recent = 200 } = {}) {
  const hits = readDoorLog(root).slice(-recent).filter((r) => (r.degraded || []).includes('INDEX_CORRUPT'));
  return hits.length ? { index_corrupt: hits.length, last: hits[hits.length - 1].ts } : null;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const argv = process.argv.slice(2);
  if (!argv.includes('--report')) { console.error('usage: node scripts/door-log.mjs --report [--days N]'); process.exit(2); }
  const di = argv.indexOf('--days');
  const days = di >= 0 ? Math.max(1, parseInt(argv[di + 1], 10) || 30) : 30;
  const root = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const rep = reportDoorLog(root, { days });
  console.log(`door-log: ${rep.rows} call(s), ${rep.span_days} day(s) of history, window ${rep.window_days}d`);
  for (const [via, e] of Object.entries(rep.vias)) {
    console.log(`  ${via.padEnd(12)} calls=${e.calls} window=${e.window_calls} non-test-window=${e.window_real_calls} last=${e.last || '-'}  ${e.verdict}  callers=${JSON.stringify(e.callers)}`);
  }
}
