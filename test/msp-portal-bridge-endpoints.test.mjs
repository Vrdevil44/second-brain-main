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

test("Original portal bridge: POST /api/portal-ask, POST /api/msp/dump, GET /api/msp/dumps, POST /api/msp/sync, GET /api/msp/updates", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msp-portal-bridge-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const token = "throwaway-bridge-token-77";

  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, "changelog.jsonl"),
      BRAIN_SYNTHETIC_DUMPS_FILE: path.join(tmp, "dumps.jsonl"),
      MSP_WRITE_TOKEN: token
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) POST /api/portal-ask -> deterministic HTTP 200 with self_state thinker & citations
    const askRes = await fetch(`${base}/api/portal-ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "which clients are stale?" })
    });
    assert.equal(askRes.status, 200);
    const askBody = await askRes.json();
    assert.equal(askBody.thinker, "self_state");
    assert.equal(typeof askBody.answer, "string");
    assert.ok(askBody.answer.length > 0);
    assert.ok(Array.isArray(askBody.citations));

    // 2) POST /api/msp/dump requires write token when set
    const dumpUnauth = await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "CL-001 backup verified." })
    });
    assert.equal(dumpUnauth.status, 401);

    // Secret refusal -> 422
    const fakeSecret = ["ghp", "1234567890abcdef1234567890abcdef"].join("_");
    const dumpSecret = await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-msp-write-token": token },
      body: JSON.stringify({ text: `token ${fakeSecret}` })
    });
    assert.equal(dumpSecret.status, 422);

    // Valid dump -> 201, links client-cl-001, persists to dumps.jsonl & changelog
    const dumpOk = await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-msp-write-token": token },
      body: JSON.stringify({
        title: "Morning check",
        clientId: "client-cl-001",
        text: "Verified CL-001 Rossi Fabrication firewall firmware and backup test."
      })
    });
    assert.equal(dumpOk.status, 201);
    const dumpBody = await dumpOk.json();
    assert.equal(dumpBody.ok, true);
    assert.ok(dumpBody.dumpId.startsWith("DUMP-"));
    assert.ok(dumpBody.linkedClients.includes("client-cl-001"));

    // GET /api/msp/dumps lists newest-first and rejects bad limit
    const dumpsRes = await fetch(`${base}/api/msp/dumps?limit=5`);
    assert.equal(dumpsRes.status, 200);
    const dumpsBody = await dumpsRes.json();
    assert.equal(dumpsBody.total, 1);
    assert.equal(dumpsBody.dumps[0].dumpId, dumpBody.dumpId);
    const badDumps = await fetch(`${base}/api/msp/dumps?limit=0`);
    assert.equal(badDumps.status, 400);

    // 3) POST /api/msp/sync requires write token, returns reconciled counts + nextQuestion
    const syncUnauth = await fetch(`${base}/api/msp/sync`, { method: "POST" });
    assert.equal(syncUnauth.status, 401);

    const syncOk = await fetch(`${base}/api/msp/sync`, {
      method: "POST",
      headers: { "x-msp-write-token": token }
    });
    assert.equal(syncOk.status, 200);
    const syncBody = await syncOk.json();
    assert.equal(syncBody.ok, true);
    assert.equal(syncBody.source, "synthetic-msp-copy");
    assert.ok(syncBody.syncedAt);
    assert.equal(syncBody.counts.totalRecords, syncBody.summary.totalRecords);

    // 4) GET /api/msp/updates combines triage, recentChanges (sync + dump), openQuestions, recentDumps
    const [updRes, sumRes] = await Promise.all([
      fetch(`${base}/api/msp/updates?limit=10`),
      fetch(`${base}/api/msp/summary`)
    ]);
    assert.equal(updRes.status, 200);
    assert.equal(sumRes.status, 200);
    const updBody = await updRes.json();
    const sumBody = await sumRes.json();
    assert.equal(updBody.triage.totalRecords, sumBody.totalRecords);
    assert.equal(updBody.triage.fresh, sumBody.fresh);
    assert.equal(updBody.triage.stale, sumBody.stale);
    assert.equal(updBody.triage.missingInfo, sumBody.missingInfo);
    assert.equal(updBody.recentChanges[0].action, "sync");
    assert.equal(updBody.recentChanges[1].action, "dump");
    assert.equal(updBody.recentDumps.length, 1);

    const badUpd = await fetch(`${base}/api/msp/updates?limit=0`);
    assert.equal(badUpd.status, 400);

    // 5) Privacy guard intact
    const kbRes = await fetch(`${base}/api/knowledge-base.json`);
    assert.equal(kbRes.status, 404);
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try { child.kill("SIGKILL"); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
