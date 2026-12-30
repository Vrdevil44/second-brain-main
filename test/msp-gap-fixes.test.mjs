import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { readScreenHandsAudit } from "../backend/screen-hands.mjs";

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

test("Screen Hands audit returns strictly newest-first and strips null/undefined fields", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sh-audit-null-"));
  const auditFile = path.join(tmp, "audit.jsonl");
  try {
    fs.writeFileSync(
      auditFile,
      [
        JSON.stringify({ at: "2026-12-30T10:00:00.000Z", action: "inspect", procedureId: null, elapsedMs: null, ok: true }),
        "not-valid-json-line",
        JSON.stringify({ at: "2026-12-30T12:00:00.000Z", action: "replay", procedureId: "proc-demo", elapsedMs: 14, ok: true }),
        JSON.stringify({ at: "2026-12-30T11:00:00.000Z", action: "snapshot", procedureId: null, windowTitle: null, elapsedMs: 22 })
      ].join("\n") + "\n",
      "utf8"
    );

    const out = readScreenHandsAudit({ auditFile, limit: 10 });
    assert.equal(out.ok, true);
    assert.equal(out.order, "newest-first");
    assert.equal(out.total, 3);
    assert.equal(out.entries[0].action, "replay");
    assert.equal(out.entries[1].action, "snapshot");
    assert.equal(out.entries[2].action, "inspect");
    for (const entry of out.entries) {
      for (const [k, v] of Object.entries(entry)) {
        assert.notEqual(v, null, `field ${k} must not be null`);
        assert.notEqual(v, undefined, `field ${k} must not be undefined`);
      }
      assert.equal(typeof entry.elapsedMs, "number");
      assert.equal(typeof entry.ok, "boolean");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("HTTP gap fixes: onboarding 48-vs-22 reconciliation, templates/apply, org menu, and dump ingest + SSE", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msp-gap-fixes-"));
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
      BRAIN_SCREEN_HANDS_AUDIT_FILE: path.join(tmp, "sh-audit.jsonl")
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Templates list exposes coreOnboardCount + optionalCount reconciling with count
    const tplRes = await fetch(`${base}/api/doc/templates?condition=cloud`);
    assert.equal(tplRes.status, 200);
    const tplBody = await tplRes.json();
    assert.equal(tplBody.coreOnboardCount + tplBody.optionalCount, tplBody.count);
    assert.ok(tplBody.count >= 40);
    assert.ok(tplBody.coreOnboardCount >= 20);

    // 2) Onboard cloud org reconciles eligibleCount (48) = appliedCount (core) + skippedOptionalCount
    const obRes = await fetch(`${base}/api/doc/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Synthetic Alpine Logistics",
        identityModel: "cloud",
        m365Enabled: true,
        mfaProvider: "Entra MFA",
        backupPlatform: "Veeam",
        sites: ["HQ", "Branch-West"]
      })
    });
    assert.equal(obRes.status, 201);
    const obBody = await obRes.json();
    assert.equal(obBody.templateSummary.eligibleCount, tplBody.count);
    assert.equal(
      obBody.templateSummary.appliedCount + obBody.templateSummary.skippedOptionalCount,
      obBody.templateSummary.eligibleCount
    );
    assert.equal(obBody.created.documents, obBody.templateSummary.appliedCount);
    const orgId = obBody.orgId;

    // 3) POST /api/doc/orgs/:orgId/templates/apply adds optional templates + idempotent re-apply
    const applyRes = await fetch(`${base}/api/doc/orgs/${orgId}/templates/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateIds: ["tpl-net-vpn", "tpl-hw-switch"] })
    });
    assert.equal(applyRes.status, 201);
    const applyBody = await applyRes.json();
    assert.equal(applyBody.appliedCount, 2);
    assert.equal(applyBody.skippedCount, 0);
    assert.ok(applyBody.documents.every((d) => d.body.includes("Synthetic Alpine Logistics")));

    const reApplyRes = await fetch(`${base}/api/doc/orgs/${orgId}/templates/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateIds: ["tpl-net-vpn", "tpl-hw-switch"] })
    });
    assert.equal(reApplyRes.status, 200);
    const reApplyBody = await reApplyRes.json();
    assert.equal(reApplyBody.appliedCount, 0);
    assert.equal(reApplyBody.skippedCount, 2);

    const badTplRes = await fetch(`${base}/api/doc/orgs/${orgId}/templates/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templateId: "tpl-does-not-exist" })
    });
    assert.equal(badTplRes.status, 404);

    // 4) GET /api/doc/orgs/:orgId/menu returns 6 generic MSP functional groups with reconciled counts
    const menuRes = await fetch(`${base}/api/doc/orgs/${orgId}/menu`);
    assert.equal(menuRes.status, 200);
    const menuBody = await menuRes.json();
    assert.equal(menuBody.groupCount, 6);
    assert.deepEqual(
      menuBody.groups.map((g) => g.id),
      [
        "client-contact-sites",
        "core-documentation",
        "hardware-quick-view",
        "networking",
        "apps-services",
        "backup-solutions"
      ]
    );
    assert.equal(menuBody.counts.documents, applyBody.counts.documents);
    const coreGroup = menuBody.groups.find((g) => g.id === "core-documentation");
    assert.equal(coreGroup.items.find((i) => i.id === "all-documents").count, menuBody.counts.documents);

    const missingMenu = await fetch(`${base}/api/doc/orgs/org-missing-404/menu`);
    assert.equal(missingMenu.status, 404);

    // 5) POST /api/msp/dump ingests directly into matched synthetic client & emits msp.dump SSE event
    const dumpRes = await fetch(`${base}/api/msp/dump`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Quick field note for CL-001: firewall firmware verified." })
    });
    assert.equal(dumpRes.status, 201);
    const dumpBody = await dumpRes.json();
    assert.equal(dumpBody.ingested, true);
    assert.ok(dumpBody.updatedClients.includes("client-cl-001"));

    const evRes = await fetch(`${base}/api/msp/events?since=0&limit=50`);
    assert.equal(evRes.status, 200);
    const evBody = await evRes.json();
    assert.ok(evBody.events.some((e) => e.type === "msp.dump"));
    assert.ok(evBody.events.some((e) => e.type === "doc.template_applied"));
  } finally {
    child.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
