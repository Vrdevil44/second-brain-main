// Tests for Phase 3D: `scripts/pending-sweep.mjs` — a thin READ-ONLY lister over
// core/staging/ledger.jsonl. Emits stale (past-TTL) pending/dangling items, each
// labeled "unconfirmed" (E2: pending items never serve as evidence). TTLs come from
// core.mjs POLICY (reused, never hardcoded). The script must never write: no ledger
// mutation, no new files, stdout only. Exit 0 always (usage errors exit 2).
// node --test test/pending-sweep.test.mjs — node builtins only; every test runs in
// a throwaway brain.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeBrain } from './helpers/fixture.mjs';

const NOW = '2026-10-13T18:00:00Z'; // 2026-10-13; BRAIN_NOW pins "today"
const sha = (s) => createHash('sha256').update(s).digest('hex');

// staged_at offsets are computed against 2026-10-13 (the BRAIN_NOW date).
const entry = (pid, state, staged_at, extra = {}) => JSON.stringify({
  pid, text: `Summary text for ${pid} — a one-line description of the pending item.`,
  ev: 'knowledge/topic-test.md#F-0001', conf: 'stated', class: 'general',
  key: `key-${pid}`, origin: 'F-0001', rel: [], recorded: '2026-10-01',
  valid_from: '2026-10-01', state, staged_at, escalated_at: null,
  reject_reason: null, core_id: null,
  history: [{ state, at: staged_at, note: 'staged' }],
  ...extra,
});

const LEDGER_ROWS = [
  // pending: stale at age >= 14d
  entry('P-fresh-pending', 'pending', '2026-10-13'),
  entry('P-pending-13d', 'pending', '2026-09-30'),   // 13d — not stale (boundary)
  entry('P-pending-14d', 'pending', '2026-09-29'),   // 14d — stale (boundary)
  entry('P-stale-pending', 'pending', '2026-09-20'), // 23d — stale
  entry('P-escalated-pending', 'pending', '2026-09-20', { escalated_at: '2026-10-05' }), // still unresolved — listed
  // dangling: stale at age >= 30d
  entry('P-fresh-dangling', 'dangling', '2026-10-13'),
  entry('P-dangling-29d', 'dangling', '2026-09-14'), // 29d — not stale (boundary)
  entry('P-dangling-30d', 'dangling', '2026-09-13'), // 30d — stale (boundary)
  // terminal states are never listed
  entry('P-confirmed', 'confirmed', '2026-09-01'),
  entry('P-rejected', 'rejected', '2026-09-01'),
  entry('P-promoted', 'promoted', '2026-09-01'),
];

const STALE = ['P-pending-14d', 'P-stale-pending', 'P-escalated-pending', 'P-dangling-30d'];
const NOT_STALE = ['P-fresh-pending', 'P-pending-13d', 'P-fresh-dangling', 'P-dangling-29d',
  'P-confirmed', 'P-rejected', 'P-promoted'];

function brain(t) {
  const b = makeBrain({ now: NOW });
  t.after(() => { delete process.env.BRAIN_ROOT; b.cleanup(); });
  b.write('core/staging/ledger.jsonl', LEDGER_ROWS.join('\n') + '\n');
  return b;
}

describe('pending-sweep (Phase 3D)', () => {
  test('lists exactly the stale items, each labeled unconfirmed', (t) => {
    const b = brain(t);
    const r = b.node('pending-sweep.mjs', []);
    assert.equal(r.code, 0, `exit 0, got ${r.code}: ${r.err}`);
    for (const pid of STALE) assert.match(r.out, new RegExp(pid), `${pid} listed`);
    for (const pid of NOT_STALE) assert.doesNotMatch(r.out, new RegExp(pid), `${pid} not listed`);
    // every listed item's line carries the E2 label
    const lines = r.out.split('\n').filter((l) => l.trim());
    const itemLines = lines.filter((l) => STALE.some((pid) => l.includes(pid)));
    assert.equal(itemLines.length, STALE.length, 'one line per stale item');
    for (const l of itemLines) assert.match(l, /unconfirmed/, `E2 label on: ${l}`);
  });

  test('read-only: ledger byte-identical and no new files after run', (t) => {
    const b = brain(t);
    const before = b.read('core/staging/ledger.jsonl');
    const beforeHash = sha(before);
    const statusBefore = b.git('status', '--short').out;
    const r = b.node('pending-sweep.mjs', []);
    assert.equal(r.code, 0);
    assert.equal(sha(b.read('core/staging/ledger.jsonl')), beforeHash, 'ledger untouched');
    assert.equal(b.git('status', '--short').out, statusBefore, 'no new/modified files');
  });

  test('--json emits valid JSON with unconfirmed label per item', (t) => {
    const b = brain(t);
    const r = b.node('pending-sweep.mjs', ['--json']);
    assert.equal(r.code, 0, `exit 0, got ${r.code}: ${r.err}`);
    const items = JSON.parse(r.out);
    assert.ok(Array.isArray(items), 'JSON array');
    assert.deepEqual(items.map((i) => i.pid).sort(), [...STALE].sort(), 'same stale set');
    for (const i of items) assert.equal(i.label, 'unconfirmed', `${i.pid} labeled`);
  });

  test('empty ledger: exit 0, no items', (t) => {
    const b = brain(t);
    b.write('core/staging/ledger.jsonl', '');
    const r = b.node('pending-sweep.mjs', []);
    assert.equal(r.code, 0);
    for (const pid of [...STALE, ...NOT_STALE]) assert.doesNotMatch(r.out, new RegExp(pid));
  });

  test('nothing stale: exit 0, nothing listed', (t) => {
    const b = brain(t);
    b.write('core/staging/ledger.jsonl', entry('P-only-fresh', 'pending', '2026-10-13') + '\n');
    const r = b.node('pending-sweep.mjs', []);
    assert.equal(r.code, 0);
    assert.doesNotMatch(r.out, /P-only-fresh/);
  });
});
