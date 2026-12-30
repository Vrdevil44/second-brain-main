import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

test('vercel.json display prep targets ui/orb/dist, sets security headers, and never exposes portal/knowledge-base.json', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8');
  const cfg = JSON.parse(raw);

  assert.equal(cfg.outputDirectory, 'ui/orb/dist');
  assert.match(cfg.buildCommand, /ui\/orb/);
  assert.doesNotMatch(raw, /knowledge-base|\.ts\.net|dream-brain/i);

  const headerMap = new Map((cfg.headers?.[0]?.headers || []).map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(headerMap.get('x-content-type-options'), 'nosniff');
  assert.equal(headerMap.get('x-frame-options'), 'DENY');
  assert.equal(headerMap.get('referrer-policy'), 'no-referrer');

  // Ensure ui/orb/dist never contains knowledge-base.json
  assert.equal(fs.existsSync(path.join(ROOT, 'ui', 'orb', 'dist', 'knowledge-base.json')), false);
});

test('display-mode static server (ui/orb/dist) serves orb index and blocks all knowledge-base.json paths', async (t) => {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(port), '--dir', path.join(ROOT, 'ui', 'orb', 'dist')],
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
  assert.equal(ready, true, 'display-mode server did not become ready');

  const home = await fetch(`${baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Living Brain/i);

  for (const blockedPath of ['/knowledge-base.json', '/portal/knowledge-base.json', '/../portal/knowledge-base.json']) {
    const r = await fetch(`${baseUrl}${blockedPath}`);
    assert.ok(r.status === 404 || r.status === 403, `expected 404/403 for ${blockedPath}, got ${r.status}`);
  }
});
