#!/usr/bin/env node
// language-gym — deterministic, box-local training + scoring harness for the brain's language
// skills (parse / speak / listen / write). Spec: language-gym-spec-v1 rev.2 (M1-M7, A1-A7).
// NOT a fine-tune: it makes language ability MEASURABLE (MASTER-PLAN measurement rule).
//
// Drills (sampled from brain/language-gold/v1.jsonl with a seeded PRNG, default seed 42):
//   D1 parse  (en->wire)  deterministic rules grade           kind:en2wire
//   D2 speak  (wire->en)  round-trip grade via D1's parser    kind:wire2en
//   D3 listen             word-boundary target + contradiction kind:listen
//   D4 write              deterministic English proxies        kind:write
//   D5 grader-gym         box-only qwen2.5:1.5b judge, ADVISORY, never in the composite
// language_score = mean(D1..D4 pass rates). The wire text is stored verbatim in the gold bank, so
// the gym is protocol-agnostic: WIRE_FIELD_TABLE below is DATA (wire v1 DRAFT), not law.
//
// Candidate / judge are injected interfaces: candidate({drill, prompt, row}) -> string,
// judge({prompt, row}) -> string. Default transport is loopback-only Ollama (127.0.0.1:11434);
// absent => GRADER_UNAVAILABLE (exit 0, advisory). `--candidate gold` is a deterministic oracle.
//
// D5 RUBRIC (versioned with the code, A1): for each wire->EN pair the judge answers
//   {"warmth":0-2,"clarity":0-2,"says":"<one sentence>"}
//   warmth: 0 cold/robotic, 1 neutral, 2 reads like a person talking to him.
//   clarity: 0 meaning lost, 1 mostly clear, 2 every field of the wire is recoverable.
//
// LOCAL-ONLY, zero-dep. Writes ONLY .brain/language-gym-runs*.jsonl[.gz]; NEVER knowledge/, inbox/, portal/.
// Exit: 0 ok | GRADER_UNAVAILABLE; 1 usage | SAMPLE_TOO_SMALL; 2 GOLD_CORRUPT.
// Usage: brain language-gym [--drill D1|D2|D3|D4|D5|--all] [--score] [--report] [--json] [--limit N] [--seed S]
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import http from 'node:http';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));

export const GOLD_DIR = 'brain/language-gold';
export const RUN_LOG = '.brain/language-gym-runs.jsonl';
export const RUN_CAP = 10000;
export const DEFAULT_SEED = 42;
export const DEFAULT_LIMIT = 8;
export const D5_SAMPLES = 5;
export const OLLAMA_MODEL = 'qwen2.5:1.5b';
export const KINDS = ['wire2en', 'en2wire', 'write', 'listen'];
export const DRILLS = ['lead-line', 'compression', 'no-hedge', 'analogy', 'contradiction-first'];
export const SOURCES = ['hand-seed', 'wire-traffic', 'his-correction'];
export const MINIMUMS = { D1: 8, D2: 8, D3: 8, D4: 8 }; // M7
const DRILL_KIND = { D1: 'en2wire', D2: 'wire2en', D3: 'listen', D4: 'write' };
export const HEDGES = ['maybe', 'perhaps', 'might', 'could', 'possibly', 'sort of', 'kind of', 'I think'];
export const COMPRESSION_MAX = 0.7;
export const LEAD_MAX_WORDS = 25;
const ROW_KEYS = ['id', 'kind', 'drill', 'drill_language', 'wire', 'en', 'before', 'after', 'lead_keyword', 'question', 'target', 'supersedes', 'source', 'sha'];

// Wire v1 DRAFT field table — DATA for D1 grading, not law (a ratified v2 only swaps this table).
export const WIRE_FIELD_TABLE = {
  demand: ['id', 'want', 'why', 'accept', 'cost', 'pri'],
  report: ['id', 'status'],
  ask: ['to', 'q', 'context', 'plain'],
  event: ['what', 'note', 'sig'],
  fix: ['of', 'was', 'now', 'why'],
  ping: ['from', 'state', 'load'],
};

export class GymError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const EXIT = { GOLD_CORRUPT: 2, SAMPLE_TOO_SMALL: 1, USAGE: 1 };

const q3 = (n) => Math.round(n * 1000) / 1000;
const isStr = (v) => typeof v === 'string' && v.length > 0;
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// mulberry32 — same PRNG as awareness-benchmark / surprise-v2.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- gold bank ----------
function canonical(o) { return JSON.stringify(Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]))); }
export function rowSha(row) {
  const { sha, ...rest } = row; // eslint-disable-line no-unused-vars
  return createHash('sha256').update(canonical(rest), 'utf8').digest('hex');
}
export function withSha(row) { const { sha, ...rest } = row; return { ...rest, sha: rowSha(rest) }; } // eslint-disable-line no-unused-vars

// Returns null when valid, else a reason string.
export function validateRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return 'row is not an object';
  for (const k of Object.keys(row)) if (!ROW_KEYS.includes(k)) return `unknown key ${k}`;
  if (!isStr(row.id) || !/^LG-\d{4,}$/.test(row.id)) return 'bad id';
  if (!KINDS.includes(row.kind)) return 'bad kind';
  if (typeof row.drill_language !== 'string') return 'bad drill_language';
  if (!(row.supersedes === null || isStr(row.supersedes))) return 'supersedes must be null or a row id';
  if (!SOURCES.includes(row.source)) return 'bad source';
  if (row.kind === 'wire2en' || row.kind === 'en2wire') {
    if (!isStr(row.wire) || !isStr(row.en)) return `${row.kind} needs wire + en`;
  } else if (row.kind === 'listen') {
    if (!isStr(row.question) || !isStr(row.target)) return 'listen needs question + target';
  } else {
    if (!DRILLS.includes(row.drill)) return 'write needs a known drill';
    if (!isStr(row.before) || !isStr(row.after)) return 'write needs before + after';
    if (row.drill === 'lead-line' && !isStr(row.lead_keyword)) return 'lead-line needs lead_keyword (M4)';
  }
  if (row.kind !== 'write' && 'lead_keyword' in row) return 'lead_keyword only for kind:write';
  if (!isStr(row.sha) || row.sha !== rowSha(row)) return 'sha mismatch';
  return null;
}

export function parseGoldFile(text, file = 'gold') {
  const rows = [];
  text.split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    let row;
    try { row = JSON.parse(l); } catch { throw new GymError('GOLD_CORRUPT', `${file}:${i + 1} unparseable JSON`); }
    const bad = validateRow(row);
    if (bad) throw new GymError('GOLD_CORRUPT', `${file}:${i + 1} ${row && row.id ? row.id + ' ' : ''}${bad}`);
    rows.push(row);
  });
  return rows;
}

// M1: referenced id exists, no cycles. Returns the set of superseded ids.
export function validateSupersedes(rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const superseded = new Set();
  for (const r of rows) {
    if (r.supersedes === null) continue;
    if (!byId.has(r.supersedes)) throw new GymError('GOLD_CORRUPT', `${r.id} supersedes missing id ${r.supersedes}`);
    superseded.add(r.supersedes);
  }
  for (const r of rows) {
    const seen = new Set([r.id]);
    let cur = r;
    while (cur.supersedes !== null) {
      if (seen.has(cur.supersedes)) throw new GymError('GOLD_CORRUPT', `supersedes cycle at ${cur.supersedes}`);
      seen.add(cur.supersedes);
      cur = byId.get(cur.supersedes);
    }
  }
  return superseded;
}

export function goldFiles(root = ROOT) {
  const dir = join(root, GOLD_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^v\d+\.jsonl$/.test(f)).sort((a, b) => parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10)).map((f) => join(dir, f));
}

// Loads + validates every version file. Throws GOLD_CORRUPT (callers have written nothing yet).
export function loadGold(root = ROOT) {
  const files = goldFiles(root);
  if (!files.length) throw new GymError('GOLD_CORRUPT', `no gold bank under ${GOLD_DIR}/`);
  const rows = [];
  const ids = new Set();
  for (const f of files) {
    for (const r of parseGoldFile(readFileSync(f, 'utf8'), f)) {
      if (ids.has(r.id)) throw new GymError('GOLD_CORRUPT', `duplicate id ${r.id}`);
      ids.add(r.id);
      rows.push(r);
    }
  }
  const superseded = validateSupersedes(rows);
  return { rows, active: rows.filter((r) => !superseded.has(r.id)), superseded };
}

// Valid chain resolves to the latest row.
export function resolveLatest(rows, id) {
  const next = new Map(rows.filter((r) => r.supersedes !== null).map((r) => [r.supersedes, r.id]));
  let cur = id;
  while (next.has(cur)) cur = next.get(cur);
  return rows.find((r) => r.id === cur) || null;
}

export function checkMinimums(active, drills) {
  for (const d of drills) {
    if (!MINIMUMS[d]) continue;
    const kind = DRILL_KIND[d];
    const rows = active.filter((r) => r.kind === kind);
    const n = d === 'D4' ? rows.filter((r) => r.drill_language === 'en').length : rows.length;
    if (n < MINIMUMS[d]) throw new GymError('SAMPLE_TOO_SMALL', `${d} needs >= ${MINIMUMS[d]} kind:${kind} rows, have ${n}`);
    if (d === 'D4') {
      const missing = DRILLS.filter((x) => !rows.some((r) => r.drill === x && r.drill_language === 'en'));
      if (missing.length) throw new GymError('SAMPLE_TOO_SMALL', `D4 has no row for drill(s): ${missing.join(', ')}`);
    }
  }
}

// ---------- sampling ----------
export function sampleRows(rows, { seed = DEFAULT_SEED, salt = 0, limit = DEFAULT_LIMIT } = {}) {
  const a = [...rows].sort((x, y) => (x.id < y.id ? -1 : 1));
  const rand = mulberry32((seed >>> 0) + salt * 7919);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, limit);
}

// D4: one row per drill first (coverage), then fill from the remainder.
function sampleWrite(rows, opts) {
  const en = rows.filter((r) => r.drill_language === 'en'); // A3
  const shuffled = sampleRows(en, { ...opts, limit: en.length });
  const first = DRILLS.map((d) => shuffled.find((r) => r.drill === d)).filter(Boolean);
  const rest = shuffled.filter((r) => !first.includes(r));
  return [...first, ...rest].slice(0, Math.max(opts.limit, first.length));
}

// ---------- wire parsing (A1: Map canonicalizes field order) ----------
export function parseWire(text) {
  let t = String(text ?? '').replace(/```[a-z]*/gi, '').replace(/`/g, '').trim();
  const segs = t.split('|').map((s) => s.replace(/\s+/g, ' ').trim()).filter((s, i, arr) => s.length || arr.length === 1);
  const fields = new Map();
  const prose = [];
  let type = null;
  segs.forEach((s, i) => {
    if (i === 0) {
      const m = /^@([a-z][a-z0-9_-]*)$/i.exec(s);
      if (m) type = m[1].toLowerCase(); else prose.push(s);
      return;
    }
    const m = /^([a-z][a-z0-9_]*):(.*)$/i.exec(s);
    if (m) fields.set(m[1].toLowerCase(), m[2].trim()); else prose.push(s);
  });
  return { type, fields, prose };
}

const tokens = (s) => new Set(String(s).toLowerCase().split(/[^\p{L}\p{N}$]+/u).filter(Boolean));
export function jaccard(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

// ---------- graders (pure) ----------
export function gradeD1(goldWire, candidateText) {
  const gold = parseWire(goldWire), cand = parseWire(candidateText);
  const required = WIRE_FIELD_TABLE[cand.type] || null;
  const head = cand.type !== null && required !== null;
  const reqOk = head && required.every((f) => cand.fields.has(f));
  const noProse = cand.prose.length === 0;
  // per-field Jaccard over the gold fields, mean (NOT concatenated-string Jaccard); missing field = 0.
  const per = {};
  for (const [k, v] of gold.fields) per[k] = cand.fields.has(k) ? jaccard(v, cand.fields.get(k)) : 0;
  const vals = Object.values(per);
  const mean = vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : 0;
  const jacOk = cand.type === gold.type && mean >= 0.8;
  const checks = { head, required: reqOk, no_prose: noProse, jaccard: jacOk };
  const passed = Object.values(checks).filter(Boolean).length;
  return { pass: passed >= 3, checks, passed_checks: passed, jaccard_mean: q3(mean), per_field: per };
}

export function gradeD2(goldWire, english, wirePrime) {
  const gold = parseWire(goldWire), back = parseWire(wirePrime);
  const gk = [...gold.fields.keys()], bk = [...back.fields.keys()];
  const setEq = gk.length === bk.length && gk.every((k) => back.fields.has(k));
  const typeEq = gold.type !== null && gold.type === back.type;
  let valuesOk = true;
  for (const k of gk) if (back.fields.has(k) && jaccard(gold.fields.get(k), back.fields.get(k)) < 0.6) valuesOk = false;
  const noAt = !String(english ?? '').includes('@');
  const checks = { field_set: setEq, type: typeEq, values: valuesOk, no_at_leak: noAt };
  return { pass: Object.values(checks).every(Boolean), checks };
}

const wordRe = (w) => new RegExp(`(?<![\\p{L}\\p{N}_])${escRe(w)}(?![\\p{L}\\p{N}_])`, 'iu');

function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

// facts: accepted facts ONLY (M3) — [{id, unacceptable:[phrase]}].
export function gradeD3(row, answer, facts = []) {
  const ans = String(answer ?? '');
  const hit = wordRe(row.target).test(ans);
  let near = null;
  if (!hit) {
    const t = row.target.toLowerCase().split(/\s+/);
    const w = ans.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    for (let i = 0; i + t.length <= w.length && !near; i++) {
      const cand = w.slice(i, i + t.length).join(' ');
      const dist = editDistance(cand, t.join(' '));
      if (dist > 0 && dist <= 2) near = { kind: 'D3_near_miss', target: row.target, answer: cand, edit_distance: dist };
    }
  }
  let contradiction = null;
  for (const f of facts) {
    if ((f.unacceptable || []).some((p) => wordRe(p).test(ans))) { contradiction = f.id; break; }
  }
  return { pass: hit && contradiction === null, target_hit: hit, contradiction_fact: contradiction, near_miss: near };
}

const hasContrast = (s) => /\b(but|however|although|yet)\b/i.test(s);
export function gradeD4(row, text) {
  if (row.drill_language !== 'en') return { skipped: true, pass: null };
  const out = String(text ?? '');
  let pass, detail = {};
  switch (row.drill) {
    case 'compression': {
      const ratio = out.length / row.before.length;
      pass = ratio <= COMPRESSION_MAX; detail = { ratio: q3(ratio) }; break;
    }
    case 'no-hedge': {
      const found = HEDGES.filter((h) => wordRe(h).test(out));
      pass = found.length === 0; detail = { hedges: found }; break;
    }
    case 'lead-line': {
      const first = out.trim().split('\n')[0] || '';
      const words = first.split(/\s+/).filter(Boolean).length;
      const kw = wordRe(row.lead_keyword).test(first);
      pass = words <= LEAD_MAX_WORDS && kw; detail = { words, keyword: kw }; break;
    }
    case 'analogy': pass = /\b(like|as if|imagine)\b/i.test(out); break;
    case 'contradiction-first': {
      const first = (out.trim().match(/^[^.!?]*[.!?]?/) || [''])[0];
      pass = hasContrast(first); break;
    }
    default: pass = false;
  }
  return { skipped: false, pass, drill: row.drill, ...detail };
}

// ---------- D3 fact corpus (M3: knowledge/*.jsonl status:accepted ONLY) ----------
export function loadAcceptedFacts(root = ROOT) {
  const dir = join(root, 'knowledge');
  const facts = [];
  if (!existsSync(dir)) return facts;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
    for (const l of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!l.trim()) continue;
      let r; try { r = JSON.parse(l); } catch { continue; }
      if (r && r.status === 'accepted' && isStr(r.id)) facts.push({ id: r.id, unacceptable: Array.isArray(r.unacceptable) ? r.unacceptable.filter(isStr) : [] });
    }
  }
  // `UNACCEPTABLE F-NNNN: phrase` lines apply only to facts that are accepted.
  const hb = process.env.BRAIN_HEARTBEAT_DIR || join(root, 'heartbeat');
  const req = join(hb, 'requirements.md');
  if (existsSync(req)) {
    for (const l of readFileSync(req, 'utf8').split('\n')) {
      const m = /^UNACCEPTABLE\s+(F-\d+):\s*(.+)$/.exec(l.trim());
      const fact = m && facts.find((x) => x.id === m[1]);
      if (fact) fact.unacceptable.push(m[2].trim());
    }
  }
  return facts;
}

// ---------- D5 judge ----------
export function judgeD5Results(samples) {
  const contradictory = samples.some((s) => s.parse_error || s.warmth === null || s.clarity === null
    || (s.warmth === 2 && s.clarity === 2 && /\b(unclear|cold|robotic|confus)/i.test(s.model_says))
    || (s.warmth === 0 && s.clarity === 0 && /\b(very clear|warm and|perfect)/i.test(s.model_says)));
  const allSame = samples.length > 0 && (samples.every((s) => s.warmth === 0 && s.clarity === 0) || samples.every((s) => s.warmth === 2 && s.clarity === 2));
  return contradictory || allSame;
}

function d5Prompt(row) {
  return `Rate this English rendering of a machine message. Reply ONLY with JSON {"warmth":0-2,"clarity":0-2,"says":"one sentence"}.\nwire: ${row.wire}\nenglish: ${row.en}`;
}

async function runD5(rows, { seed, judge }) {
  const picked = sampleRows(rows, { seed, salt: 5, limit: D5_SAMPLES });
  const samples = [];
  for (const row of picked) {
    const raw = String(await judge({ prompt: d5Prompt(row), row }));
    let warmth = null, clarity = null, says = raw.slice(0, 200), parse_error = false;
    try {
      const j = JSON.parse((/\{[\s\S]*\}/.exec(raw) || [raw])[0]);
      warmth = Number.isInteger(j.warmth) && j.warmth >= 0 && j.warmth <= 2 ? j.warmth : null;
      clarity = Number.isInteger(j.clarity) && j.clarity >= 0 && j.clarity <= 2 ? j.clarity : null;
      if (typeof j.says === 'string') says = j.says;
    } catch { parse_error = true; }
    samples.push({ id: row.id, warmth, clarity, model_says: says, ...(parse_error ? { parse_error } : {}) });
  }
  const incoherent = judgeD5Results(samples);
  return { drill: 'D5', samples, floor: null, advisory: true, ...(incoherent ? { code: 'JUDGE_INCOHERENT', quarantined: true } : {}) };
}

// ---------- prompts ----------
const FIELD_TABLE_TEXT = Object.entries(WIRE_FIELD_TABLE).map(([t, f]) => `@${t}: ${f.join(', ')}`).join('\n');
const DRILL_INSTRUCTION = {
  'lead-line': 'Rewrite so the first line is a short lead line (<= 25 words) naming the point.',
  compression: 'Rewrite to at most 70% of the original length, keeping the meaning.',
  'no-hedge': 'Rewrite with no hedging words (maybe, perhaps, might, could, possibly, sort of, kind of, I think).',
  analogy: 'Rewrite using one analogy (like / as if / imagine).',
  'contradiction-first': 'Rewrite so the first sentence states the contrast (but / however / although / yet).',
};
function prompts(row) {
  return {
    D1: `Translate English to a wire message. Format @type|field:value|... , no prose. Types and fields:\n${FIELD_TABLE_TEXT}\nEnglish: ${row.en}\nWire:`,
    D2a: `Translate this wire message to warm plain English, no '@' tokens:\n${row.wire}`,
    D2b: (english) => `Translate English to a wire message. Format @type|field:value|... , no prose. Types and fields:\n${FIELD_TABLE_TEXT}\nEnglish: ${english}\nWire:`,
    D3: `Answer with the exact entity this question asks about.\nQuestion: ${row.question}`,
    D4: `${DRILL_INSTRUCTION[row.drill] || ''}\nText: ${row.before}`,
  };
}

// Deterministic oracle candidate — gold answers (pipeline smoke / VM fixtures, not a model).
export const goldCandidate = async ({ drill, row }) => ({ D1: row.wire, D2a: row.en, D2b: row.wire, D3: row.target, D4: row.after }[drill]);

// ---------- loopback Ollama transport ----------
function ollamaHost() {
  const raw = process.env.LANGUAGE_GYM_OLLAMA || '127.0.0.1:11434';
  const [host, port] = raw.split(':');
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new GymError('GRADER_UNAVAILABLE', 'non-loopback ollama host refused');
  return { host, port: Number(port) || 11434 };
}
function httpJson({ method, path, body, timeout }) {
  const { host, port } = ollamaHost();
  return new Promise((res, rej) => {
    const req = http.request({ host, port, path, method, timeout, headers: { 'content-type': 'application/json' } }, (r) => {
      let d = ''; r.on('data', (c) => { d += c; });
      r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', rej);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
export async function defaultOllama() {
  try {
    const tags = await httpJson({ method: 'GET', path: '/api/tags', timeout: 1500 });
    if (!(tags.models || []).some((m) => m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL)) return null;
  } catch { return null; }
  const gen = async (prompt, temp) => (await httpJson({ method: 'POST', path: '/api/generate', timeout: 60000,
    body: { model: OLLAMA_MODEL, prompt, stream: false, options: { temperature: temp, num_predict: 200 } } })).response || '';
  return { candidate: ({ prompt }) => gen(prompt, 0), judge: ({ prompt }) => gen(prompt, 0) };
}

// ---------- run log (gitignored per-file; 10K cap, rotate oldest 5K to .gz, atomic tmp+rename) ----------
export function appendRun(root, record, { cap = RUN_CAP, ts = Date.now() } = {}) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  const path = join(root, RUN_LOG);
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()) : [];
  if (lines.length >= cap) {
    const half = Math.floor(cap / 2);
    const old = lines.slice(0, lines.length - half), keep = lines.slice(lines.length - half);
    let arch = join(root, `.brain/language-gym-runs-archive-${new Date(ts).toISOString().replace(/[:.]/g, '-')}.jsonl.gz`);
    for (let i = 1; existsSync(arch); i++) arch = arch.replace(/(-\d+)?\.jsonl\.gz$/, `-${i}.jsonl.gz`);
    writeFileSync(arch + '.tmp', gzipSync(old.join('\n') + '\n'));
    renameSync(arch + '.tmp', arch);
    writeFileSync(path + '.tmp', keep.join('\n') + '\n');
    renameSync(path + '.tmp', path);
  }
  appendFileSync(path, JSON.stringify(record) + '\n');
}

export function loadRuns(root = ROOT) {
  const p = join(root, RUN_LOG);
  if (!existsSync(p)) return [];
  const out = [];
  for (const l of readFileSync(p, 'utf8').split('\n')) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch { /* skip torn line */ } }
  return out;
}

// ---------- drills ----------
async function runDrill(d, active, { seed, limit, candidate, facts }) {
  const kind = DRILL_KIND[d];
  const rows = active.filter((r) => r.kind === kind);
  const idx = Number(d[1]);
  const picked = d === 'D4' ? sampleWrite(rows, { seed, salt: idx, limit }) : sampleRows(rows, { seed, salt: idx, limit });
  const results = [], nearMisses = [];
  for (const row of picked) {
    const p = prompts(row);
    let g;
    if (d === 'D1') g = gradeD1(row.wire, await candidate({ drill: 'D1', prompt: p.D1, row }));
    else if (d === 'D2') {
      const english = String(await candidate({ drill: 'D2a', prompt: p.D2a, row }));
      const back = await candidate({ drill: 'D2b', prompt: p.D2b(english), row });
      g = gradeD2(row.wire, english, back);
    } else if (d === 'D3') {
      g = gradeD3(row, await candidate({ drill: 'D3', prompt: p.D3, row }), facts);
      if (g.near_miss) nearMisses.push(g.near_miss);
    } else g = gradeD4(row, await candidate({ drill: 'D4', prompt: p.D4, row }));
    if (g.skipped) continue;
    const { near_miss, ...rest } = g; // eslint-disable-line no-unused-vars
    results.push({ id: row.id, ...rest });
  }
  const passed = results.filter((r) => r.pass).length;
  const out = { drill: d, n: results.length, passed, rate: results.length ? q3(passed / results.length) : 0, sample_ids: results.map((r) => r.id), results };
  if (d === 'D4') {
    const per = {};
    for (const r of results) per[r.drill] = (per[r.drill] ?? true) && r.pass;
    out.drills_passed = Object.values(per).filter(Boolean).length;
    out.drills_total = Object.keys(per).length;
    out.pass = out.drills_passed >= 4; // >= 4/5 drill proxies
  }
  return { out, nearMisses };
}

export async function runGym({ root = ROOT, drills = ['D1', 'D2', 'D3', 'D4'], seed = DEFAULT_SEED, limit = DEFAULT_LIMIT,
  candidate, judge, now = new Date().toISOString(), log = true, cap = RUN_CAP } = {}) {
  let gold;
  try {
    gold = loadGold(root);
    checkMinimums(gold.active, drills);
  } catch (e) {
    if (e instanceof GymError) return { exitCode: EXIT[e.code] ?? 1, code: e.code, message: e.message, wrote: false };
    throw e;
  }
  let tx = null;
  if (candidate === undefined || judge === undefined) tx = await defaultOllama();
  if (candidate === undefined) candidate = tx ? tx.candidate : null;
  if (judge === undefined) judge = tx ? tx.judge : null;
  const needCand = drills.some((d) => d !== 'D5');
  if (needCand && !candidate) {
    return { exitCode: 0, code: 'GRADER_UNAVAILABLE', message: 'no candidate model reachable (advisory skip)', wrote: false };
  }
  const facts = drills.includes('D3') ? loadAcceptedFacts(root) : [];
  const record = { run_id: 'lg-' + createHash('sha256').update(`${now}|${seed}|${drills}`).digest('hex').slice(0, 8), at: now, seed, limit, drills: {}, sample_ids: {} };
  const nearMisses = [];
  const codes = [];
  for (const d of drills) {
    if (d === 'D5') {
      if (!judge) { codes.push('GRADER_UNAVAILABLE'); record.drills.D5 = { drill: 'D5', code: 'GRADER_UNAVAILABLE', advisory: true }; continue; }
      const res = await runD5(gold.active.filter((r) => r.kind === 'wire2en'), { seed, judge });
      if (res.code) codes.push(res.code);
      record.drills.D5 = res; record.sample_ids.D5 = res.samples.map((s) => s.id);
      continue;
    }
    const { out, nearMisses: nm } = await runDrill(d, gold.active, { seed, limit, candidate, facts });
    record.drills[d] = out; record.sample_ids[d] = out.sample_ids; nearMisses.push(...nm);
  }
  const scored = ['D1', 'D2', 'D3', 'D4'].filter((d) => record.drills[d]);
  if (scored.length === 4) record.language_score = q3(scored.reduce((s, d) => s + record.drills[d].rate, 0) / 4);
  record.near_misses = nearMisses;
  record.codes = codes;
  if (log) appendRun(root, record, { cap });
  return { exitCode: 0, record, code: codes.find((c) => c === 'JUDGE_INCOHERENT') || (codes.length ? codes[0] : undefined), wrote: log };
}

// ---------- report ----------
const BARS = '▁▂▃▄▅▆▇█';
export function sparkline(vals) { return vals.map((v) => BARS[Math.min(7, Math.floor(v * 8))]).join(''); }

export function buildReport(runs) {
  const last = runs.slice(-20);
  const series = {};
  for (const d of ['D1', 'D2', 'D3', 'D4']) series[d] = last.filter((r) => r.drills?.[d] && typeof r.drills[d].rate === 'number').map((r) => r.drills[d].rate);
  // M5: incoherent / unavailable D5 runs never reach the sparkline.
  series.D5 = last.filter((r) => r.drills?.D5?.samples && !r.drills.D5.quarantined && r.drills.D5.code === undefined)
    .map((r) => r.drills.D5.samples.reduce((s, x) => s + x.warmth + x.clarity, 0) / (r.drills.D5.samples.length * 4));
  const quarantined = last.filter((r) => r.drills?.D5?.quarantined).length;
  return { runs: last.length, series, d5_quarantined_runs: quarantined };
}

export function renderReport(rep) {
  const L = [`language-gym report — last ${rep.runs} run(s)`];
  for (const [d, v] of Object.entries(rep.series)) {
    L.push(`  ${d}: ${v.length ? sparkline(v) + ` (latest ${v[v.length - 1]})` : 'no data'}${d === 'D5' ? ` [advisory${rep.d5_quarantined_runs ? `; ${rep.d5_quarantined_runs} JUDGE_INCOHERENT run(s) excluded` : ''}]` : ''}`);
  }
  return L.join('\n');
}

export function renderText(res) {
  if (res.code && !res.record) return `language-gym: ${res.code}: ${res.message}`;
  const r = res.record, L = [`language-gym seed ${r.seed}${r.language_score !== undefined ? ` — language_score ${r.language_score}` : ''}`];
  for (const [d, o] of Object.entries(r.drills)) {
    if (d === 'D5') L.push(`  D5 (advisory): ${o.code ? o.code : `${o.samples.length} judged`}`);
    else L.push(`  ${d}: ${o.passed}/${o.n} (rate ${o.rate})${d === 'D4' ? ` · drills ${o.drills_passed}/${o.drills_total}` : ''}`);
  }
  if (r.near_misses.length) L.push(`  D3 near-misses: ${r.near_misses.length}`);
  return L.join('\n');
}

export const LANGUAGE_GYM_USAGE = `brain language-gym [--drill D1|D2|D3|D4|D5|--all] [--score] [--report] [--json] [--limit N] [--seed S] [--candidate ollama|gold]
Deterministic, box-local language training harness (LOCAL-ONLY). D1 parse en->wire, D2 speak wire->en
round-trip, D3 listen comprehension, D4 write proxies, D5 advisory judge (box qwen2.5:1.5b only).
--score runs D1-D4 -> language_score = mean(pass rates) (awareness-benchmark metric 6). --report: per-drill
sparklines over the last 20 runs. Runs append to .brain/language-gym-runs.jsonl (gitignored, 10K cap).
Codes: GOLD_CORRUPT exit 2 (zero writes) | SAMPLE_TOO_SMALL exit 1 | GRADER_UNAVAILABLE exit 0 | JUDGE_INCOHERENT logged.`;

export function parseArgs(argv) {
  const a = { drills: null, all: false, score: false, report: false, json: false, limit: DEFAULT_LIMIT, seed: DEFAULT_SEED, candidate: 'ollama', help: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    const val = () => argv[++i];
    if (t === '--drill') { const v = val(); if (!['D1', 'D2', 'D3', 'D4', 'D5'].includes(v)) { a.error = `bad --drill ${v}`; break; } (a.drills ||= []).push(v); }
    else if (t === '--all') a.all = true;
    else if (t === '--score') a.score = true;
    else if (t === '--report') a.report = true;
    else if (t === '--json') a.json = true;
    else if (t === '--limit') { a.limit = Number(val()); if (!Number.isInteger(a.limit) || a.limit < 1) { a.error = 'bad --limit'; break; } }
    else if (t === '--seed') { a.seed = Number(val()); if (!Number.isInteger(a.seed)) { a.error = 'bad --seed'; break; } }
    else if (t === '--candidate') { a.candidate = val(); if (!['ollama', 'gold'].includes(a.candidate)) { a.error = 'bad --candidate'; break; } }
    else if (t === '--help' || t === '-h') a.help = true;
    else { a.error = `unknown flag ${t}`; break; }
  }
  return a;
}

export async function runLanguageGym({ root = ROOT, argv, ...inject }) {
  const a = parseArgs(argv);
  if (a.error) return { exitCode: 1, output: `language-gym: ${a.error}\n${LANGUAGE_GYM_USAGE}` };
  if (a.help) return { exitCode: 0, output: LANGUAGE_GYM_USAGE };
  if (a.report) {
    const rep = buildReport(loadRuns(root));
    return { exitCode: 0, report: rep, output: a.json ? JSON.stringify(rep, null, 2) : renderReport(rep) };
  }
  const drills = a.all ? ['D1', 'D2', 'D3', 'D4', 'D5'] : a.score ? ['D1', 'D2', 'D3', 'D4'] : (a.drills || ['D1', 'D2', 'D3', 'D4', 'D5']);
  const res = await runGym({ root, drills, seed: a.seed, limit: a.limit, ...(a.candidate === 'gold' ? { candidate: goldCandidate } : {}), ...inject });
  const body = res.record ? (a.json ? JSON.stringify(res.record, null, 2) : renderText(res)) : (a.json ? JSON.stringify({ code: res.code, message: res.message }) : renderText(res));
  return { ...res, output: body };
}

async function main(argv) {
  try {
    const res = await runLanguageGym({ root: ROOT, argv });
    (res.exitCode === 0 ? console.log : console.error)(res.output);
    process.exitCode = res.exitCode;
  } catch (e) { console.error(`language-gym: ${e.code || 'FAILED'}: ${e.message}`); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
