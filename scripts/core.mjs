#!/usr/bin/env node
// core — Phase 1 core capsule: facts store, staging ledger, constitution lock, approval-token stub.
// Zero dependencies. Reached as `brain core <sub>` (scripts/brain.mjs delegates here) or directly.
// Exit codes: 0 ok · 1 validation/problem · 2 usage · 3 lock held.
//
// Invariants this file enforces mechanically:
//   - core/facts.jsonl changes only through `promote`, and only with a token that verifies against the
//     owner-written session log (core/approvals/session-log.md). There is no mint function here.
//   - every write is write-temp + fsync + rename, so a crash can't half-apply a move.
//   - nothing is ever deleted: rejects, expiries and supersedes keep the line and add history.
import {
  readFileSync, writeFileSync, existsSync, mkdirSync, openSync, writeSync, closeSync,
  fsyncSync, renameSync, unlinkSync, readdirSync,
} from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const P = (...a) => join(ROOT, ...a);
const FACTS = P('core', 'facts.jsonl');
const RELS = P('core', 'relations.jsonl');
const CONST = P('core', 'constitution.md');
const BRAIN_FILE = P('brain', 'brain-constitution.md');
const LOCK = P('core', 'constitution.lock.json');
const LEDGER = P('core', 'staging', 'ledger.jsonl');
const SESSION_LOG = P('core', 'approvals', 'session-log.md');
const WRITE_LOCK = P('.brain', 'core.lock');

// ---------- schema ----------
export const CONFS = ['confirmed', 'probable', 'inferred'];
export const FACT_STATES = ['pending', 'dangling', 'confirmed', 'superseded', 'deprecated'];
export const STAGE_STATES = ['pending', 'dangling', 'rejected', 'promoted'];
export const CLASSES = ['general', 'personal', 'third-party', 'sensitive-financial', 'sensitive-health', 'sensitive-family'];
export const REL_TYPES = ['CONTEXT', 'SUPPORTS', 'REFINES', 'CHALLENGES', 'CONTRADICTS', 'COMPONENT', 'INSTANCE', 'SUPERSEDES'];
export const POLICY = { pending_ttl_days: 14, dangling_review_days: 30, boundary_probe_enabled: false, surprise_v2_enabled: false, self_refine_enabled: false };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VAGUE_EV = new Set(['', '—', '-', 'chat', 'none', 'n/a', 'gh', 'recursive', 'portal', 'capture', 'organizer']);
const STOP = new Set(['a', 'an', 'the', 'is', 'are', 'was', 'were', 'of', 'to', 'in', 'on', 'at', 'and', 'for', 'that', 'this', 'it', 'his', 'he']);

const sha = (t) => createHash('sha256').update(t).digest('hex');
const today = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()).toISOString();
const day = (iso) => iso.slice(0, 10);
class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg) => { throw new Exit(code, msg); };

// ---------- io ----------
export function readJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l, i) => {
    try { return JSON.parse(l); } catch { throw new Exit(1, `${path}:${i + 1}: invalid JSON`); }
  });
}
// write-temp + fsync + rename: all-or-nothing on one file.
export function writeAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  const fd = openSync(tmp, 'w');
  try { writeSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}
const toJsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
function withLock(fn) {
  mkdirSync(dirname(WRITE_LOCK), { recursive: true });
  let fd;
  try { fd = openSync(WRITE_LOCK, 'wx'); } catch { die(3, 'core write lock held (.brain/core.lock); remove only if no core command is running'); }
  try { return fn(); } finally { closeSync(fd); try { unlinkSync(WRITE_LOCK); } catch { /* gone */ } }
}

// ---------- validation ----------
export function evOk(ev) { return typeof ev === 'string' && !VAGUE_EV.has(ev.trim().toLowerCase()); }

export function validateFact(f) {
  const e = [];
  if (!/^C-\d{4,}$/.test(f.id || '')) e.push('id must be C-NNNN');
  if (typeof f.text !== 'string' || !f.text.trim()) e.push('text required');
  if (!evOk(f.ev)) e.push('ev required (concrete pointer, not bare "chat" or "—")');
  if (!CONFS.includes(f.conf)) e.push(`conf must be ${CONFS.join('|')}`);
  if (!FACT_STATES.includes(f.state)) e.push(`state must be ${FACT_STATES.join('|')}`);
  if (!CLASSES.includes(f.class)) e.push(`class must be ${CLASSES.join('|')}`);
  for (const k of ['recorded', 'valid_from']) if (!DATE_RE.test(f[k] || '')) e.push(`${k} must be YYYY-MM-DD`);
  if (f.valid_to !== null && !DATE_RE.test(f.valid_to || '')) e.push('valid_to must be null or YYYY-MM-DD');
  if (f.state === 'confirmed' && f.conf !== 'confirmed') e.push('state=confirmed requires conf=confirmed (inferred never counts as evidence)');
  if (f.state === 'confirmed' && f.valid_to !== null) e.push('confirmed fact must have open validity window');
  if (f.state === 'superseded' && (f.valid_to === null || !f.superseded_by)) e.push('superseded needs valid_to and superseded_by');
  return e;
}

export function validateProposal(p) {
  const e = [];
  if (!/^P-[0-9a-f]{12}$/.test(p.pid || '')) e.push('pid must be P-<12 hex>');
  if (typeof p.text !== 'string' || !p.text.trim()) e.push('text required');
  if (!STAGE_STATES.includes(p.state)) e.push(`state must be ${STAGE_STATES.join('|')}`);
  if (!CLASSES.includes(p.class)) e.push(`class must be ${CLASSES.join('|')}`);
  if (!CONFS.includes(p.conf)) e.push(`conf must be ${CONFS.join('|')}`);
  if (p.state !== 'dangling' && !evOk(p.ev)) e.push('ev required for pending/promoted/rejected');
  if (!DATE_RE.test(p.valid_from || '')) e.push('valid_from must be YYYY-MM-DD');
  if (!DATE_RE.test(p.recorded || '')) e.push('recorded must be YYYY-MM-DD');
  if (p.state === 'rejected' && !p.reject_reason) e.push('rejected needs reject_reason (feeds Reflexion)');
  if (p.state === 'promoted' && !p.core_id) e.push('promoted needs core_id');
  if (!Array.isArray(p.history) || !p.history.length) e.push('history required');
  return e;
}

export function validateRelation(r, factIds) {
  const e = [];
  if (!/^R-\d{4,}$/.test(r.id || '')) e.push('id must be R-NNNN');
  if (!REL_TYPES.includes(r.type)) e.push(`type must be ${REL_TYPES.join('|')}`);
  for (const k of ['from', 'to']) if (!factIds.has(r[k])) e.push(`${k} ${r[k]} is not a core fact`);
  return e;
}

// ---------- NOOP check (deterministic, no model) ----------
// Exact match after normalisation, or equal after dropping stopwords. Numbers and negations are never
// stopwords, so "is not X" and "is X" can never match. Anything fuzzier goes to him, not to this check.
export function normText(t) { return t.toLowerCase().replace(/\s*→\s*[A-Z]+\s*\[F-\d+\]/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim(); }
export function noopKey(t) { return normText(t).split(' ').filter((w) => !STOP.has(w)).join(' '); }
export function findNoop(text, { facts, proposals }) {
  const k = noopKey(text);
  for (const f of facts) if (f.state !== 'deprecated' && noopKey(f.text) === k) return { kind: 'core-fact', id: f.id };
  for (const p of proposals) if (p.state !== 'rejected' && noopKey(p.text) === k) return { kind: 'staged', id: p.pid };
  return null;
}

export const proposalId = (text, origin) => `P-${sha(`${origin || ''}\n${normText(text)}`).slice(0, 12)}`;

// ---------- staging ----------
// Input rows (batch file): {text, ev, conf, class, key?, origin?, valid_from, recorded, rel?, state?: pending|dangling}
export function stageBatch(rows, { now = today() } = {}) {
  return withLock(() => {
    const facts = readJsonl(FACTS);
    const ledger = readJsonl(LEDGER);
    const report = { staged: [], noop: [], invalid: [] };
    for (const [i, r] of rows.entries()) {
      const state = r.state === 'dangling' ? 'dangling' : 'pending';
      const pid = proposalId(r.text || '', r.origin);
      const prop = {
        pid, text: r.text, ev: r.ev ?? null, conf: r.conf, class: r.class, key: r.key ?? null,
        origin: r.origin ?? null, rel: r.rel ?? [], recorded: r.recorded, valid_from: r.valid_from,
        state, staged_at: day(now), escalated_at: null, reject_reason: null, core_id: null,
        history: [{ state, at: day(now), note: 'staged' }],
      };
      const errs = validateProposal(prop);
      if (state === 'pending' && prop.conf === 'inferred') errs.push('inferred cannot be staged as pending (use dangling)');
      if (errs.length) { report.invalid.push({ row: i + 1, errors: errs }); continue; }
      if (ledger.some((x) => x.pid === pid)) { report.noop.push({ pid, why: 'already staged (idempotent)' }); continue; }
      const hit = findNoop(prop.text, { facts, proposals: ledger });
      if (hit) { report.noop.push({ pid, why: `NOOP vs ${hit.kind} ${hit.id}` }); continue; }
      ledger.push(prop); report.staged.push(pid);
    }
    if (report.staged.length) writeAtomic(LEDGER, toJsonl(ledger));
    return report;
  });
}

export function rejectProposal(pid, reason, { now = today() } = {}) {
  if (!reason || !reason.trim()) die(2, 'reject needs --reason (feeds Reflexion)');
  return withLock(() => {
    const ledger = readJsonl(LEDGER);
    const p = ledger.find((x) => x.pid === pid);
    if (!p) die(1, `no such proposal ${pid}`);
    if (p.state === 'promoted') die(1, `${pid} is already promoted; supersede the core fact instead`);
    if (p.state === 'rejected') return { pid, changed: false };
    p.state = 'rejected'; p.reject_reason = reason.trim();
    p.history.push({ state: 'rejected', at: day(now), note: reason.trim() });
    writeAtomic(LEDGER, toJsonl(ledger));
    return { pid, changed: true };
  });
}

// TTL + escalation (R5): never auto-rejects, never auto-promotes, never deletes. Marks escalated_at once.
export function sweep({ now = today(), dryRun = false } = {}) {
  return withLock(() => {
    const ledger = readJsonl(LEDGER);
    const escalated = [];
    for (const p of ledger) {
      if (p.escalated_at || !['pending', 'dangling'].includes(p.state)) continue;
      const limit = p.state === 'pending' ? POLICY.pending_ttl_days : POLICY.dangling_review_days;
      const age = Math.floor((Date.parse(day(now)) - Date.parse(p.staged_at)) / 86400000);
      if (age >= limit) {
        escalated.push({ pid: p.pid, age, state: p.state });
        p.escalated_at = day(now);
        p.history.push({ state: p.state, at: day(now), note: `escalated to owner after ${age}d (ttl ${limit}d)` });
      }
    }
    if (escalated.length && !dryRun) writeAtomic(LEDGER, toJsonl(ledger));
    return { escalated };
  });
}

// ---------- approval token ----------
// Session-log line, written by him (or transcribed from his recorded session), one per approval:
//   APPROVAL <ISO-ts> | scope:<promote|constitution|r8-auto-gate|sync-merge> | ids:<P-..,P-..|sha256:..|-> | session:<id> | said:"<his words>"
// Token = "T-" + first 16 hex of sha256(trimmed line). Whoever can show the line can show the token; the
// line only exists if the owner-written log has it.
//
// sync-merge scope (Phase 3A): the line approves validated inbox/proposals/*.md files for the gated merge.
// Each ids entry is "<relpath>:sha256:<body-sha256>" where body-sha256 is sha256 of the proposal BODY
// (everything after the closing `---` of the frontmatter — the frontmatter carries the mutable `state`).
// Any edit to the body after he approved invalidates the token (the merge recomputes and compares).
const LINE_RE = /^APPROVAL (\S+) \| scope:(promote|constitution|r8-auto-gate|sync-merge) \| ids:(\S+) \| session:(\S+) \| said:"(.+)"$/;
export const tokenOf = (line) => `T-${sha(line.trim()).slice(0, 16)}`;

export function loadApprovals() {
  if (!existsSync(SESSION_LOG)) return [];
  const out = [];
  for (const raw of readFileSync(SESSION_LOG, 'utf8').split('\n')) {
    const line = raw.trim();
    const m = LINE_RE.exec(line);
    if (!m) continue;
    out.push({ token: tokenOf(line), at: m[1], scope: m[2], ids: m[3] === '-' ? [] : m[3].split(','), session: m[4], said: m[5], line });
  }
  return out;
}

export function verifyToken(token, { scope, ids = [], notBefore = null, now = today() }) {
  if (!token) return { ok: false, why: 'no token supplied' };
  const a = loadApprovals().find((x) => x.token === token);
  if (!a) return { ok: false, why: 'token does not match any line in core/approvals/session-log.md' };
  if (a.scope !== scope) return { ok: false, why: `token scope is ${a.scope}, need ${scope}` };
  const at = Date.parse(a.at);
  if (Number.isNaN(at)) return { ok: false, why: 'approval timestamp unparseable' };
  if (at > Date.parse(now)) return { ok: false, why: 'approval timestamp is in the future' };
  if (notBefore && at < Date.parse(notBefore)) return { ok: false, why: 'approval predates the item it claims to approve' };
  const missing = ids.filter((i) => !a.ids.includes(i));
  if (missing.length) return { ok: false, why: `token does not cover: ${missing.join(', ')}` };
  return { ok: true, approval: a };
}

// ---------- sync-merge proposal token (Phase 3A) ----------
// The merge gate never trusts frontmatter `state: confirmed` on its own: a proposal file is admitted only
// when a session-log line with scope:sync-merge names "<file>:sha256:<bodySha256>". Recomputing the body
// hash at merge time makes any edit after his approval invalidate the token (fail-closed).
export function proposalBodySha256(text) {
  const body = String(text).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n?/, '');
  return sha(body);
}

export function verifyProposalToken(token, { file, bodySha256, stagedAt = null, now = today() }) {
  if (!token) return { ok: false, why: 'no approval token on the proposal' };
  if (!/^[0-9a-f]{64}$/.test(bodySha256 || '')) return { ok: false, why: 'bad body sha256' };
  return verifyToken(token, { scope: 'sync-merge', ids: [`${file}:sha256:${bodySha256}`], notBefore: stagedAt, now });
}

// ---------- promote (staging -> core) ----------
export function promote(token, pids, { now = today() } = {}) {
  if (!pids.length) die(2, 'promote needs at least one pid');
  return withLock(() => {
    const ledger = readJsonl(LEDGER);
    const facts = readJsonl(FACTS);
    const rels = readJsonl(RELS);
    const results = []; let next = facts.reduce((m, f) => Math.max(m, Number(f.id.slice(2))), 0) + 1;
    let nextRel = rels.reduce((m, r) => Math.max(m, Number(r.id.slice(2))), 0) + 1;
    const coreOfOrigin = (o) => facts.find((f) => f.origin === o)?.id;
    // verify everything before touching anything: all-or-nothing batch
    for (const pid of pids) {
      const p = ledger.find((x) => x.pid === pid);
      if (!p) die(1, `no such proposal ${pid}`);
      if (p.state === 'promoted') continue;
      if (p.state !== 'pending') die(1, `${pid} is ${p.state}; only pending proposals can be promoted`);
      if (p.conf !== 'confirmed') die(1, `${pid} conf=${p.conf}; only conf=confirmed moves into core`);
      const v = verifyToken(token, { scope: 'promote', ids: [pid], notBefore: p.staged_at, now });
      if (!v.ok) die(1, `refused ${pid}: ${v.why}`);
    }
    for (const pid of pids) {
      const p = ledger.find((x) => x.pid === pid);
      if (p.state === 'promoted') { results.push({ pid, core_id: p.core_id, changed: false }); continue; }
      // crash recovery: facts.jsonl already holds it but the ledger write never landed
      const existing = facts.find((f) => f.pid === pid);
      const id = existing ? existing.id : `C-${String(next++).padStart(4, '0')}`;
      if (!existing) {
        facts.push({
          id, text: p.text, ev: p.ev, conf: p.conf, state: 'confirmed', class: p.class, recorded: p.recorded,
          valid_from: p.valid_from, valid_to: null, key: p.key, origin: p.origin, pid, approved_by: token,
        });
      }
      p.state = 'promoted'; p.core_id = id;
      p.history.push({ state: 'promoted', at: day(now), note: `token ${token}` });
      results.push({ pid, core_id: id, changed: true });
    }
    // edges: only where both ends are now core facts
    for (const p of ledger.filter((x) => x.state === 'promoted' && x.rel?.length)) {
      for (const r of p.rel) {
        const to = coreOfOrigin(r.to);
        if (!to || rels.some((e) => e.from === p.core_id && e.to === to && e.type === r.type)) continue;
        rels.push({ id: `R-${String(nextRel++).padStart(4, '0')}`, from: p.core_id, to, type: r.type, recorded: day(now) });
      }
    }
    writeAtomic(FACTS, toJsonl(facts));   // facts first: a crash here is repaired by the recovery branch above
    writeAtomic(RELS, toJsonl(rels));
    writeAtomic(LEDGER, toJsonl(ledger));
    return { results };
  });
}

// ---------- constitution ----------
export function constitutionInfo() {
  const text = existsSync(CONST) ? readFileSync(CONST, 'utf8') : null;
  const lock = existsSync(LOCK) ? JSON.parse(readFileSync(LOCK, 'utf8')) : null;
  const hash = text === null ? null : sha(text);
  const brainHash = existsSync(BRAIN_FILE) ? sha(readFileSync(BRAIN_FILE, 'utf8')) : null;
  const brainLockActive = !!(lock && lock.brain_constitution_sha256);
  const brainHashMatches = brainLockActive ? lock.brain_constitution_sha256 === brainHash : true;
  const version = text?.match(/^version:\s*(\S+)/m)?.[1] ?? null;
  const r8 = text?.includes('PENDING-HIS-CONFIRM') ?? false;
  const r8Approved = loadApprovals().some((a) => a.scope === 'r8-auto-gate');
  return { version, hash, brainHash, brainLockActive, brainHashMatches, lock, hashMatches: !!(lock && hash && lock.sha256 === hash), approved: !!(lock && lock.approval && lock.approval !== 'PENDING'), r8Marked: r8, r8Active: r8Approved && !r8 };
}

export function lockConstitution(token, { now = today() } = {}) {
  return withLock(() => {
    const c = constitutionInfo();
    if (!c.hash) die(1, 'core/constitution.md missing');
    if (!c.brainHash) die(1, 'brain/brain-constitution.md missing');
    const v = verifyToken(token, { scope: 'constitution', ids: [`sha256:${c.hash}`, `sha256:${c.brainHash}`], now });
    if (!v.ok) die(1, `refused: ${v.why}`);
    writeAtomic(LOCK, JSON.stringify({ version: c.version, sha256: c.hash, brain_constitution_sha256: c.brainHash, approval: token, locked_at: day(now) }, null, 2) + '\n');
    return { version: c.version, sha256: c.hash, brain_constitution_sha256: c.brainHash };
  });
}

// ---------- check (doctor feeds on this) ----------
export function check() {
  const F = [];
  const add = (level, code, file, msg) => F.push({ level, code, file, msg });
  let facts = []; let rels = []; let ledger = [];
  try { facts = readJsonl(FACTS); } catch (e) { add('error', 'core-facts', 'core/facts.jsonl', e.message); }
  try { rels = readJsonl(RELS); } catch (e) { add('error', 'core-rels', 'core/relations.jsonl', e.message); }
  try { ledger = readJsonl(LEDGER); } catch (e) { add('error', 'core-staging', 'core/staging/ledger.jsonl', e.message); }
  const ids = new Set();
  for (const f of facts) {
    for (const m of validateFact(f)) add('error', 'core-facts', `core/facts.jsonl ${f.id}`, m);
    if (ids.has(f.id)) add('error', 'core-facts', `core/facts.jsonl ${f.id}`, 'duplicate id');
    ids.add(f.id);
  }
  for (const r of rels) for (const m of validateRelation(r, ids)) add('error', 'core-rels', `core/relations.jsonl ${r.id}`, m);
  const pids = new Set();
  for (const p of ledger) {
    for (const m of validateProposal(p)) add('error', 'core-staging', `core/staging/ledger.jsonl ${p.pid}`, m);
    if (pids.has(p.pid)) add('error', 'core-staging', p.pid, 'duplicate pid');
    pids.add(p.pid);
    if (p.state === 'promoted' && !facts.some((f) => f.id === p.core_id)) add('error', 'core-staging', p.pid, `promoted to ${p.core_id} but core/facts.jsonl has no such fact`);
  }
  // zero unvalidated writes: every core fact must trace to a promoted proposal carrying a verifying token
  for (const f of facts) {
    if (!f.pid || !f.approved_by) { add('error', 'core-unapproved', `core/facts.jsonl ${f.id}`, 'no pid/approved_by: entered core without the gate'); continue; }
    const p = ledger.find((x) => x.pid === f.pid);
    if (!p || p.state !== 'promoted') add('error', 'core-unapproved', `core/facts.jsonl ${f.id}`, 'no promoted staging record');
    const v = verifyToken(f.approved_by, { scope: 'promote', ids: [f.pid], now: '9999-12-31T00:00:00Z' });
    if (!v.ok) add('error', 'core-unapproved', `core/facts.jsonl ${f.id}`, `token does not verify: ${v.why}`);
  }
  const c = constitutionInfo();
  if (!c.hash) add('error', 'core-constitution', 'core/constitution.md', 'missing');
  else if (!c.lock) add('error', 'core-constitution', 'core/constitution.lock.json', 'missing');
  else if (!c.hashMatches) add('error', 'core-constitution', 'core/constitution.md', 'hash differs from constitution.lock.json: unapproved edit (needs his token, scope:constitution)');
  else if (!c.approved) add('warn', 'core-constitution', 'core/constitution.md', `v${c.version} locked but approval is PENDING-HIS-CONFIRM`);
  if (!c.brainHash) add('error', 'core-constitution', 'brain/brain-constitution.md', 'missing');
  else if (c.brainLockActive && !c.brainHashMatches) add('error', 'core-constitution', 'brain/brain-constitution.md', 'hash differs from constitution.lock.json: unapproved edit (needs his token, scope:constitution)');
  if (c.hash && !c.r8Marked && !c.r8Active) add('error', 'core-constitution', 'core/constitution.md', 'R8 auto-gate PENDING-HIS-CONFIRM marker removed without his token');
  const sw = sweep({ dryRun: true });
  if (sw.escalated.length) add('warn', 'core-ttl', 'core/staging/ledger.jsonl', `${sw.escalated.length} staged item(s) past TTL, run: brain core sweep`);
  return F;
}

// ---------- status ----------
export function status() {
  const facts = readJsonl(FACTS); const ledger = readJsonl(LEDGER); const rels = readJsonl(RELS);
  const count = (arr, k) => arr.reduce((m, x) => ((m[x[k]] = (m[x[k]] || 0) + 1), m), {});
  const c = constitutionInfo();
  const stale = ledger.filter((p) => ['pending', 'dangling'].includes(p.state) && p.escalated_at).length;
  return {
    core: { facts: facts.length, byState: count(facts, 'state'), relations: rels.length, bytes: existsSync(FACTS) ? readFileSync(FACTS).length : 0 },
    staging: { total: ledger.length, byState: count(ledger, 'state'), escalated: stale, byClass: count(ledger.filter((p) => p.state === 'pending'), 'class') },
    constitution: { version: c.version, sha256: c.hash, lockMatches: c.hashMatches, brainSha256: c.brainHash, brainLockMatches: c.brainHashMatches, brainLockActive: c.brainLockActive, approval: c.lock?.approval ?? null, r8AutoGate: c.r8Active ? 'ACTIVE' : 'INACTIVE (PENDING-HIS-CONFIRM)' },
    approvals: { logPresent: existsSync(SESSION_LOG), lines: loadApprovals().length },
    policy: POLICY,
  };
}

function formatStatus(s) {
  const st = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none';
  return [
    `core: ${s.core.facts} facts (${st(s.core.byState)}) · ${s.core.relations} relations · ${s.core.bytes} bytes`,
    `staging: ${s.staging.total} proposals (${st(s.staging.byState)}) · ${s.staging.escalated} escalated past TTL (pending ttl ${s.policy.pending_ttl_days}d)`,
    `  pending by class: ${st(s.staging.byClass)}`,
    `constitution: v${s.constitution.version} sha256:${s.constitution.sha256?.slice(0, 16)}… lock ${s.constitution.lockMatches ? 'matches' : 'MISMATCH'} · brain sha256:${s.constitution.brainSha256?.slice(0, 16)}… lock ${!s.constitution.brainLockActive ? 'inactive' : s.constitution.brainLockMatches ? 'matches' : 'MISMATCH'} · approval ${s.constitution.approval ?? 'none'}`,
    `R8 auto-gate: ${s.constitution.r8AutoGate}`,
    `approvals: session log ${s.approvals.logPresent ? 'present' : 'absent'} · ${s.approvals.lines} recorded line(s) · no line = nothing moves to core`,
  ].join('\n');
}

// Read-only feed for the portal (notes in docs/core-portal-hook.md). Sensitive classes are dropped.
export function feed({ includeSensitive = false } = {}) {
  const vis = (x) => includeSensitive || !x.class.startsWith('sensitive-');
  const facts = readJsonl(FACTS).filter((f) => f.state === 'confirmed' && vis(f));
  const ledger = readJsonl(LEDGER);
  return {
    core: facts.map((f) => ({ id: f.id, text: f.text, ev: f.ev, class: f.class, valid_from: f.valid_from })),
    unconfirmed: ledger.filter((p) => p.state === 'pending' && vis(p)).map((p) => ({ id: p.pid, text: p.text, label: 'unconfirmed' })),
    dangling: ledger.filter((p) => p.state === 'dangling' && vis(p)).map((p) => ({ id: p.pid, text: p.text, label: 'known question' })),
    withheld: { sensitive: readJsonl(FACTS).filter((f) => !vis(f)).length + ledger.filter((p) => ['pending', 'dangling'].includes(p.state) && !vis(p)).length },
  };
}

// ---------- cli ----------
function flags(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); if (['json', 'dry-run', 'include-sensitive'].includes(k)) o[k] = true; else o[k] = argv[++i]; } else o._.push(a);
  }
  return o;
}
const HELP = `brain core — core capsule (Phase 1)

  status [--json]              core size, staging counts, constitution version + hash, R8 gate
  check [--json]               validate facts/relations/staging/constitution (doctor calls this)
  stage --file <batch.jsonl>   stage proposals as state=pending (NOOP-checked, idempotent)
  reject <pid> --reason <why>  mark rejected (keeps the line + reason)
  sweep [--dry-run]            escalate items past TTL back to him; never rejects or deletes
  promote <pid...> --token T   staging -> core; REFUSED unless T matches a line in core/approvals/session-log.md
  verify-token <T> --scope S [--ids a,b]   check a token against the session log
  lock-constitution --token T  re-pin constitution hash; needs scope:constitution token naming the hash
  feed [--include-sensitive]   read-only JSON for the portal (sensitive classes withheld by default)
`;

export function main(argv) {
  const [sub, ...rest] = argv; const o = flags(rest);
  if (!sub || sub === '--help' || sub === 'help') { console.log(HELP); return sub ? 0 : 2; }
  const out = (obj, text) => console.log(o.json ? JSON.stringify(obj, null, 2) : text);
  try {
    switch (sub) {
      case 'status': { const s = status(); out(s, formatStatus(s)); return 0; }
      case 'check': {
        const F = check();
        out(F, F.map((f) => `${f.level} [${f.code}] ${f.file}: ${f.msg}`).join('\n') || 'core check: clean');
        return F.some((f) => f.level === 'error') ? 1 : 0;
      }
      case 'stage': {
        if (!o.file) die(2, 'stage needs --file');
        const r = stageBatch(readJsonl(resolve(o.file)));
        out(r, `staged ${r.staged.length} · NOOP ${r.noop.length} · invalid ${r.invalid.length}\n` + r.invalid.map((x) => `  row ${x.row}: ${x.errors.join('; ')}`).join('\n'));
        return r.invalid.length ? 1 : 0;
      }
      case 'reject': { const r = rejectProposal(o._[0], o.reason); out(r, r.changed ? `rejected ${r.pid}` : `${r.pid} already rejected`); return 0; }
      case 'sweep': { const r = sweep({ dryRun: !!o['dry-run'] }); out(r, `escalated ${r.escalated.length}${o['dry-run'] ? ' (dry-run)' : ''}\n` + r.escalated.map((e) => `  ${e.pid} ${e.state} ${e.age}d`).join('\n')); return 0; }
      case 'promote': { const r = promote(o.token, o._); out(r, r.results.map((x) => `${x.pid} -> ${x.core_id}${x.changed ? '' : ' (already)'}`).join('\n')); return 0; }
      case 'verify-token': {
        const r = verifyToken(o._[0], { scope: o.scope, ids: o.ids ? o.ids.split(',') : [] });
        out(r, r.ok ? `token ok (session ${r.approval.session}, ${r.approval.at})` : `token REJECTED: ${r.why}`);
        return r.ok ? 0 : 1;
      }
      case 'lock-constitution': { const r = lockConstitution(o.token); out(r, `constitution v${r.version} locked at sha256:${r.sha256}`); return 0; }
      case 'feed': console.log(JSON.stringify(feed({ includeSensitive: !!o['include-sensitive'] }), null, 2)); return 0;
      default: console.error(`unknown core subcommand "${sub}"\n\n${HELP}`); return 2;
    }
  } catch (e) {
    if (e instanceof Exit) { console.error(`brain core ${sub}: ${e.message}`); return e.code; }
    throw e;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
