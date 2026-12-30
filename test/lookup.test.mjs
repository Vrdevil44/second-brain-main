import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  fuseRRF,
  buildRerankPrompt,
  parseRerankScore,
  keywordCorpus,
  runLookupCmd,
  RRF_K,
  K1,
  K2,
  RERANK_TOP_DEFAULT,
  TOP_DEFAULT,
  RERANK_DOC_CAP,
} from '../scripts/lookup.mjs';

function setupFixture() {
  const root = mkdtempSync(join(tmpdir(), 'dream-vb-test-'));
  const brainDir = join(root, '.brain');
  const knowledgeDir = join(brainDir, 'knowledge');
  const inboxDir = join(knowledgeDir, 'inbox');
  const portalDir = join(knowledgeDir, 'portal');
  [brainDir, knowledgeDir, inboxDir, portalDir].forEach((dir) => {
    mkdirSync(dir, { recursive: true });
  });
  return root;
}

function dirSnapshot(path) {
  const items = [];
  const walk = (dir) => {
    try {
      const entries = readdirSync(dir, { withFileTypes: true });
      entries.forEach((ent) => {
        const fullPath = join(dir, ent.name);
        const relPath = fullPath.slice(path.length + 1);
        if (ent.isFile()) {
          const content = readFileSync(fullPath, 'utf8');
          const hash = createHash('sha256').update(content).digest('hex');
          items.push(`${relPath}:${hash}`);
        } else if (ent.isDirectory()) {
          walk(fullPath);
        }
      });
    } catch {
      // ignore
    }
  };
  walk(path);
  return items.sort().join('\n');
}

function stubOllamaServer() {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === '/api/generate') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ response: 'Score: 7/10' }));
      });
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, requests, port });
    });
  });
}

test('fuseRRF: basic example from spec', () => {
  const lists = [['b', 'a'], ['a', 'c']];
  const result = fuseRRF(lists);
  assert.equal(result.length, 3);
  // a: 1/61 + 1/60 ≈ 0.03305
  // b: 1/60 ≈ 0.01667
  // c: 1/61 ≈ 0.01639
  // order: a, b, c
  assert.equal(result[0].id, 'a');
  assert.equal(result[1].id, 'b');
  assert.equal(result[2].id, 'c');
  assert(result[0].fusion_score > result[1].fusion_score);
  assert(result[1].fusion_score > result[2].fusion_score);
});

test('fuseRRF: empty lists', () => {
  const result = fuseRRF([]);
  assert.equal(result.length, 0);
});

test('fuseRRF: single list', () => {
  const result = fuseRRF([['x', 'y', 'z']]);
  assert.equal(result.length, 3);
  assert.equal(result[0].id, 'x');
  assert.equal(result[1].id, 'y');
  assert.equal(result[2].id, 'z');
});

test('fuseRRF: tie breaks by id asc', () => {
  const lists = [['c'], ['b'], ['a']];
  const result = fuseRRF(lists);
  assert.equal(result.length, 3);
  // all have same score (1/61), sorted by id
  assert.equal(result[0].id, 'a');
  assert.equal(result[1].id, 'b');
  assert.equal(result[2].id, 'c');
});

test('parseRerankScore: valid integers', () => {
  assert.equal(parseRerankScore('7'), 7);
  assert.equal(parseRerankScore('0'), 0);
  assert.equal(parseRerankScore('10'), 10);
});

test('parseRerankScore: with format prefix', () => {
  assert.equal(parseRerankScore('score: 7/10'), 7);
  assert.equal(parseRerankScore('Score: 5/10'), 5);
});

test('parseRerankScore: invalid cases', () => {
  assert.equal(parseRerankScore('12'), null); // > 10
  assert.equal(parseRerankScore('-2'), null); // negative
  assert.equal(parseRerankScore('3.5'), null); // float
  assert.equal(parseRerankScore(''), null); // empty
  assert.equal(parseRerankScore('eleven'), null); // text
});

test('buildRerankPrompt: ends with instruction line', () => {
  const prompt = buildRerankPrompt('test query', 'test document');
  assert(prompt.endsWith('Reply with ONLY the integer.'));
});

test('buildRerankPrompt: caps document to RERANK_DOC_CAP', () => {
  const longDoc = 'x'.repeat(9000);
  const prompt = buildRerankPrompt('q', longDoc);
  // should cap at 4000 chars of content, but final instruction is outside cap
  assert(prompt.includes(longDoc.slice(0, RERANK_DOC_CAP)));
  assert(!prompt.includes(longDoc.slice(RERANK_DOC_CAP)));
});

test('runLookupCmd: --help returns code 0 with usage', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['--help'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  assert(stdout.includes('Usage'));
});

test('runLookupCmd: blank query returns code 1', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code } = await runLookupCmd({
    root,
    args: ['   '],
    env: {},
    deps,
  });
  assert.equal(code, 1);
});

test('runLookupCmd: --top 0 returns code 1', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code } = await runLookupCmd({
    root,
    args: ['query', '--top', '0'],
    env: {},
    deps,
  });
  assert.equal(code, 1);
});

test('runLookupCmd: --top non-numeric returns code 1', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code } = await runLookupCmd({
    root,
    args: ['query', '--top', 'x'],
    env: {},
    deps,
  });
  assert.equal(code, 1);
});

test('runLookupCmd: --rerank-top negative returns code 1', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code } = await runLookupCmd({
    root,
    args: ['query', '--rerank-top', '-1'],
    env: {},
    deps,
  });
  assert.equal(code, 1);
});

test('runLookupCmd: --fusion invalid algorithm returns code 1', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code } = await runLookupCmd({
    root,
    args: ['query', '--fusion', 'bm25'],
    env: {},
    deps,
  });
  assert.equal(code, 1);
});

test('runLookupCmd: limits output to --top', async () => {
  const root = setupFixture();
  const fused = Array.from({ length: 5 }, (_, i) => ({
    id: `doc${i}`,
    fusion_score: 1.0 - i * 0.1,
  }));
  const deps = {
    keywordSearch: async () => fused,
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['q', '--top', '3', '--json'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  const output = JSON.parse(stdout);
  assert.equal(output.length, 3);
});

test('runLookupCmd: text output formats fusion score', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [{ id: 'doc0', fusion_score: 0.8765 }],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['q'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  assert(/\d+\.\d{4}/.test(stdout)); // fusion score format
});

test('runLookupCmd: deterministic output', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [
      { id: 'a', fusion_score: 0.5 },
      { id: 'b', fusion_score: 0.3 },
    ],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { stdout: out1 } = await runLookupCmd({
    root,
    args: ['q'],
    env: {},
    deps,
  });
  const { stdout: out2 } = await runLookupCmd({
    root,
    args: ['q'],
    env: {},
    deps,
  });
  assert.equal(out1, out2);
});

test('runLookupCmd: RERANK_UNAVAILABLE on first rerank call aborts stage 3', async () => {
  const root = setupFixture();
  let rerankCallCount = 0;
  const deps = {
    keywordSearch: async () => [
      { id: 'a', fusion_score: 0.8 },
      { id: 'b', fusion_score: 0.5 },
    ],
    semanticQuery: async () => [],
    rerankOne: async () => {
      rerankCallCount++;
      if (rerankCallCount === 1) {
        throw new Error('rerank unavailable');
      }
      return 7;
    },
    textFor: (id) => (id === 'a' ? 'doc a' : 'doc b'),
  };
  const { code, stdout, stderr } = await runLookupCmd({
    root,
    args: ['q', '--json'],
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
    deps,
  });
  assert.equal(code, 0);
  assert(stderr.includes('RERANK_UNAVAILABLE'));
  assert.equal(rerankCallCount, 1);
  const output = JSON.parse(stdout);
  output.forEach((item) => {
    assert.equal(item.rerank_score, null);
  });
});

test('runLookupCmd: RERANK_REMOTE_REFUSED when env URL is 169.254.169.254', async () => {
  const root = setupFixture();
  const callOrder = [];
  const deps = {
    keywordSearch: async () => {
      callOrder.push('keywordSearch');
      return [];
    },
    semanticQuery: async () => {
      callOrder.push('semanticQuery');
      return [];
    },
    rerankOne: async () => {
      callOrder.push('rerankOne');
      return 7;
    },
    textFor: () => undefined,
  };
  const { code, stderr } = await runLookupCmd({
    root,
    args: ['q'],
    env: { OLLAMA_URL: 'http://169.254.169.254/' },
    deps,
  });
  assert.equal(code, 2);
  assert(stderr.includes('RERANK_REMOTE_REFUSED'));
  // check was before search/query
  assert.equal(callOrder.length, 0);
});

test('runLookupCmd: --no-rerank skips RERANK_REMOTE_REFUSED check', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [{ id: 'doc0', fusion_score: 0.5 }],
    semanticQuery: async () => [],
    rerankOne: async () => 7,
    textFor: () => 'text',
  };
  const { code } = await runLookupCmd({
    root,
    args: ['q', '--no-rerank'],
    env: { OLLAMA_URL: 'http://169.254.169.254/' },
    deps,
  });
  assert.equal(code, 0);
});

test('runLookupCmd: semanticQuery throws INDEX_EMPTY falls back to keyword', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [{ id: 'a', fusion_score: 0.5 }],
    semanticQuery: async () => {
      const err = new Error('index empty');
      err.code = 'INDEX_EMPTY';
      throw err;
    },
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code, stdout, stderr } = await runLookupCmd({
    root,
    args: ['q', '--json'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  assert(stderr.includes('SEMANTIC_INDEX_EMPTY'));
  const output = JSON.parse(stdout);
  assert.equal(output.length, 1);
  assert.equal(output[0].id, 'a');
});

test('runLookupCmd: semanticQuery throws MODEL_UNAVAILABLE falls back to keyword', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [{ id: 'a', fusion_score: 0.5 }],
    semanticQuery: async () => {
      const err = new Error('model unavailable');
      err.code = 'MODEL_UNAVAILABLE';
      throw err;
    },
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code, stderr } = await runLookupCmd({
    root,
    args: ['q'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  assert(stderr.includes('SEMANTIC_UNAVAILABLE'));
});

test('runLookupCmd: TEXT_UNRESOLVED drops missing docs and warns', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [
      { id: 'a', fusion_score: 0.8 },
      { id: 'missing', fusion_score: 0.5 },
    ],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: (id) => (id === 'a' ? 'doc a' : undefined),
  };
  const { code, stdout, stderr } = await runLookupCmd({
    root,
    args: ['q', '--json'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  assert(stderr.includes('TEXT_UNRESOLVED'));
  assert(stderr.includes('missing'));
  const output = JSON.parse(stdout);
  assert(!output.some((item) => item.id === 'missing'));
});

test('runLookupCmd: Tier A rerank scores ordered, then Tier B by fusion', async () => {
  const root = setupFixture();
  let rerankIndex = 0;
  const rerankScores = [7, 3];
  const deps = {
    keywordSearch: async () => [
      { id: 'a', fusion_score: 0.6 },
      { id: 'b', fusion_score: 0.8 }, // higher fusion, reranked to 3
      { id: 'c', fusion_score: 0.4 }, // not reranked, Tier B
    ],
    semanticQuery: async () => [],
    rerankOne: async () => rerankScores[rerankIndex++],
    textFor: (id) => `doc ${id}`,
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['q', '--rerank-top', '2', '--json'],
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
    deps,
  });
  assert.equal(code, 0);
  const output = JSON.parse(stdout);
  assert.equal(output[0].id, 'a');
  assert.equal(output[0].rerank_score, 7);
  assert.equal(output[1].id, 'b');
  assert.equal(output[1].rerank_score, 3);
  assert.equal(output[2].id, 'c');
  assert.equal(output[2].rerank_score, null);
});

test('runLookupCmd: parse_fallback reported in stderr summary', async () => {
  const root = setupFixture();
  let rerankIndex = 0;
  const rerankScores = [7, null];
  const deps = {
    keywordSearch: async () => [
      { id: 'a', fusion_score: 0.8 },
      { id: 'b', fusion_score: 0.6 },
    ],
    semanticQuery: async () => [],
    rerankOne: async () => rerankScores[rerankIndex++],
    textFor: () => 'text',
  };
  const { stderr } = await runLookupCmd({
    root,
    args: ['q'],
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
    deps,
  });
  assert(stderr.includes('parse_fallback=1'));
});

test('runLookupCmd: item beyond --rerank-top is Tier B', async () => {
  const root = setupFixture();
  let rerankIndex = 0;
  const rerankScores = [8, 9];
  const deps = {
    keywordSearch: async () => [
      { id: 'a', fusion_score: 0.5 },
      { id: 'b', fusion_score: 0.6 },
      { id: 'c', fusion_score: 0.4 },
    ],
    semanticQuery: async () => [],
    rerankOne: async () => rerankScores[rerankIndex++],
    textFor: () => 'text',
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['q', '--rerank-top', '2', '--json'],
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
    deps,
  });
  assert.equal(code, 0);
  const output = JSON.parse(stdout);
  // a and b reranked, c is beyond top and in Tier B
  assert.equal(output[0].id, 'b');
  assert.equal(output[0].rerank_score, 9);
  assert.equal(output[1].id, 'a');
  assert.equal(output[1].rerank_score, 8);
  assert.equal(output[2].id, 'c');
  assert.equal(output[2].rerank_score, null);
});

test('runLookupCmd: writes nothing to fixture', async () => {
  const root = setupFixture();
  writeFileSync(join(root, '.brain', 'knowledge', 'inbox', 'test.txt'), 'x');
  const snap1 = dirSnapshot(root);

  const deps = {
    keywordSearch: async () => [{ id: 'doc', fusion_score: 0.5 }],
    semanticQuery: async () => [],
    rerankOne: async () => 5,
    textFor: () => 'text',
  };
  await runLookupCmd({
    root,
    args: ['q'],
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
    deps,
  });
  const snap2 = dirSnapshot(root);
  assert.equal(snap1, snap2);
});

test('runLookupCmd: --format json vs text', async () => {
  const root = setupFixture();
  const deps = {
    keywordSearch: async () => [{ id: 'a', fusion_score: 0.5 }],
    semanticQuery: async () => [],
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { stdout: jsonOut } = await runLookupCmd({
    root,
    args: ['q', '--json'],
    env: {},
    deps,
  });
  const parsed = JSON.parse(jsonOut);
  assert(Array.isArray(parsed));

  const { stdout: textOut } = await runLookupCmd({
    root,
    args: ['q'],
    env: {},
    deps,
  });
  assert(!textOut.startsWith('['));
});

test('fuseRRF: multiple lists with overlaps', () => {
  const lists = [
    ['id1', 'id2', 'id3'],
    ['id2', 'id3', 'id4'],
    ['id3', 'id4', 'id5'],
  ];
  const result = fuseRRF(lists);
  assert(result.length > 0);
  // verify descending score order
  for (let i = 0; i < result.length - 1; i++) {
    assert(
      result[i].fusion_score >= result[i + 1].fusion_score,
      `${result[i].id} score ${result[i].fusion_score} not >= ${result[i + 1].id} score ${result[i + 1].fusion_score}`
    );
  }
});

test('parseRerankScore: boundary cases 0 and 10', () => {
  assert.equal(parseRerankScore('0'), 0);
  assert.equal(parseRerankScore('10'), 10);
  assert.equal(parseRerankScore('11'), null);
  assert.equal(parseRerankScore('-1'), null);
});

test('buildRerankPrompt: includes query and document', () => {
  const query = 'test query';
  const doc = 'test document content';
  const prompt = buildRerankPrompt(query, doc);
  assert(prompt.includes(query));
  assert(prompt.includes(doc.slice(0, RERANK_DOC_CAP)));
});

test('runLookupCmd: --no-rerank disables rerankOne calls entirely', async () => {
  const root = setupFixture();
  let rerankCalled = false;
  const deps = {
    keywordSearch: async () => [{ id: 'a', fusion_score: 0.5 }],
    semanticQuery: async () => [],
    rerankOne: async () => {
      rerankCalled = true;
      return 7;
    },
    textFor: () => undefined,
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['q', '--no-rerank', '--json'],
    env: { OLLAMA_URL: 'http://127.0.0.1:11434' },
    deps,
  });
  assert.equal(code, 0);
  assert(!rerankCalled);
  const output = JSON.parse(stdout);
  assert.equal(output[0].rerank_score, null);
});

test('runLookupCmd: K1/K2 caps bound the candidate pool', async () => {
  const root = setupFixture();
  const kw = Array.from({ length: 40 }, (_, i) => ({ id: `k${i}` }));
  const sem = Array.from({ length: 40 }, (_, i) => ({ id: `s${i}`, score: 1 - i * 0.01 }));
  const deps = {
    keywordSearch: async () => kw,
    semanticQuery: async () => sem,
    rerankOne: async () => null,
    textFor: () => 'text',
  };
  const { code, stdout } = await runLookupCmd({
    root,
    args: ['q', '--no-rerank', '--top', '100', '--json'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  const output = JSON.parse(stdout);
  assert(output.length <= K1 + K2);
});

test('runLookupCmd: query text truncated to 2000 chars for the embed call', async () => {
  const root = setupFixture();
  let seenQuery = null;
  const deps = {
    keywordSearch: async () => [],
    semanticQuery: async ({ query }) => { seenQuery = query; return []; },
    rerankOne: async () => null,
    textFor: () => undefined,
  };
  const { code } = await runLookupCmd({
    root,
    args: ['x'.repeat(5000), '--no-rerank'],
    env: {},
    deps,
  });
  assert.equal(code, 0);
  assert(seenQuery !== null && seenQuery.length <= 2000);
});

test('keywordCorpus: rarity-weighted term match', () => {
  const corpus = [
    { id: 'a', text: 'the quick brown fox' },
    { id: 'b', text: 'fox fox fox' },
    { id: 'c', text: 'nothing relevant here' },
  ];
  const r = keywordCorpus('quick fox', corpus, 10);
  assert.equal(r.length, 2);
  assert.equal(r[0].id, 'a'); // matches both terms, one rare
  assert.equal(r[1].id, 'b');
  assert(r[0].score > r[1].score);
});

test('keywordCorpus: no match and empty query', () => {
  const corpus = [{ id: 'a', text: 'hello world' }];
  assert.equal(keywordCorpus('zzz', corpus, 10).length, 0);
  assert.equal(keywordCorpus('  ', corpus, 10).length, 0);
  assert.equal(keywordCorpus('hello', [], 10).length, 0);
});

test('keywordCorpus: k cap and id tiebreak', () => {
  const corpus = [
    { id: 'b', text: 'alpha' },
    { id: 'a', text: 'alpha' },
    { id: 'c', text: 'alpha' },
  ];
  const r = keywordCorpus('alpha', corpus, 2);
  assert.equal(r.length, 2);
  assert.equal(r[0].id, 'a');
  assert.equal(r[1].id, 'b');
});
