// Echo dormancy: dormant read-semantics in brain.mjs and the merge guard against new echo.
// node --test test/echo-dormancy.test.mjs — node builtins only; every test runs against a temp BRAIN_ROOT.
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
const fact = (id, text, o = {}) => `[${id}] recorded:2026-10-01 valid:2026-10-01..none status:${o.status || 'active'}${o.prefix || ''} | ${text} | src:${o.src || 'muse'} conf:${o.conf || 'observed'} key:${o.key || 'some-key'} ev:${o.ev || '2026-10-01-chat'}`;
const pl = (text, o = {}) => fact('X', text, o).replace('[X] ', '');
const MONEY = (lines) => `---\nid: topic-money\ntitle: Money\nupdated: 2026-10-01\n---\n\n# Money\n${lines.join('\n')}\n`;
const BASE = [
  fact('F-0001', 'zebra statement closes on the sixth', { key: 'zebra-close' }),
  fact('F-0002', 'quokka run output parked as dormant', { key: 'run-output', status: 'dormant' }),
  fact('F-0003', 'narwhal budget is thirty percent', { key: 'narwhal-budget', prefix: ' contests:F-0004', status: 'contested' }),
  fact('F-0004', 'narwhal budget is forty percent', { key: 'narwhal-budget', prefix: ' contests:F-0003', status: 'contested' }),
  fact('F-0005', 'old walrus note retired long ago', { key: 'walrus-note', status: 'superseded', prefix: ' superseded_by:F-0001' }),
  fact('F-0006', 'old echo style entry still active', { key: 'echo-old-entry' }),
];

function git(root, ...args) {
  return spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
}
function fixture(t, lines = BASE) {
  const root = mkdtempSync(join(tmpdir(), 'echo-dormancy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const b = {
    root,
    write(rel, content) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), content); },
    read: (rel) => readFileSync(join(root, rel), 'utf8'),
    commit() { git(root, 'add', '-A'); git(root, 'commit', '-q', '-m', 'fixture', '--allow-empty'); },
    run(args) {
      const r = spawnSync(process.execPath, [BRAIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, BRAIN_ROOT: root, BRAIN_NOW: NOW } });
      return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
    },
  };
  const files = {
    'topics/money.md': MONEY(lines), '.brain/next-id': 'F-0010\n', '.brain/next-media-id': 'M-0001\n',
    'memory-index.md': '---\nlast-updated: 2026-10-01\n---\n# L0\n', 'index.json': '{"i":"topic-money","p":"topics/money.md"}\n',
    'scripts/build-index.mjs': 'process.exit(0);\n', 'INDEX.md': '# INDEX.md\n', '.gitignore': '.brain/merge.lock\n.brain/*.brain-tmp-*\n',
    ...Object.fromEntries(['hot', 'identity', 'telos', 'preferences', 'now'].map((n) => [`core/${n}.md`, `# ${n}\n`])),
  };
  for (const [rel, c] of Object.entries(files)) b.write(rel, c);
  git(root, 'init', '-q', '-b', 'main'); b.commit();
  return b;
}
const proposal = (lines, extra = '') => `---\ntarget: topic-money\n${extra}---\n\n${lines.join('\n')}\n`;
const queue = (b, name, lines, extra = '') => { b.write(`inbox/2026-10-04-10${name}.md`, proposal(lines, extra)); b.commit(); };

describe('dormant read semantics', () => {
  test('dormant is out of search and ask-style retrieval but returned by id', (t) => {
    const b = fixture(t);
    const s = b.run(['search', 'quokka']);
    assert.match(s.out, /^0 match\(es\), 1 dormant hidden/);
    assert.match(b.run(['search', 'quokka', '--all']).out, /quokka.*\(dormant\)/);
    const r = JSON.parse(b.run(['read', 'F-0002', '--json']).out);
    assert.equal(r.status, 'dormant');
    assert.equal(r.active, false);
    assert.match(r.text, /quokka run output/);
  });
  test('contested stays in search results; superseded and dormant do not', (t) => {
    const b = fixture(t);
    assert.match(b.run(['search', 'narwhal']).out, /2 match\(es\)$/);
    assert.doesNotMatch(b.run(['search', 'walrus']).out, /walrus note/);
  });
  test('per-page active count excludes dormant (and superseded), counts contested', (t) => {
    const b = fixture(t);
    const pg = JSON.parse(b.run(['status', '--json']).out).pages.find((p) => p.page === 'topics/money.md');
    assert.deepEqual({ active: pg.active, dormant: pg.dormant, total: pg.total }, { active: 4, dormant: 1, total: 6 });
  });
  test('restorability: flipping dormant back to active reappears in search', (t) => {
    const b = fixture(t);
    assert.match(b.run(['search', 'quokka']).out, /^0 match/);
    b.write('topics/money.md', b.read('topics/money.md').replace('status:dormant', 'status:active'));
    assert.match(b.run(['search', 'quokka']).out, /quokka run output.*\n1 match\(es\)$/s);
  });
  test('doctor tolerates dormant facts (also one half of a contests pair) and counts them separately', (t) => {
    const b = fixture(t, BASE.map((l) => (l.startsWith('[F-0004]') ? l.replace('status:contested', 'status:dormant') : l)));
    const r = b.run(['doctor', '--fast']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /0 error\(s\), \d+ warning\(s\), 2 dormant — OK$/);
    assert.equal(JSON.parse(b.run(['doctor', '--fast', '--json']).out).dormant, 2);
  });
});

describe('merge: dormant targets', () => {
  test('replacing a dormant fact is rejected with the dormant message, not "already superseded"', (t) => {
    const b = fixture(t);
    queue(b, '00-muse-a', [pl('quokka rewritten properly', { key: 'fresh-key' })], 'replaces: F-0002\n');
    const r = b.run(['merge']);
    assert.match(r.out, /replaces F-0002: fact is dormant/);
    assert.doesNotMatch(r.out, /already superseded/);
    assert.match(b.read('topics/money.md'), /status:dormant/);
  });
  test('replacing a contested fact keeps its existing message', (t) => {
    const b = fixture(t);
    queue(b, '00-muse-a', [pl('narwhal rewritten properly', { key: 'fresh-key' })], 'replaces: F-0003\n');
    assert.match(b.run(['merge']).out, /replaces F-0003: fact is contested; the owner resolves disputes/);
  });
  test('a proposal whose key equals a dormant fact key is rejected, naming the dormant fact', (t) => {
    const b = fixture(t);
    queue(b, '00-muse-a', [pl('brand new quokka text', { key: 'run-output' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /key "run-output" belongs to dormant fact F-0002; restore it/);
    assert.doesNotMatch(b.read('topics/money.md'), /brand new quokka/);
  });
});

describe('merge: echo guard', () => {
  test('rejects echo- key, consolidate- key and total-echo ev; still merges a normal proposal in the same batch', (t) => {
    const b = fixture(t);
    queue(b, '00-muse-a', [pl('run summary alpha text', { key: 'echo-alpha' })]);
    queue(b, '01-muse-b', [pl('run summary beta text', { key: 'consolidate-beta' })]);
    queue(b, '02-muse-c', [pl('run summary gamma text', { key: 'gamma-run', ev: 'total-echo 2026-10-30' })]);
    queue(b, '03-muse-d', [pl('perfectly normal okapi fact', { key: 'okapi-fact' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /00-muse-a\.md: line \d+: key "echo-alpha" starts with "echo-": system output belongs in reports/);
    assert.match(r.out, /01-muse-b\.md: .*starts with "consolidate-"/);
    assert.match(r.out, /02-muse-c\.md: .*ev is total-echo/);
    assert.match(r.out, /merged 1 · rejected 3/);
    const pg = b.read('topics/money.md');
    assert.match(pg, /okapi fact/);
    for (const x of ['alpha', 'beta', 'gamma']) assert.doesNotMatch(pg, new RegExp(`run summary ${x}`));
    assert.match(b.read('inbox/processed/2026-10-04-1000-muse-a.md'), /REJECTED: .*echo-/);
  });
  test('does not reject a key that merely contains echo mid-string, nor an ev that merely mentions it', (t) => {
    const b = fixture(t);
    queue(b, '00-muse-a', [pl('reverb chamber fact one', { key: 'reecho-chamber' })]);
    queue(b, '01-muse-b', [pl('reverb chamber fact two', { key: 'my-echo-chamber', ev: 'notes about total-echo 2026-10-30' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /merged 2 · rejected 0/);
  });
  test('the guard never looks at the replaced fact: cleaning up an echo- fact is allowed', (t) => {
    const b = fixture(t);
    queue(b, '00-muse-a', [pl('cleaned replacement for echo entry', { key: 'clean-entry' })], 'replaces: F-0006\n');
    const r = b.run(['merge']);
    assert.match(r.out, /merged 1 · rejected 0/);
    assert.match(b.read('topics/money.md'), /\[F-0006\][^|]*status:superseded superseded_by:F-0010/);
  });
  test('key is normalized (trim, lowercase) before matching', (t) => {
    const b = fixture(t);
    // parser accepts only lowercase slugs, so an upper-case key is rejected either way; it must never merge
    queue(b, '00-muse-a', [pl('shouty run summary text', { key: 'ECHO-shout' })]);
    const r = b.run(['merge']);
    assert.match(r.out, /rejected 1/);
    assert.doesNotMatch(b.read('topics/money.md'), /shouty/);
  });
});
