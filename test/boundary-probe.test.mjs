// boundary-probe.test.mjs — KP1 knowledge-boundary probe tests (node:test).
// Deterministic, no network (stub Ollama server on 127.0.0.1), no box.
// Max-written (LM-1/2/3/5a/5b precedent).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync, readdirSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import {
  clusterAnswers,
  tagFor,
  validateBoundaryTagRow,
  validateBoundaryLogRow,
  validateBoundaryProposalRow,
  readLatestTags,
  readProposalQids,
  probeModel,
  probeQuestions,
  parseArgs,
  SAMPLE_N,
} from '../scripts/boundary-probe.mjs';

const REPO = resolve(import.meta.dirname, '..');
const OLD_OLLAMA_ENV = process.env.BOUNDARY_PROBE_OLLAMA;

function fixtureRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'kp1-'));
  mkdirSync(join(dir, 'core'), { recursive: true });
  return dir;
}
function makeQuestion(id, over = {}) {
  return {
    id,
    question: over.question || `Is the fixture fact ${id} still true?`,
    answer: null,
    asked_to: 'max',
    priority: 'normal',
    state: over.state || 'queued',
    ttl_days: 14,
    created_at: '2026-10-19T00:00:00Z',
    answered_at: null,
    linked_demand_id: null,
    ev: over.ev || [],
    class: over.class || 'general',
    source: 'max',
    history: [{ state: 'queued', at: '2026-10-19T00:00:00Z', note: 'fixture' }],
  };
}
function writeQuestions(root, rows) {
  writeFileSync(join(root, 'core', 'demand-questions.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
function withOllamaEnv(v, fn) {
  const prev = process.env.BOUNDARY_PROBE_OLLAMA;
  if (v === undefined) delete process.env.BOUNDARY_PROBE_OLLAMA; else process.env.BOUNDARY_PROBE_OLLAMA = v;
  return Promise.resolve().then(fn).finally(() => {
    if (prev === undefined) delete process.env.BOUNDARY_PROBE_OLLAMA; else process.env.BOUNDARY_PROBE_OLLAMA = prev;
  });
}
function startStub() {
  const server = createServer((req, res) => {
    if (req.url === '/api/tags' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5:1.5b', model: 'qwen2.5:1.5b' }] }));
    } else if (req.url === '/api/generate' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ response: 'stub answer', done: true }));
      });
    } else { res.writeHead(404); res.end(); }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

// Answer fixtures with controlled token overlap (tokens >= 3 chars, no stopwords shared).
const A1 = 'alpha beta gamma delta';
const A2 = 'epsilon zeta eta theta iota';
const A3 = 'kappa lambda mu nu xi';
const A4 = 'omicron pi rho sigma tau';
const A5 = 'upsilon phi chi psi omega';

// ---------- 1. entropy math (exact 3dp) ----------
test('entropy: exact 3dp values for canonical cluster shapes', () => {
  const H = (arr) => clusterAnswers(arr).entropy;
  assert.equal(H([A1, A1, A1, A1, A1]), 0);
  assert.equal(H([A1, A1, A1, A1, A2]), 0.5);
  assert.equal(H([A1, A1, A1, A2, A2]), 0.673);
  assert.equal(H([A1, A1, A1, A2, A3]), 0.95);
  assert.equal(H([A1, A1, A2, A2, A3]), 1.055);
  assert.equal(H([A1, A1, A2, A3, A4]), 1.332);
  assert.equal(H([A1, A2, A3, A4, A5]), 1.609);
});

// ---------- 2. tag thresholds at boundaries ----------
test('tagFor: boundary values use rounded entropy', () => {
  assert.equal(tagFor(0.599), 'known');
  assert.equal(tagFor(0.6), 'shaky');
  assert.equal(tagFor(1.2), 'shaky');
  assert.equal(tagFor(1.201), 'unknown-zone');
  assert.equal(tagFor(0), 'known');
  assert.equal(tagFor(1.609), 'unknown-zone');
});

// ---------- 3. determinism under input shuffling ----------
test('clusterAnswers: shuffled input gives identical clusters and entropy', () => {
  const base = [A1, A1, A1, A2, A2];
  const shuf = [A2, A1, A2, A1, A1];
  const r1 = clusterAnswers(base);
  const r2 = clusterAnswers(shuf);
  const norm = (cs) => cs.map((c) => [...c].sort()).sort();
  assert.deepEqual(norm(r1.clusters), norm(r2.clusters));
  assert.equal(r1.entropy, r2.entropy);
});

// ---------- 4. normalization collapses case/punctuation variants ----------
test('clusterAnswers: case/punctuation variants collapse to one cluster', () => {
  const r = clusterAnswers(['The CAT sat!', 'the cat sat', 'THE cat sat??', 'the cat sat.', 'tHe CaT sAt']);
  assert.equal(r.clusters.length, 1);
  assert.equal(r.entropy, 0);
  assert.equal(tagFor(r.entropy), 'known');
});

// ---------- 5a. fail-closed: model absent -> skipped, zero writes ----------
test('probeQuestions: model absent -> skipped, zero writes, sampler never called', async () => {
  const root = fixtureRoot();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    let calls = 0;
    await withOllamaEnv('127.0.0.1:1', async () => {
      const r = await probeQuestions({ root, sampleFn: async () => { calls++; return 'x'; } });
      assert.equal(r.ok, true);
      assert.equal(r.status, 'skipped');
      assert.equal(r.reason, 'MODEL_UNAVAILABLE');
    });
    assert.equal(calls, 0);
    assert.equal(existsSync(join(root, '.brain')), false);
    assert.equal(existsSync(join(root, 'inbox')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- 5b. fail-closed: mid-run sample throw -> exit-2 shape, zero writes ----------
test('probeQuestions: mid-run sample failure -> MODEL_UNAVAILABLE, zero writes', async () => {
  const root = fixtureRoot();
  const { server, port } = await startStub();
  try {
    writeQuestions(root, [makeQuestion('Q-0001'), makeQuestion('Q-0002')]);
    let n = 0;
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r = await probeQuestions({
        root,
        sampleFn: async () => { n++; if (n > SAMPLE_N) throw new Error('boom mid-run'); return A1; },
      });
      assert.equal(r.ok, false);
      assert.equal(r.code, 'MODEL_UNAVAILABLE');
    });
    assert.equal(existsSync(join(root, '.brain', 'boundary-tags.jsonl')), false);
    assert.equal(existsSync(join(root, 'inbox', 'proposals')), false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------- 6. corrupt tags file -> CORRUPT_TAGS, zero writes ----------
test('probeQuestions: corrupt boundary-tags.jsonl -> CORRUPT_TAGS, zero writes', async () => {
  const root = fixtureRoot();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain', 'boundary-tags.jsonl'), 'not json\n');
    await assert.rejects(
      probeQuestions({ root, sampleFn: async () => A1 }),
      (e) => e.code === 'CORRUPT_TAGS',
    );
    assert.equal(existsSync(join(root, 'inbox')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('probeQuestions: corrupt question store -> CORRUPT_QUESTIONS, zero writes', async () => {
  const root = fixtureRoot();
  try {
    mkdirSync(join(root, 'core'), { recursive: true });
    writeFileSync(join(root, 'core', 'demand-questions.jsonl'), 'not json\n');
    await assert.rejects(
      probeQuestions({ root, sampleFn: async () => A1 }),
      (e) => e.code === 'CORRUPT_QUESTIONS',
    );
    assert.equal(existsSync(join(root, '.brain')), false);
    assert.equal(existsSync(join(root, 'inbox')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- 7. sidecar append + latest-tag read ----------
test('probeQuestions: two runs append; readLatestTags returns newest', async () => {
  const root = fixtureRoot();
  const { server, port } = await startStub();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r1 = await probeQuestions({ root, sampleFn: async () => A1 });
      assert.equal(r1.tags[0].tag, 'known');
      const r2 = await probeQuestions({ root, force: true, sampleFn: async () => A2 });
      assert.equal(r2.tags[0].tag, 'known');
    });
    const lines = readFileSync(join(root, '.brain', 'boundary-tags.jsonl'), 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    const latest = readLatestTags({ root });
    assert.equal(latest.get('Q-0001').entropy, 0);
    const logLines = readFileSync(join(root, '.brain', 'boundary-log.jsonl'), 'utf8').trim().split('\n');
    assert.equal(logLines.length, 2);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------- 8. promotion dedup by body + corrupt proposal refusal ----------
test('probeQuestions: unknown-zone stages one proposal; rerun dedups by body not filename', async () => {
  const root = fixtureRoot();
  const { server, port } = await startStub();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    const distinct = [A1, A2, A3, A4, A5];
    let i = 0;
    const sampler = async () => distinct[i++ % distinct.length];
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r1 = await probeQuestions({ root, sampleFn: sampler });
      assert.equal(r1.tags[0].tag, 'unknown-zone');
      assert.equal(r1.n_promoted, 1);
    });
    const propDir = join(root, 'inbox', 'proposals');
    const files1 = readdirSync(propDir).filter((f) => f.startsWith('boundary-'));
    assert.equal(files1.length, 1);
    const row = JSON.parse(readFileSync(join(propDir, files1[0]), 'utf8'));
    assert.deepEqual(validateBoundaryProposalRow(row), { ok: true });
    assert.equal(row.qid, 'Q-0001');
    // Rename the file (filename differs) — dedup must still fire via the body qid.
    const renamed = files1[0].replace(/-[0-9a-f]{16}\.json$/, '-deadbeefdeadbeef.json');
    writeFileSync(join(propDir, renamed), readFileSync(join(propDir, files1[0]), 'utf8'));
    rmSync(join(propDir, files1[0]));
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r2 = await probeQuestions({ root, force: true, sampleFn: sampler });
      assert.equal(r2.n_promoted, 0);
    });
    assert.equal(readdirSync(propDir).filter((f) => f.startsWith('boundary-')).length, 1);
    // Malformed proposal file -> CORRUPT_PROPOSALS, zero new writes.
    writeFileSync(join(propDir, 'boundary-evil-1234567890abcdef.json'), '{oops');
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      await assert.rejects(
        probeQuestions({ root, force: true, sampleFn: sampler }),
        (e) => e.code === 'CORRUPT_PROPOSALS',
      );
    });
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------- 9. dry-run writes nothing ----------
test('probeQuestions: dry-run reports would-tag list, writes nothing', async () => {
  const root = fixtureRoot();
  const { server, port } = await startStub();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r = await probeQuestions({ root, dryRun: true, sampleFn: async () => A1 });
      assert.equal(r.status, 'dry-run');
      assert.equal(r.n_tagged, 1);
      assert.equal(r.tags[0].qid, 'Q-0001');
    });
    assert.equal(existsSync(join(root, '.brain')), false);
    assert.equal(existsSync(join(root, 'inbox')), false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------- 10. egress: non-loopback refused; sensitive classes allowed on-box ----------
test('probeQuestions: non-loopback endpoint -> SINK_REFUSED, sampler never called', async () => {
  const root = fixtureRoot();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    let calls = 0;
    await withOllamaEnv('9.9.9.9:11434', async () => {
      await assert.rejects(
        probeQuestions({ root, sampleFn: async () => { calls++; return A1; } }),
        (e) => e.code === 'SINK_REFUSED',
      );
    });
    assert.equal(calls, 0);
    assert.equal(existsSync(join(root, '.brain')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('probeQuestions: sensitive-family question is refused from the model sink (skipped, never sampled)', async () => {
  const root = fixtureRoot();
  const { server, port } = await startStub();
  try {
    writeQuestions(root, [makeQuestion('Q-0001', { class: 'sensitive-family', question: 'Is his mother still remembered fondly?' })]);
    let calls = 0;
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r = await probeQuestions({ root, sampleFn: async () => { calls++; return A1; } });
      assert.equal(r.ok, true);
      assert.equal(r.n_tagged, 0);
      assert.equal(r.n_skipped, 1); // refused questions are counted, never sent
    });
    assert.equal(calls, 0);
    assert.equal(existsSync(join(root, '.brain', 'boundary-tags.jsonl')), false);
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

test('probeQuestions: personal-class questions are sampled on-box', async () => {
  const root = fixtureRoot();
  const { server, port } = await startStub();
  try {
    writeQuestions(root, [makeQuestion('Q-0001', { class: 'personal', question: 'Is the fixture fact still true?' })]);
    await withOllamaEnv(`127.0.0.1:${port}`, async () => {
      const r = await probeQuestions({ root, sampleFn: async () => A1 });
      assert.equal(r.ok, true);
      assert.equal(r.n_tagged, 1);
      assert.equal(r.n_skipped, 0);
    });
  } finally { server.close(); rmSync(root, { recursive: true, force: true }); }
});

// ---------- 11. flag-off golden: core-think focus identical; flag-on annotates ----------
test('core-think: flag off -> focus identical to flag-on-no-tags; flag-on-with-tags annotates', () => {
  const root = fixtureRoot();
  try {
    mkdirSync(join(root, 'knowledge', 'topics'), { recursive: true });
    writeFileSync(join(root, 'knowledge', 'topics', 'f.md'), '[F-0001] Fixture fact for boundary probe testing.\n');
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, '.brain', 'gravity.json'), JSON.stringify({ weights: { 'F-0001': 9.5 } }));
    mkdirSync(join(root, 'hooks', 'state', 'dream-brain-heartbeat'), { recursive: true });
    writeFileSync(join(root, 'hooks', 'state', 'dream-brain-heartbeat', 'echo-latest.json'),
      JSON.stringify({ contradictions: [], ripple: [{ id: 'F-0001' }], dangling: [] }));
    writeQuestions(root, [makeQuestion('Q-0001', { ev: ['F-0001'] })]);
    const runThink = (envExtra) => {
      execFileSync('node', [join(REPO, 'scripts', 'core-think.mjs')], {
        env: { ...process.env, BRAIN_ROOT: root, HOME: root, ...envExtra },
        stdio: 'pipe',
      });
      return JSON.parse(readFileSync(join(root, '.brain', 'core-state.json'), 'utf8')).focus;
    };
    const off = runThink({});
    assert.equal(off.length, 1);
    assert.equal(off[0].fid, 'F-0001');
    assert.ok(!('boundary_tag' in off[0]));
    const onNoTags = runThink({ BOUNDARY_PROBE_ENABLED: '1' });
    assert.deepEqual(onNoTags, off); // flag on, no tags -> identical (A4: no live Ollama involved)
    // Now plant an unknown-zone tag and re-run with the flag on.
    appendFileSync(join(root, '.brain', 'boundary-tags.jsonl'), JSON.stringify({
      qid: 'Q-0001', tag: 'unknown-zone', entropy: 1.609, clusters: 5,
      n_samples: 5, model: 'qwen2.5:1.5b', sampled_at: '2026-10-19T10:00:00Z',
    }) + '\n');
    const onTagged = runThink({ BOUNDARY_PROBE_ENABLED: '1' });
    assert.equal(onTagged[0].boundary_tag, 'unknown-zone');
    const { boundary_tag, ...rest } = onTagged[0];
    assert.deepEqual(rest, off[0]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- 12. CLI smoke ----------
test('CLI: boundary-probe --json --dry-run parses; bad --limit exits 1', () => {
  const root = fixtureRoot();
  try {
    writeQuestions(root, [makeQuestion('Q-0001')]);
    const out = execFileSync('node', [join(REPO, 'scripts', 'brain.mjs'), 'boundary-probe', '--json', '--dry-run'], {
      env: { ...process.env, BRAIN_ROOT: root, BOUNDARY_PROBE_OLLAMA: '127.0.0.1:1' },
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.status, 'skipped');
    let threw = false;
    try {
      execFileSync('node', [join(REPO, 'scripts', 'brain.mjs'), 'boundary-probe', '--limit', 'banana'], {
        env: { ...process.env, BRAIN_ROOT: root }, encoding: 'utf8', stdio: 'pipe',
      });
    } catch (e) { threw = true; assert.equal(e.status, 1); }
    assert.ok(threw);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- validators (M2) ----------
test('validators: accept valid rows, refuse unknown keys and bad values', () => {
  const tag = { qid: 'Q-0001', tag: 'shaky', entropy: 0.673, clusters: 2, n_samples: 5, model: 'qwen2.5:1.5b', sampled_at: '2026-10-19T10:00:00Z' };
  assert.deepEqual(validateBoundaryTagRow(tag), { ok: true });
  assert.equal(validateBoundaryTagRow({ ...tag, bogus: 1 }).ok, false);
  assert.equal(validateBoundaryTagRow({ ...tag, qid: 'X-1' }).ok, false);
  assert.equal(validateBoundaryTagRow({ ...tag, entropy: 9 }).ok, false);
  const log = { run_id: 'bp-abc', started_at: '2026-10-19T10:00:00Z', n_open: 3, n_tagged: 2, n_skipped: 1, n_promoted: 0, model_ok: true, ms: 42 };
  assert.deepEqual(validateBoundaryLogRow(log), { ok: true });
  assert.equal(validateBoundaryLogRow({ ...log, extra: 1 }).ok, false);
  const prop = { kind: 'boundary-unknown-promotion', qid: 'Q-0001', entropy: 1.609, tag: 'unknown-zone', basis: 'boundary-probe', status: 'proposed', created_at: '2026-10-19T10:00:00Z' };
  assert.deepEqual(validateBoundaryProposalRow(prop), { ok: true });
  assert.equal(validateBoundaryProposalRow({ ...prop, tag: 'known' }).ok, false);
  assert.equal(validateBoundaryProposalRow({ ...prop, entropy: 0.5 }).ok, false);
});

test('parseArgs: flags and errors', () => {
  assert.deepEqual(parseArgs(['--json', '--limit', '3', '--force', '--dry-run']),
    { json: true, limit: 3, force: true, dryRun: true });
  assert.ok(parseArgs(['--nope']).error);
  assert.ok(parseArgs(['--limit', 'x']).error);
});

test('readProposalQids: empty dir -> empty set', () => {
  const root = fixtureRoot();
  try {
    assert.equal(readProposalQids({ root }).size, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('probeModel: unreachable endpoint -> false (no throw)', async () => {
  await withOllamaEnv('127.0.0.1:1', async () => {
    assert.equal(await probeModel({ timeoutMs: 1000 }), false);
  });
});
