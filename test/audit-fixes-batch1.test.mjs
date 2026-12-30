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

test("Audit Batch 1: /api/settings persistence & outward toggle, 14-topic outward catalog, dump classification, and v2 heal detectors", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "audit-batch1-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_ONLY: "1",
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, "changelog.jsonl"),
      BRAIN_SYNTHETIC_DUMPS_FILE: path.join(tmp, "dumps.jsonl"),
      BRAIN_DOC_STORE_FILE: path.join(tmp, "doc-store.json"),
      BRAIN_V2_EVENTS_FILE: path.join(tmp, "v2-events.jsonl"),
      BRAIN_SETTINGS_FILE: path.join(tmp, "settings.json"),
      BRAIN_OUTWARD_LOG_FILE: path.join(tmp, "outward.jsonl")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) GET /api/settings defaults: AI OFF, outwardWindowEnabled true
    const s0 = await (await fetch(`${base}/api/settings`)).json();
    assert.equal(s0.ok, true);
    assert.equal(s0.settings.aiEnabled, false);
    assert.equal(s0.settings.outwardWindowEnabled, true);
    assert.equal(s0.settings.freshnessWindowDays.backup, 14);

    // 2) Expanded 14-topic Outward Window catalog matches Intune & VMware
    const ow1 = await (await fetch(`${base}/api/outward/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "procedure", query: "Intune BitLocker escrow" })
    })).json();
    assert.equal(ow1.ok, true);
    assert.ok(ow1.matchCount >= 1);

    // 3) Toggle Outward Window OFF in /api/settings -> /api/outward/check returns 409
    const pOff = await (await fetch(`${base}/api/settings`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ outwardWindowEnabled: false, idleLockMinutes: 20 })
    })).json();
    assert.equal(pOff.ok, true);
    assert.equal(pOff.settings.outwardWindowEnabled, false);
    assert.equal(pOff.settings.idleLockMinutes, 20);

    const owBlocked = await fetch(`${base}/api/outward/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "vulnerability", query: "VMware ESXi patching" })
    });
    assert.equal(owBlocked.status, 409);

    // 4) POST /api/msp/dump includes structured classification proposal from v2Store
    const dumpRes = await (await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Northwind Cloud vendor supplies contract NW-8844 renewal 2027-08-01" })
    })).json();
    assert.equal(dumpRes.ok, true);
    assert.ok(dumpRes.classification && Array.isArray(dumpRes.classification.proposedEvents));
    assert.ok(dumpRes.classification.proposedEvents.length >= 2);

    // 5) POST /api/v2/events post-append detector proposes heal for unowned client without auto-mutating
    const evRes = await (await fetch(`${base}/api/v2/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "entity.created",
        id: "client-unowned-test",
        type: "Client",
        name: "Unowned Synthetic Client",
        aliases: []
      })
    })).json();
    assert.equal(evRes.status, 201);
    assert.ok(evRes.healProposals >= 1);
    assert.ok(evRes.counts.openHeals >= 1);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
