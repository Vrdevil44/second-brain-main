// seat-budget.mjs — the learn-budget split of the 30/day Claude-seat cap
// (Phase D, d4): 5 ask / 15 nightly / 10 self-work, enforced in code.
// Pure policy + a read-only status CLI. Research rule: never escalate on
// self-confidence alone — 'self_confidence' is deliberately not a verifier.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEAT_SPLIT = Object.freeze({ ask: 5, nightly: 15, self: 10 });
export const SEAT_TOTAL = 30;
export const VERIFIER_SIGNALS = Object.freeze(['owner_request', 'citation_check', 'self_consistency', 'sufficiency', 'quality_gate', 'scheduled']);

const BUCKETS = Object.keys(SEAT_SPLIT);

export function countSeatRows(rows, date) {
  const used = { ask: 0, nightly: 0, self: 0, total: 0 };
  for (const row of rows || []) {
    if (!row || row.date !== date) continue;
    if (BUCKETS.includes(row.cat)) used[row.cat]++;
    used.total++;
  }
  return used;
}

export function seatDecision({ rows, cat, signal, date } = {}) {
  const used = countSeatRows(rows, date);
  const remaining = {
    ask: SEAT_SPLIT.ask - used.ask,
    nightly: SEAT_SPLIT.nightly - used.nightly,
    self: SEAT_SPLIT.self - used.self,
    total: SEAT_TOTAL - used.total,
  };
  const out = (reason) => ({ allowed: reason === null, reason, used, remaining });
  if (!BUCKETS.includes(cat)) return out('unknown-category');
  if (used.total >= SEAT_TOTAL) return out('total-cap');
  if (used[cat] >= SEAT_SPLIT[cat]) return out('bucket-cap');
  if (signal === 'self_confidence') return out('self-confidence-not-a-verifier');
  if (cat === 'ask') return out(signal === 'owner_request' ? null : 'signal-required');
  if (signal === undefined || signal === null) return out('signal-required');
  if (!VERIFIER_SIGNALS.includes(signal)) return out('unknown-signal');
  return out(null);
}

// ---- CLI ---------------------------------------------------------------------
const HERE = dirname(fileURLToPath(import.meta.url));
const USAGE = 'usage: node scripts/seat-budget.mjs status [--seat-dir DIR] [--date YYYY-MM-DD]';

function readRows(seatDir) {
  const p = join(seatDir, 'seat_calls.jsonl');
  if (!existsSync(p)) return [];
  const rows = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* a torn line is not a call */ }
  }
  return rows;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  let seatDir = join(HERE, '..', 'local-max', 'ask', 'v1');
  let date = new Date().toISOString().slice(0, 10);
  let ok = cmd === 'status';
  for (let i = 0; ok && i < rest.length; i++) {
    if (rest[i] === '--seat-dir' && rest[i + 1] !== undefined) seatDir = rest[++i];
    else if (rest[i] === '--date' && rest[i + 1] !== undefined) date = rest[++i];
    else ok = false;
  }
  if (!ok) { process.stderr.write(USAGE + '\n'); return 2; }
  const used = countSeatRows(readRows(seatDir), date);
  const lines = [`seat budget ${date}`];
  for (const b of BUCKETS) lines.push(`${b}: used ${used[b]}/${SEAT_SPLIT[b]}, remaining ${SEAT_SPLIT[b] - used[b]}`);
  lines.push(`total: used ${used.total}/${SEAT_TOTAL}, remaining ${SEAT_TOTAL - used.total}`);
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
