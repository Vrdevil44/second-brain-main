/**
 * test/portal-gate-flag.test.mjs
 *
 * Wave D gate-flag increment (owner decision 2026-11-13): the portal's
 * frontend unlock gate can be disabled for a fixing window via ONE config
 * flag (portal/config.js BRAIN_CONFIG.GATE_OFF), read by the publish
 * workflow. Default is locked; no security code is removed; the box
 * backend's token auth is a different layer and is untouched.
 * Written by the coordinator (QA) BEFORE the build; the builder may not
 * edit this file.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = readFileSync(join(root, 'portal', 'config.js'), 'utf8');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');
const workflow = readFileSync(join(root, '.github', 'workflows', 'publish-portal.yml'), 'utf8');

test('config.js carries the GATE_OFF flag in BRAIN_CONFIG (either state, exactly one declaration)', () => {
  const hits = config.match(/GATE_OFF:\s*(true|false)/g) || [];
  assert.equal(hits.length, 1, `expected exactly one GATE_OFF declaration, got ${hits.length}`);
});

test('publish workflow reads the flag from config.js before the copy/encrypt steps', () => {
  assert.match(workflow, /GATE_OFF/);
  const gateStep = workflow.search(/id:\s*gate/);
  assert.ok(gateStep > 0, 'a step with id: gate reads the flag');
  const encryptStep = workflow.indexOf('Encrypt published graph');
  assert.ok(encryptStep > gateStep, 'the gate is read before the encrypt steps run');
});

test('every payload-encrypting step is conditioned on the gate being locked', () => {
  for (const name of ['Encrypt published graph', 'Encrypt live heartbeat state', 'Build and encrypt Knowledge Base', 'Encrypt MFA blob']) {
    const at = workflow.indexOf(name);
    assert.ok(at > 0, `${name} step still exists`);
    const after = workflow.slice(at, at + 300);
    assert.match(after, /if:\s*steps\.gate\.outputs\.gate_off\s*!=\s*'true'/, `${name} must be skipped when GATE_OFF is true`);
  }
});

test('gate-off path still publishes a Knowledge Base (plain) and removes any stale mfa.json', () => {
  assert.match(workflow, /if:\s*steps\.gate\.outputs\.gate_off\s*==\s*'true'/);
  assert.match(workflow, /build-kb\.mjs/);
  assert.match(workflow, /rm -f site\/mfa\.json/);
});

test('app.js: liveAuthFail cannot lock the portal while GATE_OFF is on', () => {
  const at = app.indexOf('function liveAuthFail()');
  assert.ok(at > 0, 'liveAuthFail present');
  const body = app.slice(at, at + 500);
  assert.match(body, /GATE_OFF/);
  assert.match(body, /lockNow\(\)/);
});

test('no security code was deleted: envelope unlock, TOTP and remember-device survive', () => {
  for (const token of ['decryptEnvelope', 'unlockWithPassword', 'tryRememberedUnlock', 'encrypt-graph.mjs']) {
    assert.ok(app.includes(token) || existsSync(join(root, 'portal', token)), `${token} still present`);
  }
  assert.ok(existsSync(join(root, 'portal', 'encrypt-graph.mjs')), 'encrypt-graph.mjs still in the repo');
  assert.ok(existsSync(join(root, 'portal', 'encrypt-mfa.mjs')), 'encrypt-mfa.mjs still in the repo');
});

test('the box backend token gate stands; the window is a SEPARATE backend switch (DEFECT-0)', () => {
  // Original pin (gate-flag increment): the backend never reads the flag.
  // DEFECT-0 (owner correction 2026-11-13) supersedes the mechanism, not the
  // invariant: the backend token gate (requireAuth) is untouched, and the
  // backend never reads the FRONTEND flag (portal/config.js BRAIN_CONFIG).
  // The window is the backend's own env switch (BRAIN_GATE_OFF +
  // BRAIN_GATE_OFF_UNTIL, see windowOpen) — either switch alone closes the
  // door, and window tokens verify only while it is open (defect0-window).
  const server = readFileSync(join(root, 'backend', 'server.mjs'), 'utf8');
  assert.ok(server.includes('requireAuth'), 'backend requireAuth intact');
  assert.ok(!server.includes('BRAIN_CONFIG'), 'backend never reads the frontend flag');
  const all = server.match(/GATE_OFF/g) || [];
  const own = server.match(/BRAIN_GATE_OFF/g) || [];
  assert.equal(all.length, own.length, 'every GATE_OFF mention in the backend is its own BRAIN_GATE_OFF switch');
});
