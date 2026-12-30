// core-demands.test.mjs — fail-first tests for scripts/core-demands.mjs
// (Phase D, d1: core-think files demands through the governed demand store).
// Drafted by the non-builder Claude API seat; repaired and pinned by the lane
// coordinator against the real store shapes (question rows carry `question`,
// linkage is `linked_demand_id`, ev is an array, addDemand returns
// { ok: true, demand } | { refused: true, code, reason }).
//
// Contract pinned here:
// - planCoreDemands is PURE. coverKey: contradiction -> fact id; dangling ->
//   `${source}→${target}`; question -> `q:` + sha1(question text).slice(0,12).
// - Guarantee: with open questions (states queued/asked only) and no OPEN
//   asks_him demand, the first filing is the guarantee for openQuestions[0]
//   (kind 'research', budget 0.01, asksHim true, statement + ev carry the
//   token). If an OPEN or DEMOTED demand already carries the token, the
//   guarantee is skipped as 'already-demanded' — no substitute question.
// - Clusters (contradictions in order, then dangling): meshCovered coverKeys
//   skip as 'covered-by-mesh-channel'; a coverKey carried by any OPEN or
//   DEMOTED demand's statement or ev skips as 'already-demanded'; otherwise a
//   filing (kind 'research', budget 0.01, asksHim false) whose statement
//   carries the coverKey. ev: [factId] for contradictions, [token] for the
//   guarantee, [source, target] for dangling (the arrow key itself is not
//   EV-charset-safe, so it rides the statement only).
// - Total filings per pass <= 3 including the guarantee; overflow clusters
//   skip with reason 'cap'.
// - fileCoreDemands({ root, ... }) is async: reads demands/questions itself
//   when inputs are not passed (questions filtered to queued/asked), applies
//   filings through fileImpl (default demands.mjs addDemand), returns
//   { filed: [{ coverKey, demand }], refused: [{ coverKey, code }], skipped }
//   and never throws on a governed refusal. Filing the guarantee through the
//   real store derives the linked question (linked_demand_id = demand id).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import {
  OPEN_DEMAND_STATUSES,
  countOpenCoreDemands,
  planCoreDemands,
  fileCoreDemands,
} from '../scripts/core-demands.mjs';
import { readDemands } from '../scripts/demands.mjs';
import { readQuestions, writeQuestions } from '../scripts/question-store.mjs';

const tokenFor = (text) => `q:${crypto.createHash('sha1').update(text).digest('hex').slice(0, 12)}`;

let qSeq = 0;
function qRow(text, state = 'queued') {
  qSeq += 1;
  const at = new Date().toISOString();
  return {
    id: `Q-${String(qSeq).padStart(4, '0')}`, question: text, answer: null, asked_to: 'max',
    priority: 'normal', state, ttl_days: 30, created_at: at, answered_at: null,
    linked_demand_id: null, ev: [], class: 'general', source: 'core',
    history: [{ state, at, note: 'filed' }],
  };
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'core-demands-'));
}

test('OPEN_DEMAND_STATUSES is exactly the open set', () => {
  assert.deepEqual([...OPEN_DEMAND_STATUSES].sort(), ['approved', 'in-work', 'proposed']);
});

test('countOpenCoreDemands counts only open core rows', () => {
  const demands = [
    { source: 'core', status: 'proposed' },
    { source: 'core', status: 'approved' },
    { source: 'core', status: 'in-work' },
    { source: 'core', status: 'acquired' },
    { source: 'core', status: 'demoted' },
    { source: 'max', status: 'proposed' },
  ];
  assert.equal(countOpenCoreDemands(demands), 3);
});

test('guarantee: one open question, no demands -> exactly one asks_him filing carrying the token', () => {
  const text = 'What is the nature of consciousness?';
  const token = tokenFor(text);
  const { filings, skipped } = planCoreDemands({
    contradictions: [], dangling: [],
    openQuestions: [qRow(text)],
    openDemands: [], allDemands: [], meshCovered: new Set(),
  });
  assert.equal(filings.length, 1);
  assert.equal(filings[0].kind, 'research');
  assert.equal(filings[0].budget, 0.01);
  assert.equal(filings[0].asksHim, true);
  assert.equal(filings[0].source, 'core');
  assert.equal(filings[0].coverKey, token);
  assert.ok(filings[0].statement.includes(token));
  assert.deepEqual(filings[0].ev, [token]);
  assert.equal(skipped.length, 0);
});

test('guarantee suppressed silently when an open asks_him demand already exists', () => {
  const openDemands = [{ source: 'core', status: 'proposed', asks_him: true, statement: 'other', ev: [] }];
  const { filings, skipped } = planCoreDemands({
    contradictions: [], dangling: [],
    openQuestions: [qRow('What is the answer?')],
    openDemands, allDemands: openDemands, meshCovered: new Set(),
  });
  assert.equal(filings.length, 0);
  assert.equal(skipped.length, 0);
});

test('guarantee skipped as already-demanded when a DEMOTED demand carries the token', () => {
  const text = 'Will it rain tomorrow?';
  const token = tokenFor(text);
  const demoted = [{ source: 'core', status: 'demoted', asks_him: false, statement: `earlier ${token}`, ev: [] }];
  const { filings, skipped } = planCoreDemands({
    contradictions: [], dangling: [],
    openQuestions: [qRow(text)],
    openDemands: [], allDemands: demoted, meshCovered: new Set(),
  });
  assert.equal(filings.length, 0);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].coverKey, token);
  assert.equal(skipped[0].reason, 'already-demanded');
});

test('mesh-covered cluster skips as covered-by-mesh-channel', () => {
  const { filings, skipped } = planCoreDemands({
    contradictions: [{ id: 'F-0100', edges: [] }], dangling: [],
    openQuestions: [], openDemands: [], allDemands: [], meshCovered: new Set(['F-0100']),
  });
  assert.equal(filings.length, 0);
  assert.deepEqual(skipped, [{ coverKey: 'F-0100', reason: 'covered-by-mesh-channel' }]);
});

test('cluster already demanded via ev skips as already-demanded', () => {
  const openDemands = [{ source: 'core', status: 'approved', asks_him: false, statement: 'x', ev: ['F-0200'] }];
  const { filings, skipped } = planCoreDemands({
    contradictions: [{ id: 'F-0200', edges: [] }], dangling: [],
    openQuestions: [], openDemands, allDemands: openDemands, meshCovered: new Set(),
  });
  assert.equal(filings.length, 0);
  assert.deepEqual(skipped, [{ coverKey: 'F-0200', reason: 'already-demanded' }]);
});

test('cluster already demanded via statement skips as already-demanded', () => {
  const openDemands = [{ source: 'max', status: 'in-work', asks_him: false, statement: 'Research F-5000 contradiction', ev: [] }];
  const { filings, skipped } = planCoreDemands({
    contradictions: [{ id: 'F-5000', edges: [] }], dangling: [],
    openQuestions: [], openDemands, allDemands: openDemands, meshCovered: new Set(),
  });
  assert.equal(filings.length, 0);
  assert.equal(skipped[0].reason, 'already-demanded');
});

test('cap: guarantee + 4 uncovered clusters -> exactly 3 filings, guarantee first, overflow skipped as cap', () => {
  const text = 'What is truth?';
  const { filings, skipped } = planCoreDemands({
    contradictions: [{ id: 'F-0001', edges: [] }, { id: 'F-0002', edges: [] }, { id: 'F-0003', edges: [] }, { id: 'F-0004', edges: [] }],
    dangling: [],
    openQuestions: [qRow(text)],
    openDemands: [], allDemands: [], meshCovered: new Set(),
  });
  assert.equal(filings.length, 3);
  assert.equal(filings[0].asksHim, true);
  assert.equal(filings[0].coverKey, tokenFor(text));
  assert.deepEqual(filings.slice(1).map((f) => f.coverKey), ['F-0001', 'F-0002']);
  assert.deepEqual(filings[1].ev, ['F-0001']);
  assert.deepEqual(skipped.map((s) => s.coverKey), ['F-0003', 'F-0004']);
  assert.ok(skipped.every((s) => s.reason === 'cap'));
});

test('dangling coverKey uses the arrow form in the statement; ev carries the two node ids', () => {
  const { filings } = planCoreDemands({
    contradictions: [], dangling: [{ source: 'place-a', target: 'person-b' }],
    openQuestions: [], openDemands: [], allDemands: [], meshCovered: new Set(),
  });
  assert.equal(filings.length, 1);
  assert.equal(filings[0].coverKey, 'place-a→person-b');
  assert.ok(filings[0].statement.includes('place-a→person-b'));
  assert.deepEqual(filings[0].ev, ['place-a', 'person-b']);
  assert.equal(filings[0].asksHim, false);
});

test('multiple questions: the guarantee uses only the first', () => {
  const { filings } = planCoreDemands({
    contradictions: [], dangling: [],
    openQuestions: [qRow('First question?'), qRow('Second question?', 'asked')],
    openDemands: [], allDemands: [], meshCovered: new Set(),
  });
  assert.equal(filings.length, 1);
  assert.ok(filings[0].statement.includes(tokenFor('First question?')));
  assert.ok(!filings[0].statement.includes(tokenFor('Second question?')));
});

test('fileCoreDemands integration: guarantee + cluster file through the real store, question derives', async () => {
  const root = tempRoot();
  try {
    const text = 'Is the system coherent?';
    writeQuestions(root, [qRow(text)]);
    const { filed, refused, skipped } = await fileCoreDemands({
      root,
      contradictions: [{ id: 'F-0999', edges: [] }],
      dangling: [],
      meshCovered: new Set(),
    });
    assert.deepEqual(refused, []);
    assert.equal(filed.length, 2);
    const guarantee = filed.find((f) => f.coverKey === tokenFor(text));
    assert.ok(guarantee, 'guarantee filed');
    assert.equal(guarantee.demand.asks_him, true);
    assert.equal(guarantee.demand.source, 'core');
    const cluster = filed.find((f) => f.coverKey === 'F-0999');
    assert.ok(cluster, 'cluster filed');
    assert.equal(cluster.demand.asks_him, false);
    assert.equal(readDemands(root).length, 2);
    const linked = readQuestions(root).find((q) => q.linked_demand_id === guarantee.demand.id);
    assert.ok(linked, 'the store derived a question linked to the guarantee demand');
    assert.equal(linked.state, 'queued');
    // A second identical pass files nothing new (dedupe through the store).
    const again = await fileCoreDemands({
      root,
      contradictions: [{ id: 'F-0999', edges: [] }],
      dangling: [],
      meshCovered: new Set(),
    });
    assert.equal(again.filed.length, 0);
    assert.equal(readDemands(root).length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fileCoreDemands: parked, awaiting-landing and answered questions are not owner-answerable inputs', async () => {
  for (const state of ['parked', 'awaiting-landing', 'answered']) {
    const root = tempRoot();
    try {
      writeQuestions(root, [qRow(`Question in state ${state}?`, state)]);
      const { filed } = await fileCoreDemands({ root, contradictions: [], dangling: [], meshCovered: new Set() });
      assert.equal(filed.length, 0, `state ${state} must not feed the guarantee`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('fileCoreDemands: governed refusals are captured per filing, never thrown', async () => {
  const root = tempRoot();
  try {
    const text = 'What happens?';
    writeQuestions(root, [qRow(text)]);
    const { filed, refused } = await fileCoreDemands({
      root,
      contradictions: [{ id: 'F-9999', edges: [] }],
      dangling: [],
      meshCovered: new Set(),
      fileImpl: async () => ({ refused: true, code: 'X_TEST', reason: 'stub refusal' }),
    });
    assert.equal(filed.length, 0);
    assert.deepEqual(refused.map((r) => r.coverKey).sort(), ['F-9999', tokenFor(text)].sort());
    assert.ok(refused.every((r) => r.code === 'X_TEST'));
    assert.equal(readDemands(root).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
