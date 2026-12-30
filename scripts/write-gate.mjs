#!/usr/bin/env node
// write-gate — deterministic admission gate for fact candidates (MASTER-PLAN Part 3 item 2 of 6, WRITE).
// LOCAL-ONLY, zero-dependency. No model, no network, no clock except the injected ctx.today / BRAIN_NOW.
//   checkFact(candidate, ctx) -> {pass, failures, scores:{specificity}, stamps:{valid_from, precision}, notes}
// Four checks, in order: 1 SPECIFICITY · 2 VALID_FROM · 3 SOURCE · 4 RELATIONS.
// Failures bounce to inbox/triage/<id>.triage.json (never dropped, never auto-deleted — retention is indefinite).
// Writes ONLY inbox/triage/ (+ resolved/). Enforcement lives at the two hooks (process-intake, brain merge).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';

export const GATE_VERSION = 'write-gate/v1';
export const SPECIFICITY_MIN = 0.30;
// Append-only in v1 (v2 may remove, never silently retighten). Multi-word phrases are matched first and consumed,
// so "many things" counts once and never also as bare "things". "(bare)" entries are plain word-boundary matches.
export const HEDGE_WORDS_V1 = Object.freeze([
  'maybe', 'probably', 'sometimes', 'often', 'usually', 'generally', 'various', 'several', 'some', 'somehow', 'stuff',
  'things', 'etc', 'kind of', 'sort of', 'a lot', 'lots', 'many things', 'whatever', 'anything', 'someday', 'eventually', 'soon',
]);
// Relation types whose target relation is timeless/definitional: only these let valid_from_precision=unknown through.
export const ATEMPORAL_RELATION_TYPES = Object.freeze(['INSTANCE', 'COMPONENT', 'CONTRADICTS', 'CHALLENGES', 'EXTENDS', 'REFINES']);
export const PRECISIONS = Object.freeze(['day', 'month', 'year', 'unknown']);
// Built-in seed of his known names; ctx.lexicon (read from knowledge/library/dictionaries/personal-lexicon.md when present) extends it.
export const LEXICON_SEED = Object.freeze(['private-term', 'owner-alias']);

const SOURCE_RE = /^[a-z0-9][a-z0-9_.-]*(\/[A-Za-z0-9_.-]+)*$/;
const EXTERNAL_RE = /^external:[A-Za-z0-9_.-]+$/;
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_RE = new RegExp(`^(?:${MONTHS})$`, 'i');
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const sha12 = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const posix = (p) => p.split(sep).join('/');

export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const sortedJson = (v) => JSON.stringify(JSON.parse(stableStringify(v)), null, 2);

// BRAIN_NOW clock convention (same as process-intake.mjs today(): America/Vancouver calendar date).
export function gateToday(env = process.env) {
  const d = env.BRAIN_NOW ? new Date(env.BRAIN_NOW) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

export function candidateId(c) {
  if (c && typeof c.id === 'string' && c.id) return c.id;
  const { id, ...rest } = c || {};
  return `WG-${sha12(stableStringify(rest))}`;
}

// ---------- gate mode: WRITE_GATE env wins over --no-gate; anything but 0/1 refuses (fail-closed, exit 2) ----------
export function resolveGateMode(env = process.env, noGateFlag = false) {
  const raw = env.WRITE_GATE;
  if (raw !== undefined && String(raw).trim() !== '') {
    const v = String(raw).trim().toLowerCase();
    if (v === '0' || v === 'false') return { enabled: false, via: 'env' };
    if (v === '1') return { enabled: true, via: 'env' };
    const e = new Error(`WRITE_GATE must be 0 or 1 (got "${raw}"); refusing — never a silent disable`); e.exitCode = 2; throw e;
  }
  return noGateFlag ? { enabled: false, via: 'flag' } : { enabled: true, via: 'default' };
}

// ---------- check 1: specificity ----------
export function specificityScore(text, { lexicon } = {}) {
  const lex = new Set([...LEXICON_SEED, ...(lexicon ? [...lexicon] : [])].map((s) => String(s).toLowerCase()));
  let rest = ` ${String(text ?? '')} `;
  const words = String(text ?? '').split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}$€£]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean).length;
  const take = (re, cap) => { // count DISTINCT hits (capped) and blank them so later patterns can't double count
    const hits = new Set();
    rest = rest.replace(re, (m) => { hits.add(m.trim().toLowerCase()); return ' '; });
    return Math.min(hits.size, cap);
  };
  const iso = take(/(?<![\d-])\d{4}-\d{2}(?:-\d{2})?(?![\d-])/g, 2);
  const monthYear = take(new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{4}\\b`, 'gi'), 2);
  const money = take(/(?:[A-Za-z]{0,3}[$€£]\s?\d[\d,]*(?:\.\d+)?[kKmMbB]?)|(?<![\w.])\d[\d,]*(?:\.\d+)?(?:[A-Za-z]+|-[A-Za-z]+)(?![\w])|(?<![\w.,-])(?!(?:19|20)\d\d\b)\d[\d,]*(?:\.\d+)?\s+[A-Za-z]+/g, 3);
  // named entities: capitalised token that is not sentence-first, OR a lexicon term (anywhere)
  const ents = new Set();
  const toks = rest.split(/\s+/).filter(Boolean);
  let sentenceStart = true;
  for (const raw of toks) {
    const t = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (t) {
      const low = t.toLowerCase();
      if (lex.has(low)) ents.add(low);
      else if (!sentenceStart && /^\p{Lu}/u.test(t) && t !== 'I' && !MONTH_RE.test(t)) ents.add(low);
    }
    sentenceStart = /[.!?]["')\]]*$/.test(raw);
  }
  const concrete = Math.min(1, iso * 0.5 + monthYear * 0.4 + money * 0.4 + Math.min(ents.size, 6) * 0.25);
  // hedge penalty: phrases first (consumed), then single words; word-boundary, case-insensitive
  let low = ` ${String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s'-]/gu, ' ')} `;
  let hedges = 0;
  for (const h of [...HEDGE_WORDS_V1].sort((a, b) => b.split(' ').length - a.split(' ').length || a.localeCompare(b))) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}'-])${h.replace(/ /g, '\\s+')}(?![\\p{L}\\p{N}'-])`, 'gu');
    low = low.replace(re, () => { hedges++; return ' '; });
  }
  const penalties = -Math.min(0.6, hedges * 0.12);
  const factor = words < 8 ? 0.25 : words < 15 ? 0.5 : 1;
  const score = r6(Math.max(0, concrete + penalties) * factor);
  return { score, concrete: r6(concrete), penalties: r6(penalties), words, hedges, entities: ents.size, dates: iso + monthYear, quantities: money };
}

function missingSignals(s) {
  const out = [];
  if (!s.dates) out.push('no date');
  if (!s.entities) out.push('no named entity');
  if (!s.quantities) out.push('no number/amount');
  if (s.hedges) out.push(`${s.hedges} hedge word${s.hedges > 1 ? 's' : ''}`);
  if (s.words < 15) out.push(`${s.words} words (<15 dampens the score)`);
  return out;
}

// ---------- the four checks ----------
const isRealDate = (s) => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

export function checkFact(candidate, ctx) {
  if (!ctx || !ctx.today || !ctx.registry) { const e = new Error('checkFact: ctx missing (today, registry required)'); e.exitCode = 2; throw e; }
  const c = candidate || {};
  const id = candidateId(c);
  const failures = []; const notes = new Set();
  const fail = (check, code, detail, extra = {}) => failures.push({ check, code, detail, ...extra });

  // 1 specificity
  const spec = specificityScore(c.text, { lexicon: ctx.lexicon });
  if (spec.score < SPECIFICITY_MIN) {
    fail(1, 'SPECIFICITY_LOW', `score ${spec.score.toFixed(3)} < ${SPECIFICITY_MIN.toFixed(2)}; missing: ${missingSignals(spec).join(', ') || 'concreteness'}`);
  }

  // 2 valid_from
  const precision = c.valid_from_precision === undefined || c.valid_from_precision === null ? 'day' : c.valid_from_precision;
  const rels = Array.isArray(c.relations) ? c.relations : [];
  if (!PRECISIONS.includes(precision)) fail(2, 'VALID_FROM_PRECISION_BAD', `precision "${precision}" not in ${PRECISIONS.join('|')}`);
  if (!isRealDate(c.valid_from)) fail(2, 'VALID_FROM_MISSING', `valid_from "${c.valid_from ?? ''}" is missing or not a real YYYY-MM-DD date`);
  else if (c.valid_from < '1900-01-01') fail(2, 'VALID_FROM_IMPLAUSIBLE', `${c.valid_from} is before 1900-01-01`);
  else if (c.valid_from > addDays(ctx.today, 1)) fail(2, 'VALID_FROM_FUTURE', `${c.valid_from} > ${addDays(ctx.today, 1)} (today+1)`);
  if (precision === 'unknown') {
    notes.add('VALID_FROM_UNKNOWN_PRECISION');
    if (!rels.some((r) => r && ATEMPORAL_RELATION_TYPES.includes(r.type))) {
      fail(2, 'VALID_FROM_UNKNOWN_NEEDS_ATEMPORAL', `precision=unknown needs a relation of type ${ATEMPORAL_RELATION_TYPES.join('|')}`);
    }
  }

  // 3 source
  const src = c.source;
  if (typeof src !== 'string' || !src.trim()) fail(3, 'SOURCE_MISSING', 'source attribution is required');
  else if (!(EXTERNAL_RE.test(src) || (SOURCE_RE.test(src) && !src.split('/').includes('..')))) {
    fail(3, 'SOURCE_MALFORMED', `source "${src}" is not a path/label (no spaces; or external:<label>)`);
  } else if (src.includes('/') && ctx.repoRoot) {
    notes.add(existsSync(join(ctx.repoRoot, src)) ? 'source_verified' : 'SOURCE_UNVERIFIED');
  }

  // 4 relations
  let good = 0; const relFails = [];
  if (!Array.isArray(c.relations) || !c.relations.length) fail(4, 'RELATIONS_MISSING', 'at least one {type, target} relation is required');
  else {
    const types = ctx.registry.types || {};
    c.relations.forEach((r, i) => {
      const t = r && typeof r.type === 'string' ? r.type : ''; const g = r && typeof r.target === 'string' ? r.target : '';
      const before = relFails.length;
      if (!t || !Object.prototype.hasOwnProperty.call(types, t)) relFails.push({ check: 4, code: 'RELATION_TYPE_UNKNOWN', detail: `entry ${i}: type "${t}" not in relations-registry.json` });
      if (g && g === id) relFails.push({ check: 4, code: 'RELATION_SELF', detail: `entry ${i}: target "${g}" is the candidate itself` });
      else if (!g || !(ctx.factsIndex?.has(g) || ctx.pageIds?.has(g) || ctx.batchIds?.has(g))) relFails.push({ check: 4, code: 'RELATION_TARGET_UNKNOWN', detail: `entry ${i}: target "${g}" resolves to no fact, page or same-batch candidate` });
      if (relFails.length === before) good++;
    });
    // entries are judged independently; the check passes with >=1 good entry, bad siblings stay visible as advisories
    for (const f of relFails) fail(f.check, f.code, f.detail, good ? { advisory: true } : {});
  }

  failures.sort((a, b) => a.check - b.check || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0) || (a.detail < b.detail ? -1 : a.detail > b.detail ? 1 : 0));
  return {
    pass: failures.every((f) => f.advisory),
    failures,
    scores: { specificity: spec.score },
    stamps: { valid_from: isRealDate(c.valid_from) ? c.valid_from : null, precision },
    notes: [...notes].sort(),
    relations_ok: good,
  };
}

// ---------- ctx from the real repo ----------
const readJsonl = (p) => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
function walkMd(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walkMd(p, out); else if (n.endsWith('.md')) out.push(p);
  }
  return out;
}

export function buildCtx({ root, env = process.env, batchIds = [] } = {}) {
  const regPath = join(root, 'relations-registry.json');
  let registry;
  try { registry = JSON.parse(readFileSync(regPath, 'utf8')); } catch (e) { const x = new Error(`relations-registry.json unreadable: ${e.message}`); x.exitCode = 2; throw x; }
  if (!registry || typeof registry.types !== 'object') { const x = new Error('relations-registry.json has no "types"'); x.exitCode = 2; throw x; }
  // factsIndex: F-ids on `[F-NNNN]` lines under knowledge/ (scripts/build-index.mjs factGraph walk) + core/facts.jsonl ids/origins.
  // pageIds: frontmatter `id:` of every .md under PAGE_DIRS (scripts/brain.mjs loadPages(), PAGE_DIRS = knowledge, people, projects, topics) + core/.
  const factsIndex = new Set(); const pageIds = new Set();
  for (const row of readJsonl(join(root, 'core', 'facts.jsonl'))) { if (row.id) factsIndex.add(row.id); if (row.origin) factsIndex.add(row.origin); }
  for (const d of ['knowledge', 'people', 'projects', 'topics', 'core']) {
    for (const p of walkMd(join(root, d))) {
      const t = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
      const fm = /^---\n([\s\S]*?)\n---/.exec(t);
      const idm = fm && /^id:\s*(\S+)\s*$/m.exec(fm[1]);
      if (idm) pageIds.add(idm[1]);
      if (d !== 'core') for (const m of t.matchAll(/^\[(F-\d{4,})\]/gm)) factsIndex.add(m[1]);
    }
  }
  const lexicon = new Set(LEXICON_SEED);
  const lexPath = join(root, 'knowledge', 'library', 'dictionaries', 'personal-lexicon.md');
  if (existsSync(lexPath)) {
    for (const l of readFileSync(lexPath, 'utf8').split('\n')) {
      const m = /^(?:[-*]\s+)?\*{0,2}([A-Za-z0-9][\w.-]*)\*{0,2}\s*(?:[:—–|-]|$)/.exec(l.trim());
      if (m) lexicon.add(m[1].toLowerCase());
    }
  }
  return { today: gateToday(env), factsIndex, pageIds, batchIds: new Set(batchIds), registry, repoRoot: root, lexicon };
}

// ---------- triage (bounce, never drop) ----------
const FIX = {
  1: 'add concrete detail: a date, a named person/place/org, an amount or number; drop hedge words; write a full sentence (15+ words scores best)',
  2: 'set valid_from to a real YYYY-MM-DD date (not in the future, not before 1900) with valid_from_precision day|month|year; use precision=unknown ONLY with an INSTANCE/COMPONENT/CONTRADICTS/CHALLENGES/EXTENDS/REFINES relation',
  3: 'set source to the repo path of the raw item (e.g. inbox/raw/<file>.md), a short label like conversation, or external:<label> — no spaces',
  4: 'add >=1 relation {type, target} with a type from relations-registry.json and a target that is an existing F-id, a page id, or a same-batch candidate id (not the candidate itself)',
};
const triageDir = (root) => join(root, 'inbox', 'triage');
const sanitizeId = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'cand';

export function stageTriage(candidate, failures, { root, env = process.env } = {}) {
  const sha = sha12(stableStringify(candidate));
  const dir = triageDir(root);
  mkdirSync(dir, { recursive: true });
  let tid = sanitizeId(candidateId(candidate));
  const pathOf = (i) => join(dir, `${i}.triage.json`);
  if (existsSync(pathOf(tid))) {
    let prev = null;
    try { prev = JSON.parse(readFileSync(pathOf(tid), 'utf8')); } catch { /* corrupt row: keep it, use a suffixed id */ }
    if (prev && prev.sha12 === sha) return tid; // same candidate re-bounced (e.g. intake rerun): idempotent, attempts untouched
    tid = `${tid}-${sha.slice(0, 8)}`;
    if (existsSync(pathOf(tid))) return tid;
  }
  const checks = [...new Set(failures.map((f) => f.check))].sort();
  const row = {
    attempts: 1, candidate, candidate_id: candidateId(candidate), failures,
    notes: [], proposed_by: candidate.proposed_by ?? null, sha12: sha,
    suggested_fix: checks.map((n) => `[check ${n}] ${FIX[n] || 'review the failure detail'}`).join('\n'),
    triaged_at: gateToday(env),
  };
  writeFileSync(pathOf(tid), sortedJson(row) + '\n'); // throws on error: fail-loud, a candidate is never silently lost
  return tid;
}

export function listTriage(root) {
  const dir = triageDir(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.triage.json')).sort().map((n) => {
    try { return { id: n.replace(/\.triage\.json$/, ''), ...JSON.parse(readFileSync(join(dir, n), 'utf8')) }; } catch { return { id: n.replace(/\.triage\.json$/, ''), corrupt: true, failures: [], triaged_at: '' }; }
  }).sort((a, b) => (a.triaged_at < b.triaged_at ? -1 : a.triaged_at > b.triaged_at ? 1 : a.id < b.id ? -1 : 1));
}

export async function retryTriage(id, { root, env = process.env, deps = {} } = {}) {
  const p = join(triageDir(root), `${sanitizeId(id)}.triage.json`);
  if (!existsSync(p)) { const e = new Error(`no open triage row "${id}"`); e.exitCode = 2; throw e; }
  let row;
  try { row = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { const x = new Error(`triage row "${id}" is corrupt JSON`); x.exitCode = 2; throw x; }
  const check = deps.checkFact || checkFact;
  const ctx = deps.ctx || (deps.checkFact ? { today: gateToday(env), registry: { types: {} } } : buildCtx({ root, env }));
  const res = check(row.candidate, ctx);
  if (res.pass) {
    const stage = deps.stageProposal || (await import('./process-intake.mjs')).stageGatedProposal;
    await stage(row.candidate, res, { root, env });
    const rdir = join(triageDir(root), 'resolved');
    mkdirSync(rdir, { recursive: true });
    const done = { ...row, failures: [], notes: res.notes || [], resolved_at: gateToday(env) };
    writeFileSync(join(rdir, `${sanitizeId(id)}.triage.json`), sortedJson(done) + '\n');
    renameSync(p, join(rdir, `${sanitizeId(id)}.triage.json`)); // archive: the row moves, it is not deleted
    return { pass: true, id, failures: [], notes: res.notes || [] };
  }
  const checks = [...new Set(res.failures.map((f) => f.check))].sort();
  const next = { ...row, attempts: (row.attempts || 1) + 1, failures: res.failures, last_retry_at: gateToday(env),
    suggested_fix: checks.map((n) => `[check ${n}] ${FIX[n] || 'review the failure detail'}`).join('\n') };
  writeFileSync(p, sortedJson(next) + '\n');
  return { pass: false, id, failures: res.failures, attempts: next.attempts };
}

// ---------- CLI ----------
export const WRITE_GATE_USAGE = `brain write-gate [--check FILE...] [--triage] [--retry ID] [--json] [--no-gate]
Deterministic admission gate for fact candidates (specificity >= ${SPECIFICITY_MIN.toFixed(2)}, valid_from stamp,
source attribution, >=1 resolvable typed relation). LOCAL-ONLY, no model, no network.
  --check FILE...  JSON/JSONL files of candidate objects; one result row per candidate
  --triage         list open triage rows (inbox/triage/)
  --retry ID       re-run the gate on a triage row; pass -> stage proposal + archive row; fail -> re-stage (attempts+1)
  --no-gate        disable for this run (WRITE_GATE=0 in env wins; any other WRITE_GATE value but 1 -> exit 2)
Exit 0 ok · 1 candidate(s) failed the gate · 2 usage / refused / unreadable input (zero writes).`;

function loadCandidates(files) {
  const out = [];
  for (const f of files) {
    let txt;
    try { txt = readFileSync(f, 'utf8'); } catch (e) { const x = new Error(`cannot read ${f}: ${e.code || e.message}`); x.exitCode = 2; throw x; }
    try {
      const t = txt.trim();
      if (t.startsWith('[')) out.push(...JSON.parse(t));
      else if (t.startsWith('{') && !t.includes('\n{')) out.push(JSON.parse(t));
      else for (const l of t.split('\n')) if (l.trim()) out.push(JSON.parse(l));
    } catch (e) { const x = new Error(`corrupt candidate JSON in ${f}: ${e.message}`); x.exitCode = 2; throw x; }
  }
  return out;
}

export async function runWriteGateCmd({ root, args = [], env = process.env, deps = {} } = {}) {
  const res = (code, stdout = '', stderr = '') => ({ code, stdout, stderr });
  try {
    if (args.includes('--help') || args.includes('-h')) return res(0, WRITE_GATE_USAGE + '\n');
    const mode = resolveGateMode(env, args.includes('--no-gate'));
    if (!mode.enabled) return res(0, '', 'writegate: DISABLED for this run\n');
    const json = args.includes('--json');
    if (args.includes('--triage')) {
      const rows = listTriage(root);
      if (json) return res(0, sortedJson(rows.map((r) => ({ id: r.id, codes: r.failures.map((f) => f.code), triaged_at: r.triaged_at, attempts: r.attempts ?? 1 }))) + '\n');
      if (!rows.length) return res(0, 'no open triage rows\n');
      return res(0, rows.map((r) => `${r.id}  ${r.triaged_at}  attempts=${r.attempts ?? 1}  ${[...new Set(r.failures.map((f) => f.code))].join(',')}`).join('\n') + '\n');
    }
    const ri = args.indexOf('--retry');
    if (ri >= 0) {
      const id = args[ri + 1];
      if (!id || id.startsWith('--')) return res(2, '', 'write-gate: --retry needs an ID\n');
      const r = await retryTriage(id, { root, env, deps });
      return res(r.pass ? 0 : 1, json ? sortedJson(r) + '\n' : r.pass ? `${id}: PASS — proposal staged, row archived to inbox/triage/resolved/\n` : `${id}: still failing (attempt ${r.attempts}): ${r.failures.map((f) => f.code).join(',')}\n`);
    }
    const ci = args.indexOf('--check');
    if (ci >= 0) {
      const files = [];
      for (const a of args.slice(ci + 1)) { if (a.startsWith('--')) break; files.push(a); }
      if (!files.length) return res(2, '', 'write-gate: --check needs at least one FILE\n');
      const cands = loadCandidates(files);
      const ids = cands.map(candidateId);
      const check = deps.checkFact || checkFact;
      const ctx = deps.ctx || (deps.checkFact ? { today: gateToday(env), registry: { types: {} } } : buildCtx({ root, env, batchIds: ids }));
      const rows = cands.map((c, i) => ({ id: ids[i], ...check(c, ctx) }));
      const failed = rows.filter((r) => !r.pass).length;
      const out = json ? sortedJson(rows) + '\n'
        : rows.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.id}  specificity=${r.scores?.specificity === undefined ? 'n/a' : Number(r.scores.specificity).toFixed(3)}${r.failures.length ? `  ${r.failures.map((f) => f.code).join(',')}` : ''}`).join('\n') + '\n';
      return res(failed ? 1 : 0, out);
    }
    return res(2, '', WRITE_GATE_USAGE + '\n');
  } catch (e) {
    return res(e.exitCode || 2, '', `write-gate: ${e.message}\n`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = await runWriteGateCmd({ root: process.env.BRAIN_ROOT || resolve(dirname(process.argv[1]), '..'), args: process.argv.slice(2), env: process.env });
  process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exitCode = r.code;
}
