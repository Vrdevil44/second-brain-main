import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { computeTotp } from "../backend/totp-vault.mjs";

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

test("RFC 6238 TOTP computation matches standard test vector (SHA1, 6 digits, 30s)", () => {
  // Standard RFC 6238 / RFC 4226 test secret: ASCII "12345678901234567890" -> Base32 GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
  const vec = computeTotp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", { nowMs: 59 * 1000, period: 30, digits: 8 });
  assert.equal(vec.code, "94287082");
  assert.equal(vec.remainingSec, 1);
});

test("Technical plan services: KB metrics/feed/growth/processes, unified graph, Hands sessions, local TOTP, outward privacy gate, Ask doc reader", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tech-plan-"));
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
      BRAIN_SCREEN_HANDS_PROCEDURES_FILE: path.join(tmp, "sh-procs.json"),
      BRAIN_SCREEN_HANDS_AUDIT_FILE: path.join(tmp, "sh-audit.jsonl"),
      BRAIN_SCREEN_HANDS_SESSIONS_FILE: path.join(tmp, "sh-sessions.json"),
      BRAIN_TOTP_VAULT_FILE: path.join(tmp, "totp-vault.local.json"),
      BRAIN_OUTWARD_LOG_FILE: path.join(tmp, "outward.jsonl")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Pre-create onboarding preview returns exact counts matching actual POST /api/doc/onboard
    const pre = await (await fetch(`${base}/api/doc/onboard/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identityModel: "hybrid",
        m365Enabled: true,
        sites: ["HQ", "Clinic-East"]
      })
    })).json();
    assert.equal(pre.ok, true);
    assert.equal(pre.preview, true);

    const ob = await (await fetch(`${base}/api/doc/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Synthetic Harbor Health",
        identityModel: "hybrid",
        m365Enabled: true,
        mfaProvider: "Entra MFA",
        backupPlatform: "Datto",
        sites: ["HQ", "Clinic-East"]
      })
    })).json();
    assert.equal(ob.ok, true);
    assert.equal(ob.created.documents, pre.exactCounts.documents);
    assert.equal(ob.created.passwords, pre.exactCounts.passwords);
    assert.equal(ob.created.configurations, pre.exactCounts.configurations);
    assert.equal(ob.openQuestions.length, pre.exactCounts.openQuestions);

    // 2) KB metrics, feed, growth (with 1-beat replay), processes
    const metrics = await (await fetch(`${base}/api/kb/metrics`)).json();
    assert.equal(metrics.ok, true);
    assert.equal(metrics.documentation.organizations, 1);
    assert.ok(metrics.documentation.documents >= 20);
    assert.ok(metrics.msp.total >= 10);

    const feed = await (await fetch(`${base}/api/kb/feed?limit=15`)).json();
    assert.equal(feed.ok, true);
    assert.equal(feed.order, "newest-first");
    assert.ok(feed.count >= 1);

    const growth = await (await fetch(`${base}/api/kb/growth?days=14`)).json();
    assert.equal(growth.ok, true);
    assert.ok(growth.totalEvents >= 1);
    assert.ok(growth.totalBeats >= 20, "expected 1-beat growth frames");

    const replay = await (await fetch(`${base}/api/kb/growth/replay?limit=5&sinceBeat=0`)).json();
    assert.equal(replay.ok, true);
    assert.equal(replay.order, "oldest-first-1-beat");
    assert.equal(replay.beats[0].beat, 1);
    assert.equal(replay.beats[1].beat, 2);

    const procs = await (await fetch(`${base}/api/kb/processes`)).json();
    assert.equal(procs.ok, true);
    assert.ok(procs.processes.some((p) => p.id === "backend-api" && p.status === "running"));

    // 3) Unified Graph Construction Service (Core -> Company -> Clients -> projects/contacts/environments/sub-clients)
    const ug = await (await fetch(`${base}/api/graph/unified`)).json();
    assert.equal(ug.ok, true);
    assert.ok(ug.nodes.some((n) => n.id === "core"));
    assert.ok(ug.nodes.some((n) => n.id === "company-msp" && n.kind === "company"));
    assert.ok(ug.nodes.some((n) => n.id === "hub-clients"));
    assert.ok(ug.edges.some((e) => e.source === "core" && e.target === "company-msp" && e.relation === "OWNS_COMPANY"));
    assert.ok(ug.edges.some((e) => e.source === "company-msp" && e.target === "hub-clients" && e.relation === "HAS_CLIENTS"));
    assert.ok(ug.edges.some((e) => e.source === "hub-clients" && e.target === ob.orgId && e.relation === "HAS_CLIENT"));
    assert.ok(ug.edges.some((e) => e.source === ob.orgId && e.relation === "HAS_SUB_CLIENT"));
    assert.ok(ug.nodes.some((n) => n.id === "hub-screen-hands"));
    assert.ok(typeof ug.fingerprint === "string" && ug.fingerprint.length === 16);

    const rebuilt = await (await fetch(`${base}/api/graph/rebuild`, { method: "POST" })).json();
    assert.equal(rebuilt.ok, true);
    assert.equal(rebuilt.fingerprint, ug.fingerprint);

    // 3b) Dump note ingested -> Ask retrieves it directly
    const dumpRes = await (await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Rack 2 UPS", text: "Replaced Eaton 9PX UPS battery cartridge on Rack 2 at Aldercrest." })
    })).json();
    assert.equal(dumpRes.ok, true);

    const dumpAsk = await (await fetch(`${base}/api/msp/ask?q=Eaton+9PX+UPS+battery`)).json();
    assert.equal(dumpAsk.ok, true);
    assert.ok(dumpAsk.dumpMatchCount >= 1);
    assert.ok(dumpAsk.answer.includes(dumpRes.dumpId));
    assert.ok(dumpAsk.answer.includes("Eaton 9PX"));

    // 4) Screen Hands share-screen recording session -> steps -> password block -> promote
    const sess = await (await fetch(`${base}/api/screen-hands/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Check Portal Status", app: "Browser", windowTitle: "Second Brain" })
    })).json();
    assert.equal(sess.status, 201);

    const pwStep = await fetch(`${base}/api/screen-hands/sessions/${sess.sessionId}/steps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "read", target: "Admin Password Box" })
    });
    assert.equal(pwStep.status, 422);

    const okStep = await fetch(`${base}/api/screen-hands/sessions/${sess.sessionId}/steps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "inspect", target: "Status Strip", label: "Check live badge" })
    });
    assert.equal(okStep.status, 201);

    const promoted = await (await fetch(`${base}/api/screen-hands/sessions/${sess.sessionId}/promote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({})
    })).json();
    assert.equal(promoted.status, 201);
    assert.ok(promoted.procedureId.startsWith("proc-"));

    // 5) Local-only TOTP vault (secret NEVER returned)
    const reg = await (await fetch(`${base}/api/totp/entries`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: "Synthetic Break-Glass MFA",
        orgId: ob.orgId,
        issuer: "Entra",
        secret: "JBSWY3DPEHPK3PXP"
      })
    })).json();
    assert.equal(reg.status, 201);
    assert.equal(reg.entry.secret, undefined, "secret must NEVER be returned");
    assert.equal(reg.entry.secretStoredLocally, true);

    const listTotp = await (await fetch(`${base}/api/totp/entries`)).json();
    assert.equal(listTotp.count, 1);
    assert.equal(listTotp.entries[0].secret, undefined);

    const codeRes = await (await fetch(`${base}/api/totp/entries/${reg.totpId}/code`)).json();
    assert.equal(codeRes.ok, true);
    assert.match(codeRes.code, /^\d{6}$/);
    assert.equal(codeRes.secret, undefined);

    // 6) Outward window idle checks: procedures/vuln ONLY; passwords/emails/names hard-blocked 422
    const vulnOk = await (await fetch(`${base}/api/outward/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "vulnerability", query: "firewall SSL-VPN firmware hardening" })
    })).json();
    assert.equal(vulnOk.ok, true);
    assert.ok(vulnOk.matchCount >= 1);

    const emailBlocked = await fetch(`${base}/api/outward/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "procedure", query: "check user admin@contoso.example mailbox" })
    });
    assert.equal(emailBlocked.status, 422);

    const pwBlocked = await fetch(`${base}/api/outward/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "vulnerability", query: "rotate firewall password policy" })
    });
    assert.equal(pwBlocked.status, 422);

    // 7) Ask documentation reader (/api/doc/ask + unified /api/msp/ask)
    const docAsk = await (await fetch(`${base}/api/doc/ask?q=Harbor+Health+Datto+backup`)).json();
    assert.equal(docAsk.ok, true);
    assert.ok(docAsk.totalMatches >= 1);
    assert.ok(docAsk.answer.includes("Harbor Health"));

    const mspAsk = await (await fetch(`${base}/api/msp/ask?q=Harbor+Health`)).json();
    assert.equal(mspAsk.ok, true);
    assert.ok(mspAsk.docMatchCount >= 1);
    assert.ok(mspAsk.answer.includes("Harbor Health"));

    // "which clients are stale" must stay pure MSP answer, NOT doc matches
    const staleAsk = await (await fetch(`${base}/api/msp/ask?q=which+clients+are+stale`)).json();
    assert.equal(staleAsk.ok, true);
    assert.equal(staleAsk.docMatches, undefined);
    assert.notEqual(staleAsk.source, "msp+doc-core");

    // 8) /api/stream SSE receives event: graph broadcast when a doc write occurs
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
        if (buf.includes("event: graph") && buf.includes("doc.org_created")) {
          ac.abort();
          return buf;
        }
      }
      return buf;
    })();
    await new Promise((r) => setTimeout(r, 150));
    await fetch(`${base}/api/doc/orgs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Synthetic SSE Broadcast Co", identityModel: "cloud" })
    });
    const ssePayload = await Promise.race([
      ssePromise.catch(() => ""),
      new Promise((r) => setTimeout(() => { ac.abort(); r(""); }, 3000))
    ]);
    assert.ok(ssePayload.includes("event: graph") && ssePayload.includes("doc.org_created"), "expected /api/stream to broadcast event: graph on doc write");
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
