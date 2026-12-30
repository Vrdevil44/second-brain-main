import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_PATCH_NOTES_LEN,
  createSyntheticRecord
} from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const CSV_PATH = path.join(ROOT, 'demo', 'clients', 'master', 'clients.csv');

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const loadGraph = () => JSON.parse(readFileSync(GRAPH_PATH, 'utf8'));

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

test('1) POST /api/msp/records creates record with deterministic slug + collision suffix and reconciles across summary, graph, search, and detail', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-create-'));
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

  // Create record #1
  const c1Res = await fetch(`${srv.baseUrl}/api/msp/records?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4173' },
    body: JSON.stringify({
      name: 'Northstar Bio Labs',
      domain: 'projects',
      relations: ['ARCH-01', 'SERVED_BY Aldercrest'],
      notes: 'Synthetic biotech pilot onboarded Q4.',
      status: 'active',
      lastVerified: '2026-12-29'
    })
  });
  assert.equal(c1Res.status, 201);
  const c1 = await c1Res.json();
  assert.equal(c1.ok, true);
  assert.equal(c1.clientId, 'client-northstar-bio-labs');
  assert.equal(c1.record.state, 'fresh');
  assert.equal(c1.record.ageDays, 0);
  assert.equal(c1.logEntry.action, 'create');
  assert.equal(c1.summary.totalRecords, 11);
  assert.equal(c1.summary.fresh, 1);

  // Different exact name that normalizes to the same slug -> collision suffix -2
  const c2Res = await fetch(`${srv.baseUrl}/api/msp/records?${qs}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Northstar-Bio-Labs' })
  });
  assert.equal(c2Res.status, 201);
  const c2 = await c2Res.json();
  assert.equal(c2.clientId, 'client-northstar-bio-labs-2');

  // Reconcile immediately across summary, graph, search, detail, and changelog
  const [sum, gr, srch, det, log] = await Promise.all([
    fetch(`${srv.baseUrl}/api/msp/summary?${qs}`).then((r) => r.json()),
    fetch(`${srv.baseUrl}/api/msp/graph?${qs}`).then((r) => r.json()),
    fetch(`${srv.baseUrl}/api/msp/search?q=Northstar&${qs}`).then((r) => r.json()),
    fetch(`${srv.baseUrl}/api/msp/records/client-northstar-bio-labs?${qs}`).then((r) => r.json()),
    fetch(`${srv.baseUrl}/api/msp/changelog?limit=2`).then((r) => r.json())
  ]);

  assert.equal(sum.totalRecords, 12);
  assert.equal(sum.fresh, 2);
  assert.equal(gr.nodes.filter((n) => n.isClientRecord).length, sum.totalRecords);
  assert.equal(gr.nodes.filter((n) => n.isClientRecord && n.state === 'fresh').length, sum.fresh);
  assert.equal(srch.totalMatches, 2);
  assert.equal(det.record.clientId, 'client-northstar-bio-labs');
  assert.equal(log.entries[0].action, 'create');

  // Source datasets remain immutable
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});

test('2) createSyntheticRecord refuses duplicate exact name (409), 400 validation errors, and 422 secrets with zero writes', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-create-neg-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadGraph();

  // Duplicate exact name (existing CL-001 label) -> 409
  const dup = createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'CL-001 · Rossi Fabrication' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.error, 'duplicate_record_name');

  // Unknown field -> 400
  const unk = createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Good Name', hacked: true } });
  assert.equal(unk.status, 400);
  assert.equal(unk.error, 'unknown_field');

  // Wrong type -> 400
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 123 } }).status, 400);
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Ok', relations: 'not-array' } }).status, 400);

  // Empty / whitespace name -> 400
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: '   ' } }).status, 400);

  // Oversized notes -> 400
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Ok', notes: 'x'.repeat(MAX_PATCH_NOTES_LEN + 1) } }).status, 400);

  // Invalid domain / status / date -> 400
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Ok', domain: 'bogus' } }).status, 400);
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Ok', status: 'deleted' } }).status, 400);
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Ok', lastVerified: 'bad-date' } }).status, 400);

  // Secret-looking value in name or notes -> 422
  const fakePat = ['ghp', '1234567890abcdefghij1234567890'].join('_');
  const fakeAws = ['AK', 'IA1234567890ABCDEF'].join('');
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: fakePat } }).status, 422);
  assert.equal(createSyntheticRecord({ graph, stateFile, changelogFile, body: { name: 'Ok', notes: fakeAws } }).status, 422);

  // Zero changelog written on any rejection
  assert.equal(existsSync(changelogFile), false);
});

test('3) POST /api/msp/records enforces 401 when MSP_WRITE_TOKEN is set and succeeds (201) with matching token', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-create-tok-'));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const TOKEN = 'throwaway-create-token-55';
  const srv = await startBackend({ port: await getFreePort(), stateFile, changelogFile, writeToken: TOKEN });

  t.after(() => {
    try { srv.child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  const noTok = await fetch(`${srv.baseUrl}/api/msp/records`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Guarded Client' })
  });
  assert.equal(noTok.status, 401);
  assert.equal(existsSync(changelogFile), false);

  const okTok = await fetch(`${srv.baseUrl}/api/msp/records`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': TOKEN },
    body: JSON.stringify({ name: 'Guarded Client' })
  });
  assert.equal(okTok.status, 201);
});
