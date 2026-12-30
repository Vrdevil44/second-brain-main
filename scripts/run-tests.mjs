#!/usr/bin/env node
/**
 * scripts/run-tests.mjs — the one test command (A11, 2026-10-26).
 *
 * Runs the whole test/ suite with node's runner, then compares
 * the failing test names against test/known-failures.json:
 *   - a failure NOT in the manifest  -> exit 1 (a new break)
 *   - a manifest entry that PASSED    -> exit 1 (stale entry;
 *     remove it — the manifest must always equal reality)
 *   - failures exactly == manifest    -> exit 0, listed plainly
 * The manifest is not a rug to sweep breaks under: every entry
 * carries the reason it is known. Fixing an entry is the only
 * way it leaves the list.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = fs.readdirSync(path.join(ROOT, 'test'))
  .filter((f) => f.endsWith('.test.mjs')).sort()
  .map((f) => path.join('test', f));

const run = spawnSync('node', ['--test', ...files],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, BRAIN_CALLER: process.env.BRAIN_CALLER || 'test' } }); // door-log: suite calls are not real callers
const out = `${run.stdout || ''}\n${run.stderr || ''}`;
// Synchronous write: process.exit() below would otherwise truncate a
// pending async pipe write (CI stdout is a pipe; a file redirect is
// synchronous, which is why this only ever bit in GitHub Actions —
// the first two CI runs lost their output and summary mid-line).
fs.writeSync(1, out);

// Suite headers also print an ✖ line (with their children nested
// above them); the ▶ start lines identify them so only leaf
// test failures are compared against the manifest.
const suiteNames = new Set(
  [...out.matchAll(/^\s*▶ (.+)$/gm)].map((m) => m[1].trim()));
const failed = [...out.matchAll(/^✖ (.+?) \(\d+(?:\.\d+)?ms\)$/gm)]
  .map((m) => m[1].trim())
  .filter((n) => !suiteNames.has(n));
const failedSet = new Set(failed);

const manifest = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'test', 'known-failures.json'), 'utf8'));
const known = new Map(manifest.failures.map((f) => [f.name, f.note]));

const newFailures = [...failedSet].filter((n) => !known.has(n));
const stale = [...known.keys()].filter((n) => !failedSet.has(n));

console.log('\n=== run-tests summary (A11) ===');
console.log(`test files: ${files.length}; failing tests: ${failedSet.size}; known: ${known.size}`);
for (const n of [...failedSet].filter((x) => known.has(x)).sort()) {
  console.log(`  known: ${n} — ${known.get(n)}`);
}
let bad = false;
if (newFailures.length) {
  bad = true;
  console.log('NEW FAILURES (not in test/known-failures.json):');
  for (const n of newFailures.sort()) console.log(`  ✖ ${n}`);
}
if (stale.length) {
  bad = true;
  console.log('STALE manifest entries (now passing — remove them):');
  for (const n of stale.sort()) console.log(`  ✓ ${n}`);
}
if (run.status !== 0 && failedSet.size === 0) {
  bad = true;
  console.log('the test runner itself failed without a parsed failure list (crash?) — see output above');
}
console.log(bad ? 'RESULT: FAIL' : 'RESULT: OK (only known failures, all listed)');
process.exit(bad ? 1 : 0);
