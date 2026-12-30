// demands — Phase 5A demand store: core/demands.jsonl, lifecycle, approval tokens. Zero deps, deterministic, NO model calls, NO network.
// INVARIANTS: (1) rows are never deleted — reject/demote set status=demoted and append history; (2) approval is token-only
// (scope:demand-approve, bound to demand id + statement sha256, single use); the auto-approve path (5C) is SEPARATE and runs ONLY when the governance
// gate is enabled — see demand-autogate.mjs; approveDemand is untouched
// (3) every function takes {root}; nothing pins the real repo; (4) refusals are returned as {ok:false, code, reason} and
// leave no partial state; (5) ledger rows carry ids + FIXED notes only, never demand text; (6) caps/budget enforcement lives in demand-budget.mjs (pure) + recordSpend below (5B);
// the acquired-skill registry lives in skill-registry.mjs (5D; one-way import, never the reverse); the 5E question-funnel
// derivation lives here (an asks_him demand derives one linked question row via question-store.mjs, §3 below) — the
// question store, lifecycle, CLI and sweep live in the new 5E modules, never here.
// PRIVACY: demand statement/rationale must never reach a model/API sink without assertDemandEgress() first (fails closed).
// core.mjs's LINE_RE / loadApprovals / verifyToken are NOT used (they are scope-closed); only the pure tokenOf is reused.
import { readFileSync, existsSync, mkdirSync, appendFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { tokenOf } from './core.mjs';
import { classify, assertEgressAllowed, CLASS_ORDER } from './classify.mjs';
import { appendNodeLedger } from './node-lifecycle.mjs';
import { acquireLock } from './node-observer-state.mjs';
import { checkAddGuards, spentThisMonthCents, appendDemandLedger, LedgerCorrupt, PER_DEMAND_BUDGET_USD, MONTHLY_DEMAND_SPEND_USD } from './demand-budget.mjs';
import { readAutogate, checkAutoApprove, DEFAULT_AUTOGATE_CEILING_USD } from './demand-autogate.mjs';
import { registerSkill, closeSkillWindow, locateSkillFile } from './skill-registry.mjs';
import { prepareQuestion, writeQuestions, questionCounterPath, questionLockPath, QuestionStoreError } from './question-store.mjs';

export const KINDS = ['skill', 'method', 'research', 'money', 'opportunity', 'technique', 'brainstorm'];
export const STATUSES = ['proposed', 'approved', 'in-work', 'acquired', 'demoted'];
export const SOURCES = ['max', 'devhouse', 'core'];
export const MOST_SENSITIVE = CLASS_ORDER[CLASS_ORDER.length - 1];
const NOTE_MAX = 120;
const ROW_KEYS = ['id', 'kind', 'statement', 'rationale', 'ev', 'class', 'asks_him', 'budget_usd', 'spent_usd', 'status', 'source', 'created_at', 'history'];
const ID_RE = /^D-\d{4,}$/;
const EV_RE = /^\.?[A-Za-z0-9][A-Za-z0-9._/#:-]{0,199}$/; // ids and page paths only, never fact text; one optional leading dot so .brain/ artefact paths are valid pointers (Phase D d3)
const ISO_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
// own strict anchored line (node-merge precedent): demand-approve lines are invisible to core.mjs LINE_RE.
const DA_RE = /^APPROVAL (\S+) \| scope:demand-approve \| ids:(D-\d{4,}):sha256:([0-9a-f]{64}) \| session:(\S+) \| said:"(.+)"$/;
const ANY_RE = /^APPROVAL (\S+) \| scope:(\S+) \|/;

const sha = (t) => createHash('sha256').update(t).digest('hex');
export const statementSha256 = (s) => sha(String(s).replace(/\r\n/g, '\n'));
const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const P = (root, ...a) => join(root, ...a);
const storePath = (root) => P(root, 'core', 'demands.jsonl');
const counterPath = (root) => P(root, '.brain', 'next-demand-id');
const consumedPath = (root) => P(root, '.brain', 'demand-tokens-consumed.jsonl');
const lockPath = (root) => P(root, '.brain', 'demands.lock');

class Refusal extends Error { constructor(code, reason) { super(reason); this.code = code; } }
const refuse = (code, reason) => { throw new Refusal(code, reason); };
const guard = (fn) => {
  try { return fn(); } catch (e) { if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message }; throw e; }
};

// note <=120 chars; over-long user text becomes "<first 117 chars>..." (the whole note, prefix included)
export const fitNote = (s) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length <= NOTE_MAX ? t : `${t.slice(0, NOTE_MAX - 3)}...`; };

// ---------- validation ----------
// validateDemand(d) -> {ok:true} | {ok:false, errors:[...]} ; deterministic, strict (unknown keys refused).
export function validateDemand(d) {
  const e = [];
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { ok: false, errors: ['row is not an object'] };
  for (const k of Object.keys(d)) if (!ROW_KEYS.includes(k)) e.push(`unknown key "${k}"`);
  if (typeof d.id !== 'string' || !ID_RE.test(d.id)) e.push('id must match D-NNNN');
  if (!KINDS.includes(d.kind)) e.push(`kind must be one of ${KINDS.join('|')}`);
  if (typeof d.statement !== 'string' || d.statement.trim().length < 1 || d.statement.length > 500) e.push('statement must be 1..500 chars');
  if (typeof d.rationale !== 'string' || d.rationale.trim().length < 1 || d.rationale.length > 1000) e.push('rationale must be 1..1000 chars');
  if (!Array.isArray(d.ev) || d.ev.some((x) => typeof x !== 'string' || !EV_RE.test(x))) e.push('ev must be an array of id/path pointers (no free text)');
  if (!CLASS_ORDER.includes(d.class)) e.push(`class must be one of ${CLASS_ORDER.join('|')}`);
  if (typeof d.asks_him !== 'boolean') e.push('asks_him must be boolean');
  if (typeof d.budget_usd !== 'number' || !Number.isFinite(d.budget_usd) || !(d.budget_usd > 0)) e.push('budget_usd must be a finite number > 0');
  if (typeof d.spent_usd !== 'number' || !Number.isFinite(d.spent_usd) || d.spent_usd < 0) e.push('spent_usd must be a finite number >= 0');
  if (!STATUSES.includes(d.status)) e.push(`status must be one of ${STATUSES.join('|')}`);
  if (!SOURCES.includes(d.source)) e.push(`source must be one of ${SOURCES.join('|')}`);
  if (typeof d.created_at !== 'string' || !ISO_RE.test(d.created_at) || Number.isNaN(Date.parse(d.created_at))) e.push('created_at must be an ISO date');
  if (!Array.isArray(d.history) || d.history.length < 1) e.push('history must be a non-empty array');
  else d.history.forEach((h, i) => {
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.keys(h).sort().join() !== 'at,note,state') e.push(`history[${i}] must be exactly {state, at, note}`);
    else if (!STATUSES.includes(h.state) || typeof h.at !== 'string' || Number.isNaN(Date.parse(h.at)) || typeof h.note !== 'string' || h.note.length > NOTE_MAX) e.push(`history[${i}] malformed`);
  });
  return e.length ? { ok: false, errors: e } : { ok: true };
}

// Fail-closed classification: a throw or a value outside the enum becomes the MOST sensitive class. The item carries
// statement + rationale (both are demand text). classifyFn is injectable for tests only.
export function classifyDemand({ statement, rationale }, classifyFn = classify) {
  try {
    const c = classifyFn({ text: `${statement}\n${rationale}` })?.class;
    return CLASS_ORDER.includes(c) ? c : MOST_SENSITIVE;
  } catch { return MOST_SENSITIVE; }
}

// The sanctioned gate for any FUTURE path that sends demand text to a model/API sink (none exists in 5A).
// Re-classifies statement + rationale and never lets the result drop below the stored class. Throws EgressError.
export function assertDemandEgress(demand, sink, opts = {}) {
  return assertEgressAllowed({ id: demand.id, text: `${demand.statement}\n${demand.rationale}`, user_tag: demand.class }, sink, opts);
}

// ---------- store ----------
// A missing file is an empty store (reads never write). An unparseable or schema-invalid row throws: a reader that skips
// rows would hide a corrupt demand, and a writer that rewrites around one would destroy it.
export function readDemands(root) {
  const p = storePath(root);
  if (!existsSync(p)) return [];
  const seen = new Set();
  return readFileSync(p, 'utf8').split('\n').map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => l.trim()).map(({ l, n }) => {
    let r;
    try { r = JSON.parse(l); } catch { return refuse('STORE_CORRUPT', `core/demands.jsonl:${n} unparseable; refusing rather than skipping rows`); }
    const v = validateDemand(r);
    if (!v.ok) return refuse('STORE_CORRUPT', `core/demands.jsonl:${n} invalid: ${v.errors.join('; ')}`);
    if (seen.has(r.id)) return refuse('STORE_CORRUPT', `core/demands.jsonl:${n} duplicate id ${r.id}`);
    seen.add(r.id);
    return r;
  });
}

function writeStore(root, rows) {
  const p = storePath(root);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  renameSync(tmp, p); // all-or-nothing
}

const idNum = (id) => Number(id.slice(2));
const padId = (n) => `D-${String(n).padStart(4, '0')}`;

// .brain/next-demand-id holds "D-NNNN". Missing => D-0001 (or max+1 if rows already exist: ids are never reused).
// Non-numeric content throws. A counter at or below an existing id (e.g. crash between row write and counter write) throws.
function nextId(root, rows) {
  const maxUsed = rows.reduce((m, r) => Math.max(m, idNum(r.id)), 0);
  const p = counterPath(root);
  if (!existsSync(p)) return padId(maxUsed + 1);
  const m = /^D-(\d{4,})\s*$/.exec(readFileSync(p, 'utf8'));
  if (!m) return refuse('COUNTER_CORRUPT', '.brain/next-demand-id is not D-NNNN; refusing to guess an id');
  if (Number(m[1]) <= maxUsed) return refuse('COUNTER_MISMATCH', `.brain/next-demand-id is ${padId(Number(m[1]))} but ${padId(maxUsed)} already exists (ids are never reused)`);
  return padId(Number(m[1]));
}

function withLock(root, fn) {
  mkdirSync(P(root, '.brain'), { recursive: true });
  const release = acquireLock(lockPath(root));
  if (!release) return refuse('LOCK_HELD', '.brain/demands.lock held; remove only if no demands command is running');
  try { return fn(); } finally { release(); }
}

const ledger = (root, event, id, note) => appendNodeLedger(root, { event, ids: [id], note });
const histEntry = (state, note) => ({ state, at: nowDate().toISOString(), note: fitNote(note) });

// a corrupt demand-ledger is a refusal, never a skipped line
const ledgerGuard = (fn) => { try { return fn(); } catch (e) { if (e instanceof LedgerCorrupt) return refuse(e.code, e.message); throw e; } };

// ---------- add ----------
export function addDemand({ root, kind, statement, rationale, budget, source = 'max', asksHim = false, ev = [] }) {
  return guard(() => withLock(root, () => {
    const rows = readDemands(root);
    const g = ledgerGuard(() => checkAddGuards({ rows, root, budget, now: nowDate() })); // caps first: a refusal files nothing, no counter bump
    // BAD_BUDGET falls through to validateDemand below (5A pins INVALID for a non-finite budget); either way nothing is written
    if (!g.ok && g.code !== 'BAD_BUDGET') return refuse(g.code, g.reason);
    const id = nextId(root, rows);
    const row = {
      id, kind, statement, rationale, ev, class: classifyDemand({ statement: String(statement), rationale: String(rationale) }),
      asks_him: asksHim === true, budget_usd: budget, spent_usd: 0, status: 'proposed', source,
      created_at: nowDate().toISOString(), history: [histEntry('proposed', 'filed')],
    };
    const v = validateDemand(row);
    if (!v.ok) return refuse('INVALID', v.errors.join('; '));
    if (asksHim === true) return addDemandAsksHim(root, rows, row); // 5E §3: derives the linked question, prepare-then-commit
    writeStore(root, [...rows, row]);
    writeFileSync(counterPath(root), `${padId(idNum(id) + 1)}\n`); // only after the row landed
    ledger(root, 'demand-proposed', id, 'filed');
    return { ok: true, demand: row };
  }));
}

// the question store throws QuestionStoreError; addDemand converts to refuse(code, reason)
const toRefusal = (fn) => {
  try { return fn(); } catch (e) { if (e instanceof QuestionStoreError) return { ok: false, code: e.code, reason: e.message }; throw e; }
};

// 5E §3 asks_him routing: a demand filed with --asks-him DERIVES a linked question in the same operation. Routing must
// be unskippable by forgetfulness — a demand that needs him with no question in the funnel is a dropped obligation,
// and dropped obligations are how the brain loses his trust.
// Prepare-then-commit under the questions lock, taken INSIDE the demands lock (order demands -> questions, always; the
// question store never takes demands.lock, so there is no cycle, no double-lock, no same-counter race with a
// standalone `questions ask`). The question row lands FIRST: an orphan question is a harmless extra ask, while an
// orphan asks_him demand would be the dropped obligation. A failed demand write rolls the question row back (the 5D
// reg.rollback() precedent); the counters never bumped, so there is nothing to un-bump.
function addDemandAsksHim(root, demandRows, demandRow) {
  mkdirSync(P(root, '.brain'), { recursive: true });
  const release = acquireLock(questionLockPath(root));
  if (!release) return refuse('QUESTION_LOCK_HELD', '.brain/questions.lock held; remove only if no questions command is running');
  try {
    const pre = toRefusal(() => prepareQuestion({ root, demand: demandRow, now: nowDate() }));
    if (!pre.ok) return refuse(pre.code, pre.reason); // ALL deterministic failures happen before any write
    try {
      writeQuestions(root, [...pre.rows, pre.question]);
    } catch (e) {
      return refuse('QUESTION_WRITE_FAILED', `could not write the derived question row: ${e.message}`);
    }
    try {
      writeStore(root, [...demandRows, demandRow]);
    } catch (e) {
      let rolledBack = true;
      try { writeQuestions(root, pre.rows); } catch { rolledBack = false; }
      return refuse('WRITE_FAILED', `demand ${demandRow.id} write failed after the question row landed${rolledBack ? '; the question row was rolled back' : ' and the question rollback ALSO failed — inspect the question store'}`);
    }
    writeFileSync(questionCounterPath(root), pre.nextCounter); // each counter bumps only after its row landed
    writeFileSync(counterPath(root), `${padId(idNum(demandRow.id) + 1)}\n`);
    ledger(root, 'demand-proposed', demandRow.id, 'filed');
    appendNodeLedger(root, { event: 'question-queued', ids: [pre.question.id], note: 'filed' });
    return { ok: true, demand: demandRow };
  } finally { release(); }
}

// ---------- approval tokens ----------
// Line: APPROVAL <ISO-ts> | scope:demand-approve | ids:<D-NNNN>:sha256:<statement-sha256> | session:<id> | said:"<his words>"
export function parseDemandApprovalLine(raw) {
  const line = String(raw).trim();
  const m = DA_RE.exec(line);
  return m ? { at: m[1], id: m[2], statementSha: m[3], session: m[4], said: m[5], line, token: tokenOf(line) } : null;
}

// Fail-closed (4B C14 precedent): one bad line refuses everything, because a replay guard that skips lines is no guard.
function readConsumed(root) {
  const p = consumedPath(root);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l, i) => {
    let r;
    try { r = JSON.parse(l); } catch { return refuse('CONSUMED_LEDGER_CORRUPT', `.brain/demand-tokens-consumed.jsonl:${i + 1} unparseable`); }
    if (!r || typeof r.token !== 'string') return refuse('CONSUMED_LEDGER_CORRUPT', `.brain/demand-tokens-consumed.jsonl:${i + 1} has no token`);
    return r;
  });
}

function findApprovalLine(root, token) {
  const p = P(root, 'core', 'approvals', 'session-log.md');
  if (!existsSync(p)) return null;
  for (const raw of readFileSync(p, 'utf8').split('\n')) {
    const line = raw.trim();
    if (ANY_RE.test(line) && tokenOf(line) === token) return line;
  }
  return null;
}

function transition(root, id, from, to, { note, event, ledgerNote, extra }) {
  const rows = readDemands(root);
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return refuse('NOT_FOUND', `no demand ${id}`);
  const cur = rows[i];
  if (!from.includes(cur.status)) return refuse('BAD_TRANSITION', `${id} is ${cur.status}; ${to} needs ${from.join(' or ')}`);
  const next = { ...cur, ...(extra || {}), status: to, history: [...cur.history, histEntry(to, note)] };
  const v = validateDemand(next);
  if (!v.ok) return refuse('INVALID', v.errors.join('; '));
  return { rows, i, next, commit: () => { rows[i] = next; writeStore(root, rows); if (event) ledger(root, event, id, ledgerNote); } };
}

export function approveDemand({ root, id, token }) {
  return guard(() => withLock(root, () => {
    if (!token) return refuse('NO_TOKEN', 'no token supplied');
    const consumed = readConsumed(root); // corrupt ledger refuses before anything else
    const line = findApprovalLine(root, token);
    if (!line) return refuse('TOKEN_UNKNOWN', 'token does not match any line in core/approvals/session-log.md');
    const a = parseDemandApprovalLine(line);
    if (!a) return refuse('TOKEN_SCOPE', `token is not a well-formed scope:demand-approve line (scope is ${ANY_RE.exec(line)[2]})`);
    if (a.id !== id) return refuse('TOKEN_WRONG_DEMAND', `token approves ${a.id}, not ${id}`);
    if (consumed.some((c) => c.token === token)) return refuse('TOKEN_REPLAY', 'token already consumed (replay refused)');
    const cur = readDemands(root).find((r) => r.id === id);
    if (!cur) return refuse('NOT_FOUND', `no demand ${id}`);
    if (statementSha256(cur.statement) !== a.statementSha) return refuse('STATEMENT_HASH_MISMATCH', 'statement hash mismatch: the statement changed after it was approved');
    const at = Date.parse(a.at);
    if (Number.isNaN(at)) return refuse('TOKEN_TIME', 'approval timestamp unparseable');
    if (at > nowDate().getTime()) return refuse('TOKEN_TIME', 'approval timestamp is in the future');
    if (at < Date.parse(cur.created_at)) return refuse('TOKEN_TIME', 'approval predates the demand it claims to approve');
    if (Math.round(cur.budget_usd * 100) > Math.round(PER_DEMAND_BUDGET_USD * 100)) return refuse('DEMAND_CAP_PER_ITEM', `${id} budget $${cur.budget_usd.toFixed(2)} exceeds the $${PER_DEMAND_BUDGET_USD.toFixed(2)} per-demand cap`); // before the token is consumed
    const t = transition(root, id, ['proposed'], 'approved', { note: 'approved', event: 'demand-approved', ledgerNote: 'approved' });
    // consume BEFORE the status write: a crash in between leaves a burned token (re-issue), never a reusable one
    mkdirSync(P(root, '.brain'), { recursive: true });
    appendFileSync(consumedPath(root), JSON.stringify({ token, id, scope: 'demand-approve', session: a.session, at: nowDate().toISOString() }) + '\n');
    t.commit();
    return { ok: true, demand: t.next };
  }));
}

// reject: proposed -> demoted (terminal). demote: in-work|acquired -> demoted (rollback). Reasons are user text: truncated, history only.
export function rejectDemand({ root, id, reason }) {
  return guard(() => withLock(root, () => {
    if (!String(reason ?? '').trim()) return refuse('NO_REASON', 'a reason is required');
    const t = transition(root, id, ['proposed'], 'demoted', { note: `rejected: ${reason}`, event: 'demand-rejected', ledgerNote: 'rejected' });
    t.commit();
    return { ok: true, demand: t.next };
  }));
}

export function demoteDemand({ root, id, reason }) {
  return guard(() => withLock(root, () => {
    if (!String(reason ?? '').trim()) return refuse('NO_REASON', 'a reason is required');
    // 5D: read-only lookup first; the outcome folds into the SAME transition note (one atomic commit, no post-commit history API)
    const cur = readDemands(root).find((r) => r.id === id);
    const look = cur && cur.status === 'acquired' ? locateSkillFile({ root, id }) : { ok: true, path: 'n/a' };
    const suffix = !look.ok ? '; skill window: duplicate skill files' : look.path === null ? '; skill window: no linked skill file' : '';
    let why = String(reason);
    if (suffix) { // the suffix must survive the 120-char note cap, so the user's reason is the part that gets trimmed
      const avail = NOTE_MAX - 'demoted: '.length - suffix.length;
      const r = fitNote(why);
      why = r.length <= avail ? r : `${r.slice(0, avail - 3)}...`;
    }
    const t = transition(root, id, ['in-work', 'acquired'], 'demoted', { note: `demoted: ${why}${suffix}`, event: 'demand-demoted', ledgerNote: 'demoted' });
    t.commit();
    // best effort AFTER the commit: demote is never blocked by registry state. A failed regen leaves a stale registry; the
    // caller sees it in skillWindow (DEMAND_EVENTS stays closed, so it is not ledgered).
    let skillWindow = { closed: false };
    if (cur && cur.status === 'acquired') {
      try { const c = closeSkillWindow({ root, id }); skillWindow = { closed: !!c.closed, ...(c.regenFailed ? { regenFailed: true } : {}), ...(c.ok ? {} : { code: c.code }) }; } catch { skillWindow = { closed: false, regenFailed: true }; }
    }
    return { ok: true, demand: t.next, skillWindow };
  }));
}

// approved -> in-work (history only; the closed ledger enum has no work event) and in-work -> acquired (ledgered).
export function workDemand({ root, id }) {
  return guard(() => withLock(root, () => {
    const t = transition(root, id, ['approved'], 'in-work', { note: 'work started' });
    t.commit();
    return { ok: true, demand: t.next };
  }));
}

export function deliverDemand({ root, id }) {
  return guard(() => withLock(root, () => {
    const t = transition(root, id, ['in-work'], 'acquired', { note: 'acquired', event: 'demand-acquired', ledgerNote: 'acquired' });
    // 5D: write-then-commit. Skill file + registry regen first; a refusal commits nothing. Acquired = skill file + registry + store.
    const reg = registerSkill({ root, demand: t.next });
    if (!reg.ok) return refuse(reg.code, reg.reason);
    try { t.commit(); } catch (e) {
      // roll the skill back only if the store write did NOT land; if the row already reads acquired (e.g. the ledger append failed
      // after the store write) or the store cannot be read, keep the file: a recoverable orphan beats an acquired row with no skill
      let landed = true;
      try { landed = readDemands(root).find((r) => r.id === id)?.status !== 'in-work'; } catch { landed = true; }
      if (!landed) reg.rollback();
      throw e;
    }
    return { ok: true, demand: t.next };
  }));
}

// read-only views (a corrupt store refuses; absence is empty)
export function listDemands({ root, status, kind }) {
  return guard(() => ({ ok: true, demands: readDemands(root).filter((r) => (!status || r.status === status) && (!kind || r.kind === kind)) }));
}

export function getDemand({ root, id }) {
  return guard(() => {
    const d = readDemands(root).find((r) => r.id === id);
    return d ? { ok: true, demand: d } : refuse('NOT_FOUND', `no demand ${id}`);
  });
}

// ---------- spend (5B) ----------
// PRE-SPEND RESERVATION: callers record BEFORE spending. Refusing an over-budget record after real spend under-reports reality.
// All money in integer cents. Pessimistic: a sub-cent estimate records 1 cent, never 0 (6-decimal rounding first so 0.07 is not 8 cents).
const REQ_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,39}$/;
const SPEND_RE = /^spent \$(\d+)\.(\d{2})\b.*\[([^\]]+)\]$/;
const cents = (usd) => Math.round(usd * 100);
const fmt = (c) => (c / 100).toFixed(2);

export function recordSpend({ root, id, usd, note = '', requestId }) {
  return guard(() => withLock(root, () => {
    const generated = requestId === undefined || requestId === null || requestId === '';
    const key = generated ? `k-${Date.now()}-${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}` : requestId;
    if (typeof key !== 'string' || !REQ_RE.test(key)) return refuse('BAD_KEY', 'requestId must be 1..40 chars of [A-Za-z0-9._:-]');
    if (typeof usd !== 'number' || !Number.isFinite(usd)) return refuse('BAD_SPEND', 'usd must be a finite number');
    const c = Math.ceil(Number((usd * 100).toFixed(6)));
    if (!(c > 0)) return refuse('BAD_SPEND', 'spend must be at least one cent');
    const rows = readDemands(root);
    const cur = rows.find((r) => r.id === id);
    if (!cur) return refuse('NOT_FOUND', `no demand ${id}`);
    const date = nowDate().toISOString().slice(0, 10);
    const tag = `[${key}]`;
    // retry of a recorded spend: not a new spend. Heal a missing ledger row (crash between store write and ledger append).
    const hit = cur.history.findIndex((h) => h.note.endsWith(tag));
    if (hit >= 0) {
      let cum = 0, mine = 0;
      cur.history.forEach((h, i) => { const m = SPEND_RE.exec(h.note); if (m && i <= hit) { cum += Number(m[1]) * 100 + Number(m[2]); if (i === hit) mine = Number(m[1]) * 100 + Number(m[2]); } });
      ledgerGuard(() => appendDemandLedger(root, cur.history[hit].at.slice(0, 10), { mode: 'spend', key, id, usd_cents: mine, spent_cents: cum, budget_cents: cents(cur.budget_usd) }));
      return { ok: true, already: true, key, demand: cur };
    }
    if (cur.status !== 'in-work') return refuse('BAD_STATE', `${id} is ${cur.status}; spend is recorded only while in-work`);
    const spentC = cents(cur.spent_usd), budgetC = cents(cur.budget_usd), newSpentC = spentC + c;
    const refusal = (code, reason) => {
      ledgerGuard(() => appendDemandLedger(root, date, { mode: 'refused', key: `refused:${key}`, id, usd_cents: c, spent_cents: spentC, budget_cents: budgetC, code }));
      return refuse(code, reason);
    };
    const month = ledgerGuard(() => spentThisMonthCents(root, rows, nowDate()));
    if (month + c > cents(MONTHLY_DEMAND_SPEND_USD)) return refusal('DEMAND_CAP_MONTHLY', `monthly demand spend $${fmt(month)} + $${fmt(c)} would exceed the $${MONTHLY_DEMAND_SPEND_USD.toFixed(2)} monthly cap. Work stops; status stays in-work.`);
    if (newSpentC > budgetC) return refusal('DEMAND_OVER_BUDGET', `${id} would exceed its $${fmt(budgetC)} budget ($${fmt(spentC)} spent + $${fmt(c)} > $${fmt(budgetC)}). Work stops; status stays in-work.`);
    // the [key] tag must survive the 120-char note cap, so the user's text is the part that gets trimmed
    const head = `spent $${fmt(c)}`, tail = ` ${tag}`;
    const avail = NOTE_MAX - head.length - 3 - tail.length; // 3 = " — "
    const user = fitNote(note);
    const body = user && avail >= 4 ? ` — ${user.length <= avail ? user : `${user.slice(0, avail - 3)}...`}` : '';
    const t = transition(root, id, ['in-work'], 'in-work', { note: `${head}${body}${tail}`, extra: { spent_usd: newSpentC / 100 } });
    t.commit();
    ledgerGuard(() => appendDemandLedger(root, date, { mode: 'spend', key, id, usd_cents: c, spent_cents: newSpentC, budget_cents: budgetC })); // no user note, ever
    return { ok: true, already: false, generated, key, usd_cents: c, demand: t.next };
  }));
}

// 5C: one-shot explicit auto-approve (CLI or Max), never a background run. The whole check + transition + commit runs in-lock.
export async function autoApproveDemand({ root, id, evalCheck, estimate }) {
  try {
    const pre = readDemands(root).find((r) => r.id === id);
    if (!pre || pre.status !== 'proposed') return refuse('BAD_TRANSITION', `${id} is ${pre ? pre.status : 'missing'}; auto-approve needs proposed`);
    // withLock is sync and must stay byte-identical; same lock file + release discipline, held across the awaited eval
    mkdirSync(P(root, '.brain'), { recursive: true });
    const release = acquireLock(lockPath(root));
    if (!release) return refuse('LOCK_HELD', '.brain/demands.lock held; remove only if no demands command is running');
    try {
      const rows = readDemands(root);
      const cur = rows.find((r) => r.id === id);
      if (!cur || cur.status !== 'proposed') return refuse('BAD_TRANSITION', `${id} is ${cur ? cur.status : 'missing'}; auto-approve needs proposed`);
      const g = await checkAutoApprove({ root, demand: cur, rows, validate: validateDemand, evalCheck, estimate });
      if (!g.ok) return refuse(g.code, g.reason);
      const f2 = (n) => Number(n).toFixed(2);
      // D4 (revised, REVIEW 16 traceability vs the 120-char fitNote cap): compact template so the
      // eval counts, est_usd AND the enabling-token prefix all survive truncation.
      const note = `auto-approved by the auto-gate (eval ${g.eval.pass}/${g.eval.total} ${g.eval.falseMemories}fm failing=[${g.eval.failingIds.join(',')}]; est_usd=${f2(g.est_usd)} ceiling_usd=${f2(g.ceiling_usd)}; by ${String(readAutogate(root).set_by).slice(0, 16)})`;
      const t = transition(root, id, ['proposed'], 'approved', { note, event: 'demand-approved', ledgerNote: 'auto-gate' });
      t.commit();
      return { ok: true, demand: t.next, gate: g };
    } finally { release(); }
  } catch (e) { if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message }; throw e; }
}
