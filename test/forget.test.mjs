// Tests for scripts/forget.mjs (acceptance 24). Everything runs in a throwaway brain from test/helpers/fixture.mjs.
// node --test test/forget.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeBrain } from './helpers/fixture.mjs';

const TEXT = 'synthetic: plans to buy a red boat in spring';
const QUOTE = 'saving for the red boat';
const LINE = `[F-0010] recorded:2026-10-02 valid:2026-10-02..none status:active | ${TEXT} | src:owner conf:stated key:boat-plan ev:fixture-chat "${QUOTE}" legacy:true`;
const PEER = '[F-0011] recorded:2026-10-02 valid:2026-10-02..none status:active contests:F-0012 | synthetic: plans stay on dry land | src:muse conf:observed key:boat-plan ev:fixture-chat';
const SIDE = '[F-0012] recorded:2026-10-02 valid:2026-10-02..none status:active contests:F-0011 | synthetic: wants a yacht not a boat | src:muse conf:observed key:boat-plan ev:fixture-chat';

// a brain holding the fact plus every kind of copy of it
function setup(t, { dispute = false } = {}) {
  const b = makeBrain();
  t.after(b.cleanup);
  b.write('knowledge/topic-money.md', b.read('knowledge/topic-money.md').trimEnd() + `\n${LINE}\n${dispute ? `${PEER}\n${SIDE}\n` : ''}`);
  b.write('.brain/next-id', 'F-0020\n');
  b.write('inbox/processed/2026-10-02-0900-muse-boat.md', `---\ntarget: topic-money\n---\n\nrecorded:2026-10-02 valid:2026-10-02..none status:active | ${TEXT} | src:muse conf:observed key:boat-plan ev:fixture-chat\nMERGED: F-0010\n`);
  b.write('daily-dump/2026-10-02.md', `---\nid: 01\n---\n> ${TEXT}\n`);
  b.write('core/hot.md', `# hot\n\n- ${TEXT}\n- unrelated line\n`);
  b.reindexTree();
  b.commit('fact + copies');
  assert.equal(b.node('search.mjs', ['--reindex', '--full']).code, 0);
  return b;
}
const forget = (b, args) => b.node('forget.mjs', args);
const dbBytes = (b) => readFileSync(join(b.root, '.brain', 'brain.db')).toString('utf8');

describe('dry-run (default)', () => {
  test('writes nothing and reports what would change and what would remain', (t) => {
    const b = setup(t);
    const before = b.git('status', '--porcelain').out;
    const dbBefore = dbBytes(b);
    const r = forget(b, ['F-0010']);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /dry-run, nothing written/);
    assert.match(r.out, /would redact: inbox\/processed\//);
    assert.match(r.out, /OWNER ACTION: core\/hot\.md/);
    assert.match(r.out, /immutable raw history: daily-dump\/2026-10-02\.md/);
    assert.match(r.out, /git history: \d+ commit\(s\) still contain the original text/);
    assert.equal(b.git('status', '--porcelain').out, before);
    assert.equal(dbBytes(b), dbBefore);
    assert.ok(b.read('knowledge/topic-money.md').includes(TEXT));
  });
  test('--dry-run is accepted explicitly; --json is parseable and flags history residue', (t) => {
    const b = setup(t);
    const r = forget(b, ['F-0010', '--dry-run', '--json']);
    const j = JSON.parse(r.out);
    assert.equal(j.applied, false);
    assert.equal(j.residue.gitHistoryRetains, true);
    assert.ok(j.residue.files.some((f) => f.file === 'daily-dump/2026-10-02.md'));
    assert.ok(b.read('knowledge/topic-money.md').includes(TEXT));
  });
});

describe('--apply', () => {
  test('tombstones the fact: text, key, ev and stated-conf are scrubbed, doctor stays green', (t) => {
    const b = setup(t);
    const r = forget(b, ['F-0010', '--apply']);
    assert.equal(r.code, 0, r.all);
    const page = b.read('knowledge/topic-money.md');
    const line = page.split('\n').find((l) => l.startsWith('[F-0010]'));
    assert.ok(line, 'the F-ID line is superseded, never deleted');
    assert.match(line, /status:superseded superseded_by:F-0010 \| \[forgotten 2026-10-04\] \| src:owner conf:observed key:forgotten-f-0010 ev:—$/);
    assert.ok(!page.includes(TEXT) && !page.includes(QUOTE) && !page.includes('boat-plan'));
    assert.match(page, /updated: 2026-10-04/);
    const d = b.node('brain.mjs', ['doctor', '--json']);
    const errors = JSON.parse(d.out).findings.filter((f) => f.level === 'error');
    assert.deepEqual(errors, [], d.out);
  });
  test('FTS index: no hit for the text (even with --all) and the db bytes no longer hold it', (t) => {
    const b = setup(t);
    assert.match(b.node('search.mjs', ['red boat spring', '--tier', 'fts']).out, /F-0010 \[active\]/); // sanity: it was findable
    assert.equal(forget(b, ['F-0010', '--apply', '--include-core']).code, 0); // hot.md also holds the sentence
    const s = b.node('search.mjs', ['red boat spring', '--tier', 'fts', '--all']);
    assert.match(s.out, /Unrecorded/);
    assert.ok(!dbBytes(b).toLowerCase().includes('red boat'));
  });
  test('INDEX.md quotes core/ summaries: it is regenerated, stays fresh, and no longer holds the text', (t) => {
    const b = setup(t);
    assert.ok(b.read('INDEX.md').includes(TEXT), 'precondition: the index quotes hot.md');
    const r = forget(b, ['F-0010', '--apply', '--include-core']);
    assert.match(r.out, /INDEX\.md: regenerated, text absent/);
    assert.ok(!b.read('INDEX.md').includes(TEXT));
    assert.equal(b.node('build-index.mjs', ['--check']).code, 0);
  });
  test('inbox/processed copy is redacted; the daily-dump copy is left alone and reported', (t) => {
    const b = setup(t);
    const r = forget(b, ['F-0010', '--apply']);
    const proc = b.read('inbox/processed/2026-10-02-0900-muse-boat.md');
    assert.ok(!proc.includes(TEXT) && !proc.includes('F-0010'));
    assert.match(proc, /\[forgotten\]/);
    assert.ok(b.read('daily-dump/2026-10-02.md').includes(TEXT));
    assert.match(r.out, /RESIDUE[\s\S]*daily-dump\/2026-10-02\.md/);
    assert.match(r.out, /True purge \(git filter-repo \+ force-push\) is owner-ordered only/);
  });
  test('core/ is red tier: untouched without --include-core (owner action reported)', (t) => {
    const b = setup(t);
    const r = forget(b, ['F-0010', '--apply']);
    assert.ok(b.read('core/hot.md').includes(TEXT));
    assert.match(r.out, /OWNER ACTION: core\/hot\.md lines 3/);
  });
  test('--include-core redacts the matching hot.md line and nothing else', (t) => {
    const b = setup(t);
    const r = forget(b, ['F-0010', '--apply', '--include-core']);
    assert.equal(r.code, 0, r.all);
    const hot = b.read('core/hot.md');
    assert.ok(!hot.includes(TEXT) && hot.includes('unrelated line'));
    assert.match(r.out, /redacted \(core, --include-core\): core\/hot\.md/);
  });
  test('git history keeps the text (documented), and the tree is the only thing that changed', (t) => {
    const b = setup(t);
    forget(b, ['F-0010', '--apply', '--include-core']);
    assert.ok(b.git('log', '--all', '-S', TEXT, '--format=%h').out.length > 0);
    assert.ok(b.git('status', '--porcelain').out.length > 0, 'forget never commits');
  });
  test('idempotent: a second apply is a no-op on the page and still exits 0', (t) => {
    const b = setup(t);
    forget(b, ['F-0010', '--apply']);
    const once = b.read('knowledge/topic-money.md');
    const r = forget(b, ['F-0010', '--apply']);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /already a tombstone/);
    assert.equal(b.read('knowledge/topic-money.md'), once);
  });
  test('a contested fact: the dispute peer drops its now one-way link, doctor stays green', (t) => {
    const b = setup(t, { dispute: true });
    // forget F-0011; its peer F-0012 pointed back at it
    assert.equal(forget(b, ['F-0011', '--apply']).code, 0);
    const page = b.read('knowledge/topic-money.md');
    assert.ok(!/\[F-0012\][^\n]*contests:F-0011/.test(page));
    assert.ok(page.includes('synthetic: wants a yacht not a boat'), 'the peer fact itself is not forgotten');
    const errors = JSON.parse(b.node('brain.mjs', ['doctor', '--json']).out).findings.filter((f) => f.level === 'error');
    assert.deepEqual(errors, []);
  });
});

describe('errors', () => {
  test('unknown id exits 1, bad usage exits 2, nothing written', (t) => {
    const b = setup(t);
    const before = b.git('status', '--porcelain').out;
    assert.equal(forget(b, ['F-9999', '--apply']).code, 1);
    assert.equal(forget(b, []).code, 2);
    assert.equal(forget(b, ['10']).code, 2);
    assert.equal(forget(b, ['F-0010', '--nuke']).code, 2);
    assert.equal(forget(b, ['F-0010', '--apply', '--dry-run']).code, 2);
    assert.equal(b.git('status', '--porcelain').out, before);
    assert.equal(forget(b, ['--help']).code, 0);
  });
});
