// Ask grounding: lead-hit tests (QA seat, fail-first).
// For a topic question, the lead hit (hits[0]) must be a fact that answers
// the question, not a meta / guard / provenance fact about the topic's
// filing. Controls pin the cases where a rule fact IS the correct lead,
// and a do-not-know case pins honest decline (zero hits) for absent topics.
//
// Exercises retrieveFacts from local-max/ask/v1/ask.mjs against the REAL
// repo corpus (root = this worktree's repo root), with semantic disabled
// for determinism, following the established pattern in
// test/ask-corpus-hygiene.test.mjs and the local-max-ask tests.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retrieveFacts } from '../local-max/ask/v1/ask.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const leadId = (question) => {
  const res = retrieveFacts(question, { root: REPO, semantic: false });
  assert.ok(Array.isArray(res.hits), `hits must be an array for: ${question}`);
  return res.hits.length ? (res.hits[0].fid || res.hits[0].id) : undefined;
};

const hitIds = (question) =>
  retrieveFacts(question, { root: REPO, semantic: false }).hits.map((h) => h.fid || h.id);

describe('ask grounding: lead hit answers the question', () => {
  test('case 1: reinforcement learning algorithms topic question leads with an algorithm content fact', () => {
    const q = 'What do you know about reinforcement learning algorithms?';
    const lead = leadId(q);
    assert.ok(lead, `expected at least one hit for: ${q}`);
    // Must NOT be a meta / guard / provenance fact about the topic's filing.
    assert.notEqual(lead, 'F-2559', 'lead must not be F-2559 (name-collision guard)');
    assert.notEqual(lead, 'F-2543', 'lead must not be F-2543 (filing provenance)');
    assert.notEqual(lead, 'F-1431', 'lead must not be F-1431 (company rule)');
    // Must be one of the algorithm content facts.
    assert.ok(
      ['F-2553', 'F-2554', 'F-2555', 'F-2556', 'F-2557', 'F-2558'].includes(lead),
      `lead must be one of F-2553, F-2554, F-2555, F-2556, F-2557, F-2558 (algorithm content facts), got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('case 2: "What is Quibberbloom?" leads with a Quibberbloom content fact, not the ops-log status fact', () => {
    const q = 'What is Quibberbloom?';
    const lead = leadId(q);
    assert.ok(lead, `expected at least one hit for: ${q}`);
    assert.notEqual(lead, 'F-2507', 'lead must not be F-2507 (ops-log status fact about the marker)');
    assert.ok(
      ['F-2575', 'F-2576', 'F-2577', 'F-2578'].includes(lead),
      `lead must be one of F-2575, F-2576, F-2577, F-2578, got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('control case 3: company-rule question leads with the company rule fact F-1431', () => {
    const q = 'What is the company rule about reinforcement learning?';
    const lead = leadId(q);
    assert.equal(
      lead,
      'F-1431',
      `lead must be F-1431 when the question asks for the company rule, got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('control case 4: "What is DQN in reinforcement learning?" leads with F-2556', () => {
    const q = 'What is DQN in reinforcement learning?';
    const lead = leadId(q);
    assert.equal(
      lead,
      'F-2556',
      `lead must be F-2556, got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('do-not-know case 5: absent topic returns zero hits so the ask declines honestly', () => {
    const q = 'What is a Zorblaxian quokka?';
    const res = retrieveFacts(q, { root: REPO, semantic: false });
    assert.deepEqual(
      res.hits,
      [],
      `expected zero hits for an absent topic, got: ${res.hits.map((h) => h.fid || h.id).join(', ')}`,
    );
  });
});
