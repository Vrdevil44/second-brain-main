// echo-path.test.mjs — echo-path wiring (spec echo-path-spec-v1 rev.2, stage-3 APPROVE-WITH-CHANGES,
// M1–M6 applied, A1–A5 adopted). Covers spec test targets 1–5. The Ollama transport is a
// local stub HTTP server on 127.0.0.1 — no live box calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  runSemanticCmd, loadIndex, embedBatch, appendFallbackAudit, compareVerdict,
  SEM_MODEL_BASE, SEM_MODEL_TUNED, SEM_DIMS, INDEX_FILE, FALLBACK_FILE, FALLBACK_CAP, ROOT_DEFAULT,
} from '../scripts/semantic-retrieval.mjs';
import { fuseRRF } from '../scripts/lookup.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TUNED_DIGEST = 'a'.repeat(64);
const BASE_DIGEST = 'b'.repeat(64);
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const oneHot = (i) => { const v = new Array(SEM_DIMS).fill(0); v[i % SEM_DIMS] = 1; return v; };
// deterministic text -> bucket so the stub "models" give stable, distinct vectors
const bucket = (t) => parseInt(sha(t).slice(0, 6), 16) % SEM_DIMS;

// --- stub Ollama: /api/embed + /api/show, per-model behaviour ------------------
// models: { [name]: { vecFor(text) -> vector, sha: hex64 } }; unknown model -> 404.
function stub(models) {
  const calls = { embed: [], show: [] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = body ? JSON.parse(body) : {};
      const m = models[j.model];
      const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/show') {
        calls.show.push(j.model);
        if (!m) return json(404, { error: 'model not found' });
        return json(200, { modelfile: `FROM /usr/share/ollama/.ollama/models/blobs/sha256-${m.sha}\n` });
      }
      if (req.url === '/api/embed') {
        calls.embed.push(j.model);
        if (!m) return json(404, { error: 'model not found' });
        return json(200, { model: j.model, embeddings: j.input.map((t) => m.vecFor(t)) });
      }
      json(404, {});
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` })));
}
const closeServer = (s) => new Promise((r) => s.close(r));
const baseModel = { vecFor: (t) => oneHot(bucket(t)), sha: BASE_DIGEST };
const tunedModel = { vecFor: (t) => oneHot(bucket('T' + t)), sha: TUNED_DIGEST };

function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'echo-'));
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'),
    '# t\n[F-0001] alpha fact about mango\n[F-0002] beta fact about banana\n[F-0003] gamma fact about cherry\n');
  return root;
}
const envFor = (url, extra = {}) => ({ OLLAMA_URL: url, EMBED_TIMEOUT_MS: '5000', ...extra });
const readJsonl = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const quiet = () => { const w = []; return { warn: (m) => w.push(m), w }; };

async function setup(t, models) {
  const root = fixtureRoot();
  const s = await stub(models);
  t.after(() => { rmSync(root, { recursive: true, force: true }); return closeServer(s.server); });
  return { root, s };
}

// 1. Model selection --------------------------------------------------------------
test('T1: auto -> tuned when present: rows tagged tuned, A1 stderr line, no fallback audit', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  const q = quiet();
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor(s.url), warn: q.warn });
  assert.equal(res.exitCode, 0, res.error);
  assert.ok(q.w.includes(`Embedding with model: ${SEM_MODEL_TUNED} (tuned)`), q.w.join('|'));
  assert.deepEqual([...new Set(s.calls.embed)], [SEM_MODEL_TUNED]);
  assert.ok(!existsSync(join(root, FALLBACK_FILE)), 'no audit row when tuned is present');
  const rows = readJsonl(join(root, INDEX_FILE));
  assert.equal(rows.length, 3);
  for (const r of rows) assert.equal(r.model, SEM_MODEL_TUNED);
});

test('T1: auto -> base + stderr warning + M5 audit row when tuned MODEL_NOT_FOUND', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel });
  const q = quiet();
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor(s.url), now: '2026-10-20T12:00:00.000Z', warn: q.warn });
  assert.equal(res.exitCode, 0, res.error);
  assert.ok(q.w.some((m) => /tuned model brain-minilm-chunk2 unavailable \(MODEL_NOT_FOUND\)/.test(m)), q.w.join('|'));
  assert.ok(q.w.includes(`Embedding with model: ${SEM_MODEL_BASE} (base)`));
  const audit = readJsonl(join(root, FALLBACK_FILE));
  assert.deepEqual(audit, [{ ts: '2026-10-20T12:00:00.000Z', attempted: SEM_MODEL_TUNED, fell_back_to: SEM_MODEL_BASE, reason: 'MODEL_NOT_FOUND' }]);
  for (const r of readJsonl(join(root, INDEX_FILE))) assert.equal(r.model, SEM_MODEL_BASE);
});

test('T1: auto -> base on MODEL_OFFLINE too (audit reason MODEL_OFFLINE), then base embed refuses offline', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const q = quiet();
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor('http://127.0.0.1:1'), warn: q.warn });
  assert.equal(res.exitCode, 2);
  assert.ok(res.error.startsWith('MODEL_OFFLINE'), res.error);
  assert.equal(readJsonl(join(root, FALLBACK_FILE))[0].reason, 'MODEL_OFFLINE');
  assert.ok(!existsSync(join(root, INDEX_FILE)), 'zero index writes');
});

test('T1: explicit tuned fails closed (exit 2, MODEL_NOT_FOUND) when absent — zero writes', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel });
  for (const args of [['--index', '--model=tuned'], ['--index', '--model', 'tuned']]) {
    const res = await runSemanticCmd({ root, args, env: envFor(s.url), warn: quiet().warn });
    assert.equal(res.exitCode, 2);
    assert.ok(res.error.startsWith('MODEL_NOT_FOUND'), res.error);
  }
  const viaEnv = await runSemanticCmd({ root, args: ['--index'], env: envFor(s.url, { BRAIN_EMBED_MODEL: 'tuned' }), warn: quiet().warn });
  assert.equal(viaEnv.exitCode, 2);
  assert.ok(!existsSync(join(root, INDEX_FILE)));
  assert.ok(!existsSync(join(root, FALLBACK_FILE)), 'explicit tuned never falls back / audits');
});

test('A2: explicit --model=tuned with tuned present -> embeds with tuned, no fallback, no audit row', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  const q = quiet();
  const res = await runSemanticCmd({ root, args: ['--index', '--model=tuned'], env: envFor(s.url), warn: q.warn });
  assert.equal(res.exitCode, 0, res.error);
  assert.deepEqual([...new Set(s.calls.embed)], [SEM_MODEL_TUNED]);
  assert.ok(!q.w.some((m) => /Warning/.test(m)));
  assert.ok(!existsSync(join(root, FALLBACK_FILE)));
  for (const r of readJsonl(join(root, INDEX_FILE))) assert.equal(r.model, SEM_MODEL_TUNED);
});

test('M5: audit log is capped at 10K rows (FIFO tail), atomic, no .tmp left behind', (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.brain'), { recursive: true });
  const rows = Array.from({ length: FALLBACK_CAP }, (_, i) => JSON.stringify({ ts: `t${i}`, attempted: 'x', fell_back_to: 'y', reason: 'MODEL_NOT_FOUND' }));
  writeFileSync(join(root, FALLBACK_FILE), rows.join('\n') + '\n');
  appendFallbackAudit(root, { ts: 'NEW', attempted: 'x', fell_back_to: 'y', reason: 'MODEL_OFFLINE' });
  const after = readJsonl(join(root, FALLBACK_FILE));
  assert.equal(after.length, FALLBACK_CAP);
  assert.equal(after[0].ts, 't1', 'oldest row dropped');
  assert.equal(after.at(-1).ts, 'NEW');
  assert.ok(!readdirSync(join(root, '.brain')).some((f) => f.endsWith('.tmp')));
});

// 2. Index identity ------------------------------------------------------------------
test('T2: rows carry model + non-empty model_sha (prefix-26); base rows untouched by tuned --index', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  let r = await runSemanticCmd({ root, args: ['--index', '--model=base'], env: envFor(s.url), warn: quiet().warn });
  assert.equal(r.exitCode, 0, r.error);
  const baseRows = readJsonl(join(root, INDEX_FILE));
  for (const row of baseRows) { assert.equal(row.model, SEM_MODEL_BASE); assert.equal(row.model_sha, BASE_DIGEST.slice(0, 26)); }
  r = await runSemanticCmd({ root, args: ['--index', '--model=tuned'], env: envFor(s.url), warn: quiet().warn });
  assert.equal(r.exitCode, 0, r.error);
  const all = readJsonl(join(root, INDEX_FILE));
  assert.equal(all.length, 6);
  assert.deepEqual(all.filter((x) => x.model === SEM_MODEL_BASE), baseRows, 'base rows byte-identical');
  const tuned = all.filter((x) => x.model === SEM_MODEL_TUNED);
  assert.equal(tuned.length, 3);
  for (const row of tuned) { assert.ok(row.model_sha && row.model_sha.length > 0); assert.equal(row.model_sha, TUNED_DIGEST.slice(0, 26)); }
});

test("T2/A4: model_sha is 'unknown' (honest) when the digest cannot be read", async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: { ...baseModel, sha: 'zz' } }); // modelfile has no sha256 blob match
  await runSemanticCmd({ root, args: ['--index', '--model=base'], env: envFor(s.url), warn: quiet().warn });
  for (const row of readJsonl(join(root, INDEX_FILE))) assert.equal(row.model_sha, 'unknown');
});

test('A5: --index is incremental per (fact_id, model); --force is scoped to the active model', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  const run = (args) => runSemanticCmd({ root, args, env: envFor(s.url), warn: quiet().warn });
  await run(['--index', '--model=base']);
  await run(['--index', '--model=tuned']);
  s.calls.embed.length = 0;
  await run(['--index', '--model=tuned']);
  assert.equal(s.calls.embed.length, 0, 'present (fact, model) pairs skipped');
  const baseBefore = readJsonl(join(root, INDEX_FILE)).filter((x) => x.model === SEM_MODEL_BASE);
  await run(['--index', '--model=tuned', '--force', '--json']);
  assert.ok(s.calls.embed.length > 0 && s.calls.embed.every((m) => m === SEM_MODEL_TUNED), 'force re-embeds tuned only');
  assert.deepEqual(readJsonl(join(root, INDEX_FILE)).filter((x) => x.model === SEM_MODEL_BASE), baseBefore);
});

test('T2: --query with active=tuned ignores base rows (same fact, different vectors per model)', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  const run = (args, env = {}) => runSemanticCmd({ root, args, env: envFor(s.url, env), warn: quiet().warn });
  await run(['--index', '--model=base']);
  await run(['--index', '--model=tuned']);
  const text = '[F-0002] beta fact about banana';
  // the tuned model's vector for this text is in the tuned space only; base rows hold a different vector.
  const tuned = await run(['--query', text, '--json', '--top', '3'], { BRAIN_EMBED_MODEL: 'tuned' });
  const base = await run(['--query', text, '--json', '--top', '3'], { BRAIN_EMBED_MODEL: 'base' });
  assert.equal(tuned.exitCode, 0, tuned.error);
  const th = JSON.parse(tuned.output).hits, bh = JSON.parse(base.output).hits;
  assert.equal(th[0].id, 'F-0002'); assert.equal(th[0].score, 1);
  assert.equal(bh[0].id, 'F-0002'); assert.equal(bh[0].score, 1);
  assert.equal(th.length, 3);
  // cross-model leakage would give some other fact a score of 1 in the wrong space; scores of the rest are 0 in both.
  assert.ok(th.slice(1).every((h) => h.score < 1));
  // the queries embedded with the matching model each time
  assert.deepEqual(s.calls.embed.slice(-2), [SEM_MODEL_TUNED, SEM_MODEL_BASE]);
  // loadIndex scoping
  assert.equal(loadIndex(root, { model: SEM_MODEL_TUNED }).length, 3);
  assert.ok(loadIndex(root, { model: SEM_MODEL_TUNED }).every((r) => r.model === SEM_MODEL_TUNED));
  assert.equal(loadIndex(root, { all: true }).length, 6);
});

test('M6: active=tuned with zero tuned rows -> stderr warning, exit 0, no hits (not a failure)', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  await runSemanticCmd({ root, args: ['--index', '--model=base'], env: envFor(s.url), warn: quiet().warn });
  const q = quiet();
  const res = await runSemanticCmd({ root, args: ['--query', 'banana'], env: envFor(s.url, { BRAIN_EMBED_MODEL: 'tuned' }), warn: q.warn });
  assert.equal(res.exitCode, 0, res.error);
  assert.equal(res.output, '(no hits)');
  assert.ok(q.w.includes(`Warning: No embeddings found for tuned model ${SEM_MODEL_TUNED}; run 'brain semantic --index' first or set BRAIN_EMBED_MODEL=base`), q.w.join('|'));
});

test('M2: wrong-dims model -> MODEL_IDENTITY_MISMATCH, zero writes (existing index byte-identical)', async (t) => {
  const bad = { vecFor: () => new Array(768).fill(0.1), sha: TUNED_DIGEST };
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: bad });
  await runSemanticCmd({ root, args: ['--index', '--model=base'], env: envFor(s.url), warn: quiet().warn });
  const before = readFileSync(join(root, INDEX_FILE), 'utf8');
  const res = await runSemanticCmd({ root, args: ['--index', '--model=tuned'], env: envFor(s.url), warn: quiet().warn });
  assert.equal(res.exitCode, 2);
  assert.ok(res.error.startsWith('MODEL_IDENTITY_MISMATCH'), res.error);
  assert.equal(readFileSync(join(root, INDEX_FILE), 'utf8'), before, 'zero writes');
  assert.ok(!existsSync(join(root, INDEX_FILE + '.tmp')));
  await assert.rejects(embedBatch(['x'], { url: s.url + '/api/embed', model: SEM_MODEL_TUNED }), { code: 'MODEL_IDENTITY_MISMATCH' });
});

// 3. --compare ------------------------------------------------------------------------
// Fixture builder: n queries; pool = their positives. Stub vectors are one-hot buckets:
// a model "hits" a query iff query and positive map to the same bucket.
function writeFixture(dir, n, name = 'f.jsonl') {
  const items = Array.from({ length: n }, (_, i) => ({ id: `Q${i}`, query: `query-${i}`, positive: `doc-${i}` }));
  const p = join(dir, name);
  const raw = items.map((x) => JSON.stringify(x)).join('\n') + '\n';
  writeFileSync(p, raw);
  writeFileSync(p + '.sha256', sha(raw).slice(0, 26) + '\n');
  return { p, items };
}
// oracle(set of query indexes the model answers correctly) -> text->vector
function oracleModel(correct, digest) {
  const idx = (t) => parseInt(t.split('-')[1], 10);
  return {
    sha: digest,
    vecFor: (t) => {
      const i = idx(t);
      if (t.startsWith('doc-')) return oneHot(i);
      return correct.has(i) ? oneHot(i) : oneHot((i + 1) % 50 + 100); // wrong bucket -> positive not top-1 (ties by pool order)
    },
  };
}

test('T3: --compare verdicts tuned-wins / base-wins / tie on a deterministic stub; sample disagreements (A3)', async (t) => {
  const root = fixtureRoot();
  const dir = mkdtempSync(join(tmpdir(), 'cmp-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  const { p } = writeFixture(dir, 12);
  const all = new Set([...Array(12).keys()]);
  const cases = [
    { tuned: all, base: new Set([...Array(8).keys()]), verdict: 'tuned-wins' },
    { tuned: new Set([...Array(8).keys()]), base: all, verdict: 'base-wins' },
    { tuned: new Set([...Array(8).keys()]), base: new Set([...Array(8).keys()]), verdict: 'tie' },
  ];
  for (const c of cases) {
    const s = await stub({ [SEM_MODEL_BASE]: oracleModel(c.base, BASE_DIGEST), [SEM_MODEL_TUNED]: oracleModel(c.tuned, TUNED_DIGEST) });
    const res = await runSemanticCmd({ root, args: ['--compare', '--fixture', p, '--json'], env: envFor(s.url), warn: quiet().warn });
    await closeServer(s.server);
    assert.equal(res.exitCode, 0, res.error);
    const r = JSON.parse(res.output);
    assert.equal(r.verdict, c.verdict);
    assert.equal(r.n, 12);
    if (c.verdict === 'tuned-wins') {
      assert.equal(r.tuned.top1, 12); assert.equal(r.base.top1, 8);
      assert.equal(r.top1_wins.tuned, 4); assert.equal(r.top1_wins.base, 0);
      assert.equal(r.agreement_rate, +(8 / 12).toFixed(4));
      assert.equal(r.disagreements.length, 3, 'A3: capped at 3 samples');
      assert.deepEqual(Object.keys(r.disagreements[0]), ['query_text', 'tuned_top1', 'base_top1']);
      assert.equal(r.disagreements[0].query_text, 'query-8');
      assert.equal(r.disagreements[0].tuned_top1, 'doc-8');
      assert.equal(r.promotion_eligible, true);
    }
    if (c.verdict === 'base-wins') assert.equal(r.promotion_eligible, false);
  }
  // text form carries the verdict line
  const s = await stub({ [SEM_MODEL_BASE]: oracleModel(all, BASE_DIGEST), [SEM_MODEL_TUNED]: oracleModel(all, TUNED_DIGEST) });
  const res = await runSemanticCmd({ root, args: ['--compare', '--fixture', p], env: envFor(s.url), warn: quiet().warn });
  await closeServer(s.server);
  assert.match(res.output, /^verdict: tie$/m);
  assert.ok(!existsSync(join(root, '.brain')), '--compare writes nothing');
});

test('T3: compareVerdict — top-5 regression blocks tuned-wins', () => {
  assert.equal(compareVerdict(10, 11, 8, 12), 'tie');          // better top-1 but top-5 regressed -> not a win
  assert.equal(compareVerdict(8, 12, 8, 11), 'tuned-wins');
  assert.equal(compareVerdict(8, 11, 8, 12), 'base-wins');
  assert.equal(compareVerdict(5, 5, 5, 5), 'tie');
});

test('M3: tampered fixture -> COMPARE_FIXTURE_CORRUPT exit 1, zero model contact; missing hash file likewise', async (t) => {
  const root = fixtureRoot();
  const dir = mkdtempSync(join(tmpdir(), 'cmp-'));
  const s = await stub({ [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); return closeServer(s.server); });
  const { p } = writeFixture(dir, 12);
  writeFileSync(p, readFileSync(p, 'utf8') + '{"query":"extra","positive":"extra"}\n');
  let res = await runSemanticCmd({ root, args: ['--compare', '--fixture', p], env: envFor(s.url), warn: quiet().warn });
  assert.equal(res.exitCode, 1);
  assert.ok(res.error.startsWith('COMPARE_FIXTURE_CORRUPT'), res.error);
  rmSync(p + '.sha256');
  res = await runSemanticCmd({ root, args: ['--compare', '--fixture', p], env: envFor(s.url), warn: quiet().warn });
  assert.equal(res.exitCode, 1);
  assert.ok(res.error.startsWith('COMPARE_FIXTURE_CORRUPT'), res.error);
  assert.equal(s.calls.show.length + s.calls.embed.length, 0, 'no model state touched');
});

test('M4: fixture with fewer than 12 queries -> exit 1 "Comparison fixture too small (n=5, need >=12)"', async (t) => {
  const root = fixtureRoot();
  const dir = mkdtempSync(join(tmpdir(), 'cmp-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); });
  const { p } = writeFixture(dir, 5);
  const res = await runSemanticCmd({ root, args: ['--compare', '--fixture', p], env: envFor('http://127.0.0.1:1'), warn: quiet().warn });
  assert.equal(res.exitCode, 1);
  assert.match(res.error, /Comparison fixture too small \(n=5, need >=12\)/);
});

test('M3: shipped fixture test/fixtures/echo-compare-queries.jsonl matches its .sha256 and has >= 12 queries', () => {
  const p = join(HERE, 'fixtures', 'echo-compare-queries.jsonl');
  const raw = readFileSync(p, 'utf8');
  const want = readFileSync(p + '.sha256', 'utf8').trim();
  assert.equal(want.length, 26);
  assert.equal(sha(raw).slice(0, 26), want);
  const rows = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.ok(rows.length >= 12, `n=${rows.length}`);
  for (const r of rows) { assert.equal(typeof r.query, 'string'); assert.equal(typeof r.positive, 'string'); }
});

test('T3: shipped fixture runs end-to-end through --compare on a stub (default path, hash-checked)', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  const res = await runSemanticCmd({ root, args: ['--compare', '--json'], env: envFor(s.url), warn: quiet().warn });
  assert.equal(res.exitCode, 0, res.error);
  const r = JSON.parse(res.output);
  assert.ok(r.n >= 12);
  assert.ok(['tuned-wins', 'base-wins', 'tie'].includes(r.verdict));
  assert.equal(ROOT_DEFAULT.length > 0, true);
});

// 4. lookup.mjs regression ----------------------------------------------------------
test('T4: lookup.mjs still imports + fuses; loadIndex(root) default is model-scoped and embedBatch follows it', async (t) => {
  assert.equal(typeof fuseRRF, 'function');
  assert.deepEqual(fuseRRF([['a', 'b'], ['b', 'a']]).map((x) => x.id), ['a', 'b']); // rank-based, id-tiebreak
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  const run = (args) => runSemanticCmd({ root, args, env: envFor(s.url), warn: quiet().warn });
  await run(['--index', '--model=base']);
  await run(['--index', '--model=tuned']);
  // lookup's call pattern: loadIndex(root) then embedBatch([q], {url, timeoutMs}) — no model passed.
  const prev = process.env.BRAIN_EMBED_MODEL;
  try {
    delete process.env.BRAIN_EMBED_MODEL; // auto + tuned rows present -> tuned
    const rows = loadIndex(root);
    assert.ok(rows.length === 3 && rows.every((r) => r.model === SEM_MODEL_TUNED));
    s.calls.embed.length = 0;
    await embedBatch(['q'], { url: s.url + '/api/embed' });
    assert.deepEqual(s.calls.embed, [SEM_MODEL_TUNED], 'query embedded in the same space as the rows');
    process.env.BRAIN_EMBED_MODEL = 'base';
    assert.ok(loadIndex(root).every((r) => r.model === SEM_MODEL_BASE));
    s.calls.embed.length = 0;
    await embedBatch(['q'], { url: s.url + '/api/embed' });
    assert.deepEqual(s.calls.embed, [SEM_MODEL_BASE]);
  } finally {
    if (prev === undefined) delete process.env.BRAIN_EMBED_MODEL; else process.env.BRAIN_EMBED_MODEL = prev;
  }
});

// 5. Env parsing ---------------------------------------------------------------------
test('T5: BRAIN_EMBED_MODEL=tuned|base|auto accepted; garbage -> exit 1 usage before any I/O', async (t) => {
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, [SEM_MODEL_TUNED]: tunedModel });
  for (const v of ['tuned', 'base', 'auto', 'TUNED', ' base ']) {
    const res = await runSemanticCmd({ root, args: ['--index', '--limit', '1'], env: envFor(s.url, { BRAIN_EMBED_MODEL: v }), warn: quiet().warn });
    assert.equal(res.exitCode, 0, `${v}: ${res.error}`);
  }
  const n = s.calls.show.length;
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor(s.url, { BRAIN_EMBED_MODEL: 'banana' }), warn: quiet().warn });
  assert.equal(res.exitCode, 1);
  assert.ok(res.error.startsWith('USAGE'), res.error);
  assert.equal(s.calls.show.length, n, 'refused before any transport call');
  const bad = await runSemanticCmd({ root, args: ['--index', '--model', 'bad name!'], env: envFor(s.url), warn: quiet().warn });
  assert.equal(bad.exitCode, 1);
});

test('T5: CLI process — garbage BRAIN_EMBED_MODEL exits 1; env override of tuned name honoured', async (t) => {
  const r = spawnSync(process.execPath, [join(ROOT_DEFAULT, 'scripts', 'brain.mjs'), 'semantic', '--query', 'x'], {
    env: { ...process.env, BRAIN_EMBED_MODEL: 'garbage', OLLAMA_URL: 'http://127.0.0.1:1' }, encoding: 'utf8',
  });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /USAGE/);
  const { root, s } = await setup(t, { [SEM_MODEL_BASE]: baseModel, 'my-tuned': tunedModel });
  const res = await runSemanticCmd({ root, args: ['--index', '--model=tuned'], env: envFor(s.url, { BRAIN_EMBED_MODEL_TUNED: 'my-tuned' }), warn: quiet().warn });
  assert.equal(res.exitCode, 0, res.error);
  assert.equal(readJsonl(join(root, INDEX_FILE))[0].model, 'my-tuned');
});
