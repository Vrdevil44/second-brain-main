#!/usr/bin/env node
// Idempotent synthetic demo client seeder for /api/doc/onboard.
// Reads backend/data/demo-clients.json, checks GET /api/doc/orgs, and POSTs only missing clients.
// Safe to run repeatedly after `npm run dev:reset` so laptop and cloud share the exact same seed.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CLIENTS_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../backend/data/demo-clients.json"
);

export async function seedDemoClients({
  base = process.env.MSP_BASE || "http://127.0.0.1:3000",
  clientsFile = DEFAULT_CLIENTS_FILE,
  writeToken = process.env.MSP_WRITE_TOKEN || ""
} = {}) {
  const cleanBase = String(base).replace(/\/+$/, "");
  const list = JSON.parse(fs.readFileSync(clientsFile, "utf8"));
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`demo clients list is empty or invalid: ${clientsFile}`);
  }

  const orgsRes = await fetch(`${cleanBase}/api/doc/orgs`, { cache: "no-store" });
  if (!orgsRes.ok) {
    throw new Error(`GET ${cleanBase}/api/doc/orgs failed with HTTP ${orgsRes.status}`);
  }
  const orgsData = await orgsRes.json();
  const existingNames = new Set(
    (orgsData.organizations || []).map((o) => String(o.name || "").trim().toLowerCase())
  );

  const headers = { "Content-Type": "application/json" };
  if (writeToken) headers["x-msp-write-token"] = writeToken;

  const created = [];
  const skipped = [];
  const failed = [];

  for (const client of list) {
    const key = String(client.name || "").trim().toLowerCase();
    if (!key) continue;
    if (existingNames.has(key)) {
      skipped.push(client.name);
      continue;
    }
    const res = await fetch(`${cleanBase}/api/doc/onboard`, {
      method: "POST",
      headers,
      body: JSON.stringify(client)
    });
    if (res.status === 201) {
      const body = await res.json();
      created.push({ name: client.name, orgId: body.orgId, documents: body.created?.documents || 0 });
      existingNames.add(key);
    } else if (res.status === 409) {
      skipped.push(client.name);
      existingNames.add(key);
    } else {
      const text = await res.text();
      failed.push({ name: client.name, status: res.status, error: text.slice(0, 200) });
    }
  }

  return {
    ok: failed.length === 0,
    total: list.length,
    createdCount: created.length,
    skippedCount: skipped.length,
    failedCount: failed.length,
    totalOrgs: existingNames.size,
    created,
    skipped,
    failed
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  let base = process.env.MSP_BASE || "http://127.0.0.1:3000";
  let clientsFile = DEFAULT_CLIENTS_FILE;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--base" && args[i + 1]) base = args[++i];
    if (args[i] === "--file" && args[i + 1]) clientsFile = path.resolve(args[++i]);
  }
  seedDemoClients({ base, clientsFile })
    .then((res) => {
      console.log(
        `seed:demo ${res.ok ? "OK" : "FAILED"}: total=${res.total} created=${res.createdCount} skipped=${res.skippedCount} failed=${res.failedCount} totalOrgs=${res.totalOrgs}`
      );
      if (!res.ok) {
        console.error(JSON.stringify(res.failed, null, 2));
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(`seed:demo error: ${err.message}`);
      process.exit(1);
    });
}
