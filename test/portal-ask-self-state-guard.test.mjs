/**
 * test/portal-ask-self-state-guard.test.mjs
 *
 * g1 fix lane — portal ask guard vs deterministic self-state answers
 * (coordinator QA, written BEFORE the build; the builder may not edit
 * this file).
 *
 * The defect (live-proven 2026-11-20): handleAsk answers self-state
 * questions (date, time, beat, counts, how-are-you) deterministically
 * with NO thinker and returns status 200 with thinker 'self_state'
 * (local-max/ask/v1/ask.mjs). The portal endpoint in backend/server.mjs
 * blocked every 200 whose thinker was not 'localmind' with a 502
 * refusal_reason 'thinker_unavailable', so the owner saw "The brain's
 * small local model is not available right now." for exactly the
 * questions that need no model at all.
 *
 * backend/server.mjs is a script (unconditional listen(), absolute
 * /root/brain imports) and cannot be imported in isolation, so this
 * suite exercises the shipped guard predicate verbatim: it extracts
 * the portalThinkerAllowed function declaration from backend/server.mjs
 * and evaluates THAT code, then pins the wiring (portalAsk's 200 guard
 * must consult the predicate, and the blocked branch must still be the
 * 502 thinker_unavailable refusal). Same wiring-pin precedent as
 * test/portal-ask-contract.test.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(join(root, 'backend', 'server.mjs'), 'utf8');

// Extract a top-level function declaration's full source by brace
// matching (string- and comment-aware enough for a small pure helper).
function extractFunction(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `backend/server.mjs must define function ${name}(...)`);
  let i = src.indexOf('{', start);
  assert.notEqual(i, -1, `${name} must have a body`);
  let depth = 0;
  let quote = null;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  assert.fail(`unterminated function ${name}`);
}

const predicateSrc = extractFunction(server, 'portalThinkerAllowed');
const portalThinkerAllowed = new Function(`${predicateSrc}\nreturn portalThinkerAllowed;`)();

// The endpoint decision for a stubbed handleAsk result, expressed ONLY
// through the shipped predicate and the shipped condition shape
// (status 200 + predicate false => the 502 thinker_unavailable branch).
const guardBlocks = (r) => r.status === 200 && !portalThinkerAllowed(r.thinker);

describe('portalThinkerAllowed — the shipped guard predicate', () => {
  it('allows localmind (the local model answered)', () => {
    assert.equal(portalThinkerAllowed('localmind'), true);
  });
  it('allows self_state (deterministic answer, no thinker involved)', () => {
    assert.equal(portalThinkerAllowed('self_state'), true);
  });
  it('still blocks seat (an external model must not answer the portal)', () => {
    assert.equal(portalThinkerAllowed('seat'), false);
  });
  it('blocks every other value: unknown labels, wrong case, missing', () => {
    for (const t of ['claude', 'LOCALMIND', 'Self_State', 'self-state', '', 'none']) {
      assert.equal(portalThinkerAllowed(t), false, `thinker ${JSON.stringify(t)} must stay blocked`);
    }
    assert.equal(portalThinkerAllowed(undefined), false);
    assert.equal(portalThinkerAllowed(null), false);
  });
});

describe('portal ask guard — stubbed handleAsk results', () => {
  it('a self_state 200 passes through with its answer (the defect)', () => {
    const r = { status: 200, thinker: 'self_state', answer: 'Today is Friday, November 20, 2026.' };
    assert.equal(guardBlocks(r), false, 'self_state 200 must NOT hit the 502 thinker_unavailable branch');
  });
  it('a seat 200 is still refused (guard intent preserved)', () => {
    const r = { status: 200, thinker: 'seat', answer: 'An external model answer.' };
    assert.equal(guardBlocks(r), true, 'seat 200 must still be blocked');
  });
  it('a localmind 200 passes through', () => {
    const r = { status: 200, thinker: 'localmind', answer: 'A local model answer.' };
    assert.equal(guardBlocks(r), false);
  });
  it('non-200 results are untouched by the guard', () => {
    assert.equal(guardBlocks({ status: 502, thinker: 'seat' }), false);
    assert.equal(guardBlocks({ status: 429, thinker: undefined }), false);
  });
});

describe('wiring — portalAsk consults the predicate', () => {
  const start = server.indexOf('function portalAsk(req, res)');
  assert.notEqual(start, -1, 'portalAsk must exist in backend/server.mjs');
  const body = server.slice(start, start + 8000);

  it('the 200 guard is the predicate check, not the old bare localmind comparison', () => {
    assert.ok(/r\.status === 200 && !portalThinkerAllowed\(r\.thinker\)/.test(body),
      'portalAsk must gate 200s on !portalThinkerAllowed(r.thinker)');
    assert.ok(!/r\.status === 200 && r\.thinker !== "localmind"/.test(server),
      'the old bare guard (thinker !== "localmind") must be gone');
  });
  it('the blocked branch still returns the 502 thinker_unavailable refusal', () => {
    const guardAt = body.indexOf('!portalThinkerAllowed(r.thinker)');
    const branch = body.slice(guardAt, guardAt + 700);
    assert.ok(/portalReply\(res, 502/.test(branch), 'blocked branch must reply 502');
    assert.ok(branch.includes('refusal_reason: "thinker_unavailable"'),
      'blocked branch must carry refusal_reason thinker_unavailable');
  });
  it('the pass-through branch still returns the answer with its thinker label', () => {
    assert.ok(body.includes('answer: r.answer'), '200 reply must carry r.answer');
    assert.ok(body.includes('thinker: r.thinker'), '200 reply must carry r.thinker');
  });
});
