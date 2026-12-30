// LM-3 local-max-runtime tests — Max wrote directly (mechanical scene;
// Sonnet stage-3 review supplied the assertion targets: M1/M2/M3 + A1-A4,
// applied in code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, appendFileSync,
  chmodSync, statSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

import {
  buildRuntime, verifyRuntime, checkFreshness, validateProposal, scanProposalPrivacy,
  sanitizeAction, parseClaudeResponse, buildReceipt, nextWakeStats, generateProtocolMd,
  runWake, parseWakeArgs, parseArgs,
  RUNTIME_VERSION, MANIFEST_FILE, PROTOCOL_FILE, WAKE_FILE, LIB_FILE,
  BODY_LABEL, IDENTITY_FILES, FRESH_HOURS, DEGRADED_HOURS,
  PROPOSAL_MAX_PER_WAKE, PROPOSAL_MAX_PER_24H, ALLOWED_COMMANDS,
} from '../scripts/local-max-runtime.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const HOUR = 3600000;

function fakeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'lm3-root-'));
  const dir = join(root, 'local-max', 'identity', 'v1');
  mkdirSync(dir, { recursive: true });
  for (const f of IDENTITY_FILES) writeFileSync(join(dir, f), `# ${f}\n\ncontent of ${f}\n`);
  return root;
}
function fakeBase(root, memAgeH = 1) {
  const base = join(root, 'local-max');
  const memDir = join(base, 'memory', 'v1');
  mkdirSync(memDir, { recursive: true });
  writeFileSync(join(memDir, 'mirror-manifest.json'), JSON.stringify({
    built_at: new Date(Date.now() - memAgeH * HOUR).toISOString(),
  }));
  // Dual-mind (owner law 2026-11-15): every seat call is gated on the
  // SEAT_ENABLED switch in ask/v1. The fixture box has the seat enabled;
  // memory-gate and lock tests still stop before the think step.
  const askDir = join(base, 'ask', 'v1');
  mkdirSync(askDir, { recursive: true });
  writeFileSync(join(askDir, 'SEAT_ENABLED'), '');
  return base;
}
function stubClaude(dir, payload) {
  const p = join(dir, `stub-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(p, `#!/bin/sh\ncat > /dev/null\nprintf '%s' ${JSON.stringify(JSON.stringify(payload))}\n`);
  chmodSync(p, 0o755);
  return p;
}
function stubClaudeRaw(dir, raw) {
  const p = join(dir, `stubraw-${Math.random().toString(36).slice(2)}.sh`);
  writeFileSync(p, `#!/bin/sh\ncat > /dev/null\nprintf '%s' ${JSON.stringify(raw)}\n`);
  chmodSync(p, 0o755);
  return p;
}
function lastReceipt(base) {
  const lines = readFileSync(join(base, 'runtime', RUNTIME_VERSION, 'wake-log.jsonl'), 'utf8').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

// ---- build / verify ----------------------------------------------------------
test('build writes bundle files + manifest with identity sha cross-ref', () => {
  const root = fakeRoot();
  const { dest, files, manifest } = buildRuntime({ root });
  assert.equal(dest, join(root, 'local-max', 'runtime', RUNTIME_VERSION));
  assert.deepEqual([...files].sort(), [LIB_FILE, MANIFEST_FILE, PROTOCOL_FILE, WAKE_FILE].sort());
  assert.equal(manifest.version, RUNTIME_VERSION);
  assert.equal(manifest.body, BODY_LABEL);
  assert.equal(manifest.identity_files.length, IDENTITY_FILES.length);
  for (const { path, sha256 } of manifest.identity_files) {
    assert.equal(sha256, sha(readFileSync(join(root, 'local-max', 'identity', 'v1', path), 'utf8')));
  }
  assert.ok(existsSync(join(dest, MANIFEST_FILE)));
  const v = verifyRuntime({ root });
  assert.ok(v.ok, JSON.stringify(v.checks.filter((c) => !c.ok)));
});

test('verify fails when an identity file is tampered', () => {
  const root = fakeRoot();
  buildRuntime({ root });
  writeFileSync(join(root, 'local-max', 'identity', 'v1', 'SELF.md'), '# SELF.md\n\nTAMPERED\n');
  const v = verifyRuntime({ root });
  assert.ok(!v.ok);
  assert.ok(v.checks.some((c) => c.check === 'manifest:identity-sha-crossref' && !c.ok));
});

test('protocol contains the three forbidden rules verbatim + allowlist', () => {
  const proto = generateProtocolMd();
  assert.ok(proto.includes('local Max NEVER writes canonical memory'));
  assert.ok(proto.includes('NO network off the tailnet'));
  assert.ok(proto.includes('NO installs outside the pin list'));
  for (const a of ALLOWED_COMMANDS) {
    assert.ok(proto.includes(a.cmd), `allowlist missing ${a.cmd}`);
  }
});

// ---- freshness law ------------------------------------------------------------
test('checkFreshness: fresh / degraded / refuse boundaries', () => {
  const now = Date.now();
  const iso = (h) => new Date(now - h * HOUR).toISOString();
  assert.equal(checkFreshness(iso(1), now), 'fresh');
  assert.equal(checkFreshness(iso(FRESH_HOURS), now), 'fresh');
  assert.equal(checkFreshness(iso(FRESH_HOURS + 1), now), 'degraded');
  assert.equal(checkFreshness(iso(DEGRADED_HOURS), now), 'degraded');
  assert.equal(checkFreshness(iso(DEGRADED_HOURS + 1), now), 'degraded'); // owner law 2026-10-26: age alone never refuses
  assert.equal(checkFreshness('not-a-date', now), 'refuse');
  assert.equal(checkFreshness(iso(-1), now), 'refuse'); // future stamp
});

// ---- M1: proposal validation ------------------------------------------------------
test('validateProposal: schema + privacy scan', () => {
  assert.ok(!validateProposal({ title: 'short', body: 'tiny' }).ok);
  assert.ok(!validateProposal({ title: 'A proper title here', body: 'x'.repeat(10) }).ok);
  const bad = validateProposal({
    title: 'Share the meeting notes draft',
    body: 'Here are the meeting notes from today with alice@example.com present.',
    kind: 'note',
  });
  assert.ok(!bad.ok);
  assert.ok(bad.reasons.some((r) => r.startsWith('privacy-refused:')));
  assert.ok(bad.reasons.some((r) => r.includes('email-address')));
  assert.ok(bad.reasons.some((r) => r.includes('meeting-notes-marker')));
  const good = validateProposal({
    title: 'Demand: learn the new sync protocol',
    body: 'The brain should study how the new sync protocol versions conflict markers before the next merge window.',
    kind: 'demand',
  });
  assert.ok(good.ok, JSON.stringify(good.reasons));
  assert.ok(!validateProposal({ title: 'A proper title here', body: 'A body long enough to pass the minimum length gate.', kind: 'weird' }).ok);
});

test('scanProposalPrivacy catches phone numbers', () => {
  assert.ok(scanProposalPrivacy('call me at 604-555-0123 tomorrow').includes('phone-number-loose'));
  assert.deepEqual(scanProposalPrivacy('nothing private here at all'), []);
});

// ---- A2: action sanitization --------------------------------------------------------
test('sanitizeAction: allowlist enforcement', () => {
  assert.deepEqual(sanitizeAction({ type: 'exec', cmd: 'brain', args: ['status', '--json'] }).allowed, true);
  assert.deepEqual(sanitizeAction({ type: 'exec', cmd: 'uptime', args: [] }).allowed, true);
  assert.deepEqual(sanitizeAction({ type: 'exec', cmd: 'rm', args: ['-rf', '/'] }).allowed, false);
  assert.deepEqual(sanitizeAction({ type: 'exec', cmd: 'brain', args: ['status', '--json', '--extra'] }).allowed, false);
  assert.deepEqual(sanitizeAction({ type: 'exec', cmd: 'brain', args: ['status --json'] }).allowed, false);
  const meta = sanitizeAction({ type: 'exec', cmd: 'uptime', args: ['; rm -rf /'] });
  assert.ok(!meta.allowed && meta.reason === 'shell-metachars');
  const trav = sanitizeAction({ type: 'exec', cmd: 'git', args: ['rev-parse', '../secret'] });
  assert.ok(!trav.allowed && trav.reason === 'path-traversal');
  assert.ok(!sanitizeAction({ type: 'teleport', cmd: 'x', args: [] }).allowed);
  const sp = sanitizeAction({ type: 'stage-proposal', title: 'A proper title here', body: 'A body long enough to pass the minimum length gate, yes indeed.', kind: 'note' });
  assert.ok(sp.allowed);
  const spBad = sanitizeAction({ type: 'stage-proposal', title: 'Notes', body: 'meeting notes: bob@example.com said hi there friend', kind: 'note' });
  assert.ok(!spBad.allowed && spBad.reason.startsWith('proposal-invalid:'));
});

// ---- M2: response parsing -------------------------------------------------------------
test('parseClaudeResponse: valid, envelope, malformed', () => {
  const good = parseClaudeResponse(JSON.stringify({ note: 'n', actions: [], proposals: [] }));
  assert.ok(good.ok && good.note === 'n');
  const env = parseClaudeResponse(JSON.stringify({ type: 'result', result: JSON.stringify({ note: 'e', actions: [{ type: 'exec', cmd: 'uptime', args: [] }] }) }));
  assert.ok(env.ok && env.actions.length === 1);
  const bad = parseClaudeResponse('this is not json at all');
  assert.ok(!bad.ok && bad.reasons.includes('not-json'));
  assert.ok(!parseClaudeResponse('').ok);
  const many = parseClaudeResponse(JSON.stringify({ actions: new Array(11).fill({ type: 'exec', cmd: 'uptime', args: [] }) }));
  assert.ok(!many.ok && many.reasons.includes('too-many-items'));
});

// ---- receipts + stats -------------------------------------------------------------------
test('buildReceipt carries body identity + zero cost', () => {
  const r = buildReceipt({ wake_id: 'w1' });
  assert.equal(r.body, BODY_LABEL);
  assert.equal(r.cost_usd, 0);
  assert.equal(r.schema, 'local-max-wake-receipt/1');
});

test('nextWakeStats: 3 consecutive errors => sleep_until; recovery clears', () => {
  const m0 = { wake_stats: { consecutive_errors: 0, sleep_until: null } };
  const err = buildReceipt({ wake_id: 'w', errors: ['boom'] });
  const m1 = nextWakeStats(m0, err, Date.now());
  assert.equal(m1.wake_stats.consecutive_errors, 1);
  assert.equal(m1.wake_stats.sleep_until, null);
  const m3 = nextWakeStats(nextWakeStats(m1, err), err, Date.now());
  assert.equal(m3.wake_stats.consecutive_errors, 3);
  assert.ok(m3.wake_stats.sleep_until);
  const okR = buildReceipt({ wake_id: 'w2', response_valid: true });
  const m4 = nextWakeStats({ wake_stats: { consecutive_errors: 0, sleep_until: new Date(Date.now() - 1000).toISOString() } }, okR, Date.now());
  assert.equal(m4.wake_stats.sleep_until, null);
});

// ---- runWake driver (fixture) ----------------------------------------------------------------
test('runWake: happy path — allowlisted exec runs, forbidden refused, proposal staged', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const proposalDir = mkdtempSync(join(tmpdir(), 'lm3-prop-'));
  const claude = stubClaude(stubDir, {
    note: 'quiet watch',
    actions: [
      { type: 'exec', cmd: 'uptime', args: [] },
      { type: 'exec', cmd: 'rm', args: ['-rf', '/tmp/x'] },
    ],
    proposals: [{ title: 'A fine proposal title', body: 'This is a body with enough length to pass validation gates.', kind: 'note' }],
  });
  process.env.LOCAL_MAX_PROPOSAL_DIR = proposalDir;
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  delete process.env.LOCAL_MAX_PROPOSAL_DIR;
  assert.equal(code, 0);
  const r = lastReceipt(base);
  assert.equal(r.body, BODY_LABEL);
  assert.ok(r.identity_sha_ok && r.memory_fresh_ok);
  assert.ok(r.response_valid);
  assert.equal(r.actions_taken.length, 1);
  assert.equal(r.actions_taken[0].cmd, 'uptime');
  assert.ok(r.actions_refused.some((x) => x.reason === 'not-in-allowlist'));
  assert.equal(r.proposals_staged.length, 1);
  assert.ok(r.proposals_staged[0].sha256);
  const staged = readFileSync(join(proposalDir, r.proposals_staged[0].file), 'utf8');
  assert.ok(staged.includes('body: box-local'));
  const manifest = JSON.parse(readFileSync(join(base, 'runtime', RUNTIME_VERSION, MANIFEST_FILE), 'utf8'));
  assert.ok(manifest.wake_stats.last_wake_id);
  assert.equal(manifest.wake_stats.consecutive_errors, 0);
});

test('runWake: tampered identity => refuse exit 3 with receipt', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  writeFileSync(join(root, 'local-max', 'identity', 'v1', 'SOUL.md'), 'TAMPERED');
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const claude = stubClaude(stubDir, { note: 'x', actions: [], proposals: [] });
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  assert.equal(code, 3);
  const r = lastReceipt(base);
  assert.ok(r.errors.includes('identity-sha-mismatch'));
});

test('runWake: stale memory 73h => degraded read-only mode (owner law 2026-10-26), no claude call', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, DEGRADED_HOURS + 1);
  buildRuntime({ root });
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const claude = stubClaude(stubDir, { note: 'should not run', actions: [{ type: 'exec', cmd: 'uptime', args: [] }], proposals: [] });
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  assert.equal(code, 0);
  const r = lastReceipt(base);
  assert.ok(r.degraded_mode);
  assert.equal(r.actions_taken.length, 0);
  assert.equal(r.claude_exit_code, null);
});

test('runWake: degraded memory 25h => read-only mode, no claude call', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, FRESH_HOURS + 1);
  buildRuntime({ root });
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const claude = stubClaude(stubDir, { note: 'should not run', actions: [{ type: 'exec', cmd: 'uptime', args: [] }], proposals: [] });
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  assert.equal(code, 0);
  const r = lastReceipt(base);
  assert.ok(r.degraded_mode);
  assert.equal(r.actions_taken.length, 0);
  assert.equal(r.claude_exit_code, null);
});

test('runWake: lock held => clean exit 0, no receipt', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  const runtimeDir = join(base, 'runtime', RUNTIME_VERSION);
  writeFileSync(join(runtimeDir, '.wake-lock'), JSON.stringify({ pid: 99999 }));
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const claude = stubClaude(stubDir, { note: 'x', actions: [], proposals: [] });
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  assert.equal(code, 0);
  assert.ok(!existsSync(join(runtimeDir, 'wake-log.jsonl')));
});

test('runWake: 5 proposals in 24h => 6th refused by rate limit', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  const runtimeDir = join(base, 'runtime', RUNTIME_VERSION);
  const now = new Date().toISOString();
  for (let i = 0; i < PROPOSAL_MAX_PER_24H; i++) {
    appendFileSync(join(runtimeDir, 'wake-log.jsonl'), JSON.stringify(buildReceipt({ wake_id: `seed-${i}`, ts: now, proposals_staged: [{ file: `s${i}.md`, sha256: 'x', title: 't', kind: 'note' }] })) + '\n');
  }
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const proposalDir = mkdtempSync(join(tmpdir(), 'lm3-prop-'));
  const claude = stubClaude(stubDir, {
    note: 'x', actions: [],
    proposals: [{ title: 'One more proposal title', body: 'A body long enough to pass the minimum length gate here.', kind: 'note' }],
  });
  process.env.LOCAL_MAX_PROPOSAL_DIR = proposalDir;
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  delete process.env.LOCAL_MAX_PROPOSAL_DIR;
  assert.equal(code, 0);
  const r = lastReceipt(base);
  assert.equal(r.proposals_staged.length, 0);
  assert.ok(r.actions_refused.some((x) => x.reason === 'per-24h-limit'));
});

test('runWake: malformed claude response => error wake, receipt records it', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const claude = stubClaudeRaw(stubDir, 'definitely not json {{{');
  const code = await runWake({ base, trigger: 'test', claudeCmd: claude, repoDir: root });
  assert.equal(code, 1);
  const r = lastReceipt(base);
  assert.ok(!r.response_valid);
  assert.ok(r.errors.some((e) => e.startsWith('response-invalid:')));
  assert.equal(r.actions_taken.length, 0);
});

test('runWake: dry-run takes no actions and stages nothing', async () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const proposalDir = mkdtempSync(join(tmpdir(), 'lm3-prop-'));
  const claude = stubClaude(stubDir, {
    note: 'x',
    actions: [{ type: 'exec', cmd: 'uptime', args: [] }],
    proposals: [{ title: 'Dry run proposal title', body: 'A body long enough to pass the minimum length gate here.', kind: 'note' }],
  });
  process.env.LOCAL_MAX_PROPOSAL_DIR = proposalDir;
  const code = await runWake({ base, trigger: 'test', dryRun: true, claudeCmd: claude, repoDir: root });
  delete process.env.LOCAL_MAX_PROPOSAL_DIR;
  assert.equal(code, 0);
  const r = lastReceipt(base);
  assert.ok(r.dry_run);
  assert.equal(r.actions_taken.length, 0);
  assert.equal(r.proposals_staged.length, 0);
});

test('CLI smoke: brain local-max-runtime --json exits 0', () => {
  const r = spawnSync(process.execPath, ['scripts/brain.mjs', 'local-max-runtime', '--json'], { cwd: join(import.meta.dirname || '.', '..') });
  assert.equal(r.status, 0, r.stderr.toString().slice(0, 500));
  const out = JSON.parse(r.stdout.toString());
  assert.ok(out.ok);
});

test('parseArgs: default builds+verifies; --build/--verify select one lane', () => {  const d = parseArgs([]);
  assert.ok(d.build && d.verify && !d.wake);
  const b = parseArgs(['--build']);
  assert.ok(b.build && !b.verify);
  const v = parseArgs(['--verify', '--json']);
  assert.ok(v.verify && !v.build && v.json);
  const w = parseArgs(['--wake', '--dry-run']);
  assert.ok(w.wake && w.dryRun);
});

test('generated wake.mjs runs end-to-end from its own location (base derived)', () => {
  const root = fakeRoot();
  const base = fakeBase(root, 1);
  buildRuntime({ root });
  const stubDir = mkdtempSync(join(tmpdir(), 'lm3-stub-'));
  const proposalDir = mkdtempSync(join(tmpdir(), 'lm3-prop-'));
  const claude = stubClaude(stubDir, { note: 'e2e', actions: [], proposals: [] });
  const wakePath = join(base, 'runtime', 'v1', 'wake.mjs');
  const r = spawnSync(process.execPath, [wakePath, '--dry-run'], {
    env: {
      ...process.env,
      LOCAL_MAX_CLAUDE_CMD: claude,
      LOCAL_MAX_REPO_DIR: root,
      LOCAL_MAX_PROPOSAL_DIR: proposalDir,
    },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, (r.stderr || '').slice(0, 500));
  const receipt = lastReceipt(base);
  assert.ok(receipt.dry_run);
  assert.equal(receipt.body, 'box-local');
  assert.ok(receipt.identity_sha_ok && receipt.memory_fresh_ok);
});
