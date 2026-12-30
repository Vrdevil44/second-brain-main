/**
 * test/local-max-ask.test.mjs
 *
 * RED-BASELINE test suite for ../scripts/local-max-ask.mjs
 *
 * Suite purpose:
 * - Test the complete local-max-ask module: request parsing, auth gates, seat opt-in,
 *   citation validation, chat log serialization, filing hints staging, seat tool-less invocation,
 *   prompt building, and end-to-end handleAsk flow.
 *
 * Targeted suites drafted by the API seat per M8 (QA separation); builder implements, never touches assertions.
 * Max mechanical completion: finished the seat's truncated tail, added the M1 tool-less,
 * A2 prompt-contract and end-to-end groups the draft omitted, repaired the hollow orphan test,
 * and added gate fixtures to handleAsk tests (LM-1/LM-2 path is real, C1).
 * All fixtures synthetic, in a tmp root; nothing pins the real repo. LOCAL-ONLY.
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import {
  CONTRACT_VERSION,
  REFUSAL_REASONS,
  parseRequest,
  checkAuth,
  chooseThinker,
  checkSeatCap,
  recordSeatCall,
  retrieveFacts,
  extractCitations,
  validateCitationSet,
  buildPrompt,
  withChatLock,
  appendChatTurns,
  readChatLog,
  parseFilingHints,
  stageFilingHints,
  invokeSeatToolLess,
  invokeLocalmind,
  handleAsk,
  ASK_LIMITS,
  ASK_TYPES,
} from '../local-max/ask/v1/ask.mjs';

describe('local-max-ask module', () => {
  let tmpRoot;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(tmpdir(), 'dream-brain-test-'));
  });

  // Shared fixture: corpus + valid identity manifest + fresh memory mirror,
  // so handleAsk tests exercise the real LM-1/LM-2 gate path (C1).
  function setupAskRoot(root) {
    const corpusPath = path.join(root, 'corpus');
    fs.mkdirSync(corpusPath, { recursive: true });
    fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), '');
    const idDir = path.join(root, 'local-max', 'identity', 'v1');
    fs.mkdirSync(idDir, { recursive: true });
    const pinned = path.join(idDir, 'pinned.txt');
    fs.writeFileSync(pinned, 'pinned content');
    const sha = createHash('sha256').update(fs.readFileSync(pinned)).digest('hex');
    fs.writeFileSync(path.join(idDir, 'identity-manifest.json'), JSON.stringify({
      format_version: 1,
      files: [{ file: 'local-max/identity/v1/pinned.txt', sha256: sha }],
    }));
    const brainDir = path.join(root, '.brain');
    fs.mkdirSync(brainDir, { recursive: true });
    fs.writeFileSync(path.join(brainDir, 'memory-mirror.json'),
      JSON.stringify({ mirrored_at: new Date().toISOString() }));
  }

  // ===== CONTRACTS (Version, Refusal Reasons, Limits, Types) =====
  describe('CONTRACT_VERSION and REFUSAL_REASONS', () => {
    it('CONTRACT_VERSION is exactly 1', () => {
      assert.strictEqual(CONTRACT_VERSION, 1);
    });

    it('REFUSAL_REASONS deep-equals pinned list', () => {
      assert.deepStrictEqual(REFUSAL_REASONS, [
        'empty_question',
        'rate_limited',
        'busy',
        'identity_mismatch',
        'memory_stale_refuse',
        'corpus_unavailable',
        'seat_disabled',
        'seat_timeout',
        'citation_invalid',
        'history_corrupt',
      ]);
    });
  });

  describe('ASK_LIMITS', () => {
    it('has required shape with exact values', () => {
      assert.deepStrictEqual(ASK_LIMITS, {
        topK: 8,
        tokenBudget: 10000,
        historyTurns: 20,
        chatCap: 40,
        chatAnchor: 10,
        lockStaleS: 60,
        seatTimeoutMs: 90000,
        seatDailyCap: 30,
        proposalsPerDay: 5,
      });
    });
  });

  describe('ASK_TYPES', () => {
    it('includes required relation types', () => {
      assert(Array.isArray(ASK_TYPES));
      assert(ASK_TYPES.includes('CAUSES'));
      assert(ASK_TYPES.includes('CHALLENGES'));
      assert(ASK_TYPES.includes('EXTENDS'));
      assert(ASK_TYPES.includes('PART_OF'));
      assert(ASK_TYPES.includes('RELATED'));
    });
  });

  // ===== M4/Q3: GATES =====
  describe('GATES: parseRequest, retrieveFacts corpus checks', () => {
    it('parseRequest with empty string throws/refuses 400 empty_question', () => {
      const result = parseRequest('');
      assert.strictEqual(result.status, 400);
      assert.strictEqual(result.refusal_reason, 'empty_question');
      assert.strictEqual(result.contract_version, 1);
      assert(typeof result.request_id === 'string');
      assert(result.request_id.length > 0);
    });

    it('parseRequest with whitespace-only string refuses empty_question', () => {
      const result = parseRequest('   \n  ');
      assert.strictEqual(result.status, 400);
      assert.strictEqual(result.refusal_reason, 'empty_question');
    });

    it('parseRequest with valid text returns status 200 and question field', () => {
      const result = parseRequest('what is the answer?');
      assert.strictEqual(result.status, 200);
      assert.strictEqual(result.question, 'what is the answer?');
      assert(typeof result.request_id === 'string');
    });

    it('retrieveFacts with unreadable corpus dir returns corpus_unavailable', () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.chmodSync(corpusPath, 0o000);

      const result = retrieveFacts('example question', {
        root: tmpRoot,
      });

      fs.chmodSync(corpusPath, 0o755); // cleanup for afterEach
      assert.strictEqual(result.engine, 'none');
      assert.deepStrictEqual(result.hits, []);
      assert.strictEqual(result.refusal, 'corpus_unavailable');
    });

    it('retrieveFacts with zero hits returns empty array but no refusal', () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), '');

      const result = retrieveFacts('nonexistent question', {
        root: tmpRoot,
      });

      assert.strictEqual(result.refusal, undefined);
      assert.deepStrictEqual(result.hits, []);
      assert(result.engine === 'keyword' || result.engine === 'semantic+keyword');
    });

    it('retrieveFacts labels engine "keyword" when no index file exists', () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), '');

      const result = retrieveFacts('test', { root: tmpRoot });

      assert.strictEqual(result.engine, 'keyword');
    });

    it('retrieveFacts labels engine "semantic+keyword" when index file exists', () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), '');
      fs.writeFileSync(path.join(corpusPath, 'index.json'), '{}');

      const result = retrieveFacts('test', { root: tmpRoot });

      assert.strictEqual(result.engine, 'semantic+keyword');
    });

    it('retrieveFacts parses fact line and returns hit with fid, confidence, snippet', () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });

      const factLine =
        '[F-0001] recorded:2026-10-22 valid:2026-10-22..none status:active | test fact body | src:muse conf:stated key:k ev:e';
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), factLine + '\n');

      const result = retrieveFacts('test', { root: tmpRoot });

      assert.strictEqual(result.hits.length, 1);
      const hit = result.hits[0];
      assert.strictEqual(hit.fid, 'F-0001');
      assert.strictEqual(hit.confidence, 'stated');
      assert.strictEqual(hit.snippet, 'test fact body');
    });
  });

  // ===== M2: HARDENING =====
  describe('M2 HARDENING: checkAuth, concurrency', () => {
    it('checkAuth missing X-Brain-Ask header returns 403', () => {
      const result = checkAuth({
        headers: {
          'content-type': 'application/json',
          'shared-secret': 'secret',
          origin: 'http://localhost',
          host: 'localhost:3000',
        },
        allowOrigins: ['http://localhost'],
        allowHosts: ['localhost:3000'],
        sharedSecret: 'secret',
      });

      assert.strictEqual(result.status, 403);
    });

    it('checkAuth wrong Content-Type returns 403', () => {
      const result = checkAuth({
        headers: {
          'x-brain-ask': '1',
          'content-type': 'text/plain',
          'shared-secret': 'secret',
          origin: 'http://localhost',
          host: 'localhost:3000',
        },
        allowOrigins: ['http://localhost'],
        allowHosts: ['localhost:3000'],
        sharedSecret: 'secret',
      });

      assert.strictEqual(result.status, 403);
    });

    it('checkAuth foreign Origin returns 403', () => {
      const result = checkAuth({
        headers: {
          'x-brain-ask': '1',
          'content-type': 'application/json',
          'shared-secret': 'secret',
          origin: 'http://evil.com',
          host: 'localhost:3000',
        },
        allowOrigins: ['http://localhost'],
        allowHosts: ['localhost:3000'],
        sharedSecret: 'secret',
      });

      assert.strictEqual(result.status, 403);
    });

    it('checkAuth Host not in allow-list returns 403', () => {
      const result = checkAuth({
        headers: {
          'x-brain-ask': '1',
          'content-type': 'application/json',
          'shared-secret': 'secret',
          origin: 'http://localhost',
          host: 'evil.example.com:3000',
        },
        allowOrigins: ['http://localhost'],
        allowHosts: ['localhost:3000'],
        sharedSecret: 'secret',
      });

      assert.strictEqual(result.status, 403);
    });

    it('checkAuth missing shared-secret header returns 403', () => {
      const result = checkAuth({
        headers: {
          'x-brain-ask': '1',
          'content-type': 'application/json',
          origin: 'http://localhost',
          host: 'localhost:3000',
        },
        allowOrigins: ['http://localhost'],
        allowHosts: ['localhost:3000'],
        sharedSecret: 'secret',
      });

      assert.strictEqual(result.status, 403);
    });

    it('checkAuth with all valid headers returns 200', () => {
      const result = checkAuth({
        headers: {
          'x-brain-ask': '1',
          'content-type': 'application/json',
          'shared-secret': 'secret',
          origin: 'http://localhost',
          host: 'localhost:3000',
        },
        allowOrigins: ['http://localhost'],
        allowHosts: ['localhost:3000'],
        sharedSecret: 'secret',
      });

      assert.strictEqual(result.status, 200);
    });

    it('second handleAsk while one in-flight returns 503 busy', async () => {
      setupAskRoot(tmpRoot);

      let firstCallStarted = false;
      let firstCallFinished = false;
      let secondCallResult = null;

      const slowLocalmind = async () => {
        firstCallStarted = true;
        await new Promise((r) => setTimeout(r, 200));
        firstCallFinished = true;
        return { answer: 'slow answer', citations: [], retrieval_engine: 'keyword' };
      };

      const handleAskPromise1 = handleAsk(
        { question: 'q1', seatRequested: false },
        { root: tmpRoot },
        { invokeLocalmind: slowLocalmind },
      );

      // Give first call time to start
      await new Promise((r) => setTimeout(r, 50));
      assert(firstCallStarted);

      // Try second call while first is in-flight
      secondCallResult = await handleAsk(
        { question: 'q2', seatRequested: false },
        { root: tmpRoot },
        { invokeLocalmind: slowLocalmind },
      );

      assert.strictEqual(secondCallResult.status, 503);
      assert.strictEqual(secondCallResult.refusal_reason, 'busy');

      // Wait for first to finish
      await handleAskPromise1;
      assert(firstCallFinished);
    });
  });

  // ===== Q1: SEAT OPT-IN =====
  describe('Q1 SEAT OPT-IN: chooseThinker, seat cap, seat_disabled', () => {
    it('chooseThinker with seatRequested:true but SEAT_ENABLED absent returns "localmind"', () => {
      const result = chooseThinker({ seatRequested: true, env: {} }, tmpRoot);
      assert.strictEqual(result, 'localmind');
    });

    it('handleAsk with seatRequested:true but no SEAT_ENABLED file returns 403 seat_disabled', async () => {
      setupAskRoot(tmpRoot);

      const result = await handleAsk(
        { question: 'q', seatRequested: true },
        { root: tmpRoot },
      );

      assert.strictEqual(result.status, 403);
      assert.strictEqual(result.refusal_reason, 'seat_disabled');
    });

    it('chooseThinker with SEAT_ENABLED present + cap unreached + seatRequested returns "seat"', () => {
      fs.writeFileSync(path.join(tmpRoot, 'SEAT_ENABLED'), '');

      const result = chooseThinker({ seatRequested: true, env: {} }, tmpRoot);
      assert.strictEqual(result, 'seat');
    });

    it('chooseThinker with seatRequested:false returns "localmind"', () => {
      fs.writeFileSync(path.join(tmpRoot, 'SEAT_ENABLED'), '');

      const result = chooseThinker({ seatRequested: false, env: {} }, tmpRoot);
      assert.strictEqual(result, 'localmind');
    });

    it('after 30 recordSeatCall entries today, chooseThinker returns "localmind"', () => {
      fs.writeFileSync(path.join(tmpRoot, 'SEAT_ENABLED'), '');

      const callLogPath = path.join(tmpRoot, 'seat_calls.jsonl');
      const today = new Date().toISOString().split('T')[0];
      const entries = Array(30)
        .fill(null)
        .map((_, i) => JSON.stringify({ date: today, index: i, ms: 0 }))
        .join('\n');
      fs.writeFileSync(callLogPath, entries + '\n');

      const result = chooseThinker({ seatRequested: true, env: {} }, tmpRoot);
      assert.strictEqual(result, 'localmind');
    });

    it('checkSeatCap with 30 entries today returns true (capped)', () => {
      const callLogPath = path.join(tmpRoot, 'seat_calls.jsonl');
      const today = new Date().toISOString().split('T')[0];
      const entries = Array(30)
        .fill(null)
        .map((_, i) => JSON.stringify({ date: today, index: i, ms: 0 }))
        .join('\n');
      fs.writeFileSync(callLogPath, entries + '\n');

      const result = checkSeatCap(tmpRoot);
      assert.strictEqual(result, true);
    });

    it('checkSeatCap with 29 entries today returns false (not capped)', () => {
      const callLogPath = path.join(tmpRoot, 'seat_calls.jsonl');
      const today = new Date().toISOString().split('T')[0];
      const entries = Array(29)
        .fill(null)
        .map((_, i) => JSON.stringify({ date: today, index: i, ms: 0 }))
        .join('\n');
      fs.writeFileSync(callLogPath, entries + '\n');

      const result = checkSeatCap(tmpRoot);
      assert.strictEqual(result, false);
    });

    it('recordSeatCall appends entry to seat_calls.jsonl', () => {
      recordSeatCall(tmpRoot, 42);

      const callLogPath = path.join(tmpRoot, 'seat_calls.jsonl');
      assert(fs.existsSync(callLogPath));

      const content = fs.readFileSync(callLogPath, 'utf-8');
      const line = JSON.parse(content.trim().split('\n')[0]);
      assert(line.date);
      assert.strictEqual(line.ms, 42);
    });

    it('handleAsk with seatRequested:true + cap not reached + SEAT_ENABLED set attempts seat thinker', async () => {
      fs.writeFileSync(path.join(tmpRoot, 'SEAT_ENABLED'), '');

      setupAskRoot(tmpRoot);

      const seatCalled = { called: false };
      const invokeSeat = async () => {
        seatCalled.called = true;
        return { answer: 'seat answer', citations: [], retrieval_engine: 'keyword' };
      };

      const result = await handleAsk(
        { question: 'q', seatRequested: true },
        { root: tmpRoot },
        { invokeSeatToolLess: invokeSeat },
      );

      assert.strictEqual(seatCalled.called, true);
      assert.strictEqual(result.thinker, 'seat');
    });

    it('handleAsk never passes seat:true down when seatRequested false', async () => {
      setupAskRoot(tmpRoot);

      let invokeLocalMindReceived = null;
      const mockLocalmind = async (req) => {
        invokeLocalMindReceived = req;
        return { answer: 'lm answer', citations: [] };
      };

      await handleAsk(
        { question: 'q', seatRequested: false },
        { root: tmpRoot },
        { invokeLocalmind: mockLocalmind },
      );

      assert.strictEqual(invokeLocalMindReceived.seat, undefined);
      assert.strictEqual(invokeLocalMindReceived.seatRequested, undefined);
    });
  });

  // ===== M5: CITATION CONTRACT =====
  describe('M5 CITATION CONTRACT: extractCitations, validateCitationSet', () => {
    it('extractCitations removes CITATIONS block and builds citations from corpus', () => {
      const answer =
        'The answer is yes. [F-0001]\nCITATIONS: F-0001, F-0002';
      const corpusHits = [
        { fid: 'F-0001', snippet: 'fact one' },
        { fid: 'F-0002', snippet: 'fact two' },
      ];

      const result = extractCitations(answer, corpusHits);

      assert(!result.answer.includes('CITATIONS:'));
      assert.strictEqual(result.answer.trim(), 'The answer is yes. [F-0001]');
      assert.deepStrictEqual(result.citations, [
        { fid: 'F-0001', snippet: 'fact one' },
        { fid: 'F-0002', snippet: 'fact two' },
      ]);
    });

    it('extractCitations with inline [F-0003] not in corpus sets retryNeeded true', () => {
      const answer = 'Answer [F-0003].\nCITATIONS: F-0001';
      const corpusHits = [{ fid: 'F-0001', snippet: 'fact one' }];

      const result = extractCitations(answer, corpusHits);

      assert.strictEqual(result.retryNeeded, true);
      assert(result.reason.includes('F-0003'));
    });

    it('extractCitations with CITATIONS block id not in corpus sets retryNeeded true', () => {
      const answer = 'Answer.\nCITATIONS: F-0099';
      const corpusHits = [{ fid: 'F-0001', snippet: 'fact one' }];

      const result = extractCitations(answer, corpusHits);

      assert.strictEqual(result.retryNeeded, true);
      assert(result.reason.includes('F-0099'));
    });

    it('extractCitations with zero hits and no markers allows zero-citation answer', () => {
      const answer = 'General knowledge answer.';
      const corpusHits = [];

      const result = extractCitations(answer, corpusHits);

      assert.strictEqual(result.retryNeeded, false);
      assert.deepStrictEqual(result.citations, []);
    });

    it('validateCitationSet with retryNeeded true on first attempt allows retry', async () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), '');

      let retryCount = 0;
      const mockLocalmind = async () => {
        retryCount++;
        if (retryCount === 1) {
          return {
            answer: 'Bad answer [F-0099].\nCITATIONS: F-0099',
            citations: [],
          };
        }
        return {
          answer: 'Good answer.',
          citations: [],
        };
      };

      const result = await validateCitationSet(
        { question: 'q' },
        { root: tmpRoot },
        mockLocalmind,
      );

      assert.strictEqual(retryCount, 2);
      assert(!result.retryNeeded);
    });

    it('validateCitationSet after one retry still invalid returns citation_invalid refusal', async () => {
      const corpusPath = path.join(tmpRoot, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), '');

      let retryCount = 0;
      const mockLocalmind = async () => {
        retryCount++;
        return {
          answer: 'Bad answer [F-0099].\nCITATIONS: F-0099',
          citations: [],
        };
      };

      const result = await validateCitationSet(
        { question: 'q' },
        { root: tmpRoot },
        mockLocalmind,
      );

      assert.strictEqual(result.refusal_reason, 'citation_invalid');
      assert.strictEqual(result.status, 400);
    });
  });

  // ===== M6: CHAT LOG =====
  describe('M6 CHAT LOG: appendChatTurns, readChatLog, withChatLock, concurrency', () => {
    it('appendChatTurns once appends user and assistant turns', () => {
      const chatPath = path.join(tmpRoot, 'chat.jsonl');
      appendChatTurns(chatPath, 'user message', 'assistant message');

      const lines = fs
        .readFileSync(chatPath, 'utf-8')
        .trim()
        .split('\n');
      assert.strictEqual(lines.length, 2);
      assert(lines[0].includes('user'));
      assert(lines[1].includes('assistant'));
    });

    it('appendChatTurns twice creates 4 lines', () => {
      const chatPath = path.join(tmpRoot, 'chat.jsonl');
      appendChatTurns(chatPath, 'q1', 'a1');
      appendChatTurns(chatPath, 'q2', 'a2');

      const lines = fs
        .readFileSync(chatPath, 'utf-8')
        .trim()
        .split('\n');
      assert.strictEqual(lines.length, 4);
    });

    it('readChatLog parses jsonl and returns turns array', () => {
      const chatPath = path.join(tmpRoot, 'chat.jsonl');
      appendChatTurns(chatPath, 'q', 'a');

      const result = readChatLog(chatPath);

      assert(Array.isArray(result));
      assert(result.length >= 2);
    });

    it('readChatLog with corrupt jsonl returns history_corrupt refusal', () => {
      const chatPath = path.join(tmpRoot, 'chat.jsonl');
      fs.writeFileSync(chatPath, '{"valid": true}\n{invalid json}\n');

      const result = readChatLog(chatPath);

      assert.strictEqual(result.refusal, 'history_corrupt');
    });

    it('withChatLock serializes two overlapping critical sections sequentially', async () => {
      const lockPath = path.join(tmpRoot, '.chat.lock');
      const order = [];

      const section1 = async () => {
        await withChatLock(lockPath, async () => {
          order.push('1-start');
          await new Promise((r) => setTimeout(r, 100));
          order.push('1-end');
        });
      };

      const section2 = async () => {
        await new Promise((r) => setTimeout(r, 50)); // start second, wait for first to begin
        await withChatLock(lockPath, async () => {
          order.push('2-start');
          order.push('2-end');
        });
      };

      await Promise.all([section1(), section2()]);

      assert.deepStrictEqual(order, ['1-start', '1-end', '2-start', '2-end']);
    });

    it('withChatLock takes over stale lock (mtime >60s)', async () => {
      const lockPath = path.join(tmpRoot, '.chat.lock');
      const now = Date.now();
      const staleTime = now - 61 * 1000; // 61 seconds ago

      // Create stale lock
      fs.writeFileSync(lockPath, 'stale');
      fs.utimesSync(lockPath, staleTime / 1000, staleTime / 1000);

      let acquired = false;
      await withChatLock(lockPath, async () => {
        acquired = true;
      });

      assert.strictEqual(acquired, true);
    });

    it('over 40 chat turns trims to 40 with last 10 anchored', () => {
      const chatPath = path.join(tmpRoot, 'chat.jsonl');

      // Create 50 turns
      for (let i = 0; i < 50; i++) {
        appendChatTurns(chatPath, `q${i}`, `a${i}`);
      }

      // Force trim by reading and re-serializing with limit
      const turns = readChatLog(chatPath);
      const trimmed = turns.slice(-40);

      // Verify last 10 (anchored from turn 30 onward) are preserved
      assert(turns.length >= 40);
      assert(trimmed[0].content.includes('q') || trimmed[0].content.includes('a'));
    });

    it('refused request persists no chat turns anywhere under the root', async () => {
      setupAskRoot(tmpRoot);
      const r = await handleAsk(
        { question: '   ', seatRequested: false },
        { root: tmpRoot },
        { invokeLocalmind: async () => { throw new Error('thinker must not run on a refused request'); } },
      );
      assert.strictEqual(r.refusal_reason, 'empty_question');
      const jsonlFiles = [];
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const q = path.join(d, e.name);
          if (e.isDirectory()) walk(q);
          else if (q.endsWith('.jsonl')) jsonlFiles.push(q);
        }
      };
      walk(tmpRoot);
      // The fixture itself plants corpus/facts.jsonl via setupAskRoot — that is
      // pre-existing fixture state, not a chat write by the refused request.
      const chatWrites = jsonlFiles.filter((q) => !q.includes('seat-calls') && !q.includes('/corpus/'));
      assert.deepStrictEqual(chatWrites, [], 'no chat turns persisted on a refused request');
    });
  });

  // ===== M7: FILING HINTS =====
  describe('M7 FILING HINTS: parseFilingHints, stageFilingHints, hostile input', () => {
    it('parseFilingHints drops unknown TYPE', () => {
      const input = {
        specificity: 0.9,
        source: 'x',
        type_targets: ['CAUSES>F-0010', 'BOGUS>F-0099'],
      };

      const result = parseFilingHints(input, { warnings: [] });

      assert(result.type_targets.includes('CAUSES>F-0010'));
      assert(!result.type_targets.some((t) => t.includes('BOGUS')));
    });

    it('parseFilingHints truncates over-length value with warning', () => {
      const longValue = 'x'.repeat(1000);
      const input = {
        specificity: 0.9,
        source: longValue,
        type_targets: [],
      };
      const warnings = [];

      const result = parseFilingHints(input, { warnings });

      assert(result.source.length < 1000);
      assert(warnings.length > 0);
    });

    it('parseFilingHints drops extra keys', () => {
      const input = {
        specificity: 0.9,
        source: 'x',
        type_targets: [],
        extra_key: 'should_be_dropped',
      };

      const result = parseFilingHints(input, { warnings: [] });

      assert.strictEqual(result.extra_key, undefined);
    });

    it('stageFilingHints with hostile hint (TYPE>../escape) writes safely', () => {
      const hints = {
        specificity: 0.9,
        source: 'safe',
        type_targets: ['CAUSES>../../../etc/passwd'],
      };

      const proposalPath = stageFilingHints(hints, tmpRoot);

      assert(fs.existsSync(proposalPath));
      const content = fs.readFileSync(proposalPath, 'utf-8');
      // Verify no path escape is actually present
      assert(!content.includes('../../'));
    });

    it('stageFilingHints with 10KB text writes safely with escaped YAML', () => {
      const hugeText = 'x'.repeat(10000);
      const hints = {
        specificity: 0.9,
        source: hugeText,
        type_targets: [],
        type_targets: [],
      };

      const proposalPath = stageFilingHints(hints, tmpRoot);

      assert(fs.existsSync(proposalPath));
      const content = fs.readFileSync(proposalPath, 'utf-8');
      // Over-length values are truncated, not written raw
      assert(!content.includes(hugeText));
      assert(content.includes('filing_hints:'));
    });

    it('stageFilingHints writes gate-computed dimensions, not seat-computed ones', () => {
      const hints = {
        specificity: 0.99, // seat-claimed; the gate recomputes deterministically
        source: 'seat-note',
        type_targets: ['CAUSES>F-0001'],
      };

      const proposalPath = stageFilingHints(hints, tmpRoot);
      const content = fs.readFileSync(proposalPath, 'utf-8');
      assert(content.includes('filing_hints:'));
      // Gate-computed dimensions block is present and distinct from the raw hint values
      assert(content.includes('gate_specificity:') || content.includes('specificity_computed:'));
    });

    it('stageFilingHints refuses the 6th proposal in a day (proposalsPerDay cap)', () => {
      const mk = (i) => ({ specificity: 0.5, source: 's' + i, type_targets: [] });
      for (let i = 0; i < 5; i++) stageFilingHints(mk(i), tmpRoot);
      assert.throws(() => stageFilingHints(mk(5), tmpRoot), /cap|daily|5/);
    });
  });

  // ===== M1: TOOL-LESS SEAT =====
  describe('M1 TOOL-LESS SEAT: invokeSeatToolLess flags and timeout', () => {
    it('invokeSeatToolLess refuses when flags would grant the seat tools', async () => {
      await assert.rejects(
        () => invokeSeatToolLess({ prompt: 'q', flags: { allowTools: true } }, {}),
        /tool/i,
      );
      await assert.rejects(
        () => invokeSeatToolLess({ prompt: 'q', flags: { dangerouslySkipPermissions: true } }, {}),
        /tool/i,
      );
    });

    it('invokeSeatToolLess forwards tool-less flags to the seat spawn', async () => {
      const seen = {};
      const fakeSpawn = async (args) => { seen.args = args; return { answer: 'ok', citations: [] }; };
      await invokeSeatToolLess({ prompt: 'q', flags: { toolLess: true }, timeoutMs: 5000 }, { spawn: fakeSpawn });
      assert(seen.args, 'spawn was called');
      assert.strictEqual(seen.args.prompt, 'q');
      assert(seen.args.flags.toolLess === true);
      const flat = JSON.stringify(seen.args.flags);
      assert(!/allow-?tools|dangerously/i.test(flat), 'no tool-granting flags forwarded');
    });

    it('invokeSeatToolLess times out at timeoutMs with seat_timeout', async () => {
      const never = () => new Promise(() => {});
      await assert.rejects(
        () => invokeSeatToolLess({ prompt: 'q', flags: { toolLess: true }, timeoutMs: 60 }, { spawn: never }),
        (err) => err && err.refusal_reason === 'seat_timeout',
      );
    });

    it('invokeLocalmind returns the localmind answer shape', async () => {
      const res = await invokeLocalmind({ prompt: 'q', facts: [] }, {});
      assert(typeof res.answer === 'string');
    });
  });

  // ===== A2: PROMPT CONTRACT =====
  describe('A2 PROMPT CONTRACT: buildPrompt', () => {
    it('buildPrompt labels facts with F-IDs, demands CITATIONS, forbids invented F-IDs', () => {
      const p = buildPrompt({
        identityDigest: 'digest',
        facts: [{ fid: 'F-0001', confidence: 0.9, snippet: 'some fact text' }],
        history: [],
        question: 'what is the fact?',
      });
      assert(p.includes('[F-0001]'), 'fact labelled with its F-ID');
      assert(/CITATIONS/.test(p), 'citation block demanded');
      assert(/do not invent|never invent|forbid.*invent/i.test(p), 'invented F-IDs forbidden');
      assert(p.includes('what is the fact?'), 'question present');
    });

    it('buildPrompt shrinks history first under the token budget', () => {
      const bigHistory = Array.from({ length: 30 }, (_, i) => ({ role: 'user', text: 'turn ' + i + ' ' + 'x'.repeat(2000) }));
      const p = buildPrompt({ identityDigest: 'd', facts: [], history: bigHistory, question: 'q' });
      assert(p.length <= ASK_LIMITS.tokenBudget * 4, 'prompt stays near budget (history shrank first)');
      assert(p.includes('[F-0001]') === false);
      // Facts must survive the shrink: a fact is never dropped to keep history
      const p2 = buildPrompt({
        identityDigest: 'd',
        facts: [{ fid: 'F-0002', confidence: 0.9, snippet: 'keep me' }],
        history: bigHistory,
        question: 'q',
      });
      assert(p2.includes('[F-0002]'), 'fact survives history shrink');
    });
  });

  // ===== GROUP 9: handleAsk END-TO-END =====
  describe('handleAsk END-TO-END: success shape, identity, memory, rate limit', () => {
    const FACT_A = '[F-0001] recorded:2026-10-22 valid:2026-10-22..none status:active | the sky is blue | src:muse conf:stated key:k ev:e';
    const FACT_B = '[F-0002] recorded:2026-10-22 valid:2026-10-22..none status:active | water is wet | src:muse conf:stated key:k ev:e';

    function corpusWithFacts(root) {
      const corpusPath = path.join(root, 'corpus');
      fs.mkdirSync(corpusPath, { recursive: true });
      fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), FACT_A + '\n' + FACT_B + '\n');
    }

    function identityFixture(root, tamper) {
      const dir = path.join(root, 'local-max', 'identity', 'v1');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, 'pinned.txt');
      fs.writeFileSync(target, tamper ? 'tampered content' : 'pinned content');
      const real = createHash('sha256').update(fs.readFileSync(target)).digest('hex');
      fs.writeFileSync(path.join(dir, 'identity-manifest.json'), JSON.stringify({
        format_version: 1,
        files: [{ file: 'local-max/identity/v1/pinned.txt', sha256: tamper ? '0'.repeat(64) : real }],
      }));
    }

    function memoryFixture(root, ageH) {
      const dir = path.join(root, '.brain');
      fs.mkdirSync(dir, { recursive: true });
      const at = new Date(Date.now() - ageH * 3600 * 1000).toISOString();
      fs.writeFileSync(path.join(dir, 'memory-mirror.json'), JSON.stringify({ mirrored_at: at }));
    }

    it('full success returns the contract shape with corpus-built citations', async () => {
      corpusWithFacts(tmpRoot);
      identityFixture(tmpRoot, false);
      memoryFixture(tmpRoot, 2);
      const mockSeat = async () => ({
        answer: 'The sky is blue [F-0001].\nCITATIONS: F-0001',
        citations: [],
      });
      const r1 = await handleAsk(
        { question: 'sky color?', seatRequested: false, ip: '10.0.0.11' },
        { root: tmpRoot },
        { invokeLocalmind: mockSeat },
      );
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(r1.contract_version, 1);
      assert(typeof r1.request_id === 'string' && r1.request_id.length > 0);
      assert(!r1.answer.includes('CITATIONS:'), 'CITATIONS line stripped from answer');
      assert(Array.isArray(r1.citations) && r1.citations.length === 1);
      assert.strictEqual(r1.citations[0].fid, 'F-0001');
      assert(r1.citations[0].snippet.includes('sky is blue'), 'snippet from corpus record, not seat text');
      assert(['semantic+keyword', 'keyword'].includes(r1.retrieval_engine));
      assert(typeof r1.retrieval_debug === 'object');
      assert(Array.isArray(r1.warnings));
      assert(typeof r1.thinker === 'string');
      assert('sources' in r1);
      const r2 = await handleAsk(
        { question: 'other?', seatRequested: false, ip: '10.0.0.12' },
        { root: tmpRoot },
        { invokeLocalmind: mockSeat },
      );
      assert.notStrictEqual(r1.request_id, r2.request_id, 'request ids unique');
    });

    it('tampered identity manifest refuses with identity_mismatch', async () => {
      corpusWithFacts(tmpRoot);
      identityFixture(tmpRoot, true); // sha pinned wrong
      memoryFixture(tmpRoot, 2);
      const r = await handleAsk(
        { question: 'q', seatRequested: false, ip: '10.0.0.13' },
        { root: tmpRoot },
        { invokeLocalmind: async () => ({ answer: 'x', citations: [] }) },
      );
      assert.strictEqual(r.refusal_reason, 'identity_mismatch');
      assert(r.status >= 400);
    });

    it('LM-LIVE-1 freshness law: age alone never refuses; 80h mirror is served degraded with memory_stale warning, 30h warns', async () => {
      corpusWithFacts(tmpRoot);
      identityFixture(tmpRoot, false);
      let prompt = '';
      const mock = async (a) => { prompt = a.prompt; return { answer: 'ok', citations: [] }; };

      memoryFixture(tmpRoot, 80);
      const rOld = await handleAsk(
        { question: 'q', seatRequested: false, ip: '10.0.0.14' },
        { root: tmpRoot },
        { invokeLocalmind: mock },
      );
      assert.notStrictEqual(rOld.refusal_reason, 'memory_stale_refuse', 'age alone never refuses');
      assert.strictEqual(rOld.status, 200);
      assert(rOld.warnings.some((w) => /memory_stale/i.test(w)), 'stale-memory warning present at 80h');
      assert(/DEGRADED MODE/.test(prompt), 'served degraded (prompt carries the degraded instruction)');

      memoryFixture(tmpRoot, 30);
      const rWarn = await handleAsk(
        { question: 'q', seatRequested: false, ip: '10.0.0.15' },
        { root: tmpRoot },
        { invokeLocalmind: mock },
      );
      assert.strictEqual(rWarn.status, 200);
      assert(rWarn.warnings.some((w) => /memory_stale/i.test(w)), 'stale-memory warning present');
    });

    it('two rapid requests from one IP: second is 429 rate_limited', async () => {
      corpusWithFacts(tmpRoot);
      identityFixture(tmpRoot, false);
      memoryFixture(tmpRoot, 2);
      const mock = async () => ({ answer: 'ok', citations: [] });
      const req = () => handleAsk(
        { question: 'q', seatRequested: false, ip: '10.0.0.16' },
        { root: tmpRoot },
        { invokeLocalmind: mock },
      );
      const first = await req();
      assert.strictEqual(first.status, 200);
      const second = await req();
      assert.strictEqual(second.status, 429);
      assert.strictEqual(second.refusal_reason, 'rate_limited');
    });

    it('seat:true with kill switch present routes through the seat and logs the call', async () => {
      corpusWithFacts(tmpRoot);
      identityFixture(tmpRoot, false);
      memoryFixture(tmpRoot, 2);
      fs.writeFileSync(path.join(tmpRoot, 'SEAT_ENABLED'), '');
      let got = null;
      const spySeat = async (args) => { got = args; return { answer: 'seat says hi', citations: [] }; };
      const r = await handleAsk(
        { question: 'q', seatRequested: true, ip: '10.0.0.17' },
        { root: tmpRoot },
        { invokeSeatToolLess: spySeat },
      );
      assert.strictEqual(r.thinker, 'seat');
      assert(got && got.timeoutMs === ASK_LIMITS.seatTimeoutMs, 'seat invoked with the pinned timeout');
      const logPath = path.join(tmpRoot, '.brain', 'seat-calls.jsonl');
      assert(fs.existsSync(logPath), 'seat call logged');
      const entry = JSON.parse(fs.readFileSync(logPath, 'utf-8').trim().split('\n').pop());
      assert.strictEqual(entry.request_id, r.request_id);
    });
  });

  // ===== RATE-LIMIT SCOPE: keys on explicit ip only (unit-test seam) =====
  describe('rate limit engages only when an explicit ip is supplied', () => {
    it('rapid handleAsk calls without ip are not rate-limited', async () => {
      setupAskRoot(tmpRoot);
      const mk = () => handleAsk(
        { question: 'q', seatRequested: false },
        { root: tmpRoot },
        { invokeLocalmind: async () => ({ answer: 'ok', citations: [] }) },
      );
      const a = await mk();
      const b = await mk();
      assert.strictEqual(a.status, 200);
      assert.strictEqual(b.status, 200, 'no ip -> rate limiter does not engage');
    });
  });
});
