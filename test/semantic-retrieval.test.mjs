// semantic-retrieval.test.mjs — MASTER-PLAN Part 3 item 1 of 6 "Local Semantic Retrieval" (scene 1).
// Tests written directly by Max (mechanical scene); assertion targets from
// semantic-retrieval-spec-v1.md (stage-3 APPROVE-WITH-CHANGES: M1 REJECTED
// empirically on the box — /api/embed singular is correct on ollama 0.40.3;
// M2–M8 applied; A1–A12 adopted as documented).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import {
  cosine, embedBatch, resolveEmbedUrl, loadIndex, scanCorpus,
  runSemanticCmd, parseSemanticArgs,
  SEM_MODEL, SEM_DIMS, SEM_MAX_CHARS, INDEX_FILE, SEMANTIC_USAGE,
} from '../scripts/semantic-retrieval.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
// 384-dim one-hot(i): hand-computable cosine geometry for the ranking tests.
const oneHot = (i) => { const v = new Array(SEM_DIMS).fill(0); v[i] = 1; return v; };

// --- stub Ollama -------------------------------------------------------------
// Serves /api/embed; vector for each input text comes from `vecFor(text)`.
// `calls` counts embed requests; `requests` counts raw HTTP hits.
function stubOllama({ vecFor = () => oneHot(0), status = 200, raw = null } = {}) {
  const calls = { embed: 0, requests: 0 };
  const server = createServer((req, res) => {
    calls.requests++;
    if (req.url !== '/api/embed' || req.method !== 'POST') { res.writeHead(404); res.end('{}'); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.embed++;
      if (raw) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(raw); return; }
      const { model, input } = JSON.parse(body);
      assert.equal(model, SEM_MODEL);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: SEM_MODEL, embeddings: input.map((t) => vecFor(t)) }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, calls, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}
const closeServer = (s) => new Promise((r) => s.close(r));

// --- fixture root ------------------------------------------------------------
function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'sem-'));
  mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
  mkdirSync(join(root, 'knowledge', 'people'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'),
    '# t\n[F-0001] alpha fact about mango\n[F-0002] beta fact about banana\n');
  writeFileSync(join(root, 'knowledge', 'people', 'b.md'), '# p\n[F-0003] gamma fact about cherry\n');
  writeFileSync(join(root, 'core', 'facts.jsonl'),
    JSON.stringify({ id: 'C-0001', text: 'delta core fact' }) + '\n');
  return root;
}
const envFor = (url) => ({ OLLAMA_URL: url, EMBED_TIMEOUT_MS: '5000' });

// 1. cosine unit tests ---------------------------------------------------------
test('cosine: orthogonal 0, identical 1, hand-computed 0.894427', () => {
  assert.equal(cosine(oneHot(0), oneHot(1)), 0);
  assert.equal(cosine(oneHot(5), oneHot(5)), 1);
  const q = oneHot(0); q[1] = 0.5;
  const got = cosine(q, oneHot(0));
  assert.ok(Math.abs(got - 1 / Math.sqrt(1.25)) < 1e-12, `got ${got}`);
  assert.equal(cosine(new Array(SEM_DIMS).fill(0), oneHot(0)), 0); // zero vector degrades to 0
});

// 2. --index writes valid rows -------------------------------------------------
test('--index embeds the corpus and writes atomic valid rows', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const res = await runSemanticCmd({ root, args: ['--index', '--json'], env: envFor(stub.url) });
  assert.equal(res.exitCode, 0, res.error);
  const rep = JSON.parse(res.output);
  assert.equal(rep.facts, 4);
  assert.equal(rep.embedded, 4);
  assert.equal(rep.reused, 0);
  assert.equal(rep.pruned, 0);
  const p = join(root, INDEX_FILE);
  assert.ok(existsSync(p));
  assert.ok(!existsSync(p + '.tmp'), 'no tmp left behind');
  const rows = readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 4);
  const r1 = rows.find((r) => r.id === 'F-0001');
  assert.equal(r1.text_sha256, sha('[F-0001] alpha fact about mango'));
  assert.equal(r1.model, SEM_MODEL);
  assert.equal(r1.dims, SEM_DIMS);
  assert.equal(r1.embedding.length, SEM_DIMS);
});

// 3. incremental: second --index makes zero embed calls ------------------------
test('--index is incremental: unchanged corpus makes zero embed calls', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  await runSemanticCmd({ root, args: ['--index'], env });
  const callsBefore = stub.calls.embed;
  const res = await runSemanticCmd({ root, args: ['--index', '--json'], env });
  assert.equal(res.exitCode, 0, res.error);
  assert.equal(stub.calls.embed, callsBefore, 'no new embed requests');
  assert.equal(JSON.parse(res.output).reused, 4);
});

// 4. changed text re-embeds exactly the changed fact ---------------------------
test('--index re-embeds only the fact whose text changed', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  await runSemanticCmd({ root, args: ['--index'], env });
  const callsBefore = stub.calls.embed;
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'),
    '# t\n[F-0001] alpha fact about MANGO PIE\n[F-0002] beta fact about banana\n');
  const res = await runSemanticCmd({ root, args: ['--index', '--json'], env });
  assert.equal(res.exitCode, 0, res.error);
  assert.equal(JSON.parse(res.output).embedded, 1);
  assert.equal(stub.calls.embed - callsBefore, 1, 'exactly one batch for one fact');
  const rows = readFileSync(join(root, INDEX_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.find((r) => r.id === 'F-0001').text_sha256, sha('[F-0001] alpha fact about MANGO PIE'));
});

// 5. prune: removed fact drops its row ------------------------------------------
test('--index prunes rows for facts no longer in the corpus', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  await runSemanticCmd({ root, args: ['--index'], env });
  rmSync(join(root, 'knowledge', 'people', 'b.md'));
  const res = await runSemanticCmd({ root, args: ['--index', '--json'], env });
  assert.equal(res.exitCode, 0, res.error);
  assert.equal(JSON.parse(res.output).pruned, 1);
  const rows = readFileSync(join(root, INDEX_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(!rows.some((r) => r.id === 'F-0003'), 'F-0003 row pruned');
});

// 6. MODEL_OFFLINE: connection refused -> exit 2, zero writes -------------------
test('MODEL_OFFLINE: dead ollama -> exit 2, index file byte-identical', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.brain'), { recursive: true });
  // index has a row for a DIFFERENT id so the corpus fact still needs embedding
  const pre = JSON.stringify({ id: 'Z-9999', text_sha256: sha('x'), model: SEM_MODEL, dims: SEM_DIMS, embedding: oneHot(0), indexed_at: '2026-10-20T00:00:00Z' }) + '\n';
  writeFileSync(join(root, INDEX_FILE), pre);
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor('http://127.0.0.1:1') });
  assert.equal(res.exitCode, 2);
  assert.ok(res.error.startsWith('MODEL_OFFLINE'), res.error);
  assert.equal(readFileSync(join(root, INDEX_FILE), 'utf8'), pre, 'zero writes');
});

// 7. EMBED_REMOTE_REFUSED: non-loopback URL refused before any socket (M3) -----
test('EMBED_REMOTE_REFUSED: non-loopback URL refused, stub sees zero requests', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor('http://169.254.169.254/') });
  assert.equal(res.exitCode, 2);
  assert.ok(res.error.startsWith('EMBED_REMOTE_REFUSED'), res.error);
  assert.equal(stub.calls.requests, 0);
  // M3: hostname parsing only — a lookalike domain is refused
  const throwsCode = (fn, code) => {
    try { fn(); } catch (e) { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return; }
    assert.fail(`expected throw ${code}`);
  };
  throwsCode(() => resolveEmbedUrl({ OLLAMA_URL: 'http://127.0.0.1.evil.com/' }), 'EMBED_REMOTE_REFUSED');
  throwsCode(() => resolveEmbedUrl({ OLLAMA_URL: 'notaurl' }), 'EMBED_REMOTE_REFUSED');
  // loopback forms accepted (parse-only, no connection)
  assert.ok(resolveEmbedUrl({}).endsWith('/api/embed'));
  assert.ok(resolveEmbedUrl({ OLLAMA_URL: 'http://localhost:11434/' }).endsWith('/api/embed'));
});

// 8. INDEX_EMPTY: --query with no index ----------------------------------------
test('INDEX_EMPTY: --query without an index exits 2 with the hint', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const res = await runSemanticCmd({ root, args: ['--query', 'mango'], env: envFor('http://127.0.0.1:1') });
  assert.equal(res.exitCode, 2);
  assert.ok(res.error.startsWith('INDEX_EMPTY'), res.error);
  assert.ok(res.error.includes('brain semantic --index'), 'hint present');
});

// 9. ranking: hand-computed cosine order + 6dp + tie-break ----------------------
test('--query ranks by cosine desc, id asc on ties, scores to 6dp', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // index: mango -> one-hot(0), banana -> one-hot(1), cherry -> one-hot(0) [tie], delta -> one-hot(2)
  const vecFor = (text) => {
    if (text.includes('mango')) return oneHot(0);
    if (text.includes('banana')) return oneHot(1);
    if (text.includes('cherry')) return oneHot(0);
    if (text.includes('delta')) return oneHot(2);
    const q = oneHot(0); q[1] = 0.5; return q; // the query vector
  };
  const stub = await stubOllama({ vecFor });
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  await runSemanticCmd({ root, args: ['--index'], env });
  const res = await runSemanticCmd({ root, args: ['--query', 'the query', '--top', '4', '--json'], env });
  assert.equal(res.exitCode, 0, res.error);
  const out = JSON.parse(res.output);
  assert.equal(out.hits.length, 4);
  // q=[1,0.5,0...]: cos(F-0001)=cos(F-0003)=1/sqrt(1.25)=0.894427 (tie -> F-0001 first),
  // cos(F-0002)=0.5/sqrt(1.25)=0.447214, cos(C-0001)=0
  assert.deepEqual(out.hits.map((h) => h.id), ['F-0001', 'F-0003', 'F-0002', 'C-0001']);
  assert.equal(out.hits[0].score, 0.894427);
  assert.equal(out.hits[2].score, 0.447214);
  assert.equal(out.hits[3].score, 0);
  // A10: --json carries the FULL text untruncated
  assert.ok(out.hits[0].text.includes('mango'), out.hits[0].text);
});

// 10. determinism: pinned now -> byte-identical index ---------------------------
test('--index is byte-identical across runs with pinned now', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  const now = '2026-10-20T08:00:00.000Z';
  await runSemanticCmd({ root, args: ['--index'], env, now });
  const first = readFileSync(join(root, INDEX_FILE), 'utf8');
  await runSemanticCmd({ root, args: ['--index', '--force'], env, now });
  const second = readFileSync(join(root, INDEX_FILE), 'utf8');
  assert.equal(first, second);
});

// 11. CLI wiring ----------------------------------------------------------------
test('CLI: --help exits 0 with usage; unknown flag exits 1 (USAGE)', async () => {
  const help = await runSemanticCmd({ root: '/nonexistent', args: ['--help'] });
  assert.equal(help.exitCode, 0);
  assert.ok(help.output.includes('brain semantic'));
  const bad = await runSemanticCmd({ root: '/nonexistent', args: ['--bogus'] });
  assert.equal(bad.exitCode, 1);
  assert.ok(bad.error.startsWith('USAGE'), bad.error);
  const both = await runSemanticCmd({ root: '/nonexistent', args: ['--index', '--query', 'x'] });
  assert.equal(both.exitCode, 1);
});

// 12. truncation: sha over FULL text, embedding truncated (M8) -------------------
test('M8: overlong text truncated for embedding, sha over full text', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const longLine = '[F-0009] ' + 'z'.repeat(SEM_MAX_CHARS + 500);
  writeFileSync(join(root, 'knowledge', 'topics', 'a.md'),
    '# t\n[F-0001] alpha\n' + longLine + '\n');
  let seenLen = 0;
  const stub = await stubOllama({ vecFor: (text) => { seenLen = Math.max(seenLen, text.length); return oneHot(0); } });
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  const res = await runSemanticCmd({ root, args: ['--index', '--json'], env });
  assert.equal(res.exitCode, 0, res.error);
  assert.equal(JSON.parse(res.output).truncated, 1);
  assert.ok(seenLen <= SEM_MAX_CHARS, `embedded text truncated to <= ${SEM_MAX_CHARS}, saw ${seenLen}`);
  const rows = readFileSync(join(root, INDEX_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.find((r) => r.id === 'F-0009').text_sha256, sha(longLine), 'sha over FULL text');
  // re-index: same full text -> sha matches -> 0 re-embeds (proves sha is not over truncated text)
  const callsBefore = stub.calls.embed;
  const res2 = await runSemanticCmd({ root, args: ['--index', '--json'], env });
  assert.equal(JSON.parse(res2.output).embedded, 0);
  assert.equal(stub.calls.embed, callsBefore);
});

// 13. EMBED_CORRUPT isolation (M7) ------------------------------------------------
test('M7: corrupt batch response isolates via per-item retry; bad item -> EMBED_CORRUPT, zero writes', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // batch of 4 returns a 3-dim vector for the item containing 'F-0002' (bad dims)
  const stub = await stubOllama({
    vecFor: (text) => (text.includes('F-0002') ? [1, 2, 3] : oneHot(0)),
  });
  t.after(() => closeServer(stub.server));
  const res = await runSemanticCmd({ root, args: ['--index'], env: envFor(stub.url) });
  assert.equal(res.exitCode, 2);
  assert.ok(res.error.startsWith('EMBED_CORRUPT'), res.error);
  assert.ok(!existsSync(join(root, INDEX_FILE)), 'zero writes: no index file');
});

// 14. INDEX_CORRUPT + --rebuild recovery (M6) --------------------------------------
test('M6: corrupt index -> INDEX_CORRUPT exit 2; --rebuild recovers', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.brain'), { recursive: true });
  writeFileSync(join(root, INDEX_FILE), '{"id":"F-0001","bogus":true}\n');
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const env = envFor(stub.url);
  const bad = await runSemanticCmd({ root, args: ['--index'], env });
  assert.equal(bad.exitCode, 2);
  assert.ok(bad.error.startsWith('INDEX_CORRUPT'), bad.error);
  assert.ok(bad.error.includes('--rebuild'), 'recovery hint present');
  const ok = await runSemanticCmd({ root, args: ['--index', '--rebuild', '--json'], env });
  assert.equal(ok.exitCode, 0, ok.error);
  const rows = readFileSync(join(root, INDEX_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 4);
});

// 15. scanCorpus: explicit lexicographic file order (M5) + C-ids --------------------
test('M5: corpus scan order is lexicographic by filepath; C-ids included', () => {
  const root = fixtureRoot();
  try {
    const facts = scanCorpus(root);
    // knowledge scan (lexicographic by RELATIVE filepath: people/b.md before
    // topics/a.md) first, then core/facts.jsonl
    assert.deepEqual(facts.map((f) => f.id), ['F-0003', 'F-0001', 'F-0002', 'C-0001']);
    assert.ok(facts.every((f) => f.file), 'file attached');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// 16. empty-text facts skipped + --verbose lists them (A7) --------------------------
// (an empty-text fact is a core/facts.jsonl row with text:"" — knowledge lines
// always carry their own text)
test('A7: empty-text facts skipped and listed with --verbose', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'core', 'facts.jsonl'),
    JSON.stringify({ id: 'C-0001', text: 'delta core fact' }) + '\n' +
    JSON.stringify({ id: 'C-0002', text: '' }) + '\n');
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  const res = await runSemanticCmd({ root, args: ['--index', '--json', '--verbose'], env: envFor(stub.url) });
  assert.equal(res.exitCode, 0, res.error);
  const rep = JSON.parse(res.output);
  assert.equal(rep.skipped_empty, 1);
  assert.deepEqual(rep.skipped_ids, ['C-0002']);
});

// 17. batch contract: single POST carries the whole corpus (M2) ----------------------
test('M2: one corpus batch per SEM_BATCH=32; /api/embed batch shape verified', async (t) => {
  const root = fixtureRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubOllama();
  t.after(() => closeServer(stub.server));
  await runSemanticCmd({ root, args: ['--index'], env: envFor(stub.url) });
  assert.equal(stub.calls.embed, 1, '4 facts -> 1 batch POST to /api/embed');
});

test('SEMANTIC_USAGE is non-empty and mentions both verbs', () => {
  assert.ok(SEMANTIC_USAGE.includes('--index'));
  assert.ok(SEMANTIC_USAGE.includes('--query'));
});
