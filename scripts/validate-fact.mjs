#!/usr/bin/env node
// validate-fact — Phase 2B deterministic fact schema validator. Zero dependencies.
//   node scripts/validate-fact.mjs <dir>    check every *.jsonl fact line under <dir>, print FAIL lines
// Exit codes: 0 ok · 1 failures · 2 usage.
//
// Invariants:
//   - Pure and deterministic: no model, no network, no writes.
//   - `class` is never trusted. The item is re-classified by scripts/classify.mjs and the
//     classifier's answer always wins (review #4). The override is recorded in the result.
//   - `inferred` facts never count as evidence.
//   - Unknown extra fields are stripped and reported, never fatal.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, CLASS_ORDER } from './classify.mjs';

export const ENUMS = {
  conf: ['confirmed', 'probable', 'inferred'],
  state: ['pending', 'dangling', 'confirmed', 'superseded', 'deprecated'],
  class: CLASS_ORDER,
};
// `superseded_by` is accepted as an in-record alias for opts.supersededBy (used by checkDir).
const KNOWN = ['id', 'text', 'ev', 'conf', 'state', 'class', 'recorded', 'valid_from', 'valid_to', 'superseded_by'];

const FACT_ID = /^F-[0-9]+$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const EV_SCHEME = /^[A-Za-z0-9_.-]+:/;
const EV_URL = /^https?:\/\/\S+$/i;
const EV_PATH_LINE = /^[A-Za-z0-9_./-]+@\d+$/;
// Corpus-real shape (verify fix): repo path with #anchor, e.g. knowledge/people/owner.md#F-0001
const EV_PATH_ANCHOR = /^[A-Za-z0-9_./-]+#[A-Za-z0-9_.-]+$/;
// Corpus-real shape: composite ev with ';' separators, e.g.
//   "knowledge/people/owner.md#F-0001; core/identity.md (owner-approved 2026-10-04)"
//   "knowledge/people/owner.md#F-0402; chat 2026-10-11"
// One pointer part is mandatory; extra parts may be pointers or source descriptors.
const evParts = (ev) => String(ev).split(';').map((p) => p.trim()).filter(Boolean);

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isIso = (v) => typeof v === 'string' && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v));
const norm = (s) => String(s).trim().split(sep).join('/');

function pointerPart(p) {
  return EV_URL.test(p) || FACT_ID.test(p) || EV_PATH_LINE.test(p) || EV_PATH_ANCHOR.test(p) || EV_SCHEME.test(p);
}

function recognizableEv(ev) {
  const parts = evParts(ev);
  if (parts.length === 0) return false;
  return parts.some(pointerPart);
}

// strip scheme prefix / @line / #anchor so `page:a/b.md@12` and `a/b.md#sec` both reduce to `a/b.md`
function evTarget(ev) {
  let t = norm(ev);
  if (!EV_URL.test(t)) t = t.replace(EV_SCHEME, '');
  return t.replace(/@\d+$/, '').replace(/#.*$/, '');
}

function partCircular(part, obj, opts) {
  const e = norm(part);
  if (nonEmpty(obj.id) && e === obj.id) return true;
  if (!nonEmpty(opts.ownPage)) return false;
  const own = norm(opts.ownPage).replace(/#.*$/, '');
  if (e === norm(opts.ownPage) || e === own) return true;
  return evTarget(e) === own;
}

// Circular if ANY pointer part targets the own page/fact (conservative).
function isCircular(ev, obj, opts) {
  return evParts(ev).filter(pointerPart).some((p) => partCircular(p, obj, opts));
}

// validateFact(obj, opts) -> { ok:true, fact, stripped, warnings, [classOverridden, from, to] }
//                          | { ok:false, reason, detail, stripped, ... }
// opts: { strictEvidence, ownPage, supersededBy, modelSuppliedClass, source, evFreeText, stripValidation }
//   evFreeText (2C, `brain propose` only): the legacy proposal line format carries free-text ev ("2026-10-04-chat"),
//   so pointer SHAPE is not required; non-empty and non-circular still are. Default stays strict.
//   stripValidation (3A, processor paths only): forge-proofing — a processor/model can never emit validation.
//   Any `validated_*` field is dropped from the returned fact and `state: confirmed` is forced back to
//   `pending`, each recorded in `stripped`/`warnings`. Default false (repo truth — core facts.jsonl etc. —
//   legitimately carries state=confirmed and is unaffected).
export function validateFact(obj, opts = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, reason: 'NOT_OBJECT', detail: 'fact must be a JSON object', stripped: [], warnings: [] };
  }
  const stripped = Object.keys(obj).filter((k) => !KNOWN.includes(k));
  const warnings = [];
  const meta = {};
  const fail = (reason, detail) => ({ ok: false, reason, detail, stripped, warnings, ...meta });

  // 2. required fields
  for (const f of ['id', 'text']) {
    if (obj[f] === undefined || obj[f] === null) return fail(`MISSING_${f.toUpperCase()}`, `${f} is required`);
    if (!nonEmpty(obj[f])) return fail(`INVALID_${f.toUpperCase()}`, `${f} must be a non-empty string`);
  }
  if (obj.ev === undefined || obj.ev === null) return fail('EV_MISSING', 'ev is required');
  for (const f of ['conf', 'state', 'class']) {
    if (obj[f] === undefined || obj[f] === null) return fail(`MISSING_${f.toUpperCase()}`, `${f} is required`);
    if (!ENUMS[f].includes(obj[f])) return fail(`ENUM_${f.toUpperCase()}`, `${f}=${JSON.stringify(obj[f])} not in {${ENUMS[f].join('|')}}`);
  }
  for (const f of ['recorded', 'valid_from']) {
    if (obj[f] === undefined || obj[f] === null) return fail(`MISSING_${f.toUpperCase()}`, `${f} is required`);
    if (!isIso(obj[f])) return fail(`INVALID_${f.toUpperCase()}`, `${f} must be a parseable ISO date string`);
  }
  if (obj.valid_to === undefined) return fail('MISSING_VALID_TO', 'valid_to is required (null or ISO date)');
  if (obj.valid_to !== null && !isIso(obj.valid_to)) return fail('INVALID_VALID_TO', 'valid_to must be null or a parseable ISO date string');

  // 7. class override: the deterministic classifier always wins
  const source = obj.source ?? opts.source ?? opts.ownPage;
  const { class: cls } = classify({ text: obj.text, source: typeof source === 'string' ? source : undefined, user_tag: obj.user_tag });
  let outClass = obj.class;
  if (opts.modelSuppliedClass === true || obj.class !== cls) {
    if (obj.class !== cls) {
      meta.classOverridden = true;
      meta.from = obj.class;
      meta.to = cls;
    }
    outClass = cls;
  }

  // 5. evidence pointer
  if (typeof obj.ev !== 'string' || !nonEmpty(obj.ev)) return fail('EV_MISSING', 'ev must be a non-empty pointer string');
  const ev = obj.ev.trim();
  if (opts.evFreeText !== true && !recognizableEv(ev)) return fail('EV_MISSING', `ev is not a recognizable pointer: ${JSON.stringify(ev)}`);
  if (opts.evFreeText === true ? evParts(ev).some((p) => partCircular(p, obj, opts)) : isCircular(ev, obj, opts)) return fail('EV_CIRCULAR', `ev ${JSON.stringify(ev)} points at its own page/fact`);

  // 4. inferred never counts as evidence
  if (obj.conf === 'inferred') {
    if (opts.strictEvidence === true) return fail('EVIDENCE_INFERRED', 'inferred facts cannot count as evidence');
    warnings.push({ code: 'EVIDENCE_INFERRED', detail: 'inferred fact does not count as evidence' });
  }

  // 6. supersede chain
  if (obj.state === 'superseded' || obj.valid_to !== null) {
    const by = opts.supersededBy ?? obj.superseded_by;
    if (!nonEmpty(by)) return fail('CHAIN_BROKEN', 'superseded/closed fact has no supersededBy id');
    if (!FACT_ID.test(by.trim())) return fail('CHAIN_BROKEN', `supersededBy ${JSON.stringify(by)} does not look like a fact id`);
    if (by.trim() === obj.id) return fail('CHAIN_BROKEN', 'fact cannot supersede itself');
  }

  // 8. strip extras
  const fact = {};
  for (const k of KNOWN) if (obj[k] !== undefined) fact[k] = obj[k];
  fact.class = outClass;
  fact.ev = ev;
  // 9. stripValidation (processor paths): no processor/model may emit validation metadata.
  if (opts.stripValidation === true) {
    for (const k of stripped) {
      if (/^validated_/.test(k)) warnings.push({ code: 'STRIPPED_VALIDATED_FIELD', detail: `dropped ${k} (processors never emit validation)` });
    }
    if (fact.state === 'confirmed') {
      fact.state = 'pending';
      warnings.push({ code: 'STRIPPED_STATE_CONFIRMED', detail: 'state=confirmed forced back to pending (only his session validates)' });
    }
  }
  return { ok: true, fact, stripped, warnings, ...meta };
}

// ---------- directory check ----------
function walk(dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

// checkDir(dir, { log, strictEvidence }) -> { ok, checked, failures[] }. Prints one FAIL line per bad fact.
export function checkDir(dir, { log = console.log, strictEvidence = false } = {}) {
  const root = resolve(dir);
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`not a directory: ${dir}`);
  const failures = [];
  let checked = 0;
  const bad = (rel, n, id, reason, detail) => {
    failures.push({ file: rel, line: n, id, reason, detail });
    log(`FAIL ${rel}:${n} ${id ?? '-'} ${reason} ${detail}`);
  };
  for (const f of walk(root)) {
    const rel = relative(root, f).split(sep).join('/');
    readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
      if (!l.trim() || l.startsWith('#')) return;
      checked++;
      let o;
      try { o = JSON.parse(l); } catch { return bad(rel, i + 1, null, 'INVALID_JSON', 'line is not valid JSON'); }
      const r = validateFact(o, { ownPage: rel, strictEvidence });
      if (!r.ok) bad(rel, i + 1, o?.id, r.reason, r.detail);
    });
  }
  return { ok: failures.length === 0, checked, failures };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const strictEvidence = args.includes('--strict');
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) { console.error('usage: validate-fact.mjs <dir> [--strict]'); process.exit(2); }
  try {
    const r = checkDir(dir, { strictEvidence });
    console.log(`${r.ok ? 'ok' : 'FAILED'}: ${r.checked} fact line(s), ${r.failures.length} failure(s)`);
    process.exit(r.ok ? 0 : 1);
  } catch (e) { console.error(e.message); process.exit(2); }
}
