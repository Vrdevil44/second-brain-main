import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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

async function startBackend({ port, stateFile, changelogFile, rateMax = 2, rateWindowMs = 60000, writeToken }) {
  const env = {
    ...process.env,
    PORT: String(port),
    MSP_RATE_LIMIT_MAX: String(rateMax),
    MSP_RATE_LIMIT_WINDOW_MS: String(rateWindowMs),
    BRAIN_SYNTHETIC_STATE_FILE: stateFile,
    BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile
  };
  if (writeToken !== undefined) env.MSP_WRITE_TOKEN = writeToken;
  else delete env.MSP_WRITE_TOKEN;

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  child.stdout.on('data', (d) => { stdout += d; });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/health`);
      if (r.ok) return { child, baseUrl, getStdout: () => stdout };
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  try { child.kill('SIGKILL'); } catch {}
  throw new Error(`Backend did not start on ${port}`);
}

test('per-IP write rate limit returns 429 + Retry-After with zero writes, while reads remain unaffected', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-rl-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const srv = await startBackend({ port: await getFreePort(), stateFile, changelogFile, rateMax: 2, rateWindowMs: 60000 });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  // Write 1 (POST) -> 200
  const w1 = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4173' },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Write 1 ok.', asOf: '2026-12-29' })
  });
  assert.equal(w1.status, 200);

  // Write 2 (PATCH) -> 200
  const w2 = await fetch(`${srv.baseUrl}/api/msp/records/client-cl-002?asOf=2026-12-29`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4173' },
    body: JSON.stringify({ lastVerified: '2026-12-29', complianceReviewed: true })
  });
  assert.equal(w2.status, 200);

  // Write 3 -> 429 with Retry-After, CORS + security headers intact, and zero state write
  const w3 = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4173' },
    body: JSON.stringify({ clientId: 'client-cl-003', answer: 'Should be rate limited.' })
  });
  assert.equal(w3.status, 429);
  assert.ok(Number(w3.headers.get('retry-after')) >= 1);
  assert.equal(w3.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
  assert.equal(w3.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(w3.headers.get('x-frame-options'), 'DENY');
  const w3Body = await w3.json();
  assert.equal(w3Body.error, 'rate_limited');

  // Reads remain 100% unaffected during rate limit, and CL-003 was not written
  const sum = await (await fetch(`${srv.baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`)).json();
  assert.equal(sum.fresh, 2);
  assert.equal(sum.changelogTotal, 2);
});

test('security headers, X-Request-Id, and structured access logs never leak tokens, query params, or bodies', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-sec-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const SECRET_TOKEN = 'throwaway-log-check-token-42';
  const SECRET_BODY = 'SUPER_UNIQUE_ANSWER_BODY_MARKER';
  const srv = await startBackend({
    port: await getFreePort(),
    stateFile,
    changelogFile,
    rateMax: 10,
    writeToken: SECRET_TOKEN
  });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  const rGet = await fetch(`${srv.baseUrl}/api/msp/records?q=SECRET_QUERY_MARKER&limit=1`, {
    headers: { Origin: 'http://127.0.0.1:4173', 'X-Request-Id': 'req-test-001' }
  });
  assert.equal(rGet.status, 200);
  assert.equal(rGet.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(rGet.headers.get('cache-control'), 'no-store');
  assert.equal(rGet.headers.get('x-frame-options'), 'DENY');
  assert.equal(rGet.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(rGet.headers.get('x-request-id'), 'req-test-001');
  assert.equal(rGet.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');

  const rPost = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://127.0.0.1:4173',
      'x-msp-write-token': SECRET_TOKEN
    },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: SECRET_BODY, asOf: '2026-12-29' })
  });
  assert.equal(rPost.status, 200);
  assert.ok(rPost.headers.get('x-request-id'));

  await new Promise((r) => setTimeout(r, 80));
  const rawLogs = srv.getStdout();
  const lines = rawLogs.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const getLog = lines.find((l) => l.requestId === 'req-test-001');
  assert.ok(getLog, 'expected structured access log line for req-test-001');
  assert.equal(getLog.type, 'msp_access');
  assert.equal(getLog.method, 'GET');
  assert.equal(getLog.path, '/api/msp/records');
  assert.equal(getLog.status, 200);
  assert.equal(typeof getLog.ms, 'number');

  // Ensure zero leaks of token, query string, or body in structured logs
  assert.equal(rawLogs.includes(SECRET_TOKEN), false);
  assert.equal(rawLogs.includes('SECRET_QUERY_MARKER'), false);
  assert.equal(rawLogs.includes(SECRET_BODY), false);
});
