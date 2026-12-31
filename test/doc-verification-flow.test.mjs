import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createOrganization, createDocument, verifyDocument, patchDocument, getDocVerificationSummary } from "../backend/msp-doc-core.mjs";
import { getKbMetrics } from "../backend/kb-telemetry.mjs";
import { EventsStore } from "../backend/events-store.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GRAPH = JSON.parse(fs.readFileSync(path.join(ROOT, "portal", "graph.json"), "utf8"));

test("Document verification flow: Verify moves verifiedDocs, draftDocs, verifiedPct, and creates immutable revision", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sb-verify-flow-"));
  const docStoreFile = path.join(tmp, "doc-store.json");
  const stateFile = path.join(tmp, "state.json");
  const changelogFile = path.join(tmp, "changelog.jsonl");
  const dumpsFile = path.join(tmp, "dumps.jsonl");
  const proceduresFile = path.join(tmp, "procs.json");
  const auditFile = path.join(tmp, "audit.jsonl");

  const org = createOrganization({ storeFile: docStoreFile, body: { name: "Synthetic Verify Co", identityModel: "cloud" } });
  assert.equal(org.ok, true);
  const d1 = createDocument({ storeFile: docStoreFile, orgId: org.organization.orgId, body: { title: "Firewall Runbook", domain: "operations", level: "client-profile", body: "Step 1: check synthetic WAN." } });
  const d2 = createDocument({ storeFile: docStoreFile, orgId: org.organization.orgId, body: { title: "MFA Recovery Guide", domain: "security", level: "client-profile", body: "Step 1: verify synthetic break-glass." } });
  assert.equal(d1.ok, true);
  assert.equal(d2.ok, true);

  const before = getDocVerificationSummary({ storeFile: docStoreFile });
  assert.equal(before.total, 2);
  assert.equal(before.verified, 0);
  assert.equal(before.draft, 2);
  assert.equal(before.verifiedPct, 0);
  assert.equal(before.pending.length, 2);

  // 1) Verify via dedicated verifyDocument() (POST /api/doc/documents/:docId/verify)
  const v1 = verifyDocument({ storeFile: docStoreFile, docId: d1.document.docId, body: { reason: "Operator review passed", verifiedBy: "synthetic-ops" } });
  assert.equal(v1.ok, true);
  assert.equal(v1.document.status, "verified");
  assert.equal(v1.document.version, 2);
  assert.equal(v1.verification.verified, 1);
  assert.equal(v1.verification.draft, 1);
  assert.equal(v1.verification.verifiedPct, 50);

  // KB metrics reflect the move immediately
  const v2 = new EventsStore();
  const metrics1 = getKbMetrics({ graph: GRAPH, stateFile, changelogFile, dumpsFile, docStoreFile, proceduresFile, auditFile, v2Counts: v2.getCounts() });
  assert.equal(metrics1.documentation.verifiedDocs, 1);
  assert.equal(metrics1.documentation.draftDocs, 1);
  assert.equal(metrics1.documentation.verifiedPct, 50);
  assert.equal(metrics1.totals.verifiedPct, 50);

  // 2) Verify second doc via PATCH /api/doc/documents/:docId { status: "verified" }
  const v2Patch = patchDocument({ storeFile: docStoreFile, docId: d2.document.docId, body: { status: "verified", reason: "Reviewed in Knowledge Base" } });
  assert.equal(v2Patch.ok, true);
  assert.equal(v2Patch.verification.verified, 2);
  assert.equal(v2Patch.verification.draft, 0);
  assert.equal(v2Patch.verification.verifiedPct, 100);

  const after = getDocVerificationSummary({ storeFile: docStoreFile });
  assert.equal(after.verified, 2);
  assert.equal(after.verifiedPct, 100);
  assert.equal(after.pending.length, 0);

  // Rejects unknown docId and secret-looking reason cleanly
  const bad404 = verifyDocument({ storeFile: docStoreFile, docId: "doc-missing-999", body: {} });
  assert.equal(bad404.status, 404);
  const bad422 = verifyDocument({ storeFile: docStoreFile, docId: d1.document.docId, body: { reason: "ghp_123456789012345678901234567890" } });
  assert.equal(bad422.status, 422);

  fs.rmSync(tmp, { recursive: true, force: true });
});
