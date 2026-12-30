// ci-code-changes.mjs — classify a push's changed files as CODE or STATE-ONLY (2026-11-15).
// Used by the `detect` job in .github/workflows/test.yml to skip the full suite on data-only pushes
// (portal auto-sync, organizer, sync-now). Pure classifier + tiny CLI, zero dependencies.
// Fails safe: unknown paths are CODE, so anything unrecognised runs the tests.
import { fileURLToPath } from 'node:url';

// RULE 1: code extensions win over any directory (portal/ and local-max/ contain code).
export const CODE_EXT_RE = /\.(mjs|js|cjs|sh|ya?ml|html|css)$/;

// RULE 2: generated / data paths. Exact files, then directory prefixes.
export const STATE_FILES = new Set([
  'portal/live-state.json',
  'portal/sync-status.json',
  'portal/graph.json',
  'portal/census.json',
  'portal/graph-history.jsonl', // append-only birth log written by scripts/graph-history.mjs, staged by the sync commit
  'local-max/chat/v1/chat-manifest.json',
  'local-max/runtime/v1/runtime-manifest.json',
]);
export const STATE_PREFIXES = ['.brain/', 'inbox/', 'reports/', 'knowledge/', 'daily-dump/'];

export function isCodePath(path) {
  const p = String(path).trim().replace(/^\.\//, '');
  if (CODE_EXT_RE.test(p)) return true;
  if (STATE_FILES.has(p)) return false;
  if (STATE_PREFIXES.some((pre) => p.startsWith(pre))) return false;
  return true; // RULE 3: default is CODE
}

// True when any changed path is code. An empty list is false (nothing changed, nothing to test).
export function hasCodeChanges(paths) {
  return paths.map((p) => String(p).trim()).filter(Boolean).some(isCodePath);
}

async function main() {
  let paths = process.argv.slice(2);
  if (!paths.length) {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    paths = input.split('\n');
  }
  console.log(`code=${hasCodeChanges(paths)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
