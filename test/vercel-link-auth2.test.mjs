/**
 * test/vercel-link-auth2.test.mjs
 *
 * Vercel live link, hardening addendum (Max's guard, written after
 * verifying the first auth build on 2026-10-26): the first gate
 * covered only the routes the portal uses most. The backend also
 * serves older routes that were safe ONLY because the backend was
 * tailnet-only: /api/brain (full brain payload), /api/ask and
 * /api/answer (the answer route WRITES user-confirmed inbox files),
 * /api/window GET+POST (the outward-window permission flag),
 * /api/gate-queue, /api/sync-status.json, /api/doorbell, /room.
 * A public Funnel door forwards every path, so before Funnel the
 * gate must cover EVERY route, not a list.
 *
 * Contract pinned here:
 * - When auth is enabled, every backend route except POST
 *   /api/auth (and OPTIONS preflights) requires a valid token.
 * - One exception: direct loopback callers with NO forwarded
 *   headers (the box's own local machinery calling the backend on
 *   127.0.0.1) keep working. Any request carrying X-Forwarded-For
 *   arrived through the Serve/Funnel proxy and is NEVER treated
 *   as local, even though its socket address is loopback.
 * - The portal's fetch wrapper attaches the bearer token to the
 *   additional portal-used gated paths: sync-status, window,
 *   gate-queue.
 * - Manifest version bumps again with matching hashes.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = path.join(ROOT, 'backend');
const read = (p) => fs.readFileSync(p, 'utf8');
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

describe('gate covers every route', () => {
  const src = read(path.join(BACKEND, 'server.mjs'));

  it('the additional legacy routes still exist (gated, not deleted)', () => {
    for (const marker of ['/api/brain', '/api/ask', '/api/answer', '/api/window', '/api/gate-queue', '/api/sync-status.json', '/api/doorbell']) {
      assert.ok(src.includes(marker), `route ${marker} still present`);
    }
  });

  it('a catch-all token gate runs beyond the live-route list', () => {
    const gateUses = (src.match(/requireAuth\(/g) || []).length;
    assert.ok(gateUses >= 4, `token gate invoked for the catch-all too (found ${gateUses} requireAuth uses incl. definition)`);
  });

  it('proxied requests are never treated as local: X-Forwarded-For is consulted', () => {
    assert.ok(/x-forwarded-for/i.test(src), 'server reads X-Forwarded-For when deciding local-direct');
    assert.ok(/127\.0\.0\.1|::1|loopback|isLocal/i.test(src), 'loopback local-direct concept present');
  });

  it('manifest bumped past 2026-10-26.3 with matching hashes', () => {
    const manifest = JSON.parse(read(path.join(BACKEND, 'backend-manifest.json')));
    assert.ok(manifest.version > '2026-10-26.3', `version bumped (got ${manifest.version})`);
    assert.equal(sha(path.join(BACKEND, 'server.mjs')), manifest.files['server.mjs'], 'server.mjs sha matches manifest');
    assert.equal(sha(path.join(BACKEND, 'portal-auth.mjs')), manifest.files['portal-auth.mjs'], 'portal-auth.mjs sha matches manifest');
  });
});

describe('portal wrapper covers the controls paths', () => {
  const app = read(path.join(ROOT, 'portal', 'app.js'));

  it('LIVE_GATED_PATHS includes sync-status, window and gate-queue', () => {
    const m = app.match(/LIVE_GATED_PATHS\s*=\s*\[([^\]]*)\]/);
    assert.ok(m, 'LIVE_GATED_PATHS literal found');
    for (const p of ['/sync-status.json', '/api/window', '/api/gate-queue']) {
      assert.ok(m[1].includes(p), `gated paths include ${p}`);
    }
  });
});
