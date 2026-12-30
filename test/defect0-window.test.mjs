/**
 * test/defect0-window.test.mjs
 *
 * Wave D DEFECT-0 (owner correction 2026-11-13): the gate-off window must be
 * FULLY live in a normal browser — a window visitor mints a short-lived
 * window token, exchanges it through the untouched remember-device path,
 * and asks for real. Window tokens are a distinct kind: they verify ONLY
 * while the window is open, so the restore kills them by construction.
 * Written by the coordinator (QA) BEFORE the build; the builder may not
 * edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueDeviceToken, issueWindowToken, verifyDeviceToken } from '../backend/portal-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = readFileSync(path.join(ROOT, 'backend', 'server.mjs'), 'utf8');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const VITALS = readFileSync(path.join(ROOT, 'portal', 'vitals.js'), 'utf8');

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, `slice markers present: ${begin}`);
  return src.slice(a, b);
}

// ---- token behaviour (portal-auth, pure) -----------------------------------
const SECRET = 'test-secret-for-window-qa';
const VERIFIER = { hash: 'a'.repeat(64) };
const NOW = 1_700_000_000_000;

test('a window token verifies only while the window is open', () => {
  assert.equal(typeof issueWindowToken, 'function', 'issueWindowToken exists');
  const tok = issueWindowToken(SECRET, VERIFIER, NOW);
  assert.equal(verifyDeviceToken(tok, SECRET, VERIFIER, NOW).ok, false,
    'locked path (no windowOpen) rejects a window token');
  assert.equal(verifyDeviceToken(tok, SECRET, VERIFIER, NOW, { windowOpen: false }).ok, false);
  assert.equal(verifyDeviceToken(tok, SECRET, VERIFIER, NOW, { windowOpen: true }).ok, true,
    'open window accepts it');
});

test('window tokens are short-lived (about 2 hours, never a day)', () => {
  const tok = issueWindowToken(SECRET, VERIFIER, NOW);
  const r = verifyDeviceToken(tok, SECRET, VERIFIER, NOW, { windowOpen: true });
  assert.ok(r.ok && r.exp - NOW > 30 * 60 * 1000 && r.exp - NOW <= 2 * 60 * 60 * 1000 + 1000,
    `window TTL is ~2h (got ${Math.round((r.exp - NOW) / 60000)} min)`);
  assert.equal(verifyDeviceToken(tok, SECRET, VERIFIER, NOW + 3 * 60 * 60 * 1000, { windowOpen: true }).ok, false,
    'expired after 3 hours even with the window open');
});

test('device tokens are unaffected by the window flag either way', () => {
  const dev = issueDeviceToken(SECRET, VERIFIER, NOW);
  assert.equal(verifyDeviceToken(dev, SECRET, VERIFIER, NOW).ok, true);
  assert.equal(verifyDeviceToken(dev, SECRET, VERIFIER, NOW, { windowOpen: true }).ok, true);
  assert.equal(verifyDeviceToken(dev, SECRET, VERIFIER, NOW, { windowOpen: false }).ok, true);
});

test('window tokens stay bound to the verifier and the secret', () => {
  const tok = issueWindowToken(SECRET, VERIFIER, NOW);
  assert.equal(verifyDeviceToken(tok, SECRET, { hash: 'b'.repeat(64) }, NOW, { windowOpen: true }).ok, false);
  assert.equal(verifyDeviceToken(tok, 'other-secret', VERIFIER, NOW, { windowOpen: true }).ok, false);
});

// ---- backend route (source pins) -------------------------------------------
test('the mint route is dispatched only while the window is open', () => {
  assert.ok(/path === "\/api\/window-session" && windowOpen\(\)/.test(SERVER)
    || /path === '\/api\/window-session' && windowOpen\(\)/.test(SERVER),
    'dispatch is conditional on windowOpen() so a closed window falls through to the gate');
  assert.ok(/function windowOpen\(\)/.test(SERVER), 'windowOpen exists');
  const wo = sliceOf(SERVER, 'function windowOpen()', 'function portalWindowSession');
  assert.ok(wo.includes('BRAIN_GATE_OFF') && wo.includes('BRAIN_GATE_OFF_UNTIL'),
    'windowOpen consults the flag AND the dead-man date');
});

test('the mint handler follows the auth-route discipline and throttles', () => {
  const h = sliceOf(SERVER, 'function portalWindowSession(', 'function portalReply');
  assert.ok(h.includes('PORTAL_ORIGINS'), 'origin allowlist');
  assert.ok(h.includes('issueWindowToken'), 'mints the window kind, not a device token');
  assert.ok(/x-forwarded-for/i.test(h), 'throttle keys on the forwarded client IP');
  assert.ok(/429/.test(h), 'throttle can refuse');
  assert.ok(!/console\.log\([^)]*token/.test(h) && !/log\([^)]*device_token/.test(h), 'no token material in logs');
});

test('the device exchange passes the window state into verification', () => {
  const h = sliceOf(SERVER, 'function portalAuthDevice(', 'function portalReply');
  assert.ok(/verifyDeviceToken\([^)]*windowOpen/.test(h), 'exchange verifies with windowOpen');
});

// ---- portal wiring (source pins) -------------------------------------------
test('the portal mints into the existing device flow, gate-off builds only', () => {
  assert.ok(/function windowSession\(/.test(APP) || /windowSession = function/.test(APP)
    || /const windowSession/.test(APP) || /windowSession = async/.test(APP), 'windowSession exists');
  const at = APP.indexOf('windowSession');
  const body = APP.slice(at, at + 1600);
  assert.ok(body.includes('GATE_OFF'), 'windowSession is gated on the gate-off build');
  assert.ok(body.includes('/api/window-session'), 'it calls the mint route');
  assert.ok(body.includes('portalDeviceToken'), 'the token lands in the memory-only device slot');
  assert.ok(body.includes('exchangeDeviceToken'), 'the untouched exchange takes it from there');
  assert.ok(!/localStorage\.setItem\([^)]*device/i.test(body), 'window tokens are never persisted');
});

test('state truth: gate-off blocks asking only when tokenless', () => {
  const askState = sliceOf(APP, 'askBar.askState = function', '// One way to compute the ask state');
  assert.ok(/gateOff && !s\.hasToken/.test(askState), 'askState gateoff line requires tokenless');
  const sleep = sliceOf(VITALS, 'function applySleep', 'var syncText');
  assert.ok(/gateOff/.test(sleep) && /hasToken/.test(sleep), 'applySleep exemption is the tokenless condition');
});

test('a dead session in the window re-mints instead of stranding the bar', () => {
  const fail = sliceOf(APP, 'function liveAuthFail()', 'async function clearSealedDeviceToken()');
  assert.ok(fail.includes('windowSession'), 'liveAuthFail gate-off branch re-mints');
});
