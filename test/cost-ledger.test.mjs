import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseLine, buildV2Line, summarize, MAX_LINE_BYTES } from '../scripts/cost-ledger.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(REPO, 'scripts', 'cost-run.mjs');
const tmp = () => mkdtempSync(join(tmpdir(), 'cost-ledger-'));
const cli = (root, ...a) => spawnSync('node', [CLI, ...a], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root } });
const ledger = (root) => join(root, 'reports', 'cost-runs.jsonl');

// the exact line consolidate.mjs writes (scripts/consolidate.mjs finish()), copied from a real ledger
const CONSOLIDATE = '{"ts":"2026-10-20T09:32:25.766Z","job":"consolidate","model":"local","tokens_in":0,"tokens_out":0,"usd":0,"exit":1}';
const V2 = '{"v":2,"ts":"2026-11-08T10:00:00.000Z","job":"rewire","seat":"sonnet","usd":0.42,"est":true}';

test('schema parses a real consolidate line as actual spend', () => {
  const p = parseLine(CONSOLIDATE);
  assert.equal(p.ok, true);
  assert.equal(p.shape, 'consolidate');
  assert.deepEqual(p.rec, { ts: '2026-10-20T09:32:25.766Z', job: 'consolidate', seat: 'local', usd: 0, est: false, exit: 1, note: null });
});

test('schema parses a v2 line', () => {
  const p = parseLine(V2);
  assert.equal(p.ok, true);
  assert.equal(p.shape, 'v2');
  assert.equal(p.rec.est, true);
  assert.equal(p.rec.usd, 0.42);
});

test('schema drift: what consolidate.mjs writes today still parses (source pin)', () => {
  const src = readFileSync(join(REPO, 'scripts', 'consolidate.mjs'), 'utf8');
  assert.match(src, /job: 'consolidate', model: 'local', tokens_in: 0, tokens_out: 0, usd: 0, exit: RUN\.tick\.exit/);
});

test('schema rejects bad lines with a reason', () => {
  for (const bad of ['nope', '[]', '{"ts":"x","job":"a","usd":1,"model":"m"}', '{"v":3,"ts":"2026-11-08T00:00:00Z","job":"a","usd":1}',
    '{"v":2,"ts":"2026-11-08T00:00:00Z","job":"a","seat":"s","usd":-1,"est":false}',
    '{"v":2,"ts":"2026-11-08T00:00:00Z","job":"a","seat":"s","usd":1}']) {
    assert.equal(parseLine(bad).ok, false, bad);
  }
});

test('summary aggregates a MIXED file, est and actual in separate columns', () => {
  const text = [
    CONSOLIDATE, CONSOLIDATE.replace('"exit":1', '"exit":0'),
    '{"v":2,"ts":"2026-11-08T10:00:00.000Z","job":"rewire","seat":"sonnet","usd":0.40,"est":true}',
    '{"v":2,"ts":"2026-11-08T11:00:00.000Z","job":"rewire","seat":"sonnet","usd":1.10,"est":false}',
    '{"v":2,"ts":"2026-11-08T12:00:00.000Z","job":"rewire","seat":"sonnet","usd":0.25,"est":true,"exit":1}',
  ].join('\n') + '\n';
  const s = summarize(text);
  assert.equal(s.parsed, 5);
  assert.deepEqual(s.by_shape, { consolidate: 2, v2: 3 });
  const rewire = s.jobs.find((j) => j.job === 'rewire');
  assert.equal(rewire.actual_usd, 1.1);
  assert.equal(rewire.est_usd, 0.65);
  assert.equal(rewire.est_runs, 2);
  assert.equal(rewire.failed_runs, 1);
  const cons = s.jobs.find((j) => j.job === 'consolidate');
  assert.equal(cons.runs, 2);
  assert.equal(cons.failed_runs, 1);
  assert.equal(s.total_actual_usd, 1.1);
  assert.equal(s.total_est_usd, 0.65);
});

test('summary --days window filters by ts', () => {
  const text = `${CONSOLIDATE}\n${V2}\n`;
  const s = summarize(text, { days: 7, now: new Date('2026-11-09T00:00:00Z') });
  assert.deepEqual(s.jobs.map((j) => j.job), ['rewire']);
  assert.equal(s.parsed, 2);
});

test('malformed lines are tolerated and counted, in a mixed file', () => {
  const text = `${CONSOLIDATE}\n{truncated\n\n${V2}\n{"v":2,"job":"x"}\nnull\n`;
  const s = summarize(text);
  assert.equal(s.parsed, 2);
  assert.equal(s.malformed, 3);
});

test('writer appends exactly one v2 line ending in newline; summary CLI reads the mixed file', () => {
  const root = tmp();
  mkdirSync(join(root, 'reports'));
  writeFileSync(ledger(root), CONSOLIDATE + '\nGARBAGE\n');
  const w = cli(root, '--job', 'heartbeat-think', '--seat', 'local', '--usd', '0.05', '--est', '--note', 'hi');
  assert.equal(w.status, 0, w.stderr);
  const lines = readFileSync(ledger(root), 'utf8').split('\n');
  assert.equal(lines.length, 4); // consolidate, garbage, new, trailing ''
  assert.equal(lines[3], '');
  const rec = JSON.parse(lines[2]);
  assert.deepEqual([rec.v, rec.job, rec.seat, rec.usd, rec.est, rec.note], [2, 'heartbeat-think', 'local', 0.05, true, 'hi']);
  assert.ok(!Number.isNaN(Date.parse(rec.ts)));
  const s = cli(root, '--summary');
  assert.equal(s.status, 0, s.stderr);
  assert.match(s.stdout, /PER-CHECKOUT/);
  assert.match(s.stdout, /malformed skipped 1/);
  assert.match(s.stdout, /actual_usd\s+est_usd/);
  assert.match(s.stdout, /heartbeat-think\s+1\s+0\s+0\.0000\s+0\.0500/);
  const j = JSON.parse(cli(root, '--summary', '--json').stdout);
  assert.equal(j.malformed, 1);
});

test('writer rejects a missing --job (exit 2, nothing written)', () => {
  const root = tmp();
  const w = cli(root, '--seat', 'local', '--usd', '1');
  assert.equal(w.status, 2);
  assert.match(w.stderr, /--job is required/);
  assert.equal(existsSync(ledger(root)), false);
});

test('writer rejects missing seat and bad usd', () => {
  const root = tmp();
  assert.equal(cli(root, '--job', 'a', '--usd', '1').status, 2);
  assert.equal(cli(root, '--job', 'a', '--seat', 's', '--usd', 'abc').status, 2);
  assert.equal(cli(root, '--job', 'a', '--seat', 's', '--usd', '-1').status, 2);
  assert.equal(cli(root, '--job', 'a', '--seat', 's').status, 2);
  assert.equal(existsSync(ledger(root)), false);
});

test('oversized note is truncated, not a crash; line stays under 4KB', () => {
  const root = tmp();
  for (const note of ['x'.repeat(50000), '"\\\n'.repeat(5000), 'é😀'.repeat(3000)]) {
    const w = cli(root, '--job', 'a', '--seat', 's', '--usd', '1', '--note', note);
    assert.equal(w.status, 0, w.stderr);
  }
  const lines = readFileSync(ledger(root), 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, 3);
  for (const l of lines) {
    assert.ok(Buffer.byteLength(l + '\n') <= MAX_LINE_BYTES, `${Buffer.byteLength(l)}`);
    assert.equal(parseLine(l).ok, true);
  }
  assert.ok(buildV2Line({ job: 'a', seat: 's', usd: 1, note: 'y'.repeat(99999) }).endsWith('\n'));
});

// ---- wired runners: each must exit through cost-run, including on failure ----
const BOX = join(REPO, 'ops', 'box', 'scripts');
const RUNNERS = [
  { file: 'heartbeat.sh', job: 'heartbeat-think' },
  { file: 'rewire-lite.sh', job: 'rewire-lite' },
];

test('grep check: every wired runner invokes cost-run from an EXIT trap', () => {
  for (const r of RUNNERS) {
    const src = readFileSync(join(BOX, r.file), 'utf8');
    assert.match(src, new RegExp(`trap '.*scripts/cost-run\\.mjs" --job ${r.job} .*' EXIT`), r.file);
  }
});

// Run the real box script against a throwaway repo (paths rewritten), with a stub that fails.
function runBoxScript(file, { failingStub }) {
  const dir = tmp();
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  mkdirSync(join(repo, 'inbox'));
  mkdirSync(join(repo, '.brain'));
  mkdirSync(join(dir, 'logs'));
  mkdirSync(join(dir, 'runtime'));
  copyFileSync(join(REPO, 'scripts', 'cost-run.mjs'), join(repo, 'scripts', 'cost-run.mjs'));
  copyFileSync(join(REPO, 'scripts', 'cost-ledger.mjs'), join(repo, 'scripts', 'cost-ledger.mjs'));
  for (const s of ['core-think', 'detect-clusters', 'propose-dormant', 'brain']) {
    writeFileSync(join(repo, 'scripts', `${s}.mjs`), s === failingStub ? 'process.exit(1);\n' : 'process.exit(0);\n');
  }
  writeFileSync(join(repo, 'inbox', 'x.md'), 'x\n');
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: repo, stdio: 'ignore' });
  g('init', '-q', '-b', 'offline'); g('add', '-A'); g('commit', '-q', '-m', 'init');
  const sh = join(dir, file);
  writeFileSync(sh, readFileSync(join(BOX, file), 'utf8').replaceAll('/root/brain/repo', repo).replaceAll('/root/brain/', dir + '/').replace('export HOME=/root', 'true'));
  chmodSync(sh, 0o755);
  const r = spawnSync('bash', [sh], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: undefined } });
  const lp = join(repo, 'reports', 'cost-runs.jsonl');
  return { r, lines: existsSync(lp) ? readFileSync(lp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] };
}

test('heartbeat.sh: success logs one exit-0 line; failing think logs exit 1', () => {
  const ok = runBoxScript('heartbeat.sh', { failingStub: null });
  assert.equal(ok.lines.length, 1);
  assert.deepEqual([ok.lines[0].v, ok.lines[0].job, ok.lines[0].seat, ok.lines[0].usd, ok.lines[0].est, ok.lines[0].exit], [2, 'heartbeat-think', 'local', 0, false, 0]);
  const bad = runBoxScript('heartbeat.sh', { failingStub: 'core-think' });
  assert.equal(bad.lines.length, 1);
  assert.equal(bad.lines[0].exit, 1);
});

test('rewire-lite.sh: success logs one exit-0 line; failing detect step logs exit 1', () => {
  const ok = runBoxScript('rewire-lite.sh', { failingStub: null });
  assert.equal(ok.lines.length, 1, ok.r.stderr);
  assert.deepEqual([ok.lines[0].job, ok.lines[0].exit], ['rewire-lite', 0]);
  const bad = runBoxScript('rewire-lite.sh', { failingStub: 'detect-clusters' });
  assert.equal(bad.lines.length, 1);
  assert.equal(bad.lines[0].exit, 1);
});
