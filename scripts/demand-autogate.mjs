// demand-autogate — Phase 5C auto-gate enforcement (R8/E4): the governance switch (default OFF) + the deterministic gate.
// Zero deps, deterministic, NO model calls, NO network. The 5C path is SEPARATE from approveDemand (token path untouched).
// Auto-approval needs ALL of: gate enabled (witnessed), general class + asks_him=false, valid schema, per-item cost ceiling, golden eval pass.
// CRASH SAFETY: enabling consumes the governance token FIRST, then writes the lock. A crash between the two leaves the gate OFF
// with the token burned (fail-safe: re-issue a token), never an enabled gate without a consumed token.
// ONE-WAY IMPORTS: this module imports NOTHING from demands.mjs (demands -> here only); validateDemand is injected by the caller.
import { readFileSync, existsSync, mkdirSync, appendFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tokenOf } from './core.mjs';
import { classify, CLASS_ORDER } from './classify.mjs';
import { estimateWork, committedCents, PER_DEMAND_BUDGET_USD, TOTAL_DEMAND_COMMITTED_USD } from './demand-budget.mjs';

export const DEFAULT_AUTOGATE_CEILING_USD = 0.10; // code only (5B precedent); the lock carries no cost knob
export const EVAL_PASS_FLOOR = 35;
export const EVAL_TOTAL_FLOOR = 38;
export const EVAL_FAIL_MAX = 3;
export const EVAL_NAMED_FAILURES = ['Q20', 'Q21', 'Q28']; // grandfathered eval ids
const LOCK_VERSION = '0.1.0';
const MOST_SENSITIVE = CLASS_ORDER[CLASS_ORDER.length - 1];
const LOCK_KEYS = ['enabled', 'version', 'set_at', 'set_by'];
const HEX64 = /^[0-9a-f]{64}$/;
const AG_RE = /^APPROVAL (\S+) \| scope:demand-autogate \| session:(\S+) \| said:"(.+)"$/;
const ANY_RE = /^APPROVAL (\S+) \| scope:(\S+) \|/;

const sha = (t) => createHash('sha256').update(t).digest('hex');
const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const lockPath = (root) => join(root, 'core', 'demand-autogate.lock.json');
const consumedPath = (root) => join(root, '.brain', 'demand-autogate-tokens-consumed.jsonl');
const sessionLogPath = (root) => join(root, 'core', 'approvals', 'session-log.md');
const refused = (code, reason) => ({ ok: false, code, reason });
const isoOk = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));

// ---------- lock ----------
// D10 (fail-closed): no unknown keys; enabled boolean; version string; set_at/set_by required only when enabled.
function validateLock(l) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return false;
  if (Object.keys(l).some((k) => !LOCK_KEYS.includes(k))) return false;
  if (typeof l.enabled !== 'boolean' || typeof l.version !== 'string') return false;
  if (l.enabled) return isoOk(l.set_at) && typeof l.set_by === 'string' && HEX64.test(l.set_by);
  if ('set_at' in l && !isoOk(l.set_at)) return false;
  if ('set_by' in l && !(l.set_by === '' || (typeof l.set_by === 'string' && HEX64.test(l.set_by)))) return false;
  return true;
}

// Fail-closed (mirrors demands.mjs readConsumed): one bad line refuses everything. Returns null when corrupt.
function readConsumedGate(root) {
  const p = consumedPath(root);
  if (!existsSync(p)) return [];
  const out = [];
  for (const l of readFileSync(p, 'utf8').split('\n').filter((x) => x.trim())) {
    let r;
    try { r = JSON.parse(l); } catch { return null; }
    if (!r || typeof r.token !== 'string') return null;
    out.push(r);
  }
  return out;
}

const readSessionLines = (root) => {
  const p = sessionLogPath(root);
  if (!existsSync(p)) return null;
  try { return readFileSync(p, 'utf8').split('\n').map((l) => l.trim()); } catch { return null; }
};

// enabled:true ONLY for a valid enabled lock whose set_by is a consumed token AND matches a scope:demand-autogate line.
// A hand-edited {enabled:true} with no witnessed token reads as OFF.
export function readAutogate(root) {
  const p = lockPath(root);
  const present = existsSync(p);
  if (!present) return { enabled: false, valid: false, present: false };
  let lock;
  try { lock = JSON.parse(readFileSync(p, 'utf8')); } catch { return { enabled: false, valid: false, present: true }; }
  if (!validateLock(lock)) return { enabled: false, valid: false, present: true };
  const base = { enabled: false, valid: true, present: true, set_at: lock.set_at, set_by: lock.set_by };
  if (!lock.enabled) return base;
  const consumed = readConsumedGate(root);
  if (!consumed || !consumed.some((c) => c.token === lock.set_by)) return base;
  const lines = readSessionLines(root);
  if (!lines) return base;
  const witnessed = lines.some((l) => AG_RE.test(l) && sha(l) === lock.set_by);
  return witnessed ? { ...base, enabled: true } : base;
}

function writeLock(root, lock) {
  const p = lockPath(root);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(lock) + '\n');
  renameSync(tmp, p);
}

// The governance switch. Disabling needs no token (fail-safe direction); enabling needs his witnessed scope:demand-autogate token.
export function setAutogate({ root, enabled, token }) {
  if (enabled !== true && enabled !== false) return refused('BAD_ARG', 'enabled must be the boolean true or false');
  if (enabled === false) {
    const cur = readAutogate(root);
    if (cur.present && cur.valid && !cur.enabled && !readRawEnabled(root)) return { ok: true, already: true, enabled: false, reason: 'already disabled' };
    if (!cur.present) return { ok: true, already: true, enabled: false, reason: 'already disabled' };
    const repaired = !cur.valid;
    writeLock(root, { enabled: false, version: LOCK_VERSION, set_at: nowDate().toISOString(), set_by: '' });
    return { ok: true, already: false, enabled: false, repaired };
  }
  if (!token) return refused('GOVERNANCE_TOKEN_REQUIRED', 'enabling the auto-gate needs --token (his scope:demand-autogate approval)');
  const lines = readSessionLines(root);
  if (!lines) return refused('SESSION_LOG_MISSING', 'core/approvals/session-log.md is missing or unreadable');
  const line = lines.find((l) => ANY_RE.test(l) && tokenOf(l) === token);
  if (!line) return refused('TOKEN_UNKNOWN', 'token does not match any line in core/approvals/session-log.md');
  const m = AG_RE.exec(line);
  if (!m) return refused('TOKEN_SCOPE', `token is not a well-formed scope:demand-autogate line (scope is ${ANY_RE.exec(line)[2]})`);
  const consumed = readConsumedGate(root);
  if (!consumed) return refused('CONSUMED_LEDGER_CORRUPT', '.brain/demand-autogate-tokens-consumed.jsonl is corrupt; refusing rather than skipping lines');
  const full = sha(line);
  if (consumed.some((c) => c.token === full)) return refused('TOKEN_REPLAY', 'token already consumed (replay refused)');
  // consume FIRST: a crash before the lock write leaves the gate OFF with a burned token
  const at = nowDate().toISOString();
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(consumedPath(root), JSON.stringify({ token: full, id: 'autogate', scope: 'demand-autogate', session: m[2], at }) + '\n');
  writeLock(root, { enabled: true, version: LOCK_VERSION, set_at: at, set_by: full });
  return { ok: true, enabled: true };
}

// true when the lock file parses and claims enabled (even unwitnessed): disabling such a lock must rewrite it, not report "already"
function readRawEnabled(root) {
  try { return JSON.parse(readFileSync(lockPath(root), 'utf8'))?.enabled === true; } catch { return true; }
}

// ---------- eval (child-process boundary; eval-v0.mjs calls process.exit on load so it is never imported) ----------
export function realEvalCheck(root) {
  const bad = { pass: -1, total: -1, falseMemories: -1, failingIds: [] };
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'eval-v0.mjs')], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 1 << 24 });
  if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) return bad;
  const out = r.stdout || '';
  const m = /eval-v0: (\d+)\/(\d+) passed, false memories: (\d+)/.exec(out);
  if (!m) return bad;
  const failingIds = [...out.matchAll(/^FAIL (\S+)/gm)].map((x) => x[1]);
  return { pass: Number(m[1]), total: Number(m[2]), falseMemories: Number(m[3]), failingIds };
}

// ---------- the gate ----------
// user_tag carries the STORED class (assertDemandEgress precedent): classify() alone defaults everything to `personal`, so the
// recompute can only RAISE the class via keywords, never lower it below what is stored.
function classifyFailClosed({ statement, rationale, stored }) {
  try {
    const c = classify({ text: `${statement}\n${rationale}`, user_tag: stored })?.class;
    return CLASS_ORDER.includes(c) ? c : MOST_SENSITIVE;
  } catch { return MOST_SENSITIVE; }
}

// Order: GATE_OFF -> GATE_PERSONAL -> GATE_SCHEMA -> GATE_COST -> GATE_EVAL (process spawn last). First failure wins.
export async function checkAutoApprove({ root, demand, rows, validate, evalCheck, estimate }) {
  if (!readAutogate(root).enabled) return refused('GATE_OFF', 'auto-gate is disabled (default); enable needs his scope:demand-autogate token');
  if (!demand || demand.asks_him !== false) return refused('GATE_PERSONAL', 'demand asks him (asks_him is not false); personal items always route to him');
  const recomputed = classifyFailClosed({ statement: demand.statement, rationale: demand.rationale, stored: demand.class });
  if (demand.class !== 'general') return refused('GATE_PERSONAL', `stored class is ${demand.class}, not general; personal facts about him always route to him`);
  if (recomputed !== 'general') return refused('GATE_PERSONAL', `recomputed class is ${recomputed}, not general; personal facts about him always route to him`);
  if (typeof validate !== 'function') return refused('GATE_SCHEMA', 'no validator supplied; refusing (fail-closed)');
  if (!validate(demand)?.ok) return refused('GATE_SCHEMA', 'demand row fails schema validation');
  if (!Array.isArray(rows)) return refused('GATE_COMMITTED', 'store rows not supplied; refusing (fail-closed)');

  let est;
  try { est = (estimate || (() => estimateWork({ rows, id: demand.id, text: demand.statement })))(); } catch { est = null; }
  const estUsd = est?.est_usd;
  if (typeof estUsd !== 'number' || !Number.isFinite(estUsd) || estUsd < 0) return refused('GATE_COST', 'cost estimate missing or not finite');
  if (Math.ceil(Math.round(estUsd * 1e4) / 100) > Math.round(DEFAULT_AUTOGATE_CEILING_USD * 100)) return refused('GATE_COST', `estimated $${estUsd.toFixed(4)} exceeds the $${DEFAULT_AUTOGATE_CEILING_USD.toFixed(2)} auto-gate ceiling`);
  if (Math.round(demand.budget_usd * 100) > Math.round(PER_DEMAND_BUDGET_USD * 100)) return refused('DEMAND_CAP_PER_ITEM', `${demand.id} budget $${demand.budget_usd.toFixed(2)} exceeds the $${PER_DEMAND_BUDGET_USD.toFixed(2)} per-demand cap`);
  const after = rows.map((r) => (r.id === demand.id ? { ...r, status: 'approved' } : r));
  if (committedCents(after) > Math.round(TOTAL_DEMAND_COMMITTED_USD * 100)) return refused('GATE_COMMITTED', `approving ${demand.id} would push committed spend past the $${TOTAL_DEMAND_COMMITTED_USD.toFixed(2)} cap`);

  let ev;
  try { ev = await (evalCheck || (() => realEvalCheck(root)))(); } catch { return refused('GATE_EVAL', 'eval check threw; refusing (fail-closed)'); }
  const { pass, total, falseMemories } = ev || {};
  const failingIds = Array.isArray(ev?.failingIds) ? ev.failingIds : ev?.failingIds === undefined ? [] : null;
  if (![pass, total, falseMemories].every(Number.isInteger) || pass < 0 || pass > total || falseMemories < 0 || !failingIds) return refused('GATE_EVAL', 'eval result malformed; refusing (fail-closed)');
  if (falseMemories !== 0) return refused('GATE_EVAL', `eval reports ${falseMemories} false memories (gate: 0)`);
  if (pass < EVAL_PASS_FLOOR || total < EVAL_TOTAL_FLOOR || total - pass > EVAL_FAIL_MAX) return refused('GATE_EVAL', `eval ${pass}/${total} below the floor (${EVAL_PASS_FLOOR}/${EVAL_TOTAL_FLOOR}, at most ${EVAL_FAIL_MAX} failing)`);
  const stray = failingIds.filter((id) => !EVAL_NAMED_FAILURES.includes(id));
  if (stray.length) return refused('GATE_EVAL', `eval failing outside the named grandfathered set: ${stray.join(',')}`);
  return { ok: true, eval: { pass, total, falseMemories, failingIds }, est_usd: estUsd, ceiling_usd: DEFAULT_AUTOGATE_CEILING_USD };
}
