import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  MISTAKE_STORE_CORRUPT,
  validateRow,
  loadStore,
  logMistake,
  runIngest,
  consultBeforePromote,
  report,
  runMistakeBankCmd,
} from '../scripts/reasoning-mistake-bank.mjs';

function createTmpDir() {
  const dir = join(tmpdir(), `test-reasoning-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, '.brain'), { recursive: true });
  return dir;
}

test('T1: double-ingest idempotency', async () => {
  const root = createTmpDir();
  const mistakesFile = join(root, '.brain', 'prediction-mistakes.jsonl');
  const row = {
    at: '2026-10-20T10:00:00Z',
    id: 'PM-0001',
    version: 1,
    frame: 'short_term',
    probability: 0.85,
    evidence: 'outdated fact',
    missed_factors: ['recent contradiction'],
  };
  writeFileSync(mistakesFile, JSON.stringify(row) + '\n');

  const now = '2026-10-20T12:00:00Z';
  const nowIso = '2026-10-20T12:00:00.000Z'; // toIso canonicalizes to millis

  const result1 = runIngest({ root, now });
  assert.strictEqual(result1.ingested, 1);

  const store1 = loadStore(root);
  assert.strictEqual(store1.length, 1);
  const m1 = store1[0];
  assert.strictEqual(m1.id, 'M-0001');
  assert.strictEqual(m1.ts, nowIso);
  assert.strictEqual(
    m1.what_inferred,
    'Prediction PM-0001 (v1, frame short_term) at probability 0.85'
  );
  assert.strictEqual(m1.why_wrong, 'Prediction missed: outdated fact');
  assert.strictEqual(
    m1.corrected_pattern,
    'Re-check short_term predictions: examine recent contradiction class before confidence assignment'
  );
  assert.strictEqual(m1.source, 'prediction-miss');
  assert.strictEqual(m1.failure_mode, 'OTHER');
  assert.strictEqual(m1.severity, 'medium');
  assert.deepStrictEqual(m1.linked_fact_ids, []);
  assert.strictEqual(m1.linked_proposal_id, null);
  assert.strictEqual(m1.domain, 'unknown');

  const result2 = runIngest({ root, now });
  assert.strictEqual(result2.ingested, 0);
  assert.ok(result2.skipped >= 1);

  const store2 = loadStore(root);
  assert.strictEqual(store2.length, 1);
});

test('T2: verdict reject→accept', async () => {
  const root = createTmpDir();
  const ledgerFile = join(root, '.brain', 'verdict-ledger.jsonl');
  const rows = [
    {
      ts: '2026-10-19T10:00:00Z',
      verdict: 'reject',
      rules_fired: ['R-3'],
      content_sha: 'abc123',
      proposal_id: 'P-1',
      reflection: 'bad call',
    },
    {
      ts: '2026-10-20T10:00:00Z',
      verdict: 'accept',
      rules_fired: ['R-1'],
      content_sha: 'abc123',
      proposal_id: 'P-2',
      reflection: 'fine',
    },
  ];
  rows.forEach((r) => {
    writeFileSync(ledgerFile, JSON.stringify(r) + '\n', { flag: 'a' });
  });

  const now = '2026-10-20T14:00:00Z';
  runIngest({ root, now });

  const store = loadStore(root);
  assert.strictEqual(store.length, 1);
  const m = store[0];
  assert.strictEqual(m.source, 'verdict-contradiction');
  assert.strictEqual(m.failure_mode, 'WRONG_VERDICT');
  assert.strictEqual(m.severity, 'high');
  assert.strictEqual(m.what_inferred, 'bad call');
  assert.strictEqual(m.why_wrong, 'R-3 contradiction ruled against content that a later verdict accepted');
  assert.strictEqual(m.linked_proposal_id, 'P-1');
});

test('T2b: reject→reject→accept yields ONE row (first transition only)', async () => {
  const root = createTmpDir();
  const ledgerFile = join(root, '.brain', 'verdict-ledger.jsonl');
  const rows = [
    { ts: '2026-10-18T10:00:00Z', verdict: 'reject', rules_fired: ['R-3'], content_sha: 'multi1', proposal_id: 'P-a', reflection: 'first' },
    { ts: '2026-10-19T10:00:00Z', verdict: 'reject', rules_fired: ['R-3'], content_sha: 'multi1', proposal_id: 'P-b', reflection: 'second' },
    { ts: '2026-10-20T10:00:00Z', verdict: 'accept', rules_fired: ['R-1'], content_sha: 'multi1', proposal_id: 'P-c', reflection: 'accepted' },
  ];
  rows.forEach((r) => {
    writeFileSync(ledgerFile, JSON.stringify(r) + '\n', { flag: 'a' });
  });
  runIngest({ root, now: '2026-10-20T14:00:00Z' });
  const store = loadStore(root);
  assert.strictEqual(store.length, 1);
  assert.strictEqual(store[0].what_inferred, 'first');
});

test('T3: two accepts same content_sha → 0 rows', async () => {
  const root = createTmpDir();
  const ledgerFile = join(root, '.brain', 'verdict-ledger.jsonl');
  const rows = [
    { ts: '2026-10-19T10:00:00Z', verdict: 'accept', rules_fired: ['R-1'], content_sha: 'xyz789', proposal_id: 'P-3', reflection: 'okay' },
    { ts: '2026-10-20T10:00:00Z', verdict: 'accept', rules_fired: ['R-2'], content_sha: 'xyz789', proposal_id: 'P-4', reflection: 'also okay' },
  ];
  rows.forEach((r) => {
    writeFileSync(ledgerFile, JSON.stringify(r) + '\n', { flag: 'a' });
  });
  runIngest({ root, now: '2026-10-20T14:00:00Z' });
  const store = loadStore(root);
  assert.strictEqual(store.length, 0);
});

test('T4: self-refine winner=refined', async () => {
  const root = createTmpDir();
  const selfRefineDir = join(root, '.brain', 'self-refine');
  mkdirSync(selfRefineDir, { recursive: true });

  const bundleRefined = {
    proposal_id: 'P-9',
    file: 'inbox/proposals/x.md',
    critique: 'the claim cites a fact that was superseded',
    revision: 'cite F-0002 instead',
    winner: 'refined',
  };
  writeFileSync(join(selfRefineDir, 'bundle-1.json'), JSON.stringify(bundleRefined));

  const now = '2026-10-20T15:00:00Z';
  runIngest({ root, now });

  const store = loadStore(root);
  assert.strictEqual(store.length, 1);
  const m = store[0];
  assert.strictEqual(m.source, 'self-refine');
  assert.strictEqual(m.what_inferred, 'Original proposal P-9 (inbox/proposals/x.md) as written');
  assert.strictEqual(m.why_wrong, 'the claim cites a fact that was superseded');
  assert.strictEqual(m.corrected_pattern, 'cite F-0002 instead');
  assert.strictEqual(m.severity, 'low');
});

test('T4b: self-refine winner=original → 0 rows', async () => {
  const root = createTmpDir();
  const selfRefineDir = join(root, '.brain', 'self-refine');
  mkdirSync(selfRefineDir, { recursive: true });

  const bundleOriginal = {
    proposal_id: 'P-10',
    file: 'inbox/proposals/y.md',
    critique: 'some critique',
    revision: 'some revision',
    winner: 'original',
  };
  writeFileSync(join(selfRefineDir, 'bundle-2.json'), JSON.stringify(bundleOriginal));

  runIngest({ root, now: '2026-10-20T15:00:00Z' });
  const store = loadStore(root);
  assert.strictEqual(store.length, 0);
});

test('T5: corrupt store', async () => {
  const root = createTmpDir();
  const storeFile = join(root, '.brain', 'reasoning-mistakes.jsonl');
  const validRow = {
    id: 'M-0001',
    ts: '2026-10-20T10:00:00Z',
    source: 'manual-audit',
    failure_mode: 'OTHER',
    severity: 'low',
    what_inferred: 'test',
    why_wrong: 'test',
    corrected_pattern: 'test',
    linked_fact_ids: [],
    linked_proposal_id: null,
    domain: 'unknown',
    dedup_key: 'x',
  };
  writeFileSync(storeFile, JSON.stringify(validRow) + '\n');
  writeFileSync(storeFile, '{broken\n', { flag: 'a' });

  const result = runMistakeBankCmd({ root, args: ['--list'], now: Date.now() });
  assert.strictEqual(result.code, 2);
  assert(result.stderr.includes(MISTAKE_STORE_CORRUPT));
  assert.strictEqual(result.stdout, '');
});

test('T5b: corrupt store blocks --ingest too', async () => {
  const root = createTmpDir();
  const storeFile = join(root, '.brain', 'reasoning-mistakes.jsonl');
  writeFileSync(storeFile, '{broken\n');
  const result = runMistakeBankCmd({ root, args: ['--ingest'], now: Date.now() });
  assert.strictEqual(result.code, 2);
  assert(result.stderr.includes(MISTAKE_STORE_CORRUPT));
});

test('T6: consult domain+mode match', async () => {
  const now = '2026-10-20T12:00:00Z';
  const rows = [
    {
      id: 'M-0001', ts: '2026-10-10T12:00:00Z', source: 'manual-audit',
      failure_mode: 'FALSE_MEMORY', severity: 'high',
      what_inferred: 'test', why_wrong: 'test', corrected_pattern: 'check evidence',
      linked_fact_ids: [], linked_proposal_id: null, domain: 'projects',
    },
    {
      id: 'M-0002', ts: '2026-10-15T12:00:00Z', source: 'manual-audit',
      failure_mode: 'FALSE_MEMORY', severity: 'high',
      what_inferred: 'test', why_wrong: 'test', corrected_pattern: 'check evidence',
      linked_fact_ids: [], linked_proposal_id: null, domain: 'topics',
    },
  ];

  const result = consultBeforePromote('F-9999', { domain: 'projects', promotionContext: {}, now, rows });
  assert.strictEqual(result.warnings.length, 1);
  assert.strictEqual(result.warnings[0].id, 'M-0001');
  assert.strictEqual(result.warnings[0].failure_mode, 'FALSE_MEMORY');
  assert.strictEqual(result.warnings[0].corrected_pattern, 'check evidence');
  assert.strictEqual(result.warnings[0].recency_days, 10);
});

test('T6b: domain=unknown rows match on failure-mode alone', async () => {
  const now = '2026-10-20T12:00:00Z';
  const rows = [
    {
      id: 'M-0009', ts: '2026-10-18T12:00:00Z', source: 'prediction-miss',
      failure_mode: 'FALSE_CORROBORATION', severity: 'medium',
      what_inferred: 'test', why_wrong: 'test', corrected_pattern: 'check independence',
      linked_fact_ids: [], linked_proposal_id: null, domain: 'unknown',
    },
  ];
  const result = consultBeforePromote('F-7777', { domain: 'people', promotionContext: {}, now, rows });
  assert.strictEqual(result.warnings.length, 1);
  assert.strictEqual(result.warnings[0].id, 'M-0009');
});

test('T7: linked_fact_ids path', () => {
  const now = '2026-10-20T12:00:00Z';
  const rows = [
    {
      id: 'M-0003', ts: now, source: 'manual-audit',
      failure_mode: 'OTHER', severity: 'low',
      what_inferred: 'test', why_wrong: 'test', corrected_pattern: 'test',
      linked_fact_ids: ['F-1111', 'F-2222'], linked_proposal_id: null, domain: 'people',
    },
  ];
  const result = consultBeforePromote('F-1111', { domain: 'topics', promotionContext: {}, now, rows });
  assert.strictEqual(result.warnings.length, 1);
  assert.strictEqual(result.warnings[0].id, 'M-0003');
});

test('T8: 90-day filter', () => {
  const now = '2026-10-20T12:00:00Z';
  const rows = [
    {
      id: 'M-0004', ts: '2026-07-12T12:00:00Z', source: 'manual-audit',
      failure_mode: 'NEGATION_MISS', severity: 'high',
      what_inferred: 'test', why_wrong: 'test', corrected_pattern: 'test',
      linked_fact_ids: [], linked_proposal_id: null, domain: 'people',
    },
  ];
  const result = consultBeforePromote('F-5555', { domain: 'people', promotionContext: {}, now, rows });
  assert.strictEqual(result.warnings.length, 0);
});

test('T9: SINK_VIOLATION floor', async () => {
  const root = createTmpDir();
  const now = '2026-10-20T16:00:00Z';
  const result = logMistake(
    {
      source: 'manual-audit',
      failure_mode: 'SINK_VIOLATION',
      severity: 'low',
      what_inferred: 'X',
      why_wrong: 'Y',
      corrected_pattern: 'Z',
      linked_fact_ids: [],
      linked_proposal_id: null,
      domain: 'topics',
    },
    { now, root }
  );
  assert.strictEqual(result.ok, true);
  const store = loadStore(root);
  assert.strictEqual(store.length, 1);
  assert.strictEqual(store[0].severity, 'high');
});

test('T10: --log schema failure', async () => {
  const invalidRow = { source: 'manual-audit' };
  const errors = validateRow(invalidRow, { stored: false });
  assert.ok(Array.isArray(errors) && errors.length > 0);

  const root = createTmpDir();
  const logResult = logMistake(invalidRow, { now: Date.now(), root });
  assert.strictEqual(logResult.ok, false);

  const store = loadStore(root);
  assert.strictEqual(store.length, 0);
});

test('T11: report', () => {
  const rows = [
    { failure_mode: 'FALSE_MEMORY', domain: 'projects', source: 'his-correction' },
    { failure_mode: 'FALSE_MEMORY', domain: 'topics', source: 'manual-audit' },
    { failure_mode: 'WRONG_VERDICT', domain: 'people', source: 'verdict-contradiction' },
  ];
  const rep = report(rows);
  assert.strictEqual(rep.total, 3);
  assert.deepStrictEqual(rep.by_failure_mode, [
    { failure_mode: 'FALSE_MEMORY', count: 2 },
    { failure_mode: 'WRONG_VERDICT', count: 1 },
  ]);
  assert.deepStrictEqual(rep.top_repeats, []);
  assert.strictEqual(rep.his_correction_count, 1);
});

test('T12: empty store', async () => {
  const root = createTmpDir();
  const result = runMistakeBankCmd({ root, args: ['--list', '--json'], now: Date.now() });
  assert.strictEqual(result.code, 0);
  const output = JSON.parse(result.stdout);
  assert.strictEqual(Array.isArray(output), true);
  assert.strictEqual(output.length, 0);
});
