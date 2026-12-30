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

test("MSP Doc Core + Adaptive Onboarding: hybrid vs cloud structure, immutable revisions, vault-pointer 422 guard, and brain graph with revision nodes", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msp-doc-core-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  const token = "throwaway-doc-core-token-99";
  const headers = { "Content-Type": "application/json", "x-msp-write-token": token };

  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, "changelog.jsonl"),
      BRAIN_DOC_STORE_FILE: path.join(tmp, "doc-store.json"),
      MSP_WRITE_TOKEN: token
    },
    stdio: "ignore"
  });

  try {
    await waitForHealth(base);

    // 1) Templates expose full ITDock 56-template catalog across all 10 categories + 3 levels
    const tplRes = await fetch(`${base}/api/doc/templates`);
    assert.equal(tplRes.status, 200);
    const tplBody = await tplRes.json();
    assert.equal(tplBody.standardContentStatus, "itdock-standard-populated");
    assert.equal(tplBody.categoryCount, 10);
    assert.ok(tplBody.count >= 50, `expected >= 50 ITDock templates, got ${tplBody.count}`);
    assert.ok(tplBody.templates.some((t) => t.level === "guide"));
    assert.ok(tplBody.templates.some((t) => t.level === "client-profile"));
    assert.ok(tplBody.templates.some((t) => t.level === "user-profile"));

    // Category filter works cleanly
    const netTplRes = await fetch(`${base}/api/doc/templates?category=network`);
    assert.equal(netTplRes.status, 200);
    const netTplBody = await netTplRes.json();
    assert.equal(netTplBody.count, 5);
    const badCat = await fetch(`${base}/api/doc/templates?category=nonexistent`);
    assert.equal(badCat.status, 400);

    // 2) Onboarding questions endpoint
    const qRes = await fetch(`${base}/api/doc/onboard/questions`);
    assert.equal(qRes.status, 200);
    const qBody = await qRes.json();
    assert.ok(qBody.questions.some((q) => q.id === "identityModel"));

    // 3) Unauth onboard blocked 401
    const unauth = await fetch(`${base}/api/doc/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Blocked Corp", identityModel: "hybrid" })
    });
    assert.equal(unauth.status, 401);

    // 4) Adaptive onboarding: HYBRID client creates AD Connect doc + AD Domain Admin vault pointer + DC config
    const hybridRes = await fetch(`${base}/api/doc/onboard`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Northstar Logistics",
        identityModel: "hybrid",
        m365Enabled: true,
        mfaProvider: "Entra MFA",
        backupPlatform: "Veeam",
        userCount: 45,
        sites: ["Vancouver HQ", "Surrey Yard"]
      })
    });
    assert.equal(hybridRes.status, 201);
    const hybrid = await hybridRes.json();
    assert.ok(hybrid.created.documents >= 7);
    assert.equal(hybrid.created.passwords, 4);
    assert.equal(hybrid.created.configurations, 4);
    assert.ok(hybrid.openQuestions.length > 0);

    // 5) Adaptive onboarding: CLOUD client omits AD Domain Admin & Domain Controller & Hybrid Sync doc
    const cloudRes = await fetch(`${base}/api/doc/onboard`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Cedar Digital Studio",
        identityModel: "cloud",
        m365Enabled: true,
        mfaProvider: "Entra MFA",
        backupPlatform: "M365 Backup",
        userCount: 18,
        sites: ["Burnaby"]
      })
    });
    assert.equal(cloudRes.status, 201);
    const cloud = await cloudRes.json();
    assert.equal(cloud.created.passwords, 3);
    assert.equal(cloud.created.configurations, 3);
    assert.ok(cloud.created.documents < hybrid.created.documents, "cloud client should omit hybrid-only sync doc");

    // 6) Manual review & edit of a document creates immutable v2 revision
    const orgDetailRes = await fetch(`${base}/api/doc/orgs/${hybrid.orgId}`);
    assert.equal(orgDetailRes.status, 200);
    const orgDetail = await orgDetailRes.json();
    const firstDoc = orgDetail.documents[0];
    const patchDocRes = await fetch(`${base}/api/doc/documents/${firstDoc.docId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        body: "Reviewed and verified during onboarding walkthrough.",
        status: "verified",
        reason: "onboarding_review_verified"
      })
    });
    assert.equal(patchDocRes.status, 200);
    const patchedDoc = await patchDocRes.json();
    assert.equal(patchedDoc.document.version, 2);
    assert.equal(patchedDoc.document.status, "verified");

    const revRes = await fetch(`${base}/api/doc/documents/${firstDoc.docId}/revisions`);
    assert.equal(revRes.status, 200);
    const revBody = await revRes.json();
    assert.equal(revBody.count, 2);
    assert.equal(revBody.revisions[0].version, 2);
    assert.equal(revBody.revisions[1].version, 1);

    // 7) Password vault-pointer guard refuses plaintext password field & secret values (422)
    const badPwField = await fetch(`${base}/api/doc/orgs/${hybrid.orgId}/passwords`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Bad Secret",
        vaultRef: "vault://northstar/bad",
        password: "super-secret-plaintext"
      })
    });
    assert.equal(badPwField.status, 422);

    const fakeToken = ["ghp", "1234567890abcdef1234567890abcdef"].join("_");
    const badPwVal = await fetch(`${base}/api/doc/orgs/${hybrid.orgId}/passwords`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Leaky Note",
        vaultRef: "vault://northstar/leaky",
        notes: `token ${fakeToken}`
      })
    });
    assert.equal(badPwVal.status, 422);

    // Valid vault pointer succeeds
    const goodPw = await fetch(`${base}/api/doc/orgs/${hybrid.orgId}/passwords`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Veeam Repo Admin",
        category: "backup",
        username: "veeam-svc",
        vaultProvider: "1password",
        vaultRef: "op://MSP-Vault/Northstar-Veeam"
      })
    });
    assert.equal(goodPw.status, 201);

    // 8) Brain Graph projection with includeRevisions=true exposes revision nodes & valid edges
    const gRes = await fetch(`${base}/api/doc/orgs/${hybrid.orgId}/graph?includeRevisions=true`);
    assert.equal(gRes.status, 200);
    const gBody = await gRes.json();
    const nodeIds = new Set(gBody.nodes.map((n) => n.id));
    assert.ok(gBody.nodes.some((n) => n.kind === "organization" && n.id === hybrid.orgId));
    assert.ok(gBody.nodes.some((n) => n.kind === "domain-hub" && n.domain === "microsoft-365"));
    assert.ok(gBody.nodes.some((n) => n.kind === "revision" && n.version === 2));
    for (const e of gBody.edges) {
      assert.ok(nodeIds.has(e.source), `edge source missing: ${e.source}`);
      assert.ok(nodeIds.has(e.target), `edge target missing: ${e.target}`);
    }

    // 9) Privacy guard intact
    const kbRes = await fetch(`${base}/api/knowledge-base.json`);
    assert.equal(kbRes.status, 404);
  } finally {
    try { child.kill("SIGTERM"); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try { child.kill("SIGKILL"); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
