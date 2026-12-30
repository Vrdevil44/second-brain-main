#!/usr/bin/env node
// promotion-gate — Hard Promotion Gate (MASTER-PLAN Part 3 item 5 of 6, UNDERSTAND). Spec: hard-promotion-gate-spec-v1.md rev 2.
// LOCAL-ONLY, zero dependencies, NO model calls, NO network. Writes NOTHING to knowledge/ — only .brain/.
//
//   gatePromotion(factId, {root, now, strict, ledger, verdicts}) -> {fact_id, pass, criterion, evidence, warnings, checked_at}
//   auditGate({root, now, strict})                               -> every fact at gravity >= 0.8 with its verdict
//   assertRelationUpgradeAllowed(oldType, newType, {token})      -> throws (fail-closed) unless non-causal or his promote token
//   runPromotionGateCmd({root, args, now})                       -> {code, stdout, stderr} for `brain promotion-gate`
//
// Criteria, first match wins, FIXED order G2, G1, G3 (his word outranks mentions):
//   G2  direct confirmation: a session-log approval (scope sync-merge|promote, core.mjs verifyToken semantics) naming the
//       fact id, OR identity permanence tier (permanenceOf >= 0.9, imported from core-gravity.mjs — no forked regexes).
//   G1  2+ independent sightings: (channel, date) pairs across inbox captures, proposal files, demand-question refs and
//       session-log lines. Proposals whose frontmatter `derived_from` names a capture collapse into that capture's sighting.
//       No time window (a 60-day-old sighting counts). The system's own echoes (seka-anomaly proposals, ev:total-echo) never count.
//   G3  corroborating source: cross-verify verifyClaim verdict 'corroborated' ONLY. The gate is sync and offline, so it reads
//       the verdict cross-verify already cached (.brain/cross-verify-cache.jsonl, keyed by sha256 of the extracted claim),
//       or an injected `verdicts` map; it never fetches.
//       FUTURE WORK (not implemented, A2): a second-device corroboration path.
// The gate evaluates EVIDENCE, independent of current gravity. "unpromoted" (exists, no qualifying evidence) is
// pass:false/criterion:null/evidence:[] and is not an error (exit 0); "unknown" (id not in the corpus) is pass:false + UNKNOWN_FACT.
// Fail-closed: any corrupt store / read failure -> pass:false, criterion:null, evidence:[], warnings:['GATE_READ_FAILURE'].
//
// Grandfather (spec 4.1): while .brain/promotion-gate.seeded is absent, the first gate call snapshots every id whose stored
// .brain/gravity.json weight is >= 0.8 and writes the marker. Those ids pass as {criterion:'G2', via:'grandfather-2026-10-20'}
// when no real evidence exists (warning EVIDENCE_PENDING); `strict` ignores the grandfather and demands real evidence.
// If gravity.json is absent at that moment no marker is written (nothing to snapshot).
import { readFileSync, readdirSync, existsSync, appendFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { permanenceOf } from './core-gravity.mjs';
import { tokenOf } from './core.mjs';
import { extractClaim } from './cross-verify.mjs';
import { consultBeforePromote } from './reasoning-mistake-bank.mjs';
import { readQuestions } from './question-store.mjs';
import { CAUSAL_TYPES } from './build-graph.mjs';

export const LEDGER_REL = '.brain/promotion-gate.jsonl';
export const SEEDED_REL = '.brain/promotion-gate.seeded';
export const GRAVITY_REL = '.brain/gravity.json';
export const PROMOTE_THRESHOLD = 0.8;
export const IDENTITY_TIER = 0.9;
export const GRANDFATHER_VIA = 'grandfather-2026-10-20';
export const READ_FAILURE = 'GATE_READ_FAILURE';
export const CRITERION_ORDER = ['G2', 'G1', 'G3'];
export const PROMOTION_GATE_USAGE = 'usage: brain promotion-gate [--check F-NNNN | --audit [--strict]] [--json] [--now ISO]';
const G2_SCOPES = ['sync-merge', 'promote'];
const CORRELATIONAL_TYPES = new Set(['CONTEXT', 'COMPONENT', 'CO_OCCURS']);
const NO_DATE = '0000-00-00';
const FID = /^F-\d+$/;
// Same line format as core.mjs LINE_RE (not exported there; core.mjs is untouched by this item).
const APPROVAL_RE = /^APPROVAL (\S+) \| scope:(promote|constitution|r8-auto-gate|sync-merge) \| ids:(\S+) \| session:(\S+) \| said:"(.+)"$/;

class GateReadError extends Error {}
const fail = (m) => { throw new GateReadError(m); };
const sha = (t) => createHash('sha256').update(t).digest('hex');
const idRe = (id) => new RegExp(`(?<![\\w-])${id}(?!\\d)`);
const read = (p) => readFileSync(p, 'utf8');
const listMd = (dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'README.md').sort() : []);

function frontmatter(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const fm = {};
  if (!m) return fm;
  for (const l of m[1].split('\n')) {
    const k = /^([A-Za-z_][\w-]*):[ \t]*(.*?)[ \t]*$/.exec(l);
    if (k) fm[k[1]] = k[2].replace(/^["']|["']$/g, '');
  }
  return fm;
}

// ---------- corpus: facts ----------
function findFact(root, factId) {
  const kdir = join(root, 'knowledge');
  if (!existsSync(kdir)) fail('knowledge/ missing');
  const re = new RegExp(`^\\[${factId}\\]`);
  for (const d of readdirSync(kdir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const name of listMd(join(kdir, d))) {
      if (name.startsWith('_')) continue;
      for (const line of read(join(kdir, d, name)).split('\n')) {
        if (re.test(line)) return { line, domain: d, file: `knowledge/${d}/${name}` };
      }
    }
  }
  return null;
}
const factText = (line) => {
  const a = line.indexOf('|'), b = line.lastIndexOf('|');
  if (a < 0) return '';
  return (b > a ? line.slice(a + 1, b) : line.slice(0, a)).trim(); // single-pipe: text is the head
};
const factKey = (line) => /(?:^|\s)key:(\S+)/.exec(line.slice(line.lastIndexOf('|') + 1))?.[1] ?? null;

// ---------- approvals (core.mjs verifyToken semantics, rooted at `root`) ----------
function loadApprovals(root) {
  const p = join(root, 'core', 'approvals', 'session-log.md');
  if (!existsSync(p)) return [];
  const out = [];
  for (const raw of read(p).split('\n')) {
    const line = raw.trim();
    const m = APPROVAL_RE.exec(line);
    if (m) out.push({ token: tokenOf(line), at: m[1], scope: m[2], ids: m[3] === '-' ? [] : m[3].split(','), session: m[4] });
  }
  return out;
}
function verifyApproval(root, token, scopes, now) {
  if (!token) return { ok: false, why: 'no token supplied' };
  const a = loadApprovals(root).find((x) => x.token === token);
  if (!a) return { ok: false, why: 'token does not match any line in core/approvals/session-log.md' };
  if (!scopes.includes(a.scope)) return { ok: false, why: `token scope is ${a.scope}, need ${scopes.join('|')}` };
  const at = Date.parse(a.at);
  if (Number.isNaN(at)) return { ok: false, why: 'approval timestamp unparseable' };
  if (at > Date.parse(now)) return { ok: false, why: 'approval timestamp is in the future' };
  return { ok: true, approval: a };
}

// ---------- G2 ----------
function evalG2(root, factId, fact, now) {
  const re = idRe(factId);
  const hits = loadApprovals(root)
    .filter((a) => G2_SCOPES.includes(a.scope) && a.ids.some((i) => re.test(i)))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.token < b.token ? -1 : 1));
  for (const a of hits) {
    if (verifyApproval(root, a.token, G2_SCOPES, now).ok) {
      return { evidence: { criterion: 'G2', token_scope: a.scope, fact_id: factId, at: a.at }, refs: ['core/approvals/session-log.md'] };
    }
  }
  const tier = permanenceOf(factId, fact.line.slice(0, 500), fact.domain);
  if (tier >= IDENTITY_TIER) {
    return { evidence: { criterion: 'G2', via: 'identity-permanence', tier, fact_id: factId }, refs: [fact.file] };
  }
  return null;
}

// ---------- G1 ----------
const stem = (s) => basename(String(s).trim().replace(/^["']|["']$/g, '')).replace(/\.md$/, '');
const isoDay = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s || '')) ? String(s).slice(0, 10) : null);

function collectSightings(root, factId, key) {
  const re = idRe(factId);
  const keyRe = key ? new RegExp(`(?:^|\\s)key:${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`, 'm') : null;
  const mentions = (t) => re.test(t) || (keyRe && keyRe.test(t));
  const raw = [];
  const push = (channel, date, source_file) => raw.push({ channel, date: date || NO_DATE, source_file });

  for (const dir of ['inbox', 'inbox/processed']) {
    for (const name of listMd(join(root, dir))) {
      const text = read(join(root, dir, name));
      if (!mentions(text) || /\bev:total-echo\b/.test(text)) continue;
      const fm = frontmatter(text);
      push(`inbox:${stem(name)}`, isoDay(name) || isoDay(/recorded:(\d{4}-\d{2}-\d{2})/.exec(text)?.[1]) || isoDay(fm.date), `${dir}/${name}`);
    }
  }
  for (const name of listMd(join(root, 'inbox', 'proposals'))) {
    const text = read(join(root, 'inbox', 'proposals', name));
    if (!mentions(text)) continue;
    const fm = frontmatter(text);
    if (fm.kind === 'seka-anomaly' || /\bev:total-echo\b/.test(text)) continue; // system-derived, never independent
    const date = isoDay(fm.date) || isoDay(fm.run) || isoDay(fm.proposed_at) || isoDay(fm.created_at) || isoDay(fm.recorded)
      || isoDay(name) || isoDay(/recorded:(\d{4}-\d{2}-\d{2})/.exec(text)?.[1]);
    const channel = fm.derived_from ? `inbox:${stem(fm.derived_from)}` : `proposal:${stem(name)}`;
    push(channel, date, `inbox/proposals/${name}`);
  }
  // Question funnel: read ONLY through the sanctioned question store (the codebase
  // guards the funnel store against direct reads; readQuestions fail-closes
  // on a corrupt store, which the gate treats as a read failure).
  for (const q of readQuestions(root)) {
    if (re.test(`${q.question || ''} ${q.ev || ''} ${q.answer || ''}`)) push(`question:${q.id}`, isoDay(q.created_at), 'question-store');
  }
  const sp = join(root, 'core', 'approvals', 'session-log.md');
  if (existsSync(sp)) {
    for (const raw0 of read(sp).split('\n')) {
      const line = raw0.trim();
      if (!line || !re.test(line)) continue;
      const session = /\bsession:(\S+)/.exec(line)?.[1] || 'log';
      push(`session-log:${session}`, isoDay(/^APPROVAL (\S+)/.exec(line)?.[1] || line.slice(0, 10)), 'core/approvals/session-log.md');
    }
  }
  // (channel, date) dedupe: same-day same-channel counts once; lexicographic order.
  const byKey = new Map();
  for (const s of raw.sort((a, b) => (a.source_file < b.source_file ? -1 : a.source_file > b.source_file ? 1 : 0))) {
    const k = `${s.channel}\u0000${s.date}`;
    if (!byKey.has(k)) byKey.set(k, s);
  }
  return [...byKey.values()].sort((a, b) => (a.channel < b.channel ? -1 : a.channel > b.channel ? 1 : a.date < b.date ? -1 : a.date > b.date ? 1
    : a.source_file < b.source_file ? -1 : a.source_file > b.source_file ? 1 : 0));
}

// ---------- G3 ----------
function evalG3(root, factId, fact, verdicts) {
  if (verdicts && verdicts[factId]) {
    const v = verdicts[factId];
    return v.verdict === 'corroborated' ? { evidence: { criterion: 'G3', verifier: 'cross-verify', verdict: 'corroborated', sources: [...(v.sources || [])].sort() }, refs: [...(v.sources || [])].sort() } : null;
  }
  const ex = extractClaim(factText(fact.line).replace(/^\[F-\d+\]\s*/, ''));
  if (ex.refused) return null;
  const cp = join(root, '.brain', 'cross-verify-cache.jsonl');
  if (!existsSync(cp)) return null;
  const hash = sha(ex.claim);
  let hit = null;
  read(cp).split('\n').forEach((l) => {
    if (!l.trim()) return;
    let e; try { e = JSON.parse(l); } catch { return; } // cross-verify's own cache reader skips malformed lines
    if ((e.hash || sha(e.claim || '')) === hash) hit = e; // last write wins, as in cross-verify
  });
  if (!hit || hit.verdict !== 'corroborated') return null;
  const sources = [...(hit.sources || [])].sort();
  return { evidence: { criterion: 'G3', verifier: 'cross-verify', verdict: 'corroborated', sources }, refs: sources };
}

// ---------- stores ----------
function loadGravity(root) {
  const p = join(root, GRAVITY_REL);
  if (!existsSync(p)) return null;
  let g; try { g = JSON.parse(read(p)); } catch { fail('gravity.json unparseable'); }
  if (!g || typeof g.weights !== 'object' || g.weights === null) fail('gravity.json malformed');
  return g.weights;
}
function loadGrandfathered(root, weights, now) {
  const p = join(root, SEEDED_REL);
  if (existsSync(p)) {
    let m; try { m = JSON.parse(read(p)); } catch { fail('promotion-gate.seeded unparseable'); }
    if (!m || !Array.isArray(m.ids)) fail('promotion-gate.seeded malformed');
    return new Set(m.ids);
  }
  if (!weights) return new Set(); // nothing to snapshot yet; marker stays absent
  const ids = Object.keys(weights).filter((k) => typeof weights[k] === 'number' && weights[k] >= PROMOTE_THRESHOLD).sort();
  mkdirSync(join(root, '.brain'), { recursive: true });
  const tmp = `${p}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify({ via: GRANDFATHER_VIA, seeded_at: now, ids }, null, 1) + '\n');
  renameSync(tmp, p);
  return new Set(ids);
}
function checkLedger(root) {
  const p = join(root, LEDGER_REL);
  if (!existsSync(p)) return;
  read(p).split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    let r; try { r = JSON.parse(l); } catch { fail(`promotion-gate.jsonl:${i + 1} unparseable`); }
    if (!r || typeof r.fact_id !== 'string' || typeof r.pass !== 'boolean') fail(`promotion-gate.jsonl:${i + 1} malformed`);
  });
}
function appendLedger(root, row) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, LEDGER_REL), JSON.stringify(row) + '\n');
}

// ---------- the gate ----------
const readFailure = (factId, now) => ({ fact_id: factId, pass: false, criterion: null, evidence: [], warnings: [READ_FAILURE], checked_at: now });

function evaluate(factId, { root, now, strict, verdicts }) {
  const weights = loadGravity(root);
  const grand = loadGrandfathered(root, weights, now);
  const gravity = weights && typeof weights[factId] === 'number' ? weights[factId] : null;
  const verdict = { fact_id: factId, pass: false, criterion: null, evidence: [], warnings: [], checked_at: now };
  let refs = [];
  const fact = FID.test(factId) ? findFact(root, factId) : null;
  if (!fact) { verdict.warnings.push('UNKNOWN_FACT'); return { verdict, refs, gravity, grandfathered: false }; }

  const consult = consultBeforePromote(factId, { domain: fact.domain, now, root });
  const warnings = consult.warnings.map((w) => `MISTAKE_BANK:${w.id}:${w.failure_mode}`);

  const done = (criterion, evidence, r) => {
    verdict.pass = true; verdict.criterion = criterion; verdict.evidence = [evidence]; refs = r;
  };
  const isGrand = grand.has(factId);
  let hit = evalG2(root, factId, fact, now);
  if (hit) done('G2', hit.evidence, hit.refs);
  if (!verdict.pass) {
    const sightings = collectSightings(root, factId, factKey(fact.line));
    if (sightings.length >= 2) done('G1', { criterion: 'G1', sightings }, [...new Set(sightings.map((s) => s.source_file))]);
  }
  if (!verdict.pass && (hit = evalG3(root, factId, fact, verdicts))) done('G3', hit.evidence, hit.refs);
  if (!verdict.pass && isGrand) {
    warnings.push('EVIDENCE_PENDING');
    if (!strict) done('G2', { criterion: 'G2', via: GRANDFATHER_VIA, fact_id: factId }, [SEEDED_REL]);
  }
  verdict.warnings = [...new Set(warnings)].sort();
  return { verdict, refs, gravity, grandfathered: isGrand };
}

export function gatePromotion(factId, { root = process.cwd(), now = new Date().toISOString(), strict = false, ledger = true, verdicts } = {}) {
  root = resolve(root);
  let r;
  try {
    checkLedger(root);
    r = evaluate(factId, { root, now, strict, verdicts });
    if (ledger) {
      appendLedger(root, { ts: now, fact_id: factId, gravity: r.gravity, pass: r.verdict.pass, criterion: r.verdict.criterion, evidence_refs: r.refs, warnings: r.verdict.warnings });
    }
  } catch (e) {
    return readFailure(factId, now);
  }
  return r.verdict;
}

// Every fact at stored gravity >= 0.8, with verdict. Throws GateReadError-derived Error on a read failure.
export function auditGate({ root = process.cwd(), now = new Date().toISOString(), strict = false, ledger = true } = {}) {
  root = resolve(root);
  checkLedger(root);
  const weights = loadGravity(root);
  if (!weights) fail('.brain/gravity.json missing');
  const rows = [];
  for (const id of Object.keys(weights).filter((k) => weights[k] >= PROMOTE_THRESHOLD).sort()) {
    const r = evaluate(id, { root, now, strict });
    if (ledger) appendLedger(root, { ts: now, fact_id: id, gravity: r.gravity, pass: r.verdict.pass, criterion: r.verdict.criterion, evidence_refs: r.refs, warnings: r.verdict.warnings });
    rows.push({ ...r.verdict, gravity: r.gravity, grandfathered: r.grandfathered, evidence_pending: r.verdict.warnings.includes('EVIDENCE_PENDING') });
  }
  return { checked_at: now, strict, total: rows.length, passed: rows.filter((x) => x.pass).length, rows };
}

// ---------- relation-type upgrade ban (spec 4.4) ----------
export function assertRelationUpgradeAllowed(oldType, newType, { token, root = process.cwd(), now = new Date().toISOString() } = {}) {
  if (typeof oldType !== 'string' || typeof newType !== 'string' || !oldType || !newType) {
    throw new Error('assertRelationUpgradeAllowed: relation types must be non-empty strings (fail-closed)');
  }
  if (!CAUSAL_TYPES.has(newType) || CAUSAL_TYPES.has(oldType)) return true; // non-causal move, or already causal (not an upgrade)
  const v = verifyApproval(resolve(root), token, ['promote'], now);
  if (!v.ok) {
    const kind = CORRELATIONAL_TYPES.has(oldType) ? 'correlational' : 'non-causal';
    throw new Error(`relation upgrade ${oldType} -> ${newType} refused: ${kind} links never auto-promote to causal without his validation token (${v.why})`);
  }
  return true;
}

// ---------- CLI ----------
function parseArgs(argv) {
  const a = { json: false, strict: false, audit: false, check: null, now: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--strict') a.strict = true;
    else if (t === '--audit') a.audit = true;
    else if (t === '--check') { a.check = argv[++i]; if (!a.check) throw new Error('--check needs F-NNNN'); }
    else if (t === '--now') { a.now = argv[++i]; if (!a.now || Number.isNaN(Date.parse(a.now))) throw new Error('--now needs an ISO timestamp'); }
    else if (t === '--help' || t === '-h') a.help = true;
    else throw new Error(`unknown argument "${t}"`);
  }
  if (a.check && a.audit) throw new Error('--check and --audit are mutually exclusive');
  if (a.check && !FID.test(a.check)) throw new Error(`--check expects F-NNNN (got "${a.check}")`);
  if (a.strict && !a.audit) throw new Error('--strict applies to --audit');
  return a;
}
const summarize = (e) => (e ? (e.criterion === 'G1' ? `${e.sightings.length} sightings` : e.via ? e.via : e.token_scope ? `token ${e.token_scope}` : e.sources ? e.sources.join('+') : e.criterion) : '-');

export function runPromotionGateCmd({ root = process.cwd(), args = [], now = new Date().toISOString() } = {}) {
  let a;
  try { a = parseArgs(args); } catch (e) { return { code: 2, stdout: '', stderr: `brain promotion-gate: ${e.message}\n${PROMOTION_GATE_USAGE}\n` }; }
  if (a.help || (!a.check && !a.audit)) return { code: a.help || args.length === 0 ? 0 : 2, stdout: `${PROMOTION_GATE_USAGE}\n`, stderr: '' };
  const at = a.now || now;
  if (a.check) {
    const v = gatePromotion(a.check, { root, now: at });
    const code = v.warnings.includes(READ_FAILURE) ? 2 : 0;
    const text = `${v.fact_id}: ${v.pass ? 'PASS' : 'FAIL'} criterion=${v.criterion ?? '-'} evidence=${summarize(v.evidence[0])}${v.warnings.length ? ` warnings=${v.warnings.join(',')}` : ''}\n`;
    return { code, stdout: a.json ? JSON.stringify(v, null, 2) + '\n' : text, stderr: code ? `brain promotion-gate: ${READ_FAILURE}\n` : '' };
  }
  let rep;
  try { rep = auditGate({ root, now: at, strict: a.strict }); }
  catch (e) { return { code: 2, stdout: '', stderr: `brain promotion-gate: ${READ_FAILURE}: ${e.message}\n` }; }
  const text = `promotion-gate audit${a.strict ? ' (strict)' : ''}: ${rep.passed}/${rep.total} facts at gravity >= ${PROMOTE_THRESHOLD} pass\n`
    + rep.rows.map((r) => `${r.pass ? 'PASS' : 'FAIL'} ${r.fact_id} g=${r.gravity} criterion=${r.criterion ?? '-'} evidence=${summarize(r.evidence[0])}${r.grandfathered ? ' [grandfathered]' : ''}${r.evidence_pending ? ' [evidence-pending]' : ''}`).join('\n') + '\n';
  return { code: 0, stdout: a.json ? JSON.stringify(rep, null, 2) + '\n' : text, stderr: '' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runPromotionGateCmd({ root: process.env.BRAIN_ROOT || process.cwd(), args: process.argv.slice(2) });
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  process.exitCode = res.code;
}
