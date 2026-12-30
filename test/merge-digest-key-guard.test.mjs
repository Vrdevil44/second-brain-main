// Merge guard: a proposal fact whose key already belongs to a LIVING fact on the
// same target page must update that fact via `replaces:`, not mint a second
// living fact with the same key. Root cause: the daily mail-digest filed each
// day's recurring "Tests workflow failed" digest under a new date-stamped key,
// minting 22 echo facts (consolidated by hand 2026-11-15 into F-2121/F-2125).
// The guard enforces the corpus invariant (zero same-page duplicate keys among
// active/contested facts, verified 2026-11-15) at the merge gate, beside the
// existing dormant-key guard.
// node --test test/merge-digest-key-guard.test.mjs — node builtins only; every
// test runs against a temp BRAIN_ROOT (echo-dormancy fixture pattern).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BRAIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'brain.mjs');
const NOW = '2026-10-04T18:00:00Z';
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
const fact = (id, text, o = {}) => `[${id}] recorded:${o.rec || '2026-10-01'} valid:${o.rec || '2026-10-01'}..none status:${o.status || 'active'}${o.prefix || ''} | ${text} | src:${o.src || 'muse'} conf:${o.conf || 'observed'} key:${o.key || 'some-key'} ev:${o.ev || '2026-10-01-chat'}`;
const pl = (text, o = {}) => fact('X', text, o).replace('[X] ', '');
const PAGE = (id, title, lines) => `---\nid: ${id}\ntitle: ${title}\nupdated: 2026-10-01\n---\n\n# ${title}\n${lines.join('\n')}\n`;
const MONEY = [
  fact('F-0001', 'Tests workflow failed 74 times from Nov 1 to Nov 12; latest state: still red on master', { key: 'tests-failure-digest', ev: 'gmail:aaa,gmail:bbb' }),
  fact('F-0002', 'zebra statement closes on the sixth', { key: 'zebra-close' }),
  fact('F-0003', 'narwhal budget is thirty percent', { key: 'narwhal-budget', prefix: ' contests:F-0004', status: 'contested' }),
  fact('F-0004', 'narwhal budget is forty percent', { key: 'narwhal-budget', prefix: ' contests:F-0003', status: 'contested' }),
];
const HEALTH = [
  fact('F-0005', 'okapi checkup is yearly', { key: 'okapi-checkup' }),
];

function git(root, ...args) {
  return spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
}
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'digest-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const b = {
    root,
    write(rel, content) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), content); },
    read: (rel) => readFileSync(join(root, rel), 'utf8'),
    commit() { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'fixture', '--allow-empty'); },
    run(args) {
      const r = spawnSync(process.execPath, [BRAIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, BRAIN_ROOT: root, BRAIN_NOW: NOW } });
      return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
    },
  };
  const files = {
    'topics/money.md': PAGE('topic-money', 'Money', MONEY),
    'topics/health.md': PAGE('topic-health', 'Health', HEALTH),
    '.brain/next-id': 'F-0010\n', '.brain/next-media-id': 'M-0001\n',
    'memory-index.md': '---\nlast-updated: 2026-10-01\n---\n# L0\n',
    'index.json': '{"i":"topic-money","p":"topics/money.md"}\n{"i":"topic-health","p":"topics/health.md"}\n',
    'scripts/build-index.mjs': 'process.exit(0);\n', 'INDEX.md': '# INDEX.md\n', '.gitignore': '.brain/merge.lock\n.brain/*.brain-tmp-*\n',
    ...Object.fromEntries(['hot', 'identity', 'telos', 'preferences', 'now'].map((n) => [`core/${n}.md`, `# ${n}\n`])),
  };
  for (const [rel, c] of Object.entries(files)) b.write(rel, c);
  git(root, 'init', '-q', '-b', 'main'); b.commit();
  return b;
}
const proposal = (lines, extra = '', target = 'topic-money') => `---\ntarget: ${target}\n${extra}---\n\n${lines.join('\n')}\n`;
const queue = (b, name, lines, extra = '', target) => { b.write(`inbox/2026-10-04-${name}.md`, proposal(lines, extra, target)); b.commit(); };
const activeWithKey = (pageText, key) => pageText.split('\n').filter((l) => l.includes(`key:${key}`) && /status:(active|contested)/.test(l));

describe('merge: living-key (digest) guard', () => {
  test('repeat digest WITHOUT replaces is rejected, naming the living fact; page unchanged', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-digest', [pl('Tests workflow failed 80 times from Nov 1 to Nov 13; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-03', ev: 'gmail:ccc' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /key "tests-failure-digest" belongs to living fact F-0001 on this page; add "replaces: F-0001"/);
    assert.match(r.out, /merged 0 · rejected 1/);
    const pg = b.read('topics/money.md');
    assert.doesNotMatch(pg, /80 times/);
    assert.equal(activeWithKey(pg, 'tests-failure-digest').length, 1);
  });

  test('repeat digest WITH replaces updates the living fact: old superseded, exactly one living fact carries the key', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-digest', [pl('Tests workflow failed 80 times from Nov 1 to Nov 13; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-03', ev: 'gmail:aaa,gmail:bbb,gmail:ccc' })], 'replaces: F-0001\n');
    const r = b.run(['merge']);
    assert.match(r.out, /merged 1 · rejected 0/);
    const pg = b.read('topics/money.md');
    assert.match(pg, /\[F-0001\].*status:superseded superseded_by:F-0010/);
    assert.match(pg, /\[F-0010\].*80 times.*key:tests-failure-digest/);
    assert.equal(activeWithKey(pg, 'tests-failure-digest').length, 1);
  });

  test('a genuinely new digest kind (unseen key) still mints normally', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-digest', [pl('Publish workflow failed 3 times this week; latest state: red', { key: 'publish-failure-digest', rec: '2026-10-03', ev: 'gmail:ddd' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /merged 1 · rejected 0/);
    assert.match(b.read('topics/money.md'), /\[F-0010\].*Publish workflow failed 3 times.*key:publish-failure-digest/);
  });

  test('the same key on a DIFFERENT page is not the guard\u2019s business: it mints there', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-digest', [pl('Tests workflow failed 80 times from Nov 1 to Nov 13; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-03', ev: 'gmail:ccc' })], '', 'topic-health');
    const r = b.run(['merge']);
    assert.match(r.out, /merged 1 · rejected 0/);
    assert.equal(activeWithKey(b.read('topics/health.md'), 'tests-failure-digest').length, 1);
    assert.equal(activeWithKey(b.read('topics/money.md'), 'tests-failure-digest').length, 1);
  });

  test('a contested fact with the key also counts as living: bare re-mint is rejected', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-note', [pl('narwhal budget is thirty five percent', { key: 'narwhal-budget', rec: '2026-10-03' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /key "narwhal-budget" belongs to living fact F-000[34] on this page/);
    assert.match(r.out, /merged 0 · rejected 1/);
  });

  test('same-batch chain: mint, then replaces-update of the just-minted fact, then a bare re-mint is refused', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-a', [pl('Deploy workflow failed 2 times; latest state: red', { key: 'deploy-failure-digest', rec: '2026-10-02', ev: 'gmail:e1' })]);
    queue(b, '1001-muse-b', [pl('Deploy workflow failed 5 times; latest state: still red', { key: 'deploy-failure-digest', rec: '2026-10-03', ev: 'gmail:e1,gmail:e2' })], 'replaces: F-0010\n');
    queue(b, '1002-muse-c', [pl('Deploy workflow failed 9 times; latest state: still red', { key: 'deploy-failure-digest', rec: '2026-10-03', ev: 'gmail:e3' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /merged 2 · rejected 1/);
    assert.match(r.out, /1002-muse-c\.md: .*key "deploy-failure-digest" belongs to living fact F-0011 on this page/);
    const pg = b.read('topics/money.md');
    assert.equal(activeWithKey(pg, 'deploy-failure-digest').length, 1);
    assert.match(pg, /\[F-0011\].*5 times.*key:deploy-failure-digest/);
    assert.doesNotMatch(pg, /9 times/);
  });

  test('exemption: an exact duplicate of the living fact is duplicate-skipped, not rejected', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-digest', [pl('Tests workflow failed 74 times from Nov 1 to Nov 12; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-01', ev: 'gmail:aaa,gmail:bbb' })]);
    const r = b.run(['merge']);
    // A duplicate-only file still counts as "merged" in the summary line (it is
    // listed with no new facts); what the guard must not do is REJECT it.
    assert.match(r.out, /duplicate, skipped .*\(already F-0001\)/);
    assert.match(r.out, /rejected 0 · duplicates skipped 1/);
    const pg = b.read('topics/money.md');
    assert.equal(activeWithKey(pg, 'tests-failure-digest').length, 1);
    assert.doesNotMatch(pg, /F-0010/);
  });

  test('exemption: a contests pair may share the key (both lines stay active)', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-note', [pl('zebra statement closes on the ninth', { key: 'zebra-close', rec: '2026-10-03', prefix: ' contests:F-0002' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /merged 1 · rejected 0/);
    const pg = b.read('topics/money.md');
    assert.match(pg, /\[F-0002\].*status:active contests:F-0010/);
    assert.match(pg, /\[F-0010\].*status:active contests:F-0002.*key:zebra-close/);
    assert.equal(activeWithKey(pg, 'zebra-close').length, 2);
  });

  test('exemption: re-replacing a superseded fact with the identical successor fact is idempotent', (t) => {
    const b = fixture(t);
    const upd = () => pl('Tests workflow failed 80 times from Nov 1 to Nov 13; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-03', ev: 'gmail:aaa,gmail:bbb,gmail:ccc' });
    queue(b, '1000-muse-digest', [upd()], 'replaces: F-0001\n');
    assert.match(b.run(['merge']).out, /merged 1 · rejected 0/);
    queue(b, '1001-muse-digest', [upd()], 'replaces: F-0001\n');
    const r2 = b.run(['merge']);
    assert.match(r2.out, /merged 1 · rejected 0/);
    const pg = b.read('topics/money.md');
    assert.equal(activeWithKey(pg, 'tests-failure-digest').length, 1);
    assert.doesNotMatch(pg, /F-0011/);
  });

  test('exemption boundary: re-replacing a superseded fact with DIFFERENT text keeps the already-superseded error, not the guard error', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-digest', [pl('Tests workflow failed 80 times from Nov 1 to Nov 13; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-03', ev: 'gmail:aaa,gmail:bbb,gmail:ccc' })], 'replaces: F-0001\n');
    assert.match(b.run(['merge']).out, /merged 1 · rejected 0/);
    queue(b, '1001-muse-digest', [pl('Tests workflow failed 99 times from Nov 1 to Nov 14; latest state: still red on master', { key: 'tests-failure-digest', rec: '2026-10-03', ev: 'gmail:ddd' })], 'replaces: F-0001\n');
    const r2 = b.run(['merge']);
    assert.match(r2.out, /replaces F-0001: already superseded by F-0010/);
    assert.doesNotMatch(r2.out, /belongs to living fact/);
    assert.equal(activeWithKey(b.read('topics/money.md'), 'tests-failure-digest').length, 1);
  });

  test('two facts sharing one new key inside a single proposal file are rejected', (t) => {
    const b = fixture(t);
    queue(b, '1000-muse-dup', [
      pl('Backup workflow failed 1 time; latest state: red', { key: 'backup-failure-digest', rec: '2026-10-02', ev: 'gmail:f1' }),
      pl('Backup workflow failed 2 times; latest state: still red', { key: 'backup-failure-digest', rec: '2026-10-03', ev: 'gmail:f2' }),
    ]);
    const r = b.run(['merge']);
    assert.match(r.out, /merged 0 · rejected 1/);
    assert.doesNotMatch(b.read('topics/money.md'), /Backup workflow failed/);
  });
});
