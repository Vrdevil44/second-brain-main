// node-summary-index.test.mjs — the refresher's INDEX-regen hardening
// (owed since the node-content Phase 1 receipt): a refresh pass that
// changes indexed pages must regenerate INDEX.md inside the same landing,
// or doctor's index-stale error fails the tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = readFileSync(path.join(ROOT, 'scripts', 'refresh-node-summaries.mjs'), 'utf8');

test('the refresher regenerates INDEX.md in its landing path', () => {
  const main = SRC.slice(SRC.indexOf('function main('));
  assert.ok(main.includes("spawnSync(process.execPath, [join(HERE, 'build-index.mjs')]"),
    'build-index runs as part of the refresh pass');
  assert.ok(main.includes("'INDEX.md'"), 'INDEX.md is staged in the same commit');
  const idxAt = main.indexOf('build-index.mjs');
  const addAt = main.indexOf("git(root, ['add'");
  assert.ok(idxAt !== -1 && addAt !== -1 && idxAt < addAt, 'the regen happens before staging');
});
