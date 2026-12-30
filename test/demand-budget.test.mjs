// Phase 5B runaway guard (scripts/demand-budget.mjs + recordSpend + `brain demands spend|estimate|budget`).
// Node builtins only; throwaway fixture brains. The REAL repo's core/ and knowledge/ trees are hash-guarded before/after.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { makeBrain, REPO } from './helpers/fixture.mjs';
import { estimateCall } from '../scripts/processor-budget.mjs';
import { addDemand, recordSpend, readDemands, STATUSES, workDemand, approveDemand, statementSha256 } from '../scripts/demands.mjs';
import { tokenOf } from '../scripts/core.mjs';
import {
  OPEN_STATUSES, MAX_OPEN_DEMANDS, PER_DEMAND_BUDGET_USD, TOTAL_DEMAND_COMMITTED_USD, MONTHLY_DEMAND_SPEND_USD,
  openDemands, committedCents, spentThisMonthCents, checkAddGuards, estimateWork,
  demandLedgerPath, readDemandLedger, appendDemandLedger,
} from '../scripts/demand-budget.mjs';

const NOW = '2026-10-15T18:00:00Z';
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
const add = (b, budget = 0.5, o = {}) => addDemand({ root: b.root, kind: 'method', statement: `statement ${Math.random()}`, rationale: 'because', budget, ...o });
// a schema-valid hand-seeded row (bypasses the add guards on purpose)
const seed = (b, specs) => {
  const rows = specs.map(([status, budget, spent], i) => ({
    id: `D-${String(i + 1).padStart(4, '0')}`, kind: 'method', statement: `s${i}`, rationale: 'r', ev: [], class: 'general', asks_him: false,
    budget_usd: budget, spent_usd: spent, status, source: 'max', created_at: '2026-10-01T00:00:00Z', history: [{ state: status, at: '2026-10-01T00:00:00Z', note: 'seeded' }],
  }));
  b.write('core/demands.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  b.write('.brain/next-demand-id', `D-${String(rows.length + 1).padStart(4, '0')}\n`);
  return rows;
};
const working = (b, budget = 1) => { const id = add(b, budget).demand.id; mkdirSync(join(b.root, 'core'), { recursive: true }); forceStatus(b, id, 'in-work'); return id; };
function forceStatus(b, id, status) {
  const rows = readDemands(b.root).map((r) => (r.id === id ? { ...r, status, history: [...r.history, { state: status, at: NOW, note: 'forced' }] } : r));
  b.write('core/demands.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
const dl = (b, date = '2026-10-15') => (existsSync(demandLedgerPath(b.root, date)) ? readFileSync(demandLedgerPath(b.root, date), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const spend = (b, o) => recordSpend({ root: b.root, ...o });
const get = (b, id) => readDemands(b.root).find((r) => r.id === id);

describe('guards', () => {
  test('constants', () => {
    assert.deepEqual([MAX_OPEN_DEMANDS, PER_DEMAND_BUDGET_USD, TOTAL_DEMAND_COMMITTED_USD, MONTHLY_DEMAND_SPEND_USD], [10, 1, 5, 5]);
  });
  test('11th open demand refused DEMAND_CAP_OPEN; exactly 10 open passes', (t) => {
    const b = brain(t);
    seed(b, Array.from({ length: 9 }, () => ['proposed', 0.1, 0]));
    assert.equal(add(b, 0.1).ok, true, '10th is fine');
    const r = add(b, 0.1);
    assert.equal(r.ok, false); assert.equal(r.code, 'DEMAND_CAP_OPEN');
    assert.match(r.reason, /10 open demands already at cap; demote or deliver one before filing another/);
    assert.equal(readDemands(b.root).length, 10, 'nothing filed');
  });
  test('budget 1.01 refused DEMAND_CAP_PER_ITEM; exactly 1.00 passes', (t) => {
    const b = brain(t);
    const r = add(b, 1.01);
    assert.equal(r.code, 'DEMAND_CAP_PER_ITEM');
    assert.match(r.reason, /\$1\.01 exceeds the \$1\.00 per-demand cap/);
    assert.equal(b.exists('.brain/next-demand-id'), false, 'refusal leaves the counter alone');
    assert.equal(add(b, 1.0).ok, true);
  });
  test('committed 4.50 + new 1.00 refused DEMAND_CAP_TOTAL; exactly 5.00 committed passes', (t) => {
    const b = brain(t);
    seed(b, [['proposed', 1, 0], ['approved', 1, 0], ['in-work', 1, 0], ['proposed', 1, 0], ['proposed', 0.5, 0]]);
    const r = add(b, 1.0);
    assert.equal(r.code, 'DEMAND_CAP_TOTAL');
    assert.match(r.reason, /committed \$4\.50 \+ new \$1\.00 would exceed the \$5\.00 outstanding cap/);
    assert.equal(add(b, 0.5).ok, true, '4.50 + 0.50 = exactly 5.00 passes');
  });
  test('cents-exact: 0.1+0.2 style float sums do not break the boundary', () => {
    const rows = [['proposed', 0.1, 0], ['proposed', 0.2, 0]].map(([status, budget_usd, spent_usd]) => ({ status, budget_usd, spent_usd }));
    assert.equal(committedCents(rows), 30);
    assert.deepEqual(checkAddGuards({ rows: [], root: '/nonexistent', budget: 1.0, now: new Date(NOW) }), { ok: true });
  });
  test('monthly spend >= 5.00 refuses add DEMAND_CAP_MONTHLY; 4.99 does not', (t) => {
    const b = brain(t);
    appendDemandLedger(b.root, '2026-10-02', { mode: 'spend', key: 'a', id: 'D-0001', usd_cents: 499, spent_cents: 499, budget_cents: 500 });
    assert.equal(add(b, 0.5).ok, true);
    appendDemandLedger(b.root, '2026-10-03', { mode: 'spend', key: 'b', id: 'D-0001', usd_cents: 1, spent_cents: 500, budget_cents: 500 });
    const r = add(b, 0.5);
    assert.equal(r.code, 'DEMAND_CAP_MONTHLY');
    assert.match(r.reason, /monthly demand spend already at the \$5\.00 cap/);
  });
  test('month boundary: last month spend and refused rows do not count', (t) => {
    const b = brain(t);
    appendDemandLedger(b.root, '2026-09-30', { mode: 'spend', key: 'a', id: 'D-0001', usd_cents: 900, spent_cents: 900, budget_cents: 900 });
    appendDemandLedger(b.root, '2026-10-01', { mode: 'refused', key: 'refused:x', id: 'D-0001', usd_cents: 900, spent_cents: 0, budget_cents: 100, code: 'DEMAND_OVER_BUDGET' });
    appendDemandLedger(b.root, '2026-10-05', { mode: 'spend', key: 'c', id: 'D-0001', usd_cents: 42, spent_cents: 42, budget_cents: 100 });
    assert.equal(spentThisMonthCents(b.root, [], new Date('2026-10-31T23:59:59Z')), 42);
    assert.equal(spentThisMonthCents(b.root, [], new Date('2026-09-30T00:00:00Z')), 900);
    assert.equal(spentThisMonthCents(b.root, [], new Date('2026-11-01T00:00:00Z')), 0);
  });
  test('NaN / non-number / Infinity budget: guard says BAD_BUDGET; addDemand refuses INVALID (5A pin) and writes nothing', (t) => {
    const b = brain(t);
    for (const bad of [NaN, '0.5', null, Infinity, undefined, {}]) {
      assert.equal(checkAddGuards({ rows: [], root: b.root, budget: bad, now: new Date(NOW) }).code, 'BAD_BUDGET', String(bad));
      const r = addDemand({ root: b.root, kind: 'method', statement: 's', rationale: 'r', budget: bad });
      assert.equal(r.ok, false); assert.equal(r.code, 'INVALID', String(bad));
    }
    assert.equal(readDemands(b.root).length, 0);
    assert.equal(b.exists('.brain/next-demand-id'), false);
  });
  test('closed demands count toward neither open nor committed; spend reduces committed', () => {
    const rows = [['acquired', 1, 0], ['demoted', 1, 0.3], ['proposed', 1, 0.6]].map(([status, budget_usd, spent_usd]) => ({ status, budget_usd, spent_usd }));
    assert.equal(openDemands(rows).length, 1);
    assert.equal(committedCents(rows), 40);
    assert.equal(committedCents([{ status: 'in-work', budget_usd: 1, spent_usd: 1.2 }]), 0, 'over-spent never goes negative');
  });
  test('OPEN_STATUSES pin: STATUSES minus acquired/demoted', () => {
    assert.deepEqual([...OPEN_STATUSES].sort(), STATUSES.filter((s) => !['acquired', 'demoted'].includes(s)).sort());
  });
});

describe('approve recheck', () => {
  test('hand-edited over-cap budget refuses approve BEFORE the token is burned', (t) => {
    const b = brain(t);
    const [row] = seed(b, [['proposed', 2, 0]]);
    const line = `APPROVAL 2026-10-10T00:00:00Z | scope:demand-approve | ids:D-0001:sha256:${statementSha256(row.statement)} | session:s | said:"ok"`;
    b.write('core/approvals/session-log.md', `# log\n${line}\n`);
    const r = approveDemand({ root: b.root, id: 'D-0001', token: tokenOf(line) });
    assert.equal(r.code, 'DEMAND_CAP_PER_ITEM');
    assert.equal(b.exists('.brain/demand-tokens-consumed.jsonl'), false, 'token not consumed');
    assert.equal(get(b, 'D-0001').status, 'proposed');
  });
});

describe('recordSpend', () => {
  test('happy path: spent_usd, history note with [key], ledger row all land', (t) => {
    const b = brain(t);
    const id = working(b);
    const r = spend(b, { id, usd: 0.42, note: 'fetched sources', requestId: 'req-1' });
    assert.equal(r.ok, true); assert.equal(r.already, false);
    const d = get(b, id);
    assert.equal(d.spent_usd, 0.42); assert.equal(d.status, 'in-work');
    assert.equal(d.history.at(-1).note, 'spent $0.42 — fetched sources [req-1]');
    assert.deepEqual(dl(b), [{ date: '2026-10-15', seat: 'demand-budget', mode: 'spend', key: 'req-1', id, usd_cents: 42, spent_cents: 42, budget_cents: 100 }]);
  });
  test('user note is NOT in the ledger row; omitted note never prints "undefined"', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.1, note: 'SECRET-USER-NOTE', requestId: 'k1' });
    spend(b, { id, usd: 0.1, requestId: 'k2' });
    spend(b, { id, usd: 0.1, note: undefined, requestId: 'k3' });
    assert.ok(!readFileSync(demandLedgerPath(b.root, '2026-10-15'), 'utf8').includes('SECRET-USER-NOTE'));
    const notes = get(b, id).history.map((h) => h.note);
    assert.ok(notes.every((n) => !n.includes('undefined')));
    assert.equal(notes.at(-1), 'spent $0.10 [k3]');
  });
  test('long note is trimmed but the [key] tag survives the 120-char cap', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.1, note: 'x'.repeat(500), requestId: 'long-key' });
    const n = get(b, id).history.at(-1).note;
    assert.ok(n.length <= 120 && n.endsWith('[long-key]') && n.includes('...'), n);
    assert.equal(spend(b, { id, usd: 0.1, requestId: 'long-key' }).already, true);
  });
  test('overspend refused DEMAND_OVER_BUDGET; status stays in-work; refusal ledgered keyed refused:<key>', (t) => {
    const b = brain(t);
    const id = working(b);
    assert.equal(spend(b, { id, usd: 0.6, requestId: 'a' }).ok, true);
    const r = spend(b, { id, usd: 0.41, requestId: 'b' });
    assert.equal(r.code, 'DEMAND_OVER_BUDGET');
    assert.match(r.reason, /D-0001 would exceed its \$1\.00 budget \(\$0\.60 spent \+ \$0\.41 > \$1\.00\)\. Work stops; status stays in-work\./);
    assert.equal(get(b, id).status, 'in-work'); assert.equal(get(b, id).spent_usd, 0.6);
    const row = dl(b).find((x) => x.mode === 'refused');
    assert.equal(row.key, 'refused:b'); assert.equal(row.code, 'DEMAND_OVER_BUDGET');
    assert.equal(spend(b, { id, usd: 0.4, requestId: 'c' }).ok, true, 'exactly to the budget passes');
    spend(b, { id, usd: 0.41, requestId: 'b' }); // same refused key again: no duplicate row
    assert.equal(dl(b).filter((x) => x.key === 'refused:b').length, 1);
  });
  test('hand-edited spent > budget: any further spend refused', (t) => {
    const b = brain(t);
    seed(b, [['in-work', 0.5, 0.9]]);
    assert.equal(spend(b, { id: 'D-0001', usd: 0.01, requestId: 'z' }).code, 'DEMAND_OVER_BUDGET');
  });
  test('monthly overspend refused DEMAND_CAP_MONTHLY (ledgered as refused, status unchanged)', (t) => {
    const b = brain(t);
    const id = working(b);
    appendDemandLedger(b.root, '2026-10-02', { mode: 'spend', key: 'prior', id: 'D-0009', usd_cents: 480, spent_cents: 480, budget_cents: 500 });
    const r = spend(b, { id, usd: 0.21, requestId: 'm1' });
    assert.equal(r.code, 'DEMAND_CAP_MONTHLY');
    assert.equal(get(b, id).spent_usd, 0);
    assert.equal(dl(b).find((x) => x.key === 'refused:m1').code, 'DEMAND_CAP_MONTHLY');
    assert.equal(spend(b, { id, usd: 0.2, requestId: 'm2' }).ok, true, 'exactly to the monthly cap passes');
  });
  test('spend on proposed/approved/acquired/demoted refused BAD_STATE; unknown id NOT_FOUND', (t) => {
    const b = brain(t);
    seed(b, [['proposed', 1, 0], ['approved', 1, 0], ['acquired', 1, 0], ['demoted', 1, 0]]);
    for (const id of ['D-0001', 'D-0002', 'D-0003', 'D-0004']) assert.equal(spend(b, { id, usd: 0.1, requestId: `r-${id}` }).code, 'BAD_STATE', id);
    assert.equal(spend(b, { id: 'D-0099', usd: 0.1, requestId: 'r' }).code, 'NOT_FOUND');
    assert.equal(dl(b).length, 0);
  });
  test('zero / negative / NaN / non-number / bad key refused', (t) => {
    const b = brain(t);
    const id = working(b);
    for (const usd of [0, -0.5, NaN, Infinity, '0.5', null, 0.000000001 * 0]) assert.equal(spend(b, { id, usd, requestId: 'q' }).code, 'BAD_SPEND', String(usd));
    for (const requestId of ['a b', 'x]y', '-lead', 'k'.repeat(41)]) assert.equal(spend(b, { id, usd: 0.1, requestId }).code, 'BAD_KEY', requestId);
    assert.equal(get(b, id).spent_usd, 0);
  });
  test('sub-cent 0.0034 records 1 cent (pessimistic); 0.07 is 7 cents, not 8', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.0034, requestId: 's1' });
    spend(b, { id, usd: 0.07, requestId: 's2' });
    assert.deepEqual(dl(b).map((x) => x.usd_cents), [1, 7]);
    assert.equal(get(b, id).spent_usd, 0.08);
  });
  test('no key supplied: a key is generated and returned; two calls are two spends', (t) => {
    const b = brain(t);
    const id = working(b);
    const a = spend(b, { id, usd: 0.1 }); const c = spend(b, { id, usd: 0.1 });
    assert.match(a.key, /^k-\d+-[a-z0-9]{6}$/); assert.equal(a.generated, true);
    assert.notEqual(a.key, c.key);
    assert.equal(get(b, id).spent_usd, 0.2);
  });
  test('spend never creates facts and leaves the node ledger alone', (t) => {
    const b = brain(t);
    const id = working(b);
    const before = b.exists('core/staging/ledger.jsonl') ? b.read('core/staging/ledger.jsonl') : '';
    spend(b, { id, usd: 0.1, requestId: 'n1' });
    assert.equal(b.exists('core/staging/ledger.jsonl') ? b.read('core/staging/ledger.jsonl') : '', before);
  });
});

describe('idempotency', () => {
  test('same requestId retried -> {already:true}, one ledger row, spent not doubled', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.3, requestId: 'dup' });
    const r = spend(b, { id, usd: 0.3, requestId: 'dup' });
    assert.equal(r.ok, true); assert.equal(r.already, true);
    assert.equal(get(b, id).spent_usd, 0.3);
    assert.equal(dl(b).length, 1);
    assert.equal(get(b, id).history.filter((h) => h.note.includes('[dup]')).length, 1);
  });
  test('different requestId, same usd -> a real second spend', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.3, requestId: 'one' });
    assert.equal(spend(b, { id, usd: 0.3, requestId: 'two' }).already, false);
    assert.equal(get(b, id).spent_usd, 0.6); assert.equal(dl(b).length, 2);
  });
  test('retry is still "already" after the demand was delivered', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.3, requestId: 'late' });
    forceStatus(b, id, 'acquired');
    assert.equal(spend(b, { id, usd: 0.3, requestId: 'late' }).already, true);
  });
  test('crash between store write and ledger append: retry returns already AND writes the ledger row', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.25, requestId: 'first' });
    spend(b, { id, usd: 0.15, requestId: 'crashy' });
    // simulate the crash: drop the ledger row for 'crashy' only
    const keep = dl(b).filter((x) => x.key !== 'crashy');
    writeFileSync(demandLedgerPath(b.root, '2026-10-15'), keep.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const r = spend(b, { id, usd: 0.15, requestId: 'crashy' });
    assert.equal(r.already, true);
    assert.deepEqual(dl(b).find((x) => x.key === 'crashy'), { date: '2026-10-15', seat: 'demand-budget', mode: 'spend', key: 'crashy', id, usd_cents: 15, spent_cents: 40, budget_cents: 100 });
    assert.equal(get(b, id).spent_usd, 0.4);
  });
});

describe('ledger helpers', () => {
  test('appendDemandLedger requires a key and skips duplicates', (t) => {
    const b = brain(t);
    assert.throws(() => appendDemandLedger(b.root, '2026-10-15', { mode: 'spend' }));
    const e = { mode: 'spend', key: 'k', id: 'D-0001', usd_cents: 1, spent_cents: 1, budget_cents: 100, statement: 'LEAK' };
    assert.equal(appendDemandLedger(b.root, '2026-10-15', e), true);
    assert.equal(appendDemandLedger(b.root, '2026-10-15', e), false);
    assert.ok(!readFileSync(demandLedgerPath(b.root, '2026-10-15'), 'utf8').includes('LEAK'), 'fixed fields only');
  });
  test('corrupt demand-ledger line refuses (fail-closed) in add, spend and readDemandLedger — never skipped', (t) => {
    const b = brain(t);
    const id = working(b);
    spend(b, { id, usd: 0.1, requestId: 'ok1' });
    appendFileSync(demandLedgerPath(b.root, '2026-10-15'), '{not json\n');
    assert.throws(() => readDemandLedger(b.root, '2026-10-15'), /unparseable/);
    assert.equal(add(b, 0.1).code, 'DEMAND_LEDGER_CORRUPT');
    const r = spend(b, { id, usd: 0.1, requestId: 'ok2' });
    assert.equal(r.code, 'DEMAND_LEDGER_CORRUPT');
    assert.equal(get(b, id).spent_usd, 0.1, 'nothing written');
  });
});

describe('estimateWork', () => {
  test('est_usd equals estimateCall(text).usd to 4 decimals; remaining = budget - spent', () => {
    const text = 'summarise the quarterly numbers '.repeat(40);
    const rows = [{ id: 'D-0001', budget_usd: 1, spent_usd: 0.42 }];
    const r = estimateWork({ rows, id: 'D-0001', text });
    assert.equal(r.est_usd, Number(estimateCall(text).usd.toFixed(4)));
    assert.equal(r.remaining_usd, 0.58); assert.equal(r.fits, true);
  });
  test('fits at the boundary, exceeds one tick over', () => {
    const rows = [{ id: 'D-0001', budget_usd: 0.01, spent_usd: 0 }];
    const exact = 'x'.repeat(26400); // (6600 + 400 overhead) tokens in + 600 out => exactly $0.0100
    const over = 'x'.repeat(26800);  // $0.0101
    assert.equal(estimateWork({ rows, id: 'D-0001', text: exact }).est_usd, 0.01);
    assert.equal(estimateWork({ rows, id: 'D-0001', text: exact }).fits, true);
    assert.equal(estimateWork({ rows, id: 'D-0001', text: over }).est_usd, 0.0101);
    assert.equal(estimateWork({ rows, id: 'D-0001', text: over }).fits, false);
    assert.equal(estimateWork({ rows: [], id: 'D-0001', text: exact }).code, 'NOT_FOUND');
  });
});

describe('CLI smoke (fixture)', () => {
  test('add refusals -> spend -> overspend -> monthly cap -> estimate -> budget', (t) => {
    const b = brain(t);
    const run = (...a) => b.node('brain.mjs', ['demands', ...a]);
    const addArgs = (bud) => ['add', '--kind', 'method', '--statement', `s${bud}${Math.random()}`, '--rationale', 'r', '--budget', String(bud)];
    let r = run(...addArgs(1.5));
    assert.equal(r.code, 1); assert.match(r.err, /refused \[DEMAND_CAP_PER_ITEM\]/);
    assert.equal(run(...addArgs(1)).code, 0);
    forceStatus(b, 'D-0001', 'in-work');
    r = run('spend', '--id', 'D-0001', '--usd', '0.42', '--note', 'first');
    assert.equal(r.code, 0, r.all);
    assert.match(r.out, /^D-0001 spent \$0\.42 \(\$0\.42\/1\.00\)\nkey k-\d+-\w{6} \(pass --key to retry safely\)$/m);
    r = run('spend', '--id', 'D-0001', '--usd', '0.10', '--key', 'fixed');
    assert.equal(r.out.trim(), 'D-0001 spent $0.10 ($0.52/1.00)');
    assert.equal(run('spend', '--id', 'D-0001', '--usd', '0.10', '--key', 'fixed').out.trim(), 'D-0001 already recorded (key fixed); nothing added ($0.52/1.00)');
    r = run('spend', '--id', 'D-0001', '--usd', '0.60', '--key', 'big');
    assert.equal(r.code, 1); assert.match(r.err, /refused \[DEMAND_OVER_BUDGET\]/);
    assert.equal(run('spend', '--id', 'D-0001', '--usd', 'abc').code, 1);
    assert.equal(run('spend', '--id', 'D-0001').code, 2);
    appendDemandLedger(b.root, '2026-10-02', { mode: 'spend', key: 'prior', id: 'D-0009', usd_cents: 450, spent_cents: 450, budget_cents: 500 });
    r = run('spend', '--id', 'D-0001', '--usd', '0.20', '--key', 'mo');
    assert.equal(r.code, 1); assert.match(r.err, /refused \[DEMAND_CAP_MONTHLY\]/);
    r = run('estimate', '--id', 'D-0001', '--text', 'draft a short note');
    assert.match(r.out, /^est \$0\.\d{4}, remaining \$0\.48 — fits\n$/);
    forceStatus(b, 'D-0001', 'in-work');
    seed(b, [['in-work', 0.05, 0.05]]);
    assert.match(run('estimate', '--id', 'D-0001', '--text', 'draft a short note').out, /EXCEEDS by \$0\.\d{4}\n$/);
    seed(b, [['in-work', 1, 0.42], ['proposed', 1, 0]]);
    r = run('budget');
    // 0.42 + 0.10 spent through the CLI + the 4.50 seeded prior = 5.02: the hand-made over-cap state is flagged
    assert.equal(r.out.trim(), 'open 2/10, committed $1.58/5.00, spent this month $5.02/5.00, per-demand cap $1.00\nWARNING: monthly spend $5.02 over cap $5.00');
    seed(b, [['proposed', 2, 0]]);
    assert.match(run('budget').out, /\nWARNING: D-0001 budget \$2\.00 over per-demand cap/);
    assert.match(run('--help').out + run('demands', '--help').out, /brain demands spend --id <id> --usd <amt>/);
  });
});

describe('R-grep assertions (fail the build)', () => {
  const walk = (d) => (!existsSync(d) ? [] : readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; }));
  test('no file under portal/ or .github/ references demands.jsonl or demand-budget', () => {
    for (const d of ['portal', '.github']) for (const f of walk(join(REPO, d))) {
      const txt = readFileSync(f, 'utf8');
      assert.ok(!/demands\.jsonl|demand-budget|demand-ledger/.test(txt), f);
    }
  });
  test('F11: new module + new demands.mjs code + new CLI code carry no network/API strings', () => {
    const NET = /\bfetch\s*\(|\bXMLHttpRequest\b|node:https?\b|node:net\b|node:dgram\b|node:tls\b|https?:\/\/|\bapi[_-]?key\b|ANTHROPIC|OPENAI|x-api-key|\bBearer\b|child_process/i;
    assert.ok(!NET.test(readFileSync(join(REPO, 'scripts', 'demand-budget.mjs'), 'utf8')), 'demand-budget.mjs');
    const dem = readFileSync(join(REPO, 'scripts', 'demands.mjs'), 'utf8');
    assert.ok(!NET.test(dem.slice(dem.indexOf('// ---------- spend (5B)'))), 'recordSpend');
    const cli = readFileSync(join(REPO, 'scripts', 'brain.mjs'), 'utf8');
    assert.ok(!NET.test(cli.slice(cli.indexOf('// 5B runaway guard'), cli.indexOf('// doctor\n'))), 'brain.mjs 5B section');
    assert.ok(!/from 'node:(https?|net|child_process)'/.test(readFileSync(join(REPO, 'scripts', 'demand-budget.mjs'), 'utf8')));
  });
  test('demand-budget.mjs never imports demands.mjs (no cycle)', () => {
    assert.ok(!/from '\.\/demands\.mjs'/.test(readFileSync(join(REPO, 'scripts', 'demand-budget.mjs'), 'utf8')));
    assert.ok(!/demand-budget/.test(readFileSync(join(REPO, 'scripts', 'processor-budget.mjs'), 'utf8')));
  });
});
