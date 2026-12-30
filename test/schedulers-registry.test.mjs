/**
 * test/schedulers-registry.test.mjs
 *
 * A9 (Audit Fix Program 2026-10-26): one canonical scheduler
 * registry. ops/SCHEDULERS.md must name every recurring brain
 * job in every layer, and ops/crontab.txt must mirror the box's
 * real crontab entries. Max's guard (QA separation).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const registry = fs.readFileSync(path.join(ROOT, 'ops', 'SCHEDULERS.md'), 'utf8');
const crontab = fs.readFileSync(path.join(ROOT, 'ops', 'crontab.txt'), 'utf8');

describe('A9 scheduler registry', () => {
  it('the registry names every box crontab job', () => {
    for (const name of ['heartbeat.sh', 'tick.sh', 'rewire-lite.sh', 'mail-digest.sh', 'wake.mjs', 'boundary-probe']) {
      assert.ok(registry.includes(name), `registry names ${name}`);
      assert.ok(crontab.includes(name), `crontab.txt mirrors ${name}`);
    }
    assert.ok(crontab.includes('*/15 * * * * /root/brain/scripts/heartbeat.sh'), 'heartbeat line is verbatim');
  });
  it('the registry names every brain Muse cron and the backend service', () => {
    for (const id of ['brain-bridge-relay', 'core-build-driver', 'office-box-health', 'portal-sync', 'sync-watch',
      'brain-consciousness-tick', 'brain-rewire-lite', 'brain-rewire', 'brain-mail-digest', 'dream-brain-nightly',
      'local-max-mirror-refresh', 'pending-sweep', 'window-pull-daily', 'brain-backend']) {
      assert.ok(registry.includes(id), `registry names ${id}`);
    }
  });
  it('the mirror stagger is recorded (03:15, after the 02:15 consolidation)', () => {
    const at = registry.indexOf('local-max-mirror-refresh');
    assert.ok(at >= 0);
    assert.ok(registry.slice(at, at + 200).includes('03:15'), 'mirror refresh registered at 03:45');
  });
});
