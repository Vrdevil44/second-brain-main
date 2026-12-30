import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackup, runRestoreDrill } from '../scripts/msp-backup.mjs';
import { applyConversationalUpdate } from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const CSV_PATH = path.join(ROOT, 'demo', 'clients', 'master', 'clients.csv');

const sha256File = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('1) backup writes timestamped snapshot + verified .sha256 sidecar and rotates to keep newest 5', (t) => {
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'msp-bkp-rot-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const backupDir = path.join(tmp, 'backups');

  const created = [];
  const baseTime = Date.parse('2026-12-29T18:00:00.000Z');
  for (let i = 0; i < 7; i++) {
    const res = createBackup({
      graphPath: GRAPH_PATH,
      stateFile,
      changelogFile,
      backupDir,
      keep: 5,
      now: new Date(baseTime + i * 1000)
    });
    assert.equal(res.ok, true);
    assert.match(res.fileSha256, /^[0-9a-f]{64}$/);
    assert.match(res.payloadChecksum, /^[0-9a-f]{64}$/);
    created.push(res.filename);
  }

  const remainingJson = fs.readdirSync(backupDir).filter((f) => f.endsWith('.json')).sort();
  const remainingSha = fs.readdirSync(backupDir).filter((f) => f.endsWith('.sha256')).sort();
  assert.equal(remainingJson.length, 5);
  assert.equal(remainingSha.length, 5);
  // Oldest 2 rotated out, newest 5 kept
  assert.deepEqual(remainingJson, created.slice(2));
});

test('2) restore drill imports backup into fresh temp state, reconciles summary/meta 1:1, preserves changelog, and keeps source immutable', (t) => {
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'msp-bkp-drill-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const backupDir = path.join(tmp, 'backups');
  const graph = JSON.parse(fs.readFileSync(GRAPH_PATH, 'utf8'));
  const graphHashBefore = sha256File(GRAPH_PATH);
  const csvHashBefore = sha256File(CSV_PATH);

  for (const cid of ['client-cl-001', 'client-cl-002']) {
    const r = applyConversationalUpdate({
      graph, stateFile, changelogFile, clientId: cid, answer: `Verified ${cid}.`, windowDays: 30, asOf: '2026-12-29'
    });
    assert.equal(r.ok, true);
  }

  const bkp = createBackup({ graphPath: GRAPH_PATH, stateFile, changelogFile, backupDir, keep: 5 });
  assert.equal(bkp.ok, true);
  assert.equal(bkp.changelogCount, 2);

  const drill = runRestoreDrill({ backupDir, graphPath: GRAPH_PATH, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(drill.ok, true);
  assert.equal(drill.reconciled, true);
  assert.equal(drill.changelogSurvived, true);
  assert.equal(drill.summary.fresh, 2);
  assert.equal(drill.summary.stale, 8);
  assert.equal(drill.summary.changelogTotal, 3); // 2 original + 1 import audit entry
  assert.deepEqual(drill.metaCounts, {
    totalRecords: drill.summary.totalRecords,
    fresh: drill.summary.fresh,
    stale: drill.summary.stale,
    missingInfo: drill.summary.missingInfo,
    openQuestions: drill.summary.openQuestions,
    changelogTotal: drill.summary.changelogTotal
  });

  // Original synthetic datasets untouched
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});

test('3) corrupt backup fails restore drill with zero change to target state', (t) => {
  const tmp = fs.mkdtempSync(path.join(tmpdir(), 'msp-bkp-corrupt-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const backupDir = path.join(tmp, 'backups');

  const bkp = createBackup({ graphPath: GRAPH_PATH, stateFile, changelogFile, backupDir, keep: 5 });

  // Target state file already exists with known hash
  const targetState = path.join(tmp, 'target-state.json');
  const targetLog = path.join(tmp, 'target-changelog.jsonl');
  fs.writeFileSync(targetState, '{"version":1,"records":[{"clientId":"client-cl-001","label":"Keep"}]}', 'utf8');
  const targetHashBefore = sha256File(targetState);

  // Case A: tamper with .sha256 sidecar -> fails with sidecar_sha256_mismatch
  const tamperedSidecarBackup = path.join(tmp, 'bad-sidecar.json');
  fs.copyFileSync(bkp.filePath, tamperedSidecarBackup);
  fs.writeFileSync(`${tamperedSidecarBackup}.sha256`, `${'0'.repeat(64)}  bad-sidecar.json\n`, 'utf8');
  const resA = runRestoreDrill({
    backupFile: tamperedSidecarBackup,
    graphPath: GRAPH_PATH,
    targetStateFile: targetState,
    targetChangelogFile: targetLog
  });
  assert.equal(resA.ok, false);
  assert.equal(resA.error, 'sidecar_sha256_mismatch');
  assert.equal(sha256File(targetState), targetHashBefore);

  // Case B: tamper with JSON payload without sidecar -> fails with checksum_mismatch
  const tamperedPayloadBackup = path.join(tmp, 'bad-payload.json');
  const obj = JSON.parse(fs.readFileSync(bkp.filePath, 'utf8'));
  obj.records[0].label = 'Tampered Label';
  fs.writeFileSync(tamperedPayloadBackup, JSON.stringify(obj), 'utf8');
  const resB = runRestoreDrill({
    backupFile: tamperedPayloadBackup,
    graphPath: GRAPH_PATH,
    targetStateFile: targetState,
    targetChangelogFile: targetLog
  });
  assert.equal(resB.ok, false);
  assert.equal(resB.error, 'checksum_mismatch');
  assert.equal(sha256File(targetState), targetHashBefore);
});
