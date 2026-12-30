// self-eval.test.mjs — fail-first tests for scripts/self-eval.mjs (Phase D, d3:
// the nightly self-eval tripwire). Drafted by the non-builder Claude API seat;
// pinned by the lane coordinator.
//
// Contract pinned here:
// - runSelfEval({ root, scoreFn, now, dryRun }) scores the golden ASK engine
//   (scoreFn injectable; default runs golden-run's ask engine over its own
//   tree), compares per-counted-query results with the stored baseline at
//   <root>/.brain/eval/self-eval-last.json, appends every scored run to
//   self-eval-history.jsonl, and ALWAYS updates state after a scored run
//   (a regression therefore fires once per distinct regressed set; the open
//   demand is the persistent signal).
// - Regression = any counted query flipping true->false, or the pass count
//   dropping. On regression exactly one demand is filed (source 'core', kind
//   'technique', asksHim false, budget 0.01) whose statement carries the
//   dedupe token self-eval:<sorted regressed ids>; an open demand already
//   carrying the token dedupes; 8+ open core demands refuse with
//   refused.code CORE_CEILING (shared helper with core-demands).
// - CLI: node scripts/self-eval.mjs [--root DIR] [--dry-run] prints a JSON
//   summary and exits 1 whenever a regression is DETECTED (filed, deduped or
//   refused), 0 otherwise. The nightly consolidate step-10 sub-action logs
//   that exit code without failing consolidation.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import os from 'os'
import { runSelfEval } from '../scripts/self-eval.mjs'
import { addDemand, readDemands } from '../scripts/demands.mjs'
import { CLASS_ORDER } from '../scripts/classify.mjs'

function makeScore(map) {
  return async () => {
    const perQuery = map
    const passCount = Object.values(perQuery).filter(v => v === true).length
    const total = Object.keys(perQuery).length
    return { perQuery, passCount, total }
  }
}

function readJsonL(path) {
  try {
    return readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line))
  } catch {
    return []
  }
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

test('First run establishes the baseline', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn = makeScore({ q1: true, q2: true, q3: false })
  const result = await runSelfEval({ root, scoreFn, now: new Date(), dryRun: false })

  assert.equal(result.scored, true)
  assert.equal(result.baselineEstablished, true)
  assert.equal(result.regression, false)
  assert.deepEqual(result.regressedIds, [])
  assert.equal(result.passCount, 2)
  assert.equal(result.total, 3)
  assert.equal(result.filedDemandId, null)
  assert.equal(result.deduped, false)
  assert.equal(result.refused, null)

  const state = readJson(join(root, '.brain/eval/self-eval-last.json'))
  assert(state !== null, 'State file should exist')
  assert.equal(state.pass_count, 2)
  assert.equal(state.total, 3)
  assert.deepEqual(state.per_query, { q1: true, q2: true, q3: false })

  const history = readJsonL(join(root, '.brain/eval/self-eval-history.jsonl'))
  assert.equal(history.length, 1)

  const demands = await readDemands(root)
  assert.equal(demands.length, 0)
})

test('Identical second run: no regression, no demand', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn = makeScore({ q1: true, q2: true, q3: false })

  await runSelfEval({ root, scoreFn, now: new Date(), dryRun: false })
  const result = await runSelfEval({ root, scoreFn, now: new Date(), dryRun: false })

  assert.equal(result.scored, true)
  assert.equal(result.regression, false)
  assert.deepEqual(result.regressedIds, [])
  assert.equal(result.filedDemandId, null)

  const state = readJson(join(root, '.brain/eval/self-eval-last.json'))
  assert.deepEqual(state.per_query, { q1: true, q2: true, q3: false })

  const history = readJsonL(join(root, '.brain/eval/self-eval-history.jsonl'))
  assert.equal(history.length, 2)

  const demands = await readDemands(root)
  assert.equal(demands.length, 0)
})

test('A true->false flip files exactly one demand', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn1 = makeScore({ q1: true, q2: true, q3: false })
  const scoreFn2 = makeScore({ q1: false, q2: true, q3: false })

  await runSelfEval({ root, scoreFn: scoreFn1, now: new Date(), dryRun: false })
  const result = await runSelfEval({ root, scoreFn: scoreFn2, now: new Date(), dryRun: false })

  assert.equal(result.scored, true)
  assert.equal(result.regression, true)
  assert.deepEqual(result.regressedIds, ['q1'])
  assert.equal(result.passCount, 1)
  assert.equal(result.total, 3)
  assert(result.filedDemandId !== null, 'filedDemandId should be non-null')
  assert.equal(result.deduped, false)

  const state = readJson(join(root, '.brain/eval/self-eval-last.json'))
  assert.equal(state.pass_count, 1)
  assert.deepEqual(state.per_query, { q1: false, q2: true, q3: false })

  const demands = await readDemands(root)
  assert.equal(demands.length, 1)
  const demand = demands[0]
  assert.equal(demand.source, 'core')
  assert.equal(demand.kind, 'technique')
  assert.equal(demand.status, 'proposed')
  assert.equal(demand.asks_him, false)
  assert.equal(demand.budget_usd, 0.01)
  assert(demand.statement.includes('self-eval:q1'))
})

test('Dedupe: open demand with token prevents new filing', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn1 = makeScore({ q1: true, q2: true, q3: false })
  const scoreFn2 = makeScore({ q1: false, q2: true, q3: false })

  await addDemand({
    root,
    kind: 'technique',
    statement: 'self-eval:q1 regression test',
    rationale: 'pre-seeded',
    budget: 0.01,
    source: 'core',
    asksHim: false,
    ev: ['.brain/eval/self-eval-history.jsonl']
  })

  await runSelfEval({ root, scoreFn: scoreFn1, now: new Date(), dryRun: false })
  const result = await runSelfEval({ root, scoreFn: scoreFn2, now: new Date(), dryRun: false })

  assert.equal(result.regression, true)
  assert.deepEqual(result.regressedIds, ['q1'])
  assert.equal(result.deduped, true)
  assert.equal(result.filedDemandId, null)

  const demands = await readDemands(root)
  assert.equal(demands.length, 1)
})

test('A false->true improvement is not a regression', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn1 = makeScore({ q1: false, q2: true, q3: false })
  const scoreFn2 = makeScore({ q1: true, q2: true, q3: false })

  await runSelfEval({ root, scoreFn: scoreFn1, now: new Date(), dryRun: false })
  const result = await runSelfEval({ root, scoreFn: scoreFn2, now: new Date(), dryRun: false })

  assert.equal(result.scored, true)
  assert.equal(result.regression, false)
  assert.deepEqual(result.regressedIds, [])
  assert.equal(result.filedDemandId, null)

  const demands = await readDemands(root)
  assert.equal(demands.length, 0)
})

test('Ceiling: 8 open core demands prevent filing', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn1 = makeScore({ q1: true, q2: true })
  const scoreFn2 = makeScore({ q1: false, q2: true })

  for (let i = 0; i < 8; i++) {
    await addDemand({
      root,
      kind: 'technique',
      statement: `open demand ${i}`,
      rationale: `ceiling test ${i}`,
      budget: 0.01,
      source: 'core',
      asksHim: false,
      ev: []
    })
  }

  await runSelfEval({ root, scoreFn: scoreFn1, now: new Date(), dryRun: false })
  const result = await runSelfEval({ root, scoreFn: scoreFn2, now: new Date(), dryRun: false })

  assert.equal(result.regression, true)
  assert.deepEqual(result.regressedIds, ['q1'])
  assert.equal(result.filedDemandId, null)
  assert(result.refused !== null)
  assert.equal(result.refused.code, 'CORE_CEILING')

  const demands = await readDemands(root)
  assert.equal(demands.length, 8)
})

test('dryRun: regression detected but no state/history/demand written', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn1 = makeScore({ q1: true, q2: true })
  const scoreFn2 = makeScore({ q1: false, q2: true })

  await runSelfEval({ root, scoreFn: scoreFn1, now: new Date(), dryRun: false })
  const result = await runSelfEval({ root, scoreFn: scoreFn2, now: new Date(), dryRun: true })

  assert.equal(result.scored, true)
  assert.equal(result.regression, true)
  assert.deepEqual(result.regressedIds, ['q1'])
  assert.equal(result.filedDemandId, null)

  const state = readJson(join(root, '.brain/eval/self-eval-last.json'))
  assert.deepEqual(state.per_query, { q1: true, q2: true })

  const history = readJsonL(join(root, '.brain/eval/self-eval-history.jsonl'))
  assert.equal(history.length, 1)

  const demands = await readDemands(root)
  assert.equal(demands.length, 0)
})

test('Class pin: filed demand class is not the most sensitive', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'self-eval-'))
  const scoreFn1 = makeScore({ q1: true, q2: true })
  const scoreFn2 = makeScore({ q1: false, q2: true })

  await runSelfEval({ root, scoreFn: scoreFn1, now: new Date(), dryRun: false })
  await runSelfEval({ root, scoreFn: scoreFn2, now: new Date(), dryRun: false })

  const demands = await readDemands(root)
  assert.equal(demands.length, 1)
  const demand = demands[0]

  assert.equal(typeof demand.class, 'string')
  assert.ok(demand.class.length > 0)
  assert.ok(CLASS_ORDER.includes(demand.class), 'class comes from the store classification order')
  assert.notEqual(demand.class, CLASS_ORDER[CLASS_ORDER.length - 1],
    'the fixed ids-and-counts template must not escalate to the most sensitive class')
})
