// Learn-budget sync wiring (Phase 8.1, T8.4) — FAIL-FIRST check.
// Authored by the QA seat (non-builder); the builder lane must not edit it.
//
// The problem: budget.py (box awake loop) writes live learn-budget state to
// /root/brain/runtime/learn-budget.json, which exists ONLY on the office box.
// The repo-side reader scripts/learn-budget.mjs expects the state at
// <root>/.brain/learn-budget.json (LEARN_BUDGET_FILE), which does not exist
// in the repo today — so readLearnBudget() always returns null repo-side and
// every consumer silently falls back to its hard-coded cap.
//
// T8.4 acceptance, checked here:
//   1. The captured box heartbeat script ops/box/scripts/heartbeat.sh carries
//      a sync step that copies the runtime learn-budget state into the repo
//      twin's .brain/learn-budget.json, so the state rides the existing
//      .brain sync path (heartbeat already commits .brain/ hourly).
//   2. The repo seed .brain/learn-budget.json exists, parses as JSON, and
//      carries the budget state shape the reader needs: numeric cycle_n,
//      numeric allowance, and alloc + spent objects whose five consumer
//      keys (think/questions/triage/surprise/memory) are all numeric.
//
// On the unmodified tree BOTH tests fail: heartbeat.sh never mentions
// learn-budget, and .brain/learn-budget.json is absent. They pass once the
// builder lands the heartbeat copy step plus the seed file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO } from './helpers/fixture.mjs';
import { LEARN_BUDGET_FILE, readLearnBudget } from '../scripts/learn-budget.mjs';

const HEARTBEAT = join(REPO, 'ops', 'box', 'scripts', 'heartbeat.sh');
const SEED = join(REPO, LEARN_BUDGET_FILE); // <root>/.brain/learn-budget.json
const CONSUMERS = ['think', 'questions', 'triage', 'surprise', 'memory'];

function assertBudgetBlock(state, block, label) {
  const obj = state[block];
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj),
    `${label}: state.${block} must be an object, got ${JSON.stringify(obj)}`);
  for (const c of CONSUMERS) {
    assert.equal(typeof obj[c], 'number',
      `${label}: state.${block}.${c} must be numeric, got ${JSON.stringify(obj[c])}`);
    assert.ok(Number.isFinite(obj[c]),
      `${label}: state.${block}.${c} must be finite, got ${obj[c]}`);
  }
}

describe('learn-budget sync wiring (T8.4)', () => {
  test('heartbeat.sh copies the runtime learn-budget state into .brain/learn-budget.json', () => {
    const script = readFileSync(HEARTBEAT, 'utf8');
    assert.match(script, /runtime[^\s"']*learn-budget\.json/,
      'heartbeat.sh must reference the runtime source (…/runtime/learn-budget.json, written by budget.py on the box)');
    assert.match(script, /\.brain\/learn-budget\.json/,
      'heartbeat.sh must reference the sync target .brain/learn-budget.json in the repo twin');
    assert.match(script, /\b(cp|rsync|install)\b[^\n]*learn-budget|copyFile(Sync)?\b[^\n]*learn-budget/,
      'heartbeat.sh must contain an actual copy step for the learn-budget state, not just a mention');
  });

  test('.brain/learn-budget.json exists and carries the budget state shape the reader needs', () => {
    assert.ok(existsSync(SEED),
      `.brain/learn-budget.json must exist in the repo (reader path ${LEARN_BUDGET_FILE})`);
    let state;
    assert.doesNotThrow(() => { state = JSON.parse(readFileSync(SEED, 'utf8')); },
      '.brain/learn-budget.json must parse as JSON');
    assert.ok(state && typeof state === 'object' && !Array.isArray(state),
      'learn-budget state must be a JSON object');
    assert.equal(typeof state.cycle_n, 'number', `state.cycle_n must be numeric, got ${JSON.stringify(state.cycle_n)}`);
    assert.ok(Number.isFinite(state.cycle_n), 'state.cycle_n must be finite');
    assert.equal(typeof state.allowance, 'number', `state.allowance must be numeric, got ${JSON.stringify(state.allowance)}`);
    assert.ok(Number.isFinite(state.allowance), 'state.allowance must be finite');
    assertBudgetBlock(state, 'alloc', 'seed');
    assertBudgetBlock(state, 'spent', 'seed');
    // The reader itself must be able to consume the seeded state.
    const alloc = readLearnBudget(REPO);
    assert.ok(alloc, 'readLearnBudget(repo) must return the alloc block for the seeded state, not null');
    for (const c of CONSUMERS) {
      assert.equal(typeof alloc[c], 'number', `readLearnBudget alloc.${c} must be numeric, got ${JSON.stringify(alloc[c])}`);
    }
  });
});
