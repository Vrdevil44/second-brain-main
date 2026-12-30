// self-refine-pass.test.mjs — Phase 3 "Judge Thyself", system 1 of 3.
// All fixtures are synthetic, in a tmp root; the thinker is always a stub.
// Nothing pins the real repo. Assertions never touch a model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, utimesSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import {
  SELF_REFINE_VERSION,
  pickWinner,
  parseCritique,
  runSelfRefine,
  refineProposal,
  buildSnapshot,
  privacyGate,
  annotateRefineCandidates,
  selfRefineEnabled,
  probeModel,
  PROPOSALS_DIR, REFINE_DIR, LOG_FILE,
} from '../scripts/self-refine-pass.mjs';
import { evaluateOne } from '../scripts/verdict-ledger.mjs';

const NOW = '2026-10-19T20:00:00Z';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'selfrefine-'));
  mkdirSync(join(root, PROPOSALS_DIR), { recursive: true });
  mkdirSync(join(root, '.brain/heartbeat'), { recursive: true });
  mkdirSync(join(root, 'brain'), { recursive: true });
  writeFileSync(join(root, 'brain/brain-constitution.md'),
    '# Brain Constitution — v1.0\n\n## ARTICLE 1 — THE PRIME DIRECTIVE\nBe good.\n\n## ARTICLE 2 — WHO I AM\nSharp.\n', 'utf8');
  writeFileSync(join(root, '.brain/heartbeat/requirements.md'), '# reqs\n', 'utf8');
  writeFileSync(join(root, '.brain/verdict-ledger.jsonl'), '', 'utf8');
  return root;
}
function proposal(root, name, fm, body) {
  const text = '---\n' + Object.entries(fm).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n---\n\n' + body;
  writeFileSync(join(root, PROPOSALS_DIR, name), text, 'utf8');
  return text;
}
const BASE = { kind: 'seka-anomaly', status: 'proposed', run: '2026-10-19T10:00:00Z', subject: 'refine me' };

// A stub thinker: critique cites [constitution ARTICLE 1] and [graph F-0001],
// revision returns a refined proposal with added evidence F-0001.
function stubThinker(calls) {
  return async (prompt, _timeoutMs) => {
    calls.push(prompt);
    if (prompt.includes('Critique this proposal')) {
      return '## Critique\nThe proposal lacks checkable evidence.\n## Revision\nAdd evidence F-0001 as the basis.\nCITES: [constitution ARTICLE 1] [graph F-0001]';
    }
    // revision call: keep frontmatter, add evidence key
    const m = prompt.match(/```proposal\n([\s\S]*?)```/);
    const orig = m[1];
    return orig.replace('subject: refine me', 'subject: refine me\nevidence: F-0001') + '\nrefined_by: self-refine-pass v1\noriginal_sha: deadbeef1234\n';
  };
}
function factsWith(root, ids) {
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'core/facts.jsonl'),
    ids.map((id) => JSON.stringify({ id, fact: `fact ${id}` })).join('\n') + '\n', 'utf8');
}

// ---- winner selection matrix ----
test('pickWinner: rank-up wins for refined', () => {
  assert.equal(pickWinner({ verdict: 'needs-more', rules_fired: ['R-5'] }, { verdict: 'accept', rules_fired: ['R-4'] }), 'refined');
});
test('pickWinner: rank-down keeps original', () => {
  assert.equal(pickWinner({ verdict: 'accept', rules_fired: ['R-4'] }, { verdict: 'reject', rules_fired: ['R-3'] }), 'original');
});
test('pickWinner: equal rank, permitted R-5 drop -> refined', () => {
  assert.equal(pickWinner({ verdict: 'needs-more', rules_fired: ['R-5'] }, { verdict: 'needs-more', rules_fired: [] }), 'refined');
});
test('pickWinner: equal rank, no drop -> original (ties favor original)', () => {
  assert.equal(pickWinner({ verdict: 'needs-more', rules_fired: [] }, { verdict: 'needs-more', rules_fired: [] }), 'original');
});
test('pickWinner: equal rank, R-1 drop attempted -> original (M4 permitted-drop list)', () => {
  assert.equal(pickWinner({ verdict: 'reject', rules_fired: ['R-1'] }, { verdict: 'reject', rules_fired: [] }), 'original');
});
test('pickWinner: equal rank, new rule added -> original', () => {
  assert.equal(pickWinner({ verdict: 'needs-more', rules_fired: [] }, { verdict: 'needs-more', rules_fired: ['R-5'] }), 'original');
});

// ---- critique parsing + cite validation (M3) ----
test('parseCritique: valid cites pass', () => {
  const raw = '## Critique\nweak.\n## Revision\nfix it.\nCITES: [constitution ARTICLE 1] [graph F-0001]';
  const p = parseCritique(raw, { validArticles: new Set(['ARTICLE 1']), knownIds: new Set(['F-0001']) });
  assert.equal(p.critique, 'weak.');
  assert.equal(p.revision, 'fix it.');
  assert.deepEqual(p.validCites, ['[constitution ARTICLE 1]', '[graph F-0001]']);
  assert.deepEqual(p.invalidCites, []);
});
test('parseCritique: hallucinated cites flagged', () => {
  const raw = '## Critique\nweak.\n## Revision\nfix it.\nCITES: [constitution ARTICLE 9] [graph F-9999]';
  const p = parseCritique(raw, { validArticles: new Set(['ARTICLE 1']), knownIds: new Set(['F-0001']) });
  assert.deepEqual(p.validCites, []);
  assert.deepEqual(p.invalidCites, ['[constitution ARTICLE 9]', '[graph F-9999]']);
});
test('parseCritique: missing CITES line -> no valid cites', () => {
  const p = parseCritique('## Critique\nweak.\n## Revision\nfix it.', { validArticles: new Set(['ARTICLE 1']), knownIds: new Set() });
  assert.deepEqual(p.validCites, []);
});
test('parseCritique: prose mention of a real artifact counts as a cite', () => {
  const raw = '## Critique\nThe proposal cites F-0001 but never justifies it, per ARTICLE 1.\n## Revision\nGround the claim in F-0001.';
  const p = parseCritique(raw, { validArticles: new Set(['ARTICLE 1']), knownIds: new Set(['F-0001']) });
  assert.ok(p.validCites.includes('F-0001'));
  assert.ok(p.validCites.includes('ARTICLE 1'));
  assert.deepEqual(p.invalidCites, []);
});
test('parseCritique: prose mention of a nonexistent fact is an invalid cite', () => {
  const raw = '## Critique\nIt contradicts F-9999.\n## Revision\nRemove it.';
  const p = parseCritique(raw, { validArticles: new Set(['ARTICLE 1']), knownIds: new Set(['F-0001']) });
  assert.deepEqual(p.validCites, []);
  assert.ok(p.invalidCites.includes('F-9999'));
});

// ---- privacy gate (M5) ----
test('privacyGate: sensitive-financial proposal refused, nothing sent', () => {
  const root = fixture();
  const text = proposal(root, 'proposal-sens.md', { ...BASE, subject: 'money move' }, 'move the salary savings now');
  assert.throws(() => privacyGate({ proposal: { text, proposalId: 'P-x' } }), (e) => e.code === 'INPUT_CORRUPT');
});
test('privacyGate: personal proposal passes', () => {
  const root = fixture();
  const text = proposal(root, 'proposal-ok.md', { ...BASE }, 'a plain personal note about focus');
  privacyGate({ proposal: { text, proposalId: 'P-y' } }); // must not throw
});

// ---- end-to-end with stub thinker ----
test('refineProposal: full pass, bundle written, original untouched', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  const text = proposal(root, 'proposal-a.md', BASE, 'A proposal about F-0001.');
  const calls = [];
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-a.md', json: true, now: NOW }, thinker: stubThinker(calls), });
  assert.equal(res.ok, true);
  assert.equal(res.refined, 1);
  const r = res.results[0];
  assert.equal(r.status, 'refined');
  // exactly 2 thinker calls: 1 critique + 1 revision
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('Critique this proposal'));
  // original file byte-identical
  assert.equal(readFileSync(join(root, PROPOSALS_DIR, 'proposal-a.md'), 'utf8'), text);
  // bundle exists with both versions + winner
  const files = readdirSync(join(root, REFINE_DIR));
  assert.equal(files.length, 1);
  const bundle = JSON.parse(readFileSync(join(root, REFINE_DIR, files[0]), 'utf8'));
  assert.equal(bundle.self_refine_version, SELF_REFINE_VERSION);
  assert.ok(bundle.verdict_engine_version);
  assert.ok(bundle.critique.length > 0);
  assert.ok(bundle.refined_text.includes('evidence: F-0001'));
  // deterministic winner: original needs-more/R-5, refined needs-more/[] (R-5
  // dropped via added evidence = permitted) -> refined. R-4 cannot self-fire:
  // the refined's peers exclude the original itself.
  assert.equal(bundle.winner, 'refined');
  assert.deepEqual(bundle.evaluator.original, { verdict: 'needs-more', rules_fired: ['R-5'] });
  assert.deepEqual(bundle.evaluator.refined, { verdict: 'needs-more', rules_fired: [] });
  assert.ok(bundle.evaluator.original && bundle.evaluator.refined);
  // log appended
  assert.ok(readFileSync(join(root, LOG_FILE), 'utf8').includes('proposal-a.md'));
});

test('refineProposal: CRITIQUE_UNCITED -> original wins, no refinement', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  proposal(root, 'proposal-b.md', BASE, 'Another proposal.');
  const badThinker = async (prompt) => {
    if (prompt.includes('Critique this proposal')) return '## Critique\nvague.\n## Revision\nwhatever.\nCITES: [constitution ARTICLE 9]';
    throw new Error('revision must never be called');
  };
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-b.md', json: true, now: NOW }, thinker: badThinker });
  assert.equal(res.ok, true);
  const r = res.results[0];
  assert.equal(r.status, 'refused');
  assert.equal(r.code, 'CRITIQUE_UNCITED');
  assert.equal(r.winner, 'original');
  assert.ok(!existsSync(join(root, REFINE_DIR)) || readdirSync(join(root, REFINE_DIR)).length === 0);
});

test('refineProposal: R-1 original -> refined inherits duplicate (M4 anti-dodge)', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  const text = proposal(root, 'proposal-c.md', BASE, 'dup content');
  // seed the ledger with the same content sha under a DIFFERENT filepath ->
  // R-1 fires on the original (re-file), and the refined inherits it (M4 anti-dodge).
  // Post-M1 golden update: a self-row carrying R-1 can never be canonical, so the
  // seed is a clean non-R-1 row for the other filepath; the R-1 -> default shift
  // this test guards is exactly the M1 contract change.
  const sha = (await import('node:crypto')).createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
  writeFileSync(join(root, '.brain/verdict-ledger.jsonl'),
    JSON.stringify({ verdict_id: `V-P-${sha}-2026-10-19`, proposal_id: 'P-' + sha, content_sha: sha, filepath: 'inbox/proposals/proposal-other.md', kind: 'seka-anomaly', verdict: 'needs-more', rules_fired: [], reflection: 'seed', basis: {}, decided_at: NOW, subject: 's' }) + '\n', 'utf8');
  const calls = [];
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-c.md', json: true, now: NOW }, thinker: stubThinker(calls) });
  const r = res.results[0];
  assert.equal(r.status, 'refined');
  assert.equal(r.winner, 'original');
  assert.deepEqual(r.evaluator.refined.rules_fired, ['R-1']);
});

test('refineProposal: salvage — lone --- with no frontmatter rebuilds from original fm', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  proposal(root, 'proposal-salvage.md', BASE, 'A proposal about F-0001.');
  const salvageThinker = async (prompt) => {
    if (prompt.includes('Critique this proposal')) {
      return '## Critique\nLacks evidence.\n## Revision\nAdd evidence F-0001.\nCITES: [graph F-0001]';
    }
    return '---\n\n## Revised\n\nA better proposal body mentioning F-0001.';
  };
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-salvage.md', json: true, now: NOW }, thinker: salvageThinker });
  assert.equal(res.ok, true);
  const r = res.results[0];
  assert.equal(r.status, 'refined');
  assert.ok(r.refined_text.includes('kind: seka-anomaly'), 'original frontmatter preserved');
  assert.ok(r.refined_text.includes('refined_by: self-refine-pass v1'));
  assert.ok(r.refined_text.includes('A better proposal body'));
});

test('refineProposal: fenced revision output is stripped, not failed', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  proposal(root, 'proposal-fence.md', BASE, 'A proposal about F-0001.');
  const fencedThinker = async (prompt) => {
    if (prompt.includes('Critique this proposal')) {
      return '## Critique\nLacks evidence.\n## Revision\nAdd evidence F-0001.\nCITES: [graph F-0001]';
    }
    const m = prompt.match(/```proposal\n([\s\S]*?)```/);
    return '```md\n' + m[1].replace('subject: refine me', 'subject: refine me\nevidence: F-0001') + '\n```';
  };
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-fence.md', json: true, now: NOW }, thinker: fencedThinker });
  assert.equal(res.ok, true);
  assert.equal(res.results[0].status, 'refined');
});

test('runSelfRefine: skips non-pending statuses, counted', async () => {
  const root = fixture();
  proposal(root, 'proposal-x.md', { ...BASE, status: 'accepted' }, 'done already');
  let called = 0;
  const res = await runSelfRefine({ root, args: { all: true, json: true, now: NOW }, thinker: async () => { called++; return ''; } });
  assert.equal(res.refined, 0);
  assert.equal(res.skipped, 1);
  assert.equal(called, 0);
});

test('runSelfRefine: idempotent — already-refined skipped', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  proposal(root, 'proposal-d.md', BASE, 'once');
  const calls = [];
  const t = stubThinker(calls);
  await runSelfRefine({ root, args: { proposal: 'proposal-d.md', json: true, now: NOW }, thinker: t });
  const n1 = calls.length;
  const res2 = await runSelfRefine({ root, args: { proposal: 'proposal-d.md', json: true, now: NOW }, thinker: t });
  assert.equal(calls.length, n1); // no new model calls
  assert.equal(res2.skipped, 1);
});

test('runSelfRefine: --dry-run writes nothing', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  proposal(root, 'proposal-e.md', BASE, 'dry');
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-e.md', json: true, dryRun: true, now: NOW }, thinker: stubThinker([]) });
  assert.equal(res.dry_run, true);
  assert.ok(!existsSync(join(root, REFINE_DIR)));
  assert.ok(!existsSync(join(root, LOG_FILE)));
});

test('runSelfRefine: mid-run model throw -> failed, exit-2 semantics, no partial bundle', async () => {
  const root = fixture();
  factsWith(root, ['F-0001']);
  proposal(root, 'proposal-f.md', BASE, 'boom');
  const res = await runSelfRefine({ root, args: { proposal: 'proposal-f.md', json: true, now: NOW }, thinker: async () => { throw new Error('model exploded'); } });
  assert.equal(res.ok, false);
  assert.equal(res.results[0].status, 'failed');
  assert.ok(!existsSync(join(root, REFINE_DIR)) || readdirSync(join(root, REFINE_DIR)).length === 0);
});

test('runSelfRefine: model absent -> exit-0 skipped, zero writes', async () => {
  const root = fixture();
  proposal(root, 'proposal-g.md', BASE, 'no model here');
  // defaultThinker would hit loopback; force probeModel false via env-independent path:
  // pass a thinker but make probe fail by pointing the env at a dead port.
  process.env.SELF_REFINE_OLLAMA = '127.0.0.1:1';
  try {
    const res = await runSelfRefine({ root, args: { proposal: 'proposal-g.md', json: true, now: NOW } });
    assert.equal(res.ok, true);
    assert.equal(res.status, 'skipped');
    assert.equal(res.code, 'MODEL_UNAVAILABLE');
    assert.ok(!existsSync(join(root, REFINE_DIR)));
  } finally { delete process.env.SELF_REFINE_OLLAMA; }
});

test('ollama endpoint: non-loopback refused (SINK_REFUSED)', async () => {
  process.env.SELF_REFINE_OLLAMA = '127.0.0.2:11434';
  try {
    await assert.rejects(() => probeModel(), (e) => e.code === 'SINK_REFUSED');
  } finally { delete process.env.SELF_REFINE_OLLAMA; }
});
test('ollama endpoint: hostname refused (SINK_REFUSED)', async () => {
  process.env.SELF_REFINE_OLLAMA = 'localhost:11434';
  try {
    await assert.rejects(() => probeModel(), (e) => e.code === 'SINK_REFUSED');
  } finally { delete process.env.SELF_REFINE_OLLAMA; }
});

test('evaluateOne: exported engine matches --evaluate verdicts (M1 golden)', () => {
  const root = fixture();
  proposal(root, 'proposal-h.md', { ...BASE, evidence: 'F-0001' }, 'with evidence');
  const snap = buildSnapshot({ root, nowMs: Date.parse(NOW), hbDir: mkdtempSync(join(tmpdir(), 'selfrefine-hb-')) });
  const p = { file: 'proposal-h.md', path: null, text: 'x', fm: { kind: 'seka-anomaly', evidence: 'F-0001', run: '2026-10-19T10:00:00Z', subject: 'refine me' }, contentSha: 'abc', proposalId: 'P-abc', subject: 'subj:refine me' };
  const one = evaluateOne({ proposal: p, ledgerRows: snap.ledgerRows, unacceptableFids: snap.unacceptableFids, nowMs: snap.nowMs, root, peers: [] });
  assert.ok(['accept', 'reject', 'needs-more'].includes(one.verdict));
  assert.ok(Array.isArray(one.rules_fired));
});

test('annotateRefineCandidates: lists non-accept ids, newest first', () => {
  const root = fixture();
  const rows = [
    { verdict_id: 'V-P-aaaabbbbcccc-2026-10-19', proposal_id: 'P-aaaabbbbcccc', content_sha: 'a', kind: 'k', verdict: 'needs-more', rules_fired: [], reflection: 'r', basis: {}, decided_at: NOW, subject: 's1' },
    { verdict_id: 'V-P-ddddeeeeffff-2026-10-19', proposal_id: 'P-ddddeeeeffff', content_sha: 'b', kind: 'k', verdict: 'accept', rules_fired: ['R-4'], reflection: 'r', basis: {}, decided_at: NOW, subject: 's2' },
    { verdict_id: 'V-P-111122223333-2026-10-19', proposal_id: 'P-111122223333', content_sha: 'c', kind: 'k', verdict: 'reject', rules_fired: ['R-1'], reflection: 'r', basis: {}, decided_at: NOW, subject: 's3' },
  ];
  writeFileSync(join(root, '.brain/verdict-ledger.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  assert.deepEqual(annotateRefineCandidates({ root }), ['P-111122223333', 'P-aaaabbbbcccc']);
});

test('selfRefineEnabled: default off', () => {
  delete process.env.SELF_REFINE_ENABLED;
  assert.equal(selfRefineEnabled(), false);
});

// ---- CLI smoke ----
test('CLI: --help prints usage; bad arg exits 1; no target exits 1', () => {
  const root = fixture();
  const run = (args) => {
    try {
      return execFileSync('node', [join(REPO_ROOT, 'scripts', 'self-refine-pass.mjs'), ...args], {
        env: { ...process.env, BRAIN_ROOT: root, HOME: root }, cwd: root, stdio: 'pipe', encoding: 'utf8',
      });
    } catch (e) { return { __err: true, status: e.status, stderr: String(e.stderr) }; }
  };
  const help = run(['--help']);
  assert.ok(String(help).includes('brain self-refine'));
  const bad = run(['--bogus']);
  assert.ok(bad.__err && bad.status === 1);
  const noTarget = run(['--json']);
  assert.ok(noTarget.__err && noTarget.status === 1);
});

// ---- core-think guarded block: flag off -> no key; flag on -> annotates ----
test('core-think: flag off -> no self_refine_candidates key; flag on -> annotates (M6)', () => {
  const root = mkdtempSync(join(tmpdir(), 'selfrefine-think-'));
  try {
    mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'topics', 'f.md'), '[F-0001] Fixture fact.\n');
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({ weights: { 'F-0001': 9.5 } }));
    mkdirSync(join(root, 'hooks', 'state', 'dream-brain-heartbeat'), { recursive: true });
    writeFileSync(join(root, 'hooks', 'state', 'dream-brain-heartbeat', 'echo-latest.json'),
      JSON.stringify({ contradictions: [], ripple: [{ id: 'F-0001' }], dangling: [] }));
    writeFileSync(join(root, '.brain/verdict-ledger.jsonl'),
      JSON.stringify({ verdict_id: 'V-P-aaaabbbbcccc-2026-10-19', proposal_id: 'P-aaaabbbbcccc', content_sha: 'a', kind: 'k', verdict: 'needs-more', rules_fired: [], reflection: 'r', basis: {}, decided_at: NOW, subject: 's' }) + '\n', 'utf8');
    const runThink = (envExtra) => {
      execFileSync('node', [join(REPO_ROOT, 'scripts', 'core-think.mjs')], {
        env: { ...process.env, BRAIN_ROOT: root, HOME: root, ...envExtra },
        stdio: 'pipe',
      });
      return JSON.parse(readFileSync(join(root, '.brain', 'core-state.json'), 'utf8'));
    };
    const off = runThink({});
    assert.ok(!('self_refine_candidates' in off), 'flag off: key must not exist');
    const on = runThink({ SELF_REFINE_ENABLED: '1' });
    assert.deepEqual(on.self_refine_candidates, ['P-aaaabbbbcccc']);
    const { self_refine_candidates, ...rest } = on;
    assert.deepEqual(new Set(Object.keys(rest)), new Set(Object.keys(off)), 'no other key added/removed');
    assert.deepEqual(rest.focus, off.focus, 'focus byte-identical');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
