import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  evaluateSafetyGate,
  listProcedures,
  saveProcedure,
  replayProcedure,
  readScreenHandsAudit,
  inspectAccessibilityTree
} from "../backend/screen-hands.mjs";

test("Screen Hands safety gate blocks password fields unconditionally and pauses before send/delete/pay/credential/quit", () => {
  const pwGate = evaluateSafetyGate([{ op: "read", target: "User Password Input" }]);
  assert.equal(pwGate.allowed, false);
  assert.equal(pwGate.passwordFieldBlocked, true);

  const riskGate = evaluateSafetyGate([
    { op: "click", target: "Delete Organization" },
    { op: "click", target: "Send Invoice" },
    { op: "click", target: "Pay Balance" }
  ]);
  assert.equal(riskGate.allowed, false);
  assert.equal(riskGate.requiresApproval, true);
  assert.ok(riskGate.unapprovedRisks.includes("delete"));
  assert.ok(riskGate.unapprovedRisks.includes("send"));
  assert.ok(riskGate.unapprovedRisks.includes("pay"));

  // Once explicitly approved, safety gate allows proceeding
  const approved = evaluateSafetyGate(
    [{ op: "click", target: "Send Report" }],
    ["send"]
  );
  assert.equal(approved.allowed, true);
  assert.equal(approved.requiresApproval, false);
});

test("Screen Hands procedure record, dry-run default replay, safety-gate 409 pause, and append-only audit log", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "screen-hands-"));
  const storeFile = path.join(tmp, "procedures.json");
  const auditFile = path.join(tmp, "audit.jsonl");

  try {
    // 1) Seed synthetic demo procedure exists
    const initial = listProcedures({ storeFile });
    assert.equal(initial.ok, true);
    assert.ok(initial.procedures.some((p) => p.procedureId === "proc-demo-portal-verify"));

    // 2) Saving a procedure targeting a password field is refused 422
    const badPw = saveProcedure({
      storeFile,
      body: {
        name: "Bad Password Read",
        app: "DemoApp",
        steps: [{ op: "read", target: "Admin Password" }]
      }
    });
    assert.equal(badPw.status, 422);
    assert.equal(badPw.error, "password_field_forbidden");

    // 3) Record a safe procedure + a high-risk procedure
    const saved = saveProcedure({
      storeFile,
      body: {
        name: "Delete Demo Item",
        app: "DemoApp",
        fields: ["itemName"],
        steps: [
          { op: "inspect", target: "Items List" },
          { op: "click", target: "Delete Item", label: "Remove selected demo item" }
        ]
      }
    });
    assert.equal(saved.status, 201);

    // 4) Replay without approval pauses at safety gate (409) and never invokes runner
    let runnerCalls = 0;
    const mockRunner = async (args) => {
      runnerCalls++;
      return { ok: true, action: "batch", dryRun: args.includes("-DryRun"), abortedByEsc: false, stepsTotal: 2, stepsCompleted: 2, elapsedMs: 12, results: [] };
    };
    const paused = await replayProcedure({
      storeFile,
      auditFile,
      procedureId: saved.procedureId,
      runner: mockRunner
    });
    assert.equal(paused.status, 409);
    assert.equal(paused.requiresApproval, true);
    assert.equal(runnerCalls, 0, "runner must NOT execute when safety gate pauses");

    // 5) Replay with approval runs dry-run by default and writes audit log
    const replayed = await replayProcedure({
      storeFile,
      auditFile,
      procedureId: saved.procedureId,
      approvedRisks: ["delete"],
      runner: mockRunner
    });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.dryRun, true);
    assert.equal(runnerCalls, 1);

    const audit = readScreenHandsAudit({ auditFile, limit: 10 });
    assert.equal(audit.total, 2);
    assert.equal(audit.entries[0].action, "replay");
    assert.equal(audit.entries[1].action, "replay_approval_required");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Screen Hands real Windows UIA accessibility-tree inspection returns structured elements (Windows only)", { skip: process.platform !== "win32" }, async () => {
  const res = await inspectAccessibilityTree({ maxDepth: 1, maxElements: 10 });
  assert.equal(res.ok, true);
  assert.ok(res.count >= 1, "expected at least 1 desktop accessibility element");
  assert.ok(Array.isArray(res.elements));
  assert.equal(typeof res.elapsedMs, "number");
});
