import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('scripts/msp-e2e-smoke.mjs passes all 9 living-documentation HTTP steps with zero secrets or paths in output', () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'msp-e2e-smoke.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 15000
  });

  assert.equal(res.status, 0, `msp-e2e-smoke failed:\n${res.stdout}\n${res.stderr}`);
  const lines = res.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 9, `expected 9 step lines, got ${lines.length}:\n${res.stdout}`);
  for (let i = 1; i <= 9; i++) {
    assert.match(lines[i - 1], new RegExp(`^${i}/9\\s+\\w+\\s+OK\\b`));
  }
  assert.doesNotMatch(res.stdout, /e2e-smoke-throwaway-token|C:\\|\\Users\\|\/root\/|\.brain/i);
});
