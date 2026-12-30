#!/usr/bin/env node
// One-command local spin-up for Second Brain synthetic MSP demo:
// starts backend (127.0.0.1:3000) + portal (127.0.0.1:4173) together,
// verifies health + privacy guard (/api/knowledge-base.json -> 404),
// and handles clean Ctrl+C shutdown and --reset / --check flags.
//
// Usage:
//   npm run dev:all          (or: node scripts/dev-all.mjs)
//   npm run dev:reset        (resets .brain/synthetic-msp-* then starts both)
//   node scripts/dev-all.mjs --reset-only
//   node scripts/dev-all.mjs --check   (boots both, runs health check, exits 0)
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resetSyntheticState } from '../backend/msp-self-healing.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const DO_RESET = args.has('--reset') || args.has('--reset-only');
const RESET_ONLY = args.has('--reset-only');
const CHECK_ONLY = args.has('--check');

const BACKEND_PORT = Number(process.env.BACKEND_PORT || 3000);
const PORTAL_PORT = Number(process.env.PORTAL_PORT || 4173);
const STATE_FILE = process.env.BRAIN_SYNTHETIC_STATE_FILE || path.join(ROOT, '.brain', 'synthetic-msp-state.json');
const CHANGELOG_FILE = process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE || path.join(ROOT, '.brain', 'synthetic-msp-changelog.jsonl');

if (DO_RESET) {
  const res = resetSyntheticState({ stateFile: STATE_FILE, changelogFile: CHANGELOG_FILE });
  console.log(`Reset synthetic working copy (cleared ${res.cleared.length} file(s)).`);
  if (RESET_ONLY) process.exit(0);
}

const portalOrigin = `http://127.0.0.1:${PORTAL_PORT}`;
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
    PORTAL_ORIGINS: `${portalOrigin},http://localhost:${PORTAL_PORT}`,
    BRAIN_SYNTHETIC_STATE_FILE: STATE_FILE,
    BRAIN_SYNTHETIC_CHANGELOG_FILE: CHANGELOG_FILE
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
children.push(backend);

const portal = spawn(process.execPath, [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(PORTAL_PORT)], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORTAL_PORT) },
  stdio: ['ignore', 'pipe', 'pipe']
});
children.push(portal);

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
  const sumRes = await waitForOk(`${backendUrl}/api/msp/summary`);
  const summary = await sumRes.json();
  const portalRes = await waitForOk(`${portalOrigin}/`);
  const kbRes = await fetch(`${backendUrl}/api/knowledge-base.json`);
  if (kbRes.status !== 404) {
    throw new Error(`Expected /api/knowledge-base.json to return 404, got ${kbRes.status}`);
  }
  console.log(`Second Brain local demo READY:`);
  console.log(`  Portal:  ${portalOrigin} (HTTP ${portalRes.status})`);
  console.log(`  Backend: ${backendUrl} (HTTP ${sumRes.status}, records=${summary.totalRecords}, fresh=${summary.fresh}, stale=${summary.stale})`);
  console.log(`  Privacy: /api/knowledge-base.json -> HTTP ${kbRes.status} (blocked)`);
  if (CHECK_ONLY) {
    shutdown(0);
  } else {
    console.log('Press Ctrl+C to stop both servers.');
  }
} catch (err) {
  console.error(`dev-all health check failed: ${err.message}`);
  shutdown(1);
}
