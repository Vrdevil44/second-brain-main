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

test("KB Live Board Part A: board, growth (zero/1-day/many-days), lifecycle, facts, activity, standing, stage events, build, SSE kb events", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kb-live-board-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const changelogFile = path.join(tmp, "changelog.jsonl");
  const dumpsFile = path.join(tmp, "dumps.jsonl");
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: changelogFile,
      BRAIN_SYNTHETIC_DUMPS_FILE: dumpsFile,
      BRAIN_DOC_STORE_FILE: path.join(tmp, "doc-store.json"),
      BRAIN_SCREEN_HANDS_PROCEDURES_FILE: path.join(tmp, "sh-procs.json"),
      BRAIN_SCREEN_HANDS_AUDIT_FILE: path.join(tmp, "sh-audit.jsonl"),
      BRAIN_OUTWARD_LOG_FILE: path.join(tmp, "outward.jsonl")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Zero/quiet state works cleanly without crashing
    const board0 = await (await fetch(`${base}/api/kb/board?range=21`)).json();
    assert.equal(board0.ok, true);
    assert.equal(board0.tiles.length, 8);
    assert.equal(board0.stages.length, 10);
    assert.ok(board0.edges.length >= 9);
    assert.equal(typeof board0.beat, "number");
    assert.equal(typeof board0.dataAgeSec, "number");
    assert.equal(typeof board0.refinement.pct, "number");

    // Invalid range -> 400
    const badRange = await fetch(`${base}/api/kb/board?range=7d`);
    assert.equal(badRange.status, 400);

    // 2) Growth works on 0-day / 1-day state
    const g0 = await (await fetch(`${base}/api/kb/growth?range=all`)).json();
    assert.equal(g0.ok, true);
    assert.ok(Array.isArray(g0.snapshots) && g0.snapshots.length === 1);

    // 3) Seed multi-day history (many days) + onboard a synthetic org
    fs.writeFileSync(
      changelogFile,
      [
        JSON.stringify({ at: "2026-12-01T10:00:00.000Z", action: "answer", clientId: "client-cl-001", field: "lastVerified" }),
        JSON.stringify({ at: "2026-12-15T10:00:00.000Z", action: "patch", clientId: "client-cl-002", field: "notes" }),
        JSON.stringify({ at: "2026-12-29T10:00:00.000Z", action: "answer", clientId: "client-cl-003", field: "lastVerified" })
      ].join("\n") + "\n",
      "utf8"
    );

    const ob = await (await fetch(`${base}/api/doc/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Synthetic Board Co", identityModel: "cloud", m365Enabled: true, sites: ["HQ"] })
    })).json();
    assert.equal(ob.ok, true);

    const gMany = await (await fetch(`${base}/api/kb/growth?range=all`)).json();
    assert.equal(gMany.ok, true);
    assert.ok(gMany.snapshots.length >= 3, "expected multi-day snapshots");
    assert.ok(gMany.restarts.length >= 1, "expected restart marker");

    // 4) Lifecycle (8 stage cards)
    const lc = await (await fetch(`${base}/api/kb/lifecycle`)).json();
    assert.equal(lc.ok, true);
    assert.equal(lc.cards.length, 8);
    assert.ok(lc.cards.every((c) => typeof c.count === "number" && c.in && c.does && c.out));

    // 5) Facts & Relations
    const facts = await (await fetch(`${base}/api/kb/facts`)).json();
    assert.equal(facts.ok, true);
    assert.ok(facts.totals.total > 0);
    assert.ok(facts.summaryLine.includes("facts inside"));
    assert.equal(facts.stateSplit.length, 3);
    assert.equal(facts.relationOrigins.length, 3);
    assert.ok(facts.relationKinds.length > 0);

    // 6) Activity & Standing
    const act = await (await fetch(`${base}/api/kb/activity?days=30`)).json();
    assert.equal(act.ok, true);
    assert.ok(act.totalEvents >= 1);
    assert.ok(Array.isArray(act.byType));

    const st = await (await fetch(`${base}/api/kb/standing`)).json();
    assert.equal(st.ok, true);
    assert.equal(typeof st.overallFreshnessPct, "number");
    assert.ok(Array.isArray(st.classes) && st.classes.length >= 1);

    // 7) Stage drawer events + 404 on unknown stage
    const stEv = await (await fetch(`${base}/api/kb/stage/gate/events?limit=10`)).json();
    assert.equal(stEv.ok, true);
    assert.equal(stEv.stage, "gate");
    assert.ok(Array.isArray(stEv.events));
    const badStage = await fetch(`${base}/api/kb/stage/not-a-stage/events`);
    assert.equal(badStage.status, 404);

    // 8) Build plan tracker
    const bld = await (await fetch(`${base}/api/kb/build`)).json();
    assert.equal(bld.ok, true);
    assert.ok(bld.phases.length >= 5);
    assert.equal(typeof bld.summary.pct, "number");

    // 9) SSE event: kb fires on /api/stream with {stage, kind, at, count, beat} when a dump arrives
    const ac = new AbortController();
    const ssePromise = (async () => {
      const r = await fetch(`${base}/api/stream`, { signal: ac.signal });
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (buf.includes("event: kb") && buf.includes('"stage":"capture"')) {
          ac.abort();
          return buf;
        }
      }
      return buf;
    })();
    await new Promise((r) => setTimeout(r, 150));
    await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Synthetic capture pulse test for KB board." })
    });
    const ssePayload = await Promise.race([
      ssePromise.catch(() => ""),
      new Promise((r) => setTimeout(() => { ac.abort(); r(""); }, 3000))
    ]);
    assert.ok(ssePayload.includes("event: kb") && ssePayload.includes('"stage":"capture"'), "expected event: kb with stage=capture");

    // 10) knowledge-base.json stays 404
    const kb404 = await fetch(`${base}/api/knowledge-base.json`);
    assert.equal(kb404.status, 404);
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
