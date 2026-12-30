// One concurrent writer for test/concurrency.test.mjs. Runs as its own process in its own clone of the shared bare origin.
// argv: role clone count     role = muse | claude | automation
// Prints one JSON line on exit: {role, ok, proposed, pushRetries, mergeRetries, gaveUp, errors[]}.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [role, clone, countArg] = process.argv.slice(2);
const count = Number(countArg);
const SCRIPT = (n) => join(clone, 'scripts', n);
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', BRAIN_ROOT: clone, BRAIN_NOW: process.env.BRAIN_NOW };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const git = (...a) => spawnSync('git', ['-c', `user.name=${role}`, '-c', `user.email=${role}@local`, ...a], { cwd: clone, encoding: 'utf8', env: ENV });
const brain = (...a) => spawnSync(process.execPath, [SCRIPT('brain.mjs'), ...a], { cwd: clone, encoding: 'utf8', env: ENV });
const res = { role, ok: true, proposed: 0, pushRetries: 0, mergeRetries: 0, gaveUp: 0, errors: [] };
const fail = (m) => { res.ok = false; res.errors.push(m); };
const pendingInbox = () => (existsSync(join(clone, 'inbox')) ? readdirSync(join(clone, 'inbox')).filter((n) => /^\d{4}-.*\.md$/.test(n)) : []);

// same shape as the capture workflow's push step: pull --rebase, push, retry with backoff
function pushWithRetry(dest) {
  for (let attempt = 1; attempt <= 8; attempt++) {
    const pull = git('pull', '--rebase', '-q', 'origin', 'master');
    if (pull.status !== 0) { git('rebase', '--abort'); res.pushRetries++; sleep(40 * attempt); continue; }
    if (git('push', '-q', 'origin', dest).status === 0) return true;
    res.pushRetries++; sleep(40 * attempt);
  }
  res.gaveUp++; fail(`push gave up after 8 attempts (${dest})`);
  return false;
}

function propose(i) {
  const slug = `probe-${role}-${i}`;
  const r = brain('propose', '--target', 'topic-money', '--src', role, '--slug', slug, '--conf', 'observed', '--key', slug,
    '--ev', `concurrency-test-${role}`, '--fact', `synthetic: concurrency probe from ${role} number ${i} token ${role.toUpperCase()}${i}ZQ`);
  if (r.status !== 0) { fail(`propose ${i} exit ${r.status}: ${(r.stderr || '').split('\n')[0]}`); return false; }
  res.proposed++;
  return true;
}

if (role === 'muse' || role === 'claude') {
  // Claude may only write branch claude/<date> and reach main through a PR; the PR merge is modelled as a fast-forward push of that branch.
  const branch = role === 'claude' ? 'claude/2026-10-04' : null;
  if (branch) git('checkout', '-q', '-b', branch);
  for (let i = 1; i <= count; i++) {
    if (!propose(i)) continue;
    git('add', '-A', 'inbox');
    if (git('commit', '-q', '-m', `${role}: proposal ${i}`).status !== 0) { fail(`commit ${i} failed`); continue; }
    if (branch) { git('push', '-q', '-f', 'origin', branch); pushWithRetry(`HEAD:master`); } else pushWithRetry('HEAD:master');
    sleep(20);
  }
} else if (role === 'automation') {
  // keep draining like the nightly cron would, until the harness says the writers are done (a file in the clone's parent), then drain fully
  const doneFlag = join(clone, '..', 'writers-done');
  let idle = 0;
  for (let round = 0; round < 400; round++) {
    const writersDone = existsSync(doneFlag);
    const r = brain('merge', '--push');
    if (r.status === 3) { res.mergeRetries++; sleep(60); continue; }              // lock held: wait, never fail
    if (r.status !== 0) {
      const msg = (r.stderr || r.stdout || '').split('\n').find(Boolean) || '';
      // a rejected push resets to the pre-merge state; the proposals are still in inbox/, so the next round redoes them
      if (/push rejected|git pull --rebase failed|not clean/.test(msg)) { res.mergeRetries++; sleep(60); continue; }
      fail(`merge exit ${r.status}: ${msg}`); break;
    }
    if (/nothing to merge/.test(r.stdout)) { if (writersDone && !pendingInbox().length) { if (++idle >= 2) break; } sleep(80); } else idle = 0;
  }
}
console.log(JSON.stringify(res));
