#!/usr/bin/env node
// sync-gate — sync dial v2 (spec rev.2.1 §4a). LOCAL-ONLY, zero-dependency, pure decision logic: reads the
// checked-out portal/sync-status.json and the `force` flag, decides run|skip. Never writes, never shells out,
// no network. Fail-open: anything doubtful means RUN.
//   node scripts/sync-gate.mjs --json [--force true|false] [--status <path>] [--now <iso>]
// Output: {decision:"run"|"skip", reason, force, pending_captures, pending_bytes}. Exit 0 always (usage: 2).
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STALE_MS = 30 * 60 * 1000;
export const KNOWN_V = [1, 2];

const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

// raw: file text or null (missing). now: Date (injected — the decision never reads the clock).
export function decide({ raw, force = false, now }) {
  const base = { force: !!force, pending_captures: null, pending_bytes: null };
  const run = (reason, extra = {}) => ({ decision: 'run', reason, ...base, ...extra });
  if (raw === null || raw === undefined) return run('status-missing');
  let st;
  try { st = JSON.parse(raw); } catch { return run('status-unparseable'); }
  if (!st || typeof st !== 'object' || Array.isArray(st)) return run('status-unparseable');
  if (!KNOWN_V.includes(st.v)) return run('status-unknown-v');
  const p = st.pending;
  if (!p || typeof p !== 'object' || !isCount(p.captures)) return run('pending-absent');
  const pend = { pending_captures: p.captures, pending_bytes: isCount(p.bytes) ? p.bytes : null };
  const at = typeof st.at === 'string' ? Date.parse(st.at) : NaN;
  if (Number.isNaN(at)) return run('status-no-timestamp', pend);
  if (now.getTime() - at > STALE_MS) return run('status-stale', pend);
  if (force) return run('forced', pend);
  if (p.captures === 0) return { decision: 'skip', reason: 'peek-empty', ...base, ...pend };
  return run('pending-captures', pend);
}

export function main(argv, root = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'))) {
  const opt = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const known = new Set(['--json', '--force', '--status', '--now']);
  if (argv.some((a) => a.startsWith('--') && !known.has(a))) { console.error('usage: sync-gate.mjs --json [--force true|false] [--status <path>] [--now <iso>]'); return 2; }
  const f = opt('--force');
  const force = argv.includes('--force') && (f === undefined || f.startsWith('--') || /^(true|1|yes)$/i.test(f));
  const nowRaw = opt('--now');
  const now = nowRaw ? new Date(nowRaw) : new Date(); // the only clock read: the CLI boundary
  if (Number.isNaN(now.getTime())) { console.error('sync-gate: --now is not an ISO timestamp'); return 2; }
  let raw = null;
  try { raw = readFileSync(opt('--status') || join(root, 'portal', 'sync-status.json'), 'utf8'); } catch { raw = null; }
  const d = decide({ raw, force, now });
  console.log(argv.includes('--json') ? JSON.stringify(d) : `${d.decision}: ${d.reason}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
