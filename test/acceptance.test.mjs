// acceptance.mjs is wired into CI report-only (Wave 6B). These cover the parts that must not rot silently:
// the job-summary renderer, and that the checklist still parses to exactly 25 points.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderSummary, parseChecklist } from '../scripts/acceptance.mjs';

const report = (fail) => ({
  summary: { total: 25, run: 25, pass: 13, fail: fail.length, manual: 12 - fail.length, autoPass: 13, manualWithPassingPrecheck: 11 },
  items: fail.map((n) => ({ n, status: 'FAIL', title: `point ${n}`, detail: 'boom' })),
});

test('renderSummary puts the counts on the first line a human reads', () => {
  const md = renderSummary(report([]));
  assert.match(md, /\*\*PASS 13 · FAIL 0 · MANUAL 12\*\*/);
  assert.match(md, /No automatic failures/);
});

test('renderSummary lists failing points with their detail', () => {
  const md = renderSummary(report([3, 9]));
  assert.match(md, /FAIL 2/);
  assert.match(md, /- #3 point 3: boom/);
  assert.match(md, /- #9 point 9: boom/);
});

test('--render-summary renders a saved report and rejects a missing path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acc-'));
  try {
    const f = join(dir, 'r.json'); writeFileSync(f, JSON.stringify(report([20])));
    const ok = spawnSync(process.execPath, ['scripts/acceptance.mjs', '--render-summary', f], { encoding: 'utf8' });
    assert.equal(ok.status, 0); assert.match(ok.stdout, /#20 point 20: boom/);
    const bad = spawnSync(process.execPath, ['scripts/acceptance.mjs', '--render-summary'], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the checklist still parses to exactly 25 points', () => {
  assert.equal(parseChecklist().length, 25);
});
