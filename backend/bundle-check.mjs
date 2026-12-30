// Verify a bundle dir against its manifest ({ files: [{ file, sha256 }] }).
// Node builtins only. A missing/malformed/empty manifest throws (= failure,
// never ok). Entries that are absolute or contain ".." are reported as failed
// results (actual null) and are never read.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, isAbsolute } from "node:path";

export function verifyBundleManifest(bundleDir, manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const files = manifest && manifest.files;
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error("manifest has no files list: " + manifestPath);
  }
  const results = files.map((entry) => {
    const file = entry && entry.file;
    const expected = entry && entry.sha256;
    if (typeof file !== "string" || !file) return { file, expected, actual: null };
    if (isAbsolute(file) || file.split(/[\\/]/).includes("..") || file.includes("..")) {
      return { file, expected, actual: null };
    }
    let actual = null;
    try {
      actual = createHash("sha256").update(readFileSync(join(bundleDir, file))).digest("hex");
    } catch (e) {}
    return { file, expected, actual };
  });
  return { ok: results.every((r) => r.actual !== null && r.actual === r.expected), results };
}
