// Counts canonicalisation tests (Max, 2026-10-30): ONE canonical census,
// every reader agrees. Fixture brain with known statuses; census module,
// brain status, build-graph's split and the emitted census.json must all
// report the SAME numbers.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { census, graphCensus, countsAsActive, liveFacts } from '../scripts/counts.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');
const BRAIN = join(REPO, 'scripts', 'brain.mjs');
const fact = (n, text, status = 'active') => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status} | ${text} | src:test conf:observed key:k${n} ev:none`;

// Fixture census, by construction:
// topics/a.md: 3 active + 1 contested + 1 superseded + 2 dormant = 7 facts
// people/b.md: 2 active + 1 superseded = 3 facts
// TOTAL 10 facts: active 5, contested 1, superseded 2, dormant 2; countsAsActive = 6.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cnt-'));
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'people'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'), [
    fact(1, 'one'), fact(2, 'two'), fact(3, 'three'),
    fact(4, 'four', 'contested'), fact(5, 'five', 'superseded') + ' superseded_by:F-0001',
    fact(6, 'six', 'dormant'), fact(7, 'seven', 'dormant'),
  ].join('\n'));
  writeFileSync(join(root, 'knowledge', 'people', 'b.md'), [
    fact(8, 'eight'), fact(9, 'nine'), fact(10, 'ten', 'superseded') + ' superseded_by:F-0008',
  ].join('\n'));
  return root;
}
const run = (cmd, args, root) => spawnSync('node', [cmd, ...args], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });

describe('canonical census', () => {
  test('countsAsActive is THE predicate: active and contested only', () => {
    assert.equal(countsAsActive('active'), true);
    assert.equal(countsAsActive('contested'), true);
    assert.equal(countsAsActive('superseded'), false);
    assert.equal(countsAsActive('dormant'), false);
  });

  test('census counts every status exactly, per domain and in total', () => {
    const c = census(fixture());
    assert.deepEqual(c.facts, { total: 10, active: 5, contested: 1, superseded: 2, dormant: 2, live: 6 });
    assert.equal(c.byDomain.topics.total, 7);
    assert.equal(c.byDomain.topics.dormant, 2);
    assert.equal(c.byDomain.people.superseded, 1);
    assert.equal(c.pages, 2);
  });

  test('brain status --json agrees with the census', () => {
    const root = fixture();
    const r = run(BRAIN, ['status', '--json'], root);
    assert.equal(r.status, 0, r.stderr);
    const s = JSON.parse(r.stdout);
    const sum = (k) => s.pages.reduce((a, p) => a + p[k], 0);
    const c = census(root);
    assert.equal(sum('active'), c.facts.live, 'status active == census live (active+contested)');
    assert.equal(sum('dormant'), c.facts.dormant);
    assert.equal(sum('total'), c.facts.total);
  });

  test('build-graph emits portal/census.json identical to the census', () => {
    const root = fixture();
    const r = run(BUILDER, [], root);
    assert.equal(r.status, 0, r.stderr);
    const cj = join(root, 'portal', 'census.json');
    assert.ok(existsSync(cj), 'census.json written next to graph.json');
    const emitted = JSON.parse(readFileSync(cj, 'utf8'));
    assert.deepEqual(emitted.facts, census(root).facts);
    const g = JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
    assert.equal(emitted.graph.nodes, g.nodes.length);
    assert.equal(emitted.graph.edges, g.edges.length);
  });

  test('census reports byPage and the library domain; core facts.jsonl is out of scope', () => {
    const root = fixture();
    mkdirSync(join(root, 'knowledge', 'library'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'library', 'c.md'), fact(11, 'library fact'));
    mkdirSync(join(root, 'core'), { recursive: true });
    writeFileSync(join(root, 'core', 'facts.jsonl'), '{"id":"C-0001","text":"core row, not an F-fact"}\n');
    const c = census(root);
    assert.equal(c.facts.total, 11, 'core C-rows never counted as facts');
    assert.equal(c.byDomain.library.total, 1);
    assert.equal(c.byPage['topics/a.md'].dormant, 2);
    assert.equal(c.byPage['people/b.md'].live, 2);
  });

  test('duplicate ids: census counts records, graph counts unique nodes (pinned semantics)', () => {
    const root = fixture();
    const p = join(root, 'knowledge', 'topics', 'a.md');
    writeFileSync(p, readFileSync(p, 'utf8') + '\n' + fact(6, 'six again, duplicate id', 'contested'));
    const c = census(root);
    assert.equal(c.facts.total, 11, 'the duplicate line is a record and counts');
    assert.equal(c.facts.contested, 2);
    const r = run(BUILDER, [], root);
    assert.equal(r.status, 0, r.stderr);
    const g = JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
    assert.equal(graphCensus(g).factsAsNodes, c.facts.live - 1, 'graph dedupes the id: exactly one less');
  });

  test('liveFacts: census wins only when its hash matches the served graph', () => {
    const g = { nodes: [{ id: 'F-0001' }, { id: 'F-0002' }, { id: 'core' }], edges: [] };
    const good = { generatedFrom: 'HASH1', facts: { live: 42 } };
    assert.deepEqual(liveFacts({ censusJson: good, graphJson: g, graphHash: 'HASH1' }), { facts: 42, source: 'census' });
    assert.deepEqual(liveFacts({ censusJson: good, graphJson: g, graphHash: 'OTHER' }), { facts: 2, source: 'graph' });
    assert.deepEqual(liveFacts({ censusJson: null, graphJson: g, graphHash: 'HASH1' }), { facts: 2, source: 'graph' });
    assert.deepEqual(liveFacts({ censusJson: null, graphJson: null, graphHash: 'HASH1' }), { facts: null, source: 'none' });
    assert.deepEqual(liveFacts({ censusJson: { facts: { live: 9 } }, graphJson: g, graphHash: 'HASH1' }), { facts: 2, source: 'graph' }, 'old-format census.json (no generatedFrom) falls back');
  });

  test('graphCensus: facts-as-nodes equals the live census (contested stays, superseded/dormant excluded)', () => {
    const root = fixture();
    const r = run(BUILDER, [], root);
    assert.equal(r.status, 0, r.stderr);
    const g = JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
    const gc = graphCensus(g);
    assert.equal(gc.factsAsNodes, census(root).facts.live);
    assert.equal(gc.nodes, g.nodes.length);
    assert.equal(gc.hubs >= 2, true, 'topics + people hubs counted');
  });
});

describe('stub-aware counts', () => {
  test('backend census counts the stub live; graphCensus face count excludes exactly the stub', () => {
    const root = mkdtempSync(join(tmpdir(), 'cnt-stub-'));
    mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'topics', 'a.md'), [
      fact(1, 'one'),
      fact(2, 'Moved: one now lives elsewhere (canonical F-0001). This page keeps only the link.'),
      fact(3, 'three', 'dormant'),
    ].join('\n'));
    const c = census(root);
    assert.equal(c.facts.total, 3);
    assert.equal(c.facts.active, 2);
    assert.equal(c.facts.dormant, 1);
    assert.equal(c.facts.live, 2, 'stub is status:active, so the backend census still counts it live');
    const r = run(BUILDER, [], root);
    assert.equal(r.status, 0, r.stderr);
    const g = JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
    const gc = graphCensus(g);
    assert.equal(gc.factsAsNodes, 1, 'only the real content fact is a face node');
    assert.equal(gc.nodes, g.nodes.length);
    assert.equal(c.facts.live - gc.factsAsNodes, 1, 'the delta is exactly the one stub');
  });
});
