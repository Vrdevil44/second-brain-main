import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runStalenessCheck,
  generateMissingInfoQuestions,
  applyConversationalUpdate
} from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');

function loadSyntheticGraph() {
  return JSON.parse(readFileSync(GRAPH_PATH, 'utf8'));
}

test('1) staleness check flags synthetic MSP records past freshness window with reason and age', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');

  const report = runStalenessCheck({
    graph: loadSyntheticGraph(),
    stateFile,
    windowDays: 30,
    asOf: '2026-12-29'
  });

  assert.equal(report.source, 'synthetic-msp-copy');
  assert.equal(report.totalRecords, 10);
  assert.equal(report.flaggedCount, 10);
  assert.equal(report.freshCount, 0);

  const cl001 = report.records.find((r) => r.clientId === 'client-cl-001');
  assert.ok(cl001);
  assert.equal(cl001.status, 'stale');
  assert.equal(cl001.ageDays, 35);
  assert.ok(cl001.reasons.includes('stale_past_30d_window'));
  assert.ok(cl001.reasons.includes('missing_compliance_confirmation'));

  const cl003 = report.records.find((r) => r.clientId === 'client-cl-003');
  assert.ok(cl003.reasons.includes('legacy_arch08_migration_unconfirmed'));
});

test('2) missing-info questions generate exact human questions with no invented answers', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');

  const qReport = generateMissingInfoQuestions({
    graph: loadSyntheticGraph(),
    stateFile,
    windowDays: 30,
    asOf: '2026-12-29'
  });

  assert.equal(qReport.questionCount, 10);
  const q1 = qReport.questions.find((q) => q.clientId === 'client-cl-001');
  assert.ok(q1);
  assert.equal(q1.questionId, 'Q-client-cl-001');
  assert.match(q1.question, /CL-001 · Rossi Fabrication/);
  assert.match(q1.question, /35 days ago/);
  assert.match(q1.question, /compliance/i);
  assert.equal('answer' in q1, false, 'questions must never invent answers');
});

test('3) conversational update applies to local synthetic copy only, clears flag, and logs before/after', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graphBeforeRaw = readFileSync(GRAPH_PATH, 'utf8');

  const res = applyConversationalUpdate({
    graph: loadSyntheticGraph(),
    stateFile,
    changelogFile,
    clientId: 'client-cl-001',
    answer: 'Verified 21 users, 36 devices, ARCH-02 healthy, no regulated compliance obligations apply.',
    windowDays: 30,
    asOf: '2026-12-29'
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(res.before.flagged, true);
  assert.equal(res.before.status, 'stale');
  assert.equal(res.after.flagged, false);
  assert.equal(res.after.status, 'fresh');
  assert.equal(res.after.ageDays, 0);
  assert.deepEqual(res.after.reasons, []);
  assert.equal(res.remainingQuestions, 9);

  // Verify before/after changelog entry was written
  const lines = readFileSync(changelogFile, 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length, 1);
  const entry = JSON.parse(lines[0]);
  assert.equal(entry.clientId, 'client-cl-001');
  assert.equal(entry.before.flagged, true);
  assert.equal(entry.after.flagged, false);

  // Verify re-running staleness shows CL-001 cleared and 9 remaining
  const post = runStalenessCheck({
    graph: loadSyntheticGraph(),
    stateFile,
    windowDays: 30,
    asOf: '2026-12-29'
  });
  assert.equal(post.freshCount, 1);
  assert.equal(post.flaggedCount, 9);

  // Verify source portal/graph.json was never mutated
  assert.equal(readFileSync(GRAPH_PATH, 'utf8'), graphBeforeRaw);
});

test('4) conversational update refuses secrets and unknown clients', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');

  const secretRes = applyConversationalUpdate({
    graph: loadSyntheticGraph(),
    stateFile,
    clientId: 'client-cl-001',
    answer: 'Token is ghp_1234567890abcdefghij1234567890'
  });
  assert.equal(secretRes.ok, false);
  assert.equal(secretRes.status, 422);
  assert.equal(secretRes.error, 'privacy_refused');

  const missingRes = applyConversationalUpdate({
    graph: loadSyntheticGraph(),
    stateFile,
    clientId: 'client-cl-999',
    answer: 'Verified.'
  });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.status, 404);
});
