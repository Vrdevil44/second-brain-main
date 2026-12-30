import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function startBackend({ port, stateFile, changelogFile, writeToken }) {
  const env = {
    ...process.env,
    PORT: String(port),
    BRAIN_SYNTHETIC_STATE_FILE: stateFile,
    BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile
  };
  if (writeToken !== undefined) env.MSP_WRITE_TOKEN = writeToken;
  else delete env.MSP_WRITE_TOKEN;

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env,
    stdio: 'ignore'
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/health`);
      if (r.ok) return { child, baseUrl };
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  try { child.kill('SIGKILL'); } catch {}
  throw new Error(`Backend did not start on ${port}`);
}

test('write guard OFF (MSP_WRITE_TOKEN unset): health reports disabled and writes succeed without header', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-guard-off-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const srv = await startBackend({ port: await getFreePort(), stateFile, changelogFile });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  const h = await (await fetch(`${srv.baseUrl}/api/msp/health`)).json();
  assert.equal(h.writeAuth, 'disabled');

  const ans = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Verified local dev.', asOf: '2026-12-29' })
  });
  assert.equal(ans.status, 200);

  const pat = await fetch(`${srv.baseUrl}/api/msp/records/client-cl-002?asOf=2026-12-29`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lastVerified: '2026-12-29', complianceReviewed: true })
  });
  assert.equal(pat.status, 200);
});

test('write guard ON (MSP_WRITE_TOKEN set): missing/wrong token returns 401 with zero writes; right token succeeds; health reports enabled without leaking token', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-guard-on-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const THROWAWAY = 'test-throwaway-write-token-0001';
  const srv = await startBackend({ port: await getFreePort(), stateFile, changelogFile, writeToken: THROWAWAY });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  // Health reports enabled and never leaks token or paths
  const hRaw = await (await fetch(`${srv.baseUrl}/api/msp/health`)).text();
  const h = JSON.parse(hRaw);
  assert.equal(h.writeAuth, 'enabled');
  assert.equal(hRaw.includes(THROWAWAY), false, 'health must never leak write token');

  // CORS preflight allows x-msp-write-token for local orb origin
  const pre = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-headers') || '', /x-msp-write-token/i);

  // Missing token -> 401 on POST /api/msp/answer & PATCH /api/msp/records/:id
  const noTokPost = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Should fail.' })
  });
  assert.equal(noTokPost.status, 401);

  const wrongTokPatch = await fetch(`${srv.baseUrl}/api/msp/records/client-cl-001`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': 'wrong-token' },
    body: JSON.stringify({ complianceReviewed: true })
  });
  assert.equal(wrongTokPatch.status, 401);

  // Confirm zero changelog written and state unchanged (fresh=0)
  assert.equal(existsSync(changelogFile), false);
  const sumBefore = await (await fetch(`${srv.baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`)).json();
  assert.equal(sumBefore.fresh, 0);

  // Correct token succeeds on both POST & PATCH
  const okPost = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': THROWAWAY },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Verified with token.', asOf: '2026-12-29' })
  });
  assert.equal(okPost.status, 200);

  const okPatch = await fetch(`${srv.baseUrl}/api/msp/records/client-cl-002?asOf=2026-12-29`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': THROWAWAY },
    body: JSON.stringify({ lastVerified: '2026-12-29', complianceReviewed: true })
  });
  assert.equal(okPatch.status, 200);

  const sumAfter = await (await fetch(`${srv.baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`)).json();
  assert.equal(sumAfter.fresh, 2);
  assert.equal(sumAfter.changelogTotal, 2);

  // Oversized HTTP body (>16 KB) returns clean 413 on both write endpoints
  const hugeBody = JSON.stringify({ clientId: 'client-cl-003', answer: 'x'.repeat(20000) });
  const bigPost = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': THROWAWAY },
    body: hugeBody
  });
  assert.equal(bigPost.status, 413);

  const bigPatch = await fetch(`${srv.baseUrl}/api/msp/records/client-cl-003`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': THROWAWAY },
    body: JSON.stringify({ notes: 'x'.repeat(20000) })
  });
  assert.equal(bigPatch.status, 413);
});
