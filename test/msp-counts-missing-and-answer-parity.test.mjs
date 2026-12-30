import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const SERVER_PATH = path.join(ROOT, "backend", "server.mjs");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForHealth(base, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${base}/api/msp/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error("server health timeout");
}

function startBackend({ port, stateFile, changelogFile }) {
  return spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: stateFile,
      BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile,
      MSP_WRITE_TOKEN: ""
    },
    stdio: "ignore"
  });
}

async function stopBackend(child) {
  try { child.kill("SIGTERM"); } catch {}
  await new Promise((r) => setTimeout(r, 250));
  try { child.kill("SIGKILL"); } catch {}
}

async function verifyAllFiltersReconcile(base, qs, label) {
  const [sRes, gRes, freshRes, staleRes, missInfoRes, missAliasRes] = await Promise.all([
    fetch(`${base}/api/msp/summary?${qs}`),
    fetch(`${base}/api/msp/graph?${qs}`),
    fetch(`${base}/api/msp/records?state=fresh&${qs}`),
    fetch(`${base}/api/msp/records?state=stale&${qs}`),
    fetch(`${base}/api/msp/records?state=missing-info&${qs}`),
    fetch(`${base}/api/msp/records?state=missing&${qs}`)
  ]);
  assert.equal(sRes.status, 200);
  assert.equal(gRes.status, 200);
  assert.equal(freshRes.status, 200);
  assert.equal(staleRes.status, 200);
  assert.equal(missInfoRes.status, 200);
  assert.equal(missAliasRes.status, 200);

  const [s, g, fresh, stale, missInfo, missAlias] = await Promise.all([
    sRes.json(),
    gRes.json(),
    freshRes.json(),
    staleRes.json(),
    missInfoRes.json(),
    missAliasRes.json()
  ]);

  assert.equal(g.counts.totalRecords, s.totalRecords, `${label}: graph totalRecords`);
  assert.equal(g.counts.fresh, s.fresh, `${label}: graph fresh`);
  assert.equal(g.counts.stale, s.stale, `${label}: graph stale`);
  assert.equal(g.counts.missingInfo, s.missingInfo, `${label}: graph missingInfo`);

  assert.equal(fresh.matched, s.fresh, `${label}: records?state=fresh matched === summary.fresh`);
  assert.equal(stale.matched, s.stale, `${label}: records?state=stale matched === summary.stale`);
  assert.equal(missInfo.matched, s.missingInfo, `${label}: records?state=missing-info matched === summary.missingInfo`);
  assert.equal(missAlias.matched, s.missingInfo, `${label}: records?state=missing matched === summary.missingInfo`);
  assert.deepEqual(
    missAlias.records.map((r) => r.clientId),
    missInfo.records.map((r) => r.clientId),
    `${label}: missing alias returns exact same IDs as missing-info`
  );
  return { s, g, fresh, stale, missInfo };
}

test("records missing/stale/fresh filters share computeSyntheticCounts predicate and POST /api/msp/answer persists identically across restart", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msp-counts-restart-"));
  const stateFile = path.join(tmp, "state.json");
  const changelogFile = path.join(tmp, "changelog.jsonl");
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const qs = "windowDays=30&asOf=2026-12-30";

  let child = startBackend({ port, stateFile, changelogFile });
  try {
    await waitForHealth(base);

    // 1) Baseline: all filters match computeSyntheticCounts 1:1
    const before = await verifyAllFiltersReconcile(base, qs, "baseline");
    assert.ok(before.missInfo.records.length > 0, "baseline must have missing-info records");

    // 2) Answer one missing-info record -> immediately flips fresh across summary/graph/records
    const targetId = before.missInfo.records[0].clientId;
    const ansRes = await fetch(`${base}/api/msp/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: targetId,
        answer: "Compliance confirmed and migration plan scheduled for Q3.",
        windowDays: 30,
        asOf: "2026-12-30"
      })
    });
    assert.equal(ansRes.status, 200);
    const ansBody = await ansRes.json();
    assert.equal(ansBody.after.flagged, false);
    assert.equal(ansBody.summary.fresh, before.s.fresh + 1);
    assert.equal(ansBody.summary.missingInfo, before.s.missingInfo - 1);

    const afterAns = await verifyAllFiltersReconcile(base, qs, "after-answer");
    assert.equal(afterAns.s.fresh, before.s.fresh + 1);
    assert.equal(afterAns.s.missingInfo, before.s.missingInfo - 1);
    assert.ok(afterAns.fresh.records.some((r) => r.clientId === targetId), "answered record appears in state=fresh");
    assert.ok(!afterAns.missInfo.records.some((r) => r.clientId === targetId), "answered record leaves state=missing-info");

    // 3) Restart backend cleanly on same stateFile -> numbers must be 100% identical after restart
    await stopBackend(child);
    child = startBackend({ port, stateFile, changelogFile });
    await waitForHealth(base);

    const afterRestart = await verifyAllFiltersReconcile(base, qs, "after-restart");
    assert.deepEqual(afterRestart.s, afterAns.s, "summary identical after restart");
    assert.deepEqual(afterRestart.g.counts, afterAns.g.counts, "graph.counts identical after restart");

    // 4) Privacy guard remains 404
    const kbRes = await fetch(`${base}/api/knowledge-base.json`);
    assert.equal(kbRes.status, 404);
  } finally {
    await stopBackend(child);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
