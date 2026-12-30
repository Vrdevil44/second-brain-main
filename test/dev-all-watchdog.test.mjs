import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const DEV_ALL = path.join(ROOT, "scripts", "dev-all.mjs");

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

async function waitForFileJson(filePath, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(filePath)) {
        const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (predicate(data)) return data;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for condition on ${filePath}`);
}

async function waitForOk(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test("dev-all fails cleanly with clear message when a port is already in use", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dev-all-port-"));
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const busyPort = blocker.address().port;
  const portalPort = await getFreePort();
  const orbPort = await getFreePort();
  const logFile = path.join(tmp, "dev-all.log");

  try {
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [DEV_ALL, "--check"], {
        cwd: ROOT,
        env: {
          ...process.env,
          BACKEND_PORT: String(busyPort),
          PORTAL_PORT: String(portalPort),
          ORB_PORT: String(orbPort),
          DEV_ALL_LOG_FILE: logFile
        },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stderr = "";
      child.stderr.on("data", (c) => { stderr += c.toString("utf8"); });
      child.once("exit", (code) => resolve({ code, stderr }));
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /already in use/i);
    assert.ok(fs.existsSync(logFile), "port-in-use failure must be logged");
  } finally {
    await new Promise((resolve) => blocker.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("dev-all watchdog automatically restarts crashed backend, logs recovery, reconciles graph/summary, and blocks knowledge-base.json", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dev-all-watchdog-"));
  const backendPort = await getFreePort();
  const portalPort = await getFreePort();
  const orbPort = await getFreePort();
  const logFile = path.join(tmp, "dev-all.log");
  const pidFile = path.join(tmp, "dev-all-pids.json");
  const stateFile = path.join(tmp, "state.json");
  const changelogFile = path.join(tmp, "changelog.jsonl");

  const child = spawn(process.execPath, [DEV_ALL], {
    cwd: ROOT,
    env: {
      ...process.env,
      BACKEND_PORT: String(backendPort),
      PORTAL_PORT: String(portalPort),
      ORB_PORT: String(orbPort),
      DEV_ALL_LOG_FILE: logFile,
      DEV_ALL_PID_FILE: pidFile,
      BRAIN_SYNTHETIC_STATE_FILE: stateFile,
      BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("dev-all startup timeout")), 20000);
      let out = "";
      child.stdout.on("data", (c) => {
        out += c.toString("utf8");
        if (out.includes("Second Brain local demo READY:")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`dev-all exited early with code ${code}`));
      });
    });

    const initialPids = await waitForFileJson(
      pidFile,
      (d) => d?.services?.backend && d?.services?.portal && d?.services?.orb
    );
    const oldBackendPid = initialPids.services.backend;
    await waitForOk(`http://127.0.0.1:${backendPort}/api/msp/health`);

    // Simulate backend crash by killing the backend child PID directly
    process.kill(oldBackendPid, "SIGKILL");

    // Watchdog must restart backend with a brand-new PID and pass health + graph/summary reconciliation
    const recoveredPids = await waitForFileJson(
      pidFile,
      (d) => d?.services?.backend && d.services.backend !== oldBackendPid && (d?.restarts?.backend || 0) >= 1,
      15000
    );
    assert.notEqual(recoveredPids.services.backend, oldBackendPid);

    const healthRes = await waitForOk(`http://127.0.0.1:${backendPort}/api/msp/health`);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.source, "synthetic-msp-copy");

    const [gRes, sRes, kbRes, kbPortalRes, kbOrbRes] = await Promise.all([
      fetch(`http://127.0.0.1:${backendPort}/api/msp/graph`),
      fetch(`http://127.0.0.1:${backendPort}/api/msp/summary`),
      fetch(`http://127.0.0.1:${backendPort}/api/knowledge-base.json`),
      fetch(`http://127.0.0.1:${portalPort}/knowledge-base.json`),
      fetch(`http://127.0.0.1:${orbPort}/knowledge-base.json`)
    ]);
    assert.equal(gRes.status, 200);
    assert.equal(sRes.status, 200);
    assert.equal(kbRes.status, 404);
    assert.equal(kbPortalRes.status, 404);
    assert.equal(kbOrbRes.status, 404);
    const g = await gRes.json();
    const s = await sRes.json();
    assert.equal(g.source, "synthetic-msp-copy");
    assert.deepEqual(g.counts, {
      totalRecords: s.totalRecords,
      fresh: s.fresh,
      stale: s.stale,
      missingInfo: s.missingInfo,
      openQuestions: s.openQuestions,
      changelogTotal: s.changelogTotal
    });

    let logText = "";
    const logDeadline = Date.now() + 3000;
    while (Date.now() < logDeadline) {
      logText = fs.readFileSync(logFile, "utf8");
      if (/\[watchdog\] backend recovered/.test(logText)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.match(logText, /\[watchdog\] backend exited unexpectedly/);
    assert.match(logText, /\[watchdog\] backend recovered/);
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 400));
    try { child.kill("SIGKILL"); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
