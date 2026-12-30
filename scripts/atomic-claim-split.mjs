#!/usr/bin/env node
// atomic-claim-split — one-assertion-per-claim splitter + bidirectional clash check (MASTER-PLAN Part 3 item 3 of 6, READ/UNDERSTAND).
// LOCAL-ONLY, zero-dependency (node built-ins only). No model, no network, no clock, no filesystem: every export is pure.
//   splitClaims(text, parent?) -> {claims, error, deduped}      conservative: under-split beats over-split
//   checkClash(newClaim, oldFact) -> {clash, kind}              NEGATION-SWAP | NUMBER-CLASH
//   detectClashes(claim, factIndex) -> [{id, kind, order, text}] runs BOTH orders so an asymmetric bug cannot hide a clash
//   resolveSplitMode(env) -> {enabled, via}                     ATOMIC_SPLIT=0 disables the intake hook; other values exit 2
// The splitter writes nothing. A clash only rides a PENDING proposal as `replaces:` frontmatter (existing merge path applies it
// after his validation) — a clash never auto-supersedes.

export const SPLIT_VERSION = 'atomic-claim-split/v1';

// A1: intentionally short; compounds whose verbs are not listed (and not regular -ed/-s forms) stay whole (accepted under-split).
export const FINITE_VERBS = Object.freeze([
  'be', 'is', 'are', 'was', 'were', 'has', 'have', 'had', 'does', 'do', 'did', 'will', 'would', 'can', 'could', 'should',
  'must', 'may', 'might', 'seems', 'appears', 'becomes', 'remains', 'means',
]);
// A2: inlined, no external lexicon. Matching is case-insensitive and plural-insensitive (see unitKey).
export const METRIC_UNITS = Object.freeze([
  '$', '%', 'GB', 'MB', 'hours', 'minutes', 'degrees', 'mph', 'TB', 'kg', 'km', 'days', 'weeks', 'months', 'years',
  '€', '£', '₹', 'USD', 'CAD', 'EUR', 'GBP', 'INR', 'AUD', 'JPY',
]);

const FINITE_SET = new Set(FINITE_VERBS);
const REGULAR_VERB_RE = /^[A-Za-z]+(?:ed|s)$/; // M1: ASCII-only class, applied to a WHOLE token (a non-ASCII token can never match)
const NEGATION_WORDS = new Set(['not', 'never', 'no', 'none']);
export const NEGATION_JACCARD_MIN = 0.55; // KP1 precedent
const MIN_SIDE_TOKENS = 3;
const NUL = '\u0001'; // placeholder for protected periods

// ---------- mode: ATOMIC_SPLIT env; anything but 0/1 refuses (fail-closed, exit 2) — same semantics as WRITE_GATE ----------
export function resolveSplitMode(env = process.env) {
  const raw = env.ATOMIC_SPLIT;
  if (raw !== undefined && String(raw).trim() !== '') {
    const v = String(raw).trim().toLowerCase();
    if (v === '0' || v === 'false') return { enabled: false, via: 'env' };
    if (v === '1') return { enabled: true, via: 'env' };
    const e = new Error(`ATOMIC_SPLIT must be 0 or 1 (got "${raw}"); refusing — never a silent disable`); e.exitCode = 2; throw e;
  }
  return { enabled: true, via: 'default' };
}

// ---------- normalization (dedupe key): lowercase, curly quotes, collapsed whitespace, trailing punctuation stripped ----------
export function normalizeText(s) {
  return String(s ?? '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ').trim().replace(/[\s.!?,;:]+$/, '').trim();
}

// ---------- splitClaims ----------
const ABBREV_RE = /\b(?:Dr|Mr|Ms|Mrs|Prof|Fig|St|vs|Sr|Jr)\./gi;
const DOTTED_ABBREV_RE = /\b(?:e\.g|i\.e)\./gi;
function protectDots(s) {
  return s
    .replace(/https?:\/\/\S+|www\.\S+/gi, (m) => m.replace(/\./g, NUL))
    .replace(DOTTED_ABBREV_RE, (m) => m.replace(/\./g, NUL))
    .replace(ABBREV_RE, (m) => m.replace(/\./g, NUL))
    .replace(/(\d)\.(?=\d)/g, `$1${NUL}`) // decimals
    .replace(/\b([A-Z])\.(?=\s+[A-Z]\.)/g, `$1${NUL}`); // initials: "J. Smith"
}

function sentences(line) {
  const p = protectDots(line);
  // boundary: .!? (plus closers) followed by whitespace/end, or ';'
  const parts = p.replace(/([.!?]+["')\]]*)(?=\s|$)/g, '$1\n').replace(/;/g, '\n').split('\n');
  return parts.map((x) => x.replace(new RegExp(NUL, 'g'), '.').trim()).filter(Boolean);
}

const tokensOf = (s) => String(s).split(/\s+/).map((t) => t.replace(/^[^A-Za-z0-9\u0080-￿$%]+|[^A-Za-z0-9\u0080-￿$%]+$/g, '')).filter(Boolean);
function hasFiniteVerb(tokens) {
  return tokens.some((t) => FINITE_SET.has(t.toLowerCase()) || REGULAR_VERB_RE.test(t));
}
const validSide = (s) => { const t = tokensOf(s); return t.length >= MIN_SIDE_TOKENS && hasFiniteVerb(t); };

// top-level (outside (), [], "") positions of ` and ` / `, and `
function andCuts(s) {
  const cuts = []; let depth = 0; let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth) depth--;
    else if (ch === '"') inQ = !inQ;
    if (depth || inQ) continue;
    const m = /^(?:,\s+and|\s+and)\s+/i.exec(s.slice(i));
    if (m) cuts.push({ at: i, len: m[0].length });
  }
  return cuts;
}
function splitConjunction(s) {
  const out = []; let rest = s;
  for (;;) {
    let hit = null;
    for (const c of andCuts(rest)) {
      const left = rest.slice(0, c.at).replace(/[\s,]+$/, '');
      const right = rest.slice(c.at + c.len).trim();
      if (validSide(left) && validSide(right)) { hit = { left, right }; break; }
    }
    if (!hit) { out.push(rest); return out; }
    out.push(hit.left); rest = hit.right;
  }
}

// Bullet grouping. A top-level bullet plus all deeper-indented bullets under it is ONE item (A4); `nested` items skip further splitting.
const BULLET_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/;
function chunks(text) {
  const out = []; let cur = null; let base = null;
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) { cur = null; continue; }
    const b = BULLET_RE.exec(raw.replace(/\t/g, '    '));
    if (!b) { out.push({ text: raw.trim(), nested: false }); cur = null; base = null; continue; }
    const indent = b[1].length;
    if (cur && indent > base) { cur.text += ` ${b[2].trim()}`; cur.nested = true; continue; }
    cur = { text: b[2].trim(), nested: false }; base = indent; out.push(cur);
  }
  return out;
}

// parent (optional): {ev, src, intake, ...} — when given, each claim is returned as {text, index, ...parent} (inheritance, E2 lineage);
// otherwise claims are plain strings. Result: {claims, error: null|'SPLIT_EMPTY', deduped: [{index, text, of}]}.
export function splitClaims(text, parent) {
  const raw = [];
  if (typeof text === 'string') {
    for (const ch of chunks(text)) {
      if (ch.nested) { raw.push(ch.text); continue; }
      for (const sent of sentences(ch.text)) raw.push(...splitConjunction(sent));
    }
  }
  const seen = new Map(); const deduped = []; // M6: first insert wins; the surviving claim keeps the first occurrence's slot
  raw.forEach((c, index) => {
    const t = c.replace(/[\s,;]+$/, '').trim();
    if (!/[\p{L}\p{N}]/u.test(t)) return; // not parseable as a claim
    const key = normalizeText(t);
    if (seen.has(key)) { deduped.push({ index, text: t, of: seen.get(key).index }); return; }
    seen.set(key, { text: t, index });
  });
  const texts = [...seen.values()].map((v) => v.text);
  if (!texts.length) return { claims: [], error: 'SPLIT_EMPTY', deduped };
  const claims = parent && typeof parent === 'object' ? texts.map((t, index) => ({ ...parent, text: t, index })) : texts;
  return { claims, error: null, deduped };
}

// ---------- checkClash ----------
const asText = (x) => (typeof x === 'string' ? x : String(x?.text ?? ''));
const TOKEN_RE = /[a-z0-9$%][a-z0-9$%.,']*[a-z0-9%]|[a-z0-9$%]/g;
const CONTRACTION_BASE = { "can't": 'can', "won't": 'will', "shan't": 'shall' };

// M3: normalize identically (lowercase, strip negation particles) and report raw negation presence.
function negView(s) {
  const toks = String(s).toLowerCase().replace(/[‘’]/g, "'").match(TOKEN_RE) || [];
  const set = new Set(); let neg = false;
  for (const w of toks) {
    if (NEGATION_WORDS.has(w)) { neg = true; continue; }
    if (w.endsWith("n't")) { neg = true; const b = CONTRACTION_BASE[w] ?? w.slice(0, -3); if (b) set.add(b); continue; }
    set.add(w);
  }
  return { set, neg };
}
function jaccard(a, b) {
  if (!a.size && !b.size) return 0;
  let hit = 0; for (const x of a) if (b.has(x)) hit++;
  return hit / (a.size + b.size - hit);
}

// Topic guard (builder deviation from spec, flagged): "same unit, different value" alone fires on every pair of money facts
// (one $-claim hit 45 unrelated facts), and a false `replaces:` makes merge refuse the proposal. Require the non-numeric content
// tokens to overlap: Jaccard >= NUMBER_TOPIC_MIN (long compound old facts under-clash, the safe direction).
export const NUMBER_TOPIC_MIN = 0.3;
const TOPIC_STOP = new Set(['a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'to', 'of', 'in', 'on', 'at', 'for', 'and', 'or', 'it', 'that', 'this', 'with', 'by', 'as', 'from', 'after', 'about', 'per']);
function topicTokens(s) {
  const out = new Set();
  for (const w of String(s).toLowerCase().replace(/[‘’]/g, "'").match(/[a-z][a-z']*/g) || []) {
    if (TOPIC_STOP.has(w) || UNIT_KEYS.has(unitKey(w))) continue;
    out.add(w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w);
  }
  return out;
}
function sameTopic(a, b) {
  const ta = topicTokens(a); const tb = topicTokens(b);
  return jaccard(ta, tb) >= NUMBER_TOPIC_MIN;
}

const unitKey = (u) => { const l = String(u).toLowerCase(); return l.length > 3 && l.endsWith('s') ? l.slice(0, -1) : l; };
const UNIT_KEYS = new Set(METRIC_UNITS.map(unitKey));
// {unitKey -> Set<number>}: "$1,500" / "16 GB" / "40%" / "3 hours"
function metricValues(s) {
  const out = new Map();
  const add = (u, n) => { const k = unitKey(u); if (!UNIT_KEYS.has(k)) return; const v = Number(String(n).replace(/,/g, '')); if (Number.isFinite(v)) (out.get(k) || out.set(k, new Set()).get(k)).add(v); };
  const str = String(s);
  for (const m of str.matchAll(/([$€£₹])\s?(\d[\d,]*(?:\.\d+)?)/g)) add(m[1], m[2]);
  for (const m of str.matchAll(/(\d[\d,]*(?:\.\d+)?)\s?(%|[A-Za-z]+)(?![A-Za-z])/g)) add(m[2], m[1]);
  return out;
}

export function checkClash(newClaim, oldFact) {
  const a = asText(newClaim); const b = asText(oldFact);
  const va = negView(a); const vb = negView(b);
  if (jaccard(va.set, vb.set) >= NEGATION_JACCARD_MIN && va.neg !== vb.neg) return { clash: true, kind: 'NEGATION-SWAP' };
  const ma = metricValues(a); const mb = metricValues(b);
  for (const [k, xs] of ma) {
    const ys = mb.get(k);
    if (ys && ![...xs].some((x) => ys.has(x)) && sameTopic(a, b)) return { clash: true, kind: 'NUMBER-CLASH' };
  }
  return { clash: false, kind: null };
}

// factIndex: array/iterable of {id, text, active?, pending?}. Inactive / pending facts cannot be superseded and are skipped.
// Runs BOTH orders; result sorted by id for determinism, one row per fact id.
export function detectClashes(claim, factIndex) {
  const text = asText(claim); const rows = new Map();
  for (const f of factIndex || []) {
    if (!f || f.active === false || f.pending === true) continue;
    const fwd = checkClash(text, f); const rev = checkClash(f.text, text);
    if (!fwd.clash && !rev.clash) continue;
    const id = String(f.id);
    if (rows.has(id)) continue;
    rows.set(id, { id, kind: (fwd.clash ? fwd : rev).kind, order: fwd.clash && rev.clash ? 'both' : fwd.clash ? 'new-vs-old' : 'old-vs-new', text: String(f.text) });
  }
  return [...rows.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

// The facts a clash can supersede: merged, active, with a real F-id (what `replaces:` accepts).
export const activeFactIndex = (corpus) => (corpus || []).filter((f) => f.active && !f.pending && /^F-\d{4,}$/.test(String(f.id)));
