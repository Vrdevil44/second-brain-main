/**
 * test/backend-versioning.test.mjs
 *
 * A7 (Audit Fix Program 2026-10-26): the box backend is versioned
 * in the repo — byte-exact canonical copies of the three source
 * files the service runs, a manifest whose hashes match them, the
 * systemd unit, and a deploy script with a drift-check mode.
 * Max's tests, written before the build (QA separation).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = path.join(ROOT, 'backend');
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

describe('A7 backend versioning', () => {
  it('the three canonical files exist and match the manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(BACKEND, 'backend-manifest.json'), 'utf8'));
    assert.ok(typeof manifest.version === 'string' && manifest.version.length > 0, 'manifest carries a version');
    for (const name of ['server.mjs', 'brain-room.html', 'localmind.sh']) {
      const p = path.join(BACKEND, name);
      assert.ok(fs.existsSync(p), `backend/${name} exists`);
      assert.equal(sha(p), manifest.files[name], `backend/${name} sha matches the manifest`);
    }
  });
  it('server.mjs parses and serves the known routes', () => {
    const p = path.join(BACKEND, 'server.mjs');
    const chk = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
    assert.equal(chk.status, 0, `node --check: ${chk.stderr || ''}`);
    const src = fs.readFileSync(p, 'utf8');
    for (const marker of ['/api/portal-ask', '/api/live-state', 'graph-history', 'sync-status']) {
      assert.ok(src.includes(marker), `server.mjs mentions ${marker}`);
    }
  });
  it('localmind.sh kept its executable bit in the repo copy', () => {
    const st = fs.statSync(path.join(BACKEND, 'localmind.sh'));
    assert.ok((st.mode & 0o111) !== 0, 'localmind.sh is executable');
  });
  it('the systemd unit points at the canonical server path', () => {
    const unit = fs.readFileSync(path.join(BACKEND, 'brain-backend.service'), 'utf8');
    assert.ok(unit.includes('ExecStart=/usr/bin/node /root/brain/backend/server.mjs'));
  });
  it('the deploy script verifies hashes and offers a check-only mode', () => {
    const p = path.join(ROOT, 'scripts', 'deploy-backend.sh');
    assert.ok(fs.existsSync(p), 'scripts/deploy-backend.sh exists');
    assert.ok((fs.statSync(p).mode & 0o111) !== 0, 'deploy script is executable');
    const src = fs.readFileSync(p, 'utf8');
    assert.ok(src.includes('sha256'), 'deploy verifies sha256');
    assert.ok(src.includes('--check'), 'deploy offers --check');
  });
  it('the README states source vs data and the rebuild scope', () => {
    const readme = fs.readFileSync(path.join(BACKEND, 'README.md'), 'utf8');
    assert.ok(/source/i.test(readme) && /data/i.test(readme), 'README separates source from data');
    assert.ok(readme.includes('backend-s3.patch') || readme.includes('superseded'), 'README names the patches superseded');
  });
});
