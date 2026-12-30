/**
 * test/consolidate-corpus-refresh-wiring.test.mjs
 *
 * HEADER-DELTA lane — QA regression test, written after the build it
 * pins (owed test for shipped work); the builder may not edit this file.
 *
 * THE WIRING (shipped 2026-11-22, commit bee6a249): nothing in the
 * consolidation chain used to touch the live ask corpus, so facts
 * merged into the brain stayed invisible to portal asks until a
 * criteria-driven model refresh happened to rewire the index — 104
 * facts merged 2026-11-22 while asks still retrieved the 2026-11-15/16
 * snapshot. scripts/consolidate.mjs step 10 now spawnSync-invokes
 * scripts/semantic-corpus-refresh.mjs after doctor: fail-soft, skipped
 * on fixture roots, and with BRAIN_NOW set it passes --dry-run so a
 * deterministic replay never rewrites the live corpus.
 *
 * WHAT THIS SUITE PINS: the step-10 corpus-refresh block stays wired.
 * The test FAILS if the block is removed or stops invoking the refresh:
 * (a) scripts/semantic-corpus-refresh.mjs exists; (b) the block in
 * scripts/consolidate.mjs builds its args from
 * join(SCRIPTS, 'semantic-corpus-refresh.mjs') and spawnSync-invokes
 * them; (c) the fixture-root guard (ROOT compared against the scripts
 * parent) and the BRAIN_NOW '--dry-run' arg stay attached to that
 * block. Assertions are structural and tied to the invocation, not to
 * comments.
 *
 * HARNESS: plain source inspection of scripts/consolidate.mjs — the
 * wiring is a spawn boundary inside a long sequential script, so the
 * block is sliced out (from its fixture-root guard to the end of its
 * spawnSync call) and asserted on directly.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONSOLIDATE = path.join(ROOT, 'scripts', 'consolidate.mjs');
const REFRESH = path.join(ROOT, 'scripts', 'semantic-corpus-refresh.mjs');

const src = readFileSync(CONSOLIDATE, 'utf8');

// Slice the corpus-refresh block: from the last fixture-root guard at or
// before the refresh-script reference, through the spawnSync call that
// runs it. Returns '' when the wiring is absent.
function corpusRefreshBlock(source) {
  const at = source.indexOf('semantic-corpus-refresh.mjs');
  if (at === -1) return '';
  const guard = source.lastIndexOf("ROOT !== resolve(join(SCRIPTS, '..'))", at);
  const spawn = source.indexOf('spawnSync(', at);
  if (guard === -1 || spawn === -1) return '';
  const close = source.indexOf(');', spawn);
  return source.slice(guard, close === -1 ? undefined : close + 2);
}

test('corpus-refresh: the refresh script exists', () => {
  assert.ok(existsSync(REFRESH), 'scripts/semantic-corpus-refresh.mjs exists');
});

test('corpus-refresh: step 10 spawnSync-invokes semantic-corpus-refresh.mjs', () => {
  assert.ok(src.includes('semantic-corpus-refresh.mjs'),
    'consolidate.mjs references semantic-corpus-refresh.mjs');
  const block = corpusRefreshBlock(src);
  assert.ok(block.length > 0, 'the corpus-refresh block is present in consolidate.mjs');
  assert.ok(block.includes("join(SCRIPTS, 'semantic-corpus-refresh.mjs')"),
    'the block builds the refresh path from join(SCRIPTS, \'semantic-corpus-refresh.mjs\')');
  assert.ok(/spawnSync\(\s*'node',\s*crArgs/.test(block),
    'the block spawnSync-invokes node with the corpus-refresh args');
});

test('corpus-refresh: fixture roots skip and BRAIN_NOW adds --dry-run', () => {
  const block = corpusRefreshBlock(src);
  assert.ok(block.length > 0, 'the corpus-refresh block is present in consolidate.mjs');
  assert.ok(block.startsWith("ROOT !== resolve(join(SCRIPTS, '..'))"),
    'the block is gated on the fixture-root guard (ROOT vs the scripts parent)');
  assert.ok(block.includes('corpus-refresh: skipped (fixture root)'),
    'fixture roots take the skip branch');
  assert.ok(/process\.env\.BRAIN_NOW/.test(block) && block.includes("crArgs.push('--dry-run')"),
    'BRAIN_NOW adds the --dry-run arg to the refresh invocation');
});
