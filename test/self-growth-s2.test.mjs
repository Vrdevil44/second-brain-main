// Self-growth S2 — Research step + answering chain (design §A3–A7, ◆3/5/8/9/10/11/15).
// FAIL-FIRST tests: every test here must FAIL on current HEAD (the S2 module
// does not exist yet) and PASS once the S2 builder lands the surface.
// DRY MODE ONLY: no live fire, no network — canned pull fixtures + offline
// replay via an injected fetchFn. The real fetch path is never called.
//
// Test conventions follow test/self-growth-s1.test.mjs: throwaway fixture
// brains, deterministic, zero network, zero model calls, BRAIN_NOW pinning.
//
// ASSUMED NEW SURFACE (the builder implements exactly these names):
//   scripts/self-growth-research.mjs (new module; the S2 research step):
//     Constants:
//       - RESEARCH_PICK_CAP = 5 (default per-cycle pick cap, A3)
//       - DEPTH_CAP = 2 (recursion depth cap, A7/◆3)
//       - CHILD_CAP_PER_CYCLE = 5 (per-cycle child-question filing cap, A7/◆3)
//       - EMPTY_RESEARCH_PARK_AFTER = 2 (empty research twice -> parked, A6/◆10)
//       - REAL_PICK_PARK_AFTER = 3 (3 real picks without resolution -> parked, A6/◆10)
//       - PARKED_TTL_DAYS = 90 (parked rows expire after 90 days, A6/◆10)
//       - BIRTH_LINEAGE_THRESHOLD = 3 (distinct answered root lineages, A7/◆5)
//       - BIRTH_ORPHAN_THRESHOLD = 5 (orphan facts on one theme, A7/◆5)
//       - BIRTH_MIN_SOURCES = 2 (distinct sources for the orphan threshold, A7/◆5)
//       - LIVE_ENABLE_CRITERIA = { firstLiveRuns: 1, fetchCap: 5,
//         ownerNotified: true, ownerCanWatch: true, reviewBeforeStanding: true,
//         standingEnablement: false } (A4/◆15, written expectations)
//     - isWindowEnabled(root) -> boolean; the owner's 2026-10-22 switch is the
//       file .brain/window-pull-enabled; absent = OFF.
//     - writesEnabled(env = process.env) -> boolean; false iff BRAIN_WRITES
//       is '0' (the consolidate.mjs gate convention: unset/'1' = writes ok).
//     - pickResearchQuestions({ root, cap, dryRun }) -> { ok, picks, pickCounts }
//       Picks queued, asked_to 'self' questions only, ordered priority (high,
//       normal, low) then age (oldest created_at first), at most cap (default
//       RESEARCH_PICK_CAP). A pick is { id, question, priority, entity,
//       pickCount } — entity from the filing sidecar when the question was
//       filed with one, else null. dryRun picks are FREE and WEIGHTLESS (◆9):
//       they do not increment pick_count, do not draw budget, and can never
//       park a question; a non-dry pick increments the persisted pick count
//       for that question. Picking never changes a row (no state/history write).
//     - readPickCounts(root) -> { [questionId]: n } (persisted pick counts).
//     - researchStep({ root, picks, fetchFn, dryRun, sleep }) ->
//         Promise<{ ok, mode, outcome, reason, fetches, budgetDraw, staged,
//         plan, planPath }>
//       picks are [{ id, query }] (query prebuilt by the caller via
//       buildResearchQuery from self-growth-triage.mjs: public entity + fact
//       type only — natural-language question text is NEVER fed to a query
//       builder). fetchFn is injected (offline replay); its shape mirrors
//       window-pull's defaultFetch: (url, opts) -> { ok, status,
//       text: async () => body }. sleep is an injectable rate-gap (default
//       the real 2 s gap; tests pass a no-op).
//       mode: 'dry-run' | 'live' | 'off'. outcome: 'dry-run' | 'pulled' |
//       'off-skipped' | 'switch-off' | 'writes-blocked' | 'refused-only' |
//       'skipped-only' | 'nothing-to-do'. staged: [{ itemRef, rawPath }] for
//       pulls that staged a raw file. plan: per-pick plan entries.
//       - Switch OFF (A4/◆11): outcome 'off-skipped', zero fetches, zero
//         egress, questions stay queued.
//       - Dry run (A4/◆4): the plan is written ONLY under .brain/ (planPath
//         starts with '.brain/'); zero fetches, zero egress, budgetDraw 0,
//         nothing staged, no portal/inbox/knowledge file is created or
//         changed, question states unchanged.
//       - Live (switch ON, dryRun false): Tier-1 first, Tier-2 only with its
//         existing approval record (scope: window-pull:<host>), mirroring
//         window-pull.mjs resolveTarget/hasApproval; an unapproved Tier-2
//         target is refused, never fetched. Each pull stages a raw file
//         under inbox/raw/ with window-pull frontmatter (source_url,
//         item_ref: the question id, content_sha256), appends a 'pulled' row
//         to .brain/window-pulls.jsonl, and moves the question to
//         awaiting-landing. The switch is re-checked BEFORE EVERY fetch (◆11):
//         if it disappears mid-run the step stops with outcome 'switch-off'
//         and performs no further fetch. A pull that yields zero claims
//         stages nothing, leaves the question queued, and records an 'empty'
//         research outcome for it (see recordResearchOutcome).
//       - BRAIN_WRITES=0 (A4/◆11): outcome 'writes-blocked', staged is [],
//         nothing is written under inbox/raw/.
//     - checkCorroboration(claims) -> { ok, corroborated, reason, sources }
//       Pure, over claims [{ text, host?, sourceUrl?, tier? }]; host is taken
//       from `host` or derived from sourceUrl. A claim is corroborated iff
//       the same normalized claim text comes from >= 2 DISTINCT hosts, or
//       from ONE Tier-1 authoritative host (the pinned Tier-1 allowlist:
//       en.wikipedia.org + DuckDuckGo, as in window-pull/cross-verify).
//       Two claims from the same host never corroborate; empty claims never
//       corroborate. sources is the distinct-host list.
//     - landResearchClaims({ root, questionId, claims, targetNodeId }) ->
//         { ok, landed, rejected }
//       Claims are [{ text, host?, sourceUrl?, tier?, gatePassed }]. Only
//       gate-passed claims are considered (◆3/◆8: children/landing come only
//       from gate-passed claims); a claim without gatePassed: true is
//       rejected with a gate reason. Each surviving claim must pass the
//       corroboration gate (checkCorroboration over its sources) or it is
//       rejected with a corroboration reason — never landed. ok is false
//       only for call-level failures (unknown question, question not in
//       awaiting-landing). Landed facts are appended REUSE-FIRST to the
//       EXISTING node page knowledge/<targetNodeId>.md (no new page is
//       created for the entity) as fact lines in the seed fact-line shape:
//         [F-NNNN] recorded:<iso> valid:<iso>..none status:active | <text> |
//           src:web-claim host:<host> ev:<question-id> "<text>"
//       landed is [{ factId, nodeId, host, text }]; factIds are distinct
//       F-NNNN ids. rejected is [{ text, host, reason }].
//     - markAnsweredByLanding({ root, questionId, factId, targetNodeId }) ->
//         { ok, question } | { ok: false, code, reason }
//       awaiting-landing -> answered ONLY when the fact line with factId on
//       the target node's page carries the question id in its ev (◆10).
//       A fact on another node is NOT an answer even when it shares the
//       entity; a fact whose ev does not cite the question id is NOT an
//       answer. On success the row is answered (answered_at set, ev gains
//       the fact id, history entry 'answered') and the question's research
//       outcome counts reset (resolved). Codes: 'NOT_FOUND' (no question /
//       no such fact line on the node), 'BAD_TRANSITION' (question not
//       awaiting-landing), 'NOT_AN_ANSWER' (ev/node mismatch).
//     - recordResearchOutcome({ root, questionId, outcome, dryRun }) ->
//         { ok, parked, emptyCount, unresolvedCount }
//       outcome: 'empty' | 'unresolved' | 'resolved'. 'empty' increments the
//       empty count; at EMPTY_RESEARCH_PARK_AFTER (2) the question is
//       parked (from queued or awaiting-landing). 'unresolved' increments
//       the real-pick-no-resolution count; at REAL_PICK_PARK_AFTER (3) the
//       question is parked. 'resolved' resets both counts to 0. With
//       dryRun: true the call is a no-op (◆9: a dry pick can never park):
//       no count moves, parked is false. Parking uses the S1 parkQuestion
//       transition, so a parked question is surfaced once by the sweep,
//       expires after PARKED_TTL_DAYS, and unpark is manual.
//     - readResearchOutcomes(root) -> { [questionId]: { empty, unresolved } }.
//     - deriveChildQuestions({ root, parentQuestionId, claims, depth, graph,
//         domains, triageFn, passId, cap }) -> { ok, children, skipped }
//       depth is the PARENT question's depth (0 for a root question).
//       claims are [{ text, entity, host?, sourceUrl?, tier?, gatePassed }].
//       A child is filed (via fileCoreQuestion: source core, asked_to self,
//       same passId) ONLY if: the claim is gate-passed (◆3); the claim's
//       tier is 1 (Tier-1 only); the child re-passes the A2 triage fork
//       (triageFn({ question, entity, graph, sourceClass: 'general' }) ->
//       { ok, route, class, reason }; route must be 'research'); the child
//       has a relevance anchor — its entity matches an existing node
//       (id or name, case-insensitive) or a domain in `domains`; depth <
//       DEPTH_CAP; the per-cycle child cap (default CHILD_CAP_PER_CYCLE)
//       is not yet reached. A child question carries NO URLs or fetch
//       targets from claim text (no 'http', no url/fetchTarget field).
//       children are the filed rows; skipped is [{ entity, reason }] with
//       reasons naming the failing check ('gate', 'tier', 'triage',
//       'no-relevance-anchor', 'depth-cap', 'child-cap', 'duplicate').
//       Filed children record depth + parentId in the depth sidecar.
//     - readQuestionDepth(root) -> { [questionId]: { depth, parentId } }.
//     - checkReuseBeforeBirth({ graph, domains, candidateName, aliases }) ->
//         { ok, reuse, matches }
//       Pure reuse check (◆7): a match when the normalized candidate name
//       (lowercased, punctuation-stripped) equals an existing node name or
//       alias, equals a domain, matches an alias, or is a substring of /
//       contains an existing node name or domain (either direction, shorter
//       side >= 4 chars). matches is [{ id?, name, via }] with via 'name' |
//       'alias' | 'near-duplicate' | 'domain'.
//     - evaluateBirthEvidence({ root, lineages, orphanFacts, candidate,
//         graph, domains, kind }) -> { ok, proposal }
//       lineages: [{ rootId, answered, hadHomeDomain, sources? }] — a
//       parent + its children share one rootId = ONE lineage (◆5).
//       orphanFacts: [{ theme, sources }] — one entry per orphan fact.
//       candidate: { name, aliases? }; kind: 'research' | 'skill'
//       (default 'research'). Threshold (◆5): >= BIRTH_LINEAGE_THRESHOLD
//       distinct ANSWERED root lineages whose facts had NO home domain, OR
//       >= BIRTH_ORPHAN_THRESHOLD orphan facts on ONE theme from
//       >= BIRTH_MIN_SOURCES distinct sources. Below threshold proposal is
//       null and nothing is filed. At threshold the reuse check runs first
//       (◆7): a reuse hit files nothing (proposal null, reason names
//       'reuse'). Otherwise a BIRTH PROPOSAL demand is filed via the
//       demands store (kind skill|research, budget 0, source 'core') with
//       the evidence bundle (lineage root ids + distinct hosts, or theme +
//       orphan count + sources) in its ev/rationale, and proposal is
//       { demandId, kind, shadowOnly: true, evidence } — loop-originated
//       births are SHADOW-ONLY in v1 (◆6): filed and logged, status
//       'proposed', never auto-approved; the rationale names SHADOW.
//     - liveEnableChecklist() -> string[]; the ◆15 criteria in plain words.
//   A `graph` here is the minimal shape the fork consumes (as in S1):
//     { nodes: [{ id, kind, class, name }], edges: [{ from, to, rel }] }
//   A landed fact line follows the seed fact-line shape (see
//   landResearchClaims above); markAnsweredByLanding reads the ev token
//   of the fact line on the target node's page.
//
// Canned pull fixtures (offline replay — the ONLY fetch bodies used):
//   WIKI_BODY: a Wikipedia opensearch JSON reply for 'Rust' (Tier-1).
//   EMPTY_BODY: '[]' — a fetch that yields zero claims.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeBrain, NOW } from './helpers/fixture.mjs';
import * as qs from '../scripts/question-store.mjs';
import { staleQuestions } from '../scripts/question-sweep.mjs';
import { readDemands } from '../scripts/demands.mjs';
import { buildResearchQuery } from '../scripts/self-growth-triage.mjs';

const {
  askQuestion, markAskedQuestion, answerQuestion,
  fileCoreQuestion, markAwaitingLanding, parkQuestion, unparkQuestion,
} = qs;

before(() => { process.env.BRAIN_NOW = NOW; });
after(() => { delete process.env.BRAIN_NOW; });

function brain(t) { const b = makeBrain(); t.after(() => b.cleanup()); return b; }
const qrows = (b) => (b.exists('core/demand-questions.jsonl') ? b.read('core/demand-questions.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const qrow = (b, id) => qrows(b).find((q) => q.id === id);
const withNow = (iso, fn) => { const prev = process.env.BRAIN_NOW; process.env.BRAIN_NOW = iso; try { return fn(); } finally { process.env.BRAIN_NOW = prev; } };

let passSeq = 0;
const nextPass = () => `pass-s2-${++passSeq}`;
function fileSelf(b, { question, entity, priority = 'normal', passId = nextPass(), ttlDays, at } = {}) {
  const run = () => fileCoreQuestion({ root: b.root, question, askedTo: 'self', entity, priority, passId, ttlDays });
  return at ? withNow(at, run) : run();
}

// The S2 module does not exist yet: load it dynamically so a missing module
// fails each test with a clear message instead of failing the whole file.
async function loadResearch() {
  try { return await import('../scripts/self-growth-research.mjs'); }
  catch { return null; }
}
const requireResearch = async () => {
  const m = await loadResearch();
  assert.ok(m, 'scripts/self-growth-research.mjs does not exist yet (S2 research step missing)');
  return m;
};

// Seed a knowledge node page (reuse-first landing target) with fact lines.
function seedNode(b, nodeId, lines = []) {
  b.write(`knowledge/${nodeId}.md`, `---\nid: ${nodeId}\ntitle: ${nodeId}\nupdated: 2026-10-04\n---\n\n# ${nodeId}\n${lines.join('\n')}\n`);
}
const factLine = (id, text, { src = 'owner', host = null, ev = 'fixture-chat' } = {}) =>
  `[${id}] recorded:2026-10-04 valid:2026-10-04..none status:active | ${text} | src:${src}${host ? ` host:${host}` : ''} ev:${ev} "${text}"`;

// Canned pull fixtures (offline replay only — no network, no live fire).
const WIKI_BODY = JSON.stringify([
  'Rust',
  ['Rust (programming language)'],
  ['Rust is a multi-paradigm programming language.'],
  ['https://en.wikipedia.org/wiki/Rust_(programming_language)'],
]);
const EMPTY_BODY = '[]';

// Injected fetch stub, mirroring window-pull's defaultFetch shape:
// (url, opts) -> { ok, status, text: async () => body }. calls records URLs.
function stubFetch(body, hooks = {}) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    if (hooks.onCall) await hooks.onCall(calls.length, url);
    if (hooks.bodyFor) {
      const v = hooks.bodyFor(url);
      if (v !== undefined) return { ok: true, status: 200, text: async () => v };
    }
    return { ok: true, status: 200, text: async () => body };
  };
  fn.calls = calls;
  return fn;
}
const noSleep = async () => {};
const withQuery = (p, factType = 'release-year') => ({ ...p, query: buildResearchQuery({ entity: p.entity ?? p.question, factType }) });

describe('S2.1 pick (A3): priority then age, per-cycle cap, dry picks weightless', () => {
  test('picks are ordered priority then age: high first, oldest within a priority', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust', priority: 'high', at: '2026-09-01T00:00:00Z' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig', priority: 'high', at: '2026-10-01T00:00:00Z' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Go released?', entity: 'Go', priority: 'normal', at: '2026-09-01T00:00:00Z' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Cobol released?', entity: 'Cobol', priority: 'low', at: '2026-09-01T00:00:00Z' }).ok, true);
    const r = m.pickResearchQuestions({ root: b.root, cap: 3, dryRun: true });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(r.picks.map((p) => p.id), ['Q-0001', 'Q-0002', 'Q-0003']);
  });
  test('the per-cycle cap is respected (explicit cap 2 picks at most 2)', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    for (const [q, e] of [['What year was Rust released?', 'Rust'], ['What year was Zig released?', 'Zig'], ['What year was Go released?', 'Go']]) {
      assert.equal(fileSelf(b, { question: q, entity: e }).ok, true);
    }
    const r = m.pickResearchQuestions({ root: b.root, cap: 2, dryRun: true });
    assert.equal(r.picks.length, 2);
  });
  test('RESEARCH_PICK_CAP is 5 and is the default when no cap is passed', async (t) => {
    const m = await requireResearch();
    assert.equal(m.RESEARCH_PICK_CAP, 5, `RESEARCH_PICK_CAP is ${m.RESEARCH_PICK_CAP}; design caps research picks per cycle at 5`);
    const b = brain(t);
    for (let i = 1; i <= 7; i++) {
      assert.equal(fileSelf(b, { question: `What year was Topic${i} released?`, entity: `Topic${i}` }).ok, true);
    }
    const r = m.pickResearchQuestions({ root: b.root, dryRun: true });
    assert.equal(r.picks.length, 5, 'the default cap picks at most 5 per cycle');
  });
  test('only queued self questions are picked: max, parked, awaiting-landing and answered are never picked', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Go released?', entity: 'Go' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Cobol released?', entity: 'Cobol' }).ok, true);
    assert.equal(fileCoreQuestion({ root: b.root, question: 'Should the brain greet him?', askedTo: 'max', passId: nextPass() }).ok, true);
    markAskedQuestion({ root: b.root, id: 'Q-0002' });
    markAwaitingLanding({ root: b.root, id: 'Q-0003' });
    answerQuestion({ root: b.root, id: 'Q-0004', text: '1959' });
    const r = m.pickResearchQuestions({ root: b.root, cap: 10, dryRun: true });
    assert.deepEqual(r.picks.map((p) => p.id), ['Q-0001']);
  });
  test('a self question filed by Max (source max, asked_to self) is pickable too — picking is source-agnostic', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(askQuestion({ root: b.root, question: 'What year was Rust released?', askedTo: 'self' }).ok, true);
    const r = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
    assert.deepEqual(r.picks.map((p) => p.id), ['Q-0001']);
  });
  test('dry-mode picks are free and weightless: no pick_count increment, no row change, no budget draw', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const before = JSON.stringify(qrows(b));
    const r1 = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
    const r2 = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
    assert.equal(r1.picks.length, 1);
    assert.equal(r2.picks.length, 1, 'the same question is pickable again in dry mode — nothing was consumed');
    assert.deepEqual(r1.pickCounts, {}, 'dry picks leave pick counts empty');
    assert.deepEqual(r2.pickCounts, {}, 'a second dry pick still leaves pick counts empty');
    assert.deepEqual(m.readPickCounts(b.root), {}, 'no persisted pick count after dry picks');
    assert.equal(JSON.stringify(qrows(b)), before, 'dry picking writes nothing to the question row');
    assert.equal(qrows(b)[0].state, 'queued', 'a dry pick never moves a question');
  });
  test('dry-mode picks can never park a question, however often repeated', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    for (let i = 0; i < 5; i++) {
      const r = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: true });
      assert.equal(r.picks.length, 1, `dry pick ${i + 1} must still pick the question`);
    }
    assert.equal(qrows(b)[0].state, 'queued', 'five dry picks must never park');
    assert.deepEqual(m.readPickCounts(b.root), {});
  });
  test('real (non-dry) picks increment pick_count per pick', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const r1 = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: false });
    assert.equal(r1.pickCounts['Q-0001'], 1, 'a real pick increments pick_count to 1');
    const r2 = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: false });
    assert.equal(r2.pickCounts['Q-0001'], 2, 'a second real pick increments pick_count to 2');
    assert.deepEqual(m.readPickCounts(b.root), { 'Q-0001': 2 });
  });
});

describe('S2.2 research step (A4): dry plans in .brain only, switch per fetch, BRAIN_WRITES=0', () => {
  test('isWindowEnabled reads the owner switch file: absent = OFF, present = ON', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(m.isWindowEnabled(b.root), false, 'switch absent in a fresh fixture brain: OFF by default');
    b.write('.brain/window-pull-enabled', 'on\n');
    assert.equal(m.isWindowEnabled(b.root), true);
  });
  test('dry-run plan lives only in .brain, never in portal payloads; zero egress; question unchanged', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const picks = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: true }).picks;
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await m.researchStep({ root: b.root, picks: picks.map((p) => withQuery(p)), fetchFn, dryRun: true, sleep: noSleep });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.mode, 'dry-run');
    assert.equal(res.fetches, 0, 'a dry run fetches nothing');
    assert.equal(fetchFn.calls.length, 0, 'dry-run must perform zero egress');
    assert.equal(res.budgetDraw, 0, 'a dry run draws no budget');
    assert.ok(typeof res.planPath === 'string' && res.planPath.startsWith('.brain/'), `dry-run plan must live in .brain, got ${res.planPath}`);
    assert.ok(b.exists(res.planPath), 'the dry-run plan file must exist');
    assert.ok(b.read(res.planPath).includes('Q-0001'), 'the plan names the picked question');
    assert.equal(b.exists('portal'), false, 'no portal payload is created by a dry run');
    assert.deepEqual(b.ls('inbox/raw'), [], 'a dry run stages nothing in inbox/raw');
    assert.equal(qrows(b)[0].state, 'queued', 'a dry-run plan changes no question state');
  });
  test('switch OFF: zero egress, outcome off-skipped, questions stay queued', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const picks = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: true }).picks;
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await m.researchStep({ root: b.root, picks: picks.map((p) => withQuery(p)), fetchFn, dryRun: false, sleep: noSleep });
    assert.equal(res.mode, 'off');
    assert.equal(res.outcome, 'off-skipped');
    assert.equal(res.fetches, 0);
    assert.equal(fetchFn.calls.length, 0, 'switch OFF means zero egress even in a non-dry call');
    assert.deepEqual(res.staged, []);
    assert.deepEqual(b.ls('inbox/raw'), []);
    assert.equal(qrows(b)[0].state, 'queued');
  });
  test('live pull with a canned fixture stages raw with item_ref frontmatter, logs the pull, question enters awaiting-landing', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    b.write('.brain/window-pull-enabled', 'on\n');
    const picks = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: false }).picks;
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await m.researchStep({ root: b.root, picks: picks.map((p) => withQuery(p)), fetchFn, dryRun: false, sleep: noSleep });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.mode, 'live');
    assert.equal(res.fetches, 1);
    assert.equal(fetchFn.calls.length, 1, 'exactly one fetch for one pick');
    assert.match(fetchFn.calls[0], /en\.wikipedia\.org/, 'Tier-1 target is en.wikipedia.org');
    assert.equal(res.staged.length, 1);
    assert.equal(res.staged[0].itemRef, 'Q-0001');
    const rawFiles = b.ls('inbox/raw');
    assert.equal(rawFiles.length, 1, 'one raw file staged');
    const raw = b.read(`inbox/raw/${rawFiles[0]}`);
    assert.match(raw, /item_ref: Q-0001/, 'staged raw carries the question id (the ev chain)');
    assert.match(raw, /source_url: https:\/\/en\.wikipedia\.org\//);
    assert.match(raw, /content_sha256: [0-9a-f]{64}/);
    assert.match(raw, /Rust \(programming language\)/, 'staged raw carries the canned claim');
    const log = b.read('.brain/window-pulls.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(log.some((r) => r.itemRef === 'Q-0001' && r.outcome === 'pulled'), 'the pull is logged to window-pulls.jsonl');
    assert.equal(qrows(b)[0].state, 'awaiting-landing', 'on pull the question enters awaiting-landing');
  });
  test('the switch is re-checked per fetch: removing it mid-run stops the second fetch', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig' }).ok, true);
    b.write('.brain/window-pull-enabled', 'on\n');
    const picks = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: false }).picks;
    assert.equal(picks.length, 2);
    const fetchFn = stubFetch(WIKI_BODY, {
      onCall: async (n) => { if (n === 1) rmSync(join(b.root, '.brain/window-pull-enabled')); },
    });
    const res = await m.researchStep({ root: b.root, picks: picks.map((p) => withQuery(p)), fetchFn, dryRun: false, sleep: noSleep });
    assert.equal(fetchFn.calls.length, 1, 'the second fetch must not happen after the switch is removed');
    assert.equal(res.fetches, 1);
    assert.match(String(res.outcome || ''), /switch/i, `outcome must name the switch going off, got ${res.outcome}`);
    assert.equal(qrow(b, 'Q-0001').state, 'awaiting-landing', 'the fetched question is in flight');
    assert.equal(qrow(b, 'Q-0002').state, 'queued', 'the un-fetched question stays queued');
  });
  test('BRAIN_WRITES=0 blocks inbox/raw staging', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    b.write('.brain/window-pull-enabled', 'on\n');
    const picks = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: false }).picks;
    const fetchFn = stubFetch(WIKI_BODY);
    process.env.BRAIN_WRITES = '0';
    try {
      const res = await m.researchStep({ root: b.root, picks: picks.map((p) => withQuery(p)), fetchFn, dryRun: false, sleep: noSleep });
      assert.equal(res.outcome, 'writes-blocked');
      assert.deepEqual(res.staged, [], 'nothing staged while BRAIN_WRITES=0');
      assert.deepEqual(b.ls('inbox/raw'), [], 'no raw file lands while BRAIN_WRITES=0');
    } finally { delete process.env.BRAIN_WRITES; }
    assert.equal(qrows(b)[0].state, 'queued', 'a blocked staging leaves the question queued');
  });
  test('writesEnabled follows the BRAIN_WRITES gate: unset/1 = writes ok, 0 = blocked', async () => {
    const m = await requireResearch();
    assert.equal(typeof m.writesEnabled, 'function', 'writesEnabled is not implemented yet');
    assert.equal(m.writesEnabled({}), true, 'unset BRAIN_WRITES means writes ok');
    assert.equal(m.writesEnabled({ BRAIN_WRITES: '1' }), true);
    assert.equal(m.writesEnabled({ BRAIN_WRITES: '0' }), false, "BRAIN_WRITES=0 blocks staging");
  });
  test('Tier-2 hosts need their approval record: an unapproved Tier-2 target is refused, never fetched', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    b.write('.brain/window-pull-enabled', 'on\n');
    b.write('config/window-tiers.json', JSON.stringify({ 'example.org': { tier: 2, match: 'Rust' } }));
    const picks = m.pickResearchQuestions({ root: b.root, cap: 5, dryRun: false }).picks;
    const fetchFn = stubFetch(WIKI_BODY);
    const res = await m.researchStep({ root: b.root, picks: picks.map((p) => withQuery(p)), fetchFn, dryRun: false, sleep: noSleep });
    assert.equal(fetchFn.calls.length, 0, 'an unapproved Tier-2 target is never fetched');
    assert.match(String(res.outcome || ''), /refused/, `outcome must be a refusal, got ${res.outcome}`);
    assert.deepEqual(b.ls('inbox/raw'), []);
    assert.equal(qrows(b)[0].state, 'queued');
  });
});

describe('S2.3 landing (A5): web-claim provenance, corroboration gate, reuse-first', () => {
  const claim = (text, host, extra = {}) => ({ text, host, ...extra });
  test('two independent hosts corroborate the same claim', async () => {
    const m = await requireResearch();
    const r = m.checkCorroboration([
      claim('Rust was released in 2015', 'en.wikipedia.org'),
      claim('Rust was released in 2015', 'doc.rust-lang.org'),
    ]);
    assert.equal(r.corroborated, true);
    assert.deepEqual([...r.sources].sort(), ['doc.rust-lang.org', 'en.wikipedia.org']);
  });
  test('two claims from the same host do not corroborate', async () => {
    const m = await requireResearch();
    const r = m.checkCorroboration([
      claim('Rust was released in 2015', 'example.com'),
      claim('Rust was released in 2015', 'example.com'),
    ]);
    assert.equal(r.corroborated, false, 'one host twice is still one source');
  });
  test('one Tier-1 authoritative source corroborates alone', async () => {
    const m = await requireResearch();
    const r = m.checkCorroboration([claim('Rust was released in 2015', 'en.wikipedia.org')]);
    assert.equal(r.corroborated, true, 'a single Tier-1 authoritative source suffices');
  });
  test('one non-Tier-1 source does not corroborate', async () => {
    const m = await requireResearch();
    const r = m.checkCorroboration([claim('Rust was released in 2015', 'example.com')]);
    assert.equal(r.corroborated, false, 'a lone non-Tier-1 source must not land');
  });
  test('the host is derived from sourceUrl when host is absent; empty claims never corroborate', async () => {
    const m = await requireResearch();
    const r = m.checkCorroboration([
      { text: 'Rust was released in 2015', sourceUrl: 'https://example.com/rust' },
      { text: 'Rust was released in 2015', sourceUrl: 'https://example.org/rust' },
    ]);
    assert.equal(r.corroborated, true, 'two distinct hosts derived from sourceUrl corroborate');
    assert.deepEqual(m.checkCorroboration([]).corroborated, false);
    assert.deepEqual(m.checkCorroboration([{ text: 'Rust was released in 2015', host: 'en.wikipedia.org' }, { text: 'Zig is a language', host: 'example.com' }]).corroborated, true, 'corroboration is per claim text: the Tier-1 Rust claim stands even beside an unrelated claim');
  });
  test('an uncorroborated single-source claim is rejected and lands nothing', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', [factLine('F-0001', 'Rust is a programming language')]);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.landResearchClaims({
      root: b.root, questionId: 'Q-0001',
      claims: [{ text: 'Rust was released in 2015', host: 'example.com', sourceUrl: 'https://example.com/rust', tier: 2, gatePassed: true }],
      targetNodeId: 'topic-rust',
    });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.landed.length, 0, 'an uncorroborated claim must not land');
    assert.equal(res.rejected.length, 1);
    assert.match(res.rejected[0].reason, /corroborat/i);
    assert.equal(b.read('knowledge/topic-rust.md').includes('Rust was released in 2015'), false, 'the rejected claim leaves the node page untouched');
    assert.equal(qrows(b)[0].state, 'awaiting-landing', 'a rejected landing leaves the question in flight');
  });
  test('a corroborated claim lands reuse-first into the existing node with src:web-claim + host + ev:Q-id', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', [factLine('F-0001', 'Rust is a programming language')]);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const before = b.ls('knowledge');
    const res = m.landResearchClaims({
      root: b.root, questionId: 'Q-0001',
      claims: [
        { text: 'Rust was released in 2015', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust_(programming_language)', tier: 1, gatePassed: true },
        { text: 'Rust was released in 2015', host: 'doc.rust-lang.org', sourceUrl: 'https://doc.rust-lang.org/book/', tier: 2, gatePassed: true },
      ],
      targetNodeId: 'topic-rust',
    });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.landed.length, 1);
    assert.match(res.landed[0].factId, /^F-\d+$/, 'the landed fact carries an F-id');
    assert.equal(res.landed[0].nodeId, 'topic-rust');
    assert.deepEqual(b.ls('knowledge'), before, 'reuse-first: no new page is created for the entity');
    const page = b.read('knowledge/topic-rust.md');
    assert.ok(page.includes('F-0001'), 'the pre-existing fact line survives (append, not rewrite)');
    assert.match(page, /src:web-claim/, 'the landed fact carries web-claim provenance');
    assert.ok(/host:(en\.wikipedia\.org|doc\.rust-lang\.org)/.test(page), 'the landed fact carries its source host');
    assert.match(page, /ev:Q-0001/, 'the landed fact cites the question id in its ev');
    assert.match(page, /Rust was released in 2015/);
  });
  test('a single Tier-1 claim lands without a second source', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', []);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.landResearchClaims({
      root: b.root, questionId: 'Q-0001',
      claims: [{ text: 'Rust was released in 2015', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1, gatePassed: true }],
      targetNodeId: 'topic-rust',
    });
    assert.equal(res.landed.length, 1, 'one Tier-1 source corroborates alone');
    assert.match(b.read('knowledge/topic-rust.md'), /src:web-claim/);
  });
  test('a claim that did not pass the gate is rejected, however well sourced', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', []);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.landResearchClaims({
      root: b.root, questionId: 'Q-0001',
      claims: [
        { text: 'Rust was released in 2015', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1 },
        { text: 'Rust was released in 2015', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1, gatePassed: false },
      ],
      targetNodeId: 'topic-rust',
    });
    assert.equal(res.landed.length, 0, 'only gate-passed claims land (◆3/◆8)');
    assert.equal(res.rejected.length, 2);
    assert.ok(res.rejected.every((r) => /gate/i.test(r.reason)), 'both rejections name the gate');
    assert.equal(b.read('knowledge/topic-rust.md').includes('Rust was released in 2015'), false);
  });
  test('landing requires a pull in flight: a merely queued question refuses', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', []);
    const res = m.landResearchClaims({
      root: b.root, questionId: 'Q-0001',
      claims: [{ text: 'Rust was released in 2015', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1, gatePassed: true }],
      targetNodeId: 'topic-rust',
    });
    assert.equal(res.ok, false, 'landing without a pull in flight must refuse');
    assert.match(String(res.code || ''), /TRANSITION|STATE/i);
    assert.equal(b.read('knowledge/topic-rust.md').includes('Rust was released in 2015'), false);
  });
  test('two landed facts get distinct F-ids', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', []);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.landResearchClaims({
      root: b.root, questionId: 'Q-0001',
      claims: [
        { text: 'Rust was released in 2015', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1, gatePassed: true },
        { text: 'Rust is memory-safe', host: 'en.wikipedia.org', sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1, gatePassed: true },
      ],
      targetNodeId: 'topic-rust',
    });
    assert.equal(res.landed.length, 2);
    assert.notEqual(res.landed[0].factId, res.landed[1].factId, 'each landed fact mints its own F-id');
  });
});

describe('S2.4 answering + anti-spin (A6): ev + target node, park rules, 90-day expiry', () => {
  test('a fact citing the question id on the target node answers the question', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', [factLine('F-0009', 'Rust was released in 2015', { src: 'web-claim', host: 'en.wikipedia.org', ev: 'Q-0001' })]);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.markAnsweredByLanding({ root: b.root, questionId: 'Q-0001', factId: 'F-0009', targetNodeId: 'topic-rust' });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.question.state, 'answered');
    assert.ok(res.question.answered_at, 'answered_at is set');
    assert.ok(res.question.ev.includes('F-0009'), 'the answering fact is recorded in the question ev');
    assert.deepEqual(qrow(b, 'Q-0001').state, 'answered');
  });
  test('sharing an entity is not an answer: the fact must land on the question target node', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    // The fact is about Rust and cites Q-0001 — but it landed on the React node.
    seedNode(b, 'topic-react', [factLine('F-0009', 'Rust was released in 2015', { src: 'web-claim', host: 'en.wikipedia.org', ev: 'Q-0001' })]);
    seedNode(b, 'topic-rust', []);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.markAnsweredByLanding({ root: b.root, questionId: 'Q-0001', factId: 'F-0009', targetNodeId: 'topic-rust' });
    assert.equal(res.ok, false, 'a fact on the wrong node must not answer');
    assert.equal(res.code, 'NOT_AN_ANSWER');
    assert.equal(qrows(b)[0].state, 'awaiting-landing', 'the question stays in flight');
  });
  test('a fact on the target node that does not cite the question id is not an answer', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    assert.equal(fileSelf(b, { question: 'What year was Zig released?', entity: 'Zig' }).ok, true);
    seedNode(b, 'topic-rust', [factLine('F-0009', 'Rust was released in 2015', { src: 'web-claim', host: 'en.wikipedia.org', ev: 'Q-0002' })]);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const res = m.markAnsweredByLanding({ root: b.root, questionId: 'Q-0001', factId: 'F-0009', targetNodeId: 'topic-rust' });
    assert.equal(res.ok, false, 'the fact cites Q-0002, not Q-0001 — it answers another question, not this one');
    assert.equal(res.code, 'NOT_AN_ANSWER');
    assert.equal(qrows(b)[0].state, 'awaiting-landing');
  });
  test('a missing fact refuses with NOT_FOUND; a question not awaiting-landing refuses with BAD_TRANSITION', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b, 'topic-rust', []);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const missing = m.markAnsweredByLanding({ root: b.root, questionId: 'Q-0001', factId: 'F-9999', targetNodeId: 'topic-rust' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'NOT_FOUND');
    const b2 = brain(t);
    assert.equal(fileSelf(b2, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    seedNode(b2, 'topic-rust', [factLine('F-0009', 'Rust was released in 2015', { src: 'web-claim', host: 'en.wikipedia.org', ev: 'Q-0001' })]);
    const queued = m.markAnsweredByLanding({ root: b2.root, questionId: 'Q-0001', factId: 'F-0009', targetNodeId: 'topic-rust' });
    assert.equal(queued.ok, false, 'a merely queued question has no pull in flight to land');
    assert.equal(queued.code, 'BAD_TRANSITION');
  });
  test('answering by landing resets the research outcome counts (resolved)', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    assert.equal(m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty' }).emptyCount, 1);
    seedNode(b, 'topic-rust', [factLine('F-0009', 'Rust was released in 2015', { src: 'web-claim', host: 'en.wikipedia.org', ev: 'Q-0001' })]);
    assert.equal(m.markAnsweredByLanding({ root: b.root, questionId: 'Q-0001', factId: 'F-0009', targetNodeId: 'topic-rust' }).ok, true);
    const counts = m.readResearchOutcomes(b.root)['Q-0001'];
    assert.equal(counts?.empty ?? 0, 0, 'a resolved question starts clean — a later empty counts as 1, not 2');
    assert.equal(counts?.unresolved ?? 0, 0);
  });
  test('empty research twice parks the question; once does not', async (t) => {
    const m = await requireResearch();
    assert.equal(m.EMPTY_RESEARCH_PARK_AFTER, 2);
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    const r1 = m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty' });
    assert.equal(r1.ok, true, r1.reason);
    assert.equal(r1.parked, false);
    assert.equal(r1.emptyCount, 1);
    assert.equal(qrows(b)[0].state, 'awaiting-landing');
    const r2 = m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty' });
    assert.equal(r2.parked, true, 'the second empty research parks');
    assert.equal(r2.emptyCount, 2);
    assert.equal(qrows(b)[0].state, 'parked');
  });
  test('3 real picks without resolution park the question; 2 do not', async (t) => {
    const m = await requireResearch();
    assert.equal(m.REAL_PICK_PARK_AFTER, 3);
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    assert.equal(m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'unresolved' }).parked, false);
    assert.equal(m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'unresolved' }).parked, false);
    assert.equal(qrows(b)[0].state, 'awaiting-landing');
    const r3 = m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'unresolved' });
    assert.equal(r3.parked, true, 'the third real pick without resolution parks');
    assert.equal(r3.unresolvedCount, 3);
    assert.equal(qrows(b)[0].state, 'parked');
  });
  test('a resolved outcome resets the counts directly', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty' });
    m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'unresolved' });
    const r = m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'resolved' });
    assert.equal(r.parked, false);
    assert.equal(r.emptyCount, 0);
    assert.equal(r.unresolvedCount, 0);
    assert.equal(qrows(b)[0].state, 'awaiting-landing', 'resolving counts never moves the question state by itself');
  });
  test('dry outcomes never park and never count, however often repeated', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    markAwaitingLanding({ root: b.root, id: 'Q-0001' });
    for (let i = 0; i < 5; i++) {
      const r = m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty', dryRun: true });
      assert.equal(r.parked, false, `dry empty ${i + 1} must never park`);
      assert.equal(r.emptyCount, 0, 'dry empties never count');
    }
    for (let i = 0; i < 5; i++) {
      const r = m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'unresolved', dryRun: true });
      assert.equal(r.parked, false, `dry unresolved ${i + 1} must never park`);
    }
    assert.equal(qrows(b)[0].state, 'awaiting-landing');
    assert.deepEqual(m.readResearchOutcomes(b.root), {}, 'no outcome counts exist after dry-only outcomes');
  });
  test('empty research twice via the step parks the question; dry empties never do', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    b.write('.brain/window-pull-enabled', 'on\n');
    const picks = [{ id: 'Q-0001', query: 'Rust release-year' }];
    const emptyFetch = stubFetch(EMPTY_BODY);
    const r1 = await m.researchStep({ root: b.root, picks, fetchFn: emptyFetch, dryRun: false, sleep: noSleep });
    assert.equal(emptyFetch.calls.length, 1, 'the live empty pull did fetch');
    assert.equal(qrows(b)[0].state, 'queued', 'an empty pull leaves the question queued (nothing in flight)');
    assert.equal(m.readResearchOutcomes(b.root)['Q-0001']?.empty, 1);
    await m.researchStep({ root: b.root, picks, fetchFn: emptyFetch, dryRun: false, sleep: noSleep });
    assert.equal(qrows(b)[0].state, 'parked', 'empty research twice parks');
    // Dry empties never park: a fresh brain, two dry runs with the same empty stub.
    const b2 = brain(t);
    assert.equal(fileSelf(b2, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const dryFetch = stubFetch(EMPTY_BODY);
    await m.researchStep({ root: b2.root, picks, fetchFn: dryFetch, dryRun: true, sleep: noSleep });
    await m.researchStep({ root: b2.root, picks, fetchFn: dryFetch, dryRun: true, sleep: noSleep });
    assert.equal(dryFetch.calls.length, 0, 'dry runs never fetch');
    assert.equal(qrows(b2)[0].state, 'queued');
    assert.deepEqual(m.readResearchOutcomes(b2.root), {});
  });
  test('a research-parked row is surfaced once by the sweep and expires after 90 days; unpark is manual', async (t) => {
    const m = await requireResearch();
    assert.equal(m.PARKED_TTL_DAYS, 90, 'parked rows expire after 90 days');
    const b = brain(t);
    withNow('2026-06-01T00:00:00Z', () => {
      assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust', ttlDays: 90 }).ok, true);
      markAwaitingLanding({ root: b.root, id: 'Q-0001' });
      m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty' });
      m.recordResearchOutcome({ root: b.root, questionId: 'Q-0001', outcome: 'empty' });
    });
    assert.equal(qrows(b)[0].state, 'parked');
    const stale = staleQuestions({ root: b.root, now: new Date(NOW) });
    assert.equal(stale.filter((s) => s.id === 'Q-0001').length, 1, 'the parked row is surfaced exactly once');
    assert.equal(qrows(b).length, 1, 'surfacing never deletes the row');
    // Unpark is manual (Max): the question re-enters the queue.
    assert.equal(unparkQuestion({ root: b.root, id: 'Q-0001' }).ok, true);
    assert.equal(qrows(b)[0].state, 'queued');
  });
});

describe('S2.5 recursion (A7/◆3): gate-passed children only, depth cap 2, anchor, triage re-pass', () => {
  const GRAPH = {
    nodes: [
      { id: 'topic-rust', kind: 'topic', class: 'general', name: 'Rust' },
      { id: 'topic-zig', kind: 'topic', class: 'general', name: 'Zig' },
      { id: 'topic-go', kind: 'topic', class: 'general', name: 'Go' },
      { id: 'topic-cobol', kind: 'topic', class: 'general', name: 'Cobol' },
      { id: 'topic-java', kind: 'topic', class: 'general', name: 'Java' },
      { id: 'topic-python', kind: 'topic', class: 'general', name: 'Python' },
      { id: 'topic-c', kind: 'topic', class: 'general', name: 'C' },
    ],
    edges: [],
  };
  const DOMAINS = ['programming', 'finance'];
  const researchTriage = () => ({ ok: true, route: 'research', class: 'general', reason: 'test:research' });
  const claim = (over = {}) => ({
    text: 'Rust 1.80 adds lazy statics', entity: 'Rust', host: 'en.wikipedia.org',
    sourceUrl: 'https://en.wikipedia.org/wiki/Rust', tier: 1, gatePassed: true, ...over,
  });
  const derive = (m, b, opts) => m.deriveChildQuestions({
    root: b.root, parentQuestionId: 'Q-0001', claims: [claim()], depth: 0,
    graph: GRAPH, domains: DOMAINS, triageFn: researchTriage, passId: 'pass-child-1', ...opts,
  });

  test('a gate-passed claim seeds a child question at depth 1, linked to its parent', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const res = derive(m, b, {});
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.children.length, 1);
    const child = res.children[0];
    assert.equal(child.source, 'core');
    assert.equal(child.asked_to, 'self');
    assert.equal(child.state, 'queued');
    assert.match(child.question, /Rust/, 'the child question is about the claim entity');
    const depths = m.readQuestionDepth(b.root);
    assert.equal(depths[child.id]?.depth, 1, 'the child records depth 1');
    assert.equal(depths[child.id]?.parentId, 'Q-0001', 'the child records its parent');
  });
  test('a claim that did not pass the gate seeds no child', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const res = derive(m, b, { claims: [claim({ gatePassed: false })] });
    assert.equal(res.children.length, 0, 'children come only from gate-passed claims (◆3)');
    assert.equal(res.skipped.length, 1);
    assert.match(res.skipped[0].reason, /gate/i);
    assert.equal(qrows(b).length, 1, 'no child row is filed');
  });
  test('a child carries no URLs or fetch targets from claim text', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const res = derive(m, b, { claims: [claim({ text: 'Rust 1.80 released — see https://example.com/rust-180 for details' })] });
    assert.equal(res.children.length, 1);
    const child = res.children[0];
    assert.ok(!child.question.includes('http'), `child text must not carry the claim URL, got: ${child.question}`);
    assert.ok(!child.question.includes('example.com'), 'child text must not carry the claim host');
    assert.ok(!('fetchTarget' in child) && !('url' in child), 'a child carries no fetch target field');
  });
  test('a child must re-pass the A2 triage fork: a max-routed child is skipped, never filed', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const triageFn = ({ entity }) => (entity === 'Zig'
      ? { ok: true, route: 'max', class: 'personal', reason: 'test:max' }
      : { ok: true, route: 'research', class: 'general', reason: 'test:research' });
    const res = m.deriveChildQuestions({
      root: b.root, parentQuestionId: 'Q-0001',
      claims: [claim(), claim({ text: 'Zig 0.13 released', entity: 'Zig' })],
      depth: 0, graph: GRAPH, domains: DOMAINS, triageFn, passId: 'pass-child-1',
    });
    assert.equal(res.children.length, 1, 'only the triage-passing child is filed');
    assert.match(res.children[0].question, /Rust/);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].entity, 'Zig');
    assert.match(res.skipped[0].reason, /triage|max/i);
    assert.equal(qrows(b).length, 2, 'the max-routed child leaves no row');
  });
  test('Tier-1 only: a Tier-2 claim seeds no child', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const res = derive(m, b, { claims: [claim({ tier: 2, host: 'example.org', sourceUrl: 'https://example.org/rust' })] });
    assert.equal(res.children.length, 0, 'children seed from Tier-1 claims only');
    assert.match(res.skipped[0].reason, /tier/i);
  });
  test('a relevance anchor is required: no node or domain link means no child; a domain link anchors', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const res = m.deriveChildQuestions({
      root: b.root, parentQuestionId: 'Q-0001',
      claims: [
        claim({ text: 'Cobol still runs banks', entity: 'Cobol' }),
        claim({ text: 'Finance uses Rust now', entity: 'Finance' }),
      ],
      depth: 0, graph: { nodes: [], edges: [] }, domains: DOMAINS, triageFn: researchTriage, passId: 'pass-child-1',
    });
    assert.equal(res.children.length, 1, 'the domain-anchored child files');
    assert.match(res.children[0].question, /Finance/);
    assert.equal(res.skipped.length, 1);
    assert.equal(res.skipped[0].entity, 'Cobol');
    assert.match(res.skipped[0].reason, /anchor/i, 'an unanchored claim is skipped for want of a relevance anchor');
  });
  test('depth cap 2: a depth-2 parent seeds no children; a depth-1 parent seeds depth-2 children', async (t) => {
    const m = await requireResearch();
    assert.equal(m.DEPTH_CAP, 2, 'recursion depth cap is 2');
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const capped = derive(m, b, { depth: 2 });
    assert.equal(capped.children.length, 0, 'a depth-2 parent is at the cap');
    assert.match(capped.skipped[0].reason, /depth-cap/i);
    const b2 = brain(t);
    assert.equal(fileSelf(b2, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const ok = m.deriveChildQuestions({
      root: b2.root, parentQuestionId: 'Q-0001', claims: [claim()], depth: 1,
      graph: GRAPH, domains: DOMAINS, triageFn: researchTriage, passId: 'pass-child-1',
    });
    assert.equal(ok.children.length, 1);
    assert.equal(m.readQuestionDepth(b2.root)[ok.children[0].id]?.depth, 2, 'a depth-1 parent seeds depth-2 children');
  });
  test('the per-cycle child cap is respected (explicit cap 3, then the default 5)', async (t) => {
    const m = await requireResearch();
    assert.equal(m.CHILD_CAP_PER_CYCLE, 5, 'the default per-cycle child cap is 5');
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const entities = ['Rust', 'Zig', 'Go', 'Cobol', 'Java', 'Python', 'C'];
    const claims = entities.map((e) => claim({ text: `${e} news`, entity: e }));
    const capped = m.deriveChildQuestions({
      root: b.root, parentQuestionId: 'Q-0001', claims, depth: 0,
      graph: GRAPH, domains: DOMAINS, triageFn: researchTriage, passId: 'pass-child-1', cap: 3,
    });
    assert.equal(capped.children.length, 3, 'at most cap children file per cycle');
    assert.equal(capped.skipped.length, 4);
    assert.ok(capped.skipped.every((s) => /child-cap/i.test(s.reason)), 'the overflow is skipped for the child cap');
    const b2 = brain(t);
    assert.equal(fileSelf(b2, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const def = m.deriveChildQuestions({
      root: b2.root, parentQuestionId: 'Q-0001', claims, depth: 0,
      graph: GRAPH, domains: DOMAINS, triageFn: researchTriage, passId: 'pass-child-1',
    });
    assert.equal(def.children.length, 5, 'the default cap files at most 5 children per cycle');
    assert.equal(def.skipped.length, 2);
  });
  test('two claims about the same entity file one child; the second dedupes', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    assert.equal(fileSelf(b, { question: 'What year was Rust released?', entity: 'Rust' }).ok, true);
    const res = m.deriveChildQuestions({
      root: b.root, parentQuestionId: 'Q-0001',
      claims: [claim({ text: 'Rust 1.80 adds lazy statics' }), claim({ text: 'Rust 1.81 improves docs' })],
      depth: 0, graph: GRAPH, domains: DOMAINS, triageFn: researchTriage, passId: 'pass-child-1',
    });
    assert.equal(res.children.length, 1, 'the same entity asked twice is one child (S1 dedupe)');
    assert.equal(res.skipped.length, 1);
    assert.match(res.skipped[0].reason, /duplicate/i);
  });
});

describe('S2.6 births (A7/◆5/◆6/◆7): distinct lineages + sources, reuse check, shadow-only', () => {
  const BIRTH_GRAPH = {
    nodes: [
      { id: 'topic-rust', kind: 'topic', class: 'general', name: 'Rust' },
      { id: 'topic-zig', kind: 'topic', class: 'general', name: 'Zig' },
    ],
    edges: [],
  };
  const lineage = (rootId, over = {}) => ({ rootId, answered: true, hadHomeDomain: false, sources: ['en.wikipedia.org'], ...over });
  const evaluate = (m, b, opts) => m.evaluateBirthEvidence({
    root: b.root, lineages: [], orphanFacts: [],
    candidate: { name: 'Systems languages', aliases: [] },
    graph: BIRTH_GRAPH, domains: ['programming'], kind: 'research', ...opts,
  });

  test('≥3 distinct answered root lineages with no home domain file a SHADOW-ONLY BIRTH PROPOSAL demand', async (t) => {
    const m = await requireResearch();
    assert.equal(m.BIRTH_LINEAGE_THRESHOLD, 3);
    const b = brain(t);
    const res = evaluate(m, b, {
      lineages: [
        lineage('Q-0001'),
        lineage('Q-0002', { sources: ['example.com'] }),
        lineage('Q-0003', { sources: ['example.org'] }),
      ],
    });
    assert.equal(res.ok, true, res.reason);
    assert.ok(res.proposal, 'threshold met: a BIRTH PROPOSAL demand must be filed');
    assert.equal(res.proposal.shadowOnly, true, 'loop-originated births are SHADOW-ONLY in v1 (◆6)');
    assert.equal(res.proposal.kind, 'research');
    assert.deepEqual([...res.proposal.evidence.lineages].sort(), ['Q-0001', 'Q-0002', 'Q-0003']);
    assert.ok(res.proposal.evidence.hosts.length >= 2, 'the evidence bundle lists the distinct sources');
    const demands = readDemands(b.root);
    assert.equal(demands.length, 1);
    assert.equal(demands[0].id, res.proposal.demandId);
    assert.equal(demands[0].kind, 'research');
    assert.equal(demands[0].status, 'proposed', 'filed, never auto-approved');
    assert.match(demands[0].rationale, /shadow/i, 'the demand names its shadow-only status');
    assert.match(demands[0].statement, /BIRTH PROPOSAL/i);
  });
  test('2 distinct answered root lineages file nothing', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    const res = evaluate(m, b, { lineages: [lineage('Q-0001'), lineage('Q-0002')] });
    assert.equal(res.ok, true, res.reason);
    assert.equal(res.proposal, null, 'below the ≥3 lineage threshold');
    assert.deepEqual(readDemands(b.root), []);
  });
  test('3 lineages where one had a home domain file nothing (only 2 count)', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    const res = evaluate(m, b, {
      lineages: [lineage('Q-0001'), lineage('Q-0002'), lineage('Q-0003', { hadHomeDomain: true })],
    });
    assert.equal(res.proposal, null, 'a lineage whose facts had a home domain is not birth evidence');
    assert.deepEqual(readDemands(b.root), []);
  });
  test('a parent + its children count as ONE lineage (distinct ROOT questions)', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    // Three entries, but only two distinct roots: Q-0001 (parent + child) and Q-0002.
    const two = evaluate(m, b, {
      lineages: [lineage('Q-0001'), lineage('Q-0001', { sources: ['example.com'] }), lineage('Q-0002')],
    });
    assert.equal(two.proposal, null, 'a parent and its child are one lineage, not two');
    const b2 = brain(t);
    const three = evaluate(m, b2, {
      lineages: [lineage('Q-0001'), lineage('Q-0001', { sources: ['example.com'] }), lineage('Q-0002'), lineage('Q-0003')],
    });
    assert.ok(three.proposal, 'three DISTINCT roots meet the threshold even when one root has children');
    assert.deepEqual([...three.proposal.evidence.lineages].sort(), ['Q-0001', 'Q-0002', 'Q-0003']);
  });
  test('orphan threshold: ≥5 orphan facts on one theme from ≥2 sources file a proposal', async (t) => {
    const m = await requireResearch();
    assert.equal(m.BIRTH_ORPHAN_THRESHOLD, 5);
    assert.equal(m.BIRTH_MIN_SOURCES, 2);
    const facts = (theme, hosts) => Array.from({ length: 5 }, (_, i) => ({ theme, sources: [hosts[i % hosts.length]] }));
    const b = brain(t);
    const res = evaluate(m, b, { orphanFacts: facts('rust-async', ['en.wikipedia.org', 'doc.rust-lang.org']) });
    assert.ok(res.proposal, '5 orphan facts on one theme from 2 sources meet the threshold');
    assert.equal(res.proposal.evidence.theme, 'rust-async');
    assert.equal(res.proposal.evidence.orphanFacts, 5);
    assert.equal(readDemands(b.root).length, 1);
    const b2 = brain(t);
    const oneHost = evaluate(m, b2, { orphanFacts: facts('rust-async', ['example.com']) });
    assert.equal(oneHost.proposal, null, '5 orphan facts from ONE source do not meet the threshold');
    assert.deepEqual(readDemands(b2.root), []);
  });
  test('orphan threshold: 4 facts do not file; 5 facts split across two themes do not file', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    const four = Array.from({ length: 4 }, (_, i) => ({ theme: 'rust-async', sources: [['en.wikipedia.org', 'doc.rust-lang.org'][i % 2]] }));
    assert.equal(evaluate(m, b, { orphanFacts: four }).proposal, null, '4 orphan facts are below the ≥5 threshold');
    const b2 = brain(t);
    const split = [
      ...Array.from({ length: 3 }, () => ({ theme: 'rust-async', sources: ['en.wikipedia.org'] })),
      ...Array.from({ length: 2 }, () => ({ theme: 'zig-build', sources: ['example.org'] })),
    ];
    assert.equal(evaluate(m, b2, { orphanFacts: split }).proposal, null, 'the orphan count is per theme, not across themes');
    assert.deepEqual(readDemands(b2.root), []);
  });
  test('checkReuseBeforeBirth: name, alias, near-duplicate and domain matches are reuse; anything else is not', async () => {
    const m = await requireResearch();
    const check = (name, aliases = []) => m.checkReuseBeforeBirth({ graph: BIRTH_GRAPH, domains: ['programming'], candidateName: name, aliases });
    const byName = check('Rust');
    assert.equal(byName.reuse, true, 'an existing node name is reuse');
    assert.equal(byName.matches[0].via, 'name');
    const goGraph = { nodes: [{ id: 'topic-go', kind: 'topic', class: 'general', name: 'Go' }], edges: [] };
    assert.equal(m.checkReuseBeforeBirth({ graph: goGraph, domains: [], candidateName: 'Golang', aliases: ['Go'] }).reuse, true, 'an alias of an existing node is reuse');
    assert.equal(m.checkReuseBeforeBirth({ graph: goGraph, domains: [], candidateName: 'Golang', aliases: ['Go'] }).matches[0].via, 'alias');
    const near = check('Rust programming');
    assert.equal(near.reuse, true, 'a near-duplicate of an existing node is reuse');
    assert.equal(near.matches[0].via, 'near-duplicate');
    const domain = check('Programming');
    assert.equal(domain.reuse, true, 'an existing domain is reuse');
    assert.equal(domain.matches[0].via, 'domain');
    const fresh = check('Cobol');
    assert.equal(fresh.reuse, false, 'no node, alias or domain match means no reuse');
    assert.deepEqual(fresh.matches, []);
  });
  test('a reuse hit blocks the birth filing: no proposal, no demand', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    const res = evaluate(m, b, {
      lineages: [lineage('Q-0001'), lineage('Q-0002'), lineage('Q-0003')],
      candidate: { name: 'Rust programming', aliases: [] },
    });
    assert.equal(res.proposal, null, 'the reuse check runs before any filing (◆7)');
    assert.match(String(res.reason || ''), /reuse/i);
    assert.deepEqual(readDemands(b.root), []);
  });
  test('kind skill files a skill-kind BIRTH PROPOSAL demand, still shadow-only', async (t) => {
    const m = await requireResearch();
    const b = brain(t);
    const res = evaluate(m, b, {
      lineages: [lineage('Q-0001'), lineage('Q-0002'), lineage('Q-0003')],
      candidate: { name: 'Systems languages', aliases: [] },
      kind: 'skill',
    });
    assert.ok(res.proposal);
    assert.equal(res.proposal.kind, 'skill');
    assert.equal(res.proposal.shadowOnly, true);
    const demands = readDemands(b.root);
    assert.equal(demands.length, 1);
    assert.equal(demands[0].kind, 'skill');
    assert.equal(demands[0].status, 'proposed', 'a skill birth from the loop is never auto-approved either');
  });
});

describe('S2.7 live-enable criteria (A4/◆15): written expectations, never assumed', () => {
  test('LIVE_ENABLE_CRITERIA records the first-live-run terms', async () => {
    const m = await requireResearch();
    const c = m.LIVE_ENABLE_CRITERIA;
    assert.equal(c.firstLiveRuns, 1, 'first live run = ONE run');
    assert.equal(c.fetchCap, 5, 'fetch cap 5 on the first live run');
    assert.equal(c.ownerNotified, true, 'owner notified');
    assert.equal(c.ownerCanWatch, true, 'owner able to watch');
    assert.equal(c.reviewBeforeStanding, true, 'window-pulls log + landed facts reviewed before any standing enablement');
    assert.equal(c.standingEnablement, false, 'standing enablement is never assumed by the build');
  });
  test('liveEnableChecklist states the criteria in plain words', async () => {
    const m = await requireResearch();
    assert.equal(typeof m.liveEnableChecklist, 'function', 'liveEnableChecklist is not implemented yet');
    const lines = m.liveEnableChecklist();
    assert.ok(Array.isArray(lines) && lines.length >= 4, 'the checklist has one line per criterion');
    const text = lines.join('\n');
    assert.match(text, /ONE run/i, 'the checklist names the single first live run');
    assert.match(text, /fetch cap 5/i);
    assert.match(text, /owner notified/i);
    assert.match(text, /watch/i, 'the owner can watch the run');
    assert.match(text, /review/i, 'review precedes any standing enablement');
    assert.match(text, /standing/i, 'standing enablement is named as a separate owner decision');
  });
});
