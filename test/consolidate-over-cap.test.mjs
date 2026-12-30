// Tests for the over-cap (>50 facts) consolidation defect (2026-11-20):
// `brain merge --dry-run` dies with "batch has N new facts (> 50)" and emits
// a JSON error shape with no merged/rejected/duplicates arrays; consolidate.mjs
// step 2 then crashed with TypeError at plan.rejected.filter (line 370), and
// the nightly run merged nothing. The fix: planMerge refuses the excess files
// (held for a later merge, code over_cap) instead of dying, so an over-cap
// inbox merges its first <=50 facts and holds the rest; and consolidate.mjs
// step 2 treats any error-shaped dry-run plan as a clean validation failure,
// never a TypeError. Every test runs against a throwaway repo seeded from
// test/fixtures/consolidation/ (synthetic data only; never the real inbox/).
// node --test test/consolidate-over-cap.test.mjs — node builtins only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, '..', 'scripts');
const FIX = join(HERE, 'fixtures', 'consolidation');
const NOW = '2026-10-04T18:00:00Z'; // 11:00 in Vancouver, 2026-10-04
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };

// One proposal file with `count` synthetic facts (unique keys, target topic-money).
function proposalFile(name, count, keyPrefix) {
  const lines = ['---', 'target: topic-money', '---', ''];
  for (let i = 1; i <= count; i++) {
    lines.push(`recorded:2026-10-04 valid:2026-10-04..none status:active | synthetic: over-cap fact ${keyPrefix}-${String(i).padStart(3, '0')} | src:muse conf:observed key:overcap-${keyPrefix}-${String(i).padStart(3, '0')} ev:fixture-capture-1`);
  }
  return { name, content: lines.join('\n') + '\n' };
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  return { ok: r.status === 0, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

// A brain seeded from the fixtures, with INDEX.md generated and a bare origin.
function repo(t) {
  const base = mkdtempSync(join(tmpdir(), 'overcap-test-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'work');
  cpSync(join(FIX, 'seed'), root, { recursive: true });
  cpSync(SCRIPTS, join(root, 'scripts'), { recursive: true });
  git(root, 'init', '-q', '-b', 'master');
  spawnSync(process.execPath, [join(root, 'scripts', 'build-index.mjs')], { cwd: root, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root } });
  git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'seed');
  const bare = join(base, 'origin.git');
  git(base, 'init', '-q', '--bare', '-b', 'master', bare);
  git(root, 'remote', 'add', 'origin', bare);
  git(root, 'push', '-q', '-u', 'origin', 'master');
  const env = { ...process.env, ...GIT_ENV, BRAIN_ROOT: root, BRAIN_NOW: NOW };
  return {
    root,
    write(rel, content) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), content); },
    read: (rel) => readFileSync(join(root, rel), 'utf8'),
    ls: (rel) => (existsSync(join(root, rel)) ? readdirSync(join(root, rel)).sort() : []),
    inbox(files, { commit = true } = {}) {
      for (const f of files) this.write(join('inbox', f.name), f.content);
      if (commit) { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'proposals'); }
    },
    node(script, args = [], extraEnv = {}) {
      const p = spawnSync(process.execPath, [join(root, 'scripts', script), ...args], { cwd: root, encoding: 'utf8', env: { ...env, ...extraEnv } });
      return { code: p.status, out: p.stdout || '', err: p.stderr || '', all: (p.stdout || '') + (p.stderr || '') };
    },
    runConsolidate(args = []) { return this.node('consolidate.mjs', args); },
  };
}

describe('over-cap inbox (>50 new facts)', () => {
  test('dry-run plan is well-formed: first chunk merges, excess files refused, never an error shape', (t) => {
    const r = repo(t);
    r.inbox([proposalFile('2026-10-04-0900-muse-overcap-a.md', 50, 'a'), proposalFile('2026-10-04-0901-muse-overcap-b.md', 6, 'b')]);
    const res = r.node('brain.mjs', ['merge', '--dry-run', '--json']);
    assert.equal(res.code, 0, res.all.slice(0, 500));
    const plan = JSON.parse(res.out);
    assert.equal(plan.error, undefined, `dry-run must not die: ${JSON.stringify(plan).slice(0, 300)}`);
    for (const k of ['merged', 'rejected', 'duplicates', 'refused']) assert.ok(Array.isArray(plan[k]), `plan.${k} must be an array`);
    assert.equal(plan.merged.length, 1, 'exactly the first file merges');
    assert.equal(plan.merged[0].ids.length, 50, 'first chunk holds 50 new facts');
    assert.equal(plan.refused.length, 1, 'the excess file is refused, not merged and not lost');
    assert.equal(plan.refused[0].code, 'over_cap');
    assert.match(plan.refused[0].file, /overcap-b\.md$/);
  });

  test('consolidate --dry-run survives an over-cap inbox (no TypeError)', (t) => {
    const r = repo(t);
    r.inbox([proposalFile('2026-10-04-0900-muse-overcap-a.md', 50, 'a'), proposalFile('2026-10-04-0901-muse-overcap-b.md', 6, 'b')]);
    const res = r.runConsolidate(['--dry-run']);
    assert.equal(res.code, 0, res.all.slice(0, 800));
    assert.doesNotMatch(res.all, /TypeError/);
    assert.match(res.out, /would merge .*overcap-a\.md/);
  });

  test('live consolidate merges the first chunk and holds the rest for the next run', (t) => {
    const r = repo(t);
    r.inbox([proposalFile('2026-10-04-0900-muse-overcap-a.md', 50, 'a'), proposalFile('2026-10-04-0901-muse-overcap-b.md', 6, 'b')]);
    const first = r.runConsolidate([]);
    assert.equal(first.code, 0, first.all.slice(0, 1000));
    assert.doesNotMatch(first.all, /TypeError/);
    const money = r.read('knowledge/topics/money.md');
    assert.match(money, /\[F-0004\].*over-cap fact a-001/);
    assert.match(money, /\[F-0053\].*over-cap fact a-050/);
    assert.deepEqual(r.ls('inbox').filter((n) => n.endsWith('.md')), ['2026-10-04-0901-muse-overcap-b.md'], 'excess file stays pending in inbox/');
    const second = r.runConsolidate([]);
    assert.equal(second.code, 0, second.all.slice(0, 1000));
    const money2 = r.read('knowledge/topics/money.md');
    assert.match(money2, /\[F-0054\].*over-cap fact b-001/);
    assert.match(money2, /\[F-0059\].*over-cap fact b-006/);
    assert.deepEqual(r.ls('inbox').filter((n) => n.endsWith('.md')), [], 'second run merges the held file');
  });

  test('a single file over the cap is refused whole, the rest of the batch still merges', (t) => {
    const r = repo(t);
    r.inbox([proposalFile('2026-10-04-0900-muse-overcap-big.md', 60, 'big'), proposalFile('2026-10-04-0901-muse-overcap-small.md', 3, 's')]);
    const res = r.node('brain.mjs', ['merge', '--dry-run', '--json']);
    assert.equal(res.code, 0, res.all.slice(0, 500));
    const plan = JSON.parse(res.out);
    assert.equal(plan.error, undefined);
    assert.equal(plan.merged.length, 1, 'the small file still merges');
    assert.equal(plan.merged[0].ids.length, 3);
    assert.equal(plan.refused.length, 1, 'the 60-fact file is held whole');
    assert.equal(plan.refused[0].code, 'over_cap');
  });

  test('an error-shaped dry-run plan fails validation cleanly, never a TypeError', (t) => {
    const r = repo(t);
    r.inbox([proposalFile('2026-10-04-0900-muse-overcap-a.md', 1, 'a')]);
    // Corrupt the id counter so planMerge dies before planning: the dry-run
    // then returns { dryRun, error } with no merged/rejected arrays.
    r.write('.brain/next-id', 'bogus\n');
    git(r.root, 'add', '-A'); git(r.root, 'commit', '-q', '-m', 'corrupt counter');
    const res = r.runConsolidate(['--dry-run']);
    assert.equal(res.code, 1, res.all.slice(0, 800));
    assert.doesNotMatch(res.all, /TypeError/);
    assert.match(res.all, /validation failed/i);
  });
});
