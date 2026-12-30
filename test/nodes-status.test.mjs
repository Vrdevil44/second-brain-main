// `brain nodes status` (phase 4A): ids and counts only, never fact text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBrain } from './helpers/fixture.mjs';
import { parseFacts } from '../scripts/build-graph.mjs';

const FACT = 'Quokka-basalt secret-ish fact text 5520';
const page = (id, extra = '') => `---\nid: ${id}\ntitle: ${id}\n${extra}---\n# ${id}\n\n[F-9001] recorded:2026-10-01 valid:2026-10-01..none status:active | ${FACT} ${id} | src:muse conf:observed key:k-${id} ev:x\n`;

function brain(t) {
  const b = makeBrain();
  t.after(() => b.cleanup());
  b.write('knowledge/people/person-ann.md', page('person-ann', 'kind: person\nstate: active\n'));
  b.write('knowledge/people/person-bob.md', page('person-bob'));
  b.write('knowledge/topics/topic-x.md', page('topic-x', 'kind: topic\nstate: merged\n'));
  b.write('knowledge/places/place-y.md', page('place-y', 'kind: place\nstate: dormant\n'));
  return b;
}
const factTexts = (b) => ['people/person-ann', 'people/person-bob', 'topics/topic-x', 'places/place-y'].flatMap((p) => parseFacts(b.read(`knowledge/${p}.md`)).map((f) => f.text));

test('text output: ids, counts, no fact text, merges none', (t) => {
  const b = brain(t);
  const r = b.node('brain.mjs', ['nodes', 'status']);
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /person 2/);
  assert.match(r.out, /topic 1/);
  assert.match(r.out, /place 1/);
  assert.match(r.out, /active 2/);
  assert.match(r.out, /merged 1/);
  assert.match(r.out, /pending merge proposals: none/);
  assert.match(r.out, /person-ann/); // dormant list names ids
  for (const tx of factTexts(b)) assert.ok(!r.all.includes(tx));
  assert.ok(!r.all.includes(FACT));
});

test('--json: counts match fixture, ids present, no fact text', (t) => {
  const b = brain(t);
  const r = b.node('brain.mjs', ['nodes', 'status', '--json']);
  assert.equal(r.code, 0, r.all);
  const s = JSON.parse(r.out);
  assert.equal(s.total, 4);
  assert.equal(s.byKind.person, 2); assert.equal(s.byKind.topic, 1); assert.equal(s.byKind.place, 1);
  assert.equal(s.byState.active, 2); assert.equal(s.byState.merged, 1); assert.equal(s.byState.dormant, 1);
  assert.deepEqual(s.pendingMerges, []);
  assert.ok(s.dormant.includes('person-ann'));
  for (const tx of factTexts(b)) assert.ok(!r.all.includes(tx));
});

test('pending node-merge proposal id is listed', (t) => {
  const b = brain(t);
  b.write('inbox/proposals/merge-topic-x-into-y.md', '---\nid: merge-topic-x-into-y\ntype: node-merge\nstate: pending\n---\nbody\n');
  const r = b.node('brain.mjs', ['nodes', 'status']);
  assert.match(r.out, /pending merge proposals: .*merge-topic-x-into-y/);
  assert.deepEqual(JSON.parse(b.node('brain.mjs', ['nodes', 'status', '--json']).out).pendingMerges, ['merge-topic-x-into-y']);
});
