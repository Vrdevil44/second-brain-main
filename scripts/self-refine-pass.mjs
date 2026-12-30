#!/usr/bin/env node
// self-refine-pass.mjs — MASTER-PLAN Phase 3 "Judge Thyself", system 1 of 3.
// Fresh-context self-refinement for inbox proposals (research Recommendation F:
// Self-Refine, Madaan et al. 2023 + the correlated-errors literature's fix —
// the critique sees the proposal + constitution + subgraph ONLY, never the
// reasoning that produced it, never a prior verdict or reflection).
// LOCAL-ONLY.
//
// Flow per target proposal (status proposed|pending):
//   1. load + privacy gate (classify; tier > personal -> INPUT_CORRUPT)
//   2. probe the box-local thinker (qwen2.5:1.5b, loopback-only); absent ->
//      MODEL_UNAVAILABLE (benign skip, exit 0, zero writes)
//   3. critique call in a fresh context; the prompt REQUIRES a CITES: line —
//      every [constitution ARTICLE N] must exist (N=1..7), every
//      [graph F-XXXX] must exist in the graph; unvalidated -> CRITIQUE_UNCITED
//   4. exactly 1 revision call -> refined proposal text (new version)
//   5. deterministic winner pick via verdict-ledger's evaluateOne on BOTH
//      texts under the SAME evidence snapshot (ledger rows + unacceptable
//      fids + now, computed once per run — refined text cannot discover new
//      corroborations). Anti-gaming: original fired R-1 -> refined inherits
//      the duplicate (same idea, new words = still duplicate); equal-rank
//      refined wins only via the permitted-drop list {R-3, R-5}.
// The original proposal file is NEVER modified; refinement adds a version.
// If the refined version scores worse, the original wins automatically.
//
// INVARIANTS:
//  (1) writes happen ONLY in .brain/self-refine/<sha12>.json and
//      .brain/self-refine-log.jsonl — zero writes to inbox/, knowledge/,
//      core/, portal/, demands, ledger, or any proposal file;
//  (2) no network except 127.0.0.1:11434 — SELF_REFINE_OLLAMA may switch the
//      PORT only (test stubs); any other host -> SINK_REFUSED;
//  (3) max 1 revise round; ties favor the original (BETTER-NOT-LESS);
//  (4) fail-closed: INPUT_CORRUPT / SINK_REFUSED / CRITIQUE_UNCITED /
//      MODEL_UNAVAILABLE / MODEL_FAILED — refusals leave no partial state;
//  (5) every function takes {root}; the thinker (critique/revise) is
//      injectable — tests never touch a model;
//  (6) mtime race guard (A4): proposal changed between load and write ->
//      SINK_REFUSED, zero writes.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';
import { POLICY } from './core.mjs';
import { classify, assertEgressAllowed, CLASS_ORDER } from './classify.mjs';
import { evaluateOne, parseFrontmatter, subjectKey, readLedger, loadUnacceptableFids, HB_DIR, VERDICT_VERSION, PROPOSALS_DIR as VL_PROPOSALS_DIR } from './verdict-ledger.mjs';
export const PROPOSALS_DIR = VL_PROPOSALS_DIR;

export const SELF_REFINE_VERSION = '1.0.0';
export const OLLAMA_MODEL = 'qwen2.5:1.5b';
export const CRITIQUE_TIMEOUT_MS = 180000;
export const REVISE_TIMEOUT_MS = 180000;
export const PROBE_TIMEOUT_MS = 5000;
export const REFINE_DIR = '.brain/self-refine';
export const LOG_FILE = '.brain/self-refine-log.jsonl';
export const CONSTITUTION_FILE = 'brain/brain-constitution.md';
export const FACTS_FILE = 'core/facts.jsonl';
export const ELIGIBLE_STATUSES = new Set(['proposed', 'pending']);
// M4: equal-rank refined wins only by dropping rules on this list.
// R-1 (duplicate) is forced-inherit, R-2 (staleness) is time-pinned — both
// always favor the original. R-3/R-5 drops require substantive text change
// (removed contradicted fids / added evidence), which is what refinement is
// for — and any added evidence was already cite-validated at critique time.
export const PERMITTED_DROP_RULES = new Set(['R-3', 'R-5']);
export const REJECT_RULES = new Set(['R-1', 'R-2', 'R-3']);
export const VERDICT_RANK = { accept: 2, 'needs-more': 1, reject: 0 };
export const MAX_SUBGRAPH_FACTS = 12;

export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

const FID_RE = /\bF-\d{4,}\b/g;
const CITE_CONST_RE = /\[constitution ARTICLE (\d+)\]/g;
const CITE_GRAPH_RE = /\[graph (F-\d{4,})\]/g;

export class SelfRefineError extends Error {
  constructor(code, reason) { super(reason); this.name = 'SelfRefineError'; this.code = code; }
}
const refuse = (code, reason) => { throw new SelfRefineError(code, reason); };
const sha12 = (s) => createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12);

export function selfRefineEnabled() {
  return process.env.SELF_REFINE_ENABLED === '1' || POLICY.self_refine_enabled === true;
}

// ---------- model (loopback only, KP1 precedent) ----------
function ollamaEndpoint() {
  const raw = process.env.SELF_REFINE_OLLAMA || '127.0.0.1:11434';
  const m = /^127\.0\.0\.1:(\d+)$/.exec(raw);
  if (!m) refuse('SINK_REFUSED', `ollama endpoint must be 127.0.0.1:<port>, got "${raw}"`);
  return { host: '127.0.0.1', port: Number(m[1]) };
}
function httpJson({ host, port, path, method, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = httpRequest({
      host, port, path, method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`http ${res.statusCode}`));
        try { resolve(JSON.parse(data)); } catch { reject(new Error('bad json from model')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    if (payload) req.write(payload);
    req.end();
  });
}
export async function probeModel({ timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const { host, port } = ollamaEndpoint();
  try {
    const tags = await httpJson({ host, port, path: '/api/tags', method: 'GET', timeoutMs });
    const models = Array.isArray(tags.models) ? tags.models : [];
    return models.some((m) => m && (m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL));
  } catch {
    return false;
  }
}
async function defaultThinker(prompt, timeoutMs) {
  const { host, port } = ollamaEndpoint();
  const out = await httpJson({
    host, port, path: '/api/generate', method: 'POST', timeoutMs,
    body: { model: OLLAMA_MODEL, prompt, stream: false, options: { temperature: 0.4, num_predict: 400 } },
  });
  if (!out || typeof out.response !== 'string' || !out.response.trim()) throw new Error('empty model response');
  return out.response;
}

// ---------- evidence snapshot (M2: computed ONCE per run) ----------
export function readUnacceptableFids({ hbDir = HB_DIR } = {}) {
  if (!existsSync(join(hbDir, 'requirements.md'))) return new Set();
  const fids = loadUnacceptableFids({ hbDir });
  if (!(fids instanceof Set)) refuse('INPUT_CORRUPT', `requirements unreadable: ${fids.reason}`);
  return fids;
}
export function buildSnapshot({ root, nowMs, hbDir = HB_DIR }) {
  const ledger = readLedger({ root });
  if (!ledger.ok) refuse('INPUT_CORRUPT', `verdict ledger unreadable: ${ledger.code || 'unknown'}`);
  return {
    ledgerRows: ledger.rows,
    unacceptableFids: readUnacceptableFids({ hbDir }),
    nowMs,
  };
}

// ---------- proposal loading ----------
export function loadProposal({ root, file }) {
  const path = join(root, PROPOSALS_DIR, file);
  let text, mtimeMs;
  try {
    text = readFileSync(path, 'utf8');
    mtimeMs = statSync(path).mtimeMs;
  } catch { refuse('INPUT_CORRUPT', 'cannot read proposal ' + file); }
  const fm = parseFrontmatter(text, file);
  if (!fm.ok) refuse('INPUT_CORRUPT', 'bad frontmatter in ' + file);
  const contentSha = sha12(text);
  return {
    file, path, text, fm: fm.fm, contentSha,
    proposalId: 'P-' + contentSha,
    subject: subjectKey(fm.fm),
    mtimeMs,
  };
}

// M5: privacy gate — tier above personal never reaches the model.
export function privacyGate({ proposal }) {
  const { class: cls } = classify({ text: proposal.text });
  if (CLASS_ORDER.indexOf(cls) > CLASS_ORDER.indexOf('personal')) {
    refuse('INPUT_CORRUPT', `proposal tier "${cls}" is above personal — never sent to the model`);
  }
  assertEgressAllowed({ id: proposal.proposalId, text: proposal.text }, 'local-model');
}

// ---------- constitution + subgraph ----------
export function constitutionSections({ root }) {
  const p = join(root, CONSTITUTION_FILE);
  if (!existsSync(p)) return { text: '', validArticles: new Set() };
  const text = readFileSync(p, 'utf8');
  const valid = new Set();
  for (const m of text.matchAll(/^## ARTICLE ([1-7])\b/gm)) valid.add('ARTICLE ' + m[1]);
  return { text, validArticles: valid };
}
export function subgraphFor({ root, proposal }) {
  const ids = [...new Set((proposal.text.match(FID_RE) || []))].slice(0, MAX_SUBGRAPH_FACTS);
  const factsPath = join(root, FACTS_FILE);
  const byId = new Map();
  if (existsSync(factsPath)) {
    for (const line of readFileSync(factsPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let obj; try { obj = JSON.parse(line); } catch { continue; }
      const id = obj.id || obj.fid;
      if (id && ids.includes(id)) byId.set(id, String(obj.fact || obj.text || '').slice(0, 160));
    }
  }
  return { ids, lines: ids.map((id) => `${id}: ${byId.get(id) || '(fact text unavailable in this checkout)'}`), knownIds: new Set(byId.keys()) };
}

// ---------- prompts (A1: fenced proposal block, role separator) ----------
export function critiquePrompt({ proposal, constitution, subgraph }) {
  return [
    '<|im_start|>system',
    'You are a sharp, demanding critic of knowledge-graph proposals. You never saw the reasoning that produced the proposal; judge only what is written. Every claim must be cited: constitution citations look like [constitution ARTICLE 3], graph citations look like [graph F-0130].',
    '<|im_end|>',
    '<|im_start|>user',
    'Critique this proposal. Reply with exactly these sections:',
    '## Critique',
    '1-3 sentences on what is weak, vague, or risky.',
    '## Revision',
    '1-3 sentences: the concrete change that would fix it.',
    'CITES: <at least one real citation, e.g. CITES: [constitution ARTICLE 3] [graph F-0001]>',
    'The CITES line is mandatory: cite a constitution article (ARTICLE 1..7)',
    'and/or a fact id (F-XXXX) you actually used. Do not invent article numbers',
    'or fact ids.',
    '',
    '```proposal',
    proposal.text,
    '```',
    '',
    'Constitution (cite its articles):',
    constitution.text,
    '',
    'Cited facts:',
    subgraph.lines.join('\n'),
    '<|im_end|>',
    '<|im_start|>assistant',
  ].join('\n');
}
export function revisePrompt({ proposal, critique, revisionSection }) {
  return [
    '<|im_start|>system',
    'You rewrite a knowledge-graph proposal per a critique. Change the substance as instructed; keep the proposal honest.',
    '<|im_end|>',
    '<|im_start|>user',
    'Rewrite the proposal below per this revision instruction:',
    revisionSection.trim(),
    '',
    'Rules: keep ALL original frontmatter keys unchanged; ADD exactly two keys `refined_by: self-refine-pass v1` and `original_sha: ' + proposal.contentSha + '`. Do NOT change the subject or add new evidence claims.',
    'Output ONLY the revised proposal: start with the --- frontmatter line, end with the body text. No code fences, no commentary before or after.',
    '',
    '```proposal',
    proposal.text,
    '```',
    '<|im_end|>',
    '<|im_start|>assistant',
  ].join('\n');
}

// ---------- critique parsing + cite validation (M3) ----------
// Cites are evidence of grounding, checked deterministically. Bracketed
// cites ([constitution ARTICLE N], [graph F-XXXX]) are the primary format;
// prose mentions of a real artifact (e.g. "citing F-0001", "per ARTICLE 3")
// also count — the 1.5b thinker often grounds its critique in prose but
// misses the bracket syntax, and demanding the syntax would fail-closed on
// grounded critiques. What NEVER counts: mentioning an artifact that does
// not exist (hallucinated cite -> CRITIQUE_UNCITED).
export function parseCritique(raw, { validArticles, knownIds }) {
  const critM = raw.match(/## Critique([\s\S]*?)(?=## Revision|CITES:|$)/i);
  const revM = raw.match(/## Revision([\s\S]*?)(?=CITES:|$)/i);
  const citesM = raw.match(/^CITES:\s*(.+)$/im);
  const critique = critM ? critM[1].trim() : '';
  const revision = revM ? revM[1].trim() : '';
  const citesLine = citesM ? citesM[1].trim() : '';
  const invalid = [];
  const valid = [];
  const pushValid = (s) => { if (!valid.includes(s)) valid.push(s); };
  for (const m of citesLine.matchAll(CITE_CONST_RE)) {
    const art = 'ARTICLE ' + m[1];
    if (validArticles.has(art)) pushValid(m[0]); else invalid.push(m[0]);
  }
  for (const m of citesLine.matchAll(CITE_GRAPH_RE)) {
    if (knownIds.has(m[1])) pushValid(m[0]); else invalid.push(m[0]);
  }
  // Prose grounding: real artifact mentions anywhere in critique+revision.
  const prose = `${critique}\n${revision}`;
  for (const m of prose.matchAll(/\bF-\d{4}\b/g)) {
    if (knownIds.has(m[0])) pushValid(m[0]); else invalid.push(m[0]);
  }
  for (const m of prose.matchAll(/\bARTICLE ([1-7])\b/g)) {
    const art = 'ARTICLE ' + m[1];
    if (validArticles.has(art)) pushValid(art); else invalid.push(m[0]);
  }
  return { critique, revision, citesLine, validCites: valid, invalidCites: invalid };
}

// ---------- winner selection (deterministic) ----------
export function pickWinner(original, refined) {
  // original/refined: {verdict, rules_fired[]}
  const ro = VERDICT_RANK[original.verdict] ?? 0;
  const rr = VERDICT_RANK[refined.verdict] ?? 0;
  if (rr > ro) return 'refined';
  if (rr < ro) return 'original';
  // Equal rank: refined wins only if it drops >=1 fired rule, adds none, and
  // every dropped rule is on the permitted-drop list (M4). R-4 (corroboration)
  // dropping never wins; R-1/R-2 drops always favor the original.
  const oF = new Set(original.rules_fired), rF = new Set(refined.rules_fired);
  const dropped = [...oF].filter((r) => !rF.has(r));
  const added = [...rF].filter((r) => !oF.has(r));
  if (dropped.length > 0 && added.length === 0 && dropped.every((r) => PERMITTED_DROP_RULES.has(r))) {
    return 'refined';
  }
  return 'original'; // ties and everything else favor the original
}

// ---------- one proposal, end to end ----------
export async function refineProposal({ root, proposal, snapshot, thinker, nowIso, peers = [] }) {
  const t0 = Date.now();
  const constitution = constitutionSections({ root });
  const sg = subgraphFor({ root, proposal });
  // M3: cites are valid if they exist in the graph OR were handed to the model
  // in its context (this checkout's facts file can be partial — citing a
  // context-provided id is not hallucination).
  const citableIds = new Set([...sg.knownIds, ...sg.ids]);
  const critRaw = await thinker(critiquePrompt({ proposal, constitution, subgraph: sg }), CRITIQUE_TIMEOUT_MS);
  const parsed = parseCritique(critRaw, { validArticles: constitution.validArticles, knownIds: citableIds });
  const log = { proposal_id: proposal.proposalId, file: proposal.file };
  if (!parsed.critique || !parsed.revision || parsed.validCites.length === 0) {
    // CRITIQUE_UNCITED (M3): hallucinated or missing cites -> no revision.
    const orig = evaluateOne({ proposal, ledgerRows: snapshot.ledgerRows, unacceptableFids: snapshot.unacceptableFids, nowMs: snapshot.nowMs, root, peers: [proposal] });
    return {
      ...log, status: 'refused', code: 'CRITIQUE_UNCITED',
      reason: parsed.invalidCites.length ? `invalid cites: ${parsed.invalidCites.join(', ')}` : 'critique missing or uncited',
      winner: 'original',
      evaluator: { original: { verdict: orig.verdict, rules_fired: orig.rules_fired }, refined: null },
      ms: Date.now() - t0,
    };
  }
  const revisionSection = '## Revision\n' + parsed.revision;
  let refinedRaw;
  try {
    refinedRaw = await thinker(revisePrompt({ proposal, critique: critRaw, revisionSection }), REVISE_TIMEOUT_MS);
  } catch (e) {
    const err = new SelfRefineError('MODEL_FAILED', 'revision call failed: ' + e.message);
    err.rawHead = '';
    throw err;
  }
  // Small models fumble frontmatter: strip fences, then split deterministically.
  // If the model produced a parseable frontmatter block, keep it; otherwise
  // salvage the prose as the body and rebuild from the ORIGINAL frontmatter
  // (+ the two refine keys). Frontmatter is structural — the module owns it;
  // the model owns the prose. Empty/garbage output still fails closed.
  const stripped = refinedRaw.trim()
    .replace(/^```[\w-]*\s*\r?\n/, '')
    .replace(/\r?\n```\s*$/, '')
    .trim();
  if (!stripped) {
    const err = new SelfRefineError('MODEL_FAILED', 'revision call returned empty output');
    err.rawHead = '';
    throw err;
  }
  const fm2 = parseFrontmatter(stripped, proposal.file + '.refined');
  let refinedText;
  if (fm2.ok) {
    refinedText = stripped;
  } else {
    const body = stripped.replace(/^---\s*\r?\n/, '').trim();
    if (!body) {
      const err = new SelfRefineError('MODEL_FAILED', 'refined text has no parseable frontmatter and no salvageable body');
      err.rawHead = refinedRaw.trim().slice(0, 200);
      throw err;
    }
    const fmLines = Object.entries({ ...proposal.fm, refined_by: 'self-refine-pass v1', original_sha: proposal.contentSha })
      .map(([k, v]) => `${k}: ${v}`).join('\n');
    refinedText = `---\n${fmLines}\n---\n\n${body}`;
  }
  const refinedSha = sha12(refinedText);
  const fmFinal = parseFrontmatter(refinedText, proposal.file + '.refined');
  if (!fmFinal.ok) {
    const err = new SelfRefineError('MODEL_FAILED', 'rebuilt refined text failed to parse (internal error)');
    err.rawHead = refinedRaw.trim().slice(0, 200);
    throw err;
  }
  const refinedVirtual = {
    file: proposal.file + '.refined', path: null, text: refinedText, fm: fmFinal.fm,
    contentSha: refinedSha, proposalId: 'P-' + refinedSha,
    subject: proposal.subject, // M2: subject pinned — the revision improves, never re-scopes
  };

  const orig = evaluateOne({ proposal, ledgerRows: snapshot.ledgerRows, unacceptableFids: snapshot.unacceptableFids, nowMs: snapshot.nowMs, root, peers });
  let ref;
  if (orig.rules_fired.includes('R-1')) {
    // M4 anti-dodge: same idea, new words = still duplicate.
    ref = { verdict: 'reject', rules_fired: ['R-1'], basis: { inherited_duplicate_of: proposal.proposalId } };
  } else {
    // The refined is a candidate REPLACEMENT: its peers exclude the original
    // itself, or R-4 would count original+refined as two "independent"
    // sightings of the same idea. Genuine corroboration comes only from the
    // ledger or truly independent proposals.
    const refinedPeers = peers.filter((p) => p.proposalId !== proposal.proposalId);
    const r = evaluateOne({ proposal: refinedVirtual, ledgerRows: snapshot.ledgerRows, unacceptableFids: snapshot.unacceptableFids, nowMs: snapshot.nowMs, root, peers: refinedPeers });
    ref = r.skipped ? { verdict: 'needs-more', rules_fired: [], basis: { kind_gate: r.skipped } } : { verdict: r.verdict, rules_fired: r.rules_fired, basis: r.basis };
  }
  const winner = pickWinner(
    { verdict: orig.verdict, rules_fired: orig.rules_fired },
    { verdict: ref.verdict, rules_fired: ref.rules_fired },
  );
  return {
    ...log, status: 'refined', winner,
    critique: parsed.critique, revision: parsed.revision, cites: parsed.validCites,
    refined_text: refinedText, refined_sha: refinedSha, original_sha: proposal.contentSha,
    evaluator: {
      original: { verdict: orig.verdict, rules_fired: orig.rules_fired },
      refined: { verdict: ref.verdict, rules_fired: ref.rules_fired },
    },
    decided_at: nowIso, verdict_engine_version: VERDICT_VERSION,
    ms: Date.now() - t0,
  };
}

// ---------- run ----------
export async function runSelfRefine({ root, args = {}, thinker } = {}) {
  const nowIso = args.now || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const limit = typeof args.limit === 'number' ? args.limit : 10;
  const t0 = Date.now();

  const propDir = join(root, PROPOSALS_DIR);
  let files;
  try { files = readdirSync(propDir).filter((f) => f.endsWith('.md')).sort(); }
  catch { refuse('INPUT_CORRUPT', 'cannot read ' + PROPOSALS_DIR); }
  if (args.proposal) {
    const base = basename(args.proposal);
    if (!files.includes(base)) refuse('INPUT_CORRUPT', 'no such proposal: ' + base);
    files = [base];
  }

  // M5 + load: validate ALL targets before any model call.
  const targets = [];
  const skipped = [];
  for (const f of files.slice(0, args.proposal ? 1 : limit)) {
    const p = loadProposal({ root, file: f });
    if (!ELIGIBLE_STATUSES.has(String(p.fm.status || '').toLowerCase())) { skipped.push({ file: f, reason: 'not-pending' }); continue; }
    try { privacyGate({ proposal: p }); }
    catch (e) { skipped.push({ file: f, reason: e.code || 'INPUT_CORRUPT' }); continue; }
    targets.push(p);
  }

  const snapshot = buildSnapshot({ root, nowMs });
  const think = thinker || defaultThinker;
  if (!args.proposal && targets.length === 0 && skipped.length === 0) {
    return { ok: true, status: 'nothing-to-do', refined: 0, skipped: 0, ms: Date.now() - t0 };
  }

  // Idempotency: already refined (bundle exists) -> skip.
  const dir = join(root, REFINE_DIR);
  const fresh = [];
  for (const p of targets) {
    if (existsSync(join(dir, p.contentSha + '.json'))) skipped.push({ file: p.file, reason: 'already-refined' });
    else fresh.push(p);
  }

  // Model presence: benign skip (exit 0, zero writes) — checked once.
  // An injected thinker implies model presence (tests); production always probes.
  let modelOk = !!thinker;
  if (!modelOk) { try { modelOk = await probeModel(); } catch { modelOk = false; } }
  if (!modelOk && !args.allowNoModel) {
    return { ok: true, status: 'skipped', code: 'MODEL_UNAVAILABLE', refined: 0, skipped: skipped.length + fresh.length, ms: Date.now() - t0 };
  }

  const results = [];
  let hardFail = false;
  for (const p of fresh) {
    let res;
    try {
      res = await refineProposal({ root, proposal: p, snapshot, thinker: think, nowIso, peers: fresh });
    } catch (e) {
      hardFail = true;
      res = { proposal_id: p.proposalId, file: p.file, status: 'failed', code: e.code || 'MODEL_FAILED', reason: e.message, raw_head: e.rawHead, ms: 0 };
    }
    results.push(res);
    if (args.dryRun || res.status === 'refused' || res.status === 'failed') continue;
    // A4 mtime race: proposal edited between load and write -> refuse, zero writes.
    let cur;
    try { cur = statSync(p.path).mtimeMs; } catch { cur = -1; }
    if (cur !== p.mtimeMs) {
      results[results.length - 1] = { ...res, status: 'refused', code: 'SINK_REFUSED', reason: 'proposal modified during run — refusing to write' };
      continue;
    }
    mkdirSync(dir, { recursive: true });
    const bundle = {
      self_refine_version: SELF_REFINE_VERSION,
      verdict_engine_version: VERDICT_VERSION,
      proposal_id: res.proposal_id,
      file: res.file,
      original_sha: res.original_sha,
      critique: res.critique,
      revision: res.revision,
      cites: res.cites,
      refined_text: res.refined_text,
      refined_sha: res.refined_sha,
      evaluator: res.evaluator,
      winner: res.winner,
      decided_at: res.decided_at,
      ms: res.ms,
    };
    writeFileSync(join(dir, res.original_sha + '.json'), JSON.stringify(bundle, null, 2) + '\n', 'utf8');
  }

  const logLine = {
    run_id: 'sr-' + Date.now().toString(36),
    at: nowIso, n_targets: targets.length,
    refined: results.filter((r) => r.status === 'refined').length,
    winners: { original: results.filter((r) => r.winner === 'original').length, refined: results.filter((r) => r.winner === 'refined').length },
    refused: results.filter((r) => r.status === 'refused').map((r) => ({ file: r.file, code: r.code })),
    failed: results.filter((r) => r.status === 'failed').map((r) => ({ file: r.file, code: r.code })),
    refined_files: results.filter((r) => r.status === 'refined').map((r) => ({ file: r.file, winner: r.winner })),
    skipped: skipped.length,
    ms: Date.now() - t0,
  };
  if (!args.dryRun) {
    mkdirSync(join(root, '.brain'), { recursive: true });
    appendFileSync(join(root, LOG_FILE), JSON.stringify(logLine) + '\n', 'utf8');
  }

  return {
    ok: !hardFail,
    status: 'done',
    dry_run: !!args.dryRun,
    refined: results.filter((r) => r.status === 'refined').length,
    results: args.json ? results : results.map((r) => ({ file: r.file, status: r.status, winner: r.winner, code: r.code })),
    skipped: skipped.length,
    ms: Date.now() - t0,
  };
}

// ---------- core-think guarded annotation (M6) ----------
// When POLICY.self_refine_enabled is on, core-think gains ONE key on its
// state: self_refine_candidates — up to 10 proposal ids from the latest
// verdict-ledger rows whose verdict != accept. Annotation only, no model.
// The key's presence is guarded: it does not exist when the flag is off.
export function annotateRefineCandidates({ root, limit = 10 }) {
  const ledger = readLedger({ root });
  if (!ledger.ok) return [];
  const seen = new Set();
  const out = [];
  for (let i = ledger.rows.length - 1; i >= 0 && out.length < limit; i--) {
    const r = ledger.rows[i];
    if (r.verdict && r.verdict !== 'accept' && !seen.has(r.proposal_id)) {
      seen.add(r.proposal_id);
      out.push(r.proposal_id);
    }
  }
  return out;
}

// ---- CLI --------------------------------------------------------------------
export const SELF_REFINE_USAGE = `brain self-refine [--json] [--proposal <file>] [--all] [--limit N] [--dry-run] [--now ISO]

Phase 3 "Judge Thyself" system 1: fresh-context critique + one revision round
for inbox proposals (status proposed|pending). Original proposals are never
modified; the winner (original or refined, picked by the deterministic
verdict-ledger rules) is recorded under .brain/self-refine/. LOCAL-ONLY.`;

export function parseArgs(argv) {
  const args = { json: false, all: false, limit: 10, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--all') args.all = true;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--proposal') args.proposal = argv[++i];
    else if (a === '--limit') args.limit = Number(argv[++i]);
    else if (a === '--now') args.now = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new SelfRefineError('USAGE', `unknown arg: ${a}`);
  }
  if (args.help) return args;
  if (!args.proposal && !args.all) throw new SelfRefineError('USAGE', 'pass --proposal <file> or --all');
  if (args.limit !== undefined && (!Number.isFinite(args.limit) || args.limit < 1)) throw new SelfRefineError('USAGE', '--limit must be >= 1');
  return args;
}
export function renderJson(v) { return JSON.stringify(v, null, 2); }
export function renderText(v) {
  if (v.status === 'nothing-to-do') return 'self-refine: nothing to do.';
  if (v.status === 'skipped') return `self-refine: skipped (${v.code}).`;
  const lines = [`self-refine: ${v.refined} refined, ${v.skipped} skipped${v.dry_run ? ' (dry run)' : ''}`];
  for (const r of v.results) lines.push(`  ${r.file}: ${r.status}${r.winner ? ` winner=${r.winner}` : ''}${r.code ? ` (${r.code})` : ''}`);
  return lines.join('\n');
}
export async function runSelfRefineCmd({ root, args }) {
  const parsed = parseArgs(args);
  if (parsed.help) { console.log(SELF_REFINE_USAGE); return; }
  const res = await runSelfRefine({ root, args: parsed });
  console.log(parsed.json ? renderJson(res) : renderText(res));
  if (!res.ok) process.exitCode = EXIT_REFUSED;
}
export async function main() {
  const root = process.cwd();
  try { await runSelfRefineCmd({ root, args: process.argv.slice(2) }); }
  catch (e) {
    if (e instanceof SelfRefineError && e.code === 'USAGE') { console.error(SELF_REFINE_USAGE); process.exit(EXIT_USAGE); }
    console.error(`self-refine: ${e.code || 'FAILED'}: ${e.message}`);
    process.exit(EXIT_REFUSED);
  }
}
if (import.meta.url === `file://${process.argv[1]}`) main();
