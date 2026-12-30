import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  SELF_MOD_DIRS,
  isSelfmodPath,
  parseArgs,
  selfmodIdFor,
  loadAllowlist,
  isBuiltinOrLocal,
  parseInstallSpec,
  checkInstall,
  branchTreeSha,
  branchSelfmodFiles,
  checkMergeGate,
  verifyMergeApproval,
  escalateToCouncil,
  checkPrePush,
} from '../scripts/selfmod-guard.mjs';

// Helper: write file with parent dir creation
function write(dir, rel, content) {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

// Helper: git init fixture
function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 't'], { cwd: dir });
}

// Helper: git branch
function gitBranch(dir, name) {
  execFileSync('git', ['checkout', '-qb', name], { cwd: dir });
}

// Helper: create git commit
function gitCommit(dir, message) {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', message], { cwd: dir });
}

// Helper: build approval line
function approvalLine({ ts, branch, tree, session, said }) {
  return `APPROVAL ${ts} | scope:selfmod-merge | ids:branch:${branch}:sha256:${tree} | session:${session} | said:"${said}"`;
}

// tokenOf formula, documented in scripts/core.mjs: T- + first 16 hex of sha256(trimmed line).
const tokenFor = (line) => `T-${createHash('sha256').update(line.trim()).digest('hex').slice(0, 16)}`;

const GUARD_PATH = fileURLToPath(new URL('../scripts/selfmod-guard.mjs', import.meta.url));

// Helper: read last JSONL line
function readLastJsonl(path) {
  const content = readFileSync(path, 'utf8');
  const lines = content.trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

// ============================================================================
// parseArgs tests
// ============================================================================

test('parseArgs: --json flag', () => {
  const r = parseArgs(['--json']);
  assert.strictEqual(r.json, true);
  assert.strictEqual(r.error, undefined);
});

test('parseArgs: --branch with value', () => {
  const r = parseArgs(['--branch', 'feat/x']);
  assert.strictEqual(r.branch, 'feat/x');
  assert.strictEqual(r.error, undefined);
});

test('parseArgs: --branch without value is error', () => {
  const r = parseArgs(['--branch']);
  assert(r.error);
});

test('parseArgs: --base defaults to master', () => {
  const r = parseArgs([]);
  assert.strictEqual(r.base, 'master');
});

test('parseArgs: --base custom value', () => {
  const r = parseArgs(['--base', 'main']);
  assert.strictEqual(r.base, 'main');
});

test('parseArgs: --token with value', () => {
  const r = parseArgs(['--token', 'T-abc123']);
  assert.strictEqual(r.token, 'T-abc123');
});

test('parseArgs: --check-install with value', () => {
  const r = parseArgs(['--check-install', 'lodash@4.17.21']);
  assert.strictEqual(r.checkInstall, 'lodash@4.17.21');
});

test('parseArgs: --hook flag', () => {
  const r = parseArgs(['--hook']);
  assert.strictEqual(r.hook, true);
});

test('parseArgs: unknown flag is error', () => {
  const r = parseArgs(['--unknown']);
  assert(r.error);
});

test('parseArgs: combined valid flags', () => {
  const r = parseArgs(['--json', '--branch', 'x', '--base', 'main', '--token', 'T-abc']);
  assert.strictEqual(r.json, true);
  assert.strictEqual(r.branch, 'x');
  assert.strictEqual(r.base, 'main');
  assert.strictEqual(r.token, 'T-abc');
  assert.strictEqual(r.error, undefined);
});

// ============================================================================
// isSelfmodPath tests
// ============================================================================

test('isSelfmodPath: scripts/ prefix', () => {
  assert.strictEqual(isSelfmodPath('scripts/g.mjs'), true);
});

test('isSelfmodPath: config/ prefix', () => {
  assert.strictEqual(isSelfmodPath('config/pinned-packages.json'), true);
});

test('isSelfmodPath: core/ prefix', () => {
  assert.strictEqual(isSelfmodPath('core/approvals/log.md'), true);
});

test('isSelfmodPath: knowledge/ not self-mod', () => {
  assert.strictEqual(isSelfmodPath('knowledge/a.md'), false);
});

test('isSelfmodPath: inbox/ not self-mod', () => {
  assert.strictEqual(isSelfmodPath('inbox/proposals/p.md'), false);
});

test('isSelfmodPath: leading ./ stripped', () => {
  assert.strictEqual(isSelfmodPath('./scripts/x.mjs'), true);
  assert.strictEqual(isSelfmodPath('./knowledge/x.md'), false);
});

// ============================================================================
// selfmodIdFor tests
// ============================================================================

test('selfmodIdFor: exact format', () => {
  const id = selfmodIdFor('feat/x', 'abc123def456');
  assert.strictEqual(id, 'branch:feat/x:sha256:abc123def456');
});

// ============================================================================
// loadAllowlist tests
// ============================================================================

test('loadAllowlist: valid file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: { q: '1.0.0' },
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = loadAllowlist(dir);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.allowed, { q: '1.0.0' });
  assert.strictEqual(r.updated, '2024-01-01T00:00:00Z');
  assert.strictEqual(r.note, 'test');
});

test('loadAllowlist: missing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const r = loadAllowlist(dir);
  assert.strictEqual(r.ok, false);
  assert(r.why);
});

test('loadAllowlist: allowed as array is invalid', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: [],
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = loadAllowlist(dir);
  assert.strictEqual(r.ok, false);
});

test('loadAllowlist: missing note field', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
  }));
  const r = loadAllowlist(dir);
  assert.strictEqual(r.ok, false);
});

// ============================================================================
// isBuiltinOrLocal tests
// ============================================================================

test('isBuiltinOrLocal: node:fs', () => {
  assert.strictEqual(isBuiltinOrLocal('node:fs'), true);
});

test('isBuiltinOrLocal: fs builtin', () => {
  assert.strictEqual(isBuiltinOrLocal('fs'), true);
});

test('isBuiltinOrLocal: node:test', () => {
  assert.strictEqual(isBuiltinOrLocal('node:test'), true);
});

test('isBuiltinOrLocal: ./local', () => {
  assert.strictEqual(isBuiltinOrLocal('./x.mjs'), true);
});

test('isBuiltinOrLocal: ../parent', () => {
  assert.strictEqual(isBuiltinOrLocal('../x.mjs'), true);
});

test('isBuiltinOrLocal: /absolute', () => {
  assert.strictEqual(isBuiltinOrLocal('/abs/x'), true);
});

test('isBuiltinOrLocal: file: URL', () => {
  assert.strictEqual(isBuiltinOrLocal('file:pkg.tgz'), true);
});

test('isBuiltinOrLocal: npm package', () => {
  assert.strictEqual(isBuiltinOrLocal('lodash'), false);
});

// ============================================================================
// parseInstallSpec tests
// ============================================================================

test('parseInstallSpec: name@version', () => {
  const r = parseInstallSpec('lodash@4.17.21');
  assert.deepStrictEqual(r, { name: 'lodash', version: '4.17.21' });
});

test('parseInstallSpec: npm:name@version', () => {
  const r = parseInstallSpec('npm:q@1.0.0');
  assert.deepStrictEqual(r, { name: 'q', version: '1.0.0' });
});

test('parseInstallSpec: name only', () => {
  const r = parseInstallSpec('lodash');
  assert.deepStrictEqual(r, { name: 'lodash', version: undefined });
});

test('parseInstallSpec: empty string error', () => {
  const r = parseInstallSpec('');
  assert(r.error);
});

test('parseInstallSpec: name@ with empty version error', () => {
  const r = parseInstallSpec('a@');
  assert(r.error);
});

// ============================================================================
// checkInstall tests
// ============================================================================

test('checkInstall: builtin spec', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = await checkInstall('node:fs', { root: dir });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.kind, 'builtin-or-local');
});

test('checkInstall: off-allowlist escalates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = await checkInstall('left-pad@1.3.0', { root: dir });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'OFF_ALLOWLIST');
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'OFF_ALLOWLIST');
});

test('checkInstall: unpinned version', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = await checkInstall('left-pad', { root: dir });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'UNPINNED');
});

test('checkInstall: allowlisted version match', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: { q: '1.0.0' },
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = await checkInstall('q@1.0.0', { root: dir });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.kind, 'allowlisted');
  assert.strictEqual(r.name, 'q');
  assert.strictEqual(r.version, '1.0.0');
});

test('checkInstall: version mismatch escalates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: { q: '1.0.0' },
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const r = await checkInstall('q@2.0.0', { root: dir });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'VERSION_MISMATCH');
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'VERSION_MISMATCH');
});

test('checkInstall: unreadable allowlist', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  mkdirSync(join(dir, 'config'), { recursive: true });
  // Don't create the file at all
  const r = await checkInstall('q@1.0.0', { root: dir });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'ALLOWLIST_UNREADABLE');
});

// ============================================================================
// checkMergeGate tests
// ============================================================================

test('checkMergeGate: self-mod on master branch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'scripts/init.mjs', 'console.log("init")');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitCommit(dir, 'add scripts');
  const r = await checkMergeGate({
    repo: dir,
    branch: 'master',
    base: 'master',
    token: 'T-abc123',
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'SELF_MOD_ON_MASTER');
  assert.strictEqual(r.selfmod, true);
});

test('checkMergeGate: feature branch, no selfmod files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitCommit(dir, 'add config');
  gitBranch(dir, 'feat/doc');
  write(dir, 'knowledge/b.md', 'more');
  gitCommit(dir, 'add doc');
  const r = await checkMergeGate({
    repo: dir,
    branch: 'feat/doc',
    base: 'master',
    token: undefined,
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.selfmod, false);
});

test('checkMergeGate: selfmod branch, no token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitBranch(dir, 'feat/selfmod');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');
  const r = await checkMergeGate({
    repo: dir,
    branch: 'feat/selfmod',
    base: 'master',
    token: undefined,
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.why, 'NO_TOKEN');
  assert.strictEqual(r.selfmod, true);
  assert(r.files);
  assert(r.treeSha);
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'NO_TOKEN');
});

test('checkMergeGate: valid approval token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitBranch(dir, 'feat/selfmod');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');

  const treeSha = branchTreeSha(dir, 'feat/selfmod');
  // The council approves the finished branch: the line is recorded on master
  // (approving must not itself move the branch tree).
  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });
  const line = approvalLine({
    ts: '2024-01-01T00:00:00Z',
    branch: 'feat/selfmod',
    tree: treeSha,
    session: 'test-session',
    said: 'approved',
  });
  write(dir, 'core/approvals/session-log.md', line + '\n');
  gitCommit(dir, 'record approval');
  const token = tokenFor(line);

  const r = await checkMergeGate({
    repo: dir,
    branch: 'feat/selfmod',
    base: 'master',
    token,
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.selfmod, true);
  assert(r.files.includes('scripts/new.mjs'));
  assert.strictEqual(r.treeSha, treeSha);
  assert.strictEqual(r.approval.session, 'test-session');
});

test('checkMergeGate: token for different branch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitBranch(dir, 'feat/selfmod');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');

  const treeSha = branchTreeSha(dir, 'feat/selfmod');
  // Genuine token, but bound to a DIFFERENT branch: must refuse.
  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });
  const line = approvalLine({
    ts: '2024-01-01T00:00:00Z',
    branch: 'different-branch',
    tree: treeSha,
    session: 'test-session',
    said: 'approved',
  });
  write(dir, 'core/approvals/session-log.md', line + '\n');
  gitCommit(dir, 'record approval');
  const token = tokenFor(line);

  const r = await checkMergeGate({
    repo: dir,
    branch: 'feat/selfmod',
    base: 'master',
    token,
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, false);
  assert(r.why.startsWith('TOKEN_INVALID'));
});

test('checkMergeGate: token bound to stale tree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitBranch(dir, 'feat/selfmod');
  write(dir, 'scripts/new.mjs', 'v1');
  gitCommit(dir, 'add script');

  const treeSha1 = branchTreeSha(dir, 'feat/selfmod');
  // Genuine token bound to treeSha1; the branch then moves on -> drift -> refuse.
  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });
  const line = approvalLine({
    ts: '2024-01-01T00:00:00Z',
    branch: 'feat/selfmod',
    tree: treeSha1,
    session: 'test-session',
    said: 'approved',
  });
  write(dir, 'core/approvals/session-log.md', line + '\n');
  gitCommit(dir, 'record approval');
  const token = tokenFor(line);
  execFileSync('git', ['checkout', '-q', 'feat/selfmod'], { cwd: dir });
  write(dir, 'core/approvals/session-log.md', line + '\n'); // guard reads the log from disk, not from git

  // Now change the branch
  write(dir, 'scripts/newer.mjs', 'v2');
  gitCommit(dir, 'add more');

  const r = await checkMergeGate({
    repo: dir,
    branch: 'feat/selfmod',
    base: 'master',
    token,
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, false);
  assert(r.why.startsWith('TOKEN_INVALID'));
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert(row.reason.includes('TOKEN_INVALID') || row.reason.includes('token'));
});

test('checkMergeGate: hand-typed token is invalid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitBranch(dir, 'feat/selfmod');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');

  const r = await checkMergeGate({
    repo: dir,
    branch: 'feat/selfmod',
    base: 'master',
    token: 'T-0000000000000000',
    root: dir,
    stateDir,
  });
  assert.strictEqual(r.ok, false);
  assert(r.why.startsWith('TOKEN_INVALID'));
});

// ============================================================================
// checkPrePush tests
// ============================================================================

test('checkPrePush: feature branch push (non-master)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitBranch(dir, 'core/selfmod/x');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');

  const lines = ['refs/heads/core/selfmod/x refs/heads/core/selfmod/x 0000000000000000000000000000000000000000 1111111111111111111111111111111111111111'];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, true);
  assert(r.verdicts[0].ok);
});

test('checkPrePush: direct self-mod push to master', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const initSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');
  const newSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  const lines = [`refs/heads/master ${newSha} refs/heads/master ${initSha}`];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.verdicts[0].ok, false);
  assert.strictEqual(r.verdicts[0].why, 'DIRECT_SELF_MOD_PUSH');
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'DIRECT_SELF_MOD_PUSH');
});

test('checkPrePush: push to master touching only knowledge/', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  gitCommit(dir, 'add config');
  const initSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  write(dir, 'knowledge/b.md', 'more');
  gitCommit(dir, 'add doc');
  const newSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  const lines = [`refs/heads/master ${newSha} refs/heads/master ${initSha}`];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, true);
  assert(r.verdicts[0].ok);
});

test('checkPrePush: merge commit to master without trailer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const initSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  gitBranch(dir, 'feat/x');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');
  const featSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });
  execFileSync('git', ['merge', '-q', '--no-ff', '-m', 'merge feat', 'feat/x'], { cwd: dir });
  const mergeSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  const lines = [`refs/heads/master ${mergeSha} refs/heads/master ${initSha}`];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.verdicts[0].why, 'NO_MERGE_APPROVAL');
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'NO_MERGE_APPROVAL');
});

test('checkPrePush: merge commit with valid trailer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const initSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  gitBranch(dir, 'feat/x');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');
  const featSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  const featTreeSha = execFileSync('git', ['rev-parse', 'feat/x^{tree}'], { cwd: dir, encoding: 'utf8' }).trim();

  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });

  // The council approves the finished branch; the merge carries the token trailer.
  const line = approvalLine({
    ts: '2024-01-01T00:00:00Z',
    branch: 'feat/x',
    tree: featTreeSha,
    session: 'test-session',
    said: 'approved',
  });
  write(dir, 'core/approvals/session-log.md', line + '\n');
  const token = tokenFor(line);
  execFileSync('git', ['merge', '-q', '--no-ff', '-m', `merge feat/x\n\nSelfmod-Approval: ${token}`, 'feat/x'], { cwd: dir });
  const mergeSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  const lines = [`refs/heads/master ${mergeSha} refs/heads/master ${initSha}`];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, true);
  assert(r.verdicts[0].ok);
  assert.strictEqual(r.verdicts[0].branch, 'feat/x');
});

test('checkPrePush: merge commit with stale-tree trailer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  const initSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  gitBranch(dir, 'feat/x');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');
  const featTreeSha = execFileSync('git', ['rev-parse', 'feat/x^{tree}'], { cwd: dir, encoding: 'utf8' }).trim();

  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });
  const line = approvalLine({
    ts: '2024-01-01T00:00:00Z',
    branch: 'feat/x',
    tree: featTreeSha,
    session: 'test-session',
    said: 'approved',
  });
  write(dir, 'core/approvals/session-log.md', line + '\n');
  const token = tokenFor(line);
  // The branch moves AFTER approval: the trailer token is now stale.
  execFileSync('git', ['checkout', '-q', 'feat/x'], { cwd: dir });
  write(dir, 'scripts/newer.mjs', 'v2');
  gitCommit(dir, 'add more');
  execFileSync('git', ['checkout', '-q', 'master'], { cwd: dir });
  execFileSync('git', ['merge', '-q', '--no-ff', '-m', `merge feat/x\n\nSelfmod-Approval: ${token}`, 'feat/x'], { cwd: dir });
  const mergeSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

  const lines = [`refs/heads/master ${mergeSha} refs/heads/master ${initSha}`];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, false);
  assert(r.verdicts[0].why.startsWith('MERGE_APPROVAL_INVALID'));
  const logPath = join(stateDir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'MERGE_APPROVAL_INVALID');
});

test('checkPrePush: branch deletion (local sha zeros)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));

  gitBranch(dir, 'feat/x');
  write(dir, 'scripts/new.mjs', 'console.log("new")');
  gitCommit(dir, 'add script');
  const featSha = execFileSync('git', ['rev-parse', 'feat/x'], { cwd: dir, encoding: 'utf8' }).trim();

  // Simulate a branch deletion on master: local sha is all zeros
  const lines = [`refs/heads/master 0000000000000000000000000000000000000000 refs/heads/master ${featSha}`];
  const r = await checkPrePush({ repo: dir, lines, root: dir, stateDir });
  assert.strictEqual(r.ok, true);
  assert(r.verdicts[0].ok);
});

// ============================================================================
// escalateToCouncil tests
// ============================================================================

test('escalateToCouncil: writes JSONL row and stderr', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stderrLines = [];
  const originalWrite = process.stderr.write;
  process.stderr.write = (chunk) => {
    stderrLines.push(chunk.toString());
    return true;
  };

  escalateToCouncil({
    logPath: join(dir, 'selfmod-guard.log'),
    reason: 'TEST_REASON',
    context: { detail: 'test context' },
  });

  process.stderr.write = originalWrite;

  const logPath = join(dir, 'selfmod-guard.log');
  const row = readLastJsonl(logPath);
  assert.strictEqual(row.reason, 'TEST_REASON');
  assert.deepStrictEqual(row.context, { detail: 'test context' });
  assert(row.at);

  const stderrLine = stderrLines.join('');
  assert(stderrLine.includes('SELF-MOD COUNCIL ESCALATION'));
  assert(stderrLine.includes('TEST_REASON'));
});

// ============================================================================
// branchTreeSha and branchSelfmodFiles tests
// ============================================================================

test('branchTreeSha: returns tree sha', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  const sha = branchTreeSha(dir, 'master');
  assert(typeof sha === 'string');
  assert.match(sha, /^[a-f0-9]{40}$/);
});

test('branchSelfmodFiles: lists selfmod paths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  gitInit(dir);
  write(dir, 'knowledge/a.md', 'init');
  gitCommit(dir, 'init');
  gitBranch(dir, 'feat/x');
  write(dir, 'scripts/new.mjs', 'new');
  write(dir, 'knowledge/b.md', 'more');
  gitCommit(dir, 'add files');
  const files = branchSelfmodFiles(dir, 'feat/x', 'master');
  assert(files.includes('scripts/new.mjs'));
  assert(!files.includes('knowledge/b.md'));
});

// ============================================================================
// Config file tests
// ============================================================================

test('real config/pinned-packages.json exists and valid', () => {
  const guardPath = GUARD_PATH;
  const repoRoot = dirname(dirname(guardPath));
  const configPath = join(repoRoot, 'config', 'pinned-packages.json');
  const content = readFileSync(configPath, 'utf8');
  const cfg = JSON.parse(content);
  assert(typeof cfg.allowed === 'object');
  assert(!Array.isArray(cfg.allowed));
  assert(typeof cfg.updated === 'string');
  assert(typeof cfg.note === 'string');
  assert.deepStrictEqual(cfg.allowed, {});
});

// ============================================================================
// CLI smoke tests
// ============================================================================

test('CLI: --check-install node:fs succeeds', () => {
  const guardPath = GUARD_PATH;
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const result = execFileSync('node', [guardPath, '--check-install', 'node:fs'], { encoding: 'utf8' });
  assert(result.includes('ok'));
});

test('CLI: --check-install off-allowlist exits 1', () => {
  const guardPath = GUARD_PATH;
  const dir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7d-'));
  write(dir, 'config/pinned-packages.json', JSON.stringify({
    allowed: {},
    updated: '2024-01-01T00:00:00Z',
    note: 'test',
  }));
  process.env.BRAIN_ROOT = dir;
  process.env.SELFMOD_STATE_DIR = stateDir;
  try {
    execFileSync('node', [guardPath, '--check-install', 'left-pad@9.9.9'], { encoding: 'utf8' });
    assert.fail('should have exited 1');
  } catch (e) {
    assert.strictEqual(e.status, 1);
    assert(e.stderr.includes('SELF-MOD COUNCIL ESCALATION'));
  }
});
