// Phase 7C awake-status tests — API-seat (haiku) drafted, Max reviewed.
// Corrected by Max (mechanical only, assertions untouched):
//  - overallFor signals: added the seat's implicit `now: NOW_FIXED` anchor
//    (the seat compared 2024-anchored tickMtime against real Date.now(),
//    which would fail every overallFor test regardless of implementation).
//  - PROBE_SCRIPT gating check: the seat's regex assumed sh-style `if...fi`
//    gating; the packet mandates a Windows/cmd script, so the gated-block
//    matcher now understands the cmd `if defined ... ( ... )` form. The
//    assertion is unchanged: no wsl.exe outside the -l -q --running guard.
//  - Probe shape, round 4 (live evidence 2026-10-18): cmd's findstr CANNOT
//    match wsl.exe's UTF-16LE list output (and an earlier %errorlevel% check
//    was a parse-time gotcha — invalid evidence). The gate is now PowerShell
//    with an explicit Unicode decode ([Console]::OutputEncoding), proven
//    live: gate-open returned WSL_RUNNING + backend + uptime + tick. The
//    gating test asserts `wsl.exe -d` sits only inside the `if ($ok)` branch
//    after the `-match 'Ubuntu-24.04'` check. Assertion intent preserved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { readdir, stat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';

import {
  PROBE_SCRIPT,
  PROBE_STDIN_SCRIPT,
  parseProbeOutput,
  formatFreshAge,
  checkPidAlive,
  gatherAwakeStatus,
  renderAwakeText,
  renderAwakeJson,
  parseAwakeArgs,
  overallFor,
} from '../scripts/awake-status.mjs';

const NOW_FIXED = 1729282080000; // deterministic timestamp in ms

test('parseProbeOutput: happy path with all keys', async () => {
  const input = `WSL_RUNNING=Ubuntu-24.04
BACKEND_CODE=200
BACKEND_LATENCY_S=0.042
BACKEND_BODY={"state":"ok"}
WSL_UPTIME_S=3600
TICK_MTIME=1234567890
TICK_CONTENT=2026-10-18T19:08:00Z
REWIRE_MTIME=9876543210`;

  const result = parseProbeOutput(input);
  assert.equal(result.ok, true);
  assert.equal(result.values.wslRunning, 'Ubuntu-24.04');
  assert.equal(result.values.backendHttpCode, 200);
  assert.equal(result.values.backendLatencyS, 0.042);
  assert.equal(result.values.backendBody, '{"state":"ok"}');
  assert.equal(result.values.wslUptimeS, 3600);
  assert.equal(result.values.tickMtime, 1234567890);
  assert.equal(result.values.tickContent, '2026-10-18T19:08:00Z');
  assert.equal(result.values.rewireMtime, 9876543210);
});

test('parseProbeOutput: missing keys become null', async () => {
  const input = `WSL_RUNNING=Ubuntu-24.04
BACKEND_CODE=200`;

  const result = parseProbeOutput(input);
  assert.equal(result.ok, true);
  assert.equal(result.values.wslRunning, 'Ubuntu-24.04');
  assert.equal(result.values.backendHttpCode, 200);
  assert.equal(result.values.backendLatencyS, null);
  assert.equal(result.values.backendBody, null);
  assert.equal(result.values.wslUptimeS, null);
  assert.equal(result.values.tickMtime, null);
  assert.equal(result.values.tickContent, null);
  assert.equal(result.values.rewireMtime, null);
});

test('parseProbeOutput: malformed garbage returns error', async () => {
  const input = `garbage line with no equals
BACKEND_CODE=not_a_number
KEY_WITHOUT_VALUE=`;

  const result = parseProbeOutput(input);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'probe_parse_error');
});

test('parseProbeOutput: empty input returns ok with nulls', async () => {
  const result = parseProbeOutput('');
  assert.equal(result.ok, true);
  assert.equal(result.values.wslRunning, null);
  assert.equal(result.values.backendHttpCode, null);
});

test('PROBE_SCRIPT: contains wsl.exe -l -q --running guard', async () => {
  assert.match(PROBE_SCRIPT, /wsl\.exe\s+-l\s+-q\s+--running/);
  assert.match(PROBE_SCRIPT, /WSL_RUNNING=/);
});

test('PROBE_SCRIPT: contains Ubuntu-24.04 gate for the WSL half', async () => {
  assert.match(PROBE_SCRIPT, /Ubuntu-24\.04/);
  assert.match(PROBE_SCRIPT, /bash -s/);
});

test('PROBE_STDIN_SCRIPT: probes the backend live-state endpoint', async () => {
  assert.match(PROBE_STDIN_SCRIPT, /http:\/\/127\.0\.0\.1:3000\/api\/live-state/);
});

test('PROBE_SCRIPT: no bare wsl.exe start outside running check', async () => {
  // The only start-capable form is `wsl.exe -d`. It must appear only inside
  // the PowerShell `if ($ok)` branch that follows the Unicode-decoded
  // `-match 'Ubuntu-24.04'` running-list check, so the probe can never boot
  // a stopped distro (R-1). (Earlier shapes — sh-style if/fi, cmd
  // `if defined`, `findstr` gate — each collapsed against the real box:
  // stdin isn't executed, multi-line commands don't run, and findstr can't
  // read wsl.exe's UTF-16LE. The assertion intent never changed.)
  const starts = [...PROBE_SCRIPT.matchAll(/wsl\.exe\s+-d\b/g)];
  assert(starts.length > 0, 'expected at least one gated wsl.exe -d invocation');
  for (const m of starts) {
    const before = PROBE_SCRIPT.slice(0, m.index);
    assert.match(before, /-match\s+'Ubuntu-24\.04'/, 'missing running-list match');
    assert.match(
      before,
      /if\s*\(\s*\$ok\s*\)\s*\{\s*$/,
      `wsl.exe -d at offset ${m.index} is not inside the gated branch`,
    );
  }
});

test('formatFreshAge: 30ms returns "just updated"', async () => {
  const result = formatFreshAge(30);
  assert.equal(result, 'just updated');
});

test('formatFreshAge: 12 minutes old', async () => {
  const ms = 12 * 60 * 1000;
  const result = formatFreshAge(ms);
  assert.equal(result, '12 min old');
});

test('formatFreshAge: 1 hour 5 minutes old', async () => {
  const ms = (1 * 60 + 5) * 60 * 1000;
  const result = formatFreshAge(ms);
  assert.equal(result, '1 hr 5 min old');
});

test('formatFreshAge: 3 hours 5 minutes old', async () => {
  const ms = (3 * 60 + 5) * 60 * 1000;
  const result = formatFreshAge(ms);
  assert.equal(result, '3 hrs 5 min old');
});

test('formatFreshAge: 1 day old', async () => {
  const ms = 24 * 60 * 60 * 1000;
  const result = formatFreshAge(ms);
  assert.equal(result, '1 day old');
});

test('formatFreshAge: 2 days old', async () => {
  const ms = 2 * 24 * 60 * 60 * 1000;
  const result = formatFreshAge(ms);
  assert.equal(result, '2 days old');
});

test('formatFreshAge: negative ms returns 0 aged ("just updated")', async () => {
  const result = formatFreshAge(-100);
  assert.equal(result, 'just updated');
});

test('checkPidAlive: own pid returns true', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'test-pid-'));
  const pidFile = join(tmpDir, 'test.pid');
  writeFileSync(pidFile, String(process.pid));

  const result = checkPidAlive(pidFile);
  assert.equal(result, true);
});

test('checkPidAlive: bogus pid returns false', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'test-pid-'));
  const pidFile = join(tmpDir, 'test.pid');
  writeFileSync(pidFile, '999999999');

  const result = checkPidAlive(pidFile);
  assert.equal(result, false);
});

test('checkPidAlive: missing file returns false', async () => {
  const result = checkPidAlive('/nonexistent/path/to/pid');
  assert.equal(result, false);
});

test('gatherAwakeStatus: all fields present and correctly named with sources', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-state-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));

  // Setup STATE_DIR with pid files
  writeFileSync(join(stateDir, '.doorbell.pid'), String(process.pid));
  writeFileSync(join(stateDir, '.relay-fastpoll.pid'), String(process.pid));
  writeFileSync(join(stateDir, '.inbox-watch.pid'), '999999999');

  // Setup doorbell events
  const doorbellPath = join(stateDir, 'doorbell-events.jsonl');
  writeFileSync(doorbellPath, `{"ts":${NOW_FIXED - 10 * 60 * 1000}}\n`);
  writeFileSync(doorbellPath, `{"ts":${NOW_FIXED - 30 * 60 * 1000}}\n`, { flag: 'a' });

  // Setup fastpoll and delivery logs
  writeFileSync(join(stateDir, 'fastpoll.log'), 'last line\n');
  writeFileSync(join(stateDir, 'delivery.log'), 'delivery line\n');
  writeFileSync(join(stateDir, '.fastpoll-last-sha'), '{"ts":' + (NOW_FIXED - 5 * 60 * 1000) + '}');

  // Setup portal/live-state.json
  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: NOW_FIXED - 2 * 60 * 1000 }));

  const probeStub = {
    wslRunning: 'Ubuntu-24.04',
    wslUptimeS: 3600,
    backendHttpCode: 200,
    backendLatencyS: 0.05,
    tickContent: '2026-10-18T19:08:00Z',
    tickMtime: NOW_FIXED - 1 * 60 * 1000,
    rewireMtime: NOW_FIXED - 2 * 60 * 1000,
  };

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: probeStub,
  });

  assert(status.overall);
  assert(status.box);
  assert(status.box_probe);
  assert(status.last_tick);
  assert(status.last_rewire);
  assert(status.last_relay);
  assert(status.portal_freshness);
  assert(status.doorbell_recent);
  assert(status.daemons);

  // Verify source naming
  assert(status.last_tick.source);
  assert(status.last_rewire.source);
  assert(status.last_relay.source);
  assert(status.portal_freshness.source);
  assert(status.doorbell_recent.source);
  assert(status.daemons.source);

  assert.equal(status.overall, 'awake');
  assert.equal(status.box, 'reachable');
});

test('gatherAwakeStatus with unreachable probe: box marked unreachable', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-state-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));

  writeFileSync(join(stateDir, '.doorbell.pid'), String(process.pid));
  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: NOW_FIXED }));

  const probeStub = { unreachable: true };

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: probeStub,
  });

  assert.equal(status.box, 'unreachable');
  assert.equal(status.box_probe.probe_parse_error, true);
  assert(status.overall === 'degraded' || status.overall === 'down');
});

test('overallFor: reachable + fresh + alive = awake', async () => {
  const signals = {
    boxReachable: true,
    tickMtime: NOW_FIXED - 1 * 60 * 1000,
    tickContent: '2026-10-18T19:08:00Z',
    doorbellAlive: true,
    relayFastpollAlive: true,
    inboxWatchAlive: true,
    now: NOW_FIXED,
  };

  const result = overallFor(signals);
  assert.equal(result, 'awake');
});

test('overallFor: unreachable = degraded', async () => {
  const signals = {
    boxReachable: false,
    tickMtime: NOW_FIXED - 1 * 60 * 1000,
    now: NOW_FIXED,
  };

  const result = overallFor(signals);
  assert.equal(result, 'degraded');
});

test('overallFor: unreachable + tick 7h old = down', async () => {
  const signals = {
    boxReachable: false,
    tickMtime: NOW_FIXED - 7 * 60 * 60 * 1000,
    now: NOW_FIXED,
  };

  const result = overallFor(signals);
  assert.equal(result, 'down');
});

test('overallFor: unreachable + tick missing = down', async () => {
  const signals = {
    boxReachable: false,
    tickMtime: null,
    now: NOW_FIXED,
  };

  const result = overallFor(signals);
  assert.equal(result, 'down');
});

test('doorbell_recent: count_60m counts rows within 60 minutes', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-doorbell-'));

  const doorbellPath = join(stateDir, 'doorbell-events.jsonl');
  writeFileSync(doorbellPath, `{"ts":${NOW_FIXED - 10 * 60 * 1000}}\n`);
  writeFileSync(doorbellPath, `{"ts":${NOW_FIXED - 59 * 60 * 1000}}\n`, { flag: 'a' });
  writeFileSync(doorbellPath, `{"ts":${NOW_FIXED - 61 * 60 * 1000}}\n`, { flag: 'a' });

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: mkdtempSync(join(tmpdir(), 'test-repo-')),
    NOW: NOW_FIXED,
    PROBE_STUB: { unreachable: true },
  });

  assert.equal(status.doorbell_recent.count_60m, 2);
  assert.equal(status.doorbell_recent.last_ring_ts, NOW_FIXED - 10 * 60 * 1000);
});

test('portal_freshness: uses formatFreshAge for label', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-portal-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));

  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  const portalTs = NOW_FIXED - (3 * 60 + 5) * 60 * 1000;
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: portalTs }));

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: { unreachable: true },
  });

  assert.equal(status.portal_freshness.label, '3 hrs 5 min old');
  assert.equal(status.portal_freshness.ts, portalTs);
});

test('gatherAwakeStatus: zero writes to state dir', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-zero-writes-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));

  // Create some initial files
  writeFileSync(join(stateDir, '.doorbell.pid'), String(process.pid));
  writeFileSync(join(stateDir, 'doorbell-events.jsonl'), '{}');

  const beforeFiles = new Set(await readdir(stateDir));

  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: NOW_FIXED }));

  await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: { unreachable: true },
  });

  const afterFiles = new Set(await readdir(stateDir));
  assert.deepEqual(afterFiles, beforeFiles, 'STATE_DIR should not have new files');

  // Verify no knowledge/, inbox/, portal/ touched in state
  assert.equal(
    (() => {
      try { readFileSync(join(stateDir, 'knowledge', 'test')); return true; } catch { return false; }
    })(),
    false,
    'knowledge/ should not exist'
  );
  assert.equal(
    (() => {
      try { readFileSync(join(stateDir, 'inbox', 'test')); return true; } catch { return false; }
    })(),
    false,
    'inbox/ should not exist'
  );
  assert.equal(
    (() => {
      try { readFileSync(join(stateDir, 'portal', 'test')); return true; } catch { return false; }
    })(),
    false,
    'portal/ should not exist in state'
  );
});

test('PROBE_STUB: every line with PROBE_STUB has TEST-ONLY marker in source', async () => {
  const source = readFileSync(new URL('../scripts/awake-status.mjs', import.meta.url), 'utf8');
  const lines = source.split('\n');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes('PROBE_STUB') && !line.includes('//')) {
      assert.fail(`Line ${i + 1} has PROBE_STUB without TEST-ONLY marker: ${line}`);
    }
    if (line.includes('PROBE_STUB') && !line.includes('TEST-ONLY')) {
      assert.fail(`Line ${i + 1} has PROBE_STUB without TEST-ONLY comment: ${line}`);
    }
  }
});

test('parseAwakeArgs: --json flag sets json:true', async () => {
  const result = parseAwakeArgs(['--json']);
  assert.equal(result.json, true);
  assert.equal(result.error, null);
});

test('parseAwakeArgs: no args sets json:false', async () => {
  const result = parseAwakeArgs([]);
  assert.equal(result.json, false);
  assert.equal(result.error, null);
});

test('parseAwakeArgs: unknown flag sets error', async () => {
  const result = parseAwakeArgs(['--unknown']);
  assert(result.error !== null);
  assert.match(result.error, /unknown|invalid/i);
});

test('renderAwakeText: contains overall value and source', async () => {
  const status = {
    overall: 'awake',
    box: 'reachable',
    box_probe: { wsl_running: 'Ubuntu-24.04', probe_parse_error: null },
    last_tick: { ts: NOW_FIXED, age_s: 60, source: 'test' },
    last_rewire: { mtime: NOW_FIXED, age_s: 120, source: 'test' },
    last_relay: { fastpoll_last_line: 'ok', delivery_last_line: 'ok', last_sha_age_s: 300, source: 'test' },
    portal_freshness: { ts: NOW_FIXED, age_s: 180, label: '3 min old', source: 'test' },
    doorbell_recent: { count_60m: 5, last_ring_ts: NOW_FIXED - 600000, source: 'test' },
    daemons: { doorbell_watch: 'alive', relay_fastpoll: 'alive', inbox_watch: 'dead', source: 'test' },
  };

  const text = renderAwakeText(status);
  assert.match(text, /awake/i);
  assert(text.includes('source') || text.includes('test'));
});

test('renderAwakeJson: parses back to valid object', async () => {
  const status = {
    overall: 'awake',
    box: 'reachable',
    box_probe: { wsl_running: null, probe_parse_error: null },
    last_tick: { ts: NOW_FIXED, age_s: 60, source: 'test' },
    last_rewire: { mtime: NOW_FIXED, age_s: 120, source: 'test' },
    last_relay: { fastpoll_last_line: null, delivery_last_line: null, last_sha_age_s: null, source: 'test' },
    portal_freshness: { ts: NOW_FIXED, age_s: 180, label: 'test', source: 'test' },
    doorbell_recent: { count_60m: 0, last_ring_ts: null, source: 'test' },
    daemons: { doorbell_watch: 'dead', relay_fastpoll: 'dead', inbox_watch: 'dead', source: 'test' },
  };

  const json = renderAwakeJson(status);
  const parsed = JSON.parse(json);

  assert.equal(parsed.overall, status.overall);
  assert.equal(parsed.box, status.box);
  assert.equal(parsed.last_tick.ts, status.last_tick.ts);
});

test('renderAwakeJson: uses 2-space indentation', async () => {
  const status = {
    overall: 'awake',
    box: 'reachable',
    box_probe: {},
    last_tick: { ts: NOW_FIXED, age_s: 0, source: 'test' },
    last_rewire: { mtime: NOW_FIXED, age_s: 0, source: 'test' },
    last_relay: { source: 'test' },
    portal_freshness: { ts: NOW_FIXED, age_s: 0, label: 'test', source: 'test' },
    doorbell_recent: { source: 'test' },
    daemons: { source: 'test' },
  };

  const json = renderAwakeJson(status);
  assert.match(json, /^  "/m, 'should have 2-space indentation');
});

test('gatherAwakeStatus with watermark path override', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-watermark-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));
  const watermarkPath = join(stateDir, '.probe-watermark');

  writeFileSync(watermarkPath, 'watermark content');
  writeFileSync(join(stateDir, '.doorbell.pid'), String(process.pid));

  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: NOW_FIXED }));

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: { unreachable: true },
    WATERMARK_PATH: watermarkPath,
  });

  assert(status.watermark);
});

test('daemons field: doorbell_watch alive/dead based on pid', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-daemons-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));

  writeFileSync(join(stateDir, '.doorbell.pid'), String(process.pid));
  writeFileSync(join(stateDir, '.relay-fastpoll.pid'), '999999999');

  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: NOW_FIXED }));

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: { unreachable: true },
  });

  assert.equal(status.daemons.doorbell_watch, 'alive');
  assert.equal(status.daemons.relay_fastpoll, 'dead');
});

test('box_probe field: all subkeys present', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'test-probe-'));
  const repoRoot = mkdtempSync(join(tmpdir(), 'test-repo-'));

  await mkdir(join(repoRoot, 'portal'), { recursive: true });
  writeFileSync(join(repoRoot, 'portal', 'live-state.json'), JSON.stringify({ ts: NOW_FIXED }));

  const probeStub = {
    wslRunning: 'Ubuntu-24.04',
    wslUptimeS: 3600,
    backendHttpCode: 200,
    backendLatencyS: 0.042,
    backendBody: 'test body',
    tickMtime: 1234567890,
    tickContent: 'test tick',
    rewireMtime: 9876543210,
  };

  const status = await gatherAwakeStatus({
    STATE_DIR: stateDir,
    REPO_ROOT: repoRoot,
    NOW: NOW_FIXED,
    PROBE_STUB: probeStub,
  });

  assert('wsl_running' in status.box_probe);
  assert('wsl_uptime_s' in status.box_probe);
  assert('backend_http_code' in status.box_probe);
  assert('backend_latency_s' in status.box_probe);
  assert('backend_body' in status.box_probe || 'probe_parse_error' in status.box_probe);
  assert('tick_content' in status.box_probe);
  assert('tick_mtime' in status.box_probe);
  assert('rewire_mtime' in status.box_probe);
});
