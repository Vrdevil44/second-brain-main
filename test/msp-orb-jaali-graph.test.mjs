import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const ROOT = process.cwd();
const SERVER_PATH = path.join(ROOT, "backend", "server.mjs");
const PORTAL_GRAPH = path.join(ROOT, "portal", "graph.json");

function sha256(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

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

test("GET /api/msp/graph returns deterministic jaali nodes+edges, valid edge endpoints, reconciled counts, 400 on bad params, and 404 on knowledge-base.json", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "msp-jaali-graph-"));
  const stateFile = path.join(tmpDir, "state.json");
  const changelogFile = path.join(tmpDir, "changelog.jsonl");
  const beforeDatasetHash = sha256(PORTAL_GRAPH);
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [SERVER_PATH], {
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

  try {
    await waitForHealth(base);

    // 1) Initial graph shape & summary reconciliation
    const [gRes, sRes] = await Promise.all([
      fetch(`${base}/api/msp/graph?windowDays=30&asOf=2026-12-29`),
      fetch(`${base}/api/msp/summary?windowDays=30&asOf=2026-12-29`)
    ]);
    assert.equal(gRes.status, 200);
    assert.equal(sRes.status, 200);
    const gBody = await gRes.json();
    const sBody = await sRes.json();

    assert.equal(gBody.ok, true);
    assert.equal(gBody.source, "synthetic-msp-copy");
    assert.equal(gBody.nodeCount, gBody.nodes.length);
    assert.equal(gBody.edgeCount, gBody.edges.length);
    assert.ok(gBody.nodes.length > 0);
    assert.ok(gBody.edges.length > 0);

    // Every node carries id/name/domain/status/stalenessDays and is sorted deterministically
    const nodeIds = new Set();
    for (let i = 0; i < gBody.nodes.length; i++) {
      const n = gBody.nodes[i];
      assert.equal(typeof n.id, "string");
      assert.equal(typeof n.name, "string");
      assert.equal(typeof n.domain, "string");
      assert.equal(typeof n.status, "string");
      assert.ok(n.stalenessDays === null || typeof n.stalenessDays === "number");
      nodeIds.add(n.id);
      if (i > 0) {
        assert.ok(gBody.nodes[i - 1].id.localeCompare(n.id) <= 0, "nodes must be deterministically sorted");
      }
    }

    // Every edge carries source/target/relation, endpoints exist in nodes, and edges are sorted
    for (let i = 0; i < gBody.edges.length; i++) {
      const e = gBody.edges[i];
      assert.equal(typeof e.source, "string");
      assert.equal(typeof e.target, "string");
      assert.equal(typeof e.relation, "string");
      assert.ok(nodeIds.has(e.source), `edge source missing from nodes: ${e.source}`);
      assert.ok(nodeIds.has(e.target), `edge target missing from nodes: ${e.target}`);
      if (i > 0) {
        const prevKey = `${gBody.edges[i - 1].source}|${gBody.edges[i - 1].target}|${gBody.edges[i - 1].relation}`;
        const curKey = `${e.source}|${e.target}|${e.relation}`;
        assert.ok(prevKey.localeCompare(curKey) <= 0, "edges must be deterministically sorted");
      }
    }

    // Counts reconcile 1:1 with /api/msp/summary
    assert.deepEqual(gBody.counts, {
      totalRecords: sBody.totalRecords,
      fresh: sBody.fresh,
      stale: sBody.stale,
      missingInfo: sBody.missingInfo,
      openQuestions: sBody.openQuestions,
      changelogTotal: sBody.changelogTotal
    });
    assert.deepEqual(gBody.summary, sBody);

    // 2) Create a new synthetic record with relations (2 valid + 1 unresolved) and verify edges + counts
    const createRes = await fetch(`${base}/api/msp/records`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Northwind Health Clinic",
        domain: "projects",
        relations: ["ARCH-01", "RELATED_TO client-cl-001", "nonexistent-node-xyz"],
        lastVerified: "2026-12-29"
      })
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    const [g2Res, s2Res] = await Promise.all([
      fetch(`${base}/api/msp/graph?windowDays=30&asOf=2026-12-29`),
      fetch(`${base}/api/msp/summary?windowDays=30&asOf=2026-12-29`)
    ]);
    const g2 = await g2Res.json();
    const s2 = await s2Res.json();
    const nodeIds2 = new Set(g2.nodes.map((n) => n.id));
    assert.ok(nodeIds2.has(created.clientId));
    for (const e of g2.edges) {
      assert.ok(nodeIds2.has(e.source), `edge source missing after create: ${e.source}`);
      assert.ok(nodeIds2.has(e.target), `edge target missing after create: ${e.target}`);
    }
    assert.ok(
      g2.edges.some((e) => e.source === created.clientId && e.target === "pattern-arch-01" && e.relation === "RUNS_STACK"),
      "ARCH-01 relation should emit deterministic RUNS_STACK edge"
    );
    assert.ok(
      g2.edges.some((e) => e.source === created.clientId && e.target === "client-cl-001" && e.relation === "RELATED_TO"),
      "explicit RELATED_TO relation should emit deterministic edge"
    );
    assert.equal(g2.counts.totalRecords, s2.totalRecords);
    assert.equal(g2.counts.fresh, s2.fresh);
    assert.equal(g2.counts.stale, s2.stale);

    // 3) Bad params -> clean 400 zero-change
    const stateBeforeBad = fs.readFileSync(stateFile, "utf8");
    for (const badUrl of [
      `${base}/api/msp/graph?windowDays=0`,
      `${base}/api/msp/graph?windowDays=abc`,
      `${base}/api/msp/graph?asOf=2026-02-30`,
      `${base}/api/msp/graph?asOf=not-a-date`
    ]) {
      const badRes = await fetch(badUrl);
      assert.equal(badRes.status, 400, `expected 400 for ${badUrl}`);
      const badBody = await badRes.json();
      assert.equal(badBody.ok, false);
      assert.equal(badBody.status, 400);
    }
    assert.equal(fs.readFileSync(stateFile, "utf8"), stateBeforeBad, "bad params must not mutate state");

    // 4) Privacy guard: knowledge-base.json remains 404 blocked
    const kbRes = await fetch(`${base}/api/knowledge-base.json`);
    assert.equal(kbRes.status, 404);

    // 5) Original synthetic dataset untouched
    assert.equal(sha256(PORTAL_GRAPH), beforeDatasetHash);
  } finally {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
