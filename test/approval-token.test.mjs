// Tests for the Phase 3A approval-token schema (scripts/core.mjs: sync-merge scope,
// proposalBodySha256, verifyProposalToken). node --test test/approval-token.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function coreFor(t, logLines) {
  const root = mkdtempSync(join(tmpdir(), 'approval-token-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'core', 'approvals');
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, 'session-log.md');
  writeFileSync(logPath, ['# log', '', ...logLines, ''].join('\n'));
  process.env.BRAIN_ROOT = root;
  // cache-bust so each test gets a core.mjs bound to its own BRAIN_ROOT
  return import(`../scripts/core.mjs?root=${encodeURIComponent(root)}`).then((core) => ({ core, root, logPath }));
}

const appendLine = (logPath, line) => writeFileSync(logPath, ['# log', '', line, ''].join('\n'));

const LINE = (ts, scope, ids, session, said) =>
  `APPROVAL ${ts} | scope:${scope} | ids:${ids} | session:${session} | said:"${said}"`;
const PROPOSAL = (state, extra = '') =>
  ['---', `state: ${state}`, 'staged_at: 2026-10-13', 'class: personal', 'target: topic-money',
    'raw: inbox/raw/a.md', `raw_sha256: ${'ab'.repeat(32)}`, 'processor: test', 'route: local', extra,
    '---', 'recorded:2026-10-13 valid:2026-10-13..none status:active | Test fact one | src:muse conf:stated key:test-fact-one ev:chat',
    ''].join('\n');

describe('sync-merge approval token', () => {
  test('valid token verifies (scope sync-merge, body-sha bound)', async (t) => {
    const { core, logPath } = await coreFor(t, []);
    const body = PROPOSAL('confirmed');
    const sha = core.proposalBodySha256(body);
    const file = 'inbox/proposals/a-ab12cd34.md';
    const line = LINE('2026-10-13T19:00:00Z', 'sync-merge', `${file}:sha256:${sha}`, 'chat-2026-10-13-validation', 'haan, ye wala theek hai');
    appendLine(logPath, line);
    const token = core.tokenOf(line);
    const v = core.verifyProposalToken(token, { file, bodySha256: sha, stagedAt: '2026-10-13' });
    assert.equal(v.ok, true);
    assert.equal(v.approval.session, 'chat-2026-10-13-validation');
  });

  test('hand-typed token is rejected', async (t) => {
    const { core } = await coreFor(t, []);
    const v = core.verifyProposalToken('T-0000000000000000', {
      file: 'inbox/proposals/a-ab12cd34.md', bodySha256: 'ab'.repeat(32), stagedAt: '2026-10-13',
    });
    assert.equal(v.ok, false);
    assert.match(v.why, /does not match any line/);
  });

  test('stale body hash is rejected (edit-after-approval invalidates)', async (t) => {
    const { core, logPath } = await coreFor(t, []);
    const before = PROPOSAL('confirmed');
    const shaBefore = core.proposalBodySha256(before);
    const file = 'inbox/proposals/a-ab12cd34.md';
    const line = LINE('2026-10-13T19:00:00Z', 'sync-merge', `${file}:sha256:${shaBefore}`, 's1', 'theek hai');
    appendLine(logPath, line);
    const token = core.tokenOf(line);
    // he approved, then the body changed:
    const after = before.replace('Test fact one', 'Test fact one EDITED');
    const v = core.verifyProposalToken(token, { file, bodySha256: core.proposalBodySha256(after), stagedAt: '2026-10-13' });
    assert.equal(v.ok, false);
    assert.match(v.why, /does not cover/);
  });

  test('wrong scope (promote) does not verify for sync-merge', async (t) => {
    const { core, logPath } = await coreFor(t, []);
    const file = 'inbox/proposals/a-ab12cd34.md';
    const sha = 'cd'.repeat(32);
    const line = LINE('2026-10-13T19:00:00Z', 'promote', 'P-abcdef123456', 's1', 'promote karo');
    appendLine(logPath, line);
    const v = core.verifyProposalToken(core.tokenOf(line), { file, bodySha256: sha, stagedAt: '2026-10-13' });
    assert.equal(v.ok, false);
    assert.match(v.why, /scope is promote/);
  });

  test('approval predating the proposal is rejected (notBefore)', async (t) => {
    const { core, logPath } = await coreFor(t, []);
    const file = 'inbox/proposals/a-ab12cd34.md';
    const sha = 'ef'.repeat(32);
    const line = LINE('2026-10-01T19:00:00Z', 'sync-merge', `${file}:sha256:${sha}`, 's1', 'theek hai');
    appendLine(logPath, line);
    const v = core.verifyProposalToken(core.tokenOf(line), { file, bodySha256: sha, stagedAt: '2026-10-13' });
    assert.equal(v.ok, false);
    assert.match(v.why, /predates/);
  });

  test('missing token is rejected', async (t) => {
    const { core } = await coreFor(t, []);
    const v = core.verifyProposalToken('', { file: 'inbox/proposals/a.md', bodySha256: 'ab'.repeat(32) });
    assert.equal(v.ok, false);
  });

  test('proposalBodySha256 covers the body only: state flip does not change it, body edit does', async (t) => {
    const { core } = await coreFor(t, []);
    const a = PROPOSAL('pending');
    const b = PROPOSAL('confirmed');
    assert.equal(core.proposalBodySha256(a), core.proposalBodySha256(b));
    const c = b.replace('Test fact one', 'Test fact two');
    assert.notEqual(core.proposalBodySha256(b), core.proposalBodySha256(c));
    assert.match(core.proposalBodySha256(a), /^[0-9a-f]{64}$/);
  });
});
