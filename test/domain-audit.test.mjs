// domain-audit.test.mjs — the standing domain-wiring self-audit checker
// (domain-relations design D4). Pure-analyzer tests on synthetic fixtures:
// the six finding classes, the word-boundary rule (the "hari inside
// Harjinder" artefact is the standing warning), the decided registry, and
// the report/demand aggregation discipline (report primary, at most one
// aggregated demand per class).
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDomainWiring, buildReport, demandPlan } from '../scripts/domain-audit.mjs';

const node = (id, label, domain, factCount, facts = []) => ({ id, label, domain, factCount, facts });
const fact = (id, text) => ({ id, text });
const dom = (source, target) => ({ source, target, type: 'DOMAIN' });
const ctx = (source, target) => ({ source, target, type: 'CONTEXT' });

const HUB = node('people', 'People', 'people', 0);
const base = (over = {}) => ({
  nodes: [HUB], edges: [], pages: [], parentRows: [],
  decidedKeys: new Set(), ...over,
});

test('HUB-ONLY: a member with facts whose only edge is the hub edge is flagged', () => {
  const a = node('person-a', 'Person A', 'people', 2, [fact('F-1', 'x'), fact('F-2', 'y')]);
  const b = node('person-b', 'Person B', 'people', 1, [fact('F-3', 'z')]);
  const d = node('person-d', 'Person D', 'people', 1, [fact('F-4', 'w')]);
  const zero = node('person-c', 'Person C', 'people', 0);
  const out = analyzeDomainWiring(base({
    nodes: [HUB, a, b, d, zero],
    edges: [dom('person-a', 'people'), dom('person-b', 'people'), ctx('person-b', 'person-d'), dom('person-d', 'people'), dom('person-c', 'people')],
  }));
  const keys = out.findings.filter((f) => f.cls === 'HUB-ONLY').map((f) => f.key);
  assert.deepEqual(keys, ['hub-only:person-a'],
    'b has a second edge; c carries no facts (projected shell), neither is hub-only');
});

test('MENTION-NO-EDGE: word-boundary matching never fires inside a longer name', () => {
  const a = node('person-a', 'Person A', 'people', 2, [
    fact('F-1', 'Hari called about the shift.'),
    fact('F-2', 'Hari confirmed the rota.'),
  ]);
  const harjinder = node('person-harjinder', 'Harjinder Singh', 'people', 1, [fact('F-9', 'x')]);
  const out = analyzeDomainWiring(base({
    nodes: [HUB, a, harjinder],
    edges: [dom('person-a', 'people'), dom('person-harjinder', 'people')],
    pages: [{ header: { node: 'person-harjinder', title: 'Harjinder Singh' }, domain: 'people', name: 'harjinder.md', content: '' }],
  }));
  assert.equal(out.findings.filter((f) => f.cls === 'MENTION-NO-EDGE').length, 0,
    '"Hari" in A\'s facts must not count as a mention of Harjinder');
});

test('MENTION-NO-EDGE: threshold is 2 facts, or 1 fact plus a shared non-hub neighbour', () => {
  const pouya = node('person-pouya', 'Pouya', 'people', 1, [fact('F-9', 'x')]);
  const two = node('person-a', 'Person A', 'people', 2, [
    fact('F-1', 'Pouya reviewed the audit.'), fact('F-2', 'Pouya signed off.'),
  ]);
  const oneShared = node('person-b', 'Person B', 'people', 1, [fact('F-3', 'Pouya was there.')]);
  const oneAlone = node('person-c', 'Person C', 'people', 1, [fact('F-4', 'Pouya was there.')]);
  const other = node('person-d', 'Person D', 'people', 1, [fact('F-5', 'x')]);
  const out = analyzeDomainWiring(base({
    nodes: [HUB, pouya, two, oneShared, oneAlone, other],
    edges: [dom('person-pouya', 'people'), dom('person-a', 'people'), dom('person-b', 'people'),
      dom('person-c', 'people'), dom('person-d', 'people'), ctx('person-b', 'person-d'), ctx('person-pouya', 'person-d')],
    pages: [{ header: { node: 'person-pouya', title: 'Pouya' }, domain: 'people', name: 'pouya.md', content: '' }],
  }));
  const keys = out.findings.filter((f) => f.cls === 'MENTION-NO-EDGE').map((f) => f.key).sort();
  assert.deepEqual(keys, ['mention-no-edge:person-a->person-pouya', 'mention-no-edge:person-b->person-pouya'],
    'two-fact and one-fact-plus-shared-neighbour fire; one bare mention does not');
});

test('MENTION-NO-EDGE: an existing edge either direction suppresses the finding', () => {
  const pouya = node('person-pouya', 'Pouya', 'people', 1, [fact('F-9', 'x')]);
  const a = node('person-a', 'Person A', 'people', 2, [
    fact('F-1', 'Pouya reviewed the audit.'), fact('F-2', 'Pouya signed off.'),
  ]);
  const out = analyzeDomainWiring(base({
    nodes: [HUB, pouya, a],
    edges: [dom('person-pouya', 'people'), dom('person-a', 'people'), ctx('person-pouya', 'person-a')],
    pages: [{ header: { node: 'person-pouya', title: 'Pouya' }, domain: 'people', name: 'pouya.md', content: '' }],
  }));
  assert.equal(out.findings.filter((f) => f.cls === 'MENTION-NO-EDGE').length, 0);
});

test('PARENT-UNRENDERED: one counted finding per parent page, not per child', () => {
  const out = analyzeDomainWiring(base({
    parentRows: [
      { source: 'place-a', target: 'place-parent', edge: false },
      { source: 'place-b', target: 'place-parent', edge: false },
      { source: 'place-c', target: 'place-other', edge: true },
    ],
  }));
  const f = out.findings.filter((x) => x.cls === 'PARENT-UNRENDERED');
  assert.equal(f.length, 1);
  assert.equal(f[0].key, 'parent-unrendered:place-parent');
  assert.match(f[0].statement, /2/);
});

test('STUB-ONLY: a page whose active facts are all moved- pointers and which has no graph node', () => {
  const content = [
    '[F-100] recorded:2026-10-30 status:active | Cartech contact moved to the car project | src:muse conf:stated key:moved-cartech ev:x',
    '[F-101] recorded:2026-10-30 status:active | Scope moved to the car project | src:muse conf:stated key:moved-scope ev:x',
  ].join('\n');
  const real = [
    '[F-102] recorded:2026-10-30 status:active | A real fact about someone | src:muse conf:stated key:real ev:x',
  ].join('\n');
  const out = analyzeDomainWiring(base({
    pages: [
      { header: { node: 'person-milan' }, domain: 'people', name: 'milan.md', content },
      { header: { node: 'person-real' }, domain: 'people', name: 'real.md', content: real },
    ],
  }));
  const keys = out.findings.filter((f) => f.cls === 'STUB-ONLY').map((f) => f.key);
  assert.deepEqual(keys, ['stub-only:person-milan']);
});

test('decided registry: a decided finding is skipped, never re-demanded', () => {
  const a = node('person-a', 'Person A', 'people', 1, [fact('F-1', 'x')]);
  const out = analyzeDomainWiring(base({
    nodes: [HUB, a], edges: [dom('person-a', 'people')],
    decidedKeys: new Set(['hub-only:person-a']),
  }));
  assert.equal(out.findings.length, 0);
  assert.deepEqual(out.skippedDecided, ['hub-only:person-a']);
});

test('NO-CLUSTER: member sharing a neighbour with cluster members but linked to no cluster is a candidate', () => {
  const cluster = node('person-f12', 'F12 people', 'people', 1, [fact('F-1', 'roster')]);
  const m1 = node('person-m1', 'Member One', 'people', 1, [fact('F-2', 'x')]);
  const cand = node('person-cand', 'Candidate', 'people', 1, [fact('F-3', 'x')]);
  const out = analyzeDomainWiring(base({
    nodes: [HUB, cluster, m1, cand],
    edges: [dom('person-f12', 'people'), dom('person-m1', 'people'), dom('person-cand', 'people'),
      ctx('person-m1', 'person-f12'), ctx('person-cand', 'person-m1')],
    pages: [{ header: { node: 'person-f12', kind: 'group' }, domain: 'people', name: 'f12.md', content: '' }],
  }));
  const keys = out.findings.filter((f) => f.cls === 'NO-CLUSTER').map((f) => f.key);
  assert.deepEqual(keys, ['no-cluster:person-cand']);
});

test('demandPlan: at most one aggregated demand per class; report-only class never demands', () => {
  const findings = [
    { cls: 'HUB-ONLY', key: 'hub-only:a', statement: 's1', evidence: 'e1' },
    { cls: 'HUB-ONLY', key: 'hub-only:b', statement: 's2', evidence: 'e2' },
    { cls: 'STUB-ONLY', key: 'stub-only:c', statement: 's3', evidence: 'e3' },
  ];
  const plan = demandPlan(findings, new Set());
  assert.equal(plan.length, 2);
  assert.ok(plan.every((d) => d.statement.startsWith('domain-audit:')));
  const again = demandPlan(findings, new Set(['HUB-ONLY', 'STUB-ONLY']));
  assert.equal(again.length, 0, 'classes with an open domain-audit demand are not re-demanded');
});

test('buildReport: names every class with counts and the report-only boundary', () => {
  const out = analyzeDomainWiring(base({
    nodes: [HUB, node('person-a', 'Person A', 'people', 1, [fact('F-1', 'Met Quantum Leapfrog twice in Delhi.')])],
    edges: [dom('person-a', 'people')],
  }));
  const md = buildReport(out, { at: '2026-11-15' });
  assert.match(md, /HUB-ONLY/);
  assert.match(md, /MENTIONED-NO-NODE/);
  assert.match(md, /report only/i);
});
