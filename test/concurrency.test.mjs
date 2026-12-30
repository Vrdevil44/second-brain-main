// Three-writer concurrency (Week 9): Muse + Claude + the merge automation hit one origin at the same time.
// Every actor is a separate process in its own clone of a shared bare origin; nothing touches the real repo.
// node --test test/concurrency.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeBrain, git, NOW, CLEAN_ENV } from './helpers/fixture.mjs';

const WRITER = join(dirname(fileURLToPath(import.meta.url)), 'helpers', 'writer.mjs');
const N = 6;

function runWriter(role, clone) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [WRITER, role, clone, String(N)], { env: { ...process.env, ...CLEAN_ENV, BRAIN_NOW: NOW } });
    let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => {
      try { resolve(JSON.parse(out.trim().split('\n').pop())); } catch { reject(new Error(`${role} writer died (exit ${code}): ${err || out}`)); }
    });
  });
}

describe('three writers, one origin', () => {
  test(`Muse + Claude + automation: ${N * 2} proposals, zero lost, zero duplicate IDs, zero push give-ups`, async (t) => {
    const b = makeBrain({ remote: true });
    t.after(b.cleanup);
    const museDir = b.clone('muse-clone');
    const claudeDir = b.clone('claude-clone');
    const autoDir = b.clone('auto-clone');
    // the harness flags "writers finished" so automation knows when to do its final drain
    const muse = runWriter('muse', museDir);
    const claude = runWriter('claude', claudeDir);
    const auto = runWriter('automation', autoDir);
    const writers = await Promise.all([muse, claude]);
    writeFileSync(join(b.base, 'writers-done'), 'x');
    const [rm, rc] = writers;
    const ra = await auto;

    for (const r of [rm, rc, ra]) assert.deepEqual(r.errors, [], `${r.role}: ${r.errors.join('; ')}`);
    assert.equal(rm.proposed, N); assert.equal(rc.proposed, N);
    assert.equal(rm.gaveUp + rc.gaveUp + ra.gaveUp, 0, 'zero push give-ups');
    console.log(`  push retries: muse ${rm.pushRetries}, claude ${rc.pushRetries}; automation merge retries ${ra.mergeRetries}`);

    // judge the result from a fresh clone of origin, the way a restored VM would see it
    const fresh = b.clone('verify');
    const pending = readdirSync(join(fresh, 'inbox')).filter((n) => /^\d{4}-.*\.md$/.test(n));
    assert.deepEqual(pending, [], 'nothing left unmerged in inbox/');
    const processed = readdirSync(join(fresh, 'inbox', 'processed')).filter((n) => /probe-/.test(n));
    assert.equal(processed.length, N * 2, 'every proposal was processed exactly once');
    for (const f of processed) assert.match(readFileSync(join(fresh, 'inbox', 'processed', f), 'utf8'), /\nMERGED: F-\d+/, `${f} merged, not rejected`);

    const page = readFileSync(join(fresh, 'knowledge', 'topic-money.md'), 'utf8');
    for (const who of ['MUSE', 'CLAUDE']) for (let i = 1; i <= N; i++) {
      const hits = page.split(`${who}${i}ZQ`).length - 1;
      assert.equal(hits, 1, `${who}${i} appears ${hits}x in topic-money.md`);
    }
    const ids = [...readFileSync(join(fresh, 'knowledge', 'topic-money.md'), 'utf8').matchAll(/^\[(F-\d+)\]/gm)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, 'no F-ID minted twice');
    assert.ok(!existsSync(join(autoDir, '.brain', 'merge.lock')), 'lock released');
    const doctor = spawnSync(process.execPath, [join(fresh, 'scripts', 'brain.mjs'), 'doctor', '--json'], { cwd: fresh, encoding: 'utf8', env: { ...process.env, ...CLEAN_ENV, BRAIN_ROOT: fresh, BRAIN_NOW: NOW } });
    const doc = JSON.parse(doctor.stdout);
    assert.deepEqual(doc.findings.filter((f) => f.level === 'error'), []);
    assert.equal(git(b.bare, 'rev-list', '--count', 'master').out, git(fresh, 'rev-list', '--count', 'HEAD').out);
  });
});

describe('merge lock', () => {
  test('two merges at once in one clone: exactly one runs, the other exits 3 and loses nothing', async (t) => {
    const b = makeBrain({ remote: true });
    t.after(b.cleanup);
    b.write('inbox/2026-10-04-0900-muse-lockprobe.md', '---\ntarget: topic-money\n---\n\nrecorded:2026-10-04 valid:2026-10-04..none status:active | synthetic: lock probe fact | src:muse conf:observed key:lock-probe ev:fixture\n');
    b.commit('proposal');
    b.git('push', '-q', 'origin', 'master');
    const first = b.spawn('brain.mjs', ['merge', '--push'], { BRAIN_TEST_HOLD_MS: '2500' }); // holds the lock after acquiring it
    await new Promise((r) => setTimeout(r, 1000));
    assert.ok(b.exists('.brain/merge.lock'), 'first merge holds the lock');
    const second = await b.spawn('brain.mjs', ['merge', '--push']);
    assert.equal(second.code, 3, second.all);
    assert.match(second.all, /merge lock held by pid/);
    const a = await first;
    assert.equal(a.code, 0, a.all);
    assert.ok(!b.exists('.brain/merge.lock'));
    assert.equal((b.read('knowledge/topic-money.md').match(/lock probe fact/g) || []).length, 1);
    assert.equal(b.git('status', '--porcelain').out, '');
  });
  test('a stale lock from a dead pid is taken over', (t) => {
    const b = makeBrain();
    t.after(b.cleanup);
    b.write('.brain/merge.lock', `999999 ${Date.now()}\n`);
    const r = b.node('brain.mjs', ['merge', '--dry-run']);
    assert.equal(r.code, 0, r.all);
    const live = b.node('brain.mjs', ['merge']);
    assert.equal(live.code, 0, live.all);
  });
});
