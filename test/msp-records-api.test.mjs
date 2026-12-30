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
  getSyntheticRecord,
  patchSyntheticRecord,
  readChangelog,
  listSyntheticRecords,
  getSyntheticHealth,
  getSyntheticSummary,
  searchSyntheticRecords
} from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const CSV_PATH = path.join(ROOT, 'demo', 'clients', 'master', 'clients.csv');

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const loadSyntheticGraph = () => JSON.parse(readFileSync(GRAPH_PATH, 'utf8'));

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

async function waitForServer(baseUrl, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/summary`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Backend at ${baseUrl} did not become ready`);
}

test('GET record returns state, ageDays, openQuestion, and clean 404 for unknown id', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-rec-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const graph = loadSyntheticGraph();

  const ok = getSyntheticRecord({ graph, stateFile, clientId: 'client-cl-003', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 200);
  assert.equal(ok.record.clientId, 'client-cl-003');
  assert.equal(ok.record.state, 'stale');
  assert.equal(ok.record.ageDays, 35);
  assert.equal(ok.record.openQuestionField, 'lastVerified');
  assert.match(ok.record.openQuestion, /CL-003 · Rossi Foundation/);
  assert.match(ok.record.openQuestion, /ARCH-08/);

  const missing = getSyntheticRecord({ graph, stateFile, clientId: 'client-cl-999', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);

  const badParam = getSyntheticRecord({ graph, stateFile, clientId: 'client-cl-003', windowDays: 0 });
  assert.equal(badParam.ok, false);
  assert.equal(badParam.status, 400);
});

test('PATCH record recomputes staleness, writes changelog, and leaves original synthetic datasets immutable', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-rec-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();
  const graphHashBefore = sha256File(GRAPH_PATH);
  const csvHashBefore = sha256File(CSV_PATH);

  const res = patchSyntheticRecord({
    graph,
    stateFile,
    changelogFile,
    clientId: 'client-cl-003',
    patch: {
      lastVerified: '2026-12-29',
      complianceReviewed: true,
      migrationPlanConfirmed: true,
      notes: 'ARCH-08 -> ARCH-01 migration scheduled for Q2 2027.',
      status: 'active'
    },
    windowDays: 30,
    asOf: '2026-12-29'
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.before.status, 'stale');
  assert.equal(res.before.ageDays, 35);
  assert.equal(res.after.status, 'fresh');
  assert.equal(res.after.ageDays, 0);
  assert.equal(res.record.state, 'fresh');
  assert.equal(res.record.openQuestion, null);
  assert.equal(res.record.notes, 'ARCH-08 -> ARCH-01 migration scheduled for Q2 2027.');

  const log = readChangelog({ changelogFile });
  assert.equal(log.total, 1);
  assert.equal(log.entries[0].action, 'patch');
  assert.equal(log.entries[0].clientId, 'client-cl-003');
  assert.equal(log.entries[0].before.flagged, true);
  assert.equal(log.entries[0].after.flagged, false);

  // Original synthetic dataset files remain byte-identical
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});

test('PATCH rejects unknown fields, wrong types, empty/oversized values, secrets, and unknown id with zero writes', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-rec-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Empty patch -> 400
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: {} }).status, 400);
  // Unknown field -> 400
  const unk = patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { evilField: 'x' } });
  assert.equal(unk.status, 400);
  assert.equal(unk.error, 'unknown_field');
  // Wrong type -> 400
  const wrongType = patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { complianceReviewed: 'yes' } });
  assert.equal(wrongType.status, 400);
  assert.equal(wrongType.error, 'invalid_type');
  // Empty/whitespace value -> 400
  const emptyVal = patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { notes: '   ' } });
  assert.equal(emptyVal.status, 400);
  assert.equal(emptyVal.error, 'empty_value');
  // Invalid date -> 400
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { lastVerified: 'not-a-date' } }).status, 400);
  // Invalid status enum -> 400
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { status: 'deleted' } }).status, 400);
  // Oversized notes -> 413
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { notes: 'a'.repeat(MAX_PATCH_NOTES_LEN + 1) } }).status, 413);
  // Secret in notes -> 422
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { notes: ['ghp', '1234567890abcdefghij1234567890'].join('_') } }).status, 422);
  // Unknown id -> 404
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-999', patch: { complianceReviewed: true } }).status, 404);

  // Zero changelog written on any rejection
  assert.equal(existsSync(changelogFile), false);
});

test('HTTP GET/PATCH/OPTIONS /api/msp/records/:id end-to-end with local-orb CORS', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-rec-http-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, 'state.json'),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, 'changelog.jsonl')
    },
    stdio: 'ignore'
  });

  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  await waitForServer(baseUrl);

  const pre = await fetch(`${baseUrl}/api/msp/records/client-cl-003`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('access-control-allow-methods') || '', /PATCH/);

  const gRes = await fetch(`${baseUrl}/api/msp/records/client-cl-003?windowDays=30&asOf=2026-12-29`, {
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(gRes.status, 200);
  const gJson = await gRes.json();
  assert.equal(gJson.record.state, 'stale');

  const pRes = await fetch(`${baseUrl}/api/msp/records/client-cl-003?windowDays=30&asOf=2026-12-29`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:4173' },
    body: JSON.stringify({ lastVerified: '2026-12-29', complianceReviewed: true, migrationPlanConfirmed: true })
  });
  assert.equal(pRes.status, 200);
  const pJson = await pRes.json();
  assert.equal(pJson.record.state, 'fresh');

  // Verify GET /api/msp/records list & GET /api/msp/health over HTTP
  const listRes = await fetch(`${baseUrl}/api/msp/records?state=fresh&limit=5&offset=0&windowDays=30&asOf=2026-12-29`, {
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.matched, 1);
  assert.equal(listJson.records[0].clientId, 'client-cl-003');

  const badList = await fetch(`${baseUrl}/api/msp/records?state=bogus`);
  assert.equal(badList.status, 400);

  const healthRes = await fetch(`${baseUrl}/api/msp/health`);
  assert.equal(healthRes.status, 200);
  const healthRaw = await healthRes.text();
  const healthJson = JSON.parse(healthRaw);
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.datasetRecordCount, 10);
  assert.equal(healthJson.stateStatus, 'persisted');
  assert.equal(typeof healthJson.uptimeSeconds, 'number');
  // Never expose filesystem paths or secrets in health payload
  assert.doesNotMatch(healthRaw, /C:\\|\\Users\\|\/root\/|\.brain/i);
});

test('GET /api/msp/records supports state filters, q search, oldest-first default, pagination, bad-param 400s, and reconciles with summary', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-list-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Patch CL-001 to fresh so we have both fresh (1) and stale (9)
  patchSyntheticRecord({
    graph, stateFile, changelogFile, clientId: 'client-cl-001',
    patch: { lastVerified: '2026-12-29', complianceReviewed: true },
    windowDays: 30, asOf: '2026-12-29'
  });

  const summary = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  const all = listSyntheticRecords({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(all.status, 200);
  assert.equal(all.total, summary.totalRecords);
  assert.equal(all.counts.fresh, summary.fresh);
  assert.equal(all.counts.stale, summary.stale);
  assert.equal(all.counts.missingInfo, summary.missingInfo);
  assert.equal(all.counts.openQuestions, summary.openQuestions);
  // Oldest-first default: stale (age 35) comes before fresh (age 0)
  assert.equal(all.records[0].state, 'stale');
  assert.equal(all.records[all.records.length - 1].clientId, 'client-cl-001');

  // Filter by state
  const onlyFresh = listSyntheticRecords({ graph, stateFile, changelogFile, state: 'fresh', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(onlyFresh.matched, 1);
  assert.equal(onlyFresh.records[0].clientId, 'client-cl-001');

  const onlyMissing = listSyntheticRecords({ graph, stateFile, changelogFile, state: 'missing-info', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(onlyMissing.matched, summary.missingInfo);

  // Text search q
  const searchRossi = listSyntheticRecords({ graph, stateFile, changelogFile, q: 'Rossi', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(searchRossi.matched, 2);

  // Pagination limit + offset
  const page2 = listSyntheticRecords({ graph, stateFile, changelogFile, state: 'stale', limit: 2, offset: 2, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(page2.matched, 9);
  assert.equal(page2.count, 2);
  assert.equal(page2.offset, 2);

  // Strict 400 validation on bad params
  assert.equal(listSyntheticRecords({ graph, stateFile, state: 'unknown' }).status, 400);
  assert.equal(listSyntheticRecords({ graph, stateFile, sort: 'random' }).status, 400);
  assert.equal(listSyntheticRecords({ graph, stateFile, limit: 0 }).status, 400);
  assert.equal(listSyntheticRecords({ graph, stateFile, limit: 999 }).status, 400);
  assert.equal(listSyntheticRecords({ graph, stateFile, offset: -1 }).status, 400);
  assert.equal(listSyntheticRecords({ graph, stateFile, q: 'a'.repeat(201) }).status, 400);

  // Health helper: seed-only when file absent
  const hSeed = getSyntheticHealth({ graph, stateFile: path.join(tmp, 'does-not-exist.json'), version: '1.0.0', commit: 'abc1234' });
  assert.equal(hSeed.ok, true);
  assert.equal(hSeed.stateStatus, 'seed-only');
  assert.equal(hSeed.datasetRecordCount, 10);
});

test('PATCH parity with create: updates name/domain/relations/notes, rejects duplicate name (409) & bad domain/relations (400/422), and reconciles search/summary', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-patch-parity-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Duplicate exact name against CL-002 -> 409, zero changelog write
  const dup = patchSyntheticRecord({
    graph, stateFile, changelogFile, clientId: 'client-cl-001',
    patch: { name: 'CL-002 · Alder Manufacturing' }, windowDays: 30, asOf: '2026-12-29'
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.error, 'duplicate_record_name');

  // Bad domain / relations / secret in name -> 400/422, zero changelog write
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { domain: 'invalid-domain' } }).status, 400);
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { relations: 'not-an-array' } }).status, 400);
  const fakePat = ['ghp', '1234567890abcdefghij1234567890'].join('_');
  assert.equal(patchSyntheticRecord({ graph, stateFile, changelogFile, clientId: 'client-cl-001', patch: { name: fakePat } }).status, 422);
  assert.equal(existsSync(changelogFile), false);

  // Valid parity PATCH updating name, domain, relations, notes, lastVerified, complianceReviewed
  const ok = patchSyntheticRecord({
    graph, stateFile, changelogFile, clientId: 'client-cl-001',
    patch: {
      name: 'CL-001 · Rossi Precision Works',
      domain: 'systems',
      relations: ['ARCH-01', 'SERVED_BY Aldercrest'],
      notes: 'Upgraded to Precision Works synthetic profile.',
      lastVerified: '2026-12-29',
      complianceReviewed: true
    },
    windowDays: 30,
    asOf: '2026-12-29'
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.record.label, 'CL-001 · Rossi Precision Works');
  assert.equal(ok.record.domain, 'systems');
  assert.deepEqual(ok.record.relations, ['ARCH-01', 'SERVED_BY Aldercrest']);
  assert.equal(ok.summary.fresh, 1);

  // Search immediately finds the updated name & notes
  const found = searchSyntheticRecords({ graph, stateFile, q: 'Precision', windowDays: 30, asOf: '2026-12-29' });
  assert.equal(found.totalMatches, 1);
  assert.equal(found.results[0].clientId, 'client-cl-001');
  assert.equal(found.results[0].state, 'fresh');
});
