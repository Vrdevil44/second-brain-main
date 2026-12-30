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

function pickCounts(s) {
  return {
    totalRecords: s.totalRecords,
    fresh: s.fresh,
    stale: s.stale,
    missingInfo: s.missingInfo,
    openQuestions: s.openQuestions,
    changelogTotal: s.changelogTotal
  };
}

async function assertCountsParity(base, qs, label) {
  const [gRes, sRes, rRes] = await Promise.all([
    fetch(`${base}/api/msp/graph?${qs}`),
    fetch(`${base}/api/msp/summary?${qs}`),
    fetch(`${base}/api/msp/records?${qs}`)
  ]);
  assert.equal(gRes.status, 200, `${label}: graph 200`);
  assert.equal(sRes.status, 200, `${label}: summary 200`);
  assert.equal(rRes.status, 200, `${label}: records 200`);
  const [g, s, r] = await Promise.all([gRes.json(), sRes.json(), rRes.json()]);
  assert.equal(g.source, "synthetic-msp-copy");
  assert.equal(s.source, "synthetic-msp-copy");
  const expected = pickCounts(s);
  assert.deepEqual(g.counts, expected, `${label}: graph.counts === summary`);
  assert.deepEqual(pickCounts(g.summary), expected, `${label}: graph.summary === summary`);
  assert.equal(r.total, s.totalRecords, `${label}: records.total === summary.totalRecords`);
  assert.deepEqual(
    r.counts,
    { fresh: s.fresh, stale: s.stale, missingInfo: s.missingInfo, openQuestions: s.openQuestions },
    `${label}: records.counts === summary`
  );
  return { g, s, r };
}

test("PATCH rename/domain propagates live to graph, summary, search, and ask; counts stay 1:1 across create/PATCH/answer", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msp-rename-parity-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const qs = "windowDays=30&asOf=2026-12-29";

  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, "changelog.jsonl"),
      MSP_WRITE_TOKEN: ""
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Baseline parity
    await assertCountsParity(base, qs, "baseline");

    // 2) PATCH rename + domain on an existing seeded client record
    const newName = "CL-001 · Rossi Advanced Robotics";
    const newDomain = "systems";
    const patchRes = await fetch(`${base}/api/msp/records/client-cl-001?${qs}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: newName, domain: newDomain, lastVerified: "2026-12-29" })
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.record.name, newName);
    assert.equal(patched.record.label, newName);
    assert.equal(patched.record.domain, newDomain);

    // Graph, summary, records, search, and ask MUST all reflect the new name & domain
    const { g: afterPatchGraph } = await assertCountsParity(base, qs, "after-patch-rename");
    const graphNode = afterPatchGraph.nodes.find((n) => n.id === "client-cl-001");
    assert.ok(graphNode, "client-cl-001 must exist in graph");
    assert.equal(graphNode.name, newName, "graph node.name must reflect PATCH rename");
    assert.equal(graphNode.label, newName, "graph node.label must reflect PATCH rename");
    assert.equal(graphNode.domain, newDomain, "graph node.domain must reflect PATCH domain");

    const searchRes = await fetch(`${base}/api/msp/search?q=Robotics&${qs}`);
    assert.equal(searchRes.status, 200);
    const searchBody = await searchRes.json();
    const hit = searchBody.results.find((x) => x.clientId === "client-cl-001");
    assert.ok(hit, "search must find renamed record by new name");
    assert.equal(hit.name, newName);
    assert.equal(hit.label, newName);
    assert.equal(hit.domain, newDomain, "search must return live patched domain");

    const askRes = await fetch(`${base}/api/msp/ask?q=Robotics&${qs}`);
    assert.equal(askRes.status, 200);
    const askBody = await askRes.json();
    assert.ok(askBody.answer.includes(newName), "ask answer must cite renamed record");
    assert.equal(askBody.matches[0].domain, newDomain);

    // 3) Create record -> counts reconcile 1:1
    const createRes = await fetch(`${base}/api/msp/records?${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Harbour Point Logistics", domain: "projects", lastVerified: "2026-12-29" })
    });
    assert.equal(createRes.status, 201);
    await assertCountsParity(base, qs, "after-create");

    // 4) Answer a stale question -> counts reconcile 1:1
    const qRes = await fetch(`${base}/api/msp/questions?${qs}&limit=1`);
    const qBody = await qRes.json();
    assert.ok(qBody.questions.length > 0);
    const targetClient = qBody.questions[0].clientId;
    const ansRes = await fetch(`${base}/api/msp/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientId: targetClient,
        answer: "Verified current stack, compliance confirmed, migration plan set for Q2.",
        windowDays: 30,
        asOf: "2026-12-29"
      })
    });
    assert.equal(ansRes.status, 200);
    await assertCountsParity(base, qs, "after-answer");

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
