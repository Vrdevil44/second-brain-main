#!/usr/bin/env node
// End-to-end living-documentation HTTP smoke script (synthetic MSP data only).
// Boots isolated loopback backends on ephemeral ports with temp synthetic state
// and runs the full 9-step loop:
//   1) health (+ knowledge-base.json 404 privacy guard)
//   2) summary (initial 10 stale, 0 fresh)
//   3) questions (oldest open missing-info question)
//   4) answer (missing-token 401 guard + valid token 200)
//   5) changelog (newest entry reflects answer)
//   6) records (stale count drops 10 -> 9)
//   7) export (snapshot canonical SHA-256 verified)
//   8) import into second fresh backend state (with token)
//   9) meta reconciles 1:1 with summary on second backend
//
// Prints one clean line per step, never prints secrets or filesystem paths,
// and exits non-zero on any mismatch.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeSnapshotChecksum } from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QS = 'windowDays=30&asOf=2026-12-29';
const THROWAWAY_TOKEN = 'e2e-smoke-throwaway-token-01';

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

async function bootBackend({ stateFile, changelogFile, writeToken }) {
  const port = await getFreePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      MSP_WRITE_TOKEN: writeToken,
      MSP_RATE_LIMIT_MAX: '50',
      BRAIN_SYNTHETIC_STATE_FILE: stateFile,
      BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile
    },
    stdio: 'ignore'
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/health`);
      if (r.ok) return { child, baseUrl };
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  try { child.kill('SIGKILL'); } catch {}
  throw new Error('Backend failed to start within timeout');
}

const tmp1 = fs.mkdtempSync(path.join(tmpdir(), 'msp-smoke-1-'));
const tmp2 = fs.mkdtempSync(path.join(tmpdir(), 'msp-smoke-2-'));
let srv1 = null;
let srv2 = null;

try {
  srv1 = await bootBackend({
    stateFile: path.join(tmp1, 'state.json'),
    changelogFile: path.join(tmp1, 'changelog.jsonl'),
    writeToken: THROWAWAY_TOKEN
  });

  // 1) health + privacy guard
  const hRes = await fetch(`${srv1.baseUrl}/api/msp/health`);
  assert.equal(hRes.status, 200);
  const h = await hRes.json();
  assert.equal(h.ok, true);
  assert.equal(h.writeAuth, 'enabled');
  assert.equal(h.datasetRecordCount, 10);
  const kbRes = await fetch(`${srv1.baseUrl}/api/knowledge-base.json`);
  assert.equal(kbRes.status, 404);
  console.log(`1/9 health    OK  status=200 writeAuth=${h.writeAuth} records=${h.datasetRecordCount} kbGuard=404`);

  // 2) summary (initial)
  const s1Res = await fetch(`${srv1.baseUrl}/api/msp/summary?${QS}`);
  assert.equal(s1Res.status, 200);
  const s1 = await s1Res.json();
  assert.equal(s1.totalRecords, 10);
  assert.equal(s1.fresh, 0);
  assert.equal(s1.stale, 10);
  assert.equal(s1.changelogTotal, 0);
  console.log(`2/9 summary   OK  total=${s1.totalRecords} fresh=${s1.fresh} stale=${s1.stale} openQuestions=${s1.openQuestions}`);

  // 3) questions (oldest open)
  const qRes = await fetch(`${srv1.baseUrl}/api/msp/questions?${QS}&limit=1`);
  assert.equal(qRes.status, 200);
  const q = await qRes.json();
  assert.equal(q.total, 10);
  assert.equal(q.count, 1);
  const targetId = q.questions[0].clientId;
  assert.equal(targetId, 'client-cl-001');
  console.log(`3/9 questions OK  total=${q.total} oldest=${targetId} ageDays=${q.questions[0].ageDays} field=${q.questions[0].field}`);

  // 4) answer (verify 401 without token, then 200 with token)
  const unauthRes = await fetch(`${srv1.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: targetId, answer: 'Blocked without token.', windowDays: 30, asOf: '2026-12-29' })
  });
  assert.equal(unauthRes.status, 401);

  const ansRes = await fetch(`${srv1.baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': THROWAWAY_TOKEN },
    body: JSON.stringify({
      clientId: targetId,
      answer: 'Verified synthetic MSP client record; no regulated obligations apply.',
      windowDays: 30,
      asOf: '2026-12-29'
    })
  });
  assert.equal(ansRes.status, 200);
  const ans = await ansRes.json();
  assert.equal(ans.ok, true);
  assert.equal(ans.before.status, 'stale');
  assert.equal(ans.after.status, 'fresh');
  assert.equal(ans.remainingQuestions, 9);
  console.log(`4/9 answer    OK  unauth=401 auth=200 ${targetId} ${ans.before.status}->${ans.after.status} remainingQ=${ans.remainingQuestions}`);

  // 5) changelog
  const logRes = await fetch(`${srv1.baseUrl}/api/msp/changelog?limit=1`);
  assert.equal(logRes.status, 200);
  const log = await logRes.json();
  assert.equal(log.total, 1);
  assert.equal(log.entries[0].clientId, targetId);
  assert.equal(log.entries[0].after.flagged, false);
  console.log(`5/9 changelog OK  total=${log.total} newest=${log.entries[0].clientId} flagged=${log.entries[0].after.flagged}`);

  // 6) records stale count drops
  const recRes = await fetch(`${srv1.baseUrl}/api/msp/records?state=stale&${QS}`);
  assert.equal(recRes.status, 200);
  const rec = await recRes.json();
  assert.equal(rec.matched, 9);
  assert.equal(rec.counts.fresh, 1);
  assert.equal(rec.counts.stale, 9);
  console.log(`6/9 records   OK  staleMatched=${rec.matched} counts(fresh=${rec.counts.fresh},stale=${rec.counts.stale})`);

  // 7) export + SHA-256 verification
  const expRes = await fetch(`${srv1.baseUrl}/api/msp/export`);
  assert.equal(expRes.status, 200);
  const snap = await expRes.json();
  assert.equal(snap.schemaVersion, 'msp-snapshot.v1');
  const recomputed = computeSnapshotChecksum({
    schemaVersion: snap.schemaVersion,
    records: snap.records,
    changelog: snap.changelog
  });
  assert.equal(snap.checksum, recomputed);
  console.log(`7/9 export    OK  schema=${snap.schemaVersion} records=${snap.recordCount} sha256Verified=true`);

  // 8) import into second fresh backend state
  srv2 = await bootBackend({
    stateFile: path.join(tmp2, 'state.json'),
    changelogFile: path.join(tmp2, 'changelog.jsonl'),
    writeToken: THROWAWAY_TOKEN
  });
  const impRes = await fetch(`${srv2.baseUrl}/api/msp/import?${QS}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-msp-write-token': THROWAWAY_TOKEN },
    body: JSON.stringify(snap)
  });
  assert.equal(impRes.status, 200);
  const imp = await impRes.json();
  assert.equal(imp.ok, true);
  assert.equal(imp.afterSummary.fresh, 1);
  assert.equal(imp.afterSummary.stale, 9);
  assert.equal(imp.logEntry.action, 'import');
  console.log(`8/9 import    OK  status=200 fresh=${imp.afterSummary.fresh} stale=${imp.afterSummary.stale} action=${imp.logEntry.action}`);

  // 9) meta reconciles 1:1 with summary on second backend
  const [m2Res, s2Res] = await Promise.all([
    fetch(`${srv2.baseUrl}/api/msp/meta?${QS}`),
    fetch(`${srv2.baseUrl}/api/msp/summary?${QS}`)
  ]);
  assert.equal(m2Res.status, 200);
  assert.equal(s2Res.status, 200);
  const m2 = await m2Res.json();
  const s2 = await s2Res.json();
  assert.equal(m2.stateSource, 'local-file');
  assert.deepEqual(m2.counts, {
    totalRecords: s2.totalRecords,
    fresh: s2.fresh,
    stale: s2.stale,
    missingInfo: s2.missingInfo,
    openQuestions: s2.openQuestions,
    changelogTotal: s2.changelogTotal
  });
  console.log(`9/9 meta      OK  reconciled=true stateSource=${m2.stateSource} fresh=${m2.counts.fresh} stale=${m2.counts.stale} changelogTotal=${m2.counts.changelogTotal}`);
} catch (err) {
  console.error(`E2E smoke failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  try { srv1?.child.kill('SIGKILL'); } catch {}
  try { srv2?.child.kill('SIGKILL'); } catch {}
  try { fs.rmSync(tmp1, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tmp2, { recursive: true, force: true }); } catch {}
}
