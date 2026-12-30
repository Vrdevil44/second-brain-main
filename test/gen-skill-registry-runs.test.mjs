// Wiring lane (2026-11-15): the skills registry must tell the truth about runs.
// "Last run" used to be a tick-log MENTION scan (the dir often does not even
// exist, so every skill read "never" forever). New contract, pinned here and
// written by the coordinator BEFORE the build (QA separation):
//  - Real records win: .brain/skill-runs.jsonl (name-keyed) and, for the
//    retrieval-door skill `lookup`, .brain/door-log.jsonl entries with
//    via "lookup" — EXCLUDING test-suite callers ("test", "golden-run").
//  - No record -> an honest state by `runner:` frontmatter:
//      reference -> "n/a (reference only)"
//      playbook  -> "n/a (playbook)"
//      seat      -> "not recorded (seat dispatch)"
//      pipeline  -> "not recorded (pipeline)"
//      cli / absent runner -> "never" (byte-identical legacy fallback)
//  - The Detail section gains a Runner line ONLY when `runner:` is present
//    (demand-generated skills have no runner: and must render exactly as before).
//  - The header states that Last run values come from the generating host's
//    local run logs.
//  - scripts/skill-run.mjs is the recorder: `record <skill> <outcome> [--via x]`
//    appends one JSON line to .brain/skill-runs.jsonl, honouring BRAIN_NOW.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeBrain } from './helpers/fixture.mjs';

function brain(t) { const b = makeBrain(); t.after(() => b.cleanup()); return b; }
const skill = (b, name, extra = '') => b.write(`skills/${name}.md`, [
  '---',
  `name: ${name}`,
  `description: The ${name} skill.`,
  'tier: 0',
  'cost: free',
  'owner: max',
  'limits: none',
  'retirement: never',
  'tests: none',
  extra,
  '---',
  '',
  `# ${name}`,
  '',
].join('\n'));
const doorLog = (b, rows) => b.write('.brain/door-log.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const runsLog = (b, rows) => b.write('.brain/skill-runs.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const gen = (b) => {
  const r = b.node('gen-skill-registry.mjs');
  assert.equal(r.code, 0, r.all);
  return b.read('skills/REGISTRY.md');
};
const rowOf = (reg, name) => reg.split('\n').find((l) => l.startsWith(`| \`${name}\` |`));

describe('wiring: registry last-run truth', () => {
  test('lookup last run comes from the door log, excluding test and golden-run callers', (t) => {
    const b = brain(t);
    skill(b, 'lookup', 'runner: cli');
    doorLog(b, [
      { v: 1, ts: '2026-11-13T10:00:00Z', via: 'lookup', caller: 'golden-run', q: 'x', n_hits: 1, status: 'ok', degraded: [], ms: 1 },
      { v: 1, ts: '2026-11-12T10:00:00Z', via: 'lookup', caller: 'test', q: 'x', n_hits: 1, status: 'ok', degraded: [], ms: 1 },
      { v: 1, ts: '2026-11-14T10:00:00Z', via: 'search-grep', caller: null, q: 'x', n_hits: 1, status: 'ok', degraded: [], ms: 1 },
      { v: 1, ts: '2026-11-10T10:00:00Z', via: 'lookup', caller: null, q: 'x', n_hits: 1, status: 'ok', degraded: [], ms: 1 },
    ]);
    const reg = gen(b);
    const row = rowOf(reg, 'lookup');
    assert.ok(row, 'lookup row exists');
    assert.ok(row.includes('2026-11-10'), `real run date shown: ${row}`);
    assert.ok(!row.includes('2026-11-13') && !row.includes('2026-11-14'), `fake/later runs not shown: ${row}`);
  });

  test('lookup with only test-suite callers in the door log reads never', (t) => {
    const b = brain(t);
    skill(b, 'lookup', 'runner: cli');
    doorLog(b, [
      { v: 1, ts: '2026-11-13T10:00:00Z', via: 'lookup', caller: 'golden-run', q: 'x', n_hits: 1, status: 'ok', degraded: [], ms: 1 },
    ]);
    const reg = gen(b);
    assert.ok(rowOf(reg, 'lookup').includes('never'), rowOf(reg, 'lookup'));
  });

  test('skill-runs log supplies the date for a seat skill; a seat skill without one is honest', (t) => {
    const b = brain(t);
    skill(b, 'seat-one', 'runner: seat');
    skill(b, 'seat-two', 'runner: seat');
    runsLog(b, [{ v: 1, ts: '2026-11-09T08:30:00Z', skill: 'seat-one', outcome: 'ok', via: 'test-fixture' }]);
    const reg = gen(b);
    assert.ok(rowOf(reg, 'seat-one').includes('2026-11-09'), rowOf(reg, 'seat-one'));
    assert.ok(rowOf(reg, 'seat-two').includes('not recorded (seat dispatch)'), rowOf(reg, 'seat-two'));
  });

  test('reference, playbook and pipeline skills show their honest states', (t) => {
    const b = brain(t);
    skill(b, 'ref-skill', 'runner: reference');
    skill(b, 'play-skill', 'runner: playbook');
    skill(b, 'pipe-skill', 'runner: pipeline');
    const reg = gen(b);
    assert.ok(rowOf(reg, 'ref-skill').includes('n/a (reference only)'), rowOf(reg, 'ref-skill'));
    assert.ok(rowOf(reg, 'play-skill').includes('n/a (playbook)'), rowOf(reg, 'play-skill'));
    assert.ok(rowOf(reg, 'pipe-skill').includes('not recorded (pipeline)'), rowOf(reg, 'pipe-skill'));
  });

  test('a skill without runner renders exactly the legacy fallback and no Runner detail line', (t) => {
    const b = brain(t);
    skill(b, 'plain-skill');
    skill(b, 'cli-skill', 'runner: cli');
    const reg = gen(b);
    assert.ok(rowOf(reg, 'plain-skill').includes('never'), rowOf(reg, 'plain-skill'));
    const plainDetail = reg.split('### `plain-skill`')[1].split('###')[0];
    assert.ok(!plainDetail.includes('Runner:'), 'no Runner line without runner frontmatter');
    const cliDetail = reg.split('### `cli-skill`')[1].split('###')[0];
    assert.ok(cliDetail.includes('Runner:') && cliDetail.includes('cli'), 'Runner line present when declared');
  });

  test('header states the provenance of Last run values', (t) => {
    const b = brain(t);
    skill(b, 'lookup', 'runner: cli');
    const reg = gen(b);
    assert.ok(reg.includes("Last run values come from the generating host's local run logs"), 'provenance line present');
  });

  test('skills under skills/imported/ are registered too (the two imported indexes must not silently drop)', (t) => {
    const b = brain(t);
    b.write('skills/imported/imp-skill.md', [
      '---',
      'name: imp-skill',
      'description: An imported index skill.',
      'tier: 1',
      'cost: subscription',
      'owner: max',
      'limits: Reference index only.',
      'retirement: never',
      'tests: none',
      'runner: reference',
      '---',
      '',
      '# imp-skill',
      '',
    ].join('\n'));
    const reg = gen(b);
    const row = rowOf(reg, 'imp-skill');
    assert.ok(row, 'imported skill row exists');
    assert.ok(row.includes('n/a (reference only)'), row);
  });

  test('no run logs at all: generator still succeeds with fallbacks', (t) => {
    const b = brain(t);
    skill(b, 'lookup', 'runner: cli');
    const reg = gen(b);
    assert.ok(rowOf(reg, 'lookup').includes('never'), rowOf(reg, 'lookup'));
  });
});

describe('wiring: skill-run recorder', () => {
  test('record appends a parseable line and the registry then shows its date', (t) => {
    const b = brain(t);
    skill(b, 'lookup', 'runner: cli');
    const r = b.node('skill-run.mjs', ['record', 'lookup', 'ok']);
    assert.equal(r.code, 0, r.all);
    const lines = b.read('.brain/skill-runs.jsonl').trim().split('\n');
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.skill, 'lookup');
    assert.equal(entry.outcome, 'ok');
    assert.ok(String(entry.ts).startsWith('2026-10-04'), `BRAIN_NOW honoured: ${entry.ts}`);
    const reg = gen(b);
    assert.ok(rowOf(reg, 'lookup').includes('2026-10-04'), rowOf(reg, 'lookup'));
  });

  test('record with missing arguments is a usage error', (t) => {
    const b = brain(t);
    const r = b.node('skill-run.mjs', ['record']);
    assert.notEqual(r.code, 0);
  });
});
