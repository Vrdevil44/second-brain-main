#!/usr/bin/env node
// Reasoning Mistake Bank — MASTER-PLAN Part 3 item 4 of 6. LOCAL-ONLY, zero-dep, advisory-only.
// Append-only ledger of the brain's reasoning errors (.brain/reasoning-mistakes.jsonl): what was
// inferred, why wrong, failure mode, corrected pattern. Ingest is deterministic from existing ledgers
// (prediction-mistakes, verdict contradictions, self-refine critic wins); manual rows via --log.
// consultBeforePromote() is the pure hook items 5/6 consume; it makes no decision.
// Writes ONLY its own store. Clock is always passed in (`now`), never read inside pure functions.
// Exit 0 ok, 2 usage / schema failure / MISTAKE_STORE_CORRUPT.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const STORE_REL = '.brain/reasoning-mistakes.jsonl';
export const PROMOTION_WINDOW_DAYS = 90; // matches the quarterly recalibration cadence of the calibration-tracker
export const MISTAKE_STORE_CORRUPT = 'MISTAKE_STORE_CORRUPT';
export const SOURCES = ['prediction-miss', 'verdict-contradiction', 'self-refine', 'his-correction', 'manual-audit'];
export const TAXONOMY = ['FALSE_MEMORY', 'FALSE_CORROBORATION', 'BAD_SUPERSEDE', 'PROMOTION_OVERRUN', 'CORRELATION_AS_CAUSE',
  'CONTEXT_LOSS', 'NUMBER_DRIFT', 'NEGATION_MISS', 'SCOPE_OVERRUN', 'BAD_SPLIT', 'WRONG_VERDICT', 'TIMING_ERROR', 'SINK_VIOLATION', 'OTHER'];
export const SEVERITIES = ['low', 'medium', 'high', 'critical'];
export const DOMAINS = ['topics', 'projects', 'people', 'places', 'unknown'];
export const PROMOTION_RELEVANT_MODES = ['FALSE_MEMORY', 'FALSE_CORROBORATION', 'PROMOTION_OVERRUN', 'CORRELATION_AS_CAUSE', 'SINK_VIOLATION'];
export const MISTAKE_BANK_USAGE = 'usage: brain mistake-bank [--json] [--log FILE] [--ingest] [--list] [--report] [--consult F-NNNN]';

const DAY_MS = 86400000;
const MAX_TEXT = 500;
const INPUT_KEYS = ['source', 'failure_mode', 'severity', 'what_inferred', 'why_wrong', 'corrected_pattern', 'linked_fact_ids', 'linked_proposal_id', 'domain'];
const ROW_KEYS = ['id', 'ts', 'dedup_key', ...INPUT_KEYS];

const isStr = (v) => typeof v === 'string';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const toMs = (now) => (typeof now === 'number' ? now : Date.parse(now));
const toIso = (now) => new Date(toMs(now)).toISOString();

// ---- severity / dedup ------------------------------------------------------------------------
// M7: severity is assigned AFTER failure_mode; SINK_VIOLATION is always >= high.
export function applySeverityFloor(failureMode, severity) {
  if (failureMode !== 'SINK_VIOLATION') return severity;
  return SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf('high') ? severity : 'high';
}

export function computeDedupKey(row) {
  const ids = [...(row.linked_fact_ids || [])].sort().join(',');
  return createHash('sha256')
    .update([row.source, row.what_inferred, row.why_wrong, ids, row.linked_proposal_id ?? ''].join('|'))
    .digest('hex');
}

// ---- validation ------------------------------------------------------------------------------
// Returns an array of problems ([] = valid). `stored` additionally requires id / ts / dedup_key.
export function validateRow(row, { stored = false } = {}) {
  if (!isObj(row)) return ['row is not an object'];
  const errs = [];
  const allowed = stored ? ROW_KEYS : INPUT_KEYS;
  for (const k of Object.keys(row)) if (!allowed.includes(k)) errs.push(`unknown key ${k}`);
  for (const k of allowed) if (!(k in row)) errs.push(`missing key ${k}`);
  if (errs.length) return errs;
  if (stored) {
    if (!isStr(row.id) || !/^M-\d{4,}$/.test(row.id)) errs.push('id must be M-<4-digit seq>');
    if (!isStr(row.ts) || Number.isNaN(Date.parse(row.ts))) errs.push('ts must be ISO');
    if (!isStr(row.dedup_key) || !/^[0-9a-f]{64}$/.test(row.dedup_key)) errs.push('dedup_key must be sha256 hex');
  }
  if (!SOURCES.includes(row.source)) errs.push('bad source');
  if (!TAXONOMY.includes(row.failure_mode)) errs.push('bad failure_mode');
  if (!SEVERITIES.includes(row.severity)) errs.push('bad severity');
  else if (row.failure_mode === 'SINK_VIOLATION' && SEVERITIES.indexOf(row.severity) < SEVERITIES.indexOf('high')) errs.push('SINK_VIOLATION severity must be >= high');
  for (const k of ['what_inferred', 'why_wrong', 'corrected_pattern']) {
    if (!isStr(row[k]) || row[k].length === 0 || row[k].length > MAX_TEXT) errs.push(`${k} must be a non-empty string <= ${MAX_TEXT} chars`);
  }
  if (!Array.isArray(row.linked_fact_ids) || !row.linked_fact_ids.every((x) => isStr(x) && /^F-\d+$/.test(x))) errs.push('linked_fact_ids must be F-NNNN strings');
  if (row.linked_proposal_id !== null && !isStr(row.linked_proposal_id)) errs.push('linked_proposal_id must be string|null');
  if (!DOMAINS.includes(row.domain)) errs.push('bad domain');
  return errs;
}

// ---- store -----------------------------------------------------------------------------------
const storePath = (root) => join(root, STORE_REL);

function corrupt(detail) {
  const e = new Error(`${MISTAKE_STORE_CORRUPT}: ${detail}`);
  e.code = MISTAKE_STORE_CORRUPT;
  return e;
}

// Fail-closed: any bad line aborts the whole load (throws MISTAKE_STORE_CORRUPT). Absent file = [].
export function loadStore(root) {
  const p = storePath(root);
  if (!existsSync(p)) return [];
  const rows = [];
  readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
    if (line.trim() === '') return;
    let r;
    try { r = JSON.parse(line); } catch { throw corrupt(`line ${i + 1}: bad JSON`); }
    const errs = validateRow(r, { stored: true });
    if (errs.length) throw corrupt(`line ${i + 1}: ${errs.join('; ')}`);
    rows.push(r);
  });
  return rows;
}

const nextSeq = (rows) => rows.reduce((m, r) => Math.max(m, Number(r.id.slice(2))), 0) + 1;
const fmtId = (n) => `M-${String(n).padStart(4, '0')}`;

function appendRows(root, rows) {
  if (!rows.length) return;
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(storePath(root), rows.map((r) => JSON.stringify(r) + '\n').join(''));
}

// Validate a manual row (schema minus id/ts/dedup_key), assign id/ts/dedup_key, append.
// Returns {ok:true,row} or {ok:false,errors} (zero writes); throws MISTAKE_STORE_CORRUPT on a bad store.
export function logMistake(input, { now, root = process.cwd() } = {}) {
  const row = isObj(input) && SEVERITIES.includes(input.severity) ? { ...input, severity: applySeverityFloor(input.failure_mode, input.severity) } : input; // M7
  const errors = validateRow(row);
  if (errors.length) return { ok: false, errors };
  const existing = loadStore(root);
  const full = { id: fmtId(nextSeq(existing)), ts: toIso(now), dedup_key: computeDedupKey(row), ...row };
  appendRows(root, [full]);
  return { ok: true, row: full };
}

// ---- ingest mappers (pure) -------------------------------------------------------------------
function stage(fields, now) {
  const row = { ts: toIso(now), ...fields };
  row.severity = applySeverityFloor(row.failure_mode, row.severity);
  row.dedup_key = computeDedupKey(row);
  return row;
}

const clip = (s) => String(s).slice(0, MAX_TEXT);

// miss: { at, id, version, frame, probability, evidence, missed_factors }
export function mapPredictionMistake(miss, now) {
  const first = Array.isArray(miss.missed_factors) && miss.missed_factors.length ? miss.missed_factors[0] : 'no recorded factors';
  const evidence = isStr(miss.evidence) ? miss.evidence : JSON.stringify(miss.evidence);
  return stage({
    source: 'prediction-miss',
    failure_mode: 'OTHER',
    severity: 'medium',
    what_inferred: clip(`Prediction ${miss.id} (v${miss.version}, frame ${miss.frame}) at probability ${miss.probability}`),
    why_wrong: clip(`Prediction missed: ${evidence}`),
    corrected_pattern: clip(`Re-check ${miss.frame} predictions: examine ${first} class before confidence assignment`),
    linked_fact_ids: [],
    linked_proposal_id: null,
    domain: 'unknown',
  }, now);
}

// reject = the rejected verdict-ledger row (reflection text becomes what_inferred).
export function mapVerdictContradiction(reject, now) {
  return stage({
    source: 'verdict-contradiction',
    failure_mode: 'WRONG_VERDICT',
    severity: 'high',
    what_inferred: clip(reject.reflection),
    why_wrong: 'R-3 contradiction ruled against content that a later verdict accepted',
    corrected_pattern: 'Re-check the R-3 contradiction match before rejecting: confirm the UNACCEPTABLE line really covers this content',
    linked_fact_ids: [],
    linked_proposal_id: reject.proposal_id ?? null,
    domain: 'unknown',
  }, now);
}

export function mapSelfRefine(bundle, now) {
  return stage({
    source: 'self-refine',
    failure_mode: 'OTHER',
    severity: 'low',
    what_inferred: clip(`Original proposal ${bundle.proposal_id} (${bundle.file}) as written`),
    why_wrong: clip(bundle.critique),
    corrected_pattern: clip(bundle.revision),
    linked_fact_ids: [],
    linked_proposal_id: bundle.proposal_id ?? null,
    domain: 'unknown',
  }, now);
}

// First reject->accept transition per content_sha only (file order = time order).
export function selectContradictions(ledgerRows) {
  const out = [];
  const done = new Set();
  ledgerRows.forEach((r, i) => {
    if (done.has(r.content_sha)) return;
    if (r.verdict !== 'reject' || !Array.isArray(r.rules_fired) || !r.rules_fired.includes('R-3')) return;
    if (ledgerRows.slice(i + 1).some((l) => l.content_sha === r.content_sha && l.verdict === 'accept')) {
      done.add(r.content_sha);
      out.push(r);
    }
  });
  return out;
}

function readJsonl(p) {
  if (!existsSync(p)) return [];
  const rows = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (isObj(r)) rows.push(r); } catch { /* unparseable source line: not a mistake source */ }
  }
  return rows;
}

// Scan the three sources and stage new rows (nothing written). Dedups against the store and within the batch.
export function ingest({ root = process.cwd(), now, existing } = {}) {
  const store = existing ?? loadStore(root);
  const seen = new Set(store.map((r) => r.dedup_key));
  const candidates = [];
  for (const m of readJsonl(join(root, '.brain/prediction-mistakes.jsonl'))) {
    if (isStr(m.frame) && m.id !== undefined) candidates.push(mapPredictionMistake(m, now));
  }
  for (const r of selectContradictions(readJsonl(join(root, '.brain/verdict-ledger.jsonl')))) {
    if (isStr(r.reflection) && r.reflection) candidates.push(mapVerdictContradiction(r, now));
  }
  const dir = join(root, '.brain/self-refine');
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
      let b;
      try { b = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
      if (isObj(b) && b.winner === 'refined' && isStr(b.critique) && b.critique && isStr(b.revision) && b.revision) candidates.push(mapSelfRefine(b, now));
    }
  }
  const fresh = [];
  let skipped = 0;
  let seq = nextSeq(store);
  for (const c of candidates) {
    if (seen.has(c.dedup_key)) { skipped++; continue; }
    seen.add(c.dedup_key);
    const row = { id: fmtId(seq++), ...c };
    fresh.push(Object.fromEntries(ROW_KEYS.map((k) => [k, row[k]])));
  }
  return { rows: fresh, ingested: fresh.length, skipped };
}

export function runIngest({ root = process.cwd(), now } = {}) {
  const res = ingest({ root, now });
  appendRows(root, res.rows);
  return res;
}

// ---- consult (pure) --------------------------------------------------------------------------
// Advisory only: returns warnings, makes no decision. `rows` may be injected; otherwise loaded from root.
export function consultBeforePromote(factId, { domain, promotionContext, now, rows, root = process.cwd() } = {}) {
  void promotionContext; // reserved for items 5/6; carries no matching semantics in item 4
  const store = rows ?? loadStore(root);
  const nowMs = toMs(now);
  const warnings = [];
  for (const r of store) {
    const ageMs = nowMs - Date.parse(r.ts);
    const byFact = r.linked_fact_ids.includes(factId);
    const byMode = PROMOTION_RELEVANT_MODES.includes(r.failure_mode)
      && (r.domain === domain || r.domain === 'unknown')
      && ageMs <= PROMOTION_WINDOW_DAYS * DAY_MS;
    if (byFact || byMode) {
      warnings.push({ id: r.id, failure_mode: r.failure_mode, corrected_pattern: r.corrected_pattern, recency_days: Math.floor(ageMs / DAY_MS) });
    }
  }
  return { warnings };
}

// ---- report ----------------------------------------------------------------------------------
export function report(rows) {
  const byMode = {};
  const pairs = {};
  for (const r of rows) {
    byMode[r.failure_mode] = (byMode[r.failure_mode] || 0) + 1;
    const k = `${r.failure_mode}|${r.domain}`;
    pairs[k] = (pairs[k] || 0) + 1;
  }
  const by_failure_mode = Object.entries(byMode).map(([failure_mode, count]) => ({ failure_mode, count }))
    .sort((a, b) => b.count - a.count || a.failure_mode.localeCompare(b.failure_mode));
  const top_repeats = Object.entries(pairs).filter(([, n]) => n >= 2).map(([k, count]) => {
    const [failure_mode, domain] = k.split('|');
    return { failure_mode, domain, count };
  }).sort((a, b) => b.count - a.count || a.failure_mode.localeCompare(b.failure_mode) || a.domain.localeCompare(b.domain)).slice(0, 5);
  return {
    total: rows.length,
    by_failure_mode,
    top_repeats,
    his_correction_count: rows.filter((r) => r.source === 'his-correction').length,
  };
}

function renderReport(rep) {
  const lines = [`mistakes: ${rep.total}`, '', 'failure_mode            count'];
  for (const m of rep.by_failure_mode) lines.push(`${m.failure_mode.padEnd(23)} ${m.count}`);
  lines.push('', 'top repeats (failure_mode, domain)   count');
  if (!rep.top_repeats.length) lines.push('(none)');
  for (const t of rep.top_repeats) lines.push(`${`${t.failure_mode}, ${t.domain}`.padEnd(36)} ${t.count}`);
  lines.push('', `his-correction rows: ${rep.his_correction_count}`);
  return lines.join('\n');
}

function renderList(rows) {
  if (!rows.length) return '[]';
  return rows.map((r) => `${r.id}  ${r.ts}  ${r.source}  ${r.failure_mode}  ${r.severity}  ${r.domain}\n  inferred: ${r.what_inferred}\n  wrong:    ${r.why_wrong}\n  pattern:  ${r.corrected_pattern}`).join('\n');
}

function renderConsult(factId, res) {
  if (!res.warnings.length) return `${factId}: no warnings`;
  return `${factId}: ${res.warnings.length} warning(s)\n` + res.warnings.map((w) => `  ${w.id}  ${w.failure_mode}  ${w.recency_days}d ago\n    ${w.corrected_pattern}`).join('\n');
}

// ---- CLI -------------------------------------------------------------------------------------
// Returns {code, stdout, stderr}. `now` defaults to the real clock here (the CLI boundary only).
export function runMistakeBankCmd({ root = process.cwd(), args = [], now = new Date().toISOString() } = {}) {
  let json = false, doIngest = false, doList = false, doReport = false, logFile = null, consult = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--ingest') doIngest = true;
    else if (a === '--list') doList = true;
    else if (a === '--report') doReport = true;
    else if (a === '--log' || a === '--consult') {
      const v = args[++i];
      if (v === undefined || (v.startsWith('--') && v !== '-')) return { code: 2, stdout: '', stderr: `${a} needs a value\n${MISTAKE_BANK_USAGE}\n` };
      if (a === '--log') logFile = v; else consult = v;
    } else return { code: 2, stdout: '', stderr: `unknown option ${a}\n${MISTAKE_BANK_USAGE}\n` };
  }
  if (!doIngest && !doList && !doReport && logFile === null && consult === null) return { code: 0, stdout: MISTAKE_BANK_USAGE + '\n', stderr: '' };
  if (consult !== null && !/^F-\d+$/.test(consult)) return { code: 2, stdout: '', stderr: `--consult needs F-NNNN\n` };

  let out = '';
  const emit = (obj, human) => { out += (json ? JSON.stringify(obj) : human) + '\n'; };
  try {
    if (logFile !== null) {
      let row;
      try { row = JSON.parse(logFile === '-' ? readFileSync(0, 'utf8') : readFileSync(logFile, 'utf8')); }
      catch (e) { return { code: 2, stdout: '', stderr: `cannot read row from ${logFile}: ${e.code || e.message}\n` }; }
      const res = logMistake(row, { now, root });
      if (!res.ok) return { code: 2, stdout: '', stderr: `schema failure: ${res.errors.join('; ')}\n` };
      emit({ mode: 'log', row: res.row }, `logged ${res.row.id}`);
    }
    if (doIngest) {
      const res = runIngest({ root, now });
      emit({ mode: 'ingest', ingested: res.ingested, skipped: res.skipped, ids: res.rows.map((r) => r.id) }, `ingested ${res.ingested}, skipped ${res.skipped}`);
    }
    if (doList) {
      const rows = loadStore(root);
      emit(rows, renderList(rows));
    }
    if (doReport) {
      const rep = report(loadStore(root));
      emit(rep, renderReport(rep));
    }
    if (consult !== null) {
      const res = consultBeforePromote(consult, { domain: 'unknown', now, root });
      emit({ mode: 'consult', fact: consult, ...res }, renderConsult(consult, res));
    }
  } catch (e) {
    if (e.code === MISTAKE_STORE_CORRUPT) return { code: 2, stdout: '', stderr: e.message + '\n' };
    throw e;
  }
  return { code: 0, stdout: out, stderr: '' };
}
