#!/usr/bin/env node
// eval-gate — Phase 3A eval gate (BLOCKS, not reports). Zero dependencies.
//   node scripts/eval-gate.mjs [--json] [--write-baseline]
// Runs scripts/eval-v0.mjs against BRAIN_ROOT, compares to .brain/eval/baseline.json, and fails
// closed: exit 1 if the score is below the 35/38 floor, below the baseline, shows any NEW failure
// vs the baseline, or has any false memory. The sync workflow aborts on failure: reset the merge,
// no tag, no push, no publish (a report is written by the workflow's `if: failure()` step).
// --write-baseline: record the current run as the new baseline (Max's verify step only).
// Exit codes: 0 gate passed · 1 gate failed / eval broken · 2 usage.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const BASELINE = join(ROOT, '.brain', 'eval', 'baseline.json');
export const FLOOR_PASSED = 35;

function runEval() {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'eval-v0.mjs')], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: ROOT } });
  const out = (r.stdout || '') + (r.stderr || '');
  const fails = [];
  for (const m of out.matchAll(/^(FAIL) (\S+)/gm)) fails.push(m[2]);
  const sum = /eval-v0:\s*(\d+)\/(\d+)\s*passed,\s*false memories:\s*(\d+)/.exec(out);
  if (!sum) return { ok: false, broken: true, raw: out.trim().slice(-2000) };
  return {
    ok: true, broken: false, passed: Number(sum[1]), total: Number(sum[2]),
    falseMemories: Number(sum[3]), failures: fails, raw: out.trim().slice(-2000),
  };
}

function loadBaseline() {
  if (!existsSync(BASELINE)) return null;
  try { return JSON.parse(readFileSync(BASELINE, 'utf8')); } catch { return null; }
}

export function gateResult(evalRun, baseline) {
  const problems = [];
  if (evalRun.falseMemories > 0) problems.push(`${evalRun.falseMemories} false memor(ies) (gate: 0)`);
  if (evalRun.passed < FLOOR_PASSED) problems.push(`score ${evalRun.passed}/${evalRun.total} below floor ${FLOOR_PASSED}/${evalRun.total}`);
  if (baseline) {
    if (evalRun.passed < baseline.passed) problems.push(`score ${evalRun.passed} below baseline ${baseline.passed}`);
    const known = new Set(baseline.failures || []);
    const fresh = evalRun.failures.filter((id) => !known.has(id));
    if (fresh.length) problems.push(`new failures vs baseline: ${fresh.join(', ')}`);
  }
  return { pass: problems.length === 0, problems, score: `${evalRun.passed}/${evalRun.total}`, falseMemories: evalRun.falseMemories, failures: evalRun.failures };
}

function main(argv) {
  const json = argv.includes('--json');
  const writeBaseline = argv.includes('--write-baseline');
  if (argv.some((a) => a.startsWith('-') && !['--json', '--write-baseline'].includes(a))) { console.error('usage: eval-gate.mjs [--json] [--write-baseline]'); return 2; }
  const run = runEval();
  if (run.broken) {
    const msg = `eval-gate: eval-v0 did not produce a summary — treating as failure\n${run.raw}`;
    if (json) console.log(JSON.stringify({ pass: false, broken: true, problems: ['eval output unparseable'] }));
    else console.error(msg);
    return 1;
  }
  if (writeBaseline) {
    mkdirSync(dirname(BASELINE), { recursive: true });
    const b = { passed: run.passed, total: run.total, false_memories: run.falseMemories, failures: run.failures, floor: FLOOR_PASSED, recorded_at: new Date().toISOString() };
    writeFileSync(BASELINE, JSON.stringify(b, null, 2) + '\n');
    console.log(`baseline written: ${b.passed}/${b.total}, false memories ${b.false_memories}`);
    return run.falseMemories === 0 ? 0 : 1;
  }
  const baseline = loadBaseline();
  const g = gateResult(run, baseline);
  if (json) console.log(JSON.stringify({ pass: g.pass, score: g.score, false_memories: g.falseMemories, failures: g.failures, baseline: baseline ? { passed: baseline.passed, total: baseline.total } : null, problems: g.problems }, null, 2));
  else {
    console.log(`eval-gate: ${g.score} passed, false memories ${g.falseMemories}${baseline ? ` (baseline ${baseline.passed}/${baseline.total})` : ' (no baseline file)'}`);
    for (const p of g.problems) console.log(`  BLOCKED: ${p}`);
    if (!baseline) console.log('  note: no .brain/eval/baseline.json — floor + false-memory checks only');
  }
  return g.pass ? 0 : 1;
}

process.exitCode = main(process.argv.slice(2));
