// Phase 7A follow-up: doorbell SSH-relay fanout tests — MAX-WRITTEN (QA separation:
// the builder must not edit this file or its assertions). Mirrors the approved
// spec rev.2 at goal hidden_files/doorbell-ssh-relay-spec-v1.md.
//
// Interface under test (all from ../scripts/doorbell-ssh-relay.mjs):
//   encodeRows(rows)              -> base64 of "\n"-joined row strings
//   buildInnerScript(eventB64)     -> box-side shell script (event b64 embedded single-quoted)
//   buildRemoteCommand(innerScript)-> fixed-shape wsl.exe command, entire inner script base64'd
//   runRelay({ stateDir, execFn, nowMs }) -> Promise; NEVER throws;
//        execFn: async (remoteCommand) => ({ code, stdout, stderr })
//   runSshRelay(remoteCommand)     -> the real transport (module's default execFn)
//   SSH_ARGS                       -> base ssh argv for test-side box probes
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  encodeRows,
  buildInnerScript,
  REMOTE_COMMAND,
  runRelay,
  runSshRelay,
  SSH_ARGS,
} from '../scripts/doorbell-ssh-relay.mjs';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const execFileP = promisify(execFile);
const NOW = 1729650000000;
const STATE_FILE = '.doorbell-ssh-relay.state';
const EVENT_LOG = 'doorbell-events.jsonl';

const freshDir = () => mkdtempSync(join(tmpdir(), 'brain-relay-'));
const writeState = (dir, obj) => writeFileSync(join(dir, STATE_FILE), JSON.stringify(obj));
const readState = (dir) => JSON.parse(readFileSync(join(dir, STATE_FILE), 'utf8'));
const writeEvents = (dir, n) => {
  const rows = Array.from({ length: n }, (_, i) =>
    JSON.stringify({ kind: 'push', detail: `sha12-${String(i).padStart(3, '0')}`, sha12: `abc${i}`, at: '2026-10-22T23:00:00Z' }));
  writeFileSync(join(dir, EVENT_LOG), rows.join('\n') + '\n');
  return rows;
};
const captureStderr = async (fn) => {
  const orig = console.error;
  let out = '';
  console.error = (...a) => { out += a.join(' ') + '\n'; };
  try { await fn(); } finally { console.error = orig; }
  return out;
};

// 1: encodeRows round-trip byte-identical (line-terminated: rows never glue)
test('encodeRows round-trips rows byte-identically', () => {
  const rows = ['{"kind":"push","detail":"abc123"}', '{"kind":"inbox","detail":"foo.md"}'];
  const enc = encodeRows(rows);
  assert.equal(Buffer.from(enc, 'base64').toString('utf8'), rows.join('\n') + '\n');
  assert.equal(encodeRows([]), '');
});

// 2: b64 alphabet assertion — the embedded payload cannot break single quotes
test('buildInnerScript embeds the payload in the b64 alphabet only', () => {
  const enc = encodeRows(['{"kind":"push","detail":"x"}']);
  const inner = buildInnerScript(enc);
  assert.ok(inner.includes(`'${enc}'`), 'payload embedded single-quoted');
  const m = inner.match(/echo '([^']+)' \| base64 -d/);
  assert.ok(m, 'inner script has the pinned echo-pipe-decode line');
  assert.match(m[1], /^[A-Za-z0-9+/=]+$/, 'payload is b64-alphabet only');
});

// 3: the remote command is 100% fixed — zero variable content, zero quoting
// surface (the script travels over the ssh channel's stdin, not the argv)
test('REMOTE_COMMAND is the fixed quote-free box invocation', () => {
  assert.equal(REMOTE_COMMAND, 'wsl.exe -d Ubuntu-24.04 -u root sh');
  assert.match(REMOTE_COMMAND, /^[A-Za-z0-9_.exe \-]+$/, 'no quotes, no variables');
});
test('buildInnerScript carries the pinned box contract', () => {
  const inner = buildInnerScript(encodeRows(['r']));
  assert.ok(inner.includes('set -e'), 'set -e present');
  assert.ok(inner.includes('cd /root/brain/local-max/runtime/v1'), 'pinned runtime dir');
  assert.ok(inner.includes('|| exit 4'), 'cd failure exits 4');
  assert.ok(inner.includes('-mmin -15'), '15-min fresh-lock check');
  assert.ok(inner.includes('doorbell-relay.jsonl'), 'audit log name');
  assert.ok(inner.includes('touch .wake-requested'), 'wake flag touch');
  const appendAt = inner.indexOf('>> doorbell-relay.jsonl');
  const touchAt = inner.indexOf('touch .wake-requested');
  assert.ok(appendAt !== -1 && touchAt !== -1 && appendAt < touchAt,
    'append-then-touch order is load-bearing');
});

// 4: exit 3 (LOCK_HELD) -> no advance, consecutiveFailures=1, no throw
test('exit 3 LOCK_HELD: no seen advance, failure counted, never throws', async () => {
  const dir = freshDir();
  try {
    writeEvents(dir, 3);
    writeState(dir, { seen: 1, relayed: 0, consecutiveFailures: 0, lastSuccess: 0, lastAbandoned: 0 });
    let calls = 0;
    const execFn = async () => { calls++; return { code: 3, stdout: 'LOCK_HELD mtime=1729650000', stderr: '' }; };
    const err = await captureStderr(() => runRelay({ stateDir: dir, execFn, nowMs: NOW }));
    assert.equal(calls, 1);
    const st = readState(dir);
    assert.equal(st.seen, 1, 'seen not advanced');
    assert.equal(st.consecutiveFailures, 1, 'failure counted');
    assert.equal(st.relayed, 0, 'relayed untouched');
    assert.ok(err.includes('LOCK_HELD'), 'lock outcome logged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 5: ssh failure/timeout -> no advance, no throw, error logged
test('ssh failure: no seen advance, never throws, error logged', async () => {
  const dir = freshDir();
  try {
    writeEvents(dir, 3);
    writeState(dir, { seen: 1, relayed: 2, consecutiveFailures: 0, lastSuccess: 0, lastAbandoned: 0 });
    const execFn = async () => { throw new Error('ssh: connect timeout'); };
    const err = await captureStderr(() => runRelay({ stateDir: dir, execFn, nowMs: NOW }));
    const st = readState(dir);
    assert.equal(st.seen, 1, 'seen not advanced');
    assert.equal(st.consecutiveFailures, 1, 'failure counted');
    assert.ok(err.toLowerCase().includes('fail'), 'failure logged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 6: exit 0 -> seen=current, relayed+=n, failures reset, lastSuccess set
test('exit 0: seen advances, counters reset, lastSuccess stamped', async () => {
  const dir = freshDir();
  try {
    writeEvents(dir, 5);
    writeState(dir, { seen: 1, relayed: 7, consecutiveFailures: 4, lastSuccess: 111, lastAbandoned: 0 });
    const execFn = async (script) => {
      assert.ok(typeof script === 'string' && script.startsWith('set -e'),
        'execFn receives the box-side script (piped over ssh stdin)');
      return { code: 0, stdout: 'RELAYED\n', stderr: '' };
    };
    await runRelay({ stateDir: dir, execFn, nowMs: NOW });
    const st = readState(dir);
    assert.equal(st.seen, 5, 'seen = current line count');
    assert.equal(st.relayed, 11, 'relayed += new rows (7+4)');
    assert.equal(st.consecutiveFailures, 0, 'failures reset');
    assert.equal(st.lastSuccess, NOW, 'lastSuccess stamped');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 7: zero new rows -> execFn never called, { relayed: 0 }
test('zero new rows: no ssh call, relayed 0', async () => {
  const dir = freshDir();
  try {
    writeEvents(dir, 3);
    writeState(dir, { seen: 3, relayed: 3, consecutiveFailures: 0, lastSuccess: 0, lastAbandoned: 0 });
    let called = false;
    const execFn = async () => { called = true; return { code: 0, stdout: 'RELAYED', stderr: '' }; };
    const res = await runRelay({ stateDir: dir, execFn, nowMs: NOW });
    assert.equal(res.relayed, 0);
    assert.equal(called, false, 'execFn never called');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 8: 10 consecutive failures -> ABANDONED, seen advanced, counter reset
test('10th consecutive failure: ABANDONED, seen advanced, counter reset', async () => {
  const dir = freshDir();
  try {
    writeEvents(dir, 2);
    writeState(dir, { seen: 0, relayed: 0, consecutiveFailures: 9, lastSuccess: 0, lastAbandoned: 0 });
    const execFn = async () => ({ code: 1, stdout: '', stderr: 'boom' });
    const err = await captureStderr(() => runRelay({ stateDir: dir, execFn, nowMs: NOW }));
    const st = readState(dir);
    assert.equal(st.seen, 2, 'seen advanced past the poisoned batch');
    assert.equal(st.consecutiveFailures, 0, 'counter reset');
    assert.equal(st.lastAbandoned, NOW, 'abandon stamped');
    assert.ok(err.includes('ABANDONED'), 'ABANDONED logged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 9: current < seen (log rotated) -> EVENT_LOG_ROTATED, seen reset, no ssh
test('log rotation: EVENT_LOG_ROTATED, seen reset, no ssh call', async () => {
  const dir = freshDir();
  try {
    writeEvents(dir, 4);
    writeState(dir, { seen: 10, relayed: 10, consecutiveFailures: 0, lastSuccess: 0, lastAbandoned: 0 });
    let called = false;
    const execFn = async () => { called = true; return { code: 0, stdout: 'RELAYED', stderr: '' }; };
    const err = await captureStderr(() => runRelay({ stateDir: dir, execFn, nowMs: NOW }));
    const st = readState(dir);
    assert.equal(st.seen, 4, 'seen reset to current');
    assert.equal(called, false, 'no ssh call');
    assert.ok(err.includes('EVENT_LOG_ROTATED'), 'rotation logged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 10: corrupt state file -> exit 2, zero writes
test('corrupt state file: exit 2, zero writes, no ssh call', async () => {
  const dir = freshDir();
  try {
    const rows = writeEvents(dir, 3);
    const beforeEvents = readFileSync(join(dir, EVENT_LOG), 'utf8');
    writeFileSync(join(dir, STATE_FILE), 'not-json{{{');
    const beforeState = readFileSync(join(dir, STATE_FILE), 'utf8');
    let called = false;
    const execFn = async () => { called = true; return { code: 0, stdout: 'RELAYED', stderr: '' }; };
    const res = await runRelay({ stateDir: dir, execFn, nowMs: NOW });
    assert.equal(res.ok, false);
    assert.equal(res.exitCode, 2, 'fail-closed exit 2');
    assert.equal(called, false, 'no ssh call');
    assert.equal(readFileSync(join(dir, EVENT_LOG), 'utf8'), beforeEvents, 'event log untouched');
    assert.equal(readFileSync(join(dir, STATE_FILE), 'utf8'), beforeState, 'state file untouched');
    assert.deepEqual(rows.length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 12: LIVE box proof — real SSH through the module's own transport.
// Fails loudly on any quoting/transport break (never silently). Requires the
// office-box SSH recipe (pinned in AGENTS.md); box was HEALTHY this run.
test('LIVE box: relay appends rows + touches .wake-requested; fresh lock -> exit 3, no touch, no append', async (t) => {
  // Environment gate (A11 CI fix, 2026-10-26): this proof needs the pinned
  // box SSH key + the tailnet egress proxy, which exist only on the VM.
  // Anywhere else (GitHub runners) it skips instead of failing.
  if (!existsSync('/home/hatch/.ssh/office-box')) {
    t.skip('box SSH route not available in this environment');
    return;
  }
  const marker1 = `relay-live-${Date.now()}-a`;
  const rows1 = [
    JSON.stringify({ kind: 'test-relay', detail: marker1, sha12: 'live0001abcd', at: '2026-10-23T06:50:00Z' }),
  ];
  const box = (sh) => execFileP('ssh', [...SSH_ARGS,
    `wsl.exe -d Ubuntu-24.04 -u root sh -c "cd /root/brain/local-max/runtime/v1 && ${sh}"`]);

  // happy path: real relay of fixture rows (script piped over ssh stdin)
  const r1 = await runSshRelay(buildInnerScript(encodeRows(rows1)));
  assert.equal(r1.code, 0, `relay exit 0 (stderr: ${r1.stderr})`);
  assert.ok(r1.stdout.includes('RELAYED'), 'box printed RELAYED');
  const probe1 = await box(`tail -n 2 doorbell-relay.jsonl 2>/dev/null; [ -f .wake-requested ] && echo WAKE_OK || echo WAKE_ABSENT`);
  assert.ok(probe1.stdout.includes(marker1), 'fixture row appended to box relay log');
  assert.ok(probe1.stdout.includes('WAKE_OK'), '.wake-requested touched on the box');

  // lock path: fresh .wake-lock -> exit 3, no touch, no append; lock removed after
  const marker2 = `relay-live-${Date.now()}-b`;
  await box('touch .wake-lock && rm -f .wake-requested');
  try {
    const r2 = await runSshRelay(buildInnerScript(encodeRows([
      JSON.stringify({ kind: 'test-relay', detail: marker2, sha12: 'live0002abcd', at: '2026-10-23T06:51:00Z' }),
    ])));
    assert.equal(r2.code, 3, `fresh lock -> exit 3 (stdout: ${r2.stdout}, stderr: ${r2.stderr})`);
    assert.ok(r2.stdout.includes('LOCK_HELD'), 'LOCK_HELD reported');
    const probe2 = await box(`( [ -f .wake-requested ] && echo WAKE_PRESENT || echo WAKE_ABSENT ); grep -c -F '${marker2}' doorbell-relay.jsonl 2>/dev/null || echo GREP0`);
    assert.ok(probe2.stdout.includes('WAKE_ABSENT'), 'no .wake-requested touch under lock');
    assert.ok(probe2.stdout.includes('GREP0'), 'locked batch not appended to box relay log');
  } finally {
    await box('rm -f .wake-lock');
  }
});
