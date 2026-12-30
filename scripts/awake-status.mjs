#!/usr/bin/env node
// awake-status.mjs — Phase 7C: `brain awake-status` warm-state surface.
// LOCAL-ONLY — VM-local read-only aggregator answering one question:
// "is the brain awake right now?" It stitches the seven warm-state signals
// into one human line + one --json document. No new daemon, no writes,
// no alerts. Max and the portal beat bar read it on demand; 7A's doorbell
// owns events, 7C is the still-frame.
//
// READ-ONLY (his hard rule): never writes, never moves files. Zero writes
// to knowledge/, inbox/, portal/, or the state dir. Nothing unvalidated is
// created, moved, or annotated — the aggregator only reads. Exit code is
// always 0: status is data (overall: awake|degraded|down), never an error.
//
// ONE explicit carve-out (packet v2, R-1..R-4): a single outbound box-probe
// via the standing office-box SSH seat — the pinned key the health cron
// already uses, no new credentials, no other network, hard timeout 25s on
// the shell AND in Node. The probe can never boot the distro: the cmd half
// gates on `wsl.exe -l -q --running` piped to findstr (never start-capable),
// and the WSL half (`bash -s` on stdin, bx.sh pattern) runs only when the
// gate matched. Hands-off holds: the probe cannot restart anything or
// otherwise remediate.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { TextDecoder } from 'node:util';

// ---------- constants ----------
const DEFAULT_STATE_DIR = join(homedir(), 'workspace', 'brain-bridge');
const SCRIPT_DIR = dirname(new URL(import.meta.url).pathname);
const DEFAULT_REPO_ROOT = join(SCRIPT_DIR, '..');
const DEFAULT_WATERMARK_PATH = join(homedir(), 'workspace', 'goals', 'dream-virtual-brain-build', 'hidden_files', 'office-box', 'watermark.json');
const DISTRO_NAME = 'Ubuntu-24.04';
const TICK_STALE_MS = 6 * 3600 * 1000; // heartbeat alert threshold (health cron's 6h)

// ---------- the probe (constant; ONE ssh connection, R-1..R-4) ----------
// Two parts, one connection:
//   (1) PROBE_SCRIPT — the remote command (single line: this box's SSH
//       server executes only single-line remote commands; piped stdin is
//       echoed-not-run — both proven live 2026-10-18). PowerShell gates on
//       `wsl.exe -l -q --running` — NEVER a start-capable call — with an
//       explicit Unicode decode ([Console]::OutputEncoding), because wsl.exe
//       emits UTF-16LE on pipes, which defeats both cmd's findstr and
//       PowerShell's default decoding (both proven live). Emits one
//       WSL_RUNNING= line; the WSL half runs only inside `if ($ok)`.
//       `exit 0` keeps the session exit 0 whenever SSH itself worked, so
//       "gate closed" (WSL down) is data, not an ssh failure.
//   (2) PROBE_STDIN_SCRIPT — a bash script on ssh stdin, consumed by
//       `wsl.exe -d Ubuntu-24.04 -u root -- bash -s` (the bx.sh pattern).
//       bash never sees Windows metacharacters, so there is no quoting hell.
// Live-verified 2026-10-18: gate-open -> WSL_RUNNING=Ubuntu-24.04 +
// BACKEND_CODE=200 + WSL_UPTIME_S + TICK_CONTENT, rc 0, ~2.4s; gate-closed
// -> WSL_RUNNING=none, rc 0, distro provably still stopped (hands-off holds).
export const PROBE_SCRIPT = `powershell -NoProfile -Command "[Console]::OutputEncoding = [System.Text.Encoding]::Unicode; $u = wsl.exe -l -q --running; $ok = @($u -match 'Ubuntu-24.04').Count -gt 0; if ($ok) { 'WSL_RUNNING=Ubuntu-24.04' } else { 'WSL_RUNNING=none' }; if ($ok) { wsl.exe -d Ubuntu-24.04 -u root -- bash -s }; exit 0"`;

export const PROBE_STDIN_SCRIPT = `C=$(curl -s -m 10 -o /tmp/awake-body -w "%{http_code} %{time_total}" http://127.0.0.1:3000/api/live-state 2>/dev/null)
C=\${C:-000\\ 0}
echo "BACKEND_CODE=\${C%% *}"
echo "BACKEND_LATENCY_S=\${C#* }"
printf 'BACKEND_BODY='
head -c 4096 /tmp/awake-body 2>/dev/null | tr '\\n' ' '
echo
echo "WSL_UPTIME_S=$(cut -d' ' -f1 /proc/uptime)"
echo "TICK_MTIME=$(stat -c %Y /root/brain/runtime/bridge-last-sync 2>/dev/null)"
echo "TICK_CONTENT=$(cat /root/brain/runtime/bridge-last-sync 2>/dev/null)"
echo "REWIRE_MTIME=$(stat -c %Y /root/brain/logs/rewire-lite.log 2>/dev/null)"
`;

// ---------- probe output parsing ----------
// The cmd half is plain ANSI text; the bash half (if the gate opened) is raw
// UTF-8 starting at the first ASCII "BACKEND_CODE=" marker. (wsl.exe itself
// emits UTF-16LE, but the cmd half never echoes its raw bytes — the gate only
// matches them via findstr.) The two halves never mix byte-wise: the marker
// is contiguous ASCII, which cannot appear inside UTF-16LE output.
function splitProbeStream(buf) {
  const marker = Buffer.from('BACKEND_CODE=', 'utf8');
  const idx = buf.indexOf(marker);
  const cmdBuf = idx >= 0 ? buf.subarray(0, idx) : buf;
  const wslBuf = idx >= 0 ? buf.subarray(idx) : null;
  const hasNul = cmdBuf.includes(0);
  const cmdText = (hasNul ? new TextDecoder('utf-16le') : new TextDecoder('utf-8'))
    .decode(cmdBuf).replace(/^\uFEFF/, '');
  const wslText = wslBuf ? new TextDecoder('utf-8').decode(wslBuf) : '';
  return { cmdText, wslText };
}

const NUM_FIELDS = new Set(['BACKEND_CODE', 'BACKEND_LATENCY_S', 'WSL_UPTIME_S', 'TICK_MTIME', 'REWIRE_MTIME']);
const KEY_MAP = {
  WSL_RUNNING: 'wslRunning',
  BACKEND_CODE: 'backendHttpCode',
  BACKEND_LATENCY_S: 'backendLatencyS',
  BACKEND_BODY: 'backendBody',
  WSL_UPTIME_S: 'wslUptimeS',
  TICK_MTIME: 'tickMtime',
  TICK_CONTENT: 'tickContent',
  REWIRE_MTIME: 'rewireMtime',
};

// Fail-closed (R-2): a non-blank line without '=' or a non-numeric value in a
// numeric field is malformed -> probe_parse_error, never a guess. Missing keys
// are null (the field simply wasn't reported), not an error.
export function parseProbeOutput(text) {
  const values = {
    wslRunning: null, backendHttpCode: null, backendLatencyS: null,
    backendBody: null, wslUptimeS: null, tickMtime: null,
    tickContent: null, rewireMtime: null,
  };
  for (const rawLine of String(text || '').split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) continue;
    const eq = line.indexOf('=');
    if (eq < 0) return { ok: false, reason: 'probe_parse_error' };
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1); // split on FIRST '='; bodies may contain '='
    const field = KEY_MAP[k];
    if (!field) continue;
    if (NUM_FIELDS.has(k)) {
      if (v.trim() === '') return { ok: false, reason: 'probe_parse_error' };
      const n = Number(v);
      if (!Number.isFinite(n)) return { ok: false, reason: 'probe_parse_error' };
      values[field] = n;
    } else {
      values[field] = v;
    }
  }
  return { ok: true, values };
}

// ---------- freshness label: byte-identical to portal/app.js fmtFreshAge ----------
// (R6 indicator renders 'data ' + fmtFreshAge(age) from the same live-state.json ts.)
export function formatFreshAge(ms) {
  if (ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  if (s < 60) return 'just updated';
  const m = Math.floor(s / 60);
  if (m < 60) return m + ' min old';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' hr' + (h === 1 ? '' : 's') + ' ' + (m % 60) + ' min old';
  const d = Math.floor(h / 24);
  return d + ' day' + (d === 1 ? '' : 's') + ' old';
}

// ---------- daemon liveness: kill -0 on the pidfile; stale -> dead, never "unknown" ----------
export function checkPidAlive(pidPath) {
  try {
    const raw = readFileSync(pidPath, 'utf8').trim().split(/\s+/)[0];
    const pid = Number(raw);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---------- the one SSH connection (R-4 pinned flags; 25s hard, shell + Node) ----------
function sshArgs(env) {
  const host = env.AWAKE_SSH_HOST || process.env.AWAKE_SSH_HOST || '100.106.133.39';
  const user = env.AWAKE_SSH_USER || process.env.AWAKE_SSH_USER || 'Test';
  const key = env.AWAKE_SSH_KEY || process.env.AWAKE_SSH_KEY || '/home/hatch/.ssh/office-box';
  const proxy = env.AWAKE_SSH_PROXY || process.env.AWAKE_SSH_PROXY || 'nc -X connect -x hatch-egress-proxy:3130 %h %p';
  return [
    '-F', '/dev/null',
    '-i', key,
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UserKnownHostsFile=/home/hatch/.ssh/known_hosts',
    '-o', 'UpdateHostKeys=no',
    '-o', 'IdentitiesOnly=yes',
    '-o', 'ConnectTimeout=20',
    '-o', `ProxyCommand=${proxy}`,
    `${user}@${host}`,
  ];
}

// One ssh run. Uses spawn (not execFile): Node 24's execFile `input` option is
// broken (input never written, stdin never closed — proven live 2026-10-18),
// so stdin is ended explicitly. Keeps BOTH hard timeouts per R-4: shell
// `timeout 25` and this Node killer timer.
function runProbe(cmd, args, stdinText, timeoutMs, maxBuffer = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = Buffer.alloc(0);
    let stderr = '';
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(killer); fn(v); } };
    const killer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* never throws */ }
      done(reject, new Error(`probe timeout after ${timeoutMs}ms (25s hard)`));
    }, Math.max(100, timeoutMs));
    if (killer.unref) killer.unref();
    child.stdout.on('data', (d) => { if (stdout.length < maxBuffer) stdout = Buffer.concat([stdout, d]); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.stdin.on('error', () => { /* EPIPE when the far end exits early */ });
    child.on('error', (e) => done(reject, e));
    child.on('close', (code) => {
      if (code !== 0) {
        const e = new Error(`probe ssh exited ${code}: ${stderr.slice(0, 200)}`);
        e.code = code;
        done(reject, e);
        return;
      }
      done(resolve, { stdout });
    });
    try {
      child.stdin.end(stdinText);
    } catch (e) { done(reject, e); }
  });
}

// TEST-ONLY: the stub below normalizes the test harness's fake probe. The
// production path never consults the stub env key — the grep-guard test
// enforces that every stub-reference line carries this marker.
function normalizeStub(stub) { // TEST-ONLY: stub normalization for the test harness
  const g = (camel, snake) => (stub[camel] !== undefined ? stub[camel] : (stub[snake] !== undefined ? stub[snake] : null)); // TEST-ONLY
  if (stub && stub.unreachable) { // TEST-ONLY
    return { unreachable: true, probe_parse_error: true, wsl_running: null, wsl_uptime_s: null, backend_http_code: null, backend_latency_s: null, backend_body: null, tick_content: null, tick_mtime: null, rewire_mtime: null }; // TEST-ONLY
  }
  return { // TEST-ONLY
    unreachable: false, probe_parse_error: false, // TEST-ONLY
    wsl_running: g('wslRunning', 'wsl_running'), wsl_uptime_s: g('wslUptimeS', 'wsl_uptime_s'), // TEST-ONLY
    backend_http_code: g('backendHttpCode', 'backend_http_code'), backend_latency_s: g('backendLatencyS', 'backend_latency_s'), // TEST-ONLY
    backend_body: g('backendBody', 'backend_body'), tick_content: g('tickContent', 'tick_content'), // TEST-ONLY
    tick_mtime: g('tickMtime', 'tick_mtime'), rewire_mtime: g('rewireMtime', 'rewire_mtime'), // TEST-ONLY
  }; // TEST-ONLY
}

async function probeBox(env) {
  if (env.PROBE_STUB !== undefined) return normalizeStub(env.PROBE_STUB); // TEST-ONLY: stub branch lives only in the test harness
  const timeoutMs = env.PROBE_TIMEOUT_MS ?? env.AWAKE_PROBE_TIMEOUT_MS
    ?? (process.env.AWAKE_PROBE_TIMEOUT_MS ? Number(process.env.AWAKE_PROBE_TIMEOUT_MS) : 25000);
  try {
    // ONE ssh connection: PROBE_SCRIPT is the remote command (single argv —
    // spawn uses no local shell, so there is no quoting layer to fight);
    // PROBE_STDIN_SCRIPT rides stdin into `bash -s` inside WSL.
    const { stdout } = await runProbe(
      'timeout', ['25', 'ssh', ...sshArgs(env), PROBE_SCRIPT],
      PROBE_STDIN_SCRIPT, timeoutMs,
    );
    const { cmdText, wslText } = splitProbeStream(stdout);
    const parsed = parseProbeOutput(cmdText + '\n' + wslText);
    if (!parsed.ok) return { unreachable: true, probe_parse_error: true };
    const v = parsed.values;
    const running = typeof v.wslRunning === 'string' && v.wslRunning.includes(DISTRO_NAME);
    return {
      unreachable: false, probe_parse_error: false,
      wsl_running: running ? v.wslRunning : null,
      wsl_uptime_s: v.wslUptimeS,
      backend_http_code: v.backendHttpCode,
      backend_latency_s: v.backendLatencyS,
      backend_body: v.backendBody,
      tick_content: v.tickContent,
      tick_mtime: v.tickMtime,
      rewire_mtime: v.rewireMtime,
    };
  } catch (e) {
    // SSH / WSL / curl / parse failure anywhere -> degraded, never a crash.
    return { unreachable: true, probe_error: String((e && e.message) || e).slice(0, 200) };
  }
}

// ---------- small read helpers (read-only) ----------
function readText(path) {
  try { return readFileSync(path, 'utf8'); } catch { return null; }
}
function tailLine(path) {
  const t = readText(path);
  if (t === null) return null;
  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : null;
}
function mtimeMs(path) {
  try { return statSync(path).mtimeMs; } catch { return null; }
}
function parseTsMs(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : null;
}

// ---------- overall classifier (pure; status is data) ----------
// awake: box reachable and the heartbeat tick is fresh (<6h).
// degraded: box unreachable (tick still fresh enough) or tick stale.
// down: box unreachable AND tick older than 6h (or missing).
// Daemon liveness is reported, not gated: the daemons are VM-local notice
// machinery; "awake" answers whether the brain's heartbeat is alive.
export function overallFor(signals, nowMs) {
  const now = signals.now ?? nowMs ?? Date.now();
  const tickMs = signals.tickMtime != null ? signals.tickMtime
    : (signals.tickContent ? parseTsMs(signals.tickContent) : null);
  // A future-dated tick is clock skew, not staleness: clamp to 0 (fresh).
  const tickAgeMs = tickMs != null ? Math.max(0, now - tickMs) : Infinity;
  const stale = !(tickAgeMs <= TICK_STALE_MS);
  if (!signals.boxReachable && stale) return 'down';
  if (!signals.boxReachable || stale) return 'degraded';
  return 'awake';
}

// ---------- the aggregator ----------
export async function gatherAwakeStatus(env = {}) {
  const stateDir = env.AWAKE_STATE_DIR || env.STATE_DIR || process.env.AWAKE_STATE_DIR || DEFAULT_STATE_DIR;
  const repoRoot = env.REPO_ROOT || process.env.AWAKE_REPO_ROOT || DEFAULT_REPO_ROOT;
  const watermarkPath = env.WATERMARK_PATH || process.env.AWAKE_WATERMARK_PATH || DEFAULT_WATERMARK_PATH;
  const now = env.NOW ?? env.BRAIN_NOW ?? (process.env.BRAIN_NOW ? Number(process.env.BRAIN_NOW) : Date.now());

  const probe = await probeBox(env);
  const box = probe.unreachable ? 'unreachable' : 'reachable';

  // Last consciousness tick — content timestamp wins, mtime is the fallback (R-2).
  const tickContent = probe.tick_content ?? null;
  const tickMtime = probe.tick_mtime ?? null;
  const tickTsMs = parseTsMs(tickContent) ?? (tickMtime != null ? tickMtime * 1000 : null);
  const last_tick = {
    ts: tickTsMs != null ? new Date(tickTsMs).toISOString() : null,
    age_s: tickTsMs != null ? Math.max(0, Math.round((now - tickTsMs) / 1000)) : null,
    source: '/root/brain/runtime/bridge-last-sync (box WSL, via one-shot SSH probe)',
  };

  const rewireMtime = probe.rewire_mtime ?? null;
  const rewireMs = rewireMtime != null ? rewireMtime * 1000 : null;
  const last_rewire = {
    mtime: rewireMtime,
    age_s: rewireMs != null ? Math.max(0, Math.round((now - rewireMs) / 1000)) : null,
    source: '/root/brain/logs/rewire-lite.log (box WSL, via one-shot SSH probe)',
  };

  const shaMtime = mtimeMs(join(stateDir, '.fastpoll-last-sha'));
  const last_relay = {
    fastpoll_last_line: tailLine(join(stateDir, 'fastpoll.log')),
    delivery_last_line: tailLine(join(stateDir, 'delivery.log')),
    last_sha: (readText(join(stateDir, '.fastpoll-last-sha')) || '').trim().slice(0, 64) || null,
    last_sha_age_s: shaMtime != null ? Math.max(0, Math.round((now - shaMtime) / 1000)) : null,
    source: '~/workspace/brain-bridge/fastpoll.log + delivery.log + .fastpoll-last-sha (VM-local)',
  };

  // Portal freshness: the SAME live-state.json ts the R6 pill renders (byte-identical source).
  let portalTs = null;
  try {
    const ls = JSON.parse(readText(join(repoRoot, 'portal', 'live-state.json')) || 'null');
    portalTs = (ls && (typeof ls.ts === 'string' || (typeof ls.ts === 'number' && Number.isFinite(ls.ts)))) ? ls.ts : null;
  } catch { portalTs = null; }
  const portalTsMs = parseTsMs(portalTs);
  const portal_freshness = {
    ts: portalTs,
    age_s: portalTsMs != null ? Math.max(0, Math.round((now - portalTsMs) / 1000)) : null,
    label: portalTsMs != null ? formatFreshAge(Math.max(0, now - portalTsMs)) : null,
    source: 'portal/live-state.json (same ts the portal R6 freshness pill renders)',
  };

  // Doorbell recent count: rows in the last 60m + last ring timestamp.
  let count_60m = 0;
  let lastRingMs = null;
  let lastRingRaw = null;
  for (const line of (readText(join(stateDir, 'doorbell-events.jsonl')) || '').split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const raw = row.doorbell_at ?? row.ts ?? row.detected_at ?? null;
    const ms = parseTsMs(raw);
    if (ms === null) continue;
    const age = now - ms;
    if (age >= 0 && age <= 3600 * 1000) count_60m++;
    if (lastRingMs === null || ms > lastRingMs) { lastRingMs = ms; lastRingRaw = raw; }
  }
  const doorbell_recent = {
    count_60m,
    last_ring_ts: lastRingRaw,
    source: '~/workspace/brain-bridge/doorbell-events.jsonl (VM-local)',
  };

  const daemons = {
    doorbell_watch: checkPidAlive(join(stateDir, '.doorbell.pid')) ? 'alive' : 'dead',
    relay_fastpoll: checkPidAlive(join(stateDir, '.relay-fastpoll.pid')) ? 'alive' : 'dead',
    inbox_watch: checkPidAlive(join(stateDir, '.inbox-watch.pid')) ? 'alive' : 'dead',
    source: '~/.doorbell.pid + .relay-fastpoll.pid + .inbox-watch.pid via kill -0 (stale pid = dead)',
  };

  let watermark = null;
  if (box === 'unreachable') {
    const raw = readText(watermarkPath);
    if (raw !== null) {
      try { watermark = JSON.parse(raw); } catch { watermark = raw.slice(0, 2000); }
    }
  }

  const overall = overallFor({
    boxReachable: box === 'reachable',
    tickMtime: tickTsMs,
    tickContent,
    now,
  });

  return {
    overall,
    box,
    box_probe: {
      wsl_running: probe.wsl_running ?? null,
      wsl_uptime_s: probe.wsl_uptime_s ?? null,
      backend_http_code: probe.backend_http_code ?? null,
      backend_latency_s: probe.backend_latency_s ?? null,
      backend_body: probe.backend_body != null ? String(probe.backend_body).slice(0, 200) : null,
      tick_content: tickContent,
      tick_mtime: tickMtime,
      rewire_mtime: rewireMtime,
      probe_parse_error: probe.probe_parse_error === true,
      source: 'one-shot SSH probe (pinned key, 25s hard timeout shell + Node)',
    },
    last_tick,
    last_rewire,
    last_relay,
    portal_freshness,
    doorbell_recent,
    daemons,
    watermark,
  };
}

// ---------- rendering ----------
export function renderAwakeText(s) {
  const L = [];
  const age = (x) => (x == null ? 'unknown' : formatFreshAge(x * 1000));
  L.push(`brain: ${String(s.overall).toUpperCase()} — box ${s.box}, last tick ${age(s.last_tick && s.last_tick.age_s)}`);
  L.push(`  box probe: ${s.box === 'reachable' ? 'reachable' : 'UNREACHABLE'} (one-shot SSH, 25s hard timeout)`);
  if (s.box_probe) {
    L.push(`  wsl: ${s.box_probe.wsl_running || 'not running'}${s.box_probe.wsl_uptime_s != null ? `, uptime ${Math.round(s.box_probe.wsl_uptime_s)}s` : ''} (box probe)`);
    L.push(`  backend: ${s.box_probe.backend_http_code != null ? `HTTP ${s.box_probe.backend_http_code} in ${s.box_probe.backend_latency_s}s` : 'unknown'} (box probe -> 127.0.0.1:3000/api/live-state)`);
  }
  L.push(`  last tick: ${s.last_tick.ts || 'unknown'} (${age(s.last_tick.age_s)}) — source: ${s.last_tick.source}`);
  L.push(`  last rewire-lite: ${s.last_rewire.mtime != null ? new Date(s.last_rewire.mtime * 1000).toISOString() : 'unknown'} (${age(s.last_rewire.age_s)}) — source: ${s.last_rewire.source}`);
  L.push(`  last relay: ${s.last_relay.fastpoll_last_line || 'no fastpoll line'} — source: ${s.last_relay.source}`);
  L.push(`  portal freshness: ${s.portal_freshness.label ? 'data ' + s.portal_freshness.label : 'unknown'} — source: ${s.portal_freshness.source}`);
  L.push(`  doorbell (60m): ${s.doorbell_recent.count_60m} ring(s), last ${s.doorbell_recent.last_ring_ts || 'never'} — source: ${s.doorbell_recent.source}`);
  L.push(`  daemons: doorbell-watch ${s.daemons.doorbell_watch}, relay-fastpoll ${s.daemons.relay_fastpoll}, inbox-watch ${s.daemons.inbox_watch} — source: ${s.daemons.source}`);
  if (s.watermark) L.push(`  last-known box state (watermark): ${typeof s.watermark === 'string' ? s.watermark : JSON.stringify(s.watermark).slice(0, 300)}`);
  return L.join('\n');
}

export function renderAwakeJson(s) {
  return JSON.stringify(s, null, 2);
}

// ---------- CLI args ----------
export function parseAwakeArgs(argv) {
  const a = { json: false, error: null };
  for (const t of argv || []) {
    if (t === '--json') { a.json = true; continue; }
    return { json: false, error: `unknown flag: ${t}` };
  }
  return a;
}

// ---------- direct run: node scripts/awake-status.mjs [--json] ----------
const isDirectRun = (() => {
  try {
    const me = new URL(import.meta.url).pathname;
    const arg = process.argv[1] || '';
    return me === arg || me.endsWith('/awake-status.mjs') && arg.endsWith('awake-status.mjs');
  } catch { return false; }
})();
if (isDirectRun) {
  const a = parseAwakeArgs(process.argv.slice(2));
  if (a.error) { console.error(`usage: awake-status [--json]\n${a.error}`); process.exitCode = 2; }
  else {
    gatherAwakeStatus({}).then((s) => {
      console.log(a.json ? renderAwakeJson(s) : renderAwakeText(s));
      process.exitCode = 0;
    }).catch((e) => { console.error(`awake-status failed: ${e.message}`); process.exitCode = 1; });
  }
}
