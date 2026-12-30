// Tests for A1: scripts/backfill-ids.mjs + the brain doctor [unnumbered-fact] guard.
// Max's tests (QA separation): the builder may not edit this file.
// Fixture brains follow the build-graph.test.mjs pattern (BRAIN_ROOT + spawn).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findUnnumberedFacts } from '../scripts/backfill-ids.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'scripts', 'backfill-ids.mjs');
const BRAIN = join(REPO, 'scripts', 'brain.mjs');

const UNNUMBERED = 'recorded:2026-10-16 valid:2026-10-16..none status:active | Dad situation in detail, his own words from batch 8';
const UNNUMBERED_NO_TAIL = 'recorded:2026-10-14 valid:2026-10-14..none status:active | LIVE COACHING EVENT (no src tail on this one)';
const NUMBERED = '[F-0007] recorded:2026-10-01 valid:2026-10-01..none status:active | already has an id | src:owner conf:stated key:k ev:x';
const PROSE = '- Data decision recorded: post-fix history never rewritten (a sentence, not a fact)';
const SPAM = 'recorded:2026-10-05 valid:2026-10-05..none status:active | Hillside visitor parking notice for the building | src:mail conf:observed key:spam ev:x';

function fixture(files, nextId = 'F-0900') {
  const root = mkdtempSync(join(tmpdir(), 'a1-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'knowledge', rel)), { recursive: true });
    writeFileSync(join(root, 'knowledge', rel), body);
  }
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(join(root, '.brain', 'next-id'), nextId + '\n');
  return root;
}
const run = (root, args = []) => spawnSync('node', [SCRIPT, ...args], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');

describe('detector', () => {
  test('finds only fact-shaped lines without an F-ID', () => {
    const content = [NUMBERED, UNNUMBERED, PROSE, UNNUMBERED_NO_TAIL].join('\n');
    const found = findUnnumberedFacts(content);
    assert.deepEqual(found.map((f) => f.line), [2, 4]);
  });
  test('a dash-prefixed fact head still counts', () => {
    const found = findUnnumberedFacts('- ' + UNNUMBERED);
    assert.equal(found.length, 1);
    assert.equal(found[0].text, '- ' + UNNUMBERED);
  });
});

describe('backfill-ids', () => {
  test('dry-run reports ASSIGN with the counter next ID and writes nothing', () => {
    const root = fixture({ 'people/father.md': UNNUMBERED + '\n' });
    const r = run(root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /ASSIGN people\/father\.md:1 -> F-0900/);
    assert.match(r.stdout, /assigned 1/);
    assert.equal(read(root, 'knowledge/people/father.md'), UNNUMBERED + '\n');
    assert.equal(read(root, '.brain/next-id'), 'F-0900\n');
  });
  test('--write prefixes the ID and preserves the rest of the line byte-for-byte', () => {
    const root = fixture({ 'people/father.md': UNNUMBERED + '\n' });
    const r = run(root, ['--write']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(root, 'knowledge/people/father.md'), '[F-0900] ' + UNNUMBERED + '\n');
    assert.equal(read(root, '.brain/next-id'), 'F-0901\n');
  });
  test('two records get consecutive IDs and the counter lands past the last', () => {
    const root = fixture({ 'topics/a.md': UNNUMBERED + '\n' + UNNUMBERED_NO_TAIL + '\n' });
    const r = run(root, ['--write']);
    assert.equal(r.status, 0, r.stderr);
    const lines = read(root, 'knowledge/topics/a.md').split('\n');
    assert.ok(lines[0].startsWith('[F-0900] '));
    assert.ok(lines[1].startsWith('[F-0901] '));
    assert.equal(read(root, '.brain/next-id'), 'F-0902\n');
  });
  test('numbered lines and prose lines are never touched', () => {
    const body = NUMBERED + '\n' + PROSE + '\n';
    const root = fixture({ 'topics/a.md': body });
    const r = run(root, ['--write']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /assigned 0/);
    assert.equal(read(root, 'knowledge/topics/a.md'), body);
  });
  test('building-spam lines are SKIP-SPAM, never numbered', () => {
    const root = fixture({ 'topics/a.md': SPAM + '\n' });
    const r = run(root, ['--write']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /SKIP-SPAM topics\/a\.md:1/);
    assert.match(r.stdout, /assigned 0/);
    assert.equal(read(root, 'knowledge/topics/a.md'), SPAM + '\n');
    assert.equal(read(root, '.brain/next-id'), 'F-0900\n');
  });
  test('mixed file: only the unnumbered record is prefixed, everything else byte-identical', () => {
    const body = [NUMBERED, UNNUMBERED, PROSE, SPAM].join('\n') + '\n';
    const root = fixture({ 'topics/mix.md': body });
    const r = run(root, ['--write']);
    assert.equal(r.status, 0, r.stderr);
    const expected = [NUMBERED, '[F-0900] ' + UNNUMBERED, PROSE, SPAM].join('\n') + '\n';
    assert.equal(read(root, 'knowledge/topics/mix.md'), expected);
    assert.match(r.stdout, /assigned 1/);
    assert.equal(read(root, '.brain/next-id'), 'F-0901\n');
  });
  test('idempotent: a second --write run assigns nothing', () => {
    const root = fixture({ 'people/father.md': UNNUMBERED + '\n' });
    run(root, ['--write']);
    const after1 = read(root, 'knowledge/people/father.md');
    const r2 = run(root, ['--write']);
    assert.match(r2.stdout, /assigned 0/);
    assert.equal(read(root, 'knowledge/people/father.md'), after1);
    assert.equal(read(root, '.brain/next-id'), 'F-0901\n');
  });
});

describe('doctor guard', () => {
  const page = (lines) => `---\nid: topic-a\ntitle: A\nupdated: 2026-10-01\n---\n\n# A\n${lines.join('\n')}\n`;
  const doctor = (root) => spawnSync('node', [BRAIN, 'doctor', '--fast'], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
  test('doctor flags an unnumbered fact record as [unnumbered-fact]', () => {
    const root = fixture({ 'topics/a.md': page([NUMBERED, UNNUMBERED]) });
    const r = doctor(root);
    const out = (r.stdout || '') + (r.stderr || '');
    assert.match(out, /\[unnumbered-fact\][^\n]*topics\/a\.md/);
  });
  test('doctor is silent on unnumbered-fact when every record carries an ID', () => {
    const root = fixture({ 'topics/a.md': page([NUMBERED]) });
    const r = doctor(root);
    const out = (r.stdout || '') + (r.stderr || '');
    assert.doesNotMatch(out, /\[unnumbered-fact\]/);
  });
});
