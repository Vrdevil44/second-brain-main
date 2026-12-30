/**
 * test/local-max-ask-a6.test.mjs
 *
 * A6 limiter semantics (Audit Fix Program 2026-10-26): the ask
 * rate window keys per client (X-Forwarded-For first hop, else
 * socket ip), a refusal before the answer stage does not consume
 * the caller's window, and busy / rate_limited refusals carry a
 * machine-readable retry_after_ms. Written by Max BEFORE the
 * build (QA separation); the builder may not edit this file.
 * Fixture shape follows the repointed suite's handleAsk harness.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { handleAsk, clientKeyOf } from '../local-max/ask/v1/ask.mjs';

let tmpRoot;
let testKey;
let testSeq = 0;
beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(tmpdir(), 'lm-a6-'));
  // lastByIp is module-global in the bundle: every test gets a fresh
  // client key so windows never bleed across tests (review catch).
  testKey = `dev-t${++testSeq}`;
});

const FACT_A = '[F-0001] recorded:2026-10-22 valid:2026-10-22..none status:active | the sky is blue | src:muse conf:stated key:k ev:e';
function corpusWithFacts(root) {
  const corpusPath = path.join(root, 'corpus');
  fs.mkdirSync(corpusPath, { recursive: true });
  fs.writeFileSync(path.join(corpusPath, 'facts.jsonl'), FACT_A + '\n');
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
function setup(tamper = false) {
  corpusWithFacts(tmpRoot);
  identityFixture(tmpRoot, tamper);
  memoryFixture(tmpRoot, 2);
}
const mockSeat = async () => ({ answer: 'The sky is blue [F-0001].\nCITATIONS: F-0001', citations: [] });
const ask = (over = {}) => handleAsk(
  { question: 'sky color?', seatRequested: false, clientKey: testKey, ...over },
  { root: tmpRoot },
  { invokeLocalmind: mockSeat },
);

describe('A6 client key derivation', () => {
  it('XFF first hop wins; ip is the fallback; neither is null', () => {
    assert.equal(clientKeyOf({ headers: { 'x-forwarded-for': '100.64.0.9' }, ip: '127.0.0.1' }), '100.64.0.9');
    assert.equal(clientKeyOf({ headers: { 'x-forwarded-for': '100.64.0.9, 127.0.0.1' }, ip: '127.0.0.1' }), '100.64.0.9');
    assert.equal(clientKeyOf({ headers: {}, ip: '127.0.0.1' }), '127.0.0.1');
    assert.equal(clientKeyOf({ headers: {}, ip: undefined }), null);
    assert.equal(clientKeyOf({ headers: { 'x-forwarded-for': '   ' }, ip: '127.0.0.1' }), '127.0.0.1',
      'a blank XFF falls back to ip');
    assert.equal(clientKeyOf({ headers: { 'x-forwarded-for': '100.64.0.9' }, ip: '203.0.113.7' }), '203.0.113.7',
      'XFF is honoured only behind a loopback proxy (the Serve case); a direct caller cannot spoof its key');
  });
});

describe('A6 windows and refunds', () => {
  it('windows are per client key, and a 429 carries the remaining window', async () => {
    setup();
    const r1 = await ask();
    assert.equal(r1.status, 200);
    const r2 = await ask({ clientKey: testKey + '-b' });
    assert.equal(r2.status, 200, 'a different device must not share the window');
    const r3 = await ask();
    assert.equal(r3.status, 429);
    assert.equal(r3.refusal_reason, 'rate_limited');
    assert.ok(typeof r3.retry_after_ms === 'number' && r3.retry_after_ms > 0 && r3.retry_after_ms <= 10000,
      `retry_after_ms within the window, got ${r3.retry_after_ms}`);
  });
  it('a seat_disabled refusal does not consume the window', async () => {
    setup();
    const r1 = await ask({ seatRequested: true });
    assert.equal(r1.refusal_reason, 'seat_disabled');
    const r2 = await ask();
    assert.equal(r2.status, 200, 'the refused request must leave the window untouched');
  });
  it('an identity refusal does not consume the window', async () => {
    setup(true);
    const r1 = await ask();
    assert.equal(r1.refusal_reason, 'identity_mismatch');
    identityFixture(tmpRoot, false);
    const r2 = await ask();
    assert.equal(r2.status, 200, 'after fixing identity, the same key asks immediately');
  });
});

describe('A6 busy signal', () => {
  it('busy carries retry_after_ms 5000 and leaves the caller window untouched', async () => {
    setup();
    let release;
    const gate = new Promise((res) => { release = res; });
    const slow = async () => { await gate; return { answer: 'The sky is blue [F-0001].\nCITATIONS: F-0001', citations: [] }; };
    const p1 = handleAsk({ question: 'sky color?', seatRequested: false, clientKey: testKey + '-slow' }, { root: tmpRoot }, { invokeLocalmind: slow });
    try {
      const r2 = await ask({ clientKey: testKey + '-other' });
      assert.equal(r2.status, 503);
      assert.equal(r2.refusal_reason, 'busy');
      assert.equal(r2.retry_after_ms, 5000);
    } finally {
      release();
    }
    const r1 = await p1;
    assert.equal(r1.status, 200);
    const r3 = await ask({ clientKey: testKey + '-other' });
    assert.equal(r3.status, 200, 'the busy-refused caller keeps its window');
  });
});
