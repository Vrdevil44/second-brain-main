/**
 * test/build-training-pairs-merge-segment.test.mjs
 *
 * Refresh lane 2 (2026-11-16c): merge-segment pairs in the pair
 * builder. Written by the lane coordinator (Max) BEFORE the build
 * (QA separation); the builder may not edit this file.
 *
 * Pinned behaviour for scripts/build-training-pairs.mjs buildPairs():
 *  - A merge hub is a corpus fact with >=2 DISTINCT direct
 *    superseded_by pointers at it (transitive chain ancestors do
 *    NOT count; a pure chain A->B->C leaves C with one inbound
 *    pointer, so C is not a hub).
 *  - When a relation pair's positive terminal is a hub, ALSO emit a
 *    segment pair: same anchor, the arrow's ORIGINAL target fact's
 *    own cleaned text as the positive, tag `${src}->${orig}#segment`.
 *  - The original target must be a superseded fact whose area passes
 *    the same excludeAreas filter (a people-area original emits no
 *    segment and its text never appears in any row).
 *  - Guards: orig != terminal, orig != src, segment text != the
 *    terminal's clean text, arrows stripped from the segment text.
 *  - The direct route never emits segments; a mined arrow whose
 *    target IS the terminal emits the main pair only.
 *  - Segments are deduplicated across routes and counted in
 *    stats.relation_merge_segment; relation_pairs keeps its lane-1
 *    meaning (direct + resolved_target + resolved_mined) and the
 *    negatives still balance the positives.
 *
 * Lane-3 amendment (2026-11-16d, coordinator hand): the recipe now
 * scopes segment hubs to 2..3 DISTINCT direct constituents and caps
 * segments at 2 per hub (pinned in
 * test/build-training-pairs-stabilized.test.mjs). This file's
 * fixture originally gave F-5010 six direct constituents and
 * expected 4 segments from it — both revoked by lane 3. The fixture
 * is amended so each hub sits inside the lane-3 scope (F-5010: 3
 * constituents; new hub F-5100: 3 constituents) and emits exactly 2
 * segments, preserving every mechanic pinned below and the pinned
 * total relation_merge_segment === 4. On the pre-lane-3 builder
 * this amended file passes (each hub emits exactly 2 segments
 * anyway): the amendment proves the mechanics are preserved;
 * fail-first for scope/cap lives in the stabilized test file.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { buildPairs } from '../scripts/build-training-pairs.mjs';

const line = (id, text, meta = 'status:active') =>
  `[${id}] recorded:2026-10-22 ${meta} | ${text} | src:muse conf:stated key:k-${id} ev:e`;
const sup = (by) => `status:superseded superseded_by:${by}`;

function fixtureRoot() {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'pairs-seg-'));
  const topics = path.join(root, 'knowledge', 'topics');
  const projects = path.join(root, 'knowledge', 'projects');
  const people = path.join(root, 'knowledge', 'people');
  const lib = path.join(root, 'knowledge', 'library');
  for (const d of [topics, projects, people]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(lib, 'dictionaries'), { recursive: true });
  fs.writeFileSync(path.join(topics, 'a.md'), [
    // hub: F-5010 has exactly 3 direct inbound pointers
    // (F-5002, F-5003, F-5031) — inside the lane-3 2..3 scope
    line('F-5001', 'Anchor claim about sprockets → SUPPORTS [F-5002]'),
    line('F-5002', 'Sprocket part one focused text', sup('F-5010')),
    line('F-5003', 'Sprocket part two focused text', sup('F-5010')),
    line('F-5010', 'Sprocket merged hub text combining both parts'),
    // non-hub: F-5012 has exactly one direct inbound pointer
    line('F-5011', 'Solo old claim', sup('F-5012')),
    line('F-5012', 'Solo current claim'),
    line('F-5013', 'Pointer to solo → CONTEXT [F-5011]'),
    // pure chain: F-5022 has one direct inbound (F-5021); F-5020 is
    // only a transitive ancestor and must not make F-5022 a hub
    line('F-5020', 'Chain first link text', sup('F-5021')),
    line('F-5021', 'Chain second link text', sup('F-5022')),
    line('F-5022', 'Chain terminal text'),
    line('F-5023', 'Chain pointer → REFINES [F-5020]'),
    // chain into the real hub: arrow -> F-5030 -> F-5031 -> F-5010
    line('F-5030', 'Mid link toward hub text', sup('F-5031')),
    line('F-5031', 'Second link toward hub text', sup('F-5010')),
    line('F-5032', 'Hub chain pointer → CONTEXT [F-5030]'),
    // mined route + cross-route dedup: F-5041 also arrows F-5070 itself
    // (lane 3: re-aimed at the F-5100 hub so each hub stays in scope)
    line('F-5040', 'Old draft pointing at hub part → SUPPORTS [F-5070]', sup('F-5041')),
    line('F-5041', 'Current version of the draft → SUPPORTS [F-5070]'),
    // mined arrow whose target IS the hub terminal
    line('F-5050', 'Retired draft pointing at hub → CONTEXT [F-5010]', sup('F-5051')),
    line('F-5051', 'Successor of the retired draft'),
    // people-area original target superseded into the hub
    line('F-5061', 'Topics pointer to person fact → CONTEXT [F-5060]'),
    // second hub F-5100: 3 direct constituents (F-5070, F-5080,
    // F-5060); its text equals F-5080's text (identical-text guard)
    line('F-5100', 'Sprocket merged hub text combining both parts'),
    // constituent whose own text carries an arrow (must be stripped)
    line('F-5070', 'Constituent with arrow → CONTEXT [F-5012]', sup('F-5100')),
    line('F-5071', 'Pointer to arrowed constituent → SUPPORTS [F-5070]'),
    // constituent whose text equals the hub text (no segment)
    line('F-5080', 'Sprocket merged hub text combining both parts', sup('F-5100')),
    line('F-5081', 'Pointer to identical constituent → SUPPORTS [F-5080]'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(people, 'p.md'), [
    line('F-5060', 'Private person segment text, never upload', sup('F-5100')),
  ].join('\n') + '\n');
  const proj = [];
  for (let i = 0; i < 6; i++) proj.push(line(`F-509${i}`, `Project note ${i} about unrelated work`));
  fs.writeFileSync(path.join(projects, 'b.md'), proj.join('\n') + '\n');
  fs.writeFileSync(path.join(lib, 'aliases.json'), JSON.stringify({ groups: [] }));
  return root;
}

const segs = (rows) => rows.filter((r) => r.tag.endsWith('#segment'));

describe('merge-segment pairs in the pair builder', () => {
  it('emits a segment for a resolved target whose terminal is a hub', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hit = positives.find((r) => r.tag === 'F-5001->F-5002#segment');
    assert.ok(hit, 'missing segment F-5001->F-5002#segment');
    assert.match(hit.anchor, /Anchor claim about sprockets/);
    assert.equal(hit.positive, 'Sprocket part one focused text');
    // and the main hub pair is still there
    assert.ok(positives.some((r) => r.tag === 'F-5001->F-5010'), 'main pair F-5001->F-5010 missing');
  });

  it('emits no segment when the terminal has a single inbound pointer', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-5013->F-5012'), 'main pair F-5013->F-5012 missing');
    assert.ok(!segs(positives).some((r) => r.tag.startsWith('F-5013')), 'segment emitted for a non-hub');
  });

  it('does not count transitive chain ancestors toward hub-ness', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-5023->F-5022'), 'main pair F-5023->F-5022 missing');
    assert.ok(!segs(positives).some((r) => r.tag.startsWith('F-5023')),
      'pure chain terminal was treated as a hub');
  });

  it('uses the arrow literal target text for a chain into a hub', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hit = positives.find((r) => r.tag === 'F-5032->F-5030#segment');
    assert.ok(hit, 'missing segment F-5032->F-5030#segment');
    assert.equal(hit.positive, 'Mid link toward hub text');
  });

  it('deduplicates the same segment reached via resolved-target and mined routes', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hits = positives.filter((r) => r.tag === 'F-5041->F-5070#segment');
    assert.equal(hits.length, 1, `expected exactly one F-5041->F-5070#segment, got ${hits.length}`);
    assert.equal(positives.filter((r) => r.tag === 'F-5041->F-5100').length, 1,
      'main pair F-5041->F-5100 duplicated');
  });

  it('emits no segment when the mined arrow target is the terminal itself', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-5051->F-5010'), 'main pair F-5051->F-5010 missing');
    assert.ok(!segs(positives).some((r) => r.anchor.includes('Successor of the retired draft')),
      'segment emitted for orig === terminal');
  });

  it('never emits a segment from a people-area original target', () => {
    const { positives, negatives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-5061->F-5100'), 'main pair F-5061->F-5100 missing');
    assert.ok(!positives.some((r) => r.tag.includes('F-5060')), 'pair touches the people original');
    for (const r of [...positives, ...negatives]) {
      assert.ok(!/Private person segment text/.test(r.anchor + ' ' + r.positive),
        'people text leaked into a row');
    }
  });

  it('strips arrows from the segment positive text', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hit = positives.find((r) => r.tag === 'F-5071->F-5070#segment');
    assert.ok(hit, 'missing segment F-5071->F-5070#segment');
    assert.equal(hit.positive, 'Constituent with arrow');
  });

  it('emits no segment when the original text equals the hub text', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-5081->F-5100'), 'main pair F-5081->F-5100 missing');
    assert.ok(!positives.some((r) => r.tag === 'F-5081->F-5080#segment'),
      'segment emitted despite identical text');
  });

  it('counts segments in stats without changing relation_pairs semantics', () => {
    const { positives, negatives, stats } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.equal(stats.relation_merge_segment, 4,
      `expected 4 segment pairs, got ${stats.relation_merge_segment}`);
    assert.equal(segs(positives).length, stats.relation_merge_segment,
      'stats count disagrees with emitted segment rows');
    assert.equal(stats.relation_pairs,
      stats.relation_direct + stats.relation_resolved_target + stats.relation_resolved_mined,
      'relation_pairs no longer the sum of the three arrow routes');
    assert.equal(negatives.length, positives.length, 'negatives no longer balance positives');
  });

  it('is deterministic with segments enabled', () => {
    const a = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const b = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.equal(JSON.stringify(a.positives), JSON.stringify(b.positives));
  });
});
