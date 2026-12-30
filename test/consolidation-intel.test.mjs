// consolidation-intel.test.mjs — fail-first tests for scripts/consolidation-intel.mjs
// (Phase E: the consolidation intelligence layer — e1 summary refresh,
// e2 merge-quality, e3 distill, e4 dict-shadow, plus the nightly roll-up).
// The module does not exist yet; these tests pin its contract. Fixtures use
// the repo's real formats: fact lines carry recorded:/valid:/status: prefixes,
// node summaries are `<!-- node-summary v1 ... -->` blocks, the graph lives in
// portal/graph.json, demands go through the real scripts/demands.mjs store.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  EFFECTS,
  THRESHOLDS,
  SUMMARY_MIN_DELTA,
  DISTILL_MIN_REPEATS,
  DISTILL_WINDOW_DAYS,
  DICT_MIN_FACTS,
  planSummaryRefresh,
  runSummaries,
  computeMergeQuality,
  runMergeQuality,
  planDistill,
  runDistill,
  planDictShadow,
  runDictShadow,
  runNightly,
} from '../scripts/consolidation-intel.mjs';
import { addDemand } from '../scripts/demands.mjs';
import { CORE_CEILING } from '../scripts/core-demands.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, '..', 'scripts', 'consolidation-intel.mjs');
const NOW = new Date('2026-11-19T12:00:00Z');

// ---------- shared helpers ----------

function mkRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consolidation-intel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function put(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

const exists = (root, rel) => fs.existsSync(path.join(root, rel));
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const jsonlRows = (root, rel) => read(root, rel).split('\n').filter((l) => l.trim());

// the module reports pages as paths; match by slug so the exact prefix is free
const hasPage = (list, slug) => list.some((e) => String(e.page).includes(slug));
const findPage = (list, slug) => list.find((e) => String(e.page).includes(slug));

const fid = (i) => `F-${String(i).padStart(4, '0')}`;

function factLine(id, text, { status = 'active', key } = {}) {
  return `[${id}] recorded:2026-11-01 valid:2026-11-01..none status:${status} | ${text} | src:test conf:observed key:${key || `k-${id.toLowerCase()}`} ev:test`;
}

// ---------- summary-block fixtures ----------

const itemText = (i) => `tracked item ${i}`;

// Builds a node-summary block that satisfies the block rules: the first two
// cited facts go in the intro, the rest become one bullet each, and every
// bullet reuses its fact's text verbatim so the lexical rule passes.
function summaryBlock({ marker, cited, further, texts = {} }) {
  const text = (i) => texts[i] || itemText(i);
  const intro = cited.slice(0, 2);
  const bullets = cited.slice(2);
  const lines = [
    `<!-- node-summary v1 facts=${marker} stamp=abcdef01 refreshed=2026-11-01 -->`,
    '## Summary',
    '',
    `Overview of the tracked items. (${intro.map(fid).join(', ')})`,
    '',
    '### Tracked items',
    '',
    ...bullets.map((i) => `- ${text(i)} (${fid(i)})`),
  ];
  if (further !== undefined) lines.push('', `${further} further facts`);
  lines.push('', '<!-- /node-summary -->');
  return lines.join('\n');
}

// A knowledge page with `total` facts F-0001..F-totalN. `block` is the full
// block text (or null for no block). `superseded` lists fact numbers to mark
// superseded; `texts` overrides individual fact texts.
function summaryPage(root, slug, { total, block, superseded = [], texts = {} }) {
  const facts = [];
  for (let i = 1; i <= total; i += 1) {
    const status = superseded.includes(i) ? 'superseded_by:F-0900' : 'active';
    facts.push(factLine(fid(i), texts[i] || itemText(i), { status }));
  }
  const body = [
    '---',
    `id: topic-${slug}`,
    `title: ${slug}`,
    'updated: 2026-11-01',
    'kind: topic',
    'state: active',
    '---',
    `# ${slug}`,
    '',
    `Intro line for ${slug}.`,
    '',
    ...(block ? [block, ''] : []),
    '## Facts',
    '',
    ...facts,
    '',
  ].join('\n');
  return put(root, `knowledge/topics/${slug}.md`, body);
}

const pageRel = (slug) => `knowledge/topics/${slug}.md`;

function blockOf(content) {
  const m = content.match(/<!-- node-summary[^>]*-->[\s\S]*?<!-- \/node-summary -->/);
  assert.ok(m, 'page has a node-summary block');
  return m[0];
}

const idsIn = (s) => s.match(/F-\d{4}/g) || [];

// the lines of the "Since the last refresh" section, up to the next heading or close
function sinceSection(content) {
  const block = blockOf(content);
  const m = block.match(/### Since the last refresh\n([\s\S]*?)(?=\n###|\n<!-- \/node-summary)/);
  assert.ok(m, 'block has a "Since the last refresh" section');
  return m[1];
}

// a simple due page: marker facts, cited 1..marker, `total` facts
function duePage(root, slug, { total, marker }) {
  const cited = Array.from({ length: marker }, (_, k) => k + 1);
  return summaryPage(root, slug, { total, block: summaryBlock({ marker, cited }) });
}

// ---------- merge-quality fixtures ----------

function writeGraph(root, nodes, edges) {
  put(root, 'portal/graph.json', JSON.stringify({
    nodes: nodes.map(({ id, n }) => ({
      id,
      facts: Array.from({ length: n }, (_, k) => ({ id: `${id}-f${k + 1}` })),
    })),
    edges: edges.map(([source, target]) => ({ source, target })),
  }));
}

// fixture 11: A(4)-B(3) joined, C(2) and D(1) isolated
function fixtureThin(root) {
  writeGraph(root, [{ id: 'A', n: 4 }, { id: 'B', n: 3 }, { id: 'C', n: 2 }, { id: 'D', n: 1 }], [['A', 'B']]);
  put(root, '.brain/last-merge.json', JSON.stringify({ merged: 10, rejected: 0, duplicates: 0 }));
}

// fixture 12: a triangle, healthy graph, poor merge yield
function fixtureYield(root) {
  writeGraph(root, [{ id: 'A', n: 2 }, { id: 'B', n: 2 }, { id: 'C', n: 2 }], [['A', 'B'], ['B', 'C'], ['A', 'C']]);
  put(root, '.brain/last-merge.json', JSON.stringify({ merged: 1, rejected: 3, duplicates: 0 }));
}

const demandRows = (root) => (exists(root, 'core/demands.jsonl')
  ? jsonlRows(root, 'core/demands.jsonl').map((l) => JSON.parse(l))
  : []);

// ---------- distill fixtures ----------

const entry = (date, title, tail = '') => `## ${date} — ${title}${tail}\n\nbody of the entry.\n`;

function writeOpsLog(root, entries) {
  put(root, 'knowledge/patterns/ops-log.md', `# Ops log\n\n${entries.join('\n')}`);
}

// ---------- dict-shadow fixtures ----------

function dictPage(root, name, terms) {
  const body = [
    '---',
    `id: dict-${name}`,
    `title: ${name}`,
    'kind: library',
    'state: active',
    '---',
    `# ${name}`,
    '',
    'Terms of this domain.',
    '',
    ...terms.flatMap((term) => [`## ${term}`, '', `Definition of ${term}.`, '']),
  ].join('\n');
  put(root, `knowledge/library/dictionaries/${name}.md`, body);
}

function factsPage(root, slug, facts) {
  const body = [
    '---',
    `id: topic-${slug}`,
    `title: ${slug}`,
    'kind: topic',
    'state: active',
    '---',
    `# ${slug}`,
    '',
    'Intro line.',
    '',
    '## Facts',
    '',
    ...facts.map(([id, text]) => factLine(id, text)),
    '',
  ].join('\n');
  put(root, `knowledge/topics/${slug}.md`, body);
}

const RESP_FACTS = [
  ['F-0101', 'RESP grows tax free beside TFSA and RRSP room'],
  ['F-0102', 'RESP grants sit apart from TFSA contributions and RRSP limits for the kids'],
  ['F-0103', 'combine RESP, TFSA and RRSP together every year in the family budget plan'],
];
const FHSA_FACTS = [
  ['F-0104', 'FHSA sits next to TFSA and RRSP for first homes'],
  ['F-0105', 'FHSA room is separate from TFSA and RRSP room'],
];

function financeFixture(root, { withFhsa = false } = {}) {
  dictPage(root, 'finance-ca', ['TFSA', 'RRSP']);
  factsPage(root, 'savings', withFhsa ? [...RESP_FACTS, ...FHSA_FACTS] : RESP_FACTS);
}

// recursive content hash of a directory ('' when missing)
function hashDir(dir) {
  if (!fs.existsSync(dir)) return '';
  const h = crypto.createHash('sha256');
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const abs = path.join(d, name);
      h.update(`${path.relative(dir, abs)}\n`);
      if (fs.statSync(abs).isDirectory()) walk(abs);
      else h.update(fs.readFileSync(abs));
    }
  };
  walk(dir);
  return h.digest('hex');
}

// ====================================================================
describe('summaries (e1)', () => {
  it('1. due at delta exactly 5: plan lists it, run refreshes and only appends', async (t) => {
    const root = mkRoot(t);
    duePage(root, 'widgets', { total: 10, marker: 5 });
    const before = read(root, pageRel('widgets'));
    const originalLines = blockOf(before).split('\n').filter((l) => l.trim() && !l.startsWith('<!-- node-summary'));

    const plan = await planSummaryRefresh({ root, now: NOW });
    const due = findPage(plan.due, 'widgets');
    assert.ok(due, 'widgets is due');
    assert.equal(due.delta, 5);
    assert.equal(due.markerFacts, 5);
    assert.equal(due.activeFacts, 10);

    const res = await runSummaries({ root, now: NOW });
    assert.equal(res.applied.length, 1);
    assert.ok(String(res.applied[0]).includes('widgets'));

    const after = read(root, pageRel('widgets'));
    const block = blockOf(after);
    assert.match(block, /<!-- node-summary v1 facts=10 /);
    const blockLines = new Set(block.split('\n'));
    for (const line of originalLines) assert.ok(blockLines.has(line), `original line survives verbatim: ${line}`);
    assert.deepEqual(idsIn(sinceSection(after)).sort(), ['F-0006', 'F-0007', 'F-0008', 'F-0009', 'F-0010']);
    assert.doesNotMatch(block, /further facts/);
    assert.equal(jsonlRows(root, '.brain/summary-refresh.jsonl').length, 1);
  });

  it('2. not due at delta 4', async (t) => {
    const root = mkRoot(t);
    duePage(root, 'widgets', { total: 9, marker: 5 });
    const plan = await planSummaryRefresh({ root, now: NOW });
    assert.equal(hasPage(plan.due, 'widgets'), false);
    assert.equal(hasPage(plan.staleNotDue, 'widgets'), true);
  });

  it('3. further-facts line is recomputed after a refresh', async (t) => {
    const root = mkRoot(t);
    const cited = Array.from({ length: 14 }, (_, k) => k + 1);
    summaryPage(root, 'big', { total: 26, block: summaryBlock({ marker: 21, cited, further: 12 }) });

    const plan = await planSummaryRefresh({ root, now: NOW });
    assert.equal(findPage(plan.due, 'big').delta, 5);
    await runSummaries({ root, now: NOW });

    const after = read(root, pageRel('big'));
    assert.deepEqual(idsIn(sinceSection(after)).sort(), ['F-0022', 'F-0023', 'F-0024', 'F-0025', 'F-0026']);
    const lines = blockOf(after).split('\n');
    assert.ok(lines.includes('7 further facts'), 'line reads exactly "7 further facts"');
    assert.ok(!lines.includes('12 further facts'));
  });

  it('4. an em-dash fact gets no bullet but still counts in further facts', async (t) => {
    const root = mkRoot(t);
    const cited = Array.from({ length: 10 }, (_, k) => k + 1);
    const texts = { 16: 'shipped gadget — beta stage' };
    summaryPage(root, 'dashy', { total: 18, texts, block: summaryBlock({ marker: 13, cited, further: 8 }) });

    const plan = await planSummaryRefresh({ root, now: NOW });
    assert.equal(findPage(plan.due, 'dashy').delta, 5);
    const res = await runSummaries({ root, now: NOW });
    assert.equal(res.applied.length, 1);

    const after = read(root, pageRel('dashy'));
    const block = blockOf(after);
    assert.match(block, /<!-- node-summary v1 facts=18 /);
    assert.ok(!block.includes('F-0016'), 'the em-dash fact is not cited');
    assert.ok(!block.includes('—'), 'no em-dash in the block');
    assert.deepEqual(idsIn(sinceSection(after)).sort(), ['F-0014', 'F-0015', 'F-0017', 'F-0018']);
    assert.ok(block.split('\n').includes('4 further facts'), '18 active - 14 cited = 4');
  });

  it('5. a block citing a superseded fact is refused, untouched, and not retried', async (t) => {
    const root = mkRoot(t);
    const cited = [1, 2, 3, 4, 5, 6, 7];
    summaryPage(root, 'stale', { total: 7, superseded: [7], block: summaryBlock({ marker: 1, cited }) });
    const before = fs.readFileSync(path.join(root, pageRel('stale')));

    const plan = await planSummaryRefresh({ root, now: NOW });
    assert.ok(hasPage(plan.due, 'stale'), '6 active - marker 1 = delta 5');

    const res = await runSummaries({ root, now: NOW });
    assert.deepEqual(res.applied, []);
    const refused = findPage(res.refused, 'stale');
    assert.ok(refused, 'refused entry exists');
    assert.ok(typeof refused.reason === 'string' && refused.reason.length > 0);
    assert.ok(fs.readFileSync(path.join(root, pageRel('stale'))).equals(before), 'page byte-identical');

    const again = await runSummaries({ root, now: NOW });
    assert.ok(hasPage(again.skippedRefusals, 'stale'), 'second run lists it as a skipped refusal');
    assert.deepEqual(again.applied, []);
    assert.ok(fs.readFileSync(path.join(root, pageRel('stale'))).equals(before));
  });

  it('6. a page with facts but no block is reported missing, never created', async (t) => {
    const root = mkRoot(t);
    summaryPage(root, 'bare', { total: 7, block: null });
    const before = read(root, pageRel('bare'));

    const plan = await planSummaryRefresh({ root, now: NOW });
    const missing = findPage(plan.missing, 'bare');
    assert.ok(missing);
    assert.equal(missing.facts, 7);
    assert.equal(hasPage(plan.due, 'bare'), false);

    await runSummaries({ root, now: NOW });
    const after = read(root, pageRel('bare'));
    assert.equal(after, before);
    assert.ok(!after.includes('node-summary'));
  });

  it('7. cap: four due pages, default limit applies exactly three, largest delta first', async (t) => {
    const root = mkRoot(t);
    duePage(root, 'p-a', { total: 10, marker: 5 }); // delta 5
    duePage(root, 'p-b', { total: 11, marker: 5 }); // delta 6
    duePage(root, 'p-c', { total: 12, marker: 5 }); // delta 7
    duePage(root, 'p-d', { total: 12, marker: 4 }); // delta 8

    const res = await runSummaries({ root, now: NOW });
    assert.equal(res.applied.length, 3);
    assert.deepEqual(res.applied.map((p) => ['p-d', 'p-c', 'p-b', 'p-a'].find((s) => String(p).includes(s))), ['p-d', 'p-c', 'p-b']);
    assert.match(read(root, pageRel('p-a')), /node-summary v1 facts=5 /, 'the smallest delta is left alone');
  });

  it('8. dryRun writes nothing', async (t) => {
    const root = mkRoot(t);
    duePage(root, 'widgets', { total: 10, marker: 5 });
    const before = read(root, pageRel('widgets'));
    const res = await runSummaries({ root, now: NOW, dryRun: true });
    assert.deepEqual(res.applied, []);
    assert.ok(hasPage(res.due, 'widgets'));
    assert.equal(read(root, pageRel('widgets')), before);
    assert.equal(exists(root, '.brain/summary-refresh.jsonl'), false);
  });

  it('9. a held merge lock blocks every refresh', async (t) => {
    const root = mkRoot(t);
    duePage(root, 'p-a', { total: 10, marker: 5 });
    duePage(root, 'p-b', { total: 11, marker: 5 });
    const beforeA = read(root, pageRel('p-a'));
    put(root, '.brain/merge.lock', String(process.pid));

    const res = await runSummaries({ root, now: NOW });
    assert.deepEqual(res.applied, []);
    for (const slug of ['p-a', 'p-b']) {
      const refused = findPage(res.refused, slug);
      assert.ok(refused, `${slug} refused`);
      assert.match(refused.reason, /merge[ .-]?lock/i);
    }
    assert.equal(read(root, pageRel('p-a')), beforeA);
  });

  it('10. BRAIN_WRITES=0 turns an undefined dryRun into a no-write run', async (t) => {
    const root = mkRoot(t);
    duePage(root, 'widgets', { total: 10, marker: 5 });
    const before = read(root, pageRel('widgets'));
    const prior = process.env.BRAIN_WRITES;
    process.env.BRAIN_WRITES = '0';
    try {
      const res = await runSummaries({ root, now: NOW });
      assert.deepEqual(res.applied, []);
    } finally {
      if (prior === undefined) delete process.env.BRAIN_WRITES;
      else process.env.BRAIN_WRITES = prior;
    }
    assert.equal(read(root, pageRel('widgets')), before);
    assert.equal(exists(root, '.brain/summary-refresh.jsonl'), false);
  });
});

// ====================================================================
describe('merge-quality (e2)', () => {
  it('11. exact metrics on the known fixture', async (t) => {
    const root = mkRoot(t);
    fixtureThin(root);
    const m = await computeMergeQuality({ root });
    assert.equal(m.facts, 10);
    assert.equal(m.orphanFacts, 3);
    assert.equal(m.orphanRate, 0.3);
    assert.equal(m.clusterCoverage, 0.7);
    assert.equal(m.thinFacts, 10);
    assert.equal(m.thinFactRate, 1);
    assert.equal(m.merge.yield, 1);
    assert.equal(m.poor, true);
    assert.deepEqual(m.reasons, ['thin-fact-rate']);
  });

  it('12. merge yield alone can make it poor', async (t) => {
    const root = mkRoot(t);
    fixtureYield(root);
    const m = await computeMergeQuality({ root });
    assert.equal(m.thinFactRate, 0);
    assert.equal(m.merge.yield, 0.25);
    assert.equal(m.poor, true);
    assert.deepEqual(m.reasons, ['merge-yield']);
  });

  it('13. the demand is filed once, then deduped', async (t) => {
    const root = mkRoot(t);
    fixtureThin(root);
    const first = await runMergeQuality({ root, now: NOW });
    const second = await runMergeQuality({ root, now: NOW });
    assert.equal(first.demand, 'filed');
    assert.equal(second.demand, 'deduped');
    const rows = demandRows(root).filter((r) => String(r.statement).includes('merge-quality:thin-fact-rate'));
    assert.equal(rows.length, 1);
    assert.equal(demandRows(root).length, 1);
    assert.equal(rows[0].source, 'core');
    assert.equal(rows[0].kind, 'brainstorm');
  });

  it('14. a different reason set gets its own token and its own demand', async (t) => {
    const root = mkRoot(t);
    fixtureThin(root);
    assert.equal((await runMergeQuality({ root, now: NOW })).demand, 'filed');
    fixtureYield(root);
    const second = await runMergeQuality({ root, now: NOW });
    assert.equal(second.demand, 'filed');
    const rows = demandRows(root);
    assert.equal(rows.length, 2);
    assert.ok(rows.some((r) => String(r.statement).includes('merge-quality:merge-yield')));
  });

  it('15. the core demand ceiling refuses a new demand', async (t) => {
    const root = mkRoot(t);
    for (let i = 0; i < CORE_CEILING; i += 1) {
      const r = addDemand({ root, kind: 'brainstorm', statement: `ceiling seed demand ${i}`, rationale: 'fixture seed', budget: 0.01, source: 'core' });
      assert.equal(r.ok, true, `seed ${i} filed`);
    }
    fixtureThin(root);
    const res = await runMergeQuality({ root, now: NOW });
    assert.equal(res.demand, 'refused');
    assert.equal(demandRows(root).length, CORE_CEILING);
  });

  it('16. missing or malformed last-merge.json leaves merge null and never throws', async (t) => {
    const missing = mkRoot(t);
    fixtureThin(missing);
    fs.rmSync(path.join(missing, '.brain/last-merge.json'));
    const a = await computeMergeQuality({ root: missing });
    assert.equal(a.merge, null);
    assert.equal(a.poor, true);
    assert.deepEqual(a.reasons, ['thin-fact-rate']);

    const malformed = mkRoot(t);
    fixtureThin(malformed);
    put(malformed, '.brain/last-merge.json', '{oops');
    const b = await computeMergeQuality({ root: malformed });
    assert.equal(b.merge, null);
    assert.equal(b.poor, true);
    assert.deepEqual(b.reasons, ['thin-fact-rate']);
  });

  it('17. one record per run, and the constants are pinned', async (t) => {
    const root = mkRoot(t);
    fixtureThin(root);
    await runMergeQuality({ root, now: NOW });
    const lines = jsonlRows(root, '.brain/merge-quality.jsonl');
    assert.equal(lines.length, 1);
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.facts, 10);
    assert.equal(rec.orphanRate, 0.3);
    assert.equal(rec.clusterCoverage, 0.7);
    assert.equal(rec.thinFactRate, 1);

    assert.equal(THRESHOLDS.ORPHAN_RATE_MAX, 0.60);
    assert.equal(THRESHOLDS.CLUSTER_COVERAGE_MIN, 0.35);
    assert.equal(THRESHOLDS.THIN_FACT_RATE_MAX, 0.40);
    assert.equal(THRESHOLDS.MERGE_YIELD_MIN, 0.50);
    assert.equal(SUMMARY_MIN_DELTA, 5);
    assert.equal(DISTILL_MIN_REPEATS, 3);
    assert.equal(DISTILL_WINDOW_DAYS, 45);
    assert.equal(DICT_MIN_FACTS, 3);
    for (const k of ['summaries', 'mergeQuality', 'distill', 'dictShadow']) assert.ok(k in EFFECTS, `EFFECTS.${k}`);
  });
});

// ====================================================================
describe('distill (e3)', () => {
  it('18. ripe key drafts a parked playbook; excluded and rare keys do not', async (t) => {
    const root = mkRoot(t);
    const entries = [
      entry('2026-11-10T06:35Z', 'widget polish', ' (2 facts)'),
      entry('2026-11-12 ~14:10 PT', 'widget polish'),
      entry('2026-11-15T09:00Z', 'Widget-Polish', ' (1 facts)'),
      ...[1, 2, 3, 4, 5].map((n) => entry(`2026-11-0${n}T06:35Z`, 'driver monitoring run', ' (1 facts)')),
      entry('2026-11-11T08:00Z', 'rare thing'),
      entry('2026-11-13 ~10:00 PT', 'rare thing'),
      '## 2026-11-14 no separator here\n\nbody.\n',
    ];
    writeOpsLog(root, entries);

    const plan = await planDistill({ root, now: NOW });
    const ripe = plan.ripe.find((r) => r.slug === 'widget-polish');
    assert.ok(ripe, 'widget-polish is ripe');
    assert.equal(ripe.count, 3);
    assert.equal(plan.ripe.length, 1);
    assert.ok(plan.unparsed >= 1);
    assert.equal(plan.scanned, 11);

    const res = await runDistill({ root, now: NOW });
    assert.deepEqual(res.drafted, ['widget-polish']);
    const draft = read(root, 'reports/playbook-drafts/widget-polish.md');
    assert.match(draft, /status: parked-draft/);
    for (const d of ['2026-11-10', '2026-11-12', '2026-11-15']) assert.ok(draft.includes(d), `draft lists ${d}`);
    assert.equal(exists(root, 'reports/playbook-drafts/driver-monitoring-run.md'), false);
    assert.equal(exists(root, 'reports/playbook-drafts/rare-thing.md'), false);
    assert.equal(jsonlRows(root, '.brain/distill.jsonl').length, 1);
  });

  it('19. the window honours --now', async (t) => {
    const root = mkRoot(t);
    writeOpsLog(root, [
      entry('2026-09-20T06:00Z', 'widget polish'),
      entry('2026-11-10T06:00Z', 'widget polish'),
      entry('2026-11-12T06:00Z', 'widget polish'),
      entry('2026-11-15T06:00Z', 'widget polish'),
    ]);
    const late = await planDistill({ root, now: NOW });
    assert.equal(late.ripe.find((r) => r.slug === 'widget-polish').count, 3);

    const early = await planDistill({ root, now: new Date('2026-10-20T12:00:00Z') });
    assert.equal(early.ripe.some((r) => r.slug === 'widget-polish'), false, 'one in-window entry is not ripe');
  });

  it('20. no re-draft: the second run drafts nothing and leaves the file alone', async (t) => {
    const root = mkRoot(t);
    writeOpsLog(root, [
      entry('2026-11-10T06:00Z', 'widget polish'),
      entry('2026-11-12T06:00Z', 'widget polish'),
      entry('2026-11-15T06:00Z', 'widget polish'),
    ]);
    const first = await runDistill({ root, now: NOW });
    assert.deepEqual(first.drafted, ['widget-polish']);
    const content = read(root, 'reports/playbook-drafts/widget-polish.md');
    const second = await runDistill({ root, now: NOW });
    assert.deepEqual(second.drafted, []);
    assert.equal(read(root, 'reports/playbook-drafts/widget-polish.md'), content);
  });

  it('21. cap: three ripe keys with limit 1 drafts one and reports two capped', async (t) => {
    const root = mkRoot(t);
    writeOpsLog(root, ['alpha task', 'beta task', 'gamma task'].flatMap((title) => [
      entry('2026-11-10T06:00Z', title),
      entry('2026-11-12T06:00Z', title),
      entry('2026-11-14T06:00Z', title),
    ]));
    const res = await runDistill({ root, now: NOW, limit: 1 });
    assert.equal(res.drafted.length, 1);
    assert.equal(res.ripeButCapped.length, 2);
    const all = new Set([...res.drafted, ...res.ripeButCapped]);
    assert.deepEqual([...all].sort(), ['alpha-task', 'beta-task', 'gamma-task']);
  });

  it('22. slug safety: path characters never escape the drafts directory', async (t) => {
    const root = mkRoot(t);
    const title = '../evil/path..name';
    writeOpsLog(root, [
      entry('2026-11-10T06:00Z', title),
      entry('2026-11-12T06:00Z', title),
      entry('2026-11-14T06:00Z', title),
    ]);
    const res = await runDistill({ root, now: NOW });
    assert.equal(res.drafted.length, 1);
    const slug = res.drafted[0];
    assert.match(slug, /^[a-z0-9-]+$/);
    const drafts = path.join(root, 'reports', 'playbook-drafts');
    const resolved = path.resolve(drafts, `${slug}.md`);
    assert.ok(resolved.startsWith(drafts + path.sep));
    assert.ok(fs.existsSync(resolved));
    assert.deepEqual(fs.readdirSync(drafts), [`${slug}.md`]);
  });

  it('23. drafting never creates anything under skills/', async (t) => {
    const root = mkRoot(t);
    writeOpsLog(root, [
      entry('2026-11-10T06:00Z', 'widget polish'),
      entry('2026-11-12T06:00Z', 'widget polish'),
      entry('2026-11-15T06:00Z', 'widget polish'),
    ]);
    await runDistill({ root, now: NOW });
    const skills = path.join(root, 'skills');
    assert.ok(!fs.existsSync(skills) || fs.readdirSync(skills).length === 0);
  });
});

// ====================================================================
describe('dict-shadow (e4)', () => {
  it('24. an acronym in three qualifying facts becomes a candidate', async (t) => {
    const root = mkRoot(t);
    financeFixture(root);
    const plan = await planDictShadow({ root });
    const dom = plan.domains.find((d) => d.domain === 'finance-ca');
    assert.ok(dom, 'finance-ca domain present');
    const resp = dom.candidates.find((c) => c.term === 'RESP');
    assert.ok(resp, 'RESP is a candidate');
    assert.equal(resp.count, 3);
    assert.equal(resp.definition, RESP_FACTS[0][1], 'definition is the shortest qualifying fact');
    assert.deepEqual([...resp.factIds].sort(), ['F-0101', 'F-0102', 'F-0103']);
  });

  it('25. known terms are never candidates and two facts is below the floor', async (t) => {
    const root = mkRoot(t);
    financeFixture(root, { withFhsa: true });
    const plan = await planDictShadow({ root });
    const terms = plan.domains.flatMap((d) => d.candidates.map((c) => c.term));
    assert.ok(terms.includes('RESP'));
    assert.ok(!terms.includes('TFSA'), 'TFSA is already a term');
    assert.ok(!terms.includes('RRSP'), 'RRSP is already a term');
    assert.ok(!terms.includes('FHSA'), 'FHSA has only 2 qualifying facts');
  });

  it('26. a people-page title is not a candidate', async (t) => {
    const root = mkRoot(t);
    dictPage(root, 'finance-ca', ['TFSA', 'RRSP']);
    factsPage(root, 'advice', [
      ['F-0201', 'advisor Jordan Rivers reviewed the Tax Shelter mix across TFSA and RRSP'],
      ['F-0202', 'advisor Jordan Rivers moved the Tax Shelter money between TFSA and RRSP accounts'],
      ['F-0203', 'advisor Jordan Rivers compared the Tax Shelter rules for TFSA against RRSP'],
    ]);
    put(root, 'knowledge/people/jordan-rivers.md', [
      '---', 'id: person-jordan-rivers', 'title: Jordan Rivers', 'kind: person', 'state: active', '---',
      '# Jordan Rivers', '', 'Advisor.', '', '## Facts', '', '',
    ].join('\n'));

    const plan = await planDictShadow({ root });
    const terms = plan.domains.flatMap((d) => d.candidates.map((c) => c.term));
    assert.ok(terms.includes('Tax Shelter'), 'a non-person phrase still qualifies');
    assert.ok(!terms.includes('Jordan Rivers'), 'the person title is excluded');
  });

  it('27. runDictShadow writes only reports/ and .brain/', async (t) => {
    const root = mkRoot(t);
    financeFixture(root);
    put(root, 'inbox/note.md', 'pending proposal\n');
    put(root, 'core/hot.md', 'hot page\n');
    const before = ['inbox', 'knowledge', 'core'].map((d) => hashDir(path.join(root, d)));

    const res = await runDictShadow({ root, now: NOW });
    const dom = res.domains.find((d) => d.domain === 'finance-ca');
    assert.equal(dom.candidates, 1);
    assert.deepEqual(dom.terms, ['RESP']);

    const report = read(root, 'reports/dict-shadow/finance-ca-2026-11-19.md');
    assert.ok(report.includes('RESP'));
    assert.equal(jsonlRows(root, '.brain/dict-shadow.jsonl').length, 1);
    const after = ['inbox', 'knowledge', 'core'].map((d) => hashDir(path.join(root, d)));
    assert.deepEqual(after, before);
  });

  it('28. dryRun writes nothing', async (t) => {
    const root = mkRoot(t);
    financeFixture(root);
    const res = await runDictShadow({ root, now: NOW, dryRun: true });
    assert.equal(res.domains.length, 1);
    assert.equal(exists(root, 'reports/dict-shadow'), false);
    assert.equal(exists(root, '.brain/dict-shadow.jsonl'), false);
  });
});

// ====================================================================
describe('nightly / CLI', () => {
  it('29. an empty tree resolves with all-zero counts', async (t) => {
    const root = mkRoot(t);
    fs.mkdirSync(path.join(root, 'knowledge'), { recursive: true });
    const res = await runNightly({ root, now: NOW });
    for (const key of ['due', 'staleNotDue', 'missing', 'skippedRefusals', 'applied', 'refused']) {
      assert.deepEqual(res.summaries[key], [], `summaries.${key}`);
    }
    assert.equal(res.mergeQuality.facts, 0);
    assert.equal(res.mergeQuality.merge, null);
    assert.deepEqual(res.distill.drafted, []);
    assert.deepEqual(res.distill.ripeButCapped, []);
    assert.equal(res.distill.scanned, 0);
    assert.equal(res.distill.unparsed, 0);
    assert.deepEqual(res.dictShadow.domains, []);
  });

  it('30. the CLI prints one line for merge-quality and accepts --dry-run', (t) => {
    const env = { ...process.env };
    delete env.BRAIN_WRITES;

    const root = mkRoot(t);
    fixtureThin(root);
    const mq = spawnSync(process.execPath, [CLI, 'merge-quality', '--root', root], { encoding: 'utf8', env });
    assert.equal(mq.status, 0, mq.stderr);
    assert.equal(mq.stdout.split('\n').filter((l) => l.trim()).length, 1);

    const empty = mkRoot(t);
    fs.mkdirSync(path.join(empty, 'knowledge'), { recursive: true });
    const sm = spawnSync(process.execPath, [CLI, 'summaries', '--root', empty, '--dry-run'], { encoding: 'utf8', env });
    assert.equal(sm.status, 0, sm.stderr);
  });
});
