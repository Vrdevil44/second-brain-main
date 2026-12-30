#!/usr/bin/env node
// doorbell-ssh-relay.mjs — LOCAL-ONLY; VM-side fanout for the 7A JIT doorbell.
// Relays new doorbell-events.jsonl rows to the office box over SSH. Box writes are
// confined to /root/brain/local-max/runtime/v1/ (doorbell-relay.jsonl append +
// .wake-requested touch only); never writes knowledge/, inbox/, or portal/.
// Fail-open: every failure is logged and swallowed; the VM event log stays canonical.
// Transport: one ssh call per sweep. The box-side script is piped over the ssh
// channel's stdin; the remote command is 100% fixed (REMOTE_COMMAND) — zero
// variable content, zero quoting surface, no command-length ceiling.
// Delivery (M6): at-least-once. The .wake-requested signal is idempotent (touch = touch).
// Audit rows may duplicate if the box prints RELAYED but the VM crashes before
// seen advances — duplicates are cosmetic and traceable by sha12/timestamps.
// Seen advances exactly-once per clean success (exit 0 = RELAYED received).
// Zero dependencies (node builtins only). Spec: doorbell-ssh-relay-spec-v1.md rev.2.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const STATE_NAME = '.doorbell-ssh-relay.state';
const EVENT_LOG_NAME = 'doorbell-events.jsonl';
const ABANDON_AFTER = 10;
// The box-side script travels over the SSH channel as STDIN, not as a
// command-line argument (a 277-row / 62KB backlog failed live as ssh exit 255
// "exec request failed on channel 0" and wsl.exe "The command line is too
// long" — the box caps command length far below any backlog). The remote
// command is therefore 100% FIXED — zero variable content, zero quoting
// surface (stronger than base64-on-the-command-line).
export const REMOTE_COMMAND = 'wsl.exe -d Ubuntu-24.04 -u root sh';
// Node-side ceiling stays under the watch.sh hook's `timeout 25`.
const SSH_TIMEOUT_MS = 20000;

export const SSH_ARGS = [
  '-i', '/home/hatch/.ssh/office-box',
  '-o', 'ProxyCommand=nc -X connect -x hatch-egress-proxy:3130 %h %p',
  '-o', 'BatchMode=yes',
  '-o', 'UserKnownHostsFile=/home/hatch/.ssh/known_hosts',
  '-o', 'ConnectTimeout=10',
  'Test@100.106.133.39',
];

export function encodeRows(rows) {
  if (!rows || rows.length === 0) return '';
  // Trailing newline: every relay append is line-terminated, so rows never
  // glue together in the box audit log (found live: 4 test rows concatenated).
  return Buffer.from(rows.join('\n') + '\n', 'utf8').toString('base64');
}

export function buildInnerScript(eventB64) {
  return `set -e
cd /root/brain/local-max/runtime/v1 || exit 4
if [ -n "$(find .wake-lock -mmin -15 2>/dev/null || true)" ]; then
  echo "LOCK_HELD mtime=$(stat -c %Y .wake-lock 2>/dev/null || echo unknown)"
  exit 3
fi
echo '${eventB64}' | base64 -d >> doorbell-relay.jsonl
if [ "$(wc -l < doorbell-relay.jsonl)" -gt 20000 ]; then
  tail -n 10000 doorbell-relay.jsonl > doorbell-relay.jsonl.tmp &&
    mv doorbell-relay.jsonl.tmp doorbell-relay.jsonl
fi
touch .wake-requested
echo RELAYED
`;
}

export function buildRemoteCommand(innerScript) {
  const b64 = Buffer.from(innerScript, 'utf8').toString('base64');
  return `wsl.exe -d Ubuntu-24.04 -u root sh -c "echo ${b64} | base64 -d | sh"`;
}

export function runSshRelay(innerScript) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('ssh', [...SSH_ARGS, REMOTE_COMMAND]);
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: String((err && err.message) || err) });
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code, errMsg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr: stderr || errMsg || '' });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      finish(-1, 'ssh relay timed out');
    }, SSH_TIMEOUT_MS);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => finish(-1, String((err && err.message) || err)));
    child.on('close', (code) => finish(typeof code === 'number' ? code : -1));
    child.stdin.on('error', () => { /* ssh went away; close/error follows */ });
    try {
      child.stdin.write(innerScript);
      child.stdin.end();
    } catch (err) {
      finish(-1, String((err && err.message) || err));
    }
  });
}

const ZERO_STATE = () => ({ seen: 0, relayed: 0, consecutiveFailures: 0, lastSuccess: 0, lastAbandoned: 0 });

function readState(path) {
  if (!existsSync(path)) return ZERO_STATE();
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('state not an object');
  return { ...ZERO_STATE(), ...parsed };
}

function writeStateAtomic(path, state) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, path);
}

function readEventLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim() !== '');
}

export async function runRelay({ stateDir, execFn, nowMs } = {}) {
  try {
    stateDir = stateDir || process.env.WATCH_DIR || join(homedir(), 'workspace', 'brain-bridge');
    execFn = execFn || runSshRelay;
    nowMs = nowMs ?? Date.now();
    const statePath = join(stateDir, STATE_NAME);

    let state;
    try {
      state = readState(statePath);
    } catch (err) {
      console.error(`doorbell-ssh-relay: corrupt state file, fail-closed: ${err.message}`);
      return { ok: false, exitCode: 2, relayed: 0 };
    }

    const lines = readEventLines(join(stateDir, EVENT_LOG_NAME));
    const current = lines.length;
    let dirty = false;
    if (current < state.seen) {
      console.error(`doorbell-ssh-relay: EVENT_LOG_ROTATED (seen=${state.seen} current=${current})`);
      state.seen = current;
      dirty = true;
    }

    const newRows = lines.slice(state.seen, current);
    if (newRows.length === 0) {
      if (dirty) writeStateAtomic(statePath, state);
      return { ok: true, relayed: 0, exitCode: 0 };
    }

    let reason = null;
    try {
      // execFn receives the box-side SCRIPT; the default pipes it to the box
      // over the ssh channel's stdin (see REMOTE_COMMAND above).
      const r = await execFn(buildInnerScript(encodeRows(newRows)));
      if (r.code === 0) {
        state.seen = current;
        state.relayed += newRows.length;
        state.consecutiveFailures = 0;
        state.lastSuccess = nowMs;
        console.error(`doorbell-ssh-relay: RELAYED ${newRows.length} row(s)`);
      } else if (r.code === 3) {
        reason = `LOCK_HELD ${String(r.stdout || '').trim()}`;
        console.error(`doorbell-ssh-relay: ${reason}`);
      } else {
        reason = `exit ${r.code}: ${String(r.stderr || r.stdout || '').trim()}`;
        console.error(`doorbell-ssh-relay: failed: ${reason}`);
      }
    } catch (err) {
      reason = err && err.message ? err.message : String(err);
      console.error(`doorbell-ssh-relay: failed: ${reason}`);
    }

    if (reason !== null) {
      state.consecutiveFailures += 1;
      if (state.consecutiveFailures >= ABANDON_AFTER) {
        state.seen = current;
        state.consecutiveFailures = 0;
        state.lastAbandoned = nowMs;
        console.error(`doorbell-ssh-relay: ABANDONED after ${ABANDON_AFTER} attempts: ${reason}`);
      }
    }

    writeStateAtomic(statePath, state);
    return { ok: true, relayed: reason === null ? newRows.length : 0, exitCode: 0 };
  } catch (err) {
    console.error(`doorbell-ssh-relay: internal error: ${err && err.message ? err.message : err}`);
    return { ok: false, exitCode: 1, relayed: 0 };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args.includes('--hook') || args.includes('--json')) {
    const res = await runRelay();
    if (args.includes('--json')) console.log(JSON.stringify(res));
    process.exitCode = res.exitCode ?? 0;
  } else {
    console.error('usage: doorbell-ssh-relay.mjs --hook [--json]');
    process.exitCode = 64;
  }
}
