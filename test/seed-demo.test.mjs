import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { seedDemoClients } from "../scripts/seed-demo.mjs";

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

test("seed:demo onboards all 12 synthetic demo clients once and skips them idempotently on second run", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "seed-demo-"));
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
      BRAIN_DOC_STORE_FILE: path.join(tmp, "doc-store.json")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    const first = await seedDemoClients({ base });
    assert.equal(first.ok, true);
    assert.equal(first.total, 12);
    assert.equal(first.createdCount, 12);
    assert.equal(first.skippedCount, 0);
    assert.equal(first.failedCount, 0);
    assert.equal(first.totalOrgs, 12);

    const second = await seedDemoClients({ base });
    assert.equal(second.ok, true);
    assert.equal(second.createdCount, 0);
    assert.equal(second.skippedCount, 12);
    assert.equal(second.failedCount, 0);
    assert.equal(second.totalOrgs, 12);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
