#!/usr/bin/env node
// sync-report — Phase 3A: finalize .brain/last-merge.json and append to .brain/sync-log.jsonl.
// Zero dependencies.
//   node scripts/sync-report.mjs --tag <tag> --started-at <iso> --intake <intake.json>
//       --eval-before <35/38> --eval-after <35/38> [--run-id <id>] [--append-log]
//   node scripts/sync-report.mjs --failure <reason> [--run-id <id>] [--step <step>]
//   node scripts/sync-report.mjs --ok-log [--tag <t>] [--run-id <id>] [--captures N] [--bytes N] [--duration-s N]
//       [--proposals-new N] [--eval-after <35/38>]          (sync dial v2: success-path redacted ok row)
//   node scripts/sync-report.mjs --skipped [--tag <t>] [--run-id <id>]   (sync dial v2: peek-skip row)
// Any of the above may add --status-file <path/to/sync-status.json> [--failed-step <step>] to rewrite the
// terminal dial state (tmp+rename). Ok/skipped/failed rows are VALUE-validated (spec §4d): reason ∈ enum,
// tag/run_id ^[A-Za-z0-9._-]{1,64}$, counts integer|null, at ISO — anything else collapses the row to
// {reason:"redacted"}, never written raw. Optional ok-row inputs (bytes, duration_s) are null when absent.
//
// Fills the pipeline-known fields the gated merge step could not know (tag, intake counts, eval
// scores) into .brain/last-merge.json, then optionally appends one redacted line to
// .brain/sync-log.jsonl. Redaction is structural: only counts, ids, tags, timestamps and reasons
// are ever written — never fact text of any class (3A redaction rule, also applies to sync-log.jsonl).
// --failure: the workflow's `if: failure()` path — records a failed run so failures are never silent.
// Exit codes: 0 ok · 1 problem · 2 usage.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REASONS, skipStatus, okStatus, failedStatus } from './sync-dial.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const P = (...a) => join(ROOT, ...a);
const LAST = P('.brain', 'last-merge.json');
const LOG = P('.brain', 'sync-log.jsonl');

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function finalize({ tag, startedAt, intake, evalBefore, evalAfter, runId, appendLog }) {
  const cur = readJson(LAST);
  if (!cur) throw new Error('.brain/last-merge.json missing (merge-proposals must run first)');
  const ij = readJson(intake);
  if (!ij) throw new Error(`intake json missing: ${intake}`);
  const s = ij.summary || {};
  const now = new Date().toISOString();
  const next = {
    ...cur,
    schema_version: 1,
    tag: tag || cur.tag || null,
    started_at: startedAt || cur.started_at || null,
    finished_at: now,
    at: now,
    raw_processed: num(s.items),
    noop_count: num(s.noop),
    proposals_new: num(s.proposals),
    cost_estimate_usd: num(ij.budget?.spentSyncUsd) ?? 0,
    eval_before: evalBefore || cur.eval_before || null,
    eval_after: evalAfter || cur.eval_after || null,
    status: 'ok',
    run_id: runId || null,
  };
  // redaction belt-and-braces: excluded_untokened carries {file, reason} only
  next.excluded_untokened = (next.excluded_untokened || []).map((x) => ({ file: String(x.file), reason: String(x.reason) }));
  atomicWrite(LAST, JSON.stringify(next) + '\n');
  if (appendLog) appendFileSync(LOG, JSON.stringify(next) + '\n');
  return next;
}

// ---- value-level redaction (spec §4d) ----
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const EVAL_RE = /^\d{1,5}\/\d{1,5}$/;
const STEP_RE = /^[a-z][a-z-]{0,31}$/;
const isId = (v) => v === null || (typeof v === 'string' && ID_RE.test(v));
const isCount = (v) => v === null || (Number.isInteger(v) && v >= 0);
const isIso = (v) => typeof v === 'string' && ISO_RE.test(v) && !Number.isNaN(Date.parse(v));
const redactedRow = (status, at) => ({ schema_version: 1, at: isIso(at) ? at : new Date(0).toISOString(), status, reason: 'redacted' });

// Each builder returns a validated row or the redacted collapse. `now` is injected (deterministic).
export function buildOkRow({ now, tag = null, runId = null, captures = null, bytes = null, durationS = null, proposalsNew = null, evalAfter = null }) {
  const at = now.toISOString();
  const row = { schema_version: 1, at, status: 'ok', run_id: runId, tag, captures, bytes, duration_s: durationS, proposals_new: proposalsNew, eval_after: evalAfter };
  const valid = isId(runId) && isId(tag) && [captures, bytes, durationS, proposalsNew].every(isCount) && (evalAfter === null || (typeof evalAfter === 'string' && EVAL_RE.test(evalAfter)));
  return valid ? row : redactedRow('ok', at);
}
export function buildSkippedRow({ now, tag = null, runId = null, reason = 'peek-empty' }) {
  const at = now.toISOString();
  const valid = REASONS.includes(reason) && isId(runId) && isId(tag);
  return valid ? { schema_version: 1, at, status: 'skipped', reason, run_id: runId, tag, captures: 0, bytes: 0 } : redactedRow('skipped', at);
}
export function buildFailedRow({ now, reason, step = null, runId = null, tag = null }) {
  const at = now.toISOString();
  const valid = REASONS.includes(reason) && (step === null || STEP_RE.test(step)) && isId(runId) && isId(tag);
  return valid ? { schema_version: 1, at, status: 'failed', reason, step, run_id: runId, tag } : redactedRow('failed', at);
}

function failure({ reason, runId, step, now = new Date() }) {
  const entry = buildFailedRow({ now, reason, step: step || null, runId: runId || null, tag: null });
  mkdirSync(dirname(LOG), { recursive: true });
  appendFileSync(LOG, JSON.stringify(entry) + '\n');
  return entry;
}

function appendRow(row) {
  mkdirSync(dirname(LOG), { recursive: true });
  appendFileSync(LOG, JSON.stringify(row) + '\n');
  return row;
}

// Terminal dial state rewrite (tmp+rename). Refuses any path that is not a sync-status.json.
function writeStatus(path, build) {
  if (!/(^|[\\/])sync-status\.json$/.test(path)) throw new Error('--status-file must name a sync-status.json');
  const abs = resolve(ROOT, path);
  let prev = null;
  try { prev = JSON.parse(readFileSync(abs, 'utf8')); } catch { prev = null; }
  atomicWrite(abs, JSON.stringify(build(prev)));
}

function main(argv, now = new Date()) {
  const opt = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  // numeric flags: absent -> null; integer text -> number; anything else is passed through RAW so the
  // validator collapses the row to redacted (never silently coerced).
  const cnt = (f) => { const v = opt(f); return v === null ? null : (/^\d+$/.test(v) ? Number(v) : v); };
  const statusFile = opt('--status-file');
  try {
    if (opt('--failure')) {
      const e = failure({ reason: opt('--failure'), runId: opt('--run-id'), step: opt('--step'), now });
      if (statusFile) writeStatus(statusFile, (prev) => failedStatus(prev, now.toISOString(), { step: opt('--failed-step'), reason: e.reason }));
      console.log(`sync-report: failure recorded in .brain/sync-log.jsonl (${e.reason})`);
      return 0;
    }
    if (argv.includes('--skipped')) {
      const row = appendRow(buildSkippedRow({ now, tag: opt('--tag'), runId: opt('--run-id') }));
      if (statusFile) writeStatus(statusFile, (prev) => skipStatus(prev, row.at));
      console.log(`sync-report: skipped row recorded in .brain/sync-log.jsonl (${row.reason})`);
      return 0;
    }
    if (argv.includes('--ok-log')) {
      const row = appendRow(buildOkRow({
        now, tag: opt('--tag'), runId: opt('--run-id'), captures: cnt('--captures'), bytes: cnt('--bytes'),
        durationS: cnt('--duration-s'), proposalsNew: cnt('--proposals-new'), evalAfter: opt('--eval-after'),
      }));
      if (statusFile) {
        const ok = row.status === 'ok';
        writeStatus(statusFile, (prev) => okStatus(prev, row.at, ok
          ? { captures: row.captures, bytes: row.bytes, durationS: row.duration_s, proposalsNew: row.proposals_new }
          : {}));
      }
      console.log(`sync-report: ok row recorded in .brain/sync-log.jsonl (${row.status === 'ok' ? 'ok' : 'redacted'})`);
      return 0;
    }
    const intake = opt('--intake');
    if (!intake) { console.error('usage: sync-report.mjs --tag <t> --started-at <iso> --intake <json> --eval-before <s> --eval-after <s> [--run-id <id>] [--append-log]\n   or: sync-report.mjs --failure <reason> [--run-id <id>] [--step <step>]\n   or: sync-report.mjs --ok-log | --skipped [flags]'); return 2; }
    const next = finalize({
      tag: opt('--tag'), startedAt: opt('--started-at'), intake,
      evalBefore: opt('--eval-before'), evalAfter: opt('--eval-after'),
      runId: opt('--run-id'), appendLog: argv.includes('--append-log'),
    });
    console.log(`sync-report: last-merge.json finalized (tag ${next.tag}, merged ${next.merged_facts} facts, excluded ${next.excluded_untokened.length})`);
    return 0;
  } catch (e) {
    console.error(`sync-report: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}

export { main };
