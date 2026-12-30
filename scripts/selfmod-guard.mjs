#!/usr/bin/env node
// selfmod-guard.mjs — Phase 7D: council-gated self-modification governance.
// LOCAL-ONLY — VM-local process gate answering one question: "may this
// self-modification land?" The always-awake core may change its own
// machinery (scripts/, config/, core/) ONLY on a feature branch, and the
// merge into master requires a council approval token (the existing tokenOf
// mechanism in core.mjs, new scope `selfmod-merge`, bound to the branch
// name + its tree sha, fail-closed on drift). Package installs check the
// pinned allowlist `config/pinned-packages.json`.
//
// READ-ONLY w.r.t. content: it guards process, never writes brain content.
// The only writes it ever makes are council-escalation rows to the VM-local
// selfmod-guard.log (one stderr line + one JSONL row per refusal, packet A-3).
//
// Enforcement triggers (packet R-6):
//   (a) pre-push git hook -> `node scripts/selfmod-guard.mjs --hook`
//   (b) coordinator runs `brain selfmod-check` before ANY merge of a self-mod branch
//   (c) the merge requires the approval token (verified here, bound like sync-merge)
//
// 7D is partial by design (packet A-4): branch/PR gate + package installs only.
// Broader self-mod (script rewrites, knowledge-schema changes) gets future scenes.
import { readFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { builtinModules } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------- constants ----------
export const SELF_MOD_DIRS = ['scripts/', 'config/', 'core/'];
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const ZEROS_RE = /^0+$/;
const SELF_MOD_LOG = 'selfmod-guard.log';
const TRAILER_RE = /Selfmod-Approval:\s*(T-[0-9a-f]{16})/;
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

const defaultRepoRoot = () => join(SCRIPT_DIR, '..');
const resolveRoot = (o) => (o && o.root) || process.env.BRAIN_ROOT || defaultRepoRoot();
const resolveStateDir = (o) =>
  (o && o.stateDir) || process.env.SELFMOD_STATE_DIR || join(homedir(), 'workspace', 'brain-bridge');

// The id format used in scope:selfmod-merge approval lines (see SELFMOD_LINE_RE below).
export const selfmodIdFor = (branch, treeSha) => `branch:${branch}:sha256:${treeSha}`;

function git(repo, args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// Dynamic core import, cache-busted per root: tests point BRAIN_ROOT at a temp
// dir, and core.mjs freezes its ROOT at import time, so each distinct root
// needs its own module instance (approval-token.test.mjs precedent).
async function loadCore(root) {
  const url = new URL('./core.mjs', import.meta.url).href + `?sgroot=${encodeURIComponent(root)}`;
  return import(url);
}

// ---------- path classification ----------
export function isSelfmodPath(relpath) {
  const p = String(relpath).replace(/^\.\//, '');
  return SELF_MOD_DIRS.some((d) => p === d.slice(0, -1) || p.startsWith(d));
}

// ---------- args ----------
const USAGE = 'usage: node selfmod-guard.mjs [--json] [--branch B] [--base BASE] [--token T-...] [--check-install <spec>] [--hook]';
export function parseArgs(argv) {
  const r = { json: false, branch: null, base: 'master', token: null, checkInstall: null, hook: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') r.json = true;
    else if (a === '--hook') r.hook = true;
    else if (a === '--branch' || a === '--base' || a === '--token' || a === '--check-install') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) return { ...r, error: `${a} needs a value` };
      if (a === '--branch') r.branch = v;
      else if (a === '--base') r.base = v;
      else if (a === '--token') r.token = v;
      else r.checkInstall = v;
    } else if (a.startsWith('--')) return { ...r, error: `unknown flag ${a}` };
    else return { ...r, error: `unexpected argument ${a}` };
  }
  return r;
}

// ---------- allowlist ----------
export function loadAllowlist(root) {
  const p = join(root, 'config', 'pinned-packages.json');
  let raw;
  try { raw = readFileSync(p, 'utf8'); }
  catch { return { ok: false, why: `allowlist unreadable: ${p}` }; }
  let j;
  try { j = JSON.parse(raw); }
  catch { return { ok: false, why: 'allowlist is not valid JSON' }; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false, why: 'allowlist must be an object' };
  if (!j.allowed || typeof j.allowed !== 'object' || Array.isArray(j.allowed)) {
    return { ok: false, why: 'allowlist.allowed must be an object' };
  }
  for (const [k, v] of Object.entries(j.allowed)) {
    if (typeof v !== 'string' || !v) return { ok: false, why: `allowlist.allowed[${k}] must be a non-empty version string` };
  }
  if (typeof j.updated !== 'string') return { ok: false, why: 'allowlist.updated must be a string' };
  if (typeof j.note !== 'string') return { ok: false, why: 'allowlist.note must be a string' };
  return { ok: true, allowed: j.allowed, updated: j.updated, note: j.note };
}

// ---------- package gate ----------
const BUILTINS = new Set(builtinModules);
export function isBuiltinOrLocal(spec) {
  const s = String(spec);
  if (s.startsWith('node:')) return true;
  if (BUILTINS.has(s)) return true;
  return s.startsWith('./') || s.startsWith('../') || s.startsWith('/') || s.startsWith('file:');
}

export function parseInstallSpec(spec) {
  let s = String(spec || '').trim();
  if (!s) return { error: 'empty spec' };
  if (/\s/.test(s)) return { error: 'whitespace in spec' };
  if (s.startsWith('npm:')) s = s.slice(4);
  if (!s) return { error: 'empty spec' };
  const at = s.lastIndexOf('@');
  let name, version;
  if (at <= 0) { name = s; version = undefined; }
  else { name = s.slice(0, at); version = s.slice(at + 1); }
  if (!name) return { error: 'empty package name' };
  if (version === '') return { error: 'empty version' };
  return { name, version };
}

export async function checkInstall(spec, opts = {}) {
  const root = resolveRoot(opts);
  const s = String(spec || '').trim();
  if (isBuiltinOrLocal(s)) return { ok: true, kind: 'builtin-or-local' };
  const p = parseInstallSpec(s);
  if (p.error) return { ok: false, why: 'BAD_SPEC', detail: p.error };
  const allow = loadAllowlist(root);
  if (!allow.ok) return { ok: false, why: 'ALLOWLIST_UNREADABLE', detail: allow.why };
  if (p.version === undefined) return { ok: false, why: 'UNPINNED', name: p.name };
  const pinned = allow.allowed[p.name];
  if (pinned === undefined) {
    await escalate(opts, 'OFF_ALLOWLIST', { spec: s, name: p.name, version: p.version });
    return { ok: false, why: 'OFF_ALLOWLIST', name: p.name, version: p.version };
  }
  if (pinned !== p.version) {
    await escalate(opts, 'VERSION_MISMATCH', { spec: s, name: p.name, version: p.version, pinned });
    return { ok: false, why: 'VERSION_MISMATCH', name: p.name, version: p.version, pinned };
  }
  return { ok: true, kind: 'allowlisted', name: p.name, version: p.version };
}

// ---------- council escalation (packet A-3) ----------
// One stderr line + one JSONL row in the VM-local selfmod-guard.log. Every
// refusal path calls this; the row carries the context for the council brief.
export function escalateToCouncil({ logPath, reason, context = {} }) {
  const row = { at: new Date().toISOString(), reason, context };
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(logPath, JSON.stringify(row) + '\n');
  process.stderr.write(`SELF-MOD COUNCIL ESCALATION: ${reason}\n`);
  return row;
}
function escalate(opts, reason, context) {
  return escalateToCouncil({ logPath: join(resolveStateDir(opts), SELF_MOD_LOG), reason, context });
}

// ---------- selfmod-merge approval tokens ----------
// Scope-owned parsing, demands.mjs precedent (DA_RE): the guard parses
// scope:selfmod-merge lines with its own strict regex and derives the token
// via core.mjs tokenOf — core.mjs itself stays untouched (pin test).
// Line: APPROVAL <ISO-ts> | scope:selfmod-merge | ids:branch:<name>:sha256:<tree> | session:<id> | said:"..."
// <tree> is the git tree object id (`git rev-parse <branch>^{tree}`, 40 hex) at approval time.
// Any new commit on the branch after he approved changes the tree, so the token stops
// verifying (fail-closed, same binding discipline as the sync-merge proposal tokens).
const SELFMOD_LINE_RE = /^APPROVAL (\S+) \| scope:selfmod-merge \| ids:branch:(.+):sha256:([0-9a-f]{40}(?:[0-9a-f]{24})?) \| session:(\S+) \| said:"(.+)"$/;

async function loadSelfmodApprovals(root) {
  const core = await loadCore(root);
  const p = join(root, 'core', 'approvals', 'session-log.md');
  const out = [];
  if (!existsSync(p)) return { approvals: out };
  for (const raw of readFileSync(p, 'utf8').split('\n')) {
    const line = raw.trim();
    const m = SELFMOD_LINE_RE.exec(line);
    if (!m) continue;
    out.push({ token: core.tokenOf(line), at: m[1], branch: m[2], tree: m[3], session: m[4], said: m[5], line });
  }
  return { approvals: out };
}

export async function verifySelfmodToken({ root, token, branch, treeSha }) {
  if (!token) return { ok: false, why: 'no token supplied' };
  const { approvals } = await loadSelfmodApprovals(root);
  const a = approvals.find((x) => x.token === token);
  if (!a) return { ok: false, why: 'token does not match any scope:selfmod-merge line in core/approvals/session-log.md' };
  if (a.branch !== branch || a.tree !== treeSha) {
    return { ok: false, why: 'token does not cover this branch+tree (branch advanced after approval?)' };
  }
  const at = Date.parse(a.at);
  if (Number.isNaN(at)) return { ok: false, why: 'approval timestamp unparseable' };
  if (at > Date.now()) return { ok: false, why: 'approval timestamp is in the future' };
  return { ok: true, approval: a };
}
export function branchTreeSha(repo, branch) {
  return git(repo, ['rev-parse', `${branch}^{tree}`]);
}

export function branchSelfmodFiles(repo, branch, base = 'master') {
  const out = git(repo, ['diff', '--name-only', `${base}...${branch}`]);
  if (!out) return [];
  return out.split('\n').map((s) => s.trim()).filter(isSelfmodPath).sort();
}

export async function checkMergeGate({ repo, branch, base = 'master', token = null, root = null, stateDir = null } = {}) {
  // Branch shape first (fail-closed): self-mod work must live on a feature branch.
  if (branch === 'master' || branch === 'main') {
    const files = branchSelfmodFiles(repo, branch, base);
    await escalate({ stateDir }, 'SELF_MOD_ON_MASTER', { branch, base, files });
    return { ok: false, why: 'SELF_MOD_ON_MASTER', selfmod: true, files };
  }
  const files = branchSelfmodFiles(repo, branch, base);
  if (!files.length) return { ok: true, selfmod: false };
  const treeSha = branchTreeSha(repo, branch);
  const ctx = { branch, base, files, treeSha };
  if (!token) {
    await escalate({ stateDir }, 'NO_TOKEN', ctx);
    return { ok: false, why: 'NO_TOKEN', selfmod: true, files, treeSha };
  }
  const v = await verifySelfmodToken({ root: resolveRoot({ root }), token, branch, treeSha });
  if (!v.ok) {
    await escalate({ stateDir }, 'TOKEN_INVALID', { ...ctx, tokenWhy: v.why });
    return { ok: false, why: `TOKEN_INVALID: ${v.why}`, selfmod: true, files, treeSha };
  }
  return { ok: true, selfmod: true, files, treeSha, approval: v.approval };
}

// Merge-time approval check for the pre-push hook: the trailer token must be a
// scope:selfmod-merge approval whose bound tree equals the merge's second
// parent tree (the feature-branch state the council approved).
export async function verifyMergeApproval({ root = null, token, treeSha } = {}) {
  const r = resolveRoot({ root });
  const { approvals } = await loadSelfmodApprovals(r);
  const a = approvals.find((x) => x.token === token);
  if (!a) return { ok: false, why: 'token does not match any scope:selfmod-merge line in core/approvals/session-log.md' };
  if (a.tree !== treeSha) {
    return { ok: false, why: 'token tree does not match the merged tree (branch advanced after approval?)' };
  }
  const at = Date.parse(a.at);
  if (Number.isNaN(at)) return { ok: false, why: 'approval timestamp unparseable' };
  if (at > Date.now()) return { ok: false, why: 'approval timestamp is in the future' };
  return { ok: true, branch: a.branch, approval: a };
}

// ---------- pre-push hook mode ----------
export async function checkPrePush({ repo, lines, root = null, stateDir = null } = {}) {
  const verdicts = [];
  let allOk = true;
  for (const raw of lines) {
    const parts = String(raw).trim().split(/\s+/);
    if (parts.length < 4) continue;
    const [localRef, localSha, remoteRef, remoteSha] = parts;
    if (remoteRef !== 'refs/heads/master' && remoteRef !== 'refs/heads/main') {
      verdicts.push({ ref: remoteRef, ok: true, why: 'not a guarded branch (merge gate runs at merge time)' });
      continue;
    }
    if (ZEROS_RE.test(localSha)) {
      verdicts.push({ ref: remoteRef, ok: true, why: 'branch deletion is not a self-mod push' });
      continue;
    }
    const old = ZEROS_RE.test(remoteSha) ? EMPTY_TREE : remoteSha;
    const files = git(repo, ['diff', '--name-only', old, localSha])
      .split('\n').map((s) => s.trim()).filter(Boolean);
    const selfmod = files.filter(isSelfmodPath);
    if (!selfmod.length) {
      verdicts.push({ ref: remoteRef, ok: true, why: 'no self-mod files in pushed range' });
      continue;
    }
    const parents = git(repo, ['rev-list', '--parents', '-n', '1', localSha]).split(/\s+/).filter(Boolean);
    if (parents.length <= 2) {
      await escalate({ stateDir }, 'DIRECT_SELF_MOD_PUSH', { ref: remoteRef, files: selfmod });
      verdicts.push({ ref: remoteRef, ok: false, why: 'DIRECT_SELF_MOD_PUSH', detail: 'self-mod changes must land via a merge commit from a feature branch' });
      allOk = false;
      continue;
    }
    const msg = git(repo, ['log', '-1', '--format=%B', localSha]);
    const tm = TRAILER_RE.exec(msg);
    if (!tm) {
      await escalate({ stateDir }, 'NO_MERGE_APPROVAL', { ref: remoteRef, files: selfmod });
      verdicts.push({ ref: remoteRef, ok: false, why: 'NO_MERGE_APPROVAL', detail: 'merge commit carries no Selfmod-Approval trailer' });
      allOk = false;
      continue;
    }
    const secondTree = git(repo, ['rev-parse', `${localSha}^2^{tree}`]);
    const v = await verifyMergeApproval({ root, token: tm[1], treeSha: secondTree });
    if (!v.ok) {
      await escalate({ stateDir }, 'MERGE_APPROVAL_INVALID', { ref: remoteRef, files: selfmod, why: v.why });
      verdicts.push({ ref: remoteRef, ok: false, why: `MERGE_APPROVAL_INVALID: ${v.why}` });
      allOk = false;
      continue;
    }
    verdicts.push({ ref: remoteRef, ok: true, why: 'merge approval verified', branch: v.branch });
  }
  return { ok: allOk, verdicts };
}

// ---------- CLI ----------
function renderText(verdict) {
  if (verdict.verdicts) {
    return verdict.verdicts.map((v) => `selfmod-guard: ${v.ok ? 'ok' : 'REFUSE'} ${v.ref} — ${v.why}`).join('\n');
  }
  const v = verdict;
  if (v.ok) {
    if (v.selfmod === false) return 'selfmod-guard: ok — not self-mod work, gate trivially satisfied';
    if (v.kind) return `selfmod-guard: ok — package ${v.kind}${v.name ? ` (${v.name}@${v.version})` : ''}`;
    return `selfmod-guard: ok — self-mod merge approved${v.treeSha ? ` (tree ${v.treeSha.slice(0, 12)})` : ''}`;
  }
  return `selfmod-guard: REFUSE ${v.why}`;
}

async function main(argv) {
  const a = parseArgs(argv);
  if (a.error) { console.error(a.error); console.error(USAGE); process.exit(2); }
  const root = resolveRoot({});
  const stateDir = resolveStateDir({});
  let verdict;
  if (a.hook) {
    let repo;
    try { repo = git(process.cwd(), ['rev-parse', '--show-toplevel']); }
    catch { console.error('selfmod-guard: not a git repo'); process.exit(2); }
    const stdin = readFileSync(0, 'utf8');
    const lines = stdin.split('\n').filter((l) => l.trim());
    verdict = await checkPrePush({ repo, lines, root, stateDir });
    if (a.json) console.log(JSON.stringify(verdict, null, 2));
    else if (verdict.ok) console.log('selfmod-guard: push ok');
    else for (const v of verdict.verdicts) if (!v.ok) console.error(`selfmod-guard: refused ${v.ref} — ${v.why}`);
    process.exit(verdict.ok ? 0 : 1);
  }
  if (a.checkInstall) verdict = await checkInstall(a.checkInstall, { root, stateDir });
  else if (a.branch) {
    let repo;
    try { repo = git(process.cwd(), ['rev-parse', '--show-toplevel']); }
    catch { console.error('selfmod-guard: not a git repo'); process.exit(2); }
    verdict = await checkMergeGate({ repo, branch: a.branch, base: a.base, token: a.token, root, stateDir });
  } else { console.error(USAGE); process.exit(2); }
  console.log(a.json ? JSON.stringify(verdict, null, 2) : renderText(verdict));
  process.exit(verdict.ok ? 0 : 1);
}

const isMain = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (isMain) main(process.argv.slice(2)).catch((e) => { console.error(`selfmod-guard failed: ${e.message}`); process.exit(2); });
