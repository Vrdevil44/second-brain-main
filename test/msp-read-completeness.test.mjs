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

test('GET /api/msp/records/:id and GET /api/msp/changelog reconcile with /api/msp/summary, validate 404/400, and strip non-synthetic fields', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-read-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const TOKEN = 'throwaway-read-check-token-88';

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      MSP_WRITE_TOKEN: TOKEN,
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, 'state.json'),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, 'changelog.jsonl')
    },
    stdio: 'ignore'
  });

  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/health`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }

  const qs = 'windowDays=30&asOf=2026-12-29';
  const authH = { 'Content-Type': 'application/json', 'x-msp-write-token': TOKEN };

  // Trigger create -> patch -> answer so all 3 action types appear in changelog
  const cRes = await fetch(`${baseUrl}/api/msp/records?${qs}`, {
    method: 'POST', headers: authH,
    body: JSON.stringify({ name: 'ReadCheck Clinic', domain: 'projects', lastVerified: '2026-12-29' })
  });
  assert.equal(cRes.status, 201);

  const pRes = await fetch(`${baseUrl}/api/msp/records/client-readcheck-clinic?${qs}`, {
    method: 'PATCH', headers: authH,
    body: JSON.stringify({ notes: 'Patched note for read check.' })
  });
  assert.equal(pRes.status, 200);

  const aRes = await fetch(`${baseUrl}/api/msp/answer`, {
    method: 'POST', headers: authH,
    body: JSON.stringify({ clientId: 'client-cl-001', answer: 'Verified CL-001.', windowDays: 30, asOf: '2026-12-29' })
  });
  assert.equal(aRes.status, 200);

  // 1) GET /api/msp/records/:id returns freshness state + reconciled summary; 404 calm for unknown id
  const [recRes, sumRes, rec404] = await Promise.all([
    fetch(`${baseUrl}/api/msp/records/client-readcheck-clinic?${qs}`),
    fetch(`${baseUrl}/api/msp/summary?${qs}`),
    fetch(`${baseUrl}/api/msp/records/client-does-not-exist`)
  ]);
  assert.equal(recRes.status, 200);
  assert.equal(rec404.status, 404);
  const rec = await recRes.json();
  const sum = await sumRes.json();
  assert.equal(rec.record.state, 'fresh');
  assert.equal(rec.record.ageDays, 0);
  assert.deepEqual(rec.summary, sum);

  // 2) GET /api/msp/changelog newest-first, capped, reconciles with summary, zero token leaks
  const clRes = await fetch(`${baseUrl}/api/msp/changelog?limit=2&${qs}`);
  assert.equal(clRes.status, 200);
  const clRaw = await clRes.text();
  const cl = JSON.parse(clRaw);
  assert.equal(cl.total, 3);
  assert.equal(cl.count, 2);
  assert.equal(cl.limit, 2);
  assert.equal(cl.entries[0].action, 'answer');
  assert.equal(cl.entries[1].action, 'patch');
  assert.equal(cl.total, sum.changelogTotal);
  assert.deepEqual(cl.summary, sum);
  assert.equal(clRaw.includes(TOKEN), false, 'changelog must never leak write token');

  // 3) Bad limit returns clean 400
  for (const bad of ['0', '-1', '999', 'abc']) {
    const r = await fetch(`${baseUrl}/api/msp/changelog?limit=${bad}`);
    assert.equal(r.status, 400, `expected 400 for limit=${bad}`);
  }

  // 4) Privacy guard still 404
  assert.equal((await fetch(`${baseUrl}/api/knowledge-base.json`)).status, 404);
});
