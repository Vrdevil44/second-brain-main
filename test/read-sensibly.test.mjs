// test/read-sensibly.test.mjs — read-sensibly skill (MASTER-PLAN Part 3 item 6 of 6).
// Guards the skill doc: frontmatter valid, 7 steps + 5 drills present,
// every `brain <subcommand>` it names is a real subcommand in scripts/brain.mjs.
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = join(REPO, 'skills', 'read-sensibly', 'SKILL.md');
const doc = () => readFileSync(SKILL, 'utf8');

const frontmatter = () => {
  const d = doc();
  const m = d.match(/^---\n([\s\S]*?)\n---\n/);
  assert.ok(m, 'SKILL.md has YAML frontmatter');
  const fm = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^"|"$/g, '');
  }
  return fm;
};

const brainCommands = () => {
  const src = readFileSync(join(REPO, 'scripts', 'brain.mjs'), 'utf8');
  const m = src.match(/const COMMANDS = \{([\s\S]*?)\};/);
  assert.ok(m, 'COMMANDS map found in brain.mjs');
  return new Set([...m[1].matchAll(/(?:^|[\s{,])(?:'([^']+)'|([a-z][a-z0-9-]*))\s*:/g)].map((x) => x[1] || x[2]));
};

test('frontmatter: name read-sensibly, tier 0, cost free, tests field', () => {
  const fm = frontmatter();
  assert.equal(fm.name, 'read-sensibly');
  assert.equal(fm.tier, '0');
  assert.equal(fm.cost, 'free');
  assert.ok(fm.tests, 'tests field present');
});

test('exactly 7 read steps, in the plan order', () => {
  const steps = [...doc().matchAll(/^### (\d+)\. (.+)$/gm)].map((m) => m[2].toLowerCase());
  assert.equal(steps.length, 7, `7 steps, got ${steps.length}`);
  const want = ['extract', 'separate claim from context', 'check graph first', 'contradiction check', 'rate evidence', 'find the gap', 'dedup'];
  assert.deepEqual(steps, want);
});

test('exactly 5 writing drills, in the plan order', () => {
  const drills = [...doc().matchAll(/^### Drill (\d+) — (.+)$/gm)].map((m) => m[2].toLowerCase());
  assert.equal(drills.length, 5, `5 drills, got ${drills.length}`);
  assert.deepEqual(drills, ['lead-line', 'compression', 'no-hedge', 'analogy', 'contradiction-first']);
});

test('every brain subcommand named in the doc is real', () => {
  const cmds = brainCommands();
  const named = new Set([...doc().matchAll(/`brain ([a-z][a-z0-9-]*)/g)].map((m) => m[1]));
  assert.ok(named.size > 0, 'doc names at least one brain command');
  for (const n of named) assert.ok(cmds.has(n), `brain ${n} is a real subcommand`);
});

test('limits fence: doc never claims to validate, merge, or promote on its own', () => {
  const d = doc().toLowerCase();
  assert.ok(d.includes('never validates on its own'), 'limits state the validation boundary');
  assert.ok(d.includes('never merges'), 'limits state the merge boundary');
});
