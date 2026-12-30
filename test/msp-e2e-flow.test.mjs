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

async function waitForServer(baseUrl, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/summary?windowDays=30&asOf=2026-12-29`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Backend at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

test('end-to-end synthetic HTTP flow: staleness -> oldest question -> POST answer -> graph/summary flip -> changelog -> immutable source', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-e2e-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, 'synthetic-msp-state.json'),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, 'synthetic-msp-changelog.jsonl')
    },
    stdio: 'ignore'
  });

  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  await waitForServer(baseUrl);

  const graphHashBefore = sha256File(GRAPH_PATH);
  const csvHashBefore = sha256File(CSV_PATH);
  const qs = 'windowDays=30&asOf=2026-12-29';

  // 1. Staleness flags all 10 synthetic records (35 days old > 30-day window)
  const stBeforeRes = await fetch(`${baseUrl}/api/msp/staleness?${qs}`);
  assert.equal(stBeforeRes.status, 200);
  const stBefore = await stBeforeRes.json();
  assert.equal(stBefore.totalRecords, 10);
  assert.equal(stBefore.flaggedCount, 10);
  assert.equal(stBefore.freshCount, 0);

  // 2. Oldest open question surfaces (limit=1)
  const qBeforeRes = await fetch(`${baseUrl}/api/msp/questions?${qs}&limit=1`);
  assert.equal(qBeforeRes.status, 200);
  const qBefore = await qBeforeRes.json();
  assert.equal(qBefore.total, 10);
  assert.equal(qBefore.count, 1);
  const targetClient = qBefore.questions[0].clientId;
  assert.equal(targetClient, 'client-cl-001');
  assert.equal(qBefore.questions[0].ageDays, 35);
  assert.equal(qBefore.questions[0].field, 'lastVerified');

  // 3. POST conversational answer for the surfaced client
  const answerText = 'Verified 21 users, 36 devices, ARCH-02 healthy, no compliance obligations apply.';
  const ansRes = await fetch(`${baseUrl}/api/msp/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: targetClient, answer: answerText, windowDays: 30, asOf: '2026-12-29' })
  });
  assert.equal(ansRes.status, 200);
  const ans = await ansRes.json();
  assert.equal(ans.ok, true);
  assert.equal(ans.before.status, 'stale');
  assert.equal(ans.before.ageDays, 35);
  assert.equal(ans.after.status, 'fresh');
  assert.equal(ans.after.ageDays, 0);
  assert.equal(ans.remainingQuestions, 9);

  // 4. Graph node flips to fresh and summary counts move & reconcile 1:1
  const [graphAfterRes, summaryAfterRes] = await Promise.all([
    fetch(`${baseUrl}/api/msp/graph?${qs}`),
    fetch(`${baseUrl}/api/msp/summary?${qs}`)
  ]);
  assert.equal(graphAfterRes.status, 200);
  assert.equal(summaryAfterRes.status, 200);
  const graphAfter = await graphAfterRes.json();
  const summaryAfter = await summaryAfterRes.json();

  const flipped = graphAfter.nodes.find((n) => n.id === targetClient);
  assert.equal(flipped.state, 'fresh');
  assert.equal(flipped.ageDays, 0);
  assert.equal(flipped.openQuestionField, null);
  assert.equal(flipped.hasMissingInfo, false);

  assert.equal(summaryAfter.fresh, 1);
  assert.equal(summaryAfter.stale, 9);
  assert.equal(summaryAfter.openQuestions, 9);
  assert.equal(summaryAfter.changelogTotal, 1);
  assert.equal(graphAfter.nodes.filter((n) => n.isClientRecord && n.state === 'fresh').length, summaryAfter.fresh);
  assert.equal(graphAfter.nodes.filter((n) => n.isClientRecord && n.state === 'stale').length, summaryAfter.stale);

  // 5. Changelog newest entry matches
  const logRes = await fetch(`${baseUrl}/api/msp/changelog?limit=1`);
  assert.equal(logRes.status, 200);
  const log = await logRes.json();
  assert.equal(log.total, 1);
  assert.equal(log.count, 1);
  assert.equal(log.entries[0].clientId, targetClient);
  assert.equal(log.entries[0].answer, answerText);
  assert.equal(log.entries[0].before.flagged, true);
  assert.equal(log.entries[0].after.flagged, false);

  // 6. Privacy rule: portal/knowledge-base.json is never served
  const kbRes = await fetch(`${baseUrl}/api/knowledge-base.json`);
  assert.equal(kbRes.status, 404);

  // 7. Original synthetic dataset files remain byte-identical
  assert.equal(sha256File(GRAPH_PATH), graphHashBefore);
  assert.equal(sha256File(CSV_PATH), csvHashBefore);
});
