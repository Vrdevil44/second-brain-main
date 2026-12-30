#!/usr/bin/env node
// super-sync — R5 force-sync + full merge pipeline as ONE deterministic 12-step machine (spec super-sync-merge-spec-v1 rev.2).
// LOCAL-ONLY, zero dependencies, no model calls. `brain super-sync` and `brain super-merge` share ONE step table (STEP_TABLE) —
// super-merge is the same table with the sync-half steps (S3 relay-sweep, S4 intake) predicted-skipped.
// The orchestrator only SCHEDULES: every gate/merge decision belongs to the invoked piece. The orchestrator module itself writes
// ONLY `.brain/super-sync-*` paths (assertWritable-style guard below) plus the `super-sync-<runid>` git tag ref (via git).
// Exit codes: 0 ok · 1 validation/problem (abort, refused_no_token) · 2 usage · 3 lock held.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, statSync, unlinkSync, openSync, closeSync, renameSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { STEP_BANDS, REASONS, STEPS as DIAL_STEPS, IDLE_WORDS } from './sync-dial.mjs';
import { buildCheckpointReport } from './pipeline-checkpoints.mjs';
import { checkFact, buildCtx } from './write-gate.mjs';
import { splitClaims, detectClashes, activeFactIndex } from './atomic-claim-split.mjs';
import { loadCorpus } from './process-intake.mjs';

export const SUPER_SYNC_USAGE = 'usage: brain super-sync [--json] [--dry-run] [--resume RUN_ID] [--skip-merge] [--limit N]\n   or: brain super-merge [--json] [--dry-run] [--resume RUN_ID] [--limit N] [--approve-token TOKEN]';
const HERE = dirname(fileURLToPath(import.meta.url));
const RUN_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const posix = (p) => p.split(sep).join('/');

// ---------- write guard: the orchestrator itself can only ever write these ----------
export const ORCH_WRITABLE = /^\.brain\/super-sync-[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;
export const TAG_RE = /^super-sync-[A-Za-z0-9._-]{1,64}$/;
export function assertWritable(root, abs) {
  const r = posix(relative(root, resolve(abs)));
  if (r.startsWith('..') || !ORCH_WRITABLE.test(r)) throw new Error(`orchestrator write refused: ${r}`);
  return r;
}
// Every orchestrator fs write goes through these four helpers (the only fs-mutating calls in this module); `ctx.writes` records them.
function wr(ctx, rel, content) { const a = join(ctx.root, rel); ctx.writes.push(assertWritable(ctx.root, a)); mkdirSync(dirname(a), { recursive: true }); const tmp = `${a}.tmp-${process.pid}`; writeFileSync(tmp, content); renameSync(tmp, a); }
function ap(ctx, rel, content) { const a = join(ctx.root, rel); ctx.writes.push(assertWritable(ctx.root, a)); mkdirSync(dirname(a), { recursive: true }); appendFileSync(a, content); }
function rm(ctx, rel) { const a = join(ctx.root, rel); ctx.writes.push(assertWritable(ctx.root, a)); try { unlinkSync(a); } catch { /* already gone */ } }
function lockfile(ctx, rel) { const a = join(ctx.root, rel); ctx.writes.push(assertWritable(ctx.root, a)); mkdirSync(dirname(a), { recursive: true }); const fd = openSync(a, 'wx'); writeFileSync(fd, String(process.pid)); closeSync(fd); }

// ---------- clock ----------
const nowDate = (env) => (env.BRAIN_NOW ? new Date(env.BRAIN_NOW) : new Date());
const nowIso = (env) => nowDate(env).toISOString();
function stamp(d) { return d.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '').replace('T', '-').replace('Z', ''); } // yyyymmdd-hhmmss (UTC)

// ---------- run id ----------
// RUN_ID = <UTC yyyymmdd-hhmmss>-<sha12(sorted input batch shas + BRAIN_NOW)>. The batch is the thing the press acts on:
//   super-sync  = raw captures (inbox/raw) + confirmed proposals;   super-merge = every staged proposal.
// Pending proposals staged BY the run are outputs, not inputs, so a repeat press over unchanged input hashes identically.
// The mode is salted in so a super-merge marker set can never satisfy a super-sync press (it never ran intake).
export function listFiles(root, rel, { skip = [] } = {}) {
  const dir = join(root, rel);
  try { return readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'README.md' && !n.startsWith('.') && !skip.includes(n) && statSync(join(dir, n)).isFile()).sort(); } catch { return []; }
}
const proposalState = (txt) => ((/^---\n([\s\S]*?)\n---/.exec(txt) || [])[1] || '').split('\n').map((l) => /^state:\s*(\S+)/.exec(l)).find(Boolean)?.[1] || '';
export function readProposals(root) {
  return listFiles(root, 'inbox/proposals').map((n) => { const text = readFileSync(join(root, 'inbox/proposals', n), 'utf8'); return { rel: `inbox/proposals/${n}`, sha: sha256(text), state: proposalState(text), text }; });
}
export function rawBatch(root) {
  const dir = join(root, 'inbox', 'raw');
  try { return readdirSync(dir).filter((n) => n !== 'MANIFEST.json' && !n.startsWith('.') && statSync(join(dir, n)).isFile()).sort().map((n) => { const b = readFileSync(join(dir, n)); return { rel: `inbox/raw/${n}`, sha: sha256(b), bytes: b.length }; }); } catch { return []; }
}
export function inputShas(root, mode) {
  const raw = mode === 'sync' ? rawBatch(root).map((r) => r.sha) : [];
  const props = readProposals(root).filter((p) => mode === 'merge' || p.state === 'confirmed').map((p) => p.sha);
  return [...raw, ...props].sort();
}
export function computeRunId({ root, mode, env = process.env }) {
  const h = sha256([mode, ...inputShas(root, mode), env.BRAIN_NOW || ''].join('\n')).slice(0, 12);
  return { runId: `${stamp(nowDate(env))}-${h}`, hash: h };
}

// ---------- step machine ----------
class StepError extends Error { constructor(code, msg, extra = {}) { super(msg || code); this.code = code; Object.assign(this, extra); } }
const MIN = 60000;
const TIMEOUT_MS = { S1: 30000, S2: 30000, S3: 100000, S4: 5 * MIN, S5: 2 * MIN, S6: 2 * MIN, S7: 2 * MIN, S8: 10 * MIN, S9: 5 * MIN, S11: 30000 };

export function defaultExec(cmd, args, { cwd, env = {}, timeoutMs } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1 << 26 });
  return { code: r.status, signal: r.signal || null, out: r.stdout || '', err: r.stderr || '', timedOut: !!(r.error && r.error.code === 'ETIMEDOUT'), spawnError: r.error && r.error.code !== 'ETIMEDOUT' ? r.error.code : null };
}
const node = (ctx, script, args, timeoutMs) => ctx.exec(process.execPath, [join(ctx.root, 'scripts', script), ...args], { cwd: ctx.root, env: { ...ctx.env, BRAIN_ROOT: ctx.root }, timeoutMs });
const brain = (ctx, args, timeoutMs) => node(ctx, 'brain.mjs', args, timeoutMs);
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
const timedOut = (r, id, code) => { if (r.timedOut) throw new StepError('STEP_TIMEOUT', `${id} exceeded ${TIMEOUT_MS[id] / 1000}s`, { stall: true, afterCode: code }); };

const pendingProposals = (ctx) => readProposals(ctx.root).filter((p) => p.state !== 'confirmed');
// "new proposals" the audit steps act on: staged by S4 this run (sync), or every non-confirmed staged proposal (merge half).
function newProposals(ctx) {
  if (ctx.mode === 'merge') return pendingProposals(ctx).map((p) => p.rel);
  return (ctx.results.S4?.staged || []).filter((rel) => existsSync(join(ctx.root, rel)));
}
const limited = (ctx, list) => (ctx.limit ? list.slice(0, ctx.limit) : list);

const S = {};

S.S1 = { // gate — sync-gate peek, forced (a press is a force sync). Fail-open is the peek's own business.
  async run(ctx) {
    const args = ['--json', '--force', 'true'];
    if (ctx.env.BRAIN_NOW) args.push('--now', ctx.env.BRAIN_NOW);
    const r = node(ctx, 'sync-gate.mjs', args, TIMEOUT_MS.S1);
    const d = r.code === 0 ? parseJson(r.out.trim().split('\n').pop()) : null;
    if (!d || !['run', 'skip'].includes(d.decision)) throw new StepError('GATE_DOWN', `sync-gate unusable (exit ${r.code}${r.timedOut ? ', timeout' : ''})`, { stall: r.timedOut });
    return { result: { decision: d.decision, reason: d.reason, pending_captures: d.pending_captures, pending_bytes: d.pending_bytes } };
  },
};

S.S2 = { // estimate — sync-estimate; failure SKIPs (eta: null, Q2 ruling)
  async run(ctx) {
    const raw = rawBatch(ctx.root);
    const bytes = ctx.results.S1?.pending_bytes ?? raw.reduce((a, r) => a + r.bytes, 0);
    const caps = ctx.results.S1?.pending_captures ?? raw.length;
    const r = node(ctx, 'sync-estimate.mjs', ['--json', '--bytes', String(Number.isInteger(bytes) ? bytes : 0), '--captures', String(Number.isInteger(caps) ? caps : 0)], TIMEOUT_MS.S2);
    const e = r.code === 0 ? parseJson(r.out.trim()) : null;
    if (!e || typeof e !== 'object') return { status: 'skipped', code: 'ESTIMATE_FAILED', result: { eta: null } };
    return { result: { eta: { eta_s: e.eta_s ?? null, eta_words: e.eta_words ?? null, basis: e.basis ?? null, statement: e.statement ?? null } } };
  },
};

S.S3 = { // relay-sweep — foreground `timeout 90s bash scripts/relay-fastpoll.sh run`; exit 124 is normal (M2)
  async run(ctx) {
    const r = ctx.exec('timeout', [ctx.relayTimeout, 'bash', join(ctx.root, 'scripts', 'relay-fastpoll.sh'), 'run'], { cwd: ctx.root, env: { ...ctx.env, BRAIN_ROOT: ctx.root }, timeoutMs: TIMEOUT_MS.S3 });
    if (r.code === 124) return { result: { relay: 'swept', exit: 124 } };
    if (r.code === 0) return { result: { relay: 'swept', exit: 0 } };
    return { status: 'skipped', code: 'RELAY_SKIP', result: { relay: 'skipped', exit: r.code, warning: `relay-fastpoll exited ${r.code}; relay daemons own the fast path` } };
  },
};

S.S4 = { // intake — process-intake over inbox/raw (the only dir the processor accepts; top-level inbox/*.md is `brain merge` territory)
  inputSha: (ctx) => sha256(rawBatch(ctx.root).map((r) => r.sha).join('\n')),
  async run(ctx) {
    const before = new Set(readProposals(ctx.root).map((p) => p.rel));
    const off = node(ctx, 'process-intake.mjs', ['--assert-api-off'], TIMEOUT_MS.S4);
    if (off.code !== 0) throw new StepError('INTAKE_FAILED', `process-intake --assert-api-off: ${off.err.trim() || off.out.trim()}`);
    const r = node(ctx, 'process-intake.mjs', ['--json'], TIMEOUT_MS.S4);
    timedOut(r, 'S4');
    const j = r.code === 0 ? parseJson(r.out) : null;
    if (!j || !j.summary) throw new StepError('INTAKE_FAILED', `process-intake exit ${r.code}: ${r.err.trim().split('\n')[0] || 'unparseable output'}`);
    const staged = readProposals(ctx.root).map((p) => p.rel).filter((rel) => !before.has(rel));
    return { result: { summary: j.summary, staged, items: j.summary.items ?? 0, proposals: j.summary.proposals ?? staged.length } };
  },
};

const FACT_RE = /^recorded:(\d{4}-\d{2}-\d{2})\s+valid:(\S+)\s+status:\S+\s+\|\s+(.+?)\s+\|\s+(.*)$/;
const REL_INLINE_RE = /→\s*([A-Z][A-Z0-9-]*)\s*\[(F-\d{4,})\]/g;
S.S5 = { // gates — SECOND OPINION over the newly staged proposals; advisory, non-blocking (A1)
  async run(ctx) {
    const files = limited(ctx, newProposals(ctx));
    const findings = [];
    const gateCtx = buildCtx({ root: ctx.root, env: ctx.env });
    const index = activeFactIndex(loadCorpus(ctx.root));
    for (const rel of files) {
      const text = readFileSync(join(ctx.root, rel), 'utf8').replace(/\r\n/g, '\n');
      const fm = (/^---\n([\s\S]*?)\n---/.exec(text) || [])[1] || '';
      const body = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
      const facts = body.split('\n').map((l) => FACT_RE.exec(l.trim())).filter(Boolean).map((m) => ({ recorded: m[1], valid: m[2], text: m[3], ev: m[4] }));
      // write-gate re-verify: evidence line (hook A) or an inline checkFact pass per fact line — same rule `brain merge` applies
      if (facts.length && !/^gate:\s*write-gate\/v1\b/m.test(fm)) {
        const codes = new Set();
        facts.forEach((nf, i) => {
          const relations = [...nf.text.matchAll(REL_INLINE_RE)].map((m) => ({ type: m[1], target: m[2] }));
          const src = ((/\bev:(\S+)/.exec(nf.ev) || [])[1] || '').split(/[\s;]/)[0].replace(/#.*$/, '');
          const res = checkFact({ id: `S5-${i + 1}`, text: nf.text, valid_from: nf.valid.split('..')[0] || nf.recorded, valid_from_precision: 'day', source: src, relations, proposed_by: 'super-sync' }, { ...gateCtx, batchIds: new Set() });
          if (!res.pass) for (const f of res.failures.filter((x) => !x.advisory)) codes.add(f.code);
        });
        if (codes.size) findings.push({ file: rel, kind: 'write-gate', detail: `no gate evidence and inline check failed (${[...codes].sort().join(',')})` });
      }
      // atomic-split clash re-check: clashes intake did not already flag (replaces:/clash: lines) are surfaced
      const flagged = new Set([...fm.matchAll(/^(?:replaces:|clash:)\s*(.+)$/gm)].flatMap((m) => m[1].match(/F-\d{4,}/g) || []));
      for (const nf of facts) {
        const claims = splitClaims(nf.text);
        for (const claim of claims.claims || []) {
          for (const c of detectClashes(claim, index)) if (!flagged.has(c.id)) findings.push({ file: rel, kind: 'atomic-clash', detail: `${c.id} ${c.kind} (${c.order}) not flagged at intake` });
        }
      }
    }
    wr(ctx, '.brain/super-sync-gates-advisory.json', JSON.stringify({ run_id: ctx.runId, at: nowIso(ctx.env), checked: files.length, findings }, null, 2) + '\n');
    return { result: { checked: files.length, findings: findings.length } };
  },
};

S.S6 = { // verdict — verdict-ledger --evaluate; fail-closed
  inputSha: (ctx) => sha256(newProposals(ctx).join('\n')),
  async run(ctx) {
    const args = ['verdict-ledger', '--json', '--evaluate', ...(ctx.limit ? ['--limit', String(ctx.limit)] : [])];
    const r = brain(ctx, args, TIMEOUT_MS.S6);
    timedOut(r, 'S6');
    const j = parseJson(r.out.trim().split('\n').pop());
    if (r.code !== 0 || (j && j.ok === false)) {
      const corrupt = /VERDICT_CORRUPT/.test(r.out + r.err) || (j && j.code === 'VERDICT_CORRUPT');
      throw new StepError(corrupt ? 'VERDICT_CORRUPT' : 'VERDICT_FAILED', `verdict-ledger exit ${r.code}: ${(r.err.trim() || r.out.trim()).split('\n')[0]}`);
    }
    return { result: { evaluated: j && typeof j.evaluated === 'number' ? j.evaluated : null } };
  },
};

S.S7 = { // approve-plan — planning only, advisory, always succeeds (M1). The token gate lives in S8.
  async run(ctx) {
    const r = brain(ctx, ['merge-proposals', '--dry-run', '--json'], TIMEOUT_MS.S7);
    const j = r.code === 0 ? parseJson(r.out) : null;
    if (!j) return { result: { plan: null, advisory: `plan unavailable (exit ${r.code})` } };
    return { result: { plan: { merge: (j.merged || []).map((m) => m.file), excluded: (j.excluded_untokened || []).length, rejected: (j.rejected || []).length, refused: (j.refused || []).length, duplicates: (j.duplicates || []).length } } };
  },
};

S.S8 = { // merge — the ONLY minter. The token gate lives HERE (M1): no token, no merge, nothing touched, resumable.
  inputSha: (ctx) => sha256(JSON.stringify(ctx.results.S7?.plan ?? null)),
  async run(ctx) {
    if (!ctx.token) throw new StepError('REFUSED_NO_TOKEN', 'merge needs an approval token (--approve-token / BRAIN_APPROVE_TOKEN); nothing merged', { stopped: true });
    // core.mjs verifies the token against core/approvals/session-log.md (owner-written; no mint function exists)
    const v = node(ctx, 'core.mjs', ['verify-token', ctx.token, '--scope', 'sync-merge'], TIMEOUT_MS.S8);
    if (v.code !== 0) throw new StepError('REFUSED_BAD_TOKEN', `approval token does not verify for scope sync-merge: ${(v.err.trim() || v.out.trim()).split('\n')[0]}`, { stopped: true });
    const r = brain(ctx, ['merge-proposals', '--json'], TIMEOUT_MS.S8);
    timedOut(r, 'S8');
    if (r.code === 3) throw new StepError('MERGE_LOCKED', 'merge lock held', { exit: 3 });
    const j = parseJson(r.out);
    if (r.code !== 0 || !j || j.error) throw new StepError('MERGE_FAILED', `merge-proposals exit ${r.code}: ${(j && j.error) || r.err.trim().split('\n')[0] || 'unparseable output'}`);
    const ids = (j.merged || []).flatMap((m) => m.ids || []);
    return { result: { merged_files: (j.merged || []).length, facts_merged: ids.length, ids, excluded: (j.excluded_untokened || []).length, refused: (j.refused || []).length } };
  },
};

const POST_SUBS = [ // S9 sub-systems; telemetry/maintenance, never a gate (M3)
  ['mistake-bank', (c) => brain(c, ['mistake-bank', '--ingest', '--json'], TIMEOUT_MS.S9)],
  ['calibration', (c) => brain(c, ['calibration', '--resolve', '--json'], TIMEOUT_MS.S9)],
  ['emotional-weight', (c) => brain(c, ['emotional-weight', '--verify', '--json'], TIMEOUT_MS.S9)],
  ['promotion-gate', (c) => brain(c, ['promotion-gate', '--audit', '--json'], TIMEOUT_MS.S9)],
  ['build-graph', (c) => node(c, 'build-graph.mjs', [], TIMEOUT_MS.S9)],
];
S.S9 = {
  async run(ctx) {
    const merged = ctx.results.S8?.facts_merged ?? 0;
    if (!merged) return { status: 'skipped', code: 'NOTHING_MERGED', result: { subs: [] } };
    const subs = []; const errors = [];
    for (const [name, fn] of POST_SUBS) {
      let r;
      try { r = fn(ctx); } catch (e) { r = { code: -1, out: '', err: e.message, timedOut: false }; }
      const ok = r.code === 0;
      subs.push({ sub: name, ok, code: r.code });
      if (!ok) { const line = `POST_MERGE sub=${name} code=${r.timedOut ? 'TIMEOUT' : r.code}`; errors.push(line); ctx.warn(line); }
    }
    return { result: { subs, errors }, status: errors.length ? 'skipped' : 'done', code: errors.length ? 'POST_MERGE_SUBERRORS' : undefined };
  },
};

S.S10 = { // checkpoints — read-only emission of CP1–CP4 observations (Q4 ruling: super-sync never writes checkpoint rows)
  async run(ctx) {
    const rep = buildCheckpointReport(ctx.root, { ...ctx.env, NOW: ctx.env.BRAIN_NOW || undefined });
    const st = (k) => rep.checkpoints[k]?.status ?? 'UNKNOWN';
    return { result: {
      CP1: { status: st('CP1'), proposals_staged: ctx.results.S4?.staged?.length ?? 0 },
      CP2: { status: st('CP2'), gate_findings: ctx.results.S5?.findings ?? 0 },
      CP3: { status: st('CP3'), facts_merged: ctx.results.S8?.facts_merged ?? 0 },
      CP4: { status: st('CP4'), tag: `super-sync-${ctx.runId}` },
    } };
  },
};

S.S11 = { // tag — git tag super-sync-<runid>
  async run(ctx) {
    const tag = `super-sync-${ctx.runId}`;
    if (!TAG_RE.test(tag)) throw new StepError('TAG_FAILED', `bad tag name ${tag}`);
    const ex = ctx.exec('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: ctx.root, env: {}, timeoutMs: TIMEOUT_MS.S11 });
    if (ex.code === 0) return { result: { tag, existed: true } }; // idempotent: a resumed run never re-tags
    const r = ctx.exec('git', ['-c', 'user.name=super-sync', '-c', 'user.email=super-sync@local', 'tag', '-a', tag, '-m', `super-sync ${ctx.runId}`], { cwd: ctx.root, env: {}, timeoutMs: TIMEOUT_MS.S11 });
    if (r.code !== 0) throw new StepError('TAG_FAILED', `git tag: ${(r.err.trim() || 'failed').split('\n')[0]}`);
    return { result: { tag, existed: false } };
  },
};

// S12 is run by finalize() (best-effort, never fails the run) — it has a table row so the order/band/dial mapping is one source of truth.
S.S12 = { async run() { return { result: {} }; } };

const T = (id, name, band, step, policy, failCode, sync, merge, skipIf) => ({ id, name, band, dialStep: step, policy, failCode, sync, merge, skipIf, ...S[id] });
export const STEP_TABLE = Object.freeze([
  T('S1', 'gate', 'ACTIVE', 'peek', 'ABORT', 'GATE_DOWN', true, true),
  T('S2', 'estimate', 'ACTIVE', 'peek', 'SKIP', 'ESTIMATE_FAILED', true, true),
  T('S3', 'relay-sweep', 'ACTIVE', 'stage', 'SKIP', 'RELAY_SKIP', true, false),
  T('S4', 'intake', 'ACTIVE', 'stage', 'ABORT', 'INTAKE_FAILED', true, false),
  T('S5', 'gates', 'ACTIVE', 'verify', 'SKIP', 'GATES_ADVISORY', true, true, (c) => (newProposals(c).length ? null : 'no new proposals')),
  T('S6', 'verdict', 'ACTIVE', 'verify', 'ABORT', 'VERDICT_CORRUPT', true, true, (c) => (newProposals(c).length ? null : 'no new proposals')),
  T('S7', 'approve-plan', 'ACTIVE', 'verify', 'NEVER_FAILS', null, true, true),
  T('S8', 'merge', 'BACKLOG', 'merge', 'ABORT', 'MERGE_FAILED', true, true),
  T('S9', 'post-merge', 'BACKLOG', 'merge', 'SKIP', 'POST_MERGE', true, true),
  T('S10', 'checkpoints', 'DONE', 'publish', 'SKIP', 'CHECKPOINTS_FAILED', true, true),
  T('S11', 'tag', 'DONE', 'publish', 'ABORT', 'TAG_FAILED', true, true),
  T('S12', 'report', 'DONE', 'idle', 'NEVER_FAILS', null, true, true),
]);
export const STEP_IDS = Object.freeze(STEP_TABLE.map((s) => s.id));
const SKIP_MERGE_LAST = 'S5'; // --skip-merge ends the press after the gates audit

// ---------- args ----------
export function parseArgs(argv, mode) {
  const a = { json: false, dryRun: false, resume: null, skipMerge: false, limit: null, token: null, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--skip-merge' && mode === 'sync') a.skipMerge = true;
    else if (t === '--resume') { const v = argv[++i]; if (!v || !RUN_ID_RE.test(v)) { a.error = '--resume needs a RUN_ID'; return a; } a.resume = v; }
    else if (t === '--limit') { const v = argv[++i]; if (!v || !/^\d+$/.test(v) || Number(v) < 1) { a.error = '--limit must be a positive integer'; return a; } a.limit = Number(v); }
    else if (t === '--approve-token' && mode === 'merge') { const v = argv[++i]; if (!v || v.startsWith('--')) { a.error = '--approve-token needs a TOKEN'; return a; } a.token = v; }
    else { a.error = `unknown argument: ${t}`; return a; }
  }
  return a;
}

// ---------- markers / run log ----------
const markerRel = (runId, id) => `.brain/super-sync-markers/${runId}/${id}.json`;
function readMarker(root, runId, id) { try { return JSON.parse(readFileSync(join(root, markerRel(runId, id)), 'utf8')); } catch { return null; } }
function findCompleteRun(root, hash) {
  try {
    for (const d of readdirSync(join(root, '.brain', 'super-sync-markers')).sort()) if (d.endsWith(`-${hash}`) && existsSync(join(root, markerRel(d, 'S12')))) return d;
  } catch { /* no markers yet */ }
  return null;
}
function findOpenRun(root, hash) {
  try {
    const hit = readdirSync(join(root, '.brain', 'super-sync-markers')).sort().filter((d) => d.endsWith(`-${hash}`) && !existsSync(join(root, markerRel(d, 'S12'))));
    return hit.length ? hit[hit.length - 1] : null;
  } catch { return null; }
}

// ---------- lock ----------
const LOCK_REL = '.brain/super-sync-lock';
function acquireLock(ctx) {
  try { lockfile(ctx, LOCK_REL); return true; } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(readFileSync(join(ctx.root, LOCK_REL), 'utf8'));
    let alive = false;
    try { process.kill(pid, 0); alive = Number.isInteger(pid) && pid > 0; } catch (k) { alive = k.code === 'EPERM'; }
    if (alive && pid !== process.pid) return false;
    rm(ctx, LOCK_REL);
    try { lockfile(ctx, LOCK_REL); return true; } catch { return false; }
  }
}

// ---------- dial translation (A3) ----------
// 12 steps -> sync-dial v2's shape: the A3 bands (ACTIVE/BACKLOG/DONE/STALL/ERROR/IDLE) plus the dial's own step + percent + reason enum.
export function dialFor({ status, current, failure }) {
  const row = STEP_TABLE.find((s) => s.id === current);
  if (status === 'already-complete' || status === 'dry-run') return { band: 'IDLE', step: 'idle', percent: 100, label: 'synced', reason: null, words: IDLE_WORDS };
  if (status === 'failed') {
    const step = row && Object.hasOwn(STEP_BANDS, row.dialStep) ? row.dialStep : null;
    const stall = !!(failure && failure.stall);
    const reason = stall ? 'infra' : failure && failure.code === 'GATE_DOWN' ? 'gate-error' : 'step-failed';
    return { band: stall ? 'STALL' : 'ERROR', step: 'failed', failed_step: step, percent: step ? STEP_BANDS[step].lo : 0, label: 'failed', reason, words: step ? `Sync failed at ${step}` : 'Sync failed' };
  }
  if (status === 'stopped_awaiting_approval') return { band: 'BACKLOG', step: 'merge', percent: STEP_BANDS.merge.lo, label: 'awaiting approval', reason: null, words: STEP_BANDS.merge.words };
  if (status === 'complete') return { band: 'IDLE', step: 'idle', percent: 100, label: 'synced', reason: null, words: IDLE_WORDS };
  const step = row ? row.dialStep : 'peek';
  return { band: row ? row.band : 'ACTIVE', step, percent: STEP_BANDS[step]?.lo ?? 0, label: 'syncing', reason: null, words: STEP_BANDS[step]?.words ?? '' };
}
export const DIAL_SHAPE = Object.freeze({ steps: DIAL_STEPS, reasons: REASONS, bands: ['ACTIVE', 'BACKLOG', 'DONE', 'STALL', 'ERROR', 'IDLE'] });

// ---------- planning (dry-run) ----------
export function planSteps(ctx) {
  return STEP_TABLE.map((s) => {
    const inMode = ctx.mode === 'sync' ? s.sync : s.merge;
    let predicted = 'run'; let reason = null;
    if (!inMode) { predicted = 'skip'; reason = 'not-in-merge-half'; }
    else if (ctx.skipMerge && STEP_IDS.indexOf(s.id) > STEP_IDS.indexOf(SKIP_MERGE_LAST)) { predicted = 'skip'; reason = 'skip-merge'; }
    else if (ctx.runId && ctx.markersPresent && readMarker(ctx.root, ctx.runId, s.id)) { predicted = 'skip'; reason = 'marker'; }
    else if (s.id === 'S4' && !rawBatch(ctx.root).length) { predicted = 'skip'; reason = 'no raw captures'; }
    else if ((s.id === 'S5' || s.id === 'S6') && ctx.mode === 'merge' && !pendingProposals(ctx).length) { predicted = 'skip'; reason = 'no new proposals'; }
    else if ((s.id === 'S5' || s.id === 'S6') && ctx.mode === 'sync' && !rawBatch(ctx.root).length && !pendingProposals(ctx).length) { predicted = 'skip'; reason = 'no new proposals'; }
    else if (s.id === 'S9' && !readProposals(ctx.root).some((p) => p.state === 'confirmed')) { predicted = 'skip'; reason = 'nothing merged'; }
    else if (s.id === 'S11') { predicted = 'skip'; reason = 'dry-run'; }
    return { id: s.id, name: s.name, predicted, reason };
  });
}

// ---------- the run ----------
// opts: { mode:'sync'|'merge', root, env, args (parseArgs result), exec?, onStep?, killAfter?, relayTimeout? }
// Returns the report object (never prints). report.exit carries the exit code.
export async function runPipeline(opts) {
  const root = resolve(opts.root);
  const env = opts.env || process.env;
  const a = opts.args || parseArgs([], opts.mode);
  const ctx = {
    root, env, mode: opts.mode, limit: a.limit, skipMerge: a.skipMerge, dryRun: a.dryRun,
    token: a.token || env.BRAIN_APPROVE_TOKEN || null,
    exec: opts.exec || defaultExec, relayTimeout: opts.relayTimeout || (/^\d{1,3}s$/.test(env.SUPER_SYNC_RELAY_TIMEOUT || '') ? env.SUPER_SYNC_RELAY_TIMEOUT : '90s'), results: {}, writes: [], warnings: [], runId: null,
    warn(line) { this.warnings.push(line); },
  };
  const command = opts.mode === 'sync' ? 'super-sync' : 'super-merge';
  const startedMs = Date.now();
  const base = { command, cost_usd: 0, dry_run: a.dryRun };

  // run id
  let runId; let hash; let resumed = false;
  if (a.resume) {
    runId = a.resume; hash = runId.split('-').pop(); resumed = true;
    const meta = (() => { try { return JSON.parse(readFileSync(join(root, '.brain', 'super-sync-markers', runId, '_run.json'), 'utf8')); } catch { return null; } })();
    if (!meta) return { ...base, status: 'failed', exit: 1, run_id: runId, errors: [{ code: 'UNKNOWN_RUN', message: `no run ${runId} under .brain/super-sync-markers/` }], steps: [], merge: 'not-run', eta: null, tag: null, dial: dialFor({ status: 'failed', current: 'S1', failure: { code: 'UNKNOWN_RUN' } }) };
    if (meta.mode !== opts.mode) return { ...base, status: 'usage', exit: 2, run_id: runId, errors: [{ code: 'MODE_MISMATCH', message: `run ${runId} was a ${meta.mode} run; resume it with brain super-${meta.mode}` }], steps: [] };
  } else {
    ({ runId, hash } = computeRunId({ root, mode: opts.mode, env }));
    const done = findCompleteRun(root, hash);
    if (done) {
      return { ...base, status: 'already-complete', exit: 0, run_id: done, noop: true, steps: [], merge: 'not-run', eta: null, tag: `super-sync-${done}`, counts: { proposals_in: 0, facts_merged: 0 }, dial: dialFor({ status: 'already-complete' }), errors: [], duration_ms: Date.now() - startedMs };
    }
    const open = findOpenRun(root, hash);
    if (open) { runId = open; resumed = true; }
  }
  ctx.runId = runId;

  // dry-run: list the steps with predicted skips; execute and write nothing
  if (a.dryRun) {
    ctx.markersPresent = resumed || existsSync(join(root, '.brain', 'super-sync-markers', runId));
    const plan = planSteps(ctx);
    return { ...base, status: 'dry-run', exit: 0, run_id: runId, resumed, steps: plan.map((p) => ({ id: p.id, name: p.name, status: `predicted-${p.predicted}`, skip_reason: p.reason })), merge: opts.mode === 'sync' && a.skipMerge ? 'skipped' : 'not-run', eta: null, tag: null, counts: { proposals_in: 0, facts_merged: 0 }, dial: dialFor({ status: 'dry-run' }), errors: [], duration_ms: Date.now() - startedMs };
  }

  if (!acquireLock(ctx)) return { ...base, status: 'failed', exit: 3, run_id: runId, errors: [{ code: 'LOCK_HELD', message: 'another super-sync/super-merge run holds .brain/super-sync-lock' }], steps: [], merge: 'not-run', eta: null, tag: null, dial: dialFor({ status: 'failed', current: 'S1', failure: { code: 'LOCK_HELD' } }) };
  const startedAt = nowIso(env);
  const rows = []; const errors = []; let failure = null; let current = 'S1'; let exit = 0; let stopped = false; let ended = false;
  try {
    if (!readMarker(root, runId, '_run')) wr(ctx, `.brain/super-sync-markers/${runId}/_run.json`, JSON.stringify({ run_id: runId, mode: opts.mode, started_at: startedAt, skip_merge: a.skipMerge }) + '\n');
    for (const step of STEP_TABLE) {
      if (step.id === 'S12') break;
      current = step.id;
      const row = { id: step.id, name: step.name, status: 'done', code: null, duration_ms: 0 };
      rows.push(row);
      const inMode = opts.mode === 'sync' ? step.sync : step.merge;
      if (!inMode) { row.status = 'skipped'; row.code = 'NOT_IN_MERGE_HALF'; continue; }
      if (a.skipMerge && STEP_IDS.indexOf(step.id) > STEP_IDS.indexOf(SKIP_MERGE_LAST)) { row.status = 'skipped'; row.code = 'SKIP_MERGE'; continue; }
      const mk = readMarker(root, runId, step.id);
      if (mk) { // marker reuse: a completed step never re-runs unless its input sha changed
        const want = step.inputSha ? step.inputSha(ctx) : mk.input_sha;
        if (want === mk.input_sha) { ctx.results[step.id] = mk.result || {}; row.status = 'reused'; row.code = mk.code || null; continue; }
      }
      const why = step.skipIf ? step.skipIf(ctx) : null;
      const t0 = Date.now();
      let out;
      try {
        if (why) out = { status: 'skipped', code: 'SKIPPED', result: { skipped: why } };
        else { if (opts.onStep) opts.onStep(step.id); out = await step.run(ctx); }
      } catch (e) {
        row.duration_ms = Date.now() - t0;
        const code = e instanceof StepError ? e.code : step.failCode || 'STEP_FAILED';
        const msg = e.message || code;
        row.code = code;
        if (e instanceof StepError && e.stopped) { row.status = 'stopped'; stopped = true; ctx.results[step.id] = { refused: code }; errors.push({ step: step.id, code, message: msg }); exit = 1; break; }
        if (step.policy === 'SKIP') { row.status = 'skipped'; ctx.warn(`${step.id} ${code}: ${msg}`); ctx.results[step.id] = {}; continue; }
        row.status = 'failed';
        failure = { step: step.id, code, message: msg, stall: !!(e instanceof StepError && e.stall) };
        errors.push(failure);
        exit = e instanceof StepError && e.exit ? e.exit : 1;
        console.error(`SUPER_SYNC_STEP_FAILED step=${step.id} code=${code}`);
        break;
      }
      row.duration_ms = Date.now() - t0;
      row.status = out.status || 'done'; row.code = out.code || null;
      ctx.results[step.id] = out.result || {};
      if (out.result?.warning) ctx.warn(`${step.id} ${out.result.warning}`);
      // markers are written for done AND skipped steps (resume must not re-run either); an aborted/stopped step writes none
      wr(ctx, markerRel(runId, step.id), JSON.stringify({ step: step.id, status: row.status, code: row.code, exit: 0, input_sha: step.inputSha ? step.inputSha(ctx) : '', at: nowIso(env), result: out.result || {} }) + '\n');
      if (opts.killAfter === step.id) throw Object.assign(new Error(`simulated crash after ${step.id}`), { simulated: true });
    }
    ended = true;
  } finally {
    if (!ended && !failure && !stopped) { // crash path (exception): leave the lock released and the run resumable
      try { rm(ctx, LOCK_REL); } catch { /* best effort */ }
    }
  }

  // ---- S12 report (best-effort, never fails the run) ----
  const status = failure ? 'failed' : stopped ? 'stopped_awaiting_approval' : 'complete';
  const s8 = ctx.results.S8 || {};
  const merge = a.skipMerge ? 'skipped' : stopped ? (errors[0].code === 'REFUSED_NO_TOKEN' ? 'refused_no_token' : 'refused_bad_token') : failure && failure.step === 'S8' ? 'failed' : !ctx.results.S8 ? 'not-run' : s8.facts_merged ? 'merged' : 'nothing-to-merge';
  const tag = ctx.results.S11?.tag || null;
  for (const step of STEP_TABLE) if (step.id !== 'S12' && !rows.some((r) => r.id === step.id)) rows.push({ id: step.id, name: step.name, status: 'not-run', code: null, duration_ms: 0 });
  rows.sort((x, y) => STEP_IDS.indexOf(x.id) - STEP_IDS.indexOf(y.id));
  const s12 = { id: 'S12', name: 'report', status: 'done', code: null, duration_ms: 0 };
  rows.push(s12);
  const report = {
    ...base, status, exit, run_id: runId, resumed, started_at: startedAt, ended_at: null,
    steps: rows, merge, eta: ctx.results.S2?.eta ?? null, tag,
    counts: { proposals_in: ctx.results.S4?.proposals ?? newProposals(ctx).length, proposals_staged: ctx.results.S4?.staged?.length ?? 0, facts_merged: s8.facts_merged ?? 0 },
    checkpoints: ctx.results.S10 || null, advisory: ctx.results.S5 ? { gates_findings: ctx.results.S5.findings ?? 0, file: '.brain/super-sync-gates-advisory.json' } : null,
    warnings: ctx.warnings, errors, dial: dialFor({ status, current: failure ? failure.step : stopped ? 'S8' : 'S12', failure }),
  };
  const t12 = Date.now();
  try {
    report.ended_at = nowIso(env);
    report.duration_ms = Date.now() - startedMs;
    const runRow = { run_id: runId, command, mode: opts.mode, status, merge, started_at: startedAt, ended_at: report.ended_at, steps: rows.map((r) => ({ id: r.id, status: r.status, code: r.code, duration_ms: r.duration_ms })), proposals_in: report.counts.proposals_in, facts_merged: report.counts.facts_merged, tag, cost_usd: 0 };
    ap(ctx, '.brain/super-sync-runs.jsonl', JSON.stringify(runRow) + '\n');
    // sync-report row (the dial/log owner): ok row on a completed full press, failure row on abort; "stopped" is not a failure
    if (status === 'complete' && !a.skipMerge) {
      const args = ['--ok-log', '--run-id', runId, '--proposals-new', String(report.counts.proposals_staged), '--duration-s', String(Math.round((Date.now() - startedMs) / 1000))];
      if (tag) args.push('--tag', tag);
      const rr = node(ctx, 'sync-report.mjs', args, 30000);
      if (rr.code !== 0) throw new Error(`sync-report exit ${rr.code}`);
    } else if (status === 'failed') {
      const row = STEP_TABLE.find((s) => s.id === failure.step);
      const args = ['--failure', report.dial.reason, '--run-id', runId];
      if (row && Object.hasOwn(STEP_BANDS, row.dialStep)) args.push('--step', row.dialStep);
      const rr = node(ctx, 'sync-report.mjs', args, 30000);
      if (rr.code !== 0) throw new Error(`sync-report exit ${rr.code}`);
    }
    if (status === 'complete') wr(ctx, markerRel(runId, 'S12'), JSON.stringify({ step: 'S12', status: 'done', at: report.ended_at, run_id: runId }) + '\n');
  } catch (e) { // A5: no run is ever invisible
    s12.status = 'failed'; s12.code = 'REPORT_ERROR';
    report.report_error = e.message;
    try { ap(ctx, '.brain/super-sync-runs-errors.jsonl', JSON.stringify({ run_id: runId, command, status, merge, steps: rows, tag, cost_usd: 0, report_error: e.message }) + '\n'); } catch { /* last resort: the report below still carries report_error */ }
    if (status === 'complete') { try { wr(ctx, markerRel(runId, 'S12'), JSON.stringify({ step: 'S12', status: 'report-error', run_id: runId }) + '\n'); } catch { /* ignore */ } }
  }
  s12.duration_ms = Date.now() - t12;
  try { rm(ctx, LOCK_REL); } catch { /* best effort */ }
  report.writes = ctx.writes;
  return report;
}

// ---------- rendering ----------
export function renderText(r) {
  if (r.status === 'usage' || (r.errors?.length && !r.steps?.length)) return `${r.command}: ${r.errors[0].code}: ${r.errors[0].message}`;
  const L = [`${r.command} ${r.run_id} — ${r.status}${r.resumed ? ' (resumed)' : ''}${r.dry_run ? ' [dry-run, nothing written]' : ''}`];
  if (r.status === 'already-complete') { L.push('  already-complete: this input was fully processed — NOOP (double-press safe)'); return L.join('\n'); }
  for (const s of r.steps) L.push(`  ${s.id.padEnd(3)} ${s.name.padEnd(12)} ${s.status}${s.code ? ` (${s.code})` : ''}${s.skip_reason ? ` — ${s.skip_reason}` : ''}`);
  if (!r.dry_run) {
    L.push(`  merge: ${r.merge} · proposals in ${r.counts.proposals_in} · facts merged ${r.counts.facts_merged} · tag ${r.tag ?? 'none'} · eta ${r.eta ? r.eta.eta_words : 'null'}`);
    L.push(`  dial: ${r.dial.band} / ${r.dial.step} ${r.dial.percent}%`);
    for (const e of r.errors) L.push(`  ERROR ${e.step} ${e.code}: ${e.message}`);
    for (const w of r.warnings || []) L.push(`  warn: ${w}`);
    if (r.status === 'stopped_awaiting_approval') L.push(`  stopped (not failed): resume with brain ${r.command} --resume ${r.run_id}${r.command === 'super-merge' ? ' --approve-token <T>' : ' (token via BRAIN_APPROVE_TOKEN)'}`);
    if (r.report_error) L.push(`  report_error: ${r.report_error} (logged to .brain/super-sync-runs-errors.jsonl)`);
  }
  return L.join('\n');
}

// CLI entry shared by brain.mjs and the direct script: returns {code, out, err}; the caller prints.
export async function runSuperSyncCli(mode, argv, { root, env = process.env, exec, relayTimeout } = {}) {
  const a = parseArgs(argv, mode);
  const cmd = `super-${mode}`;
  if (a.error) return { code: 2, out: '', err: `brain ${cmd}: ${a.error}\n${SUPER_SYNC_USAGE}` };
  const r = await runPipeline({ mode, root, env, args: a, exec, relayTimeout });
  const { writes, ...pub } = r;
  return { code: r.exit, out: a.json ? JSON.stringify(pub, null, 2) : renderText(r), err: r.exit === 2 ? `brain ${cmd}: ${r.errors[0].message}` : '' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const mode = cmd === 'super-merge' ? 'merge' : cmd === 'super-sync' ? 'sync' : null;
  if (!mode) { console.error(SUPER_SYNC_USAGE); process.exitCode = 2; } else {
    const root = resolve(process.env.BRAIN_ROOT || join(HERE, '..'));
    const r = await runSuperSyncCli(mode, rest, { root });
    if (r.out) console.log(r.out);
    if (r.err) console.error(r.err);
    process.exitCode = r.code;
  }
}
