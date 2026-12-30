#!/usr/bin/env node
// One-command local spin-up for Second Brain synthetic MSP demo:
//   - Living Brain Orb (new):  http://127.0.0.1:4173  (serves ui/orb/dist)
//   - Backend API:             http://127.0.0.1:3000  (serves /api/msp/*, synthetic only)
//   - Portal (legacy):         http://127.0.0.1:4174  (serves portal/)
//
// Startup health-checks all three plus the /api/knowledge-base.json 404 privacy guard.
// Fails fast with a clear build instruction if ui/orb/dist/index.html is missing.
//
// Usage:
//   npm run dev:all          (or: node scripts/dev-all.mjs)
//   npm run dev:reset        (resets .brain/synthetic-msp-* then starts all three)
//   node scripts/dev-all.mjs --reset-only
//   node scripts/dev-all.mjs --check   (boots all three, runs health check, exits 0)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetSyntheticState } from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const DO_RESET = args.has('--reset') || args.has('--reset-only');
const RESET_ONLY = args.has('--reset-only');
const CHECK_ONLY = args.has('--check');

const BACKEND_PORT = Number(process.env.BACKEND_PORT || 3000);
const ORB_PORT = Number(process.env.ORB_PORT || process.env.PORTAL_PORT || 4173);
const LEGACY_PORTAL_PORT = Number(process.env.LEGACY_PORTAL_PORT || 4174);
const ORB_DIST_DIR = process.env.ORB_DIST_DIR
  ? path.resolve(ROOT, process.env.ORB_DIST_DIR)
  : path.join(ROOT, 'ui', 'orb', 'dist');
const STATE_FILE = process.env.BRAIN_SYNTHETIC_STATE_FILE || path.join(ROOT, '.brain', 'synthetic-msp-state.json');
const CHANGELOG_FILE = process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE || path.join(ROOT, '.brain', 'synthetic-msp-changelog.jsonl');

if (DO_RESET) {
  const res = resetSyntheticState({ stateFile: STATE_FILE, changelogFile: CHANGELOG_FILE });
  console.log(`Reset synthetic working copy (cleared ${res.cleared.length} file(s)).`);
  if (RESET_ONLY) process.exit(0);
}

const orbIndex = path.join(ORB_DIST_DIR, 'index.html');
if (!existsSync(orbIndex)) {
  console.error(`Error: Living Brain orb build missing at ${orbIndex}.`);
  console.error('Build it first: cd ui/orb && npm install && npm run build');
  process.exit(1);
}

const orbOrigin = `http://127.0.0.1:${ORB_PORT}`;
const legacyOrigin = `http://127.0.0.1:${LEGACY_PORTAL_PORT}`;
const backendUrl = `http://127.0.0.1:${BACKEND_PORT}`;
const children = [];

function shutdown(code = 0) {
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch {}
  }
  setTimeout(() => {
    for (const c of children) {
      try { c.kill('SIGKILL'); } catch {}
    }
    process.exit(code);
  }, 150).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const backend = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.mjs')], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(BACKEND_PORT),
    PORTAL_ORIGINS: `${orbOrigin},http://localhost:${ORB_PORT},${legacyOrigin},http://localhost:${LEGACY_PORTAL_PORT}`,
    BRAIN_SYNTHETIC_STATE_FILE: STATE_FILE,
    BRAIN_SYNTHETIC_CHANGELOG_FILE: CHANGELOG_FILE
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
children.push(backend);

const orbServer = spawn(
  process.execPath,
  [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(ORB_PORT), '--dir', ORB_DIST_DIR],
  { cwd: ROOT, env: { ...process.env, PORT: String(ORB_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] }
);
children.push(orbServer);

const legacyPortal = spawn(
  process.execPath,
  [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(LEGACY_PORTAL_PORT), '--dir', path.join(ROOT, 'portal')],
  { cwd: ROOT, env: { ...process.env, PORT: String(LEGACY_PORTAL_PORT) }, stdio: ['ignore', 'pipe', 'pipe'] }
);
children.push(legacyPortal);

async function waitForOk(url, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return r;
    } catch {}
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

try {
  const orbRes = await waitForOk(`${orbOrigin}/`);
  const orbHtml = await orbRes.text();
  if (!/Living Brain/i.test(orbHtml)) {
    throw new Error(`Unexpected orb HTML at ${orbOrigin}/ (missing Living Brain marker)`);
  }

  const graphRes = await waitForOk(`${backendUrl}/api/msp/graph`);
  const graph = await graphRes.json();

  const legacyRes = await waitForOk(`${legacyOrigin}/`);

  const kbRes = await fetch(`${backendUrl}/api/knowledge-base.json`);
  if (kbRes.status !== 404) {
    throw new Error(`Expected /api/knowledge-base.json to return 404, got ${kbRes.status}`);
  }

  console.log('Second Brain local demo READY:');
  console.log(`  Orb (new):       ${orbOrigin} (HTTP ${orbRes.status}, Living Brain)`);
  console.log(`  Backend API:     ${backendUrl} (HTTP ${graphRes.status}, nodes=${graph.nodeCount}, fresh=${graph.summary.fresh}, stale=${graph.summary.stale})`);
  console.log(`  Portal (legacy): ${legacyOrigin} (HTTP ${legacyRes.status})`);
  console.log(`  Privacy:         /api/knowledge-base.json -> HTTP ${kbRes.status} (blocked)`);

  if (CHECK_ONLY) {
    shutdown(0);
  } else {
    console.log('Press Ctrl+C to stop all three servers.');
  }
} catch (err) {
  console.error(`dev-all health check failed: ${err.message}`);
  shutdown(1);
}
