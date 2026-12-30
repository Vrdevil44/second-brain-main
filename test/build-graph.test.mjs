// Tests for scripts/build-graph.mjs.
// node --test test/build-graph.test.mjs   — node builtins only; builds run against throwaway fixture brains (BRAIN_ROOT).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseFacts, extractRelations, sanitizeLabel, verifyGate } from '../scripts/build-graph.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');
const fact = (n, text, status = 'active') => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status} | ${text} | src:test conf:observed key:k${n} ev:none`;
const fixture = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'bg-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'knowledge', rel)), { recursive: true });
    writeFileSync(join(root, 'knowledge', rel), body);
  }
  return root;
};
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const graph = (root) => JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
// Domain-hub synthesis (2026-10-16): build-graph adds synthetic domain-<d> hub
// nodes and DOMAIN scaffolding edges (core->hub, thing->hub, 0.8+ core->thing).
// Tests asserting relation behaviour filter to the relation plane.
// Thing-node shape (2026-11-15, owner law: a node is ONE THING — a page — with
// its facts inside): graph nodes are pages; facts live in node.facts[].
const relationEdges = (g) => g.edges.filter((e) => e.type !== 'DOMAIN');
const things = (g) => g.nodes.filter((n) => Array.isArray(n.facts));
const thingFacts = (g) => things(g).flatMap((n) => n.facts);
const page = (id, title, kind, facts) => `---\nid: ${id}\ntitle: ${title}\nkind: ${kind}\nstate: active\n---\n\n# ${title}\n\n${facts.join('\n')}\n`;

describe('parser', () => {
  test('fact with no relations yields no edges', () => {
    const [f] = parseFacts(fact(1, 'plain synthetic statement'));
    assert.equal(f.id, 'F-0001');
    assert.equal(f.status, 'active');
    assert.equal(f.date, '2026-10-01');
    assert.equal(f.text, 'plain synthetic statement');
    assert.deepEqual(f.relations, []);
  });
  test('three relation segments on one line give three edges', () => {
    const text = 'widget ships late → CAUSED-BY [F-0002] → SUPPORTS [F-0003] → BLOCKS [F-0004]';
    assert.deepEqual(extractRelations(text), [
      { type: 'CAUSED-BY', target: 'F-0002' }, { type: 'SUPPORTS', target: 'F-0003' }, { type: 'BLOCKS', target: 'F-0004' },
    ]);
    // Targets on separate pages: fact relations become thing edges (same-page
    // relations stay inside the fact — see build-graph-things.test.mjs).
    const root = fixture({
      'topics/a.md': page('topic-a', 'A', 'topic', [fact(1, text)]),
      'topics/b.md': page('topic-b', 'B', 'topic', [fact(2, 'two')]),
      'topics/c.md': page('topic-c', 'C', 'topic', [fact(3, 'three')]),
      'topics/d.md': page('topic-d', 'D', 'topic', [fact(4, 'four')]),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const rel = relationEdges(g);
    assert.equal(rel.length, 3);
    assert.deepEqual(rel.map((e) => e.type).sort(), ['BLOCKS', 'CAUSED-BY', 'SUPPORTS']);
    assert.ok(rel.every((e) => e.source === 'topic-a'));
    const a = things(g).find((n) => n.id === 'topic-a');
    assert.equal(a.facts[0].label, 'widget ships late');
    assert.equal(a.facts[0].relations.length, 3);
    const first = r.stdout.match(/^graph: (\d+) nodes, (\d+) edges, \d+ lifecycle, \d+ core facts -> portal\/graph\.json/);
    assert.ok(first, 'stdout keeps the graph summary line');
    assert.equal(Number(first[1]), g.nodes.length);
    assert.equal(Number(first[2]), g.edges.length);
  });
  test('malformed fact ids and relation ids are ignored', () => {
    const content = ['[F-12x] recorded:2026-10-01 status:active | bad id | x', '[F-] recorded:2026-10-01 status:active | no digits | x', fact(5, 'ok → CONTEXT [F-abc]')].join('\n');
    const facts = parseFacts(content);
    assert.deepEqual(facts.map((f) => f.id), ['F-0005']);
    assert.deepEqual(facts[0].relations, []);
  });
  test('unicode text survives into the label', () => {
    const text = 'सुबह की चाय ☕ और हिंदी notes 🎬';
    assert.equal(sanitizeLabel(text), text);
    const root = fixture({ 'people/u.md': page('person-u', 'U', 'person', [fact(1, text)]) });
    assert.equal(build(root).status, 0);
    const t = things(graph(root)).find((n) => n.id === 'person-u');
    assert.equal(t.facts[0].label, text);
    assert.equal(t.facts[0].text, text);
  });
  test('labels are hard-truncated to 120 chars', () => {
    assert.equal([...sanitizeLabel('x'.repeat(300))].length, 120);
  });
});

describe('secrets', () => {
  const secrets = [
    'key sk-ant-api03-FAKEFAKEFAKEFAKEFAKE here',
    'token ghp_FAKEFAKEFAKE1234567890 here',
    'otpauth://totp/test?secret=FAKE',
    'password: hunter2-fake',
    'header Bearer abcdefghijklmnop1234567890 here',
    'aws AKIAIOSFODNN7FAKEKEY here',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.FAKESIGNATURE here',
  ];
  test('secret-bearing facts are redacted inside their thing; nothing leaks', () => {
    // Thing-shape contract (2026-11-15, aligned with the publish canary): facts
    // carry their FULL text inside things, so a raw secret in fact text is
    // redacted in place by sanitizeText and verifyGate hard-gates the final
    // payload — the build succeeds and no secret material is published.
    const lines = secrets.map((s, i) => fact(i + 1, s));
    lines.push(fact(50, 'harmless note'));
    const root = fixture({ 'topics/s.md': page('topic-s', 'S', 'topic', lines) });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    const facts = thingFacts(g);
    assert.equal(facts.length, secrets.length + 1);
    for (const f of facts.filter((x) => x.id !== 'F-0050')) assert.equal(f.text, '[redacted]', `${f.id} text redacted in place`);
    assert.equal(facts.find((f) => f.id === 'F-0050').text, 'harmless note', 'clean fact untouched');
    const raw = JSON.stringify(g);
    for (const marker of ['sk-ant-api03', 'ghp_FAKE', 'AKIAIOSFODNN7', 'hunter2-fake', 'eyJhbGciOiJIUzI1NiJ9']) assert.ok(!raw.includes(marker), `no leak: ${marker}`);
  });
  test('secret past the truncation point is still redacted', () => {
    assert.equal(sanitizeLabel(`${'a'.repeat(200)} ghp_FAKEFAKEFAKE1234567890`), '[redacted]');
  });
  test('gate throws on leaked or over-long labels, passes [redacted]', () => {
    assert.throws(() => verifyGate([{ id: 'F-1', label: 'leaked sk-ant-api03-FAKEFAKEFAKEFAKEFAKE here' }]));
    assert.throws(() => verifyGate([{ id: 'F-1', label: 'y'.repeat(121) }]));
    assert.doesNotThrow(() => verifyGate([{ id: 'F-1', label: '[redacted]' }, { id: 'F-2', label: 'fine' }]));
  });
});

describe('guards', () => {
  test('empty knowledge dirs fail', () => {
    const root = fixture({ 'people/.keep': '', 'topics/empty.md': '# nothing here\n' });
    const r = build(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /empty graph/);
  });
  test('>30% fact drop against the previous graph fails and keeps the old file', () => {
    // The drop guard speaks FACTS across both graph formats: the previous
    // graph below is the old fact-node shape carrying 100 facts; the new
    // build carries 10 facts inside one thing.
    const root = fixture({ 'topics/a.md': page('topic-a', 'A', 'topic', Array.from({ length: 10 }, (_, i) => fact(i + 1, `synthetic ${i}`))) });
    mkdirSync(join(root, 'portal'));
    const prev = JSON.stringify({ nodes: Array.from({ length: 100 }, (_, i) => ({ id: `F-${String(i + 1).padStart(4, '0')}` })), edges: [] });
    writeFileSync(join(root, 'portal', 'graph.json'), prev);
    const r = build(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /fell from 100 to 10/);
    assert.equal(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'), prev);
  });
  test('small shrink and empty previous graph are allowed', () => {
    const root = fixture({ 'topics/a.md': Array.from({ length: 8 }, (_, i) => fact(i + 1, `synthetic ${i}`)).join('\n') });
    mkdirSync(join(root, 'portal'));
    writeFileSync(join(root, 'portal', 'graph.json'), JSON.stringify({ nodes: Array.from({ length: 10 }, (_, i) => ({ id: `n${i}` })), edges: [] }));
    assert.equal(build(root).status, 0);
    writeFileSync(join(root, 'portal', 'graph.json'), '');
    assert.equal(build(root).status, 0);
  });
  test('a directory named *.md is a parse failure', () => {
    const root = fixture({ 'topics/a.md': fact(1, 'fine') });
    mkdirSync(join(root, 'knowledge', 'people', 'broken.md'), { recursive: true });
    const r = build(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /parse failure: knowledge\/people\/broken\.md/);
  });
  test('_-prefixed files are skipped', () => {
    const root = fixture({ 'topics/a.md': page('topic-a', 'A', 'topic', [fact(1, 'kept')]), 'library/_index.md': fact(2, 'hidden') });
    assert.equal(build(root).status, 0);
    const g = graph(root);
    assert.deepEqual(things(g).map((n) => n.id), ['topic-a']);
    assert.ok(!thingFacts(g).some((f) => f.id === 'F-0002'));
  });
});

describe('edges and nodes', () => {
  test('duplicate relation is deduped; dangling target is dropped and logged', () => {
    const root = fixture({
      'topics/a.md': page('topic-a', 'A', 'topic', [fact(1, 'one → SUPPORTS [F-0002] → SUPPORTS [F-0002] → CAUSES [F-0999]')]),
      'topics/b.md': page('topic-b', 'B', 'topic', [fact(2, 'two')]),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const rel = relationEdges(graph(root)).filter((e) => e.type === 'SUPPORTS');
    assert.equal(rel.length, 1, 'the doubled SUPPORTS segment collapses to one thing edge');
    assert.equal(rel[0].source, 'topic-a');
    assert.equal(rel[0].target, 'topic-b');
    assert.match(r.stderr, /dropped edge F-0001 CAUSES F-0999/);
  });
  test('edges are directional: no reverse link is created', () => {
    const root = fixture({
      'topics/a.md': page('topic-a', 'A', 'topic', [fact(1, 'one → ENABLES [F-0002]')]),
      'topics/b.md': page('topic-b', 'B', 'topic', [fact(2, 'two')]),
    });
    build(root);
    const rel = relationEdges(graph(root));
    assert.equal(rel.length, 1);
    assert.equal(rel[0].source, 'topic-a');
    assert.equal(rel[0].target, 'topic-b');
    assert.equal(rel[0].type, 'ENABLES');
  });
  test('duplicate ids: first domain wins and is logged; superseded facts are excluded', () => {
    const root = fixture({
      'people/a.md': page('person-a', 'A person', 'person', [fact(1, 'from people')]),
      'topics/a.md': page('topic-a', 'A topic', 'topic', [fact(1, 'from topics'), fact(2, 'old', 'superseded')]),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /duplicate fact id F-0001/);
    const g = graph(root);
    const holders = things(g).filter((n) => n.facts.some((f) => f.id === 'F-0001'));
    assert.equal(holders.length, 1, 'the duplicated fact lives in exactly one thing');
    assert.equal(holders[0].domain, 'people');
    assert.equal(holders[0].facts.find((f) => f.id === 'F-0001').text, 'from people');
    assert.ok(!thingFacts(g).some((f) => f.id === 'F-0002'), 'superseded fact is excluded everywhere');
  });
  test('size is capped at 12', () => {
    const files = { 'topics/hub.md': page('topic-hub', 'Hub', 'topic', [fact(1, 'hub')]) };
    for (let i = 0; i < 20; i++) files[`topics/s${i}.md`] = page(`topic-s${i}`, `S${i}`, 'topic', [fact(i + 2, `spoke → SUPPORTS [F-0001]`)]);
    const root = fixture(files);
    build(root);
    assert.equal(things(graph(root)).find((n) => n.id === 'topic-hub').size, 12);
  });
});

describe('dormant / superseded exclusion', () => {
  const ids = (g) => thingFacts(g).map((f) => f.id).sort();
  const noDangling = (g) => {
    const known = new Set([...g.nodes.map((n) => n.id), 'core']); // fixtures have no core facts, so the synthetic core node is legitimately absent
    for (const e of g.edges) assert.ok(known.has(e.source) && known.has(e.target), `dangling edge ${e.source} ${e.type} ${e.target}`);
  };
  test('no node and no edge of any type touches a superseded or dormant fact; contested stays', () => {
    const root = fixture({ 'topics/a.md': page('topic-a', 'A', 'topic', [
      fact(1, 'live one → SUPPORTS [F-0002] → CONTEXT [F-0003] → CAUSES [F-0004]'),
      fact(2, 'live two → ENABLES [F-0003]'),
      fact(3, 'echo parked', 'dormant'),
      fact(4, 'old history', 'superseded'),
      fact(5, 'disputed claim', 'contested'),
      fact(6, 'dormant pointing out → SUPPORTS [F-0001]', 'dormant'),
    ]) });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.deepEqual(ids(g), ['F-0001', 'F-0002', 'F-0005']);
    // Every surviving relation here is same-page (kept on the fact) or aimed at
    // an excluded fact (dropped): no thing edge may appear, and no edge of any
    // type may carry a bare fact id as an endpoint.
    assert.equal(relationEdges(g).length, 0);
    for (const e of g.edges) assert.ok(!/^F-\d+$/.test(e.source) && !/^F-\d+$/.test(e.target), `fact-id endpoint on ${e.type} edge`);
    noDangling(g);
    assert.match(r.stdout, /excluded 3 facts \(1 superseded, 2 dormant\)/);
    const first = r.stdout.match(/^graph: (\d+) nodes, (\d+) edges/);
    assert.equal(Number(first[1]), g.nodes.length);
    assert.equal(Number(first[2]), g.edges.length);
  });
  test('a survivor whose only neighbour is dormant stays a node with no phantom edge and no size bump', () => {
    const root = fixture({
      'topics/a.md': page('topic-a', 'A', 'topic', [fact(1, 'lonely survivor → SUPPORTS [F-0002]')]),
      'topics/b.md': page('topic-b', 'B', 'topic', [fact(2, 'parked', 'dormant')]),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.deepEqual(ids(g), ['F-0001']);
    assert.equal(relationEdges(g).length, 0);
    const a = things(g).find((n) => n.id === 'topic-a');
    assert.equal(a.factCount, 1);
    assert.equal(a.size, 3, 'baseline size for one fact and no edges — the dropped relation must not bump it');
    assert.ok(!things(g).some((n) => n.id === 'topic-b'), 'a page with only dormant facts is not a thing');
    noDangling(g);
  });
  test('a domain whose facts are all excluded loses its hub and its DOMAIN edge', () => {
    const root = fixture({
      'topics/a.md': fact(1, 'live topic fact'),
      'people/p.md': [fact(2, 'parked person', 'dormant'), fact(3, 'old person', 'superseded')].join('\n'),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.ok(g.nodes.some((n) => n.id === 'domain-topics'));
    assert.ok(!g.nodes.some((n) => n.id === 'domain-people'));
    assert.ok(!g.edges.some((e) => e.source === 'domain-people' || e.target === 'domain-people'));
    noDangling(g);
  });
  test('restorability: a fact flipped from dormant back to active reappears with its edge', () => {
    const files = {
      'topics/a.md': page('topic-a', 'A', 'topic', [fact(1, 'anchor → SUPPORTS [F-0002]')]),
      'topics/b.md': page('topic-b', 'B', 'topic', [fact(2, 'comes back', 'dormant')]),
    };
    const root = fixture(files);
    build(root);
    assert.deepEqual(ids(graph(root)), ['F-0001']);
    assert.deepEqual(things(graph(root)).map((n) => n.id), ['topic-a']);
    writeFileSync(join(root, 'knowledge', 'topics', 'b.md'), page('topic-b', 'B', 'topic', [fact(2, 'comes back')]));
    assert.equal(build(root).status, 0);
    const g = graph(root);
    assert.deepEqual(ids(g), ['F-0001', 'F-0002']);
    const rel = relationEdges(g);
    assert.equal(rel.length, 1);
    assert.equal(rel[0].source, 'topic-a');
    assert.equal(rel[0].target, 'topic-b');
    assert.equal(rel[0].type, 'SUPPORTS');
  });
});

describe('pointer stub exclusion', () => {
  test('excludes Moved/Pointer-only/canonical-pointer stubs, keeps content-bearing Superseded/Closed and live neighbours', () => {
    const root = fixture({
      'topics/a.md': page('topic-a', 'A', 'topic', [
        fact(1, 'canonical thing lives here'),
        fact(2, 'Moved: the thing now lives on the topics page (canonical F-0001). This page keeps only the link.'),
        fact(3, 'Pointer only: see canonical F-0001 for the real content'),
        fact(4, 'Superseded by the real context: real content statement that must stay visible'),
        fact(5, 'Superseded old wording, replaced by canonical F-0001 record'),
        fact(6, 'Closed: the old plan is superseded (canonical F-0001)'),
        fact(7, 'Closed: this ticket is done and dusted, nothing superseded here'),
        fact(8, 'live neighbour → CONTEXT [F-0002]'),
      ]),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const g = graph(root);
    assert.deepEqual(thingFacts(g).map((f) => f.id).sort(), ['F-0001', 'F-0004', 'F-0007', 'F-0008']);
    const known = new Set([...g.nodes.map((n) => n.id), 'core']);
    for (const e of g.edges) assert.ok(known.has(e.source) && known.has(e.target), `dangling edge ${e.source} ${e.type} ${e.target}`);
    for (const e of g.edges) assert.ok(!/^F-\d+$/.test(e.source) && !/^F-\d+$/.test(e.target), 'no edge may touch a stub fact id');
    assert.match(r.stdout, /excluded 0 facts \(0 superseded, 0 dormant\), plus 4 stub/);
  });
});
