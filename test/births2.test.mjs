// Births 2 tests (Max, 2026-10-30): pending questions from the P5 funnel store
// (core/demand-questions.jsonl) project into a conversations domain —
// METADATA ONLY. Hard law (scripts/brain.mjs:1555): question/answer text is
// LOCAL-ONLY and must never reach portal/ or graph.json.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');
const fact = (n, text, status = 'active') => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status} | ${text} | src:test conf:observed key:k${n} ev:none`;
const row = (id, state, extra = {}) => JSON.stringify({
  id, question: `SECRET-QUESTION-TEXT-${id}`, answer: state === 'answered' ? 'SECRET-ANSWER-TEXT' : null,
  asked_to: 'max', priority: 'high', state, ttl_days: 30, created_at: '2026-10-30T00:00:00.000Z',
  answered_at: state === 'answered' ? '2026-10-30T01:00:00.000Z' : null,
  linked_demand_id: null, ev: 'test', class: 'internal', source: 'max', history: [],
  ...extra,
});

function fixture({ rows = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'b2-'));
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'), fact(1, 'a plain topic fact'));
  if (rows !== null) {
    mkdirSync(join(root, 'core'), { recursive: true });
    writeFileSync(join(root, 'core', 'demand-questions.jsonl'), rows.join('\n') + '\n');
  }
  return root;
}
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const graph = (root) => JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
const hasEdge = (g, s, t, type) => g.edges.some((e) => e.source === s && e.target === t && e.type === type);

describe('births 2: conversation domain projection', () => {
  test('queued and asked questions are born as metadata-only nodes', () => {
    const root = fixture({ rows: [row('Q-0001', 'queued'), row('Q-0002', 'asked'), row('Q-0003', 'answered')] });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const q1 = g.nodes.find((n) => n.id === 'question-Q-0001');
    const q2 = g.nodes.find((n) => n.id === 'question-Q-0002');
    assert.ok(q1 && q2, 'pending question nodes exist');
    assert.equal(q1.domain, 'conversations');
    assert.equal(g.nodes.some((n) => n.id === 'question-Q-0003'), false, 'answered questions do not project');
    assert.match(JSON.stringify(q1), /queued/);
    assert.match(JSON.stringify(q1), /high/);
  });

  test('question and answer TEXT never reaches graph.json (local-only law)', () => {
    const root = fixture({ rows: [row('Q-0001', 'queued'), row('Q-0003', 'answered')] });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const raw = readFileSync(join(root, 'portal', 'graph.json'), 'utf8');
    assert.doesNotMatch(raw, /SECRET-QUESTION-TEXT/);
    assert.doesNotMatch(raw, /SECRET-ANSWER-TEXT/);
  });

  test('conversations hub is synthesized and wired like other domains', () => {
    const root = fixture({ rows: [row('Q-0001', 'queued')] });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.ok(g.nodes.find((n) => n.id === 'domain-conversations'), 'hub exists');
    assert.ok(hasEdge(g, 'core', 'domain-conversations', 'DOMAIN'));
    assert.ok(hasEdge(g, 'question-Q-0001', 'domain-conversations', 'DOMAIN'));
  });

  test('answered-only store and missing store both yield no hub', () => {
    const rootA = fixture({ rows: [row('Q-0003', 'answered')] });
    assert.equal(build(rootA).status, 0);
    assert.equal(graph(rootA).nodes.some((n) => n.domain === 'conversations'), false);
    const rootB = fixture({ rows: null });
    assert.equal(build(rootB).status, 0);
    assert.equal(graph(rootB).nodes.some((n) => n.domain === 'conversations'), false);
  });

  test('linked_demand_id (D-NNNN) never invents an edge: demands do not project', () => {
    const root = fixture({ rows: [row('Q-0002', 'asked', { linked_demand_id: 'D-0001' })] });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.ok(g.nodes.find((n) => n.id === 'question-Q-0002'), 'question node still born');
    assert.equal(g.edges.some((e) => e.source === 'question-Q-0002' && e.type === 'CONTEXT'), false, 'no edge to an unprojected demand');
  });

  test('malformed store lines are skipped, never a build failure', () => {
    const root = fixture({ rows: ['{not json', row('Q-0001', 'queued'), ''] });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(graph(root).nodes.find((n) => n.id === 'question-Q-0001'));
  });
});
