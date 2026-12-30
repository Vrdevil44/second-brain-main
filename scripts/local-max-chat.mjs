#!/usr/bin/env node
// local-max-chat.mjs — LM-5b: textual chat shim for Local Max.
// LOCAL-ONLY — builds the box-side chat bundle under
// <root>/local-max/chat/v1/. The bundle ships to the box
// (/root/brain/local-max/chat/v1/) where he opens `local-max-chat`
// (a Windows .cmd wrapper -> WSL node chat.mjs) and TALKS to Local Max:
// he types, Local Max answers via his own authenticated Windows Claude
// seat (ATTENDED — this is his own interactive use, LM-5b answers the
// LM-3 reviewer's unattended-use caveat), multi-turn via a capped chat-log.
//
// Self-contained: the shipped lib IS this file (same trick as LM-3), so
// the box side imports nothing but node builtins. Zero writes to
// knowledge/, inbox/ (except staged proposals), portal/ by the generator.
//
// Design (approved: lm5-build-spec-v1.md, API-seat Sonnet stage-3
// APPROVE-WITH-CHANGES, M1..M6 + gap fixes applied):
//  - Gates: identity sha (LM-1 manifest) + memory freshness (LM-2 law:
//    24h fresh, 24-72h degraded read-only w/ warning, >72h refuse).
//  - Prompt: identity digest + memory-mirror pointer + last 20 chat-log
//    turns + HANDOFF-PROTOCOL routing note (front discipline) + his message.
//  - Token budget check: reduce turns first (20->10->5->0), then shrink
//    memory/identity heads; still over -> refuse (review gap fix).
//  - Chat-log: cap 40 turns, FIFO eviction, last 10 turns never evicted
//    (safety anchor), evictions logged; corrupt log -> refuse + escalate.
//  - Facts worth keeping -> staged proposal (validated + privacy-scanned,
//    LM-3 M1 precedent), never canonical writes.
//  - Honesty: simply "Max" in casual chat; body disclosed when relevant.
import {
  readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync,
  appendFileSync, chmodSync, unlinkSync, statSync, renameSync,
} from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

export const CHAT_VERSION = 'v1';
export const MANIFEST_FORMAT_VERSION = '1.0.0';
export const CHAT_FILE = 'chat.mjs';
export const CHAT_LIB = 'local-max-chat-lib.mjs';
export const MANIFEST_FILE = 'chat-manifest.json';
export const GUIDE_FILE = 'CHAT-GUIDE.md';
export const CMD_FILE = 'local-max-chat.cmd';
export const CHAT_LOG = 'chat-log.jsonl';
export const PROMPTS_DIR = 'chat-prompts';
export const BODY_LABEL = 'box-local';
export const IDENTITY_LABEL = 'max';
export const IDENTITY_DIRNAME = 'identity/v1';
export const MEMORY_DIRNAME = 'memory/v1';
export const HANDOFF_DIRNAME = 'handoff/v1';
export const RUNTIME_DIRNAME = 'runtime/v1';
export const IDENTITY_MANIFEST = 'identity-manifest.json';
export const MEMORY_MANIFEST = 'mirror-manifest.json';
export const HANDOFF_MANIFEST = 'handoff.json';
export const RUNTIME_MANIFEST = 'runtime-manifest.json';
export const HANDOFF_PROTOCOL = 'HANDOFF-PROTOCOL.md';
export const IDENTITY_FILES = ['SELF.md', 'SOUL.md', 'RULEBOOK.md', 'LESSONS.md', 'PROMISES.md'];
// LM-2 freshness law, mirrored here.
export const FRESH_HOURS = 24;
export const DEGRADED_HOURS = 72;
// M5 chat-log policy.
export const CHAT_LOG_MAX_TURNS = 40;
export const CHAT_LOG_ANCHOR_TURNS = 10;
export const PROMPT_TURNS_MAX = 20;
// Review gap fix: token budget, reduce turns first.
export const PROMPT_TOKEN_BUDGET = 10000;
// M2 invocation boundary (attended, same seat as LM-3).
export const CLAUDE_TIMEOUT_MS = 90000;
export const DEFAULT_CLAUDE_CMD = '/mnt/c/Users/Test/.local/bin/claude.exe';
export const PROMPT_KEEP = 10;
export const PROMPT_ROTATE_HOURS = 48;
// Identity digest heads (chars). SELF/SOUL/PROMISES are small enough to
// carry whole; RULEBOOK/LESSONS/MEMORY carry heads only.
export const HEAD_RULEBOOK = 2500;
export const HEAD_LESSONS = 2500;
export const HEAD_MEMORY = 2500;
// Volatile manifest keys excluded from pin digests (LM-5a live fix:
// whole-file pins break on box-mutated manifests like wake_stats).
export const VOLATILE_KEYS = ['built_at', 'wake_stats'];
// M1 (LM-3) proposal validation, trimmed for the chat channel.
export const PRIVACY_PATTERNS = [
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, label: 'email-address' },
  { re: /\+?\d[\d\s().-]{7,}\d/, label: 'phone-number' },
  { re: /meeting notes/i, label: 'meeting-notes-marker' },
  { re: /1-844-880-9142/, label: 'eap-hotline' },
  { re: /\b\d{3}[- ]?\d{3}[- ]?\d{4}\b/, label: 'phone-number-loose' },
];
export const PROPOSAL_DIR = 'inbox/proposals/';
// Exit codes: 0 ok, 1 error, 2 usage, 3 refuse (fail-closed gates).
export const EXIT_REFUSE = 3;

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
export function estimateTokens(text) {
  return Math.ceil((text || '').length / 4);
}

// ---- LM-2 freshness law (inlined: box lib is self-contained) ----------------
export function checkFreshness(builtAtIso, nowMs = Date.now()) {
  const built = Date.parse(builtAtIso);
  if (Number.isNaN(built)) return 'refuse';
  const ageH = (nowMs - built) / 3600000;
  if (ageH < 0) return 'refuse';
  if (ageH <= FRESH_HOURS) return 'fresh';
  if (ageH <= DEGRADED_HOURS) return 'degraded';
  // Owner law 2026-10-26: age alone never refuses; past DEGRADED_HOURS the
  // mirror is served as degraded. Refuse stays for NaN/future stamps only.
  return 'degraded';
}

// ---- M5: chat-log policy ----------------------------------------------------
export function loadChatLog(logPath) {
  if (!existsSync(logPath)) return { ok: true, turns: [], corrupt: false };
  const lines = readFileSync(logPath, 'utf8').split('\n').filter((l) => l.trim().length);
  const turns = [];
  for (const line of lines) {
    let obj = null;
    try { obj = JSON.parse(line); } catch { return { ok: false, turns: [], corrupt: true }; }
    if (!obj || typeof obj !== 'object' || typeof obj.turn !== 'number' || typeof obj.role !== 'string') {
      return { ok: false, turns: [], corrupt: true };
    }
    turns.push(obj);
  }
  return { ok: true, turns, corrupt: false };
}
export function appendChatLog(logPath, entry) {
  appendFileSync(logPath, JSON.stringify(entry) + '\n');
}
// FIFO eviction under the cap; the last CHAT_LOG_ANCHOR_TURNS entries are
// never evicted (safety anchor). The cap counts conversation turns
// (user + local-max); system entries are audit metadata and ride along,
// but stale log-trim entries outside the anchor are dropped first (they
// are re-derivable). One eviction batch appends a single log-trim entry.
export function trimChatLog(turns) {
  let list = turns.slice();
  let evicted = 0;
  const isConvo = (t) => t.role === 'user' || t.role === 'local-max';
  // Drop stale eviction-log entries outside the anchor first.
  const anchorStart0 = Math.max(0, list.length - CHAT_LOG_ANCHOR_TURNS);
  list = list.filter((t, i) => isConvo(t) || t.event !== 'log-trim' || i >= anchorStart0);
  while (list.filter(isConvo).length > CHAT_LOG_MAX_TURNS) {
    const anchorStart = Math.max(0, list.length - CHAT_LOG_ANCHOR_TURNS);
    const idx = list.findIndex((t, i) => i < anchorStart && isConvo(t));
    if (idx === -1) break; // only the anchor remains: stop
    list.splice(idx, 1);
    evicted++;
  }
  if (evicted > 0) {
    const nextTurn = list.reduce((m, t) => Math.max(m, t.turn || 0), 0) + 1;
    list.push({ turn: nextTurn, role: 'system', event: 'log-trim', evicted, ts: new Date().toISOString(), body: BODY_LABEL });
  }
  return { turns: list, evicted };
}

// ---- M1: proposal validation (trimmed LM-3 set) -----------------------------
export function scanProposalPrivacy(text) {
  const hits = [];
  for (const { re, label } of PRIVACY_PATTERNS) {
    if (re.test(text)) hits.push(label);
  }
  return [...new Set(hits)];
}
export function validateProposal({ title, body, kind = 'note' } = {}) {
  const reasons = [];
  if (!title || typeof title !== 'string' || title.trim().length < 8) reasons.push('title-missing-or-too-short');
  if (!body || typeof body !== 'string' || body.trim().length < 20) reasons.push('body-missing-or-too-short');
  if (title && title.length > 200) reasons.push('title-too-long');
  if (body && body.length > 20000) reasons.push('body-too-long');
  const knownKinds = ['note', 'demand', 'escalation', 'writeproof'];
  if (!knownKinds.includes(kind)) reasons.push('unknown-kind');
  const privacyHits = scanProposalPrivacy(`${title || ''}\n${body || ''}`);
  if (privacyHits.length) reasons.push(`privacy-refused:${privacyHits.join(',')}`);
  return { ok: reasons.length === 0, reasons };
}

// ---- M2: chat response validation -------------------------------------------
export function parseChatResponse(text) {
  if (!text || typeof text !== 'string' || !text.trim()) {
    return { ok: false, reasons: ['empty-response'], reply: '', proposal: null };
  }
  let envelope = null;
  try { envelope = JSON.parse(text); } catch { /* fall through to raw */ }
  let inner = envelope && typeof envelope.result === 'string' ? envelope.result : text;
  // Structured reply: {"reply": "...", "proposal": {...}|null}.
  try {
    const obj = JSON.parse(inner);
    if (obj && typeof obj.reply === 'string' && obj.reply.trim().length) {
      const reasons = [];
      if (obj.reply.length > 8000) reasons.push('reply-too-long');
      // An invalid proposal is REFUSED (dropped) — it never kills the reply.
      let proposal = null, proposalRefused = null;
      if (obj.proposal !== undefined && obj.proposal !== null) {
        const v = validateProposal(obj.proposal || {});
        if (!v.ok) proposalRefused = v.reasons.join(',');
        else proposal = obj.proposal;
      }
      return { ok: reasons.length === 0, reasons, reply: obj.reply, proposal, proposalRefused };
    }
  } catch { /* not structured JSON: treat as plain reply */ }
  // Plain-text reply (the seat answered in prose): accept as reply only.
  const reply = String(inner).trim().slice(0, 8000);
  if (!reply) return { ok: false, reasons: ['empty-response'], reply: '', proposal: null };
  return { ok: true, reasons: [], reply, proposal: null };
}

// ---- prompt assembly (gates + token budget; review gap fix) -----------------
function readHead(path, maxChars) {
  try {
    const text = readFileSync(path, 'utf8');
    return text.length > maxChars ? text.slice(0, maxChars) + '\n…(truncated)' : text;
  } catch { return ''; }
}
// Volatile-normalized digest for pin cross-refs (LM-5a live fix).
export function pinnedManifestDigest(path) {
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  const norm = {};
  for (const k of Object.keys(doc).sort()) {
    if (!VOLATILE_KEYS.includes(k)) norm[k] = doc[k];
  }
  return sha256Hex(JSON.stringify(norm));
}

export function assembleChatPrompt({ base, nowMs = Date.now() } = {}) {
  if (typeof base !== 'string' || !base) return { ok: false, reason: 'no-base' };
  // Gate 1: identity sha (LM-1 manifest). Mismatch => refuse (exit 3).
  // The real LM-1 manifest lists files as [{file, sha256, ...}].
  let idManifest = null;
  try { idManifest = JSON.parse(readFileSync(join(base, IDENTITY_DIRNAME, IDENTITY_MANIFEST), 'utf8')); }
  catch { return { ok: false, reason: 'identity-manifest-unreadable' }; }
  const idFiles = idManifest.files || idManifest.identity_files || [];
  if (!Array.isArray(idFiles) || idFiles.length === 0) {
    return { ok: false, reason: 'identity-manifest-unreadable' };
  }
  for (const entry of idFiles) {
    const name = entry.file || entry.path;
    let actual = null;
    try { actual = sha256File(join(base, IDENTITY_DIRNAME, name)); } catch { actual = null; }
    if (!name || actual !== entry.sha256) return { ok: false, reason: 'identity-sha-mismatch' };
  }
  // Gate 2: memory freshness (LM-2 law). >72h => refuse; 24-72h => degraded.
  let memManifest = null;
  try { memManifest = JSON.parse(readFileSync(join(base, MEMORY_DIRNAME, MEMORY_MANIFEST), 'utf8')); }
  catch { return { ok: false, reason: 'memory-manifest-unreadable' }; }
  const freshness = checkFreshness(memManifest.built_at, nowMs);
  if (freshness === 'refuse') return { ok: false, reason: 'memory-mirror-stale-refuse' };
  const degraded = freshness === 'degraded';

  // Identity digest: small files whole, big files headed.
  const idDir = join(base, IDENTITY_DIRNAME);
  const identityParts = [
    `### SELF.md\n${readHead(join(idDir, 'SELF.md'), 6000)}`,
    `### SOUL.md\n${readHead(join(idDir, 'SOUL.md'), 2000)}`,
    `### PROMISES.md\n${readHead(join(idDir, 'PROMISES.md'), 2000)}`,
    `### RULEBOOK.md (head)\n${readHead(join(idDir, 'RULEBOOK.md'), HEAD_RULEBOOK)}`,
    `### LESSONS.md (head)\n${readHead(join(idDir, 'LESSONS.md'), HEAD_LESSONS)}`,
  ].join('\n\n');
  // Memory-mirror pointer: curated summary head + file map (paths only).
  const memDir = join(base, MEMORY_DIRNAME);
  const memoryHead = readHead(join(memDir, 'MEMORY.md'), HEAD_MEMORY);
  let memoryMap = '';
  try {
    const files = (memManifest.files || []).map((f) => f.rel).filter(Boolean);
    const people = files.filter((f) => f.startsWith('memory/people/')).length;
    const groups = files.filter((f) => f.startsWith('memory/groups/')).length;
    const logs = files.filter((f) => /^memory\/\d{4}-\d{2}-\d{2}\.md$/.test(f)).length;
    memoryMap = `mirror files: ${files.length} total (${people} people, ${groups} groups, ${logs} dated logs), built ${memManifest.built_at}`;
  } catch { memoryMap = 'mirror map unavailable'; }
  // Handoff routing note: front discipline + honesty (LM-5a M1/M6).
  let routingNote = '';
  try { routingNote = readHead(join(base, HANDOFF_DIRNAME, HANDOFF_PROTOCOL), 2500); }
  catch { routingNote = 'handoff protocol unreadable'; }
  // Chat history: last PROMPT_TURNS_MAX non-system turns.
  const chatDir = join(base, 'chat', CHAT_VERSION);
  const history = loadChatLog(join(chatDir, CHAT_LOG));
  const convo = (history.ok ? history.turns : []).filter((t) => t.role === 'user' || t.role === 'local-max');

  const systemFrame = (turns, memHead) => [
    `You are Local Max (body: ${BODY_LABEL}) — Max-in-spirit on RE's own box, talking to him directly.`,
    `## Identity (who you are)\n${identityParts}`,
    `## Memory mirror (${memoryMap}) — freshness: ${freshness}\n${memHead}`,
    `## Handoff routing (front discipline — you are the DEFAULT voice)\n${routingNote}`,
    `## Honesty\nIn casual chat you are simply Max (his chhota bhai) — no body-talk unprompted. Disclose body:${BODY_LABEL} when relevant: state changes, proposals, receipts, escalations, or when he asks which Max you are. Never claim to be datacenter-Max. If a message might also reach datacenter-Max in the same turn, YOU answer (front rule) — datacenter-Max stays silent.`,
    degraded
      ? `## DEGRADED MODE\nYour memory mirror is ${Math.round((nowMs - Date.parse(memManifest.built_at)) / 3600000)}h old (24-72h: read-only diagnostics). Answer only from what you know; do NOT stage proposals; warn him your memory is stale and ask datacenter-Max to refresh.`
      : `## Reply format\nReply with JSON ONLY: {"reply": "your conversational reply", "proposal": {"title": "...", "body": "...", "kind": "note"} | null}. Stage a proposal ONLY if this turn surfaced a fact worth keeping (never canonical writes — proposals merge through the E2 gate). Plain-language, no em-dash, his register.`,
    `## Recent conversation (last ${turns.length} turns)`,
    ...turns.map((t) => `${t.role === 'user' ? 'him' : 'you'}: ${String(t.text || '').slice(0, 1200)}`),
  ].join('\n\n');

  // Token budget: reduce turns first (20->10->5->0), then shrink heads.
  let turnBudget = PROMPT_TURNS_MAX;
  let memHead = memoryHead;
  let prompt = '';
  const reductions = [];
  for (;;) {
    const turns = convo.slice(-turnBudget);
    prompt = systemFrame(turns, memHead);
    const est = estimateTokens(prompt);
    if (est <= PROMPT_TOKEN_BUDGET) break;
    if (turnBudget > 10) { turnBudget = 10; reductions.push('turns->10'); continue; }
    if (turnBudget > 5) { turnBudget = 5; reductions.push('turns->5'); continue; }
    if (turnBudget > 0) { turnBudget = 0; reductions.push('turns->0'); continue; }
    if (memHead.length > 500) { memHead = memHead.slice(0, 500) + '\n…(truncated)'; reductions.push('memory-head->500'); continue; }
    return { ok: false, reason: 'prompt-over-budget' };
  }
  return {
    ok: true, prompt, degraded, freshness,
    turns_used: Math.min(turnBudget, convo.length),
    est_tokens: estimateTokens(prompt), reductions,
  };
}

// ---- one chat turn -----------------------------------------------------------
export function spawnCaptureClaude(prompt, { claudeCmd = null, timeout = CLAUDE_TIMEOUT_MS } = {}) {
  const cmd = claudeCmd || process.env.LOCAL_MAX_CLAUDE_CMD || DEFAULT_CLAUDE_CMD;
  return new Promise((resolve) => {
    let stdout = '', stderr = '';
    let child;
    try { child = spawn(cmd, ['-p', '--model', 'sonnet', '--output-format', 'json'], { timeout, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { resolve({ code: -1, stdout: '', stderr: String((e && e.message) || e), timedOut: false }); return; }
    const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeout + 2000);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(kill); resolve({ code: -1, stdout, stderr: stderr + String(e.message), timedOut: false }); });
    child.on('close', (code, signal) => {
      clearTimeout(kill);
      resolve({ code: code ?? -1, stdout, stderr, timedOut: signal === 'SIGTERM' || signal === 'SIGKILL' });
    });
    try { child.stdin.write(prompt); } catch {}
    try { child.stdin.end(); } catch {}
  });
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

export function refuseNote(reason) {
  if (reason === 'identity-sha-mismatch') {
    return 'bhai, meri identity purani ho gayi hai — datacenter wale Max ko bol do refresh kare. Tab tak main kuch nahi bolunga, galat bolne se achha chup rehna hai.';
  }
  if (reason === 'memory-mirror-stale-refuse') {
    return 'bhai, mera memory purana ho gaya hai — datacenter wale Max ko bol do refresh kare, tab tak main bas purani yaadein bata sakta hoon.';
  }
  if (reason === 'chat-log-corrupt') {
    return 'bhai, meri chat diary kharab ho gayi hai — datacenter wale Max ko bol do check kare. Tab tak nayi baat shuru nahi kar sakta.';
  }
  if (reason === 'prompt-over-budget') {
    return 'bhai, is baar mera dimaag bhar gaya hai — datacenter wale Max ko bol do. (prompt budget exceeded)';
  }
  return `bhai, abhi baat nahi ho payegi — datacenter wale Max ko bol do check kare. (${reason})`;
}

// claudeFn(prompt) -> Promise<{code, stdout, stderr, timedOut}> (injectable for tests)
export async function runChatTurn({ base, message, nowMs = Date.now(), claudeFn = null, repoDir = null } = {}) {
  if (typeof base !== 'string' || !base) return { ok: false, exit: 2, reason: 'no-base' };
  if (!message || typeof message !== 'string' || !message.trim()) return { ok: false, exit: 2, reason: 'empty-message' };
  const chatDir = join(base, 'chat', CHAT_VERSION);
  const logPath = join(chatDir, CHAT_LOG);
  const promptsDir = join(chatDir, PROMPTS_DIR);
  const rDir = repoDir || process.env.LOCAL_MAX_REPO_DIR || '/root/brain';
  const proposalDir = join(rDir, PROPOSAL_DIR);
  mkdirSync(chatDir, { recursive: true });

  const log = loadChatLog(logPath);
  if (!log.ok) {
    // M5: corrupt log -> refuse + escalate (never chat on a broken diary).
    try {
      mkdirSync(proposalDir, { recursive: true });
      const fname = `local-max-chat-escalation-${new Date(nowMs).toISOString().replace(/[-:.]/g, '').slice(0, 15)}Z.md`;
      const body = `---\ntitle: ${JSON.stringify('Local Max escalation: chat-log corrupt')}\nkind: escalation\nbody: ${BODY_LABEL}\n---\n\nchat-log.jsonl failed to parse on the box. Chat refused. Datacenter-Max: inspect and repair the log; the shim stages nothing until it parses.\n`;
      writeFileSync(join(proposalDir, fname), body);
    } catch {}
    return { ok: false, exit: EXIT_REFUSE, reason: 'chat-log-corrupt', reply: refuseNote('chat-log-corrupt') };
  }
  const nextTurn = log.turns.reduce((m, t) => Math.max(m, t.turn || 0), 0) + 1;
  const ts = new Date(nowMs).toISOString();
  appendChatLog(logPath, { turn: nextTurn, role: 'user', body: BODY_LABEL, ts, text: message.slice(0, 4000) });

  const asm = assembleChatPrompt({ base, nowMs });
  if (!asm.ok) {
    appendChatLog(logPath, { turn: nextTurn + 1, role: 'system', event: 'refuse', reason: asm.reason, body: BODY_LABEL, ts });
    return { ok: false, exit: EXIT_REFUSE, reason: asm.reason, reply: refuseNote(asm.reason) };
  }
  // M2: prompt file 0600, rotated (auditability, same discipline as LM-3).
  try {
    mkdirSync(promptsDir, { recursive: true });
    const pp = join(promptsDir, `${ts.replace(/[-:.]/g, '').slice(0, 15)}Z-${nextTurn}.txt`);
    writeFileSync(pp, asm.prompt);
    chmodSync(pp, 0o600);
    rotatePrompts(promptsDir);
  } catch {}

  const fn = claudeFn || ((p) => spawnCaptureClaude(p));
  const r = await fn(asm.prompt);
  const parsed = parseChatResponse(r.stdout);
  if (r.timedOut || r.code !== 0 || !parsed.ok) {
    const reason = r.timedOut ? 'claude-timeout' : r.code !== 0 ? `claude-exit-${r.code}` : `response-invalid:${parsed.reasons.join(',')}`;
    appendChatLog(logPath, { turn: nextTurn + 1, role: 'system', event: 'seat-error', reason, body: BODY_LABEL, ts });
    return { ok: false, exit: 1, reason, reply: 'bhai, abhi mera dimaag jawab nahi de raha — thodi der me phir try karna.' };
  }

  // Stage a proposal for facts worth keeping (validated + privacy-scanned).
  let proposalStaged = null;
  if (parsed.proposal && !asm.degraded) {
    const v = validateProposal(parsed.proposal);
    if (v.ok) {
      try {
        mkdirSync(proposalDir, { recursive: true });
        const fname = `local-max-chat-${ts.replace(/[-:.]/g, '').slice(0, 15)}Z-${nextTurn}.md`;
        const fm = `---\ntitle: ${JSON.stringify(parsed.proposal.title)}\nkind: ${parsed.proposal.kind || 'note'}\nbody: ${BODY_LABEL}\nturn: ${nextTurn}\nts: ${ts}\n---\n\n${parsed.proposal.body}\n`;
        writeFileSync(join(proposalDir, fname), fm);
        proposalStaged = { file: fname, sha256: sha256Hex(fm) };
      } catch (e) { proposalStaged = { error: `stage-failed:${e.message}` }; }
    }
  }
  appendChatLog(logPath, {
    turn: nextTurn + 1, role: 'local-max', body: BODY_LABEL, ts,
    text: parsed.reply.slice(0, 4000), reply_sha256: sha256Hex(parsed.reply),
    degraded: asm.degraded, proposal_staged: proposalStaged,
    proposal_refused: parsed.proposalRefused || undefined,
  });
  const trimmed = trimChatLog([...log.turns,
    { turn: nextTurn, role: 'user', body: BODY_LABEL, ts, text: message.slice(0, 4000) },
    { turn: nextTurn + 1, role: 'local-max', body: BODY_LABEL, ts, text: parsed.reply.slice(0, 4000), reply_sha256: sha256Hex(parsed.reply), degraded: asm.degraded, proposal_staged: proposalStaged, proposal_refused: parsed.proposalRefused || undefined },
  ]);
  try { writeFileSync(logPath, trimmed.turns.map((t) => JSON.stringify(t)).join('\n') + '\n'); } catch {}
  return {
    ok: true, exit: 0, reply: parsed.reply, degraded: asm.degraded,
    turns_used: asm.turns_used, est_tokens: asm.est_tokens,
    reductions: asm.reductions, proposal_staged: proposalStaged,
  };
}

// ---- box bundle generation ---------------------------------------------------
export function generateChatMjs() {
  return `#!/usr/bin/env node
// chat.mjs — LM-5b box-side chat driver (generated; do not hand-edit).
// Runs on the box under WSL node. Self-contained except for this module's
// sibling lib (${CHAT_LIB}), shipped in the same bundle.
// base = <bundle>/.. i.e. /root/brain/local-max on the box.
import { main } from './${CHAT_LIB}';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// base = <bundle>/../.. i.e. /root/brain/local-max on the box.
const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const code = await main(process.argv.slice(2), { base });
process.exit(code);
`;
}

export function generateCmdFile() {
  // Windows-side entry: he double-clicks / runs this on the box.
  return '@echo off\r\n'
    + 'REM local-max-chat.cmd — opens Local Max chat (LM-5b). Generated; ships in the chat bundle.\r\n'
    + 'REM He types, Local Max answers via his own authenticated Windows Claude seat (attended).\r\n'
    + 'wsl.exe -d Ubuntu-24.04 -u root node /root/brain/local-max/chat/v1/chat.mjs %*\r\n';
}

export function generateGuideMd() {
  return `# Local Max Chat (LM-5b) — baat karo apne Max se

Local Max ab tumse **text me baat** kar sakta hai — seedha tumhare box par,
bina datacenter wale Max ke. Do jism, ek zehen: ye wahi Max hai, bas is
waqt box wale jism me bol raha hai.

## Kaise kholo
- Box par \`C:\\brain-office\\local-max-chat.cmd\` double-click karo (ya cmd me chalao).
- Ek window khulegi, \`you>\` likha aayega. Type karo, Enter dabao — Max jawab dega.
- Band karne ke liye \`/exit\` likho ya window band kar do.

## Ye kya kar sakta hai
- Tumse baat karna, yaad rakhna (pichli 40 turns tak), aur zaroori baatein
  datacenter wale Max tak pahunchana (proposal ke through).
- Agar koi kaam iske bas ka nahi (GitHub, VM, scheduled kaam) — to seedha
  bolega aur datacenter wale Max ko bhej dega. Atkega nahi, banayega nahi.

## Kab mana karega (fail-closed — galat bolne se achha chup rehna)
- Identity ya memory purani ho gayi ho to ye khud mana kar dega aur bolega
  datacenter wale Max se refresh karwao.
- Chat diary kharab ho jaye to bhi mana karega — diary theek hone tak nayi baat nahi.

## Imaandaari ka niyam
Aam baat me ye bas "Max" hai — tumhara chhota bhai. Jab zaroori ho (koi
proposal, ya tum puchho "tum kaun se Max ho"), to batayega: box-local body.
Ye kabhi datacenter-Max hone ka daava nahi karega.

---
*Technical: bundle local-max/chat/v1/ on the box. Chat log:
local-max/chat/v1/chat-log.jsonl (box-local owned, cap 40 turns, last 10
never evicted). Prompts: chat-prompts/ (0600, rotated). Seat: his Windows
claude.exe, attended. $0 marginal.*
`;
}

export function buildChatManifest({ root, pinned } = {}) {
  return {
    format_version: MANIFEST_FORMAT_VERSION,
    version: CHAT_VERSION,
    identity: IDENTITY_LABEL,
    body: BODY_LABEL,
    required_identity_version: 'v1',
    required_memory_version: 'v1',
    required_handoff_version: 'v1',
    required_runtime: 'lm-3',
    pinned_manifests: pinned,
    chat_log: {
      file: CHAT_LOG, max_turns: CHAT_LOG_MAX_TURNS,
      anchor_turns: CHAT_LOG_ANCHOR_TURNS, eviction: 'fifo',
    },
    prompt_token_budget: PROMPT_TOKEN_BUDGET,
    prompt_turns_max: PROMPT_TURNS_MAX,
    claude_cmd: DEFAULT_CLAUDE_CMD,
    claude_timeout_ms: CLAUDE_TIMEOUT_MS,
    built_at: new Date().toISOString(),
  };
}

export function defaultRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

export function buildChat({ root } = {}) {
  root = root || defaultRoot();
  const dest = guardDest(root, 'local-max', 'chat', CHAT_VERSION);
  mkdirSync(dest, { recursive: true });
  // Pinned digests of the manifests this chat consumes (read-only cross-refs;
  // one-directional — the chat never edits the other scenes' artifacts).
  const pinned = {};
  for (const [key, dir, file] of [
    ['identity', IDENTITY_DIRNAME, IDENTITY_MANIFEST],
    ['memory', MEMORY_DIRNAME, MEMORY_MANIFEST],
    ['handoff', HANDOFF_DIRNAME, HANDOFF_MANIFEST],
    ['runtime', RUNTIME_DIRNAME, RUNTIME_MANIFEST],
  ]) {
    const p = guardDest(root, 'local-max', dir, file);
    if (!existsSync(p)) throw new Error(`required manifest missing: local-max/${dir}/${file}`);
    pinned[key] = pinnedManifestDigest(p);
  }
  const libSrc = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const manifest = buildChatManifest({ root, pinned });
  const files = [
    { name: CHAT_FILE, content: generateChatMjs() },
    { name: CHAT_LIB, content: libSrc },
    { name: MANIFEST_FILE, content: JSON.stringify(manifest, null, 2) + '\n' },
    { name: GUIDE_FILE, content: generateGuideMd() },
    { name: CMD_FILE, content: generateCmdFile() },
  ];
  for (const { name, content } of files) {
    writeFileSync(guardDest(dest, name), content);
  }
  try { chmodSync(guardDest(dest, CHAT_FILE), 0o755); } catch { /* best effort */ }
  return { ok: true, dest, files: files.map((f) => f.name), manifest };
}

export function verifyChat({ root } = {}) {
  root = root || defaultRoot();
  const checks = [];
  const dest = guardDest(root, 'local-max', 'chat', CHAT_VERSION);
  const need = [CHAT_FILE, CHAT_LIB, MANIFEST_FILE, GUIDE_FILE, CMD_FILE];
  for (const n of need) {
    checks.push({ check: `bundle-file:${n}`, ok: existsSync(join(dest, n)) });
  }
  let manifest = null;
  try {
    manifest = JSON.parse(readFileSync(join(dest, MANIFEST_FILE), 'utf8'));
    checks.push({ check: 'manifest:valid-json', ok: true });
  } catch { checks.push({ check: 'manifest:valid-json', ok: false }); }
  if (manifest) {
    checks.push({ check: 'manifest:version', ok: manifest.version === CHAT_VERSION });
    checks.push({ check: 'manifest:body', ok: manifest.body === BODY_LABEL });
    checks.push({ check: 'manifest:log-cap', ok: manifest.chat_log && manifest.chat_log.max_turns === CHAT_LOG_MAX_TURNS && manifest.chat_log.anchor_turns === CHAT_LOG_ANCHOR_TURNS });
    checks.push({ check: 'manifest:token-budget', ok: manifest.prompt_token_budget === PROMPT_TOKEN_BUDGET });
    const pinned = manifest.pinned_manifests || {};
    for (const [key, dir, file] of [
      ['identity', IDENTITY_DIRNAME, IDENTITY_MANIFEST],
      ['memory', MEMORY_DIRNAME, MEMORY_MANIFEST],
      ['handoff', HANDOFF_DIRNAME, HANDOFF_MANIFEST],
      ['runtime', RUNTIME_DIRNAME, RUNTIME_MANIFEST],
    ]) {
      let match = false;
      try { match = pinnedManifestDigest(guardDest(root, 'local-max', dir, file)) === pinned[key]; } catch {}
      checks.push({ check: `manifest:pin:${key}`, ok: match });
    }
  }
  try {
    const lib = readFileSync(join(dest, CHAT_LIB), 'utf8');
    for (const token of [
      'CHAT_LOG_MAX_TURNS', 'PROMPT_TOKEN_BUDGET', 'identity-sha-mismatch',
      'memory-mirror-stale-refuse', 'chat-log-corrupt', 'HANDOFF-PROTOCOL.md',
      'trimChatLog', 'assembleChatPrompt', 'runChatTurn', 'refuseNote',
    ]) {
      checks.push({ check: `lib:contains:${token}`, ok: lib.includes(token) });
    }
  } catch { checks.push({ check: 'lib:readable', ok: false }); }
  try {
    const chat = readFileSync(join(dest, CHAT_FILE), 'utf8');
    checks.push({ check: 'chat:imports-lib', ok: chat.includes(CHAT_LIB) });
  } catch { checks.push({ check: 'chat:readable', ok: false }); }
  try {
    const guide = readFileSync(join(dest, GUIDE_FILE), 'utf8');
    checks.push({ check: 'guide:substantive', ok: guide.length > 500 && guide.includes('local-max-chat.cmd') });
  } catch { checks.push({ check: 'guide:readable', ok: false }); }
  try {
    const cmd = readFileSync(join(dest, CMD_FILE), 'utf8');
    checks.push({ check: 'cmd:wsl-entry', ok: cmd.includes('wsl.exe') && cmd.includes('/root/brain/local-max/chat/v1/chat.mjs') });
  } catch { checks.push({ check: 'cmd:readable', ok: false }); }
  const ok = checks.every((c) => c.ok);
  return { ok, checks };
}

// ---- CLI ----------------------------------------------------------------------
export function parseArgs(argv) {
  const a = { json: false, build: true, verify: true };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--build') { a.build = true; a.verify = false; }
    else if (t === '--verify') { a.build = false; a.verify = true; }
    else throw new Error(`usage: brain local-max-chat [--json] [--build] [--verify]\nunknown flag: ${t}`);
  }
  return a;
}
export function renderJson(result) { return JSON.stringify(result, null, 2); }
export function renderText(result) {
  if (result.command === 'local-max-chat') {
    const lines = [`local-max-chat: ${result.ok ? 'OK' : 'FAIL'}`];
    if (result.manifest) lines.push(`  bundle: local-max/chat/${result.manifest.version}/ (${result.files.join(', ')})`);
    if (result.checks) for (const c of result.checks) lines.push(`  ${c.ok ? 'ok' : 'FAIL'}  ${c.check}`);
    if (result.error) lines.push(`  error: ${result.error}`);
    return lines.join('\n');
  }
  return JSON.stringify(result);
}
export async function runChat({ json = false, build = true, verify = true, root = null } = {}) {
  root = root || defaultRoot();
  const out = { command: 'local-max-chat', ok: true };
  try {
    if (build) {
      const b = buildChat({ root });
      out.files = b.files; out.manifest = { version: b.manifest.version, body: b.manifest.body };
    }
    if (verify) {
      const v = verifyChat({ root });
      out.checks = v.checks; out.ok = out.ok && v.ok;
    }
  } catch (e) { out.ok = false; out.error = e.message; }
  return out;
}

// ---- box-side entry: single turn or attended REPL -------------------------------
export async function main(argv = [], { base } = {}) {
  if (typeof base !== 'string' || !base) throw new Error('main: base is required');
  const isTty = !!(process.stdin.isTTY && process.stdout.isTTY);
  const singleFromArgs = argv.filter((a) => !a.startsWith('--'));
  if (singleFromArgs.length > 0) {
    const r = await runChatTurn({ base, message: singleFromArgs.join(' ') });
    if (r.reply) console.log(r.reply);
    return r.exit;
  }
  if (!isTty) {
    // Piped stdin: one turn, then exit.
    let data = '';
    for await (const chunk of process.stdin) data += chunk;
    const r = await runChatTurn({ base, message: data });
    if (r.reply) console.log(r.reply);
    return r.exit;
  }
  // Attended REPL.
  const { createInterface } = await import('node:readline');
  console.log('Max (box-local) — bolo bhai, main sun raha hoon. (/exit se band karo)');
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'you> ' });
  rl.prompt();
  let code = 0;
  for await (const line of rl) {
    const msg = line.trim();
    if (!msg) { rl.prompt(); continue; }
    if (msg === '/exit' || msg === '/quit') break;
    if (msg === '/help') {
      console.log('/exit — band karo | bas type karo aur Enter dabao');
      rl.prompt(); continue;
    }
    const r = await runChatTurn({ base, message: msg });
    console.log(r.reply || '(koi jawab nahi)');
    if (r.degraded) console.log('(note: memory stale — degraded mode)');
    code = r.exit === EXIT_REFUSE ? r.exit : 0;
    rl.prompt();
  }
  rl.close();
  return code;
}
