// local-max-chat.test.mjs — LM-5b textual chat shim tests (node:test).
// Deterministic, no network, no box, no Claude seat. Max-written
// (LM-1/2/3/5a precedent).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, writeFileSync, readFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  CHAT_VERSION,
  CHAT_FILE,
  CHAT_LIB,
  MANIFEST_FILE,
  GUIDE_FILE,
  CMD_FILE,
  CHAT_LOG,
  CHAT_LOG_MAX_TURNS,
  CHAT_LOG_ANCHOR_TURNS,
  PROMPT_TURNS_MAX,
  PROMPT_TOKEN_BUDGET,
  EXIT_REFUSE,
  buildChat,
  verifyChat,
  loadChatLog,
  trimChatLog,
  assembleChatPrompt,
  parseChatResponse,
  validateProposal,
  runChatTurn,
  refuseNote,
} from '../scripts/local-max-chat.mjs';

const REPO = resolve(import.meta.dirname, '..');
const FRESH_NOW = Date.parse('2026-10-19T14:40:00Z'); // mirror ~6.3h old => fresh

function fixtureRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'lm5b-'));
  // Copy the real manifests + identity/memory/handoff content so sha
  // pinning and gates verify against genuine files.
  for (const rel of [
    'local-max/identity/v1/identity-manifest.json',
    'local-max/identity/v1/SELF.md',
    'local-max/identity/v1/SOUL.md',
    'local-max/identity/v1/RULEBOOK.md',
    'local-max/identity/v1/LESSONS.md',
    'local-max/identity/v1/PROMISES.md',
    'local-max/memory/v1/mirror-manifest.json',
    'local-max/memory/v1/MEMORY.md',
    'local-max/handoff/v1/handoff.json',
    'local-max/handoff/v1/HANDOFF-PROTOCOL.md',
    'local-max/runtime/v1/runtime-manifest.json',
  ]) {
    cpSync(resolve(REPO, rel), resolve(dir, rel));
  }
  return dir;
}

function builtRoot() {
  const dir = fixtureRoot();
  const r = buildChat({ root: dir });
  assert.equal(r.ok, true);
  return dir;
}

function stubSeat(reply, proposal = null) {
  return async () => ({
    code: 0,
    stdout: JSON.stringify({ type: 'result', result: JSON.stringify({ reply, proposal }) }),
    stderr: '', timedOut: false,
  });
}
function baseDir(dir) { return join(dir, 'local-max'); }
function logPath(dir) { return join(baseDir(dir), 'chat', CHAT_VERSION, CHAT_LOG); }

test('build writes the 5-file bundle, manifest parses', () => {
  const dir = builtRoot();
  for (const n of [CHAT_FILE, CHAT_LIB, MANIFEST_FILE, GUIDE_FILE, CMD_FILE]) {
    assert.ok(existsSync(join(dir, 'local-max/chat/v1', n)), n);
  }
  const doc = JSON.parse(readFileSync(join(dir, 'local-max/chat/v1', MANIFEST_FILE), 'utf8'));
  assert.equal(doc.version, CHAT_VERSION);
  assert.equal(doc.body, 'box-local');
  assert.deepEqual(Object.keys(doc.pinned_manifests).sort(), ['handoff', 'identity', 'memory', 'runtime']);
  rmSync(dir, { recursive: true, force: true });
});

test('verify passes on a fresh build', () => {
  const dir = builtRoot();
  const v = verifyChat({ root: dir });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));
  assert.ok(v.checks.length >= 20);
  rmSync(dir, { recursive: true, force: true });
});

test('cmd wrapper is a Windows entry into WSL chat.mjs', () => {
  const dir = builtRoot();
  const cmd = readFileSync(join(dir, 'local-max/chat/v1', CMD_FILE), 'utf8');
  assert.ok(cmd.includes('wsl.exe'));
  assert.ok(cmd.includes('/root/brain/local-max/chat/v1/chat.mjs'));
  rmSync(dir, { recursive: true, force: true });
});

test('trimChatLog: FIFO under the 40-turn cap, anchor of 10 never evicted, eviction logged', () => {
  const turns = [];
  for (let i = 1; i <= 45; i++) turns.push({ turn: i, role: i % 2 ? 'user' : 'local-max', ts: 't', text: `m${i}` });
  const { turns: out, evicted } = trimChatLog(turns);
  assert.equal(evicted, 5); // 45 convo turns -> 40 + 1 eviction-log entry
  assert.equal(out.filter((t) => t.role === 'user' || t.role === 'local-max').length, CHAT_LOG_MAX_TURNS);
  // Oldest 5 gone (FIFO), newest 10 intact (anchor).
  assert.ok(!out.some((t) => t.turn <= 5 && t.role !== 'system'));
  for (let i = 36; i <= 45; i++) assert.ok(out.some((t) => t.turn === i), `anchor turn ${i} missing`);
  const sys = out.find((t) => t.role === 'system' && t.event === 'log-trim');
  assert.ok(sys && sys.evicted === 5);
});

test('trimChatLog: at the cap, no eviction', () => {
  const turns = [];
  for (let i = 1; i <= CHAT_LOG_MAX_TURNS; i++) turns.push({ turn: i, role: 'user', ts: 't', text: 'x' });
  const { turns: out, evicted } = trimChatLog(turns);
  assert.equal(evicted, 0);
  assert.equal(out.length, CHAT_LOG_MAX_TURNS);
});

test('loadChatLog: corrupt line => corrupt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lm5b-log-'));
  const p = join(dir, 'chat-log.jsonl');
  writeFileSync(p, '{"turn":1,"role":"user"}\nNOT JSON\n');
  const r = loadChatLog(p);
  assert.equal(r.corrupt, true);
  assert.equal(r.ok, false);
  rmSync(dir, { recursive: true, force: true });
});

test('corrupt chat-log => refuse (exit 3) + escalation staged, no seat call', async () => {
  const dir = builtRoot();
  const lp = logPath(dir);
  mkdirSync(join(baseDir(dir), 'chat', CHAT_VERSION), { recursive: true });
  writeFileSync(lp, '{"turn":1,"role":"user"}\nBROKEN\n');
  let seatCalled = false;
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hello', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: async () => { seatCalled = true; return { code: 0, stdout: '', stderr: '', timedOut: false }; },
  });
  assert.equal(r.exit, EXIT_REFUSE);
  assert.equal(r.reason, 'chat-log-corrupt');
  assert.equal(seatCalled, false);
  assert.ok(r.reply.includes('chat diary') || r.reply.includes('diary'));
  const staged = (await import('node:fs')).readdirSync(join(dir, 'inbox/proposals/'));
  assert.ok(staged.some((f) => f.includes('escalation')));
  rmSync(dir, { recursive: true, force: true });
});

test('identity sha drift => refuse (exit 3), no seat call', async () => {
  const dir = builtRoot();
  writeFileSync(join(baseDir(dir), 'identity/v1/SELF.md'), 'TAMPERED');
  let seatCalled = false;
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hello', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: async () => { seatCalled = true; return { code: 0, stdout: '', stderr: '', timedOut: false }; },
  });
  assert.equal(r.exit, EXIT_REFUSE);
  assert.equal(r.reason, 'identity-sha-mismatch');
  assert.equal(seatCalled, false);
  assert.ok(typeof r.reply === 'string' && r.reply.length > 20);
  rmSync(dir, { recursive: true, force: true });
});

test('memory stale >72h => degraded chat (owner law 2026-10-26), no proposal staged', async () => {
  const dir = builtRoot();
  const mp = join(baseDir(dir), 'memory/v1/mirror-manifest.json');
  const doc = JSON.parse(readFileSync(mp, 'utf8'));
  doc.built_at = new Date(FRESH_NOW - 80 * 3600000).toISOString();
  writeFileSync(mp, JSON.stringify(doc));
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hello', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: stubSeat('namaste bhai', { title: 'a fact worth keeping here', body: 'this body is long enough to be valid for staging', kind: 'note' }),
  });
  assert.equal(r.exit, 0);
  assert.equal(r.degraded, true);
  assert.equal(r.proposal_staged, null);
  rmSync(dir, { recursive: true, force: true });
});

test('degraded memory (24-72h) => chat works with warning, no proposal staged', async () => {
  const dir = builtRoot();
  const mp = join(baseDir(dir), 'memory/v1/mirror-manifest.json');
  const doc = JSON.parse(readFileSync(mp, 'utf8'));
  doc.built_at = new Date(FRESH_NOW - 30 * 3600000).toISOString();
  writeFileSync(mp, JSON.stringify(doc));
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hello', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: stubSeat('namaste bhai', { title: 'a fact worth keeping here', body: 'this body is long enough to be valid for staging', kind: 'note' }),
  });
  assert.equal(r.exit, 0);
  assert.equal(r.degraded, true);
  assert.equal(r.proposal_staged, null);
  rmSync(dir, { recursive: true, force: true });
});

test('happy path: structured reply, proposal validated+staged, log has both turns', async () => {
  const dir = builtRoot();
  const r = await runChatTurn({
    base: baseDir(dir), message: 'kaise ho', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: stubSeat('badhiya bhai!', { title: 'he asked how I am doing', body: 'casual check-in, reply was warm and brief in his register', kind: 'note' }),
  });
  assert.equal(r.exit, 0);
  assert.equal(r.reply, 'badhiya bhai!');
  assert.ok(r.proposal_staged && r.proposal_staged.file);
  const staged = readFileSync(join(dir, 'inbox/proposals', r.proposal_staged.file), 'utf8');
  assert.ok(staged.includes('body: box-local'));
  const log = loadChatLog(logPath(dir));
  assert.equal(log.ok, true);
  assert.equal(log.turns.filter((t) => t.role === 'user').length, 1);
  assert.equal(log.turns.filter((t) => t.role === 'local-max').length, 1);
  assert.ok(log.turns.find((t) => t.role === 'local-max').reply_sha256);
  rmSync(dir, { recursive: true, force: true });
});

test('plain-prose seat reply accepted as reply only (no proposal)', async () => {
  const dir = builtRoot();
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hi', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: async () => ({ code: 0, stdout: JSON.stringify({ type: 'result', result: 'are bhai, kya haal!' }), stderr: '', timedOut: false }),
  });
  assert.equal(r.exit, 0);
  assert.equal(r.reply, 'are bhai, kya haal!');
  assert.equal(r.proposal_staged, null);
  rmSync(dir, { recursive: true, force: true });
});

test('seat garbage => response-invalid (exit 1), no assistant turn logged', async () => {
  const dir = builtRoot();
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hi', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }),
  });
  assert.equal(r.exit, 1);
  assert.ok(String(r.reason).startsWith('response-invalid'));
  const log = loadChatLog(logPath(dir));
  assert.ok(!log.turns.some((t) => t.role === 'local-max'));
  rmSync(dir, { recursive: true, force: true });
});

test('proposal with email => refused (privacy), reply still delivered', async () => {
  const dir = builtRoot();
  const r = await runChatTurn({
    base: baseDir(dir), message: 'hi', nowMs: FRESH_NOW, repoDir: dir,
    claudeFn: stubSeat('theek hai', { title: 'contact to remember now', body: 'reach him at somebody@example.com for the follow-up please', kind: 'note' }),
  });
  assert.equal(r.exit, 0);
  assert.equal(r.reply, 'theek hai');
  assert.equal(r.proposal_staged, null);
  assert.ok(!existsSync(join(dir, 'inbox/proposals')) || (await import('node:fs')).readdirSync(join(dir, 'inbox/proposals')).length === 0);
  rmSync(dir, { recursive: true, force: true });
});

test('token budget: oversized history reduces turns first (20->10->5->0)', async () => {
  const dir = builtRoot();
  const lp = logPath(dir);
  mkdirSync(join(baseDir(dir), 'chat', CHAT_VERSION), { recursive: true });
  const lines = [];
  for (let i = 1; i <= 40; i++) {
    lines.push(JSON.stringify({ turn: i, role: i % 2 ? 'user' : 'local-max', ts: 't', text: 'x'.repeat(2000) }));
  }
  writeFileSync(lp, lines.join('\n') + '\n');
  const asm = assembleChatPrompt({ base: baseDir(dir), nowMs: FRESH_NOW });
  assert.equal(asm.ok, true);
  assert.ok(asm.est_tokens <= PROMPT_TOKEN_BUDGET, `est ${asm.est_tokens} over budget`);
  assert.ok(asm.reductions.length > 0);
  assert.equal(asm.reductions[0], 'turns->10');
  assert.ok(asm.turns_used <= 10);
  rmSync(dir, { recursive: true, force: true });
});

test('prompt assembly carries routing note + memory pointer + recent turns', () => {
  const dir = builtRoot();
  const lp = logPath(dir);
  mkdirSync(join(baseDir(dir), 'chat', CHAT_VERSION), { recursive: true });
  writeFileSync(lp, JSON.stringify({ turn: 1, role: 'user', ts: 't', text: 'pehla sawal' }) + '\n'
    + JSON.stringify({ turn: 2, role: 'local-max', ts: 't', text: 'pehla jawab' }) + '\n');
  const asm = assembleChatPrompt({ base: baseDir(dir), nowMs: FRESH_NOW });
  assert.equal(asm.ok, true);
  assert.ok(asm.prompt.includes('HANDOFF') || asm.prompt.includes('front'), 'routing note');
  assert.ok(asm.prompt.includes('Memory mirror') || asm.prompt.includes('memory'), 'memory pointer');
  assert.ok(asm.prompt.includes('pehla sawal'), 'recent turn');
  assert.ok(asm.prompt.includes('box-local'), 'body label');
  assert.equal(asm.turns_used, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('validateProposal rejects hollow/unknown-kind', () => {
  assert.equal(validateProposal({ title: 'x', body: 'y' }).ok, false);
  assert.equal(validateProposal({ title: 'long enough title here', body: 'long enough body here yes', kind: 'bogus' }).ok, false);
});

test('parseChatResponse: structured ok, structured bad-proposal, empty', () => {
  const good = parseChatResponse(JSON.stringify({ type: 'result', result: JSON.stringify({ reply: 'hi', proposal: null }) }));
  assert.equal(good.ok, true);
  assert.equal(good.reply, 'hi');
  const badProp = parseChatResponse(JSON.stringify({ type: 'result', result: JSON.stringify({ reply: 'hi', proposal: { title: 'x' } }) }));
  assert.equal(badProp.ok, true); // reply survives; the bad proposal is refused
  assert.equal(badProp.proposal, null);
  assert.ok(badProp.proposalRefused.includes('title-missing-or-too-short'));
  const empty = parseChatResponse('');
  assert.equal(empty.ok, false);
});

test('refuseNote gives plain-language notes', () => {
  for (const reason of ['identity-sha-mismatch', 'memory-mirror-stale-refuse', 'chat-log-corrupt', 'prompt-over-budget']) {
    const n = refuseNote(reason);
    assert.ok(typeof n === 'string' && n.length > 20, reason);
  }
});

test('CLI: brain local-max-chat --json exits 0, ok', () => {
  const out = execFileSync('node', [resolve(REPO, 'scripts/brain.mjs'), 'local-max-chat', '--json'], { encoding: 'utf8', timeout: 60000 });
  const doc = JSON.parse(out);
  assert.equal(doc.command, 'local-max-chat');
  assert.equal(doc.ok, true, JSON.stringify(doc.checks && doc.checks.filter((c) => !c.ok)));
});
