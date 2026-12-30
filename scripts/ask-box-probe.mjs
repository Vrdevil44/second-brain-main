#!/usr/bin/env node
// ask-box-probe — BOX-SIDE verification of the ask bundle (Wave 4, C10). Runs ON the box (as root, in WSL):
// it imports the bundle that is actually deployed, so its output is evidence about the live code.
//
//   node ask-box-probe.mjs retrieve    deterministic: retrieveFacts over the live corpus root (semantic-prod),
//                                      keyword-only AND with the live embedding vector when Ollama is up, for
//                                      the golden questions. Prints one JSON line per question + a digest.
//                                      Run before and after a deploy: equal digests = equal retrieval.
//   node ask-box-probe.mjs deny        the 403 receipts of handleAskHttp (no header / wrong secret / no secret); sends no real secret.
//   node ask-box-probe.mjs ask         one POSITIVE /api/ask through handleAskHttp, in-process:
//                                      the shared secret is read from its root-owned file INSIDE this process
//                                      and is never printed; only status, request id, a hash of the answer and
//                                      the citation count are. chat-log, pending-questions, inbox proposals and
//                                      audit logs are pointed at a throwaway temp dir, so NOTHING is written to
//                                      production chat history. seat:false, no filing_hints, fixed marker question.
//
// Usage on the box: node /path/ask-box-probe.mjs <mode> [golden-queries.jsonl]
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const ASK = process.env.ASK_MODULE || '/root/brain/local-max/ask/v1/ask.mjs';
const MARKER = 'Wave 4 deploy probe: what do you know about the car? (marker question, not a real ask)';
const m = await import(ASK);
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const cfg0 = m.boxConfig();
const mode = process.argv[2];

if (mode === 'retrieve') {
  const file = process.argv[3];
  const qs = file ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).q) : [MARKER];
  const info = m.indexInfo(cfg0.factsRoot);
  const lines = [];
  let vecUp = false;
  for (const q of qs) {
    const kw = m.retrieveFacts(q, { root: cfg0.root, factsRoot: cfg0.factsRoot, semantic: false, now: '2026-11-09' });
    let sem = null;
    if (info.index_path && info.index_model) {
      const e = await m.embedQuery(m.expandQueryText(q, m.loadAliases(cfg0.factsRoot)), { model: info.index_model });
      if (e && e.vec) { vecUp = true; sem = m.retrieveFacts(q, { root: cfg0.root, factsRoot: cfg0.factsRoot, queryVec: e.vec, now: '2026-11-09' }); }
    }
    lines.push({ q, keyword: kw.hits.map((h) => h.fid), semantic: sem ? sem.hits.map((h) => h.fid) : null });
  }
  for (const l of lines) console.log(JSON.stringify(l));
  console.log(JSON.stringify({ digest: sha(JSON.stringify(lines)), n: lines.length, corpus: info, ollama_embed_up: vecUp }));
} else if (mode === 'ask') {
  const tmp = mkdtempSync(join(tmpdir(), 'ask-probe-'));
  try {
    const cfg = { ...cfg0, chatLog: join(tmp, 'chat-log.jsonl'), inboxDir: join(tmp, 'inbox'), pendingLog: join(tmp, 'pending.jsonl'), convLog: null, auditDir: join(tmp, 'audit') };
    const secret = readFileSync(cfg0.secretFile, 'utf8').trim();                    // in-process only, never printed
    const allow = { hosts: ['127.0.0.1:3000', 'localhost:3000'], ...(existsSync(cfg0.allowFile) ? JSON.parse(readFileSync(cfg0.allowFile, 'utf8')) : {}) }; // same default as the module's readAllow
    const host = allow.hosts[0];
    const headers = { [m.ASK_HEADER]: '1', 'content-type': 'application/json', [m.SECRET_HEADER]: secret, host };
    const t0 = Date.now();
    const res = await m.handleAskHttp({ method: 'POST', headers, ip: '127.0.0.1', rawBody: JSON.stringify({ question: MARKER, seat: false }) }, cfg);
    const b = res.body || {};
    console.log(JSON.stringify({
      status: res.status, request_id: b.request_id || null, refusal_reason: b.refusal_reason || null, detail: b.detail || null, allow_hosts: (allow.hosts || []).length, thinker: b.thinker || null,
      answer_sha256: b.answer ? sha(b.answer) : null, answer_chars: b.answer ? b.answer.length : 0,
      citations: Array.isArray(b.citations) ? b.citations.length : 0, ms: Date.now() - t0,
      chat_log_path: cfg.chatLog.startsWith(tmp) ? 'temp' : 'PRODUCTION',
    }));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
} else if (mode === 'deny') {
  // The 403 receipts of handleAskHttp (past the backend's outer 401 gate). Sends no real secret, answers nothing.
  const tmp = mkdtempSync(join(tmpdir(), 'ask-probe-'));
  try {
    const cfg = { ...cfg0, chatLog: join(tmp, 'chat-log.jsonl'), inboxDir: join(tmp, 'inbox'), pendingLog: join(tmp, 'pending.jsonl'), convLog: null, auditDir: join(tmp, 'audit') };
    const allow = { hosts: ['127.0.0.1:3000', 'localhost:3000'], ...(existsSync(cfg0.allowFile) ? JSON.parse(readFileSync(cfg0.allowFile, 'utf8')) : {}) };
    const base = { 'content-type': 'application/json', host: allow.hosts[0] };
    const call = async (headers) => { const r = await m.handleAskHttp({ method: 'POST', headers, ip: '127.0.0.1', rawBody: JSON.stringify({ question: MARKER, seat: false }) }, cfg); return { status: r.status, error: r.body.error || null, detail: r.body.detail || null }; };
    console.log(JSON.stringify({
      no_ask_header: await call({ ...base }),
      ask_header_wrong_secret: await call({ ...base, [m.ASK_HEADER]: '1', [m.SECRET_HEADER]: 'wrong' }),
      ask_header_no_secret: await call({ ...base, [m.ASK_HEADER]: '1' }),
    }));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
} else {
  console.error('usage: node ask-box-probe.mjs retrieve [golden-queries.jsonl] | ask | deny');
  process.exit(2);
}
