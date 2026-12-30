// Ask entity-anchor binding: lead-hit tests (QA seat, fail-first, lane 248).
// Planned fix: in retrieveFacts' first-sentence re-rank, anchor tokens are
// the question's own tokens tied for the minimum document frequency
// (termDf, substring df over fact text), active only when that minimum df
// is >= 1 and <= 2% of the answerable pool. A hit is anchor-bound when its
// first sentence contains an anchor token as a whole word. When at least
// one hit is bound, unbound hits are demoted by ANCHOR_UNBOUND_DEMOTE
// (0.85) in the adjusted score. Nothing else changes.
//
// The defect (golden f01): "what did the 2024 car cost him" shares cost
// vocabulary between F-0037 (the car's $19,000 purchase price, opening
// carries the rare token "2024") and F-2383 (a head-unit part that "cost
// him $550"). Ranking loses the entity binding, so F-2383 leads today.
// The fix must flip the lead to F-0037 by reordering only — F-2383 stays
// in the hit set. Controls pin queries whose leads must NOT move.
//
// Exercises retrieveFacts from local-max/ask/v1/ask.mjs against the REAL
// repo corpus (root = this worktree's repo root), with semantic disabled
// for determinism, following test/ask-grounding-lead.test.mjs.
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

describe('ask entity-anchor binding: rarest-token entity wins the lead', () => {
  test('case 1 (the defect, golden f01): "what did the 2024 car cost him" leads with F-0037, F-2383 still in hits', () => {
    const q = 'what did the 2024 car cost him';
    const lead = leadId(q);
    assert.equal(
      lead,
      'F-0037',
      `lead must be F-0037 (the 2024 car's $19,000 purchase price), got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
    // The fix reorders, never removes: the demoted fact stays retrievable.
    assert.ok(
      hitIds(q).includes('F-2383'),
      `F-2383 must still be in the hit set (reorder, never remove); all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('case 2 (control): "what did the Jass Uconnect unit cost him" still leads with F-2383', () => {
    const q = 'what did the Jass Uconnect unit cost him';
    const lead = leadId(q);
    assert.equal(
      lead,
      'F-2383',
      `lead must be F-2383 when the question asks about the Jass Uconnect unit itself, got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('case 3 (regression control, golden f04): "where is his office located for work" still leads with F-1704', () => {
    const q = 'where is his office located for work';
    const lead = leadId(q);
    assert.equal(
      lead,
      'F-1704',
      `lead must stay F-1704 (broader anchor definitions regressed this query in simulation), got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });

  test('case 4 (control): FHSA question leads with F-1246 or F-1247 and returns hits', () => {
    const q = 'Did he open an FHSA at Wealthsimple and how much did he contribute?';
    const ids = hitIds(q);
    assert.ok(ids.length > 0, `expected at least one hit for: ${q}`);
    assert.ok(
      ['F-1246', 'F-1247'].includes(ids[0]),
      `lead must be F-1246 or F-1247 (both siblings are anchor-bound), got ${ids[0]}; all hits: ${ids.join(', ')}`,
    );
  });

  test('case 5 (control, no-anchor question unchanged, golden a03): "How often does he take vitamin D?" still leads with F-1256', () => {
    const q = 'How often does he take vitamin D?';
    const lead = leadId(q);
    assert.equal(
      lead,
      'F-1256',
      `lead must stay F-1256, got ${lead}; all hits: ${hitIds(q).join(', ')}`,
    );
  });
});
