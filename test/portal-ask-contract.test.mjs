/**
 * test/portal-ask-contract.test.mjs
 *
 * Wave D P0 — ask reachability (coordinator QA, written BEFORE the build;
 * the builder may not edit this file).
 *
 * The live audit of 2026-11-13 proved the public door's ask path dead: the
 * portal sends {question, quote} and the box handler demanded exactly
 * {question}, returning an UNLOGGED 400 that the portal renders as
 * "That question could not be sent. Try shorter words." These checks pin
 * the fixed contract (pure helpers in backend/portal-auth.mjs), the
 * device-token lifecycle that lets a remembered device re-mint a session
 * token, and the wiring in backend/server.mjs, portal/app.js and the
 * publish workflow (stable envelope salt).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  validateAskBody, validateAuthBody,
  issueToken, verifyToken, issueDeviceToken, verifyDeviceToken, hashPassword,
} from '../backend/portal-auth.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(join(root, 'backend', 'server.mjs'), 'utf8');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');
const workflow = readFileSync(join(root, '.github', 'workflows', 'publish-portal.yml'), 'utf8');

describe('validateAskBody — the portal contract', () => {
  it('accepts exactly {question} (the legacy shape)', () => {
    const r = validateAskBody({ question: 'what school did I go to?' });
    assert.equal(r.ok, true);
    assert.equal(r.question, 'what school did I go to?');
    assert.equal(r.quote, null);
  });
  it('accepts {question, quote: null} (what the god-thread bar sends with no quote)', () => {
    const r = validateAskBody({ question: 'hi', quote: null });
    assert.equal(r.ok, true);
    assert.equal(r.quote, null);
  });
  it('accepts a quote object and returns a fresh, fields-only copy', () => {
    const q = { question: 'what is my car?', answer: 'A 2018 Chrysler 300.' };
    const r = validateAskBody({ question: 'and its tyre size?', quote: q });
    assert.equal(r.ok, true);
    assert.deepEqual(r.quote, q);
    assert.notEqual(r.quote, q);
  });
  it('accepts quote {} and quote with empty strings', () => {
    assert.equal(validateAskBody({ question: 'x', quote: {} }).ok, true);
    assert.equal(validateAskBody({ question: 'x', quote: { question: '' } }).ok, true);
  });
  it('rejects extra keys, including __proto__', () => {
    assert.equal(validateAskBody({ question: 'x', extra: 1 }).ok, false);
    assert.equal(validateAskBody(JSON.parse('{"question":"x","__proto__":{}}')).ok, false);
  });
  it('rejects a non-object body and array/primitive quote', () => {
    assert.equal(validateAskBody(null).ok, false);
    assert.equal(validateAskBody(['question']).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: [] }).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: 'text' }).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: 42 }).ok, false);
  });
  it('rejects quote with foreign keys or null/non-string/oversize fields', () => {
    assert.equal(validateAskBody({ question: 'x', quote: { text: 'hi' } }).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: { question: null } }).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: { answer: 7 } }).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: { answer: 'a'.repeat(2001) } }).ok, false);
    assert.equal(validateAskBody({ question: 'x', quote: { answer: 'a'.repeat(2000) } }).ok, true);
  });
  it('rejects missing, non-string, empty and oversize questions', () => {
    assert.equal(validateAskBody({}).ok, false);
    assert.equal(validateAskBody({ question: 5 }).ok, false);
    assert.equal(validateAskBody({ question: '   ' }).ok, false);
    assert.equal(validateAskBody({ question: 'a'.repeat(2001) }).ok, false);
    assert.equal(validateAskBody({ question: 'a'.repeat(2000) }).ok, true);
  });
});

describe('validateAuthBody — password, optionally asking for a device token', () => {
  it('accepts exactly {password} (existing callers)', () => {
    const r = validateAuthBody({ password: 'pw' });
    assert.equal(r.ok, true);
    assert.equal(r.device, false);
  });
  it('accepts {password, device: true} and {password, device: false}', () => {
    assert.equal(validateAuthBody({ password: 'pw', device: true }).device, true);
    assert.equal(validateAuthBody({ password: 'pw', device: false }).device, false);
  });
  it('rejects a non-boolean device, extra keys, bad passwords', () => {
    assert.equal(validateAuthBody({ password: 'pw', device: 'true' }).ok, false);
    assert.equal(validateAuthBody({ password: 'pw', device: 1 }).ok, false);
    assert.equal(validateAuthBody({ password: 'pw', other: 1 }).ok, false);
    assert.equal(validateAuthBody({ device: true }).ok, false);
    assert.equal(validateAuthBody({ password: 'x'.repeat(201) }).ok, false);
  });
});

describe('device tokens — remembered devices re-mint session tokens', () => {
  const secret = 'test-secret';
  const verifier = hashPassword('correct horse');
  const now = 1_700_000_000_000;

  it('round-trips within its lifetime', () => {
    const tok = issueDeviceToken(secret, verifier, now);
    const v = verifyDeviceToken(tok, secret, verifier, now + 1000);
    assert.equal(v.ok, true);
    assert.ok(v.exp > now);
  });
  it('expires after 24h', () => {
    const tok = issueDeviceToken(secret, verifier, now);
    assert.equal(verifyDeviceToken(tok, secret, verifier, now + 24 * 3600 * 1000 + 1).ok, false);
  });
  it('a password rotation (new verifier) invalidates outstanding device tokens', () => {
    const tok = issueDeviceToken(secret, verifier, now);
    const rotated = hashPassword('a brand new password');
    assert.equal(verifyDeviceToken(tok, secret, rotated, now + 1000).ok, false);
  });
  it('cross-kind confusion fails both ways', () => {
    const device = issueDeviceToken(secret, verifier, now);
    const session = issueToken(secret, now);
    assert.equal(verifyToken(device, secret, now + 1000).ok, false, 'device token must not work as a session token');
    assert.equal(verifyDeviceToken(session, secret, verifier, now + 1000).ok, false, 'session token must not work as a device token');
    assert.equal(verifyToken(session, secret, now + 1000).ok, true, 'plain session tokens still verify');
  });
  it('tampering fails', () => {
    const tok = issueDeviceToken(secret, verifier, now);
    const bad = tok.slice(0, -2) + (tok.endsWith('aa') ? 'bb' : 'aa');
    assert.equal(verifyDeviceToken(bad, secret, verifier, now + 1000).ok, false);
    assert.equal(verifyDeviceToken('garbage', secret, verifier, now).ok, false);
    assert.equal(verifyDeviceToken('', secret, verifier, now).ok, false);
  });
});

describe('wiring — server, portal, workflow', () => {
  it('portalAsk uses the shared validator and logs bad_request rejections', () => {
    const start = server.indexOf('function portalAsk(req, res)');
    const body = server.slice(start, start + 6000);
    assert.ok(body.includes('validateAskBody'), 'portalAsk must validate via validateAskBody');
    assert.ok(/portalAskLog\([^)]*bad_request/.test(body), 'bad() must log bad_request via portalAskLog');
    assert.ok(!body.includes('body must be exactly {question}'), 'the exact-{question} rejection is gone');
  });
  it('portalAuth uses the shared validator (device flag possible)', () => {
    const start = server.indexOf('function portalAuth(req, res)');
    const body = server.slice(start, start + 6000);
    assert.ok(body.includes('validateAuthBody'), 'portalAuth must validate via validateAuthBody');
  });
  it('a device-exchange route is registered', () => {
    assert.ok(server.includes('"/api/auth/device"'), 'route path registered');
    assert.ok(server.includes('portalAuthDevice'), 'handler exists');
  });
  it('the portal exchanges a sealed device token after a remembered unlock', () => {
    assert.ok(app.includes('/api/auth/device'), 'portal calls the exchange route');
    assert.ok(app.includes('deviceToken'), 'portal handles the deviceToken field');
  });
  it('the portal-ask 200 reply carries the ask intent (P1)', () => {
    assert.ok(/intent:\s*r\.intent/.test(server), 'portalAsk 200 reply must include intent: r.intent');
  });
  it('publish uses the committed envelope salt for graph.json and guards it', () => {
    assert.ok(workflow.includes('envelope-salt.txt'), 'workflow reads the committed salt');
    const step = workflow.slice(workflow.indexOf('Encrypt published graph'), workflow.indexOf('Encrypt live heartbeat'));
    assert.ok(/encrypt-graph\.mjs site\/graph\.json site\/graph\.json\s+"?\$SALT"?/.test(step),
      'graph encrypt step passes the committed salt');
    assert.ok(/salt/.test(workflow.slice(workflow.indexOf('Encrypt published graph'))) &&
      /(test|assert|\[).*salt/i.test(workflow), 'a salt equality guard exists');
  });
});
