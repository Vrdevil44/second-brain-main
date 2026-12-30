// local-max-handoff.test.mjs — LM-5a handoff protocol tests (node:test).
// Deterministic, no network, no box. Max-written (LM-1/2/3 precedent).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  HANDOFF_VERSION,
  HANDOFF_FILE,
  PROTOCOL_FILE,
  HONESTY_RULE_VERBATIM,
  ROUTING_CHANNELS,
  FRONT_BODY,
  BACKOFFICE_BODY,
  VOLATILE_MANIFEST_KEYS,
  buildHandoff,
  verifyHandoff,
  buildProtocolJson,
  generateProtocolMd,
  guardDest,
  sha256File,
  pinnedManifestDigest,
} from '../scripts/local-max-handoff.mjs';

const REPO = resolve(import.meta.dirname, '..');

function fixtureRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'lm5a-'));
  // Copy the real manifests so sha pinning verifies against genuine files.
  for (const [src, dest] of [
    ['local-max/identity/v1/identity-manifest.json', 'local-max/identity/v1/identity-manifest.json'],
    ['local-max/memory/v1/mirror-manifest.json', 'local-max/memory/v1/mirror-manifest.json'],
    ['local-max/runtime/v1/runtime-manifest.json', 'local-max/runtime/v1/runtime-manifest.json'],
  ]) {
    const d = resolve(dir, dest);
    cpSync(resolve(REPO, src), d);
  }
  return dir;
}

function builtRoot() {
  const dir = fixtureRoot();
  const r = buildHandoff({ root: dir });
  assert.equal(r.ok, true);
  return dir;
}

test('build writes handoff.json + HANDOFF-PROTOCOL.md, json parses', () => {
  const dir = builtRoot();
  const doc = JSON.parse(readFileSync(resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE), 'utf8'));
  assert.equal(doc.version, HANDOFF_VERSION);
  assert.equal(doc.front, FRONT_BODY);
  assert.equal(doc.back_office, BACKOFFICE_BODY);
  assert.ok(readFileSync(resolve(dir, 'local-max/handoff/v1', PROTOCOL_FILE), 'utf8').length > 500);
  rmSync(dir, { recursive: true, force: true });
});

test('verify passes on a fresh build', () => {
  const dir = builtRoot();
  const v = verifyHandoff({ root: dir });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.pass)));
  assert.ok(v.checks.length >= 20);
  rmSync(dir, { recursive: true, force: true });
});

test('routing table: exactly the 5 channels in order, first-match', () => {
  const dir = builtRoot();
  const doc = JSON.parse(readFileSync(resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE), 'utf8'));
  assert.deepEqual(doc.routing_rules.map((r) => r.channel), ROUTING_CHANNELS);
  assert.deepEqual(doc.routing_rules.map((r) => r.order), [1, 2, 3, 4, 5]);
  assert.ok(doc.routing_rules.every((r) => r.first_match === true));
  rmSync(dir, { recursive: true, force: true });
});

test('tampered routing rule owner → verify fails', () => {
  const dir = builtRoot();
  const p = resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE);
  const doc = JSON.parse(readFileSync(p, 'utf8'));
  doc.routing_rules[0].owner = 'datacenter-max';
  writeFileSync(p, JSON.stringify(doc, null, 2));
  const v = verifyHandoff({ root: dir });
  assert.equal(v.ok, false);
  assert.ok(v.checks.some((c) => c.check === 'routing:owners' && !c.pass));
  rmSync(dir, { recursive: true, force: true });
});

test('missing channel → verify fails', () => {
  const dir = builtRoot();
  const p = resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE);
  const doc = JSON.parse(readFileSync(p, 'utf8'));
  doc.routing_rules = doc.routing_rules.filter((r) => r.channel !== 'conflict');
  writeFileSync(p, JSON.stringify(doc, null, 2));
  const v = verifyHandoff({ root: dir });
  assert.equal(v.ok, false);
  rmSync(dir, { recursive: true, force: true });
});

test('manifest sha drift → verify fails with pin reason', () => {
  const dir = builtRoot();
  const mp = resolve(dir, 'local-max/runtime/v1/runtime-manifest.json');
  const doc = JSON.parse(readFileSync(mp, 'utf8'));
  doc.wake_schedule_min = 999; // semantic change, not volatile
  writeFileSync(mp, JSON.stringify(doc));
  const v = verifyHandoff({ root: dir });
  assert.equal(v.ok, false);
  const pin = v.checks.find((c) => c.check === 'pin:runtime');
  assert.ok(pin && !pin.pass && /drift/.test(pin.reason));
  rmSync(dir, { recursive: true, force: true });
});

test('volatile-only change (built_at bump) → verify still passes', () => {
  const dir = builtRoot();
  const mp = resolve(dir, 'local-max/runtime/v1/runtime-manifest.json');
  const doc = JSON.parse(readFileSync(mp, 'utf8'));
  doc.built_at = '2099-01-01T00:00:00.000Z';
  doc.wake_stats = { consecutive_errors: 7, sleep_until: '2099-01-02T00:00:00.000Z' };
  writeFileSync(mp, JSON.stringify(doc));
  const v = verifyHandoff({ root: dir });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.pass)));
  rmSync(dir, { recursive: true, force: true });
});

test('pinnedManifestDigest ignores declared volatile keys', () => {
  const dir = fixtureRoot();
  const mp = resolve(dir, 'local-max/runtime/v1/runtime-manifest.json');
  const before = pinnedManifestDigest(mp);
  const doc = JSON.parse(readFileSync(mp, 'utf8'));
  for (const k of VOLATILE_MANIFEST_KEYS) doc[k] = 'changed';
  writeFileSync(mp, JSON.stringify(doc));
  assert.equal(pinnedManifestDigest(mp), before);
  rmSync(dir, { recursive: true, force: true });
});

test('rule 4 carries the M1 active prohibition + explicit addressing', () => {
  const dir = builtRoot();
  const doc = JSON.parse(readFileSync(resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE), 'utf8'));
  const r4 = doc.routing_rules.find((r) => r.channel === 'both-awake');
  assert.match(r4.rule, /MUST NOT answer/);
  assert.match(r4.rule, /body-tag \+ timestamp/);
  assert.match(r4.exception, /datacenter-Max/);
  assert.match(r4.exception, /both of you/);
  rmSync(dir, { recursive: true, force: true });
});

test('escalation SLAs: ack 2h, resolution 24h, interactive 2h, re-escalate on breach', () => {
  const dir = builtRoot();
  const doc = JSON.parse(readFileSync(resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE), 'utf8'));
  assert.equal(doc.escalation.ack_sla_hours, 2);
  assert.equal(doc.escalation.resolution_sla_hours, 24);
  assert.equal(doc.escalation.interactive_sla_hours, 2);
  assert.match(doc.escalation.on_ack_breach, /re-escalate/);
  rmSync(dir, { recursive: true, force: true });
});

test('contradiction check enabled, fail-closed; chat-log policy cap 40 FIFO anchor 10', () => {
  const dir = builtRoot();
  const doc = JSON.parse(readFileSync(resolve(dir, 'local-max/handoff/v1', HANDOFF_FILE), 'utf8'));
  assert.equal(doc.contradiction_check.enabled, true);
  assert.equal(doc.contradiction_check.on_detect, 'fail_closed_both_bodies');
  assert.equal(doc.chat_log_policy.cap_turns, 40);
  assert.equal(doc.chat_log_policy.eviction, 'FIFO');
  assert.equal(doc.chat_log_policy.safety_anchor_turns, 10);
  assert.match(doc.chat_log_policy.on_corrupt, /refuse/);
  rmSync(dir, { recursive: true, force: true });
});

test('HANDOFF-PROTOCOL.md contains the honesty rule verbatim', () => {
  const dir = builtRoot();
  const md = readFileSync(resolve(dir, 'local-max/handoff/v1', PROTOCOL_FILE), 'utf8');
  assert.ok(md.includes(HONESTY_RULE_VERBATIM));
  rmSync(dir, { recursive: true, force: true });
});

test('guardDest refuses path escape', () => {
  assert.throws(() => guardDest('/tmp/x', '..', 'evil'), /escapes root/);
  assert.ok(guardDest('/tmp/x', 'local-max', 'handoff/v1').endsWith('local-max/handoff/v1'));
});

test('sha256File is stable and build is deterministic in content', () => {
  const a = fixtureRoot();
  const ra = buildHandoff({ root: a });
  // Rebuild with the same built_at → byte-identical json (determinism check
  // on the pinned core: strip built_at and compare).
  const da = JSON.parse(readFileSync(resolve(a, 'local-max/handoff/v1', HANDOFF_FILE), 'utf8'));
  delete da.built_at;
  const rb = buildProtocolJson({
    manifestShas: { identity: da.consumes.identity_manifest_digest, mirror: da.consumes.mirror_manifest_digest, runtime: da.consumes.runtime_manifest_digest },
    manifestVersions: { identity: da.required_identity_version, mirror: da.required_memory_version, runtime: da.required_runtime_version },
    builtAt: '2026-01-01T00:00:00.000Z',
  });
  delete rb.built_at;
  assert.equal(JSON.stringify(da), JSON.stringify(rb));
  assert.equal(ra.shas.handoff_json, sha256File(resolve(a, 'local-max/handoff/v1', HANDOFF_FILE)));
  rmSync(a, { recursive: true, force: true });
});

test('CLI brain local-max-handoff --json exits 0 with ok true', () => {
  const dir = fixtureRoot();
  const out = execFileSync('node', [resolve(REPO, 'scripts/brain.mjs'), 'local-max-handoff', '--json', `--root=${dir}`], { encoding: 'utf8' });
  const doc = JSON.parse(out);
  assert.equal(doc.ok, true);
  assert.equal(doc.command, 'local-max-handoff');
  rmSync(dir, { recursive: true, force: true });
});
