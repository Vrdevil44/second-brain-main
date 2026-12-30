// Phase 5A demand store (scripts/demands.mjs + `brain demands`). Node builtins only; throwaway fixture brains.
// The REAL repo's core/ and knowledge/ trees are hash-guarded before/after (4B C15 precedent).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { makeBrain, NOW, REPO } from './helpers/fixture.mjs';
import { tokenOf } from '../scripts/core.mjs';
import { EgressError } from '../scripts/classify.mjs';
import {
  addDemand, approveDemand, rejectDemand, demoteDemand, workDemand, deliverDemand, listDemands, getDemand, readDemands,
  validateDemand, classifyDemand, assertDemandEgress, statementSha256, fitNote, MOST_SENSITIVE,
} from '../scripts/demands.mjs';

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

const STMT = 'Learn a repeatable method for scoring freelance leads';
const RAT = 'Lead triage is the bottleneck in the outreach lane';
const base = { kind: 'method', statement: STMT, rationale: RAT, budget: 0.5 };
function brain(t) { const b = makeBrain(); t.after(() => b.cleanup()); return b; }
const add = (b, o = {}) => addDemand({ root: b.root, ...base, ...o });
const approvalLine = (id, statement, { scope = 'demand-approve', at = NOW, session = 'chat-test' } = {}) =>
  `APPROVAL ${at} | scope:${scope} | ids:${id}:sha256:${statementSha256(statement)} | session:${session} | said:"haan, kar do"`;
function logApproval(b, line) {
  const p = join(b.root, 'core', 'approvals', 'session-log.md');
  b.write('core/approvals/session-log.md', (existsSync(p) ? b.read('core/approvals/session-log.md') : '# log\n') + line + '\n');
  return tokenOf(line);
}
const rows = (b) => b.read('core/demands.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const qrows = (b) => (b.exists('core/demand-questions.jsonl') ? b.read('core/demand-questions.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const ledgerRows = (b) => (b.exists('core/staging/ledger.jsonl') ? b.read('core/staging/ledger.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

describe('add', () => {
  test('happy path: schema-valid row, history seeded, ids-only ledger, counter advanced', (t) => {
    const b = brain(t);
    const r = add(b);
    assert.equal(r.ok, true);
    const d = rows(b)[0];
    assert.equal(d.id, 'D-0001');
    assert.deepEqual(validateDemand(d), { ok: true });
    assert.equal(d.status, 'proposed'); assert.equal(d.spent_usd, 0); assert.equal(d.source, 'max'); assert.equal(d.asks_him, false);
    assert.deepEqual(d.history.map((h) => [h.state, h.note]), [['proposed', 'filed']]);
    const led = ledgerRows(b).filter((x) => x.event === 'demand-proposed');
    assert.equal(led.length, 1);
    assert.deepEqual(led[0].ids, ['D-0001']);
    assert.equal(led[0].note, 'filed');
    assert.ok(!JSON.stringify(led[0]).includes(STMT) && !JSON.stringify(led[0]).includes(RAT), 'ledger carries no demand text');
    assert.equal(b.read('.brain/next-demand-id').trim(), 'D-0002');
    assert.equal(b.exists('core/demand-questions.jsonl'), false, 'a non-asks_him demand files no question');
    assert.equal(b.exists('.brain/next-question-id'), false, 'a non-asks_him demand touches no question scratch');
  });
  test('refusals write nothing and leave the counter alone', (t) => {
    const b = brain(t);
    const cases = [
      [{ kind: 'wizardry' }, /kind/], [{ statement: '' }, /statement/], [{ statement: 'x'.repeat(501) }, /statement/],
      [{ budget: 0 }, /budget/], [{ budget: -1 }, /budget/], [{ budget: NaN }, /budget/], [{ budget: Infinity }, /budget/],
      [{ source: 'stranger' }, /source/], [{ rationale: '' }, /rationale/], [{ rationale: 'y'.repeat(1001) }, /rationale/],
    ];
    for (const [o, re] of cases) {
      const r = add(b, o);
      assert.equal(r.ok, false, JSON.stringify(o).slice(0, 40));
      assert.equal(r.code, 'INVALID');
      assert.match(r.reason, re);
    }
    assert.equal(b.exists('core/demands.jsonl'), false);
    assert.equal(b.exists('.brain/next-demand-id'), false);
    assert.equal(ledgerRows(b).filter((x) => x.event === 'demand-proposed').length, 0);
  });
  test('500-char statement is accepted (boundary)', (t) => {
    const b = brain(t);
    assert.equal(add(b, { statement: 'x'.repeat(500) }).ok, true);
  });
  test('asks_him is recorded and derives a linked question row (5E)', (t) => {
    const b = brain(t);
    const r = add(b, { asksHim: true });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.demand.asks_him, true);
    assert.equal(r.demand.id, 'D-0001');
    // 5E: the derived question row lands in the same operation
    const qs = qrows(b);
    assert.equal(qs.length, 1);
    const q = qs[0];
    assert.equal(q.id, 'Q-0001');
    assert.equal(q.linked_demand_id, 'D-0001');
    assert.equal(q.asked_to, 'max');
    assert.equal(q.priority, 'high');
    assert.equal(q.state, 'queued');
    assert.equal(q.answer, null);
    assert.equal(q.class, r.demand.class, 'question class is copied from the demand, never re-classified');
    assert.equal(q.source, r.demand.source);
    assert.deepEqual(q.ev, r.demand.ev);
    assert.ok(q.question.startsWith('Demand D-0001 needs him: '));
    assert.ok(q.question.includes(STMT.slice(0, 40)));
    const led = ledgerRows(b).filter((x) => x.event === 'question-queued');
    assert.equal(led.length, 1);
    assert.deepEqual(led[0].ids, ['Q-0001']);
    assert.equal(led[0].note, 'filed');
    assert.ok(!JSON.stringify(led[0]).includes(STMT), 'ledger carries no question text');
    assert.equal(b.read('.brain/next-question-id').trim(), 'Q-0002');
  });
});

describe('id sequence', () => {
  test('missing counter starts at D-0001; two adds give D-0001, D-0002', (t) => {
    const b = brain(t);
    assert.equal(add(b).demand.id, 'D-0001');
    assert.equal(add(b).demand.id, 'D-0002');
    assert.deepEqual(rows(b).map((r) => r.id), ['D-0001', 'D-0002']);
  });
  test('corrupt counter fails closed with a clear error and writes nothing', (t) => {
    const b = brain(t);
    b.write('.brain/next-demand-id', 'banana\n');
    const r = add(b);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'COUNTER_CORRUPT');
    assert.match(r.reason, /next-demand-id/);
    assert.equal(b.exists('core/demands.jsonl'), false);
  });
  test('stale counter (at or below an existing id) is refused, never reused', (t) => {
    const b = brain(t);
    add(b);
    b.write('.brain/next-demand-id', 'D-0001\n');
    const r = add(b);
    assert.equal(r.code, 'COUNTER_MISMATCH');
    assert.equal(rows(b).length, 1);
  });
  test('missing counter with existing rows continues after the max id; empty counter is corrupt', (t) => {
    const b = brain(t);
    add(b); add(b);
    writeFileSync(join(b.root, '.brain', 'next-demand-id'), '');
    assert.equal(add(b).code, 'COUNTER_CORRUPT');
    rmSync(join(b.root, '.brain', 'next-demand-id'));
    assert.equal(add(b).demand.id, 'D-0003');
  });
});

describe('classification (fail-closed)', () => {
  test('classify() default is personal; sensitive keywords raise it', (t) => {
    const b = brain(t);
    assert.equal(add(b).demand.class, 'personal');
    assert.equal(add(b, { statement: 'Understand my doctor visit options' }).demand.class, 'sensitive-health');
  });
  test('a classifier that throws or returns garbage yields the most sensitive class', () => {
    const d = { statement: 'zzz', rationale: 'qqq' };
    assert.equal(classifyDemand(d, () => { throw new Error('boom'); }), MOST_SENSITIVE);
    assert.equal(classifyDemand(d, () => ({ class: 'public' })), MOST_SENSITIVE);
    assert.equal(classifyDemand(d, () => null), MOST_SENSITIVE);
    assert.equal(MOST_SENSITIVE, 'sensitive-financial');
  });
  test('rationale text also counts toward the class', (t) => {
    const b = brain(t);
    assert.equal(add(b, { rationale: 'because my mother asked' }).demand.class, 'sensitive-family');
  });
});

describe('approve', () => {
  test('happy path with a hand-typed token line', (t) => {
    const b = brain(t);
    add(b);
    const token = logApproval(b, approvalLine('D-0001', STMT));
    const r = approveDemand({ root: b.root, id: 'D-0001', token });
    assert.equal(r.ok, true, r.reason);
    const d = rows(b)[0];
    assert.equal(d.status, 'approved');
    assert.deepEqual(d.history.map((h) => h.note), ['filed', 'approved']);
    const led = ledgerRows(b).filter((x) => x.event === 'demand-approved');
    assert.deepEqual(led.map((x) => [x.ids, x.note]), [[['D-0001'], 'approved']]);
    assert.equal(JSON.parse(b.read('.brain/demand-tokens-consumed.jsonl').trim()).token, token);
  });
  test('refusals: no token, unknown token, wrong scope', (t) => {
    const b = brain(t);
    add(b);
    assert.equal(approveDemand({ root: b.root, id: 'D-0001' }).code, 'NO_TOKEN');
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token: 'T-0000000000000000' }).code, 'TOKEN_UNKNOWN');
    const promote = `APPROVAL ${NOW} | scope:promote | ids:D-0001 | session:s | said:"ok"`;
    const wrong = approveDemand({ root: b.root, id: 'D-0001', token: logApproval(b, promote) });
    assert.equal(wrong.code, 'TOKEN_SCOPE');
    assert.equal(rows(b)[0].status, 'proposed');
  });
  test('token for another demand id is refused', (t) => {
    const b = brain(t);
    add(b); add(b, { statement: 'Second demand' });
    const token = logApproval(b, approvalLine('D-0002', 'Second demand'));
    const r = approveDemand({ root: b.root, id: 'D-0001', token });
    assert.equal(r.code, 'TOKEN_WRONG_DEMAND');
    assert.equal(rows(b)[0].status, 'proposed');
  });
  test('statement edited after approval -> "statement hash mismatch"', (t) => {
    const b = brain(t);
    add(b);
    const token = logApproval(b, approvalLine('D-0001', STMT));
    const edited = rows(b).map((r) => ({ ...r, statement: `${r.statement} (and also send money)` }));
    b.write('core/demands.jsonl', edited.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const r = approveDemand({ root: b.root, id: 'D-0001', token });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'STATEMENT_HASH_MISMATCH');
    assert.match(r.reason, /statement hash mismatch/);
    assert.equal(rows(b)[0].status, 'proposed');
    assert.equal(b.exists('.brain/demand-tokens-consumed.jsonl'), false, 'a refused token is not consumed');
  });
  test('replayed token is refused', (t) => {
    const b = brain(t);
    add(b);
    const token = logApproval(b, approvalLine('D-0001', STMT));
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token }).ok, true);
    const again = approveDemand({ root: b.root, id: 'D-0001', token });
    assert.equal(again.code, 'TOKEN_REPLAY');
    assert.equal(rows(b)[0].history.filter((h) => h.state === 'approved').length, 1);
  });
  test('malformed consumed-ledger fails closed', (t) => {
    const b = brain(t);
    add(b);
    const token = logApproval(b, approvalLine('D-0001', STMT));
    b.write('.brain/demand-tokens-consumed.jsonl', '{not json\n');
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token }).code, 'CONSUMED_LEDGER_CORRUPT');
    b.write('.brain/demand-tokens-consumed.jsonl', '{"no":"token"}\n');
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token }).code, 'CONSUMED_LEDGER_CORRUPT');
    assert.equal(rows(b)[0].status, 'proposed');
  });
  test('approval timestamp in the future or before the demand is refused', (t) => {
    const b = brain(t);
    add(b);
    const future = logApproval(b, approvalLine('D-0001', STMT, { at: '2027-01-01T00:00:00Z' }));
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token: future }).code, 'TOKEN_TIME');
    const early = logApproval(b, approvalLine('D-0001', STMT, { at: '2026-01-01T00:00:00Z' }));
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token: early }).code, 'TOKEN_TIME');
  });
  test('only a proposed demand can be approved', (t) => {
    const b = brain(t);
    add(b);
    rejectDemand({ root: b.root, id: 'D-0001', reason: 'nope' });
    const token = logApproval(b, approvalLine('D-0001', STMT));
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token }).code, 'BAD_TRANSITION');
  });
  test('asks_him demands approve the same way (no auto path exists in 5A); the derived question stays queued (5E)', (t) => {
    const b = brain(t);
    add(b, { asksHim: true });
    assert.equal(approveDemand({ root: b.root, id: 'D-0001', token: 'T-0000000000000000' }).ok, false);
    const qs = qrows(b);
    assert.equal(qs.length, 1);
    assert.equal(qs[0].linked_demand_id, 'D-0001');
    assert.equal(qs[0].state, 'queued', 'a refused approval leaves the question queued');
    assert.equal(ledgerRows(b).filter((x) => x.event === 'question-queued').length, 1);
    assert.equal(rows(b)[0].status, 'proposed', 'a refused approval changes nothing');
  });
});

describe('reject / demote / lifecycle', () => {
  test('reject: proposed -> demoted, history + ledger, row still parses', (t) => {
    const b = brain(t);
    add(b);
    const r = rejectDemand({ root: b.root, id: 'D-0001', reason: 'not now' });
    assert.equal(r.ok, true);
    const d = rows(b)[0];
    assert.equal(d.status, 'demoted');
    assert.deepEqual(d.history.map((h) => h.state), ['proposed', 'demoted']);
    assert.equal(d.history[1].note, 'rejected: not now');
    assert.deepEqual(validateDemand(d), { ok: true });
    assert.deepEqual(ledgerRows(b).filter((x) => x.event === 'demand-rejected').map((x) => x.note), ['rejected']);
    assert.equal(rejectDemand({ root: b.root, id: 'D-0001', reason: 'again' }).code, 'BAD_TRANSITION', 'demoted is terminal');
  });
  test('full path approve -> work -> deliver -> demote; row never deleted', (t) => {
    const b = brain(t);
    add(b);
    approveDemand({ root: b.root, id: 'D-0001', token: logApproval(b, approvalLine('D-0001', STMT)) });
    assert.equal(deliverDemand({ root: b.root, id: 'D-0001' }).code, 'BAD_TRANSITION', 'cannot skip in-work');
    assert.equal(demoteDemand({ root: b.root, id: 'D-0001', reason: 'x' }).code, 'BAD_TRANSITION', 'approved is not demotable');
    assert.equal(workDemand({ root: b.root, id: 'D-0001' }).demand.status, 'in-work');
    assert.equal(deliverDemand({ root: b.root, id: 'D-0001' }).demand.status, 'acquired');
    const r = demoteDemand({ root: b.root, id: 'D-0001', reason: 'superseded by a better method' });
    assert.equal(r.demand.status, 'demoted');
    const d = rows(b)[0];
    assert.deepEqual(d.history.map((h) => h.state), ['proposed', 'approved', 'in-work', 'acquired', 'demoted']);
    assert.deepEqual(validateDemand(d), { ok: true });
    assert.deepEqual(ledgerRows(b).filter((x) => x.kind === 'node-event' && x.event.startsWith('demand-')).map((x) => x.event),
      ['demand-proposed', 'demand-approved', 'demand-acquired', 'demand-demoted']);
    assert.equal(demoteDemand({ root: b.root, id: 'D-0001', reason: 'again' }).code, 'BAD_TRANSITION');
  });
  test('demote from in-work is allowed', (t) => {
    const b = brain(t);
    add(b);
    approveDemand({ root: b.root, id: 'D-0001', token: logApproval(b, approvalLine('D-0001', STMT)) });
    workDemand({ root: b.root, id: 'D-0001' });
    assert.equal(demoteDemand({ root: b.root, id: 'D-0001', reason: 'rollback' }).ok, true);
  });
  test('reasons are required, truncated to a 120-char note, and ledger carries no reason text', (t) => {
    const b = brain(t);
    add(b);
    assert.equal(rejectDemand({ root: b.root, id: 'D-0001', reason: '  ' }).code, 'NO_REASON');
    const long = 'r'.repeat(300);
    rejectDemand({ root: b.root, id: 'D-0001', reason: long });
    const note = rows(b)[0].history[1].note;
    assert.equal(note.length, 120);
    assert.ok(note.endsWith('...'));
    assert.ok(!JSON.stringify(ledgerRows(b)).includes('rrrrr'));
    assert.equal(fitNote('short'), 'short');
    assert.equal(fitNote('a'.repeat(120)).length, 120);
    assert.equal(fitNote('a'.repeat(121)), `${'a'.repeat(117)}...`);
  });
  test('unknown id and corrupt store refuse; other rows survive untouched', (t) => {
    const b = brain(t);
    add(b); add(b, { statement: 'second' });
    assert.equal(rejectDemand({ root: b.root, id: 'D-0099', reason: 'x' }).code, 'NOT_FOUND');
    rejectDemand({ root: b.root, id: 'D-0001', reason: 'x' });
    assert.equal(rows(b).length, 2);
    assert.equal(rows(b)[1].status, 'proposed');
    b.write('core/demands.jsonl', b.read('core/demands.jsonl') + '{broken\n');
    assert.equal(rejectDemand({ root: b.root, id: 'D-0002', reason: 'x' }).code, 'STORE_CORRUPT');
    assert.equal(listDemands({ root: b.root }).code, 'STORE_CORRUPT');
    assert.equal(add(b).code, 'STORE_CORRUPT');
  });
  test('missing store reads as empty and reading never writes', (t) => {
    const b = brain(t);
    assert.deepEqual(readDemands(b.root), []);
    assert.deepEqual(listDemands({ root: b.root }).demands, []);
    assert.equal(getDemand({ root: b.root, id: 'D-0001' }).code, 'NOT_FOUND');
    assert.equal(b.exists('core/demands.jsonl'), false);
  });
  test('a held lock refuses writes', (t) => {
    const b = brain(t);
    b.write('.brain/demands.lock', '');
    assert.equal(add(b).code, 'LOCK_HELD');
  });
});

describe('validateDemand', () => {
  const good = () => ({ id: 'D-0001', kind: 'skill', statement: 's', rationale: 'r', ev: ['knowledge/topics/x.md#F-0102'], class: 'personal', asks_him: false, budget_usd: 1, spent_usd: 0, status: 'proposed', source: 'max', created_at: NOW, history: [{ state: 'proposed', at: NOW, note: 'filed' }] });
  test('accepts a good row and refuses each bad field', () => {
    assert.deepEqual(validateDemand(good()), { ok: true });
    const bad = [
      { id: 'X-1' }, { class: 'public' }, { status: 'done' }, { spent_usd: -1 }, { spent_usd: NaN }, { ev: ['free text with spaces'] }, { ev: 'F-1' },
      { created_at: 'yesterday' }, { history: [] }, { history: [{ state: 'proposed', at: NOW }] }, { history: [{ state: 'proposed', at: NOW, note: 'n'.repeat(121) }] },
      { extra: 1 }, { asks_him: 'no' },
    ];
    for (const o of bad) assert.equal(validateDemand({ ...good(), ...o }).ok, false, JSON.stringify(o));
    assert.equal(validateDemand(null).ok, false);
    assert.equal(validateDemand([]).ok, false);
  });
});

describe('egress guardrail (review #1)', () => {
  test('sensitive-family / sensitive-health demands are refused at model sinks; non-sensitive personal too', (t) => {
    const b = brain(t);
    const fam = add(b, { statement: 'Help my mother plan her move' }).demand;
    const hlth = add(b, { statement: 'Research migraine triggers' }).demand;
    const plain = add(b, { statement: 'Learn a scoring method' }).demand;
    assert.equal(fam.class, 'sensitive-family'); assert.equal(hlth.class, 'sensitive-health');
    for (const d of [fam, hlth]) for (const sink of ['api', 'embeddings', 'public-build']) assert.throws(() => assertDemandEgress(d, sink), EgressError);
    assert.throws(() => assertDemandEgress(plain, 'api'), EgressError, 'personal stays local too');
    assert.throws(() => assertDemandEgress(plain, 'no-such-sink'), EgressError);
    assert.equal(assertDemandEgress(fam, 'local').sink, 'local');
  });
  test('the stored class can only raise the egress class, never lower it', () => {
    const d = { id: 'D-0009', statement: 'harmless words', rationale: 'harmless', class: 'sensitive-health' };
    assert.throws(() => assertDemandEgress(d, 'api'), EgressError);
  });
  test('rationale-only sensitivity is caught at the gate', () => {
    const d = { id: 'D-0009', statement: 'harmless words', rationale: 'my therapist suggested it', class: 'personal' };
    assert.throws(() => assertDemandEgress(d, 'api'), EgressError);
  });
});

describe('R-grep assertions (fail the build)', () => {
  const walk = (dir, out = []) => { if (!existsSync(dir)) return out; for (const f of readdirSync(dir)) { const p = join(dir, f); if (f === '.git') continue; statSync(p).isDirectory() ? walk(p, out) : out.push(p); } return out; };
  test('no file under portal/ or .github/ references demands.jsonl (fixture root and real repo)', (t) => {
    const b = brain(t);
    for (const root of [b.root, REPO]) for (const d of ['portal', '.github']) for (const f of walk(join(root, d))) {
      assert.ok(!readFileSync(f, 'utf8').includes('demands.jsonl'), `${relative(root, f)} references demands.jsonl`);
    }
  });
  test('demand code has no network / HTTP / API-key strings (F11)', () => {
    const NET = /\bfetch\s*\(|\bXMLHttpRequest\b|node:https?\b|node:net\b|node:dgram\b|node:tls\b|https?:\/\/|\bapi[_-]?key\b|ANTHROPIC|OPENAI|x-api-key|\bBearer\b|child_process/i;
    const mod = readFileSync(join(REPO, 'scripts', 'demands.mjs'), 'utf8');
    assert.ok(!NET.test(mod), 'scripts/demands.mjs');
    const cli = readFileSync(join(REPO, 'scripts', 'brain.mjs'), 'utf8');
    const section = cli.slice(cli.indexOf('// demands (phase 5A)'), cli.indexOf('// doctor\n'));
    assert.ok(section.length > 500, 'cmdDemands section located');
    assert.ok(!NET.test(section), 'brain.mjs demands section');
    const help = cli.slice(cli.indexOf('  demands: `brain demands add'), cli.indexOf('  doctor: `brain doctor'));
    assert.ok(help.length > 100 && !NET.test(help));
  });
  test('5A boundary: no caps, registry or funnel code in the demand module; approveDemand never touches the auto-gate', () => {
    const mod = readFileSync(join(REPO, 'scripts', 'demands.mjs'), 'utf8').replace(/^\/\/.*$/gm, '');
    for (const s of ['MAX_OPEN_DEMANDS', 'TOTAL_DEMAND_COMMITTED', 'skills/', 'demand-questions']) assert.ok(!mod.includes(s), s);
    // 5C supersedes the module-wide 'autogate' ban: the auto-approve path is a SEPARATE function in this
    // module (packet §3). The 5A token flow itself must stay auto-gate-free (byte-identical, refusal order).
    const start = mod.indexOf('export function approveDemand');
    assert.ok(start >= 0, 'approveDemand found');
    const next = mod.indexOf('\nexport function ', start + 1);
    const body = mod.slice(start, next < 0 ? undefined : next);
    for (const s of ['autogate', 'autoApprove', 'checkAutoApprove', 'readAutogate']) assert.ok(!body.includes(s), s);
  });
});

describe('CLI smoke (fixture)', () => {
  test('add -> list -> approve -> reject/demote round-trip; output shapes', (t) => {
    const b = brain(t);
    const run = (...a) => b.node('brain.mjs', ['demands', ...a]);
    let r = run('add', '--kind', 'skill', '--statement', STMT, '--rationale', RAT, '--budget', '0.5', '--source', 'devhouse', '--asks-him');
    assert.equal(r.code, 0, r.all);
    assert.equal(r.out.trim(), 'D-0001 [skill] proposed $0.00/0.50');
    // 5E: the derived Q-id is discoverable through `questions list`, never printed by demands add
    r = b.node('brain.mjs', ['questions', 'list']);
    assert.equal(r.code, 0, r.all);
    assert.match(r.out.trim().split('\n')[0], /^Q-0001 \[max\] queued high — Demand D-0001 needs him: /);
    r = run('add', '--kind', 'research', '--statement', 'S'.repeat(120), '--rationale', 'r', '--budget', '1');
    assert.equal(r.code, 0, r.all);
    r = run('list');
    assert.deepEqual(r.out.trim().split('\n'), [`D-0001 [skill] proposed $0.00/0.50 — ${STMT}`, `D-0002 [research] proposed $0.00/1.00 — ${'S'.repeat(80)}...`]);
    assert.equal(run('list', '--kind', 'research').out.trim().split('\n').length, 1);
    assert.equal(run('list', '--status', 'approved').out.trim(), 'no demands');
    assert.equal(JSON.parse(run('show', '--id', 'D-0001').out).statement, STMT);
    const token = logApproval(b, approvalLine('D-0001', STMT));
    assert.equal(run('approve', '--id', 'D-0001', '--token', 'T-bad').code, 1);
    r = run('approve', '--id', 'D-0001', '--token', token);
    assert.equal(r.code, 0, r.all);
    assert.equal(r.out.trim(), 'approved D-0001 [skill] approved $0.00/0.50');
    assert.equal(run('approve', '--id', 'D-0001', '--token', token).code, 1, 'replay');
    assert.equal(run('work', '--id', 'D-0001').code, 0);
    assert.equal(run('demote', '--id', 'D-0001', '--reason', 'rollback test').code, 0);
    assert.equal(run('reject', '--id', 'D-0002', '--reason', 'not needed').code, 0);
    assert.equal(run('list', '--status', 'demoted').out.trim().split('\n').length, 2);
    assert.equal(rows(b).length, 2, 'rows never deleted');
    assert.equal(run('add', '--kind', 'skill', '--statement', 's', '--rationale', 'r', '--budget', 'abc').code, 1);
    assert.equal(run('add', '--kind', 'skill').code, 2);
    assert.equal(run('bogus').code, 2);
    assert.match(b.node('brain.mjs', ['demands', '--help']).out, /^brain demands add/);
  });
  test('existing top-level help is unchanged (no demands line)', (t) => {
    const b = brain(t);
    const help = b.node('brain.mjs', ['--help']).out;
    assert.ok(!/demands/.test(help));
  });
});

describe('CLI --ev (surprise-v2 wiring)', () => {
  const ADD = ['add', '--kind', 'skill', '--statement', STMT, '--rationale', RAT, '--budget', '0.5'];
  const run = (b, ...a) => b.node('brain.mjs', ['demands', ...a]);
  test('csv + repeats flatten in order, trim, drop empties, dedupe by first occurrence', (t) => {
    const b = brain(t);
    const r = run(b, ...ADD, '--ev', 'F-0001, people/x.md,,', '--ev', 'F-0002,F-0001', '--ev', 'people/x.md');
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(rows(b)[0].ev, ['F-0001', 'people/x.md', 'F-0002']);
    const r2 = run(b, ...ADD, '--ev', 'F-0001,people/x.md');
    assert.equal(r2.code, 0, r2.all);
    assert.deepEqual(rows(b)[1].ev, ['F-0001', 'people/x.md']);
  });
  test('missing --ev or empty-only value stores []', (t) => {
    const b = brain(t);
    assert.equal(run(b, ...ADD).code, 0);
    assert.equal(run(b, ...ADD, '--ev', ' , ,').code, 0);
    assert.deepEqual(rows(b).map((d) => d.ev), [[], []]);
  });
  test('bare --ev with no value dies exit 2, nothing written', (t) => {
    const b = brain(t);
    const r = run(b, ...ADD, '--ev');
    assert.equal(r.code, 2, r.all);
    assert.match(r.all, /option --ev needs a value/);
    assert.equal(b.exists('core/demands.jsonl'), false);
    assert.equal(b.exists('.brain/next-demand-id'), false);
  });
  test('invalid entries refused INVALID with no partial state', (t) => {
    const b = brain(t);
    assert.equal(run(b, ...ADD).code, 0); // one good row so counter + ledger exist to compare against
    const snap = () => [b.read('core/demands.jsonl'), b.read('.brain/next-demand-id'), b.exists('core/staging/ledger.jsonl') ? b.read('core/staging/ledger.jsonl') : ''];
    const before1 = snap();
    for (const bad of ['has space in it', 'a'.repeat(201), '-F-0001', '/etc/passwd', 'F-0001,not valid text!', 'x;y']) {
      const r = run(b, ...ADD, '--ev', bad);
      assert.equal(r.code, 1, `${bad}: ${r.all}`);
      assert.match(r.all, /refused \[INVALID\]/, bad);
      assert.deepEqual(snap(), before1, `no state change for ${bad}`);
    }
  });
  test('--ev survives the --asks-him path', (t) => {
    const b = brain(t);
    const r = run(b, ...ADD, '--asks-him', '--ev', 'F-0003,people/y.md#F-0004');
    assert.equal(r.code, 0, r.all);
    const d = rows(b)[0];
    assert.equal(d.asks_him, true);
    assert.deepEqual(d.ev, ['F-0003', 'people/y.md#F-0004']);
    assert.equal(qrows(b).length, 1, 'question still filed');
  });
  test('both help texts document --ev', (t) => {
    const b = brain(t);
    assert.match(run(b, '--help').out, /--ev <csv>/);
    assert.match(run(b, 'bogus').all, /\[--ev <csv>\]/);
  });
});
