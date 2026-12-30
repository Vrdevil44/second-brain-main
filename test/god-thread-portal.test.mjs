// God thread portal behaviour — written by the coordinator BEFORE the build
// (QA separation; the builder runs this file, never edits it).
// Pure functions are extracted from portal/app.js and run in a vm, the same
// technique as the KB dashboard tests.
//   - parseThreadOp: the /op command grammar. A malformed /op NEVER falls
//     through to the ask path (it returns {error}); a non-op text returns null.
//   - validRecord: kind 'op' records round-trip with their op object;
//     malformed op objects are rejected (record dropped), other kinds are
//     untouched.
//   - progressWords / progressStage: NO invented stage progression. The
//     in-flight caption is one truthful state at 1s and at 45s alike.
//   - stageLine: the completed-turn stage line is built ONLY from the real
//     timings the backend returns; absent timings -> no line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');

// Extract `askBar.<name> = function (...) { ... }` (brace-matched) and eval it
// as a standalone function in a vm with the given stubs.
function extractFn(name, stubs = {}) {
  const marker = name + ' = function';
  const i = APP.indexOf(marker);
  assert.ok(i !== -1, 'app.js must define askBar.' + name);
  const open = APP.indexOf('{', i);
  let d = 0;
  let end = -1;
  for (let j = open; j < APP.length; j++) {
    if (APP[j] === '{') d++;
    else if (APP[j] === '}') { d--; if (!d) { end = j; break; } }
  }
  assert.ok(end !== -1, 'unbalanced braces for ' + name);
  const src = 'askBar.' + name + ' = ' + APP.slice(i + marker.length - 'function'.length, end + 1) + ';';
  const ctx = { askBar: {}, QUOTE_TEXT_MAX: 300, GOD_THREAD_MAX: 500, ...stubs };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx.askBar[name];
}

// ---------- parseThreadOp ----------

test('parseThreadOp: add and create commands parse into structured ops', () => {
  const parse = extractFn('parseThreadOp');
  assert.deepEqual(parse('/op add place-burnaby The Zorblax flower blooms in April.'),
    { op: 'add', node: 'place-burnaby', text: 'The Zorblax flower blooms in April.' });
  assert.deepEqual(parse('/op create Zorblax Care Guide :: Water the Zorblax weekly.'),
    { op: 'create', title: 'Zorblax Care Guide', text: 'Water the Zorblax weekly.' });
  assert.deepEqual(parse('  /op add topic-zorblax   spaced  text  '),
    { op: 'add', node: 'topic-zorblax', text: 'spaced  text' });
});

test('parseThreadOp: malformed /op commands return an error, never null (never reach the ask path)', () => {
  const parse = extractFn('parseThreadOp');
  for (const bad of ['/op', '/op add', '/op add place-burnaby', '/op add place-burnaby   ', '/op create', '/op create No separator here', '/op create :: text without title', '/op delete place-burnaby x', '/op merge a b']) {
    const r = parse(bad);
    assert.ok(r && typeof r.error === 'string' && r.error.length > 0, 'expected {error} for: ' + JSON.stringify(bad));
  }
});

test('parseThreadOp: ordinary questions are not ops', () => {
  const parse = extractFn('parseThreadOp');
  assert.equal(parse('What is a TFSA?'), null);
  assert.equal(parse('tell me about /op commands'), null);
  assert.equal(parse(''), null);
});

// ---------- validRecord: kind 'op' ----------

const OP_REC = {
  kind: 'op', question: '/op add topic-zorblax The Zorblax flower blooms in April 2027.',
  answer: 'Op proposed: add a fact to topic-zorblax. The write gate and the merge decide.',
  caption: '', thinker: '', warnings: [], cites: [], archived: true, id: 'opturn1', ts: 1794700000000,
  op: { opId: 'op-20261115-abcd1234', op: 'add', node: 'topic-zorblax', title: null, text: 'The Zorblax flower blooms in April 2027.', state: 'proposed', gate: { pass: true, codes: [] } },
};

test('validRecord: op records round-trip with the op object intact', () => {
  const valid = extractFn('validRecord');
  const out = valid(JSON.parse(JSON.stringify(OP_REC)));
  assert.ok(out, 'op record must validate');
  assert.equal(out.kind, 'op');
  assert.equal(out.op.opId, 'op-20261115-abcd1234');
  assert.equal(out.op.state, 'proposed');
  assert.equal(out.op.node, 'topic-zorblax');
});

test('validRecord: malformed op objects are rejected; plain ask records are untouched', () => {
  const valid = extractFn('validRecord');
  assert.equal(valid({ ...OP_REC, op: { ...OP_REC.op, state: 'done!!' } }), null);
  assert.equal(valid({ ...OP_REC, op: { ...OP_REC.op, op: 'delete' } }), null);
  assert.equal(valid({ ...OP_REC, op: undefined }), null);
  const ask = valid({ kind: 'ask', question: 'q', answer: 'a', id: 't1', ts: 5 });
  assert.ok(ask && ask.kind === 'ask');
});

// ---------- honest progress ----------

test('progress: the in-flight caption does not invent stages as time passes', () => {
  const words = extractFn('progressWords');
  const w1 = words(500);
  const w2 = words(10000);
  const w3 = words(45000);
  for (const w of [w1, w2, w3]) {
    assert.ok(!/looking through the notes|small local model is thinking|checking the answer against the notes/i.test(w),
      'in-flight caption must not claim a pipeline stage it cannot know: ' + w);
  }
  // one truthful state: the stage words are the same early and late
  // (only the elapsed-seconds suffix may differ)
  const stageOf = (w) => w.replace(/\s*·\s*[0-9]+\s*s/g, '').replace(/\s+/g, ' ').trim();
  assert.equal(stageOf(w1), stageOf(w3));
  const stage = extractFn('progressStage');
  assert.equal(stage(500), stage(45000), 'progressStage must not advance stages on elapsed time alone');
});

test('stageLine: built only from real backend timings; absent timings -> no line', () => {
  const line = extractFn('stageLine');
  assert.equal(line(null), '');
  assert.equal(line(undefined), '');
  assert.equal(line({}), '');
  const s = line({ retrieval_ms: 320, prompt_eval_ms: 900, eval_ms: 41000, total_ms: 44500 });
  assert.ok(typeof s === 'string' && s.length > 0);
  assert.ok(/44|45/.test(s), 'stage line must reflect the real total (~44.5s): ' + s);
  assert.ok(/0\.3|320/.test(s), 'stage line must reflect the real retrieval time: ' + s);
});

// ---------- thread expansion (tonight chain item 2): tags + record format ----------

test('turnTags: every turn kind carries its owner-facing tags', () => {
  const rawTags = extractFn('turnTags');
  // vm-realm arrays fail deepStrictEqual on prototypes; round-trip them
  // (the same documented pattern as the KB dashboard harness).
  const tags = (rec) => JSON.parse(JSON.stringify(rawTags(rec)));
  assert.deepEqual(tags({ kind: 'ask', question: 'q', answer: 'a' }), ['question', 'answer']);
  assert.deepEqual(tags({ kind: 'ask', question: 'q', answer: 'a', quote: { question: 'x', answer: 'y' } }),
    ['reply', 'answer'], 'a quoted ask is a reply');
  assert.deepEqual(tags({ kind: 'brain', question: '', answer: 'd' }), ['demand']);
  assert.deepEqual(tags({ kind: 'op', question: '', answer: 's' }), ['update']);
  assert.deepEqual(tags({ kind: 'filed', question: '', answer: 'f' }), ['update']);
  assert.deepEqual(tags({ kind: 'refusal', question: 'q', answer: 'r' }), ['answer']);
  assert.deepEqual(tags({ kind: 'ask', question: 'q', answer: '' }), ['question'],
    'an unanswered ask carries no answer tag');
  assert.deepEqual(tags(null), [], 'no record, no tags');
});

test('validRecord: tags are derived and cite confidence survives validation', () => {
  const valid = extractFn('validRecord');
  const ask = valid({ kind: 'ask', question: 'q', answer: 'a', cites: [{ fid: 'F-0001', lit: true, snippet: 's', confidence: 0.9 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(ask.tags)), ['question', 'answer']);
  assert.equal(ask.cites[0].confidence, 0.9, 'provenance confidence is part of the record format');
  const quoted = valid({ kind: 'ask', question: 'q', answer: 'a', quote: { question: 'x', answer: 'y' }, cites: [] });
  assert.deepEqual(JSON.parse(JSON.stringify(quoted.tags)), ['reply', 'answer']);
  const brain = valid({ kind: 'brain', question: '', answer: 'd', cites: [] });
  assert.deepEqual(JSON.parse(JSON.stringify(brain.tags)), ['demand']);
  const badConf = valid({ kind: 'ask', question: 'q', answer: 'a', cites: [{ fid: 'F-0002', confidence: 'high' }] });
  assert.equal(badConf.cites[0].confidence, null, 'a non-numeric confidence degrades to null, never a string');
});
