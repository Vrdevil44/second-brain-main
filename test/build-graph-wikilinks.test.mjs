// Tests for the relations-depth machinery (build-plan item 5): wikilinks in
// fact text become graph edges, and the builder emits the graph's relation
// record (portal/graph-relations.jsonl) from the same source as the graph.
// Contract tests written by the coordinator (non-builder hand) BEFORE the
// build, per the rulebook's QA-separation law. The builder may not edit them.
//
// Settled design (Claude CLI review, GO WITH CHANGES, 2026-11-15):
// - Wikilinks are parsed ONLY from visible facts' text (prose is never
//   scraped into the graph — owner decision recorded in build-graph.mjs).
// - [[target]] and [[target|label]]; resolution: exact page id -> fact id
//   (superseded follows redirects) -> alias (cycle-guarded) -> unique stem
//   -> unique title/humanized stem (case-insensitive). Unresolvable or
//   ambiguous targets never mint nodes; they are collected and reported.
// - A wikilink emits a CONTEXT edge {via:'wikilink', context, weight} unless
//   a same-direction non-DOMAIN edge already exists for the ordered pair.
// - graph-relations.jsonl rows carry an explicit via: 'fact' | 'wikilink' |
//   'parent-frontmatter', fixed key order, deterministic sort.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildGraph, extractWikilinks, extractRelations, sanitizeText, sanitizeLabel,
  parseFacts, loadFiles,
} from '../scripts/build-graph.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILDER = join(REPO, 'scripts', 'build-graph.mjs');
const fact = (n, text, status = 'active', extra = '') => `[F-${String(n).padStart(4, '0')}] recorded:2026-10-01 valid:2026-10-01..none status:${status}${extra} | ${text} | src:test conf:observed key:k${n} ev:none`;
const page = (id, title, kind, facts, extraFm = '') => `---\nid: ${id}\ntitle: ${title}\nkind: ${kind}\nstate: active\n${extraFm}---\n\n# ${title}\n\n${facts.join('\n')}\n`;
const file = (domain, name, content) => ({ domain, name, content });
const fixture = (files) => {
  const root = mkdtempSync(join(tmpdir(), 'bgw-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'knowledge', rel)), { recursive: true });
    writeFileSync(join(root, 'knowledge', rel), body);
  }
  return root;
};
const build = (root) => spawnSync('node', [BUILDER], { env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8' });
const quiet = () => {};
const semEdges = (g) => g.edges.filter((e) => e.type !== 'DOMAIN');

describe('extractWikilinks (unit)', () => {
  test('parses id form, title form and pipe-label form; label defaults to target', () => {
    const out = extractWikilinks('see [[place-burnaby]] and [[B Town]] plus [[topic-x|the X topic]] end');
    assert.deepEqual(out, [
      { target: 'place-burnaby', label: 'place-burnaby' },
      { target: 'B Town', label: 'B Town' },
      { target: 'topic-x', label: 'the X topic' },
    ]);
  });

  test('ignores empty targets and unclosed brackets', () => {
    assert.deepEqual(extractWikilinks('a [[]] b [[|x]] c [[unclosed d'), []);
  });

  test('skips occurrences inside code spans and HTML comments', () => {
    const out = extractWikilinks('real [[place-b]] but `[[place-c]]` is code <!-- [[place-d]] --> too');
    assert.deepEqual(out, [{ target: 'place-b', label: 'place-b' }]);
  });

  test('does not disturb relation-arrow extraction on the same text', () => {
    const text = 'A claim → CONTEXT [F-0002] and a link [[place-b]]';
    assert.deepEqual(extractRelations(text), [{ type: 'CONTEXT', target: 'F-0002' }]);
    assert.deepEqual(extractWikilinks(text), [{ target: 'place-b', label: 'place-b' }]);
  });
});

describe('sanitize renders wikilinks (unit)', () => {
  test('sanitizeText renders wikilinks to their label text', () => {
    assert.equal(sanitizeText('lives in [[place-burnaby|Burnaby]] now'), 'lives in Burnaby now');
    assert.equal(sanitizeText('see [[Burnaby]] for context'), 'see Burnaby for context');
  });

  test('sanitizeLabel renders before the 120-char cap and never leaks brackets', () => {
    const text = `start [[place-b|B Town]] ${'filler words '.repeat(20)}`;
    const label = sanitizeLabel(text);
    assert.ok(label.length <= 120, `label ${label.length} chars`);
    assert.ok(!label.includes('[['), 'no raw wikilink syntax in a label');
    assert.ok(label.startsWith('start B Town'), `label starts with rendered link, got: ${label.slice(0, 30)}`);
  });
});

describe('wikilink edges (buildGraph fixtures)', () => {
  const bTown = () => file('places', 'b.md', page('place-b', 'B Town', 'place', [fact(101, 'B Town is a place in the valley')]));

  test('wikilink with no prior edge becomes a CONTEXT edge carrying context; repeats add weight', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person visited [[B Town]] last spring'),
        fact(103, 'A Person returned to [[place-b]] in the fall'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    const e = semEdges(g).find((x) => x.source === 'person-a' && x.target === 'place-b');
    assert.ok(e, 'wikilink edge exists');
    assert.equal(e.type, 'CONTEXT');
    assert.equal(e.via, 'wikilink');
    assert.equal(e.weight, 2);
    assert.ok(e.context.includes('visited'), 'context is the first linking fact text');
    assert.ok(!e.context.includes('[['), 'context carries no raw wikilink syntax');
    const row = g.relations.find((r) => r.via === 'wikilink');
    assert.ok(row, 'wikilink relation row exists');
    assert.equal(row.edge, true);
  });

  test('same-direction arrow CONTEXT edge suppresses the wikilink edge (no parallel, no weight change)', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person is based near B Town → CONTEXT [F-0101]'),
        fact(103, 'A Person visited [[B Town]] last spring'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    const pair = semEdges(g).filter((x) => x.source === 'person-a' && x.target === 'place-b');
    assert.equal(pair.length, 1, 'exactly one edge for the ordered pair');
    assert.equal(pair[0].type, 'CONTEXT');
    assert.equal(pair[0].via, undefined, 'the surviving edge is the arrow edge');
    assert.equal(pair[0].weight, 1, 'wikilink does not add to arrow weight');
    const row = g.relations.find((r) => r.via === 'wikilink');
    assert.equal(row.edge, false, 'suppressed wikilink is still recorded, edge:false');
  });

  test('same-direction non-CONTEXT arrow edge also suppresses the wikilink edge', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person champions B Town → SUPPORTS [F-0101]'),
        fact(103, 'A Person visited [[B Town]] last spring'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    const pair = semEdges(g).filter((x) => x.source === 'person-a' && x.target === 'place-b');
    assert.equal(pair.length, 1);
    assert.equal(pair[0].type, 'SUPPORTS');
    assert.equal(g.relations.find((r) => r.via === 'wikilink').edge, false);
  });

  test('reverse-direction edge does not suppress: the wikilink adds the missing direction', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(103, 'A Person visited [[B Town]] last spring'),
      ])),
      file('places', 'b.md', page('place-b', 'B Town', 'place', [
        fact(101, 'B Town backs A Person → SUPPORTS [F-0103]'),
      ])),
    ];
    const g = buildGraph(files, quiet, {});
    const fwd = semEdges(g).find((x) => x.source === 'person-a' && x.target === 'place-b');
    assert.ok(fwd && fwd.via === 'wikilink' && fwd.type === 'CONTEXT', 'wikilink edge emitted in the new direction');
    assert.ok(semEdges(g).some((x) => x.source === 'place-b' && x.target === 'person-a' && x.type === 'SUPPORTS'));
    assert.equal(g.relations.find((r) => r.via === 'wikilink').edge, true);
  });

  test('self-links produce no edge and no row', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person writes about [[A Person]] often'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    assert.ok(!semEdges(g).some((x) => x.source === 'person-a' && x.target === 'person-a'));
    assert.ok(!g.relations.some((r) => r.via === 'wikilink'));
  });

  test('wikilinks on excluded (dormant) fact lines are never extracted', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person is active and plain'),
        fact(104, 'A Person once visited [[B Town]]', 'dormant'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    assert.ok(!semEdges(g).some((x) => x.via === 'wikilink'));
    assert.ok(!g.relations.some((r) => r.via === 'wikilink'));
  });

  test('fact-id targets resolve to the hosting thing; superseded ids follow redirects', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person cites the old record [[F-0201]] in full'),
      ])),
      file('places', 'b.md', page('place-b', 'B Town', 'place', [
        fact(101, 'B Town is a place in the valley'),
        fact(201, 'B Town old claim', 'superseded', ' superseded_by:F-0101'),
      ])),
    ];
    const g = buildGraph(files, quiet, {});
    const e = semEdges(g).find((x) => x.via === 'wikilink');
    assert.ok(e, 'wikilink edge exists');
    assert.equal(e.source, 'person-a');
    assert.equal(e.target, 'place-b');
  });

  test('alias targets resolve through the alias table', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person visited [[place-old-b]] last spring'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, { aliases: [{ source: 'place-old-b', target: 'place-b' }] });
    const e = semEdges(g).find((x) => x.via === 'wikilink');
    assert.ok(e && e.target === 'place-b', 'alias resolved to the surviving thing');
  });

  test('stem targets resolve when unique', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person visited [[b]] last spring'),
      ])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    const e = semEdges(g).find((x) => x.via === 'wikilink');
    assert.ok(e && e.target === 'place-b', 'unique stem resolved');
  });

  test('unknown and ambiguous targets are unresolved: no edge, no node minted, collected for reporting', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person visited [[place-nowhere]] and [[Springfield]]'),
      ])),
      file('topics', 's1.md', page('topic-s1', 'Springfield', 'topic', [fact(111, 'Springfield one')])),
      file('topics', 's2.md', page('topic-s2', 'Springfield', 'topic', [fact(112, 'Springfield two')])),
      bTown(),
    ];
    const g = buildGraph(files, quiet, {});
    assert.ok(!semEdges(g).some((x) => x.via === 'wikilink'), 'no wikilink edges');
    assert.ok(!g.nodes.some((n) => n.id === 'place-nowhere'), 'no node minted for an unknown target');
    const targets = (g.unresolvedWikilinks || []).map((u) => u.target).sort();
    assert.deepEqual(targets, ['Springfield', 'place-nowhere']);
  });
});

describe('relations rows (buildGraph fixtures)', () => {
  test('fact rows cover cross-thing and intra-thing relations with honest edge flags', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person is based near B Town → CONTEXT [F-0101]'),
        fact(103, 'A Person refines the earlier note → REFINES [F-0102]'),
      ])),
      file('places', 'b.md', page('place-b', 'B Town', 'place', [fact(101, 'B Town is a place in the valley')])),
    ];
    const g = buildGraph(files, quiet, {});
    const rows = g.relations.filter((r) => r.via === 'fact');
    assert.equal(rows.length, 2);
    const cross = rows.find((r) => r.source === 'F-0102');
    assert.equal(cross.sourceThing, 'person-a');
    assert.equal(cross.target, 'F-0101');
    assert.equal(cross.targetThing, 'place-b');
    assert.equal(cross.type, 'CONTEXT');
    assert.equal(cross.edge, true);
    assert.ok(!cross.context.includes('→'), 'context is the sanitized fact text (arrows stripped)');
    const intra = rows.find((r) => r.source === 'F-0103');
    assert.equal(intra.targetThing, 'person-a');
    assert.equal(intra.edge, false, 'intra-thing relations are recorded but are not graph edges');
  });

  test('parent rows record every frontmatter pair; graph edge only when both pages are visible things', () => {
    const files = [
      file('places', 'child.md', page('place-child', 'Child Town', 'place', [fact(121, 'Child Town is small')], 'parent: place-ghost\n')),
      file('places', 'ghost.md', page('place-ghost', 'Ghost Province', 'place', [])),
      file('places', 'b.md', page('place-b', 'B Town', 'place', [fact(101, 'B Town is a place in the valley')])),
      file('places', 'kid.md', page('place-kid', 'Kid Town', 'place', [fact(122, 'Kid Town is smaller')], 'parent: place-b\n')),
    ];
    const g = buildGraph(files, quiet, {});
    const rows = g.relations.filter((r) => r.via === 'parent-frontmatter');
    assert.equal(rows.length, 2);
    const ghost = rows.find((r) => r.source === 'place-child');
    assert.equal(ghost.target, 'place-ghost');
    assert.equal(ghost.type, 'COMPONENT');
    assert.equal(ghost.edge, false, 'invisible parent: recorded, not a graph edge');
    const kid = rows.find((r) => r.source === 'place-kid');
    assert.equal(kid.edge, true);
    assert.ok(g.edges.some((e) => e.source === 'place-kid' && e.target === 'place-b' && e.type === 'COMPONENT' && e.derived === true));
  });

  test('relations are deterministic with a fixed key order', () => {
    const files = [
      file('people', 'a.md', page('person-a', 'A Person', 'person', [
        fact(102, 'A Person is based near B Town → CONTEXT [F-0101] and visited [[B Town]]'),
      ])),
      file('places', 'b.md', page('place-b', 'B Town', 'place', [fact(101, 'B Town is a place in the valley')])),
    ];
    const g1 = buildGraph(files, quiet, {});
    const g2 = buildGraph(files, quiet, {});
    assert.deepEqual(g1.relations, g2.relations);
    assert.ok(g1.relations.length >= 2, 'fact + wikilink rows present');
    for (const r of g1.relations) assert.equal(Object.keys(r)[0], 'via', 'via is the first key of every row');
  });
});

describe('graph-relations.jsonl (spawned builder)', () => {
  test('builder writes portal/graph-relations.jsonl beside graph.json, newline-terminated, secrets never leak', () => {
    const root = fixture({
      'people/a.md': page('person-a', 'A Person', 'person', [
        fact(102, 'A Person is based near B Town → CONTEXT [F-0101]'),
        fact(103, 'A Person visited [[B Town]] last spring'),
        fact(104, 'A Person note password: hunter2 and [[B Town]] again'),
      ]),
      'places/b.md': page('place-b', 'B Town', 'place', [fact(101, 'B Town is a place in the valley')]),
    });
    const r = build(root);
    assert.equal(r.status, 0, r.stderr);
    const p = join(root, 'portal', 'graph-relations.jsonl');
    assert.ok(existsSync(p), 'graph-relations.jsonl written');
    const raw = readFileSync(p, 'utf8');
    assert.ok(raw.endsWith('\n'), 'newline-terminated');
    assert.ok(!raw.includes('hunter2'), 'secret never reaches the relations file');
    const g = JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
    assert.ok(!JSON.stringify(g).includes('hunter2'), 'secret never reaches graph.json');
    const rows = raw.trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(rows.some((x) => x.via === 'fact' && x.source === 'F-0102'));
    assert.ok(rows.some((x) => x.via === 'wikilink' && x.source === 'person-a' && x.target === 'place-b'));
    const wikiEdge = g.edges.find((e) => e.via === 'wikilink');
    assert.ok(!wikiEdge, 'same-direction arrow edge exists, so no parallel wikilink edge');
  });
});

describe('real tree (structural invariants, batch-tolerant)', () => {
  test('relations mirror the graph source: fact rows == arrows between visible facts; endpoints are real things', () => {
    const { files } = loadFiles(REPO);
    const g = buildGraph(files, quiet, {});
    const visible = new Set();
    for (const n of g.nodes) if (Array.isArray(n.facts)) for (const f of n.facts) visible.add(f.id);
    let expected = 0;
    for (const n of g.nodes) if (Array.isArray(n.facts)) for (const f of n.facts) for (const r of f.relations) if (visible.has(r.target)) expected++;
    const factRows = g.relations.filter((r) => r.via === 'fact');
    assert.equal(factRows.length, expected, 'one row per relation segment between visible facts');
    const nodeIds = new Set(g.nodes.map((n) => n.id));
    for (const r of g.relations) {
      if (r.via === 'fact') { assert.ok(visible.has(r.source) && visible.has(r.target)); assert.ok(nodeIds.has(r.sourceThing) && nodeIds.has(r.targetThing)); }
      if (r.via === 'wikilink') { assert.ok(nodeIds.has(r.source) && nodeIds.has(r.target)); }
    }
    const burnaby = g.relations.find((r) => r.via === 'parent-frontmatter' && r.source === 'place-burnaby');
    assert.ok(burnaby, 'the Burnaby -> British Columbia hierarchy pair is on record');
    assert.equal(burnaby.target, 'place-british-columbia');
    assert.equal(burnaby.edge, false, 'British Columbia carries no visible facts, so the pair is recorded, not an edge');
    assert.deepEqual(g.unresolvedWikilinks, [], 'no unresolved wikilinks in the real tree');
    assert.equal(new Set(g.nodes.map((n) => n.id)).size, g.nodes.length, 'node ids unique');
  });
});
