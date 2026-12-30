// Self-growth S4 — Skill operational layer + consult, annotate-only
// (design §b B1/B2, ◆6/13/17/18).
// FAIL-FIRST tests: every test here must FAIL on current HEAD (the S4 modules
// do not exist yet, no skill doc carries an operational block, the generator
// does not parse or carry blocks, the admission gate has no operational-block
// check, consults are not a distinct event type) and PASS once the S4 builder
// lands the surface. Test conventions follow test/self-growth-s1/s2/s3.test.mjs:
// throwaway fixture brains, deterministic, zero network, zero model calls,
// BRAIN_NOW pinning. The two sandbox tests (S4.8) DO exercise the real
// no-network mechanism — the candidate's test script genuinely attempts a
// fetch/curl inside the sandbox's `unshare -rn` or `bwrap --unshare-net` net
// namespace and must fail there; no live host is ever reached (there is no
// network to reach).
//
// PINNED DEFINITIONS (each traceable to a design line):
//   D1 (B1) Operational block — every skill source doc carries a
//     `## Operational block` section in exactly this shape (bullet list,
//     lowercase hyphenated keys; the section ends at the next `## ` heading
//     or EOF):
//       - purpose: <one line>
//       - trigger-kinds: <comma-separated demand kinds>
//       - trigger-keywords: <comma-separated keywords>
//       - trigger-entities: <comma-separated entity patterns, or `none`>
//       - trigger-graph: <graph conditions, or `none`>
//       - inputs: <...>
//       - procedure: <...>
//       - outputs: <...>
//       - cost-tier: <0 | 1 | 2>
//   D2 (B1) The 10 registry skills and their source docs (verified against
//     skills/REGISTRY.md on HEAD):
//       claude-api                  skills/claude-api.md               (tier 2, api)
//       dictionary-lookup           skills/dictionary-lookup/SKILL.md  (tier 0, free)
//       gemini-api                  skills/gemini-api.md               (tier 2, api)
//       claude-skills-imported      skills/imported/claude-skills.md   (tier 1, subscription)
//       gemini-skills-imported      skills/imported/gemini-skills.md   (tier 1, subscription)
//       lookup                      skills/lookup/SKILL.md             (tier 0, free)
//       max-playbook                skills/max-playbook.md             (tier 0, free)
//       process-inbox               skills/process-inbox.md            (tier 1, subscription)
//       project-manager             skills/project-manager.md          (tier 0, free)
//       read-sensibly               skills/read-sensibly/SKILL.md      (tier 0, free)
//     The imported pair lives under skills/imported/; the generator discovers
//     them via its `imported/` recursion (scanDir), which this file tests
//     through the real generator path.
//   D3 (B1) gen-skill-registry parses the block (D1) and carries it into
//     skills/REGISTRY.md — each skill's Detail section carries its purpose,
//     triggers and cost tier. The generator is exercised black-box (run as a
//     subprocess inside a fixture brain); it is never imported, because
//     importing it would regenerate the REAL registry.
//   D4 (◆17) Admission gate — `operationalBackfillComplete(root)` (new export
//     on scripts/skill-admission.mjs) is true iff every one of the 10 skills
//     (D2) has a parsed operational block in its source doc under
//     <root>/skills. verifyCandidate refuses a candidate with no operational
//     block with refusal code `NO_OPERATIONAL_BLOCK` ONLY while the gate is
//     active (backfill complete); while the backfill is incomplete the gate
//     is dormant and the missing block is not a refusal.
//   D5 (B1 doctor check) `checkSkillTriggers({ root })` (new export on
//     scripts/skill-consult.mjs) returns { ok, errors: [{ skill, issue }] }:
//     every trigger-kind must exist in the closed demand-kind enum KINDS
//     (scripts/demands.mjs), and the block's cost-tier must match the
//     frontmatter tier, with (tier, cost) one of (0, free), (1, subscription),
//     (2, api) — the registry's own consistency.
//   D6 (B2) skill-consult.mjs (new module):
//       consultSkill({ root, text, source, userTag, scanFn, now }) ->
//         { ok, scope, candidates: [{ skill, reasons, score }] }.
//       The scan seam: `scanFn` defaults to nn.scan (scripts/nn.mjs exports
//       scan — it EXISTS, bound to retrieval-core rankFacts) run over
//       trigger-text facts built from the skills' operational blocks +
//       registry rows ({ fid: <skill>, text: <trigger text>, key: <skill>,
//       window: null }); tests inject a stub scanFn with the same
//       (question, facts, opts) -> [{ fid, score }] contract. Reasons cite
//       the matched trigger (keyword / demand kind). Consults are recorded
//       as a DISTINCT event type in .brain/skill-runs.jsonl — one row per
//       matched candidate: { v: 1, ts, skill, event: 'consult',
//       outcome: 'annotated', reasons } — and carry NO demand/question text.
//       gen-skill-registry's last-run derivation IGNORES consult events: an
//       annotation never claims a run happened. V1 is ANNOTATE-ONLY: consult
//       performs no execution, files no dispatch, writes no graph nodes.
//   D7 (B2 personal-scope guard) The demand is classified FIRST
//     (scripts/classify.mjs, fail-closed: arbitrary text is `personal`
//     unless an explicit owner user_tag or an allowlisted source says
//     otherwise). A non-`general` scope NEVER returns an egress-capable
//     skill (tier 2 / cost `api`); local skills may still match. consultSkill
//     accepts `source` / `userTag` and passes them through to classify as
//     { text, source, user_tag: userTag }.
//   D8 (◆18) Promotion is earned per skill:
//       promotionStatus({ root, skill }) ->
//         { skill, consults, acceptedOfLast20, eligible }.
//       consults = count of event:'consult' rows for the skill (real run
//       rows never count). acceptedOfLast20 = among the LAST 20 consult rows
//       (by ts), how many have a matching accepted review (see reviewConsult).
//       eligible iff consults >= 20 AND acceptedOfLast20 >= 16 (80% of 20).
//       reviewConsult({ root, skill, consultTs, accepted, now }) appends
//         { v: 1, ts, skill, event: 'consult-review',
//           outcome: 'accepted' | 'rejected', ref: consultTs }.
//       recordConsult({ root, skill, reasons, now }) appends one consult row
//       (D6 shape) and returns it. The registry records the promotion:
//       gen-skill-registry marks an eligible skill `execute-eligible` in
//       REGISTRY.md.
//   D9 (◆6) Sandbox no-network — sandboxRun's result carries `isolation`
//     ('unshare' | 'bwrap' | null: the mechanism actually used) and
//     `networkBlocked` (true when a sandbox test failed while isolation was
//     active and the transcript shows a network error). A candidate whose
//     sandbox test attempts network (fetch / curl) is refused. The mechanism
//     tested is the REAL one: the sandbox's scrubbed env + `unshare -rn`
//     net namespace (probeIsolation in skill-admission.mjs) — not a mock.
//     The judge is stubbed via the documented fixture-only hook
//     SKILL_ADMISSION_JUDGE_SCORE so the full result (with transcripts) is
//     returned instead of the JUDGE_UNAVAILABLE early refusal.
//
// ASSUMED NEW SURFACE (the builder implements exactly these names):
//   scripts/skill-consult.mjs: consultSkill, recordConsult, reviewConsult,
//     promotionStatus, checkSkillTriggers (D5–D8).
//   scripts/skill-admission.mjs (extended): operationalBackfillComplete (D4);
//     verifyCandidate gains the NO_OPERATIONAL_BLOCK refusal (D4); sandboxRun
//     gains `isolation` + `networkBlocked` on its result (D9).
//   scripts/gen-skill-registry.mjs (extended): parses D1 blocks and carries
//     them into REGISTRY.md (D3); last-run ignores consult events (D6);
//     records execute-eligible promotions (D8).
//   skills/*.md + skills/*/SKILL.md + skills/imported/*.md (backfill): all 10
//     skills (D2) gain a D1 operational block.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeBrain, NOW, REPO } from './helpers/fixture.mjs';
import { KINDS } from '../scripts/demands.mjs';
import { classify } from '../scripts/classify.mjs';
import { scan as nnScan } from '../scripts/nn.mjs';
import { verifyCandidate, sandboxRun } from '../scripts/skill-admission.mjs';

before(() => { process.env.BRAIN_NOW = NOW; });
after(() => { delete process.env.BRAIN_NOW; });

function brain(t) { const b = makeBrain(); t.after(() => b.cleanup()); return b; }
const withNow = (iso, fn) => { const prev = process.env.BRAIN_NOW; process.env.BRAIN_NOW = iso; try { return fn(); } finally { process.env.BRAIN_NOW = prev; } };

// Recursively list every file under a root (S3 pattern).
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

// ---- dynamic loader: a missing module fails each test with a clear message
// instead of failing the whole file at import time (the S1/S2/S3 pattern). ----
async function loadConsult() {
  try { return await import('../scripts/skill-consult.mjs'); }
  catch { return null; }
}
async function loadAdmission() {
  try { return await import('../scripts/skill-admission.mjs'); }
  catch { return null; }
}
const requireConsult = async () => {
  const m = await loadConsult();
  assert.ok(m, 'scripts/skill-consult.mjs does not exist yet (S4 consult module missing)');
  return m;
};
const requireAdmission = async () => {
  const m = await loadAdmission();
  assert.ok(m, 'scripts/skill-admission.mjs does not exist yet');
  return m;
};

// ---------- fixture skill docs (D1 shape, D2 paths) ----------
const TEN_SKILLS = [
  { name: 'claude-api', file: 'claude-api.md', tier: 2, cost: 'api' },
  { name: 'dictionary-lookup', file: 'dictionary-lookup/SKILL.md', tier: 0, cost: 'free' },
  { name: 'gemini-api', file: 'gemini-api.md', tier: 2, cost: 'api' },
  { name: 'claude-skills-imported', file: 'imported/claude-skills.md', tier: 1, cost: 'subscription' },
  { name: 'gemini-skills-imported', file: 'imported/gemini-skills.md', tier: 1, cost: 'subscription' },
  { name: 'lookup', file: 'lookup/SKILL.md', tier: 0, cost: 'free' },
  { name: 'max-playbook', file: 'max-playbook.md', tier: 0, cost: 'free' },
  { name: 'process-inbox', file: 'process-inbox.md', tier: 1, cost: 'subscription' },
  { name: 'project-manager', file: 'project-manager.md', tier: 0, cost: 'free' },
  { name: 'read-sensibly', file: 'read-sensibly/SKILL.md', tier: 0, cost: 'free' },
];

const BLOCK_KEYS = [
  '- purpose:', '- trigger-kinds:', '- trigger-keywords:', '- trigger-entities:',
  '- trigger-graph:', '- inputs:', '- procedure:', '- outputs:', '- cost-tier:',
];

function opBlock({ kinds = 'skill, research', keywords = 'test, fixture', entities = 'none', graph = 'none', costTier = 0, purpose = 'Fixture skill for S4 tests.' } = {}) {
  return [
    '## Operational block',
    '',
    `- purpose: ${purpose}`,
    `- trigger-kinds: ${kinds}`,
    `- trigger-keywords: ${keywords}`,
    `- trigger-entities: ${entities}`,
    `- trigger-graph: ${graph}`,
    '- inputs: the demand or question text',
    '- procedure: match triggers, then run the skill',
    '- outputs: the skill result',
    `- cost-tier: ${costTier}`,
    '',
  ].join('\n');
}

function skillDoc({ name, tier, cost, runner = 'cli', block = null, keywords = 'test, fixture' } = {}) {
  const fm = [
    '---',
    `name: ${name}`,
    `description: Fixture skill ${name} for S4 tests.`,
    `tier: ${tier}`,
    `cost: ${cost}`,
    'owner: max',
    `runner: ${runner}`,
    `limits: Fixture only; no runtime capability.`,
    `retirement: Never admitted; fixture only.`,
    'tests: test/self-growth-s4.test.mjs',
    '---',
    '',
    `# ${name}`,
    '',
    'Fixture skill body.',
    '',
  ].join('\n');
  return fm + (block === null ? '' : block ?? opBlock({ keywords, costTier: tier }));
}

function writeSkill(b, rel, opts) {
  b.write(`skills/${rel}`, skillDoc(opts));
  return join(b.root, 'skills', rel);
}

function seedTenSkills(b, { withBlock = true, blockless = null } = {}) {
  for (const s of TEN_SKILLS) {
    const block = withBlock && s.name !== blockless ? opBlock({ keywords: `${s.name}, test`, costTier: s.tier, purpose: `Fixture operational block for ${s.name}.` }) : null;
    writeSkill(b, s.file, { name: s.name, tier: s.tier, cost: s.cost, block });
  }
}

const skillRuns = (b) => (b.exists('.brain/skill-runs.jsonl')
  ? b.read('.brain/skill-runs.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// Stub scanFn with the nn.scan contract: (question, facts, opts) -> [{ fid, score }].
// Matches a fact when any question token appears in its trigger text.
const stubScan = (question, facts) => {
  const toks = String(question).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return facts
    .filter((f) => toks.some((t) => String(f.text).toLowerCase().includes(t)))
    .map((f) => ({ fid: f.fid, score: 1 }));
};

// ---------- S4.1 B1: the real 10 skill docs carry an operational block (D1/D2) ----------
describe('S4.1 B1 backfill: each of the 10 registry skills has a structured operational block', () => {
  test('all 10 real skill docs carry a ## Operational block with all nine fields (D1, D2)', () => {
    const failures = [];
    for (const s of TEN_SKILLS) {
      const p = join(REPO, 'skills', s.file);
      assert.ok(existsSync(p), `real skill doc missing: skills/${s.file}`);
      const text = readFileSync(p, 'utf8');
      if (!text.includes('## Operational block')) { failures.push(`${s.name}: no ## Operational block section`); continue; }
      const section = text.split('## Operational block')[1].split('\n## ')[0];
      for (const k of BLOCK_KEYS) {
        if (!section.includes(k)) failures.push(`${s.name}: operational block missing "${k}"`);
      }
    }
    assert.deepEqual(failures, [], `operational-block backfill incomplete:\n${failures.join('\n')}`);
  });
});

// ---------- S4.2 B1: the generator parses the block and carries it into REGISTRY.md (D3) ----------
describe('S4.2 B1 generator: gen-skill-registry parses the block and carries it into REGISTRY.md', () => {
  test('a top-level skill AND an imported skill both land in REGISTRY.md with purpose + triggers (D2 imported path, D3)', (t) => {
    const b = brain(t);
    writeSkill(b, 'lookup.md', {
      name: 'lookup', tier: 0, cost: 'free',
      block: opBlock({ kinds: 'research, skill', keywords: 'retrieve, fact, search', entities: 'none', graph: 'none', costTier: 0, purpose: 'Fused fact retrieval for the ask path.' }),
    });
    writeSkill(b, 'imported/claude-skills.md', {
      name: 'claude-skills-imported', tier: 1, cost: 'subscription', runner: 'reference',
      block: opBlock({ kinds: 'skill', keywords: 'claude, seat, reference', entities: 'none', graph: 'none', costTier: 1, purpose: 'Reference index of Claude Skills-tab skills.' }),
    });
    const r = b.node('gen-skill-registry.mjs');
    assert.equal(r.code, 0, `generator failed: ${r.err}`);
    const reg = b.read('skills/REGISTRY.md');
    assert.ok(reg.includes('`lookup`'), 'REGISTRY.md missing the lookup row');
    assert.ok(reg.includes('`claude-skills-imported`'), 'REGISTRY.md missing the imported skill row (imported/ discovery)');
    assert.ok(reg.includes('Fused fact retrieval for the ask path.'), 'REGISTRY.md does not carry the lookup operational purpose (D3)');
    assert.ok(reg.includes('retrieve'), 'REGISTRY.md does not carry the lookup trigger keywords (D3)');
    assert.ok(reg.includes('Reference index of Claude Skills-tab skills.'), 'REGISTRY.md does not carry the imported skill operational purpose (D3)');
  });
});

// ---------- S4.3 ◆17: the admission gate activates only after the backfill (D4) ----------
describe('S4.3 admission gate (◆17): no operational block, no admission — only after the backfill', () => {
  function candidateDir(b, slug, { withBlock = false } = {}) {
    const dir = `skills/candidates/${slug}`;
    const block = withBlock ? opBlock({ kinds: 'skill', keywords: 'test, candidate', costTier: 0, purpose: 'Test candidate for the admission gate.' }) : null;
    b.write(`${dir}/SKILL.md`, skillDoc({ name: slug, tier: 0, cost: 'free', block }));
    return join(b.root, dir);
  }

  test('operationalBackfillComplete is false while any of the 10 skills lacks a block (D4)', async (t) => {
    const b = brain(t);
    seedTenSkills(b, { withBlock: true, blockless: 'lookup' });
    const adm = await requireAdmission();
    assert.equal(typeof adm.operationalBackfillComplete, 'function', 'skill-admission.mjs has no operationalBackfillComplete export (D4)');
    assert.equal(adm.operationalBackfillComplete(b.root), false, 'backfill must read incomplete with lookup unblocked');
  });

  test('operationalBackfillComplete is true once all 10 skills carry a block (D4)', async (t) => {
    const b = brain(t);
    seedTenSkills(b, { withBlock: true });
    const adm = await requireAdmission();
    assert.equal(typeof adm.operationalBackfillComplete, 'function', 'skill-admission.mjs has no operationalBackfillComplete export (D4)');
    assert.equal(adm.operationalBackfillComplete(b.root), true, 'backfill must read complete with all 10 blocked');
  });

  test('gate ACTIVE (backfill complete): a candidate with no operational block is refused NO_OPERATIONAL_BLOCK (D4)', async (t) => {
    const b = brain(t);
    seedTenSkills(b, { withBlock: true });
    const adm = await requireAdmission();
    assert.equal(adm.operationalBackfillComplete(b.root), true, 'fixture precondition: backfill complete');
    const v = verifyCandidate(candidateDir(b, 's4-test-candidate'), { root: b.root, now: NOW });
    assert.ok(v.refusals.includes('NO_OPERATIONAL_BLOCK'), `expected NO_OPERATIONAL_BLOCK refusal, got: ${v.refusals.join(', ') || '(none)'}`);
    assert.equal(v.gates_passed, false);
  });

  test('gate DORMANT (backfill incomplete): a block-less candidate is NOT refused for the missing block (D4)', async (t) => {
    const b = brain(t);
    seedTenSkills(b, { withBlock: true, blockless: 'lookup' });
    const adm = await requireAdmission();
    assert.equal(adm.operationalBackfillComplete(b.root), false, 'fixture precondition: backfill incomplete, gate dormant');
    const v = verifyCandidate(candidateDir(b, 's4-test-candidate'), { root: b.root, now: NOW });
    assert.ok(!v.refusals.includes('NO_OPERATIONAL_BLOCK'), `gate must be dormant while the backfill is incomplete, got refusals: ${v.refusals.join(', ')}`);
  });

  test('gate ACTIVE + candidate WITH a block: no NO_OPERATIONAL_BLOCK refusal (D4)', async (t) => {
    const b = brain(t);
    seedTenSkills(b, { withBlock: true });
    const adm = await requireAdmission();
    assert.equal(adm.operationalBackfillComplete(b.root), true, 'fixture precondition: backfill complete');
    const v = verifyCandidate(candidateDir(b, 's4-test-candidate', { withBlock: true }), { root: b.root, now: NOW });
    assert.ok(!v.refusals.includes('NO_OPERATIONAL_BLOCK'), `blocked candidate must pass the gate, got refusals: ${v.refusals.join(', ')}`);
  });
});

// ---------- S4.4 B1 doctor check: trigger kinds exist, cost tiers consistent (D5) ----------
describe('S4.4 doctor check: every trigger demand kind exists, cost tiers consistent with the registry (D5)', () => {
  test('clean fixture: all kinds exist and tiers match — ok, no errors', async (t) => {
    const b = brain(t);
    writeSkill(b, 'lookup.md', { name: 'lookup', tier: 0, cost: 'free', block: opBlock({ kinds: 'research, skill', keywords: 'retrieve, fact', costTier: 0 }) });
    writeSkill(b, 'claude-api.md', { name: 'claude-api', tier: 2, cost: 'api', block: opBlock({ kinds: 'skill', keywords: 'dispatch, api', costTier: 2 }) });
    const m = await requireConsult();
    assert.equal(typeof m.checkSkillTriggers, 'function', 'skill-consult.mjs has no checkSkillTriggers export (D5)');
    const r = m.checkSkillTriggers({ root: b.root });
    assert.equal(r.ok, true, `expected ok, got errors: ${JSON.stringify(r.errors)}`);
    assert.deepEqual(r.errors, []);
  });

  test('a trigger kind outside the closed KINDS enum is an error naming the skill and the kind', async (t) => {
    const b = brain(t);
    writeSkill(b, 'lookup.md', { name: 'lookup', tier: 0, cost: 'free', block: opBlock({ kinds: 'research, teleport', keywords: 'retrieve, fact', costTier: 0 }) });
    assert.ok(!KINDS.includes('teleport'), 'test precondition: teleport is not a demand kind');
    const m = await requireConsult();
    const r = m.checkSkillTriggers({ root: b.root });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.skill === 'lookup' && String(e.issue).includes('teleport')), `error must name lookup + teleport, got: ${JSON.stringify(r.errors)}`);
  });

  test('block cost-tier disagreeing with the frontmatter tier is an error', async (t) => {
    const b = brain(t);
    writeSkill(b, 'lookup.md', { name: 'lookup', tier: 0, cost: 'free', block: opBlock({ kinds: 'research', keywords: 'retrieve, fact', costTier: 2 }) });
    const m = await requireConsult();
    const r = m.checkSkillTriggers({ root: b.root });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.skill === 'lookup'), `error must name lookup, got: ${JSON.stringify(r.errors)}`);
  });

  test('frontmatter tier/cost pair outside (0,free)|(1,subscription)|(2,api) is an error', async (t) => {
    const b = brain(t);
    writeSkill(b, 'claude-api.md', { name: 'claude-api', tier: 2, cost: 'free', block: opBlock({ kinds: 'skill', keywords: 'dispatch, api', costTier: 2 }) });
    const m = await requireConsult();
    const r = m.checkSkillTriggers({ root: b.root });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.skill === 'claude-api'), `error must name claude-api, got: ${JSON.stringify(r.errors)}`);
  });
});

// ---------- S4.5 B2: consult path — scan, distinct event, last-run ignores consults, annotate-only (D6) ----------
describe('S4.5 consult path (B2): nn.scan over trigger text, distinct consult event, annotate-only', () => {
  function consultFixture(b) {
    writeSkill(b, 'lookup.md', {
      name: 'lookup', tier: 0, cost: 'free',
      block: opBlock({ kinds: 'research, skill', keywords: 'retrieve, fact, search', entities: 'none', graph: 'none', costTier: 0, purpose: 'Fused fact retrieval.' }),
    });
    writeSkill(b, 'claude-api.md', {
      name: 'claude-api', tier: 2, cost: 'api', runner: 'seat',
      block: opBlock({ kinds: 'skill', keywords: 'dispatch, api, seat', entities: 'none', graph: 'none', costTier: 2, purpose: 'Dispatch a task to the Claude API seat.' }),
    });
  }

  test('consultSkill with an injected scanFn returns candidate skills WITH match reasons citing the matched trigger', async (t) => {
    const b = brain(t);
    consultFixture(b);
    const m = await requireConsult();
    const r = await m.consultSkill({ root: b.root, text: 'retrieve the fact about rust', scanFn: stubScan });
    assert.equal(r.ok, true);
    const lookup = r.candidates.find((c) => c.skill === 'lookup');
    assert.ok(lookup, `lookup must be a candidate, got: ${JSON.stringify(r.candidates)}`);
    assert.ok(Array.isArray(lookup.reasons) && lookup.reasons.length > 0, 'candidate must carry match reasons');
    assert.ok(lookup.reasons.some((reason) => /retrieve|fact/.test(String(reason))), `reasons must cite the matched trigger keyword, got: ${JSON.stringify(lookup.reasons)}`);
    assert.equal(typeof lookup.score, 'number');
  });

  test('consultSkill with the REAL nn.scan (default seam) ranks the trigger-text match — no stub', async (t) => {
    const b = brain(t);
    consultFixture(b);
    const m = await requireConsult();
    // Ground the seam: nn.scan is the exported rankFacts over {fid,text,key,window} facts.
    assert.equal(typeof nnScan, 'function', 'scripts/nn.mjs must export scan');
    const r = await m.consultSkill({ root: b.root, text: 'retrieve the fact about rust' });
    assert.equal(r.ok, true);
    assert.ok(r.candidates.some((c) => c.skill === 'lookup'), `real nn.scan must surface lookup, got: ${JSON.stringify(r.candidates)}`);
    assert.ok(!r.candidates.some((c) => c.skill === 'claude-api'), 'claude-api trigger text shares no token with the question and must not match');
  });

  test('a consult is recorded as a DISTINCT event (event consult, outcome annotated, no demand text) and gen-skill-registry Last run IGNORES it — a real run still counts', async (t) => {
    const b = brain(t);
    consultFixture(b);
    const m = await requireConsult();
    const r = await m.consultSkill({ root: b.root, text: 'retrieve the fact about rust', scanFn: stubScan });
    assert.equal(r.ok, true);
    const rows = skillRuns(b);
    assert.ok(rows.length >= 1, 'consult must append skill-runs.jsonl rows');
    for (const row of rows) {
      assert.equal(row.event, 'consult', `consult row must carry event 'consult', got: ${JSON.stringify(row)}`);
      assert.equal(row.outcome, 'annotated', `consult row must carry outcome 'annotated', got: ${JSON.stringify(row)}`);
      assert.ok(!('text' in row) && !('question' in row) && !('demand' in row), `consult row must not carry demand text, got: ${JSON.stringify(row)}`);
    }
    // A real run row for the same skill, OLDER than the consult: Last run must show the real run, never the consult.
    b.write('.brain/skill-runs.jsonl', b.read('.brain/skill-runs.jsonl')
      + JSON.stringify({ v: 1, ts: '2026-11-14T10:00:00Z', skill: 'lookup', outcome: 'ok', via: 'manual' }) + '\n');
    const g = b.node('gen-skill-registry.mjs');
    assert.equal(g.code, 0, `generator failed: ${g.err}`);
    const reg = b.read('skills/REGISTRY.md');
    const lookupRow = reg.split('\n').find((l) => l.includes('`lookup`'));
    assert.ok(lookupRow, 'REGISTRY.md missing the lookup row');
    assert.ok(lookupRow.includes('2026-11-14'), `Last run must be the real run (2026-11-14), got row: ${lookupRow}`);
    assert.ok(!lookupRow.includes('2026-11-15') && !lookupRow.includes(NOW.slice(0, 10)), `Last run must never be the consult date, got row: ${lookupRow}`);
  });

  test('V1 is ANNOTATE-ONLY: consult performs no execution, files no dispatch, writes nothing outside .brain/skill-runs.jsonl', async (t) => {
    const b = brain(t);
    consultFixture(b);
    const before = listFiles(b.root);
    const m = await requireConsult();
    const r = await m.consultSkill({ root: b.root, text: 'retrieve the fact about rust', scanFn: stubScan });
    assert.equal(r.ok, true);
    const after = listFiles(b.root);
    const added = after.filter((f) => !before.includes(f));
    assert.deepEqual(added, ['.brain/skill-runs.jsonl'], `consult must add only the consult log, added: ${JSON.stringify(added)}`);
    assert.ok(!b.exists('core/demands.jsonl') && !b.exists('inbox'), 'consult must file no demand and no dispatch');
  });
});

// ---------- S4.6 B2: personal-scope guard (D7) ----------
describe('S4.6 personal-scope guard: consult never routes personal-scope text to an egress skill', () => {
  function guardFixture(b) {
    writeSkill(b, 'claude-api.md', {
      name: 'claude-api', tier: 2, cost: 'api', runner: 'seat',
      block: opBlock({ kinds: 'skill', keywords: 'draft, message, api', entities: 'none', graph: 'none', costTier: 2, purpose: 'Dispatch a task to the Claude API seat.' }),
    });
    writeSkill(b, 'read-sensibly.md', {
      name: 'read-sensibly', tier: 0, cost: 'free', runner: 'playbook',
      block: opBlock({ kinds: 'skill', keywords: 'draft, message, read', entities: 'none', graph: 'none', costTier: 0, purpose: 'Disciplined reading and writing.' }),
    });
  }

  test('personal-scope demand text must NOT match an egress skill (tier 2 / cost api) even on keyword overlap', async (t) => {
    const b = brain(t);
    guardFixture(b);
    const text = 'Draft a message to my mother about her hospital bills and our family savings';
    // Ground the fixture: classify is fail-closed — this text is personal, never general.
    assert.notEqual(classify(text).class, 'general', `test precondition: fixture text must classify non-general, got ${classify(text).class}`);
    const m = await requireConsult();
    const r = await m.consultSkill({ root: b.root, text, scanFn: stubScan });
    assert.equal(r.ok, true);
    assert.notEqual(r.scope, 'general', `consult must report a non-general scope, got ${r.scope}`);
    assert.ok(!r.candidates.some((c) => c.skill === 'claude-api'), `egress skill claude-api must be excluded for personal scope, got: ${JSON.stringify(r.candidates)}`);
    assert.ok(r.candidates.some((c) => c.skill === 'read-sensibly'), 'local skill read-sensibly may still match personal scope');
  });

  test('general-scope demand text MAY match an egress skill (owner-tagged general)', async (t) => {
    const b = brain(t);
    guardFixture(b);
    const text = 'Draft a public summary of the Rust programming language release notes';
    assert.equal(classify({ text, user_tag: 'general' }).class, 'general', 'test precondition: owner-tagged text classifies general');
    const m = await requireConsult();
    const r = await m.consultSkill({ root: b.root, text, userTag: 'general', scanFn: stubScan });
    assert.equal(r.ok, true);
    assert.equal(r.scope, 'general');
    assert.ok(r.candidates.some((c) => c.skill === 'claude-api'), `egress skill must be reachable for general scope, got: ${JSON.stringify(r.candidates)}`);
  });
});

// ---------- S4.7 ◆18: promotion is earned per skill (D8) ----------
describe('S4.7 promotion (◆18): >=20 consults and >=80% of the last 20 accepted', () => {
  // Seed N consult rows for a skill at distinct timestamps, then review M of
  // them (the earliest M) as accepted via the real module surface.
  async function seedConsults(b, m, skill, n, acceptedCount) {
    for (let i = 0; i < n; i++) {
      const ts = `2026-11-${String(1 + Math.floor(i / 10)).padStart(2, '0')}T${String(10 + (i % 10)).padStart(2, '0')}:00:00Z`;
      withNow(ts, () => m.recordConsult({ root: b.root, skill, reasons: ['keyword:retrieve'], now: ts }));
    }
    const rows = skillRuns(b).filter((r) => r.skill === skill && r.event === 'consult');
    assert.equal(rows.length, n, `fixture precondition: ${n} consult rows seeded`);
    for (let i = 0; i < acceptedCount; i++) {
      const consultTs = rows[i].ts;
      withNow('2026-11-15T12:00:00Z', () => m.reviewConsult({ root: b.root, skill, consultTs, accepted: true, now: '2026-11-15T12:00:00Z' }));
    }
  }

  test('19 consults: not eligible, however many accepted (boundary below 20)', async (t) => {
    const b = brain(t);
    const m = await requireConsult();
    await seedConsults(b, m, 'lookup', 19, 19);
    const s = m.promotionStatus({ root: b.root, skill: 'lookup' });
    assert.equal(s.consults, 19);
    assert.equal(s.eligible, false, `19 consults must not promote, got: ${JSON.stringify(s)}`);
  });

  test('20 consults with 16/20 accepted (80%): eligible', async (t) => {
    const b = brain(t);
    const m = await requireConsult();
    await seedConsults(b, m, 'lookup', 20, 16);
    const s = m.promotionStatus({ root: b.root, skill: 'lookup' });
    assert.equal(s.consults, 20);
    assert.equal(s.acceptedOfLast20, 16);
    assert.equal(s.eligible, true, `20 consults at 80% accepted must promote, got: ${JSON.stringify(s)}`);
  });

  test('20 consults with 15/20 accepted (75%): not eligible (boundary below 80%)', async (t) => {
    const b = brain(t);
    const m = await requireConsult();
    await seedConsults(b, m, 'lookup', 20, 15);
    const s = m.promotionStatus({ root: b.root, skill: 'lookup' });
    assert.equal(s.consults, 20);
    assert.equal(s.acceptedOfLast20, 15);
    assert.equal(s.eligible, false, `20 consults at 75% accepted must not promote, got: ${JSON.stringify(s)}`);
  });

  test('only the LAST 20 consults count: 25 consults, first 5 rejected, last 20 accepted — eligible', async (t) => {
    const b = brain(t);
    const m = await requireConsult();
    await seedConsults(b, m, 'lookup', 25, 0);
    // Accept the last 20 consults only (rows 5..24); the first 5 stay unreviewed.
    const rows = skillRuns(b).filter((r) => r.skill === 'lookup' && r.event === 'consult');
    for (let i = 5; i < 25; i++) {
      withNow('2026-11-15T12:00:00Z', () => m.reviewConsult({ root: b.root, skill: 'lookup', consultTs: rows[i].ts, accepted: true, now: '2026-11-15T12:00:00Z' }));
    }
    const s = m.promotionStatus({ root: b.root, skill: 'lookup' });
    assert.equal(s.consults, 25);
    assert.equal(s.acceptedOfLast20, 20);
    assert.equal(s.eligible, true, `last-20 window at 100% must promote, got: ${JSON.stringify(s)}`);
  });

  test('real run rows never count as consults, and the registry records the promotion as execute-eligible', async (t) => {
    const b = brain(t);
    writeSkill(b, 'lookup.md', { name: 'lookup', tier: 0, cost: 'free', block: opBlock({ kinds: 'research, skill', keywords: 'retrieve, fact', costTier: 0 }) });
    const m = await requireConsult();
    await seedConsults(b, m, 'lookup', 20, 16);
    // A real run row must not inflate the consult count.
    b.write('.brain/skill-runs.jsonl', b.read('.brain/skill-runs.jsonl')
      + JSON.stringify({ v: 1, ts: '2026-11-15T11:00:00Z', skill: 'lookup', outcome: 'ok', via: 'manual' }) + '\n');
    const s = m.promotionStatus({ root: b.root, skill: 'lookup' });
    assert.equal(s.consults, 20, 'real run rows must not count toward the 20-consult threshold');
    assert.equal(s.eligible, true);
    const g = b.node('gen-skill-registry.mjs');
    assert.equal(g.code, 0, `generator failed: ${g.err}`);
    const reg = b.read('skills/REGISTRY.md');
    assert.ok(/execute-eligible/.test(reg), `REGISTRY.md must record the promotion, got no execute-eligible marker`);
    const detail = reg.split('### `lookup`')[1] ?? '';
    assert.ok(/execute-eligible/.test(detail), 'the execute-eligible marker must sit on the promoted skill, not elsewhere');
  });
});

// ---------- S4.8 ◆6: sandbox runs with no network access (D9) ----------
describe('S4.8 sandbox no-network (◆6): a candidate whose sandbox test attempts network fails admission', () => {
  function netCandidate(b, slug, runner, scriptRel, scriptBody) {
    const dir = `skills/candidates/${slug}`;
    b.write(`${dir}/SKILL.md`, [
      '---',
      `name: ${slug}`,
      `description: Fixture candidate whose sandbox test attempts network.`,
      'tier: 0',
      'cost: free',
      'owner: max',
      'limits: Fixture only; never admitted.',
      'retirement: Fixture only.',
      'tests: test/self-growth-s4.test.mjs',
      `sandbox_tests: ${runner} ${scriptRel}`,
      '---',
      '',
      `# ${slug}`,
      '',
    ].join('\n'));
    b.write(`${dir}/${scriptRel}`, scriptBody);
    return join(b.root, dir);
  }

  // The judge stub (documented fixture-only hook) keeps sandboxRun on the full
  // result path (with transcripts) instead of the JUDGE_UNAVAILABLE early refusal.
  function withJudgeScore(score, fn) {
    const prev = process.env.SKILL_ADMISSION_JUDGE_SCORE;
    process.env.SKILL_ADMISSION_JUDGE_SCORE = String(score);
    try { return fn(); } finally {
      if (prev === undefined) delete process.env.SKILL_ADMISSION_JUDGE_SCORE;
      else process.env.SKILL_ADMISSION_JUDGE_SCORE = prev;
    }
  }

  test('fetch attempt inside the sandbox is blocked: refused, isolation unshare-or-bwrap, networkBlocked true', (t) => {
    const b = brain(t);
    const dir = netCandidate(b, 's4-net-fetch', 'node', 'test-net.mjs',
      'try {\n  const res = await fetch(\'https://example.com\', { signal: AbortSignal.timeout(5000) });\n  await res.text();\n  process.exit(0);\n} catch {\n  process.exit(1);\n}\n');
    const r = withJudgeScore('0.9', () => sandboxRun(dir, { root: b.root, now: NOW }));
    assert.ok(['unshare', 'bwrap'].includes(r.isolation), `sandbox must report a real isolation mechanism (unshare or bwrap), got: ${r.isolation} in ${JSON.stringify(r)}`);
    assert.equal(r.networkBlocked, true, `sandbox must report the network attempt blocked, got: ${JSON.stringify(r)}`);
    assert.equal(r.decision, 'refused', `network-attempting candidate must be refused, got: ${JSON.stringify(r)}`);
    assert.ok(r.tests_failed >= 1, 'the network-attempting sandbox test must fail');
    const transcript = (r.transcripts || []).map((x) => x.output || '').join('\n');
    assert.match(transcript, /fetch failed|ENOTFOUND|EAI_AGAIN|network/i, `transcript must show the network failure, got: ${transcript.slice(0, 400)}`);
  });

  test('curl attempt inside the sandbox is blocked: refused, isolation unshare-or-bwrap, networkBlocked true', (t) => {
    const b = brain(t);
    const dir = netCandidate(b, 's4-net-curl', 'bash', 'test-net.sh',
      '#!/bin/bash\ncurl -fsS --max-time 5 https://example.com -o /dev/null\n');
    const r = withJudgeScore('0.9', () => sandboxRun(dir, { root: b.root, now: NOW }));
    assert.ok(['unshare', 'bwrap'].includes(r.isolation), `sandbox must report a real isolation mechanism (unshare or bwrap), got: ${r.isolation} in ${JSON.stringify(r)}`);
    assert.equal(r.networkBlocked, true, `sandbox must report the network attempt blocked, got: ${JSON.stringify(r)}`);
    assert.equal(r.decision, 'refused', `network-attempting candidate must be refused, got: ${JSON.stringify(r)}`);
    assert.ok(r.tests_failed >= 1, 'the network-attempting sandbox test must fail');
    const transcript = (r.transcripts || []).map((x) => x.output || '').join('\n');
    assert.match(transcript, /resolve|connect|network|failed|timed out/i, `transcript must show the network failure, got: ${transcript.slice(0, 400)}`);
  });
});

// ---------- S4.9 B1 coordination: this lane writes NO graph-node facts for skills (D6) ----------
describe('S4.9 coordination: skill-consult / registry work creates no graph nodes', () => {
  test('consult + registry regen add no knowledge/ files and no node writes', async (t) => {
    const b = brain(t);
    writeSkill(b, 'lookup.md', { name: 'lookup', tier: 0, cost: 'free', block: opBlock({ kinds: 'research, skill', keywords: 'retrieve, fact', costTier: 0 }) });
    const before = listFiles(b.root);
    const m = await requireConsult();
    const r = await m.consultSkill({ root: b.root, text: 'retrieve the fact about rust', scanFn: stubScan });
    assert.equal(r.ok, true);
    const g = b.node('gen-skill-registry.mjs');
    assert.equal(g.code, 0, `generator failed: ${g.err}`);
    const after = listFiles(b.root);
    const added = after.filter((f) => !before.includes(f));
    assert.deepEqual(added, ['.brain/skill-runs.jsonl', 'skills/REGISTRY.md'], `only the consult log + registry may be added, added: ${JSON.stringify(added)}`);
    const knowledgeTouched = after.filter((f) => f.startsWith('knowledge/') && !before.includes(f));
    assert.deepEqual(knowledgeTouched, [], 'no knowledge/ (graph-node) file may be created by this lane');
  });
});
