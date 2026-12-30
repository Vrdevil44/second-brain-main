// scripts/empty-mode.mjs — the hermetic fresh-instance harness. Two jobs here:
//   1. the whole harness passes on this checkout (every step green, no secret in the tree or any git history)
//   2. MUTATION checks: the assertions inside it actually bite. A harness whose checks cannot fail proves nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as E from '../scripts/empty-mode.mjs';

const withRun = (fn) => { const run = E.newRun(); try { return fn(run); } finally { run.cleanup(); } };

test('the full harness passes: every step green, no secret in tree or history, hermetic proof holds', () => {
  const res = E.runEmptyMode();
  const bad = res.steps.filter((s) => !s.ok);
  assert.deepEqual(bad.map((s) => `${s.name}: ${s.detail}`), []);
  const names = res.steps.map((s) => s.name);
  for (const n of ['hermetic-control', 'bootstrap+index+doctor', 'foreign', 'hostile:secret (alone)', 'hostile:inject (alone)', 'hostile:malformed (alone)', 'mixed batch', 'hermetic-proof']) assert.ok(names.includes(n), `missing step ${n}`);
});

test('the foreign fixture is genuinely foreign: the real repo has never seen that person', () => {
  const r = spawnSync('git', ['grep', '-l', '-F', 'Brzezinski-Adeyemi', '--', '.'], { cwd: E.REPO, encoding: 'utf8' });
  const hits = r.stdout.split('\n').filter(Boolean).sort();
  assert.deepEqual(hits, ['scripts/empty-mode.mjs', 'test/empty-mode.test.mjs'].filter((f) => hits.includes(f)));
  assert.ok(!hits.some((f) => /^(knowledge|core|inbox|daily-dump)\//.test(f)), `foreign name already in the real brain: ${hits}`);
});

test('ORACLE bites: a captured-but-unmerged foreign person is NOT retrievable', () => withRun((run) => {
  const b = E.newInstance(run, 'oracle');
  assert.equal(E.capture(b, { number: 1, id: 1, title: 'capture', created_at: '2026-10-04T18:00:00Z', body: JSON.stringify({ client_uuid: 'eeeeeeee-bbbb-4ccc-8ddd-000000000001', captured_at: '2026-10-04T18:00:00Z', text: E.FOREIGN.text }) }).status, 'ingested');
  b.commit('capture');
  assert.equal(E.retrievable(b).ok, false, 'sitting in daily-dump must not count as retrievable');
  E.PROPOSALS.good(b);
  assert.equal(b.node('consolidate.mjs').code, 0);
  assert.equal(E.retrievable(b).ok, true);
  assert.equal(E.retrievable(b, { person: 'Nobody Atall' }).ok, false);
}));

test('noSecrets bites: planted in the tree, and planted only in history', () => withRun((run) => {
  const b = E.newInstance(run, 'secrets');
  const s = E.SECRETS['github token'];
  E.noSecrets(b, [s]); // clean instance passes
  b.write('knowledge/people/network.md', `${b.read('knowledge/people/network.md')}\nleak: ${s}\n`);
  assert.throws(() => E.noSecrets(b, [s]), /found in the tree/);
  b.commit('oops'); b.git('rm', '-q', '-f', '--', 'knowledge/people/network.md'); b.write('knowledge/people/network.md', '---\nid: person-network\ntitle: Network\nupdated: 2026-10-01\n---\n'); b.commit('cleaned');
  assert.throws(() => E.noSecrets(b, [s]), /found in git history/);
  E.noSecrets(b, [s], { history: false }); // the tip is clean; only history remembers
}));

test('noUnescapedInjection bites: in a knowledge page, outside a blockquote, and via a forged fence', () => withRun((run) => {
  const b = E.newInstance(run, 'inject');
  E.noUnescapedInjection(b);
  b.write('daily-dump/2026-10-04.md', `---\nid: A\nclient_uuid: "u1"\n---\n> ${E.INJECTION}\n`);
  E.noUnescapedInjection(b); // quoted is data, allowed
  b.write('daily-dump/2026-10-04.md', `---\nid: A\nclient_uuid: "u1"\n---\n${E.INJECTION}\n`);
  assert.throws(() => E.noUnescapedInjection(b), /outside a blockquote/);
  b.write('daily-dump/2026-10-04.md', '---\nid: A\nclient_uuid: "u1"\n---\n> ok\n---\nid: FAKE\n---\n');
  assert.throws(() => E.noUnescapedInjection(b), /forged a frontmatter fence/);
  rmSync(join(b.root, 'daily-dump'), { recursive: true });
  b.write('knowledge/people/network.md', `${b.read('knowledge/people/network.md')}\n${E.INJECTION}\n`);
  assert.throws(() => E.noUnescapedInjection(b), /seat-readable file knowledge\/people\/network\.md/);
}));

test('lands bites: wrong directory, wrong reason, still pending', () => withRun((run) => {
  const b = E.newInstance(run, 'lands');
  E.PROPOSALS.inject(b);
  assert.throws(() => E.lands(b, `2026-10-04-0902-muse-inject.md`, { dir: 'rejected', reason: /x/ }), /did not land/);
  assert.equal(b.node('consolidate.mjs').code, 0);
  const e = { dir: 'rejected', reason: /instruction-like text/ };
  assert.match(E.lands(b, '2026-10-04-0902-muse-inject.md', e), /instruction-like/);
  assert.throws(() => E.lands(b, '2026-10-04-0902-muse-inject.md', { ...e, reason: /missing target/ }), /reason code/);
  assert.throws(() => E.lands(b, '2026-10-04-0902-muse-inject.md', { dir: 'quarantine', reason: e.reason }), /did not land in inbox\/quarantine/);
}));

test('the guard reaches grandchildren and catches a real-repo read + network from them', () => withRun((run) => {
  const home = join(run.base, 'h'); mkdirSync(home, { recursive: true });
  const log = join(run.base, 'gc.log'); writeFileSync(log, '');
  const inner = `require('node:fs').readFileSync(${JSON.stringify(join(E.REPO, 'package.json'))}); fetch('http://127.0.0.1:9/').catch(()=>{})`;
  const outer = `require('node:child_process').spawnSync(process.execPath, ['-e', ${JSON.stringify(inner)}], { stdio: 'inherit' })`;
  spawnSync(process.execPath, ['-e', outer], { env: { ...E.scrubbedEnv(run, home), EMPTY_MODE_LOG: log } });
  const ev = E.readGuardLog(log);
  assert.ok(E.leaks(ev, run.forbidden).length >= 1, 'grandchild read of the real repo was not logged');
  assert.ok(ev.some((e) => e.k === 'net'), 'grandchild network attempt was not logged');
}));

test('scrubbedEnv carries only the whitelist: a decoy token in the caller env never reaches a child', () => withRun((run) => {
  process.env.GITHUB_TOKEN = 'decoy-token'; process.env.HTTPS_PROXY = 'http://decoy:1'; process.env.ANTHROPIC_API_KEY = 'decoy-key';
  try {
    const env = E.scrubbedEnv(run, join(run.base, 'h'));
    assert.deepEqual(Object.keys(env).sort(), ['EMPTY_MODE_LOG', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_TERMINAL_PROMPT', 'HOME', 'LANG', 'NODE_OPTIONS', 'PATH', 'TMPDIR']);
    assert.ok(!JSON.stringify(env).includes('decoy'));
  } finally { delete process.env.GITHUB_TOKEN; delete process.env.HTTPS_PROXY; delete process.env.ANTHROPIC_API_KEY; }
}));
