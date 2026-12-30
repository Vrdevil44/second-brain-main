// Self-growth S3 — Budget allocation + metrics feed (design §c, ◆16/19, ◆4, ◆11).
// FAIL-FIRST tests: every test here must FAIL on current HEAD (the S3 modules
// do not exist yet, the pick cap ignores the learn budget, researchStep has
// no weekly ceiling) and PASS once the S3 builder lands the surface.
// Test conventions follow test/self-growth-s1.test.mjs + s2: throwaway fixture
// brains, deterministic, zero network, zero model calls, BRAIN_NOW pinning.
//
// ASSUMED NEW SURFACE (the builder implements exactly these names):
//   scripts/learn-budget.mjs (new module; the JS side of the learn budget):
//     - researchPickCap(questionsAlloc) -> number (pure): alloc <= 0 -> 0;
//       else clamp(floor(alloc / 3), 1, 5). So 15 -> 5 (equals the current
//       RESEARCH_PICK_CAP default — no behaviour change at the new
//       allocation), 10 -> 3, 5 -> 1, 0 -> 0.
//     - readLearnBudget(root) -> alloc block | null: reads
//       <root>/.brain/learn-budget.json (the budget.py state shape:
//       { alloc: { think, questions, triage, surprise, memory }, ... })
//       and returns its alloc block, or null when absent/corrupt
//       (fail-open, never throws).
//   scripts/self-growth-research.mjs (S2 module, extended in S3):
//     - pickResearchQuestions({ root, cap, dryRun }): when `cap` is NOT
//       passed, the default cap comes from the budget state file when
//       present (questions alloc -> researchPickCap), else
//       RESEARCH_PICK_CAP (5). When `cap` IS passed explicitly it wins.
//       Dry-run picks stay free and weightless (◆9, S2 behaviour re-pinned).
//       While the auto-brake is tripped (.brain/self-growth-brake.json
//       carries tripped:true) pickResearchQuestions returns zero picks
//       (halt) — a read-only check of the brake state file, no new coupling.
//     - researchStep({ root, picks, fetchFn, dryRun, sleep }): the WEEKLY
//       PULL CEILING (◆11): at most 5 standing runs per rolling 7 days,
//       DERIVED from .brain/window-pulls.jsonl timestamps — no separate
//       counter, no new state file. A "run" is derived by clustering
//       pull-log rows by timestamp: rows whose ts fall within 30 minutes of
//       the previous row belong to the same run; a gap > 30 min starts a new
//       run. When 5 distinct runs already appear in the rolling 7 days,
//       researchStep returns { ok:true, outcome:'ceiling', fetches:0,
//       staged:[], plan:[per-pick { outcome:'ceiling' }] } — zero egress,
//       zero fetches, nothing staged, no question state changes — even with
//       the window switch ON and picks supplied. Refused/skipped-only rows
//       still count as runs (they are pull attempts). Dry-run plans are NOT
//       pulls and do NOT count toward the ceiling. Fewer than 5 runs in the
//       window -> the step proceeds normally.
//   scripts/self-growth-brake.mjs (new module; the ◆19 auto-brake):
//     - evaluateBrake({ touched, parked, birthFiled, birthRejected, pulls,
//       landedFacts }) -> { tripped, signals: [{ rule, value, threshold }] }
//       (pure; all counts over a rolling week, supplied by the caller).
//       Trip iff parked/touched > 0.5 (touched > 0), OR
//       birthRejected/birthFiled > 0.5 (birthFiled > 0), OR (pulls > 0 AND
//       landedFacts/pulls < 0.2). Boundary: exactly 0.5 parked share does
//       NOT trip; exactly 0.2 facts-per-pull does NOT trip. Zero
//       denominators never trip their rule. Rule names: 'parked-share',
//       'birth-rejection', 'facts-per-pull'. `value` is the ratio.
//     - checkAutoBrake({ root, now }) -> { ok, tripped, signals, demandId? }
//       Reads the REAL stores in a fixture root over the rolling week
//       ending at `now` (ISO string or Date; BRAIN_NOW when omitted):
//       question store, demands store, window-pulls.jsonl (see PINNED
//       DEFINITIONS below). On trip it files EXACTLY ONE demand (kind
//       'research', source 'core', budget_usd 0.01) whose statement names
//       the tripped rule(s) with the numbers, and writes
//       .brain/self-growth-brake.json { tripped:true, at, signals }.
//       A second call while tripped files NO second demand (idempotent —
//       the brake state file is the guard). Never trips on an empty week.
//     - clearBrake({ root }) -> { ok:true, ... }: removes the brake state
//       file (a Max action); after clear, picks resume. Resume needs Max's
//       review — the demand is the review vehicle; never auto-clear.
//   scripts/self-growth-metrics.mjs (new module; the ◆4 health.learn feed):
//     - healthLearn({ root, now }) -> a plain object with COUNTS AND IDS
//       ONLY, never question text:
//       { week: { start, end },
//         questions: { opened: { count, ids }, answered: { count, ids },
//                      parked: { count, ids } },
//         pulls: { total, byOutcome: { [outcome]: count }, itemRefs: [...] },
//         landedFacts: { count, ids },
//         births: { filed: { count, ids }, approved: { count, ids },
//                   admissionSkills: [...] },
//         skillConsults: { count, skills: [...] } }
//       Read-only: two calls return identical output and write nothing.
//       Absent sources report 0/empty honestly, never fake.
//
// PINNED DEFINITIONS (the design left these open; the tests pin them and the
// builder implements exactly this — flagged in the QA report):
//   (D1) Week window: rolling 7 days ending at `now` (start = now - 7d).
//   (D2) Question "touched" in the week: a question whose latest transition
//        into parked/answered/awaiting-landing falls in the week — answered
//        via answered_at; parked / awaiting-landing via the `at` of the last
//        history entry (the transition timestamp the store actually carries).
//        `parked` counts the parked subset of touched. `opened` counts
//        questions created (created_at) in the week.
//   (D3) Birth proposals: demands of kind skill|research with source 'core'
//        created in the week. "Rejected" = filed-in-week proposals that are
//        now demoted via rejectDemand (the demands store has NO 'rejected'
//        status — rejection IS demoted + a history note 'rejected: ...').
//        "Approved" = filed-in-week proposals now status 'approved'.
//   (D4) Pulls: window-pulls.jsonl rows with outcome 'pulled' and ts in the
//        week. Landed facts: questions answered in the week (the S2
//        answered-only-on-ev+target-node rule — count via the question store
//        answered rows in the week), so landedFacts.ids ==
//        questions.answered.ids.
//   (D5) Skill consults: .brain/skill-runs.jsonl rows with event 'consult'
//        (design ◆13; S4 builds consult) and ts in the week. The file does
//        not exist yet — report 0/empty honestly. Non-consult rows never count.
//   (D6) Admission: births.admissionSkills lists the slugs from the skill
//        admission report when one exists, else []. It never invents a birth.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeBrain, NOW } from './helpers/fixture.mjs';
import * as qs from '../scripts/question-store.mjs';
import { addDemand, rejectDemand, approveDemand, readDemands, statementSha256, parseDemandApprovalLine } from '../scripts/demands.mjs';
import { pickResearchQuestions, researchStep, RESEARCH_PICK_CAP, readPickCounts } from '../scripts/self-growth-research.mjs';
import { buildResearchQuery } from '../scripts/self-growth-triage.mjs';

const { fileCoreQuestion, answerQuestion, markAwaitingLanding, parkQuestion } = qs;

before(() => { process.env.BRAIN_NOW = NOW; });
after(() => { delete process.env.BRAIN_NOW; });

// NOW is 2026-10-04T18:00:00Z; the rolling week is 2026-09-27T18:00Z .. NOW.
const WEEK_START = '2026-09-27T18:00:00.000Z';
const IN_WEEK = '2026-10-01T10:00:00Z';
const IN_WEEK_2 = '2026-10-02T10:00:00Z';
const IN_WEEK_3 = '2026-10-03T10:00:00Z';
const OUT_WEEK = '2026-09-20T10:00:00Z';

function brain(t) { const b = makeBrain(); t.after(() => b.cleanup()); return b; }
const qrows = (b) => (b.exists('core/demand-questions.jsonl') ? b.read('core/demand-questions.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const qrow = (b, id) => qrows(b).find((q) => q.id === id);
const withNow = (iso, fn) => { const prev = process.env.BRAIN_NOW; process.env.BRAIN_NOW = iso; try { return fn(); } finally { process.env.BRAIN_NOW = prev; } };

let passSeq = 0;
const nextPass = () => `pass-s3-${++passSeq}`;
function fileSelf(b, { question, entity, priority = 'normal', passId = nextPass(), at } = {}) {
  const run = () => fileCoreQuestion({ root: b.root, question, askedTo: 'self', entity, priority, passId });
  return at ? withNow(at, run) : run();
}
function fileDemandAt(b, at, opts) {
  return withNow(at, () => addDemand({ root: b.root, kind: 'research', statement: 'BIRTH PROPOSAL (shadow-only): Systems languages — research', rationale: 'SHADOW-ONLY birth proposal (v1): test evidence.', budget: 0.01, source: 'core', asksHim: false, ev: [], ...opts }));
}
// Approve a demand through its real token path: write the approval line to
// core/approvals/session-log.md, derive the token, approve.
function approveDemandAt(b, id, statement, at) {
  const line = `APPROVAL ${at} | scope:demand-approve | ids:${id}:sha256:${statementSha256(statement)} | session:session-s3 | said:"yes, approve it"`;
  b.write('core/approvals/session-log.md', `${line}\n`);
  const token = parseDemandApprovalLine(line).token;
  return approveDemand({ root: b.root, id, token });
}

// ---- dynamic loaders: a missing module fails each test with a clear message
// instead of failing the whole file at import time (the S1/S2 pattern). ----
async function loadLearnBudget() {
  try { return await import('../scripts/learn-budget.mjs'); }
  catch { return null; }
}
async function loadBrake() {
  try { return await import('../scripts/self-growth-brake.mjs'); }
  catch { return null; }
}
async function loadMetrics() {
  try { return await import('../scripts/self-growth-metrics.mjs'); }
  catch { return null; }
}
const requireLearnBudget = async () => {
  const m = await loadLearnBudget();
  assert.ok(m, 'scripts/learn-budget.mjs does not exist yet (S3 learn-budget module missing)');
  return m;
};
const requireBrake = async () => {
  const m = await loadBrake();
  assert.ok(m, 'scripts/self-growth-brake.mjs does not exist yet (S3 auto-brake module missing)');
  return m;
};
const requireMetrics = async () => {
  const m = await loadMetrics();
  assert.ok(m, 'scripts/self-growth-metrics.mjs does not exist yet (S3 metrics module missing)');
  return m;
};

// ---------- window-pulls seeding ----------
function seedPulls(b, rows) {
  const lines = rows.map((r) => JSON.stringify({
    ts: r.ts, itemRef: r.itemRef ?? 'Q-0001', tier: 1, domain: 'en.wikipedia.org',
    url: 'https://en.wikipedia.org/w/api.php', contentSha256: null, bytes: 100,
    outcome: r.outcome ?? 'pulled', reason: r.reason ?? null, rawPath: r.outcome === 'pulled' ? 'inbox/raw/window-test.md' : null,
  }));
  b.write('.brain/window-pulls.jsonl', lines.join('\n') + '\n');
}
function appendPulls(b, rows) {
  const lines = rows.map((r) => JSON.stringify({
    ts: r.ts, itemRef: r.itemRef ?? 'Q-0001', tier: 1, domain: 'en.wikipedia.org',
    url: 'https://en.wikipedia.org/w/api.php', contentSha256: null, bytes: 100,
    outcome: r.outcome ?? 'pulled', reason: r.reason ?? null, rawPath: r.outcome === 'pulled' ? 'inbox/raw/window-test.md' : null,
  }));
  const prev = b.exists('.brain/window-pulls.jsonl') ? b.read('.brain/window-pulls.jsonl') : '';
  b.write('.brain/window-pulls.jsonl', prev + lines.join('\n') + '\n');
}
const pullRows = (b) => (b.exists('.brain/window-pulls.jsonl') ? b.read('.brain/window-pulls.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stubFetch = (body) => {
  const calls = [];
  const fn = async (url) => { calls.push(url); return { ok: true, status: 200, text: async () => body }; };
  fn.calls = calls;
  return fn;
};
const noSleep = async () => {};
const WIKI_BODY = JSON.stringify([
  'Rust', ['Rust (programming language)'], ['Rust is a multi-paradigm programming language.'],
  ['https://en.wikipedia.org/wiki/Rust_(programming_language)'],
]);

// Recursively list every file under a root (for the metrics read-only test).
function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p.slice(root.length + 1));
    }
  };
  walk(root);
  return out.sort();
}

describe('S3.1 learn budget (◆16): researchPickCap + readLearnBudget', () => {
  test('researchPickCap maps the questions alloc to a pick cap: 15->5, 10->3, 5->1, 0->0 (clamped 1..5)', async () => {
    const m = await requireLearnBudget();
    assert.equal(typeof m.researchPickCap, 'function', 'researchPickCap is not implemented yet (S3 learn-budget module missing)');
    assert.equal(m.researchPickCap(15), 5, 'alloc 15 funds the full default cap of 5');
    assert.equal(m.researchPickCap(10), 3, 'alloc 10 -> floor(10/3) = 3');
    assert.equal(m.researchPickCap(5), 1, 'alloc 5 -> floor(5/3) = 1');
    assert.equal(m.researchPickCap(0), 0, 'alloc 0 funds no picks');
    assert.equal(m.researchPickCap(-3), 0, 'a non-positive alloc funds no picks');
    assert.equal(m.researchPickCap(1), 1, 'a tiny positive alloc still funds 1 pick (clamped up)');
    assert.equal(m.researchPickCap(100), 5, 'the cap never exceeds 5');
    assert.equal(m.researchPickCap(14), 4, 'alloc 14 -> floor(14/3) = 4');
  });
  test('readLearnBudget returns the alloc block from .brain/learn-budget.json, null when absent or corrupt (fail-open, never throws)', async (t) => {
    const m = await requireLearnBudget();
    assert.equal(typeof m.readLearnBudget, 'function', 'readLearnBudget is not implemented yet (S3 learn-budget module missing)');
    const b = brain(t);
    assert.equal(m.readLearnBudget(b.root), null, 'absent budget state reads as null (fail-open)');
    b.write('.brain/learn-budget.json', JSON.stringify({ v: 1, alloc: { think: 58, questions: 15, triage: 8, surprise: 7, memory: 12 } }));
    assert.deepEqual(m.readLearnBudget(b.root), { think: 58, questions: 15, triage: 8, surprise: 7, memory: 12 });
    const b2 = brain(t);
    b2.write('.brain/learn-budget.json', '{not json\n');
    assert.equal(m.readLearnBudget(b2.root), null, 'a corrupt budget state reads as null, never throws');
    const b3 = brain(t);
    b3.write('.brain/learn-budget.json', JSON.stringify({ v: 1, history: [] }));
    assert.equal(m.readLearnBudget(b3.root), null, 'a state file with no alloc block reads as null');
  });
});

describe('S3.2 pick cap from the allocation (◆16): default cap derives from the budget, explicit cap wins', () => {
  function seedQuestions(b, n = 7) {
    for (let i = 1; i <= n; i++) {
      assert.equal(fileSelf(b, { question: `What year was Topic${i} released?`, entity: `Topic${i}` }).ok, true);
    }
  }
  function seedBudget(b, questionsAlloc) {
    b.write('.brain/learn-budget.json', JSON.stringify({
      v: 1, alloc: { think: 58, questions: questionsAlloc, triage: 8, surprise: 7, memory: 12 },
    }));
  }

  test('the default cap comes from the budget state when present (15->5, 10->3, 5->1, 0->0), else RESEARCH_PICK_CAP', (t) => {
    const b0 = brain(t);
    seedQuestions(b0);
    assert.equal(pickResearchQuestions({ root: b0.root, dryRun: true }).picks.length, 5, 'no budget file: the default is RESEARCH_PICK_CAP (5)');
    const b15 = brain(t);
    seedQuestions(b15); seedBudget(b15, 15);
    assert.equal(pickResearchQuestions({ root: b15.root, dryRun: true }).picks.length, 5, 'questions alloc 15 funds the full cap of 5 (no behaviour change at the new allocation)');
    const b10 = brain(t);
    seedQuestions(b10); seedBudget(b10, 10);
    assert.equal(pickResearchQuestions({ root: b10.root, dryRun: true }).picks.length, 3, 'questions alloc 10 caps picks at 3');
    const b5 = brain(t);
    seedQuestions(b5); seedBudget(b5, 5);
    assert.equal(pickResearchQuestions({ root: b5.root, dryRun: true }).picks.length, 1, 'questions alloc 5 caps picks at 1');
    const b0a = brain(t);
    seedQuestions(b0a); seedBudget(b0a, 0);
    assert.equal(pickResearchQuestions({ root: b0a.root, dryRun: true }).picks.length, 0, 'questions alloc 0 funds no picks — a starved budget picks nothing');
  });

  test('an explicit cap wins over the budget-derived default', (t) => {
    const b = brain(t);
    seedQuestions(b); seedBudget(b, 10);
    assert.equal(pickResearchQuestions({ root: b.root, cap: 2, dryRun: true }).picks.length, 2, 'explicit cap 2 wins over the budget-derived 3');
    assert.equal(pickResearchQuestions({ root: b.root, dryRun: true }).picks.length, 3, 'without an explicit cap the budget-derived 3 applies');
    const b2 = brain(t);
    seedQuestions(b2); seedBudget(b2, 0);
    assert.equal(pickResearchQuestions({ root: b2.root, cap: 4, dryRun: true }).picks.length, 4, 'an explicit cap still picks even when the budget alloc is 0');
  });

  test('dry-run picks stay free and weightless under a budget-derived cap (◆9 re-pinned)', (t) => {
    const b = brain(t);
    // Seven questions against a budget-derived cap of 3: the cap is what
    // distinguishes this from the plain default (5) — on current HEAD the
    // picks would be 5, not 3.
    seedQuestions(b, 7); seedBudget(b, 10);
    const before = JSON.stringify(qrows(b));
    const r1 = pickResearchQuestions({ root: b.root, dryRun: true });
    const r2 = pickResearchQuestions({ root: b.root, dryRun: true });
    assert.equal(r1.picks.length, 3, 'seven questions, budget-derived cap 3: exactly three pick');
    assert.equal(r2.picks.length, 3, 'the same three questions pick again in dry mode — nothing was consumed');
    assert.deepEqual(r1.pickCounts, {}, 'dry picks leave pick counts empty');
    assert.deepEqual(readPickCounts(b.root), {}, 'no persisted pick count after dry picks');
    assert.equal(JSON.stringify(qrows(b)), before, 'dry picking writes nothing to the question rows');
    assert.ok(qrows(b).every((q) => q.state === 'queued'), 'a dry pick never moves a question');
  });
});

describe('S3.3 weekly pull ceiling (◆11): ≤5 standing runs/week, derived from window-pulls.jsonl', () => {
  // Five distinct runs in the rolling week: one pull-log row per day.
  const fiveRuns = () => ([
    { ts: '2026-09-28T10:00:00Z', itemRef: 'Q-0001' },
    { ts: '2026-09-29T10:00:00Z', itemRef: 'Q-0002' },
    { ts: '2026-09-30T10:00:00Z', itemRef: 'Q-0003' },
    { ts: '2026-10-01T10:00:00Z', itemRef: 'Q-0004' },
    { ts: '2026-10-02T10:00:00Z', itemRef: 'Q-0005' },
  ]);
  function setupLive(b) {
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    b.write('.brain/window-pull-enabled', 'on\n');
  }

  test('at 5 distinct runs in the rolling week the step returns outcome ceiling: zero egress, zero fetches, nothing staged, no state change', async (t) => {
    const b = brain(t);
    setupLive(b);
    seedPulls(b, fiveRuns());
    const beforeLog = pullRows(b).length;
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn, dryRun: false, sleep: noSleep,
    });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.outcome, 'ceiling', `at the ceiling the outcome must be 'ceiling', got ${res.outcome}`);
    assert.equal(res.fetches, 0, 'a ceiling refusal fetches nothing');
    assert.equal(fetchFn.calls.length, 0, 'a ceiling refusal performs zero egress even with the window switch ON');
    assert.deepEqual(res.staged, [], 'nothing staged at the ceiling');
    assert.ok(res.plan.every((p) => p.outcome === 'ceiling'), 'every plan entry names the ceiling');
    assert.equal(pullRows(b).length, beforeLog, 'a ceiling refusal logs no pull attempt');
    assert.deepEqual(b.ls('inbox/raw'), [], 'no raw file lands at the ceiling');
    assert.equal(qrows(b)[0].state, 'queued', 'a ceiling refusal leaves the question queued');
  });

  test('the 30-minute clustering rule: rows within 30 min of the previous row are ONE run; a gap > 30 min starts a new run', async (t) => {
    // 7 rows but only 5 runs: three rows 10 min apart on 09-28 are one run.
    const b = brain(t);
    setupLive(b);
    seedPulls(b, [
      { ts: '2026-09-28T10:00:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-28T10:10:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-28T10:20:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-29T10:00:00Z', itemRef: 'Q-0002' },
      { ts: '2026-09-30T10:00:00Z', itemRef: 'Q-0003' },
      { ts: '2026-10-01T10:00:00Z', itemRef: 'Q-0004' },
      { ts: '2026-10-02T10:00:00Z', itemRef: 'Q-0005' },
    ]);
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn, dryRun: false, sleep: noSleep,
    });
    assert.equal(res.outcome, 'ceiling', '7 rows in 5 clustered runs still hit the ceiling');
    assert.equal(fetchFn.calls.length, 0);
    // The boundary: rows 31 minutes apart are TWO runs, 29 minutes apart are ONE.
    const b2 = brain(t);
    setupLive(b2);
    seedPulls(b2, [
      { ts: '2026-09-28T10:00:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-28T10:31:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-29T10:00:00Z', itemRef: 'Q-0002' },
      { ts: '2026-09-30T10:00:00Z', itemRef: 'Q-0003' },
      { ts: '2026-10-01T10:00:00Z', itemRef: 'Q-0004' },
    ]);
    const fetchFn2 = stubFetch(WIKI_BODY);
    const res2 = await researchStep({
      root: b2.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: fetchFn2, dryRun: false, sleep: noSleep,
    });
    assert.equal(res2.outcome, 'ceiling', 'a 31-minute gap starts a new run: 5 runs, ceiling');
    const b3 = brain(t);
    setupLive(b3);
    seedPulls(b3, [
      { ts: '2026-09-28T10:00:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-28T10:29:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-29T10:00:00Z', itemRef: 'Q-0002' },
      { ts: '2026-09-30T10:00:00Z', itemRef: 'Q-0003' },
      { ts: '2026-10-01T10:00:00Z', itemRef: 'Q-0004' },
    ]);
    const fetchFn3 = stubFetch(WIKI_BODY);
    const res3 = await researchStep({
      root: b3.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: fetchFn3, dryRun: false, sleep: noSleep,
    });
    assert.notEqual(res3.outcome, 'ceiling', 'a 29-minute gap is the same run: only 4 runs, the step proceeds');
    assert.equal(fetchFn3.calls.length, 1, 'below the ceiling the live pull runs');
  });

  test('refused/skipped-only rows still count as runs (they are pull attempts)', async (t) => {
    const b = brain(t);
    setupLive(b);
    seedPulls(b, fiveRuns().map((r, i) => ({ ...r, outcome: i % 2 === 0 ? 'refused' : 'skipped', reason: 'test: no pull' })));
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn, dryRun: false, sleep: noSleep,
    });
    assert.equal(res.outcome, 'ceiling', 'five refused/skipped runs still hit the ceiling');
    assert.equal(fetchFn.calls.length, 0);
  });

  test('fewer than 5 runs in the window: the step proceeds normally — and the pull it just made becomes the 5th run', async (t) => {
    const b = brain(t);
    setupLive(b);
    seedPulls(b, fiveRuns().slice(0, 4));
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn, dryRun: false, sleep: noSleep,
    });
    assert.equal(res.outcome, 'pulled', `4 runs is below the ceiling, got ${res.outcome}`);
    assert.equal(res.fetches, 1);
    assert.equal(fetchFn.calls.length, 1);
    assert.equal(res.staged.length, 1);
    assert.equal(qrows(b)[0].state, 'awaiting-landing');
    // The pull just made is itself a run in the window: 4 seeded + 1 fresh
    // = 5, so the very next step hits the ceiling.
    const fetchFn2 = stubFetch(WIKI_BODY);
    const res2 = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: fetchFn2, dryRun: false, sleep: noSleep,
    });
    assert.equal(res2.outcome, 'ceiling', 'after the 5th run lands, the next step is ceiling-blocked');
    assert.equal(fetchFn2.calls.length, 0);
  });

  test('runs older than 7 days do not count toward the ceiling — but fresh runs do', async (t) => {
    const b = brain(t);
    setupLive(b);
    seedPulls(b, fiveRuns().map((r) => ({ ...r, ts: '2026-09-20T10:00:00Z' })));
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn, dryRun: false, sleep: noSleep,
    });
    assert.notEqual(res.outcome, 'ceiling', 'five runs a fortnight ago are outside the rolling week');
    assert.equal(fetchFn.calls.length, 1);
    // That pull is 1 fresh run; 4 more fresh runs in the window fill the
    // ceiling, and the next step is blocked.
    appendPulls(b, fiveRuns().slice(0, 4));
    const fetchFn2 = stubFetch(WIKI_BODY);
    const res2 = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: fetchFn2, dryRun: false, sleep: noSleep,
    });
    assert.equal(res2.outcome, 'ceiling', '1 fresh pull + 4 fresh runs = 5 in-window runs: ceiling');
    assert.equal(fetchFn2.calls.length, 0);
  });

  test('dry-run plans are NOT pulls: a dry run adds no run, and a live run after it still sees only the seeded runs', async (t) => {
    const b = brain(t);
    setupLive(b);
    seedPulls(b, fiveRuns().slice(0, 4));
    const dryFetch = stubFetch(WIKI_BODY);
    const dry = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: dryFetch, dryRun: true, sleep: noSleep,
    });
    assert.equal(dry.outcome, 'dry-run', 'a dry run plans even below the ceiling');
    assert.equal(dryFetch.calls.length, 0);
    assert.equal(pullRows(b).length, 4, 'a dry-run plan adds no pull-log row');
    const liveFetch = stubFetch(WIKI_BODY);
    const live = await researchStep({
      root: b.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: liveFetch, dryRun: false, sleep: noSleep,
    });
    assert.equal(live.outcome, 'pulled', 'the dry plan did not become a 5th run: 4 seeded runs + a dry plan is still below the ceiling');
    assert.equal(liveFetch.calls.length, 1);
    // And at the ceiling a dry run still plans (it is not a pull, so the ceiling does not block planning).
    const b2 = brain(t);
    setupLive(b2);
    seedPulls(b2, fiveRuns());
    const dry2 = await researchStep({
      root: b2.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: stubFetch(WIKI_BODY), dryRun: true, sleep: noSleep,
    });
    assert.equal(dry2.outcome, 'dry-run', 'dry-run planning is never ceiling-blocked');
    assert.equal(pullRows(b2).length, 5, 'the dry plan at the ceiling adds no pull-log row either');
    // And a live run at the ceiling is blocked — the ceiling itself.
    const live2 = await researchStep({
      root: b2.root,
      picks: [{ id: 'Q-0001', query: buildResearchQuery({ entity: 'Rust', factType: 'release-year' }) }],
      fetchFn: stubFetch(WIKI_BODY), dryRun: false, sleep: noSleep,
    });
    assert.equal(live2.outcome, 'ceiling', '5 seeded runs: the live step is ceiling-blocked');
  });
});

describe('S3.4 auto-brake (◆19): evaluateBrake, checkAutoBrake, clearBrake', () => {
  test('evaluateBrake trips when parked share > 0.5 of touched questions', async () => {
    const m = await requireBrake();
    assert.equal(typeof m.evaluateBrake, 'function', 'evaluateBrake is not implemented yet (S3 auto-brake module missing)');
    const r = m.evaluateBrake({ touched: 3, parked: 2, birthFiled: 0, birthRejected: 0, pulls: 0, landedFacts: 0 });
    assert.equal(r.tripped, true);
    assert.ok(r.signals.some((s) => s.rule === 'parked-share'), `signals must name parked-share, got ${JSON.stringify(r.signals)}`);
    const s = r.signals.find((x) => x.rule === 'parked-share');
    assert.ok(Math.abs(s.value - 2 / 3) < 1e-9, `parked-share value must be 2/3, got ${s.value}`);
    assert.equal(s.threshold, 0.5);
  });
  test('evaluateBrake: exactly 0.5 parked share does NOT trip; zero touched never trips that rule', async () => {
    const m = await requireBrake();
    const boundary = m.evaluateBrake({ touched: 2, parked: 1, birthFiled: 0, birthRejected: 0, pulls: 0, landedFacts: 0 });
    assert.equal(boundary.tripped, false, 'exactly half parked is the boundary — it does not trip');
    assert.deepEqual(boundary.signals, []);
    const zero = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 0, landedFacts: 0 });
    assert.equal(zero.tripped, false, 'zero denominators never trip');
    assert.deepEqual(zero.signals, []);
  });
  test('evaluateBrake trips when the birth-proposal rejection rate > 0.5', async () => {
    const m = await requireBrake();
    const r = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 3, birthRejected: 2, pulls: 0, landedFacts: 0 });
    assert.equal(r.tripped, true);
    const s = r.signals.find((x) => x.rule === 'birth-rejection');
    assert.ok(s, `signals must name birth-rejection, got ${JSON.stringify(r.signals)}`);
    assert.ok(Math.abs(s.value - 2 / 3) < 1e-9);
    assert.equal(s.threshold, 0.5);
    const boundary = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 2, birthRejected: 1, pulls: 0, landedFacts: 0 });
    assert.equal(boundary.tripped, false, 'exactly half rejected is the boundary — it does not trip');
    const zero = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 0, landedFacts: 0 });
    assert.equal(zero.tripped, false, 'zero filed births never trip that rule');
  });
  test('evaluateBrake trips when facts-per-pull < 0.2', async () => {
    const m = await requireBrake();
    const r = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 5, landedFacts: 0 });
    assert.equal(r.tripped, true);
    const s = r.signals.find((x) => x.rule === 'facts-per-pull');
    assert.ok(s, `signals must name facts-per-pull, got ${JSON.stringify(r.signals)}`);
    assert.equal(s.value, 0);
    assert.equal(s.threshold, 0.2);
    const boundary = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 5, landedFacts: 1 });
    assert.equal(boundary.tripped, false, 'exactly 0.2 facts-per-pull is the boundary — it does not trip');
    const healthy = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 5, landedFacts: 2 });
    assert.equal(healthy.tripped, false, '0.4 facts-per-pull is healthy');
    const zero = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 0, landedFacts: 0 });
    assert.equal(zero.tripped, false, 'zero pulls never trip that rule');
  });
  test('evaluateBrake never trips on an empty week and reports every tripped rule at once', async () => {
    const m = await requireBrake();
    const empty = m.evaluateBrake({ touched: 0, parked: 0, birthFiled: 0, birthRejected: 0, pulls: 0, landedFacts: 0 });
    assert.equal(empty.tripped, false);
    assert.deepEqual(empty.signals, []);
    const all = m.evaluateBrake({ touched: 4, parked: 3, birthFiled: 4, birthRejected: 3, pulls: 10, landedFacts: 1 });
    assert.equal(all.tripped, true);
    assert.deepEqual(all.signals.map((s) => s.rule).sort(), ['birth-rejection', 'facts-per-pull', 'parked-share']);
  });

  // Seed 3 touched questions in the week: 2 parked, 1 answered (parked 2/3).
  function seedParkedShare(b) {
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust', at: IN_WEEK }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig', at: IN_WEEK }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Go released?', entity: 'Go', at: IN_WEEK }).ok, true);
    withNow(IN_WEEK_2, () => { assert.equal(parkQuestion({ root: b.root, id: 'Q-0001' }).ok, true); });
    withNow(IN_WEEK_2, () => { assert.equal(parkQuestion({ root: b.root, id: 'Q-0002' }).ok, true); });
    withNow(IN_WEEK_3, () => { assert.equal(answerQuestion({ root: b.root, id: 'Q-0003', text: '2009' }).ok, true); });
  }

  test('checkAutoBrake trips on a parked share > 0.5: files EXACTLY ONE demand naming the rule with numbers, writes the brake state file', async (t) => {
    const m = await requireBrake();
    assert.equal(typeof m.checkAutoBrake, 'function', 'checkAutoBrake is not implemented yet (S3 auto-brake module missing)');
    const b = brain(t);
    seedParkedShare(b);
    const res = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.tripped, true);
    assert.ok(res.signals.some((s) => s.rule === 'parked-share'));
    const demands = readDemands(b.root);
    assert.equal(demands.length, 1, 'exactly one demand is filed on trip');
    const d = demands[0];
    assert.equal(d.kind, 'research');
    assert.equal(d.source, 'core');
    assert.equal(d.budget_usd, 0.01, 'the brake demand carries the no-spend-required $0.01 budget');
    assert.equal(d.status, 'proposed', 'filed, never auto-approved');
    assert.match(d.statement, /parked-share/i, 'the demand statement names the tripped rule');
    assert.match(d.statement, /2/, 'the demand statement carries the parked count');
    assert.match(d.statement, /3/, 'the demand statement carries the touched count');
    assert.equal(res.demandId, d.id, 'the returned demand id is the filed demand');
    assert.ok(b.exists('.brain/self-growth-brake.json'), 'the brake state file is written');
    const state = JSON.parse(b.read('.brain/self-growth-brake.json'));
    assert.equal(state.tripped, true);
    assert.ok(state.at, 'the brake state carries a timestamp');
    assert.deepEqual(state.signals, res.signals, 'the brake state carries the same signals');
  });

  test('checkAutoBrake is idempotent: a second call while tripped files NO second demand', async (t) => {
    const m = await requireBrake();
    const b = brain(t);
    seedParkedShare(b);
    const first = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(first.tripped, true);
    const stateBefore = b.read('.brain/self-growth-brake.json');
    const second = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(second.tripped, true, 'the brake stays tripped until Max clears it');
    assert.equal(readDemands(b.root).length, 1, 'no second demand on the second call');
    assert.equal(second.demandId, first.demandId, 'the second call reports the same demand');
    assert.equal(b.read('.brain/self-growth-brake.json'), stateBefore, 'the brake state file is untouched by the second call');
  });

  test('checkAutoBrake trips on a birth-rejection rate > 0.5 (rejected = demoted via rejectDemand)', async (t) => {
    const m = await requireBrake();
    const b = brain(t);
    // Three loop-filed birth proposals in the week; two rejected.
    // (D3: the demands store has no 'rejected' status — rejection IS demoted
    // via rejectDemand, with a 'rejected: ...' history note.)
    assert.equal(fileDemandAt(b, IN_WEEK, {}).ok, true);
    assert.equal(fileDemandAt(b, IN_WEEK, {}).ok, true);
    assert.equal(fileDemandAt(b, IN_WEEK, {}).ok, true);
    assert.equal(rejectDemand({ root: b.root, id: 'D-0001', reason: 'not a real domain' }).ok, true);
    assert.equal(rejectDemand({ root: b.root, id: 'D-0002', reason: 'duplicate of an existing domain' }).ok, true);
    const res = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(res.tripped, true);
    assert.ok(res.signals.some((s) => s.rule === 'birth-rejection'), `signals must name birth-rejection, got ${JSON.stringify(res.signals)}`);
    assert.equal(readDemands(b.root).length, 4, 'three seeded proposals + exactly one brake demand');
  });

  test('checkAutoBrake trips on facts-per-pull < 0.2 (5 pulls, 0 landed)', async (t) => {
    const m = await requireBrake();
    const b = brain(t);
    seedPulls(b, [
      { ts: '2026-09-28T10:00:00Z', itemRef: 'Q-0001' },
      { ts: '2026-09-29T10:00:00Z', itemRef: 'Q-0002' },
      { ts: '2026-09-30T10:00:00Z', itemRef: 'Q-0003' },
      { ts: '2026-10-01T10:00:00Z', itemRef: 'Q-0004' },
      { ts: '2026-10-02T10:00:00Z', itemRef: 'Q-0005' },
    ]);
    const res = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(res.tripped, true);
    assert.ok(res.signals.some((s) => s.rule === 'facts-per-pull'));
    assert.equal(readDemands(b.root).length, 1, 'exactly one brake demand');
  });

  test('checkAutoBrake does NOT trip on a boundary week (parked share exactly 0.5) and files nothing', async (t) => {
    const m = await requireBrake();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust', at: IN_WEEK }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig', at: IN_WEEK }).ok, true);
    withNow(IN_WEEK_2, () => { assert.equal(parkQuestion({ root: b.root, id: 'Q-0001' }).ok, true); });
    withNow(IN_WEEK_3, () => { assert.equal(answerQuestion({ root: b.root, id: 'Q-0002', text: '2016' }).ok, true); });
    const res = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(res.tripped, false, '1 parked of 2 touched is exactly 0.5 — no trip');
    assert.deepEqual(res.signals, []);
    assert.deepEqual(readDemands(b.root), [], 'no demand on a non-trip');
    assert.equal(b.exists('.brain/self-growth-brake.json'), false, 'no brake state file on a non-trip');
  });

  test('checkAutoBrake never trips on an empty week', async (t) => {
    const m = await requireBrake();
    const b = brain(t);
    const res = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(res.tripped, false);
    assert.deepEqual(res.signals, []);
    assert.deepEqual(readDemands(b.root), []);
    assert.equal(b.exists('.brain/self-growth-brake.json'), false);
  });

  test('while tripped, pickResearchQuestions returns zero picks; after clearBrake picks resume (clearing is a Max action)', async (t) => {
    const m = await requireBrake();
    assert.equal(typeof m.clearBrake, 'function', 'clearBrake is not implemented yet (S3 auto-brake module missing)');
    const b = brain(t);
    seedParkedShare(b);
    // A fourth, still-queued question is the pick candidate — filed AFTER the
    // trip seed, with its own entity so S1 dedupe never fires. It is queued,
    // not touched, so it does not dilute the parked ratio.
    assert.equal(fileSelf(b, { question: 'What year was Cobol released?', entity: 'Cobol', at: IN_WEEK }).ok, true);
    const before = pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
    assert.equal(before.picks.length, 1, 'before the trip the queued question picks');
    const trip = m.checkAutoBrake({ root: b.root, now: NOW });
    assert.equal(trip.tripped, true);
    const halted = pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
    assert.deepEqual(halted.picks, [], 'while tripped, picking halts — zero picks even in dry mode');
    const haltedExplicit = pickResearchQuestions({ root: b.root, cap: 5, dryRun: false });
    assert.deepEqual(haltedExplicit.picks, [], 'while tripped, an explicit cap does not un-halt picking');
    const cleared = m.clearBrake({ root: b.root });
    assert.equal(cleared.ok, true, cleared.reason);
    assert.equal(b.exists('.brain/self-growth-brake.json'), false, 'clearBrake removes the brake state file');
    const resumed = pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
    assert.equal(resumed.picks.length, 1, 'after Max clears the brake, picks resume');
    assert.equal(resumed.picks[0].id, 'Q-0004');
  });
});

describe('S3.5 health.learn metrics (◆4): counts and ids only, read-only', () => {
  const MARKER = 'ZQX-MARKER-7F3A9';

  // Seed a full week: Q-0001 answered in-week, Q-0002 parked in-week,
  // Q-0003 queued in-week, Q-0004 answered out-of-week; 3 pulls in-week
  // (2 pulled, 1 skipped) + 1 pulled out-of-week; 2 birth demands in-week
  // (1 approved, 1 proposed); 2 consult events in-week + 1 run event + 1
  // consult out-of-week.
  function seedWeek(b) {
    assert.equal(fileSelf(b, { question: `When was Rust released ${MARKER}?`, entity: 'Rust', at: IN_WEEK }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig', at: IN_WEEK }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Go released?', entity: 'Go', at: IN_WEEK }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Cobol released?', entity: 'Cobol', at: OUT_WEEK }).ok, true);
    withNow(IN_WEEK_3, () => { assert.equal(answerQuestion({ root: b.root, id: 'Q-0001', text: '2015' }).ok, true); });
    withNow(IN_WEEK_2, () => { assert.equal(parkQuestion({ root: b.root, id: 'Q-0002' }).ok, true); });
    withNow('2026-09-21T10:00:00Z', () => { assert.equal(answerQuestion({ root: b.root, id: 'Q-0004', text: '1959' }).ok, true); });
    seedPulls(b, [
      { ts: '2026-09-28T10:00:00Z', itemRef: 'Q-0001', outcome: 'pulled' },
      { ts: '2026-09-29T10:00:00Z', itemRef: 'Q-0002', outcome: 'pulled' },
      { ts: '2026-09-30T10:00:00Z', itemRef: 'Q-0003', outcome: 'skipped', reason: 'empty result' },
      { ts: OUT_WEEK, itemRef: 'Q-0004', outcome: 'pulled' },
    ]);
    const s1 = `BIRTH PROPOSAL (shadow-only): Systems languages ${MARKER} — research`;
    assert.equal(fileDemandAt(b, IN_WEEK, { statement: s1 }).ok, true);
    assert.equal(fileDemandAt(b, IN_WEEK, {}).ok, true);
    assert.equal(approveDemandAt(b, 'D-0001', s1, '2026-10-02T10:00:00Z').ok, true);
    b.write('.brain/skill-runs.jsonl', [
      JSON.stringify({ v: 1, ts: '2026-10-01T09:00:00Z', skill: 'dictionary-lookup', event: 'consult', outcome: 'annotated', via: 'consult' }),
      JSON.stringify({ v: 1, ts: '2026-10-02T09:00:00Z', skill: 'read-sensibly', event: 'consult', outcome: 'annotated', via: 'consult' }),
      JSON.stringify({ v: 1, ts: '2026-10-01T09:00:00Z', skill: 'dictionary-lookup', outcome: 'pass', via: 'manual' }),
      JSON.stringify({ v: 1, ts: '2026-09-20T09:00:00Z', skill: 'dictionary-lookup', event: 'consult', outcome: 'annotated', via: 'consult' }),
    ].join('\n') + '\n');
  }

  test('healthLearn counts the week honestly: questions, pulls, landed facts, births, consults', async (t) => {
    const m = await requireMetrics();
    assert.equal(typeof m.healthLearn, 'function', 'healthLearn is not implemented yet (S3 metrics module missing)');
    const b = brain(t);
    seedWeek(b);
    const h = m.healthLearn({ root: b.root, now: NOW });
    assert.equal(h.week.start, WEEK_START, 'the week is the rolling 7 days ending at now');
    assert.equal(h.week.end, new Date(NOW).toISOString());
    assert.deepEqual(h.questions.opened.ids.sort(), ['Q-0001', 'Q-0002', 'Q-0003']);
    assert.equal(h.questions.opened.count, 3);
    assert.deepEqual(h.questions.answered.ids, ['Q-0001']);
    assert.equal(h.questions.answered.count, 1);
    assert.deepEqual(h.questions.parked.ids, ['Q-0002']);
    assert.equal(h.questions.parked.count, 1);
    assert.equal(h.pulls.total, 3, 'only in-week pull rows count');
    assert.deepEqual(h.pulls.byOutcome, { pulled: 2, skipped: 1 });
    assert.deepEqual([...h.pulls.itemRefs].sort(), ['Q-0001', 'Q-0002', 'Q-0003']);
    assert.deepEqual(h.landedFacts.ids, ['Q-0001'], 'landed facts are the questions answered in the week (ids only)');
    assert.equal(h.landedFacts.count, 1);
    assert.deepEqual(h.landedFacts.ids, h.questions.answered.ids, 'landed-fact ids ARE the answered-question ids (D4)');
    assert.deepEqual(h.births.filed.ids.sort(), ['D-0001', 'D-0002']);
    assert.equal(h.births.filed.count, 2);
    assert.deepEqual(h.births.approved.ids, ['D-0001']);
    assert.equal(h.births.approved.count, 1);
    assert.ok(Array.isArray(h.births.admissionSkills), 'admissionSkills is always an array');
    assert.equal(h.skillConsults.count, 2, 'only in-week consult events count — not the run event, not the out-of-week consult');
    assert.deepEqual([...h.skillConsults.skills].sort(), ['dictionary-lookup', 'read-sensibly']);
  });

  test('HARD RULE: the returned JSON contains NO question or demand text — ids and counts only', async (t) => {
    const m = await requireMetrics();
    const b = brain(t);
    seedWeek(b);
    const h = m.healthLearn({ root: b.root, now: NOW });
    const text = JSON.stringify(h);
    assert.ok(!text.includes(MARKER), `health.learn leaked the marker string into its output: ${text}`);
    assert.ok(!text.includes('When was Rust released'), 'health.learn leaked question text');
    assert.ok(!text.includes('Systems languages'), 'health.learn leaked demand text');
    assert.ok(!text.includes('BIRTH PROPOSAL'), 'health.learn leaked demand text');
    assert.ok(!text.includes('2015'), 'health.learn leaked answer text');
  });

  test('healthLearn is read-only: two calls return identical output and write nothing', async (t) => {
    const m = await requireMetrics();
    const b = brain(t);
    seedWeek(b);
    const before = listFiles(b.root);
    const h1 = m.healthLearn({ root: b.root, now: NOW });
    const h2 = m.healthLearn({ root: b.root, now: NOW });
    assert.deepEqual(h2, h1, 'the second call returns identical output');
    assert.deepEqual(listFiles(b.root), before, 'healthLearn writes no files under the fixture root');
  });

  test('absent sources report 0/empty honestly, never fake', async (t) => {
    const m = await requireMetrics();
    const b = brain(t);
    const h = m.healthLearn({ root: b.root, now: NOW });
    assert.equal(h.questions.opened.count, 0);
    assert.deepEqual(h.questions.opened.ids, []);
    assert.equal(h.questions.answered.count, 0);
    assert.deepEqual(h.questions.answered.ids, []);
    assert.equal(h.questions.parked.count, 0);
    assert.deepEqual(h.questions.parked.ids, []);
    assert.equal(h.pulls.total, 0);
    assert.deepEqual(h.pulls.byOutcome, {});
    assert.deepEqual(h.pulls.itemRefs, []);
    assert.equal(h.landedFacts.count, 0);
    assert.deepEqual(h.landedFacts.ids, []);
    assert.equal(h.births.filed.count, 0);
    assert.deepEqual(h.births.filed.ids, []);
    assert.equal(h.births.approved.count, 0);
    assert.deepEqual(h.births.approved.ids, []);
    assert.deepEqual(h.births.admissionSkills, [], 'no admission report present: empty, honestly');
    assert.equal(h.skillConsults.count, 0, 'no skill-runs file yet (S4 builds consult): 0, honestly');
    assert.deepEqual(h.skillConsults.skills, []);
  });
});
