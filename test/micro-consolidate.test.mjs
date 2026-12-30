import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  parseArgs,
  sha12,
  getHead,
  resolveBase,
  getTouchedFiles,
  loadNodeFacts,
  buildAdjacency,
  findCandidates,
  proposalFilename,
  writeProposals,
  readState,
  writeState,
  isLockFree,
  runMicroConsolidate,
} from '../scripts/micro-consolidate.mjs';

// === Helpers ===

function write(dir, rel, content) {
  const full = join(dir, rel);
  execFileSync('mkdir', ['-p', dirname(full)], { stdio: 'pipe' });
  writeFileSync(full, content);
}

function gitInit(dir, files = {}, message = 'init') {
  execFileSync('git', ['init', '-q'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@test.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
  for (const [rel, content] of Object.entries(files)) {
    write(dir, rel, content);
  }
  if (Object.keys(files).length > 0) {
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['commit', '-qm', message], { cwd: dir });
  }
  return dir;
}

function gitCommit(dir, files = {}, message = 'commit', opts = {}) {
  for (const [rel, content] of Object.entries(files)) {
    write(dir, rel, content);
  }
  execFileSync('git', ['add', '-A'], { cwd: dir });
  const env = {};
  if (opts.authorDate) {
    env.GIT_AUTHOR_DATE = opts.authorDate;
    env.GIT_COMMITTER_DATE = opts.authorDate;
  }
  execFileSync('git', ['commit', '-qm', message], { cwd: dir, env: { ...process.env, ...env } });
}

function getEmptyTreeSha(dir) {
  return execFileSync('git', ['hash-object', '-t', 'tree', '/dev/null'], { cwd: dir }).toString().trim();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readProposal(path) {
  const content = readFileSync(path, 'utf8');
  const match = content.match(/^---\n([\s\S]+?)\n---\n([\s\S]+)$/);
  if (!match) return null;
  const fm = {};
  match[1].split('\n').forEach(line => {
    if (!line.trim()) return;
    const [k, ...rest] = line.split(':');
    fm[k.trim()] = rest.join(':').trim();
  });
  return { frontmatter: fm, body: match[2].trim() };
}

// === Tests: parseArgs ===

test('parseArgs: --trigger sets trigger', () => {
  const { trigger, json, error } = parseArgs(['--trigger']);
  assert.equal(trigger, true);
  assert.equal(json, false);
  assert.equal(error, undefined);
});

test('parseArgs: --json sets json', () => {
  const { trigger, json, error } = parseArgs(['--json']);
  assert.equal(trigger, false);
  assert.equal(json, true);
  assert.equal(error, undefined);
});

test('parseArgs: both flags', () => {
  const { trigger, json, error } = parseArgs(['--trigger', '--json']);
  assert.equal(trigger, true);
  assert.equal(json, true);
  assert.equal(error, undefined);
});

test('parseArgs: no args', () => {
  const { trigger, json, error } = parseArgs([]);
  assert.equal(trigger, false);
  assert.equal(json, false);
  assert.equal(error, undefined);
});

test('parseArgs: unknown flag returns error', () => {
  const { error } = parseArgs(['--unknown']);
  assert.ok(error);
  assert.match(error, /unknown|invalid/i);
});

// === Tests: sha12 ===

test('sha12: returns 12 lowercase hex chars', () => {
  const result = sha12('test');
  assert.match(result, /^[a-f0-9]{12}$/);
});

test('sha12: deterministic', () => {
  const a = sha12('hello');
  const b = sha12('hello');
  assert.equal(a, b);
});

test('sha12: differs per input', () => {
  const a = sha12('hello');
  const b = sha12('world');
  assert.notEqual(a, b);
});

// === Tests: resolveBase ===

test('resolveBase: valid commit returned as-is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, { 'test.txt': 'x' });
    const head = getHead(dir);
    const resolved = resolveBase(dir, head);
    assert.equal(resolved, head);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('resolveBase: invalid sha returns empty-tree sha', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, { 'test.txt': 'x' });
    const emptyTree = getEmptyTreeSha(dir);
    const resolved = resolveBase(dir, 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
    assert.equal(resolved, emptyTree);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// === Tests: getTouchedFiles ===

test('getTouchedFiles: empty between same commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, {
      'knowledge/a.md': '[F-1] fact',
      'other.txt': 'x',
    });
    const head = getHead(dir);
    const touched = getTouchedFiles(dir, head, head);
    assert.deepEqual(touched, []);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('getTouchedFiles: lists only knowledge/ files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, {
      'knowledge/a.md': '[F-1] fact',
      'knowledge/b.md': '[F-2] fact',
      'other.txt': 'x',
    });
    const base = getHead(dir);
    gitCommit(dir, {
      'knowledge/c.md': '[F-3] fact',
      'other.txt': 'y',
    });
    const head = getHead(dir);
    const touched = getTouchedFiles(dir, base, head);
    assert.deepEqual(touched, ['knowledge/c.md']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// === Tests: loadNodeFacts ===

test('loadNodeFacts: extracts facts and mentions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    write(dir, 'test.md', '[F-1] First fact\n[F-2] Mentions [F-1]');
    const result = loadNodeFacts(dir, ['test.md']);
    assert.ok(result.has('test.md'));
    const node = result.get('test.md');
    assert.equal(node.facts.length, 2);
    assert.equal(node.facts[0].id, 'F-1');
    assert.equal(node.facts[1].id, 'F-2');
    assert.ok(node.mentions.has('F-1'));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('loadNodeFacts: parses edges with TYPE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    write(dir, 'test.md', '[F-1] Fact → SUPPORTS [F-2]');
    const result = loadNodeFacts(dir, ['test.md']);
    const node = result.get('test.md');
    assert.equal(node.edges.length, 1);
    assert.equal(node.edges[0].type, 'SUPPORTS');
    assert.equal(node.edges[0].target, 'F-2');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('loadNodeFacts: multiple hyphenated TYPE', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    write(dir, 'test.md', '[F-1] Fact → CONTEXT-DEFINES [F-2]');
    const result = loadNodeFacts(dir, ['test.md']);
    const node = result.get('test.md');
    assert.equal(node.edges.length, 1);
    assert.equal(node.edges[0].type, 'CONTEXT-DEFINES');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// === Tests: buildAdjacency ===

test('buildAdjacency: no edges initially', () => {
  const nodeFacts = new Map([
    ['a.md', { facts: [{ id: 'F-1' }], mentions: new Map(), edges: [] }],
  ]);
  const factIndex = new Map([['F-1', 'a.md']]);
  const adj = buildAdjacency(nodeFacts, factIndex);
  assert.equal(adj.size, 0);
});

test('buildAdjacency: resolves edges across files', () => {
  const nodeFacts = new Map([
    ['a.md', {
      facts: [{ id: 'F-1' }],
      mentions: new Map(),
      edges: [{ type: 'SUPPORTS', target: 'F-2', sourceFact: 'F-1' }],
    }],
    ['b.md', { facts: [{ id: 'F-2' }], mentions: new Map(), edges: [] }],
  ]);
  const factIndex = new Map([['F-1', 'a.md'], ['F-2', 'b.md']]);
  const adj = buildAdjacency(nodeFacts, factIndex);
  assert.ok(adj.has('a.md'));
  const edges = adj.get('a.md');
  assert.ok(edges.includes('a.md|b.md:SUPPORTS'));
});

// === Tests: findCandidates ===

test('findCandidates: no candidates when no shared mentions', () => {
  const nodeFacts = new Map([
    ['a.md', {
      facts: [{ id: 'F-1', text: '[F-1] fact' }],
      mentions: new Map([['F-1', [0]]]),
      edges: [],
    }],
    ['b.md', {
      facts: [{ id: 'F-2', text: '[F-2] other' }],
      mentions: new Map([['F-2', [0]]]),
      edges: [],
    }],
  ]);
  const adj = new Map();
  const candidates = findCandidates(nodeFacts, adj);
  assert.equal(candidates.length, 0);
});

test('findCandidates: finds pair with shared mention', () => {
  const nodeFacts = new Map([
    ['a.md', {
      facts: [{ id: 'F-1', text: '[F-1] mentions [F-9]' }],
      mentions: new Map([['F-1', [0]], ['F-9', [20]]]),
      edges: [],
    }],
    ['b.md', {
      facts: [{ id: 'F-2', text: '[F-2] also [F-9]' }],
      mentions: new Map([['F-2', [0]], ['F-9', [11]]]),
      edges: [],
    }],
  ]);
  const adj = new Map();
  const candidates = findCandidates(nodeFacts, adj);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].a, 'a.md');
  assert.equal(candidates[0].b, 'b.md');
  assert.ok(candidates[0].evidence.includes('F-9'));
});

test('findCandidates: no candidate if edge exists', () => {
  const nodeFacts = new Map([
    ['a.md', {
      facts: [{ id: 'F-1', text: '[F-1] mentions [F-9]' }],
      mentions: new Map([['F-1', [0]], ['F-9', [20]]]),
      edges: [],
    }],
    ['b.md', {
      facts: [{ id: 'F-2', text: '[F-2] also [F-9]' }],
      mentions: new Map([['F-2', [0]], ['F-9', [11]]]),
      edges: [],
    }],
  ]);
  const adj = new Map([
    ['a.md', ['a.md|b.md:SUPPORTS']],
  ]);
  const candidates = findCandidates(nodeFacts, adj);
  assert.equal(candidates.length, 0);
});

test('findCandidates: lexicographic order a < b', () => {
  const nodeFacts = new Map([
    ['z.md', {
      facts: [{ id: 'F-1', text: '[F-1] [F-9]' }],
      mentions: new Map([['F-1', [0]], ['F-9', [6]]]),
      edges: [],
    }],
    ['a.md', {
      facts: [{ id: 'F-2', text: '[F-2] [F-9]' }],
      mentions: new Map([['F-2', [0]], ['F-9', [6]]]),
      edges: [],
    }],
  ]);
  const adj = new Map();
  const candidates = findCandidates(nodeFacts, adj);
  assert.equal(candidates[0].a, 'a.md');
  assert.equal(candidates[0].b, 'z.md');
});

test('findCandidates: truncate at cap (25)', () => {
  const nodeFacts = new Map();
  for (let i = 0; i < 30; i++) {
    const fileA = `file-${i}-a.md`;
    const fileB = `file-${i}-b.md`;
    nodeFacts.set(fileA, {
      facts: [{ id: `F-${i}-1`, text: `[F-${i}-1] [F-9]` }],
      mentions: new Map([[`F-${i}-1`, [0]], ['F-9', [10]]]),
      edges: [],
    });
    nodeFacts.set(fileB, {
      facts: [{ id: `F-${i}-2`, text: `[F-${i}-2] [F-9]` }],
      mentions: new Map([[`F-${i}-2`, [0]], ['F-9', [10]]]),
      edges: [],
    });
  }
  const adj = new Map();
  const candidates = findCandidates(nodeFacts, adj, 25);
  assert.equal(candidates.length, 25);
});

// === Tests: proposalFilename ===

test('proposalFilename: deterministic', () => {
  const cand = { a: 'x.md', b: 'y.md', evidence: ['F-1', 'F-2'], offset: 0 };
  const name1 = proposalFilename(cand);
  const name2 = proposalFilename(cand);
  assert.equal(name1, name2);
  assert.match(name1, /^proposal-[a-f0-9]{12}\.md$/);
});

// === Tests: writeProposals ===

test('writeProposals: writes proposal files with frontmatter', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir);
    const candidates = [{
      a: 'file-a.md',
      b: 'file-b.md',
      evidence: ['F-9', 'F-10'],
      offset: 5,
    }];
    const iso = '2025-01-01T00:00:00Z';
    const files = writeProposals(dir, candidates, iso);
    assert.equal(files.length, 1);
    const propPath = join(dir, 'inbox', 'proposals', files[0]);
    const prop = readProposal(propPath);
    assert.equal(prop.frontmatter.kind, 'relation-candidate');
    assert.equal(prop.frontmatter.source, 'micro-consolidate');
    assert.equal(prop.frontmatter.run, iso);
    assert.equal(prop.frontmatter.node_a, 'file-a.md');
    assert.equal(prop.frontmatter.node_b, 'file-b.md');
    assert.equal(prop.frontmatter.evidence, 'F-9,F-10');
    assert.equal(prop.frontmatter.status, 'proposed');
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('writeProposals: replaying produces identical files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir);
    const candidates = [{
      a: 'file-a.md',
      b: 'file-b.md',
      evidence: ['F-9'],
      offset: 5,
    }];
    const iso = '2025-01-01T00:00:00Z';
    const files1 = writeProposals(dir, candidates, iso);
    const content1 = readFileSync(join(dir, 'inbox', 'proposals', files1[0]), 'utf8');
    const files2 = writeProposals(dir, candidates, iso);
    const content2 = readFileSync(join(dir, 'inbox', 'proposals', files2[0]), 'utf8');
    assert.equal(content1, content2);
    assert.equal(files1[0], files2[0]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// === Tests: readState / writeState ===

test('readState: returns null for missing file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    const state = readState(dir);
    assert.equal(state, null);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('writeState: persists state atomically', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    const state = { last_run: '2025-01-01T00:00:00Z', last_knowledge_sha: 'abc123' };
    writeState(dir, state);
    const read = readState(dir);
    assert.deepEqual(read, state);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// === Tests: isLockFree ===

test('isLockFree: returns true when lock is free', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    const lockPath = join(dir, '.test.lock');
    const free = isLockFree(lockPath);
    assert.equal(free, true);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

// === Integration Tests ===

test('full flow: first run on fresh repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, {
      'knowledge/a.md': '[F-1] fact',
      'knowledge/b.md': '[F-2] other',
    });
    const report = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: new Date().toISOString(),
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    assert.equal(report.status, 'ok');
    assert.equal(report.touched.length, 2);
    const state = readState(stateDir);
    assert.equal(state.last_knowledge_sha, report.watermark);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('second run: noop when no changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, { 'knowledge/a.md': '[F-1] fact' });
    const now = new Date().toISOString();
    runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    const report2 = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    assert.equal(report2.status, 'noop');
    assert.equal(report2.touched.length, 0);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('run after commit: touched includes new file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, { 'knowledge/a.md': '[F-1] fact' });
    const now = new Date().toISOString();
    runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    gitCommit(dir, { 'knowledge/b.md': '[F-2] new' });
    const report2 = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    assert.equal(report2.status, 'ok');
    assert.deepEqual(report2.touched, ['knowledge/b.md']);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('proposals generated for co-mentions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, {
      'knowledge/a.md': '[F-1] mentions [F-9]',
      'knowledge/b.md': '[F-2] also [F-9]',
    });
    const now = new Date().toISOString();
    const report = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    assert.equal(report.proposals.length, 1);
    const propPath = join(dir, 'inbox', 'proposals', report.proposals[0]);
    const prop = readProposal(propPath);
    assert.equal(prop.frontmatter.node_a, 'knowledge/a.md');
    assert.equal(prop.frontmatter.node_b, 'knowledge/b.md');
    // Verify knowledge/ is untouched
    const status = execFileSync('git', ['status', '--porcelain', '--', 'knowledge/'], { cwd: dir }).toString();
    assert.equal(status, '');
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('no proposal when edge already exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, {
      'knowledge/a.md': '[F-1] mentions [F-9] → SUPPORTS [F-2]',
      'knowledge/b.md': '[F-2] fact also [F-9]',
    });
    const now = new Date().toISOString();
    const report = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    assert.equal(report.proposals.length, 0);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('invalid watermark: falls back to empty-tree', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, { 'knowledge/a.md': '[F-1] fact' });
    // Pre-write bad state
    const badState = {
      last_run: '2025-01-01T00:00:00Z',
      last_knowledge_sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      runs: [],
    };
    writeState(stateDir, badState);
    const now = new Date().toISOString();
    const report = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    // Should treat it as fresh and list all knowledge files
    assert.deepEqual(report.touched, ['knowledge/a.md']);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('stale file detection: >30 days idle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    // Commit a file 40 days ago
    const fortyDaysAgoTs = Math.floor(Date.now() / 1000) - (40 * 86400);
    const dateStr = new Date(fortyDaysAgoTs * 1000).toISOString();
    gitInit(dir, { 'knowledge/old.md': '[F-1] old' });
    execFileSync('git', ['commit', '--amend', '-qm', 'old commit', '--date', dateStr], {
      cwd: dir,
      env: { ...process.env, GIT_AUTHOR_DATE: dateStr, GIT_COMMITTER_DATE: dateStr },
    });
    // Now commit a new change to the same file
    gitCommit(dir, { 'knowledge/old.md': '[F-1] old\n[F-2] new' });
    const now = new Date().toISOString();
    const report = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    assert.ok(report.stale.length > 0);
    const staleFile = report.stale.find(s => s.file === 'knowledge/old.md');
    assert.ok(staleFile);
    assert.ok(staleFile.days_idle >= 30);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('timeout-bail: no state update', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    gitInit(dir, { 'knowledge/a.md': '[F-1] fact' });
    // Record initial state
    const initialReport = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: new Date().toISOString(),
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    const initialState = readState(stateDir);
    // Commit a change
    gitCommit(dir, { 'knowledge/b.md': '[F-2] new' });
    // Run with zero time budget
    const report = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: new Date().toISOString(),
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 0,
    });
    assert.equal(report.status, 'timeout-bail');
    const stateAfter = readState(stateDir);
    // State should be unchanged
    assert.equal(stateAfter.last_knowledge_sha, initialState.last_knowledge_sha);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

test('determinism: same candidates on replay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-'));
  try {
    // Create 5 co-mentioning pairs
    const files = {};
    for (let i = 0; i < 5; i++) {
      files[`knowledge/file-${i}-a.md`] = `[F-${i}-a] mentions [F-9]`;
      files[`knowledge/file-${i}-b.md`] = `[F-${i}-b] also [F-9]`;
    }
    gitInit(dir, files);
    const now = new Date().toISOString();
    const report1 = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    // Read proposal contents
    const props1 = report1.proposals.map(f => 
      readFileSync(join(dir, 'inbox', 'proposals', f), 'utf8')
    );
    // Reset state and proposals
    rmSync(join(stateDir, '.micro-consolidate.json'));
    rmSync(join(dir, 'inbox'), { recursive: true, force: true });
    // Replay
    const report2 = runMicroConsolidate({
      STATE_DIR: stateDir,
      REPO_ROOT: dir,
      NOW: now,
      MAX_CANDIDATES: 25,
      TIME_BUDGET_MS: 30000,
    });
    const props2 = report2.proposals.map(f =>
      readFileSync(join(dir, 'inbox', 'proposals', f), 'utf8')
    );
    // Files should be byte-identical
    assert.deepEqual(props1, props2);
  } finally {
    rmSync(dir, { recursive: true });
    rmSync(stateDir, { recursive: true });
  }
});

// === CLI tests (lock protocol) ===

test('CLI --trigger runs the pass and exits 0', async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-cli-'));
  const repoDir = mkdtempSync(join(tmpdir(), 'brain-7b-cli-'));
  try {
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    const knowledgeDir = join(repoDir, 'knowledge');
    mkdirSync(knowledgeDir, { recursive: true });
    writeFileSync(join(knowledgeDir, 'a.md'), '[F-1] fact');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const scriptPath = fileURLToPath(new URL('../scripts/micro-consolidate.mjs', import.meta.url));
    const result = spawnSync('node', [scriptPath, '--trigger'], {
      cwd: repoDir,
      env: { ...process.env, MC_STATE_DIR: stateDir, MC_REPO_ROOT: repoDir },
      encoding: 'utf8',
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /micro-consolidate:/);
    assert.ok(existsSync(join(stateDir, '.micro-consolidate.json')));
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('CLI --trigger coalesces when the lock is held', async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), 'brain-7b-cli-'));
  const repoDir = mkdtempSync(join(tmpdir(), 'brain-7b-cli-'));
  try {
    execFileSync('git', ['init'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    const knowledgeDir = join(repoDir, 'knowledge');
    mkdirSync(knowledgeDir, { recursive: true });
    writeFileSync(join(knowledgeDir, 'a.md'), '[F-1] fact');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    mkdirSync(stateDir, { recursive: true });
    const lockPath = join(stateDir, '.relay.lock');
    writeFileSync(lockPath, '');

    const locker = spawn('flock', [lockPath, 'sleep', '20']);
    await new Promise(resolve => setTimeout(resolve, 300));

    const scriptPath = fileURLToPath(new URL('../scripts/micro-consolidate.mjs', import.meta.url));
    const result = spawnSync('node', [scriptPath, '--trigger'], {
      cwd: repoDir,
      env: { ...process.env, MC_STATE_DIR: stateDir, MC_REPO_ROOT: repoDir },
      encoding: 'utf8',
    });

    assert.strictEqual(result.status, 0);
    assert.match(result.stdout, /coalesc/i);
    assert.ok(!existsSync(join(stateDir, '.micro-consolidate.json')));

    locker.kill();
    await new Promise(resolve => locker.on('close', resolve));
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(repoDir, { recursive: true, force: true });
  }
});
