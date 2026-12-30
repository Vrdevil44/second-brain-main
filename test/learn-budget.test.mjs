// Learn-budget allocation (design §c, ◆16) — budget.py CLI tests.
// FAIL-FIRST tests: every test here must FAIL on current HEAD (the allocator
// still seeds the OLD default set think=70 questions=10 triage=5 surprise=5
// memory=10, starving questions) and PASS once the builder lands the new
// allocation (think=58 questions=15 triage=8 surprise=7 memory=12).
//
// The repo test harness is node --test; there is no Python test runner, so
// these tests shell out to `python3 ops/box/backend/budget.py` with
// BUDGET_RUNTIME pointed at a throwaway fixture dir. No real budget.py state
// is ever touched. The breach/probe mechanics are NOT under test here — only
// the reallocation itself (the starvation fix).
//
// Design pins (audit §5 + design §c/◆16):
//   NEW_DEFAULT = { think: 58, questions: 15, triage: 8, surprise: 7, memory: 12 }
//   (sums 100, think stays the largest share, questions funded from think).
//   Per-cycle move cap ±15 (budget.py CAP, unchanged). Voice gate: think < 30
//   skips voice. Questions gate: questions < 5 skips questions.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO } from './helpers/fixture.mjs';

const BUDGET_PY = join(REPO, 'ops', 'box', 'backend', 'budget.py');
const NEW_DEFAULT = { think: 58, questions: 15, triage: 8, surprise: 7, memory: 12 };
const OLD_DEFAULT = { think: 73, questions: 0, triage: 8, surprise: 7, memory: 12 };
const CONSUMERS = ['think', 'questions', 'triage', 'surprise', 'memory'];

function runtime(t) {
  const dir = mkdtempSync(join(tmpdir(), 'learn-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runBudget(dir, sub = 'update') {
  const r = spawnSync('python3', [BUDGET_PY, sub], {
    encoding: 'utf8',
    env: { ...process.env, BUDGET_RUNTIME: dir },
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function parseAlloc(line) {
  const alloc = {};
  for (const part of String(line).trim().split(/\s+/)) {
    const m = /^(\w+)=(\d+)$/.exec(part);
    assert.ok(m, `unparsable alloc token "${part}" in line: ${line}`);
    alloc[m[1]] = Number(m[2]);
  }
  for (const c of CONSUMERS) assert.ok(Number.isInteger(alloc[c]), `alloc line is missing ${c}: ${line}`);
  return alloc;
}

function parseUpdate(out) {
  const lines = out.split('\n').filter((l) => l.trim());
  assert.equal(lines.length, 2, `budget.py update must print exactly two lines, got ${lines.length}: ${JSON.stringify(out)}`);
  return { alloc: parseAlloc(lines[0]), skipsLine: lines[1].trim() };
}

const sum = (a) => CONSUMERS.reduce((s, c) => s + a[c], 0);
const largest = (a) => CONSUMERS.reduce((m, c) => (a[c] > a[m] ? c : m), CONSUMERS[0]);

// A persisted state file in the OLD shape: the audit snapshot (cycle 24,827)
// was think 73 / questions 0, empty history, no progress anywhere.
function seedOldState(dir, { alloc = OLD_DEFAULT, history = [], cursors = {} } = {}) {
  const st = {
    v: 1, cycle_ts: 1750000000, cycle_n: 24827, allowance: 100,
    alloc: { ...alloc },
    spent: { think: 73, questions: 0, triage: 8, surprise: 7, memory: 12 },
    progress: { think: 0, questions: 0, triage: 0, surprise: 0, memory: 0 },
    skips: ['questions'], history, cursors, breach: {},
  };
  writeFileSync(join(dir, 'learn-budget.json'), JSON.stringify(st, null, 1) + '\n');
  return st;
}

function readStateAlloc(dir) {
  return JSON.parse(readFileSync(join(dir, 'learn-budget.json'), 'utf8')).alloc;
}

describe('budget.py allocation (◆16): questions funded from think', () => {
  test('fresh seed (no state) prints the NEW default set and skips=none', (t) => {
    const dir = runtime(t);
    const r = runBudget(dir, 'update');
    assert.equal(r.status, 0, r.stderr);
    const { alloc, skipsLine } = parseUpdate(r.stdout);
    assert.deepEqual(alloc, NEW_DEFAULT, `fresh seed must print think=58 questions=15 triage=8 surprise=7 memory=12, got ${r.stdout.trim()}`);
    assert.equal(sum(alloc), 100, 'the fresh-seed allocation sums to 100');
    assert.equal(largest(alloc), 'think', 'think stays the largest share');
    assert.equal(skipsLine, 'skips=none', 'nothing is skipped on a fresh seed');
    assert.deepEqual(readStateAlloc(dir), NEW_DEFAULT, 'the seeded state file carries the new set');
  });

  test('one idle update from an old-style state moves to the new set within the ±15/cycle cap', (t) => {
    const dir = runtime(t);
    seedOldState(dir);
    const r = runBudget(dir, 'update');
    assert.equal(r.status, 0, r.stderr);
    const { alloc, skipsLine } = parseUpdate(r.stdout);
    for (const c of CONSUMERS) {
      assert.ok(Math.abs(alloc[c] - OLD_DEFAULT[c]) <= 15, `${c} moved ${OLD_DEFAULT[c]} -> ${alloc[c]}, more than the ±15/cycle cap`);
    }
    assert.deepEqual(alloc, NEW_DEFAULT, `one idle cycle from the old state must land on the new set, got ${r.stdout.trim()}`);
    assert.equal(sum(alloc), 100, 'the allocation sums to 100');
    assert.equal(largest(alloc), 'think', 'think remains the largest share after the move');
    assert.ok(alloc.questions > 0, 'questions is funded now (was 0, starved)');
    assert.ok(!skipsLine.replace('skips=', '').split(',').includes('questions'), `questions must not be skipped, got ${skipsLine}`);
    assert.deepEqual(readStateAlloc(dir), NEW_DEFAULT);
  });

  test('the allocation always sums to 100 across several idle updates; think never drops below the voice gate 30; questions with real progress stays funded', (t) => {
    const dir = runtime(t);
    seedOldState(dir);
    for (let i = 1; i <= 5; i++) {
      const r = runBudget(dir, 'update');
      assert.equal(r.status, 0, r.stderr);
      const { alloc } = parseUpdate(r.stdout);
      assert.equal(sum(alloc), 100, `idle update ${i} must sum to 100, got ${JSON.stringify(alloc)}`);
      assert.ok(alloc.think >= 30, `idle update ${i}: think ${alloc.think} is below the voice gate 30`);
      assert.equal(largest(alloc), 'think', `idle update ${i}: think must stay the largest share`);
      assert.ok(alloc.questions > 0, `idle update ${i}: questions must stay funded`);
    }
    assert.deepEqual(readStateAlloc(dir), NEW_DEFAULT, 'idle drift settles on the new set, never below it');
    // Progress phase (guard, same test so the fail-first signal stays the
    // idle drift above): one answered question the allocator has not seen
    // yet measures real questions progress on the next update — questions
    // must keep its ≥5 gate and stay out of skips.
    writeFileSync(join(dir, 'open-questions.json'), JSON.stringify({
      questions: [{ id: 'q-progress-1', status: 'answered' }],
    }) + '\n');
    const r = runBudget(dir, 'update');
    assert.equal(r.status, 0, r.stderr);
    const { alloc, skipsLine } = parseUpdate(r.stdout);
    assert.equal(sum(alloc), 100, 'the allocation sums to 100');
    assert.ok(alloc.questions >= 5, `questions with real progress must keep its ≥5 gate, got ${alloc.questions}`);
    assert.ok(!skipsLine.replace('skips=', '').split(',').includes('questions'), `questions with progress must not be in skips, got ${skipsLine}`);
    assert.ok(alloc.think >= 30, 'think stays above the voice gate while questions is funded');
  });

  test('the report subcommand reflects the new set after an update', (t) => {
    const dir = runtime(t);
    seedOldState(dir);
    assert.equal(runBudget(dir, 'update').status, 0);
    const r = runBudget(dir, 'report');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /think=58 questions=15 triage=8 surprise=7 memory=12/, `report must show the new set, got:\n${r.stdout}`);
  });

  test('a corrupt state file is quarantined and re-seeded with the new default set', (t) => {
    const dir = runtime(t);
    writeFileSync(join(dir, 'learn-budget.json'), '{not json\n');
    const r = runBudget(dir, 'update');
    assert.equal(r.status, 0, r.stderr);
    const { alloc, skipsLine } = parseUpdate(r.stdout);
    assert.deepEqual(alloc, NEW_DEFAULT, 'a corrupt state re-seeds to the new default set, not the old one');
    assert.equal(skipsLine, 'skips=none');
    assert.ok(existsSync(join(dir, 'learn-budget.json')), 'the state file is re-created after quarantine');
  });
});
