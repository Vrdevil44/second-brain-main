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

test("GPU training lane backend: chunk-001 manifest hash verification, 4h/10h caps, eval gate pass/fail, versioning and instant rollback", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "training-lane-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, "changelog.jsonl"),
      BRAIN_SYNTHETIC_DUMPS_FILE: path.join(tmp, "dumps.jsonl"),
      BRAIN_DOC_STORE_FILE: path.join(tmp, "doc-store.json"),
      BRAIN_V2_EVENTS_FILE: path.join(tmp, "v2-events.jsonl"),
      BRAIN_TRAINING_STATE_FILE: path.join(tmp, "training-state.json")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Status & chunks verify chunk-001 SHA-256 hashes
    const status = await (await fetch(`${base}/api/training/status`)).json();
    assert.equal(status.ok, true);
    assert.equal(status.caps.maxWeeklyGpuHours, 10);
    assert.equal(status.caps.maxRunHours, 4);
    assert.equal(status.adapter.activeTag, "local-max-v0");

    const chunks = await (await fetch(`${base}/api/training/chunks`)).json();
    assert.equal(chunks.ok, true);
    const c1 = chunks.chunks.find((c) => c.chunk === "chunk-001");
    assert.ok(c1, "chunk-001 must be discovered");
    assert.equal(c1.verified, true);
    assert.equal(c1.trainRows, 56);
    assert.equal(c1.sealedRows, 16);

    // 2) Timeout > 240 min (4h cap) refused 400
    const badTimeout = await fetch(`${base}/api/training/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chunk: "chunk-001", timeoutMinutes: 300 })
    });
    assert.equal(badTimeout.status, 400);

    // 3) Valid run records cleanly -> 201
    const runOk = await (await fetch(`${base}/api/training/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chunk: "chunk-001", timeoutMinutes: 60, estimatedGpuMinutes: 20, quotaVerifiedByOwner: true })
    })).json();
    assert.equal(runOk.status, 201);
    assert.ok(runOk.runId.startsWith("run-chunk-001-"));

    // 4) Eval gate: failing candidate (perplexity > +5%) is rejected, tag stays local-max-v0
    const gateFail = await (await fetch(`${base}/api/training/gate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        runId: runOk.runId,
        chunk: "chunk-001",
        candidate: { everyday_pass: 14, everyday_total: 16, holdout_ppl: 12.0 },
        incumbent: { everyday_pass: 14, everyday_total: 16, holdout_ppl: 10.0 }
      })
    })).json();
    assert.equal(gateFail.pass, false);
    assert.equal(gateFail.activeTag, "local-max-v0");

    // 5) Eval gate: passing candidate promotes to local-max-v1 with local-max-v0 kept for rollback
    const gatePass = await (await fetch(`${base}/api/training/gate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        runId: runOk.runId,
        chunk: "chunk-001",
        candidate: { everyday_pass: 15, everyday_total: 16, holdout_ppl: 10.2 },
        incumbent: { everyday_pass: 14, everyday_total: 16, holdout_ppl: 10.0 }
      })
    })).json();
    assert.equal(gatePass.pass, true);
    assert.equal(gatePass.promotedTag, "local-max-v1");
    assert.equal(gatePass.previousTag, "local-max-v0");

    // 6) Instant rollback restores local-max-v0
    const rb = await (await fetch(`${base}/api/training/rollback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "smoke_test_rollback" })
    })).json();
    assert.equal(rb.ok, true);
    assert.equal(rb.activeTag, "local-max-v0");
    assert.equal(rb.previousTag, "local-max-v1");
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
