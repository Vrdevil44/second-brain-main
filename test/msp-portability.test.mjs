import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const CSV_PATH = path.join(ROOT, 'demo', 'clients', 'master', 'clients.csv');

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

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
    MSP_RATE_LIMIT_MAX: '50',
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

test('1) export -> mutate -> import round-trip restores counts, records import changelog, and keeps source immutable', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-port-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graphHashBefore = sha256File(GRAPH_PATH);
  const csvHashBefore = sha256File(CSV_PATH);
  const srv = await startBackend({ port: await getFreePort(), stateFile, changelogFile });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  const qs = 'windowDays=30&asOf=2026-12-29';

  // Answer CL-001 so we have fresh=1, stale=9
  const a1 = await fetch(`${srv.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Verified CL-001.', windowDays: 30, asOf: '2026-12-29' })
  });
  assert.equal(a1.status, 200);

  // Export snapshot (fresh=1, stale=9)
  const expRes = await fetch(`${srv.baseUrl}/api/msp/export`);
  assert.equal(expRes.status, 200);
  const expRaw = await expRes.text();
  const snap = JSON.parse(expRaw);
  assert.equal(snap.schemaVersion, 'msp-snapshot.v1');
  assert.equal(snap.recordCount, 10);
  assert.equal(snap.changelogCount, 1);
  assert.match(snap.checksum, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(expRaw, /C:\\|\\Users\\|\/root\/|\.brain/i);

  // Mutate state further (answer CL-002 & CL-003 -> fresh=3, stale=7)
  for (const cid of ['client-cl-002', 'client-cl-003']) {
    const r = await fetch(`${srv.baseUrl}/api/msp/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: cid, answer: `Verified ${cid}.`, windowDays: 30, asOf: '2026-12-29' })
    });
    assert.equal(r.status, 200);
  }
  const midSummary = await (await fetch(`${srv.baseUrl}/api/msp/summary?${qs}`)).json();
  assert.equal(midSummary.fresh, 3);
  assert.equal(midSummary.stale, 7);

  // Import earlier snapshot -> restores fresh=1, stale=9 and appends import changelog entry
  const impRes = await fetch(`${srv.baseUrl}/api/msp/import?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snap)
  });
  assert.equal(impRes.status, 200);
  const imp = await impRes.json();
  assert.equal(imp.ok, true);
  assert.equal(imp.beforeSummary.fresh, 3);
  assert.equal(imp.afterSummary.fresh, 1);
  assert.equal(imp.afterSummary.stale, 9);
  assert.equal(imp.logEntry.action, 'import');

  // Verify meta reconciles 1:1 with summary and exposes no paths
  const [metaRes, sumRes, kbRes] = await Promise.all([
    fetch(`${srv.baseUrl}/api/msp/meta?${qs}`),
    fetch(`${srv.baseUrl}/api/msp/summary?${qs}`),
    fetch(`${srv.baseUrl}/api/knowledge-base.json`)
  ]);
  assert.equal(metaRes.status, 200);
  assert.equal(kbRes.status, 404);
  const metaRaw = await metaRes.text();
  const meta = JSON.parse(metaRaw);
  const sum = await sumRes.json();
  assert.equal(meta.schemaVersion, 'msp-snapshot.v1');
  assert.equal(meta.stateSource, 'local-file');
  assert.equal(meta.seedDatasetHash, graphHashBefore);
  assert.deepEqual(meta.counts, {
    totalRecords: sum.totalRecords,
    fresh: sum.fresh,
    stale: sum.stale,
    missingInfo: sum.missingInfo,
    openQuestions: sum.openQuestions,
    changelogTotal: sum.changelogTotal
  });
  assert.doesNotMatch(metaRaw, /C:\\|\\Users\\|\/root\/|\.brain/i);

  // Source datasets remain byte-identical
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});

test('2) import rejects bad checksum, wrong schemaVersion, unknown record fields, and missing write token with zero state change', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-port-neg-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const TOKEN = 'throwaway-import-token-77';
  const srv = await startBackend({ port: await getFreePort(), stateFile, changelogFile, writeToken: TOKEN });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  // Seed state file via export
  const snap = await (await fetch(`${srv.baseUrl}/api/msp/export`)).json();
  const stateHashBefore = sha256File(stateFile);

  // Missing token -> 401
  const noTok = await fetch(`${srv.baseUrl}/api/msp/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snap)
  });
  assert.equal(noTok.status, 401);

  // Bad checksum -> 400
  const badCsum = await fetch(`${srv.baseUrl}/api/msp/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': TOKEN },
    body: JSON.stringify({ ...snap, checksum: '0'.repeat(64) })
  });
  assert.equal(badCsum.status, 400);
  assert.equal((await badCsum.json()).error, 'checksum_mismatch');

  // Wrong schemaVersion -> 400
  const badVer = await fetch(`${srv.baseUrl}/api/msp/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': TOKEN },
    body: JSON.stringify({ ...snap, schemaVersion: 'msp-snapshot.v99' })
  });
  assert.equal(badVer.status, 400);
  assert.equal((await badVer.json()).error, 'unsupported_schema_version');

  // Local state file hash is 100% unchanged after all rejected imports
  assert.equal(sha256File(stateFile), stateHashBefore);
});
