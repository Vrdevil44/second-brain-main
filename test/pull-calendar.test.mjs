// Tests for scripts/pull-calendar.mjs. node --test test/pull-calendar.test.mjs
// Fixtures only (fake secret substituted at runtime). BRAIN_NOW=2026-10-04 -> default window 2026-09-27..2026-11-03.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(REPO, 'scripts', 'pull-calendar.mjs');
const FIX = join(REPO, 'test', 'fixtures', 'pull-calendar');
const TOKEN = `ghp_${'a'.repeat(30)}`;
const NOW = '2026-10-04T20:00:00Z';

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'pullc-'));
  const fx = join(root, '_fixtures'); mkdirSync(fx);
  for (const f of readdirSync(FIX)) writeFileSync(join(fx, f), readFileSync(join(FIX, f), 'utf8').replaceAll('{{FAKE_GHP_TOKEN}}', TOKEN));
  return { root, fx };
}
const run = (root, args, env = {}) => spawnSync('node', [SCRIPT, ...args], { env: { ...process.env, BRAIN_ROOT: root, BRAIN_NOW: NOW, ...env }, encoding: 'utf8' });
const apply = (s, extra = []) => { const r = run(s.root, ['--fixture', s.fx, '--apply', '--json', ...extra]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout); };
const files = (root, sub = 'inbox') => (existsSync(join(root, sub)) ? readdirSync(join(root, sub)).filter((f) => f.endsWith('.md')).sort() : []);
const tree = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? tree(join(dir, d.name)) : [join(dir, d.name)]));
const read = (s, n) => readFileSync(join(s.root, 'inbox', files(s.root).find((f) => f.includes(n))), 'utf8');

describe('pull-calendar', () => {
  test('dry-run default writes nothing; default window is -7d..+30d', () => {
    const s = sandbox();
    const r = run(s.root, ['--fixture', s.fx, '--json']);
    assert.equal(r.status, 0, r.stderr);
    const rep = JSON.parse(r.stdout);
    assert.equal(rep.mode, 'dry-run');
    assert.deepEqual([rep.since, rep.until], ['2026-09-27', '2026-11-03']);
    assert.equal(rep.imported.length, 2);
    assert.deepEqual(files(s.root), []);
    assert.ok(!existsSync(join(s.root, '.brain', 'pull-calendar-seen.json')));
  });

  test('--since/--until window', () => {
    const s = sandbox();
    const rep = apply(s, ['--since', '2026-10-05', '--until', '2026-10-09']);
    assert.deepEqual(rep.imported.map((i) => i.id), ['evt0001meeting']);
    assert.equal(rep.filtered_window, 2);
    assert.equal(run(s.root, ['--since', '2026-10-09', '--until', '2026-10-01', '--fixture', s.fx]).status, 2);
  });

  test('proposal format: attendee + outcome slots, fact-v1, merges with brain.mjs', () => {
    const s = sandbox();
    apply(s);
    const txt = read(s, 'evt0001meeting');
    assert.match(txt, /^---\ntarget: proj-second-brain\n---\n\nrecorded:2026-10-04 valid:2026-10-06\.\.none status:active \| Calendar event "Camp network sync" on 2026-10-06 10:00 PT; where: Zoom; attendees: Alex Chen, sam\.k@example\.com; outcome: pending\. \| src:muse conf:observed key:calendar-evt0001meeting ev:calendar:evt0001meeting\n$/);
    assert.ok(!txt.includes('self@example.com'), 'self is not listed as an attendee');
    for (const d of ['knowledge', 'schema', 'core']) cpSync(join(REPO, d), join(s.root, d), { recursive: true });
    mkdirSync(join(s.root, '.brain'), { recursive: true });
    for (const f of ['next-id', 'next-media-id']) cpSync(join(REPO, '.brain', f), join(s.root, '.brain', f));
    spawnSync('git', ['init', '-q'], { cwd: s.root });
    spawnSync('git', ['add', '-A'], { cwd: s.root });
    spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'i'], { cwd: s.root });
    const m = spawnSync('node', [join(REPO, 'scripts', 'brain.mjs'), 'merge', '--dry-run'], { env: { ...process.env, BRAIN_ROOT: s.root }, encoding: 'utf8' });
    assert.match(m.stdout, /merged 2 · rejected 0/, m.stdout + m.stderr);
  });

  test('past events get an "unrecorded" outcome slot', () => {
    const s = sandbox();
    apply(s, ['--since', '2026-10-01']);
    assert.match(read(s, 'evt0001meeting'), /outcome: pending/);
    const s2 = sandbox();
    const e = JSON.parse(readFileSync(join(s2.fx, 'e1-meeting.json'), 'utf8'));
    e.start.dateTime = '2026-10-01T17:00:00Z';
    writeFileSync(join(s2.fx, 'e1-meeting.json'), JSON.stringify(e));
    apply(s2);
    assert.match(read(s2, 'evt0001meeting'), /outcome: unrecorded \(add what was decided\)/);
  });

  test('privacy: private event is title + date only — no attendees, emails, times, location, description', () => {
    const s = sandbox();
    apply(s);
    const txt = read(s, 'evt0002private');
    assert.match(txt, /\| Private calendar event "Therapy" on 2026-10-02\. \|/);
    for (const leak of ['therapist@clinic.example', 'Dr T', '123 Main St', 'bring notes', 'attendees', 'PT']) assert.ok(!txt.includes(leak), `leaked ${leak}`);
  });

  test('dedupe: rerun writes zero new files; seen store holds event ids', () => {
    const s = sandbox();
    apply(s);
    const before = tree(s.root).sort().map((f) => [f, readFileSync(f, 'utf8')]);
    const again = apply(s);
    assert.equal(again.imported.length + again.quarantined.length, 0);
    assert.equal(again.skipped_seen, 3);
    assert.deepEqual(tree(s.root).sort().map((f) => [f, readFileSync(f, 'utf8')]), before);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(s.root, '.brain', 'pull-calendar-seen.json'), 'utf8')).ids), ['evt0001meeting', 'evt0002private', 'evt0003secret']);
  });

  test('secret redaction: event with a token in its description is quarantined, never written', () => {
    const s = sandbox();
    const rep = apply(s);
    assert.deepEqual(rep.quarantined.map((q) => [q.id, q.reason]), [['evt0003secret', 'github token']]);
    assert.equal(files(s.root, 'inbox/quarantine').length, 1);
    for (const f of tree(s.root).filter((x) => !x.includes('_fixtures'))) {
      const body = readFileSync(f, 'utf8');
      assert.ok(!body.includes(TOKEN), `${f} leaked the token`);
      assert.ok(!body.includes('Infra handoff'), `${f} carries quarantined content`);
    }
  });

  test('cancelled events are skipped and not marked seen', () => {
    const s = sandbox();
    const f = join(s.fx, 'e1-meeting.json');
    writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, 'utf8')), status: 'cancelled' }));
    const rep = apply(s);
    assert.equal(rep.skipped_cancelled, 1);
    assert.ok(!('evt0001meeting' in JSON.parse(readFileSync(join(s.root, '.brain', 'pull-calendar-seen.json'), 'utf8')).ids));
  });

  test('no token anywhere: clear auth error, nothing written', () => {
    const s = sandbox();
    const r = run(s.root, ['--json'], { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs', GOOGLE_REFRESH_TOKEN_CALENDAR: '' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not authorized: run `node scripts\/pull-calendar\.mjs --auth`/);
    assert.deepEqual(files(s.root), []);
  });
});
