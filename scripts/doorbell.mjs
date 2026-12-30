#!/usr/bin/env node
// doorbell.mjs — Phase 7A: JIT doorbell path.
// LOCAL-ONLY — VM-local notice machinery. Watches the two existing detection
// streams (inbox-watch.log, fastpoll.log) via MARKER-FILE tailing and rings a
// doorbell event for every new detection. His JIT rule (2026-10-16): any
// upload/share/dump from anywhere must be detected immediately, doorbell-style.
// JIT applies ONLY to sync; intelligence keeps growing on its own track.
//
// NOTICE-ONLY (his hard rule): the doorbell never moves, parses, or processes
// files; processing stays with the organizer / sync machinery. It never writes
// knowledge/, inbox/, or portal/ — only VM-local state under STATE_DIR.
// The doorbell emits on detection complete, never inline in the sync path,
// so sync is never slowed.
//
// CRASH-SAFE EXACTLY-ONCE: every detection line is hashed (sha12). A marker
// file .doorbell-markers/<sha12>.json is written atomically BEFORE the event is
// emitted. Restarts see the marker and skip — duplicates are impossible. The
// worst crash case is at-most-once emission, and the marker itself holds the
// full event, so a claimed-but-unemitted event stays auditable.
//
// Markers rotate: files older than MARKER_TTL_DAYS (default 30) are pruned at
// the END of each run (after the emit pass, so a marker that just deduped a
// re-seen line still protects that line within the run).
//
// CHANNEL: detection -> event log on the VM (doorbell-events.jsonl) ->
// scripts/doorbell-ssh-relay.mjs carries events over SSH -> box
// doorbell-relay.jsonl + .wake-requested file -> the backend watches
// .wake-requested and fans out to its event hub. doorbell.mjs itself makes NO
// HTTP call; every event is stamped channel='ssh-relay'.
import { readFileSync, writeFileSync, appendFileSync, renameSync, readdirSync, mkdirSync, existsSync, statSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir, homedir } from 'node:os';

// ---------- constants ----------
const DEFAULT_STATE_DIR = join(homedir(), 'workspace', 'brain-bridge');
const DEFAULT_MARKER_TTL_DAYS = 30;
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

// ---------- line parsing ----------
const INBOX_RE = /^(\S+)\s+new:\s+(\S+)/;                    // '2026-10-18T07:25:45Z new: foo.md (381 bytes)'
const PUSH_RE = /^(\S+)\s+change detected \(([0-9a-f]+)\)/;  // '2026-10-18T08:35:18Z change detected (abc123) -> running relay.sh'

export function parseDetectionLine(line) {
  const s = String(line || '');
  let m = s.match(INBOX_RE);
  if (m && m[2]) return { kind: 'inbox', detected_at: m[1], detail: m[2] };
  m = s.match(PUSH_RE);
  if (m && m[2]) return { kind: 'push', detected_at: m[1], detail: m[2] };
  return null;
}

// ---------- small fs helpers ----------
function readLines(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.length > 0);
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

// ---------- the sweep ----------
export async function runDoorbell(env = {}) {
  const stateDir = env.STATE_DIR || DEFAULT_STATE_DIR;
  const inboxLog = env.INBOX_LOG || join(stateDir, 'inbox-watch.log');
  const pushLog = env.PUSH_LOG || join(stateDir, 'fastpoll.log');
  const ttlDays = env.MARKER_TTL_DAYS ?? DEFAULT_MARKER_TTL_DAYS;
  const now = env.NOW || new Date().toISOString();
  const markersDir = join(stateDir, '.doorbell-markers');
  const eventLog = join(stateDir, 'doorbell-events.jsonl');

  const sources = [
    { path: inboxLog, key: 'inbox' },
    { path: pushLog, key: 'push' },
  ];
  const scanned = { inbox: 0, push: 0 };
  const emitted = [];
  let skipped = 0;

  for (const src of sources) {
    const lines = readLines(src.path);
    scanned[src.key] = lines.length;
    for (const line of lines) {
      const det = parseDetectionLine(line);
      if (!det) continue; // startup/baseline/fail-streak/relay-ok lines are not detections
      const sha12 = sha256(line).slice(0, 12);
      const markerPath = join(markersDir, `${sha12}.json`);
      if (existsSync(markerPath)) { skipped++; continue; } // already rang — exactly-once
      const event = {
        detected_at: det.detected_at,
        kind: det.kind,
        detail: det.detail,
        doorbell_at: now,
        sha12,
        channel: 'ssh-relay',
      };
      // Marker FIRST (crash-safe idempotency), then emit.
      atomicWrite(markerPath, JSON.stringify({ ...event, status: 'claimed' }) + '\n');
      appendFileSync(eventLog, JSON.stringify(event) + '\n');
      // The marker holds the full event for audit.
      atomicWrite(markerPath, JSON.stringify({ ...event, status: 'emitted' }) + '\n');
      emitted.push(event);
    }
  }

  // Rotation AFTER the emit pass: a marker that just deduped a re-seen line
  // still protected that line within this run.
  const cutoff = Date.now() - ttlDays * 24 * 3600 * 1000;
  if (existsSync(markersDir)) {
    for (const f of readdirSync(markersDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        if (statSync(join(markersDir, f)).mtimeMs < cutoff) unlinkSync(join(markersDir, f));
      } catch { /* best-effort */ }
    }
  }

  return { scanned, emitted, skipped };
}

// ---------- event reads (CLI) ----------
export function readRecentEvents(stateDir, limit = 20) {
  const lines = readLines(join(stateDir || DEFAULT_STATE_DIR, 'doorbell-events.jsonl'));
  const events = [];
  for (const l of lines) {
    try {
      const e = JSON.parse(l);
      if (e && e.kind) events.push(e);
    } catch { /* ignore corrupt rows */ }
  }
  return events.slice(-Math.max(1, limit));
}

// ---------- rendering ----------
export function renderText(events) {
  if (!events.length) return 'doorbell: no events recorded';
  return events.map((e) =>
    `${e.doorbell_at} [${e.kind}] ${e.detail} (detected ${e.detected_at}, via ${e.channel || 'n/a'})`
  ).join('\n');
}

export function renderJson(events) {
  return JSON.stringify(events, null, 2);
}

// ---------- direct-run main (one sweep; the watcher loop calls this) ----------
if (process.argv[1] && process.argv[1].endsWith('doorbell.mjs')) {
  const env = {
    STATE_DIR: process.env.DOORBELL_STATE_DIR,
    INBOX_LOG: process.env.DOORBELL_INBOX_LOG,
    PUSH_LOG: process.env.DOORBELL_PUSH_LOG,
    NOW: process.env.BRAIN_NOW,
    MARKER_TTL_DAYS: process.env.DOORBELL_MARKER_TTL_DAYS ? parseInt(process.env.DOORBELL_MARKER_TTL_DAYS, 10) : undefined,
  };
  runDoorbell(env).then((r) => {
    const ts = new Date().toISOString();
    console.log(`${ts} doorbell sweep: scanned inbox=${r.scanned.inbox} push=${r.scanned.push} emitted=${r.emitted.length} skipped=${r.skipped}`);
    for (const e of r.emitted) console.log(`${ts} rang: [${e.kind}] ${e.detail}`);
  }).catch((e) => { console.error(`doorbell sweep failed: ${e.message}`); process.exitCode = 1; });
}

// ---------- CLI args ----------
export function parseArgs(argv) {
  const a = { limit: 20 };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') { a.json = true; continue; }
    if (t === '--limit') {
      const v = argv[++i];
      if (v === undefined || !/^\d+$/.test(v)) return { error: 'missing value: --limit' };
      a.limit = parseInt(v, 10);
      continue;
    }
    return { error: `unknown flag: ${t}` };
  }
  return a;
}
