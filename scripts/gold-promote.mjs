#!/usr/bin/env node
// gold-promote — the ONLY door into the language-gym gold bank (E2: proposals and wire traffic are
// never auto-promoted). Gate: row schema + sha, duplicate-id -> GOLD_CORRUPT (exit 2, zero append),
// supersedes chain validation (id exists, no cycles), then the mistake-bank consultBeforePromote()
// as ADVISORY ONLY (logged to .brain/gold-promote-log.jsonl, never gating).
// Appends one row to the newest brain/language-gold/vN.jsonl. Never edits existing rows; never
// writes knowledge/, inbox/, portal/. LOCAL-ONLY, zero-dep.
// Exit 0 promoted | dry-run; 1 usage; 2 GOLD_CORRUPT.
// Usage: brain gold-promote --row JSON | --source his-correction [--before T --after T --drill D --lead-keyword K] [--dry-run]
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { loadGold, goldFiles, validateRow, validateSupersedes, withSha, rowSha, GymError, DRILLS, SOURCES, GOLD_DIR } from './language-gym.mjs';
import { consultBeforePromote } from './reasoning-mistake-bank.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
export const PROMOTE_LOG = '.brain/gold-promote-log.jsonl';

export const GOLD_PROMOTE_USAGE = `brain gold-promote --row JSON [--source S] [--dry-run]
brain gold-promote --source his-correction [--before TEXT] [--after TEXT] [--drill D] [--lead-keyword K] [--dry-run]
The only door into brain/language-gold/. Gate: schema + sha, duplicate id -> GOLD_CORRUPT (exit 2, zero append),
supersedes validation (id exists, no cycles); mistake-bank consult is advisory only (logged, never gating).
his-correction prompts interactively for any missing --before/--after/--drill and builds a kind:write row.
Exit 0 ok, 1 usage, 2 GOLD_CORRUPT.`;

function nextId(rows) {
  const max = rows.reduce((m, r) => Math.max(m, parseInt(r.id.slice(3), 10)), 0);
  return 'LG-' + String(max + 1).padStart(4, '0');
}

// Pure gate: returns the finished row or throws GymError(GOLD_CORRUPT). `existing` = all current rows.
export function gate(input, existing) {
  const row = { ...input };
  if (!row.id) row.id = nextId(existing);
  if (row.supersedes === undefined) row.supersedes = null;
  if (row.sha !== undefined && row.sha !== rowSha(row)) throw new GymError('GOLD_CORRUPT', `${row.id} sha mismatch`);
  const full = withSha(row);
  const bad = validateRow(full);
  if (bad) throw new GymError('GOLD_CORRUPT', `${full.id} ${bad}`);
  if (existing.some((r) => r.id === full.id)) throw new GymError('GOLD_CORRUPT', `duplicate id ${full.id}`);
  validateSupersedes([...existing, full]);
  return full;
}

export function promoteRow({ root = ROOT, row, consult = consultBeforePromote, now = new Date().toISOString(), dryRun = false } = {}) {
  const gold = loadGold(root); // corrupt bank => GOLD_CORRUPT before anything is written
  const full = gate(row, gold.rows);
  let advisory;
  try { advisory = consult(full.id, { domain: 'unknown', now, root }); }
  catch (e) { advisory = { error: String(e.message || e) }; }
  if (dryRun) return { row: full, advisory, appended: false };
  const files = goldFiles(root);
  appendFileSync(files[files.length - 1], JSON.stringify(full) + '\n');
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, PROMOTE_LOG), JSON.stringify({ at: now, id: full.id, source: full.source, advisory_only: true, advisory }) + '\n');
  return { row: full, advisory, appended: true };
}

export async function promptMissing(opts, ask) {
  const o = { ...opts };
  if (!o.before) o.before = await ask('before (original English): ');
  if (!o.after) o.after = await ask('after (his corrected English): ');
  if (!o.drill) o.drill = await ask(`drill (${DRILLS.join('|')}): `);
  if (o.drill === 'lead-line' && !o.leadKeyword) o.leadKeyword = await ask('lead keyword: ');
  return o;
}

export function parseArgs(argv) {
  const a = { row: null, source: null, before: null, after: null, drill: null, leadKeyword: null, dryRun: false, help: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const v = () => argv[++i];
    if (t === '--row') a.row = v();
    else if (t === '--source') a.source = v();
    else if (t === '--before') a.before = v();
    else if (t === '--after') a.after = v();
    else if (t === '--drill') a.drill = v();
    else if (t === '--lead-keyword') a.leadKeyword = v();
    else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else { a.error = `unknown flag ${t}`; break; }
  }
  if (!a.error && a.source && !SOURCES.includes(a.source)) a.error = `bad --source ${a.source}`;
  return a;
}

export async function runGoldPromote({ root = ROOT, argv, ask, consult, now } = {}) {
  const a = parseArgs(argv);
  if (a.error) return { exitCode: 1, output: `gold-promote: ${a.error}\n${GOLD_PROMOTE_USAGE}` };
  if (a.help || (!a.row && a.source !== 'his-correction')) return { exitCode: a.help ? 0 : 1, output: GOLD_PROMOTE_USAGE };
  let row;
  try {
    if (a.row) {
      row = JSON.parse(a.row);
      if (a.source) row.source = a.source;
    } else {
      let rl;
      const askFn = ask || (() => { rl ||= createInterface({ input: process.stdin, output: process.stderr }); return (q) => new Promise((r) => rl.question(q, r)); })();
      const o = await promptMissing(a, askFn);
      if (rl) rl.close();
      row = { kind: 'write', drill: o.drill, drill_language: 'en', before: o.before, after: o.after, supersedes: null, source: 'his-correction' };
      if (o.leadKeyword) row.lead_keyword = o.leadKeyword;
    }
    const res = promoteRow({ root, row, consult, now, dryRun: a.dryRun });
    return { exitCode: 0, ...res, output: `gold-promote: ${res.appended ? 'appended' : 'dry-run ok'} ${res.row.id} (mistake-bank advisory: ${(res.advisory?.warnings || []).length} warning(s), not gating)` };
  } catch (e) {
    if (e instanceof GymError) return { exitCode: 2, code: e.code, output: `gold-promote: ${e.code}: ${e.message}` };
    if (e instanceof SyntaxError) return { exitCode: 1, output: `gold-promote: --row is not valid JSON` };
    throw e;
  }
}

async function main(argv) {
  try {
    const res = await runGoldPromote({ root: ROOT, argv });
    (res.exitCode === 0 ? console.log : console.error)(res.output);
    process.exitCode = res.exitCode;
  } catch (e) { console.error(`gold-promote: ${e.code || 'FAILED'}: ${e.message}`); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
