/**
 * test/self-watch-surfaces.test.mjs
 *
 * Phase 4 (g4) — the surface half of the self-watch repair
 * (coordinator QA, written BEFORE the build; the builder may not
 * edit this file).
 *
 * T4.2: the Phase D health.learn block ("What the brain does not
 * know yet") never renders because its artefact never lands: the
 * box heartbeat runs scripts/health-learn.mjs inside the offline
 * twin clone, which has never carried the script (the offline
 * branch forked 2026-10-13, before Phase D), so every beat logs
 * MODULE_NOT_FOUND and .brain/health-learn.json exists in neither
 * candidate path the backend reads. These pins hold the repair's
 * shape: the backend keeps reading the artefact from its designed
 * candidate paths (consolidate first), and the supervisor's box
 * visit is what lands it there (see test/self-watch.test.mjs).
 *
 * T4.6: the box watchdog's WSL-side presence file
 * (/root/brain/runtime/watchdog-*) has been absent for 200+
 * consecutive re-probes, although the Windows watchdog itself runs
 * (C:\brain-office\watchdog.log stays fresh). The box heartbeat —
 * the box's own 15-minute scheduling machinery, deployed from
 * ops/box/scripts/heartbeat.sh — must mirror the watchdog's state
 * into /root/brain/runtime/watchdog-status.json, proven from the
 * real watchdog log, so the re-probe finds an honest file.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(join(root, 'backend', 'server.mjs'), 'utf8');
const heartbeat = readFileSync(join(root, 'ops', 'box', 'scripts', 'heartbeat.sh'), 'utf8');

describe('T4.2: the backend learn-artefact read path stays as designed', () => {
  it('HEALTH_LEARN_FILES lists the consolidate artefact first, the twin repo second', () => {
    const m = /const HEALTH_LEARN_FILES = \[([^\]]*)\]/.exec(server);
    assert.ok(m, 'backend/server.mjs must declare HEALTH_LEARN_FILES');
    const entries = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    assert.deepEqual(entries, [
      '/root/brain/consolidate/.brain/health-learn.json',
      '/root/brain/repo/.brain/health-learn.json',
    ]);
  });

  it('the composed health still carries the learn block builder', () => {
    assert.ok(server.includes('buildLearnBlock(readHealthLearnRaw())'), 'readHealth composes health.learn from the artefact');
  });
});

describe('T4.6: the box heartbeat mirrors the watchdog state into the runtime dir', () => {
  it('heartbeat.sh writes watchdog-status.json under /root/brain/runtime', () => {
    assert.ok(heartbeat.includes('/root/brain/runtime/watchdog-status.json'), 'status file path named');
  });

  it('the mirror is proven from the real Windows watchdog log, not self-certified', () => {
    assert.ok(heartbeat.includes('/mnt/c/brain-office/watchdog.log'), 'mirror reads the watchdog log');
  });

  it('the mirror is best-effort and can never fail the beat', () => {
    const i = heartbeat.indexOf('watchdog-status.json');
    assert.ok(i > 0, 'watchdog mirror step exists');
    const step = heartbeat.slice(Math.max(0, i - 600), i + 200);
    assert.ok(step.includes('|| true') || step.includes('non-fatal') || step.includes('best-effort'),
      'watchdog mirror step is guarded best-effort like the other staging steps');
  });
});
