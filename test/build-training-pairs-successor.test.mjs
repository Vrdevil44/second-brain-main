/**
 * test/build-training-pairs-successor.test.mjs
 *
 * Refresh lane 2026-11-16: successor resolution in the pair builder.
 * Written by the lane coordinator (Max) BEFORE the build (QA
 * separation); the builder may not edit this file.
 *
 * Pinned behaviour for scripts/build-training-pairs.mjs buildPairs():
 *  - Relation arrows whose target was superseded resolve through the
 *    superseded_by chain to the terminal corpus fact; the pair is
 *    emitted with terminal texts and a terminal-id tag.
 *  - Arrows found only in SUPERSEDED facts' texts are mined the same
 *    way (both ends resolved). Sources with status retracted / retired
 *    / archived are never mined.
 *  - Chains ending in a retracted or missing fact, and supersession
 *    cycles, produce no pair (and no hang).
 *  - Endpoints are always corpus facts AFTER area exclusion: with
 *    excludeAreas ['people'], no emitted pair text may come from a
 *    people-area fact, even when a chain terminates there.
 *  - Duplicate terminal pairs (direct + mined reaching the same
 *    terminal pair) are emitted once.
 *  - stats gains relation_direct, relation_resolved_target and
 *    relation_resolved_mined counts; relation_pairs stays the total.
 *  - Default alias cap is 10 unordered pairs per group.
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
  const root = fs.mkdtempSync(path.join(tmpdir(), 'pairs-succ-'));
  const topics = path.join(root, 'knowledge', 'topics');
  const people = path.join(root, 'knowledge', 'people');
  const lib = path.join(root, 'knowledge', 'library');
  fs.mkdirSync(topics, { recursive: true });
  fs.mkdirSync(people, { recursive: true });
  fs.mkdirSync(path.join(lib, 'dictionaries'), { recursive: true });
  fs.writeFileSync(path.join(topics, 'a.md'), [
    // (a) active source, superseded target -> resolve to terminal F-3003
    line('F-3001', 'Alpha claim about widgets → SUPPORTS [F-3002]'),
    line('F-3002', 'Beta old version of the widget claim', sup('F-3003')),
    line('F-3003', 'Beta current version of the widget claim → CONTEXT [F-3011]'),
    // (b) arrow only in a superseded source; both ends superseded
    line('F-3010', 'Gamma old note → CONTEXT [F-3012]', sup('F-3011')),
    line('F-3011', 'Gamma current note'),
    line('F-3012', 'Delta old target', sup('F-3013')),
    line('F-3013', 'Delta current target → CONTEXT [F-3022]'),
    // a second genuinely mined pair: superseded draft, both ends resolve
    line('F-3080', 'Epsilon old draft → CONTEXT [F-3003]', sup('F-3022')),
    // chain of two supersessions: F-3020 -> F-3021 -> F-3022
    line('F-3020', 'Epsilon old link target', sup('F-3021')),
    line('F-3021', 'Epsilon mid link target', sup('F-3022')),
    line('F-3022', 'Epsilon final link target'),
    line('F-3023', 'Zeta claim → REFINES [F-3020]'),
    // cycle F-3030 <-> F-3031 must not hang or pair
    line('F-3030', 'Eta cycle one', sup('F-3031')),
    line('F-3031', 'Eta cycle two', sup('F-3030')),
    line('F-3032', 'Theta claim → REFINES [F-3030]'),
    // retracted target (no successor) drops
    line('F-3040', 'Iota retracted claim', 'status:retracted'),
    line('F-3041', 'Kappa claim → REFINES [F-3040]'),
    // merge hub: F-3060 and F-3061 both supersede into F-3062;
    // F-3065 supersedes into F-3063 and repeats the F-3063 -> F-3062 link
    line('F-3060', 'Lambda old one', sup('F-3062')),
    line('F-3061', 'Lambda old two', sup('F-3062')),
    line('F-3062', 'Lambda merged current claim'),
    line('F-3063', 'Mu claim → SUPPORTS [F-3060]'),
    line('F-3064', 'Nu claim → SUPPORTS [F-3061]'),
    line('F-3065', 'Mu earlier draft → SUPPORTS [F-3060]', sup('F-3063')),
    // people terminal: chain from a topics fact into the people area
    line('F-3051', 'Xi old pointer → CONTEXT [F-3003]', sup('F-3050')),
    line('F-3052', 'Omicron claim → CONTEXT [F-3050]'),
    // dormant facts are corpus members (pre-existing corpus definition)
    line('F-3070', 'Pi dormant claim → CONTEXT [F-3003]', 'status:dormant'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(people, 'p.md'), [
    line('F-3050', 'Rho person fact, private wording'),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(lib, 'aliases.json'), JSON.stringify({ groups: [] }));
  return root;
}

const tags = (rows) => rows.map((r) => r.tag);

describe('successor resolution in the pair builder', () => {
  it('resolves a superseded target to its terminal corpus fact', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hit = positives.find((r) => r.tag === 'F-3001->F-3003');
    assert.ok(hit, 'missing resolved pair F-3001->F-3003');
    assert.match(hit.anchor, /Alpha claim about widgets/);
    assert.match(hit.positive, /Beta current version/);
    assert.ok(!positives.some((r) => r.tag === 'F-3001->F-3002'), 'dead pair F-3001->F-3002 emitted');
  });

  it('mines arrows from superseded sources, resolving both ends', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hit = positives.find((r) => r.tag === 'F-3011->F-3013');
    assert.ok(hit, 'missing mined pair F-3011->F-3013');
    assert.match(hit.anchor, /Gamma current note/);
    assert.match(hit.positive, /Delta current target/);
  });

  it('follows supersession chains to the terminal fact', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-3023->F-3022'), 'missing chained pair F-3023->F-3022');
  });

  it('survives supersession cycles without emitting or hanging', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(!tags(positives).some((t) => t.includes('F-3030') || t.includes('F-3031')),
      'cycle produced a pair');
  });

  it('drops chains ending in a retracted fact', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(!tags(positives).some((t) => t.includes('F-3040')), 'retracted terminal produced a pair');
  });

  it('never emits people-area texts when people is excluded', () => {
    const { positives, negatives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    for (const r of [...positives, ...negatives]) {
      assert.ok(!/Rho person fact/.test(r.anchor + ' ' + r.positive), 'people text leaked into a pair');
    }
    assert.ok(!tags(positives).some((t) => t.includes('F-3050')), 'pair touches the people terminal');
  });

  it('deduplicates direct and mined routes to the same terminal pair', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const hub = positives.filter((r) => r.tag === 'F-3063->F-3062');
    assert.equal(hub.length, 1, `expected exactly one F-3063->F-3062, got ${hub.length}`);
    assert.ok(positives.some((r) => r.tag === 'F-3064->F-3062'), 'missing hub pair F-3064->F-3062');
  });

  it('keeps dormant facts as corpus endpoints (existing corpus definition)', () => {
    const { positives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.ok(positives.some((r) => r.tag === 'F-3070->F-3003'), 'missing dormant-source pair F-3070->F-3003');
  });

  it('reports direct / resolved-target / mined counts in stats', () => {
    const { stats } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    for (const k of ['relation_direct', 'relation_resolved_target', 'relation_resolved_mined']) {
      assert.equal(typeof stats[k], 'number', `stats.${k} missing`);
    }
    assert.ok(stats.relation_direct >= 3, `relation_direct ${stats.relation_direct} < 3`);
    assert.ok(stats.relation_resolved_target >= 2, `relation_resolved_target ${stats.relation_resolved_target} < 2`);
    assert.ok(stats.relation_resolved_mined >= 2, `relation_resolved_mined ${stats.relation_resolved_mined} < 2`);
    assert.equal(stats.relation_pairs,
      stats.relation_direct + stats.relation_resolved_target + stats.relation_resolved_mined,
      'relation_pairs is not the sum of its parts');
  });

  it('negatives never duplicate a resolved positive pair', () => {
    const { positives, negatives } = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const posKeys = new Set(positives.map((r) => [r.anchor, r.positive].sort().join(' || ')));
    for (const n of negatives) {
      assert.ok(!posKeys.has([n.anchor, n.positive].sort().join(' || ')), 'negative duplicates a positive');
    }
  });

  it('is deterministic with resolution enabled', () => {
    const a = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    const b = buildPairs({ root: fixtureRoot(), excludeAreas: ['people'] });
    assert.equal(JSON.stringify(a.positives), JSON.stringify(b.positives));
  });
});

describe('alias cap default', () => {
  it('defaults to at most 10 unordered pairs per alias group', () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'pairs-alias-'));
    const topics = path.join(root, 'knowledge', 'topics');
    const lib = path.join(root, 'knowledge', 'library');
    fs.mkdirSync(topics, { recursive: true });
    fs.mkdirSync(path.join(lib, 'dictionaries'), { recursive: true });
    const lines = [];
    for (let i = 0; i < 15; i++) lines.push(line(`F-4${100 + i}`, `Report ${i}: the car was serviced and inspected`));
    for (let i = 0; i < 15; i++) lines.push(line(`F-4${200 + i}`, `Note ${i}: the chrysler needed a part ordered`));
    fs.writeFileSync(path.join(topics, 'fleet.md'), lines.join('\n') + '\n');
    fs.writeFileSync(path.join(lib, 'aliases.json'),
      JSON.stringify({ groups: [['car', 'chrysler', 'gaddi']] }));
    const { positives } = buildPairs({ root }); // no aliasCap passed: the default rules
    const alias = positives.filter((r) => r.tag.startsWith('ALIAS'));
    assert.ok(alias.length > 0, 'no alias pairs at all');
    assert.ok(alias.length <= 20, `expected <=20 directed alias rows at the default cap, got ${alias.length}`);
  });
});
