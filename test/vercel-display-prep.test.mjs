import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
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

// Owner direction 2026-12-29 19:43 MST: the original Second Brain 3D graph
// portal is the main experience; the simplified ui/orb is a theme reference
// only. The deploy bundle must therefore be portal/, never ui/orb/dist.
test('vercel.json deploy bundle is the original portal, sets security headers, and never exposes knowledge-base.json', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8');
  const cfg = JSON.parse(raw);

  assert.equal(cfg.outputDirectory, 'dist-portal');
  assert.match(cfg.buildCommand, /build-portal-dist/);
  assert.doesNotMatch(raw, /ui\/orb|knowledge-base|\.ts\.net|dream-brain/i);

  const headerMap = new Map((cfg.headers?.[0]?.headers || []).map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(headerMap.get('x-content-type-options'), 'nosniff');
  assert.equal(headerMap.get('x-frame-options'), 'DENY');
  assert.equal(headerMap.get('referrer-policy'), 'no-referrer');

  // Build the bundle exactly as Vercel would and inspect it.
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-portal-dist.mjs')], { cwd: ROOT, stdio: 'pipe' });
  const dist = path.join(ROOT, 'dist-portal');
  assert.equal(fs.existsSync(path.join(dist, 'knowledge-base.json')), false);
  assert.equal(fs.existsSync(path.join(dist, 'index.html')), true);
  assert.equal(fs.existsSync(path.join(dist, 'app.js')), true);
  assert.equal(fs.existsSync(path.join(dist, 'universe.js')), true);
  const graph = JSON.parse(fs.readFileSync(path.join(dist, 'graph.json'), 'utf8'));
  assert.equal(graph.demo, true, 'deploy graph must be the synthetic demo payload');
  assert.ok(graph.nodes.length > 0);
});

test('deploy bundle server (dist-portal) serves the original portal index and blocks all knowledge-base.json paths', async (t) => {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-portal-dist.mjs')], { cwd: ROOT, stdio: 'pipe' });
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(port), '--dir', path.join(ROOT, 'dist-portal')],
    { cwd: ROOT, stdio: 'ignore' }
  );

  t.after(() => { try { child.kill('SIGKILL'); } catch {} });

  const deadline = Date.now() + 4000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 60));
  }
  assert.equal(ready, true, 'deploy bundle server did not become ready');

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Second Brain/i);
  assert.match(html, /id="universe"/, 'original 3D graph container must be the main experience');

  for (const blockedPath of ['/knowledge-base.json', '/portal/knowledge-base.json', '/../portal/knowledge-base.json']) {
    const r = await fetch(`${baseUrl}${blockedPath}`);
    assert.ok(r.status === 404 || r.status === 403, `expected 404/403 for ${blockedPath}, got ${r.status}`);
  }
});
