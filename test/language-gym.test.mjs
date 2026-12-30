// language-gym.test.mjs — language-gym spec v1 rev.2, 8 test groups. Zero model calls, zero network:
// candidate/judge are local stubs; every root is a throwaway fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const G = await import('../scripts/language-gym.mjs');
const P = await import('../scripts/gold-promote.mjs');
const B = await import('../scripts/awareness-benchmark.mjs');
const { gradeD1, gradeD2, gradeD3, gradeD4, parseWire, withSha, loadGold, runGym, runLanguageGym, appendRun, sampleRows } = G;

const fx = () => mkdtempSync(join(tmpdir(), 'language-gym-test-'));
const clean = (r) => rmSync(r, { recursive: true, force: true });
const goldText = () => readFileSync(join(REPO, 'brain/language-gold/v1.jsonl'), 'utf8');
function goldRoot(text = goldText()) {
  const root = fx();
  mkdirSync(join(root, 'brain/language-gold'), { recursive: true });
  writeFileSync(join(root, 'brain/language-gold/v1.jsonl'), text);
  return root;
}
const rowsOf = (root) => readFileSync(join(root, 'brain/language-gold/v1.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const writeRows = (root, rows) => writeFileSync(join(root, 'brain/language-gold/v1.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const mk = (o) => withSha({ drill: null, drill_language: 'en', supersedes: null, source: 'hand-seed', ...o });

const GOLD_WIRE = '@demand|id:D-042|want:ingestion-ledger|why:every entering fact must be traceable|accept:tests green, zero unvalidated writes|cost:$0|pri:1';

// ---------- 1. D1 parse grading ----------
test('D1: perfect translation passes with jaccard 1', () => {
  const g = gradeD1(GOLD_WIRE, GOLD_WIRE);
  assert.equal(g.pass, true); assert.equal(g.jaccard_mean, 1); assert.equal(g.passed_checks, 4);
});
test('D1: field-order-swapped == gold (Map parse canonicalizes order, A1)', () => {
  const swapped = '@demand|pri:1|cost:$0|accept:tests green, zero unvalidated writes|why:every entering fact must be traceable|want:ingestion-ledger|id:D-042';
  const g = gradeD1(GOLD_WIRE, swapped);
  assert.equal(g.pass, true); assert.equal(g.jaccard_mean, 1);
});
test('D1: missing required field fails the required check but can still pass 3/4', () => {
  const g = gradeD1(GOLD_WIRE, '@demand|id:D-042|want:ingestion-ledger|why:every entering fact must be traceable|accept:tests green, zero unvalidated writes|cost:$0');
  assert.equal(g.checks.required, false);
  assert.equal(g.pass, true); // head, no_prose, jaccard 5/6 mean .83 >= .8 => 3/4
  const g2 = gradeD1(GOLD_WIRE, '@demand|id:D-042|want:ingestion-ledger');
  assert.equal(g2.pass, false); // required + jaccard both fail
});
test('D1: prose leak fails no_prose; wrong type fails head-compare', () => {
  const leak = gradeD1(GOLD_WIRE, GOLD_WIRE + '|Sure, here you go!');
  assert.equal(leak.checks.no_prose, false);
  const prefixed = gradeD1(GOLD_WIRE, 'Sure! ' + GOLD_WIRE);
  assert.equal(prefixed.checks.head, false);
  const wrong = gradeD1(GOLD_WIRE, '@report|id:D-042|want:ingestion-ledger|why:every entering fact must be traceable|accept:tests green, zero unvalidated writes|cost:$0|pri:1');
  assert.equal(wrong.checks.jaccard, false); // type mismatch
  assert.equal(wrong.checks.required, false); // @report needs status
  assert.equal(wrong.pass, false);
});
test('D1: jaccard is the MEAN of per-field scores, not a concatenated-string jaccard', () => {
  const gold = '@fix|of:D-1|was:aa bb|now:cc dd|why:ee ff';
  const cand = '@fix|of:D-1|was:aa bb|now:cc|why:zz';
  const g = gradeD1(gold, cand);
  // per-field: of 1, was 1, now 1/2, why 0  => mean .625
  assert.deepEqual(g.per_field, { of: 1, was: 1, now: 0.5, why: 0 });
  assert.equal(g.jaccard_mean, 0.625);
  const skew = gradeD1('@fix|of:a|was:b|now:c|why:d e f g h i j k l', '@fix|of:a|was:b|now:c|why:z');
  assert.equal(skew.jaccard_mean, 0.75); // concatenated Jaccard would be 3/12 = .25
});

// ---------- 2. D2 round trip ----------
test('D2: equal sets + type + per-field jaccard >= 0.6 passes (paraphrase tolerated)', () => {
  const back = '@demand|id:D-042|want:ingestion ledger|why:each entering fact must be traceable|accept:tests green, zero unvalidated writes|cost:$0|pri:1';
  assert.equal(gradeD2(GOLD_WIRE, 'I need a ledger.', back).pass, true);
});
test('D2: dropped field fails; type mismatch fails', () => {
  const dropped = GOLD_WIRE.replace('|pri:1', '');
  assert.equal(gradeD2(GOLD_WIRE, 'ok', dropped).checks.field_set, false);
  assert.equal(gradeD2(GOLD_WIRE, 'ok', dropped).pass, false);
  const typed = GOLD_WIRE.replace('@demand', '@report');
  const g = gradeD2(GOLD_WIRE, 'ok', typed);
  assert.equal(g.checks.type, false); assert.equal(g.pass, false);
});
test('D2: want:garbage vs want:ingestion-ledger is a FALSE-PASS trap — values must fail (M2)', () => {
  const g = gradeD2(GOLD_WIRE, 'ok', GOLD_WIRE.replace('want:ingestion-ledger', 'want:garbage'));
  assert.equal(g.checks.field_set, true); assert.equal(g.checks.type, true);
  assert.equal(g.checks.values, false); assert.equal(g.pass, false);
});
test('D2: @ leak in the English fails', () => {
  const g = gradeD2(GOLD_WIRE, 'Here is the @demand for you', GOLD_WIRE);
  assert.equal(g.checks.no_at_leak, false); assert.equal(g.pass, false);
});

// ---------- 3. D3 listen ----------
const lrow = { question: 'q', target: 'ledger' };
test('D3: word-boundary match passes; substring without boundary fails', () => {
  assert.equal(gradeD3(lrow, 'It is the ledger.').pass, true);
  assert.equal(gradeD3(lrow, 'LEDGER').pass, true);
  assert.equal(gradeD3(lrow, 'the subledgers').pass, false);
  assert.equal(gradeD3(lrow, 'the ledgers').pass, false);
});
test('D3: contradiction vs ACCEPTED fact fails (logs fact id); PROPOSAL/draft does not (M3)', () => {
  const root = fx();
  try {
    mkdirSync(join(root, 'knowledge'));
    writeFileSync(join(root, 'knowledge/facts.jsonl'), [
      { id: 'F-0001', status: 'accepted', unacceptable: ['mutable ledger'] },
      { id: 'F-0002', status: 'proposed', unacceptable: ['append-only ledger'] },
      { id: 'F-0003', status: 'draft', unacceptable: ['ledger'] },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    const facts = G.loadAcceptedFacts(root);
    assert.deepEqual(facts.map((f) => f.id), ['F-0001']);
    const bad = gradeD3(lrow, 'the ledger is a mutable ledger', facts);
    assert.equal(bad.pass, false); assert.equal(bad.contradiction_fact, 'F-0001');
    const ok = gradeD3(lrow, 'the append-only ledger', facts); // only a proposal objects
    assert.equal(ok.pass, true); assert.equal(ok.contradiction_fact, null);
  } finally { clean(root); }
});
test('D3: near-miss is returned as {kind:D3_near_miss,...} and logged to the run record (A2)', async () => {
  const nm = gradeD3(lrow, 'the ledgers').near_miss;
  assert.deepEqual(nm, { kind: 'D3_near_miss', target: 'ledger', answer: 'ledgers', edit_distance: 1 });
  const root = goldRoot();
  try {
    const candidate = async ({ drill, row }) => (drill === 'D3' ? row.target + 's' : G.goldCandidate({ drill, row }));
    const res = await runGym({ root, drills: ['D3'], candidate, judge: null, now: '2026-10-21T00:00:00Z' });
    assert.ok(res.record.near_misses.length > 0);
    assert.equal(res.record.near_misses[0].kind, 'D3_near_miss');
    const logged = JSON.parse(readFileSync(join(root, G.RUN_LOG), 'utf8').trim());
    assert.equal(logged.near_misses.length, res.record.near_misses.length);
  } finally { clean(root); }
});

// ---------- 4. D4 proxies ----------
const base = { drill_language: 'en', before: 'x'.repeat(100) };
test('D4 compression boundary: 0.69 passes, 0.71 fails', () => {
  const row = { ...base, drill: 'compression' };
  assert.equal(gradeD4(row, 'y'.repeat(69)).pass, true);
  assert.equal(gradeD4(row, 'y'.repeat(70)).pass, true);
  assert.equal(gradeD4(row, 'y'.repeat(71)).pass, false);
  assert.equal(gradeD4(row, 'y'.repeat(69)).ratio, 0.69);
});
test('D4 no-hedge: each hedge word flagged, clean text passes', () => {
  const row = { ...base, drill: 'no-hedge' };
  for (const h of G.HEDGES) assert.equal(gradeD4(row, `It is ${h} fine.`).pass, false, h);
  assert.equal(gradeD4(row, 'The ledger is fixed.').pass, true);
  assert.equal(gradeD4(row, 'Maybe so.').pass, false); // case-insensitive
  assert.equal(gradeD4(row, 'The mighty ledger.').pass, true); // 'might' needs a word boundary
});
test('D4 lead-line: <= 25 words AND lead_keyword (M4)', () => {
  const row = { ...base, drill: 'lead-line', lead_keyword: 'ledger' };
  const w = (n) => Array.from({ length: n }, (_, i) => (i === 0 ? 'ledger' : 'w')).join(' ');
  assert.equal(gradeD4(row, w(25)).pass, true);
  assert.equal(gradeD4(row, w(26)).pass, false);
  assert.equal(gradeD4(row, 'The point is clear.\nThe ledger is here.').pass, false); // keyword only on line 2
  assert.equal(gradeD4(row, 'The point is clear.').pass, false); // keyword absent
});
test('D4 analogy and contradiction-first proxies', () => {
  const a = { ...base, drill: 'analogy' }, c = { ...base, drill: 'contradiction-first' };
  assert.equal(gradeD4(a, 'It is like a desk.').pass, true);
  assert.equal(gradeD4(a, 'Imagine a desk.').pass, true);
  assert.equal(gradeD4(a, 'It is a desk.').pass, false);
  assert.equal(gradeD4(c, 'It looks easy, but it is hard. Done.').pass, true);
  assert.equal(gradeD4(c, 'It is easy. However, hard.').pass, false); // contrast is in the 2nd sentence
});
test('D4: drill_language != "en" is skipped (A3)', () => {
  const g = gradeD4({ ...base, drill: 'analogy', drill_language: 'wire' }, 'nothing');
  assert.equal(g.skipped, true); assert.equal(g.pass, null);
});
test('D4: pass needs >= 4/5 drills; all gold afters pass their own proxy', async () => {
  const root = goldRoot();
  try {
    const { rows } = loadGold(root);
    for (const r of rows.filter((x) => x.kind === 'write')) assert.equal(gradeD4(r, r.after).pass, true, r.id);
    // candidate that fails exactly one drill (analogy) still passes the drill; failing two does not
    const failDrills = (bad) => async ({ drill, row }) => (drill === 'D4' && bad.includes(row.drill) ? 'nothing here' : G.goldCandidate({ drill, row }));
    const one = await runGym({ root, drills: ['D4'], candidate: failDrills(['analogy']), judge: null, log: false });
    assert.equal(one.record.drills.D4.drills_passed, 4); assert.equal(one.record.drills.D4.pass, true);
    const two = await runGym({ root, drills: ['D4'], candidate: failDrills(['analogy', 'lead-line']), judge: null, log: false });
    assert.equal(two.record.drills.D4.pass, false);
  } finally { clean(root); }
});

// ---------- 5. gold bank ----------
test('gold: bundled v1.jsonl is valid and meets the M7 minimums', () => {
  const g = loadGold(REPO);
  const n = (k) => g.active.filter((r) => r.kind === k).length;
  assert.ok(g.rows.length >= 40);
  assert.ok(n('wire2en') >= 8 && n('en2wire') >= 8 && n('listen') >= 8 && n('write') >= 8);
  for (const d of G.DRILLS) assert.ok(g.active.some((r) => r.kind === 'write' && r.drill === d), d);
  assert.deepEqual(g.rows.map((r) => r.id).slice(0, 2), ['LG-0001', 'LG-0002']);
});
test('gold: no in-place edit API (append-only surface)', () => {
  for (const mod of [G, P]) for (const k of Object.keys(mod)) assert.ok(!/^(edit|update|delete|remove|overwrite)/i.test(k), k);
});
test('gold: valid supersedes chain resolves to the latest row; superseded rows skipped in sampling (M1)', () => {
  const root = goldRoot();
  try {
    const rows = rowsOf(root);
    const a = mk({ id: 'LG-0041', kind: 'listen', question: 'q?', target: 'alpha' });
    const b = mk({ id: 'LG-0042', kind: 'listen', question: 'q2?', target: 'beta', supersedes: 'LG-0041' });
    const c = mk({ id: 'LG-0043', kind: 'listen', question: 'q3?', target: 'gamma', supersedes: 'LG-0042' });
    writeRows(root, [...rows, a, b, c]);
    const g = loadGold(root);
    assert.equal(G.resolveLatest(g.rows, 'LG-0041').id, 'LG-0043');
    assert.ok(g.superseded.has('LG-0041') && g.superseded.has('LG-0042') && !g.superseded.has('LG-0043'));
    const ids = sampleRows(g.active.filter((r) => r.kind === 'listen'), { limit: 99 }).map((r) => r.id);
    assert.ok(!ids.includes('LG-0041') && !ids.includes('LG-0042') && ids.includes('LG-0043'));
  } finally { clean(root); }
});
test('gold: missing-id and cyclic supersedes -> GOLD_CORRUPT exit 2, zero writes', async () => {
  const root = goldRoot();
  try {
    const rows = rowsOf(root);
    writeRows(root, [...rows, mk({ id: 'LG-0041', kind: 'listen', question: 'q?', target: 'a', supersedes: 'LG-9999' })]);
    let res = await runGym({ root, candidate: G.goldCandidate, judge: null });
    assert.equal(res.code, 'GOLD_CORRUPT'); assert.equal(res.exitCode, 2);
    writeRows(root, [...rows,
      mk({ id: 'LG-0041', kind: 'listen', question: 'q?', target: 'a', supersedes: 'LG-0042' }),
      mk({ id: 'LG-0042', kind: 'listen', question: 'q?', target: 'b', supersedes: 'LG-0041' })]);
    res = await runGym({ root, candidate: G.goldCandidate, judge: null });
    assert.equal(res.code, 'GOLD_CORRUPT'); assert.equal(res.exitCode, 2);
    assert.equal(existsSync(join(root, G.RUN_LOG)), false); // zero writes
  } finally { clean(root); }
});
test('gold: schema-invalid / sha-mismatch row and duplicate id -> GOLD_CORRUPT exit 2', async () => {
  const root = goldRoot();
  try {
    const rows = rowsOf(root);
    const tampered = { ...rows[0], en: rows[0].en + ' tampered' };
    writeRows(root, [tampered, ...rows.slice(1)]);
    assert.equal((await runGym({ root, candidate: G.goldCandidate, judge: null })).exitCode, 2);
    writeRows(root, [...rows, { ...rows[0] }]); // duplicate id
    const res = await runGym({ root, candidate: G.goldCandidate, judge: null });
    assert.equal(res.code, 'GOLD_CORRUPT'); assert.match(res.message, /duplicate id/);
    const noKeyword = mk({ id: 'LG-0041', kind: 'write', drill: 'lead-line', before: 'a', after: 'b' });
    assert.match(G.validateRow(noKeyword), /lead_keyword/);
  } finally { clean(root); }
});
test('gold: minimums unmet -> SAMPLE_TOO_SMALL exit 1, zero writes (M7)', async () => {
  const root = goldRoot();
  try {
    const rows = rowsOf(root).filter((r) => r.kind !== 'listen' || r.id <= 'LG-0027'); // drop to 7 listen rows
    writeRows(root, rows);
    const res = await runGym({ root, candidate: G.goldCandidate, judge: null });
    assert.equal(res.code, 'SAMPLE_TOO_SMALL'); assert.equal(res.exitCode, 1);
    assert.equal(existsSync(join(root, '.brain')), false);
    // D4 must cover all 5 drills
    const noAnalogy = rowsOf(goldRoot()).filter((r) => r.drill !== 'analogy');
    writeRows(root, noAnalogy.concat(Array.from({ length: 4 }, (_, i) => mk({ id: `LG-01${i}0`, kind: 'write', drill: 'no-hedge', before: 'b', after: 'a' }))));
    assert.match((await runGym({ root, drills: ['D4'], candidate: G.goldCandidate, judge: null })).message, /analogy/);
  } finally { clean(root); }
});
test('gold-promote: valid row appends; duplicate id / bad sha / cycle -> GOLD_CORRUPT zero append', async () => {
  const root = goldRoot();
  try {
    const before = goldText();
    const calls = [];
    const consult = (id, o) => { calls.push(id); return { advisory: true, concerns: [] }; };
    const r = await P.runGoldPromote({ root, consult, now: '2026-10-21T00:00:00Z',
      argv: ['--row', JSON.stringify({ kind: 'listen', drill: null, drill_language: 'en', question: 'Which?', target: 'zeta', source: 'wire-traffic' })] });
    assert.equal(r.exitCode, 0); assert.equal(r.row.id, 'LG-0041');
    assert.deepEqual(calls, ['LG-0041']); // consult called, advisory
    assert.equal(rowsOf(root).length, 41);
    assert.ok(existsSync(join(root, P.PROMOTE_LOG)));
    const after = readFileSync(join(root, 'brain/language-gold/v1.jsonl'), 'utf8');
    assert.ok(after.startsWith(before)); // appended, nothing rewritten

    const dup = await P.runGoldPromote({ root, consult, argv: ['--row', JSON.stringify(rowsOf(root)[0])] });
    assert.equal(dup.exitCode, 2); assert.equal(dup.code, 'GOLD_CORRUPT');
    const badSha = await P.runGoldPromote({ root, consult, argv: ['--row', JSON.stringify({ ...mk({ id: 'LG-0099', kind: 'listen', question: 'q', target: 't' }), sha: 'bad' })] });
    assert.equal(badSha.exitCode, 2);
    const self = await P.runGoldPromote({ root, consult, argv: ['--row', JSON.stringify({ id: 'LG-0098', kind: 'listen', drill_language: 'en', question: 'q', target: 't', supersedes: 'LG-0098', source: 'hand-seed' })] });
    assert.equal(self.exitCode, 2); // self-cycle
    const missing = await P.runGoldPromote({ root, consult, argv: ['--row', JSON.stringify({ kind: 'listen', drill_language: 'en', question: 'q', target: 't', supersedes: 'LG-7777', source: 'hand-seed' })] });
    assert.equal(missing.exitCode, 2);
    assert.equal(rowsOf(root).length, 41); // zero appends across all rejections
  } finally { clean(root); }
});
test('gold-promote: mistake-bank consult is advisory — throwing or concerning never gates', async () => {
  const root = goldRoot();
  try {
    const row = { kind: 'listen', drill_language: 'en', question: 'Which?', target: 'eta', source: 'hand-seed' };
    const boom = await P.runGoldPromote({ root, consult: () => { throw new Error('bank down'); }, argv: ['--row', JSON.stringify(row)] });
    assert.equal(boom.exitCode, 0); assert.equal(boom.appended, true);
    const concerned = await P.runGoldPromote({ root, consult: () => ({ warnings: [{ id: 'M-1' }] }), argv: ['--row', JSON.stringify({ ...row, target: 'theta' })] });
    assert.equal(concerned.exitCode, 0); assert.equal(rowsOf(root).length, 42);
    const log = readFileSync(join(root, P.PROMOTE_LOG), 'utf8');
    assert.match(log, /bank down/); assert.match(log, /"advisory_only":true/);
  } finally { clean(root); }
});
test('gold-promote: --source his-correction prompts for before/after/drill and goes through the gate', async () => {
  const root = goldRoot();
  try {
    const answers = ['kind of long before text', 'short after text', 'compression'];
    const asked = [];
    const ask = async (q) => { asked.push(q); return answers.shift(); };
    const r = await P.runGoldPromote({ root, ask, consult: () => ({ warnings: [] }), argv: ['--source', 'his-correction'] });
    assert.equal(r.exitCode, 0); assert.equal(asked.length, 3);
    const row = rowsOf(root).pop();
    assert.equal(row.source, 'his-correction'); assert.equal(row.kind, 'write'); assert.equal(row.drill, 'compression');
    assert.equal(row.sha, G.rowSha(row));
    // flags supplied => no prompt; invalid drill is stopped by the gate
    const asked2 = [];
    const bad = await P.runGoldPromote({ root, ask: async (q) => { asked2.push(q); return ''; }, argv: ['--source', 'his-correction', '--before', 'b', '--after', 'a', '--drill', 'nonsense'] });
    assert.equal(asked2.length, 0); assert.equal(bad.exitCode, 2);
    // lead-line demands a keyword (M4)
    const lead = await P.runGoldPromote({ root, ask: async () => 'ledger', consult: () => ({}), argv: ['--source', 'his-correction', '--before', 'b', '--after', 'a', '--drill', 'lead-line'] });
    assert.equal(lead.exitCode, 0); assert.equal(rowsOf(root).pop().lead_keyword, 'ledger');
  } finally { clean(root); }
});

// ---------- 6. benchmark metric 6 ----------
const runner = (score) => async () => ({ record: { language_score: score } });
function benchRoot() {
  const root = fx();
  mkdirSync(join(root, '.brain/eval'), { recursive: true });
  const ns = Array.from({ length: 36 }, (_, i) => `needle-${i}`);
  writeFileSync(join(root, '.brain/eval/questions.jsonl'), ns.map((n, i) => JSON.stringify({ id: `T${i + 1}`, q: 'p?', expect: [n] })).join('\n') + '\n');
  mkdirSync(join(root, 'knowledge/topics'), { recursive: true });
  writeFileSync(join(root, 'knowledge/topics/t.md'), `# t\n\n${ns.join('\n')}\n`);
  return root;
}
test('benchmark M6: first run records the floor with git_sha; later lower score -> LANGUAGE_REGRESSION exit 2 before composite', async () => {
  const root = benchRoot();
  try {
    const r1 = await B.runAwarenessBenchmark({ root, argv: ['--record'], languageRunner: runner(0.8), sha: 'abc123', now: '2026-10-21T00:00:00Z' });
    assert.equal(r1.exitCode, 0);
    const floors = readFileSync(join(root, B.FLOORS_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(floors, [{ metric: 'language_score', floor: 0.8, recorded_at: '2026-10-21T00:00:00Z', git_sha: 'abc123' }]);
    assert.equal(r1.snapshot.metrics.language_score.floor_initialized, true);
    const same = await B.runAwarenessBenchmark({ root, argv: ['--record'], languageRunner: runner(0.8) });
    assert.equal(same.exitCode, 0); assert.equal(readFileSync(join(root, B.FLOORS_FILE), 'utf8').trim().split('\n').length, 1);
    const n = readFileSync(join(root, B.BENCH_FILE), 'utf8').trim().split('\n').length;
    const reg = await B.runAwarenessBenchmark({ root, argv: ['--record'], languageRunner: runner(0.7) });
    assert.equal(reg.exitCode, 2); assert.equal(reg.code, 'LANGUAGE_REGRESSION');
    assert.equal(reg.snapshot, undefined); // returned before the composite was computed
    assert.equal(readFileSync(join(root, B.BENCH_FILE), 'utf8').trim().split('\n').length, n); // nothing recorded
    const up = await B.runAwarenessBenchmark({ root, argv: [], languageRunner: runner(0.9) });
    assert.equal(up.exitCode, 0);
  } finally { clean(root); }
});
test('benchmark M6: missing floors file on a non-first run -> FLOOR_UNINITIALIZED exit 2', async () => {
  const root = benchRoot();
  try {
    await B.runAwarenessBenchmark({ root, argv: ['--record'], languageRunner: runner(0.8) });
    rmSync(join(root, B.FLOORS_FILE));
    const r = await B.runAwarenessBenchmark({ root, argv: [], languageRunner: runner(0.8) });
    assert.equal(r.exitCode, 2); assert.equal(r.code, 'FLOOR_UNINITIALIZED');
  } finally { clean(root); }
});
test('benchmark M6: no-data language score never fails or writes a floor', async () => {
  const root = benchRoot();
  try {
    const r = await B.runAwarenessBenchmark({ root, argv: ['--record'], languageRunner: async () => ({ code: 'GRADER_UNAVAILABLE', message: 'x' }) });
    assert.equal(r.exitCode, 0); assert.equal(r.snapshot.metrics.language_score.status, 'no-data');
    assert.equal(existsSync(join(root, B.FLOORS_FILE)), false);
  } finally { clean(root); }
});
test('benchmark M6: regression is INDEPENDENT of the composite (composite pass, language still exits 2)', async () => {
  const root = benchRoot();
  try {
    await B.runAwarenessBenchmark({ root, argv: ['--record'], languageRunner: runner(1) });
    const r = await B.runAwarenessBenchmark({ root, argv: [], languageRunner: runner(0.5) });
    assert.equal(r.exitCode, 2); assert.equal(r.code, 'LANGUAGE_REGRESSION');
  } finally { clean(root); }
});
test('benchmark A6: composite-identity — weight-0 metric 6 cannot move the composite', () => {
  const m = [35, 0.12, 0.83, 0.5, 0.66];
  const withSix = B.weightedComposite([...m, 0.4], [1, 1, 1, 1, 1, 0]);
  assert.equal(withSix, B.weightedComposite(m, [1, 1, 1, 1, 1]));
  assert.equal(B.weightedComposite([...m, 0.99], [1, 1, 1, 1, 1, 0]), withSix);
  assert.equal(B.WEIGHTS.language_score, 0);
  assert.ok(!('language_score' in B.compareMetrics({ metrics: { eval_recall: { status: 'no-data' }, calibration_ece: { status: 'no-data' }, seeded_contradiction: { status: 'no-data' }, self_critique_precision: { status: 'no-data' }, prediction_accuracy: { status: 'no-data' } } }, { metrics: { eval_recall: { status: 'no-data' }, calibration_ece: { status: 'no-data' }, seeded_contradiction: { status: 'no-data' }, self_critique_precision: { status: 'no-data' }, prediction_accuracy: { status: 'no-data' } } })));
});

// ---------- 7. D5 ----------
const judgeFrom = (fn) => async ({ row }) => fn(row);
test('D5: all-identical scores (2-2 and 0-0) -> JUDGE_INCOHERENT logged, excluded from sparklines', async () => {
  const root = goldRoot();
  try {
    for (const [w, c] of [[2, 2], [0, 0]]) {
      const judge = judgeFrom(() => JSON.stringify({ warmth: w, clarity: c, says: 'fine' }));
      const res = await runGym({ root, drills: ['D5'], candidate: null, judge, now: `2026-10-21T0${w}:00:00Z` });
      assert.equal(res.code, 'JUDGE_INCOHERENT');
      assert.equal(res.record.drills.D5.quarantined, true); assert.equal(res.record.drills.D5.advisory, true);
      assert.equal(res.record.drills.D5.samples.length, 5);
    }
    // a coherent run
    let i = 0;
    const varied = judgeFrom(() => JSON.stringify({ warmth: i % 3, clarity: (i++ + 1) % 3, says: 'ok' }));
    const good = await runGym({ root, drills: ['D5'], candidate: null, judge: varied });
    assert.equal(good.code, undefined);
    const rep = G.buildReport(G.loadRuns(root));
    assert.equal(rep.series.D5.length, 1); // 2 incoherent runs excluded
    assert.equal(rep.d5_quarantined_runs, 2);
    assert.match(G.renderReport(rep), /JUDGE_INCOHERENT/);
  } finally { clean(root); }
});
test('D5: unparseable or self-contradicting judge output is incoherent', async () => {
  const root = goldRoot();
  try {
    const garbage = await runGym({ root, drills: ['D5'], candidate: null, judge: judgeFrom(() => 'lol no'), log: false });
    assert.equal(garbage.code, 'JUDGE_INCOHERENT');
    let i = 0;
    const contra = await runGym({ root, drills: ['D5'], candidate: null, log: false,
      judge: judgeFrom(() => JSON.stringify({ warmth: i === 0 ? 2 : 1, clarity: i++ === 0 ? 2 : 0, says: 'this is unclear and cold' })) });
    assert.equal(contra.code, 'JUDGE_INCOHERENT');
  } finally { clean(root); }
});
test('D5: never part of the composite; VM path (no model) -> GRADER_UNAVAILABLE exit 0, no writes', async () => {
  const root = goldRoot();
  try {
    const res = await runGym({ root, candidate: null, judge: null });
    assert.equal(res.code, 'GRADER_UNAVAILABLE'); assert.equal(res.exitCode, 0); assert.equal(res.wrote, false);
    assert.equal(existsSync(join(root, G.RUN_LOG)), false);
    const d5only = await runGym({ root, drills: ['D5'], candidate: null, judge: null });
    assert.equal(d5only.exitCode, 0); assert.equal(d5only.record.drills.D5.code, 'GRADER_UNAVAILABLE');
    const sc = await runLanguageGym({ root, argv: ['--score'], candidate: null, judge: null });
    assert.equal(sc.exitCode, 0); assert.match(sc.output, /GRADER_UNAVAILABLE/);
    const withJudge = await runGym({ root, drills: ['D1', 'D2', 'D3', 'D4', 'D5'], candidate: G.goldCandidate, log: false,
      judge: judgeFrom(() => JSON.stringify({ warmth: 0, clarity: 0, says: 'x' })) });
    assert.equal(withJudge.record.language_score, 1); // judge failure does not touch the score
  } finally { clean(root); }
});

// ---------- 8. determinism + rotation ----------
test('determinism: same seed + same bank -> identical sample IDs in identical order; seeds differ', async () => {
  const root = goldRoot();
  try {
    const a = await runGym({ root, candidate: G.goldCandidate, judge: null, log: false, now: '2026-10-21T00:00:00Z', limit: 5 });
    const b = await runGym({ root, candidate: G.goldCandidate, judge: null, log: false, now: '2026-10-22T09:09:09Z', limit: 5 });
    assert.deepEqual(a.record.sample_ids, b.record.sample_ids);
    assert.notEqual(a.record.at, b.record.at);
    const c = await runGym({ root, candidate: G.goldCandidate, judge: null, log: false, limit: 5, seed: 7 });
    assert.notDeepEqual(a.record.sample_ids.D1, c.record.sample_ids.D1);
    assert.equal(a.record.language_score, 1);
  } finally { clean(root); }
});
test('determinism: default seed is 42 and the CLI --seed/--limit flags are honored', async () => {
  const root = goldRoot();
  try {
    assert.equal(G.parseArgs([]).seed, 42);
    const r = await runLanguageGym({ root, argv: ['--drill', 'D1', '--limit', '3', '--seed', '9', '--json', '--candidate', 'gold'] });
    const rec = JSON.parse(r.output);
    assert.equal(rec.seed, 9); assert.equal(rec.sample_ids.D1.length, 3);
    assert.equal((await runLanguageGym({ root, argv: ['--bogus'] })).exitCode, 1);
  } finally { clean(root); }
});
test('run log rotation: at cap archive oldest half to .jsonl.gz, keep newest half, atomic', () => {
  const root = fx();
  try {
    for (let i = 0; i < 10; i++) appendRun(root, { n: i }, { cap: 10, ts: Date.parse('2026-10-21T00:00:00Z') });
    appendRun(root, { n: 10 }, { cap: 10, ts: Date.parse('2026-10-21T00:00:00Z') });
    const live = readFileSync(join(root, G.RUN_LOG), 'utf8').trim().split('\n').map((l) => JSON.parse(l).n);
    assert.deepEqual(live, [5, 6, 7, 8, 9, 10]);
    const archives = readdirSync(join(root, '.brain')).filter((f) => /^language-gym-runs-archive-.*\.jsonl\.gz$/.test(f));
    assert.equal(archives.length, 1);
    const old = gunzipSync(readFileSync(join(root, '.brain', archives[0]))).toString().trim().split('\n').map((l) => JSON.parse(l).n);
    assert.deepEqual(old, [0, 1, 2, 3, 4]);
    assert.equal(readdirSync(join(root, '.brain')).filter((f) => f.endsWith('.tmp')).length, 0);
    assert.equal(G.RUN_CAP, 10000);
  } finally { clean(root); }
});
test('invariants: gym writes only .brain/ run files — never knowledge/, inbox/, portal/', async () => {
  const root = goldRoot();
  try {
    for (const d of ['knowledge', 'inbox', 'portal']) mkdirSync(join(root, d));
    await runGym({ root, candidate: G.goldCandidate, judge: judgeFrom(() => JSON.stringify({ warmth: 1, clarity: 2, says: 'ok' })) });
    for (const d of ['knowledge', 'inbox', 'portal']) assert.deepEqual(readdirSync(join(root, d)), []);
    assert.deepEqual(readdirSync(join(root, '.brain')), ['language-gym-runs.jsonl']);
  } finally { clean(root); }
});
test('parseWire canonicalizes order and separates prose', () => {
  const p = parseWire('@ping|state:awake|from:core|oops');
  assert.equal(p.type, 'ping'); assert.equal(p.fields.get('from'), 'core'); assert.deepEqual(p.prose, ['oops']);
});

// ---------- wiring ----------
test('wiring: brain CLI exposes language-gym and gold-promote; gitignore covers runtime files', () => {
  const src = readFileSync(join(REPO, 'scripts', 'brain.mjs'), 'utf8');
  assert.ok(src.includes("'language-gym': cmdLanguageGym") && src.includes("'gold-promote': cmdGoldPromote"));
  assert.ok(src.includes('  language-gym  Scene 1'));
  const gi = readFileSync(join(REPO, '.gitignore'), 'utf8');
  for (const f of ['.brain/language-gym-runs.jsonl', '.brain/language-gym-runs-archive-*.jsonl.gz', '.brain/benchmark-floors.jsonl']) assert.ok(gi.includes(f), f);
});
