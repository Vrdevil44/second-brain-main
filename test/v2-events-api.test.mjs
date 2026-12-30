import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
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

test("data-layer verify.mjs passes 20/20 gap tests", () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, "data-layer", "src", "verify.mjs")], {
    cwd: ROOT,
    encoding: "utf8"
  });
  assert.ok(out.includes("20/20 pass"), `expected 20/20 pass, got: ${out}`);
});

test("Event-sourced /api/v2 routes: canonical counts 289/452/879, graph verb edges, asOf parity, classify, 422 guards, append + SSE", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v2-events-api-"));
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
      BRAIN_V2_EVENTS_FILE: path.join(tmp, "v2-events.jsonl")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Canonical counts parity: /api/v2/counts === /api/v2/graph.counts === last day of /api/v2/timeline
    const counts = await (await fetch(`${base}/api/v2/counts`)).json();
    assert.equal(counts.ok, true);
    assert.equal(counts.things, 289);
    assert.equal(counts.relations, 452);
    assert.equal(counts.facts, 879);
    assert.equal(counts.openAsks, 14);

    const graph = await (await fetch(`${base}/api/v2/graph`)).json();
    assert.equal(graph.ok, true);
    assert.equal(graph.counts.things, 289);
    assert.equal(graph.counts.relations, 452);
    assert.equal(graph.counts.facts, 879);
    assert.ok(graph.edges.length > 0);
    assert.ok(graph.edges.every((e) => typeof e.verb === "string" && e.type === undefined && e.relation === undefined), "edges must use field verb, never type/relation");
    assert.ok(graph.edges.some((e) => e.verb === "CORE_LINK" && e.core === true), "CORE_LINK edges flagged core:true");

    const tl = await (await fetch(`${base}/api/v2/timeline`)).json();
    assert.equal(tl.ok, true);
    assert.ok(tl.count >= 180);
    const lastDay = tl.days[tl.days.length - 1];
    assert.equal(lastDay.counts.things, 289);
    assert.equal(lastDay.counts.relations, 452);
    assert.equal(lastDay.counts.facts, 879);

    // 2) Slider day N asOf parity
    const day30 = tl.days[30];
    const graphDay30 = await (await fetch(`${base}/api/v2/graph?asOf=${day30.date}`)).json();
    assert.equal(graphDay30.ok, true);
    assert.equal(graphDay30.counts.things, day30.counts.things);
    assert.equal(graphDay30.counts.relations, day30.counts.relations);
    assert.equal(graphDay30.counts.facts, day30.counts.facts);

    // 3) Registry, events paging, entity context, search, path, health
    const reg = await (await fetch(`${base}/api/v2/registry`)).json();
    assert.equal(reg.ok, true);
    assert.ok(reg.registry.entity_types.length >= 13);

    const evPage = await (await fetch(`${base}/api/v2/events?from=1&limit=10`)).json();
    assert.equal(evPage.ok, true);
    assert.equal(evPage.count, 10);
    assert.equal(evPage.events[0].seq, 1);

    const search = await (await fetch(`${base}/api/v2/search?q=northwind`)).json();
    assert.equal(search.ok, true);
    assert.ok(search.count >= 1);

    const firstId = search.results[0].id;
    const ent = await (await fetch(`${base}/api/v2/entity/${encodeURIComponent(firstId)}`)).json();
    assert.equal(ent.ok, true);
    assert.equal(ent.entity.id, firstId);
    assert.ok(ent.context.includes(ent.entity.name));

    const pathRes = await (await fetch(`${base}/api/v2/path?from=${encodeURIComponent(firstId)}&to=company-aldercrest`)).json();
    assert.equal(pathRes.ok, true);
    assert.equal(typeof pathRes.found, "boolean");

    const health = await (await fetch(`${base}/api/v2/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.count_drift, false);
    assert.equal(health.open_asks, 14);

    // 4) Classify writes nothing and proposes Vendor + Contract
    const cls = await (await fetch(`${base}/api/v2/classify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Northwind Cloud vendor supplies contract NW-9901 renewal 2027-06-01" })
    })).json();
    assert.equal(cls.ok, true);
    assert.equal(cls.writesApplied, false);
    assert.ok(cls.proposedEvents.length >= 2);

    // 5) POST /api/v2/events rejects unregistered type/verb with 422 + proposal
    const badType = await fetch(`${base}/api/v2/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "entity.created", id: "widget-1", type: "UnknownWidget", name: "Widget 1" })
    });
    assert.equal(badType.status, 422);
    const badTypeBody = await badType.json();
    assert.equal(badTypeBody.error, "unregistered_type");
    assert.equal(badTypeBody.proposal.kind, "type.registered");

    const badVerb = await fetch(`${base}/api/v2/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "relation.added", rid: "r-bad-1", verb: "UNKNOWN_VERB", from: "core", to: "company-aldercrest" })
    });
    assert.equal(badVerb.status, 422);

    // 6) Register new type + verb and append entity + relation -> 201 + SSE /api/v2/stream event
    const ac = new AbortController();
    const ssePromise = (async () => {
      const r = await fetch(`${base}/api/v2/stream`, { signal: ac.signal });
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        if (buf.includes("event: event") && buf.includes("entity.created")) {
          ac.abort();
          return buf;
        }
      }
      return buf;
    })();
    await new Promise((r) => setTimeout(r, 150));

    const appended = await (await fetch(`${base}/api/v2/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        events: [
          { kind: "type.registered", type: { id: "License", label: "License", color: "#a3e635", lens: "Assets", fields: [] } },
          { kind: "relation.registered", relation: { verb: "LICENSES", inverse: "LICENSED_BY", group: "Money", from: ["Vendor"], to: ["License"], fields: [] } },
          { kind: "entity.created", id: "lic-m365-bp", type: "License", name: "M365 Business Premium Pool", aliases: [] }
        ]
      })
    })).json();
    assert.equal(appended.status, 201);
    assert.equal(appended.counts.things, 290);
    assert.equal(appended.diff.born.length, 1);

    const ssePayload = await Promise.race([
      ssePromise.catch(() => ""),
      new Promise((r) => setTimeout(() => { ac.abort(); r(""); }, 3000))
    ]);
    assert.ok(ssePayload.includes("event: event") && ssePayload.includes("entity.created"));
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
