// Degradation contract of the retrieval door: kill each engine in turn (env / fixture, never the box)
// and the door still answers a known query, with no warning text in the answer body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLookupCmd } from '../scripts/lookup.mjs';
import { readDoorLog, doorLogSignals } from '../scripts/door-log.mjs';
import { makeFixtureRoot, pad384 } from './helpers-retrieval-fixture.mjs';

process.env.BRAIN_DOOR_LOG = 'off';
const DEAD = 'http://127.0.0.1:1';           // dead loopback port: connection refused
const WARNING_TEXT = /SEMANTIC_|RERANK_|INDEX_|EMBED_|MODEL_|keyword-only|degraded|unavailable|corrupt/i;
const KNOWN = 'chrysler bumper';
const NOW = '2026-11-09';

async function answers(root, { env = {}, args = [], deps = {} } = {}) {
  const base = { OLLAMA_URL: DEAD, ...env };
  const text = await runLookupCmd({ root, args: [KNOWN, ...args], env: { ...process.env, ...base }, deps: { now: NOW, ...deps } });
  const json = await runLookupCmd({ root, args: [KNOWN, '--contract', ...args], env: { ...process.env, ...base }, deps: { now: NOW, ...deps } });
  assert.equal(text.code, 0, text.stderr);
  assert.equal(json.code, 0, json.stderr);
  const body = JSON.parse(json.stdout);
  assert.equal(body.status, 'ok');
  assert.ok(body.hits.length > 0, 'door returned no answer');
  assert.equal(body.hits[0].id, 'F-0002');
  assert.ok(text.stdout.trim().length > 0 && text.stdout.includes('F-0002'));
  assert.ok(!WARNING_TEXT.test(text.stdout), `warning text leaked into the answer body: ${text.stdout}`);
  for (const h of body.hits) assert.ok(!WARNING_TEXT.test(h.text.replace(/the Chrysler garage visit/gi, '')), 'warning text in a hit');
  return { text, body };
}

test('engine down: semantic index absent -> keyword answer, SEMANTIC_INDEX_EMPTY in degraded + stderr only', async () => {
  const { text, body } = await answers(makeFixtureRoot({ withIndex: false }), { args: ['--no-rerank'] });
  assert.deepEqual(body.degraded, ['SEMANTIC_INDEX_EMPTY']);
  assert.match(text.stderr, /SEMANTIC_INDEX_EMPTY/);
});

test('engine down: Ollama unreachable (dead loopback URL) -> keyword answer, SEMANTIC_UNAVAILABLE', async () => {
  const { text, body } = await answers(makeFixtureRoot({ indexKind: 'door' }), { args: ['--no-rerank'] });
  assert.deepEqual(body.degraded, ['SEMANTIC_UNAVAILABLE']);
  assert.match(text.stderr, /SEMANTIC_UNAVAILABLE/);
});

test('engine down: FTS index missing -> unaffected, and the door does not create or touch brain.db', async () => {
  const root = makeFixtureRoot({ withIndex: false });
  assert.ok(!existsSync(join(root, '.brain', 'brain.db')));
  await answers(root, { args: ['--no-rerank'] });
  assert.ok(!existsSync(join(root, '.brain', 'brain.db')), 'the door created an FTS index (a write)');
  writeFileSync(join(root, '.brain', 'brain.db'), 'not a database');   // a stale/corrupt FTS file must not matter either
  await answers(root, { args: ['--no-rerank'] });
  assert.equal(readFileSync(join(root, '.brain', 'brain.db'), 'utf8'), 'not a database');
});

test('engine down: rerank unavailable (default rerank on, Ollama dead) -> fusion order, RERANK_UNAVAILABLE', async () => {
  const { text, body } = await answers(makeFixtureRoot({ withIndex: false }));
  assert.ok(body.degraded.includes('RERANK_UNAVAILABLE'));
  assert.match(text.stderr, /RERANK_UNAVAILABLE/);
});

test('engine down: corrupt embeddings index DEGRADES to keyword (was exit 2), recorded in the log and in the doctor signal', async () => {
  const root = makeFixtureRoot({ indexKind: 'door' });
  writeFileSync(join(root, '.brain', 'embeddings.jsonl'), '{"id":"F-0001"\nnot json at all\n');
  process.env.BRAIN_DOOR_LOG = 'on';
  try {
    const { text, body } = await answers(root, { args: ['--no-rerank'] });
    assert.deepEqual(body.degraded, ['INDEX_CORRUPT']);
    assert.match(text.stderr, /INDEX_CORRUPT/);
  } finally { process.env.BRAIN_DOOR_LOG = 'off'; }
  assert.ok(readDoorLog(root).some((r) => r.via === 'lookup' && r.degraded.includes('INDEX_CORRUPT')));
  assert.equal(doorLogSignals(root).index_corrupt >= 1, true);
});

test('all engines down at once still answers (grep-grade keyword on the fact lines)', async () => {
  const root = makeFixtureRoot({ indexKind: 'door' });
  writeFileSync(join(root, '.brain', 'embeddings.jsonl'), 'garbage\n');
  await answers(root);   // rerank on, Ollama dead, index corrupt
});

test('SECURITY refusals stay FAIL-CLOSED (exit 2) even though everything else degrades', async () => {
  const root = makeFixtureRoot({ indexKind: 'door' });
  const embed = await runLookupCmd({ root, args: [KNOWN, '--no-rerank'], env: { ...process.env, OLLAMA_URL: 'http://evil.example.com:11434' }, deps: { now: NOW } });
  assert.equal(embed.code, 2);
  assert.match(embed.stderr, /EMBED_REMOTE_REFUSED/);
  assert.equal(embed.stdout, '');
  const rerank = await runLookupCmd({ root, args: [KNOWN], env: { ...process.env, OLLAMA_URL: 'http://evil.example.com:11434' }, deps: { now: NOW } });
  assert.equal(rerank.code, 2);
  assert.match(rerank.stderr, /RERANK_REMOTE_REFUSED/);
  assert.equal(rerank.stdout, '');
});

test('a working semantic leg is used when present (control: the degradation tests are not vacuous)', async () => {
  const root = makeFixtureRoot({ indexKind: 'door' });
  const r = await runLookupCmd({ root, args: ['father savings', '--contract', '--no-rerank'], deps: { now: NOW, embedBatch: async () => [pad384([0, 0, 1, 0])] } });
  const body = JSON.parse(r.stdout);
  assert.deepEqual(body.degraded, []);
  assert.equal(body.hits[0].id, 'F-0009');
  rmSync(root, { recursive: true, force: true });
});
