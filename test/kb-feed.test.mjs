// kb-feed.test.mjs — tonight chain item 9, BACKEND FEED scene.
// Spec: portal-face-design-2026-11-15.md section 7 (KB realtime dashboard,
// backend feed extensions). live-state gains health.merge / health.gate /
// health.semantic / health.ask / health.processes and a top-level
// training block. Every field names its artefact here; a field with no
// artefact stays ABSENT (the payload never carries a placeholder).
//
// Artefact map (verified on the box, 2026-11-15):
//   health.merge      .brain/last-merge.json (consolidate clone, then repo clone)
//   health.gate       last-merge.json `rejected` + inbox/rejected/ pile count
//   health.semantic   semantic-prod corpus census via the ask module's own
//                     indexInfo probe (.brain/embeddings.jsonl + knowledge/)
//   health.ask        backend.log `portal-ask` lines (buildAskLogPayload shape)
//   health.processes  the process-events builder output (eventsCache.events)
//   health.audit      NO per-run doctor artefact exists on the box or in the
//                     repo (doctor output is transient in consolidate/CI
//                     logs), so the field stays absent by design — pinned
//                     below, never fabricated.
//   training.*        mirror-master knowledge/ fact-id set minus the
//                     semantic-prod snapshot's knowledge/ fact-id set (the
//                     snapshot's set is byte-identical to the refresh
//                     driver's baseline commit 7a69cfd set, verified by
//                     comm both ways = 0), plus RUNS.md tail date + 7 days.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  buildMergeBlock,
  buildGateBlock,
  buildSemanticBlock,
  parseAskLog,
  buildProcessesBlock,
  buildTrainingBlock,
  extractFactIds,
} from '../backend/kb-feed.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ---- real fixtures (verbatim shapes from the live artefacts) ----
const LAST_MERGE = {
  at: '2026-11-15T23:31:19.668Z', merged: 1, rejected: 0, duplicates: 0,
  ids: Array.from({ length: 29 }, (_, i) => 'F-' + (2326 + i)),
};

// backend.log lines, byte-shaped like the box's real portal-ask entries.
const askLine = (at, over = {}) => at + ' portal-ask ' + JSON.stringify({
  at, request_id: 'r-' + at, thinker: 'localmind', citation_count: 2, status: 200,
  refusal_reason: null, retrieval_ms: 100, prompt_tokens: null, prompt_eval_ms: null,
  eval_tokens: null, eval_ms: null, total_ms: 200, ...over,
});
const ASK_LOG = [
  '2026-11-15T20:00:00.000Z broadcast state rev=abc beat=2800 clients=1',
  askLine('2026-11-15T23:59:00.000Z', { total_ms: 90, retrieval_ms: 40 }),
  askLine('2026-11-16T03:49:45.924Z', { total_ms: 108, retrieval_ms: 51 }),
  askLine('2026-11-16T04:10:00.000Z', { status: 429, refusal_reason: 'rate_limited', total_ms: null, retrieval_ms: null }),
  '2026-11-16T04:30:00.000Z portal-ask {torn json',
  askLine('2026-11-16T04:51:20.433Z', { total_ms: 671, retrieval_ms: 381 }),
].join('\n');
const ASK_NOW = Date.parse('2026-11-16T12:00:00Z');

test('health.merge: last-merge.json maps verbatim, facts counted from ids', () => {
  const b = buildMergeBlock(LAST_MERGE);
  assert.deepEqual(b, {
    at: '2026-11-15T23:31:19.668Z', merged: 1, rejected: 0, duplicates: 0, facts: 29,
  });
});

test('health.merge: no ids array, no facts key; junk stays absent', () => {
  const b = buildMergeBlock({ at: '2026-11-12T02:14:32-08:00', merged: 11, rejected: 6, duplicates: 2 });
  assert.deepEqual(b, { at: '2026-11-12T10:14:32.000Z', merged: 11, rejected: 6, duplicates: 2 });
  assert.ok(!('facts' in b), 'facts appears only when the artefact carries ids');
  assert.equal(buildMergeBlock(null), null);
  assert.equal(buildMergeBlock({ at: 'not a date', merged: 1 }), null);
  assert.equal(buildMergeBlock({ at: '2026-11-12T00:00:00Z', merged: '1' }), null, 'string counts are not coerced');
  assert.equal(buildMergeBlock('last-merge'), null);
});

test('health.gate: rejected last run from last-merge.json, pile from inbox/rejected/', () => {
  assert.deepEqual(buildGateBlock({ mergeRaw: LAST_MERGE, pile: 130 }),
    { rejected_last_run: 0, pile: 130 }, 'zero rejections is a real value and must show');
  assert.deepEqual(buildGateBlock({ mergeRaw: { ...LAST_MERGE, rejected: 3 }, pile: 0 }),
    { rejected_last_run: 3, pile: 0 });
});

test('health.gate: each half survives the other half missing; both missing, block absent', () => {
  assert.deepEqual(buildGateBlock({ mergeRaw: null, pile: 130 }), { pile: 130 });
  assert.deepEqual(buildGateBlock({ mergeRaw: LAST_MERGE, pile: null }), { rejected_last_run: 0 });
  assert.equal(buildGateBlock({ mergeRaw: null, pile: null }), null);
  assert.equal(buildGateBlock({}), null);
  assert.deepEqual(buildGateBlock({ mergeRaw: LAST_MERGE, pile: '130' }), { rejected_last_run: 0 },
    'a string pile is not a count; the merge half still lands');
});

test('health.semantic: the ask indexInfo census maps to rows/facts/stamp/at', () => {
  const b = buildSemanticBlock({
    indexRows: 2380, corpusFacts: 1376, model: 'brain-minilm-refresh-20261116d',
    mtimeMs: Date.parse('2026-11-16T01:19:15.391Z'),
  });
  assert.deepEqual(b, {
    rows: 2380, facts: 1376, stamp: 'brain-minilm-refresh-20261116d', at: '2026-11-16T01:19:15.391Z',
  });
});

test('health.semantic: an empty or model-less index stays absent', () => {
  assert.equal(buildSemanticBlock({ indexRows: 0, corpusFacts: 0, model: 'm', mtimeMs: 0 }), null);
  assert.equal(buildSemanticBlock({ indexRows: 2380, corpusFacts: 1376, model: null, mtimeMs: 1 }), null);
  assert.equal(buildSemanticBlock({ indexRows: 2380, corpusFacts: 1376, model: '', mtimeMs: 1 }), null);
  assert.equal(buildSemanticBlock(null), null);
  const noTime = buildSemanticBlock({ indexRows: 10, corpusFacts: 8, model: 'm' });
  assert.deepEqual(noTime, { rows: 10, facts: 8, stamp: 'm' }, 'no index mtime, no at key');
});

test('health.ask: last timings and asks-today from portal-ask log lines', () => {
  const b = parseAskLog(ASK_LOG, ASK_NOW);
  assert.deepEqual(b, {
    last_at: '2026-11-16T04:51:20.433Z', last_total_ms: 671, last_retrieval_ms: 381, today: 2,
  }, 'only status-200 asks count; the 429 and the torn line do not');
});

test('health.ask: null timings are omitted, never zeroed; no asks, no block', () => {
  const log = askLine('2026-11-16T01:00:00.000Z', { total_ms: null, retrieval_ms: null });
  const b = parseAskLog(log, ASK_NOW);
  assert.deepEqual(b, { last_at: '2026-11-16T01:00:00.000Z', today: 1 });
  assert.equal(parseAskLog('', ASK_NOW), null);
  assert.equal(parseAskLog('2026-11-16T01:00:00.000Z broadcast state rev=x', ASK_NOW), null);
  assert.equal(parseAskLog(null, ASK_NOW), null);
});

test('health.processes: the process-events stream summarises by kind', () => {
  const events = [
    { t: '2026-11-15T10:00:00.000Z', kind: 'merge', label: 'Consolidation: 5 facts merged', fids: [] },
    { t: '2026-11-16T00:00:00.000Z', kind: 'training', label: 'GPU training 2026-11-16d', fids: [] },
    { t: '2026-11-16T02:00:00.000Z', kind: 'merge', label: 'Consolidation: 1 fact merged', fids: [] },
    { t: 'junk', kind: 'arrival', label: 'New in the inbox: x', fids: [] },
  ];
  assert.deepEqual(buildProcessesBlock(events), {
    total: 3, by_kind: { merge: 2, training: 1 },
    last_at: '2026-11-16T02:00:00.000Z', last_kind: 'merge',
  });
  assert.equal(buildProcessesBlock([]), null);
  assert.equal(buildProcessesBlock(null), null);
});

test('training: facts_since_refresh is the driver set difference on knowledge/', () => {
  const b = buildTrainingBlock({
    currentIds: ['F-0001', 'F-0002', 'F-5100'],
    baselineIds: ['F-0001', 'F-0002'],
    lastRunAt: '2026-11-16T00:00:00.000Z',
  });
  assert.deepEqual(b, { facts_since_refresh: 1, next_outer_date: '2026-11-23T00:00:00.000Z' },
    'next outer date is computed (last run + 7 days), never a hard-coded string');
  const sets = buildTrainingBlock({
    currentIds: new Set(['F-0001', 'F-0002']), baselineIds: new Set(['F-0001', 'F-0002']),
  });
  assert.deepEqual(sets, { facts_since_refresh: 0 }, 'zero new facts is a real value');
});

test('training: each field survives the other missing; nothing grounded, block absent', () => {
  assert.deepEqual(buildTrainingBlock({ lastRunAt: '2026-11-16T00:00:00.000Z' }),
    { next_outer_date: '2026-11-23T00:00:00.000Z' });
  assert.equal(buildTrainingBlock({}), null);
  assert.equal(buildTrainingBlock(null), null);
  assert.equal(buildTrainingBlock({ currentIds: ['F-0001'] }), null,
    'a set difference needs both sets');
  assert.equal(buildTrainingBlock({ lastRunAt: 'junk' }), null);
});

test('extractFactIds: the driver regex over full text, deduplicated', () => {
  const ids = extractFactIds('[F-1234] Some fact -> CONTEXT [F-0037]\n[F-1234] again, plus F-999 mention');
  assert.deepEqual([...ids].sort(), ['F-0037', 'F-1234', 'F-999']);
  assert.deepEqual(extractFactIds(''), []);
  assert.deepEqual(extractFactIds(null), []);
});

test('health.audit stays absent: no builder, no server key (no doctor artefact exists)', async () => {
  const mod = await import('../backend/kb-feed.mjs');
  assert.ok(!('buildAuditBlock' in mod), 'kb-feed must not invent an audit builder');
  const srv = read('backend/server.mjs');
  assert.ok(!srv.includes('h.audit') && !srv.includes('health.audit'),
    'server.mjs must not carry a health.audit key until a doctor artefact exists');
});

test('wiring: server assembles the feed from the named artefacts only', () => {
  const srv = read('backend/server.mjs');
  assert.match(srv, /from "\.\/kb-feed\.mjs"/, 'server imports the pure kb-feed builders');
  assert.match(srv, /last-merge\.json/, 'merge artefact: .brain/last-merge.json');
  assert.match(srv, /inbox.*rejected|rejected.*inbox/, 'gate artefact: inbox/rejected/');
  assert.match(srv, /indexInfo/, 'semantic census comes from the ask module indexInfo probe');
  assert.match(srv, /semantic-prod/, 'semantic census root: semantic-prod');
  assert.match(srv, /parseAskLog/, 'ask block parses the backend log portal-ask lines');
  assert.match(srv, /buildProcessesBlock\(eventsCache\.events\)/,
    'processes reuses the process-events builder output, never a second parser');
  for (const key of ['h.merge', 'h.gate', 'h.semantic', 'h.ask', 'h.processes']) {
    assert.ok(srv.includes(key), 'readHealth attaches ' + key + ' when its artefact lands');
  }
  assert.ok(srv.includes('training'), 'liveState carries the top-level training block');
});

test('wiring: stateHash counts the new blocks discretely (window-block pattern)', () => {
  const srv = read('backend/server.mjs');
  const hashFn = srv.slice(srv.indexOf('function stateHash'), srv.indexOf('function composeState'));
  assert.ok(hashFn.length > 0, 'stateHash exists');
  for (const frag of ['merge', 'semantic', 'training', 'facts_since_refresh']) {
    assert.ok(hashFn.includes(frag), 'stateHash folds ' + frag + ' into change detection');
  }
});

test('wiring: the manifest pins kb-feed.mjs and the bumped server.mjs by sha256', () => {
  const man = JSON.parse(read('backend/backend-manifest.json'));
  assert.equal(man.version, '2026-12-31.3', 'manifest version bumps past 2026-11-18.1 (server.mjs ask changes re-pinned by sha256; counts.mjs pin corrected to scripts/ source)');
  for (const name of ['server.mjs', 'kb-feed.mjs']) {
    assert.ok(man.files[name], 'manifest entry exists for ' + name);
    const sha = createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'backend', name))).digest('hex');
    assert.equal(man.files[name], sha, 'backend/' + name + ' sha matches the manifest');
  }
  const chk = fs.readFileSync(path.join(ROOT, 'backend', 'server.mjs'), 'utf8');
  assert.ok(chk.includes('/api/live-state'), 'server still serves live-state');
});
