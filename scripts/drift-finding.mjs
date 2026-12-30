#!/usr/bin/env node
// Drift Finding filer: verify a bundle dir against its ask-manifest.json and
// append one deployment-drift Finding per mismatch to a findings JSONL file.
//   node scripts/drift-finding.mjs --bundle-dir <dir> --findings <path> [--source <name>]
// Dedupe identity: key + actual hash + UTC date. Exit 0 clean, 1 drift found.
// Hash loop is local on purpose: backend/ and scripts/ deploy separately.
import { readFileSync, appendFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf("--" + name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
};
const bundleDir = opt("bundle-dir", join(REPO, "local-max", "ask", "v1"));
const findingsPath = opt("findings");
const source = opt("source", "drift-finding");
if (!findingsPath) {
  console.error("usage: drift-finding.mjs --bundle-dir <dir> --findings <path> [--source <name>]");
  process.exit(2);
}

const mismatches = [];
try {
  const manifest = JSON.parse(readFileSync(join(bundleDir, "ask-manifest.json"), "utf8"));
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error("manifest has no files list");
  for (const { file, sha256 } of manifest.files) {
    let actual = null;
    const unsafe = typeof file !== "string" || isAbsolute(file) || file.includes("..");
    if (!unsafe) {
      try { actual = createHash("sha256").update(readFileSync(join(bundleDir, file))).digest("hex"); } catch (e) {}
    }
    if (actual !== sha256) mismatches.push({ file, expected: sha256, actual });
  }
} catch (e) {
  console.error("drift-finding: cannot verify bundle: " + e.message);
  process.exit(1);
}

if (mismatches.length === 0) {
  console.log("drift-finding: bundle clean (" + bundleDir + ")");
  process.exit(0);
}

const now = new Date();
const today = now.toISOString().slice(0, 10);
let existing = [];
try {
  existing = readFileSync(findingsPath, "utf8").split("\n").filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l); } catch (e) { return null; }
  }).filter(Boolean);
} catch (e) {}

const detailOf = (m) => "expected " + m.expected + " actual " + (m.actual || "missing");
let filed = 0;
let deduped = 0;
for (const m of mismatches) {
  const key = "bundle-manifest:" + m.file;
  const detail = detailOf(m);
  const dup = existing.some((f) => f.key === key && typeof f.at === "string" && f.at.slice(0, 10) === today
    && typeof f.detail === "string" && f.detail.includes("actual " + (m.actual || "missing")));
  if (dup) { deduped++; continue; }
  const finding = { at: now.toISOString(), class: "deployment-drift", source, key, detail };
  try {
    mkdirSync(dirname(findingsPath), { recursive: true });
    appendFileSync(findingsPath, JSON.stringify(finding) + "\n");
    filed++;
    console.log("filed " + key + " (" + detail + ")");
  } catch (e) {
    console.error("drift-finding: append failed for " + key + ": " + e.message);
  }
}
console.log("drift-finding: " + mismatches.length + " mismatch(es), " + filed + " filed, " + deduped + " deduped");
process.exit(1);
