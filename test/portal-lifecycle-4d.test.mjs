// Tests for Phase 4D portal render hooks (v2 Part D §4D).
// build-graph.mjs emits per-fact `node` + top-level `lifecycle`; universe.js
// dims dormant/merged host nodes and shows a merged redirect in the panel.
// node --test test/portal-lifecycle-4d.test.mjs — node builtins only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodeHeader, lifecycleEntries } from '../scripts/build-graph.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');
const PORTAL = join(REPO, 'portal');
const fact = (n, text, status = 'active') => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status} | ${text} | src:test conf:observed key:k${n} ev:none`;
const page = (id, kind, state, facts) => `---\nid: ${id}\nkind: ${kind}\nstate: ${state}\n---\n${facts.join('\n')}\n`;
const fixture = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'p4d-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
};
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const graph = (root) => JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));

describe('nodeHeader', () => {
  test('explicit id/kind/state are read', () => {
    assert.deepEqual(
      nodeHeader(page('person-x', 'person', 'merged', []), 'people', 'x.md'),
      { node: 'person-x', kind: 'person', state: 'merged' },
    );
  });
  test('defaults: filename stem, folder kind, active state', () => {
    assert.deepEqual(
      nodeHeader('# no frontmatter\n' + fact(1, 'x'), 'topics', 'hello.md'),
      { node: 'hello', kind: 'topic', state: 'active' },
    );
  });
  test('unknown state values fall back to active (fail-soft)', () => {
    assert.equal(nodeHeader(page('n', 'topic', 'dangling', []), 'topics', 'n.md').state, 'active');
  });
  test('malformed frontmatter never throws', () => {
    assert.doesNotThrow(() => nodeHeader('---\nunterminated', 'topics', 'n.md'));
  });
});

describe('lifecycleEntries', () => {
  test('merged entry carries state and redirectsTo', () => {
    const [e] = lifecycleEntries(
      [{ node: 'person-x', kind: 'person', state: 'merged' }],
      [{ source: 'person-x', target: 'person-y' }],
    );
    assert.deepEqual(e, { node: 'person-x', kind: 'person', state: 'merged', redirectsTo: 'person-y' });
  });
  test('F3: person dormancy is redacted from the public entry', () => {
    const [e] = lifecycleEntries([{ node: 'person-x', kind: 'person', state: 'dormant' }], []);
    assert.deepEqual(e, { node: 'person-x', kind: 'person' });
    assert.ok(!('state' in e), 'no state key at all for dormant person nodes');
  });
  test('non-person dormancy is published', () => {
    const [e] = lifecycleEntries([{ node: 'topic-x', kind: 'topic', state: 'dormant' }], []);
    assert.equal(e.state, 'dormant');
  });
  test('active entries carry no state key', () => {
    const [e] = lifecycleEntries([{ node: 'topic-x', kind: 'topic', state: 'active' }], []);
    assert.ok(!('state' in e));
  });
});

describe('build-graph lifecycle emission', () => {
  const files = () => ({
    'knowledge/people/dev.md': page('person-dev', 'person', 'merged', [fact(1, 'Dev fact text alpha')]),
    'knowledge/topics/plan.md': page('topic-plan', 'topic', 'active', [fact(2, 'Plan fact text beta')]),
    'core/aliases.jsonl': JSON.stringify({ source: 'person-dev', target: 'person-dotm' }) + '\n',
  });
  test('facts live inside their host thing; lifecycle lists both pages', () => {
    const root = fixture(files());
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.ok(g.nodes.find((n) => n.id === 'person-dev').facts.some((f) => f.id === 'F-0001'), 'F-0001 lives inside the person-dev thing');
    assert.ok(g.nodes.find((n) => n.id === 'topic-plan').facts.some((f) => f.id === 'F-0002'), 'F-0002 lives inside the topic-plan thing');
    assert.deepEqual(g.lifecycle, [
      { node: 'person-dev', kind: 'person', state: 'merged', redirectsTo: 'person-dotm' },
      { node: 'topic-plan', kind: 'topic' },
    ]);
  });
  test('missing alias table builds fine with no redirects', () => {
    const f = files(); delete f['core/aliases.jsonl'];
    const root = fixture(f);
    assert.equal(build(root).status, 0);
    const e = graph(root).lifecycle.find((x) => x.node === 'person-dev');
    assert.ok(!('redirectsTo' in e));
  });
  test('lifecycle carries ids/kinds/states only — never fact text', () => {
    const root = fixture(files());
    assert.equal(build(root).status, 0);
    const lc = JSON.stringify(graph(root).lifecycle);
    assert.ok(!lc.includes('Dev fact text alpha'), 'fact text leaked into lifecycle');
    assert.ok(!lc.includes('Plan fact text beta'), 'fact text leaked into lifecycle');
  });
  test('stdout line reports the lifecycle count', () => {
    const root = fixture(files());
    const r = build(root);
    assert.match(r.stdout, /^graph: \d+ nodes, \d+ edges, 2 lifecycle, \d+ core facts -> portal\/graph\.json/);
  });
});

describe('universe.js hooks (static)', () => {
  const src = readFileSync(join(PORTAL, 'universe.js'), 'utf8');
  test('all three dim sites include the lifecycle dim', () => {
    const hits = [...src.matchAll(/\(n\.status === 'superseded' \|\| n\.life \? 0\.35 : 1\)/g)];
    assert.equal(hits.length, 3, `expected 3 dim sites, found ${hits.length}`);
  });
  test('prepare carries node id and resolves life/redirectsTo from data.lifecycle', () => {
    assert.ok(src.includes("node: String(n.node || '')"), 'host node id carried');
    assert.ok(src.includes("lc.state === 'dormant' || lc.state === 'merged'"), 'life resolved');
    assert.ok(src.includes('node.redirectsTo = lc && lc.redirectsTo'), 'redirect resolved');
  });
  test('detail panel shows a read-only merged redirect line', () => {
    assert.ok(src.includes("h('p', 'u-muted', 'This node was merged into ' + node.redirectsTo + '.')"));
  });
  test('no fact text or dormancy inference rendered for people nodes', () => {
    // The dim is keyed on lifecycle state only; no new visible text beyond the redirect line.
    assert.ok(!src.includes('dormant people'), 'no people-dormancy copy in the portal');
  });
});
