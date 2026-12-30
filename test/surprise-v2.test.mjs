// surprise-v2.test.mjs — MASTER-PLAN Phase 2 system 1 of 3.
// Spec: hidden_files/surprise-v2-spec-v1.md (stage-3 review M1-M6 applied).
// Scene fixtures only; the real repo is never touched (BRAIN_HEARTBEAT_DIR
// override keeps severity source (1) inside the fixture).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const {
  parseMesh, readCanonicalTypes, readGravity, severitySources,
  legacyScore, severityRaw, centralityRaw, noveltyRaw, normalizeComponents,
  scoreDemands, appendScores, readLatestScores,
  contextSignature, jaccard, sekaLite, appendAnomalies, stageSekaProposals,
  runSurpriseV2, parseArgs, renderJson, renderText, surpriseV2Enabled,
  SEKA_NEW_DAYS, JACCARD_THRESHOLD, GRAVITY_FLOOR,
  SCORES_FILE, ANOMALIES_FILE, PROPOSALS_DIR,
  EXIT_OK, EXIT_REFUSED, EXIT_USAGE,
} = await import('../scripts/surprise-v2.mjs');
const { readDemands } = await import('../scripts/demands.mjs');

const fixtureRoot = () => mkdtempSync(join(tmpdir(), 'surprise-v2-test-'));
const clean = (root) => rmSync(root, { recursive: true, force: true });
const RECENT = '2026-10-10'; // within SEKA_NEW_DAYS of the pinned now below
const OLD = '2026-08-01';    // outside the window
process.env.BRAIN_NOW = '2026-10-19T12:00:00Z';

function makeDemand(id, over = {}) {
  return {
    id, kind: 'research', statement: `statement for ${id}`, rationale: `rationale for ${id}`,
    ev: [], class: 'general', asks_him: false, budget_usd: 5, spent_usd: 0,
    status: 'proposed', source: 'core', created_at: '2026-10-19T10:00:00Z',
    history: [{ state: 'proposed', at: '2026-10-19T10:00:00Z', note: 'filed' }],
    ...over,
  };
}

function writeDemands(root, rows) {
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'core', 'demands.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

function writeGravity(root, weights) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({ updated: '2026-10-19T00:00:00Z', weights }));
}

function writeKnowledge(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const p = join(root, 'knowledge', rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
}

function writeHeartbeat(root, requirementsText) {
  const hb = join(root, 'heartbeat');
  mkdirSync(hb, { recursive: true });
  writeFileSync(join(hb, 'requirements.md'), requirementsText);
  process.env.BRAIN_HEARTBEAT_DIR = hb;
}

function writeGraph(root, edges) {
  mkdirSync(join(root, 'portal'), { recursive: true });
  writeFileSync(join(root, 'portal', 'graph.json'), JSON.stringify({
    nodes: [], edges: edges.map((e) => ({ source: e[0], type: e[1], target: e[2] })),
  }));
}

function writeRegistry(root, types = ['CONTEXT', 'CAUSES', 'SUPPORTS', 'REFINES', 'CONTRADICTS', 'CHALLENGES', 'ENABLES', 'EXTENDS', 'UPDATES']) {
  const t = {};
  for (const k of types) t[k] = { def: `${k} def`, status: 'canonical' };
  writeFileSync(join(root, 'relations-registry.json'), JSON.stringify({ types: t }));
}

// ---------- 1. legacy score ----------
test('legacy: per-fact floor then max (M2)', () => {
  assert.equal(legacyScore(['F-0001', 'F-9999'], { 'F-0001': 0.42 }), 0.42);
  assert.equal(legacyScore(['F-9999'], { 'F-0001': 0.42 }), GRAVITY_FLOOR);
  assert.equal(legacyScore([], { 'F-0001': 0.42 }), GRAVITY_FLOOR);
  assert.equal(legacyScore(['F-0001'], {}), GRAVITY_FLOOR);
});

// ---------- 2. severity ----------
test('severity: UNACCEPTABLE source counts, saturates at 3 (A1)', () => {
  const root = fixtureRoot();
  try {
    writeHeartbeat(root, 'UNACCEPTABLE F-0001 F-0002\nUNACCEPTABLE F-0003\nok line F-0004\nUNACCEPTABLE F-0005\n');
    const src = severitySources({ root });
    assert.ok(src.unacceptable.has('F-0001') && src.unacceptable.has('F-0005'));
    assert.ok(!src.unacceptable.has('F-0004'));
    assert.equal(severityRaw(['F-0001'], src), 1 / 3);
    assert.equal(severityRaw(['F-0001', 'F-0002', 'F-0003', 'F-0005'], src), 1); // 4 -> saturates
    assert.equal(severityRaw(['F-0099'], src), 0);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('severity: fact in all 3 sources counts ONCE (A5)', () => {
  const root = fixtureRoot();
  try {
    writeHeartbeat(root, 'UNACCEPTABLE F-0001\n');
    writeGraph(root, [['F-0001', 'CONTRADICTS', 'F-0002']]);
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain', 'verdict-ledger.jsonl'),
      JSON.stringify({ rules_fired: ['R-3'], basis: { rule_inputs: { contradicted_fids: ['F-0001'] } } }) + '\n');
    const src = severitySources({ root });
    assert.ok(src.unacceptable.has('F-0001') && src.conflict.has('F-0001') && src.ledgerR3.has('F-0001'));
    assert.equal(severityRaw(['F-0001'], src), 1 / 3); // once, not 3x
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

// ---------- 3. centrality ----------
test('centrality: hand-audited incident degree (A4)', () => {
  const root = fixtureRoot();
  try {
    writeKnowledge(root, {
      // relations live INLINE on the fact line (core-gravity parse shape)
      'topics/a.md': [
        '[F-0001] Hub fact. recorded:2026-10-10 → SUPPORTS [F-0002] → CAUSES [F-0003]',
        '[F-0002] Spoke. recorded:2026-10-10 → REFINES [F-0001]',
        '[F-0003] Leaf. recorded:2026-10-10',
      ].join('\n') + '\n',
    });
    const { degree } = parseMesh({ root });
    assert.equal(degree.get('F-0001'), 3); // 2 out + 1 in
    assert.equal(degree.get('F-0002'), 2); // 1 out + 1 in
    assert.equal(degree.get('F-0003'), 1); // 1 in
    assert.equal(centralityRaw(['F-0001'], degree), 3);
    assert.equal(centralityRaw(['F-0099'], degree), 0);
  } finally { clean(root); }
});

// ---------- 4. novelty ----------
test('novelty: 1/(1+n) with self-exclusion', () => {
  const d1 = makeDemand('D-0001', { ev: ['F-0001'] });
  const d2 = makeDemand('D-0002', { ev: ['F-0001'] });
  const d3 = makeDemand('D-0003', { ev: ['F-0002'] });
  const d4 = makeDemand('D-0004', { ev: ['F-0001'], status: 'acquired' }); // any status counts
  assert.equal(noveltyRaw(d1, [d1, d2, d3, d4]), 1 / 3); // d2 + d4 overlap; self excluded
  assert.equal(noveltyRaw(d3, [d1, d2, d3, d4]), 1);     // no overlap
  assert.equal(noveltyRaw(makeDemand('D-0005'), [d1]), 1); // empty ev -> 1 raw
});

// ---------- 5. normalization + formula ----------
test('normalizeComponents: independent per component; degenerate -> 0 (M1)', () => {
  const out = normalizeComponents([
    { severity: 0.2, centrality: 5, novelty: 0.5 },
    { severity: 0.8, centrality: 5, novelty: 1.0 },
  ]);
  assert.deepEqual(out[0], { severity: 0, centrality: 0, novelty: 0 });
  assert.deepEqual(out[1], { severity: 1, centrality: 0, novelty: 1 }); // all-equal centrality -> 0
});

test('scoreDemands: v2 = (sev_n x cen_n) + nov_n, 3dp strings, range [0,2]', () => {
  const root = fixtureRoot();
  try {
    writeDemands(root, [
      makeDemand('D-0001', { ev: ['F-0001'] }),
      makeDemand('D-0002', { ev: ['F-0002'] }),
    ]);
    writeGravity(root, { 'F-0001': 0.9, 'F-0002': 0.2 });
    writeHeartbeat(root, 'UNACCEPTABLE F-0001\n');
    writeGraph(root, []);
    writeKnowledge(root, {
      'topics/a.md': [
        '[F-0001] Hot contested hub. recorded:2026-10-10 → SUPPORTS [F-0002] → CAUSES [F-0003] → REFINES [F-0004]',
        '[F-0002] Quiet leaf. recorded:2026-10-10',
        '[F-0003] Leaf three. recorded:2026-10-10',
        '[F-0004] Leaf four. recorded:2026-10-10',
      ].join('\n') + '\n',
    });
    const { candidates } = scoreDemands({ root });
    assert.equal(candidates.length, 2);
    const d1 = candidates.find((r) => r.demand_id === 'D-0001');
    const d2 = candidates.find((r) => r.demand_id === 'D-0002');
    assert.equal(d1.legacy, '0.900');
    assert.equal(d2.legacy, '0.200');
    // severity: D-0001 raw 1/3, D-0002 raw 0 -> normalized 1, 0
    assert.equal(d1.components.severity, '1.000');
    assert.equal(d2.components.severity, '0.000');
    // centrality: degrees 3 vs 1 -> normalized 1, 0
    assert.equal(d1.components.centrality, '1.000');
    // novelty: no prior overlap -> both raw 1 -> degenerate -> 0
    assert.equal(d1.components.novelty, '0.000');
    assert.equal(d1.v2, '1.000'); // 1*1 + 0
    assert.equal(d2.v2, '0.000'); // 0*0 + 0
    assert.match(d1.legacy, /^\d\.\d{3}$/); // M4: 3dp strings
    assert.ok(parseFloat(d1.v2) >= 0 && parseFloat(d1.v2) <= 2);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('scoreDemands: empty-ev demand among others (A6)', () => {
  const root = fixtureRoot();
  try {
    writeDemands(root, [makeDemand('D-0001'), makeDemand('D-0002', { ev: ['F-0001'] })]);
    writeGravity(root, { 'F-0001': 0.5 });
    writeHeartbeat(root, '');
    writeGraph(root, []);
    writeKnowledge(root, { 'topics/a.md': '[F-0001] X. recorded:2026-10-10\n' });
    const { candidates } = scoreDemands({ root });
    const d1 = candidates.find((r) => r.demand_id === 'D-0001');
    assert.equal(d1.legacy, '0.100');
    assert.deepEqual(d1.basis.ev, []);
    assert.deepEqual(d1.basis.ev_missing, []);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('scoreDemands: zero candidates -> honest report, no writes', () => {
  const root = fixtureRoot();
  try {
    writeDemands(root, [makeDemand('D-0001', { status: 'acquired' })]);
    writeGravity(root, {});
    const { candidates } = scoreDemands({ root });
    assert.deepEqual(candidates, []);
    const r = runSurpriseV2(root, { json: false, score: false, anomalies: false, limit: 0, help: false });
    assert.equal(r.exitCode, EXIT_OK);
    assert.equal(r.output.scored, 0);
    assert.ok(!existsSync(join(root, SCORES_FILE)));
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

// ---------- 6. SEKA-lite ----------
function sekaFixture(root, extra = {}) {
  // 7 SUPPORTS edges to the hub. Normal spokes carry a private CONTEXT leaf;
  // the odd spoke carries CAUSES+ENABLES leaves instead -> its 2-hop context
  // breaks the dominant {CONTEXT, SUPPORTS} pattern (Jaccard 0.25 < 0.5).
  // Relations are INLINE on fact lines (the real knowledge/ shape).
  const lines = [`[F-0001] Hub. recorded:${RECENT}`];
  for (let i = 2; i <= 7; i++) {
    lines.push(`[F-000${i}] Spoke ${i}. recorded:${RECENT} → SUPPORTS [F-0001] → CONTEXT [F-001${i}]`);
    lines.push(`[F-001${i}] Leaf ${i}. recorded:${RECENT}`);
  }
  lines.push(`[F-0008] Odd one. recorded:${RECENT} → SUPPORTS [F-0001] → CAUSES [F-0081] → ENABLES [F-0082]`);
  lines.push(`[F-0081] Odd leaf A. recorded:${RECENT}`);
  lines.push(`[F-0082] Odd leaf B. recorded:${RECENT}`);
  writeKnowledge(root, { 'topics/a.md': lines.join('\n') + '\n' });
  writeRegistry(root, extra.types);
}

test('sekaLite: dominant signature found; anomaly flagged below threshold', () => {
  const root = fixtureRoot();
  try {
    sekaFixture(root);
    const { anomalies, skipped } = sekaLite({ root });
    // CAUSES + ENABLES (1 edge each) are legitimately skipped; SUPPORTS/CONTEXT are scored
    assert.deepEqual(skipped.map((s) => s.type).sort(), ['CAUSES', 'ENABLES']);
    assert.ok(skipped.every((s) => s.reason === 'under-5-edges'));
    assert.equal(anomalies.length, 1);
    const a = anomalies[0];
    assert.equal(a.edge.from, 'F-0008');
    assert.equal(a.edge.type, 'SUPPORTS');
    assert.deepEqual(a.dominant_signature, ['CONTEXT', 'SUPPORTS']);
    assert.ok(a.jaccard < JACCARD_THRESHOLD);
    assert.ok(a.support >= 5);
  } finally { clean(root); }
});

test('sekaLite: support gate skips heterogeneous types (M3)', () => {
  const root = fixtureRoot();
  try {
    // 6 CONTEXT edges, each with a UNIQUE context -> no dominant signature reaches support
    const lines = [];
    const ctx = ['CAUSES', 'SUPPORTS', 'REFINES', 'ENABLES', 'EXTENDS', 'UPDATES'];
    for (let i = 1; i <= 6; i++) {
      lines.push(`[F-00${10 + i}] C${i}. recorded:${RECENT} → CONTEXT [F-01${10 + i}] → ${ctx[i - 1]} [F-01${10 + i}]`);
      lines.push(`[F-01${10 + i}] T${i}. recorded:${RECENT}`);
    }
    writeKnowledge(root, { 'topics/a.md': lines.join('\n') + '\n' });
    writeRegistry(root);
    const { anomalies, skipped } = sekaLite({ root });
    assert.equal(anomalies.length, 0);
    const ctxSkip = skipped.find((s) => s.type === 'CONTEXT');
    assert.ok(ctxSkip && ctxSkip.reason === 'no-dominant-support');
  } finally { clean(root); }
});

test('sekaLite: under-5-edge type skipped; non-canonical types never parsed', () => {
  const root = fixtureRoot();
  try {
    writeKnowledge(root, {
      'topics/a.md': [
        `[F-0001] A. recorded:${RECENT} → SUPPORTS [F-0002] → WEIRDREL [F-0002]`,
        `[F-0002] B. recorded:${RECENT}`,
      ].join('\n') + '\n',
    });
    writeRegistry(root);
    const { edges } = parseMesh({ root });
    assert.ok(edges.some((e) => e.type === 'WEIRDREL')); // parsed from text...
    const { skipped } = sekaLite({ root });             // ...but never scored
    assert.ok(skipped.some((s) => s.type === 'SUPPORTS' && s.reason === 'under-5-edges'));
    assert.ok(!skipped.some((s) => s.type === 'WEIRDREL'));
  } finally { clean(root); }
});

test('sekaLite: SEKA_NEW_DAYS window honored', () => {
  const root = fixtureRoot();
  try {
    const lines = [`[F-0001] Hub. recorded:${RECENT}`];
    for (let i = 2; i <= 7; i++) {
      lines.push(`[F-00${10 + i}] Spoke. recorded:${RECENT} → SUPPORTS [F-0001] → CONTEXT [F-00${20 + i}]`);
      lines.push(`[F-00${20 + i}] Leaf. recorded:${RECENT}`);
    }
    lines.push(`[F-0090] Old odd one. recorded:${OLD} → SUPPORTS [F-0001] → CAUSES [F-0091]`);
    lines.push(`[F-0091] Old leaf. recorded:${OLD}`);
    writeKnowledge(root, { 'topics/a.md': lines.join('\n') + '\n' });
    writeRegistry(root);
    const { anomalies, newEdges } = sekaLite({ root });
    assert.equal(anomalies.length, 0); // the only odd edge is too old
    assert.ok(newEdges.every((e) => e.ageDays <= SEKA_NEW_DAYS));
  } finally { clean(root); }
});

test('jaccard: both empty -> 1; contextSignature excludes self', () => {
  assert.equal(jaccard([], []), 1);
  assert.equal(jaccard(['A'], ['A', 'B']), 0.5);
  const e = { from: 'F-0001', type: 'SUPPORTS', to: 'F-0002' };
  const edges = [e, { from: 'F-0001', type: 'CONTEXT', to: 'F-0003' }];
  assert.deepEqual(contextSignature(e, edges), ['CONTEXT']);
});

// ---------- 7. E2 + fail-closed ----------
test('E2: knowledge/ and demand store byte-identical after --anomalies', () => {
  const root = fixtureRoot();
  try {
    sekaFixture(root);
    writeDemands(root, [makeDemand('D-0001', { ev: ['F-0008'] })]);
    writeGravity(root, { 'F-0008': 0.3 });
    const beforeK = readFileSync(join(root, 'knowledge', 'topics', 'a.md'), 'utf8');
    const beforeD = readFileSync(join(root, 'core', 'demands.jsonl'), 'utf8');
    const r = runSurpriseV2(root, { json: false, score: false, anomalies: true, limit: 0, help: false });
    assert.equal(r.exitCode, EXIT_OK);
    assert.equal(readFileSync(join(root, 'knowledge', 'topics', 'a.md'), 'utf8'), beforeK);
    assert.equal(readFileSync(join(root, 'core', 'demands.jsonl'), 'utf8'), beforeD);
    assert.equal(r.output.anomalies, 1);
    assert.equal(r.output.proposals_staged, 1);
    const names = readdirSync(join(root, PROPOSALS_DIR));
    assert.deepEqual(names, ['SEKA-F-0008-SUPPORTS-F-0001.md']);
    // re-run: idempotent, no dupes (M6)
    const r2 = runSurpriseV2(root, { json: false, score: false, anomalies: true, limit: 0, help: false });
    assert.equal(r2.output.proposals_staged, 0);
    assert.equal(r2.output.proposals_skipped, 1);
    assert.deepEqual(readdirSync(join(root, PROPOSALS_DIR)), names);
  } finally { clean(root); }
});

test('fail-closed: corrupt demands -> exit 2, zero writes', () => {
  const root = fixtureRoot();
  try {
    mkdirSync(join(root, 'core'), { recursive: true });
    writeFileSync(join(root, 'core', 'demands.jsonl'), 'not json\n');
    writeGravity(root, {});
    const r = runSurpriseV2(root, { json: false, score: false, anomalies: false, limit: 0, help: false });
    assert.equal(r.exitCode, EXIT_REFUSED);
    assert.equal(r.code, 'SURPRISE_STORE_CORRUPT');
    assert.ok(!existsSync(join(root, SCORES_FILE)));
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('fail-closed: missing gravity.json -> exit 2 (M5)', () => {
  const root = fixtureRoot();
  try {
    writeDemands(root, [makeDemand('D-0001', { ev: ['F-0001'] })]);
    const r = runSurpriseV2(root, { json: false, score: false, anomalies: false, limit: 0, help: false });
    assert.equal(r.exitCode, EXIT_REFUSED);
    assert.equal(r.code, 'SURPRISE_INPUT_CORRUPT');
    assert.ok(!existsSync(join(root, SCORES_FILE)));
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('fail-closed: schema-invalid graph.json -> exit 2; missing requirements.md -> degrade (M5)', () => {
  const root = fixtureRoot();
  try {
    writeDemands(root, [makeDemand('D-0001', { ev: ['F-0001'] })]);
    writeGravity(root, { 'F-0001': 0.4 });
    mkdirSync(join(root, 'portal'), { recursive: true });
    writeFileSync(join(root, 'portal', 'graph.json'), JSON.stringify({ nodes: [] })); // no edges array
    const bad = runSurpriseV2(root, { json: false, score: false, anomalies: false, limit: 0, help: false });
    assert.equal(bad.exitCode, EXIT_REFUSED);
    assert.equal(bad.code, 'SURPRISE_INPUT_CORRUPT');
    // now valid graph, missing heartbeat -> degrade, counted
    writeGraph(root, []);
    const hb = join(root, 'heartbeat-missing');
    process.env.BRAIN_HEARTBEAT_DIR = hb;
    const ok = runSurpriseV2(root, { json: false, score: false, anomalies: false, limit: 0, help: false });
    assert.equal(ok.exitCode, EXIT_OK);
    assert.ok(ok.output.rows[0].basis.sources_degraded.some((s) => s.startsWith('requirements.md:missing')));
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('fail-closed: corrupt relations-registry on --anomalies -> exit 2', () => {
  const root = fixtureRoot();
  try {
    writeKnowledge(root, { 'topics/a.md': '[F-0001] A. recorded:' + RECENT + '\n' });
    writeFileSync(join(root, 'relations-registry.json'), '{bad json');
    const r = runSurpriseV2(root, { json: false, score: false, anomalies: true, limit: 0, help: false });
    assert.equal(r.exitCode, EXIT_REFUSED);
    assert.equal(r.code, 'SURPRISE_INPUT_CORRUPT');
    assert.ok(!existsSync(join(root, ANOMALIES_FILE)));
  } finally { clean(root); }
});

// ---------- 8. scores sidecar ----------
test('readLatestScores: last row wins; corrupt row refuses', () => {
  const root = fixtureRoot();
  try {
    mkdirSync(join(root, '.brain'), { recursive: true });
    const p = join(root, SCORES_FILE);
    writeFileSync(p, JSON.stringify({ demand_id: 'D-0001', v2: '0.100' }) + '\n'
      + JSON.stringify({ demand_id: 'D-0001', v2: '0.200' }) + '\n');
    assert.equal(readLatestScores({ root }).get('D-0001').v2, '0.200');
    writeFileSync(p, 'bad row\n', { flag: 'a' });
    let code = null;
    try { readLatestScores({ root }); } catch (e) { code = e.code; }
    assert.equal(code, 'SURPRISE_INPUT_CORRUPT');
  } finally { clean(root); }
});

test('appendScores: append-only, returns count', () => {
  const root = fixtureRoot();
  try {
    assert.equal(appendScores({ root }, []), 0);
    assert.ok(!existsSync(join(root, SCORES_FILE)));
    assert.equal(appendScores({ root }, [{ demand_id: 'D-0001' }]), 1);
    assert.equal(readFileSync(join(root, SCORES_FILE), 'utf8').trim().split('\n').length, 1);
  } finally { clean(root); }
});

// ---------- 9. CLI ----------
test('parseArgs: flags and errors', () => {
  assert.deepEqual(parseArgs(['--json', '--score', '--limit', '3']),
    { json: true, score: true, anomalies: false, limit: 3, help: false });
  assert.ok(parseArgs(['--bogus']).error);
  assert.ok(parseArgs(['--limit', '-1']).error);
  assert.ok(parseArgs(['--limit', 'x']).error);
});

test('CLI: brain surprise-v2 --json shape; --limit respected; bad flag exits 1', () => {
  const root = fixtureRoot();
  try {
    writeDemands(root, [makeDemand('D-0001', { ev: ['F-0001'] }), makeDemand('D-0002', { ev: ['F-0002'] })]);
    writeGravity(root, { 'F-0001': 0.7, 'F-0002': 0.3 });
    writeHeartbeat(root, '');
    writeGraph(root, []);
    writeKnowledge(root, { 'topics/a.md': '[F-0001] A. recorded:2026-10-10\n[F-0002] B. recorded:2026-10-10\n' });
    const env = { ...process.env, BRAIN_ROOT: root, BRAIN_HEARTBEAT_DIR: join(root, 'heartbeat') };
    const out = execFileSync('node', [join(REPO, 'scripts', 'brain.mjs'), 'surprise-v2', '--json', '--limit', '1'], { env, encoding: 'utf8' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok ?? true, true);
    assert.equal(parsed.rows.length, 1);
    assert.ok(parsed.rows[0].legacy && parsed.rows[0].v2 && parsed.rows[0].components);
    let threw = false;
    try { execFileSync('node', [join(REPO, 'scripts', 'brain.mjs'), 'surprise-v2', '--bogus'], { env, encoding: 'utf8', stdio: 'pipe' }); }
    catch (e) { threw = true; assert.equal(e.status, 1); }
    assert.ok(threw);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('renderText: human table carries both scores', () => {
  const t = renderText({
    scored: 1, anomalies: 0, degraded: [],
    rows: [{ demand_id: 'D-0001', legacy: '0.700', v2: '0.500', components: { severity: '0.000', centrality: '1.000', novelty: '0.500' }, seka_anomaly: false }],
  }, {});
  assert.ok(t.includes('D-0001') && t.includes('legacy=0.700') && t.includes('v2=0.500'));
  assert.ok(renderJson({ a: 1 }).includes('"a": 1'));
});

// ---------- 10. core-think integration ----------
test('core-think: flag off -> no surprise_* keys; flag on annotates, sort unchanged (A9/A10)', () => {
  const root = fixtureRoot();
  try {
    writeKnowledge(root, { 'topics/f.md': '[F-0001] Fixture fact. recorded:2026-10-10\n' });
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({ weights: { 'F-0001': 0.9 } }));
    mkdirSync(join(root, 'hooks', 'state', 'dream-brain-heartbeat'), { recursive: true });
    writeFileSync(join(root, 'hooks', 'state', 'dream-brain-heartbeat', 'echo-latest.json'),
      JSON.stringify({ contradictions: [], ripple: [{ id: 'F-0001' }], dangling: [] }));
    const runThink = (envExtra) => {
      execFileSync('node', [join(REPO, 'scripts', 'core-think.mjs')], {
        env: { ...process.env, BRAIN_ROOT: root, HOME: root, BRAIN_HEARTBEAT_DIR: join(root, 'hb-missing'), ...envExtra },
        stdio: 'pipe',
      });
      return JSON.parse(readFileSync(join(root, '.brain', 'core-state.json'), 'utf8')).focus;
    };
    const off = runThink({});
    assert.equal(off.length, 1);
    assert.equal(off[0].fid, 'F-0001');
    assert.ok(!('surprise_v2' in off[0]) && !('surprise_legacy' in off[0]));
    const onNoScores = runThink({ SURPRISE_V2_ENABLED: '1' });
    assert.deepEqual(onNoScores, off); // flag on, no sidecars -> identical (A10 degrade)
    // plant a score row whose demand ev references the focus fid
    const row = {
      at: '2026-10-19T11:00:00Z', demand_id: 'D-0001', legacy: '0.900', v2: '0.750',
      components: { severity: '0.500', centrality: '1.000', novelty: '0.250' },
      seka_anomaly: false, basis: { ev: ['F-0001'], ev_missing: [], sources_degraded: [] },
    };
    writeFileSync(join(root, SCORES_FILE), JSON.stringify(row) + '\n');
    const onTagged = runThink({ SURPRISE_V2_ENABLED: '1' });
    assert.equal(onTagged[0].surprise_v2, '0.750');
    assert.equal(onTagged[0].surprise_legacy, '0.900');
    assert.deepEqual(onTagged[0].surprise_components, row.components);
    const { surprise_v2, surprise_legacy, surprise_components, ...rest } = onTagged[0];
    assert.deepEqual(rest, off[0]); // sort + rest identical
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('surpriseV2Enabled: env override or POLICY', () => {
  delete process.env.SURPRISE_V2_ENABLED;
  assert.equal(surpriseV2Enabled(), false); // POLICY default false
  process.env.SURPRISE_V2_ENABLED = '1';
  assert.equal(surpriseV2Enabled(), true);
  delete process.env.SURPRISE_V2_ENABLED;
});

// ---------- 11. seeded benchmark (Phase-2 gate harness, A3) ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('seeded benchmark: v2 top-5 catch rate >= legacy top-5 catch rate', () => {
  const root = fixtureRoot();
  try {
    const rand = mulberry32(42); // fixed seed: planted blind to the formula (A3)
    const N = 20, CONTRADICTED = new Set();
    // facts: 6 contradicted (LOW gravity), 14 clean (HIGH gravity) -> legacy is blind to the signal
    const factIds = Array.from({ length: N }, (_, i) => `F-${String(9001 + i).padStart(4, '0')}`);
    while (CONTRADICTED.size < 6) CONTRADICTED.add(factIds[Math.floor(rand() * N)]);
    const weights = {};
    for (const id of factIds) weights[id] = CONTRADICTED.has(id) ? 0.11 + rand() * 0.05 : 0.75 + rand() * 0.2;
    writeGravity(root, weights);
    // demands: one per fact
    writeDemands(root, factIds.map((id, i) => makeDemand(`D-${String(100 + i).padStart(4, '0')}`, { ev: [id] })));
    // knowledge: chain the facts with SUPPORTS + CONTEXT (dominant pattern);
    // 4 spokes get extra odd context (ENABLES/REFINES/UPDATES) -> genuine
    // SEKA-lite anomalies on the SUPPORTS type (Jaccard 0.4 < 0.5).
    const cleanFacts = factIds.filter((id) => !CONTRADICTED.has(id));
    const anomSpokes = new Set();
    while (anomSpokes.size < 4) anomSpokes.add(cleanFacts[Math.floor(rand() * cleanFacts.length)]);
    const lines = [];
    factIds.forEach((id, i) => {
      let line = `[${id}] Seeded fact ${i}. recorded:${RECENT}`;
      if (i > 0) line += ` → SUPPORTS [${factIds[i - 1]}] → CONTEXT [${factIds[i - 1]}]`;
      if (anomSpokes.has(id)) line += ` → ENABLES [${factIds[0]}] → REFINES [${factIds[0]}] → UPDATES [${factIds[0]}]`;
      lines.push(line);
    });
    writeKnowledge(root, { 'topics/seed.md': lines.join('\n') + '\n' });
    writeRegistry(root);
    // contradictions: UNACCEPTABLE lines for the 6 contradicted facts
    writeHeartbeat(root, [...CONTRADICTED].map((id) => `UNACCEPTABLE ${id}`).join('\n') + '\n');
    writeGraph(root, []);
    const { candidates } = scoreDemands({ root });
    assert.equal(candidates.length, N);
    const top5Legacy = [...candidates].sort((a, b) => parseFloat(b.legacy) - parseFloat(a.legacy)).slice(0, 5);
    const top5V2 = [...candidates].sort((a, b) => parseFloat(b.v2) - parseFloat(a.v2)).slice(0, 5);
    const hit = (rows) => rows.filter((r) => r.basis.ev.some((id) => CONTRADICTED.has(id))).length;
    const legacyCatch = hit(top5Legacy), v2Catch = hit(top5V2);
    assert.ok(v2Catch >= legacyCatch, `v2 catch ${v2Catch} < legacy catch ${legacyCatch}`);
    assert.ok(v2Catch > 0, 'v2 must catch at least one planted contradiction');
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

// ---------- --ev wiring: normEv (page-path pointers) ----------
const { normEv } = await import('../scripts/surprise-v2.mjs');

function evFixture(root, demands, weights = { 'F-0001': 0.8 }) {
  writeDemands(root, demands);
  writeGravity(root, weights);
  writeHeartbeat(root, '');
  writeGraph(root, []);
  writeKnowledge(root, { 'topics/a.md': '[F-0001] A. recorded:2026-10-10\n' });
}

test('normEv: extracts bounded F-ids; paths without one contribute nothing; ordered + deduped', () => {
  assert.deepEqual(normEv(['people/x.md#F-0001']), ['F-0001']);
  assert.deepEqual(normEv(['notes/SELF-1.md']), []);
  assert.deepEqual(normEv(['people/F-12x.md', 'xF-0001', 'SELF-1']), ['F-12']);
  assert.deepEqual(normEv(['F-0002', 'a.md#F-0001', 'F-0002']), ['F-0002', 'F-0001']);
  assert.deepEqual(normEv(undefined), []);
  assert.deepEqual(normEv([]), []);
});

test('scoreDemands: path-form ev scores with the F-id gravity weight; basis keeps ev verbatim + ev_ids', () => {
  const root = fixtureRoot();
  try {
    evFixture(root, [makeDemand('D-0001', { ev: ['people/x.md#F-0001'] }), makeDemand('D-0002', { ev: ['notes/SELF-1.md'] }), makeDemand('D-0003')]);
    const { candidates } = scoreDemands({ root });
    const by = (id) => candidates.find((r) => r.demand_id === id);
    assert.equal(by('D-0001').legacy, '0.800');
    assert.deepEqual(by('D-0001').basis.ev, ['people/x.md#F-0001']);
    assert.deepEqual(by('D-0001').basis.ev_ids, ['F-0001']);
    assert.deepEqual(by('D-0001').basis.ev_missing, []);
    // no F-id in a page path: floor score, ids [], never "missing"
    assert.equal(by('D-0002').legacy, '0.100');
    assert.deepEqual(by('D-0002').basis.ev, ['notes/SELF-1.md']);
    assert.deepEqual(by('D-0002').basis.ev_ids, []);
    assert.deepEqual(by('D-0002').basis.ev_missing, []);
    // ev=[] unchanged
    assert.equal(by('D-0003').legacy, '0.100');
    assert.equal(by('D-0003').v2, '0.000');
    assert.deepEqual(by('D-0003').basis.ev_ids, []);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('scoreDemands: ev_missing computed on normalized ids', () => {
  const root = fixtureRoot();
  try {
    evFixture(root, [makeDemand('D-0001', { ev: ['people/x.md#F-0099', 'F-0001'] })]);
    const { candidates } = scoreDemands({ root });
    assert.deepEqual(candidates[0].basis.ev_ids, ['F-0099', 'F-0001']);
    assert.deepEqual(candidates[0].basis.ev_missing, ['F-0099']);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('novelty: bare and path-form ev on the same F-id overlap (both sides normalized)', () => {
  const d1 = makeDemand('D-0001', { ev: ['F-0001'] });
  const d2 = makeDemand('D-0002', { ev: ['people/x.md#F-0001'] });
  assert.equal(noveltyRaw(d1, [d1, d2]), 0.5);
  assert.equal(noveltyRaw(d2, [d1, d2]), 0.5);
  const root = fixtureRoot();
  try {
    evFixture(root, [d1, d2, makeDemand('D-0003', { ev: ['F-0002'] })], { 'F-0001': 0.8, 'F-0002': 0.3 });
    const { candidates } = scoreDemands({ root });
    // raw novelty 0.5, 0.5, 1 -> min-max normalized 0, 0, 1
    assert.equal(candidates.find((r) => r.demand_id === 'D-0001').components.novelty, '0.000');
    assert.equal(candidates.find((r) => r.demand_id === 'D-0003').components.novelty, '1.000');
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('seka_anomaly: path-form demand flagged when its F-id is an anomaly source', () => {
  const root = fixtureRoot();
  try {
    sekaFixture(root);
    writeDemands(root, [makeDemand('D-0001', { ev: ['topics/a.md#F-0008'] }), makeDemand('D-0002', { ev: ['topics/a.md#F-0002'] })]);
    writeGravity(root, { 'F-0008': 0.5, 'F-0002': 0.5 });
    writeHeartbeat(root, '');
    writeGraph(root, []);
    const r = runSurpriseV2(root, { json: false, score: true, anomalies: true, limit: 0, help: false });
    assert.equal(r.exitCode, EXIT_OK);
    const flag = (id) => r.output.rows.find((x) => x.demand_id === id).seka_anomaly;
    assert.equal(flag('D-0001'), true);
    assert.equal(flag('D-0002'), false);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});

test('determinism: two demands sharing an F-id re-run byte-identical', () => {
  const root = fixtureRoot();
  try {
    evFixture(root, [makeDemand('D-0001', { ev: ['F-0001'] }), makeDemand('D-0002', { ev: ['people/x.md#F-0001', 'F-0001'] })]);
    const a = JSON.stringify(scoreDemands({ root }));
    const b = JSON.stringify(scoreDemands({ root }));
    assert.equal(a, b);
  } finally { clean(root); delete process.env.BRAIN_HEARTBEAT_DIR; }
});
