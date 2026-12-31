import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`server did not become healthy at ${baseUrl}`);
}

test("Dump note is immediately retrievable through both GET /api/msp/ask and POST /api/portal-ask", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sb-dump-ask-"));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.join(ROOT, "backend", "server.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BRAIN_SYNTHETIC_ONLY: "1",
      BRAIN_AUTH_FILE: path.join(tmp, "no-auth.json"),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, "state.json"),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, "changelog.jsonl"),
      BRAIN_SYNTHETIC_DUMPS_FILE: path.join(tmp, "dumps.jsonl"),
      BRAIN_DOC_STORE_FILE: path.join(tmp, "doc-store.json"),
      BRAIN_V2_EVENTS_FILE: path.join(tmp, "v2-events.jsonl"),
      BRAIN_SETTINGS_FILE: path.join(tmp, "settings.json")
    },
    stdio: "ignore"
  });

  t.after(() => {
    try { child.kill("SIGKILL"); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  await waitForHealth(baseUrl);

  const uniqueToken = "cobalt-falcon-9917";
  const dumpRes = await fetch(`${baseUrl}/api/msp/dump`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: "Synthetic failover note",
      text: `Primary WAN failover schedule uses ${uniqueToken} maintenance window on Sunday.`
    })
  });
  assert.equal(dumpRes.status, 201);
  const dumpJson = await dumpRes.json();
  assert.equal(dumpJson.ok, true);
  assert.ok(dumpJson.dumpId);

  // 1) Retrieve via GET /api/msp/ask
  const askRes = await fetch(`${baseUrl}/api/msp/ask?q=${encodeURIComponent(`What uses ${uniqueToken}?`)}`);
  assert.equal(askRes.status, 200);
  const askJson = await askRes.json();
  assert.equal(askJson.ok, true);
  assert.ok(askJson.dumpMatchCount >= 1, "GET /api/msp/ask must return dumpMatchCount >= 1");
  assert.ok(askJson.answer.includes(dumpJson.dumpId), "GET /api/msp/ask answer must cite dumpId");
  assert.ok(askJson.answer.includes(uniqueToken), "GET /api/msp/ask answer must include dumped text");

  // 2) Retrieve via POST /api/portal-ask
  const pAskRes = await fetch(`${baseUrl}/api/portal-ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question: `Tell me about ${uniqueToken}` })
  });
  assert.equal(pAskRes.status, 200);
  const pAskJson = await pAskRes.json();
  assert.ok(pAskJson.answer.includes(dumpJson.dumpId), "POST /api/portal-ask answer must cite dumpId");
  assert.ok(pAskJson.answer.includes(uniqueToken), "POST /api/portal-ask answer must include dumped text");
  assert.ok(
    Array.isArray(pAskJson.citations) && pAskJson.citations.some((c) => c.fid === dumpJson.dumpId),
    "POST /api/portal-ask must cite dumpId in citations"
  );
});
