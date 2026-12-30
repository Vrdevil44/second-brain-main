import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { planAskAction, confirmAskAction, _resetPendingForTests } from "../backend/ask-actions.mjs";

test("plain questions are never actions", () => {
  _resetPendingForTests();
  assert.equal(planAskAction("what is stale?"), null);
  assert.equal(planAskAction("which clients are missing info?"), null);
  assert.equal(planAskAction("note"), null);
});

test("a note request is proposed, not executed", async () => {
  _resetPendingForTests();
  const p = planAskAction("add a note for Alder Manufacturing: firewall renewed today");
  assert.equal(p.kind, "dump");
  assert.match(p.summary, /Alder Manufacturing/);
  assert.ok(p.token.startsWith("act-"));
});

test("confirm runs once, token is single use", async () => {
  _resetPendingForTests();
  const p = planAskAction("note: switch replaced in rack 2");
  let ran = 0;
  const run = async ({ kind, body }) => { ran++; assert.equal(kind, "dump"); assert.match(body.text, /switch replaced/); return { ok: true, summary: "ok", linkedClients: [] }; };
  const a = await confirmAskAction(p.token, run);
  assert.equal(a.ok, true);
  const b = await confirmAskAction(p.token, run);
  assert.equal(b.status, 404);
  assert.equal(ran, 1);
});

test("unknown token never runs", async () => {
  _resetPendingForTests();
  let ran = 0;
  const r = await confirmAskAction("act-nope", async () => { ran++; return { ok: true }; });
  assert.equal(r.ok, false);
  assert.equal(ran, 0);
});

test("handleAsk proposes without writing any file", async () => {
  _resetPendingForTests();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-act-"));
  process.env.BRAIN_SYNTHETIC_DUMPS_FILE = path.join(dir, "dumps.jsonl");
  process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE = path.join(dir, "cl.jsonl");
  const { handleAsk } = await import("../backend/ask-stub.mjs");
  const r = await handleAsk({ question: "log that: UI-AUDIT test, safe to ignore" });
  assert.equal(r.intent, "propose_change");
  assert.ok(r.pending_action.token);
  assert.equal(fs.existsSync(path.join(dir, "dumps.jsonl")), false);
});
