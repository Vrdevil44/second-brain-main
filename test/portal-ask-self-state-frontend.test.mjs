/**
 * test/portal-ask-self-state-frontend.test.mjs
 *
 * g1 fix lane — portal ask bar vs deterministic self-state answers
 * (coordinator QA, written BEFORE the build; the builder may not edit
 * this file).
 *
 * The defect (live-proven 2026-11-20): the backend guard fix (fe045899)
 * lets a 200 with thinker 'self_state' through, and the box log shows
 * the three test questions returning 200 / thinker 'self_state'. But
 * portal/app.js askBar.onResponse still required
 * body.thinker === 'localmind' for an answer to count as answered, so a
 * self_state 200 fell into the refusal branch and, carrying no
 * refusal_reason, showed ASK_FALLBACK_WORDS ("the brain could not
 * answer that — try again").
 *
 * portal/app.js is a browser script and cannot be imported in
 * isolation, so this suite exercises the shipped helpers verbatim: it
 * extracts the askBar.thinkerAnswered / askBar.thinkerWords function
 * sources and the ASK_THINKER_WORDS / ASK_SELF_STATE_WORDS constants
 * from portal/app.js and evaluates THAT code, then pins the wiring
 * (onResponse must consult the predicate; the thinker caption in both
 * renderAnswer and the completeTurn record must come from
 * askBar.thinkerWords, never the local-model words unconditionally).
 * Same wiring-pin precedent as test/portal-ask-self-state-guard.test.mjs
 * and test/portal-ask-contract.test.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');

// Extract a `const NAME = <string literal>;` declaration verbatim.
function extractConst(src, name) {
  const re = new RegExp(`const ${name} = ("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*');`);
  const m = re.exec(src);
  assert.ok(m, `portal/app.js must declare const ${name}`);
  return m[0];
}

// Extract an `askBar.<name> = function (...) { ... }` assignment verbatim
// by brace matching (string-aware enough for a small pure helper).
function extractAskBarFn(src, name) {
  const marker = `askBar.${name} = function`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `portal/app.js must define askBar.${name}`);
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
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  assert.fail(`${name} body never closes`);
}

// Evaluate the shipped constants + helpers, exactly as written.
const harness = new Function(`
  "use strict";
  const askBar = {};
  ${extractConst(app, 'ASK_THINKER_WORDS')}
  ${extractConst(app, 'ASK_SELF_STATE_WORDS')}
  ${extractAskBarFn(app, 'thinkerAnswered')}
  ${extractAskBarFn(app, 'thinkerWords')}
  return { askBar, ASK_THINKER_WORDS, ASK_SELF_STATE_WORDS };
`)();
const { askBar, ASK_THINKER_WORDS, ASK_SELF_STATE_WORDS } = harness;

// The onResponse answered decision, expressed ONLY through the shipped
// predicate and the shipped condition shape (ok + object body + no
// refusal_reason + no error + string answer + predicate true).
const answeredFor = (ok, body) => !!(ok && body && typeof body === 'object' && !body.refusal_reason && !body.error
  && typeof body.answer === 'string' && askBar.thinkerAnswered(body.thinker));

describe('askBar.thinkerAnswered — the shipped predicate', () => {
  it('accepts localmind (the local model answered)', () => {
    assert.equal(askBar.thinkerAnswered('localmind'), true);
  });
  it('accepts self_state (deterministic answer from live state)', () => {
    assert.equal(askBar.thinkerAnswered('self_state'), true);
  });
  it('still rejects seat (an external model must not answer the portal)', () => {
    assert.equal(askBar.thinkerAnswered('seat'), false);
  });
  it('rejects every other value: unknown labels, wrong case, missing', () => {
    for (const t of ['claude', 'LOCALMIND', 'Self_State', 'self-state', '', 'none']) {
      assert.equal(askBar.thinkerAnswered(t), false, `thinker ${JSON.stringify(t)} must not count as answered`);
    }
    assert.equal(askBar.thinkerAnswered(undefined), false);
    assert.equal(askBar.thinkerAnswered(null), false);
  });
});

describe('onResponse answered decision — stubbed response bodies', () => {
  it('a self_state 200 with an answer counts as answered (the defect)', () => {
    const body = { thinker: 'self_state', answer: 'Today is Friday, November 20, 2026.', citations: [] };
    assert.equal(answeredFor(true, body), true, 'self_state 200 must reach the answered path, not the fallback words');
  });
  it('a localmind 200 with an answer counts as answered', () => {
    assert.equal(answeredFor(true, { thinker: 'localmind', answer: 'A local model answer.' }), true);
  });
  it('a seat 200 with an answer still does not count as answered', () => {
    assert.equal(answeredFor(true, { thinker: 'seat', answer: 'An external model answer.' }), false);
  });
  it('a refusal body never counts as answered, whatever the thinker', () => {
    assert.equal(answeredFor(true, { thinker: 'self_state', answer: 'x', refusal_reason: 'memory_stale_refuse' }), false);
    assert.equal(answeredFor(true, { thinker: 'localmind', refusal_reason: 'seat_disabled' }), false);
  });
  it('an error body never counts as answered', () => {
    assert.equal(answeredFor(true, { thinker: 'localmind', answer: 'x', error: 'thinker_unavailable' }), false);
    assert.equal(answeredFor(true, { thinker: 'self_state', error: 'boom' }), false);
  });
  it('a failed request never counts as answered', () => {
    assert.equal(answeredFor(false, { thinker: 'self_state', answer: 'Today is Friday, November 20, 2026.' }), false);
  });
  it('a 200 without a string answer never counts as answered', () => {
    assert.equal(answeredFor(true, { thinker: 'self_state' }), false);
    assert.equal(answeredFor(true, { thinker: 'localmind', answer: 42 }), false);
    assert.equal(answeredFor(true, null), false);
  });
});

describe('askBar.thinkerWords — caption honesty', () => {
  it('the self-state caption names live state, not the local model', () => {
    assert.equal(ASK_SELF_STATE_WORDS, "answered by the brain's live state");
    assert.equal(askBar.thinkerWords('self_state'), ASK_SELF_STATE_WORDS);
    assert.ok(!askBar.thinkerWords('self_state').includes('local model'),
      'a self_state caption must not credit the local model');
  });
  it('the localmind caption is unchanged', () => {
    assert.equal(ASK_THINKER_WORDS, "answered by the brain's small local model, from its own notes");
    assert.equal(askBar.thinkerWords('localmind'), ASK_THINKER_WORDS);
  });
});

describe('wiring — the answered path consults the helpers', () => {
  const onStart = app.indexOf('askBar.onResponse = function');
  assert.notEqual(onStart, -1, 'askBar.onResponse must exist in portal/app.js');
  const onResponse = app.slice(onStart, onStart + 1200);
  const raStart = app.indexOf('askBar.renderAnswer = function');
  assert.notEqual(raStart, -1, 'askBar.renderAnswer must exist in portal/app.js');
  const renderAnswer = app.slice(raStart, raStart + 4500);

  it('onResponse gates on askBar.thinkerAnswered, not the bare localmind comparison', () => {
    assert.ok(onResponse.includes('askBar.thinkerAnswered(body.thinker)'),
      'onResponse must consult askBar.thinkerAnswered(body.thinker)');
    assert.ok(!onResponse.includes("body.thinker === 'localmind'"),
      'the old bare gate (body.thinker === \'localmind\') must be gone from onResponse');
  });
  it('the recorded turn caption comes from askBar.thinkerWords', () => {
    assert.ok(onResponse.includes('thinker: askBar.thinkerWords(body.thinker)'),
      'completeTurn must record thinker: askBar.thinkerWords(body.thinker)');
    assert.ok(!onResponse.includes('thinker: ASK_THINKER_WORDS'),
      'completeTurn must not stamp the local-model words on every answered turn');
  });
  it('renderAnswer sets the thinker line from askBar.thinkerWords', () => {
    assert.ok(renderAnswer.includes("$('#askbar-thinker').textContent = askBar.thinkerWords(body.thinker);"),
      'renderAnswer must set #askbar-thinker from askBar.thinkerWords(body.thinker)');
    assert.ok(!renderAnswer.includes("$('#askbar-thinker').textContent = ASK_THINKER_WORDS;"),
      'renderAnswer must not stamp the local-model words unconditionally');
  });
});
