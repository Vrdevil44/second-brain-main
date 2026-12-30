// curiosity-harness.test.mjs — MASTER-PLAN Phase 2 acceptance gate.
// Hand-computed 3-window fixture; tie-break replay proven against
// --steer's REAL comparator; mulberry32 determinism byte-identical across
// runs; idempotency A1; corrupt-input fail-closed; gate math incl. all-ties;
// source-scan no-text-reading.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

import {
  evaluate, report, parseArgs, runHarness, renderText, renderJson, mulberry32,
  HARNESS_FILE, LEDGER_FILE,
} from '../scripts/curiosity-harness.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const mk = () => mkdtempSync(join(tmpdir(), 'ch-'));
const clean = (r) => rmSync(r, { recursive: true, force: true });
const ledgerPath = (root) => join(root, LEDGER_FILE);
const harnessPath = (root) => join(root, HARNESS_FILE);

// Hand-computed fixture (seed 42):
//  W1 2026-10-01 (earliest -> skipped, seeds the signal)
//    apple  err 0.200 act 0.500 | mango err 0.200 act 0.300 | zebra err 0.100 act 0.100
//  W2 2026-10-08  advice W1: errors apple=mango=0.200 tie -> domain asc -> pick apple
//    apple  act 0.600 err 0.050 | mango act 0.100 err 0.400 | zebra act 0.050 err 0.050
//    ledger pick apple -> 0.600; random pick = mulberry32(42)[0]=0.60110... -> idx 1 = mango -> 0.100
//    => winner ledger
//  W3 2026-10-15  advice W2: errors mango 0.400 highest -> pick mango
//    apple  act 0.100 err 0.300 | mango act 0.700 err 0.100 | zebra act 0.200 err 0.000
//    ledger pick mango -> 0.700; random pick = draw[1]=0.44829... -> idx 1 = mango -> 0.700
//    => winner tie
const FIXTURE_OUTCOMES = [
  ['2026-10-01', 'apple', '0.500', '0.200'],
  ['2026-10-01', 'mango', '0.300', '0.200'],
  ['2026-10-01', 'zebra', '0.100', '0.100'],
  ['2026-10-08', 'apple', '0.600', '0.050'],
  ['2026-10-08', 'mango', '0.100', '0.400'],
  ['2026-10-08', 'zebra', '0.050', '0.050'],
  ['2026-10-15', 'apple', '0.100', '0.300'],
  ['2026-10-15', 'mango', '0.700', '0.100'],
  ['2026-10-15', 'zebra', '0.200', '0.000'],
];
function fixtureRoot({ withPredictions = true } = {}) {
  const root = mk();
  mkdirSync(join(root, '.brain'), { recursive: true });
  const rows = [];
  for (const [w, d, actual, err] of FIXTURE_OUTCOMES) {
    if (withPredictions) rows.push({ kind: 'prediction', at: `${w}T00:00:00.000Z`, window: w, domain: d, predicted: '0.250' });
    rows.push({ kind: 'outcome', at: `${w}T00:00:00.000Z`, window: w, domain: d, actual, allocation_error: err });
  }
  writeFileSync(ledgerPath(root), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return root;
}

// ---------- 1. hand-computed evaluate ----------
test('evaluate: hand-computed 3-window fixture -> 2 rows, exact picks/scores', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  const r = evaluate({ root, seed: 42 });
  assert.equal(r.ok, true);
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.output, { evaluated: 2, windows: ['2026-10-08', '2026-10-15'], warnings: [], exitCode: 0 });
  const rows = readFileSync(harnessPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    kind: 'comparison', at: '2026-10-08T00:00:00.000Z', window: '2026-10-08', seed: 42,
    ledger_pick: 'apple', ledger_score: '0.600',
    random_pick: 'mango', random_score: '0.100',
    winner: 'ledger',
    basis: { advice_window: '2026-10-01', warnings: [] },
  });
  assert.deepEqual(rows[1], {
    kind: 'comparison', at: '2026-10-15T00:00:00.000Z', window: '2026-10-15', seed: 42,
    ledger_pick: 'mango', ledger_score: '0.700',
    random_pick: 'mango', random_score: '0.700',
    winner: 'tie',
    basis: { advice_window: '2026-10-08', warnings: [] },
  });
});

// ---------- 2. mulberry32 determinism (verified against scratch run) ----------
test('mulberry32: seed 42 first two draws match verified reference', () => {
  const r = mulberry32(42);
  const d0 = r(), d1 = r();
  // Verified via independent scratch evaluation of the reference algorithm.
  assert.ok(Math.abs(d0 - 0.6011037519) < 1e-9, `draw0 ${d0}`);
  assert.ok(Math.abs(d1 - 0.4482905590) < 1e-9, `draw1 ${d1}`);
  assert.equal(Math.floor(d0 * 3), 1); // mango
  assert.equal(Math.floor(d1 * 3), 1); // mango
});
test('determinism: two evaluates over the same ledger log -> byte-identical rows', (t) => {
  const a = fixtureRoot(), b = fixtureRoot();
  t.after(() => { clean(a); clean(b); });
  evaluate({ root: a, seed: 42 });
  evaluate({ root: b, seed: 42 });
  assert.equal(readFileSync(harnessPath(a), 'utf8'), readFileSync(harnessPath(b), 'utf8'));
});

// ---------- 3. tie-break replay == --steer's real comparator ----------
test('tie-break replay: ledger pick equals --steer top rank on the advice window', async (t) => {
  const { steer } = await import('../scripts/curiosity-ledger.mjs');
  // Truncated fixture: W1 only, with prediction rows so steer() runs its
  // closed-window path exactly as it would have at W2's start.
  const root = mk();
  t.after(() => clean(root));
  mkdirSync(join(root, '.brain'), { recursive: true });
  const rows = [];
  for (const [w, d, actual, err] of FIXTURE_OUTCOMES.filter((o) => o[0] === '2026-10-01')) {
    rows.push({ kind: 'prediction', at: `${w}T00:00:00.000Z`, window: w, domain: d, predicted: '0.250' });
    rows.push({ kind: 'outcome', at: `${w}T00:00:00.000Z`, window: w, domain: d, actual, allocation_error: err });
  }
  writeFileSync(ledgerPath(root), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const s = steer({ root });
  assert.equal(s.window, '2026-10-01');
  // errors apple=mango=0.200 -> comparator's tie order (domain asc) puts apple first
  assert.equal(s.ranking[0].domain, 'apple');
  // The harness replayed the same pick for W2's advice window.
  const full = fixtureRoot();
  t.after(() => clean(full));
  evaluate({ root: full, seed: 42 });
  const hRows = readFileSync(harnessPath(full), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(hRows[0].ledger_pick, s.ranking[0].domain);
});

// ---------- 4. idempotency A1 ----------
test('idempotency A1: evaluate -> append outcome -> evaluate = exactly 1 new row at end', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  const r1 = evaluate({ root, seed: 42 });
  assert.equal(r1.output.evaluated, 2);
  // New outcome window arrives (append-only ledger).
  const extra = [
    { kind: 'prediction', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'apple', predicted: '0.250' },
    { kind: 'prediction', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'mango', predicted: '0.250' },
    { kind: 'prediction', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'zebra', predicted: '0.250' },
    { kind: 'outcome', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'apple', actual: '0.200', allocation_error: '0.050' },
    { kind: 'outcome', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'mango', actual: '0.900', allocation_error: '0.650' },
    { kind: 'outcome', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'zebra', actual: '0.400', allocation_error: '0.150' },
  ];
  writeFileSync(ledgerPath(root), extra.map((r) => JSON.stringify(r)).join('\n') + '\n', { flag: 'a' });
  const r2 = evaluate({ root, seed: 42 });
  assert.deepEqual(r2.output, { evaluated: 1, windows: ['2026-10-22'], warnings: [], exitCode: 0 });
  const rows = readFileSync(harnessPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 3);
  // Advice for W4 = W3: errors apple 0.300 highest -> pick apple (0.200).
  // Fresh seed stream: first draw 0.6011 -> mango (0.900) -> winner random.
  assert.deepEqual(rows[2], {
    kind: 'comparison', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', seed: 42,
    ledger_pick: 'apple', ledger_score: '0.200',
    random_pick: 'mango', random_score: '0.900',
    winner: 'random',
    basis: { advice_window: '2026-10-15', warnings: [] },
  });
  // Third run: nothing new.
  const r3 = evaluate({ root, seed: 42 });
  assert.deepEqual(r3.output, { evaluated: 0, windows: [], note: 'nothing new', warnings: [] });
});

// ---------- 5. missing_domain fail-closed warning + exit 1 ----------
test('missing_domain: advice pick absent from W -> 0.000 + warning, exit 1', (t) => {
  const root = mk();
  t.after(() => clean(root));
  mkdirSync(join(root, '.brain'), { recursive: true });
  const rows = [
    { kind: 'outcome', at: '2026-10-01T00:00:00.000Z', window: '2026-10-01', domain: 'apple', actual: '0.100', allocation_error: '0.100' },
    { kind: 'outcome', at: '2026-10-01T00:00:00.000Z', window: '2026-10-01', domain: 'mango', actual: '0.900', allocation_error: '0.500' },
    { kind: 'outcome', at: '2026-10-08T00:00:00.000Z', window: '2026-10-08', domain: 'apple', actual: '0.300', allocation_error: '0.050' },
  ];
  writeFileSync(ledgerPath(root), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const r = evaluate({ root, seed: 42 });
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.output.warnings, ['missing_domain:mango', 'missing_domain:mango']);
  const hRows = readFileSync(harnessPath(root), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(hRows.length, 1);
  // draw0 0.6011 over [apple,mango] -> idx 1 -> mango, also missing
  assert.deepEqual(hRows[0], {
    kind: 'comparison', at: '2026-10-08T00:00:00.000Z', window: '2026-10-08', seed: 42,
    ledger_pick: 'mango', ledger_score: '0.000',
    random_pick: 'mango', random_score: '0.000',
    winner: 'tie',
    basis: { advice_window: '2026-10-01', warnings: ['missing_domain:mango', 'missing_domain:mango'] },
  });
});

// ---------- 6. fail-closed inputs ----------
test('empty: ledger absent -> exit 0, no closed windows, no writes', (t) => {
  const root = mk();
  t.after(() => clean(root));
  const r = evaluate({ root, seed: 42 });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.output, { evaluated: 0, windows: [], note: 'no closed windows', warnings: [] });
  assert.ok(!existsSync(harnessPath(root)));
});
test('empty: predictions but no outcomes -> no closed windows', (t) => {
  const root = fixtureRoot({ withPredictions: true });
  t.after(() => clean(root));
  writeFileSync(ledgerPath(root), readFileSync(ledgerPath(root), 'utf8').split('\n').filter((l) => l.includes('"prediction"')).join('\n') + '\n');
  const r = evaluate({ root, seed: 42 });
  assert.deepEqual(r.output, { evaluated: 0, windows: [], note: 'no closed windows', warnings: [] });
});
test('corrupt ledger line -> HARNESS_INPUT_CORRUPT, zero writes', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  writeFileSync(ledgerPath(root), 'this is not json\n', { flag: 'a' });
  assert.throws(() => evaluate({ root, seed: 42 }), (e) => e.code === 'HARNESS_INPUT_CORRUPT');
  assert.ok(!existsSync(harnessPath(root)), 'no partial writes on refusal');
});
test('corrupt ledger row kind -> HARNESS_INPUT_CORRUPT', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  writeFileSync(ledgerPath(root), JSON.stringify({ kind: 'bogus', window: '2026-10-01', domain: 'x' }) + '\n', { flag: 'a' });
  assert.throws(() => evaluate({ root, seed: 42 }), (e) => e.code === 'HARNESS_INPUT_CORRUPT');
});
test('corrupt harness log -> HARNESS_CORRUPT', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(harnessPath(root), 'garbage\n');
  assert.throws(() => evaluate({ root, seed: 42 }), (e) => e.code === 'HARNESS_CORRUPT');
  assert.throws(() => report({ root }), (e) => e.code === 'HARNESS_CORRUPT');
});

// ---------- 7. gate math ----------
function reportFixture(windows, mkRow) {
  const root = mk();
  mkdirSync(join(root, '.brain'), { recursive: true });
  const rows = windows.map((w, i) => mkRow(w, i));
  writeFileSync(harnessPath(root), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return root;
}
const days = (n) => Array.from({ length: n }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
test('gate: 10 windows, span 10 -> INSUFFICIENT_DATA even with ledger sweep', (t) => {
  const root = reportFixture(days(10), (w) => ({
    kind: 'comparison', at: `${w}T00:00:00.000Z`, window: w, seed: 42,
    ledger_pick: 'a', ledger_score: '0.600', random_pick: 'b', random_score: '0.100', winner: 'ledger',
    basis: { advice_window: w, warnings: [] },
  }));
  t.after(() => clean(root));
  const r = report({ root });
  assert.equal(r.output.verdict, 'INSUFFICIENT_DATA');
  assert.equal(r.output.span_days, 10);
  assert.equal(r.output.windows_evaluated, 10);
});
test('gate: 10 windows span 14, ledger wins all -> BEATS_RANDOM', (t) => {
  const ws = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
    '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-10', '2026-10-14'];
  const root = reportFixture(ws, (w) => ({
    kind: 'comparison', at: `${w}T00:00:00.000Z`, window: w, seed: 42,
    ledger_pick: 'a', ledger_score: '0.600', random_pick: 'b', random_score: '0.100', winner: 'ledger',
    basis: { advice_window: w, warnings: [] },
  }));
  t.after(() => clean(root));
  const o = report({ root }).output;
  assert.equal(o.verdict, 'BEATS_RANDOM');
  assert.equal(o.span_days, 14); // inclusive: 01..14
  assert.equal(o.mean_ledger, '0.600');
  assert.equal(o.mean_random, '0.100');
  assert.equal(o.win_rate, '1.000');
  assert.deepEqual([o.ledger_wins, o.random_wins, o.ties], [10, 0, 0]);
});
test('gate: all ties -> INSUFFICIENT_DATA (win_rate undefined)', (t) => {
  const ws = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
    '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-10', '2026-10-14'];
  const root = reportFixture(ws, (w) => ({
    kind: 'comparison', at: `${w}T00:00:00.000Z`, window: w, seed: 42,
    ledger_pick: 'a', ledger_score: '0.300', random_pick: 'a', random_score: '0.300', winner: 'tie',
    basis: { advice_window: w, warnings: [] },
  }));
  t.after(() => clean(root));
  const o = report({ root }).output;
  assert.equal(o.verdict, 'INSUFFICIENT_DATA');
  assert.equal(o.win_rate, null);
});
test('gate: random wins all -> DOES_NOT_BEAT; equal means -> DOES_NOT_BEAT', (t) => {
  const ws = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05',
    '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-10', '2026-10-14'];
  const root1 = reportFixture(ws, (w) => ({
    kind: 'comparison', at: `${w}T00:00:00.000Z`, window: w, seed: 42,
    ledger_pick: 'a', ledger_score: '0.100', random_pick: 'b', random_score: '0.600', winner: 'random',
    basis: { advice_window: w, warnings: [] },
  }));
  t.after(() => clean(root1));
  assert.equal(report({ root: root1 }).output.verdict, 'DOES_NOT_BEAT');
  // Equal means: sumL == sumR -> BEATS_RANDOM's strict > fails
  const root2 = reportFixture(ws, (w, i) => ({
    kind: 'comparison', at: `${w}T00:00:00.000Z`, window: w, seed: 42,
    ledger_pick: 'a', ledger_score: i % 2 ? '0.600' : '0.100', random_pick: 'b',
    random_score: i % 2 ? '0.100' : '0.600', winner: i % 2 ? 'ledger' : 'random',
    basis: { advice_window: w, warnings: [] },
  }));
  t.after(() => clean(root2));
  const o2 = report({ root: root2 }).output;
  assert.equal(o2.mean_ledger, '0.350');
  assert.equal(o2.mean_random, '0.350');
  assert.equal(o2.win_rate, '0.500');
  assert.equal(o2.verdict, 'DOES_NOT_BEAT');
});
test('gate: 9 windows span 14 -> INSUFFICIENT_DATA', (t) => {
  const root = reportFixture(days(9), (w) => ({
    kind: 'comparison', at: `${w}T00:00:00.000Z`, window: w, seed: 42,
    ledger_pick: 'a', ledger_score: '0.600', random_pick: 'b', random_score: '0.100', winner: 'ledger',
    basis: { advice_window: w, warnings: [] },
  }));
  t.after(() => clean(root));
  assert.equal(report({ root }).output.verdict, 'INSUFFICIENT_DATA');
});
test('report: no rows -> INSUFFICIENT_DATA, exit 0', (t) => {
  const root = mk();
  t.after(() => clean(root));
  const r = report({ root });
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.output, { verdict: 'INSUFFICIENT_DATA', windows_evaluated: 0, note: 'no comparison rows yet' });
});

// ---------- 8. --windows cap + arg parsing ----------
test('--windows N caps to newest N evaluated windows', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  // Add a 4th closed window -> 3 evaluable (W1 still seeds)
  const extra = [
    { kind: 'outcome', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'apple', actual: '0.200', allocation_error: '0.050' },
    { kind: 'outcome', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'mango', actual: '0.900', allocation_error: '0.650' },
    { kind: 'outcome', at: '2026-10-22T00:00:00.000Z', window: '2026-10-22', domain: 'zebra', actual: '0.400', allocation_error: '0.150' },
  ];
  writeFileSync(ledgerPath(root), extra.map((r) => JSON.stringify(r)).join('\n') + '\n', { flag: 'a' });
  const r = evaluate({ root, seed: 42, windows: 2 });
  assert.deepEqual(r.output.windows, ['2026-10-15', '2026-10-22']);
  assert.equal(r.output.evaluated, 2);
});
test('parseArgs: errors and defaults', () => {
  assert.equal(parseArgs([]).report, false);
  assert.equal(parseArgs([]).seed, 42);
  assert.ok(parseArgs(['--evaluate', '--report']).error);
  assert.ok(parseArgs(['--nope']).error);
  assert.ok(parseArgs(['--windows', '0']).error);
  assert.ok(parseArgs(['--seed', '-1']).error);
  assert.equal(parseArgs(['--seed', '7', '--windows', '3']).seed, 7);
});
test('renderText/renderJson shape', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  const ev = runHarness({ root, args: parseArgs(['--evaluate']) });
  assert.equal(ev.exitCode, 0);
  const txt = renderText(ev.output);
  assert.ok(txt.includes('evaluated=2'));
  const rep = runHarness({ root, args: parseArgs([]) }); // default = report
  assert.equal(rep.output.verdict, 'INSUFFICIENT_DATA');
  assert.ok(JSON.parse(renderJson(rep.output)).verdict === 'INSUFFICIENT_DATA');
});

// ---------- 9. A5 source-scan: no text reading ----------
test('no text reading: module never touches text stores or text accessors', () => {
  const src = readFileSync(join(REPO, 'scripts', 'curiosity-harness.mjs'), 'utf8');
  const forbiddenImports = [
    './demands.mjs', './question-store.mjs', './boundary-probe.mjs',
    './verdict-ledger.mjs', './curiosity-ledger.mjs',
  ];
  for (const imp of forbiddenImports) assert.ok(!src.includes(imp), `forbidden import: ${imp}`);
  const forbidden = [
    /readDemands\b/, /readQuestions\b/,
    /\.statement\b/, /\.rationale\b/, /\.question(?!s)\b/, /\.answer(?!ed)\b/,
    /\['statement'\]/, /\["statement"\]/, /\['rationale'\]/, /\["rationale"\]/,
    /\['question'\]/, /\["question"\]/, /\['answer'\]/, /\["answer"\]/,
  ];
  for (const re of forbidden) assert.ok(!re.test(src), `forbidden accessor pattern present: ${re}`);
});

// ---------- 10. CLI wiring through brain.mjs ----------
test('brain curiosity-harness: end-to-end CLI smoke', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  const run = (args) => execFileSync('node', [join(REPO, 'scripts', 'brain.mjs'), 'curiosity-harness', ...args], {
    env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8',
  });
  const out = JSON.parse(run(['--evaluate', '--json']));
  assert.equal(out.evaluated, 2);
  const rep = JSON.parse(run(['--report', '--json']));
  assert.equal(rep.verdict, 'INSUFFICIENT_DATA');
  assert.equal(rep.windows_evaluated, 2);
  assert.equal(rep.mean_ledger, '0.650'); // (0.600 + 0.700) / 2
  assert.equal(rep.mean_random, '0.400'); // (0.100 + 0.700) / 2
  assert.equal(rep.ledger_wins, 1);
  assert.equal(rep.ties, 1);
  assert.equal(rep.win_rate, '1.000'); // 1 / (1 + 0): ties excluded
});
