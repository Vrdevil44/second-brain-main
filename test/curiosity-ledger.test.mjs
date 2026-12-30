// curiosity-ledger.test.mjs — MASTER-PLAN Phase 2 system 2 of 3.
// Spec: hidden_files/curiosity-ledger-spec-v1.md (stage-3 review M1-M6 applied).
// Scene fixtures only; the real repo is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const {
  predict, record, steer, parseArgs, runCuriosity, renderJson,
  buildFactDomainMap, LEDGER_FILE, STATE_FILE,
  W_P1, W_P2, W_P3, EXIT_OK, EXIT_WARN, EXIT_REFUSED,
} = await import('../scripts/curiosity-ledger.mjs');

const fixtureRoot = () => mkdtempSync(join(tmpdir(), 'curiosity-test-'));
const clean = (root) => rmSync(root, { recursive: true, force: true });
process.env.BRAIN_NOW = '2026-10-19T12:00:00Z';
const W = '2026-10-19';
const ISO = '2026-10-19T11:00:00Z';

function makeDemand(id, over = {}) {
  return {
    id, kind: 'research', statement: `statement for ${id}`, rationale: `rationale for ${id}`,
    ev: [], class: 'general', asks_him: false, budget_usd: 5, spent_usd: 0,
    status: 'proposed', source: 'max', created_at: ISO,
    history: [{ state: 'proposed', at: ISO, note: 'filed' }],
    ...over,
  };
}
function makeQuestion(id, over = {}) {
  return {
    id, question: `question text for ${id}`, answer: null, asked_to: 'max',
    priority: 'normal', state: 'queued', ttl_days: 30, created_at: ISO,
    answered_at: null, linked_demand_id: null, ev: [], class: 'general',
    source: 'max', history: [{ state: 'queued', at: ISO, note: 'filed' }],
    ...over,
  };
}
function makeTag(qid, over = {}) {
  return { qid, tag: 'unknown-zone', entropy: 1.3, clusters: 2, n_samples: 5, model: 'qwen2.5:1.5b', sampled_at: ISO, ...over };
}
function makeVerdict(n, over = {}) {
  const hex = String(n).repeat(12).slice(0, 12);
  return {
    verdict_id: `V-P-${hex}-2026-10-19`, proposal_id: `P-${hex}`, content_sha: hex,
    filepath: `inbox/proposals/prop-${hex}.md`, kind: 'relation-candidate',
    verdict: 'needs-more', rules_fired: [], reflection: 'reflection text',
    reflection_template_version: 'v1', basis: {}, decided_at: ISO, subject: 's',
    ...over,
  };
}
const j = (o) => JSON.stringify(o);
function writeKnowledge(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(root, 'knowledge', rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}
function writeDemands(root, rows) {
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'core', 'demands.jsonl'), rows.map(j).join('\n') + '\n');
}
function writeQuestions(root, rows) {
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'core', 'demand-questions.jsonl'), rows.map(j).join('\n') + '\n');
}
function writeSidecar(root, rel, rows) {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, rows.map(j).join('\n') + '\n');
}
function writeProposal(root, name, fmLines) {
  const p = join(root, 'inbox', 'proposals', name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, ['---', ...fmLines, '---', '', '# proposal', ''].join('\n'));
}
function ledgerRows(root) {
  const p = join(root, LEDGER_FILE);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// Main fixture: 2 populated domains (people, topics) + 1 empty (places).
// Hand-computed expectations are documented in the spec review notes.
function mainFixture() {
  const root = fixtureRoot();
  writeKnowledge(root, {
    'people/p.md': '[F-0001] Person alpha fact.\n[F-0002] Person beta fact.\n',
    'topics/t.md': '[F-0003] Topic gamma fact.\n[F-0004] Topic delta fact.\n',
  });
  mkdirSync(join(root, 'knowledge', 'places'), { recursive: true });
  writeDemands(root, [
    makeDemand('D-0001', { ev: ['F-0001'] }),
    makeDemand('D-0002', { ev: ['F-0001', 'F-0003'] }),
    makeDemand('D-0003', { ev: [] }),
    makeDemand('D-0004', { ev: ['F-0003'], status: 'acquired', history: [{ state: 'acquired', at: ISO, note: 'done' }] }),
  ]);
  writeSidecar(root, '.brain/surprise-scores.jsonl', [
    { at: ISO, demand_id: 'D-0001', v2: '0.800' },
    { at: ISO, demand_id: 'D-0001', v2: '0.600' }, // latest wins
    { at: ISO, demand_id: 'D-0002', v2: '0.400' },
  ]);
  writeSidecar(root, '.brain/seka-anomalies.jsonl', [
    { at: ISO, edge: { from: 'F-0001', type: 'CONTEXT', to: 'F-0002' }, dominant_signature: ['CONTEXT'], jaccard: 0.1, support: 9 },
    { at: ISO, edge: { from: 'F-0003', type: 'CONTEXT', to: 'F-0004' }, dominant_signature: ['CONTEXT'], jaccard: 0.2, support: 7 },
  ]);
  // The topics anomaly is "resolved": a decided verdict names its SEKA file.
  writeSidecar(root, '.brain/verdict-ledger.jsonl', [
    makeVerdict('a', { verdict: 'accept', filepath: 'inbox/proposals/SEKA-F-0003-CONTEXT-F-0004.md', kind: 'seka-anomaly' }),
  ]);
  writeSidecar(root, '.brain/boundary-tags.jsonl', [
    makeTag('Q-0001', { tag: 'unknown-zone' }),
    makeTag('Q-0002', { tag: 'known', entropy: 0.1, clusters: 1 }),
  ]);
  writeQuestions(root, [
    makeQuestion('Q-0001', { ev: ['F-0001'] }),
    makeQuestion('Q-0002', { ev: ['F-0003'] }),
    makeQuestion('Q-0003', { ev: ['F-0003'], state: 'answered', answer: 'yes', answered_at: ISO, history: [{ state: 'answered', at: ISO, note: 'done' }] }),
  ]);
  return root;
}

// ---------- 1. fact->domain map ----------
test('fact-domain map: lexicographic scan, dup counting, empty domain listed', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  const { map, domains, dupFactIds } = buildFactDomainMap({ root });
  assert.deepEqual(domains, ['people', 'places', 'topics']);
  assert.equal(map.get('F-0001'), 'people');
  assert.equal(map.get('F-0004'), 'topics');
  assert.equal(dupFactIds, 0);
});

// ---------- 2-5. predict: hand-computed formula ----------
test('predict: exact 3dp predicted scores (hand-computed)', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  const r = predict({ root, window: W });
  assert.equal(r.ok, true);
  // P1 raw: people=1.0 (0.6+0.4), places=0, topics=0.4 -> n: 1, 0, 0.4
  // P2 raw: people=1 (F-0001 anomaly unresolved), topics=0 (resolved), places=0
  // P3 raw: people=1 (Q-0001), others 0
  // predicted = 0.5*P1n + 0.3*P2n + 0.2*P3n
  const byD = Object.fromEntries(r.domains.map((d) => [d.domain, d.predicted]));
  assert.equal(byD.people, '1.000');
  assert.equal(byD.places, '0.000');
  assert.equal(byD.topics, '0.200');
  const rows = ledgerRows(root);
  const people = rows.find((x) => x.domain === 'people');
  assert.deepEqual(people.components, { p1: '1.000', p2: '1.000', p3: '1.000' });
  const topics = rows.find((x) => x.domain === 'topics');
  assert.deepEqual(topics.components, { p1: '0.400', p2: '0.000', p3: '0.000' });
  assert.equal(topics.basis.open_demands, 1);
  assert.equal(topics.basis.seka_unresolved, 0);
  assert.equal(people.basis.seka_unresolved, 1);
  assert.equal(people.basis.unknown_zone_q, 1);
  assert.equal(people.basis.empty_ev_demands, 1); // D-0003 counted, assigned nowhere
  assert.ok(people.basis.degraded.some((d) => d.includes('demands-unscored-floor')));
});

test('predict: latest-wins on surprise scores; floor for unscored', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  const state = JSON.parse(readFileSync(join(root, STATE_FILE), 'utf8'));
  assert.equal(state.demands['D-0001'].v2, '0.600'); // latest of 0.800/0.600
  assert.equal(state.demands['D-0002'].v2, '0.400');
  assert.equal(state.demands['D-0003'].v2, '0.100'); // floor
  assert.deepEqual(state.norm.p1, { min: 0, max: 1 });
  assert.deepEqual(state.norm.p2, { min: 0, max: 1 });
  assert.deepEqual(state.norm.p3, { min: 0, max: 1 });
  assert.equal(state.verdict_rows, 1);
});

test('predict: resolved anomaly excluded from P2; needs-more keeps it unresolved', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  const rows = ledgerRows(root);
  // topics anomaly has an accept verdict -> excluded; people anomaly has none -> counted
  assert.equal(rows.find((x) => x.domain === 'topics').basis.seka_unresolved, 0);
  assert.equal(rows.find((x) => x.domain === 'people').basis.seka_unresolved, 1);
});

test('predict: answered question excluded from P3 even if tagged unknown-zone', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  writeKnowledge(root, { 'people/p.md': '[F-0001] x.\n' });
  writeDemands(root, []);
  writeQuestions(root, [makeQuestion('Q-0009', { ev: ['F-0001'], state: 'answered', answer: 'y', answered_at: ISO, history: [{ state: 'answered', at: ISO, note: 'd' }] })]);
  writeSidecar(root, '.brain/boundary-tags.jsonl', [makeTag('Q-0009', { tag: 'unknown-zone' })]);
  predict({ root, window: W });
  const rows = ledgerRows(root);
  assert.equal(rows.find((x) => x.domain === 'people').basis.unknown_zone_q, 0);
});

test('predict: missing surprise-scores degrades, run completes', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  rmSync(join(root, '.brain', 'surprise-scores.jsonl'));
  const r = predict({ root, window: W });
  assert.equal(r.ok, true);
  assert.ok(r.degraded.some((d) => d === 'surprise-scores.jsonl:missing'));
  const rows = ledgerRows(root);
  assert.ok(rows.every((x) => x.components.p1 === '0.000'));
});

// ---------- 6-9. record: hand-computed deltas ----------
function transitionFixture(root) {
  // D-0001 proposed->approved; D-0003 proposed->demoted
  const ds = readFileSync(join(root, 'core', 'demands.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  for (const d of ds) {
    if (d.id === 'D-0001') { d.status = 'approved'; d.history.push({ state: 'approved', at: ISO, note: 'ok' }); }
    if (d.id === 'D-0003') { d.status = 'demoted'; d.history.push({ state: 'demoted', at: ISO, note: 'nope' }); }
  }
  writeDemands(root, ds);
  // decided verdict on a proposal whose frontmatter names F-0003 (topics)
  writeProposal(root, 'prop-topics.md', ['proposal_id: P-test-topics', 'kind: relation-candidate', 'fact_id: F-0003', 'status: proposed']);
  const vs = readFileSync(join(root, '.brain', 'verdict-ledger.jsonl'), 'utf8');
  writeFileSync(join(root, '.brain', 'verdict-ledger.jsonl'), vs + j(makeVerdict('b', { verdict: 'accept', filepath: 'inbox/proposals/prop-topics.md', rules_fired: ['R-2'] })) + '\n');
  // Q-0002 queued->answered (ev F-0003 -> topics)
  const qs = readFileSync(join(root, 'core', 'demand-questions.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  for (const q of qs) if (q.id === 'Q-0002') { q.state = 'answered'; q.answer = 'done'; q.answered_at = ISO; q.history.push({ state: 'answered', at: ISO, note: 'done' }); }
  writeQuestions(root, qs);
}

test('record: exact actuals + allocation_error (hand-computed)', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  transitionFixture(root);
  const r = record({ root, window: W });
  assert.equal(r.ok, true);
  assert.equal(r.recorded, 3);
  assert.equal(r.exitCode, EXIT_OK);
  // A1: D-0001 approved w=0.600 -> people; D-0003 demoted w=0.05, ev empty -> nowhere
  // A2: 1 decided verdict (F-0003 -> topics) w=0.5
  // A3: Q-0002 answered (F-0003 -> topics) w=0.5
  // norm denominators from predict: p1{0,1} p2{0,1} p3{0,1}
  // people: a1n=0.6 -> actual=0.5*0.6=0.300; error=|1.000-0.300|=0.700
  // topics: a2n=0.5, a3n=0.5 -> actual=0.15+0.10=0.250; error=|0.200-0.250|=0.050
  // places: 0; error 0
  const byD = Object.fromEntries(r.domains.map((d) => [d.domain, d]));
  assert.equal(byD.people.actual, '0.300');
  assert.equal(byD.people.allocation_error, '0.700');
  assert.equal(byD.topics.actual, '0.250');
  assert.equal(byD.topics.allocation_error, '0.050');
  assert.equal(byD.places.actual, '0.000');
  assert.equal(byD.places.allocation_error, '0.000');
  const rows = ledgerRows(root).filter((x) => x.kind === 'outcome');
  const people = rows.find((x) => x.domain === 'people');
  assert.equal(people.basis.predicted, '1.000');
  assert.equal(people.basis.demands_resolved, 2);
  assert.equal(people.basis.demoted, 1);
  assert.equal(people.basis.demoted_without_verdict, 1); // D-0003 ev empty, no verdict touched it
  assert.equal(people.basis.verdicts_decided, 1);
  assert.equal(people.basis.questions_answered, 1);
  assert.equal(people.basis.unmapped_proposals, 0);
  assert.equal(people.basis.degenerate_actual, false);
  assert.deepEqual(people.basis.warnings, []);
});

test('record: actuals normalized against PREDICT denominators incl. clamp', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  writeKnowledge(root, { 'solo/s.md': '[F-0101] x.\n[F-0102] y.\n' });
  // predict: one proposed demand v2 0.5 in solo -> p1 raw 0.5, min=max=0.5 -> degenerate -> predicted 0
  writeDemands(root, [makeDemand('D-0101', { ev: ['F-0101'] })]);
  writeSidecar(root, '.brain/surprise-scores.jsonl', [{ at: ISO, demand_id: 'D-0101', v2: '0.500' }]);
  predict({ root, window: W });
  const st = JSON.parse(readFileSync(join(root, STATE_FILE), 'utf8'));
  assert.deepEqual(st.norm.p1, { min: 0.5, max: 0.5 });
  // resolve it: raw actual 0.5 == max -> degenerate maps to 0 (not > max)
  const ds = [makeDemand('D-0101', { ev: ['F-0101'], status: 'approved', history: [{ state: 'approved', at: ISO, note: 'ok' }] })];
  writeDemands(root, ds);
  const r = record({ root, window: W });
  const solo = r.domains.find((d) => d.domain === 'solo');
  assert.equal(solo.actual, '0.000');
  assert.equal(solo.allocation_error, '0.000');
  const rows = ledgerRows(root).filter((x) => x.kind === 'outcome');
  assert.equal(rows[0].basis.degenerate_actual, false); // raw == max, not above
});

test('record: idempotent re-record of a closed window', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  transitionFixture(root);
  const r1 = record({ root, window: W });
  assert.equal(r1.recorded, 3);
  const r2 = record({ root, window: W });
  assert.equal(r2.recorded, 0);
  assert.equal(r2.note, 'window already closed');
  assert.equal(ledgerRows(root).filter((x) => x.kind === 'outcome').length, 3);
});

test('record: unmapped proposal -> warnings + exit 1 (M4)', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  // decided verdict whose proposal file has no fact ids
  writeProposal(root, 'prop-noids.md', ['proposal_id: P-noids', 'kind: brainstorm-note', 'status: proposed']);
  const vs = readFileSync(join(root, '.brain', 'verdict-ledger.jsonl'), 'utf8');
  writeFileSync(join(root, '.brain', 'verdict-ledger.jsonl'), vs + j(makeVerdict('c', { verdict: 'reject', filepath: 'inbox/proposals/prop-noids.md', rules_fired: ['R-1'] })) + '\n');
  const r = record({ root, window: W });
  assert.equal(r.exitCode, EXIT_WARN);
  assert.deepEqual(r.warnings, ['unmapped_proposals:1']);
  const rows = ledgerRows(root).filter((x) => x.kind === 'outcome');
  assert.ok(rows.every((x) => x.basis.warnings.includes('unmapped_proposals:1')));
});

// ---------- 10-13. fail-closed ----------
test('fail-closed: duplicate --predict on same window refuses (M3)', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  assert.throws(() => predict({ root, window: W }), (e) => e.code === 'CURIOSITY_WINDOW_ALREADY_PREDICTED');
  // no duplicate rows
  assert.equal(ledgerRows(root).filter((x) => x.kind === 'prediction' && x.window === W).length, 3);
});

test('fail-closed: corrupt demands.jsonl -> exit 2, zero writes', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  writeFileSync(join(root, 'core', 'demands.jsonl'), 'not json\n');
  assert.throws(() => predict({ root, window: W }), (e) => e.code === 'CURIOSITY_INPUT_CORRUPT');
  assert.ok(!existsSync(join(root, LEDGER_FILE)));
  assert.ok(!existsSync(join(root, STATE_FILE)));
});

test('fail-closed: corrupt boundary-tags -> exit 2', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  writeFileSync(join(root, '.brain', 'boundary-tags.jsonl'), '{"qid":"Q-1"}\n'); // schema-invalid
  assert.throws(() => predict({ root, window: W }), (e) => e.code === 'CURIOSITY_INPUT_CORRUPT');
});

test('fail-closed: record without snapshot -> CURIOSITY_NO_SNAPSHOT', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  assert.throws(() => record({ root, window: W }), (e) => e.code === 'CURIOSITY_NO_SNAPSHOT');
});

test('fail-closed: verdict ledger shrink between predict and record refuses', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  writeFileSync(join(root, '.brain', 'verdict-ledger.jsonl'), ''); // shrank 1 -> 0
  assert.throws(() => record({ root, window: W }), (e) => e.code === 'CURIOSITY_INPUT_CORRUPT');
});

// ---------- 14. M6 latest-window ----------
test('steer: prefers latest CLOSED window; cold-starts on latest predictions (M6)', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: '2026-10-18' });
  record({ root, window: '2026-10-18' });
  predict({ root, window: '2026-10-19' }); // open
  const s = steer({ root });
  assert.equal(s.window, '2026-10-18'); // closed preferred over newer open
  assert.equal(s.steering_basis, 'allocation_error (closed window)');
  record({ root, window: '2026-10-19' });
  const s2 = steer({ root });
  assert.equal(s2.window, '2026-10-19');
});

// ---------- 15. steer ordering ----------
test('steer: ranks by allocation_error desc, lexicographic tiebreak', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  transitionFixture(root);
  record({ root, window: W });
  const s = steer({ root });
  assert.deepEqual(s.ranking.map((r) => r.domain), ['people', 'topics', 'places']);
  assert.equal(s.ranking[0].allocation_error, '0.700');
});

test('steer: cold start ranks by predicted desc with flag', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  const s = steer({ root });
  assert.equal(s.steering_basis, 'predicted (no outcomes yet)');
  assert.deepEqual(s.ranking.map((r) => r.domain), ['people', 'topics', 'places']);
  assert.ok(s.ranking.every((r) => r.allocation_error === null && r.cold_start === true));
});

// ---------- 16. A5 source-scan: no text reading ----------
test('no text reading: module never accesses statement/rationale/question/answer', (t) => {
  const src = readFileSync(join(REPO, 'scripts', 'curiosity-ledger.mjs'), 'utf8');
  // Word-boundary-aware: `.questions` (state map) and `.questions_answered`
  // (counter) are structural, not text accessors — only singular text-field
  // accessors are forbidden.
  const forbidden = [
    /\.statement\b/, /\.rationale\b/, /\.question(?!s)\b/, /\.answer(?!ed)\b/,
    /\['statement'\]/, /\["statement"\]/, /\['rationale'\]/, /\["rationale"\]/,
    /\['question'\]/, /\["question"\]/, /\['answer'\]/, /\["answer"\]/,
  ];
  for (const re of forbidden) assert.ok(!re.test(src), `forbidden accessor pattern present: ${re}`);
});

// ---------- 17. determinism ----------
test('determinism: two full cycles -> byte-identical rows', (t) => {
  const mk = () => { const r = mainFixture(); predict({ root: r, window: W }); transitionFixture(r); record({ root: r, window: W }); return r; };
  const a = mk(); const b = mk();
  t.after(() => { clean(a); clean(b); });
  assert.equal(readFileSync(join(a, LEDGER_FILE), 'utf8'), readFileSync(join(b, LEDGER_FILE), 'utf8'));
});

// ---------- 18-20. CLI wiring ----------
test('record: state-without-rows (crash between writes) refuses with recovery', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  // simulate crash after state-write, before row-append: drop the rows
  writeFileSync(join(root, LEDGER_FILE), '');
  assert.throws(() => record({ root, window: W }), (e) => e.code === 'CURIOSITY_INPUT_CORRUPT');
});

test('predict/record on a repo with no knowledge/ domains: no NaN, honest empty', (t) => {
  const root = fixtureRoot();
  t.after(() => clean(root));
  writeDemands(root, []);
  const p = predict({ root, window: W });
  assert.equal(p.ok, true);
  assert.deepEqual(p.domains, []);
  const r = record({ root, window: W });
  assert.equal(r.recorded, 0);
  assert.equal(r.note, 'no domains in window');
  const rows = ledgerRows(root);
  assert.ok(rows.every((x) => !/NaN/.test(JSON.stringify(x))));
});

test('CLI: parseArgs rejects bad window; unknown arg; double mode', (t) => {
  assert.match(parseArgs(['--window', 'nope']).error, /YYYY-MM-DD/);
  assert.match(parseArgs(['--bogus']).error, /unknown arg/);
  assert.match(parseArgs(['--predict', '--record']).error, /pick one/);
});

test('CLI: runCuriosity shapes for predict/record/steer --json', (t) => {
  const root = mainFixture();
  t.after(() => clean(root));
  const p = runCuriosity({ root, args: parseArgs(['--json', '--predict', '--window', W]) });
  assert.equal(p.exitCode, EXIT_OK);
  assert.match(renderJson(p.output), /"mode": "predict"/);
  transitionFixture(root);
  const r = runCuriosity({ root, args: parseArgs(['--json', '--record', '--window', W]) });
  assert.equal(r.exitCode, EXIT_OK);
  const s = runCuriosity({ root, args: parseArgs(['--json', '--steer']) });
  assert.match(renderJson(s.output), /"steering_basis"/);
  const dflt = runCuriosity({ root, args: parseArgs(['--json']) });
  assert.equal(dflt.output.mode, 'summary');
  assert.equal(dflt.output.window, W);
});

test('CLI: node entry --help exits 0', (t) => {
  const out = execFileSync('node', [join(REPO, 'scripts', 'curiosity-ledger.mjs'), '--help'], { encoding: 'utf8' });
  assert.match(out, /brain curiosity/);
});

// ---------- 21-23. seeded benchmark: 3 synthetic scenarios (M5) ----------
function scenarioDemandFixture() {
  const root = fixtureRoot();
  const facts = {};
  for (let i = 1; i <= 8; i++) facts[`hot/h.md`] = (facts['hot/h.md'] || '') + `[F-900${i}] hot fact ${i}.\n`;
  facts['cold/c.md'] = '[F-9101] cold fact.\n';
  writeKnowledge(root, facts);
  const ds = [];
  for (let i = 1; i <= 8; i++) ds.push(makeDemand(`D-900${i}`, { ev: [`F-900${i}`] }));
  ds.push(makeDemand('D-9101', { ev: ['F-9101'] }));
  writeDemands(root, ds);
  const ss = [];
  for (let i = 1; i <= 8; i++) ss.push({ at: ISO, demand_id: `D-900${i}`, v2: '0.900' });
  ss.push({ at: ISO, demand_id: 'D-9101', v2: '0.100' });
  writeSidecar(root, '.brain/surprise-scores.jsonl', ss);
  return root;
}
test('benchmark scenario 1 (skewed-demand): hot domain steers #1', (t) => {
  const root = scenarioDemandFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  const ds = readFileSync(join(root, 'core', 'demands.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  let n = 0;
  for (const d of ds) if (d.id.startsWith('D-900') && n++ < 6) { d.status = 'approved'; d.history.push({ state: 'approved', at: ISO, note: 'ok' }); }
  writeDemands(root, ds);
  record({ root, window: W });
  const s = steer({ root });
  assert.equal(s.ranking[0].domain, 'hot');
});

function scenarioAnomalyFixture() {
  const root = fixtureRoot();
  writeKnowledge(root, { 'ac/a.md': '[F-9201] x.\n[F-9202] y.\n', 'ad/d.md': '[F-9301] z.\n' });
  writeDemands(root, []);
  const anoms = [];
  for (let i = 0; i < 10; i++) anoms.push({ at: ISO, edge: { from: 'F-9201', type: `TYPE${i}`, to: 'F-9202' }, dominant_signature: ['CONTEXT'], jaccard: 0.1, support: 9 });
  anoms.push({ at: ISO, edge: { from: 'F-9301', type: 'TYPEX', to: 'F-9301' }, dominant_signature: ['CONTEXT'], jaccard: 0.1, support: 9 });
  writeSidecar(root, '.brain/seka-anomalies.jsonl', anoms);
  // proposal files for 8 of ac's anomalies so verdicts map to the domain
  for (let i = 0; i < 8; i++) {
    writeProposal(root, `SEKA-F-9201-TYPE${i}-F-9202.md`, [`proposal_id: SEKA-F-9201-TYPE${i}-F-9202`, 'kind: seka-anomaly', 'edge_from: F-9201', `edge_type: TYPE${i}`, 'edge_to: F-9202', 'status: proposed']);
  }
  return root;
}
test('benchmark scenario 2 (skewed-anomaly): hot domain steers #1', (t) => {
  const root = scenarioAnomalyFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  const s0 = steer({ root });
  assert.equal(s0.ranking[0].domain, 'ac'); // predicted hot before any outcome
  const vs = [];
  for (let i = 0; i < 8; i++) vs.push(makeVerdict(String(i), { verdict: 'accept', filepath: `inbox/proposals/SEKA-F-9201-TYPE${i}-F-9202.md`, kind: 'seka-anomaly', rules_fired: ['R-1'] }));
  writeSidecar(root, '.brain/verdict-ledger.jsonl', vs);
  const r = record({ root, window: W });
  assert.equal(r.exitCode, EXIT_OK); // no unmapped proposals
  const s = steer({ root });
  assert.equal(s.ranking[0].domain, 'ac');
});

function scenarioQuestionFixture() {
  const root = fixtureRoot();
  writeKnowledge(root, { 'qe/e.md': '[F-9401] x.\n', 'qf/f.md': '[F-9501] y.\n' });
  writeDemands(root, []);
  const qs = [];
  const tags = [];
  for (let i = 1; i <= 6; i++) { qs.push(makeQuestion(`Q-940${i}`, { ev: ['F-9401'] })); tags.push(makeTag(`Q-940${i}`, { tag: 'unknown-zone' })); }
  qs.push(makeQuestion('Q-9501', { ev: ['F-9501'] })); tags.push(makeTag('Q-9501', { tag: 'unknown-zone' }));
  writeQuestions(root, qs);
  writeSidecar(root, '.brain/boundary-tags.jsonl', tags);
  return root;
}
test('benchmark scenario 3 (skewed-questions): hot domain steers #1', (t) => {
  const root = scenarioQuestionFixture();
  t.after(() => clean(root));
  predict({ root, window: W });
  const qs = readFileSync(join(root, 'core', 'demand-questions.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  let n = 0;
  for (const q of qs) if (q.id.startsWith('Q-940') && n++ < 4) { q.state = 'answered'; q.answer = 'a'; q.answered_at = ISO; q.history.push({ state: 'answered', at: ISO, note: 'd' }); }
  writeQuestions(root, qs);
  record({ root, window: W });
  const s = steer({ root });
  assert.equal(s.ranking[0].domain, 'qe');
});

// ---------- 24. seeded benchmark: 12 trials, mean rank < 2.5 (M5) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
test('benchmark: 12 seeded trials, steering mean-rank of true-hot domain < 2.5', (t) => {
  const ranks = [];
  for (let seed = 101; seed <= 112; seed++) {
    const rnd = mulberry32(seed);
    const root = fixtureRoot();
    try {
      const hot = Math.floor(rnd() * 6);
      const files = {};
      const ds = [];
      const ss = [];
      for (let d = 0; d < 6; d++) {
        const fid = `F-60${d}1`;
        files[`t${d}/f.md`] = `[${fid}] trial fact.\n`;
        const isHot = d === hot;
        const cnt = isHot ? 5 : 1;
        for (let i = 0; i < cnt; i++) {
          const id = `D-60${d}${i}`;
          ds.push(makeDemand(id, { ev: [fid] }));
          ss.push({ at: ISO, demand_id: id, v2: isHot ? '0.800' : '0.200' });
        }
      }
      writeKnowledge(root, files);
      writeDemands(root, ds);
      writeSidecar(root, '.brain/surprise-scores.jsonl', ss);
      predict({ root, window: W });
      // resolve 3 of the hot domain's demands
      const cur = readFileSync(join(root, 'core', 'demands.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
      let n = 0;
      for (const x of cur) if (x.id.startsWith(`D-60${hot}`) && n++ < 3) { x.status = 'approved'; x.history.push({ state: 'approved', at: ISO, note: 'ok' }); }
      writeDemands(root, cur);
      record({ root, window: W });
      const s = steer({ root });
      const rank = s.ranking.findIndex((r) => r.domain === `t${hot}`) + 1;
      ranks.push(rank);
    } finally { clean(root); }
  }
  const mean = ranks.reduce((a, b) => a + b, 0) / ranks.length;
  assert.ok(mean < 2.5, `mean rank ${mean} (ranks: ${ranks.join(',')}); random expectation 3.5`);
});
