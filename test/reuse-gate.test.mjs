// reuse-gate.test.mjs — Wave 7 increment 1: the reuse gate in shadow mode (SYNC.md §8 gate 2).
// Coordinator-authored (QA separation). Fixture brain only. The gate must:
//   - catch exact-slug, alias, and door-evidenced duplicates as REUSE,
//   - let a genuinely novel candidate CLEAR (it failed the update-existing test),
//   - always show its evidence, and write NOTHING to the brain it reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function fixtureBrain() {
  const root = mkdtempSync(join(tmpdir(), 'reuse-gate-'));
  const k = join(root, 'knowledge');
  mkdirSync(join(k, 'topics'), { recursive: true });
  mkdirSync(join(k, 'projects'), { recursive: true });
  mkdirSync(join(k, 'library'), { recursive: true });
  writeFileSync(join(k, 'topics', 'money.md'),
    '# Money\n\n[F-0001] record 2026-10-01 | status:active | Wealthsimple chequing holds the payday deposit; bills pay from Scotia. | src:test conf:observed key:money-flow ev:test\n' +
    '[F-0002] record 2026-10-02 | status:active | The WS Visa balance is paid down every payday before any investing. | src:test conf:observed key:visa-paydown ev:test\n');
  writeFileSync(join(k, 'projects', 'car.md'),
    '# Car\n\n[F-0003] record 2026-10-03 | status:active | The 2018 Chrysler 300 needs winter tires size 245/45R20 before December. | src:test conf:observed key:car-tires ev:test\n');
  writeFileSync(join(k, 'library', 'aliases.json'),
    JSON.stringify({ 'ws visa': 'topic-money', 'payday money': 'topic-money', 'chrysler': 'proj-car' }, null, 2));
  return root;
}

function treeHash(dir, skip = new Set()) {
  const h = createHash('sha256');
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(d, e.name);
      if (skip.has(p)) continue;
      if (e.isDirectory()) walk(p);
      else { h.update(p); h.update(readFileSync(p)); }
    }
  };
  walk(dir);
  return h.digest('hex');
}

const gate = await import(join(ROOT, 'scripts', 'reuse-gate.mjs'));

test('exact slug match is a strong REUSE', async () => {
  const root = fixtureBrain();
  const v = await gate.evaluateCandidate({ name: 'Money', domain: 'topics', text: 'A new page about money.' }, { root });
  assert.equal(v.verdict, 'reuse');
  assert.equal(v.strength, 'strong');
  assert.equal(v.target, 'topic-money');
});

test('alias match is a strong REUSE with the alias target', async () => {
  const root = fixtureBrain();
  const v = await gate.evaluateCandidate({ name: 'WS Visa', text: 'Card balances and payments.' }, { root });
  assert.equal(v.verdict, 'reuse');
  assert.equal(v.strength, 'strong');
  assert.equal(v.target, 'topic-money');
});

test('door-evidenced overlap is a REUSE (the update-existing test is not failed)', async () => {
  const root = fixtureBrain();
  const v = await gate.evaluateCandidate({
    name: 'Payday budget routine',
    text: 'Every payday the Wealthsimple chequing deposit lands and the WS Visa balance is paid down first.',
  }, { root });
  assert.equal(v.verdict, 'reuse', JSON.stringify(v.evidence));
  assert.ok(v.target, 'a reuse verdict names the existing page to update');
  assert.ok(Array.isArray(v.evidence) && v.evidence.length >= 3, 'evidence covers the checks');
});

test('a genuinely novel candidate CLEARs with full evidence', async () => {
  const root = fixtureBrain();
  const v = await gate.evaluateCandidate({
    name: 'Astrophotography log',
    text: 'Tracking nebula imaging sessions, telescope collimation notes and dark-sky site ratings.',
  }, { root });
  assert.equal(v.verdict, 'clear', JSON.stringify(v.evidence));
  assert.equal(v.target, null);
  assert.ok(v.evidence.length >= 3);
});

test('the gate writes nothing to the brain it reads', async () => {
  const root = fixtureBrain();
  const before = treeHash(root);
  await gate.evaluateCandidate({ name: 'Money', text: 'duplicate page attempt' }, { root });
  await gate.evaluateCandidate({ name: 'Astrophotography log', text: 'nebula imaging sessions' }, { root });
  assert.equal(treeHash(root), before, 'fixture tree must be byte-identical after gate runs');
});
