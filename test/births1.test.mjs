// Births 1 tests (Max, 2026-10-30): the skills registry and the dictionaries
// project into the graph as real nodes — skills domain + library dict nodes.
// Fixture pattern follows test/build-graph.test.mjs (BRAIN_ROOT throwaway brains).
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
const REGISTRY = [
  '# Skills Registry',
  '',
  '| Skill | Tier | Cost | Owner | Last run | What it does |',
  '|---|---|---|---|---|---|',
  '| `alpha-skill` | 0 | free | max | never | Does alpha things. |',
  '| `beta-skill` | 2 | api | max | never | Does beta things. |',
  '',
  '## Detail',
  '',
  '### `alpha-skill` (alpha-skill.md)',
].join('\n');
const DICT = ['# Test Dictionary', '', '## Term One', 'definition one', '', '## Term Two', 'definition two', '', '## Term Three', 'definition three'].join('\n');

function fixture({ registry = REGISTRY, dict = DICT, facts = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'b1-'));
  if (facts) {
    mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'topics', 'a.md'), fact(1, 'a plain topic fact'));
  }
  if (registry !== null) {
    mkdirSync(join(root, 'skills'), { recursive: true });
    writeFileSync(join(root, 'skills', 'REGISTRY.md'), registry);
  }
  if (dict !== null) {
    mkdirSync(join(root, 'knowledge', 'library', 'dictionaries'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'library', 'dictionaries', 'test-dict.md'), dict);
  }
  return root;
}
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const graph = (root) => JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
const hasEdge = (g, s, t, type) => g.edges.some((e) => e.source === s && e.target === t && e.type === type);

describe('births 1: skills + dictionary projection', () => {
  test('skill nodes are born from the registry with labels and details', () => {
    const root = fixture();
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const a = g.nodes.find((n) => n.id === 'skill-alpha-skill');
    const b = g.nodes.find((n) => n.id === 'skill-beta-skill');
    assert.ok(a, 'skill-alpha-skill node exists');
    assert.ok(b, 'skill-beta-skill node exists');
    assert.equal(a.domain, 'skills');
    assert.equal(b.domain, 'skills');
    assert.match(a.label, /alpha-skill/);
    assert.match(JSON.stringify(a), /Does alpha things/);
    assert.match(JSON.stringify(b), /Tier 2/);
  });

  test('skills hub is synthesized and wired like other domains', () => {
    const root = fixture();
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const hub = g.nodes.find((n) => n.id === 'domain-skills');
    assert.ok(hub, 'domain-skills hub exists');
    assert.ok(hasEdge(g, 'core', 'domain-skills', 'DOMAIN'), 'core -> skills hub');
    assert.ok(hasEdge(g, 'skill-alpha-skill', 'domain-skills', 'DOMAIN'), 'skill -> hub');
    assert.ok(hasEdge(g, 'skill-beta-skill', 'domain-skills', 'DOMAIN'), 'skill -> hub');
  });

  test('dictionary node is born in library with a live term count, no definitions', () => {
    const root = fixture();
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const d = g.nodes.find((n) => n.id === 'dict-test-dict');
    assert.ok(d, 'dict-test-dict node exists');
    assert.equal(d.domain, 'library');
    assert.match(JSON.stringify(d), /3 terms/);
    assert.doesNotMatch(JSON.stringify(g), /definition one/, 'term definitions never enter the graph');
    assert.ok(hasEdge(g, 'dict-test-dict', 'domain-library', 'DOMAIN'), 'dict -> library hub');
  });

  test('missing registry yields no skills nodes and no empty skills hub', () => {
    const root = fixture({ registry: null });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.equal(g.nodes.some((n) => n.domain === 'skills'), false);
    assert.equal(g.nodes.some((n) => n.id === 'domain-skills'), false);
  });

  test('header-only registry yields zero skills and no hub', () => {
    const root = fixture({ registry: ['# Skills Registry', '', '| Skill | Tier | Cost | Owner | Last run | What it does |', '|---|---|---|---|---|---|'].join('\n') });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.equal(g.nodes.some((n) => n.domain === 'skills'), false);
    assert.equal(g.nodes.some((n) => n.id === 'domain-skills'), false);
  });

  test('a pipe inside the What-it-does cell does not shift the row', () => {
    const reg = ['# Skills Registry', '', '| Skill | Tier | Cost | Owner | Last run | What it does |', '|---|---|---|---|---|---|', '| `pipe-skill` | 1 | free | max | never | Reads a | b and merges. |'].join('\n');
    const root = fixture({ registry: reg });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const n = g.nodes.find((x) => x.id === 'skill-pipe-skill');
    assert.ok(n, 'pipe-skill node exists');
    assert.match(JSON.stringify(n), /Tier 1/);
  });

  test('dictionary frontmatter id and title win over filename', () => {
    const dict = ['---', 'id: dict-custom-id', 'title: My Custom Dictionary', 'kind: library', '---', '', '# Ignored Heading', '', '## Only Term', 'a definition'].join('\n');
    const root = fixture({ dict });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const d = g.nodes.find((n) => n.id === 'dict-custom-id');
    assert.ok(d, 'dict-custom-id node exists');
    assert.match(d.label, /My Custom Dictionary/);
    assert.match(JSON.stringify(d), /1 term\b/);
  });

  test('zero-term dictionary still births with a 0 terms detail', () => {
    const root = fixture({ dict: ['# Empty Dictionary', '', 'no terms yet'].join('\n') });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const d = g.nodes.find((n) => n.id === 'dict-test-dict');
    assert.ok(d, 'dict node exists');
    assert.match(JSON.stringify(d), /0 terms/);
  });

  test('registry present but zero facts: build still succeeds', () => {
    const root = fixture({ facts: false });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.ok(g.nodes.find((n) => n.id === 'skill-alpha-skill'));
  });

  test('existing domains are untouched by the projection', () => {
    const root = fixture();
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const thing = g.nodes.find((n) => n.id === 'a');
    assert.ok(thing && thing.facts.some((f) => f.id === 'F-0001'), 'fixture fact still present inside its thing');
    assert.ok(g.nodes.find((n) => n.id === 'domain-topics'), 'topics hub still present');
    assert.ok(hasEdge(g, 'a', 'domain-topics', 'DOMAIN'));
  });
});
