#!/usr/bin/env node
// One-command local spin-up & watchdog supervisor for Second Brain synthetic MSP demo:
//   - Second Brain Portal (MAIN): http://127.0.0.1:4173  (serves portal/, synthetic graph.json)
//   - Backend API:                http://127.0.0.1:3000  (serves /api/msp/*, synthetic only)
//   - Orb (secondary / theme):    http://127.0.0.1:4174  (serves ui/orb/dist, reference only)
//
// Features:
//   - Pre-flight port-in-use checks with clear error messages (never hangs or hijacks stale ports)
//   - Drains child stdout/stderr into gitignored .brain/dev-all.log (prevents pipe-buffer stall & silent deaths)
//   - Restart-on-crash watchdog with backoff & post-recovery health verification
//   - Startup health checks all three + graph.json on 4173 + /api/msp/health + graph/summary reconciliation
//   - Privacy guard verified on EVERY port: knowledge-base.json -> HTTP 404 on 4173, 3000, and 4174
//   - Graceful shutdown on SIGINT/SIGTERM freeing all ports cleanly
//
// Usage:
//   npm run dev:all          (or: node scripts/dev-all.mjs)
//   npm run dev:reset        (resets .brain/synthetic-msp-* then starts all three)
//   node scripts/dev-all.mjs --reset-only
//   node scripts/dev-all.mjs --check   (boots all three, runs health check, exits 0)
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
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
const ORB_PORT = Number(process.env.ORB_PORT || process.env.LEGACY_PORTAL_PORT || 4174);
const PORTAL_DIR = process.env.PORTAL_DIR
  ? path.resolve(ROOT, process.env.PORTAL_DIR)
  : path.join(ROOT, 'portal');
const ORB_DIST_DIR = process.env.ORB_DIST_DIR
  ? path.resolve(ROOT, process.env.ORB_DIST_DIR)
  : path.join(ROOT, 'ui', 'orb', 'dist');
const STATE_FILE = process.env.BRAIN_SYNTHETIC_STATE_FILE || path.join(ROOT, '.brain', 'synthetic-msp-state.json');
const CHANGELOG_FILE = process.env.BRAIN_SYNTHETIC_CHANGELOG_FILE || path.join(ROOT, '.brain', 'synthetic-msp-changelog.jsonl');
const LOG_FILE = process.env.DEV_ALL_LOG_FILE || path.join(ROOT, '.brain', 'dev-all.log');
const PID_FILE = process.env.DEV_ALL_PID_FILE || path.join(ROOT, '.brain', 'dev-all-pids.json');
const WATCHDOG_INTERVAL_MS = Math.max(1000, Number(process.env.DEV_ALL_WATCHDOG_MS || 15000));

function ensureDir(filePath) {
  mkdirSync(path.dirname(filePath), { recursive: true });
}

function logLine(source, message) {
  const line = `[${new Date().toISOString()}] [${source}] ${String(message).replace(/\r?\n$/, '')}`;
  try {
    ensureDir(LOG_FILE);
    appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {}
  return line;
}

function attachStreamLogger(stream, label) {
  if (!stream) return;
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.trim()) logLine(label, line);
    }
  });
  stream.on('end', () => {
    if (buf.trim()) logLine(label, buf.trim());
    buf = '';
  });
}

function checkPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', (err) => resolve({ free: false, code: err?.code || 'ERR' }));
    srv.listen(port, host, () => {
      srv.close(() => resolve({ free: true, code: null }));
    });
  });
}

if (DO_RESET) {
  const res = resetSyntheticState({ stateFile: STATE_FILE, changelogFile: CHANGELOG_FILE });
  console.log(`Reset synthetic working copy (cleared ${res.cleared.length} file(s)).`);
  if (RESET_ONLY) process.exit(0);
}

const portalIndex = path.join(PORTAL_DIR, 'index.html');
if (!existsSync(portalIndex)) {
  console.error(`Error: Second Brain portal missing at ${portalIndex}.`);
  process.exit(1);
}

const orbIndex = path.join(ORB_DIST_DIR, 'index.html');
if (!existsSync(orbIndex)) {
  console.error(`Error: Secondary orb build missing at ${orbIndex}.`);
  console.error('Build it first: cd ui/orb && npm install && npm run build');
  process.exit(1);
}

const portalOrigin = `http://127.0.0.1:${PORTAL_PORT}`;
const orbOrigin = `http://127.0.0.1:${ORB_PORT}`;
const backendUrl = `http://127.0.0.1:${BACKEND_PORT}`;

// Pre-flight port-in-use check so startup never silently attaches to stale servers
const portSpecs = [
  { name: 'backend', port: BACKEND_PORT, envHint: 'BACKEND_PORT' },
  { name: 'portal', port: PORTAL_PORT, envHint: 'PORTAL_PORT' },
  { name: 'orb', port: ORB_PORT, envHint: 'ORB_PORT' }
];
for (const spec of portSpecs) {
  const probe = await checkPortFree(spec.port);
  if (!probe.free) {
    const msg = `Error: port ${spec.port} (${spec.name}) is already in use on 127.0.0.1 (${probe.code}). Stop the existing process or override ${spec.envHint}.`;
    logLine('dev-all', msg);
    console.error(msg);
    process.exit(1);
  }
}

const services = {
  backend: {
    name: 'backend',
    cmd: process.execPath,
    cmdArgs: [path.join(ROOT, 'backend', 'server.mjs')],
    env: {
      ...process.env,
      PORT: String(BACKEND_PORT),
      PORTAL_ORIGINS: `${portalOrigin},http://localhost:${PORTAL_PORT},${orbOrigin},http://localhost:${ORB_PORT}`,
      BRAIN_SYNTHETIC_STATE_FILE: STATE_FILE,
      BRAIN_SYNTHETIC_CHANGELOG_FILE: CHANGELOG_FILE
    },
    healthUrl: `${backendUrl}/api/msp/health`,
    child: null,
    restarts: 0,
    startedAt: 0,
    restartTimer: null
  },
  portal: {
    name: 'portal',
    cmd: process.execPath,
    cmdArgs: [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(PORTAL_PORT), '--dir', PORTAL_DIR],
    env: { ...process.env, PORT: String(PORTAL_PORT) },
    healthUrl: `${portalOrigin}/`,
    child: null,
    restarts: 0,
    startedAt: 0,
    restartTimer: null
  },
  orb: {
    name: 'orb',
    cmd: process.execPath,
    cmdArgs: [path.join(ROOT, 'scripts', 'serve-portal.mjs'), '--port', String(ORB_PORT), '--dir', ORB_DIST_DIR],
    env: { ...process.env, PORT: String(ORB_PORT) },
    healthUrl: `${orbOrigin}/`,
    child: null,
    restarts: 0,
    startedAt: 0,
    restartTimer: null
  }
};

let shuttingDown = false;
let watchdogTimer = null;

function writePidFile() {
  if (CHECK_ONLY) return;
  try {
    ensureDir(PID_FILE);
    writeFileSync(
      PID_FILE,
      JSON.stringify(
        {
          supervisorPid: process.pid,
          services: {
            backend: services.backend.child?.pid || null,
            portal: services.portal.child?.pid || null,
            orb: services.orb.child?.pid || null
          },
          ports: { backend: BACKEND_PORT, portal: PORTAL_PORT, orb: ORB_PORT },
          restarts: {
            backend: services.backend.restarts,
            portal: services.portal.restarts,
            orb: services.orb.restarts
          },
          updatedAt: new Date().toISOString()
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
  } catch {}
}

async function waitForOk(url, timeoutMs = 12000) {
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

function startService(svc) {
  if (shuttingDown) return;
  const child = spawn(svc.cmd, svc.cmdArgs, {
    cwd: ROOT,
    env: svc.env,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  svc.child = child;
  svc.startedAt = Date.now();
  attachStreamLogger(child.stdout, svc.name);
  attachStreamLogger(child.stderr, `${svc.name}:err`);
  logLine('dev-all', `started ${svc.name} (pid=${child.pid})`);
  writePidFile();

  child.once('exit', (code, signal) => {
    if (svc.child === child) svc.child = null;
    if (shuttingDown || CHECK_ONLY) return;

    const uptimeMs = Date.now() - svc.startedAt;
    if (uptimeMs > 10000) svc.restarts = 0;
    svc.restarts += 1;
    const backoffMs = Math.min(5000, 300 * Math.pow(2, Math.min(svc.restarts - 1, 4)));
    const msg = `[watchdog] ${svc.name} exited unexpectedly (code=${code}, signal=${signal || 'none'}, uptimeMs=${uptimeMs}); restarting in ${backoffMs}ms (attempt #${svc.restarts})`;
    logLine('watchdog', msg);
    console.error(msg);
    writePidFile();

    svc.restartTimer = setTimeout(async () => {
      svc.restartTimer = null;
      if (shuttingDown) return;
      startService(svc);
      try {
        const res = await waitForOk(svc.healthUrl, 5000);
        const okMsg = `[watchdog] ${svc.name} recovered (pid=${svc.child?.pid}, HTTP ${res.status})`;
        logLine('watchdog', okMsg);
        console.log(okMsg);
      } catch (err) {
        const failMsg = `[watchdog] ${svc.name} health check failed after restart: ${err.message}`;
        logLine('watchdog', failMsg);
        console.error(failMsg);
      }
    }, backoffMs);
  });
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
  for (const svc of Object.values(services)) {
    if (svc.restartTimer) {
      clearTimeout(svc.restartTimer);
      svc.restartTimer = null;
    }
    if (svc.child) {
      try { svc.child.kill('SIGTERM'); } catch {}
    }
  }
  logLine('dev-all', `graceful shutdown initiated (exit=${code})`);
  setTimeout(() => {
    for (const svc of Object.values(services)) {
      if (svc.child) {
        try { svc.child.kill('SIGKILL'); } catch {}
      }
    }
    if (!CHECK_ONLY) {
      try { rmSync(PID_FILE, { force: true }); } catch {}
    }
    logLine('dev-all', `graceful shutdown complete (exit=${code})`);
    process.exit(code);
  }, 250).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

logLine('dev-all', `starting supervisor (pid=${process.pid}, portal=${PORTAL_PORT}, backend=${BACKEND_PORT}, orb=${ORB_PORT})`);
startService(services.backend);
startService(services.portal);
startService(services.orb);

try {
  const portalRes = await waitForOk(`${portalOrigin}/`);
  const portalHtml = await portalRes.text();
  if (!/<title>Second Brain<\/title>/i.test(portalHtml)) {
    throw new Error(`Unexpected portal HTML at ${portalOrigin}/ (missing Second Brain title)`);
  }
  const portalGraphRes = await waitForOk(`${portalOrigin}/graph.json`);
  if (!portalGraphRes.ok) {
    throw new Error(`Expected synthetic graph.json at ${portalOrigin}/graph.json`);
  }

  const healthRes = await waitForOk(`${backendUrl}/api/msp/health`);
  const health = await healthRes.json();
  if (!health || health.ok !== true || health.source !== 'synthetic-msp-copy') {
    throw new Error('Unexpected /api/msp/health payload');
  }

  const graphRes = await waitForOk(`${backendUrl}/api/msp/graph`);
  const graph = await graphRes.json();
  const summaryRes = await waitForOk(`${backendUrl}/api/msp/summary`);
  const summary = await summaryRes.json();
  if (
    graph.source !== 'synthetic-msp-copy' ||
    graph.counts.totalRecords !== summary.totalRecords ||
    graph.counts.fresh !== summary.fresh ||
    graph.counts.stale !== summary.stale
  ) {
    throw new Error('Graph counts failed to reconcile with /api/msp/summary');
  }

  const orbRes = await waitForOk(`${orbOrigin}/`);
  const orbHtml = await orbRes.text();
  if (!/Living Brain/i.test(orbHtml)) {
    throw new Error(`Unexpected secondary orb HTML at ${orbOrigin}/ (missing Living Brain marker)`);
  }

  const [kbBackend, kbPortal, kbOrb] = await Promise.all([
    fetch(`${backendUrl}/api/knowledge-base.json`),
    fetch(`${portalOrigin}/knowledge-base.json`),
    fetch(`${orbOrigin}/knowledge-base.json`)
  ]);
  if (kbBackend.status !== 404 || kbPortal.status !== 404 || kbOrb.status !== 404) {
    throw new Error(`Privacy guard failed: knowledge-base.json statuses backend=${kbBackend.status} portal=${kbPortal.status} orb=${kbOrb.status}`);
  }

  logLine('dev-all', `READY portal=${PORTAL_PORT} backend=${BACKEND_PORT} orb=${ORB_PORT} nodes=${graph.nodeCount} fresh=${summary.fresh} stale=${summary.stale}`);
  console.log('Second Brain local demo READY:');
  console.log(`  Portal (main):   ${portalOrigin} (HTTP ${portalRes.status}, Second Brain, graph.json=200)`);
  console.log(`  Backend API:     ${backendUrl} (HTTP ${graphRes.status}, health=ok, nodes=${graph.nodeCount}, fresh=${summary.fresh}, stale=${summary.stale})`);
  console.log(`  Orb (secondary): ${orbOrigin} (HTTP ${orbRes.status}, Living Brain theme/reference)`);
  console.log(`  Privacy:         knowledge-base.json -> HTTP 404 (blocked on 4173, 3000, 4174)`);
  console.log(`  Watchdog log:    .brain/dev-all.log`);

  if (CHECK_ONLY) {
    shutdown(0);
  } else {
    watchdogTimer = setInterval(async () => {
      if (shuttingDown) return;
      for (const svc of Object.values(services)) {
        try {
          const r = await fetch(svc.healthUrl);
          if (!r.ok) logLine('watchdog', `${svc.name} health check returned HTTP ${r.status}`);
        } catch (err) {
          logLine('watchdog', `${svc.name} health probe error: ${err.message}`);
        }
      }
    }, WATCHDOG_INTERVAL_MS);
    console.log('Press Ctrl+C to stop all three servers.');
  }
} catch (err) {
  logLine('dev-all', `health check failed: ${err.message}`);
  console.error(`dev-all health check failed: ${err.message}`);
  shutdown(1);
}
