import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForServer(baseUrl, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/api/msp/summary`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Backend at ${baseUrl} did not become ready`);
}

test('CORS on /api/msp/* allows local orb origins only and blocks foreign origins', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-cors-'));
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, 'state.json'),
      BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, 'changelog.jsonl')
    },
    stdio: 'ignore'
  });

  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  });

  await waitForServer(baseUrl);

  // Allowed preflight: 127.0.0.1:4173
  const pre1 = await fetch(`${baseUrl}/api/msp/answer`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://127.0.0.1:4173' }
  });
  assert.equal(pre1.status, 204);
  assert.equal(pre1.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');
  assert.match(pre1.headers.get('access-control-allow-methods') || '', /POST/);
  assert.equal(pre1.headers.get('vary'), 'Origin');

  // Allowed preflight: localhost:4173
  const pre2 = await fetch(`${baseUrl}/api/msp/graph`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:4173' }
  });
  assert.equal(pre2.status, 204);
  assert.equal(pre2.headers.get('access-control-allow-origin'), 'http://localhost:4173');

  // Foreign preflight: rejected 403, no ACAO
  const preBad = await fetch(`${baseUrl}/api/msp/graph`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example' }
  });
  assert.equal(preBad.status, 403);
  assert.equal(preBad.headers.get('access-control-allow-origin'), null);

  // Allowed GET echoes exact origin; foreign GET omits ACAO (never '*')
  for (const ep of ['/api/msp/graph', '/api/msp/summary', '/api/msp/questions']) {
    const ok = await fetch(`${baseUrl}${ep}`, { headers: { Origin: 'http://127.0.0.1:4173' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://127.0.0.1:4173');

    const bad = await fetch(`${baseUrl}${ep}`, { headers: { Origin: 'https://evil.example' } });
    assert.equal(bad.status, 200);
    assert.equal(bad.headers.get('access-control-allow-origin'), null);
  }
});

async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve()));
  });
}

test('one-command spin-up (scripts/dev-all.mjs --check --reset) serves new Orb + Backend + Legacy Portal, checks 404 privacy guard, and frees all ports', async (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-devall-'));
  t.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

  const backendPort = await getFreePort();
  const orbPort = await getFreePort();
  const legacyPortalPort = await getFreePort();

  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'dev-all.mjs'), '--check', '--reset'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...process.env,
        BACKEND_PORT: String(backendPort),
        ORB_PORT: String(orbPort),
        LEGACY_PORTAL_PORT: String(legacyPortalPort),
        BRAIN_SYNTHETIC_STATE_FILE: path.join(tmp, 'state.json'),
        BRAIN_SYNTHETIC_CHANGELOG_FILE: path.join(tmp, 'changelog.jsonl')
      }
    }
  );

  assert.equal(res.status, 0, `dev-all --check failed: ${res.stdout}\n${res.stderr}`);
  assert.match(res.stdout, /Second Brain local demo READY:/);
  assert.match(res.stdout, /Orb \(new\):.*HTTP 200, Living Brain/);
  assert.match(res.stdout, /Backend API:.*HTTP 200/);
  assert.match(res.stdout, /Portal \(legacy\):.*HTTP 200/);
  assert.match(res.stdout, /\/api\/knowledge-base\.json -> HTTP 404/);

  // Verify clean shutdown freed all three ports
  await assertPortFree(backendPort);
  await assertPortFree(orbPort);
  await assertPortFree(legacyPortalPort);
});

test('dev-all.mjs fails fast with clear build instruction when ui/orb/dist is missing', (t) => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'msp-missing-orb-'));
  t.after(() => { try { rmSync(tmp, { recursive: true, force: true }); } catch {} });

  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, 'scripts', 'dev-all.mjs'), '--check'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 5000,
      env: {
        ...process.env,
        ORB_DIST_DIR: path.join(tmp, 'nonexistent-dist')
      }
    }
  );

  assert.equal(res.status, 1);
  assert.match(res.stderr, /Living Brain orb build missing/i);
  assert.match(res.stderr, /cd ui\/orb && npm install && npm run build/);
});
