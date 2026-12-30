// Phase 6A ingestion ledger (scripts/ingestion-ledger.mjs, `brain ledger`). Node builtins only; throwaway fixture repos.
// Deterministic under BRAIN_NOW; the module is read-only, so the fixture is checked byte-for-byte before/after a read.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readIngestionLedger, findIngestionGaps } from '../scripts/ingestion-ledger.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = '2026-10-17T19:00:00Z'; // 12:00 in Vancouver, 2026-10-17 -> failed-sync window is 2026-10-11..2026-10-17
const SHA_A = 'a1b2c3d4e5f6' + '0'.repeat(52); // proposal row, 16 days old, file still in inbox/proposals/
const SHA_B = 'b1b2b3b4b5b6' + '1'.repeat(52); // proposal row, 16 days old, already cleared (no file)
const SHA_C = 'c1c2c3c4c5c6' + '2'.repeat(52); // proposal row from yesterday: too young to be stale
let saved;
before(() => { saved = process.env.BRAIN_NOW; process.env.BRAIN_NOW = NOW; });
after(() => { if (saved === undefined) delete process.env.BRAIN_NOW; else process.env.BRAIN_NOW = saved; });

const j = (o) => JSON.stringify(o);
const TICK_FULL = '## Tick 2026-10-16\n\n### Nudges (1)\n- x\n\n### Contradictions / challenges (0)\n- none\n\n### Stale (valid range ended, still active) (0)\n- none\n\n### Orphans (no edges) (2)\n- y\n\n### Self-critique\n- z\n';
const TICK_NO_SC = '## Tick 2026-10-12\n\n### Nudges (0)\n- none\n\n### Orphans (no edges) (0)\n- none\n';

function fixture(t, { syncLog = true, proposals = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'brain-6a-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const w = (rel, c) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), c); };
  w('.brain/process-intake-log.jsonl', [
    j({ schema_version: 1, date: '2026-10-01', raw_sha256: SHA_A, outcome: 'proposal', note: 'old, uncleared' }),
    j({ date: '2026-10-01', raw_sha256: SHA_B, outcome: 'proposal', note: 'old, cleared' }),
    'this is not json',
    j({ date: '2026-10-16', raw_sha256: SHA_C, outcome: 'proposal', note: 'young' }),
    j({ date: '2026-10-16', raw_sha256: 'd'.repeat(64), outcome: 'rejected', note: 'secret' }),
    j({ date: '2026-10-16', raw_sha256: 'e'.repeat(64), outcome: 'noop', note: 'dup' }),
    j({ date: '2026-10-16', raw_sha256: 'f'.repeat(64), outcome: 'already-processed' }),
    j({ date: '2026-10-16', raw_sha256: '9'.repeat(64), outcome: 'held', note: 'attachment' }),
    j({ date: '2026-10-16', raw_sha256: '8'.repeat(64), note: 'outcome missing -> corrupt' }),
    '',
  ].join('\n'));
  if (syncLog) w('.brain/sync-log.jsonl', [
    j({ schema_version: 1, at: '2026-10-16T20:00:00.000Z', status: 'ok', step: 'sync', reason: null }),
    j({ schema_version: 1, at: '2026-10-15T20:00:00.000Z', status: 'failed', step: 'push', reason: 'in window' }),
    j({ schema_version: 1, at: '2026-10-05T20:00:00.000Z', status: 'failed', step: 'push', reason: 'outside window' }),
    j({ schema_version: 1, at: 'not-a-date', status: 'failed', step: 'push', reason: 'bad timestamp: skipped, never throws' }),
    j({ schema_version: 9, at: '2026-10-16T21:00:00.000Z', status: 'ok', step: 'sync', reason: 'newer schema: read, not corrupt' }),
    j({ at: '2026-10-16T22:00:00.000Z', step: 'sync' }), // status missing -> corrupt
  ].join('\n') + '\n');
  w('.brain/tick-log/2026-10-16.md', TICK_FULL);
  w('.brain/tick-log/2026-10-12.md', TICK_NO_SC);
  w('.brain/reflexion-notes.md', 'note one\n\nnot even a structured line }{\n   \nnote three\n');
  if (proposals) {
    w('inbox/proposals/README.md', 'readme\n');
    w(`inbox/proposals/2026-10-01-muse-${SHA_A.slice(0, 12)}-thing.md`, 'x\n');
  }
  return root;
}
const snapshot = (root) => {
  const h = createHash('sha256');
  const walk = (d) => { for (const f of readdirSync(d).sort()) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else h.update(`${p}\0${readFileSync(p)}\n`); } };
  walk(root);
  return h.digest('hex');
};
const cli = (root, args) => spawnSync(process.execPath, [join(REPO, 'scripts', 'brain.mjs'), 'ledger', ...args], { encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root, BRAIN_NOW: NOW } });
const kinds = (gaps) => gaps.map((g) => g.kind).sort();

describe('readIngestionLedger', () => {
  test('per-outcome counts, corrupt lines, reflexion notes, tick section flags', (t) => {
    const root = fixture(t);
    const before0 = snapshot(root);
    const l = readIngestionLedger(root, process.env);
    assert.equal(snapshot(root), before0, 'read-only: fixture unchanged');
    const count = (o) => l.intake.filter((r) => r.outcome === o).length;
    assert.deepEqual(['proposal', 'rejected', 'noop', 'already-processed', 'held'].map(count), [3, 1, 1, 1, 1]);
    assert.equal(l.intake.length, 7);
    assert.equal(l.corruptLines, 3); // 1 bad JSON + 1 missing outcome (intake) + 1 missing status (sync)
    assert.equal(l.syncs.length, 5); // schema_version 9 row is read, not corrupt
    assert.equal(l.reflexionNotes, 3); // non-empty lines only, malformed counted
    assert.deepEqual(Object.keys(l).sort(), ['corruptLines', 'intake', 'reflexionNotes', 'syncs', 'ticks']);
    assert.deepEqual(l.intake[0], { date: '2026-10-01', raw_sha256: SHA_A, outcome: 'proposal', note: 'old, uncleared' });
    assert.deepEqual(l.syncs[1], { at: '2026-10-15T20:00:00.000Z', status: 'failed', step: 'push', reason: 'in window' });
    const tick = (d) => l.ticks.find((x) => x.date === d).sections;
    assert.deepEqual(tick('2026-10-16'), { nudges: true, contradictions: true, stale: true, orphans: true, selfCritique: true });
    assert.deepEqual(tick('2026-10-12'), { nudges: true, contradictions: false, stale: false, orphans: true, selfCritique: false });
  });

  test('sub-case: sync-log ABSENT is not corruption (and not a throw)', (t) => {
    const root = fixture(t, { syncLog: false });
    const l = readIngestionLedger(root, process.env);
    assert.deepEqual(l.syncs, []);
    assert.equal(l.corruptLines, 2); // intake only; the absent sync-log adds nothing
  });

  test('missing reflexion notes / intake log / tick dir read as empty', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'brain-6a-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.brain'));
    assert.deepEqual(readIngestionLedger(root, process.env), { intake: [], syncs: [], ticks: [], reflexionNotes: 0, corruptLines: 0 });
  });

  test('an unreadable log (a directory in its place) yields an empty section + corrupt count, no throw', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'brain-6a-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, '.brain', 'sync-log.jsonl'), { recursive: true });
    const l = readIngestionLedger(root, process.env);
    assert.deepEqual(l.syncs, []);
    assert.equal(l.corruptLines, 1);
  });
});

describe('findIngestionGaps', () => {
  test('all four gap kinds fire exactly on the fixture', (t) => {
    const root = fixture(t);
    const gaps = findIngestionGaps(readIngestionLedger(root, process.env), process.env);
    assert.deepEqual(kinds(gaps), ['failed-syncs', 'intake-no-sync', 'intake-no-tick', 'proposed-never-cleared']);
    const by = (k) => gaps.find((g) => g.kind === k);
    assert.equal(by('intake-no-sync').date, '2026-10-01');
    assert.equal(by('intake-no-tick').date, '2026-10-01');
    assert.equal(by('failed-syncs').date, '2026-10-15'); // 10-05 is outside the window; bad timestamp skipped
    assert.match(by('failed-syncs').detail, /in window/);
    assert.equal(by('proposed-never-cleared').date, '2026-10-01');
    assert.match(by('proposed-never-cleared').detail, new RegExp(SHA_A.slice(0, 12)));
    assert.ok(!gaps.some((g) => g.detail.includes(SHA_C.slice(0, 12)) || g.detail.includes(SHA_B.slice(0, 12))));
    for (const g of gaps) assert.deepEqual(Object.keys(g).sort(), ['date', 'detail', 'kind']);
  });

  test('sync window: day 7 back is in, day 8 back is out, and BRAIN_NOW unparseable falls open to the wall clock', () => {
    const mk = (at) => ({ intake: [], ticks: [], reflexionNotes: 0, corruptLines: 0, syncs: [{ at, status: 'failed', step: 's', reason: 'r' }], root: '/nonexistent' });
    const env = { BRAIN_NOW: NOW };
    assert.equal(findIngestionGaps(mk('2026-10-11T20:00:00Z'), env).length, 1); // 6 days back = trailing 7th day
    assert.equal(findIngestionGaps(mk('2026-10-10T20:00:00Z'), env).length, 0); // 7 days back = day 8
    assert.equal(findIngestionGaps(mk('2026-10-18T20:00:00Z'), env).length, 0); // future: not "last 7 days"
    assert.equal(findIngestionGaps(mk(new Date().toISOString()), { BRAIN_NOW: 'garbage' }).length, 1);
    // 2026-10-18T03:00Z is still 10-17 in Vancouver (PDT, UTC-7)
    assert.equal(findIngestionGaps(mk('2026-10-18T03:00:00Z'), env)[0].date, '2026-10-17');
  });

  test('sub-case: sync-log ABSENT -> every intake day lacks a sync, no failed-syncs, corruption not inflated', (t) => {
    const root = fixture(t, { syncLog: false });
    const l = readIngestionLedger(root, process.env);
    const gaps = findIngestionGaps(l, process.env);
    assert.deepEqual(gaps.filter((g) => g.kind === 'intake-no-sync').map((g) => g.date), ['2026-10-01', '2026-10-16']);
    assert.ok(!gaps.some((g) => g.kind === 'failed-syncs'));
  });

  test('proposals dir unreadable -> proposed-never-cleared-unknown (fail closed); empty dir -> clean; collisions -> one gap listing all', (t) => {
    const missing = fixture(t, { proposals: false });
    const g1 = findIngestionGaps(readIngestionLedger(missing, process.env), process.env);
    const unk = g1.filter((g) => g.kind === 'proposed-never-cleared-unknown');
    assert.equal(unk.length, 1);
    assert.match(unk[0].detail, /ENOENT/);
    assert.ok(!g1.some((g) => g.kind === 'proposed-never-cleared'));

    const empty = fixture(t, { proposals: false });
    mkdirSync(join(empty, 'inbox', 'proposals'), { recursive: true });
    assert.deepEqual(kinds(findIngestionGaps(readIngestionLedger(empty, process.env), process.env)).filter((k) => k.startsWith('proposed')), []);

    const dup = fixture(t);
    writeFileSync(join(dup, 'inbox', 'proposals', `other-${SHA_A.slice(0, 12)}.md`), 'y\n');
    const g3 = findIngestionGaps(readIngestionLedger(dup, process.env), process.env).filter((g) => g.kind === 'proposed-never-cleared');
    assert.equal(g3.length, 1);
    assert.match(g3[0].detail, /2026-10-01-muse-.*other-/);
  });
});

describe('brain ledger CLI', () => {
  test('--json and text render the same day summary; exit 0 despite corrupt lines', (t) => {
    const root = fixture(t);
    const before0 = snapshot(root);
    const js = cli(root, ['--json']);
    const tx = cli(root, []);
    assert.equal(js.status, 0, js.stderr);
    assert.equal(tx.status, 0, tx.stderr);
    assert.equal(snapshot(root), before0, 'CLI never writes');
    const r = JSON.parse(js.stdout);
    assert.equal(r.corruptLines, 3);
    assert.equal(r.reflexionNotes, 3);
    assert.match(js.stderr, /newer schema_version/);
    const day = (d) => r.days.find((x) => x.date === d);
    assert.deepEqual(day('2026-10-16').intake.byOutcome, { proposal: 1, rejected: 1, noop: 1, 'already-processed': 1, held: 1 });
    assert.equal(day('2026-10-16').tick.present, true);
    assert.equal(day('2026-10-12').tick.sections.includes('selfCritique'), false);
    const line = (d) => tx.stdout.split('\n').find((l) => l.startsWith(`${d}  `));
    assert.equal(line('2026-10-16'), '2026-10-16  intake: proposal=1 rejected=1 noop=1 already-processed=1 held=1 | sync: ok=2 | tick: yes (nudges, contradictions, stale, orphans, selfCritique)');
    assert.equal(line('2026-10-12'), '2026-10-12  intake: none | sync: none | tick: yes (nudges, orphans)');
    assert.equal(line('2026-10-01'), '2026-10-01  intake: proposal=2 | sync: none | tick: no');
    assert.equal(r.days.length, tx.stdout.split('\n').filter((l) => /^\d{4}-\d{2}-\d{2}  intake:/.test(l)).length);
    for (const g of r.gaps) assert.ok(tx.stdout.includes(`${g.kind} ${g.date ?? '-'} :: ${g.detail}`));
  });

  test('usage error exits 2; missing .brain/ exits 1', (t) => {
    const root = fixture(t);
    assert.equal(cli(root, ['bogus']).status, 2);
    const bare = mkdtempSync(join(tmpdir(), 'brain-6a-'));
    t.after(() => rmSync(bare, { recursive: true, force: true }));
    assert.equal(cli(bare, []).status, 1);
  });
});

describe('read-only attestation', () => {
  test('module source has no write/import primitives, network, or key strings', () => {
    const src = readFileSync(join(REPO, 'scripts', 'ingestion-ledger.mjs'), 'utf8').replace(/\r\n/g, '\n');
    assert.ok(src.startsWith('// ingestion-ledger.mjs — P6-T2 (6A). LOCAL-ONLY: intake/sync/tick operational data shown here, never sent to portal/ or any model/API sink.\n'));
    for (const bad of ['writeFile', 'appendFile', 'writeFileSync', 'appendFileSync', 'mkdir', 'rename', 'copyFile', 'createWriteStream', 'fetch(', 'node:http', 'node:https', 'API_KEY', 'ANTHROPIC', 'GEMINI']) assert.ok(!src.includes(bad), `forbidden token: ${bad}`);
  });
});
