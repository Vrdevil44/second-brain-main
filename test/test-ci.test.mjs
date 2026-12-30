/**
 * test/test-ci.test.mjs
 *
 * A11 (Audit Fix Program 2026-10-26): one root test command and
 * CI that runs it. The known-failures manifest must be real:
 * every entry named, with a reason. Max's guard.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

describe('A11 one test command + CI', () => {
  it('package.json wires npm test to the manifest-checked runner', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.scripts.test, 'node scripts/run-tests.mjs');
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'run-tests.mjs')), 'the runner exists');
  });
  it('the CI workflow runs npm test on push to master and on PRs', () => {
    const wf = read('.github', 'workflows', 'test.yml');
    assert.ok(wf.includes('branches: [master]') && wf.includes('pull_request'), 'triggers');
    assert.ok(wf.includes('npm test'), 'runs the one command');
    assert.ok(wf.includes("node-version: '24'"), 'node matches the VM runtime');
  });
  it('the known-failures manifest is well-formed (name + reason, no dupes)', () => {
    const m = JSON.parse(read('test', 'known-failures.json'));
    assert.ok(Array.isArray(m.failures) && m.failures.length > 0, 'entries exist');
    const names = new Set();
    for (const f of m.failures) {
      assert.ok(typeof f.name === 'string' && f.name.length > 3, 'entry named');
      assert.ok(typeof f.note === 'string' && f.note.length > 10, `reason given for ${f.name}`);
      assert.ok(!names.has(f.name), `no duplicate: ${f.name}`);
      names.add(f.name);
    }
  });
});
