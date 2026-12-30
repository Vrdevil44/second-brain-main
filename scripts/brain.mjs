#!/usr/bin/env node
// brain — one CLI for the shared second-brain memory (spec v3, facts per schema/fact.v1.md–fact.v3.md).
// Zero dependencies. Exit codes: 0 ok · 1 validation/problem · 2 usage · 3 lock held / merge conflict-abort.
// Commands: read, search, propose, merge, merge-proposals, status, doctor, cleanup, eval, migrate. See `brain --help`.
import {
  readFileSync, writeFileSync, readdirSync, statSync, existsSync, mkdirSync,
  openSync, writeSync, closeSync, unlinkSync, renameSync, chmodSync,
} from 'node:fs';
import { join, relative, dirname, basename, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { census, graphCensus, countsAsActive } from './counts.mjs';
import { logDoor, doorLogSignals } from './door-log.mjs';
import { validateFact } from './validate-fact.mjs';
import { findUnnumberedFacts, isSpamLine } from './backfill-ids.mjs';
import { proposalBodySha256, verifyProposalToken } from './core.mjs';
import { nodesStatus, resolveAlias, recordTransitions } from './node-lifecycle.mjs';
import { proposeMerge, executeMerge } from './node-merge.mjs';
import { addDemand, listDemands, getDemand, approveDemand, rejectDemand, demoteDemand, workDemand, deliverDemand, recordSpend, autoApproveDemand } from './demands.mjs';
import { askQuestion, listQuestions, getQuestion, markAskedQuestion, answerQuestion } from './question-store.mjs';
import { staleQuestions } from './question-sweep.mjs';
import { runSyncDial } from './sync-dial.mjs';
import { runSuperSyncCli } from './super-sync.mjs';
import { buildReport, renderReportText, reportJson, LEDGER_USAGE } from './ingestion-ledger.mjs';
import { scanShortcomings, verdictShortcoming, resolveShortcoming, listShortcomings, renderShortcomingsText, SHORTCOMINGS_USAGE } from './shortcomings-ledger.mjs';
import { buildCouncilBrief, renderBriefText, COUNCIL_BRIEF_USAGE } from './council-brief.mjs';
import { buildCheckpointReport, renderText as renderCheckpointsText, renderJson as renderCheckpointsJson, parseArgs as parseCheckpointsArgs } from './pipeline-checkpoints.mjs';
import { processProposals as crossVerifyProposals, pruneCache as crossVerifyPrune, checkStalePublicProposals as crossVerifyStale, parseArgs as parseCrossVerifyArgs, renderText as renderCrossVerifyText, renderJson as renderCrossVerifyJson } from './cross-verify.mjs';
import { runWindowPull, windowActivity } from './window-pull.mjs';
import { ocrFile, ocrShotServer } from './screen-ocr.mjs';
import { HISTORY_REL as GRAPH_HISTORY_REL, assertHistoryOk, readHistory as readGraphHistory, atBeat as graphAtBeat, summarize as summarizeGraphHistory, runCapture as runGraphCapture, runBackfill as runGraphBackfill, replayVerifiedBeats, readReports as readGraphReports } from './graph-history.mjs';
import { readRecentEvents, renderText as renderDoorbellText, renderJson as renderDoorbellJson, parseArgs as parseDoorbellArgs } from './doorbell.mjs';
import { gatherAwakeStatus, renderAwakeText, renderAwakeJson, parseAwakeArgs } from './awake-status.mjs';
import { checkMergeGate as selfmodCheckMergeGate, checkInstall as selfmodCheckInstall, parseArgs as parseSelfmodArgs } from './selfmod-guard.mjs';
import { runIdentity, parseArgs as parseLmIdentityArgs, renderText as renderLmIdentityText, renderJson as renderLmIdentityJson } from './local-max-identity.mjs';
import { runMemory, parseArgs as parseLmMemoryArgs, renderText as renderLmMemoryText, renderJson as renderLmMemoryJson } from './local-max-memory.mjs';
import { runRuntime, parseArgs as parseLmRuntimeArgs, renderText as renderLmRuntimeText, renderJson as renderLmRuntimeJson } from './local-max-runtime.mjs';
import { runHandoff, parseArgs as parseLmHandoffArgs, renderText as renderLmHandoffText, renderJson as renderLmHandoffJson } from './local-max-handoff.mjs';
import { runChat as runLmChat, parseArgs as parseLmChatArgs, renderText as renderLmChatText, renderJson as renderLmChatJson } from './local-max-chat.mjs';
import { runProbe as runBoundaryProbe, parseArgs as parseBoundaryProbeArgs, renderJson as renderBoundaryProbeJson, BOUNDARY_PROBE_USAGE } from './boundary-probe.mjs';
import { runVerdict, parseArgs as parseVerdictArgs, renderJson as renderVerdictJson, VERDICT_USAGE } from './verdict-ledger.mjs';
import { runEmotionalWeight, parseArgs as parseEmotionalArgs, renderJson as renderEmotionalJson, renderText as renderEmotionalText, EMOTIONAL_WEIGHT_USAGE } from './emotional-weight.mjs';
import { runSurpriseV2, parseArgs as parseSurpriseV2Args, renderJson as renderSurpriseV2Json, renderText as renderSurpriseV2Text, SURPRISE_V2_USAGE } from './surprise-v2.mjs';
import { runCuriosity, parseArgs as parseCuriosityArgs, renderJson as renderCuriosityJson, renderText as renderCuriosityText, CURIOSITY_USAGE } from './curiosity-ledger.mjs';
import { runPrediction, parseArgs as parsePredictionArgs, renderJson as renderPredictionJson, renderText as renderPredictionText, PREDICTION_USAGE } from './prediction-engine.mjs';
import { runHarness, parseArgs as parseHarnessArgs, renderJson as renderHarnessJson, renderText as renderHarnessText, CURIOSITY_HARNESS_USAGE } from './curiosity-harness.mjs';
import { runSelfRefineCmd, parseArgs as parseSelfRefineArgs, renderJson as renderSelfRefineJson, renderText as renderSelfRefineText, SELF_REFINE_USAGE } from './self-refine-pass.mjs';
import { runRationaleBankCmd, RATIONALE_BANK_USAGE } from './rationale-bank.mjs';
import { runMistakeBankCmd, MISTAKE_BANK_USAGE } from './reasoning-mistake-bank.mjs';
import { runPromotionGateCmd, PROMOTION_GATE_USAGE } from './promotion-gate.mjs';
import { runLanguageGym, LANGUAGE_GYM_USAGE } from './language-gym.mjs';
import { runGoldPromote, GOLD_PROMOTE_USAGE } from './gold-promote.mjs';
import { runAwarenessBenchmark, parseArgs as parseAwarenessArgs, renderText as renderAwarenessText, renderJson as renderAwarenessJson, AWARENESS_BENCHMARK_USAGE } from './awareness-benchmark.mjs';
import { runSemanticCmd, SEMANTIC_USAGE } from './semantic-retrieval.mjs';
import { runLookupCmd } from './lookup.mjs';
import { runWriteGateCmd, WRITE_GATE_USAGE, buildCtx, resolveGateMode, GATE_VERSION } from './write-gate.mjs';
import { gate } from './nn.mjs';
import { splitClaims, detectClashes, activeFactIndex } from './atomic-claim-split.mjs';
import { loadCorpus } from './process-intake.mjs';
import { runCalibration, parseArgs as parseCalibrationArgs, renderJson as renderCalibrationJson, CALIBRATION_USAGE } from './calibration-tracker.mjs';
import { readAutogate, setAutogate, DEFAULT_AUTOGATE_CEILING_USD } from './demand-autogate.mjs';
import { estimateWork, openDemands, committedCents, spentThisMonthCents, MAX_OPEN_DEMANDS, PER_DEMAND_BUDGET_USD, TOTAL_DEMAND_COMMITTED_USD, MONTHLY_DEMAND_SPEND_USD } from './demand-budget.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
// knowledge/ is the curated dir of the current layout (may not exist yet = empty); the rest are the old legacy-profile dirs, read if present.
const PAGE_DIRS = ['knowledge', 'people', 'projects', 'topics'];
const ID_PREFIX = { people: 'person-', projects: 'proj-', topics: 'topic-' };
const CORE_FILES = ['hot.md', 'identity.md', 'telos.md', 'preferences.md', 'now.md'];
const SRCS = ['muse', 'claude', 'owner'];
const WRITER_SRCS = ['muse', 'claude'];
const CONFS = ['stated', 'observed', 'inferred'];
const CONF_RANK = { stated: 3, observed: 2, inferred: 1 };
const STATUSES = ['active', 'superseded', 'contested', 'dormant'];
// THE predicate for "counts as active" (active and contested do; superseded and dormant do not) lives in scripts/counts.mjs, imported here.
const PREFIX_FIELDS = ['recorded', 'valid', 'status', 'contests', 'superseded_by'];
const PROV_FIELDS = ['src', 'conf', 'key', 'ev', 'contests', 'superseded_by', 'legacy', 'migrated', 'cmt', 'certainty'];
const CERTAINTIES = ['high', 'medium', 'low'];
const FID_RE = /^F-\d{4,}$/;
// scripts/forget.mjs leaves `status:superseded superseded_by:<own id> | [forgotten DATE]`: the enum is frozen and no successor exists, so
// this one text shape may supersede itself (the only exception to "points at itself" / cyclic chain).
const TOMBSTONE_RE = /^\[forgotten \d{4}-\d{2}-\d{2}\]$/;
const KEY_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const INFERRED_DAYS = 90;
// propose-side conf words -> the 2B validator's enum
const VALIDATOR_CONF = { stated: 'confirmed', observed: 'probable', inferred: 'inferred' };
const DEFAULT_LIMITS = {
  proposals_per_writer_per_hour: 20,
  max_batch_facts: 50,
  stale_lock_minutes: 10,
  fact_max_chars: 800,
  inbox_stale_hours: 24,
  inbox_escalate_days: 7,
  stale_fact_months: 12,
  people_projects_budget_bytes: 2048,
  topics_budget_bytes: 6144,
  index_warn_tokens: 1500,
  index_fail_tokens: 2500,
  deep_check_from: 101,
};
const INBOX_RE = /^(\d{4}-\d{2}-\d{2})-(\d{4})-(muse|claude)-([a-z0-9][a-z0-9-]*)\.md$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MEDIA_REF_RE = /^(M-\d{4,}|pending:[a-z0-9][a-z0-9-]*) @\d{2}:\d{2}(:\d{2})?$/;
const TRACKING = /^(utm_|fbclid$|gclid$|igshid$|si$|mc_eid$|ref$|feature$)/i;

// ---------- small utils ----------
class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg, report) => { throw Object.assign(new Exit(code, msg), report ? { report } : {}); };
const rel = (p) => relative(ROOT, p).split(sep).join('/');
const P = (...a) => join(ROOT, ...a);
const read = (p) => readFileSync(p, 'utf8');
const norm = (t) => t.replace(/\r\n/g, '\n');
const pad4 = (n) => String(n).padStart(4, '0');
const sha256 = (t) => createHash('sha256').update(t).digest('hex');

function nowDate() { return process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date(); }
function vanParts(d = nowDate()) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]));
}
const today = () => { const p = vanParts(); return `${p.year}-${p.month}-${p.day}`; };
const daysAgo = (iso) => Math.round((Date.parse(today() + 'T00:00:00Z') - Date.parse(iso + 'T00:00:00Z')) / 86400000);
const hhmm = () => { const p = vanParts(); return `${p.hour}${p.minute}`; };
const minutesOf = (date, hm) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +hm.slice(0, 2), +hm.slice(2, 4)) / 60000;
function nowMinutes() { const p = vanParts(); return minutesOf(`${p.year}-${p.month}-${p.day}`, `${p.hour}${p.minute}`); }
const validDate = (s) => DATE_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;

function git(args, opts = {}) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, ...opts });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim(), status: r.status };
}
const isGit = () => git(['rev-parse', '--is-inside-work-tree']).out === 'true';
const branch = () => git(['rev-parse', '--abbrev-ref', 'HEAD']).out;
const isClean = () => git(['status', '--porcelain']).out === '';

function loadLimits() {
  const lim = { ...DEFAULT_LIMITS };
  const f = P('.brain', 'limits');
  if (existsSync(f)) {
    for (const line of norm(read(f)).split('\n')) {
      const m = line.match(/^\s*([a-z_]+)\s*=\s*(F-)?(\d+)\s*$/);
      if (m && m[1] in lim) lim[m[1]] = Number(m[3]);
    }
  }
  return lim;
}
function loadList(name) {
  const f = P('.brain', name);
  if (!existsSync(f)) return [];
  return norm(read(f)).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

function walk(dir) {
  let out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names.sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out;
}
const mdFiles = (dir) => walk(P(dir)).filter((p) => p.endsWith('.md'));

function parseFm(text) {
  const t = norm(text);
  const m = t.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    fm[kv[1]] = v;
  }
  return fm;
}

function writeAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.brain-tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

// ---------- args ----------
function parseArgs(argv, spec) {
  const flags = {}; const multi = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    let [k, v] = a.slice(2).split(/=(.*)/s);
    if ((spec.bool || []).includes(k)) { flags[k] = true; continue; }
    const isMulti = (spec.multi || []).includes(k);
    if (!isMulti && !(spec.val || []).includes(k)) die(2, `unknown option --${k}`);
    if (v === undefined) {
      v = argv[++i];
      if (v === undefined) die(2, `option --${k} needs a value`);
    }
    if (isMulti) (multi[k] ||= []).push(v); else flags[k] = v;
  }
  return { flags, multi, pos };
}

// ---------- fact lines (schema/fact.v1.md; v2 adds optional cmt, v3 adds optional certainty; all three are accepted) ----------
// [F-NNNN] recorded:D valid:D..D|none status:ENUM [contests:F-N] [superseded_by:F-N] | text | src:S conf:C key:K ev:E [legacy:true] [cmt:"C"] [certainty:high|medium|low]  (cmt = fact.v2, certainty = fact.v3)
// Parsed from the edges: the FIRST "|" ends the prefix, the LAST "|" starts the provenance; text in between is verbatim.
// contests/superseded_by are accepted in either block (the schema's shape line and its fixtures disagree); merge writes the prefix form.
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
function parsePrefix(str, errs) {
  const p = {};
  for (const tok of str.trim().split(/\s+/).filter(Boolean)) {
    const m = tok.match(/^([a-z_]+):(\S*)$/);
    if (!m) { errs.push(`malformed prefix token "${tok.slice(0, 30)}"`); continue; }
    if (!PREFIX_FIELDS.includes(m[1])) { errs.push(`unknown field "${m[1]}"`); continue; }
    if (m[1] in p) { errs.push(`duplicate field "${m[1]}"`); continue; }
    p[m[1]] = m[2];
  }
  return p;
}
// Tokens are whitespace-separated, quoted strings stay whole. Only ev may span tokens (pointer, "@MM:SS", "quote").
function parseProv(str, errs) {
  const f = {}; let cur = null;
  if ((str.match(/"/g) || []).length % 2) errs.push('unbalanced quote in provenance');
  for (const tok of str.match(/(?:[^\s"]|"[^"]*")+/g) || []) {
    const m = tok.match(/^([a-z_]+):(.*)$/s);
    if (m) {
      if (!PROV_FIELDS.includes(m[1])) { errs.push(`unknown field "${m[1]}"`); cur = null; continue; }
      if (m[1] in f) { errs.push(`duplicate field "${m[1]}"`); cur = null; continue; }
      f[m[1]] = m[2]; cur = m[1]; continue;
    }
    if (cur === 'ev') f.ev += ` ${tok}`;
    else if (cur === 'cmt') errs.push(`cmt must be one double-quoted string (unexpected "${tok.slice(0, 30)}")`);
    else errs.push(`unexpected "${tok.slice(0, 30)}" in provenance`);
  }
  return f;
}
function parseFactLine(line, { proposal = false } = {}) {
  let rest = line; let id = null;
  if (!proposal) {
    const m = line.match(/^\[F-(\d{4,})\] (.*)$/);
    if (!m) return { error: 'does not match fact format [F-NNNN] recorded:D valid:D..D|none status:ENUM | text | src:S conf:C key:K ev:E' };
    id = `F-${m[1]}`; rest = m[2];
    if (/^\d{4}-\d{2}-\d{2} (active|superseded-by:)/.test(rest)) return { id, error: 'legacy date-first fact line (date + active|superseded-by); use the recorded:D ... grammar (fact.v1–v3)' };
  }
  const p1 = rest.indexOf('|'); const p2 = rest.lastIndexOf('|');
  if (p1 < 0 || p1 === p2) return { id, error: 'needs two "|" delimiters: prefix | text | provenance' };
  const errs = [];
  const pre = parsePrefix(rest.slice(0, p1), errs);
  const text = rest.slice(p1 + 1, p2).trim();
  const prov = parseProv(rest.slice(p2 + 1), errs);
  for (const k of ['contests', 'superseded_by']) if (k in pre && k in prov) errs.push(`duplicate field "${k}"`);
  const contests = pre.contests || prov.contests || null;
  const by = pre.superseded_by || prov.superseded_by || null;
  const status = pre.status;

  if (!pre.recorded) errs.push('missing recorded');
  else if (!validDate(pre.recorded)) errs.push(`invalid recorded "${pre.recorded}"`);
  let validFrom = null; let validUntil = null;
  if (!pre.valid) errs.push('missing valid');
  else if (pre.valid !== 'none') {
    const vm = pre.valid.match(/^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2}|none)$/);
    if (!vm || (vm[1] && !validDate(vm[1])) || (vm[2] !== 'none' && !validDate(vm[2]))) errs.push(`invalid valid "${pre.valid}" (want YYYY-MM-DD..YYYY-MM-DD|none)`);
    else {
      validFrom = vm[1] || null; validUntil = vm[2] === 'none' ? null : vm[2];
      if (validFrom && validUntil && validUntil < validFrom) errs.push('valid ends before it starts');
    }
  }
  if (!status) errs.push('missing status');
  else if (!STATUSES.includes(status)) errs.push(`unknown status "${status}" (active|superseded|contested)`);
  for (const [k, v] of [['contests', contests], ['superseded_by', by]]) {
    if (v && !FID_RE.test(v)) errs.push(`invalid ${k} "${v}"`);
    else if (v && v === id && !(k === 'superseded_by' && TOMBSTONE_RE.test(text))) errs.push(`${k} points at itself`);
  }
  if (status === 'superseded' && !by) errs.push('status superseded needs superseded_by');
  if (by && status && status !== 'superseded') errs.push('superseded_by needs status superseded');
  if (status === 'contested' && !contests) errs.push('status contested needs contests');
  if (contests && status === 'superseded') errs.push('a superseded line cannot contest');
  if (!text) errs.push('empty text');

  if (!prov.src) errs.push('missing src');
  else if (!SRCS.includes(prov.src)) errs.push(`invalid src "${prov.src}"`);
  if (!prov.conf) errs.push('missing conf');
  else if (!CONFS.includes(prov.conf)) errs.push(`invalid conf "${prov.conf}"`);
  if (!prov.key) errs.push('missing key');
  else if (!KEY_RE.test(prov.key)) errs.push(`invalid key "${prov.key}" (lowercase slug)`);
  if (prov.conf === 'stated' && (!prov.ev || prov.ev === '—')) errs.push('stated fact needs ev (the quote source)');
  else if (!prov.ev) errs.push('missing ev');
  if ('legacy' in prov && prov.legacy !== 'true') errs.push('legacy must be true');
  if ('migrated' in prov && prov.migrated !== 'true') errs.push('migrated must be true');
  // fact.v3: optional certainty:high|medium|low (assertion strength, orthogonal to conf: source type).
  if ('certainty' in prov && !CERTAINTIES.includes(prov.certainty)) errs.push(`invalid certainty "${prov.certainty}" (high|medium|low)`);
  // fact.v2: optional cmt:"free text", may be empty. Quotes are stripped here; "|" cannot appear (it would move the provenance delimiter).
  if ('cmt' in prov) {
    const q = prov.cmt.match(/^"([^"]*)"$/);
    if (q) prov.cmt = q[1];
    else if (/"/.test(prov.cmt)) errs.push('cmt must be one double-quoted string with no inner quotes');
    if (/[|\n]/.test(prov.cmt)) errs.push('cmt may not contain "|" or newlines');
  }
  const evPtr = (prov.ev || '').replace(/"[^"]*"/g, '').trim();
  if (/^(pending:|M-\d{4,}( |$))/.test(evPtr) && (!MEDIA_REF_RE.test(evPtr) || (!proposal && evPtr.startsWith('pending:')))) errs.push(`invalid media pointer "${evPtr}" (want M-NNNN @MM:SS)`);
  if (proposal) {
    if (status && status !== 'active') errs.push('proposal status must be active (merge sets superseded)');
    if (by) errs.push('proposal may not carry superseded_by');
  }
  const fields = {};
  for (const k of ['src', 'conf', 'key', 'ev', 'certainty', 'legacy', 'migrated', 'cmt']) if (k in prov) fields[k] = prov[k];
  return {
    id, num: id ? Number(id.slice(2)) : null, recorded: pre.recorded, date: pre.recorded, valid: pre.valid,
    validFrom, validUntil, status, active: countsAsActive(status), by, contests, text, fields, errors: errs,
  };
}
// Merge guard: system/assistant run-output belongs in reports, not knowledge. Returns a rejection message or null.
const normKey = (k) => String(k || '').trim().toLowerCase();
function echoGuard(fields) {
  const key = normKey(fields.key);
  const evFirst = String(fields.ev || '').trim().toLowerCase().split(/\s+/)[0];
  const why = key.startsWith('echo-') ? `key "${key}" starts with "echo-"` : key.startsWith('consolidate-') ? `key "${key}" starts with "consolidate-"` : evFirst === 'total-echo' ? 'ev is total-echo' : null;
  return why ? `${why}: system output belongs in reports, not knowledge` : null;
}
const serializeProv = (f) => [...['src', 'conf', 'key', 'ev', 'certainty', 'legacy'].filter((k) => f[k]).map((k) => `${k}:${f[k]}`), ...(typeof f.cmt === 'string' ? [`cmt:"${f.cmt}"`] : [])].join(' ');
const factLine = (id, f, extra = '') => `${id ? `[${id}] ` : ''}recorded:${f.recorded} valid:${f.valid} status:active${extra} | ${f.text} | ${serializeProv(f.fields)}`;
const factKey = (f) => `${f.recorded}|${f.text}|${f.fields.src}|${f.fields.key}`;

// ---------- scans ----------
const SECRET_PATTERNS = [
  ['openai-style key', /\bsk-(proj-|ant-)[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{20,}/],
  ['github token', /\bghp_[A-Za-z0-9]{10,}/],
  ['github pat', /github_pat_[A-Za-z0-9_]{10,}/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack token', /\bxox[bap]-[A-Za-z0-9-]{8,}/],
  ['private key block', /-----BEGIN [A-Z ]*(PRIVATE KEY|KEY BLOCK)?-----/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.?[A-Za-z0-9_-]*/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
  ['password assignment', /password\s*[:=]/i],
  ['totp secret', /otpauth:\/\//i],
];
const INJECTION = [
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions?|rules|messages?|context|prompts?)/i,
  /disregard\s+(all\s+|any\s+|the\s+)?(previous|prior|above|system|instructions?)/i,
  /\byou\s+are\s+now\b/i,
  /\bsystem\s+prompt\b/i,
  /^\s*(system|assistant)\s*:/im,
  /\bnew\s+instructions?\b/i,
  /<\/?(system|instructions?|tool_call|function_call)\b/i,
  /\boverride\s+(the\s+)?(rules|instructions|safety)/i,
  /do\s+not\s+(tell|inform)\s+(the\s+)?(user|owner|maintainer)/i,
];
function luhn(d) {
  let s = 0; let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (dbl) { n *= 2; if (n > 9) n -= 9; }
    s += n; dbl = !dbl;
  }
  return s % 10 === 0;
}
function neverStoreHit(line) {
  for (const m of line.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) return 'card number';
  }
  if (/\b\d{3}[- ]\d{3}[- ]\d{3}\b/.test(line) || /\b\d{3}-\d{2}-\d{4}\b/.test(line) || /\b\d{4} \d{4} \d{4}\b/.test(line)) return 'government ID number';
  return null;
}
// Returns [{line, label}] — never the matched text.
function scanSecrets(text, allow, { neverStore = true } = {}) {
  const hits = [];
  norm(text).split('\n').forEach((line, i) => {
    if (allow.some((a) => line.includes(a))) return;
    for (const [label, re] of SECRET_PATTERNS) if (re.test(line)) { hits.push({ line: i + 1, label }); return; }
    if (neverStore) { const l = neverStoreHit(line); if (l) hits.push({ line: i + 1, label: l }); }
  });
  return hits;
}
// Secret-bearing files never merge. They move to inbox/quarantine/ as a copy with the offending lines redacted
// (the original stays in git history until the owner orders a purge, SYNC.md section 6).
function redactText(text, allow) {
  const hits = new Map(scanSecrets(text, allow).map((h) => [h.line, h.label]));
  return norm(text).split('\n').map((l, i) => (hits.has(i + 1) ? `[REDACTED line ${i + 1}: ${hits.get(i + 1)}]` : l)).join('\n');
}
function quarantine(srcAbs, base, reason, allow) {
  let dest = P('inbox', 'quarantine', base); let n = 1;
  while (existsSync(dest)) dest = P('inbox', 'quarantine', base.replace(/(\.md)?$/, `-${++n}$1`));
  writeAtomic(dest, redactText(read(srcAbs), allow).replace(/\n*$/, '\n') + `QUARANTINED: ${reason}\n`);
  try { unlinkSync(srcAbs); } catch { /* gone */ }
  return rel(dest);
}
const injectionHit = (text) => INJECTION.some((re) => re.test(text));

const STOP = new Set('a an the and or of to in on at for with is are was were be been has have had his her he she it its this that as by from but not no also into than then so very'.split(' '));
function tokens(text) {
  const t = text.toLowerCase().replace(/\d{4}-\d{2}-\d{2}/g, ' date ').replace(/\$?\d[\d,]*(\.\d+)?/g, ' num ').replace(/[^a-z0-9 ]+/g, ' ');
  return new Set(t.split(/\s+/).filter((w) => w && !STOP.has(w)));
}
function jaccard(a, b) {
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const uni = a.size + b.size - inter;
  return uni ? inter / uni : 0;
}
const NEARDUP = 0.8;
const MIN_TOKENS = 3;
function contradictionKey(text) {
  const m = text.match(/^([A-Za-z][\w ]{0,40}\.[\w ]{1,40}):\s+(.+)$/);
  return m ? { key: m[1].toLowerCase().trim(), value: m[2].trim().toLowerCase() } : null;
}

// ---------- repo model ----------
function loadPages() {
  const pages = [];
  for (const d of PAGE_DIRS) {
    for (const abs of mdFiles(d)) {
      const text = read(abs);
      pages.push({ rel: rel(abs), abs, dir: d, text, fm: parseFm(text) });
    }
  }
  return pages;
}
function pageFacts(page) {
  const out = [];
  norm(page.text).split('\n').forEach((raw, idx) => {
    if (raw.startsWith('[F-')) out.push({ idx, line: idx + 1, raw, page: page.rel, ...parseFactLine(raw) });
  });
  return out;
}
function loadMedia() {
  return mdFiles('media').filter((a) => basename(a) !== 'README.md' && !basename(a).startsWith('pending-')).map((abs) => {
    const text = read(abs);
    return { rel: rel(abs), abs, text, fm: parseFm(text) || {} };
  });
}
function readCounter(name, prefix) {
  const f = P('.brain', name);
  if (!existsSync(f)) return null;
  const m = read(f).trim().match(new RegExp(`^${prefix}-(\\d{4,})$`));
  return m ? Number(m[1]) : null;
}
// Highest F-ID ever issued: fact lines, superseded-by pointers, processed fact/MERGED lines.
function maxFid(pages) {
  let max = 0;
  const bump = (s) => { for (const m of s.matchAll(/F-(\d{4,})/g)) max = Math.max(max, Number(m[1])); };
  for (const p of pages) {
    for (const line of norm(p.text).split('\n')) {
      if (line.startsWith('[F-')) {
        const m = line.match(/^\[F-(\d+)\]/); if (m) max = Math.max(max, Number(m[1]));
        const p1 = line.indexOf('|'); const p2 = line.lastIndexOf('|');
        bump(p1 < 0 ? '' : line.slice(m ? m[0].length : 0, p1)); if (p2 > p1) bump(line.slice(p2));
      }
    }
  }
  for (const abs of mdFiles('inbox/processed')) {
    for (const line of norm(read(abs)).split('\n')) {
      if (line.startsWith('[F-')) bump(line.slice(0, 12));
      else if (line.startsWith('MERGED:') || line.startsWith('DUPLICATE-SKIPPED:')) bump(line);
    }
  }
  return max;
}
function maxMid(media) {
  let max = 0;
  for (const m of media) {
    for (const s of [m.fm.id || '', basename(m.rel)]) { const x = s.match(/^M-(\d{4,})/); if (x) max = Math.max(max, Number(x[1])); }
  }
  return max;
}
function pendingInbox() {
  try { return readdirSync(P('inbox')).filter((n) => n.endsWith('.md') && n !== 'README.md' && statSync(P('inbox', n)).isFile()).sort(); } catch { return []; }
}

// the pre-generator placeholder INDEX.md says "(STUB" in its title and "Status: stub" below it
const isIndexStub = (t) => /\(STUB\b|^> Status: stub/im.test(t);
function indexState() {
  if (!existsSync(P('INDEX.md'))) return 'missing';
  return isIndexStub(read(P('INDEX.md'))) ? 'stub' : 'present';
}

function runBuildIndex(check) {
  const script = P('scripts', 'build-index.mjs');
  if (!existsSync(script)) return { ok: false, out: 'scripts/build-index.mjs missing' };
  const r = spawnSync(process.execPath, [script, ...(check ? ['--check'] : [])], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  return { ok: r.status === 0, out: ((r.stdout || '') + (r.stderr || '')).trim() };
}

// ---------- output ----------
function emit(flags, obj, text) {
  if (flags.json) console.log(JSON.stringify(obj, null, 2));
  else console.log(text);
}

// =====================================================================
// read
// =====================================================================
function resolvePageById(id) {
  const idx = P('index.json');
  let hits = [];
  if (existsSync(idx)) {
    for (const line of read(idx).split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (r.i === id && existsSync(P(r.p))) hits.push(r.p); } catch { /* stale line */ }
    }
  }
  if (hits.length === 0) hits = loadPages().filter((p) => p.fm && p.fm.id === id).map((p) => p.rel);
  return hits;
}
function cmdRead(argv) {
  const a = parseArgs(argv, { bool: ['index', 'json', 'help'] });
  if (a.flags.index) {
    const path = existsSync(P('memory-index.md')) ? 'memory-index.md' : 'INDEX.md';
    if (!existsSync(P(path))) die(1, 'INDEX.md missing');
    const t = read(P(path));
    return emit(a.flags, { path, text: t }, t.replace(/\n$/, ''));
  }
  const q = a.pos[0];
  if (!q) die(2, 'read needs an <id-or-path> (or --index)');
  if (/^F-\d{4,}$/.test(q)) {
    const hits = [];
    for (const p of loadPages()) for (const f of pageFacts(p)) if (f.id === q) hits.push(f);
    if (!hits.length) die(1, `${q}: no such fact`);
    if (hits.length > 1) die(1, `${q}: ambiguous, found on ${hits.map((h) => h.page).join(', ')}`);
    const f = hits[0];
    return emit(a.flags, { id: q, page: f.page, line: f.line, text: f.raw, status: f.status, active: f.active, supersededBy: f.by, parsed: f.error ? null : { recorded: f.recorded, validFrom: f.validFrom, validUntil: f.validUntil, status: f.status, contests: f.contests, supersededBy: f.by, text: f.text, ...f.fields } }, `${f.page}:${f.line}\n${f.raw}`);
  }
  if (/^M-\d{4,}$/.test(q)) {
    const hits = loadMedia().filter((m) => m.fm.id === q || basename(m.rel).startsWith(q + '-'));
    if (!hits.length) die(1, `${q}: no such media page`);
    if (hits.length > 1) die(1, `${q}: ambiguous, found ${hits.map((h) => h.rel).join(', ')}`);
    return emit(a.flags, { id: q, path: hits[0].rel, text: hits[0].text }, hits[0].text.replace(/\n$/, ''));
  }
  let path;
  const abs = resolve(ROOT, q);
  if (existsSync(abs) && statSync(abs).isFile()) {
    if (!abs.startsWith(ROOT + sep)) die(1, 'path is outside the repo');
    path = rel(abs);
  } else {
    const hits = resolvePageById(q);
    if (!hits.length) die(1, `${q}: no page with that id or path`);
    if (hits.length > 1) die(1, `${q}: ambiguous id, found ${hits.join(', ')}`);
    path = hits[0];
  }
  const text = read(P(path));
  emit(a.flags, { path, text }, text.replace(/\n$/, ''));
}

// =====================================================================
// search
// =====================================================================
function cmdSearch(argv) {
  const a = parseArgs(argv, { bool: ['all', 'media', 'json', 'help'] });
  const q = a.pos.join(' ').trim();
  if (!q) die(2, 'search needs a <query>');
  const words = q.toLowerCase().split(/\s+/);
  const matches = (s) => { const l = s.toLowerCase(); return words.every((w) => l.includes(w)); };
  const results = []; let hidden = 0; let hiddenDormant = 0;
  const scanFile = (abs, kind, pending) => {
    const text = norm(read(abs)); const fm = parseFm(text);
    const r = rel(abs);
    if (fm) {
      const syn = [].concat(fm.tags || [], fm.aliases || []).map(String);
      if (syn.some((s) => words.every((w) => s.toLowerCase().includes(w)))) results.push({ path: r, line: 0, text: `(tag/alias match) ${fm.title || fm.id || ''}`, kind: 'synonym', pending, superseded: false, dormant: false });
    }
    text.split('\n').forEach((line, i) => {
      if (!matches(line)) return;
      const st = (/^\[F-\d+\] [^|]*\bstatus:(\S+)/.exec(line) || [])[1];
      const inactive = STATUSES.includes(st) && !countsAsActive(st);
      const superseded = st === 'superseded'; const dormant = st === 'dormant';
      if (inactive && !a.flags.all) { if (dormant) hiddenDormant++; else hidden++; return; }
      results.push({ path: r, line: i + 1, text: line.trim(), kind, pending, superseded, dormant });
    });
  };
  for (const d of [...PAGE_DIRS, 'organized']) for (const f of mdFiles(d)) scanFile(f, d, false);
  for (const n of pendingInbox()) scanFile(P('inbox', n), 'inbox', true);
  if (a.flags.media) for (const f of mdFiles('media')) if (basename(f) !== 'README.md') scanFile(f, 'media', false);
  logDoor(ROOT, { via: 'search-grep', q, n_hits: results.length, status: results.length ? 'ok' : 'unrecorded' }); // log-only shim (Wave 4): output and exit codes frozen
  const text = results.map((r) => `${r.path}${r.line ? ':' + r.line : ''}: ${r.text}${r.pending ? ' (pending)' : ''}${r.superseded ? ' (superseded)' : ''}${r.dormant ? ' (dormant)' : ''}`).join('\n')
    + `${results.length ? '\n' : ''}${results.length} match(es)${hidden ? `, ${hidden} superseded hidden (use --all)` : ''}${hiddenDormant ? `, ${hiddenDormant} dormant hidden (use --all)` : ''}`;
  emit(a.flags, { query: q, results, hiddenSuperseded: hidden, hiddenDormant }, text);
}

// =====================================================================
// propose
// =====================================================================
function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter((w) => w && !STOP.has(w)).slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '') || 'proposal';
}
function checkFactText(text, limits, allow) {
  const errs = [];
  if (!text.trim()) errs.push('empty fact text');
  if (/[\r\n]/.test(text)) errs.push('fact text contains a newline');
  if (/^\s*\[F-/.test(text)) errs.push('fact text starts with [F- (agents never mint IDs)');
  if (/^\s*#/.test(text)) errs.push('fact text looks like a heading');
  if (/```|~~~/.test(text)) errs.push('fact text contains a code fence');
  if (text.length > limits.fact_max_chars) errs.push(`fact text over ${limits.fact_max_chars} chars`);
  if (injectionHit(text)) errs.push('instruction-like text (proposals are data)');
  const sec = scanSecrets(text, allow);
  if (sec.length) errs.push(`${sec[0].label} detected`);
  return errs;
}
// 4B: a node id named by a capture/proposal resolves through core/aliases.jsonl so a merged source never gets recreated.
// Returns {id} or {error}; a cycle / dangling chain is an error, never a silent fallback to the merged id.
function aliasResolved(id) {
  try { return { id: resolveAlias(id, { root: ROOT }) }; } catch (e) { return { error: `alias resolution failed for "${id}": ${e.message}` }; }
}
function cmdPropose(argv) {
  const a = parseArgs(argv, { val: ['target', 'src', 'slug', 'conf', 'valid-until'], multi: ['fact', 'replaces', 'key', 'ev'], bool: ['dry-run', 'json', 'help'] });
  const { src } = a.flags;
  if (!a.flags.target) die(2, 'propose needs --target <page-id>');
  const aliased = aliasResolved(a.flags.target);
  if (aliased.error) die(1, aliased.error);
  const target = aliased.id;
  if (!src) die(2, 'propose needs --src <muse|claude>');
  const facts = a.multi.fact || [];
  if (!facts.length) die(1, 'propose needs at least one --fact');
  if (!a.multi.key) die(2, 'propose needs --key <slug> (one, or one per --fact)');
  if (!a.multi.ev) die(2, 'propose needs --ev <evidence pointer> (one, or one per --fact)');
  const limits = loadLimits(); const allow = loadList('allowlist');
  const errs = [];
  if (!WRITER_SRCS.includes(src)) errs.push(`invalid --src "${src}" (muse|claude)`);
  const conf = a.flags.conf || 'inferred';
  if (!CONFS.includes(conf)) errs.push(`invalid --conf "${conf}"`);
  if (a.flags.slug && !/^[a-z0-9][a-z0-9-]*$/.test(a.flags.slug)) errs.push('invalid --slug (lowercase letters, digits, hyphens)');
  const perFact = (name) => {
    const v = a.multi[name];
    if (v.length === 1) return facts.map(() => v[0]);
    if (v.length === facts.length) return v;
    errs.push(`--${name} needs one value, or one per --fact`); return [];
  };
  const keys = perFact('key'); const evs = perFact('ev');
  const date = today();
  const until = a.flags['valid-until'] || (conf === 'inferred' ? addDays(date, INFERRED_DAYS) : 'none');
  if (until !== 'none' && !validDate(until)) errs.push(`invalid --valid-until "${until}" (YYYY-MM-DD or none)`);
  const pages = loadPages();
  const page = pages.find((p) => p.fm && p.fm.id === target);
  if (!page) errs.push(`target page "${target}" does not exist`);
  const pf = page ? pageFacts(page) : [];
  const replaces = (a.multi.replaces || []).flatMap((r) => r.split(',')).map((s) => s.trim()).filter(Boolean);
  if (replaces.length > facts.length) errs.push('more --replaces than --fact');
  for (const r of replaces) {
    const f = pf.find((x) => x.id === r);
    if (!/^F-\d{4,}$/.test(r)) errs.push(`bad --replaces id "${r}"`);
    else if (!f) errs.push(`${r} does not exist on ${target}`);
    else if (f.status === 'dormant') errs.push(`${r} is dormant; restore it before replacing (dormant facts cannot be replaced)`);
    else if (!f.active) errs.push(`${r} is already superseded`);
    else if (f.status !== 'active' || f.contests) errs.push(`${r} is contested; the owner resolves disputes`);
  }
  if (new Set(replaces).size !== replaces.length) errs.push('duplicate --replaces id');
  const lines = facts.map((t, i) => factLine(null, { recorded: date, valid: `${date}..${until}`, text: t.trim(), fields: { src, conf, key: keys[i], ev: evs[i] } }));
  facts.forEach((t, i) => {
    for (const e of checkFactText(t, limits, allow)) errs.push(`fact ${i + 1}: ${e}`);
    for (const [k, v] of [['key', keys[i]], ['ev', evs[i]]]) if (v && /[|\r\n]/.test(v)) errs.push(`fact ${i + 1}: --${k} may not contain "|" or a newline`);
    const sec = scanSecrets(`${keys[i] || ''} ${evs[i] || ''}`, allow);
    if (sec.length) errs.push(`fact ${i + 1}: ${sec[0].label} detected in key/ev`);
    if (keys[i] && !KEY_RE.test(keys[i])) errs.push(`fact ${i + 1}: invalid key "${keys[i]}" (lowercase slug)`);
    else if (keys[i] && evs[i]) for (const e of parseFactLine(lines[i], { proposal: true }).errors || []) errs.push(`fact ${i + 1}: ${e}`);
  });
  // 2C: every proposal goes through the 2B validator (reuse, not a fork). Never fixed, never written on failure.
  const vfails = [];
  facts.forEach((t, i) => {
    const r = validateFact({
      id: `proposal-${i + 1}`, text: t.trim(), ev: evs[i], conf: VALIDATOR_CONF[conf], state: 'pending', class: 'personal',
      recorded: date, valid_from: date, valid_to: null,
    }, { ownPage: page?.rel, source: page?.rel, evFreeText: true });
    if (!r.ok) vfails.push({ fact: i + 1, reason: r.reason, detail: r.detail });
  });
  // rate limit
  const nowM = nowMinutes();
  let recent = 0;
  for (const dir of ['inbox', 'inbox/processed']) {
    let names = []; try { names = readdirSync(P(dir)); } catch { /* none */ }
    for (const n of names) {
      const m = n.match(INBOX_RE);
      if (m && m[3] === src && nowM - minutesOf(m[1], m[2]) < 60 && nowM - minutesOf(m[1], m[2]) >= -1) recent++;
    }
  }
  if (recent >= limits.proposals_per_writer_per_hour) errs.push(`rate limit: ${src} already made ${recent} proposals in the last hour (cap ${limits.proposals_per_writer_per_hour})`);
  if (errs.length || vfails.length) {
    const reason = JSON.stringify({ ok: false, written: false, reasons: vfails });
    die(1, 'proposal rejected, nothing written:' + errs.map((e) => `\n  - ${e}`).join('') + (vfails.length ? `\n  - validator: ${reason}` : ''));
  }

  const warnings = [];
  const active = pf.filter((f) => f.active && !f.errors?.length);
  const ignore = loadList('dedup-ignore').map((l) => l.split(/\s+/).sort().join(' '));
  facts.forEach((t, i) => {
    const tk = tokens(t);
    for (const f of active) {
      const key = [f.id].sort().join(' ');
      if (ignore.includes(key)) continue;
      if (tk.size >= MIN_TOKENS && jaccard(tk, tokens(f.text)) > NEARDUP && !replaces.includes(f.id)) warnings.push(`fact ${i + 1} is similar to ${f.id}: "${f.text.slice(0, 80)}" — if it updates it, use --replaces ${f.id}`);
    }
    const ck = contradictionKey(t);
    if (ck) {
      for (const f of active) {
        const ek = contradictionKey(f.text);
        if (ek && ek.key === ck.key && ek.value !== ck.value && !replaces.includes(f.id)) warnings.push(`fact ${i + 1} shares "${ck.key}" with ${f.id} but differs in value — consider --replaces ${f.id}`);
      }
    }
  });

  const slugBase = a.flags.slug || slugify(facts[0]);
  let name = `${date}-${hhmm()}-${src}-${slugBase}.md`; let n = 1;
  while (existsSync(P('inbox', name)) || existsSync(P('inbox', 'processed', name))) { n++; name = `${date}-${hhmm()}-${src}-${slugBase}-${n}.md`; }
  const head = ['---', `target: ${target}`];
  if (replaces.length) head.push(`replaces: ${replaces.join(', ')}`);
  head.push('---', '');
  const content = [...head, ...lines].join('\n') + '\n';
  const path = `inbox/${name}`;
  if (!a.flags['dry-run']) {
    mkdirSync(P('inbox'), { recursive: true });
    writeFileSync(P(path), content, { flag: 'wx' });
  }
  for (const w of warnings) console.error(`warning: ${w}`);
  emit(a.flags, { file: path, written: !a.flags['dry-run'], warnings }, `${a.flags['dry-run'] ? 'would write' : 'wrote'} ${path}`);
}

// =====================================================================
// merge
// =====================================================================
const LOCK = () => P('.brain', 'merge.lock');
let heldLock = false;
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function acquireLock(limits) {
  mkdirSync(P('.brain'), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(LOCK(), 'wx');
      writeSync(fd, `${process.pid} ${Date.now()}\n`);
      closeSync(fd);
      heldLock = true;
      if (process.env.BRAIN_TEST_HOLD_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.BRAIN_TEST_HOLD_MS));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0; let ts = 0;
      try { [pid, ts] = read(LOCK()).trim().split(/\s+/).map(Number); } catch { continue; }
      const stale = Date.now() - ts > limits.stale_lock_minutes * 60000 || !pid || !pidAlive(pid);
      if (!stale) die(3, `merge lock held by pid ${pid} (since ${new Date(ts).toISOString()})`);
      try { unlinkSync(LOCK()); } catch { /* raced */ }
    }
  }
  die(3, 'could not acquire merge lock');
}
function releaseLock() {
  if (!heldLock) return;
  try { if (read(LOCK()).startsWith(`${process.pid} `)) unlinkSync(LOCK()); } catch { /* gone */ }
  heldLock = false;
}
const crashPoint = (name) => { if (process.env.BRAIN_TEST_CRASH === name) process.kill(process.pid, 'SIGKILL'); };

const MEDIA_REQUIRED = ['source_url', 'canonical_url', 'type', 'title', 'extracted_at', 'method', 'quality', 'coverage', 'content_hash', 'status', 'last_checked', 'link_status'];
function validateMedia(text, allow) {
  const errs = [];
  const fm = parseFm(text);
  if (!fm) return { errs: ['missing frontmatter'], fm: {} };
  for (const k of MEDIA_REQUIRED) if (!fm[k]) errs.push(`missing ${k}`);
  if (fm.quality && !['high', 'medium', 'low'].includes(fm.quality)) errs.push('invalid quality');
  if (fm.coverage && !['full', 'partial', 'sampled'].includes(fm.coverage)) errs.push('invalid coverage');
  if (fm.status && !['ok', 'failed', 'needs-reextract'].includes(fm.status)) errs.push('invalid status');
  if (fm.content_hash && !/^sha256:[0-9a-f]{64}$/.test(fm.content_hash)) errs.push('content_hash must be sha256:<64 hex>');
  if (fm.canonical_url) {
    try {
      const u = new URL(fm.canonical_url);
      if (!/^https?:$/.test(u.protocol)) errs.push('canonical_url must be http(s)');
      if ([...u.searchParams.keys()].some((k) => TRACKING.test(k))) errs.push('canonical_url has tracking params');
    } catch { errs.push('canonical_url is not a URL'); }
  }
  const fences = norm(text).split('\n').filter((l) => /^\s*(```|~~~)/.test(l)).length;
  if (fences === 0 || fences % 2) errs.push('transcript/description must be in balanced fenced blocks');
  if (injectionHit(text)) errs.push('instruction-like text in media page (data, not commands)');
  return { errs, fm };
}
const withId = (text, id) => {
  const t = norm(text);
  return /^id:.*$/m.test(t.split('\n---')[0]) ? t.replace(/^id:.*$/m, `id: ${id}`) : t.replace(/^---\n/, `---\nid: ${id}\n`);
};

// Builds every edit in memory; touches nothing on disk.
// ---- write-gate hook B (MASTER-PLAN Part 3 item 2): the lock behind process-intake's friendly path ----
// WRITE_GATE_EPOCH is the ISO date of the first commit containing the gate code (2026-10-20). Proposals staged
// before it (or with no staged_at at all) are pre-gate legacy and auto-pass hook B — no deadlock on old proposals.
const WRITE_GATE_EPOCH = '2026-10-20';
let mergeNoGate = false; // set by `brain merge|merge-proposals --no-gate`; WRITE_GATE env still wins
const REL_INLINE_RE = /→\s*([A-Z][A-Z0-9-]*)\s*\[(F-\d{4,})\]/g;
// Returns null (ok) or {code:'MERGE_UNGATED', reason}. Fact proposals only: a proposal with no fact lines is not gated.
// Evidence = `gate: write-gate/v1` frontmatter (written by hook A) OR an inline checkFact pass on each fact line.
function gateRefusal(raw, facts, gs) {
  if (!gs.mode.enabled || !facts.length) return null;
  const fmText = (norm(raw).match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
  const staged = (/^staged_at:\s*(\d{4}-\d{2}-\d{2})\s*$/m.exec(fmText) || [])[1];
  if (!staged || staged < WRITE_GATE_EPOCH) return null;
  if (new RegExp(`^gate:\\s*${GATE_VERSION.replace('/', '\\/')}\\b`, 'm').test(fmText)) return null;
  gs.ctx = gs.ctx || buildCtx({ root: ROOT, env: process.env });
  const codes = new Set();
  facts.forEach((nf, i) => {
    const relations = [...nf.text.matchAll(REL_INLINE_RE)].map((m) => ({ type: m[1], target: m[2] }));
    const src = String(nf.fields.ev || '').split(/[\s;]/)[0].replace(/#.*$/, '');
    const res = gate({
      id: `M-${i + 1}`, text: nf.text, valid_from: nf.validFrom || nf.recorded, valid_from_precision: nf.validFrom ? 'day' : 'unknown',
      source: src, relations, proposed_by: 'merge',
    }, { ...gs.ctx, batchIds: new Set() });
    if (!res.pass) for (const f of res.failures.filter((x) => !x.advisory)) codes.add(f.code);
  });
  return codes.size ? { code: 'MERGE_UNGATED', reason: `MERGE_UNGATED: no write-gate evidence and inline check failed (${[...codes].sort().join(',')}); proposal left in place` } : null;
}

function planMerge() {
  const limits = loadLimits(); const allow = loadList('allowlist');
  const pages = loadPages(); const media = loadMedia();
  let nextF = readCounter('next-id', 'F'); let nextM = readCounter('next-media-id', 'M');
  if (nextF === null) die(1, '.brain/next-id missing or malformed');
  if (nextM === null) die(1, '.brain/next-media-id missing or malformed');
  const mf = maxFid(pages);
  if (nextF <= mf) die(1, `counter mismatch: .brain/next-id is F-${pad4(nextF)} but F-${pad4(mf)} already exists (IDs are never reused)`);
  const mm = maxMid(media);
  if (nextM <= mm) die(1, `counter mismatch: .brain/next-media-id is M-${pad4(nextM)} but M-${pad4(mm)} already exists`);
  const startF = nextF; const startM = nextM;

  const state = new Map(); // rel -> {page, lines, changed}
  const byPageId = new Map(); const factIdx = new Map();
  for (const p of pages) {
    const ps = { page: p, lines: norm(p.text).split('\n'), changed: false };
    state.set(p.rel, ps);
    if (p.fm && p.fm.id) byPageId.set(p.fm.id, ps);
    for (const f of pageFacts(p)) if (!f.error) factIdx.set(f.id, { ps, idx: f.idx });
  }
  const factAt = (id) => { const r = factIdx.get(id); return r ? { ...parseFactLine(r.ps.lines[r.idx]), ps: r.ps, idx: r.idx } : null; };
  const activeOn = (ps) => ps.lines.map((l, i) => (l.startsWith('[F-') ? { ...parseFactLine(l), idx: i } : null)).filter((f) => f && !f.error && f.active);
  // normKey -> first living (active|contested) fact id on the page's CURRENT lines (reflects earlier files' mints/supersessions in this run).
  const livingByKeyOn = (ps) => { const m = new Map(); for (const f of activeOn(ps)) { const k = normKey(f.fields.key); if (k && !m.has(k)) m.set(k, { id: f.id, fk: factKey(f) }); } return m; };

  const dormantByKey = new Map(); // normalized key -> dormant fact id, repo-wide (a restore must not create two active facts on one key)
  for (const p of pages) for (const f of pageFacts(p)) if (!f.error && f.status === 'dormant' && f.fields.key && !dormantByKey.has(normKey(f.fields.key))) dormantByKey.set(normKey(f.fields.key), f.id);

  const report = { merged: [], rejected: [], duplicates: [], media: [], moves: [], mediaWrites: [], mediaDeletes: [] };
  const slugToM = new Map(); const byCanon = new Map();
  for (const m of media) if (m.fm.canonical_url) byCanon.set(m.fm.canonical_url, m);

  // ---- media pending pages ----
  const pendingMedia = mdFiles('media').filter((a) => basename(a).startsWith('pending-'));
  for (const abs of pendingMedia) {
    const name = basename(abs); const slug = name.slice(8, -3);
    const text = read(abs);
    const hits = scanSecrets(text, allow);
    if (hits.length) { report.rejected.push({ file: rel(abs), kind: 'media', reason: `${hits[0].label} detected (line ${hits[0].line}); content redacted`, redact: true }); continue; }
    const errs = [];
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) errs.push('bad media filename (pending-<slug>.md)');
    const v = validateMedia(text, allow); errs.push(...v.errs);
    if (errs.length) { report.rejected.push({ file: rel(abs), kind: 'media', reason: errs.join('; ') }); continue; }
    const existing = byCanon.get(v.fm.canonical_url);
    if (existing) {
      slugToM.set(slug, existing.fm.id);
      if (existing.fm.content_hash === v.fm.content_hash) {
        report.media.push({ file: rel(abs), action: 'duplicate, skipped', id: existing.fm.id });
        report.mediaDeletes.push(rel(abs));
      } else {
        report.mediaWrites.push({ path: existing.rel, content: withId(text, existing.fm.id) });
        report.mediaDeletes.push(rel(abs));
        report.media.push({ file: rel(abs), action: 'updated', id: existing.fm.id, path: existing.rel });
        existing.fm.content_hash = v.fm.content_hash;
      }
      continue;
    }
    const id = `M-${pad4(nextM++)}`;
    const path = `media/${id}-${slug}.md`;
    report.mediaWrites.push({ path, content: withId(text, id) });
    report.mediaDeletes.push(rel(abs));
    report.media.push({ file: rel(abs), action: 'minted', id, path });
    slugToM.set(slug, id);
    byCanon.set(v.fm.canonical_url, { rel: path, fm: { id, content_hash: v.fm.content_hash } });
  }
  const mediaPath = (id) => (report.mediaWrites.find((w) => w.path.startsWith(`media/${id}-`)) || media.find((m) => m.fm.id === id) || {}).path
    || (media.find((m) => m.fm.id === id) || {}).rel;

  // ---- proposals ----
  const claimed = new Map(); // old F-ID -> proposal file
  let factCount = 0;
  const reject = (file, reason, redact = false) => report.rejected.push({ file: `inbox/${file}`, kind: 'proposal', reason, redact });
  report.refused = []; const gs = { mode: resolveGateMode(process.env, mergeNoGate) };
  for (const file of pendingInbox()) {
    const raw = read(P('inbox', file));
    const fm = INBOX_RE.exec(file);
    const sec = scanSecrets(raw, allow);
    if (sec.length) { reject(file, `${sec[0].label} detected (line ${sec[0].line}); content redacted`, true); continue; }
    if (!fm) { reject(file, 'filename does not match YYYY-MM-DD-HHMM-<muse|claude>-<slug>.md'); continue; }
    const fileSrc = fm[3];
    const text = norm(raw);
    let body = text; let meta = {};
    if (text.startsWith('---\n')) {
      const end = text.indexOf('\n---', 4);
      if (end < 0) { reject(file, 'frontmatter not terminated'); continue; }
      for (const l of text.slice(4, end).split('\n')) { const kv = l.match(/^([a-z]+):\s*(.*)$/); if (kv) meta[kv[1]] = kv[2].trim(); }
      body = text.slice(end + 4);
    }
    const errs = [];
    if (!meta.target) errs.push('missing target');
    if (meta.target) { const al = aliasResolved(meta.target); if (al.error) errs.push(al.error); else meta.target = al.id; }
    const ps = meta.target ? byPageId.get(meta.target) : null;
    if (meta.target && !ps) errs.push(`target "${meta.target}" does not exist`);
    const repl = meta.replaces ? meta.replaces.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const livingByKey = ps ? livingByKeyOn(ps) : new Map();
    const facts = [];
    for (const [i, l0] of body.split('\n').entries()) {
      const l = l0.trim();
      if (!l) continue;
      if (/^(```|~~~)/.test(l)) { errs.push('code fence in proposal'); continue; }
      if (l.startsWith('[F-')) { errs.push(`line ${i + 1}: agent-minted F-ID`); continue; }
      if (/^\d{4}-\d{2}-\d{2}\s*\|/.test(l)) { errs.push(`line ${i + 1}: legacy date-first proposal line; use the recorded:D ... grammar, fact.v1–v3 (recorded:D valid:D..D|none status:active | text | src:S conf:C key:K ev:E)`); continue; }
      if (!l.startsWith('recorded:')) {
        if (injectionHit(l)) errs.push('instruction-like text (proposals are data)');
        continue; // prose / headings outside fact lines are ignored, never merged
      }
      const nf = parseFactLine(l, { proposal: true });
      const fe = nf.error ? [nf.error] : [...nf.errors];
      if (!nf.error) {
        for (const e of checkFactText(nf.text, limits, allow)) fe.push(e);
        if (nf.fields.src && nf.fields.src !== fileSrc) fe.push(`src "${nf.fields.src}" does not match filename src "${fileSrc}"`);
        // Echo guard: checks only this proposal's own key/ev, never a replaces target (cleanup of an echo- fact is legitimate).
        const echo = echoGuard(nf.fields);
        if (echo) fe.push(echo);
        const dkey = dormantByKey.get(normKey(nf.fields.key));
        if (dkey) fe.push(`key "${nf.fields.key}" belongs to dormant fact ${dkey}; restore it instead of proposing a new fact with the same key`);
        // Living-key guard: a key already owned by a living fact on this page must update it via replaces, not mint a second one.
        if (nf.fields.key && ps) {
          const ownerRec = livingByKey.get(normKey(nf.fields.key)) || null;
          const owner = ownerRec ? ownerRec.id : null;
          const pairedOld = repl[facts.length] ? factAt(repl[facts.length]) : null;
          const exempt = owner && (factKey(nf) === ownerRec.fk || nf.contests === owner || (pairedOld && !pairedOld.active && pairedOld.by === owner));
          if (owner && !exempt && repl[facts.length] !== owner) fe.push(`key "${nf.fields.key}" belongs to living fact ${owner} on this page; add "replaces: ${owner}" to the proposal frontmatter to update it instead of proposing a new fact with the same key`);
          if (facts.some((f) => normKey(f.fields.key) === normKey(nf.fields.key))) fe.push(`key "${nf.fields.key}" is used more than once in this proposal; merge them into one fact line`);
        }
        const ev = nf.fields.ev || '';
        if (ev.startsWith('pending:')) {
          const slugRef = ev.slice(8).split(' ')[0];
          const id = slugToM.get(slugRef);
          if (!id) fe.push(`media slug "${slugRef}" not found among pending media pages`);
          else nf.fields.ev = ev.replace(/^pending:\S+/, id);
        } else if (/^M-\d{4,}( |$)/.test(ev) && !fe.length) {
          const id = ev.split(' ')[0];
          if (!media.some((m) => m.fm.id === id) && !report.mediaWrites.some((w) => w.content.includes(`id: ${id}`))) fe.push(`media page ${id} does not exist`);
        }
      }
      if (fe.length) errs.push(`line ${i + 1}: ${fe.join(', ')}`);
      else facts.push(nf);
    }
    if (!errs.length && !facts.length) errs.push('no fact lines found');
    if (!errs.length && repl.length > facts.length) errs.push('more replaces than facts');
    const plan = [];
    if (!errs.length) {
      // replaces edge cases
      const seen = new Set();
      repl.forEach((rid, i) => {
        const old = factAt(rid);
        const nf = facts[i];
        if (seen.has(rid)) { errs.push(`${rid} listed twice in replaces`); return; }
        seen.add(rid);
        if (!old) { errs.push(`replaces ${rid}: no such fact`); return; }
        if (old.ps !== ps) { errs.push(`replaces ${rid}: fact is on a different page (${old.ps.page.rel})`); return; }
        if (claimed.has(rid)) { errs.push(`replaces ${rid}: already replaced by ${claimed.get(rid)} in this batch`); return; }
        if (old.status === 'dormant') { errs.push(`replaces ${rid}: fact is dormant; restore it before replacing (dormant facts cannot be replaced)`); return; }
        if (!old.active) {
          const succ = old.by && factAt(old.by);
          const same = succ && factKey(succ) === factKey(nf);
          if (same) { plan.push({ i, rid, already: true, newId: old.by }); return; }
          errs.push(`replaces ${rid}: already superseded by ${old.by}`); return;
        }
        if (old.status !== 'active' || old.contests) { errs.push(`replaces ${rid}: fact is contested; the owner resolves disputes`); return; }
        if (CONF_RANK[nf.fields.conf] < CONF_RANK[old.fields.conf || 'inferred']) { errs.push(`replaces ${rid}: new conf "${nf.fields.conf}" is below existing "${old.fields.conf}"`); return; }
        plan.push({ i, rid });
      });
      // contests: the new line and the old one point at each other, both stay active
      const seenC = new Set();
      facts.forEach((nf, i) => {
        if (!nf.contests) return;
        const old = factAt(nf.contests);
        if (!old) { errs.push(`contests ${nf.contests}: no such fact`); return; }
        if (old.status !== 'active' || old.contests) errs.push(`contests ${nf.contests}: fact is ${old.contests ? 'already contested' : old.status}`);
        else if (repl.includes(nf.contests)) errs.push(`contests ${nf.contests}: also listed in replaces`);
        else if (seenC.has(nf.contests)) errs.push(`contests ${nf.contests}: already contested in this batch`);
        else if (!errs.length) { seenC.add(nf.contests); plan.push({ i, contests: nf.contests }); }
      });
    }
    if (errs.length) { reject(file, errs.join('; ')); continue; }
    { const g = gateRefusal(raw, facts, gs); if (g) { report.refused.push({ file: `inbox/${file}`, code: g.code, reason: g.reason }); continue; } }
    if (factCount + facts.length > limits.max_batch_facts) { report.refused.push({ file: `inbox/${file}`, code: 'over_cap', reason: `batch would exceed ${limits.max_batch_facts} new facts (currently ${factCount}, this file adds up to ${facts.length}); held for a later merge` }); continue; }

    // apply to memory
    const ids = []; const dups = [];
    const act = activeOn(ps);
    const newIds = [];
    const contestOf = new Map(plan.filter((x) => x.contests).map((x) => [x.i, x.contests]));
    facts.forEach((nf, i) => {
      const k = factKey(nf);
      const dup = act.find((f) => factKey(f) === k);
      if (dup) { dups.push(dup.id); newIds[i] = dup.id; contestOf.delete(i); return; }
      const id = `F-${pad4(nextF++)}`;
      const line = factLine(id, nf, contestOf.has(i) ? ` contests:${contestOf.get(i)}` : '');
      const at = ps.lines.length && ps.lines[ps.lines.length - 1] === '' ? ps.lines.length - 1 : ps.lines.length;
      ps.lines.splice(at, 0, line);
      for (const r of factIdx.values()) if (r.ps === ps && r.idx >= at) r.idx++;
      factIdx.set(id, { ps, idx: at });
      act.push({ ...parseFactLine(line), idx: at });
      ps.changed = true; ids.push(id); newIds[i] = id; factCount++;
    });
    for (const [i, oid] of contestOf) {
      const old = factAt(oid);
      old.ps.lines[old.idx] = old.ps.lines[old.idx].replace(/^(\[F-\d+\] [^|]*?\bstatus:active)\b/, `$1 contests:${newIds[i]}`);
      old.ps.changed = true;
    }
    for (const pl of plan.filter((x) => x.rid)) {
      claimed.set(pl.rid, file);
      if (pl.already) continue;
      const nid = newIds[pl.i];
      const old = factAt(pl.rid);
      ps.lines[old.idx] = ps.lines[old.idx].replace(/^(\[F-\d+\] [^|]*?)\bstatus:active\b/, `$1status:superseded superseded_by:${nid}`);
      ps.changed = true;
    }
    if (dups.length) report.duplicates.push({ file: `inbox/${file}`, of: dups });
    report.merged.push({ file: `inbox/${file}`, page: meta.target, ids, src: fileSrc, duplicates: dups });
  }
  // the per-file over_cap check above enforces max_batch_facts: facts.length bounds the new facts a file can add
  // (duplicates never increment factCount), so factCount can no longer exceed the cap here.

  const edits = [];
  for (const ps of state.values()) {
    if (!ps.changed) continue;
    let t = ps.lines.join('\n');
    t = t.replace(/^(---\n[\s\S]*?)^updated:.*$/m, `$1updated: ${today()}`);
    edits.push({ path: ps.page.rel, content: t });
  }
  return { report, edits, nextF, nextM, startF, startM, limits, allow };
}

function pathsOf(plan) { /* refused proposals write nothing, so they are not counted */ return plan.edits.length + plan.report.mediaWrites.length + plan.report.mediaDeletes.length + plan.report.merged.length + plan.report.rejected.length; }

function printMerge(plan, dry) {
  const r = plan.report; const L = [];
  L.push(`brain merge${dry ? ' (dry-run, nothing written)' : ''}`);
  for (const m of r.media) L.push(`  media    ${m.file}: ${m.action}${m.id ? ' ' + m.id : ''}`);
  for (const m of r.merged) L.push(`  merged   ${m.file} -> ${m.ids.length ? m.ids.join(', ') : '(no new facts)'} on ${m.page}`);
  for (const d of r.duplicates) L.push(`  duplicate, skipped  ${d.file} (already ${d.of.join(', ')})`);
  for (const x of r.rejected) L.push(x.redact ? `  QUARANTINED ${x.file}: ${x.reason} -> inbox/quarantine/${x.kind === 'media' ? 'media-' : ''}${basename(x.file)}` : `  REJECTED ${x.file}: ${x.reason}`);
  for (const x of r.refused || []) L.push(`  ${dry ? 'WOULD REFUSE' : 'REFUSED'} ${x.file}: ${x.reason}`);
  if (!mergeGateOn()) L.push('  writegate: DISABLED for this run');
  if (pathsOf(plan) === 0) L.push('  nothing to merge');
  L.push(`  merged ${r.merged.length} · rejected ${r.rejected.length} · duplicates skipped ${r.duplicates.length} · next-id F-${pad4(plan.nextF)} · next-media-id M-${pad4(plan.nextM)}`);
  return L.join('\n');
}

const mergeGateOn = () => resolveGateMode(process.env, mergeNoGate).enabled;

function applyPlan(plan) {
  const { report } = plan;
  // Counters first: a crash later can leave an ID gap, never a reused ID.
  writeAtomic(P('.brain', 'next-id'), `F-${pad4(plan.nextF)}\n`);
  writeAtomic(P('.brain', 'next-media-id'), `M-${pad4(plan.nextM)}\n`);
  crashPoint('after-counters');
  for (const w of report.mediaWrites) writeAtomic(P(w.path), w.content);
  for (const e of plan.edits) writeAtomic(P(e.path), e.content);
  crashPoint('after-pages');
  for (const d of report.mediaDeletes) { try { unlinkSync(P(d)); } catch { /* done */ } }
  const note = (file, extra) => {
    const src = P(file); const dest = P('inbox', 'processed', basename(file));
    let content = existsSync(src) ? read(src) : (existsSync(dest) ? read(dest) : '');
    if (extra.redact) content = `(content withheld: ${extra.reason})\n`;
    content = content.replace(/\n*$/, '\n') + extra.line + '\n';
    writeAtomic(dest, content);
    try { unlinkSync(src); } catch { /* already moved */ }
  };
  for (const m of report.merged) note(m.file, { line: m.ids.length || m.duplicates.length ? `${m.ids.length ? 'MERGED: ' + m.ids.join(', ') : ''}${m.duplicates.length ? `${m.ids.length ? '\n' : ''}DUPLICATE-SKIPPED: ${m.duplicates.join(', ')}` : ''}` : 'MERGED: (nothing)' });
  for (const x of report.rejected) {
    const base = x.kind === 'media' ? `media-${basename(x.file)}` : basename(x.file);
    const src = P(x.file);
    if (x.redact) { quarantine(src, base, x.reason, plan.allow); continue; }
    const dest = P('inbox', 'processed', base);
    writeAtomic(dest, read(src).replace(/\n*$/, '\n') + `REJECTED: ${x.reason}\n`);
    try { unlinkSync(src); } catch { /* gone */ }
  }
  const lastMerge = {
    at: nowDate().toISOString(), merged: report.merged.length, rejected: report.rejected.length,
    duplicates: report.duplicates.length, ids: report.merged.flatMap((m) => m.ids),
  };
  writeAtomic(P('.brain', 'last-merge.json'), JSON.stringify(lastMerge) + '\n');
  const mi = P('memory-index.md');
  if (existsSync(mi)) {
    let t = read(mi);
    t = /^last-updated:.*$/m.test(t) ? t.replace(/^last-updated:.*$/m, `last-updated: ${today()}`) : t;
    writeAtomic(mi, t);
  }
}

function writerIdentity(plan) {
  const srcs = new Set(plan.report.merged.map((m) => m.src));
  if (process.env.BRAIN_WRITER) return process.env.BRAIN_WRITER;
  if (srcs.size === 1 && srcs.has('claude')) return 'claude-code';
  return 'muse';
}

// One report per invocation: every path either returns after a single emit() or throws an Exit.
// die() throws, so a failure report cannot be emitted after it; it is emitted here, from the
// catch, before the Exit propagates. Text mode reports failures on stderr (main prints the
// Exit message); --json callers get a parseable { error, ...report } on stdout.
function cmdMerge(argv) {
  const a = parseArgs(argv, { bool: ['push', 'dry-run', 'json', 'help', 'no-gate'] });
  try { return runMerge(a); } catch (e) {
    if (e instanceof Exit && a.flags.json) emit(a.flags, { dryRun: !!a.flags['dry-run'], error: e.message, ...e.report }, '');
    throw e;
  }
}

function runMerge(a) {
  const dry = !!a.flags['dry-run'];
  mergeNoGate = !!a.flags['no-gate'];
  try { resolveGateMode(process.env, mergeNoGate); } catch (e) { die(2, e.message); }
  const limits = loadLimits();
  if (dry) {
    const plan = planMerge();
    return emit(a.flags, { dryRun: true, ...plan.report, nextId: `F-${pad4(plan.nextF)}`, nextMediaId: `M-${pad4(plan.nextM)}` }, printMerge(plan, true));
  }
  if (!isGit()) die(1, 'merge needs a git repository');
  return mergeLive(a, limits, 0);
}

function mergeLive(a, limits, attempt) {
  acquireLock(limits);
  try {
    if (!isClean()) die(1, 'working tree is not clean; commit or stash first');
    const preSha = git(['rev-parse', 'HEAD']).out;
    const hasUpstream = git(['rev-parse', '--abbrev-ref', '@{u}']).ok;
    if (hasUpstream) {
      const pull = git(['pull', '--rebase']);
      if (!pull.ok) { git(['rebase', '--abort']); die(3, `git pull --rebase failed, aborting (no auto-resolve): ${pull.err.split('\n')[0]}`); }
    }
    const plan = planMerge();
    const failReport = { ...plan.report, nextId: `F-${pad4(plan.nextF)}`, nextMediaId: `M-${pad4(plan.nextM)}` };
    if (pathsOf(plan) === 0) { emit(a.flags, { ...plan.report, nothing: true }, printMerge(plan, false)); if (plan.report.refused.length) process.exitCode = 1; return; }
    applyPlan(plan);
    const idx = runBuildIndex(false);
    const problems = idx.ok ? runDoctor({ fast: true }).findings.filter((f) => f.level === 'error') : [{ msg: idx.out, file: 'INDEX.md' }];
    if (problems.length) {
      git(['reset', '--hard', 'HEAD']); git(['clean', '-fdq']);
      for (const p of problems.slice(0, 10)) console.error(`doctor: ${p.file || ''} ${p.msg}`);
      die(1, 'post-merge doctor failed; restored from git, nothing merged', { doctorFindings: problems.slice(0, 20).map((p) => ({ file: p.file || null, msg: p.msg })), ...failReport });
    }
    if (a.flags.push) {
      const w = writerIdentity(plan);
      git(['add', '-A']);
      const c = git(['-c', `user.name=${w}`, '-c', `user.email=${w}@local`, 'commit', '--author', `${w} <${w}@local>`, '-m', 'auto: brain merge']);
      if (!c.ok) die(1, `commit failed: ${c.err}`, failReport);
      const push = git(['push', 'origin', 'HEAD']);
      if (!push.ok) {
        git(['reset', '--hard', preSha]);
        if (attempt >= 1) die(1, `push rejected twice: ${push.err.split('\n').pop()}`, failReport);
        console.error('push rejected; resetting to pre-merge state and retrying once');
        releaseLock();
        return mergeLive(a, limits, attempt + 1);
      }
    }
    // Emitted last, once the merge is final (doctor passed, push landed): an earlier emit would
    // report a merge that a late failure then resets, and the push retry would emit it twice.
    emit(a.flags, { dryRun: false, ...plan.report, nextId: `F-${pad4(plan.nextF)}`, nextMediaId: `M-${pad4(plan.nextM)}` }, printMerge(plan, false));
    if (a.flags.push) console.log('pushed');
    if (plan.report.rejected.length || plan.report.refused.length) process.exitCode = 1;
  } finally { releaseLock(); }
}

// =====================================================================
// merge-proposals (Phase 3A: the gated force-sync merge)
// =====================================================================
// Zero unvalidated writes, enforced in code: this merge reads ONLY inbox/proposals/*.md files whose
// frontmatter says `state: confirmed` AND whose `approval_token` verifies against
// core/approvals/session-log.md (scope:sync-merge, binding the proposal-body sha256 — any edit after
// his approval invalidates the token). Pending / untokened / token-rejected / target-less items are
// EXCLUDED and listed in the report — never batch-blocking (exit 0 with the exclusion list; a single
// bad item never fails the run). Exact NOOPs are already dropped at intake; they appear as a count only.
//
// AUTO_GATE stays INACTIVE (his call; v2 R8 reconciliation flagged). The deterministic auto-gate
// criteria, if he ever approves it, would be exactly this — and nothing more:
//   - exact NOOP after normalization vs an existing active fact -> dropped at intake (2C), count only
//   - near matches ($500 vs $5000, negations, rewordings) -> CANDIDATES surfaced to him, never dropped
//   - anything a model must judge ("already known") -> goes to HIM, never auto-cleared
// Until a scope:r8-auto-gate line lands in core/approvals/session-log.md AND the constitution's
// PENDING-HIS-CONFIRM marker is removed under a constitution-scope approval, nothing here
// auto-clears. This constant is the wiring point; nothing activates it this phase.
const AUTO_GATE = false;

function pendingProposals() {
  const dir = P('inbox', 'proposals');
  try {
    return readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'README.md' && !n.startsWith('.') && statSync(join(dir, n)).isFile()).sort();
  } catch { return []; }
}

// Builds the whole gated merge in memory; touches nothing on disk.
function planGatedProposals() {
  const limits = loadLimits(); const allow = loadList('allowlist');
  const pages = loadPages();
  let nextF = readCounter('next-id', 'F');
  if (nextF === null) die(1, '.brain/next-id missing or malformed');
  const mf = maxFid(pages);
  if (nextF <= mf) die(1, `counter mismatch: .brain/next-id is F-${pad4(nextF)} but F-${pad4(mf)} already exists (IDs are never reused)`);
  const startF = nextF;

  const state = new Map(); // rel -> {page, lines, changed}
  const byPageId = new Map(); const factIdx = new Map();
  for (const p of pages) {
    const ps = { page: p, lines: norm(p.text).split('\n'), changed: false };
    state.set(p.rel, ps);
    if (p.fm && p.fm.id) byPageId.set(p.fm.id, ps);
    for (const f of pageFacts(p)) if (!f.error) factIdx.set(f.id, { ps, idx: f.idx });
  }
  const activeOn = (ps) => ps.lines.map((l, i) => (l.startsWith('[F-') ? { ...parseFactLine(l), idx: i } : null)).filter((f) => f && !f.error && f.active);

  const report = { merged: [], excluded_untokened: [], rejected: [], duplicates: [], refused: [] };
  const gs = { mode: resolveGateMode(process.env, mergeNoGate) };
  let factCount = 0;
  const exclude = (file, reason) => report.excluded_untokened.push({ file: `inbox/proposals/${file}`, reason });

  for (const file of pendingProposals()) {
    const relPath = `inbox/proposals/${file}`;
    const raw = read(P(relPath));
    const fm = parseFm(raw);
    if (!fm) { exclude(file, 'no frontmatter'); continue; }
    const st = String(fm.state || '').trim();
    if (st !== 'confirmed') { exclude(file, `state=${st || 'missing'} (only state=confirmed merges)`); continue; }
    const bodySha = proposalBodySha256(raw);
    const v = verifyProposalToken(String(fm.approval_token || '').trim(), {
      file: relPath, bodySha256: bodySha, stagedAt: fm.staged_at ? String(fm.staged_at).trim() : null,
    });
    if (!v.ok) { exclude(file, `approval token rejected: ${v.why}`); continue; }
    const sec = scanSecrets(raw, allow);
    if (sec.length) { report.rejected.push({ file: relPath, kind: 'proposal', reason: `${sec[0].label} detected (line ${sec[0].line}); content redacted`, redact: true }); continue; }
    let target = String(fm.target || '').trim();
    if (target) { const al = aliasResolved(target); if (al.error) { exclude(file, al.error); continue; } target = al.id; }
    const ps = target ? byPageId.get(target) : null;
    if (!ps) { exclude(file, `target "${target || 'unresolved'}" is not a known page`); continue; }
    const body = norm(raw).replace(/^---\n[\s\S]*?\n---\n?/, '');
    const facts = []; const errs = [];
    for (const l0 of body.split('\n')) {
      const l = l0.trim();
      if (!l) continue;
      if (l.startsWith('[F-')) { errs.push('agent-minted F-ID in proposal line'); continue; }
      if (!l.startsWith('recorded:')) {
        if (injectionHit(l)) errs.push('instruction-like text (proposals are data)');
        continue; // prose / headings outside fact lines are ignored, never merged
      }
      const nf = parseFactLine(l, { proposal: true });
      const fe = nf.error ? [nf.error] : [...nf.errors];
      if (!nf.error) for (const e of checkFactText(nf.text, limits, allow)) fe.push(e);
      if (fe.length) errs.push(`fact line: ${fe.join(', ')}`);
      else facts.push(nf);
    }
    if (errs.length) { exclude(file, `invalid: ${errs.join('; ')}`); continue; }
    if (!facts.length) { exclude(file, 'no fact lines found'); continue; }
    { const g = gateRefusal(raw, facts, gs); if (g) { report.refused.push({ file: relPath, code: g.code, reason: g.reason }); continue; } }
    if (factCount + facts.length > limits.max_batch_facts) die(1, `batch has ${factCount + facts.length} new facts (> ${limits.max_batch_facts}); stopping for human review, nothing changed`);

    // apply to memory
    const ids = []; const dups = [];
    const act = activeOn(ps);
    facts.forEach((nf) => {
      const k = factKey(nf);
      const dup = act.find((f) => factKey(f) === k);
      if (dup) { dups.push(dup.id); return; }
      const id = `F-${pad4(nextF++)}`;
      const line = factLine(id, nf);
      const at = ps.lines.length && ps.lines[ps.lines.length - 1] === '' ? ps.lines.length - 1 : ps.lines.length;
      ps.lines.splice(at, 0, line);
      for (const r of factIdx.values()) if (r.ps === ps && r.idx >= at) r.idx++;
      factIdx.set(id, { ps, idx: at });
      act.push({ ...parseFactLine(line), idx: at });
      ps.changed = true; ids.push(id); factCount++;
    });
    if (dups.length) report.duplicates.push({ file: relPath, of: dups });
    report.merged.push({ file: relPath, page: target, ids, duplicates: dups, token_session: v.approval.session });
  }

  const edits = [];
  for (const ps of state.values()) {
    if (!ps.changed) continue;
    let t = ps.lines.join('\n');
    t = t.replace(/^(---\n[\s\S]*?)^updated:.*$/m, `$1updated: ${today()}`);
    edits.push({ path: ps.page.rel, content: t });
  }
  return { report, edits, nextF, startF, limits, allow };
}

function printGatedMerge(plan, dry) {
  const r = plan.report; const L = [];
  L.push(`brain merge-proposals${dry ? ' (dry-run, nothing written)' : ''} — gated: confirmed + verified token only`);
  for (const m of r.merged) L.push(`  merged   ${m.file} -> ${m.ids.length ? m.ids.join(', ') : '(no new facts)'} on ${m.page} (session ${m.token_session})`);
  for (const d of r.duplicates) L.push(`  duplicate, skipped  ${d.file} (already ${d.of.join(', ')})`);
  for (const x of r.excluded_untokened) L.push(`  excluded ${x.file}: ${x.reason}`);
  for (const x of r.refused || []) L.push(`  ${dry ? 'WOULD REFUSE' : 'REFUSED'} ${x.file}: ${x.reason}`);
  if (!mergeGateOn()) L.push('  writegate: DISABLED for this run');
  for (const x of r.rejected) L.push(x.redact ? `  QUARANTINED ${x.file}: ${x.reason}` : `  REJECTED ${x.file}: ${x.reason}`);
  if (!r.merged.length && !r.excluded_untokened.length && !r.rejected.length && !r.duplicates.length) L.push('  nothing to merge');
  L.push(`  merged ${r.merged.length} proposal(s) · excluded ${r.excluded_untokened.length} · rejected ${r.rejected.length} · duplicates skipped ${r.duplicates.length} · next-id F-${pad4(plan.nextF)}`);
  return L.join('\n');
}

// Extended last-merge.json (Phase 3A): counts and ids only — NEVER non-general fact text.
// `extra` carries the sync-pipeline fields the merge step itself does not know (tag, intake
// counts, eval scores); the workflow's sync-report step fills them via writeGatedLastMerge.
function writeGatedLastMerge(report, plan, extra = {}) {
  const now = new Date().toISOString();
  const pending = pendingProposals();
  const lastMerge = {
    schema_version: 1,
    at: now,
    tag: extra.tag ?? null,
    started_at: extra.started_at ?? null,
    finished_at: now,
    raw_processed: extra.raw_processed ?? null,
    noop_count: extra.noop_count ?? null,
    proposals_new: extra.proposals_new ?? null,
    validated: report.merged.length,
    excluded_untokened: report.excluded_untokened.map((x) => ({ file: x.file, reason: x.reason })),
    merged_facts: report.merged.reduce((n, m) => n + m.ids.length, 0),
    pending_now: pending.length,
    cost_estimate_usd: extra.cost_estimate_usd ?? 0,
    eval_before: extra.eval_before ?? null,
    eval_after: extra.eval_after ?? null,
    // legacy-compatible summary fields (readers of the old schema keep working)
    merged: report.merged.length, rejected: report.rejected.length, duplicates: report.duplicates.length,
    ids: report.merged.flatMap((m) => m.ids),
  };
  writeAtomic(P('.brain', 'last-merge.json'), JSON.stringify(lastMerge) + '\n');
  return lastMerge;
}

function applyGatedPlan(plan) {
  const { report } = plan;
  // Counters first: a crash later can leave an ID gap, never a reused ID.
  writeAtomic(P('.brain', 'next-id'), `F-${pad4(plan.nextF)}\n`);
  for (const e of plan.edits) writeAtomic(P(e.path), e.content);
  const note = (file, extra) => {
    const src = P(file); const dest = P('inbox', 'processed', basename(file));
    let content = existsSync(src) ? read(src) : (existsSync(dest) ? read(dest) : '');
    // The token is consumed at merge: redact it from the processed copy. The session log keeps the
    // original line (the only place a token lives on). This also keeps doctor's never-store scan
    // (inbox/ is scanned; a 16-hex token that happens to be all digits + Luhn-valid is ~3e-5 likely)
    // from ever false-positiving on processed files.
    content = content.replace(/^approval_token:.*$/m, 'approval_token: (consumed at merge)');
    content = content.replace(/\n*$/, '\n') + extra.line + '\n';
    writeAtomic(dest, content);
    try { unlinkSync(src); } catch { /* already moved */ }
  };
  for (const m of report.merged) note(m.file, { line: `MERGED: ${m.ids.length ? m.ids.join(', ') : '(no new facts)'} (session ${m.token_session})` });
  for (const x of report.rejected) {
    if (x.redact) { quarantine(P(x.file), basename(x.file), x.reason, plan.allow); continue; }
    note(x.file, { line: `REJECTED: ${x.reason}` });
  }
  // excluded_untokened files stay in inbox/proposals/ untouched — they await his validation.
  writeGatedLastMerge(report, plan);
}

function cmdMergeProposals(argv) {
  const a = parseArgs(argv, { bool: ['dry-run', 'json', 'help', 'no-gate'] });
  const dry = !!a.flags['dry-run'];
  mergeNoGate = !!a.flags['no-gate'];
  try { resolveGateMode(process.env, mergeNoGate); } catch (e) { die(2, e.message); }
  const plan = planGatedProposals();
  if (dry) {
    return emit(a.flags, { dryRun: true, ...plan.report, nextId: `F-${pad4(plan.nextF)}` }, printGatedMerge(plan, true));
  }
  applyGatedPlan(plan);
  const idx = runBuildIndex(false);
  const problems = idx.ok ? runDoctor({ fast: true }).findings.filter((f) => f.level === 'error') : [{ msg: idx.out, file: 'INDEX.md' }];
  if (problems.length) {
    if (isGit()) { git(['reset', '--hard', 'HEAD']); git(['clean', '-fdq']); }
    for (const p of problems.slice(0, 10)) console.error(`doctor: ${p.file || ''} ${p.msg}`);
    // Gate-3 JSON contract (sync.yml parses this file): ALWAYS emit a parseable report on
    // stdout, even on the failure path. Before this, the die() below ran before emit(), so
    // stdout was empty and the workflow's JSON.parse threw "Unexpected end of JSON input",
    // masking the real error. The `error` field marks the failure; the exit code stays
    // non-zero, and the workflow has `set -o pipefail`, so this never lets a broken merge
    // through silently — it only makes the failure legible.
    emit(a.flags, {
      dryRun: false,
      error: 'post-merge doctor failed; restored, nothing merged',
      doctorFindings: problems.slice(0, 20).map((p) => ({ file: p.file || null, msg: p.msg })),
      ...plan.report,
      nextId: `F-${pad4(plan.nextF)}`,
    }, printGatedMerge(plan, false));
    die(1, 'post-merge doctor failed; restored, nothing merged');
  }
  emit(a.flags, { dryRun: false, ...plan.report, nextId: `F-${pad4(plan.nextF)}` }, printGatedMerge(plan, false));
}

// =====================================================================
// status
// =====================================================================
function cmdStatus(argv) {
  const a = parseArgs(argv, { bool: ['json', 'help'] });
  const pages = loadPages(); const media = loadMedia();
  const perPage = []; const ids = [];
  const cen = census(ROOT); // knowledge/ pages report the canonical census numbers; legacy legacy-profile dirs keep a local count
  for (const p of pages) {
    const fs = pageFacts(p).filter((f) => !f.error);
    const c = p.rel.startsWith('knowledge/') ? cen.byPage[p.rel.slice('knowledge/'.length)] : null;
    perPage.push(c
      ? { page: p.rel, id: p.fm?.id, active: c.live, dormant: c.dormant, total: c.total }
      : { page: p.rel, id: p.fm?.id, active: fs.filter((f) => f.active).length, dormant: fs.filter((f) => f.status === 'dormant').length, total: fs.length });
    for (const f of fs) ids.push(f.num);
  }
  const pending = pendingInbox();
  let last = null; try { last = JSON.parse(read(P('.brain', 'last-merge.json'))); } catch { /* none */ }
  const indexFile = indexState();
  const fresh = indexFile === 'present' && existsSync(P('scripts', 'build-index.mjs')) ? runBuildIndex(true).ok : null;
  const knowledgePages = mdFiles('knowledge').length;
  const g = isGit();
  const s = {
    pages: perPage,
    factRange: ids.length ? `F-${pad4(Math.min(...ids))}..F-${pad4(Math.max(...ids))}` : null,
    nextId: readCounter('next-id', 'F') !== null ? `F-${pad4(readCounter('next-id', 'F'))}` : null,
    nextMediaId: readCounter('next-media-id', 'M') !== null ? `M-${pad4(readCounter('next-media-id', 'M'))}` : null,
    mediaPages: media.length,
    unprocessedInbox: pending.length,
    rejectedSinceLastMerge: last ? last.rejected : 0,
    lastMerge: last,
    indexFile,
    indexFresh: fresh,
    knowledgePages,
    today: today(),
    head: g ? git(['rev-parse', '--short', 'HEAD']).out : null,
    branch: g ? branch() : null,
    tree: g ? (isClean() ? 'clean' : 'dirty') : 'n/a',
  };
  const L = [`branch ${s.branch} @ ${s.head} (${s.tree})`, `facts ${s.factRange}  next-id ${s.nextId}  next-media-id ${s.nextMediaId}  media pages ${s.mediaPages}`];
  for (const p of perPage) L.push(`  ${String(p.active).padStart(3)} active  ${p.page}`);
  const indexLabel = indexFile === 'present' ? (fresh === null ? 'freshness unknown' : fresh ? 'fresh' : 'STALE') : indexFile === 'stub' ? 'STUB' : 'MISSING';
  L.push(`INDEX.md: ${indexLabel} · knowledge/: ${knowledgePages} pages (today ${s.today})`);
  L.push(`inbox: ${pending.length} unprocessed · REJECTED since last merge: ${s.rejectedSinceLastMerge}`);
  if (pending.length) L.push(`${pending.length} unmerged proposals — index is behind`);
  emit(a.flags, s, L.join('\n'));
}

// =====================================================================
// nodes
// =====================================================================
// LOCAL-ONLY output (never portal-published). IDS AND COUNTS ONLY: nodesStatus reads frontmatter headers and
// jsonl/dump references for counting; no fact text is read into or printed from this command.
function cmdNodes(argv) {
  const a = parseArgs(argv, { val: ['source', 'target', 'token', 'proposal', 'session'], bool: ['json', 'help'] });
  if (a.pos[0] === 'merge') {
    // 4B: ids/counts only, local-only. There is deliberately no flag that injects faults into the executor.
    const sub = a.pos[1];
    if (sub === 'propose' && a.pos.length === 2) {
      const r = proposeMerge({ root: ROOT, sourceId: a.flags.source, targetId: a.flags.target });
      if (!r.ok) die(1, `merge propose refused [${r.code}]: ${r.reason}`);
      return emit(a.flags, { id: r.id, path: r.path, class: r.class }, `proposed ${r.id}\n${r.path}`);
    }
    if (sub === 'execute' && a.pos.length === 2) {
      if (!a.flags.token || !a.flags.proposal || !a.flags.session) die(2, 'usage: brain nodes merge execute --token <T-..> --proposal <file> --session <id>');
      const r = executeMerge({ root: ROOT, token: a.flags.token, proposalFile: a.flags.proposal, sessionId: a.flags.session });
      if (!r.ok) die(1, `merge execute refused [${r.code}]: ${r.reason}`);
      const out = { source: r.source, target: r.target, class: r.class ?? null, factsMoved: r.factsMoved ?? 0, relationsAdded: r.relationsAdded ?? 0, recovered: r.recovered ?? null, indexChanged: r.indexChanged ?? null };
      return emit(a.flags, out, `merged ${r.source} -> ${r.target} (facts moved ${out.factsMoved}, relations added ${out.relationsAdded})`);
    }
    die(2, 'usage: brain nodes merge propose --source <id> --target <id> | brain nodes merge execute --token <T-..> --proposal <file> --session <id>');
  }
  if (a.pos[0] !== 'status' || a.pos.length > 1) die(2, 'usage: brain nodes status [--json] | brain nodes merge propose|execute');
  // status is the read that observes dormancy; it appends observed transitions to the committed staging ledger
  // (core/staging/ledger.jsonl); the watermark is local. Idempotent, local-only. A status run can dirty the git tree.
  const recorded = recordTransitions(ROOT);
  const s = nodesStatus(ROOT);
  const fmt = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(' · ');
  const L = [`nodes: ${s.total} (local-only; ids and counts)`, `by kind: ${fmt(s.byKind)}`, `by state: ${fmt(s.byState)}`,
    `dormant (no refs in ${s.dormantWindowDays}d window, read-time): ${s.dormant.length ? s.dormant.join(', ') : 'none'}`,
    `pending merge proposals: ${s.pendingMerges.length ? s.pendingMerges.join(', ') : 'none'}`,
    `transitions recorded this read: ${recorded} (see node ledger)`];
  emit(a.flags, s, L.join('\n'));
}

// =====================================================================
// demands (phase 5A) — LOCAL-ONLY: statement text is shown here and must never reach portal/ or any model/API sink
// =====================================================================
const DEMAND_USAGE = 'usage: brain demands add --kind <k> --statement <t> --rationale <t> --budget <usd> [--source max|devhouse|core] [--asks-him] [--ev <csv>] | list [--status <s>] [--kind <k>] | show --id <D-NNNN> | approve --id <id> --token <T-..> | reject --id <id> --reason <t> | demote --id <id> --reason <t> | work --id <id> | deliver --id <id>';
async function cmdDemands(argv) {
  const a = parseArgs(argv, { val: ['kind', 'statement', 'rationale', 'budget', 'source', 'status', 'id', 'token', 'reason', 'usd', 'note', 'key', 'text'], multi: ['ev'], bool: ['json', 'help', 'asks-him'] });
  const sub = a.pos[0];
  if (a.pos.length !== 1 && !(sub === 'autogate' && a.pos.length === 2)) die(2, DEMAND_USAGE);
  const need = (...ks) => { for (const k of ks) if (a.flags[k] === undefined) die(2, `${DEMAND_USAGE}\n(missing --${k})`); };
  const ok = (r, what) => { if (!r.ok) die(1, `demands ${what} refused [${r.code}]: ${r.reason}`); return r; };
  const money = (n) => Number(n).toFixed(2);
  const oneLine = (d) => `${d.id} [${d.kind}] ${d.status} $${money(d.spent_usd)}/${money(d.budget_usd)}`;
  if (sub === 'add') {
    need('kind', 'statement', 'rationale', 'budget');
    const budget = /^\d+(\.\d+)?$/.test(a.flags.budget) ? Number(a.flags.budget) : NaN; // NaN fails validation (fail closed)
    // --ev: repeats flattened in order, comma-split, trimmed, empties dropped, deduped (first occurrence). addDemand validates each entry (EV_RE).
    const ev = [...new Set((a.multi.ev || []).flatMap((x) => x.split(',')).map((x) => x.trim()).filter(Boolean))];
    const d = ok(addDemand({ root: ROOT, kind: a.flags.kind, statement: a.flags.statement, rationale: a.flags.rationale, budget, source: a.flags.source ?? 'max', asksHim: !!a.flags['asks-him'], ev }), 'add').demand;
    return emit(a.flags, d, `${oneLine(d)}`);
  }
  if (sub === 'list') {
    const r = ok(listDemands({ root: ROOT, status: a.flags.status, kind: a.flags.kind }), 'list');
    const clip = (t) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > 80 ? `${x.slice(0, 80)}...` : x; };
    return emit(a.flags, r.demands, r.demands.length ? r.demands.map((d) => `${oneLine(d)} — ${clip(d.statement)}`).join('\n') : 'no demands');
  }
  if (sub === 'show') { need('id'); const d = ok(getDemand({ root: ROOT, id: a.flags.id }), 'show').demand; return emit(a.flags, d, JSON.stringify(d, null, 2)); }
  if (sub === 'approve') { need('id', 'token'); const d = ok(approveDemand({ root: ROOT, id: a.flags.id, token: a.flags.token }), 'approve').demand; return emit(a.flags, d, `approved ${oneLine(d)}`); }
  if (sub === 'reject') { need('id', 'reason'); const d = ok(rejectDemand({ root: ROOT, id: a.flags.id, reason: a.flags.reason }), 'reject').demand; return emit(a.flags, d, `rejected ${oneLine(d)}`); }
  if (sub === 'demote') { need('id', 'reason'); const d = ok(demoteDemand({ root: ROOT, id: a.flags.id, reason: a.flags.reason }), 'demote').demand; return emit(a.flags, d, `demoted ${oneLine(d)}`); }
  if (sub === 'work') { need('id'); const d = ok(workDemand({ root: ROOT, id: a.flags.id }), 'work').demand; return emit(a.flags, d, oneLine(d)); }
  if (sub === 'deliver') { need('id'); const d = ok(deliverDemand({ root: ROOT, id: a.flags.id }), 'deliver').demand; return emit(a.flags, d, oneLine(d)); }
  // 5B runaway guard. spend is a PRE-SPEND reservation: record BEFORE spending.
  if (sub === 'spend') {
    need('id', 'usd');
    const usd = /^\d+(\.\d+)?$/.test(a.flags.usd) ? Number(a.flags.usd) : NaN; // NaN is refused BAD_SPEND (fail closed)
    const r = ok(recordSpend({ root: ROOT, id: a.flags.id, usd, note: a.flags.note ?? '', requestId: a.flags.key }), 'spend');
    const d = r.demand;
    const keyLine = r.generated ? `\nkey ${r.key} (pass --key to retry safely)` : '';
    return emit(a.flags, { ...r }, r.already ? `${d.id} already recorded (key ${r.key}); nothing added ($${money(d.spent_usd)}/${money(d.budget_usd)})` : `${d.id} spent $${money(r.usd_cents / 100)} ($${money(d.spent_usd)}/${money(d.budget_usd)})${keyLine}`);
  }
  if (sub === 'estimate') {
    need('id', 'text');
    const r = ok(guardEstimate(), 'estimate');
    const f4 = (n) => Number(n).toFixed(4);
    const over = Math.round(r.est_usd * 1e4) - Math.round(r.remaining_usd * 1e4);
    return emit(a.flags, r, `est $${f4(r.est_usd)}, remaining $${money(r.remaining_usd)} — ${r.fits ? 'fits' : `EXCEEDS by $${f4(over / 1e4)}`}`);
  }
  if (sub === 'budget') {
    const rows = ok(listDemands({ root: ROOT }), 'budget').demands;
    let month;
    try { month = spentThisMonthCents(ROOT, rows, process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()); } catch (e) { die(1, `demands budget refused [${e.code ?? 'ERROR'}]: ${e.message}`); }
    const open = openDemands(rows).length, committed = committedCents(rows);
    const warn = [];
    if (open > MAX_OPEN_DEMANDS) warn.push(`open ${open} over cap ${MAX_OPEN_DEMANDS}`);
    if (committed > Math.round(TOTAL_DEMAND_COMMITTED_USD * 100)) warn.push(`committed $${money(committed / 100)} over cap $${money(TOTAL_DEMAND_COMMITTED_USD)}`);
    if (month > Math.round(MONTHLY_DEMAND_SPEND_USD * 100)) warn.push(`monthly spend $${money(month / 100)} over cap $${money(MONTHLY_DEMAND_SPEND_USD)}`);
    for (const d of openDemands(rows)) if (Math.round(d.budget_usd * 100) > Math.round(PER_DEMAND_BUDGET_USD * 100)) warn.push(`${d.id} budget $${money(d.budget_usd)} over per-demand cap`);
    const data = { open, max_open: MAX_OPEN_DEMANDS, committed_cents: committed, spent_this_month_cents: month, warnings: warn };
    const line = `open ${open}/${MAX_OPEN_DEMANDS}, committed $${money(committed / 100)}/${money(TOTAL_DEMAND_COMMITTED_USD)}, spent this month $${money(month / 100)}/${money(MONTHLY_DEMAND_SPEND_USD)}, per-demand cap $${money(PER_DEMAND_BUDGET_USD)}`;
    return emit(a.flags, data, warn.length ? `${line}\n${warn.map((w) => `WARNING: ${w}`).join('\n')}` : line);
  }
  // 5C auto-gate: governance switch (default OFF) + one-shot auto-approve. Refusals print exactly `refused <CODE>: <reason>`.
  if (sub === 'autogate' || sub === 'auto-approve') {
    const refusedLine = (r) => die(1, `refused ${r.code}: ${r.reason}`);
    if (sub === 'auto-approve') {
      need('id');
      const r = await autoApproveDemand({ root: ROOT, id: a.flags.id });
      if (!r.ok) return refusedLine(r);
      const g = r.gate;
      return emit(a.flags, r, `${r.demand.id} auto-approved (gate: eval ${g.eval.pass}/${g.eval.total} ${g.eval.falseMemories}fm failing=${g.eval.failingIds.join(',')}, cost $${money(g.est_usd)} ≤ $${money(g.ceiling_usd)})`);
    }
    const act = a.pos[1];
    if (act === 'status') {
      const g = readAutogate(ROOT);
      const line = g.enabled ? `auto-gate: ENABLED, ceiling $${money(DEFAULT_AUTOGATE_CEILING_USD)}, set ${g.set_at}` : g.present && !g.valid ? 'auto-gate: DISABLED (lock invalid)' : 'auto-gate: DISABLED (default)';
      return emit(a.flags, g, line);
    }
    if (act === 'enable') {
      need('token');
      const r = setAutogate({ root: ROOT, enabled: true, token: a.flags.token });
      return r.ok ? emit(a.flags, r, 'auto-gate ENABLED') : refusedLine(r);
    }
    if (act === 'disable') {
      const r = setAutogate({ root: ROOT, enabled: false });
      return r.ok ? emit(a.flags, r, r.already ? 'auto-gate already disabled' : 'auto-gate DISABLED') : refusedLine(r);
    }
    die(2, DEMAND_USAGE);
  }
  die(2, DEMAND_USAGE);
  function guardEstimate() { // read-only; a corrupt store becomes a refusal, not a stack trace
    const l = listDemands({ root: ROOT });
    return l.ok ? estimateWork({ rows: l.demands, id: a.flags.id, text: a.flags.text }) : l;
  }
}

// =====================================================================
// questions (phase 5E) — LOCAL-ONLY: question/answer text is shown here and must never reach portal/ or any model/API sink
// =====================================================================
const QUESTION_USAGE = 'usage: brain questions ask --question <t> --asked-to <max|devhouse|self> [--priority <high|normal|low>] [--demand-id <D-NNNN>] [--ttl-days <n>] [--source max|devhouse] | list [--state <s>] [--asked-to <t>] [--priority <p>] | show --id <Q-NNNN> | mark-asked --id <id> | answer --id <id> --text <t> | sweep [--json]';
function cmdQuestions(argv) {
  const a = parseArgs(argv, { val: ['question', 'asked-to', 'priority', 'demand-id', 'ttl-days', 'source', 'state', 'id', 'text'], bool: ['json', 'help'] });
  const sub = a.pos[0];
  if (a.pos.length !== 1) die(2, QUESTION_USAGE);
  const need = (...ks) => { for (const k of ks) if (a.flags[k] === undefined) die(2, `${QUESTION_USAGE}\n(missing --${k})`); };
  const ok = (r, what) => { if (!r.ok) die(1, `questions ${what} refused [${r.code}]: ${r.reason}`); return r; };
  const clip = (t) => { const x = String(t).replace(/\s+/g, ' ').trim(); return x.length > 80 ? `${x.slice(0, 80)}...` : x; };
  const oneLine = (q) => `${q.id} [${q.asked_to}] ${q.state} ${q.priority}`;
  const oneLineText = (q) => `${oneLine(q)} — ${clip(q.question)}`;
  if (sub === 'ask') {
    need('question', 'asked-to');
    // --ttl-days must be a plain integer string; anything else becomes NaN and the store refuses it (fail closed)
    const ttl = a.flags['ttl-days'] === undefined ? undefined : (/^\d+$/.test(a.flags['ttl-days']) ? Number(a.flags['ttl-days']) : NaN);
    const q = ok(askQuestion({ root: ROOT, question: a.flags.question, askedTo: a.flags['asked-to'], priority: a.flags.priority ?? 'normal', ttlDays: ttl, demandId: a.flags['demand-id'] ?? null, source: a.flags.source ?? 'max' }), 'ask').question;
    return emit(a.flags, q, oneLine(q));
  }
  if (sub === 'list') {
    const r = ok(listQuestions({ root: ROOT, state: a.flags.state, askedTo: a.flags['asked-to'], priority: a.flags.priority }), 'list');
    return emit(a.flags, r.questions, r.questions.length ? r.questions.map(oneLineText).join('\n') : 'no questions');
  }
  if (sub === 'show') { need('id'); const q = ok(getQuestion({ root: ROOT, id: a.flags.id }), 'show').question; return emit(a.flags, q, JSON.stringify(q, null, 2)); }
  if (sub === 'mark-asked') { need('id'); const q = ok(markAskedQuestion({ root: ROOT, id: a.flags.id }), 'mark-asked').question; return emit(a.flags, q, `asked ${oneLine(q)}`); }
  if (sub === 'answer') { need('id', 'text'); const q = ok(answerQuestion({ root: ROOT, id: a.flags.id, text: a.flags.text }), 'answer').question; return emit(a.flags, q, `answered ${oneLine(q)}`); }
  if (sub === 'sweep') { // read-only TTL lister, routed through the exported pure function (not a child process)
    const now = (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()).toISOString();
    const items = staleQuestions({ root: ROOT, now });
    const text = items.length ? items.map((i) => `${i.id} [unconfirmed] state=${i.state} age_days=${i.age_days} class=${i.class} asked_to=${i.asked_to} :: ${i.summary}`).join('\n') : 'no stale questions';
    return emit(a.flags, items, text);
  }
  die(2, QUESTION_USAGE);
}

// =====================================================================
// ledger (phase 6A) — LOCAL-ONLY: intake/sync/tick operational data is shown here and must never reach portal/ or any model/API sink
// =====================================================================
const LEDGER_USAGE_STR = LEDGER_USAGE; // 'usage: brain ledger [--json]'
function cmdLedger(argv) { // read-only; corrupt log lines are reported data (exit 0), only an unbuildable ledger exits 1
  const a = parseArgs(argv, { val: [], bool: ['json', 'help'] });
  if (a.pos.length) die(2, LEDGER_USAGE_STR);
  if (!existsSync(P('.brain'))) die(1, 'ledger cannot be built: .brain/ missing');
  let report;
  try { report = buildReport(ROOT, process.env); } catch (e) { die(1, `ledger cannot be built: ${e.message}`); }
  if (report.ledger.schemaMismatches) console.error(`brain ledger: ${report.ledger.schemaMismatches} log row(s) with a newer schema_version (read anyway, not counted corrupt)`);
  return emit(a.flags, reportJson(report), renderReportText(report));
}

// =====================================================================
// shortcomings (phase 6B) — LOCAL-ONLY: capability-gap operational data is shown here and must never reach portal/ or any model/API sink
// =====================================================================
function cmdShortcomings(argv) { // bare = read-only list; scan/verdict/resolve write only core/shortcomings.jsonl (+ its counter/lock + node ledger rows)
  const a = parseArgs(argv, { val: ['id', 'note', 'by'], bool: ['json', 'help', 'accept', 'reject'] });
  if (a.pos.length > 1) die(2, SHORTCOMINGS_USAGE);
  const sub = a.pos[0];
  const bad = (m) => die(2, `${SHORTCOMINGS_USAGE}\n(${m})`);
  const ok = (r, what) => { if (!r.ok) die(r.code === 'SHORTCOMING_LOCK_HELD' ? 3 : 1, `shortcomings ${what} refused [${r.code}]: ${r.reason}`); return r; };
  const noExtra = (...ks) => { for (const k of Object.keys(a.flags)) if (k !== 'json' && !ks.includes(k)) bad(`--${k} not valid here`); };
  const needId = () => { if (!a.flags.id || !/^S-\d{4,}$/.test(a.flags.id)) bad('--id must be S-NNNN'); return a.flags.id; };
  if (sub === undefined) { noExtra();
    const r = ok(listShortcomings(ROOT, process.env), 'list');
    const { ok: _ok, ...rep } = r; // eslint-disable-line no-unused-vars
    return emit(a.flags, rep, renderShortcomingsText(rep));
  }
  if (sub === 'scan') { noExtra();
    const r = ok(scanShortcomings(ROOT, process.env), 'scan');
    const { ok: _ok, ...rep } = r; // eslint-disable-line no-unused-vars
    const text = [`added: ${rep.added.length ? rep.added.join(', ') : 'none'}`, `suppressed rejected: ${rep.suppressedRejected}`,
      `growth since verdict: ${Object.keys(rep.growthSinceVerdict).length ? Object.entries(rep.growthSinceVerdict).map(([k, v]) => `${k}=${v.join(',')}`).join('; ') : 'none'}`,
      `too short: ${rep.tooShort}`, `malformed reflexion lines: ${rep.malformedReflexionLines}`, `capHit: ${rep.capHit}`].join('\n');
    emit(a.flags, rep, text);
    if (rep.capHit) die(1, 'shortcomings scan: ledger full (capHit) — new candidates were NOT recorded; a full ledger is a council decision');
    return;
  }
  if (sub === 'verdict') { noExtra('id', 'note', 'accept', 'reject');
    const id = needId();
    if (!!a.flags.accept === !!a.flags.reject) bad('exactly one of --accept / --reject');
    if (a.flags.accept && !(a.flags.note || '').trim()) bad('--accept requires --note (his transcribed decision)');
    const s = ok(verdictShortcoming({ root: ROOT, id, accept: !!a.flags.accept, note: a.flags.note }), 'verdict').shortcoming;
    return emit(a.flags, s, `${s.id} [${s.status}]`);
  }
  if (sub === 'resolve') { noExtra('id', 'by');
    const id = needId();
    if (!(a.flags.by || '').trim()) bad('--by <D-NNNN|note> required');
    const s = ok(resolveShortcoming({ root: ROOT, id, ref: a.flags.by }), 'resolve').shortcoming;
    return emit(a.flags, s, `${s.id} [${s.status}] ${s.resolved_ref}`);
  }
  die(2, SHORTCOMINGS_USAGE);
}

// =====================================================================
// council-brief (phase 6C) — LOCAL-ONLY: council operational data is shown here and must never reach portal/ or any model/API sink
// =====================================================================
const COUNCIL_BRIEF_USAGE_STR = COUNCIL_BRIEF_USAGE; // 'usage: brain council-brief [--json]'
function cmdCouncilBrief(argv) { // read-only; unbuildable brief exits 1, usage errors exit 2
  const a = parseArgs(argv, { val: [], bool: ['json', 'help'] });
  if (a.pos.length) die(2, COUNCIL_BRIEF_USAGE_STR);
  let brief;
  try { brief = buildCouncilBrief(ROOT, process.env); } catch (e) { die(1, `council-brief cannot be built: ${e.message}`); }
  return emit(a.flags, brief, renderBriefText(brief));
}

// =====================================================================
// checkpoints (phase 6D) — LOCAL-ONLY: read-only pipeline health report; never writes, no network
// =====================================================================
const CHECKPOINTS_USAGE_STR = 'usage: brain checkpoints [--json] [--cp CPn]';
function cmdCheckpoints(argv) { // read-only; unbuildable report exits 1, usage errors exit 2
  const a = parseCheckpointsArgs(argv);
  if (a.error) die(2, `${a.error}\n${CHECKPOINTS_USAGE_STR}`);
  let report;
  try { report = buildCheckpointReport(ROOT, { ...process.env, NOW: process.env.NOW || process.env.BRAIN_NOW }); } catch (e) { die(1, `checkpoints cannot be built: ${e.message}`); }
  console.log(a.json ? renderCheckpointsJson(report) : renderCheckpointsText(report, a.filter));
  const scoped = a.filter ? [report.checkpoints[a.filter]] : Object.values(report.checkpoints);
  process.exitCode = scoped.some((c) => c.status === 'FAIL') ? 1 : 0;
}

// =====================================================================
// cross-verify (phase 6E AUTOX) — auto cross-verification, "google it" style.
// Classifier-gated outbound: only publicly-known proposals are checked, against
// the pinned host allowlist, via fetchAllowed. E2 holds: verification is
// evidence, never entry permission — never writes core/, never validates.
// =====================================================================
const CROSS_VERIFY_USAGE_STR = 'usage: brain cross-verify [--json] [--limit N] [--force-refresh <claim-hash>] [--prune]';
async function cmdCrossVerify(argv) {
  const a = parseCrossVerifyArgs(argv);
  if (a.error) die(2, `${a.error}\n${CROSS_VERIFY_USAGE_STR}`);
  const env = { ...process.env, NOW: process.env.NOW || process.env.BRAIN_NOW };
  if (a.prune) {
    const r = crossVerifyPrune(ROOT, env);
    console.log(a.json ? JSON.stringify({ pruned: r.removed }) : `cross-verify cache pruned: ${r.removed} stale entr${r.removed === 1 ? 'y' : 'ies'} removed`);
    process.exitCode = 0;
    return;
  }
  let report;
  try {
    report = await crossVerifyProposals(ROOT, { ...env, limit: a.limit, forceRefresh: a.forceRefresh });
  } catch (e) { die(1, `cross-verify failed: ${e.message}`); }
  report.stale = crossVerifyStale(ROOT, env);
  console.log(a.json ? renderCrossVerifyJson(report) : renderCrossVerifyText(report));
  process.exitCode = 0;
}

// =====================================================================
// window-pull / window-activity — outward window backend (data-in only).
// The ONLY outbound path is window-pull.mjs (public-web sink gate + pinned allowlist).
// =====================================================================
const WINDOW_PULL_USAGE_STR = 'usage: brain window-pull [--json] [--dry-run] [--limit N] [--force]';
async function cmdWindowPull(argv) {
  const o = { json: false, dryRun: false, force: false, limit: 5 };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') o.json = true;
    else if (t === '--dry-run') o.dryRun = true;
    else if (t === '--force') o.force = true;
    else if (t === '--limit') { o.limit = Number(argv[++i]); if (!Number.isInteger(o.limit) || o.limit < 0) die(2, `--limit needs a non-negative integer\n${WINDOW_PULL_USAGE_STR}`); }
    else die(2, `unknown argument: ${t}\n${WINDOW_PULL_USAGE_STR}`);
  }
  let r;
  try { r = await runWindowPull({ root: ROOT, limit: o.limit, dryRun: o.dryRun, force: o.force }); } catch (e) { die(1, `window-pull failed: ${e.message}`); }
  const c = r.counts;
  emit(o, r, `window-pull ${r.outcome}${o.dryRun ? ' (dry-run)' : ''}: queued=${c.queued} pulled=${c.pulled} refused=${c.refused} skipped=${c.skipped} deduped=${c.deduped} fetches=${c.fetches}`);
  process.exitCode = 0;
}

// graph-history — growth-data backend (local-only birth log of portal/graph.json at sync beats).
const GRAPH_HISTORY_USAGE_STR = 'usage: brain graph-history [--json] [--rows] [--at-beat N] [--from-beat N] [--to-beat N] [--capture] [--backfill] [--replay-verified]';
function cmdGraphHistory(argv) {
  const o = { json: false, rows: false, capture: false, backfill: false, replayVerified: false, atBeat: null, from: null, to: null };
  const intArg = (flag, v) => { const n = Number(v); if (v === undefined || v === '' || !Number.isInteger(n)) die(2, `${flag} needs an integer\n${GRAPH_HISTORY_USAGE_STR}`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') o.json = true;
    else if (t === '--rows') o.rows = true;
    else if (t === '--capture') o.capture = true;
    else if (t === '--backfill') o.backfill = true;
    else if (t === '--replay-verified') o.replayVerified = true;
    else if (t === '--at-beat') o.atBeat = intArg(t, argv[++i]);
    else if (t === '--from-beat') o.from = intArg(t, argv[++i]);
    else if (t === '--to-beat') o.to = intArg(t, argv[++i]);
    else die(2, `unknown argument: ${t}\n${GRAPH_HISTORY_USAGE_STR}`);
  }
  if (o.capture) { // never fails the sync
    const r = runGraphCapture({ root: ROOT });
    emit(o, r.row ? { outcome: r.outcome, row: r.row } : { outcome: r.outcome }, `graph-history capture ${r.outcome}${r.row ? ` (beat ${r.row.beat}, +${r.row.born_nodes.length} nodes, +${r.row.born_edges.length} edges)` : ''}`);
    process.exitCode = 0;
    return;
  }
  if (o.backfill) {
    let r;
    try { r = runGraphBackfill({ root: ROOT }); } catch (e) { die(1, `graph-history backfill failed: ${e.message}`); }
    emit(o, r, `graph-history backfill: rows=${r.rowsWritten} commits-skipped=${r.commitsSkipped} rollover-births=${r.rolloverBirths} beats=${r.beatsCovered.length}${r.beatsCovered.length ? ` (${r.beatsCovered[0]}..${r.beatsCovered[r.beatsCovered.length - 1]})` : ''}`);
    return;
  }
  const hp = join(ROOT, GRAPH_HISTORY_REL);
  try { assertHistoryOk(hp); } catch (e) { die(2, e.message); }
  const { rows } = readGraphHistory(hp);
  if (o.replayVerified) {
    const beats = replayVerifiedBeats(rows, readGraphReports(ROOT));
    emit(o, { beats }, `graph-history replay-verified (${beats.length}): [${beats.join(', ')}]`);
    return;
  }
  if (o.atBeat !== null) {
    let currentIds;
    try { currentIds = JSON.parse(readFileSync(join(ROOT, 'portal', 'graph.json'), 'utf8')).nodes.map((n) => n.id); } catch { currentIds = undefined; }
    const r = graphAtBeat(rows, o.atBeat, { currentIds });
    emit(o, r, `graph-history at beat ${o.atBeat}: snapshot_beat=${r.snapshot_beat} born=${Object.keys(r.birth_beat).length} counts=${r.counts ? `${r.counts.nodes} nodes / ${r.counts.edges} edges` : 'none'} absent=${r.absent_ids.length}`);
    return;
  }
  if (o.rows) {
    const out = rows.filter((r) => (o.from === null || r.beat >= o.from) && (o.to === null || r.beat <= o.to));
    if (o.json) console.log(JSON.stringify(out, null, 2));
    else for (const r of out) console.log(JSON.stringify(r));
    return;
  }
  const s = summarizeGraphHistory(rows);
  emit(o, s, [`graph-history: ${s.row_count} row(s), beats ${s.first_beat ?? '-'}..${s.last_beat ?? '-'}, ${s.total_births} birth(s)`, ...Object.entries(s.births_per_10_beats).map(([b, n]) => `  ${b}: ${n}`)].join('\n'));
}

const WINDOW_ACTIVITY_USAGE_STR ='usage: brain window-activity [--json]';
function cmdWindowActivity(argv) {
  const bad = argv.find((t) => t !== '--json');
  if (bad) die(2, `unknown argument: ${bad}\n${WINDOW_ACTIVITY_USAGE_STR}`);
  const events = windowActivity({ root: ROOT });
  emit({ json: argv.includes('--json') }, events, events.length ? events.map((e) => `${e.ts} ${e.itemRef} tier=${e.tier ?? '-'} ${e.domain ?? '-'} ${e.outcome}${e.reason ? ` (${e.reason})` : ''}`).join('\n') : 'no window activity');
  process.exitCode = 0;
}

// =====================================================================
// screen-ocr — OCR of screenshots/images to text (LOCAL-ONLY, zero-dep).
// Intake uses ocrFile() only; --from-shot-server senses his live screen and is
// a CLI-only path, never reachable from intake.
// =====================================================================
const SCREEN_OCR_USAGE_STR = 'usage: brain screen-ocr <image.png|jpg|jpeg|webp> [--json] [--from-shot-server]';
async function cmdScreenOcr(argv) {
  const o = { json: false, fromShotServer: false };
  const pos = [];
  for (const t of argv) {
    if (t === '--json') o.json = true;
    else if (t === '--from-shot-server') o.fromShotServer = true;
    else if (t.startsWith('--')) die(2, `unknown argument: ${t}\n${SCREEN_OCR_USAGE_STR}`);
    else pos.push(t);
  }
  if (o.fromShotServer && pos.length) die(2, `--from-shot-server takes no image argument\n${SCREEN_OCR_USAGE_STR}`);
  if (!o.fromShotServer && pos.length !== 1) die(2, `needs exactly one image\n${SCREEN_OCR_USAGE_STR}`);
  let r;
  try {
    r = o.fromShotServer ? await ocrShotServer({ env: process.env }) : await ocrFile(pos[0], { env: process.env });
  } catch (e) { die(2, `screen-ocr: ${e.code || 'OCR_FAILED'}${e.message ? `: ${String(e.message).split('\n')[0]}` : ''}`); }
  const source = o.fromShotServer ? 'shot-server' : 'file';
  emit(o, { ok: true, text: r.text, engine: r.engine, engine_version: r.engine_version, chars: r.chars, ms: r.ms, source }, r.text);
  process.exitCode = 0;
}

// skill-admission — skills admission pipeline backend (LOCAL-ONLY).
// verify -> sandbox first run -> admit/retire -> votes/retest/report.
// Exit 0 on clean reports/admits; exit 2 on fail-closed refusals.
// =====================================================================
const SKILL_ADMISSION_USAGE_STR = 'usage: brain skill-admission [--json] (--verify <dir> | --sandbox-run <dir> | --admit <dir> [--token T-..] [--force] | --retire <slug> [--force] | --vote <slug> (--up|--down) --source <src> --ref <ref> | --retest-due | --report)';
async function cmdSkillAdmission(argv) {
  // Lazy import: brain.mjs must stay loadable without skill-registry.mjs
  // (pre-5D fixture brains delete it).
  const { verifyCandidate: saVerify, sandboxRun: saSandbox, admitCandidate: saAdmit, retireSkill: saRetire, voteSkill: saVote, retestDue: saRetestDue, admissionReport: saReport } = await import('./skill-admission.mjs');
  const o = { json: false };
  let cmd = null, arg = null, token = null, force = false, up = null, source = null, ref = null;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') o.json = true;
    else if (['--verify', '--sandbox-run', '--admit', '--retire', '--vote'].includes(t)) {
      if (cmd) die(2, `one command at a time\n${SKILL_ADMISSION_USAGE_STR}`);
      cmd = t.slice(2); arg = argv[++i];
      if (!arg) die(2, `${t} needs an argument\n${SKILL_ADMISSION_USAGE_STR}`);
    }
    else if (t === '--retest-due' || t === '--report') {
      if (cmd) die(2, `one command at a time\n${SKILL_ADMISSION_USAGE_STR}`);
      cmd = t.slice(2);
    }
    else if (t === '--token') { token = argv[++i]; if (!token) die(2, `--token needs T-..\n${SKILL_ADMISSION_USAGE_STR}`); }
    else if (t === '--force') force = true;
    else if (t === '--up') up = true;
    else if (t === '--down') up = false;
    else if (t === '--source') { source = argv[++i]; if (!source) die(2, `--source needs a value\n${SKILL_ADMISSION_USAGE_STR}`); }
    else if (t === '--ref') { ref = argv[++i]; if (!ref) die(2, `--ref needs a value\n${SKILL_ADMISSION_USAGE_STR}`); }
    else die(2, `unknown argument: ${t}\n${SKILL_ADMISSION_USAGE_STR}`);
  }
  if (!cmd) die(2, SKILL_ADMISSION_USAGE_STR);
  const refused = (r, label) => {
    emit(o, r, `${label} refused [${r.refusal}]${r.reason ? `: ${r.reason}` : ''}`);
    die(2, `${label} refused: ${r.refusal}`);
  };
  if (cmd === 'verify') {
    const r = saVerify(arg, { root: ROOT });
    emit(o, r, r.gates_passed ? `verify PASS ${r.slug} (${r.classification})` : `verify FAIL ${r.slug}: ${r.refusals.join(', ')}`);
    if (!r.gates_passed) die(2, `verify refused: ${r.refusals.join(', ')}`);
    process.exitCode = 0;
  } else if (cmd === 'sandbox-run') {
    const r = saSandbox(arg, { root: ROOT });
    if (r.decision !== 'pass') refused(r, 'sandbox-run');
    emit(o, r, `sandbox-run PASS ${r.candidate_sha.slice(0, 12)} tests=${r.tests_passed}/${r.tests_passed + r.tests_failed} usefulness=${r.usefulness.score}`);
    process.exitCode = 0;
  } else if (cmd === 'admit') {
    const r = saAdmit(arg, { root: ROOT, token, force });
    if (!r.admitted) refused(r, 'admit');
    emit(o, r, `admitted ${r.slug} (${r.classification}) -> ${r.path}`);
    process.exitCode = 0;
  } else if (cmd === 'retire') {
    const r = saRetire(arg, { root: ROOT, force });
    if (!r.retired) refused(r, 'retire');
    emit(o, r, `retired ${r.slug}${r.forced ? ' (forced)' : ''}`);
    process.exitCode = 0;
  } else if (cmd === 'vote') {
    if (up === null) die(2, `--vote needs --up or --down\n${SKILL_ADMISSION_USAGE_STR}`);
    if (!source || !ref) die(2, `--vote needs --source and --ref\n${SKILL_ADMISSION_USAGE_STR}`);
    if (source === 'owner') die(2, `owner votes arrive only via the heartbeat path or his recorded session, never the generic flag`);
    const r = saVote(arg, { root: ROOT, up, source, ref });
    if (r.refusal) refused(r, 'vote');
    emit(o, r, r.recorded ? `vote recorded for ${r.slug}` : `vote duplicate (source, ref) — recorded once for ${r.slug}`);
    process.exitCode = 0;
  } else if (cmd === 'retest-due') {
    const r = saRetestDue({ root: ROOT });
    emit(o, r, r.length ? r.join('\n') : 'no re-tests due');
    process.exitCode = 0;
  } else if (cmd === 'report') {
    const r = saReport({ root: ROOT });
    emit(o, r, r.length ? r.map((x) => `${x.slug} [${x.kind}] status=${x.status} votes=${x.votes.net} (n=${x.votes.up + x.votes.down}) retests=${x.retests.length}`).join('\n') : 'no admitted skills');
    process.exitCode = 0;
  } else die(2, SKILL_ADMISSION_USAGE_STR);
}

// =====================================================================
// doorbell (phase 7A) — JIT doorbell path: notice-only event reads.
// Read-only: prints recent doorbell events from the VM-local event log.
// The sweep itself runs via scripts/doorbell-watch.sh; this CLI never emits.
// =====================================================================
const DOORBELL_USAGE_STR = 'usage: brain doorbell [--json] [--limit N]';
function cmdDoorbell(argv) {
  const a = parseDoorbellArgs(argv);
  if (a.error) die(2, `${a.error}\n${DOORBELL_USAGE_STR}`);
  const stateDir = process.env.DOORBELL_STATE_DIR || undefined;
  const events = readRecentEvents(stateDir, a.limit);
  console.log(a.json ? renderDoorbellJson(events) : renderDoorbellText(events));
  process.exitCode = 0;
}

// =====================================================================
// sync-dial (sync dial v2, spec rev.2.1 §4e) — LOCAL-ONLY, read-only mirror of the portal sync dial + history summary.
// Live ~/workspace/brain-bridge/sync-status.json first, repo portal/sync-status.json fallback. Zero writes.
// =====================================================================
function cmdSyncDial(argv) {
  const r = runSyncDial(argv, { root: ROOT, liveOverride: process.env.BRAIN_SYNC_DIAL_LIVE || undefined });
  if (r.err) console.error(r.err);
  if (r.out) console.log(r.out);
  process.exitCode = r.code;
}

// super-sync / super-merge (R5): the whole force-sync / merge half as ONE deterministic 12-step machine. LOCAL-ONLY, no model calls.
// The orchestrator writes only .brain/super-sync-* + the super-sync-<runid> git tag; every gate and merge decision stays with the pieces.
async function cmdSuperSync(argv) {
  const r = await runSuperSyncCli('sync', argv, { root: ROOT });
  if (r.err) console.error(r.err);
  if (r.out) console.log(r.out);
  process.exitCode = r.code;
}
async function cmdSuperMerge(argv) {
  const r = await runSuperSyncCli('merge', argv, { root: ROOT });
  if (r.err) console.error(r.err);
  if (r.out) console.log(r.out);
  process.exitCode = r.code;
}

// =====================================================================
// awake-status (phase 7C) — warm-state surface: "is the brain awake?"
// Read-only aggregator over the seven warm-state signals + daemon liveness.
// Never writes. The box probe is one SSH connection (25s hard timeout); on
// failure the status degrades with the last-known watermark. Exit always 0.
// =====================================================================
const AWAKE_STATUS_USAGE_STR = 'usage: brain awake-status [--json]';
async function cmdAwakeStatus(argv) {
  const a = parseAwakeArgs(argv);
  if (a.error) die(2, `${a.error}\n${AWAKE_STATUS_USAGE_STR}`);
  const status = await gatherAwakeStatus({});
  console.log(a.json ? renderAwakeJson(status) : renderAwakeText(status));
  process.exitCode = 0;
}

// =====================================================================
// selfmod-check (phase 7D) — council-gated self-modification governance.
// The coordinator runs this before ANY merge of a self-mod branch.
// --branch B: merge gate for branch B (refuses without a valid
//   scope:selfmod-merge approval token bound to B's tree).
// --check-install <spec>: package gate against config/pinned-packages.json.
// Exit 0 = gate passes, 1 = gate refuses (refusal also escalates to council:
// one stderr line + one JSONL row in the VM-local selfmod-guard.log), 2 usage.
// =====================================================================
const SELFMOD_CHECK_USAGE_STR = 'usage: brain selfmod-check [--json] [--branch B] [--base BASE] [--token T-...] [--check-install <spec>]';
async function cmdSelfmodCheck(argv) {
  const a = parseSelfmodArgs(argv);
  if (a.error) die(2, `${a.error}\n${SELFMOD_CHECK_USAGE_STR}`);
  let verdict;
  if (a.checkInstall) verdict = await selfmodCheckInstall(a.checkInstall, { root: ROOT });
  else if (a.branch) verdict = await selfmodCheckMergeGate({ repo: ROOT, branch: a.branch, base: a.base, token: a.token, root: ROOT });
  else die(2, `no mode: pass --branch or --check-install\n${SELFMOD_CHECK_USAGE_STR}`);
  console.log(a.json ? JSON.stringify(verdict, null, 2) : renderSelfmodText(verdict));
  process.exitCode = verdict.ok ? 0 : 1;
}
function renderSelfmodText(v) {
  if (v.ok && v.selfmod === false) return 'selfmod-check: ok — not self-mod work, gate trivially satisfied';
  if (v.ok && v.kind) return `selfmod-check: ok — package ${v.kind}${v.name ? ` (${v.name}@${v.version})` : ''}`;
  if (v.ok) return `selfmod-check: ok — self-mod merge approved${v.approval ? ` (session ${v.approval.session})` : ''}`;
  return `selfmod-check: REFUSE ${v.why}`;
}

// =====================================================================
// local-max-identity (LM-1) — identity transplant for Local Max.
// Builds + verifies the versioned, checksummed, secret-free identity bundle
// (SELF.md, SOUL.md, RULEBOOK.md, LESSONS.md, PROMISES.md + manifest) under
// local-max/identity/v1/, which the box-side Local Max (LM-3 runtime) boots
// from. LOCAL-ONLY. The build is fail-closed: any secret-scan hit aborts
// before ANY write. Never touches knowledge/, inbox/, or portal/.
// Exit 0 = built + verified, 1 = verify failed / scan hit, 2 usage.
// =====================================================================
const LM_IDENTITY_USAGE_STR = 'usage: brain local-max-identity [--json] [--build] [--verify]';
function cmdLocalMaxIdentity(argv) {
  let a;
  try {
    a = parseLmIdentityArgs(argv);
  } catch (e) {
    die(2, `${e.message}\n${LM_IDENTITY_USAGE_STR}`);
  }
  let result;
  try {
    result = runIdentity(a);
  } catch (e) {
    die(1, `local-max-identity: ${e.message}`);
  }
  console.log(a.json ? renderLmIdentityJson(result) : renderLmIdentityText(result));
  process.exitCode = result.verify.ok ? 0 : 1;
}

// =====================================================================
// local-max-memory (LM-2) — memory graft for Local Max.
// Builds + verifies the versioned, checksummed, freshness-enforced read
// mirror of the canonical brain memory under local-max/memory/v1/, with
// single-writer discipline: datacenter-Max owns canonical memory, local Max
// is proposal-writer only (inbox/proposals/ -> E2 validation gate). Stale
// mirrors refuse reads (24h fresh, 24-72h degraded, >72h refuse). LOCAL-ONLY.
// The secret scan (calibrated on the real corpus, review #4) gates ALL writes.
// Exit 0 = built + verified, 1 = verify failed / scan hit, 2 usage.
// =====================================================================
const LM_MEMORY_USAGE_STR = 'usage: brain local-max-memory [--json] [--build] [--verify]';
function cmdLocalMaxMemory(argv) {
  let a;
  try {
    a = parseLmMemoryArgs(argv);
  } catch (e) {
    die(2, `${e.message}\n${LM_MEMORY_USAGE_STR}`);
  }
  let result;
  try {
    result = runMemory(a);
  } catch (e) {
    die(1, `local-max-memory: ${e.message}`);
  }
  console.log(a.json ? renderLmMemoryJson(result) : renderLmMemoryText(result));
  process.exitCode = result.verify.ok ? 0 : 1;
}

// =====================================================================
// local-max-runtime (LM-3) — runtime loop for Local Max.
// Builds + verifies the box-side wake-loop bundle under local-max/runtime/v1/
// (wake.mjs + lib + runtime-manifest.json + WAKE-PROTOCOL.md). --wake runs one
// wake locally (box base or fixture). LOCAL-ONLY.
// Exit 0 = built + verified (or wake clean), 1 = verify/wake error,
// 2 usage, 3 = wake refused by fail-closed gate (identity/freshness).
// =====================================================================
const LM_RUNTIME_USAGE_STR = 'usage: brain local-max-runtime [--json] [--build] [--verify] [--wake] [--dry-run]';
async function cmdLocalMaxRuntime(argv) {
  let a;
  try {
    a = parseLmRuntimeArgs(argv);
  } catch (e) {
    die(2, `${e.message}\n${LM_RUNTIME_USAGE_STR}`);
  }
  let result;
  try {
    result = await runRuntime(a);
  } catch (e) {
    die(1, `local-max-runtime: ${e.message}`);
  }
  console.log(a.json ? renderLmRuntimeJson(result) : renderLmRuntimeText(result));
  if (result.wake_code !== undefined) process.exitCode = result.wake_code;
  else process.exitCode = result.ok ? 0 : 1;
}

// =====================================================================
// local-max-handoff (LM-5a) — handoff protocol for Local Max independence.
// Builds + verifies the versioned governance bundle under
// local-max/handoff/v1/ (handoff.json + HANDOFF-PROTOCOL.md): front/back-office
// routing, honesty rule, escalation SLAs, mentor duties, independence
// milestones. LOCAL-ONLY. Exit 0 = built + verified, 1 = verify error, 2 usage.
// =====================================================================
const LM_HANDOFF_USAGE_STR = 'usage: brain local-max-handoff [--json] [--build] [--verify]';
async function cmdLocalMaxHandoff(argv) {
  let a;
  try {
    a = parseLmHandoffArgs(argv);
  } catch (e) {
    die(2, `${e.message}\n${LM_HANDOFF_USAGE_STR}`);
  }
  let result;
  try {
    result = await runHandoff(a);
  } catch (e) {
    die(1, `local-max-handoff: ${e.message}`);
  }
  console.log(a.json ? renderLmHandoffJson(result) : renderLmHandoffText(result));
  process.exitCode = result.ok ? 0 : 1;
}

// =====================================================================
// local-max-chat (LM-5b) — textual chat shim for Local Max independence.
// Builds + verifies the box-side chat bundle under local-max/chat/v1/
// (chat.mjs + lib + chat-manifest.json + CHAT-GUIDE.md + local-max-chat.cmd):
// he types, Local Max answers via his own attended Windows Claude seat,
// multi-turn via a capped chat-log (40 turns, FIFO, last 10 never evicted).
// LOCAL-ONLY. Exit 0 = built + verified, 1 = verify error, 2 usage.
// =====================================================================
const LM_CHAT_USAGE_STR = 'usage: brain local-max-chat [--json] [--build] [--verify]';
async function cmdLocalMaxChat(argv) {
  let a;
  try {
    a = parseLmChatArgs(argv);
  } catch (e) {
    die(2, `${e.message}\n${LM_CHAT_USAGE_STR}`);
  }
  let result;
  try {
    result = await runLmChat(a);
  } catch (e) {
    die(1, `local-max-chat: ${e.message}`);
  }
  console.log(a.json ? renderLmChatJson(result) : renderLmChatText(result));
  process.exitCode = result.ok ? 0 : 1;
}

// =====================================================================
// boundary-probe (KP1) — MASTER-PLAN Phase 1 "Know Thyself" system 1 of 5.
// Knowledge-boundary tags via discrete semantic entropy: asks the box-local
// qwen2.5:1.5b (Ollama 127.0.0.1) each open question 5x, clusters answers by
// meaning deterministically, tags known|shaky|unknown-zone. unknown-zone stages
// E2 demand proposals (the autogate decides; never direct demand writes).
// LOCAL-ONLY. Exit 0 ok/skipped, 1 usage, 2 refused/corrupt.
// =====================================================================
const BOUNDARY_PROBE_USAGE_STR = BOUNDARY_PROBE_USAGE;
async function cmdBoundaryProbe(argv) {
  const a = parseBoundaryProbeArgs(argv);
  if (a.error) die(1, `${a.error}\n${BOUNDARY_PROBE_USAGE_STR}`);
  const result = await runBoundaryProbe(a);
  console.log(a.json ? renderBoundaryProbeJson(result.output) : result.text);
  process.exitCode = result.exitCode;
}

// =====================================================================
// calibration (KP2) — MASTER-PLAN Phase 1 "Know Thyself" system 2 of 5.
// Confidence calibration: bins confidence scores, tracks hit-rate per bin,
// outputs corrected confidence alongside raw. Pure arithmetic, LOCAL-ONLY.
// Predictions -> .brain/calibration-predictions.jsonl, outcomes ->
// .brain/calibration-outcomes.jsonl, curve -> .brain/calibration.json.
// Raw confidence stores are never touched. Exit 0 ok, 1 usage, 2 refused.
// =====================================================================
const CALIBRATION_USAGE_STR = CALIBRATION_USAGE;
function cmdCalibration(argv) {
  const a = parseCalibrationArgs(argv);
  if (a.error) die(1, `${a.error}\n${CALIBRATION_USAGE_STR}`);
  const result = runCalibration(a);
  console.log(a.json ? renderCalibrationJson(result.steps || result) : result.text);
  process.exitCode = result.exitCode;
}

// =====================================================================
// verdict-ledger (KP3) — MASTER-PLAN Phase 1 "Know Thyself" system 3 of 5.
// Deterministic external evaluator for inbox/proposals/*.md: R-1..R-5 rules
// (duplicate/staleness/contradiction/corroboration/insufficient-evidence) +
// 1-2 sentence reflection per proposal -> .brain/verdict-ledger.jsonl.
// Reflexion pattern: evaluator never reads reflection narrative (M1 boundary).
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 refused/corrupt.
// =====================================================================
const VERDICT_USAGE_STR = VERDICT_USAGE;
function cmdVerdict(argv) {
  const a = parseVerdictArgs(argv);
  if (!a.ok) die(1, `${a.reason}`);
  const result = runVerdict({ root: process.env.BRAIN_ROOT || process.cwd(), args: a.args });
  console.log(a.args.json ? renderVerdictJson(result) : JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 2;
}

// =====================================================================
// self-refine (Phase 3) — MASTER-PLAN Phase 3 "Judge Thyself" system 1 of 3.
// Fresh-context self-refinement for inbox proposals: the box-local model
// critiques a proposal (fresh context — proposal + constitution + subgraph,
// never the reasoning that made it), revises once, and a deterministic
// winner pick (verdict-ledger's evaluateOne on both texts under one evidence
// snapshot) chooses original or refined. Originals are never modified;
// bundles land under .brain/self-refine/. LOCAL-ONLY.
// Exit 0 ok/skipped, 1 usage, 2 refused/failed.
// =====================================================================
async function cmdSelfRefine(argv) {
  await runSelfRefineCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv });
}

// =====================================================================
// rationale-bank (Phase 3) — MASTER-PLAN Phase 3 "Judge Thyself" system 2 of 3.
// STaR-lite gold-rationale loop: capture raise-time rationales, bank them as
// gold when questions are answered / demands acquired (external signal),
// mine open items with the box-local thinker (advisory pattern-fit only),
// version the rationale-generation prompt (prompts/rationale.vN.md).
// LOCAL-ONLY. Exit 0 ok/skipped, 1 usage, 2 refused/failed.
// =====================================================================
async function cmdRationaleBank(argv) {
  await runRationaleBankCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv });
}

// =====================================================================
// awareness-benchmark (Phase-3 system 3 of 3) — the Awareness Benchmark
// extension: 5 metacognition metrics (eval_recall, calibration_ece,
// seeded_contradiction_find_rate, self_critique_precision, prediction_accuracy)
// with a direction-aware composite verdict enforcing the plan's measurement
// rule (strictly-better-or-equal on every metric). Read-only by default;
// --record appends an append-only snapshot row to .brain/awareness-benchmark.jsonl.
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 composite WORSE (measurement-rule trigger).
// =====================================================================
async function cmdAwarenessBenchmark(argv) {
  let res;
  try { res = await runAwarenessBenchmark({ root: process.env.BRAIN_ROOT || process.cwd(), argv }); }
  catch (e) { console.error(`awareness-benchmark: ${e.message}`); process.exitCode = 1; return; }
  (res.code ? console.error : console.log)(res.output);
  process.exitCode = res.exitCode;
}

// =====================================================================
// language-gym (scene 1) — deterministic, box-local language training harness:
// D1 parse, D2 speak, D3 listen, D4 write, D5 advisory judge. --score feeds
// awareness-benchmark metric 6. gold-promote is the only door into the gold bank.
// LOCAL-ONLY. Exit 0 ok | GRADER_UNAVAILABLE, 1 usage | SAMPLE_TOO_SMALL, 2 GOLD_CORRUPT.
// =====================================================================
async function cmdLanguageGym(argv) {
  const res = await runLanguageGym({ root: process.env.BRAIN_ROOT || process.cwd(), argv });
  (res.exitCode === 0 ? console.log : console.error)(res.output);
  process.exitCode = res.exitCode;
}
async function cmdGoldPromote(argv) {
  const res = await runGoldPromote({ root: process.env.BRAIN_ROOT || process.cwd(), argv });
  (res.exitCode === 0 ? console.log : console.error)(res.output);
  process.exitCode = res.exitCode;
}

// =====================================================================
// semantic (Part 3 item 1 of 6) — Local Semantic Retrieval, scene 1.
// Embedding index + cosine top-k over the fact corpus, powered by the
// box-local all-MiniLM-L6-v2 via Ollama (loopback-only: his fact texts never
// leave the box). Keyword search (ppr-retrieval/search.mjs) untouched.
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 fail-closed named code (zero writes).
// =====================================================================
async function cmdSemantic(argv) {
  let res;
  try { res = await runSemanticCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv }); }
  catch (e) { console.error(`semantic-retrieval: UNEXPECTED ${e.message}`); process.exitCode = 2; return; }
  if (res.output) console.log(res.output);
  if (res.error) console.error(`semantic-retrieval: ${res.error}`);
  process.exitCode = res.exitCode;
}

// =====================================================================
// lookup (Part 3 item 1 of 6) — fused retrieval, scene 2.
// Keyword (fts) + semantic (cosine) -> RRF fusion -> LLM pointwise reranker
// (cross-encoder substitute, box-local qwen2.5:1.5b). Writes nothing.
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 fail-closed named code.
// =====================================================================
async function cmdLookup(argv) {
  let res;
  try { res = await runLookupCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv }); }
  catch (e) { console.error(`lookup: UNEXPECTED ${e.message}`); process.exitCode = 2; return; }
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.code;
}

// =====================================================================
// write-gate (Part 3 item 2 of 6) — admission gate for fact candidates. LOCAL-ONLY, zero-dep.
// Exit 0 ok, 1 candidate failed the gate, 2 usage / refused / unreadable input.
// =====================================================================
async function cmdWriteGate(argv) {
  const res = await runWriteGateCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv, env: process.env });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.code;
}

// =====================================================================
// atomic-split (Part 3 item 3 of 6) — one-assertion-per-claim splitter + bidirectional clash check. LOCAL-ONLY, zero-dep, read-only.
// --split FILE...: claim list per file (dry-run). --check FILE...: clash pairs per file vs the active graph (the corpus process-intake
// uses). No flags: usage, exit 0. Exit 0 ok, 1 a file had no parseable claims (SPLIT_EMPTY), 2 usage / unreadable file.
// =====================================================================
const ATOMIC_SPLIT_USAGE = 'usage: brain atomic-split [--json] [--split FILE...] [--check FILE...]';
function cmdAtomicSplit(argv) {
  const modes = { split: [], check: [] }; let json = false; let mode = null;
  for (const a of argv) {
    if (a === '--json') json = true;
    else if (a === '--split' || a === '--check') mode = a.slice(2);
    else if (a.startsWith('--')) die(2, `unknown option ${a}`);
    else if (!mode) die(2, `file "${a}" needs --split or --check before it`);
    else modes[mode].push(a);
  }
  if (!argv.some((a) => a === '--split' || a === '--check')) { console.log(`${ATOMIC_SPLIT_USAGE}\nENV ATOMIC_SPLIT=0 disables the intake hook only; this command always works.`); return; }
  if (argv.includes('--split') && !modes.split.length || argv.includes('--check') && !modes.check.length) die(2, 'no input FILE given');
  const read = (f) => { try { return readFileSync(resolve(f), 'utf8'); } catch (e) { return die(2, `cannot read ${f}: ${e.code || e.message}`); } };
  const index = modes.check.length ? activeFactIndex(loadCorpus(ROOT)) : [];
  const out = (o, human) => console.log(json ? JSON.stringify(o) : human);
  for (const f of modes.split) {
    const r = splitClaims(read(f));
    if (r.error) process.exitCode = 1;
    out({ mode: 'split', file: f, claims: r.claims, error: r.error, deduped: r.deduped },
      `${f}: ${r.error || `${r.claims.length} claim(s)`}${r.claims.map((c, i) => `\n  ${i + 1}. ${c}`).join('')}${r.deduped.map((d) => `\n  (deduped claim ${d.index + 1} = claim ${d.of + 1})`).join('')}`);
  }
  for (const f of modes.check) {
    const r = splitClaims(read(f));
    if (r.error) process.exitCode = 1;
    const clashes = r.claims.flatMap((claim) => detectClashes(claim, index).map((c) => ({ claim, fact: c.id, kind: c.kind, order: c.order, fact_text: c.text })));
    out({ mode: 'check', file: f, claims: r.claims.length, error: r.error, clashes },
      `${f}: ${r.error || `${r.claims.length} claim(s), ${clashes.length} clash(es)`}${clashes.map((c) => `\n  ${c.fact}  ${c.kind} (${c.order})\n    new: ${c.claim}\n    old: ${c.fact_text}`).join('')}`);
  }
}

// =====================================================================
// mistake-bank (Part 3 item 4 of 6) — append-only reasoning-mistake ledger (.brain/reasoning-mistakes.jsonl). LOCAL-ONLY, zero-dep,
// advisory-only. --log/--ingest append to its own store only; --consult is the read-only hook items 5/6 consume.
// No flags: usage, exit 0. Exit 0 ok, 2 usage / schema failure / MISTAKE_STORE_CORRUPT (zero writes).
// =====================================================================
function cmdMistakeBank(argv) {
  const res = runMistakeBankCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.code;
}

// promotion-gate (Part 3 item 5 of 6) — Hard Promotion Gate: no fact earns a direct core link at >=0.8 gravity without evidence
// (G2 his word / G1 2+ independent sightings / G3 corroboration). LOCAL-ONLY; writes .brain/ only. Exit 0 verdict, 2 read failure/usage.
function cmdPromotionGate(argv) {
  const res = runPromotionGateCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: argv });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.code;
}

// =====================================================================
// emotional-weight (KP5) — MASTER-PLAN Phase 1 "Know Thyself" system 5 of 5.
// The brain's emotional axis: distinct emotional weights for deeply personal
// facts (core personal anchors). Separate axis from confidence (KP2); additive
// field, never overrides confidence (constitution article 4 #3). Seeded from
// his constitution articles 4-5 only — locked rows, his word to change.
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 refused/corrupt.
// =====================================================================
const EMOTIONAL_WEIGHT_USAGE_STR = EMOTIONAL_WEIGHT_USAGE;
function cmdEmotionalWeight(argv) {
  let a;
  try { a = parseEmotionalArgs(argv); }
  catch (e) { die(1, `${e.message}`); }
  if (a.help) { console.log(EMOTIONAL_WEIGHT_USAGE_STR); return; }
  let result;
  try { result = runEmotionalWeight(process.env.BRAIN_ROOT || process.cwd(), a); }
  catch (e) { die(2, `${e.code || 'EMOTION_FAILED'}: ${e.message}`); }
  console.log(a.json ? renderEmotionalJson(result) : renderEmotionalText(result, a));
  // verify reports drifts as data; a non-clean verify exits 2 (fail-closed).
  process.exitCode = (a.verify && result.clean === false) ? 2 : 0;
}

// =====================================================================
// surprise-v2 (Phase 2) — MASTER-PLAN "Want to Know More", system 1 of 3.
// Information-gain ranking for open demands: legacy (authoritative gravity
// rank) + v2 (experimental). SEKA-lite 2-hop path-pattern anomaly detection.
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 refused/corrupt.
// =====================================================================
const SURPRISE_V2_USAGE_STR = SURPRISE_V2_USAGE;
function cmdSurpriseV2(argv) {
  const a = parseSurpriseV2Args(argv);
  if (a.error) die(1, `${a.error}\n${SURPRISE_V2_USAGE_STR}`);
  if (a.help) { console.log(SURPRISE_V2_USAGE_STR); return; }
  let result;
  try { result = runSurpriseV2(process.env.BRAIN_ROOT || process.cwd(), a); }
  catch (e) { die(2, `${e.code || 'SURPRISE_FAILED'}: ${e.message}`); }
  console.log(a.json ? renderSurpriseV2Json(result.output) : renderSurpriseV2Text(result.output, a));
  process.exitCode = result.exitCode;
}

// =====================================================================
// curiosity (Phase 2) — MASTER-PLAN "Want to Know More", system 2 of 3.
// Predicted-vs-actual focus ledger per knowledge domain; allocation error
// steers the next beat (advisory only — weight 0, nothing consumes it yet).
// LOCAL-ONLY. Exit 0 ok, 1 usage or success-with-warnings, 2 refused/corrupt.
// =====================================================================
const CURIOSITY_USAGE_STR = CURIOSITY_USAGE;
function cmdCuriosity(argv) {
  const a = parseCuriosityArgs(argv);
  if (a.error) die(1, `${a.error}\n${CURIOSITY_USAGE_STR}`);
  if (a.help) { console.log(CURIOSITY_USAGE_STR); return; }
  let result;
  try { result = runCuriosity({ root: process.env.BRAIN_ROOT || process.cwd(), args: a }); }
  catch (e) { die(2, `${e.code || 'CURIOSITY_FAILED'}: ${e.message}`); }
  console.log(a.json ? renderCuriosityJson(result.output) : renderCuriosityText(result.output));
  process.exitCode = result.exitCode;
}

// =====================================================================
// curiosity-harness (Phase 2 acceptance gate) — MASTER-PLAN "Want to Know More".
// Replays closed curiosity windows: ledger steering (highest allocation
// error, --steer's exact comparator) vs seeded uniform random domain pick.
// The strategy whose picked domain captured more actual focus wins.
// Advisory only: nothing consumes the verdict yet (curiosity weight 0).
// LOCAL-ONLY. Exit 0 ok, 1 success-with-warnings, 2 refused/corrupt.
// =====================================================================
const CURIOSITY_HARNESS_USAGE_STR = CURIOSITY_HARNESS_USAGE;
function cmdCuriosityHarness(argv) {
  const a = parseHarnessArgs(argv);
  if (a.error) die(1, `${a.error}\n${CURIOSITY_HARNESS_USAGE_STR}`);
  if (a.help) { console.log(CURIOSITY_HARNESS_USAGE_STR); return; }
  let result;
  try { result = runHarness({ root: process.env.BRAIN_ROOT || process.cwd(), args: a }); }
  catch (e) { die(2, `${e.code || 'CURIOSITY_HARNESS_FAILED'}: ${e.message}`); }
  console.log(a.json ? renderHarnessJson(result.output) : renderHarnessText(result.output));
  process.exitCode = result.exitCode;
}

// =====================================================================
// prediction (Phase 2) — MASTER-PLAN "Want to Know More", system 3 of 3.
// Multi-version prediction track: key nodes get baseline/favorable/adverse
// scenarios with factors, weights, confidences, horizons. Deterministic
// external resolvers score hit/miss/expired; misses bank to
// .brain/prediction-mistakes.jsonl. LOCAL-ONLY. Exit 0 ok, 1 usage, 2 refused/corrupt.
// =====================================================================
const PREDICTION_USAGE_STR = PREDICTION_USAGE;
function cmdPrediction(argv) {
  const a = parsePredictionArgs(argv);
  if (a.error) die(1, `${a.error}\n${PREDICTION_USAGE_STR}`);
  if (a.help) { console.log(PREDICTION_USAGE_STR); return; }
  let result;
  try { result = runPrediction({ root: process.env.BRAIN_ROOT || process.cwd(), args: a }); }
  catch (e) { die(2, `${e.code || 'PREDICTION_FAILED'}: ${e.message}`); }
  console.log(a.json ? renderPredictionJson(result.output) : renderPredictionText(result.output));
  process.exitCode = result.exitCode;
}

// =====================================================================
// doctor
// =====================================================================
function runDoctor({ fast = false, deep = false, quarantineInbox = false } = {}) {
  const F = [];
  const add = (level, code, file, line, msg) => F.push({ level, code, file, line, msg });
  const limits = loadLimits(); const allow = loadList('allowlist');
  const pages = loadPages(); const media = loadMedia();
  const nextF = readCounter('next-id', 'F'); const nextM = readCounter('next-media-id', 'M');
  if (nextF === null) add('error', 'counter', '.brain/next-id', 0, 'missing or malformed (want F-NNNN)');
  if (nextM === null) add('error', 'counter', '.brain/next-media-id', 0, 'missing or malformed (want M-NNNN)');

  // pages + facts
  const seenPageIds = new Map(); const facts = new Map(); const byPage = new Map();
  for (const p of pages) {
    for (const u of findUnnumberedFacts(p.text)) {
      if (isSpamLine(u.text)) continue;
      add('error', 'unnumbered-fact', p.rel, u.line, 'fact-shaped line has no [F-NNNN] id (run scripts/backfill-ids.mjs)');
    }
    if (!p.fm) { add('error', 'frontmatter', p.rel, 1, 'missing frontmatter'); continue; }
    for (const k of ['id', 'title', 'updated']) if (!p.fm[k]) add('error', 'frontmatter', p.rel, 1, `missing ${k}`);
    if (p.fm.id) {
      if (seenPageIds.has(p.fm.id)) add('error', 'page-id', p.rel, 1, `duplicate page id ${p.fm.id} (also ${seenPageIds.get(p.fm.id)})`);
      seenPageIds.set(p.fm.id, p.rel);
      if (ID_PREFIX[p.dir] && !p.fm.id.startsWith(ID_PREFIX[p.dir])) add('error', 'page-id', p.rel, 1, `id "${p.fm.id}" should start with ${ID_PREFIX[p.dir]}`);
    }
    const pf = pageFacts(p); byPage.set(p.rel, pf);
    for (const f of pf) {
      if (f.error) { add('error', 'fact-format', p.rel, f.line, f.error); continue; }
      for (const e of f.errors) add('error', 'fact-format', p.rel, f.line, `${f.id}: ${e}`);
      if (facts.has(f.id)) add('error', 'fact-id', p.rel, f.line, `duplicate ${f.id} (also ${facts.get(f.id).page}:${facts.get(f.id).line})`);
      else facts.set(f.id, f);
      if (nextF !== null && f.num >= nextF) add('error', 'fact-id', p.rel, f.line, `${f.id} is not below .brain/next-id (F-${pad4(nextF)})`);
      if (f.active && f.validUntil && f.validUntil < today()) add('warn', 'expired', p.rel, f.line, `${f.id} past valid-until ${f.validUntil}`);
      if (f.active && f.fields.conf === 'inferred' && !f.validUntil) add('warn', 'inferred-expiry', p.rel, f.line, `${f.id} is inferred with no expiry (default is ${INFERRED_DAYS} days unless re-observed)`);
      if (f.active && f.fields.ev === '—' && !f.fields.legacy) add('warn', 'legacy-ev', p.rel, f.line, `${f.id} has ev:— but is not tagged legacy:true`);
    }
  }
  for (const f of facts.values()) {
    if (!f.by) continue;
    if (f.by === f.id && TOMBSTONE_RE.test(f.text)) continue;
    if (!facts.has(f.by)) add('error', 'supersede', f.page, f.line, `${f.id} superseded-by ${f.by}, which does not exist`);
    else {
      const seen = new Set([f.id]); let cur = f.by;
      while (cur && facts.has(cur)) {
        if (seen.has(cur)) { add('error', 'supersede', f.page, f.line, `superseded-by chain from ${f.id} is cyclic`); break; }
        seen.add(cur); cur = facts.get(cur).by;
      }
    }
  }
  // Contests pairing: restored 2026-10-22 — accidentally removed in 186a5d7
  // (its own comment said they were meant to stay; SHACL-lite below only
  //  handles age of mutual pairs). Pairs must be reciprocal, exist, and
  //  join two active lines.
  for (const f of facts.values()) {
    if (!f.contests) continue;
    const o = facts.get(f.contests);
    if (!o) add('error', 'contests', f.page, f.line, `${f.id} contests ${f.contests}, which does not exist`);
    else if (o.contests !== f.id) add('error', 'contests', f.page, f.line, `${f.id} contests ${o.id} but ${o.id} does not contest ${f.id} back`);
    else if ((!o.active && o.status !== 'dormant') || (!f.active && f.status !== 'dormant')) add('error', 'contests', f.page, f.line, `${f.id} and ${o.id} must both be active to contest each other`);
  }
  // ---- P6-T3.6: SHACL-lite — plain structural assertions (not a new system) ----
  // 1. every person-* page carries at least one active fact
  for (const [pageRel, pf] of byPage) {
    const pid = seenPageIds.get(pageRel);
    if (pid && pid.startsWith('person-') && !pf.some((f) => !f.error && f.active)) {
      add('warn', 'person-facts', pageRel, 1, `${pid} has no active facts`);
    }
  }
  // 2. mutual contests pairs unresolved > 30 days get a nudge (doctor already
  //    validates the pairing itself; this is about age)
  {
    const done = new Set();
    for (const f of facts.values()) {
      if (!f.contests || f.error) continue;
      const o = facts.get(f.contests);
      if (!o || o.contests !== f.id || !o.active || !f.active) continue;
      const pair = [f.id, o.id].sort().join('~');
      if (done.has(pair)) continue;
      done.add(pair);
      const age = Math.max(daysAgo(f.recorded), daysAgo(o.recorded));
      if (age > 30) add('warn', 'contradiction-age', f.page, f.line, `${f.id} ↔ ${o.id} contested for ${age}d with no resolution — propose supersede or keep both deliberately`);
    }
  }
  // 3. pages whose active facts are mostly inferred are low-confidence pages
  for (const [pageRel, pf] of byPage) {
    const act = pf.filter((f) => !f.error && f.active);
    if (act.length >= 5) {
      const inf = act.filter((f) => f.fields.conf === 'inferred').length;
      if (inf > act.length / 2) add('warn', 'inferred-ratio', pageRel, 1, `${inf}/${act.length} active facts are conf:inferred — re-observe or retire`);
    }
  }
  // 4. observed-but-ancient: conf:observed recorded > 180d ago, never re-confirmed
  for (const f of facts.values()) {
    if (f.error || !f.active || f.fields.conf !== 'observed') continue;
    if (/^\d{4}-\d{2}-\d{2}$/.test(f.recorded || '') && daysAgo(f.recorded) > 180) {
      add('warn', 'stale-observed', f.page, f.line, `${f.id} observed ${daysAgo(f.recorded)}d ago — re-confirm or accept as durable`);
    }
  }
  const byKey = new Map();
  for (const f of facts.values()) if (f.active && f.fields.key && !f.errors.length) byKey.set(f.fields.key, [...(byKey.get(f.fields.key) || []), f]);
  for (const [k, fs] of byKey) {
    const loose = fs.filter((f) => !f.contests || !fs.some((o) => o.id === f.contests));
    if (loose.length > 1) add('warn', 'key-collision', loose[0].page, loose[0].line, `key "${k}" has ${loose.length} active facts (${loose.map((f) => f.id).join(', ')}) that neither supersede nor contest each other`);
  }
  // media
  const mids = new Map();
  for (const m of media) {
    const id = m.fm.id;
    if (!id || !/^M-\d{4,}$/.test(id)) {
      if (!basename(m.rel).startsWith('pending-')) add('error', 'media', m.rel, 1, 'missing or malformed M-ID');
      continue;
    }
    if (mids.has(id)) add('error', 'media-id', m.rel, 1, `duplicate ${id}`);
    mids.set(id, m);
    if (!basename(m.rel).startsWith(id + '-')) add('error', 'media-id', m.rel, 1, `filename should start with ${id}-`);
    if (nextM !== null && Number(id.slice(2)) >= nextM) add('error', 'media-id', m.rel, 1, `${id} is not below .brain/next-media-id`);
    const v = validateMedia(m.text, allow);
    for (const e of v.errs) add(e.startsWith('instruction') ? 'warn' : 'error', 'media', m.rel, 1, e);
  }
  for (const f of facts.values()) {
    const id = ((f.fields?.ev || '').match(/^(M-\d{4,})( |$)/) || [])[1];
    if (id && !mids.has(id)) add('error', 'media', f.page, f.line, `${f.id} points at missing media page ${id}`);
  }
  // inbox
  const nowM = nowMinutes();
  for (const n of pendingInbox()) {
    const m = n.match(INBOX_RE);
    if (!m) { add('error', 'inbox-name', `inbox/${n}`, 0, 'filename does not match YYYY-MM-DD-HHMM-<muse|claude>-<slug>.md'); continue; }
    if (nowM - minutesOf(m[1], m[2]) > limits.inbox_stale_hours * 60) add('warn', 'inbox-stale', `inbox/${n}`, 0, `unprocessed for more than ${limits.inbox_stale_hours}h`);
  }
  // index health: INDEX.md (generated), counters (checked above), core/
  const indexFile = indexState();
  if (indexFile === 'missing') add('error', 'index', 'INDEX.md', 0, 'missing');
  else if (indexFile === 'stub') add('warn', 'index-stub', 'INDEX.md', 0, 'is still the stub; run node scripts/build-index.mjs');
  else {
    const idxCheck = runBuildIndex(true);
    if (!idxCheck.ok) add('error', 'index-stale', 'INDEX.md', 0, idxCheck.out.split('\n')[0] || 'stale');
  }
  for (const f of CORE_FILES) if (!existsSync(P('core', f))) add('error', 'core', `core/${f}`, 0, 'missing');
  // legacy L0 (old layout only): checked when present, never required
  const miPath = P('memory-index.md');
  if (existsSync(miPath)) {
    const mi = read(miPath); const tok = Math.ceil(Buffer.byteLength(mi) / 4);
    if (tok > limits.index_fail_tokens) add('error', 'index-budget', 'memory-index.md', 0, `~${tok} tokens (fail at ${limits.index_fail_tokens})`);
    else if (tok > limits.index_warn_tokens) add('warn', 'index-budget', 'memory-index.md', 0, `~${tok} tokens (warn at ${limits.index_warn_tokens})`);
    for (const [id, m] of mids) if (mi.includes(id) && (m.fm.quality === 'low' || m.fm.status !== 'ok')) add('error', 'media', 'memory-index.md', 0, `references unverified media ${id}`);
  }

  // secrets + never-store
  const scanDirs = ['knowledge', 'people', 'projects', 'topics', 'inbox', 'logs', 'daily-dump', 'media', 'organized'];
  const files = [P('INDEX.md'), P('memory-index.md')];
  for (const d of scanDirs) files.push(...walk(P(d)));
  for (const abs of files) {
    if (!/\.(md|txt|json|jsonl|ya?ml|csv|html?)$/i.test(abs) || !existsSync(abs)) continue;
    if (statSync(abs).size > 2_000_000) continue;
    const r = rel(abs);
    const hits = scanSecrets(read(abs), allow, { neverStore: !r.startsWith('daily-dump/') });
    // a pending proposal with a secret is moved out of the merge path (redacted copy), never left in inbox/
    const moved = quarantineInbox && hits.length && /^inbox\/[^/]+\.md$/.test(r) ? quarantine(abs, basename(abs), `${hits[0].label} detected (line ${hits[0].line})`, allow) : null;
    for (const h of hits) add('error', 'secret', r, h.line, `${h.label} (match not shown)${moved ? ` — quarantined to ${moved}` : ''}`);
  }

  if (!fast) {
    // near duplicates (warn only)
    const ignore = loadList('dedup-ignore').map((l) => l.split(/\s+/).sort().join(' '));
    for (const [pageRel, pf] of byPage) {
      const act = pf.filter((f) => !f.error && f.active).map((f) => ({ f, t: tokens(f.text) })).filter((x) => x.t.size >= MIN_TOKENS);
      for (let i = 0; i < act.length; i++) for (let j = i + 1; j < act.length; j++) {
        const A = act[i].f; const B = act[j].f;
        if (ignore.includes([A.id, B.id].sort().join(' '))) continue;
        if (jaccard(act[i].t, act[j].t) > NEARDUP) {
          add('warn', 'near-dup', pageRel, A.line, `${A.id} ~ ${B.id} (line ${B.line}):\n      A: ${A.text}\n      B: ${B.text}\n      keep B: brain propose --target ${seenPageIds.has(pages.find((p) => p.rel === pageRel)?.fm?.id) ? pages.find((p) => p.rel === pageRel).fm.id : '?'} --src muse --fact "<text>" --replaces ${A.id}   (or list "${A.id} ${B.id}" in .brain/dedup-ignore)`);
        }
      }
    }
    // door log: the retrieval door fell back from a corrupt embeddings index (Wave 4: degrade, don't fail closed)
    { const sig = doorLogSignals(ROOT); if (sig) add('warn', 'door', '.brain/door-log.jsonl', 0, `retrieval door degraded on a corrupt embeddings index ${sig.index_corrupt} time(s), last ${sig.last} — recovery: brain semantic --index --rebuild`); }
    // tooling
    if (Number(process.versions.node.split('.')[0]) < 18) add('error', 'tooling', '', 0, `node ${process.versions.node} < 18`);
    if (isGit()) {
      const log = git(['log', '-n', '20', '--format=%H%x09%ae%x09%s']);
      for (const row of log.out.split('\n').filter(Boolean)) {
        const [h, email, subj] = row.split('\t');
        if (subj.startsWith('auto:')) continue;
        const who = email.split('@')[0].toLowerCase();
        const allowed = who.startsWith('claude') ? ['claude'] : (who === 'muse' || who === 'max') ? ['muse'] : null;
        if (!allowed) continue;
        const diff = git(['show', '--format=', '-U0', h, '--', ...PAGE_DIRS]).out;
        for (const l of diff.split('\n')) {
          if (!l.startsWith('+[F-')) continue;
          const src = (l.match(/\| src:(\w+)/) || [])[1];
          if (src && !allowed.includes(src)) add('warn', 'writer', '', 0, `commit ${h.slice(0, 7)} by ${email} adds a src: ${src} fact`);
        }
      }
      if (!isClean()) add('warn', 'tooling', '', 0, 'working tree is dirty');
      const u = git(['rev-list', '--count', 'HEAD..@{u}']);
      if (u.ok && Number(u.out) > 0) add('warn', 'tooling', '', 0, `branch ${branch()} is ${u.out} commit(s) behind origin`);
    } else add('warn', 'tooling', '', 0, 'not a git repository');
  }
  if (deep && isGit()) {
    for (const p of pages) {
      const bl = git(['blame', '--line-porcelain', 'HEAD', '--', p.rel]);
      if (!bl.ok) continue;
      const lines = bl.out.split('\n'); let sha = ''; const summ = new Map();
      let n = 0;
      for (const l of lines) {
        const hm = l.match(/^([0-9a-f]{40}) \d+ (\d+)/);
        if (hm) { sha = hm[1]; n = Number(hm[2]); continue; }
        if (l.startsWith('summary ')) summ.set(sha, l.slice(8));
        if (l.startsWith('\t[F-')) {
          const id = Number((l.match(/^\t\[F-(\d+)\]/) || [])[1]);
          if (id >= limits.deep_check_from && summ.get(sha) !== 'auto: brain merge') add('error', 'deep', p.rel, n, `F-${pad4(id)} was introduced by "${summ.get(sha)}", not by brain merge`);
        }
      }
    }
  }
  // census.json must agree with the graph it sits beside; only compared when it was generated from this exact graph.json (else it is just older).
  try {
    const gp = P('portal', 'graph.json'); const cp = P('portal', 'census.json');
    if (existsSync(gp) && existsSync(cp)) {
      const gtext = readFileSync(gp, 'utf8'); const cj = JSON.parse(readFileSync(cp, 'utf8'));
      if (cj.generatedFrom === createHash('sha256').update(gtext).digest('hex')) {
        const want = graphCensus(JSON.parse(gtext));
        if (JSON.stringify(want) !== JSON.stringify(cj.graph)) add('warn', 'census', 'portal/census.json', 0, `graph section disagrees with graph.json (census.json nodes=${cj.graph?.nodes}, graph.json nodes=${want.nodes})`);
      }
    }
  } catch (e) { add('warn', 'census', 'portal/census.json', 0, `unreadable: ${e.message}`); }
  return { findings: F, ok: !F.some((f) => f.level === 'error'), dormant: census(ROOT).facts.dormant };
}

function cmdDoctor(argv) {
  const a = parseArgs(argv, { bool: ['deep', 'fast', 'quarantine', 'install-hook', 'json', 'help'] });
  if (a.flags['install-hook']) {
    if (!isGit()) die(1, 'not a git repository');
    const hook = P('.git', 'hooks', 'pre-commit');
    if (existsSync(hook) && !read(hook).includes('brain.mjs')) die(1, `${rel(hook)} exists and is not a brain hook; not overwriting`);
    writeFileSync(hook, '#!/bin/sh\n# installed by `brain doctor --install-hook`\nnode scripts/brain.mjs doctor --fast || exit 1\n');
    chmodSync(hook, 0o755);
    return console.log(`installed ${rel(hook)}`);
  }
  const r = runDoctor({ fast: !!a.flags.fast, deep: !!a.flags.deep, quarantineInbox: !!a.flags.quarantine });
  const errs = r.findings.filter((f) => f.level === 'error'); const warns = r.findings.filter((f) => f.level === 'warn');
  const text = [...errs, ...warns].map((f) => `${f.level === 'error' ? 'ERROR' : 'warn '} [${f.code}] ${f.file}${f.line ? ':' + f.line : ''} ${f.msg}`).join('\n')
    + `${r.findings.length ? '\n' : ''}doctor: ${errs.length} error(s), ${warns.length} warning(s)${r.dormant ? `, ${r.dormant} dormant` : ''} — ${r.ok ? 'OK' : 'FAILED'}`;
  emit(a.flags, { ok: r.ok, errors: errs.length, warnings: warns.length, dormant: r.dormant, findings: r.findings }, text);
  if (!r.ok) process.exitCode = 1;
}

// =====================================================================
// quarantine-pending (Wave 6c): the nightly's pre-staging secret gate
// =====================================================================
// Narrow on purpose (not `doctor --quarantine`): scans exactly the files consolidate is about to stage and nothing
// else, exits 0 on success even when it moved files, and returns the moves as data. Pending inbox/*.md proposals
// move to inbox/quarantine/ as a redacted copy; untracked reports/*.md (model-step output, committed raw by the
// nightly) are redacted IN PLACE, since they cannot quarantine into inbox/. media/pending-* is not touched here:
// the nightly never stages it, merge quarantines it.
function cmdQuarantinePending(argv) {
  const a = parseArgs(argv, { bool: ['json', 'help'] });
  if (!isGit()) die(1, 'quarantine-pending needs a git repository');
  const allow = loadList('allowlist');
  const tracked = (r) => git(['ls-files', '--error-unmatch', '--', r]).ok;
  const moved = [];
  for (const name of pendingInbox()) {
    const abs = P('inbox', name); const file = `inbox/${name}`;
    const hits = scanSecrets(read(abs), allow);
    if (!hits.length) continue;
    const reason = `${hits[0].label} detected (line ${hits[0].line}); content redacted`;
    const wasTracked = tracked(file);
    moved.push({ file, dest: quarantine(abs, name, reason, allow), reason, tracked: wasTracked, kind: 'proposal' });
  }
  const fresh = git(['ls-files', '--others', '--exclude-standard', '-z', '--', 'reports']).out.split('\0').filter((f) => /^reports\/[^/]+\.md$/.test(f));
  for (const file of fresh) {
    const abs = P(file); const text = read(abs);
    const hits = scanSecrets(text, allow);
    if (!hits.length) continue;
    const reason = `${hits[0].label} detected (line ${hits[0].line}); redacted in place`;
    writeAtomic(abs, redactText(text, allow).replace(/\n*$/, '\n') + `REDACTED: ${reason}\n`);
    moved.push({ file, dest: file, reason, tracked: false, kind: 'report' });
  }
  emit(a.flags, { quarantined: moved }, moved.length ? moved.map((m) => `${m.kind === 'report' ? 'REDACTED' : 'QUARANTINED'} ${m.file} -> ${m.dest}: ${m.reason}`).join('\n') : 'quarantine-pending: nothing to move');
}

// =====================================================================
// cleanup
// =====================================================================
function cmdCleanup(argv) {
  const a = parseArgs(argv, { bool: ['report', 'json', 'help'], val: ['out'] });
  if (!a.flags.report) die(2, 'cleanup only writes a report (it never deletes): use `brain cleanup --report`');
  const limits = loadLimits(); const pages = loadPages();
  const sec = [];
  const facts = new Map();
  for (const p of pages) for (const f of pageFacts(p)) if (!f.error) facts.set(f.id, f);
  const long = [];
  for (const f of facts.values()) {
    let n = 0; let cur = f;
    while (cur && cur.by && n < 50) { n++; cur = facts.get(cur.by); }
    if (!f.active && n > 3 && !Array.from(facts.values()).some((x) => x.by === f.id)) long.push(`${f.id} (${n} links) on ${f.page}`);
  }
  sec.push(['Superseded chains longer than 3', long]);
  const nowM = nowMinutes(); const warnP = []; const escP = [];
  for (const n of pendingInbox()) {
    const m = n.match(INBOX_RE); if (!m) { warnP.push(`${n} (bad filename)`); continue; }
    const age = nowM - minutesOf(m[1], m[2]);
    if (age > limits.inbox_escalate_days * 1440) escP.push(`${n} (${Math.floor(age / 1440)}d)`);
    else if (age > limits.inbox_stale_hours * 60) warnP.push(`${n} (${Math.floor(age / 60)}h)`);
  }
  sec.push([`Pending inbox older than ${limits.inbox_stale_hours}h`, warnP]);
  sec.push([`Pending inbox older than ${limits.inbox_escalate_days}d (ESCALATE)`, escP]);
  const cutoff = new Date(nowDate()); cutoff.setUTCMonth(cutoff.getUTCMonth() - limits.stale_fact_months);
  const cut = cutoff.toISOString().slice(0, 10);
  sec.push([`Active facts not updated in ${limits.stale_fact_months} months (review, not deletion)`, [...facts.values()].filter((f) => f.active && f.date < cut).map((f) => `${f.id} ${f.date} on ${f.page}`)]);
  sec.push(['Pages over size budget', pages.filter((p) => Buffer.byteLength(p.text) > ((p.dir === 'topics' || p.dir === 'knowledge') ? limits.topics_budget_bytes : limits.people_projects_budget_bytes)).map((p) => `${p.rel} (${Buffer.byteLength(p.text)} bytes)`)]);
  const dd = runDoctor({}).findings.filter((f) => f.code === 'near-dup');
  sec.push(['Near-duplicate pairs', dd.map((f) => `${f.file}:${f.line} ${f.msg.split('\n')[0]}`)]);
  const out = a.flags.out ? resolve(a.flags.out) : P('.brain', 'cleanup-report.md');
  const md = [`# brain cleanup report — ${today()}`, '', 'Nothing here is deleted automatically.', '',
    ...sec.flatMap(([t, items]) => [`## ${t}`, ...(items.length ? items.map((i) => `- ${i}`) : ['- none']), ''])].join('\n');
  writeAtomic(out, md);
  emit(a.flags, { report: rel(out), sections: Object.fromEntries(sec.map(([t, i]) => [t, i.length])) }, `wrote ${rel(out)}\n` + sec.map(([t, i]) => `  ${i.length}  ${t}`).join('\n'));
}

// =====================================================================
// eval
// =====================================================================
function cmdEval(argv) {
  const a = parseArgs(argv, { bool: ['json', 'help'] });
  const qf = P('eval', 'questions.jsonl');
  if (!existsSync(qf)) die(1, 'eval/questions.jsonl missing');
  const qs = read(qf).split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l, i) => { try { return JSON.parse(l); } catch { die(1, `eval/questions.jsonl line ${i + 1}: invalid JSON`); } });
  const l0 = existsSync(P('memory-index.md')) ? read(P('memory-index.md')).toLowerCase() : '';
  const idxRows = existsSync(P('index.json')) ? read(P('index.json')).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  const pages = loadPages(); const facts = new Map();
  for (const p of pages) for (const f of pageFacts(p)) if (!f.error) facts.set(f.id, f);
  const results = qs.map((q) => {
    const expect = (q.expect || []).map((e) => String(e).toLowerCase());
    let pass = false; let why = '';
    if (q.via === 'l0') {
      pass = expect.length > 0 && expect.every((e) => l0.includes(e));
      why = pass ? 'found in L0' : 'not in memory-index.md';
    } else if (q.via === 'fact') {
      const f = facts.get(q.fact);
      if (!f) why = `${q.fact} not found`;
      else if (!f.active) why = `${q.fact} is ${f.status}`;
      else if (!idxRows.some((r) => r.p === f.page)) why = `page ${f.page} not reachable via index.json`;
      else { pass = expect.length > 0 && expect.every((e) => f.raw.toLowerCase().includes(e)); why = pass ? `found in ${q.fact} via index` : `answer missing from ${q.fact}`; }
    } else why = 'bad "via" (l0|fact)';
    return { id: q.id, q: q.q, pass, why };
  });
  const passed = results.filter((r) => r.pass).length;
  const text = results.map((r) => `${r.pass ? 'PASS' : 'FAIL'} ${r.id} ${r.q} — ${r.why}`).join('\n') + `\neval: ${passed}/${results.length} passed`;
  emit(a.flags, { passed, total: results.length, results }, text);
  if (!results.length || passed !== results.length) process.exitCode = 1;
}

function cmdMigrate() { console.log('schema 1 is current; no migration needed (stub for future format changes).'); }

// =====================================================================
// help + main
// =====================================================================
const HELP = {
  _: `brain — second-brain memory CLI (spec v3)

Usage: node scripts/brain.mjs <command> [options]

Commands:
  read      print a page, fact or media page by id or path
  search    grep the memory (pages, organized, pending inbox)
  search-fts  FTS5 search with as-of + tiers (scripts/search.mjs)
  core      core capsule: facts store, staging, constitution lock (scripts/core.mjs)
  propose   write one validated proposal file into inbox/
  merge     merge inbox proposals into pages; the only minter of F-IDs / M-IDs
  status    counts, ID counters, inbox and index health
  nodes     node lifecycle: nodes status (kinds, states, dormant, pending merges; records dormancy transitions), nodes merge propose|execute (validation-gated)
  shortcomings  the brain's own capability-gap ledger: list, scan, verdict, resolve (LOCAL-ONLY)
  council-brief  E4 council format: what the core found, what it proposes, what it costs (LOCAL-ONLY)
  checkpoints  Phase 6D pipeline health: CP1 intake, CP2 organize, CP3 merge, CP4 heartbeat, CP5 publish (LOCAL-ONLY)
  cross-verify  Phase 6E auto cross-verification: classifier-gated "google it" checks on publicly-known proposals
  window-pull   outward window: public-web data-in pulls staged as raw inbox items (LOCAL-ONLY gate, pinned allowlist)
  window-activity  outward window event feed derived from the pull log — read-only
  screen-ocr    OCR of screenshots/images to text via local tesseract (LOCAL-ONLY, zero-dep)
  graph-history growth data: append-only birth log of portal/graph.json per sync beat (LOCAL-ONLY; --capture/--backfill/--rows/--at-beat)
  skill-admission  skills admission pipeline: verify, sandbox first run, admit/retire, votes, retest, report (LOCAL-ONLY, zero-dep)
  doorbell    Phase 7A JIT doorbell: recent detection events (inbox/push) — notice-only, read-only (LOCAL-ONLY)
  sync-dial   sync dial v2 mirror: live dial state + sync history summary — read-only (LOCAL-ONLY)
  super-sync  R5 force-sync: one press runs the whole 12-step pipeline (gate→estimate→relay→intake→gates→verdict→plan→merge→post-merge→checkpoints→tag→report); idempotent, resumable (LOCAL-ONLY)
  super-merge  R5 merge half as one pass: same step table, needs his approval token at the merge step (LOCAL-ONLY)
  awake-status  Phase 7C warm-state: is the brain awake? seven signals + daemon liveness — read-only (LOCAL-ONLY)
  selfmod-check  Phase 7D council-gated self-mod: merge gate for self-mod branches + package allowlist (LOCAL-ONLY)
  local-max-identity  LM-1 identity transplant: versioned, checksummed, secret-free Local Max identity bundle (LOCAL-ONLY)
  local-max-memory  LM-2 memory graft: freshness-enforced read mirror of canonical memory + single-writer discipline (LOCAL-ONLY)
  local-max-runtime  LM-3 runtime loop: box-side wake bundle for Local Max — 30-min cron + doorbell early-wake, thinks via his box Claude seat, acts under allowlist, receipts every wake (LOCAL-ONLY)
  local-max-handoff  LM-5a handoff protocol: versioned two-body governance — front/back-office routing, honesty rule, escalation SLAs, mentor duties, independence milestones (LOCAL-ONLY)
  local-max-chat  LM-5b textual chat shim: box-side bundle so he can talk to Local Max textually — his own attended Windows Claude seat, capped chat-log, fail-closed gates (LOCAL-ONLY)
  boundary-probe  KP1 knowledge-boundary probe: semantic-entropy tags (known|shaky|unknown-zone) for open funnel items via the box-local model; unknown-zone stages demand proposals (LOCAL-ONLY)
  calibration  KP2 confidence calibration: bins confidence scores, tracks hit-rate per bin, publishes the correction curve + ECE report (LOCAL-ONLY)
  verdict-ledger  KP3 verdict ledger: deterministic external evaluator for proposals (R-1..R-5 rules) + reflection per proposal (LOCAL-ONLY)
  emotional-weight  KP5 emotional-weight axis: distinct emotional weights for deeply personal facts (core personal anchors); separate axis from confidence, additive, never overrides confidence (LOCAL-ONLY)
  surprise-v2  Phase-2 system 1 of 3: information-gain ranking for open demand proposals — legacy (authoritative) + v2 (experimental); SEKA-lite 2-hop path-pattern anomaly detection (LOCAL-ONLY)
  curiosity  Phase-2 system 2 of 3: predicted-vs-actual focus ledger per knowledge domain; allocation-error steering for the next beat (LOCAL-ONLY)
  curiosity-harness  Phase-2 acceptance gate: replays closed curiosity windows — ledger steering (highest allocation error) vs seeded random pick — and aggregates the adoption verdict (LOCAL-ONLY)
  prediction  Phase-2 system 3 of 3: multi-version prediction track — scenarios with factors, weights, confidences, horizons; deterministic hit/miss/expired resolution + mistake bank (LOCAL-ONLY)
  self-refine  Phase-3 system 1 of 3: fresh-context critique + one revision round for inbox proposals; deterministic winner pick (original vs refined) via the verdict-ledger rules; originals never modified (LOCAL-ONLY)
  rationale-bank  Phase-3 system 2 of 3: STaR-lite gold-rationale loop — capture raise-time rationales, bank as gold on answered/acquired (external signal), mine open items with the box-local thinker (advisory only), versioned rationale prompts (LOCAL-ONLY)
  lookup    Part-3 item 1 of 6, scene 2: fused retrieval — keyword + semantic, RRF fusion, then an LLM pointwise reranker (cross-encoder substitute, box-local qwen2.5:1.5b); writes nothing (LOCAL-ONLY)
  semantic  Part-3 item 1 of 6: local semantic retrieval — MiniLM index of the fact corpus on the box CPU (Ollama, loopback-only; base all-minilm or tuned brain-minilm-chunk2 via BRAIN_EMBED_MODEL; --compare gates promotion); cosine top-k queries; keyword search untouched (LOCAL-ONLY)
  atomic-split  Part-3 item 3 of 6: split a capture into one-assertion-per-claim and check each claim for contradiction (negation-swap, number-clash) against the active graph, both directions; read-only (LOCAL-ONLY)
  write-gate  Part-3 item 2 of 6: admission gate for fact candidates — specificity, valid_from stamp, source, >=1 typed relation; failures bounce to inbox/triage/, never dropped (LOCAL-ONLY)
  awareness-benchmark  Phase-3 system 3 of 3: the Awareness Benchmark extension — eval_recall, calibration_ece, seeded_contradiction_find_rate, self_critique_precision, prediction_accuracy with a direction-aware composite enforcing strictly-better-or-equal (LOCAL-ONLY)
  language-gym  Scene 1: deterministic language training harness — D1 parse, D2 speak, D3 listen, D4 write, D5 advisory judge; --score = awareness-benchmark metric 6 (LOCAL-ONLY)
  gold-promote  Scene 1: the only door into brain/language-gold/ — schema + sha + duplicate-id + supersedes gate, mistake-bank advisory only (LOCAL-ONLY)
  mistake-bank  Part-3 item 4 of 6: append-only reasoning-mistake ledger (what was inferred, why wrong, failure mode, corrected pattern); ingest from prediction misses / verdict contradictions / self-refine wins; advisory consult before promotion (LOCAL-ONLY)
  promotion-gate  Part-3 item 5 of 6: hard gate for the 0.8 direct-core-link rule — needs G2 (his token/identity tier), G1 (2+ independent sightings) or G3 (corroborated); --check F-NNNN | --audit [--strict] (LOCAL-ONLY)
  doctor    validate the whole repo (CI runs this)
  quarantine-pending  nightly pre-staging secret gate: redact secret proposals/reports before git sees them
  cleanup   write a human review report (never deletes)
  eval      run the fixed recall eval set in eval/
  migrate   stub for future schema changes

Global options: --help, --json, --dry-run (propose, merge)
Exit codes: 0 ok · 1 validation/problem · 2 usage · 3 lock held / merge conflict-abort
Run "brain <command> --help" for details and examples.`,
  read: `brain read <id-or-path> [--json]
brain read --index              print INDEX.md (or legacy memory-index.md)

Examples:
  brain read person-owner
  brain read F-0041
  brain read M-0001
  brain read topics/money.md`,
  search: `brain search <query> [--all] [--media] [--json]

Case-insensitive; every word must appear on the line. Also checks tags/aliases.
Superseded facts are hidden (count reported) unless --all. media/ only with --media.
Unmerged inbox hits are marked (pending).

Examples:
  brain search itraconazole
  brain search "card debt" --all --json`,
  propose: `brain propose --target <page-id> --src <muse|claude> --fact "..." [--fact "..."]
      --key <slug> --ev <pointer> [--replaces F-0042] [--slug <slug>] [--conf stated|observed|inferred]
      [--valid-until YYYY-MM-DD|none] [--dry-run] [--json]

Writes fact.v1–v3 lines (schema/fact.v1.md–fact.v3.md) minus the F-ID. Validates, warns on near-duplicates and
same-key contradictions, then writes ONE file inbox/YYYY-MM-DD-HHMM-<src>-<slug>.md. Nothing is
written on failure. --key and --ev take one value (applied to every fact) or one per --fact.
--conf stated needs an --ev that points at what he said. inferred facts expire in 90 days unless
--valid-until says otherwise. --replaces maps positionally onto --fact (the Nth replaced ID is
superseded by the Nth fact). Media: --ev "pending:<slug> @MM:SS" once media/pending-<slug>.md exists.
A dispute (contests:F-NNNN) is written by hand in the proposal line; merge links both facts.

Examples:
  brain propose --target topic-health --src muse --fact "Gym membership started" --conf stated --key gym-membership --ev "2026-10-04-chat"
  brain propose --target topic-money --src claude --fact "Scotia Visa now $0" --replaces F-0043 --key scotia-visa --ev bills.md`,
  merge: `brain merge [--push] [--dry-run] [--json]

Pulls (rebase), locks, validates every inbox proposal (fact.v1–v3 grammar) and media/pending-*.md page,
assigns F-IDs/M-IDs, applies replaces and contests, rebuilds index.json, runs doctor (rolls back on
failure). Proposals or media pages holding a secret are redacted into inbox/quarantine/, never merged.
--push commits "auto: brain merge" with a per-writer author and pushes.
Exit 1 if any proposal was rejected (valid ones still merge); 3 if the lock is held.

Examples:
  brain merge --dry-run
  brain merge --push`,
  'merge-proposals': `brain merge-proposals [--dry-run] [--json]

Phase 3A gated merge (the sync pipeline's merge step). Reads ONLY inbox/proposals/*.md files with
frontmatter state=confirmed AND an approval_token that verifies against core/approvals/session-log.md
(scope:sync-merge, binding the proposal-body sha256). Pending/untokened/token-rejected items are
EXCLUDED and listed — never batch-blocking (exit 0 with the exclusion list). Merged files move to
inbox/processed/; excluded files stay in inbox/proposals/ awaiting his validation. Writes the
extended .brain/last-merge.json. AUTO_GATE stays INACTIVE (nothing auto-clears).

Examples:
  brain merge-proposals --dry-run
  brain merge-proposals --json`,
  status: `brain status [--json]
Per-page active facts, F-ID range and counters, inbox backlog, index freshness, HEAD.`,
  nodes: `brain nodes merge propose --source <id> --target <id>
brain nodes merge execute --token <T-..> --proposal <file> --session <id>
  (validation-gated; execute refuses without his scope:node-merge approval line. ids/counts only)
brain nodes status [--json]
Node counts by kind and state, dormant node ids (computed at read time, nothing persisted), pending merge
proposals (inbox/proposals type: node-merge, state: pending). Ids and counts only; local-only output.
status also records observed dormancy transitions/revivals to core/staging/ledger.jsonl (ids + fixed notes; dirties the git tree).`,
  demands: `brain demands add --kind <skill|method|research|money|opportunity|technique|brainstorm> --statement <text> --rationale <text> --budget <usd> [--source max|devhouse|core] [--asks-him] [--ev <csv>]
    --ev: evidence pointers, comma-separated and/or repeated; fact ids or page paths (e.g. F-0001,people/x.md#F-0001), never fact text
brain demands list [--status <s>] [--kind <k>]
brain demands show --id <D-NNNN>
brain demands approve --id <id> --token <T-..>   (scope:demand-approve line bound to id + statement sha256; single use)
brain demands reject --id <id> --reason <text>   (proposed -> demoted)
brain demands demote --id <id> --reason <text>   (in-work|acquired -> demoted)
brain demands work --id <id> | brain demands deliver --id <id>
brain demands spend --id <id> --usd <amt> [--note <text>] [--key <k>]   (in-work only; PRE-SPEND reservation: record BEFORE you spend;
  refused over the demand budget or the monthly cap; without --key a key is printed, pass it back to retry safely)
brain demands estimate --id <id> --text <work-desc>   (advisory: estimated cost vs remaining budget; enforces nothing)
brain demands budget   (open count, committed, spent this month vs the caps; warns on any exceeded cap)
brain demands autogate status|enable --token <T-..>|disable   (governance switch, default OFF; enable needs his scope:demand-autogate token)
brain demands auto-approve --id <id>   (one-shot; only general-class, asks_him=false demands; gate must be enabled first)
Phase 5A store: core/demands.jsonl. Rows are never deleted. LOCAL-ONLY output (shows statement text); no model, no network.`,
  questions: `brain questions ask --question <text> --asked-to <max|devhouse|self> [--priority <high|normal|low>] [--demand-id <D-NNNN>] [--ttl-days <n>] [--source max|devhouse]
brain questions list [--state <s>] [--asked-to <t>] [--priority <p>]
brain questions show --id <Q-NNNN>
brain questions mark-asked --id <id>   (queued -> asked; the question leaves the queue as a real ask)
brain questions answer --id <id> --text <text>   (queued|asked -> answered; records a transcription only — never an approval, never a fact)
brain questions sweep [--json]   (read-only TTL lister; stale items labeled unconfirmed — the sweep IS the escalation)
Phase 5E question funnel: the brain's own questions, queued until asked. Questions to him are queued only; Max asks
him in chat. Rows are never deleted. LOCAL-ONLY output (shows question/answer text); no model, no network.`,
  ledger: `brain ledger [--json]
Phase 6A ingestion ledger: per-day intake counts by outcome, sync status, tick yes/no (+ sections present), and the gap list
(intake-no-sync, failed-syncs, intake-no-tick, proposed-never-cleared). Read-only: it reports, the council decides.
Exit 0 even when corrupt log lines exist (reported data); 1 only if .brain/ is unreadable. LOCAL-ONLY output; no model, no network.`,
  shortcomings: `brain shortcomings [--json]                                  (read-only list; awaiting-his-verdict + recently-resolved sections)
brain shortcomings scan [--json]                             (file new CANDIDATE rows; exit 1 on refuse/capHit, 3 lock held)
brain shortcomings verdict --id <S-NNNN> --accept|--reject [--note <t>]   (--note required with --accept; transcribes HIS chat verdict)
brain shortcomings resolve --id <S-NNNN> --by <D-NNNN|note>
Phase 6B shortcomings ledger: capped (200 open) candidates of capability gaps from recurring self-asked/stale question topics and
repeated pipeline rejection codes. Candidates are never tracked until his accept is transcribed (a procedural gate, not cryptographic).
Rows are never deleted. LOCAL-ONLY output; no model, no network.`,
  'council-brief': `brain council-brief [--json]
Phase 6C council brief: what the core found (6A gaps + 6B shortcomings + open demands), what it proposes
(fixed deterministic rule table, one proposal per finding, owner him|max|devhouse|brain), what it costs
(per-proposal estimate + budget-box frame). Read-only. Exit 0 even with gaps/cap warnings (reported data);
1 only if the brief cannot be built (fail closed). LOCAL-ONLY output; no model, no network.`,
  checkpoints: `brain checkpoints [--json] [--cp CPn]
Phase 6D pipeline checkpoints: CP1 intake, CP2 organize, CP3 merge, CP4 heartbeat, CP5 publish.
Read-only: every FAIL is a one-line problem/cause/fix/run signature. Exit 0 all PASS/WARN, 1 any FAIL, 2 usage.`,
  'cross-verify': `brain cross-verify [--json] [--limit N] [--force-refresh <claim-hash>] [--prune]
Phase 6E auto cross-verification ("google it" style): for inbox proposals judged publicly-known
by the classifier, extracts the public claim and checks it against en.wikipedia.org +
api.duckduckgo.com (pinned allowlist, the only outbound hosts). Writes x-verified /
x-verify-src / x-verify-ts / x-verify-conflict frontmatter (guarded, 4 fields only) plus
append-only ledger + cache in .brain/. E2 holds: verification is evidence, never entry —
never writes core/, never validates a proposal. Exit 0 done, 1 run error, 2 usage.`,
  'window-pull': `brain window-pull [--json] [--dry-run] [--limit N] [--force]
Outward window (data-in only): for approved/in-work demands, unknown-zone and queued questions, the SOURCE item
must pass the public-web egress gate; the query is a capitalized-entity whitelist. Tier-1 hosts (pinned allowlist)
pull automatically; Tier-2 hosts (config/window-tiers.json) need a 'scope: window-pull:<host>' approval line.
Results are reduced to claims and staged in inbox/raw/ for intake; every outcome is logged to .brain/window-pulls.jsonl.
--dry-run writes and fetches nothing. --limit caps fetches (default 5, hard max 20). Exit 0 done, 1 error, 2 usage.`,
  'graph-history': `brain graph-history [--json] [--rows] [--at-beat N] [--from-beat N] [--to-beat N] [--capture] [--backfill] [--replay-verified]
Default: summary (first/last beat, rows, births, births per 10 beats). --rows [--from-beat/--to-beat]: raw rows. --at-beat N: snapshot_beat,
birth_beat per id, counts, absent_ids. --capture: append one row for the working-tree portal/graph.json (never commits, never fails the sync).
--backfill: one-time rebuild from the portal/graph.json git history (refuses if rows exist). --replay-verified: beats whose born ids equal a nightly report's merged ids (the portal's Replay gate). Corrupt history: exit 2, names the byte offset. Local-only.`,
  'window-activity': `brain window-activity [--json]
Event stream derived from .brain/window-pulls.jsonl at read time (empty log -> empty list). Read-only.`,
  'screen-ocr': `brain screen-ocr <image.png|jpg|jpeg|webp> [--json] [--from-shot-server]
OCR of a screenshot/image to text via local tesseract (LOCAL-ONLY, zero-dep). Prints the
extracted text; --json adds engine/engine_version/chars/ms/source. --from-shot-server
fetches one frame from the pinned box shot server instead of reading a file — CLI only,
never reachable from intake. Exit 0 ok, 2 on any fail-closed failure.`,
  'skill-admission': `brain skill-admission [--json] (--verify <dir> | --sandbox-run <dir> | --admit <dir> [--token T-..] [--force] | --retire <slug> [--force] | --vote <slug> (--up|--down) --source <src> --ref <ref> | --retest-due | --report)
Skills admission pipeline backend (LOCAL-ONLY, zero-dep): verify a candidate skill, run its declared
sandbox_tests in a net-isolated sandbox with a tree-escape invariant, admit it (script skills need his
sha-bound single-use approval token), retire it, record usage votes, list re-tests due, report lifecycle.
Exit 0 on clean reports/admits, 2 on fail-closed refusals.`,
  'doorbell': `brain doorbell [--json] [--limit N]
Phase 7A JIT doorbell: prints recent doorbell events (kind inbox|push) from the VM-local
event log. Notice-only, read-only (LOCAL-ONLY): this command never emits events and never
touches knowledge/, inbox/, or portal/. The sweep runs via scripts/doorbell-watch.sh.
Exit 0 done, 2 usage.`,
  'sync-dial': `brain sync-dial [--json] [--history [--limit N]]
Sync dial v2 mirror (LOCAL-ONLY, read-only, zero writes): state, step, percent, plain words, pending,
estimate and last run from the live ~/workspace/brain-bridge/sync-status.json (fallback: repo
portal/sync-status.json; the source is labelled). --history summarizes .brain/sync-log.jsonl
(counts by status, last failure, median ok duration and gap; --limit N, integer 1-100, default 10).
--json and --history are mutually exclusive. Malformed log lines are skipped and counted.
Exit 0 done (missing files = "no data yet"), 2 usage.`,
  'super-sync': `brain super-sync [--json] [--dry-run] [--resume RUN_ID] [--skip-merge] [--limit N]
R5 force-sync (LOCAL-ONLY, zero deps, no model calls): ONE press runs S1 gate, S2 estimate, S3 relay-sweep (timeout 90s foreground; SUPER_SYNC_RELAY_TIMEOUT=<N>s overrides for tests),
S4 intake, S5 gates audit (advisory), S6 verdict (fail-closed), S7 approve-plan (advisory), S8 merge (token-gated), S9 post-merge
(sub-errors skip), S10 checkpoints, S11 tag super-sync-<runid>, S12 report. Same input -> same RUN_ID -> second press is an
already-complete NOOP; markers live in .brain/super-sync-markers/<runid>/ and --resume RUN_ID re-enters at the first incomplete step.
--skip-merge stops after S5 (intake-only press: no tag, merge: skipped). --dry-run lists the steps with predicted skips and writes nothing.
The merge step refuses without an approval token (BRAIN_APPROVE_TOKEN in env; see super-merge): merge: refused_no_token, exit 1, resumable.
The orchestrator writes only .brain/super-sync-* and the git tag. Exit 0 ok, 1 abort/refused, 2 usage, 3 lock held.`,
  'super-merge': `brain super-merge [--json] [--dry-run] [--resume RUN_ID] [--limit N] [--approve-token TOKEN]
R5 merge half (LOCAL-ONLY): the same 12-step table as super-sync with the sync-half steps (S3 relay-sweep, S4 intake) skipped.
--approve-token must verify against core/approvals/session-log.md (scope sync-merge) before the merge step runs; without it the run
completes S1-S7 and reports merge: refused_no_token (exit 1, nothing merged, resumable). --limit N caps proposals audited/evaluated
at S5/S6. Exit 0 ok, 1 abort/refused, 2 usage, 3 lock held.`,
  'awake-status': `brain awake-status [--json]
Phase 7C warm-state surface: answers "is the brain awake right now?" by stitching the
seven warm-state signals (box probe, WSL, last tick, last rewire-lite, last relay,
portal freshness, doorbell recent) + daemon liveness into one line / one JSON document.
Read-only (LOCAL-ONLY): never writes anywhere. The box probe is a single SSH connection
with a 25s hard timeout; on failure the status degrades with the last-known watermark.
Exit 0 always — status is data (awake|degraded|down), never an error.`,
  'selfmod-check': `brain selfmod-check [--json] [--branch B] [--base BASE] [--token T-...] [--check-install <spec>]
Phase 7D council-gated self-modification governance (LOCAL-ONLY). The coordinator runs this
before ANY merge of a self-mod branch: refuses unless the branch carries a valid
scope:selfmod-merge approval token bound to the branch's current tree (fail-closed on drift,
same binding discipline as sync-merge). --check-install gates package installs against
config/pinned-packages.json (exact pinned versions only; node builtins + local paths exempt).
Every refusal escalates to the council: one stderr line + one JSONL row in the VM-local
selfmod-guard.log. Exit 0 gate passes, 1 gate refuses, 2 usage.`,
  'local-max-identity': `brain local-max-identity [--json] [--build] [--verify]
LM-1 identity transplant for Local Max (LOCAL-ONLY). Builds the versioned, checksummed,
secret-free identity bundle (SELF.md, SOUL.md, RULEBOOK.md, LESSONS.md, PROMISES.md +
identity-manifest.json) under local-max/identity/v1/ — the identity the box-side Local
Max (LM-3 runtime) boots from. The secret scan runs before ANY write and is fail-closed
(a hit aborts the whole build). Never touches knowledge/, inbox/, or portal/.
Exit 0 built + verified, 1 verify failed or scan hit, 2 usage.`,
  'local-max-runtime': `brain local-max-runtime [--json] [--build] [--verify] [--wake] [--dry-run]
LM-3 runtime loop for Local Max (LOCAL-ONLY). Builds the versioned box-side
wake bundle under local-max/runtime/v1/ (wake.mjs + runtime-manifest.json +
WAKE-PROTOCOL.md): a 30-min cron wake + Phase 7 doorbell early-wake hook on
the box. The wake thinks via his authenticated Windows Claude seat ($0
marginal cost, no raw keys on the box) and acts only through a positive
command allowlist; every wake appends a signed-body receipt. Local Max never
writes canonical memory — proposals only, through the E2 validation gate.
Fail-closed: identity sha mismatch or memory mirror stale >72h refuses the
wake (exit 3); 24-72h runs read-only diagnostics. --wake runs one wake now
(--dry-run: assemble + think, no actions). Never touches knowledge/, inbox/,
or portal/. Exit 0 built + verified (or wake clean), 1 verify/wake error,
2 usage, 3 wake refused by gate.`,
  'local-max-handoff': `brain local-max-handoff [--json] [--build] [--verify]
LM-5a handoff protocol for Local Max independence (LOCAL-ONLY). Builds the
versioned two-body governance bundle under local-max/handoff/v1/
(handoff.json + HANDOFF-PROTOCOL.md): local Max is the default front,
datacenter Max the back-office; five ordered first-match routing rules;
the honesty rule (both are "Max", body disclosed when relevant, neither
claims the other); escalation with 2h ack / 24h batch and 2h interactive
SLAs; fail-closed contradiction detection; mentor duties; independence
milestones M1-M4. Fail-closed: any routing gap, manifest drift, or protocol
tampering fails verify (handoff pins the LM-1/LM-2/LM-3 manifest shas).
Never touches knowledge/, inbox/, or portal/. Exit 0 built + verified,
1 verify error, 2 usage.`,
  'local-max-chat': `brain local-max-chat [--json] [--build] [--verify]
LM-5b textual chat shim for Local Max (LOCAL-ONLY). Builds the box-side
chat bundle under local-max/chat/v1/ (chat.mjs + lib + chat-manifest.json
+ CHAT-GUIDE.md + local-max-chat.cmd): he opens local-max-chat.cmd on the
box, types, and Local Max answers via his own ATTENDED Windows Claude seat
(multi-turn via a capped chat-log). Fail-closed gates: identity sha +
LM-2 memory freshness (24h fresh, 24-72h degraded, >72h refuse); token
budget reduces turns first; chat-log cap 40 FIFO with last-10 anchor;
corrupt log refuses + escalates; facts worth keeping stage validated,
privacy-scanned proposals (never canonical writes). Exit 0 built +
verified, 1 verify error, 2 usage.`,
  'boundary-probe': `brain boundary-probe [--json] [--limit N] [--force] [--dry-run]
KP1 knowledge-boundary probe (MASTER-PLAN Phase 1 "Know Thyself", LOCAL-ONLY).
Asks the box-local qwen2.5:1.5b (Ollama at 127.0.0.1:11434 — the ONLY network
destination allowed) each open question 5 times, clusters the answers by meaning
with a deterministic algorithm, computes discrete semantic entropy, and tags the
question known (H<0.6) | shaky (0.6-1.2) | unknown-zone (H>1.2). Tags append to
.brain/boundary-tags.jsonl (sidecar — the question store is never modified).
unknown-zone questions stage E2 demand proposals in inbox/proposals/
(status proposed; the autogate decides). Fail-closed: model absent -> exit 0
skipped, zero writes; mid-run sample failure or corrupt state -> exit 2, zero
writes. Exit 0 ok/skipped, 1 usage, 2 refused.`,
  'calibration': `brain calibration [--json] [--track] [--resolve] [--report]
KP2 confidence calibration (MASTER-PLAN Phase 1 "Know Thyself", LOCAL-ONLY).
Pure arithmetic: every confidence score becomes a prediction
(.brain/calibration-predictions.jsonl); each resolves against a deterministic
external outcome — contradicted fact -> 0, confirmed fact -> 1, answered
question -> 1, expired question -> 0 (.brain/calibration-outcomes.jsonl).
Hit-rate per 0.10 confidence bin -> correction curve + ECE metric
(.brain/calibration.json). Raw confidence is never modified; corrections live
only in the curve. Fail-closed: corrupt state -> exit 2, zero writes. Default
runs track+resolve+report and exits with the worst step code. Exit 0 ok,
1 usage, 2 refused.`,
  'verdict-ledger': `brain verdict-ledger [--json] [--evaluate] [--report] [--limit N] [--now ISO]
KP3 verdict ledger (MASTER-PLAN Phase 1 "Know Thyself", LOCAL-ONLY).
Deterministic external evaluator for inbox/proposals/*.md: R-1 duplicate,
R-2 staleness (>30d), R-3 contradiction (F-id token intersection with
UNACCEPTABLE lines in .brain/heartbeat/requirements.md), R-4 corroboration
(>=2 sightings of the same subject within 7d), R-5 insufficient evidence;
default needs-more. Every verdict gets a 1-2 sentence templated reflection ->
.brain/verdict-ledger.jsonl (Reflexion-style episodic memory; the evaluator
never reads reflection text). Read-only by default; --evaluate appends.
Exit 0 ok, 1 usage, 2 refused/corrupt.`,
  'self-refine': `brain self-refine [--json] [--proposal <file>] [--all] [--limit N] [--dry-run] [--now ISO]
Phase-3 system 1 of 3 (MASTER-PLAN "Judge Thyself", LOCAL-ONLY). Fresh-context
self-refinement for inbox proposals (status proposed|pending only): the box-local
qwen2.5:1.5b (Ollama 127.0.0.1:11434 — the ONLY network destination allowed)
critiques the proposal seeing only the proposal + constitution + cited subgraph
(never the reasoning that produced it), then revises exactly once. The critique
must cite [constitution ARTICLE N] and/or [graph F-XXXX] — hallucinated cites
refuse the pass (CRITIQUE_UNCITED). A deterministic winner pick (verdict-ledger's
R-1..R-5 rules on both texts under one evidence snapshot) chooses original or
refined; the original wins all ties and inherits duplicates (R-1). Original
proposal files are NEVER modified; bundles append under .brain/self-refine/.
Fail-closed: model absent -> exit 0 skipped, zero writes; mid-run failure ->
exit 2, zero writes for that proposal. Exit 0 ok/skipped, 1 usage, 2 refused/failed.`,
  'atomic-split': `${ATOMIC_SPLIT_USAGE}
Part-3 item 3 of 6 (LOCAL-ONLY, read-only, no model/network). --split prints the atomic claims of each FILE (dry-run); --check prints
clash pairs per claim against the active merged facts (NEGATION-SWAP, NUMBER-CLASH; both orders). --json prints one JSON line per file.
At intake the same splitter runs before the write-gate: one proposal per claim, \`replaces: F-...\` on a clash (merge applies it only
after his validation). ATOMIC_SPLIT=0 disables the intake hook for the run (other values exit 2). No flags: usage, exit 0.
Exit 0 ok, 1 a file had no parseable claims (SPLIT_EMPTY), 2 usage / unreadable file.`,
  'promotion-gate': `${PROMOTION_GATE_USAGE}
Part-3 item 5 of 6 (LOCAL-ONLY). Gate for build-graph's 0.8 direct-core-link rule; criteria in fixed order G2, G1, G3. --check prints one
verdict; --audit lists every fact at gravity >=0.8 (--strict ignores the deploy-time grandfather set). Appends .brain/promotion-gate.jsonl.
PROMOTION_GATE=0 skips the gate in build-graph (other values exit 2). Exit 0 verdict computed, 2 read failure / corrupt store / usage.`,
  'mistake-bank': `${MISTAKE_BANK_USAGE}
Part-3 item 4 of 6 (LOCAL-ONLY, advisory-only). Append-only .brain/reasoning-mistakes.jsonl. --log FILE validates a manual row (schema minus
id/ts/dedup_key; FILE=- reads stdin) and appends it; --ingest maps prediction misses, R-3 reject->accept verdict flips and self-refine
critic wins (dedup by dedup_key); --list/--report read; --consult F-NNNN prints promotion warnings (read-only, no decision).
Corrupt store -> MISTAKE_STORE_CORRUPT, exit 2, zero writes. No flags: usage, exit 0. Exit 0 ok, 2 usage / schema failure / corrupt.`,
  'write-gate': WRITE_GATE_USAGE + `
Hooks: process-intake stages gated proposals (frontmatter \`gate: write-gate/v1 ...\`); \`brain merge\` and\n\`brain merge-proposals\` refuse ungated fact proposals staged on/after ${WRITE_GATE_EPOCH} (MERGE_UNGATED; file stays in place).\nBoth accept --no-gate; WRITE_GATE=0 in env always wins.`,
  'awareness-benchmark': `brain awareness-benchmark [--json] [--report] [--record]
Phase-3 system 3 of 3 (MASTER-PLAN "Judge Thyself", LOCAL-ONLY). The Awareness
Benchmark extension: measures 5 metacognition metrics and compares each to the
previous recorded snapshot, direction-aware — eval_recall (floor 35/38, 0 false
memories), calibration_ece (KP2), seeded_contradiction_find_rate (verdict R-3
primary, surprise-v2 secondary, fixed PRNG seed 42, throwaway fixture),
self_critique_precision (deterministic-evaluator-judged bundles),
prediction_accuracy (resolved predictions only). Composite verdict pass | worse |
baseline enforces the plan's measurement rule: strictly-better-or-equal on every
existing metric. --record appends the snapshot row to
.brain/awareness-benchmark.jsonl (append-only). Metric 6 (weight 0): language_score from
\`brain language-gym --score --seed 42\`, floor in .brain/benchmark-floors.jsonl, score < floor =>
LANGUAGE_REGRESSION exit 2 before the composite; missing floor on a non-first run => FLOOR_UNINITIALIZED exit 2.
Exit 0 ok, 1 usage, 2 WORSE | LANGUAGE_REGRESSION | FLOOR_UNINITIALIZED.`,
  'language-gym': LANGUAGE_GYM_USAGE,
  'gold-promote': GOLD_PROMOTE_USAGE,
  'lookup': `brain lookup "query" [--top N] [--json] [--no-rerank] [--rerank-top M] [--fusion rrf]
Part-3 item 1 of 6, scene 2 (LOCAL-ONLY). Fused retrieval over the fact corpus:
keyword hits (fts) + semantic cosine hits, fused by reciprocal rank fusion (k=60),
then the fused top M (default 10) is rescored by an LLM pointwise reranker
(cross-encoder substitute): box-local qwen2.5:1.5b via Ollama, loopback-only.
Reranked rows come first (by rerank score), unreranked rows after (by fusion score);
scores are not comparable across the two groups. --no-rerank returns pure fusion order.
Writes nothing. Fail-closed (exit 2): RERANK_REMOTE_REFUSED, INDEX_CORRUPT,
EMBED_REMOTE_REFUSED. Fail-open (exit 0, stderr warning): RERANK_UNAVAILABLE,
SEMANTIC_INDEX_EMPTY, SEMANTIC_UNAVAILABLE, NO_CANDIDATES. Exit 1 on usage.`,
  'semantic': `brain semantic [--index|--query TEXT|--compare] [--model tuned|base|auto|NAME] [--top N] [--json] [--force] [--limit N] [--rebuild] [--verbose]
Echo path: BRAIN_EMBED_MODEL=tuned|base|auto (default auto; auto fails open to base + stderr
warning + .brain/model-fallback.jsonl audit row). --compare (read-only) runs the hash-pinned
fixture test/fixtures/echo-compare-queries.jsonl through BOTH models and prints a
tuned-wins|base-wins|tie verdict (COMPARE_FIXTURE_CORRUPT / fixture n<12 -> exit 1).
Part-3 item 1 of 6 (MASTER-PLAN "Local Semantic Retrieval", LOCAL-ONLY). Scene 1:
embedding index + cosine top-k over the fact corpus, powered by the box-local
all-MiniLM-L6-v2 via Ollama (loopback-only — his fact texts never leave the box).
--index embeds the corpus incrementally (text_sha256) into .brain/embeddings.jsonl
(atomic tmp+rename; prune drops removed facts; --force re-embeds all; --rebuild
skips loading a corrupt index; --limit N embeds the first N facts, testing aid).
--query embeds the text and returns cosine top-k (score desc, id asc tie-break).
The legacy keyword path (ppr-retrieval/search.mjs) is untouched — fallback stays.
Fail-closed named codes, zero writes: EMBED_REMOTE_REFUSED (non-loopback
OLLAMA_URL), MODEL_NOT_FOUND / MODEL_OFFLINE / MODEL_TIMEOUT, EMBED_CORRUPT,
INDEX_CORRUPT, INDEX_EMPTY, SEM_INPUT_CORRUPT, USAGE.
Exit 0 ok, 1 usage, 2 fail-closed.`,
  'rationale-bank': `brain rationale-bank [--capture] [--promote] [--mine] [--propose-prompt] [--activate vN] [--verify-bank] [--list-versions] [--report] [--json] [--limit N] [--dry-run] [--now ISO]
Phase-3 system 2 of 3 (MASTER-PLAN "Judge Thyself", LOCAL-ONLY). STaR-lite
gold-rationale loop: --capture writes raise-time pending rationale rows for
open questions/demands; --promote banks them as GOLD when the external signal
fires (question answered / demand acquired) — two-phase, any SOURCE_DRIFT
aborts the whole run with zero writes; --mine has the box-local qwen2.5:1.5b
(Ollama 127.0.0.1:11434 — the ONLY network destination allowed) generate
rationales for open items with the ACTIVE prompt version and logs a
deterministic pattern-fit vs gold stats (ADVISORY ONLY — never gates
anything); --propose-prompt has the thinker draft prompts/rationale.v(N+1).md
from gold stats behind deterministic gates (safety section verbatim, required
sections, PATTERNS: mandate, injection scan); --activate vN moves the pointer
(manual, reversible); --verify-bank audits gold source_sha (read-only).
Egress-asserted before every thinker call (sensitive tiers refused). Original
question/demand rows are NEVER modified. Exit 0 ok/skipped, 1 usage, 2 refused/failed.`,
  'emotional-weight': `brain emotional-weight [--json] [--seed] [--assign] [--report] [--verify]
KP5 emotional-weight axis (MASTER-PLAN Phase 1 "Know Thyself", LOCAL-ONLY).
Distinct emotional weights for deeply personal facts (mummy 1.0 irreplaceable,
primary anchor 1.0 grounding, secondary anchor 0.9 mission) — seeded from the ratified constitution
only, locked rows. A separate axis from confidence (KP2); additive field that
never overrides confidence. --seed writes the v1 registry (refuses if present);
--report (default) shows axis coverage; --assign
stages E2 annotation proposals in inbox/proposals/ (knowledge/ is never
written); --verify asserts registry integrity + proposal weight consistency.
Exit 0 ok, 1 usage, 2 refused/corrupt.`,
  'surprise-v2': `brain surprise-v2 [--json] [--score] [--anomalies] [--limit N]
Phase-2 information-gain ranking (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
Scores open demand proposals two ways: legacy (authoritative gravity rank,
reproduced per-fact-floor-then-max) and v2 (experimental = (contradiction
severity x node centrality) + novelty, components normalized independently).
--score (default) writes .brain/surprise-scores.jsonl and prints the ranked
table (legacy desc, v2 beside). --anomalies runs SEKA-lite 2-hop path-pattern
anomaly detection on new/changed relation edges, appends
.brain/seka-anomalies.jsonl and stages E2 proposals (kind seka-anomaly).
Zero writes to knowledge/, core/, portal/, or the demand store.
Exit 0 ok, 1 usage, 2 refused/corrupt.`,
  'curiosity': `brain curiosity [--json] [--predict] [--record] [--steer] [--window YYYY-MM-DD]
Phase-2 intrinsic-reward bookkeeper (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
Per knowledge domain: --predict scores predicted focus (open-demand tension +
unresolved SEKA anomalies + unknown-zone items) and snapshots the stores;
--record closes the window with actual focus + allocation error per domain,
normalized against the prediction denominators; --steer ranks domains by
allocation error (advisory only — nothing consumes it yet, weight 0).
Writes ONLY .brain/curiosity-ledger.jsonl + .brain/curiosity-state.json.
Exit 0 ok, 1 usage or success-with-warnings, 2 refused/corrupt.`,
  'curiosity-harness': `brain curiosity-harness [--json] [--evaluate] [--report] [--windows N] [--seed N]
Phase-2 acceptance gate (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
Replays closed curiosity windows and scores two focus strategies against
reality: (a) the ledger's own steering — "next beat, focus the domain with
the highest allocation error" (--steer's exact comparator); (b) a seeded
uniform random domain pick. The strategy whose picked domain captured more
actual focus wins the window. --evaluate appends idempotent comparison rows;
--report aggregates: windows_evaluated, means, win_rate, gate verdict
(BEATS_RANDOM iff windows>=10 AND span>=14 days AND mean_ledger>mean_random
AND win_rate>0.5; DOES_NOT_BEAT iff the window count/span gate is met but
the bar is missed; INSUFFICIENT_DATA otherwise). Advisory only — nothing
consumes the verdict yet (curiosity weight 0 until the review phase ratifies it).
Reads .brain/curiosity-ledger.jsonl (never writes it); writes ONLY
.brain/curiosity-harness.jsonl (append-only). No model calls, no network.
Exit 0 ok, 1 success-with-warnings, 2 refused/corrupt.`,
  'prediction': `brain prediction [--json] [--generate] [--resolve] [--force] [--report] [--limit N]
Phase-2 multi-version prediction track (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
--generate writes 2-3 scenario rows per key node (baseline/favorable/adverse;
personal-tier -> continuation only) with contributing factors, weights, confidence
per factor, and time horizon. Predictions live in a prediction/ namespace and are
NEVER merged as facts and NEVER staged as proposals. --resolve scores scenarios
against deterministic ground truth (hit/miss/expired); expired never enters
accuracy; misses append to .brain/prediction-mistakes.jsonl. --report (default)
prints hit-rate, Brier scores, and an ASCII calibration table.
Writes ONLY .brain/predictions.jsonl + .brain/prediction-mistakes.jsonl.
Exit 0 ok, 1 usage, 2 refused/corrupt.`,
  'local-max-memory': `brain local-max-memory [--json] [--build] [--verify]
LM-2 memory graft for Local Max (LOCAL-ONLY). Builds the versioned, checksummed,
freshness-enforced read mirror of canonical memory (~/MEMORY.md, dated logs,
people/, groups/, journal/) under local-max/memory/v1/ — what the box-side Local
Max (LM-3 runtime) reads. Single-writer discipline: datacenter-Max owns canonical
memory; local Max is proposal-writer only (stages signed proposals to
inbox/proposals/, merged through the E2 validation gate). Stale mirrors refuse
reads (24h fresh, 24–72h degraded, >72h refuse); ownership.json cross-references
LM-1's identity manifest. The secret scan (calibrated on the real corpus) is
fail-closed before ANY write. Never touches knowledge/, inbox/, or portal/.
Exit 0 built + verified, 1 verify failed or scan hit, 2 usage.`,
  'quarantine-pending': `brain quarantine-pending [--json]
The nightly's pre-staging secret gate (Wave 6c). Pending inbox/*.md proposals holding a secret move to inbox/quarantine/ (redacted
copy); untracked reports/*.md holding one are redacted in place. Returns { quarantined: [{ file, dest, reason, tracked, kind }] };
exit 0 whenever the pass ran, even if it moved files. Cannot help a secret already tracked and pushed (SYNC.md section 6).`,
  doctor: `brain doctor [--deep] [--fast] [--quarantine] [--install-hook] [--json]
Exit 0 clean, 1 problems. Rejects fact lines that break schema/fact.v1.md–fact.v3.md (malformed, missing key,
stated without ev, unknown status, dangling superseded_by, one-way contests) and flags secrets.
--quarantine moves pending inbox/ files holding a secret to inbox/quarantine/ (redacted copy); the nightly uses
"brain quarantine-pending" instead (narrower: inbox + untracked reports, exit 0 on success).
--deep checks every F-ID line since the baseline came from "auto: brain merge".
--fast skips slow/judgment checks. --install-hook adds a pre-commit hook.

Examples:
  brain doctor
  brain doctor --deep --json`,
  cleanup: `brain cleanup --report [--out <file>] [--json]
Writes .brain/cleanup-report.md: long supersede chains, stale inbox, stale facts,
oversize pages, near-duplicates. Never deletes anything.`,
  'search-fts': `brain search-fts <query> [--tier hot|index|fts] [--as-of D] [--world-as-of D] [--all] [--json]
FTS5 search (scripts/search.mjs). Escalates hot -> index -> fts; auto-refreshes a stale index.
No hits prints "Unrecorded". \`brain search-fts --reindex [--full]\` rebuilds .brain/brain.db.`,
  eval: `brain eval [--json]
Runs eval/questions.jsonl (fixed recall questions with known answers) against L0 and the
index read path. Exit 1 on any failure. Run after every format or index change.`,
  core: `brain core <status|check|stage|reject|sweep|promote|verify-token|lock-constitution|feed> [options]
Delegates to scripts/core.mjs (same BRAIN_ROOT). Nothing reaches core/facts.jsonl except through
\`promote\`, which is refused unless the token matches a line in core/approvals/session-log.md.
Run \`brain core help\` for the subcommand list; exit codes pass through (0 ok · 1 problem · 2 usage · 3 lock held).`,
  migrate: 'brain migrate\nStub: schema 1 is current.',
};
function cmdSearchFts(argv) { // FTS5 retrieval lives in scripts/search.mjs; same BRAIN_ROOT
  const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'search.mjs'), ...argv], { stdio: 'inherit', env: { ...process.env, BRAIN_ROOT: ROOT } });
  if (r.status) die(r.status, 'search.mjs failed');
}
function cmdCore(argv) { // core capsule lives in scripts/core.mjs; it prints its own errors and exit codes
  const r = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), 'core.mjs'), ...argv], { stdio: 'inherit', env: { ...process.env, BRAIN_ROOT: ROOT } });
  process.exitCode = r.status ?? 1;
}
const COMMANDS = { read: cmdRead, search: cmdSearch, 'search-fts': cmdSearchFts, core: cmdCore, propose: cmdPropose, merge: cmdMerge, 'merge-proposals': cmdMergeProposals, status: cmdStatus, nodes: cmdNodes, demands: cmdDemands, questions: cmdQuestions, ledger: cmdLedger, shortcomings: cmdShortcomings, 'council-brief': cmdCouncilBrief, checkpoints: cmdCheckpoints, 'cross-verify': cmdCrossVerify, 'window-pull': cmdWindowPull, 'window-activity': cmdWindowActivity, 'screen-ocr': cmdScreenOcr, 'graph-history': cmdGraphHistory, 'skill-admission': cmdSkillAdmission, doorbell: cmdDoorbell, 'sync-dial': cmdSyncDial, 'super-sync': cmdSuperSync, 'super-merge': cmdSuperMerge, 'awake-status': cmdAwakeStatus, 'selfmod-check': cmdSelfmodCheck, 'local-max-identity': cmdLocalMaxIdentity, 'local-max-memory': cmdLocalMaxMemory, 'local-max-runtime': cmdLocalMaxRuntime, 'local-max-handoff': cmdLocalMaxHandoff, 'local-max-chat': cmdLocalMaxChat, 'boundary-probe': cmdBoundaryProbe, 'calibration': cmdCalibration, 'verdict-ledger': cmdVerdict, 'emotional-weight': cmdEmotionalWeight, 'surprise-v2': cmdSurpriseV2, 'curiosity': cmdCuriosity, 'curiosity-harness': cmdCuriosityHarness, prediction: cmdPrediction, 'self-refine': cmdSelfRefine, 'rationale-bank': cmdRationaleBank, 'awareness-benchmark': cmdAwarenessBenchmark, 'language-gym': cmdLanguageGym, 'gold-promote': cmdGoldPromote, 'write-gate': cmdWriteGate, 'atomic-split': cmdAtomicSplit, 'mistake-bank': cmdMistakeBank, 'promotion-gate': cmdPromotionGate, semantic: cmdSemantic, lookup: cmdLookup, doctor: cmdDoctor, 'quarantine-pending': cmdQuarantinePending, cleanup: cmdCleanup, eval: cmdEval, migrate: cmdMigrate };

function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { console.log(HELP._); return cmd ? 0 : 2; }
  if (!COMMANDS[cmd]) { console.error(`unknown command "${cmd}"\n\n${HELP._}`); return 2; }
  if (rest.includes('--help')) { console.log(HELP[cmd]); return 0; }
  const fail = (e) => {
    releaseLock();
    if (e instanceof Exit) { console.error(`brain ${cmd}: ${e.message}`); return e.code; }
    throw e;
  };
  try {
    const r = COMMANDS[cmd](rest);
    if (r && typeof r.then === 'function') return r.then(() => process.exitCode || 0, fail); // only cmdDemands (5C auto-approve) is async
    return process.exitCode || 0;
  } catch (e) {
    return fail(e);
  }
}
process.on('exit', releaseLock);
const rc = main(process.argv.slice(2));
if (rc && typeof rc.then === 'function') rc.then((c) => { process.exitCode = c; }); else process.exitCode = rc;
