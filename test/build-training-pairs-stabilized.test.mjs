/**
 * test/build-training-pairs-stabilized.test.mjs
 *
 * Refresh lane 3 (2026-11-16d): stabilized merge-segments in the
 * pair builder. Written by the lane coordinator (Max) BEFORE the
 * build (QA separation); the builder may not edit this file.
 *
 * Pinned behaviour for scripts/build-training-pairs.mjs:
 *  - SEGMENT SCOPE: a merge hub emits segment pairs only when it
 *    has 2..3 DISTINCT direct superseded_by constituents. The
 *    constituent count comes from the UNFILTERED supersession
 *    map: people-area and inactive constituents count toward a
 *    hub's size (a hub whose 4th constituent is a people-area
 *    fact is OUT of scope).
 *  - PER-HUB CAP: at most 2 segment pairs per hub, taken in the
 *    builder's deterministic emission order (facts in sorted-path
 *    order, resolved-target route before resolved-mined, arrows
 *    in text order); first two emitted win. The cap counter
 *    increments only after every emitSegment guard has passed —
 *    a guard-rejected candidate never consumes a slot.
 *  - FIXED NEGATIVES: buildPairs({fixedNegatives}) reuses a
 *    reference negative set instead of the seeded draw. Reference
 *    rows are validated in order against the post-fence ACTIVE
 *    corpus clean texts: a row whose anchor or positive text is
 *    not an active post-fence corpus text (missing, inactive, or
 *    people-area) is dropped; a row whose unordered key collides
 *    with a positive key is dropped; duplicate keys keep the
 *    first. Non-NEG rows in the reference are ignored. Stats
 *    record negatives_fixed, negatives_reference (NEG rows seen),
 *    negatives_dropped (missing + colliding + duplicate) and
 *    negatives_reference_sha256 (sha256 of the canonical JSON of
 *    the reference NEG rows as received). Positives are identical
 *    with and without fixed mode; the fixed set need NOT balance
 *    the positives (that imbalance is the point of the mode).
 *  - loadFixedNegatives(path) reads a pairs-train.jsonl reference
 *    file and throws loudly on a missing file, a malformed JSON
 *    line, or a row without string anchor/positive/tag — there is
 *    never a silent fallback to the seeded draw.
 *  - Default mode (no fixedNegatives) is unchanged: seeded
 *    negatives, balanced with the positives.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { buildPairs, loadFixedNegatives } from '../scripts/build-training-pairs.mjs';

const line = (id, text, meta = 'status:active') =>
  `[${id}] recorded:2026-10-22 ${meta} | ${text} | src:muse conf:stated key:k-${id} ev:e`;
const sup = (by) => `status:superseded superseded_by:${by}`;
const segs = (rows) => rows.filter((r) => r.tag.endsWith('#segment'));

function fixtureScope() {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'pairs-stab-scope-'));
  const topics = path.join(root, 'knowledge', 'topics');
  const projects = path.join(root, 'knowledge', 'projects');
  const people = path.join(root, 'knowledge', 'people');
  const lib = path.join(root, 'knowledge', 'library');
  for (const d of [topics, projects, people]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(lib, 'dictionaries'), { recursive: true });
  fs.writeFileSync(path.join(topics, 'a.md'), [
    // hub with exactly 3 constituents: in scope
    line('F-6001', 'Anchor one → SUPPORTS [F-6002]'),
    line('F-6002', 'Part alpha text', sup('F-6010')),
    line('F-6003', 'Part beta text', sup('F-6010')),
    line('F-6004', 'Part gamma text', sup('F-6010')),
    line('F-6010', 'Hub three text'),
    // hub with 4 constituents: out of scope
    line('F-6021', 'Anchor big → SUPPORTS [F-6022]'),
    line('F-6022', 'Big part one text', sup('F-6030')),
    line('F-6023', 'Big part two text', sup('F-6030')),
    line('F-6024', 'Big part three text', sup('F-6030')),
    line('F-6025', 'Big part four text', sup('F-6030')),
    line('F-6030', 'Hub four text'),
    // hub with 4 constituents, the 4th in the people area: the
    // people constituent still counts, so out of scope
    line('F-6041', 'Anchor counted → SUPPORTS [F-6042]'),
    line('F-6042', 'Counted part one text', sup('F-6050')),
    line('F-6043', 'Counted part two text', sup('F-6050')),
    line('F-6044', 'Counted part three text', sup('F-6050')),
    line('F-6050', 'Hub counted text'),
    // cap hub: 2 constituents, 3 candidate arrows in line order
    line('F-6061', 'Cap anchor first → SUPPORTS [F-6063]'),
    line('F-6062', 'Cap anchor second → SUPPORTS [F-6064]'),
    line('F-6065', 'Cap anchor third → SUPPORTS [F-6063]'),
    line('F-6063', 'Cap part one text', sup('F-6070')),
    line('F-6064', 'Cap part two text', sup('F-6070')),
    line('F-6070', 'Cap hub text'),
    // slot hub: first candidate is guard-rejected (its text equals
    // the hub text) and must not consume a cap slot
    line('F-6081', 'Slot anchor blocked → SUPPORTS [F-6083]'),
    line('F-6084', 'Slot anchor one → SUPPORTS [F-6085]'),
    line('F-6086', 'Slot anchor two → SUPPORTS [F-6085]'),
    line('F-6083', 'Slot hub text', sup('F-6090')),
    line('F-6085', 'Slot part one text', sup('F-6090')),
    line('F-6090', 'Slot hub text'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(people, 'p.md'), [
    line('F-6045', 'Counted people part text', sup('F-6050')),
  ].join('\n') + '\n');
  const proj = [];
  for (let i = 0; i < 6; i++) proj.push(line(`F-610${i}`, `Scope project note ${i}`));
  fs.writeFileSync(path.join(projects, 'b.md'), proj.join('\n') + '\n');
  fs.writeFileSync(path.join(lib, 'aliases.json'), JSON.stringify({ groups: [] }));
  return root;
}

function fixtureFixed() {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'pairs-stab-fixed-'));
  const topics = path.join(root, 'knowledge', 'topics');
  const projects = path.join(root, 'knowledge', 'projects');
  const people = path.join(root, 'knowledge', 'people');
  const lib = path.join(root, 'knowledge', 'library');
  for (const d of [topics, projects, people]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(lib, 'dictionaries'), { recursive: true });
  fs.writeFileSync(path.join(topics, 'a.md'), [
    line('F-7001', 'Fixed anchor claim → SUPPORTS [F-7002]'),
    line('F-7002', 'Fixed old part text', sup('F-7003')),
    line('F-7004', 'Fixed other part text', sup('F-7003')),
    line('F-7003', 'Fixed hub text'),
    line('F-7012', 'Topic extra claim'),
    line('F-7013', 'Topic more claim'),
    line('F-7014', 'Zebra unrelated claim → CONTEXT [F-7015]'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(projects, 'b.md'), [
    line('F-7010', 'Project fixed note'),
    line('F-7011', 'Project second note'),
    line('F-7015', 'Yak unrelated note'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(people, 'p.md'), [
    line('F-7020', 'Private person fixed text'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(lib, 'aliases.json'), JSON.stringify({ groups: [] }));
  return root;
}

// Reference negative set for fixtureFixed: 6 NEG rows (2 kept,
// 4 dropped) + 1 non-NEG row (ignored).
const REFERENCE = [
  { anchor: 'Project fixed note', positive: 'Topic extra claim', tag: 'NEG' },
  { anchor: 'Topic more claim', positive: 'Project second note', tag: 'NEG' },
  // dropped: 'Fixed old part text' is an inactive (superseded) text
  { anchor: 'Fixed old part text', positive: 'Topic extra claim', tag: 'NEG' },
  // dropped: 'Private person fixed text' is a people-area text
  { anchor: 'Private person fixed text', positive: 'Topic extra claim', tag: 'NEG' },
  // dropped: collides with the positive pair F-7001 -> F-7003
  { anchor: 'Fixed anchor claim', positive: 'Fixed hub text', tag: 'NEG' },
  // dropped: duplicate key of the first row
  { anchor: 'Topic extra claim', positive: 'Project fixed note', tag: 'NEG' },
  // ignored: not a NEG row
  { anchor: 'Project fixed note', positive: 'Topic more claim', tag: 'F-7010->F-7012' },
];

describe('stabilized merge-segments: hub scope', () => {
  it('emits segments for a hub with exactly 3 constituents', () => {
    const { positives } = buildPairs({ root: fixtureScope(), excludeAreas: ['people'] });
    const hit = positives.find((r) => r.tag === 'F-6001->F-6002#segment');
    assert.ok(hit, 'missing segment F-6001->F-6002#segment');
    assert.equal(hit.positive, 'Part alpha text');
  });

  it('emits no segments for a hub with 4 constituents', () => {
    const { positives } = buildPairs({ root: fixtureScope(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-6021->F-6030'), 'main pair F-6021->F-6030 missing');
    assert.ok(!segs(positives).some((r) => r.anchor.startsWith('Anchor big')),
      'segment emitted for a 4-constituent hub');
  });

  it('counts people-area constituents toward the hub size', () => {
    const { positives } = buildPairs({ root: fixtureScope(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-6041->F-6050'), 'main pair F-6041->F-6050 missing');
    assert.ok(!segs(positives).some((r) => r.anchor.startsWith('Anchor counted')),
      'segment emitted: people constituent was not counted toward hub size');
  });
});

describe('stabilized merge-segments: per-hub cap', () => {
  it('keeps exactly the first two candidates per hub, in emission order', () => {
    const { positives } = buildPairs({ root: fixtureScope(), excludeAreas: ['people'] });
    const tags = segs(positives).map((r) => r.tag);
    assert.ok(tags.includes('F-6061->F-6063#segment'), 'first cap candidate missing');
    assert.ok(tags.includes('F-6062->F-6064#segment'), 'second cap candidate missing');
    assert.ok(!tags.includes('F-6065->F-6063#segment'), 'third cap candidate was not capped');
  });

  it('does not let a guard-rejected candidate consume a cap slot', () => {
    const { positives } = buildPairs({ root: fixtureScope(), excludeAreas: ['people'] });
    const tags = segs(positives).map((r) => r.tag);
    assert.ok(!tags.includes('F-6081->F-6083#segment'), 'identical-text segment emitted');
    assert.ok(tags.includes('F-6084->F-6085#segment'), 'first valid slot candidate missing');
    assert.ok(tags.includes('F-6086->F-6085#segment'),
      'second valid slot candidate missing: the rejected candidate consumed its slot');
  });

  it('applies the cap per hub, not globally', () => {
    const { positives, stats } = buildPairs({ root: fixtureScope(), excludeAreas: ['people'] });
    // scope fixture: hub F-6010 emits 1, cap hub F-6070 emits 2,
    // slot hub F-6090 emits 2; big + counted hubs emit 0.
    assert.equal(stats.relation_merge_segment, 5,
      `expected 5 segments across hubs, got ${stats.relation_merge_segment}`);
    assert.equal(segs(positives).length, 5);
  });
});

describe('fixed negatives', () => {
  it('reuses the reference set verbatim, dropping invalid rows with a count', () => {
    const { negatives, stats } = buildPairs({
      root: fixtureFixed(), excludeAreas: ['people'], fixedNegatives: REFERENCE,
    });
    assert.deepEqual(negatives, [
      { anchor: 'Project fixed note', positive: 'Topic extra claim', tag: 'NEG' },
      { anchor: 'Topic more claim', positive: 'Project second note', tag: 'NEG' },
    ]);
    assert.equal(stats.negatives_fixed, true);
    assert.equal(stats.negatives_reference, 6, 'reference count must cover NEG rows only');
    assert.equal(stats.negatives_dropped, 4,
      'drops: 1 inactive text + 1 people text + 1 positive collision + 1 duplicate');
    assert.equal(stats.negatives, negatives.length);
    assert.match(stats.negatives_reference_sha256, /^[0-9a-f]{64}$/);
  });

  it('leaves positives identical to default mode and does not force balance', () => {
    const root = fixtureFixed();
    const fixed = buildPairs({ root, excludeAreas: ['people'], fixedNegatives: REFERENCE });
    const plain = buildPairs({ root, excludeAreas: ['people'] });
    assert.equal(JSON.stringify(fixed.positives), JSON.stringify(plain.positives));
    assert.equal(plain.negatives.length, plain.positives.length, 'default mode must balance');
    assert.notEqual(fixed.negatives.length, fixed.positives.length,
      'fixed mode must not top up or trim the reference set to force balance');
  });

  it('throws on a malformed reference row instead of falling back', () => {
    assert.throws(
      () => buildPairs({ root: fixtureFixed(), excludeAreas: ['people'], fixedNegatives: [{ anchor: 42, positive: 'x', tag: 'NEG' }] }),
      /fixedNegatives/,
    );
    assert.throws(
      () => buildPairs({ root: fixtureFixed(), excludeAreas: ['people'], fixedNegatives: 'not-an-array' }),
      /fixedNegatives/,
    );
  });
});

describe('loadFixedNegatives', () => {
  it('loads NEG and non-NEG rows from a pairs file, schema-checked', () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'pairs-stab-load-'));
    const p = path.join(dir, 'pairs-train.jsonl');
    fs.writeFileSync(p, REFERENCE.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const rows = loadFixedNegatives(p);
    assert.equal(rows.length, REFERENCE.length);
    assert.deepEqual(rows[0], REFERENCE[0]);
  });

  it('throws on a missing file', () => {
    assert.throws(() => loadFixedNegatives(path.join(tmpdir(), 'no-such-pairs-file.jsonl')), /fixed negatives/);
  });

  it('throws on a malformed JSON line', () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'pairs-stab-load-'));
    const p = path.join(dir, 'bad.jsonl');
    fs.writeFileSync(p, '{"anchor":"a","positive":"b","tag":"NEG"}\nnot json\n');
    assert.throws(() => loadFixedNegatives(p), /fixed negatives/);
  });

  it('throws on a row without string anchor/positive/tag', () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'pairs-stab-load-'));
    const p = path.join(dir, 'bad2.jsonl');
    fs.writeFileSync(p, '{"anchor":"a","positive":7,"tag":"NEG"}\n');
    assert.throws(() => loadFixedNegatives(p), /fixed negatives/);
  });
});
