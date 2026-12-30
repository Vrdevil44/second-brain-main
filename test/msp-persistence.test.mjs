import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStalenessCheck } from '../backend/msp-self-healing.mjs';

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

async function startBackend({ port, stateFile, changelogFile }) {
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: stateFile,
      BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`);
      if (r.ok) return { child, baseUrl, getStderr: () => stderr };
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  try { child.kill('SIGKILL'); } catch {}
  throw new Error(`Backend did not start on ${port}: ${stderr}`);
}

test('1) answer + PATCH persist across backend restart; original synthetic datasets stay immutable', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-persist-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graphHashBefore = sha256File(GRAPH_PATH);
  const csvHashBefore = sha256File(CSV_PATH);

  let srv1 = null;
  let srv2 = null;
  t.after(() => {
    try { srv1?.child.kill('SIGKILL'); } catch {}
    try { srv2?.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  // Boot #1: answer CL-001 and PATCH CL-002
  srv1 = await startBackend({ port: await getFreePort(), stateFile, changelogFile });
  const r1 = await fetch(`${srv1.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Verified CL-001.', windowDays: 30, asOf: '2026-12-29' })
  });
  assert.equal(r1.status, 200);

  const r2 = await fetch(`${srv1.baseUrl}/api/msp/records/client-cl-002?windowDays=30&asOf=2026-12-29`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lastVerified: '2026-12-29', complianceReviewed: true, notes: 'Verified CL-002 via PATCH.' })
  });
  assert.equal(r2.status, 200);

  // Stop server #1 cleanly
  srv1.child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 150));

  // Boot #2 pointing at the same state & changelog files
  srv2 = await startBackend({ port: await getFreePort(), stateFile, changelogFile });
  const sum = await (await fetch(`${srv2.baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`)).json();
  const gr = await (await fetch(`${srv2.baseUrl}/api/msp/graph?windowDays=30&asOf=2026-12-29`)).json();
  const log = await (await fetch(`${srv2.baseUrl}/api/msp/changelog?limit=5`)).json();

  assert.equal(sum.fresh, 2);
  assert.equal(sum.stale, 8);
  assert.equal(sum.changelogTotal, 2);
  assert.equal(gr.nodes.find((n) => n.id === 'client-cl-001').state, 'fresh');
  assert.equal(gr.nodes.find((n) => n.id === 'client-cl-002').state, 'fresh');
  assert.equal(log.total, 2);
  assert.equal(log.entries[0].clientId, 'client-cl-002');
  assert.equal(log.entries[1].clientId, 'client-cl-001');

  // Original synthetic dataset files never mutated
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});

test('2) dev:reset (--reset-only) clears persisted state back to flagged synthetic seed', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-reset-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');

  let srv1 = null;
  let srv2 = null;
  t.after(() => {
    try { srv1?.child.kill('SIGKILL'); } catch {}
    try { srv2?.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  srv1 = await startBackend({ port: await getFreePort(), stateFile, changelogFile });
  await fetch(`${srv1.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Verified.', windowDays: 30, asOf: '2026-12-29' })
  });
  srv1.child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 150));

  const reset = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dev-all.mjs'), '--reset-only'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      BRAIN_SYNTHETIC_STATE_FILE: stateFile,
      BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile
    }
  });
  assert.equal(reset.status, 0);
  assert.match(reset.stdout, /cleared 2 file/);

  srv2 = await startBackend({ port: await getFreePort(), stateFile, changelogFile });
  const sum = await (await fetch(`${srv2.baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`)).json();
  assert.equal(sum.fresh, 0);
  assert.equal(sum.stale, 10);
  assert.equal(sum.changelogTotal, 0);
});

test('3) corrupted state file falls back to synthetic seed with clear warning log and never crashes', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-corrupt-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  writeFileSync(stateFile, '{corrupt json!!!', 'utf8');

  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const graph = JSON.parse(readFileSync(GRAPH_PATH, 'utf8'));
    const report = runStalenessCheck({ graph, stateFile, windowDays: 30, asOf: '2026-12-29' });
    assert.equal(report.totalRecords, 10);
    assert.equal(report.flaggedCount, 10);
    assert.equal(report.freshCount, 0);
  } finally {
    console.warn = origWarn;
  }

  assert.ok(warnings.some((w) => /\[msp-self-healing\] corrupt state file/i.test(w)), 'expected clear corrupt-file warning log');
  // Re-seeded file is now valid JSON again
  const healed = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(healed.records.length, 10);
});
