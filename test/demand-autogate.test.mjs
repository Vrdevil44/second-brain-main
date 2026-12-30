// Phase 5C auto-gate (scripts/demand-autogate.mjs + autoApproveDemand + `brain demands autogate|auto-approve`).
// Node builtins only; throwaway fixture brains. The REAL repo's core/ and knowledge/ trees are hash-guarded before/after.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { makeBrain, REPO } from './helpers/fixture.mjs';
import { tokenOf } from '../scripts/core.mjs';
import { addDemand, approveDemand, readDemands, validateDemand, autoApproveDemand, statementSha256 } from '../scripts/demands.mjs';
import { readAutogate, setAutogate, checkAutoApprove, DEFAULT_AUTOGATE_CEILING_USD } from '../scripts/demand-autogate.mjs';

const NOW = '2026-10-15T18:00:00Z';
const sha = (t) => createHash('sha256').update(t).digest('hex');
const treeHash = (dir) => {
  const h = createHash('sha256');
  const walk = (d) => { if (!existsSync(d)) return; for (const f of readdirSync(d).sort()) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else h.update(`${relative(REPO, p)}\0${readFileSync(p)}\n`); } };
  walk(dir);
  return h.digest('hex');
};
const GUARDED = ['core', 'knowledge'].map((d) => join(REPO, d));
let before0;
before(() => { before0 = GUARDED.map(treeHash); process.env.BRAIN_NOW = NOW; });
after(() => { assert.deepEqual(GUARDED.map(treeHash), before0, 'real repo core/ and knowledge/ must be untouched'); delete process.env.BRAIN_NOW; });

function brain(t) { const b = makeBrain({ now: NOW }); t.after(() => b.cleanup()); return b; }
const LOG = 'core/approvals/session-log.md';
let n = 0;
// append a governance line to the fixture session-log; returns {line, token}
function govLine(b, scope = 'demand-autogate') {
  const line = scope === 'demand-autogate'
    ? `APPROVAL 2026-10-15T17:00:00Z | scope:demand-autogate | session:s${++n} | said:"turn the gate on ${n}"`
    : `APPROVAL 2026-10-15T17:00:00Z | scope:demand-approve | ids:D-0001:sha256:${'a'.repeat(64)} | session:s${++n} | said:"ok ${n}"`;
  const prev = b.exists(LOG) ? b.read(LOG) : '## Recorded approvals\n\n';
  b.write(LOG, `${prev}${line}\n`);
  return { line, token: tokenOf(line) };
}
const enableGate = (b) => { const g = govLine(b); const r = setAutogate({ root: b.root, enabled: true, token: g.token }); assert.equal(r.ok, true); return g; };
const row = (i, o = {}) => ({
  id: `D-${String(i).padStart(4, '0')}`, kind: 'method', statement: `plain method ${i}`, rationale: 'r', ev: [], class: 'general', asks_him: false,
  budget_usd: 0.5, spent_usd: 0, status: 'proposed', source: 'max', created_at: '2026-10-01T00:00:00Z', history: [{ state: 'proposed', at: '2026-10-01T00:00:00Z', note: 'seeded' }], ...o,
});
const seed = (b, rows) => { b.write('core/demands.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); b.write('.brain/next-demand-id', `D-${String(rows.length + 1).padStart(4, '0')}\n`); return rows; };
const GOOD_EVAL = () => ({ pass: 38, total: 38, falseMemories: 0, failingIds: [] });
const ZERO = () => ({ est_usd: 0 });
const check = (b, demand, o = {}) => checkAutoApprove({ root: b.root, demand, rows: readDemands(b.root), validate: validateDemand, evalCheck: GOOD_EVAL, estimate: ZERO, ...o });
const spy = (fn) => { const f = (...a) => { f.calls++; return fn(...a); }; f.calls = 0; return f; };
const fileHash = (b, rel) => (b.exists(rel) ? sha(b.read(rel)) : 'absent');

describe('lock / readAutogate', () => {
  test('1. absent lock file -> enabled false', (t) => {
    const b = brain(t);
    assert.deepEqual(readAutogate(b.root), { enabled: false, valid: false, present: false });
  });
  test('2. corrupt JSON -> enabled false', (t) => {
    const b = brain(t);
    b.write('core/demand-autogate.lock.json', '{not json');
    assert.deepEqual(readAutogate(b.root), { enabled: false, valid: false, present: true });
  });
  test('3. wrong types / unknown keys / non-boolean enabled -> enabled false', (t) => {
    const b = brain(t);
    const iso = '2026-10-15T17:00:00Z', h = 'a'.repeat(64);
    for (const lock of [{ enabled: 'yes', version: '0.1.0', set_at: iso, set_by: h }, { enabled: true, version: '0.1.0', set_at: iso, set_by: h, extra: 1 }, { enabled: 1, version: '0.1.0' }, { enabled: true, version: 1, set_at: iso, set_by: h }]) {
      b.write('core/demand-autogate.lock.json', JSON.stringify(lock));
      const r = readAutogate(b.root);
      assert.equal(r.enabled, false); assert.equal(r.valid, false);
    }
  });
  test('4. hand-edited enabled lock with an unwitnessed set_by -> GATE_OFF', async (t) => {
    const b = brain(t);
    seed(b, [row(1)]);
    b.write('core/demand-autogate.lock.json', JSON.stringify({ enabled: true, version: '0.1.0', set_at: '2026-10-15T17:00:00Z', set_by: 'b'.repeat(64) }));
    assert.equal(readAutogate(b.root).enabled, false);
    const r = await check(b, readDemands(b.root)[0]);
    assert.equal(r.ok, false); assert.equal(r.code, 'GATE_OFF');
  });
});

describe('setAutogate', () => {
  test('5. enable without token -> GOVERNANCE_TOKEN_REQUIRED', (t) => {
    const b = brain(t);
    assert.equal(setAutogate({ root: b.root, enabled: true }).code, 'GOVERNANCE_TOKEN_REQUIRED');
    assert.equal(b.exists('core/demand-autogate.lock.json'), false);
  });
  test('6. a scope:demand-approve token -> TOKEN_SCOPE, nothing written', (t) => {
    const b = brain(t);
    const g = govLine(b, 'demand-approve');
    const r = setAutogate({ root: b.root, enabled: true, token: g.token });
    assert.equal(r.code, 'TOKEN_SCOPE');
    assert.equal(b.exists('core/demand-autogate.lock.json'), false);
    assert.equal(b.exists('.brain/demand-autogate-tokens-consumed.jsonl'), false);
  });
  test('7. token matching no line -> TOKEN_UNKNOWN', (t) => {
    const b = brain(t);
    govLine(b);
    assert.equal(setAutogate({ root: b.root, enabled: true, token: 'T-0000000000000000' }).code, 'TOKEN_UNKNOWN');
  });
  test('8. session-log missing -> SESSION_LOG_MISSING', (t) => {
    const b = brain(t);
    assert.equal(b.exists(LOG), false);
    assert.equal(setAutogate({ root: b.root, enabled: true, token: 'T-0000000000000000' }).code, 'SESSION_LOG_MISSING');
  });
  test('9. valid scope:demand-autogate token enables; lock shape + readAutogate', (t) => {
    const b = brain(t);
    const g = govLine(b);
    const r = setAutogate({ root: b.root, enabled: true, token: g.token });
    assert.deepEqual(r, { ok: true, enabled: true });
    const lock = JSON.parse(b.read('core/demand-autogate.lock.json'));
    assert.deepEqual(Object.keys(lock).sort(), ['enabled', 'set_at', 'set_by', 'version']);
    assert.equal(lock.enabled, true); assert.equal(lock.version, '0.1.0');
    assert.ok(!Number.isNaN(Date.parse(lock.set_at)));
    assert.equal(lock.set_by, sha(g.line.trim()));
    assert.equal(readAutogate(b.root).enabled, true);
    const c = JSON.parse(b.read('.brain/demand-autogate-tokens-consumed.jsonl').trim());
    assert.equal(c.token, lock.set_by); assert.equal(c.id, 'autogate'); assert.equal(c.scope, 'demand-autogate');
  });
  test('10. replaying the same governance token -> TOKEN_REPLAY', (t) => {
    const b = brain(t);
    const g = enableGate(b);
    assert.equal(setAutogate({ root: b.root, enabled: false }).ok, true);
    assert.equal(setAutogate({ root: b.root, enabled: true, token: g.token }).code, 'TOKEN_REPLAY');
    assert.equal(readAutogate(b.root).enabled, false);
  });
  test('11. corrupt consumed ledger -> CONSUMED_LEDGER_CORRUPT for a fresh token', (t) => {
    const b = brain(t);
    enableGate(b);
    appendFileSync(join(b.root, '.brain/demand-autogate-tokens-consumed.jsonl'), 'garbage\n');
    const fresh = govLine(b);
    const lockBefore = fileHash(b, 'core/demand-autogate.lock.json');
    assert.equal(setAutogate({ root: b.root, enabled: true, token: fresh.token }).code, 'CONSUMED_LEDGER_CORRUPT');
    assert.equal(fileHash(b, 'core/demand-autogate.lock.json'), lockBefore);
    assert.equal(readAutogate(b.root).enabled, false, 'a corrupt ledger also fails the witness check');
  });
  test('12. disable needs no token; absent lock writes nothing; corrupt lock is repaired', (t) => {
    const b = brain(t);
    const r1 = setAutogate({ root: b.root, enabled: false });
    assert.equal(r1.ok, true); assert.equal(r1.already, true);
    assert.equal(setAutogate({ root: b.root, enabled: false }).already, true);
    assert.equal(b.exists('core/demand-autogate.lock.json'), false, 'absent lock stays absent');
    b.write('core/demand-autogate.lock.json', '{corrupt');
    const r3 = setAutogate({ root: b.root, enabled: false });
    assert.equal(r3.ok, true); assert.equal(r3.repaired, true);
    const lock = JSON.parse(b.read('core/demand-autogate.lock.json'));
    assert.equal(lock.enabled, false); assert.equal(lock.version, '0.1.0'); assert.equal(lock.set_by, '');
    assert.deepEqual(readAutogate(b.root), { enabled: false, valid: true, present: true, set_at: lock.set_at, set_by: '' });
  });
  test('13. enabled:"yes" (string) -> BAD_ARG', (t) => {
    const b = brain(t);
    const g = govLine(b);
    for (const bad of ['yes', 'true', 1, undefined, null]) assert.equal(setAutogate({ root: b.root, enabled: bad, token: g.token }).code, 'BAD_ARG');
    assert.equal(b.exists('core/demand-autogate.lock.json'), false);
  });
});

describe('checkAutoApprove', () => {
  test('14. gate disabled -> GATE_OFF, evalCheck never called', async (t) => {
    const b = brain(t);
    seed(b, [row(1)]);
    const ev = spy(GOOD_EVAL);
    const r = await check(b, readDemands(b.root)[0], { evalCheck: ev });
    assert.equal(r.code, 'GATE_OFF'); assert.equal(ev.calls, 0);
  });
  test('15. asks_him:true -> GATE_PERSONAL through the full path; eval never called', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1, { asks_him: true })]);
    const ev = spy(GOOD_EVAL);
    const r = await autoApproveDemand({ root: b.root, id: 'D-0001', evalCheck: ev, estimate: ZERO });
    assert.equal(r.code, 'GATE_PERSONAL'); assert.equal(ev.calls, 0);
    assert.equal(readDemands(b.root)[0].status, 'proposed');
  });
  test('16. stored class personal -> GATE_PERSONAL naming "stored"', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1, { class: 'personal' })]);
    const r = await check(b, readDemands(b.root)[0]);
    assert.equal(r.code, 'GATE_PERSONAL'); assert.match(r.reason, /stored/);
  });
  test('17. stored general but statement re-classifies non-general -> GATE_PERSONAL naming "recomputed"', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1, { statement: 'plan around my salary and debt' })]);
    const r = await check(b, readDemands(b.root)[0]);
    assert.equal(r.code, 'GATE_PERSONAL'); assert.match(r.reason, /recomputed/);
  });
  test('18. invalid row (unknown key) -> GATE_SCHEMA; missing validator -> GATE_SCHEMA', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1)]);
    const d = readDemands(b.root)[0];
    assert.equal((await check(b, { ...d, bogus: 1 })).code, 'GATE_SCHEMA');
    assert.equal((await check(b, d, { validate: undefined })).code, 'GATE_SCHEMA');
  });
  test('19. cost: 0.11 refused; exactly 0.10 passes; NaN/missing refused', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1)]);
    const d = readDemands(b.root)[0];
    assert.equal((await check(b, d, { estimate: () => ({ est_usd: 0.11 }) })).code, 'GATE_COST');
    assert.equal((await check(b, d, { estimate: () => ({ est_usd: 0.10 }) })).ok, true);
    assert.equal((await check(b, d, { estimate: () => ({ est_usd: 0.1001 }) })).code, 'GATE_COST', 'pessimistic cents: 0.1001 rounds up past the ceiling');
    assert.equal((await check(b, d, { estimate: () => ({ est_usd: NaN }) })).code, 'GATE_COST');
    assert.equal((await check(b, d, { estimate: () => ({}) })).code, 'GATE_COST');
  });
  test('20. budget_usd 1.01 -> DEMAND_CAP_PER_ITEM', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1, { budget_usd: 1.01 })]);
    assert.equal((await check(b, readDemands(b.root)[0])).code, 'DEMAND_CAP_PER_ITEM');
  });
  test('21. committed-total guard -> GATE_COMMITTED', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1, { status: 'approved', budget_usd: 1 }), row(2, { status: 'approved', budget_usd: 1 }), row(3, { status: 'in-work', budget_usd: 1 }), row(4, { status: 'approved', budget_usd: 1 }), row(5, { status: 'approved', budget_usd: 0.5 }), row(6, { budget_usd: 0.6 })]);
    const rows = readDemands(b.root);
    assert.equal((await check(b, rows[5])).code, 'GATE_COMMITTED');
    // exactly at the cap still passes
    seed(b, [row(1, { status: 'approved', budget_usd: 1 }), row(2, { status: 'approved', budget_usd: 1 }), row(3, { status: 'in-work', budget_usd: 1 }), row(4, { status: 'approved', budget_usd: 1 }), row(5, { status: 'approved', budget_usd: 0.5 }), row(6, { budget_usd: 0.5 })]);
    assert.equal((await check(b, readDemands(b.root)[5])).ok, true);
  });
  test('22. evalCheck throws / string values / omitted -> GATE_EVAL', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1)]);
    const d = readDemands(b.root)[0];
    assert.equal((await check(b, d, { evalCheck: () => { throw new Error('boom'); } })).code, 'GATE_EVAL');
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: '35', total: '38', falseMemories: '0', failingIds: [] }) })).code, 'GATE_EVAL');
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: 39, total: 38, falseMemories: 0, failingIds: [] }) })).code, 'GATE_EVAL');
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: 38, total: 38, falseMemories: 1, failingIds: [] }) })).code, 'GATE_EVAL');
    assert.equal((await check(b, d, { evalCheck: undefined })).code, 'GATE_EVAL', 'default realEvalCheck fails closed on the fixture');
  });
  test('23. failing ids outside the named set -> GATE_EVAL; the named three pass', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1)]);
    const d = readDemands(b.root)[0];
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: 35, total: 38, falseMemories: 0, failingIds: ['Q20', 'Q21', 'Q5'] }) })).code, 'GATE_EVAL');
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: 34, total: 38, falseMemories: 0, failingIds: ['Q20', 'Q21', 'Q28', 'Q1'] }) })).code, 'GATE_EVAL');
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: 35, total: 38, falseMemories: 0, failingIds: ['Q20', 'Q21', 'Q28'] }) })).ok, true);
    assert.equal((await check(b, d, { evalCheck: () => ({ pass: 38, total: 38, falseMemories: 0 }) })).ok, true, 'missing failingIds tolerated');
  });
  test('24. happy path returns the full shape', async (t) => {
    const b = brain(t);
    enableGate(b);
    seed(b, [row(1)]);
    const r = await check(b, readDemands(b.root)[0]);
    assert.deepEqual(r, { ok: true, eval: { pass: 38, total: 38, falseMemories: 0, failingIds: [] }, est_usd: 0, ceiling_usd: 0.10 });
    assert.equal(DEFAULT_AUTOGATE_CEILING_USD, 0.10);
  });
});

describe('autoApproveDemand', () => {
  test('25. happy path: proposed -> approved, ledger note auto-gate, history note, second call BAD_TRANSITION', async (t) => {
    const b = brain(t);
    const g = enableGate(b);
    seed(b, [row(1)]);
    const r = await autoApproveDemand({ root: b.root, id: 'D-0001', evalCheck: GOOD_EVAL, estimate: ZERO });
    assert.equal(r.ok, true); assert.equal(r.demand.status, 'approved');
    const cur = readDemands(b.root)[0];
    const note = cur.history.at(-1).note;
    assert.equal(cur.status, 'approved');
    assert.match(note, /eval 38\/38/); assert.match(note, /by [0-9a-f]{16}/);
    assert.ok(note.includes(sha(g.line.trim()).slice(0, 16)));
    assert.ok(note.length <= 120);
    const led = b.read('core/staging/ledger.jsonl').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
    assert.equal(led.note, 'auto-gate'); assert.equal(led.event, 'demand-approved');
    assert.equal((await autoApproveDemand({ root: b.root, id: 'D-0001', evalCheck: GOOD_EVAL, estimate: ZERO })).code, 'BAD_TRANSITION');
    assert.equal((await autoApproveDemand({ root: b.root, id: 'D-0099', evalCheck: GOOD_EVAL, estimate: ZERO })).code, 'BAD_TRANSITION');
  });
  test('26. refused auto-approve leaves demands.jsonl and the ledger byte-identical', async (t) => {
    const b = brain(t);
    seed(b, [row(1)]); // gate left disabled
    const before1 = [fileHash(b, 'core/demands.jsonl'), fileHash(b, 'core/staging/ledger.jsonl')];
    const r = await autoApproveDemand({ root: b.root, id: 'D-0001', evalCheck: GOOD_EVAL, estimate: ZERO });
    assert.equal(r.code, 'GATE_OFF');
    assert.deepEqual([fileHash(b, 'core/demands.jsonl'), fileHash(b, 'core/staging/ledger.jsonl')], before1);
  });
  test('27. demand-autogate.mjs does not import demands.mjs', () => {
    const src = readFileSync(join(REPO, 'scripts', 'demand-autogate.mjs'), 'utf8');
    assert.ok(!/from\s+['"]\.\/demands\.mjs['"]/.test(src));
    assert.ok(!/\b(fetch|https?:\/\/|node:https?|node:net)\b/.test(src.replace(/\/\/.*$/gm, '')), 'no network');
  });
  test('28. a scope:demand-autogate token does NOT satisfy approveDemand', (t) => {
    const b = brain(t);
    seed(b, [row(1, { class: 'personal' })]);
    const g = govLine(b);
    const r = approveDemand({ root: b.root, id: 'D-0001', token: g.token });
    assert.equal(r.ok, false); assert.equal(r.code, 'TOKEN_SCOPE');
    assert.equal(readDemands(b.root)[0].status, 'proposed');
    assert.ok(statementSha256('x'));
  });
});

describe('CLI', () => {
  test('29. status / enable / status / disable', (t) => {
    const b = brain(t);
    let r = b.node('brain.mjs', ['demands', 'autogate', 'status']);
    assert.equal(r.code, 0); assert.equal(r.out.trim(), 'auto-gate: DISABLED (default)');
    r = b.node('brain.mjs', ['demands', 'autogate', 'enable']);
    assert.notEqual(r.code, 0);
    r = b.node('brain.mjs', ['demands', 'autogate', 'enable', '--token', 'T-0000000000000000']);
    assert.equal(r.code, 1); assert.match(r.err, /refused SESSION_LOG_MISSING: /);
    const g = govLine(b);
    r = b.node('brain.mjs', ['demands', 'autogate', 'enable', '--token', 'T-1111111111111111']);
    assert.match(r.err, /refused TOKEN_UNKNOWN: /);
    r = b.node('brain.mjs', ['demands', 'autogate', 'enable', '--token', g.token]);
    assert.equal(r.code, 0); assert.equal(r.out.trim(), 'auto-gate ENABLED');
    r = b.node('brain.mjs', ['demands', 'autogate', 'status']);
    assert.match(r.out, /^auto-gate: ENABLED, ceiling \$0\.10, set \d{4}-\d{2}-\d{2}T/);
    r = b.node('brain.mjs', ['demands', 'autogate', 'disable']);
    assert.equal(r.out.trim(), 'auto-gate DISABLED');
    assert.equal(b.node('brain.mjs', ['demands', 'autogate', 'disable']).out.trim(), 'auto-gate already disabled');
    b.write('core/demand-autogate.lock.json', '{bad');
    assert.equal(b.node('brain.mjs', ['demands', 'autogate', 'status']).out.trim(), 'auto-gate: DISABLED (lock invalid)');
  });
  test('29b. enable with no token prints the usage error (fail-closed); auto-approve refusal shape', (t) => {
    const b = brain(t);
    seed(b, [row(1)]);
    const r = b.node('brain.mjs', ['demands', 'auto-approve', '--id', 'D-0001']);
    assert.equal(r.code, 1); assert.match(r.err, /refused GATE_OFF: /);
    assert.equal(readDemands(b.root)[0].status, 'proposed');
  });
});
