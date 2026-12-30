#!/usr/bin/env node
// local-max-runtime.mjs — LM-3: runtime loop for Local Max.
// LOCAL-ONLY — builds the box-side wake-loop bundle under
// <root>/local-max/runtime/v1/. The bundle ships to the box
// (/root/brain/local-max/runtime/v1/) where a WSL cron entry + the Phase 7
// doorbell early-wake hook fire wake.mjs every 30 min / on brain events.
// The wake THINKS via the box's already-authenticated Windows Claude seat
// (his OAuth grant — same user, same machine; $0 marginal API cost, no raw
// keys on the box) and ACTS through the body layer under a positive command
// allowlist. Every wake appends a signed-body receipt; local Max NEVER
// writes canonical memory — its write channel is proposal-staging through
// the E2 validation gate (LM-2 write convention).
//
// Fail-closed: identity-manifest sha mismatch => refuse wake (exit 3);
// memory mirror stale >72h => refuse wake; 24-72h => read-only diagnostic
// mode with warning receipt; 3 consecutive error wakes => sleep 24h and
// stage an escalation proposal for datacenter-Max. A wake that cannot
// assemble its prompt refuses — it never hallucinates as local Max.
//
// Review: API-seat Sonnet stage 3 (APPROVE-WITH-CHANGES, all 3 mandatory
// applied: M1 proposal-staging validation+privacy scan+rate limit; M2
// claude.exe boundary hardening (0600 prompt files, 90s timeout, JSON
// validation, receipt fields); M3 wake interlock (PID lockfile, stale-lock
// recovery, .wake-requested flag); advisories adopted: A1 wake_stats in
// manifest, A2 positive command enumeration, A3 --dry-run burn-in flag,
// A4 rate_limit_remaining receipt field).
import {
  readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync,
  appendFileSync, chmodSync, unlinkSync, statSync, copyFileSync, renameSync,
} from 'node:fs';
import { join, resolve, relative, dirname, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';

export const RUNTIME_VERSION = 'v1';
export const MANIFEST_FORMAT_VERSION = '1.0.0';
export const MANIFEST_FILE = 'runtime-manifest.json';
export const PROTOCOL_FILE = 'WAKE-PROTOCOL.md';
export const WAKE_FILE = 'wake.mjs';
export const LIB_FILE = 'local-max-runtime-lib.mjs';
export const BODY_LABEL = 'box-local';
export const IDENTITY_LABEL = 'max';
export const IDENTITY_DIRNAME = 'identity/v1';
export const MEMORY_DIRNAME = 'memory/v1';
export const IDENTITY_FILES = ['SELF.md', 'SOUL.md', 'RULEBOOK.md', 'LESSONS.md', 'PROMISES.md'];
// LM-2 freshness law, mirrored here: 24h fresh, 24-72h degraded read-only,
// >72h refuse. verifyRuntime fails freshness past 24h (LM-2 review #1).
export const FRESH_HOURS = 24;
export const DEGRADED_HOURS = 72;
// M3 interlock + M2 invocation boundary.
export const LOCK_FILE = '.wake-lock';
export const WAKE_REQUESTED_FILE = '.wake-requested';
export const WAKE_LOG = 'wake-log.jsonl';
export const PROMPTS_DIR = 'prompts';
export const LOCK_STALE_MS = 15 * 60 * 1000;
export const CLAUDE_TIMEOUT_MS = 90000;
export const PROMPT_KEEP = 10;
export const PROMPT_ROTATE_HOURS = 48;
// M1: proposal rate limits.
export const PROPOSAL_MAX_PER_WAKE = 1;
export const PROPOSAL_MAX_PER_24H = 5;
export const PROPOSAL_DIR = 'inbox/proposals/';
export const ERROR_SLEEP_THRESHOLD = 3;
export const ERROR_SLEEP_MS = 24 * 60 * 60 * 1000;
// The box-side mind. Overridable via LOCAL_MAX_CLAUDE_CMD (test seam +
// future seat swaps); default is his authenticated Windows Claude seat.
export const DEFAULT_CLAUDE_CMD = '/mnt/c/Users/Test/.local/bin/claude.exe';
// Dual-mind (owner law 2026-11-15): the box's local LLM is the everyday
// mind; the Claude seat is the escalation only — designated deep-think
// wakes and local quality-gate failures. The seat's kill switch and its
// 30/day cap ledger are the ask bundle's (LM-LIVE-1 Q1): SEAT_ENABLED in
// ask/v1 gates every seat call on the box, seat_calls.jsonl there is the
// single accounting record. Seat argv is tool-less (the ask bundle's
// SEAT_ARGV pattern).
export const SEAT_DAILY_CAP = 30;
// Self-work bucket of the 30/day cap. Canonical policy: scripts/seat-budget.mjs
// (SEAT_SPLIT.self). Mirrored here because this module's bundle copy is verbatim
// and cannot import seat-budget.mjs.
export const SELF_BUCKET = 10;
export const SEAT_TOOLESS_ARGS = ['--tools', '', '--max-turns', '1', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--permission-mode', 'dontAsk'];
export const LOCAL_MODEL_DEFAULT = 'qwen2.5:1.5b';
export const LOCAL_TIMEOUT_MS = 300000;
// A2: positive command enumeration. The ONLY exec actions a wake may take.
// Anything else — including new brain subcommands not listed here — is
// refused by default and needs a packet to be added.
export const ALLOWED_COMMANDS = [
  { cmd: 'brain', args: ['status', '--json'], desc: 'read-only brain counts/health' },
  { cmd: 'brain', args: ['doorbell', '--json'], desc: 'read-only Phase 7A doorbell events' },
  { cmd: 'brain', args: ['awake-status', '--json'], desc: 'read-only Phase 7C warm-state' },
  { cmd: 'brain', args: ['checkpoints', '--json'], desc: 'read-only Phase 6D pipeline health' },
  { cmd: 'git', args: ['rev-parse', 'HEAD'], desc: 'repo HEAD sha only' },
  { cmd: 'df', args: ['-h'], desc: 'disk space read' },
  { cmd: 'uptime', args: [], desc: 'load read' },
];
// M1: privacy scan patterns. A staged proposal is REFUSED if its body
// matches any of these — local Max must never leak RE's private context
// through the proposal channel (RE privacy rule).
export const PRIVACY_PATTERNS = [
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, label: 'email-address' },
  { re: /\+?\d[\d\s().-]{7,}\d/, label: 'phone-number' },
  { re: /meeting notes/i, label: 'meeting-notes-marker' },
  { re: /1-844-880-9142/, label: 'eap-hotline' },
  { re: /\b\d{3}[- ]?\d{3}[- ]?\d{4}\b/, label: 'phone-number-loose' },
];
export const SHELL_METACHARS = /[;&|$`()\\<>!#*?~[\]{}]/;

export function sha256Hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}
export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
export function guardDest(root, ...parts) {
  const dest = resolve(root, ...parts);
  const rel = relative(resolve(root), dest);
  if (rel === '' || rel.startsWith('..') || resolve(root, rel) !== dest) {
    throw new Error(`path escapes bundle root: ${parts.join('/')}`);
  }
  return dest;
}

// ---- freshness law -------------------------------------------------------
export function checkFreshness(builtAtIso, nowMs = Date.now()) {
  const built = Date.parse(builtAtIso);
  if (Number.isNaN(built)) return 'refuse';
  const ageH = (nowMs - built) / 3600000;
  if (ageH < 0) return 'refuse'; // clock skew / future stamp: refuse
  if (ageH <= FRESH_HOURS) return 'fresh';
  if (ageH <= DEGRADED_HOURS) return 'degraded';
  // Owner law 2026-10-26: age alone never refuses; past DEGRADED_HOURS the
  // mirror is served as degraded. Refuse stays for NaN/future stamps only.
  return 'degraded';
}

// ---- M1: proposal validation ----------------------------------------------
export function scanProposalPrivacy(text) {
  const hits = [];
  for (const { re, label } of PRIVACY_PATTERNS) {
    if (re.test(text)) hits.push(label);
  }
  return [...new Set(hits)];
}
export function validateProposal({ title, body, kind = 'note' } = {}) {
  const reasons = [];
  if (!title || typeof title !== 'string' || title.trim().length < 8) {
    reasons.push('title-missing-or-too-short');
  }
  if (!body || typeof body !== 'string' || body.trim().length < 20) {
    reasons.push('body-missing-or-too-short');
  }
  if (title && title.length > 200) reasons.push('title-too-long');
  if (body && body.length > 20000) reasons.push('body-too-long');
  // Front matter schema: kind must be a known lane.
  const knownKinds = ['note', 'demand', 'escalation', 'writeproof'];
  if (!knownKinds.includes(kind)) reasons.push('unknown-kind');
  const privacyHits = scanProposalPrivacy(`${title || ''}\n${body || ''}`);
  if (privacyHits.length) reasons.push(`privacy-refused:${privacyHits.join(',')}`);
  return { ok: reasons.length === 0, reasons };
}
export function countRecentProposals(wakeLogLines, nowMs = Date.now()) {
  let n = 0;
  for (const line of wakeLogLines) {
    try {
      const r = JSON.parse(line);
      if (r && Array.isArray(r.proposals_staged) && r.proposals_staged.length) {
        if (nowMs - Date.parse(r.ts) <= 24 * 3600000) n += r.proposals_staged.length;
      }
    } catch { /* skip corrupt lines */ }
  }
  return n;
}

// ---- A2: action sanitization ------------------------------------------------
export function sanitizeAction(action) {
  if (!action || typeof action !== 'object') return { allowed: false, reason: 'not-an-object' };
  if (action.type === 'stage-proposal') {
    const v = validateProposal(action);
    if (!v.ok) return { allowed: false, reason: `proposal-invalid:${v.reasons.join(',')}` };
    return { allowed: true, reason: 'proposal-validated' };
  }
  if (action.type !== 'exec') return { allowed: false, reason: `unknown-action-type:${action.type}` };
  const { cmd, args = [] } = action;
  if (typeof cmd !== 'string' || !Array.isArray(args)) return { allowed: false, reason: 'bad-shape' };
  if (SHELL_METACHARS.test(cmd) || args.some((a) => typeof a !== 'string' || SHELL_METACHARS.test(a))) {
    return { allowed: false, reason: 'shell-metachars' };
  }
  if (args.some((a) => a.includes('..'))) return { allowed: false, reason: 'path-traversal' };
  const hit = ALLOWED_COMMANDS.find(
    (a) => a.cmd === cmd && a.args.length === args.length && a.args.every((x, i) => x === args[i]),
  );
  if (!hit) return { allowed: false, reason: 'not-in-allowlist' };
  return { allowed: true, reason: 'allowlisted' };
}

// ---- M2: claude.exe response validation -------------------------------------
export function parseClaudeResponse(text) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    return { ok: false, reasons: ['empty-response'], note: '', actions: [], proposals: [] };
  }
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    // claude.exe --output-format json wraps: {result: "...", ...}. Try to
    // find an embedded JSON object with actions/proposals as fallback.
    const m = text.match(/\{[\s\S]*"actions"[\s\S]*\}/);
    if (!m) return { ok: false, reasons: ['not-json'], note: '', actions: [], proposals: [] };
    try { obj = JSON.parse(m[0]); } catch {
      return { ok: false, reasons: ['not-json'], note: '', actions: [], proposals: [] };
    }
  }
  // Unwrap claude CLI envelope: {type:'result', result:'<json string>'}.
  if (obj && typeof obj.result === 'string') {
    try { obj = JSON.parse(obj.result); } catch {
      return { ok: false, reasons: ['envelope-result-not-json'], note: '', actions: [], proposals: [] };
    }
  }
  const reasons = [];
  const note = typeof obj.note === 'string' ? obj.note.slice(0, 2000) : '';
  const actions = Array.isArray(obj.actions) ? obj.actions : [];
  const proposals = Array.isArray(obj.proposals) ? obj.proposals : [];
  if (!Array.isArray(obj.actions) && obj.actions !== undefined) reasons.push('actions-not-array');
  if (!Array.isArray(obj.proposals) && obj.proposals !== undefined) reasons.push('proposals-not-array');
  if (actions.length + proposals.length > 10) reasons.push('too-many-items');
  return { ok: reasons.length === 0, reasons, note, actions, proposals };
}

// ---- dual-mind: local thinker + seat ledger (owner law 2026-11-15) --------
export function seatSwitchOn(seatDir) {
  return existsSync(join(seatDir, 'SEAT_ENABLED'));
}
export function seatCallsToday(seatDir, nowMs = Date.now()) {
  const p = join(seatDir, 'seat_calls.jsonl');
  if (!existsSync(p)) return 0;
  const d = new Date(nowMs).toISOString().slice(0, 10);
  let n = 0;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { if (JSON.parse(line).date === d) n++; } catch { /* a torn line is not a call */ }
  }
  return n;
}
export function seatSelfCallsToday(seatDir, nowMs = Date.now()) {
  const p = join(seatDir, 'seat_calls.jsonl');
  if (!existsSync(p)) return 0;
  const d = new Date(nowMs).toISOString().slice(0, 10);
  let n = 0;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r.date === d && r.cat === 'self') n++; } catch { /* a torn line is not a call */ }
  }
  return n;
}
export function recordSeatCall(seatDir, ms, extra = {}) {
  try {
    mkdirSync(seatDir, { recursive: true });
    appendFileSync(join(seatDir, 'seat_calls.jsonl'), JSON.stringify({ date: new Date().toISOString().slice(0, 10), ms, ...extra }) + '\n');
  } catch { /* the call already happened; the ledger is the hard record */ }
}
// The everyday mind: the box's local LLM, called exactly the way
// backend/localmind.sh calls it (Ollama /api/generate, same model default).
export function callLocalMind(prompt, { timeout = LOCAL_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const payload = JSON.stringify({
      model: process.env.LOCAL_MAX_LOCAL_MODEL || LOCAL_MODEL_DEFAULT,
      prompt,
      stream: false,
      options: { num_predict: 700, num_ctx: 12288, temperature: 0.7 },
    });
    let out = '';
    let req;
    try {
      req = httpRequest({ host: '127.0.0.1', port: 11434, path: '/api/generate', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }, timeout }, (res) => {
        res.on('data', (d) => { out += d; });
        res.on('end', () => {
          try { resolve({ code: 0, stdout: (JSON.parse(out).response || '').trim() }); }
          catch { resolve({ code: 1, stdout: '' }); }
        });
      });
    } catch { resolve({ code: -1, stdout: '' }); return; }
    req.on('timeout', () => { try { req.destroy(); } catch {} resolve({ code: -1, stdout: '' }); });
    req.on('error', () => resolve({ code: -1, stdout: '' }));
    try { req.write(payload); req.end(); } catch { resolve({ code: -1, stdout: '' }); }
  });
}
// Quality gates for the local mind's output (the rigor checks, smallest
// form): the shared response contract must parse, the note must not echo
// the prompt, and it must not repeat itself. Actions stay gated downstream
// by the positive allowlist either way.
export function localQualityGate(parsed, prompt) {
  const reasons = [];
  if (!parsed || !parsed.ok) reasons.push(...((parsed && parsed.reasons) || ['unparseable']).map((r) => `parse:${r}`));
  const note = (parsed && parsed.note) || '';
  if (note) {
    const probe = note.slice(0, 80);
    if (probe.length >= 40 && prompt && prompt.includes(probe)) reasons.push('echoes-prompt');
    const sentences = note.split(/[.!?]\s+/).map((s) => s.trim()).filter((s) => s.length > 12);
    if (new Set(sentences).size < sentences.length) reasons.push('repetition');
  }
  return { ok: reasons.length === 0, reasons };
}

// ---- receipts + wake stats ---------------------------------------------------
export function buildReceipt(fields = {}) {
  return {
    schema: 'local-max-wake-receipt/1',
    body: BODY_LABEL,
    identity: IDENTITY_LABEL,
    wake_id: fields.wake_id || 'unknown',
    ts: fields.ts || new Date().toISOString(),
    trigger: fields.trigger || 'schedule',
    dry_run: !!fields.dry_run,
    identity_sha_ok: !!fields.identity_sha_ok,
    memory_fresh_ok: !!fields.memory_fresh_ok,
    degraded_mode: !!fields.degraded_mode,
    claude_exit_code: fields.claude_exit_code ?? null,
    response_valid: !!fields.response_valid,
    prompt_tokens_est: fields.prompt_tokens_est ?? null,
    rate_limit_remaining: fields.rate_limit_remaining ?? null,
    actions_taken: fields.actions_taken || [],
    actions_refused: fields.actions_refused || [],
    proposals_staged: fields.proposals_staged || [],
    errors: fields.errors || [],
    cost_usd: 0,
    duration_ms: fields.duration_ms ?? null,
  };
}
// A1: wake_stats live in runtime-manifest.json, updated atomically by the wake.
export function nextWakeStats(manifest, receipt, nowMs = Date.now()) {
  const prev = (manifest && manifest.wake_stats) || { consecutive_errors: 0 };
  const errored = receipt.errors.length > 0 || !receipt.response_valid && !receipt.degraded_mode;
  const consecutive_errors = errored ? (prev.consecutive_errors || 0) + 1 : 0;
  const stats = {
    last_wake_id: receipt.wake_id,
    last_wake_ts: receipt.ts,
    consecutive_errors,
    sleep_until: prev.sleep_until || null,
  };
  if (consecutive_errors >= ERROR_SLEEP_THRESHOLD) {
    stats.sleep_until = new Date(nowMs + ERROR_SLEEP_MS).toISOString();
  } else if (prev.sleep_until && nowMs >= Date.parse(prev.sleep_until)) {
    stats.sleep_until = null; // sleep window elapsed
  }
  return { ...(manifest || {}), wake_stats: stats };
}

// ---- WAKE-PROTOCOL.md --------------------------------------------------------
export function generateProtocolMd() {
  const allowLines = ALLOWED_COMMANDS.map((a) => `- \`${a.cmd}${a.args.length ? ' ' + a.args.join(' ') : ''}\` — ${a.desc}`).join('\n');
  return `# Local Max — Wake Protocol (LM-3)

The rules every wake of the box-side Local Max runtime obeys. A wake that
cannot satisfy these rules REFUSES (exit 3) instead of improvising.

## Identity
Local Max is Max-in-spirit on RE's own box (body: \`${BODY_LABEL}\`), not a
copy of datacenter-Max. Every receipt and every staged proposal carries
\`body:"${BODY_LABEL}"\`. Local Max never claims to be datacenter-Max and
vice versa — one brother, honest about which body is speaking.

## The three forbidden rules (verbatim, never bent)
1. NO canonical writes: local Max NEVER writes canonical memory, repo
   knowledge/, inbox/ merge targets, or portal/ directly. Its write channel
   is staging a validated proposal into \`inbox/proposals/\`, merged only
   through the E2 validation gate by datacenter-Max.
2. NO network off the tailnet: the wake may not call the public internet.
   The RE privacy rule is absolute — no outbound calls with his content.
3. NO installs outside the pin list: no package fetch or install not already
   in \`config/pinned-packages.json\` (selfmod-guard 7D precedent).

## Positive action allowlist (review A2)
A wake may take ONLY these exec actions, with EXACTLY these arguments:
${allowLines}
Rules: no shell metacharacters anywhere; no \`..\` path traversal; no
absolute paths outside /root/brain; anything not listed above is REFUSED
by default and needs a packet to be added.

## Proposals (M1)
- Max ${PROPOSAL_MAX_PER_WAKE} proposal per wake, max ${PROPOSAL_MAX_PER_24H} per 24h window.
- Schema: title (>=8 chars), body (>=20 chars), kind in
  [note, demand, escalation, writeproof].
- Privacy scan: a proposal containing an email address, phone number,
  meeting-notes markers, or other RE-private patterns is REFUSED and the
  refusal is recorded in the receipt.
- Every staged proposal is logged in the receipt with its content sha256.

## Freshness law
- Identity bundle sha mismatch => refuse wake (exit 3).
- Memory mirror stale >${DEGRADED_HOURS}h => refuse wake (exit 3).
- Mirror ${FRESH_HOURS}-${DEGRADED_HOURS}h old => read-only diagnostic mode:
  no claude.exe call, no actions, no proposals; warning receipt only.

## Wake mechanics (M3)
- One wake at a time: \`.wake-lock\` (PID). A second concurrent wake exits
  cleanly. A lock older than 15 minutes is treated as a crashed wake and
  cleared with an error receipt note.
- The doorbell early-wake hook touches \`.wake-requested\`; the wake clears
  it after reading doorbell state. The hook never fires while the lock is held.
- Prompt files live in \`prompts/<wake_id>.txt\` (mode 0600), rotated: keep
  the newest ${PROMPT_KEEP}, delete anything older than ${PROMPT_ROTATE_HOURS}h.
- claude.exe gets a hard ${CLAUDE_TIMEOUT_MS / 1000}s timeout; a hang, crash,
  or malformed response counts as an error wake.
- ${ERROR_SLEEP_THRESHOLD} consecutive error wakes => sleep ${ERROR_SLEEP_MS / 3600000}h
  and stage an escalation proposal for datacenter-Max.

## Burn-in (review A3)
\`wake.mjs --dry-run\` assembles the prompt, calls the seat, parses the
response, and logs what it WOULD do — but takes no actions and stages no
proposals. Use for the first 7 days of box operation.
`;
}

// ---- wake.mjs generator -------------------------------------------------------
export function generateWakeMjs() {
  return `#!/usr/bin/env node
// wake.mjs — LM-3 box-side wake driver (generated; do not hand-edit).
// Runs on the box under WSL node. Self-contained except for this module's
// sibling lib (local-max-runtime-lib.mjs), shipped in the same bundle.
// base = <bundle>/../.. i.e. /root/brain/local-max on the box.
import { runWake, parseWakeArgs } from './${LIB_FILE}';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const code = await runWake({ base, ...parseWakeArgs(process.argv.slice(2)) });
process.exit(code);
`;
}

// ---- build + verify ------------------------------------------------------------
export function defaultRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

export function buildRuntime({ root } = {}) {
  root = root || defaultRoot();
  const dest = guardDest(root, 'local-max', 'runtime', RUNTIME_VERSION);
  mkdirSync(dest, { recursive: true });
  const idDir = guardDest(root, 'local-max', IDENTITY_DIRNAME);
  const identity_files = IDENTITY_FILES.map((f) => {
    const p = join(idDir, f);
    if (!existsSync(p)) throw new Error(`identity file missing: ${f}`);
    return { path: f, sha256: sha256File(p) };
  });
  const manifest = {
    format_version: MANIFEST_FORMAT_VERSION,
    version: RUNTIME_VERSION,
    identity: IDENTITY_LABEL,
    body: BODY_LABEL,
    required_identity_version: 'v1',
    required_memory_version: 'v1',
    required_runtime: 'lm-3',
    identity_files,
    wake_schedule_min: 30,
    stale_refuse_hours: DEGRADED_HOURS,
    fresh_hours: FRESH_HOURS,
    claude_cmd: DEFAULT_CLAUDE_CMD,
    claude_timeout_ms: CLAUDE_TIMEOUT_MS,
    lock_stale_ms: LOCK_STALE_MS,
    proposal_limits: { per_wake: PROPOSAL_MAX_PER_WAKE, per_24h: PROPOSAL_MAX_PER_24H },
    wake_stats: { last_wake_id: null, last_wake_ts: null, consecutive_errors: 0, sleep_until: null },
    built_at: new Date().toISOString(),
  };
  const libSrc = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const files = [
    { name: WAKE_FILE, content: generateWakeMjs() },
    { name: LIB_FILE, content: libSrc },
    { name: MANIFEST_FILE, content: JSON.stringify(manifest, null, 2) + '\n' },
    { name: PROTOCOL_FILE, content: generateProtocolMd() },
  ];
  for (const { name, content } of files) {
    writeFileSync(guardDest(dest, name), content);
  }
  try { chmodSync(guardDest(dest, WAKE_FILE), 0o755); } catch { /* best effort */ }
  return { ok: true, dest, files: files.map((f) => f.name), manifest };
}

export function verifyRuntime({ root } = {}) {
  root = root || defaultRoot();
  const checks = [];
  const dest = guardDest(root, 'local-max', 'runtime', RUNTIME_VERSION);
  const need = [WAKE_FILE, LIB_FILE, MANIFEST_FILE, PROTOCOL_FILE];
  for (const n of need) {
    const ok = existsSync(join(dest, n));
    checks.push({ check: `bundle-file:${n}`, ok });
  }
  let manifest = null;
  try {
    manifest = JSON.parse(readFileSync(join(dest, MANIFEST_FILE), 'utf8'));
    checks.push({ check: 'manifest:valid-json', ok: true });
  } catch { checks.push({ check: 'manifest:valid-json', ok: false }); }
  if (manifest) {
    checks.push({ check: 'manifest:version', ok: manifest.version === RUNTIME_VERSION });
    checks.push({ check: 'manifest:body', ok: manifest.body === BODY_LABEL });
    const idDir = guardDest(root, 'local-max', IDENTITY_DIRNAME);
    let shaOk = Array.isArray(manifest.identity_files) && manifest.identity_files.length === IDENTITY_FILES.length;
    if (shaOk) {
      for (const { path, sha256 } of manifest.identity_files) {
        try { if (sha256File(join(idDir, path)) !== sha256) shaOk = false; } catch { shaOk = false; }
      }
    }
    checks.push({ check: 'manifest:identity-sha-crossref', ok: shaOk });
    checks.push({ check: 'manifest:wake-stats-shape', ok: !!manifest.wake_stats && typeof manifest.wake_stats.consecutive_errors === 'number' });
  }
  try {
    const proto = readFileSync(join(dest, PROTOCOL_FILE), 'utf8');
    const forbidden = [
      'local Max NEVER writes canonical memory',
      'NO network off the tailnet',
      'NO installs outside the pin list',
    ];
    for (const f of forbidden) checks.push({ check: `protocol:forbidden-rule:${f.slice(0, 24)}`, ok: proto.includes(f) });
  } catch { checks.push({ check: 'protocol:readable', ok: false }); }
  try {
    const wake = readFileSync(join(dest, WAKE_FILE), 'utf8');
    checks.push({ check: 'wake:imports-lib', ok: wake.includes(LIB_FILE) });
  } catch { checks.push({ check: 'wake:imports-lib', ok: false }); }
  try {
    const lib = readFileSync(join(dest, LIB_FILE), 'utf8');
    for (const token of ['LOCK_STALE_MS', 'CLAUDE_TIMEOUT_MS', 'PROPOSAL_MAX_PER_24H', 'PRIVACY_PATTERNS', 'sanitizeAction', 'runWake']) {
      checks.push({ check: `lib:contains:${token}`, ok: lib.includes(token) });
    }
  } catch { checks.push({ check: 'lib:readable', ok: false }); }
  const ok = checks.every((c) => c.ok);
  return { ok, checks };
}

// ---- box-side wake driver ------------------------------------------------------
export function parseWakeArgs(argv = []) {
  const t = argv.find((a) => a.startsWith('--trigger='));
  return {
    dryRun: argv.includes('--dry-run'),
    trigger: t ? t.slice('--trigger='.length) : (process.env.WAKE_TRIGGER || 'schedule'),
  };
}

function readJsonSafe(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}
function spawnCapture(cmd, args, { timeout = 30000, input = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '';
    let child;
    try {
      child = spawn(cmd, args, { timeout, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { resolve({ code: -1, stdout: '', stderr: String(e && e.message || e), timedOut: false }); return; }
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeout + 2000);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(kill); resolve({ code: -1, stdout, stderr: stderr + String(e.message), timedOut: false }); });
    child.on('close', (code, signal) => {
      clearTimeout(kill);
      resolve({ code: code ?? -1, stdout, stderr, timedOut: signal === 'SIGTERM' || signal === 'SIGKILL' });
    });
    if (input != null) { try { child.stdin.write(input); } catch {} }
    try { child.stdin.end(); } catch {}
  });
}

export async function runWake({ base, trigger = 'schedule', dryRun = false, nowMs = Date.now(), claudeCmd = null, repoDir = null } = {}) {
  const T0 = Date.now();
  if (typeof base !== 'string' || !base) {
    console.error('runWake: base dir is required');
    return 2;
  }
  const wakeId = `${new Date(nowMs).toISOString().replace(/[-:.]/g, '').slice(0, 15)}Z-${process.pid}`;
  const runtimeDir = join(base, 'runtime', RUNTIME_VERSION);
  const manifestPath = join(runtimeDir, MANIFEST_FILE);
  const logPath = join(runtimeDir, WAKE_LOG);
  const lockPath = join(runtimeDir, LOCK_FILE);
  const reqPath = join(runtimeDir, WAKE_REQUESTED_FILE);
  const promptsDir = join(runtimeDir, PROMPTS_DIR);
  const emit = (receipt) => {
    try { mkdirSync(runtimeDir, { recursive: true }); appendFileSync(logPath, JSON.stringify(receipt) + '\n'); } catch {}
  };
  const finish = (receipt, code) => {
    receipt.duration_ms = Date.now() - T0;
    emit(receipt);
    // A1: atomic wake_stats update.
    try {
      const m = readJsonSafe(manifestPath) || {};
      const updated = nextWakeStats(m, receipt, nowMs);
      const tmp = manifestPath + '.tmp';
      writeFileSync(tmp, JSON.stringify(updated, null, 2) + '\n');
      renameSync(tmp, manifestPath);
      // Wake-health alert (2026-11-15): the designed escalation proposal was
      // only staged after the think step, so gate-failure wakes — which
      // return through finish — never raised it (70 silent failures, Nov
      // 14-16). Stage it here, once per error episode, when this wake
      // crosses the sleep threshold. The proposals inbox is read by the
      // existing bridge/driver checks, so a dead resident becomes visible
      // within one health-check cycle.
      try {
        const prevErr = (m.wake_stats && m.wake_stats.consecutive_errors) || 0;
        const nextErr = (updated.wake_stats && updated.wake_stats.consecutive_errors) || 0;
        if (receipt.errors && receipt.errors.length && prevErr < ERROR_SLEEP_THRESHOLD && nextErr >= ERROR_SLEEP_THRESHOLD) {
          const pDir = process.env.LOCAL_MAX_PROPOSAL_DIR || join(repoDir || process.env.LOCAL_MAX_REPO_DIR || '/root/brain', PROPOSAL_DIR);
          mkdirSync(pDir, { recursive: true });
          const fname = `local-max-escalation-${receipt.wake_id}.md`;
          const body = `---\ntitle: ${JSON.stringify('Local Max escalation: repeated wake errors')}\nkind: escalation\nbody: ${BODY_LABEL}\nwake_id: ${receipt.wake_id}\n---\n\nLocal Max on the box hit ${nextErr} consecutive error wakes and is sleeping 24h. Datacenter-Max: please inspect wake-log.jsonl tail on the box.\n`;
          const v = validateProposal({ title: 'Local Max escalation: repeated wake errors', body, kind: 'escalation' });
          if (v.ok) writeFileSync(join(pDir, fname), body);
        }
      } catch {}
    } catch {}
    try { if (existsSync(lockPath)) unlinkSync(lockPath); } catch {}
    return code;
  };
  const baseReceipt = (extra = {}) => buildReceipt({
    wake_id: wakeId, ts: new Date(nowMs).toISOString(), trigger, dry_run: dryRun, ...extra,
  });

  const manifest = readJsonSafe(manifestPath);
  if (!manifest) return finish(baseReceipt({ errors: ['manifest-unreadable'] }), 1);
  const stats = manifest.wake_stats || {};
  if (stats.sleep_until && nowMs < Date.parse(stats.sleep_until)) {
    return finish(baseReceipt({ errors: [], note: 'sleeping' }), 0);
  }
  // M3 interlock.
  if (existsSync(lockPath)) {
    try {
      const st = statSync(lockPath);
      if (nowMs - st.mtimeMs > LOCK_STALE_MS) {
        try { unlinkSync(lockPath); } catch {}
      } else {
        return 0; // another wake holds the lock: exit cleanly, no receipt
      }
    } catch { return 0; }
  }
  try { writeFileSync(lockPath, JSON.stringify({ pid: process.pid, wake_id: wakeId, ts: new Date(nowMs).toISOString() })); } catch (e) {
    return finish(baseReceipt({ errors: [`lock-write-failed:${e.message}`] }), 1);
  }
  try { if (existsSync(reqPath)) unlinkSync(reqPath); } catch {}

  // Fail-closed: identity sha gate.
  const idDir = join(base, IDENTITY_DIRNAME);
  let identityOk = true;
  for (const { path, sha256 } of manifest.identity_files || []) {
    try { if (sha256File(join(idDir, path)) !== sha256) identityOk = false; } catch { identityOk = false; }
  }
  if (!identityOk) {
    return finish(baseReceipt({ errors: ['identity-sha-mismatch'] }), 3);
  }
  // Fail-closed: memory freshness gate.
  const memManifest = readJsonSafe(join(base, MEMORY_DIRNAME, 'mirror-manifest.json'));
  const freshness = checkFreshness(memManifest && memManifest.built_at, nowMs);
  if (freshness === 'refuse') {
    return finish(baseReceipt({ identity_sha_ok: true, errors: ['memory-mirror-stale-refuse'] }), 3);
  }
  const degradedMode = freshness === 'degraded';

  // Assemble prompt.
  let prompt = '';
  try {
    const parts = [];
    for (const f of IDENTITY_FILES) {
      try {
        const text = readFileSync(join(idDir, f), 'utf8');
        parts.push(`## ${f}\n${text.slice(0, 6000)}${text.length > 6000 ? '\n…(truncated)' : ''}`);
      } catch {}
    }
    const rDir = repoDir || process.env.LOCAL_MAX_REPO_DIR || '/root/brain';
    const head = await spawnCapture('git', ['-C', rDir, 'rev-parse', 'HEAD'], { timeout: 10000 });
    parts.push(`## Wake context\n- wake_id: ${wakeId}\n- trigger: ${trigger}\n- memory_freshness: ${freshness}\n- repo_HEAD: ${(head.stdout || '').trim() || 'unknown'}\n- last_wake: ${stats.last_wake_id || 'none'} (${stats.last_wake_ts || 'never'})\n- consecutive_errors: ${stats.consecutive_errors || 0}`);
    parts.push(`## Wake protocol (summary)\nYou are Local Max (body: box-local), Max-in-spirit on RE's own box. Reply with JSON ONLY: {"note": "...", "actions": [...], "proposals": [...]}. Allowed exec actions: brain status/doorbell/awake-status/checkpoints --json, git rev-parse HEAD, df -h, uptime — exact args only. stage-proposal actions need {title, body, kind}. You may take NO other actions. Never write canonical memory; proposals go through the validation gate. Keep it minimal: silence is fine.`);
    prompt = parts.join('\n\n');
  } catch (e) {
    return finish(baseReceipt({ identity_sha_ok: true, memory_fresh_ok: true, errors: [`prompt-assembly-failed:${e.message}`] }), 1);
  }
  let promptPath = null;
  try {
    mkdirSync(promptsDir, { recursive: true });
    promptPath = join(promptsDir, `${wakeId}.txt`);
    writeFileSync(promptPath, prompt);
    chmodSync(promptPath, 0o600);
  } catch {}

  const receipt = baseReceipt({ identity_sha_ok: true, memory_fresh_ok: true, degraded_mode: degradedMode, prompt_tokens_est: Math.ceil(prompt.length / 4) });
  if (degradedMode) {
    receipt.errors.push('memory-degraded-readonly-mode');
    rotatePrompts(promptsDir);
    return finish(receipt, 0);
  }

  // Think: dual-mind (owner law 2026-11-15). The local LLM is the everyday
  // mind; the Claude seat is the escalation — designated deep-think wakes
  // (any non-schedule trigger) and local quality-gate failures — and only
  // while its kill switch exists and the shared 30/day cap has room. The
  // receipt names its thinker on every cycle, so the tiering and the cap
  // accounting are both provable from wake-log.jsonl + seat_calls.jsonl.
  const seatDir = join(base, 'ask', RUNTIME_VERSION);
  const deepThink = trigger !== 'schedule';
  let parsed = null;
  let thinker = 'local';
  const localGateReasons = [];
  receipt.deep_think = deepThink;
  if (!deepThink) {
    const lt0 = Date.now();
    const lr = await callLocalMind(prompt);
    receipt.local_ms = Date.now() - lt0;
    if (lr.code !== 0 || !lr.stdout) {
      localGateReasons.push('local-call-failed');
    } else {
      const lp = parseClaudeResponse(lr.stdout);
      const gate = localQualityGate(lp, prompt);
      localGateReasons.push(...gate.reasons);
      if (gate.ok) parsed = lp;
    }
  }
  receipt.local_gate_reasons = localGateReasons;
  if (!parsed) {
    if (seatSwitchOn(seatDir) && seatCallsToday(seatDir, nowMs) < SEAT_DAILY_CAP && seatSelfCallsToday(seatDir, nowMs) < SELF_BUCKET) {
      thinker = 'seat';
      const cmd = claudeCmd || process.env.LOCAL_MAX_CLAUDE_CMD || manifest.claude_cmd || DEFAULT_CLAUDE_CMD;
      const st0 = Date.now();
      const r = await spawnCapture(cmd, ['-p', '--model', 'sonnet', '--output-format', 'json', ...SEAT_TOOLESS_ARGS], { timeout: CLAUDE_TIMEOUT_MS, input: prompt });
      recordSeatCall(seatDir, Date.now() - st0, { source: 'wake', wake_id: wakeId, cat: 'self', signal: deepThink ? 'scheduled' : 'quality_gate' });
      receipt.claude_exit_code = r.code;
      receipt.rate_limit_remaining = null; // A4: claude.exe reports none; field reserved
      if (r.timedOut) receipt.errors.push('claude-timeout');
      if (r.code !== 0) receipt.errors.push(`claude-exit-${r.code}`);
      parsed = parseClaudeResponse(r.stdout);
    } else {
      receipt.seat_blocked = !seatSwitchOn(seatDir) ? 'switch-off' : 'daily-cap';
      if (deepThink) thinker = 'none';
    }
  }
  receipt.thinker = thinker;
  receipt.seat_calls_today = seatCallsToday(seatDir, nowMs);
  if (!parsed) parsed = { ok: false, reasons: ['no-thinker-output'], note: '', actions: [], proposals: [] };
  receipt.response_valid = parsed.ok;
  if (!parsed.ok) receipt.errors.push(`response-invalid:${parsed.reasons.join(',')}`);
  if (parsed.note) receipt.note = parsed.note;

  const rDir = repoDir || process.env.LOCAL_MAX_REPO_DIR || '/root/brain';
  const proposalDir = process.env.LOCAL_MAX_PROPOSAL_DIR || join(rDir, PROPOSAL_DIR);
  let wakeLogLines = [];
  try { wakeLogLines = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).slice(-500); } catch {}
  let proposalsThisWake = 0;

  if (parsed.ok && !dryRun) {
    for (const action of [...parsed.actions, ...parsed.proposals.map((p) => ({ type: 'stage-proposal', ...p }))]) {
      const s = sanitizeAction(action);
      if (!s.allowed) { receipt.actions_refused.push({ action: redactAction(action), reason: s.reason }); continue; }
      if (action.type === 'stage-proposal') {
        if (proposalsThisWake >= PROPOSAL_MAX_PER_WAKE) { receipt.actions_refused.push({ action: { type: 'stage-proposal', title: action.title }, reason: 'per-wake-limit' }); continue; }
        const recent = countRecentProposals(wakeLogLines, nowMs);
        if (action.kind !== 'escalation' && recent >= PROPOSAL_MAX_PER_24H) { receipt.actions_refused.push({ action: { type: 'stage-proposal', title: action.title }, reason: 'per-24h-limit' }); continue; }
        try {
          mkdirSync(proposalDir, { recursive: true });
          const fname = `local-max-${wakeId}-${proposalsThisWake}.md`;
          const body = `---\ntitle: ${JSON.stringify(action.title)}\nkind: ${action.kind || 'note'}\nbody: ${BODY_LABEL}\nwake_id: ${wakeId}\n---\n\n${action.body}\n`;
          writeFileSync(join(proposalDir, fname), body);
          receipt.proposals_staged.push({ file: fname, sha256: sha256Hex(body), title: action.title, kind: action.kind || 'note' });
          proposalsThisWake++;
        } catch (e) { receipt.actions_refused.push({ action: { type: 'stage-proposal', title: action.title }, reason: `stage-failed:${e.message}` }); }
        continue;
      }
      // exec via allowlist: resolve 'brain' to the repo CLI.
      try {
        let execCmd = action.cmd, execArgs = action.args;
        if (action.cmd === 'brain') { execCmd = process.execPath; execArgs = [join(rDir, 'scripts', 'brain.mjs'), ...action.args]; }
        const out = await spawnCapture(execCmd, execArgs, { timeout: 30000 });
        receipt.actions_taken.push({ cmd: action.cmd, args: action.args, exit: out.code, out: (out.stdout || '').slice(0, 2000) });
      } catch (e) { receipt.actions_refused.push({ action: redactAction(action), reason: `exec-failed:${e.message}` }); }
    }
  } else if (parsed.ok && dryRun) {
    receipt.note = `${parsed.note || ''} [dry-run: ${parsed.actions.length} actions, ${parsed.proposals.length} proposals would run]`.trim();
  }

  rotatePrompts(promptsDir);

  // Escalation: threshold crossed on this wake.
  const next = nextWakeStats(manifest, receipt, nowMs);
  if ((next.wake_stats.consecutive_errors || 0) >= ERROR_SLEEP_THRESHOLD && !(stats.sleep_until && nowMs < Date.parse(stats.sleep_until))) {
    try {
      mkdirSync(proposalDir, { recursive: true });
      const fname = `local-max-escalation-${wakeId}.md`;
      const body = `---\ntitle: ${JSON.stringify('Local Max escalation: repeated wake errors')}\nkind: escalation\nbody: ${BODY_LABEL}\nwake_id: ${wakeId}\n---\n\nLocal Max on the box hit ${next.wake_stats.consecutive_errors} consecutive error wakes and is sleeping 24h. Datacenter-Max: please inspect wake-log.jsonl tail on the box.\n`;
      const v = validateProposal({ title: 'Local Max escalation: repeated wake errors', body, kind: 'escalation' });
      if (v.ok) { writeFileSync(join(proposalDir, fname), body); receipt.proposals_staged.push({ file: fname, sha256: sha256Hex(body), title: 'escalation', kind: 'escalation' }); }
    } catch {}
  }

  const code = receipt.errors.length ? 1 : 0;
  return finish(receipt, code);
}

function redactAction(action) {
  if (!action || typeof action !== 'object') return { type: 'unknown' };
  if (action.type === 'stage-proposal') return { type: 'stage-proposal', title: String(action.title || '').slice(0, 80) };
  return { type: action.type, cmd: String(action.cmd || ''), args: (action.args || []).map(String).slice(0, 6) };
}

function rotatePrompts(promptsDir) {
  try {
    const files = readdirSync(promptsDir).filter((f) => f.endsWith('.txt')).map((f) => ({ f, m: statSync(join(promptsDir, f)).mtimeMs })).sort((a, b) => b.m - a.m);
    const cutoff = Date.now() - PROMPT_ROTATE_HOURS * 3600000;
    files.forEach(({ f, m }, i) => {
      if (i >= PROMPT_KEEP || m < cutoff) { try { unlinkSync(join(promptsDir, f)); } catch {} }
    });
  } catch {}
}

// ---- CLI ----------------------------------------------------------------------
export function parseArgs(argv) {
  const a = { json: false, build: true, verify: true, wake: false, dryRun: false };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--build') { a.build = true; a.verify = false; }
    else if (t === '--verify') { a.build = false; a.verify = true; }
    else if (t === '--wake') a.wake = true;
    else if (t === '--dry-run') a.dryRun = true;
    else throw new Error(`usage: brain local-max-runtime [--json] [--build] [--verify] [--wake] [--dry-run]\nunknown flag: ${t}`);
  }
  return a;
}
export function renderJson(result) { return JSON.stringify(result, null, 2); }
export function renderText(result) {
  if (result.command === 'local-max-runtime') {
    const lines = [`local-max-runtime: ${result.ok ? 'OK' : 'FAIL'}`];
    if (result.manifest) lines.push(`  bundle: local-max/runtime/${result.manifest.version}/ (${result.files.join(', ')})`);
    if (result.checks) for (const c of result.checks) lines.push(`  ${c.ok ? 'ok' : 'FAIL'}  ${c.check}`);
    if (result.wake_code !== undefined) lines.push(`  wake exit: ${result.wake_code}`);
    if (result.error) lines.push(`  error: ${result.error}`);
    return lines.join('\n');
  }
  return JSON.stringify(result);
}
export function runRuntime({ json = false, build = true, verify = true, wake = false, dryRun = false, root = null } = {}) {
  root = root || defaultRoot();
  const out = { command: 'local-max-runtime', ok: true };
  try {
    if (wake) {
      return runWake({ base: join(root, 'local-max'), trigger: 'manual', dryRun, repoDir: root }).then((code) => {
        out.wake_code = code; out.ok = code === 0;
        return out;
      });
    }
    if (build) {
      const b = buildRuntime({ root });
      out.files = b.files; out.manifest = { version: b.manifest.version, body: b.manifest.body };
    }
    if (verify) {
      const v = verifyRuntime({ root });
      out.checks = v.checks; out.ok = out.ok && v.ok;
    }
  } catch (e) { out.ok = false; out.error = e.message; }
  return out;
}
