#!/usr/bin/env node
// cost-run — the ledger writer + reader for reports/cost-runs.jsonl. Zero dependencies.
// FounderOS pattern 5: every run stored with its cost. Even $0 runs log a line — the habit
// is what makes the $10/mo budget enforceable when API seats actually run.
//
//   write:   node scripts/cost-run.mjs --job <name> --seat <seat> --usd <n> [--est] [--exit N] [--note "..."]
//   summary: node scripts/cost-run.mjs --summary [--days N] [--json]
//
// Line shapes and parsing live in scripts/cost-ledger.mjs (shared with consolidate.mjs's lines).
// Exit: 0 ok, 2 usage / invalid input. The ledger is gitignored and PER-CHECKOUT.
import { appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildV2Line, summarize } from './cost-ledger.mjs';

const ROOT = process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(ROOT, 'reports', 'cost-runs.jsonl');

const args = process.argv.slice(2);
const flag = (n) => {
  const i = args.indexOf(n);
  return i >= 0 && i + 1 < args.length && !args[i + 1].startsWith('--') ? args[i + 1] : null;
};
const die = (msg) => { console.error(`cost-run: ${msg}`); process.exit(2); };

if (args.includes('--help') || args.includes('-h')) {
  console.log(`cost-run — per-run cost ledger (reports/cost-runs.jsonl)

  write:   node scripts/cost-run.mjs --job <name> --seat <seat> --usd <n> [--est] [--exit N] [--note "..."]
  summary: node scripts/cost-run.mjs --summary [--days N] [--json]

New lines: {"v":2,"ts","job","seat","usd","est","exit?","note?"} — one appendFileSync, < 4KB, ends in \\n;
--note is truncated to fit. --est marks a USD figure as an estimate (summed separately in --summary).
consolidate.mjs's older lines (no "v") are read as actual spend. The ledger is gitignored: per-checkout.`);
  process.exit(0);
}

if (args.includes('--summary')) {
  const d = flag('--days');
  if (args.includes('--days') && (d === null || !(Number(d) > 0))) die('--days needs a positive number');
  const days = d ? Number(d) : null;
  const s = summarize(existsSync(LOG) ? readFileSync(LOG, 'utf8') : '', { days });
  if (args.includes('--json')) { console.log(JSON.stringify({ ledger: LOG, ...s })); process.exit(0); }
  let host = '?'; try { host = (await import('node:os')).hostname(); } catch { /* keep ? */ }
  console.log(`LEDGER: ${LOG} on ${host} — PER-CHECKOUT (gitignored); other checkouts / the box keep their own ledger, this is not a total across them.`);
  console.log(`window: ${days ? `last ${days}d` : 'all time'} · lines parsed ${s.parsed} (consolidate ${s.by_shape.consolidate}, v2 ${s.by_shape.v2}) · malformed skipped ${s.malformed}`);
  const w = Math.max(3, ...s.jobs.map((j) => j.job.length));
  console.log(`${'job'.padEnd(w)}  ${'runs'.padStart(5)}  ${'failed'.padStart(6)}  ${'actual_usd'.padStart(11)}  ${'est_usd'.padStart(9)}  est_runs`);
  for (const j of s.jobs) console.log(`${j.job.padEnd(w)}  ${String(j.runs).padStart(5)}  ${String(j.failed_runs).padStart(6)}  ${j.actual_usd.toFixed(4).padStart(11)}  ${j.est_usd.toFixed(4).padStart(9)}  ${j.est_runs}`);
  console.log(`${'TOTAL'.padEnd(w)}  ${' '.repeat(5)}  ${' '.repeat(6)}  ${s.total_actual_usd.toFixed(4).padStart(11)}  ${s.total_est_usd.toFixed(4).padStart(9)}  (estimates are NOT included in actual)`);
  process.exit(0);
}

let line;
try {
  line = buildV2Line({ job: flag('--job'), seat: flag('--seat'), usd: flag('--usd'), est: args.includes('--est'), note: flag('--note'), exit: flag('--exit') });
} catch (e) { die(`${e.message}\nusage: cost-run.mjs --job <name> --seat <seat> --usd <n> [--est] [--exit N] [--note "..."]`); }
mkdirSync(dirname(LOG), { recursive: true });
appendFileSync(LOG, line);
process.stdout.write(line);
