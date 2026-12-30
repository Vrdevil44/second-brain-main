import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_ANSWER_LEN,
  runStalenessCheck,
  generateMissingInfoQuestions,
  applyConversationalUpdate,
  readChangelog,
  getSyntheticSummary,
  buildSyntheticOrbGraph
} from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRAPH_PATH = path.join(ROOT, 'portal', 'graph.json');
const CSV_PATH = path.join(ROOT, 'demo', 'clients', 'master', 'clients.csv');

const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const loadSyntheticGraph = () => JSON.parse(readFileSync(GRAPH_PATH, 'utf8'));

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

test('3) conversational update applies to local copy only, clears flag, logs before/after, and leaves source datasets immutable', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graphHashBefore = sha256File(GRAPH_PATH);
  const csvHashBefore = sha256File(CSV_PATH);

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

  // Verify original synthetic datasets are byte-identical (immutable)
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});

test('4) hardened validation returns clean 4xx errors with zero changelog write on failure', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Unknown client id -> 404
  const unknownRes = applyConversationalUpdate({ graph, stateFile, changelogFile, clientId: 'client-cl-999', answer: 'Verified.' });
  assert.equal(unknownRes.ok, false);
  assert.equal(unknownRes.status, 404);

  // Empty answer -> 400
  const emptyRes = applyConversationalUpdate({ graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: '' });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.status, 400);

  // Whitespace-only answer -> 400
  const wsRes = applyConversationalUpdate({ graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: '   \t\n  ' });
  assert.equal(wsRes.ok, false);
  assert.equal(wsRes.status, 400);

  // Oversized answer (> 2000 chars) -> 413
  const bigRes = applyConversationalUpdate({ graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: 'x'.repeat(MAX_ANSWER_LEN + 1) });
  assert.equal(bigRes.ok, false);
  assert.equal(bigRes.status, 413);

  // Secret in answer -> 422
  const secretRes = applyConversationalUpdate({ graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: 'Token ghp_1234567890abcdefghij1234567890' });
  assert.equal(secretRes.ok, false);
  assert.equal(secretRes.status, 422);
  assert.equal(secretRes.error, 'privacy_refused');

  // No changelog written on any failed attempt
  assert.equal(existsSync(changelogFile), false);
});

test('5) readChangelog returns audit entries newest first, capped by limit, with exact counts', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Empty before any updates
  const emptyLog = readChangelog({ changelogFile });
  assert.equal(emptyLog.total, 0);
  assert.equal(emptyLog.count, 0);
  assert.deepEqual(emptyLog.entries, []);

  // Apply 3 updates in order: CL-001, CL-002, CL-003
  for (const cid of ['client-cl-001', 'client-cl-002', 'client-cl-003']) {
    const r = applyConversationalUpdate({
      graph, stateFile, changelogFile, clientId: cid, answer: `Verified ${cid} synthetic record.`, asOf: '2026-12-29'
    });
    assert.equal(r.ok, true);
  }

  // Newest first + capped at limit=2
  const capped = readChangelog({ changelogFile, limit: 2 });
  assert.equal(capped.source, 'synthetic-msp-copy');
  assert.equal(capped.total, 3);
  assert.equal(capped.count, 2);
  assert.equal(capped.limit, 2);
  assert.equal(capped.entries[0].clientId, 'client-cl-003');
  assert.equal(capped.entries[1].clientId, 'client-cl-002');
});

test('6) questions endpoint returns oldest-first, capped, excludes answered, and handles empty state', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Seed custom ages on a synthetic clone: CL-005 oldest (2026-10-01), CL-002 newer (2026-11-24)
  const customGraph = structuredClone(graph);
  const cl5 = customGraph.nodes.find((n) => n.id === 'client-cl-005');
  cl5.date = '2026-10-01';

  const capped = generateMissingInfoQuestions({
    graph: customGraph,
    stateFile,
    windowDays: 30,
    asOf: '2026-12-29',
    limit: 2
  });
  assert.equal(capped.total, 10);
  assert.equal(capped.count, 2);
  assert.equal(capped.limit, 2);
  assert.equal(capped.questions[0].clientId, 'client-cl-005'); // oldest first (89 days)
  assert.equal(capped.questions[0].ageDays, 89);
  assert.equal(capped.questions[0].field, 'lastVerified');
  assert.ok(capped.questions[0].question.length > 10);

  // Answer CL-005 -> excluded from open questions
  applyConversationalUpdate({
    graph: customGraph, stateFile, changelogFile, clientId: 'client-cl-005', answer: 'Verified.', asOf: '2026-12-29'
  });
  const afterOne = generateMissingInfoQuestions({
    graph: customGraph, stateFile, windowDays: 30, asOf: '2026-12-29', limit: 50
  });
  assert.equal(afterOne.total, 9);
  assert.equal(afterOne.questions.some((q) => q.clientId === 'client-cl-005'), false);

  // Answer remaining 9 -> empty questions list
  for (const q of afterOne.questions) {
    applyConversationalUpdate({
      graph: customGraph, stateFile, changelogFile, clientId: q.clientId, answer: 'Verified.', asOf: '2026-12-29'
    });
  }
  const emptyQ = generateMissingInfoQuestions({
    graph: customGraph, stateFile, windowDays: 30, asOf: '2026-12-29'
  });
  assert.equal(emptyQ.total, 0);
  assert.equal(emptyQ.count, 0);
  assert.deepEqual(emptyQ.questions, []);
});

test('7) getSyntheticSummary returns fresh, stale, missingInfo, and changelogTotal counts', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  const before = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(before.source, 'synthetic-msp-copy');
  assert.equal(before.totalRecords, 10);
  assert.equal(before.fresh, 0);
  assert.equal(before.stale, 10);
  assert.ok(before.missingInfo > 0);
  assert.equal(before.changelogTotal, 0);

  applyConversationalUpdate({
    graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: 'Verified CL-001.', asOf: '2026-12-29'
  });
  const after = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(after.fresh, 1);
  assert.equal(after.stale, 9);
  assert.equal(after.openQuestions, 9);
  assert.equal(after.changelogTotal, 1);
});

test('8) buildSyntheticOrbGraph reconciles 1:1 with summary, flips answered client to fresh, and validates params', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-heal-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const stateFile = path.join(tmp, 'state.json');
  const changelogFile = path.join(tmp, 'changelog.jsonl');
  const graph = loadSyntheticGraph();

  // Determinism + 1:1 reconciliation with summary
  const g1 = buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  const g2 = buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  assert.equal(g1.ok, true);
  assert.equal(JSON.stringify(g1), JSON.stringify(g2), 'graph output must be deterministic');

  const summaryBefore = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  const clientsBefore = g1.nodes.filter((n) => n.isClientRecord);
  assert.equal(clientsBefore.length, summaryBefore.totalRecords);
  assert.equal(clientsBefore.filter((n) => n.state === 'fresh').length, summaryBefore.fresh);
  assert.equal(clientsBefore.filter((n) => n.state === 'stale').length, summaryBefore.stale);
  assert.equal(clientsBefore.filter((n) => n.hasMissingInfo).length, summaryBefore.missingInfo);
  assert.equal(clientsBefore.filter((n) => n.openQuestionField !== null).length, summaryBefore.openQuestions);

  // Answer CL-001 -> flips to fresh in graph and reconciles with updated summary
  applyConversationalUpdate({
    graph, stateFile, changelogFile, clientId: 'client-cl-001', answer: 'Verified CL-001.', windowDays: 30, asOf: '2026-12-29'
  });
  const gAfter = buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  const summaryAfter = getSyntheticSummary({ graph, stateFile, changelogFile, windowDays: 30, asOf: '2026-12-29' });
  const cl1 = gAfter.nodes.find((n) => n.id === 'client-cl-001');
  assert.equal(cl1.state, 'fresh');
  assert.equal(cl1.ageDays, 0);
  assert.equal(cl1.openQuestionField, null);
  assert.equal(cl1.hasMissingInfo, false);
  assert.equal(gAfter.nodes.filter((n) => n.isClientRecord && n.state === 'fresh').length, summaryAfter.fresh);
  assert.equal(gAfter.nodes.filter((n) => n.isClientRecord && n.state === 'stale').length, summaryAfter.stale);

  // Edge params: invalid windowDays / asOf return clean 400; omitted uses documented defaults
  assert.equal(buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays: 0 }).status, 400);
  assert.equal(buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays: 'abc' }).status, 400);
  assert.equal(buildSyntheticOrbGraph({ graph, stateFile, changelogFile, asOf: 'not-a-date' }).status, 400);
  const defaults = buildSyntheticOrbGraph({ graph, stateFile, changelogFile });
  assert.equal(defaults.status, 200);
  assert.equal(defaults.windowDays, 30);
});
