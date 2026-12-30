#!/usr/bin/env node
/**
 * scripts/run-tests.mjs — test runner for second-brain-main.
 *
 * Modes:
 *   npm test              -> runs the fast, synthetic-data-safe core suite
 *                            (excludes files listed in test/legacy-tests.json).
 *   npm run test:legacy   -> runs the legacy dream-brain-coupled tests kept in
 *                            test/legacy-tests.json for historical reference.
 *   node scripts/run-tests.mjs --all -> runs every test/*.test.mjs file.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_DIR = path.join(ROOT, 'test');
const LEGACY_PATH = path.join(TEST_DIR, 'legacy-tests.json');

const args = new Set(process.argv.slice(2));
const mode = args.has('--legacy') ? 'legacy' : args.has('--all') ? 'all' : 'core';

const legacyData = fs.existsSync(LEGACY_PATH)
  ? JSON.parse(fs.readFileSync(LEGACY_PATH, 'utf8'))
  : { tests: {} };
const legacySet = new Set(Object.keys(legacyData.tests || {}));

const allFiles = fs.readdirSync(TEST_DIR).filter((f) => f.endsWith('.test.mjs')).sort();
const selected = allFiles
  .filter((f) => {
    if (mode === 'all') return true;
    if (mode === 'legacy') return legacySet.has(f);
    return !legacySet.has(f);
  })
  .map((f) => path.join('test', f));

console.log(`run-tests [${mode}]: ${selected.length} test files (${legacySet.size} legacy isolated, ${allFiles.length} total)`);

const start = Date.now();
const run = spawnSync(
  process.execPath,
  ['--test', '--test-concurrency=8', '--test-reporter=spec', ...selected],
  {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, BRAIN_CALLER: process.env.BRAIN_CALLER || 'test' }
  }
);

const elapsedSec = ((Date.now() - start) / 1000).toFixed(2);
const out = `${run.stdout || ''}\n${run.stderr || ''}`;

const summaryLines = out
  .split(/\r?\n/)
  .filter((l) => /^ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b/.test(l));

if (run.status !== 0) {
  fs.writeSync(1, out);
} else {
  for (const l of summaryLines) console.log(l);
}
console.log(`run-tests [${mode}]: finished in ${elapsedSec}s (exit ${run.status ?? 1})`);
process.exit(run.status ?? 1);
