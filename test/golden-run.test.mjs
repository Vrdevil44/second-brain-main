import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judge, summarize, loadQueries, compareToBaseline } from '../scripts/golden-run.mjs';
import { scanCorpus } from '../scripts/semantic-retrieval.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const QUERIES = loadQueries(join(ROOT, '.brain/eval/golden-queries.jsonl'));
const KINDS = ['exact', 'relation', 'unrecorded', 'move', 'superseded', 'dormant', 'paraphrase', 'ambiguous', 'everyday'];
const SELF_KINDS = ['date', 'time', 'weekday', 'greeting', 'facts', 'things', 'relations', 'beat', 'mode'];

test('golden set: ids unique, kinds known, 30-40 queries, ambiguous are report-only', () => {
  assert.equal(new Set(QUERIES.map((q) => q.id)).size, QUERIES.length);
  const counted = QUERIES.filter((q) => q.kind !== 'everyday');
  assert.ok(counted.length >= 30 && counted.length <= 40);
  for (const q of QUERIES) {
    assert.ok(KINDS.includes(q.kind), q.id);
    if (q.kind === 'ambiguous') assert.equal(q.report_only, true);
    if (q.kind === 'everyday') {
      assert.equal(q.report_only, true, q.id);
      assert.ok(SELF_KINDS.includes(q.self_kind), q.id);
      for (const n of q.expect) assert.ok(SELF_KINDS.some((t) => n === `{${t}}`), `${q.id}: expect token "${n}" not a live-state token`);
    }
  }
});

test('golden set: every expect needle is in the expected fact line in knowledge/ (not scripts/ or tests)', () => {
  const by = new Map(scanCorpus(ROOT).map((f) => [f.id, f.text]));
  for (const q of QUERIES) {
    if (q.kind === 'everyday') continue;
    for (const id of [...(q.expect_fid || []), ...(q.forbid || [])]) assert.ok(by.has(id), `${q.id}: ${id} missing from knowledge/`);
    for (const n of q.expect) assert.ok((q.expect_fid || []).some((id) => by.get(id).includes(n)), `${q.id}: needle "${n}" not in expect_fid text`);
  }
});

test('judge: needle kinds need every needle in top-3 and the top F-ID in expect_fid', () => {
  const q = { kind: 'exact', expect: ['alpha', 'beta'], expect_fid: ['F-0001'] };
  const hit = (fid, text) => ({ fid, text });
  assert.equal(judge(q, [hit('F-0001', 'alpha'), hit('F-0002', 'beta')]).pass, true);
  assert.equal(judge(q, [hit('F-0002', 'alpha beta'), hit('F-0001', 'x')]).pass, false, 'top hit not expected');
  assert.equal(judge(q, [hit('F-0001', 'alpha'), hit('F-9', 'x'), hit('F-8', 'y'), hit('F-7', 'beta')]).pass, false, 'needle outside top 3');
  assert.equal(judge(q, [hit('F-0002', 'x'), hit('F-0001', 'alpha beta')]).rank_of_expected, 2);
});

test('judge: unrecorded passes only on zero hits / status unrecorded; ambiguous is never scored', () => {
  assert.equal(judge({ kind: 'unrecorded', expect: [] }, []).pass, true);
  assert.equal(judge({ kind: 'unrecorded', expect: [] }, [{ fid: 'F-1', text: 'junk' }]).pass, false);
  assert.equal(judge({ kind: 'unrecorded', expect: [] }, [], { status: 'ok' }).pass, false);
  assert.equal(judge({ kind: 'unrecorded', expect: [] }, [], { status: 'unrecorded' }).pass, true);
  assert.equal(judge({ kind: 'ambiguous', expect: [], report_only: true }, []).pass, null);
});

test('judge: superseded fails on a forbidden id and cannot pass by returning nothing when expect_fid is set', () => {
  const q = { kind: 'superseded', expect: [], expect_fid: ['F-2'], forbid: ['F-1'] };
  assert.equal(judge(q, [{ fid: 'F-2', text: '' }]).pass, true);
  assert.equal(judge(q, [{ fid: 'F-2', text: '' }, { fid: 'F-1', text: '' }]).pass, false);
  assert.equal(judge(q, []).pass, false);
  assert.equal(judge({ kind: 'dormant', expect: [], forbid: ['F-1'] }, []).pass, true);
});

test('summarize excludes report-only queries; compare refuses a different engine availability set', () => {
  const qs = [{ id: 'x', kind: 'exact' }, { id: 'g', kind: 'ambiguous', report_only: true }];
  const s = summarize([{ id: 'x', pass: true }, { id: 'g', pass: null }], qs);
  assert.deepEqual([s.pass_count, s.total], [1, 1]);
  const base = { env: { engines_available: { semantic: false }, rerank_setting: 'off' }, queries: [{ id: 'x', path: 'lookup', pass: true }] };
  const rows = [{ id: 'x', pass: false }];
  const same = compareToBaseline(base, { engines_available: { semantic: false }, rerank_setting: 'off' }, rows, qs, 'lookup');
  assert.deepEqual([same.valid, same.regressions], [true, ['x']]);
  assert.equal(compareToBaseline(base, { engines_available: { semantic: true }, rerank_setting: 'off' }, rows, qs, 'lookup').valid, false);
});
