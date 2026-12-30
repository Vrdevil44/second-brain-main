#!/usr/bin/env node
// classify — Phase 2A privacy classifier + the single egress chokepoint. Zero dependencies.
//   node scripts/classify.mjs --check <dir> [--sink <sink>]   exit 1 if any fact is routed to a sink it may not reach
//   node scripts/classify.mjs --marker <dir>                  check, then write <dir>/.brain/classifier-marker.json (CI only, never committed)
//   node scripts/classify.mjs --version
// Exit codes: 0 ok · 1 violation/problem · 2 usage.
//
// Invariants:
//   - Deterministic rules only. A model never classifies; a model-emitted `class` field is ignored.
//   - Fail closed: `general` needs a positive allowlist match (source-page rule) or an explicit user tag.
//     Everything else is `personal`. Mixed items take the highest class present.
//   - assertEgressAllowed() is the only sanctioned gate for outbound paths (API, public build, embeddings).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const CLASSIFIER_VERSION = '2a.1';
// ascending sensitivity
export const CLASS_ORDER = ['general', 'personal', 'third-party', 'sensitive-family', 'sensitive-health', 'sensitive-financial'];
const rank = (c) => CLASS_ORDER.indexOf(c);
const highest = (a, b) => (rank(b) > rank(a) ? b : a);

// sink -> which classes may reach it. `local` is the repo itself. Unknown sinks are refused.
export const SINKS = {
  local: { general: true, personal: true, 'third-party': true, 'sensitive-family': true, 'sensitive-health': true, 'sensitive-financial': true },
  // KP1 boundary-probe: on-box inference (Ollama at 127.0.0.1). Transport never
  // leaves the box (REA rule) and personal content is approved for ML use
  // (his decision #9), so general + personal may be sampled. A model is still a
  // distinct principal from the repo: the sensitive tiers (third-party, family,
  // health, financial) are refused from every non-local sink — the tested
  // node-merge-canary invariant. Refused questions are skipped + counted.
  'local-model': { general: true, personal: true },
  api: { general: true, 'third-party': 'consent' },
  'public-build': { general: true },
  embeddings: { general: true },
  'public-web': { general: true },
};

// positive allowlist: source pages whose facts are general by construction.
// NOTE (Max verify 2026-10-13): knowledge/patterns/ was allowlisted by the builder but it
// carries prose about him and others (e.g. the oversharing pattern page), so it stays
// `personal` by default until facts there carry an explicit user_tag (review fix #1).
export const ALLOWLIST_PREFIXES = ['knowledge/library/'];

// keyword rules raise the class of an item; they never lower it.
const RULES = [
  ['sensitive-financial', /\b(salary|income|net worth|savings|debt|loan|mortgage|rrsp|tfsa|fhsa|portfolio|bank|credit (card|score)|invoice|tax(es)?|visa statement|rent|cash|paycheck|payslip|wealthsimple)\b|[$₹€£]\s?\d|\b\d[\d,.]*\s?(cad|usd|inr|rs)\b/i],
  ['sensitive-health', /\b(doctor|medical|medication|diagnos\w*|therapy|therapist|anxiety|depress\w*|hospital|surgery|symptom\w*|illness|injur\w*|prescription|health|allerg\w*|migraine)\b/i],
  ['sensitive-family', /\b(mom|mother|dad|father|parents?|brother|sister|wife|husband|spouse|uncle|aunt|grand(ma|pa|mother|father)|cousin|family|in-laws?)\b/i],
  ['third-party', /\b(friend|colleague|coworker|boss|manager|recruiter|client|roommate|girlfriend|boyfriend|partner)\b/i],
];
const SOURCE_RULES = [['knowledge/people/', 'third-party']];

const asText = (item) => (typeof item === 'string' ? item : String(item?.text ?? item?.fact ?? item?.statement ?? ''));

// classify(item) -> { class, reasons[] }. item: string | { text, source?, user_tag? }.
// Only `source` (allowlist/people rules) and `user_tag` (explicit owner tag) are trusted inputs.
export function classify(item) {
  const text = asText(item);
  const source = typeof item === 'object' && item ? String(item.source || '').split(sep).join('/') : '';
  const tag = typeof item === 'object' && item ? item.user_tag : undefined;
  let cls = 'personal';
  const reasons = ['default:fail-closed'];
  if (CLASS_ORDER.includes(tag)) { cls = tag; reasons.push(`user-tag:${tag}`); }
  else if (ALLOWLIST_PREFIXES.some((p) => source.startsWith(p))) { cls = 'general'; reasons.push('allowlist:source'); }
  for (const [prefix, c] of SOURCE_RULES) if (source.startsWith(prefix)) { cls = highest(cls, c); reasons.push(`source:${c}`); }
  for (const [c, re] of RULES) if (re.test(text)) { cls = highest(cls, c); reasons.push(`keyword:${c}`); }
  return { class: cls, reasons };
}

export class EgressError extends Error {
  constructor(msg, detail) { super(msg); this.name = 'EgressError'; this.code = 'EGRESS_DENIED'; this.detail = detail; }
}

// The one chokepoint. Re-classifies the item itself (a caller-supplied class is never believed).
// opts.consent: per-item consent value, required for third-party -> api. opts.log: optional (entry) => void.
export function assertEgressAllowed(item, sink, opts = {}) {
  const rules = Object.prototype.hasOwnProperty.call(SINKS, sink) ? SINKS[sink] : null;
  if (!rules) throw new EgressError(`egress refused: unknown sink "${sink}"`, { sink });
  const { class: cls } = classify(item);
  const rule = rules[cls];
  const id = typeof item === 'object' && item ? item.id : undefined;
  if (rule === true) return { class: cls, sink };
  if (rule === 'consent') {
    const consent = opts.consent ?? (typeof item === 'object' && item ? item.consent : undefined);
    if (typeof consent === 'string' && consent.trim()) {
      if (typeof opts.log === 'function') opts.log({ id, class: cls, sink, at: new Date().toISOString() });
      return { class: cls, sink, consented: true };
    }
  }
  throw new EgressError(`egress refused: ${cls} item${id ? ` ${id}` : ''} may not reach sink "${sink}"`, { id, class: cls, sink });
}

// ---------- scanning ----------
const SKIP_DIRS = new Set(['node_modules']);
function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsonl|json|md)$/.test(name)) out.push(p);
  }
  return out;
}
const sha = (t) => createHash('sha256').update(t).digest('hex');
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function sourceOf(file, dir) {
  const inRepo = relative(REPO_ROOT, file);
  return (inRepo && !inRepo.startsWith('..') ? inRepo : relative(dir, file)).split(sep).join('/');
}

// Parse a fact file into items. Unparseable JSON throws: unknown content is never assumed safe.
export function parseFacts(file, text, source) {
  const items = [];
  const push = (o, n) => items.push({ ...o, id: o.id ?? `${source}#${n}`, text: asText(o), source: o.source || source, file });
  if (file.endsWith('.md')) {
    text.split('\n').forEach((line, i) => {
      const m = /^\[(F-\d+)\]/.exec(line);
      if (!m) return;
      const tag = /\buser_tag:([a-z-]+)/.exec(line);
      const consent = /\bconsent:(\S+)/.exec(line);
      push({ id: m[1], text: line, user_tag: tag?.[1], consent: consent?.[1] }, i + 1);
    });
  } else if (file.endsWith('.jsonl')) {
    text.split('\n').forEach((l, i) => {
      if (!l.trim() || l.startsWith('#')) return;
      try { push(JSON.parse(l), i + 1); } catch { throw new Error(`${source}:${i + 1}: invalid JSON`); }
    });
  } else {
    let j;
    try { j = JSON.parse(text); } catch { throw new Error(`${source}: invalid JSON`); }
    const arr = Array.isArray(j) ? j : Array.isArray(j?.facts) ? j.facts : [j];
    arr.forEach((o, i) => push(o && typeof o === 'object' ? o : { text: String(o) }, i + 1));
  }
  return items;
}

// scanDir -> { items, inputSetHash, violations[] }. Every fact is run through assertEgressAllowed.
export function scanDir(dir, { sink = 'api' } = {}) {
  const root = resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`not a directory: ${dir}`);
  const files = walk(root);
  const items = [];
  const hash = createHash('sha256');
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    hash.update(`${relative(root, f)}\0${sha(text)}\n`);
    items.push(...parseFacts(f, text, sourceOf(f, root)));
  }
  const violations = [];
  for (const it of items) {
    try { assertEgressAllowed(it, it.sink || sink); }
    catch (e) { if (e instanceof EgressError) violations.push({ id: it.id, source: it.source, ...e.detail }); else throw e; }
  }
  return { items, inputSetHash: hash.digest('hex'), violations };
}

// ---------- marker ----------
export const markerPath = (dir) => join(resolve(dir), '.brain', 'classifier-marker.json');

export function writeMarker(dir, opts = {}) {
  const r = scanDir(dir, opts);
  if (r.violations.length) {
    const e = new Error(`marker refused: ${r.violations.length} violation(s)`);
    e.violations = r.violations;
    throw e;
  }
  const marker = { inputSetHash: r.inputSetHash, classifierVersion: CLASSIFIER_VERSION, checkedAt: new Date().toISOString() };
  const p = markerPath(dir);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(marker, null, 2) + '\n');
  return marker;
}

// Refusal hook for build steps (embed.mjs etc.): throws unless the marker exists, matches the
// current input set, and was written by this classifier version. Re-hashes, never trusts mtime.
export function verifyMarker(dir) {
  const p = markerPath(dir);
  if (!existsSync(p)) throw new Error(`classifier marker missing (${p}); run classify --marker first`);
  let m;
  try { m = JSON.parse(readFileSync(p, 'utf8')); } catch { throw new Error('classifier marker unreadable'); }
  if (m.classifierVersion !== CLASSIFIER_VERSION) throw new Error(`classifier marker version mismatch: ${m.classifierVersion} != ${CLASSIFIER_VERSION}`);
  const r = scanDir(dir);
  if (m.inputSetHash !== r.inputSetHash) throw new Error('classifier marker stale: input-set hash mismatch');
  return m;
}

// ---------- cli ----------
function main(argv) {
  const arg = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv.includes('--version')) { console.log(CLASSIFIER_VERSION); return 0; }
  const sink = arg('--sink') || 'api';
  const report = (violations) => {
    for (const v of violations) console.error(`LEAK ${v.class} ${v.id} (${v.source}) -> ${v.sink}`);
  };
  try {
    if (argv.includes('--check')) {
      const dir = arg('--check');
      if (!dir) { console.error('usage: classify --check <dir> [--sink <sink>]'); return 2; }
      const r = scanDir(dir, { sink });
      report(r.violations);
      console.log(`${r.items.length} facts, ${r.violations.length} violation(s)`);
      return r.violations.length ? 1 : 0;
    }
    if (argv.includes('--marker')) {
      const dir = arg('--marker');
      if (!dir) { console.error('usage: classify --marker <dir>'); return 2; }
      const m = writeMarker(dir, { sink });
      console.log(`marker written: ${m.inputSetHash.slice(0, 12)} v${m.classifierVersion}`);
      return 0;
    }
  } catch (e) {
    if (e.violations) report(e.violations);
    console.error(e.message);
    return 1;
  }
  console.error('usage: classify --check <dir> | --marker <dir> | --version');
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
