import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBackup, runRestoreDrill, readBackupEvents } from "../scripts/msp-backup.mjs";
import { replayProcedure, saveProcedure } from "../backend/screen-hands.mjs";

test("MSP backup captures companion docCore/v2Events/settings hashes, excludes TOTP vault, and writes structured backup-events.jsonl", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "msp-backup-events-"));
  const backupDir = path.join(tmp, "backups");
  const backupLog = path.join(tmp, "backup-events.jsonl");
  const docFile = path.join(tmp, "doc-store.json");
  const v2File = path.join(tmp, "v2-events.jsonl");
  const settingsFile = path.join(tmp, "settings.json");

  try {
    fs.writeFileSync(docFile, JSON.stringify({ organizations: [{ orgId: "org-1" }], documents: [{ docId: "doc-1" }], revisions: [{ revId: "rev-1" }] }), "utf8");
    fs.writeFileSync(v2File, JSON.stringify({ seq: 1, kind: "entity.created" }) + "\n", "utf8");
    fs.writeFileSync(settingsFile, JSON.stringify({ aiEnabled: false, outwardWindowEnabled: true }), "utf8");

    const bk = createBackup({
      backupDir,
      backupEventLogFile: backupLog,
      docStoreFile: docFile,
      v2EventsFile: v2File,
      settingsFile,
      stateFile: path.join(tmp, "state.json"),
      changelogFile: path.join(tmp, "changelog.jsonl")
    });
    assert.equal(bk.ok, true);
    assert.equal(bk.companions.totpVaultExcluded, true);
    assert.equal(bk.companions.docCore.organizations, 1);
    assert.equal(bk.companions.v2Events.eventCount, 1);
    assert.ok(bk.companions.settings.sha256);

    const drill = runRestoreDrill({
      backupFile: bk.filePath,
      backupEventLogFile: backupLog
    });
    assert.equal(drill.ok, true);
    assert.equal(drill.reconciled, true);

    const events = readBackupEvents({ backupEventLogFile: backupLog, limit: 10 });
    assert.equal(events.total, 2);
    assert.equal(events.entries[0].action, "restore_drill_ok");
    assert.equal(events.entries[1].action, "backup_created");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Screen Hands replayProcedure emits structured per-step progress callbacks (start -> step[0..N-1] -> done)", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sh-progress-"));
  const storeFile = path.join(tmp, "procs.json");
  const auditFile = path.join(tmp, "audit.jsonl");
  try {
    const saved = saveProcedure({
      storeFile,
      body: {
        name: "Progress Test Procedure",
        app: "DemoApp",
        steps: [
          { op: "inspect", target: "Header" },
          { op: "verify", target: "Status Badge" }
        ]
      }
    });
    assert.equal(saved.status, 201);

    const progress = [];
    const mockRunner = async () => ({
      ok: true,
      dryRun: true,
      abortedByEsc: false,
      elapsedMs: 9,
      results: [{ ok: true }, { ok: true }]
    });
    const out = await replayProcedure({
      storeFile,
      auditFile,
      procedureId: saved.procedureId,
      dryRun: true,
      onStep: (ev) => progress.push(ev),
      runner: mockRunner
    });
    assert.equal(out.ok, true);
    assert.equal(progress.length, 4);
    assert.equal(progress[0].phase, "start");
    assert.equal(progress[1].phase, "step");
    assert.equal(progress[1].stepIndex, 0);
    assert.equal(progress[2].phase, "step");
    assert.equal(progress[2].stepIndex, 1);
    assert.equal(progress[3].phase, "done");
    assert.equal(progress[3].ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
