#!/usr/bin/env node
/**
 * scripts/self-watch.mjs
 *
 * The brain's supervisor (24x7 self-watch, Phase 4, g4). One run:
 *   1. Assesses the three VM brain-bridge daemons (doorbell, inbox-watch,
 *      relay-fastpoll) by LOG ACTIVITY, restarts dead ones, files one
 *      Finding per death episode.
 *   2. Makes ONE ssh visit to the office box: reads the live heartbeat
 *      artefacts, refreshes the health.learn artefact when missing or
 *      stale, checks the watchdog status file, and appends any Findings
 *      to the box's findings stream.
 *   3. Detects a stalled live-state beat (beat frozen while the relay
 *      sync stamp and the mind heartbeat stay fresh) and files it.
 *   4. Records everything in its state file and its own log. Exit 0 when
 *      healthy or self-healed, 1 when an incident needs human eyes.
 *
 * The proven restart procedure this encodes:
 *   - Start with the absolute script path (bash <SCRIPTS>/<script> start).
 *   - Stop and start are SEPARATE calls, never chained in one shell line.
 *   - Check /proc/<pid>/cmdline before any stop. A stale pidfile whose pid
 *     was reused by another process is only deleted, never stopped
 *     (cross-kill hazard).
 *   - Aliveness is judged by LOG ACTIVITY, never by ps alone (the VM can be
 *     blind to other PID namespaces). Unreadable proc with a stale log is
 *     "unknown": hands off.
 *
 * Env overrides:
 *   SELF_WATCH_BRIDGE_DIR  daemon dir (default /home/hatch/workspace/brain-bridge)
 *   SELF_WATCH_STATE       state file (default <bridge>/.self-watch-state.json)
 *   SELF_WATCH_LOG         supervisor log (default <bridge>/self-watch.log)
 *   SELF_WATCH_SKIP_BOX=1  skip the box visit (dev and tests)
 *
 * Import-safe: main runs only when the file is executed directly.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOG_FRESH_MS = 5 * 60 * 1000;
export const STALL_MS = 30 * 60 * 1000;
export const SYNC_FRESH_MS = 15 * 60 * 1000;
export const MIND_FRESH_MS = 5 * 60 * 1000;

export const DAEMONS = [
  { name: 'doorbell',       script: 'doorbell-watch.sh',  pidfile: '.doorbell.pid',       log: 'doorbell-watch.log' },
  { name: 'inbox-watch',    script: 'inbox-watch.sh',     pidfile: '.inbox-watch.pid',    snapshot: '.inbox-watch.snapshot' },
  { name: 'relay-fastpoll', script: 'relay-fastpoll.sh',  pidfile: '.relay-fastpoll.pid', log: 'fastpoll.log' },
];

// proc: 'match' | 'other' | 'gone' | 'unreadable'
export function assessDaemon({ logAgeMs, proc, quietOk }) {
  void quietOk;
  if (logAgeMs !== null && logAgeMs !== undefined && logAgeMs <= LOG_FRESH_MS) return 'alive';
  if (proc === 'match') return 'alive';
  if (proc === 'gone' || proc === 'other') return 'dead';
  return 'unknown';
}

// pid: 'missing' | 'gone' | 'other' | 'match' | 'unreadable'
export function planRestart({ pid }) {
  if (pid === 'missing' || pid === 'gone' || pid === 'other') return ['delete-pidfile', 'start'];
  if (pid === 'match') return ['stop', 'start'];
  return [];
}

export function beatStalled({ beat, prevBeat, sinceMs, syncAgeMs, mindAgeMs }) {
  return beat === prevBeat
    && sinceMs >= STALL_MS
    && syncAgeMs !== null && syncAgeMs !== undefined && syncAgeMs <= SYNC_FRESH_MS
    && mindAgeMs !== null && mindAgeMs !== undefined && mindAgeMs <= MIND_FRESH_MS;
}

export function episodeAdvance(downSince, isDown, atIso) {
  if (isDown) {
    if (downSince) return { downSince, fired: false };
    return { downSince: atIso, fired: true };
  }
  return { downSince: null, fired: false };
}

export function makeFinding({ at, cls, key, detail }) {
  return { at, class: cls, source: 'self-watch', key, detail };
}

// Death budget. 6 deaths/24h per daemon: a cell-recycle cluster costs a
// daemon one death per event, so up to 6 is background noise. A 7th
// separate death episode inside a day means a daemon-specific fault or a
// step-change, and a human needs to hear about it.
export const DEATH_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DEATH_BUDGET = 6;

// Entries exactly DEATH_WINDOW_MS old are dropped; unparseable stamps too.
export function pruneDeaths(deaths, nowMs) {
  return deaths.filter((e) => {
    const t = Date.parse(e && e.at);
    return !Number.isNaN(t) && nowMs - t < DEATH_WINDOW_MS;
  });
}

export function recordDeath(deaths, daemon, atIso) {
  return [...pruneDeaths(deaths, Date.parse(atIso)), { daemon, at: atIso }];
}

export function deathsInWindow(deaths, daemon, nowMs) {
  return pruneDeaths(deaths, nowMs).filter((e) => e.daemon === daemon).length;
}

export function budgetBreach(deaths, nowMs) {
  const counts = new Map();
  for (const e of pruneDeaths(deaths, nowMs)) counts.set(e.daemon, (counts.get(e.daemon) || 0) + 1);
  return [...counts]
    .filter(([, count]) => count > DEATH_BUDGET)
    .map(([daemon, count]) => ({ daemon, count }))
    .sort((a, b) => b.count - a.count);
}

export function escalationMarker(breaches, atIso) {
  return { at: atIso, kind: 'self-watch-escalation', budget: DEATH_BUDGET, windowHours: 24, breaches };
}

// Evidence captured BEFORE a restart so it survives it. Every section is
// independently guarded: forensics must never throw into the restart flow.
export function collectForensics({ bridgeDir, daemon, nowIso }) {
  const captureErrors = [];
  const record = (section, e) => captureErrors.push({ section, error: e && e.message ? String(e.message) : String(e) });

  let pidfileContent = null;
  try { pidfileContent = readFileSync(join(bridgeDir, daemon.pidfile), 'utf8'); } catch (e) {
    if (!e || e.code !== 'ENOENT') record('pidfile', e);
  }

  let logFile = null;
  let logTail = [];
  try {
    const base = daemon.log || `${daemon.name}.log`;
    const text = readFileSync(join(bridgeDir, base), 'utf8');
    logFile = base;
    const lines = text.split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    logTail = lines.slice(-50);
  } catch (e) {
    if (!e || e.code !== 'ENOENT') record('log tail', e);
  }

  let btime = null;
  try {
    const m = /^btime\s+(\d+)/m.exec(readFileSync('/proc/stat', 'utf8'));
    if (m) btime = Number(m[1]);
  } catch (e) { record('btime', e); }

  let tmp = null;
  try {
    const s = statfsSync('/tmp');
    const totalBytes = s.blocks * s.bsize;
    const freeBytes = s.bfree * s.bsize;
    tmp = {
      path: '/tmp', totalBytes, freeBytes,
      usedPct: totalBytes > 0 ? Math.round(((totalBytes - freeBytes) / totalBytes) * 100) : 0,
    };
  } catch (e) { tmp = null; record('/tmp', e); }

  const mem = { memTotalKb: null, memFreeKb: null, memAvailableKb: null };
  try {
    const text = readFileSync('/proc/meminfo', 'utf8');
    const field = (name) => {
      const m = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text);
      return m ? Number(m[1]) : null;
    };
    mem.memTotalKb = field('MemTotal');
    mem.memFreeKb = field('MemFree');
    mem.memAvailableKb = field('MemAvailable');
  } catch (e) { record('meminfo', e); }

  const processes = [];
  try {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
        if (cmd) processes.push(`${pid} ${cmd}`);
      } catch { /* process gone or unreadable */ }
    }
  } catch (e) { record('processes', e); }

  return { at: nowIso, daemon: daemon.name, pidfileContent, logFile, logTail, btime, tmp, mem, processes, captureErrors };
}

export function renderForensicSnapshot(snap) {
  const tmp = snap.tmp ? `${snap.tmp.usedPct}%` : 'unknown';
  const avail = snap.mem && snap.mem.memAvailableKb != null ? snap.mem.memAvailableKb : 'unknown';
  const lines = [
    `forensic snapshot: ${snap.daemon} at ${snap.at}`,
    '',
    '== pidfile ==',
    snap.pidfileContent === null ? 'none' : snap.pidfileContent.replace(/\n$/, ''),
    '',
    '== environment ==',
    `btime: ${snap.btime ?? 'unknown'}`,
    `/tmp usedPct: ${tmp}`,
    `memAvailableKb: ${avail}`,
    '',
    `== processes (${snap.processes.length}) ==`,
    ...snap.processes,
    '',
    `== log tail (${snap.logFile ?? 'no log'}) ==`,
    ...snap.logTail,
    '',
  ];
  if (Array.isArray(snap.captureErrors) && snap.captureErrors.length > 0) {
    lines.push(
      '== capture errors ==',
      ...snap.captureErrors.map((e) => `${e.section}: ${e.error}`),
      '',
    );
  }
  return lines.join('\n');
}

export function writeForensicSnapshot(forensicsDir, snap) {
  mkdirSync(forensicsDir, { recursive: true });
  const path = join(forensicsDir, `${snap.at.replace(/[:.]/g, '-')}-${snap.daemon}.txt`);
  writeFileSync(path, renderForensicSnapshot(snap));
  const fd = openSync(path, 'r+');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  return path;
}

export function verifyForensicSnapshot(path) {
  const problems = [];
  let content;
  try {
    content = readFileSync(path, 'utf8');
  } catch (e) {
    return { ok: false, problems: [`cannot read forensic snapshot at ${path}: ${e && e.message ? e.message : String(e)}`] };
  }
  if (!content || content.length === 0) problems.push(`forensic snapshot at ${path} is empty`);
  for (const header of ['== pidfile ==', '== environment ==', '== log tail']) {
    if (!content.includes(header)) problems.push(`forensic snapshot at ${path} is missing header '${header}'`);
  }
  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------- runner

const BOX_FINDINGS = '/root/brain/runtime/findings.jsonl';
const BOX_CONSOLIDATE = '/root/brain/consolidate';
const SSH_TARGET = 'Test@100.106.133.39';
const WSL = ['wsl.exe', '-d', 'Ubuntu-24.04', '-u', 'root'];

// POSIX sh probe: prints KEY=VALUE lines. Ages are seconds, -1 when absent.
const PROBE = `
now=$(date +%s)
age() { if [ -e "$1" ]; then m=$(stat -c %Y "$1" 2>/dev/null) && echo $((now - m)) || echo -1; else echo -1; fi; }
R=/root/brain/runtime
B=$(sed -n 's/.*"beat"[^0-9]*\\([0-9][0-9]*\\).*/\\1/p' $R/offline-beat.json 2>/dev/null | head -1)
echo "BEAT=\${B:--1}"
echo "BEAT_AGE_S=$(age $R/offline-beat.json)"
echo "LIVEHEALTH_AGE_S=$(age $R/live-health.json)"
echo "MIND_AGE_S=$(age $R/mind-heartbeat)"
S=-1
if [ -r $R/bridge-last-sync ]; then
  t=$(head -1 $R/bridge-last-sync)
  e=$(date -d "$t" +%s 2>/dev/null) && S=$((now - e))
fi
echo "SYNC_AGE_S=$S"
echo "WATCHDOG_AGE_S=$(age $R/watchdog-status.json)"
HL=$(age ${BOX_CONSOLIDATE}/.brain/health-learn.json)
echo "HL_AGE_S=$HL"
if [ "$HL" -eq -1 ] || [ "$HL" -gt 1200 ]; then
  (cd ${BOX_CONSOLIDATE} && timeout 120 node scripts/health-learn.mjs >/dev/null 2>&1)
  echo "HL_AGE_S_AFTER=$(age ${BOX_CONSOLIDATE}/.brain/health-learn.json)"
fi
`;

function sshArgs(remote) {
  return [
    '-i', '/home/hatch/.ssh/office-box',
    '-o', 'ProxyCommand=nc -X connect -x hatch-egress-proxy:3130 %h %p',
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=25',
    '-o', 'UserKnownHostsFile=/home/hatch/.ssh/known_hosts',
    SSH_TARGET,
    remote,
  ];
}

// The probe travels base64-encoded so no quoting layer between here and
// the box's sh can mangle it.
function probeCommand() {
  const b64 = Buffer.from(PROBE, 'utf8').toString('base64');
  return `${WSL.join(' ')} sh -c "echo ${b64} | base64 -d | sh"`;
}

function findingsCommand() {
  return `${WSL.join(' ')} sh -c "cat >> ${BOX_FINDINGS}"`;
}

function freshState() {
  return {
    daemons: {},
    beat: { value: null, sinceIso: null },
    stall: { downSince: null },
    healthLoop: { downSince: null, everConsumed: false },
    watchdog: { downSince: null },
    deaths: [],
    escalation: {},
    lastRunAt: null,
  };
}

function loadState(path) {
  const base = freshState();
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    if (!s || typeof s !== 'object') return base;
    return {
      ...base,
      ...s,
      daemons: { ...(s.daemons || {}) },
      beat: { ...base.beat, ...(s.beat || {}) },
      stall: { ...base.stall, ...(s.stall || {}) },
      healthLoop: { ...base.healthLoop, ...(s.healthLoop || {}) },
      watchdog: { ...base.watchdog, ...(s.watchdog || {}) },
      deaths: Array.isArray(s.deaths) ? s.deaths : [],
      escalation: s.escalation && typeof s.escalation === 'object' && !Array.isArray(s.escalation) ? { ...s.escalation } : {},
    };
  } catch {
    return base;
  }
}

function saveState(path, state) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  renameSync(tmp, path);
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function mtimeMs(path) {
  try { return statSync(path).mtimeMs; } catch { return null; }
}

function lastLine(path) {
  try {
    const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim());
    return lines.length ? lines[lines.length - 1] : null;
  } catch {
    return null;
  }
}

function lineTimeMs(line) {
  if (!line) return null;
  const m = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/.exec(line);
  if (!m) return null;
  const t = Date.parse(m[1]);
  return Number.isNaN(t) ? null : t;
}

function procState(pidPath, script) {
  let raw;
  try { raw = readFileSync(pidPath, 'utf8').trim(); } catch (e) {
    if (e.code === 'ENOENT') return { assess: 'gone', plan: 'missing' };
    return { assess: 'unreadable', plan: 'unreadable' };
  }
  if (!raw) return { assess: 'gone', plan: 'missing' };
  const pid = raw.split(/\s+/)[0];
  if (!/^\d+$/.test(pid)) return { assess: 'gone', plan: 'gone' };
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ');
    const s = cmd.includes(script) ? 'match' : 'other';
    return { assess: s, plan: s };
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ESRCH') return { assess: 'gone', plan: 'gone' };
    return { assess: 'unreadable', plan: 'unreadable' };
  }
}

function daemonLogAgeMs(d, bridge, nowMs) {
  if (d.snapshot) {
    const m = mtimeMs(join(bridge, d.snapshot));
    return m === null ? null : nowMs - m;
  }
  const path = join(bridge, d.log);
  const t = lineTimeMs(lastLine(path));
  if (t !== null) return nowMs - t;
  const m = mtimeMs(path);
  return m === null ? null : nowMs - m;
}

function recovered(d, bridge, sinceMs) {
  if (d.snapshot) {
    const m = mtimeMs(join(bridge, d.snapshot));
    return m !== null && m >= sinceMs;
  }
  const path = join(bridge, d.log);
  if (d.name === 'relay-fastpoll') {
    try {
      const lines = readFileSync(path, 'utf8').split('\n');
      return lines.some((l) => l.includes('fastpoll started') && (lineTimeMs(l) ?? 0) >= sinceMs - 2000);
    } catch { return false; }
  }
  const t = lineTimeMs(lastLine(path));
  if (t !== null && t >= sinceMs) return true;
  const m = mtimeMs(path);
  return m !== null && m >= sinceMs;
}

function parseKv(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^([A-Z_]+)=(-?\d+)\s*$/.exec(line.trim());
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

function main() {
  const BRIDGE_DIR = process.env.SELF_WATCH_BRIDGE_DIR || '/home/hatch/workspace/brain-bridge';
  const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const SCRIPTS = join(REPO, 'scripts');
  const STATE_PATH = process.env.SELF_WATCH_STATE || join(BRIDGE_DIR, '.self-watch-state.json');
  const LOG_PATH = process.env.SELF_WATCH_LOG || join(BRIDGE_DIR, 'self-watch.log');
  const SKIP_BOX = process.env.SELF_WATCH_SKIP_BOX === '1';
  const FORENSICS_DIR = process.env.SELF_WATCH_FORENSICS_DIR || join(BRIDGE_DIR, 'forensics');

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const log = (msg) => {
    try { appendFileSync(LOG_PATH, `${new Date().toISOString()} ${msg}\n`); } catch { /* log is best effort */ }
  };

  const state = loadState(STATE_PATH);
  const findings = [];
  const queue = (cls, key, detail) => findings.push(makeFinding({ at: nowIso, cls, key, detail }));
  let unverified = false;
  const summary = [];

  function runPlanStep(step, daemon) {
    if (step === 'delete-pidfile') {
      rmSync(join(BRIDGE_DIR, daemon.pidfile), { force: true });
      return true;
    }
    if (step === 'stop') {
      const r = spawnSync('bash', [`${SCRIPTS}/${daemon.script}`, 'stop'], { timeout: 30000 });
      return r.status === 0;
    }
    if (step === 'start') {
      const r = spawnSync('bash', [`${SCRIPTS}/${daemon.script}`, 'start'], { timeout: 30000 });
      return r.status === 0;
    }
    return false;
  }

  // 1. daemons
  for (const d of DAEMONS) {
    const ds = state.daemons[d.name] || { downSince: null, lastRestart: null };
    state.daemons[d.name] = ds;
    const quietOk = d.name === 'relay-fastpoll';
    const logAgeMs = daemonLogAgeMs(d, BRIDGE_DIR, nowMs);
    const ps = procState(join(BRIDGE_DIR, d.pidfile), d.script);
    const verdict = assessDaemon({ logAgeMs, proc: ps.assess, quietOk });
    const silentMin = logAgeMs === null ? 'no log' : `${Math.round(logAgeMs / 60000)} min`;
    log(`daemon ${d.name}: ${verdict} (log silence ${silentMin}, proc ${ps.assess})`);
    summary.push(`${d.name}=${verdict}`);

    if (verdict === 'alive') {
      ds.downSince = episodeAdvance(ds.downSince, false, nowIso).downSince;
    } else if (verdict === 'unknown') {
      log(`daemon ${d.name}: proc unreadable and log stale, hands off`);
    } else {
      const ep = episodeAdvance(ds.downSince, true, nowIso);
      ds.downSince = ep.downSince;
      if (ep.fired) {
        state.deaths = recordDeath(state.deaths, d.name, nowIso);
        // Capture BEFORE any plan step: the restart destroys this evidence.
        // A capture failure must never block or alter the restart.
        let forensicPath = null;
        let captureProblems = [];
        try {
          const snap = collectForensics({ bridgeDir: BRIDGE_DIR, daemon: d, nowIso });
          forensicPath = writeForensicSnapshot(FORENSICS_DIR, snap);
          const verification = verifyForensicSnapshot(forensicPath);
          if (!verification.ok) captureProblems.push(...verification.problems);
          for (const ce of snap.captureErrors || []) captureProblems.push(`${ce.section}: ${ce.error}`);
          if (captureProblems.length > 0) {
            try {
              appendFileSync(forensicPath, `\ncapture-error: forensic capture incomplete for ${d.name}: ${captureProblems.join('; ')}\n`);
              const fd = openSync(forensicPath, 'r+');
              try { fsyncSync(fd); } finally { closeSync(fd); }
            } catch { /* the note append must never throw into the restart flow */ }
            queue('forensic-capture', `daemon:${d.name}`,
              `forensic capture failed for ${d.name}: ${captureProblems.join('; ')}`);
          }
        } catch (e) {
          log(`daemon ${d.name}: forensic capture failed: ${e.message}`);
          captureProblems.push(`exception: ${e.message}`);
          queue('forensic-capture', `daemon:${d.name}`,
            `forensic capture failed for ${d.name}: ${e.message}`);
        }
        queue('daemon-death', `daemon:${d.name}`,
          `${d.name} log silent ${silentMin}, proc ${ps.assess}; restart attempted`
          + (captureProblems.length > 0
            ? '; forensics capture failed'
            : (forensicPath ? `; forensics ${forensicPath}` : '')));
      }
      const plan = planRestart({ pid: ps.plan });
      if (plan.length === 0) {
        log(`daemon ${d.name}: dead but restart plan is empty (pid ownership unreadable)`);
        unverified = true;
        continue;
      }
      const restartAt = Date.now();
      for (const step of plan) {
        const ok = runPlanStep(step, d);
        log(`daemon ${d.name}: step ${step} ${ok ? 'ok' : 'failed'}`);
      }
      let ok = false;
      for (let waited = 0; waited <= 60000; waited += 5000) {
        if (recovered(d, BRIDGE_DIR, restartAt)) { ok = true; break; }
        if (waited < 60000) sleepMs(5000);
      }
      ds.lastRestart = { at: new Date(restartAt).toISOString(), verified: ok };
      // A verified restart closes the death episode immediately, so the
      // next death is a new episode with its own snapshot and death record.
      if (ok) { ds.downSince = null; }
      log(`daemon ${d.name}: restart ${ok ? 'verified by log activity' : 'NOT verified'}`);
      if (!ok) unverified = true;
    }
  }

  // 1b. death budget
  const breaches = budgetBreach(state.deaths, nowMs);
  if (breaches.length > 0) {
    // The marker is never auto-deleted: the main chat clears it after acting.
    try {
      writeFileSync(join(BRIDGE_DIR, '.self-watch-escalation'),
        JSON.stringify(escalationMarker(breaches, nowIso), null, 2) + '\n');
    } catch (e) { log(`escalation marker write failed: ${e.message}`); }
  }
  for (const { daemon, count } of breaches) {
    if (state.escalation[daemon]) continue;
    queue('restart-budget', `daemon:${daemon}`,
      `${daemon} died ${count} times in 24h, over the budget of ${DEATH_BUDGET} per 24h window`);
    state.escalation[daemon] = nowIso;
  }
  for (const daemon of Object.keys(state.escalation)) {
    if (!breaches.some((b) => b.daemon === daemon)) delete state.escalation[daemon]; // re-arm
  }

  // 2. box visit
  let boxReachable = true;
  let heartbeatDown = false;
  if (!SKIP_BOX) {
    const r = spawnSync('ssh', sshArgs(probeCommand()), { encoding: 'utf8', timeout: 180000 });
    const kv = r.status === 0 ? parseKv(r.stdout) : {};
    if (r.status !== 0 || kv.BEAT === undefined) {
      boxReachable = false;
      heartbeatDown = true;
      log(`box unreachable: ssh status ${r.status}`);
      const ep = episodeAdvance(state.healthLoop.downSince, true, nowIso);
      state.healthLoop.downSince = ep.downSince;
      if (ep.fired) queue('health-loop', 'missing-link-heartbeat', 'live heartbeat not consumable: box unreachable over ssh');
      summary.push('box=unreachable');
    } else {
      const ms = (v) => (v === undefined || v < 0 ? null : v * 1000);
      log(`heartbeat consumed: beat ${kv.BEAT} (age ${kv.BEAT_AGE_S}s), live-health ${kv.LIVEHEALTH_AGE_S}s, sync ${kv.SYNC_AGE_S}s, mind ${kv.MIND_AGE_S}s`);
      state.heartbeat = {
        beat: kv.BEAT, at: nowIso, beatAgeS: kv.BEAT_AGE_S, syncAgeS: kv.SYNC_AGE_S, mindAgeS: kv.MIND_AGE_S,
      };
      if (kv.HL_AGE_S_AFTER !== undefined) log(`health.learn refreshed: age ${kv.HL_AGE_S_AFTER}s (was ${kv.HL_AGE_S}s)`);

      heartbeatDown = kv.BEAT_AGE_S === undefined || kv.BEAT_AGE_S === -1 || kv.BEAT_AGE_S > 1800;
      const ep = episodeAdvance(state.healthLoop.downSince, heartbeatDown, nowIso);
      state.healthLoop.downSince = ep.downSince;
      if (heartbeatDown) {
        if (ep.fired) {
          const why = kv.BEAT_AGE_S === -1 ? 'offline-beat.json absent' : `beat file age ${kv.BEAT_AGE_S}s`;
          queue('health-loop', 'missing-link-heartbeat', `live heartbeat not consumable: ${why}`);
        }
      } else if (!state.healthLoop.everConsumed) {
        state.healthLoop.everConsumed = true;
        queue('health-loop', 'missing-link-heartbeat',
          `health loop now runs: the supervisor consumed the live heartbeat (beat ${kv.BEAT}) on its scheduled visit; the heartbeat the scheduler ignored is read every run (Phase 4, g4)`);
      }

      // beat stall
      if (kv.BEAT !== state.beat.value || !state.beat.sinceIso) {
        state.beat = { value: kv.BEAT, sinceIso: nowIso };
      }
      const sinceMs = nowMs - Date.parse(state.beat.sinceIso);
      const stalled = beatStalled({
        beat: kv.BEAT, prevBeat: state.beat.value, sinceMs,
        syncAgeMs: ms(kv.SYNC_AGE_S), mindAgeMs: ms(kv.MIND_AGE_S),
      });
      const sep = episodeAdvance(state.stall.downSince, stalled, nowIso);
      state.stall.downSince = sep.downSince;
      if (sep.fired) {
        queue('beat-stall', 'live-state-beat',
          `live-state beat ${kv.BEAT} frozen ${Math.round(sinceMs / 60000)} min while sync and mind heartbeats stay fresh`);
      }

      // watchdog
      const wd = kv.WATCHDOG_AGE_S;
      const wdBad = wd === undefined || wd === -1 || wd > 2700;
      const wep = episodeAdvance(state.watchdog.downSince, wdBad, nowIso);
      state.watchdog.downSince = wep.downSince;
      if (wep.fired) queue('watchdog', 'box-watchdog-status', `watchdog status file absent/stale in /root/brain/runtime (age ${wd}s)`);
      summary.push(`beat=${kv.BEAT}`, `heartbeat=${heartbeatDown ? 'down' : 'ok'}`);
    }
  } else {
    log('box visit skipped (SELF_WATCH_SKIP_BOX=1)');
  }

  // 3. findings delivery
  if (findings.length > 0) {
    const jsonl = findings.map((f) => JSON.stringify(f)).join('\n') + '\n';
    let delivered = false;
    if (boxReachable && !SKIP_BOX) {
      const r = spawnSync('ssh', sshArgs(findingsCommand()), { input: jsonl, encoding: 'utf8', timeout: 90000 });
      delivered = r.status === 0;
    }
    if (delivered) {
      log(`findings delivered: ${findings.length} to ${BOX_FINDINGS}`);
    } else {
      try { appendFileSync(join(BRIDGE_DIR, 'self-watch-findings.pending.jsonl'), jsonl); } catch { /* logged below */ }
      log(`findings not delivered, queued in self-watch-findings.pending.jsonl: ${findings.length}`);
    }
    summary.push(`findings=${findings.length}`);
  }

  state.lastRunAt = nowIso;
  try { saveState(STATE_PATH, state); } catch (e) { log(`state write failed: ${e.message}`); }

  const exitCode = unverified || !boxReachable || heartbeatDown ? 1 : 0;
  log(`run complete: ${summary.join(' ')} exit=${exitCode}`);
  process.exitCode = exitCode;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
