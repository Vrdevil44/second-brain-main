/**
 * test/backend-fids.test.mjs
 *
 * Backend-fids lane — QA seat, written BEFORE the build (QA separation:
 * this file pins the contract; it changes no production code).
 *
 * Context (coordinator-verified against the box): the portal's live-state
 * `activity` stream is built by backend/process-events.mjs
 * `buildEventStream` and assembled in backend/server.mjs `refreshEvents`.
 * The portal's spark picker resolves an entry's fids through graph nodes'
 * facts[].id, so an entry only sparks when its fids are FACT ids
 * (F-####). Merge entries already carry fact ids from last-merge.json.
 * Two gaps remain, pinned here:
 *
 *  (a) BIRTH entries: buildEventStream sets fids to [pageId] only, but a
 *      page id never resolves in the picker. A knowledge page's body
 *      carries its fact ids inline as `[F-####]` lines at line starts
 *      (the `## Facts` section), and refreshEvents already fetches each
 *      birth's page body via git show (for the frontmatter id) and then
 *      discards it. The body must be mined for its fact ids and carried
 *      on the birth object as `factIds`.
 *  (b) parseActivityLog (council/promotion lines from
 *      .brain/activity.jsonl) constructs entries with fids hardcoded to
 *      [], discarding any ids the source line itself carries.
 *
 * All fixture ids below are synthetic (F-9xxx); no real brain data.
 *
 * Import note: this suite imports the module as a namespace on purpose.
 * `factIdsFromPageBody` does not exist at HEAD; a named import would fail
 * the whole file at link time and redden even the regression pins that
 * must stay green. Via the namespace, the missing helper fails only its
 * own tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as pe from '../backend/process-events.mjs';

const { buildEventStream, mergeEvent, parseActivityLog } = pe;
const factIdsFromPageBody = pe.factIdsFromPageBody;

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// A synthetic knowledge-page body in the real on-disk shape: frontmatter,
// prose that mentions fact ids WITHOUT the line-start bracket form, then
// a `## Facts` section whose fact lines each start with `[F-####]`.
const PAGE_BODY = [
  '---',
  'id: topic-synthetic-widgets',
  'title: Synthetic widgets',
  '---',
  '',
  '# Synthetic widgets',
  '',
  'A summary that cites (F-9777) in prose and mentions F-9778 inline.',
  'A cross-reference later in a line: -> CONTEXT [F-9779] is not a fact line.',
  '',
  '## Facts',
  '',
  '[F-9001] recorded:2026-11-22 valid:2026-11-22..none status:active | First synthetic fact. | src:test',
  '[F-9002] recorded:2026-11-22 valid:2026-11-22..none status:active | Second synthetic fact. | src:test',
  '',
].join('\n');

// ---------------------------------------------------------------- case 1
test('case 1: factIdsFromPageBody is exported from backend/process-events.mjs', () => {
  assert.equal(typeof factIdsFromPageBody, 'function');
});

test('case 1: collects exactly the [F-####] ids at line starts, in body order', () => {
  assert.deepEqual(factIdsFromPageBody(PAGE_BODY), ['F-9001', 'F-9002']);
});

test('case 1: ids mentioned only in prose are NOT collected', () => {
  const proseOnly = [
    'This page is about (F-9001) and F-9002.',
    'See also -> CONTEXT [F-9003] mid-line, and "F-9004" quoted.',
    '- A bullet citing (F-9005) at its end.',
  ].join('\n');
  assert.deepEqual(factIdsFromPageBody(proseOnly), []);
  // The prose ids inside the full page body stay out too (pinned above by
  // the exact deepEqual on PAGE_BODY); here the line-start ids survive
  // alongside prose mentions of OTHER ids.
  assert.deepEqual(factIdsFromPageBody(PAGE_BODY + 'Trailing prose about F-9001 and (F-9002).\n'), ['F-9001', 'F-9002']);
});

test('case 1: unique ids, first-seen order', () => {
  const body = ['[F-9002] b', '[F-9001] a', '[F-9002] b again', '[F-9003] c'].join('\n');
  assert.deepEqual(factIdsFromPageBody(body), ['F-9002', 'F-9001', 'F-9003']);
});

test('case 1: capped at 24 ids', () => {
  const body = Array.from({ length: 30 }, (_, i) => '[F-' + (9100 + i) + '] fact ' + i).join('\n');
  const ids = factIdsFromPageBody(body);
  assert.equal(ids.length, 24);
  assert.equal(ids[0], 'F-9100');
  assert.equal(ids[23], 'F-9123');
});

test('case 1: empty or non-string input returns []', () => {
  assert.deepEqual(factIdsFromPageBody(''), []);
  assert.deepEqual(factIdsFromPageBody(null), []);
  assert.deepEqual(factIdsFromPageBody(undefined), []);
  assert.deepEqual(factIdsFromPageBody(42), []);
  assert.deepEqual(factIdsFromPageBody({}), []);
  assert.deepEqual(factIdsFromPageBody(['[F-9001] x']), []);
});

test('case 1: the bracket must be at the very start of the line, id needs 4+ digits', () => {
  // Decision (see report): "at the start of a line" is pinned strictly —
  // column 0, exactly as real knowledge pages write their fact lines.
  // Indented or bullet-prefixed brackets are not fact lines.
  const body = ['  [F-9005] indented', '- [F-9006] bullet', '[F-123] too short', '[F-9007] real'].join('\n');
  assert.deepEqual(factIdsFromPageBody(body), ['F-9007']);
});

test('case 1: tolerates CRLF line endings', () => {
  assert.deepEqual(factIdsFromPageBody('[F-9001] a\r\n[F-9002] b\r\n'), ['F-9001', 'F-9002']);
});

// ---------------------------------------------------------------- case 2
const BIRTH_T = '2026-11-22T10:00:00.000Z';
const birthEntry = (birth) => buildEventStream({ births: [birth] }).find((e) => e.kind === 'birth');

test('case 2: a birth carrying factIds produces a birth entry with exactly those fids', () => {
  const e = birthEntry({
    t: BIRTH_T, sha: 'abc1234', path: 'knowledge/topics/synthetic-widgets.md',
    pageId: 'topic-synthetic-widgets', factIds: ['F-9001', 'F-9002'],
  });
  assert.ok(e, 'birth entry exists');
  assert.deepEqual(e.fids, ['F-9001', 'F-9002']);
});

test('case 2: a birth WITHOUT factIds keeps the legacy fallback fids [pageId]', () => {
  const e = birthEntry({
    t: BIRTH_T, sha: 'abc1234', path: 'knowledge/topics/synthetic-widgets.md',
    pageId: 'topic-synthetic-widgets',
  });
  assert.ok(e, 'birth entry exists');
  assert.deepEqual(e.fids, ['topic-synthetic-widgets']);
});

test('case 2: a birth with neither factIds nor pageId has fids []', () => {
  const e = birthEntry({ t: BIRTH_T, sha: 'abc1234', path: 'knowledge/topics/synthetic-widgets.md' });
  assert.ok(e, 'birth entry exists');
  assert.deepEqual(e.fids, []);
});

// ---------------------------------------------------------------- case 3
test('case 3: a promotion line carrying ids passes them through as fids', () => {
  const line = JSON.stringify({
    t: '2026-11-22T10:01:00.000Z', kind: 'promotion',
    label: 'Promotion: node crossed 0.8 confidence', ids: ['F-9003'],
  });
  const out = parseActivityLog(line);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'promotion');
  assert.deepEqual(out[0].fids, ['F-9003']);
});

test('case 3: a council line carrying fids passes them through as fids', () => {
  const line = JSON.stringify({
    t: '2026-11-22T10:02:00.000Z', kind: 'council',
    label: 'Council: 3 verdicts recorded', fids: ['F-9004'],
  });
  const out = parseActivityLog(line);
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'council');
  assert.deepEqual(out[0].fids, ['F-9004']);
});

test('case 3: a promotion line with no ids field produces fids []', () => {
  const line = JSON.stringify({
    t: '2026-11-22T10:03:00.000Z', kind: 'promotion',
    label: 'Promotion: node crossed 0.8 confidence',
  });
  const out = parseActivityLog(line);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].fids, []);
});

test('case 3: beat lines produce NO entries at all', () => {
  const beat = JSON.stringify({
    t: '2026-11-22T10:04:00.000Z', kind: 'beat', beat: 42,
    label: 'beat 42 — 100 facts, inbox 0', ids: ['F-9009'], fids: ['F-9009'],
  });
  assert.deepEqual(parseActivityLog(beat), []);
  const council = JSON.stringify({
    t: '2026-11-22T10:05:00.000Z', kind: 'council', label: 'Council: 1 verdict recorded',
  });
  const out = parseActivityLog([beat, council, beat].join('\n'));
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'council');
});

// ---------------------------------------------------------------- case 4
test('case 4 (regression): mergeEvent with a payload carrying ids returns those ids as fids, capped at 24', () => {
  const ids = Array.from({ length: 30 }, (_, i) => 'F-' + (9200 + i));
  const e = mergeEvent({ at: '2026-11-22T09:00:00.000Z', merged: 30, rejected: 0, ids });
  assert.ok(e, 'merge event exists');
  assert.deepEqual(e.fids, ids.slice(0, 24));
  const small = mergeEvent({ at: '2026-11-22T09:00:00.000Z', merged: 2, rejected: 0, ids: ['F-9001', 'F-9002'] });
  assert.deepEqual(small.fids, ['F-9001', 'F-9002']);
});

test('case 4 (regression): a merge payload with merged>0 but no ids returns fids []', () => {
  const e = mergeEvent({ at: '2026-11-22T09:00:00.000Z', merged: 3, rejected: 0 });
  assert.ok(e, 'merge event exists');
  assert.deepEqual(e.fids, []);
});

// ---------------------------------------------------------------- case 5
test('case 5: server.mjs imports factIdsFromPageBody from process-events.mjs', () => {
  const srv = read('backend/server.mjs');
  const importLine = srv.split('\n').find((l) => l.includes('from "./process-events.mjs"'));
  assert.ok(importLine, 'server.mjs has a process-events.mjs import');
  assert.match(importLine, /factIdsFromPageBody/, 'the import names factIdsFromPageBody');
});

test('case 5: refreshEvents wires factIdsFromPageBody into the births handling', () => {
  const srv = read('backend/server.mjs');
  const start = srv.indexOf('function refreshEvents');
  assert.ok(start !== -1, 'refreshEvents exists in server.mjs');
  const rest = srv.slice(start);
  const end = rest.indexOf('\nfunction ', 1);
  const body = end === -1 ? rest : rest.slice(0, end);
  assert.match(body, /factIdsFromPageBody\(/, 'refreshEvents calls factIdsFromPageBody (on the fetched page body)');
  assert.match(body, /factIds/, 'refreshEvents carries the mined ids on the birth objects (factIds)');
});
