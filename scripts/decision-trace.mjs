// Decision traces (REA rebuild step 0). READ-ONLY: reads the write-gate source, the merge
// source, nightly reports and triage rows, and emits Evidence records. The only write path is
// writeBundle() (exclusive-create), used when a caller explicitly asks.
// Zero dependencies, node builtins only.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATE_EPOCH = '2026-10-20';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// ---------------------------------------------------------------- extractRules

export function extractRules(gateText, brainText) {
  gateText = gateText || '';
  brainText = brainText || '';
  const gateVersion = (gateText.match(/GATE_VERSION\s*=\s*'([^']+)'/) || [])[1] ?? null;

  const checkMap = new Map();
  gateText.split('\n').forEach((text, i) => {
    const m = text.match(/^\s*\/\/\s*(\d)\s+([a-z_]+)\s*$/);
    if (m && !checkMap.has(Number(m[1]))) checkMap.set(Number(m[1]), { n: Number(m[1]), name: m[2], line: i + 1 });
  });
  const checks = [...checkMap.values()].sort((a, b) => a.n - b.n);

  const ruleMap = new Map();
  const addRule = (check, code, index) => {
    if (!ruleMap.has(code)) ruleMap.set(code, { check: Number(check), code, line: lineOf(gateText, index) });
  };
  let m;
  const reA = /fail\(\s*(\d+)\s*,\s*'([A-Z][A-Z0-9_]+)'/g;
  while ((m = reA.exec(gateText))) addRule(m[1], m[2], m.index);
  const reB = /\{\s*check:\s*(\d+)\s*,\s*code:\s*'([A-Z][A-Z0-9_]+)'/g;
  let objectLiteralFound = false;
  while ((m = reB.exec(gateText))) {
    objectLiteralFound = true;
    addRule(m[1], m[2], m.index);
  }

  let degraded = checks.length !== 4;
  const reCall = /(?<![\w$=.])fail\(\s*[^,)]+,\s*([^,)]+)/g;
  while ((m = reCall.exec(gateText))) {
    const arg = m[1].trim();
    if (/^['"]/.test(arg)) continue;
    if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(arg)) {
      if (!objectLiteralFound) degraded = true;
      continue;
    }
    degraded = true; // template literal, bare identifier, or anything unresolvable
  }

  const idx = brainText.indexOf('MERGE_UNGATED');
  const mergeRules = idx >= 0 ? [{ code: 'MERGE_UNGATED', line: lineOf(brainText, idx) }] : [];

  return {
    gateVersion,
    gateSourceSha256: sha256(gateText),
    checks,
    rules: [...ruleMap.values()],
    mergeRules,
    degraded,
  };
}

// ---------------------------------------------------------------- parseReport

const SECTIONS = {
  Merged: 'merge',
  Rejected: 'reject',
  Quarantined: 'quarantine',
  'Duplicates skipped': 'duplicate-skip',
};

export function parseReport(text, date) {
  const decisions = [];
  const unparsed = [];
  let section = null;
  String(text).split('\n').forEach((raw, i) => {
    const line = i + 1;
    const h = raw.match(/^##\s+(.*?)\s*$/);
    if (h) {
      if (h[1] === 'Additional run') return;
      section = SECTIONS[h[1]] ?? null;
      return;
    }
    if (!section || !raw.startsWith('- `')) return;
    let m;
    if (section === 'merge') {
      if ((m = raw.match(/^- `([^`]+)` → (.+?) on `([^`]+)`\s*$/))) {
        const ids = m[2] === '(no new facts)' ? [] : m[2].split(/\s*,\s*/);
        decisions.push({ operation: 'merge', target: m[1], ids, page: m[3], line, date, source: 'report' });
        return;
      }
    } else if (section === 'reject' || section === 'quarantine') {
      if ((m = raw.match(/^- `([^`]+)`: (.+)$/))) {
        decisions.push({ operation: section, target: m[1], reason: m[2], line, date, source: 'report' });
        return;
      }
    } else if (section === 'duplicate-skip') {
      if ((m = raw.match(/^- `([^`]+)` \(already (.+)\)\s*$/))) {
        decisions.push({ operation: 'duplicate-skip', target: m[1], of: m[2].split(/\s*,\s*/), line, date, source: 'report' });
        return;
      }
    }
    unparsed.push({ line, text: raw });
  });
  return { decisions, unparsed };
}

// ---------------------------------------------------------------- buildEvidence

const LIMIT_STRUCTURAL =
  'rule extraction is structural (pattern matching over the current source layout of scripts/write-gate.mjs), not an AST parse; cited line numbers are from the current source, which may differ from the source in force on the decision date';
const PRE_EPOCH_UNKNOWN =
  'whether the write-gate evaluated this proposal is unknown: the decision predates the merge gate-refusal hook (write-gate epoch 2026-10-20)';

export function buildEvidence(decision, extracted, opts = {}) {
  const d = decision;
  const ex = extracted || {};
  const { operation, target, date, source } = d;
  const evidence_id =
    'DT-' + sha256(JSON.stringify([source, date, operation, target, d.line ?? 0, d.text ?? ''])).slice(0, 12);

  const limitations = [
    LIMIT_STRUCTURAL,
    `gate source pinned by sha256 ${ex.gateSourceSha256} (GATE_VERSION ${ex.gateVersion})`,
  ];
  if (ex.degraded) {
    limitations.push('rule extraction degraded: at least one fail() code could not be resolved; gate-rule attribution is withheld');
  }

  const observations = [];
  const inferences = [];
  const unknowns = [];
  let coverage = 'none';
  const postEpoch = typeof date === 'string' && date >= GATE_EPOCH;

  if (operation === 'merge') {
    const ids = d.ids || [];
    observations.push(`report ${date} records the merge of ${target} into ${ids.length ? ids.join(', ') : 'no new facts'} on page ${d.page}`);
    if (postEpoch) {
      inferences.push({
        claim: 'the write-gate passed for this proposal (no gate rule blocked it)',
        basis:
          'scripts/brain.mjs merge hook B (gateRefusal, in force since the write-gate epoch 2026-10-20) refuses ungated fact proposals, and this proposal merged; a --no-gate flag / WRITE_GATE=0 bypass exists and is not recorded per merge, so this inference is defeasible',
      });
    } else {
      unknowns.push(PRE_EPOCH_UNKNOWN);
    }
    unknowns.push('which gate checks were evaluated per fact, and their specificity scores, are not recorded for merges');
    coverage = 'partial';
  } else if (operation === 'reject' || operation === 'quarantine') {
    const reason = d.reason ?? '';
    observations.push(`report ${date} records the ${operation === 'reject' ? 'rejection' : 'quarantine'} of ${target} with the recorded reason: ${reason}`);
    const known = [];
    if (!ex.degraded) {
      for (const r of ex.rules || []) known.push({ ...r, gate: true });
      for (const r of ex.mergeRules || []) known.push({ ...r, gate: false });
    }
    let matched = 0;
    for (const k of known) {
      if (!new RegExp(`\\b${k.code}\\b`).test(reason)) continue;
      matched++;
      observations.push(
        k.gate
          ? `the recorded reason names gate code ${k.code} (check ${k.check}, scripts/write-gate.mjs line ${k.line})`
          : `the recorded reason names the merge refusal rule ${k.code} (scripts/brain.mjs line ${k.line})`,
      );
    }
    if (!matched) unknowns.push('which gate rule, if any, this decision corresponds to is unknown: the recorded reason names no known gate code');
    if (d.fileReason && d.fileReason !== reason) {
      observations.push(`the rejected file itself records a different reason: ${d.fileReason}`);
      limitations.push('reason sources disagree: the nightly report and the inbox/rejected file record different reasons for this decision');
    }
    if (operation === 'quarantine') {
      unknowns.push('quarantine is decided by the consolidation secret scan, not by a write-gate check; no gate rule is attributed');
    }
    coverage = 'partial';
  } else if (operation === 'duplicate-skip') {
    observations.push(`report ${date} records ${target} skipped as a duplicate, already present as ${(d.of || []).join(', ')}`);
    if (postEpoch) {
      inferences.push({
        claim: 'the proposal was not refused by the gate',
        basis: 'in the scripts/brain.mjs merge loop the gate refusal runs before per-fact duplicate detection, and this proposal reached duplicate detection',
      });
    } else {
      unknowns.push(PRE_EPOCH_UNKNOWN);
    }
    unknowns.push('whether checkFact ran per fact is not recorded; duplicate detection is a fact-key match inside the merge, not a write-gate check');
    coverage = 'partial';
  } else if (operation === 'gate-triage') {
    if (Array.isArray(d.failures) && d.failures.length) {
      coverage = 'full';
      for (const f of d.failures) observations.push(`gate check ${f.check} fired ${f.code}: ${f.detail} (recorded in the triage row)`);
      inferences.push({
        claim: 'checks with no recorded failure passed',
        basis: 'checkFact in scripts/write-gate.mjs executes all four checks unconditionally and records every failure it raises',
      });
      unknowns.push('passing checks are not individually recorded; the pass of a check with no recorded failure is inferred from checkFact’s unconditional execution, not observed');
    } else if (d.resolved === true) {
      coverage = 'partial';
      observations.push(`triage row for ${target} is recorded as resolved at ${d.resolved_at || 'an unrecorded date'}`);
      unknowns.push('the original failure codes are not retained in the resolved triage row');
    } else {
      coverage = 'none';
      unknowns.push('the triage row records no failures and no resolution; nothing about the gate’s reasoning is recorded');
    }
  } else if (operation === 'unparsed') {
    observations.push(`report ${date} line ${d.line} sits in a decision section but matches no known entry format: ${d.text}`);
    unknowns.push('the decision outcome and reason on this line could not be extracted; nothing is inferred from it');
    coverage = 'none';
  }

  return { evidence_id, operation, target, date, source, observations, inferences, unknowns, coverage, limitations };
}

// ---------------------------------------------------------------- collectDecisions

const listDir = (dir) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};

function readTriage(dir, resolved) {
  const out = [];
  for (const name of listDir(dir)) {
    if (!name.endsWith('.triage.json')) continue;
    let row = null;
    try {
      row = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      row = null;
    }
    const obj = row && typeof row === 'object' ? row : {};
    out.push({
      operation: 'gate-triage',
      target: obj.candidate_id || name.replace(/\.triage\.json$/, ''),
      date: obj.triaged_at || obj.resolved_at || '',
      source: 'triage',
      failures: row && Array.isArray(obj.failures) ? obj.failures : null,
      resolved,
      resolved_at: obj.resolved_at,
    });
  }
  return out;
}

export function collectDecisions(root, { limit = 50 } = {}) {
  const decisions = [];
  const tracedTargets = new Set();
  const rejectedDir = join(root, 'inbox', 'rejected');

  for (const name of listDir(join(root, 'reports'))) {
    if (!/^\d{4}-\d{2}-\d{2}\.md$/.test(name)) continue;
    const date = name.slice(0, 10);
    let text;
    try {
      text = readFileSync(join(root, 'reports', name), 'utf8');
    } catch {
      continue;
    }
    const parsed = parseReport(text, date);
    for (const d of parsed.decisions) {
      if (d.operation === 'reject' || d.operation === 'quarantine') tracedTargets.add(d.target);
      if (d.operation === 'reject') {
        const f = join(rejectedDir, basename(d.target));
        if (existsSync(f)) {
          try {
            const m = readFileSync(f, 'utf8').match(/^REJECTED: (.+)$/m);
            if (m) d.fileReason = m[1];
          } catch { /* unreadable: no fileReason */ }
        }
      }
      decisions.push(d);
    }
    for (const u of parsed.unparsed) {
      const tok = u.text.match(/`([^`]+)`/);
      decisions.push({ operation: 'unparsed', target: tok ? tok[1] : '(unknown)', text: u.text, line: u.line, date, source: 'report' });
    }
  }

  const triage = [
    ...readTriage(join(root, 'inbox', 'triage'), false),
    ...readTriage(join(root, 'inbox', 'triage', 'resolved'), true),
  ];
  const triageCount = triage.length;
  decisions.push(...triage);

  const srcRank = (s) => (s === 'report' ? 0 : 1);
  decisions.sort((a, b) => {
    if (a.date !== b.date) {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date < b.date ? 1 : -1;
    }
    if (a.source !== b.source) return srcRank(a.source) - srcRank(b.source);
    if (a.target !== b.target) return a.target < b.target ? -1 : 1;
    return (a.line ?? 0) - (b.line ?? 0);
  });

  const rejectedFilesUntraced = listDir(rejectedDir).filter((n) => n.endsWith('.md') && !tracedTargets.has(`inbox/${n}`)).length;

  return { decisions: decisions.slice(0, limit), triageCount, rejectedFilesUntraced };
}

// ---------------------------------------------------------------- traceRoot

const readOrEmpty = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

export function traceRoot(root, { limit = 50 } = {}) {
  const gateText = readOrEmpty(join(root, 'scripts', 'write-gate.mjs'));
  const brainText = readOrEmpty(join(root, 'scripts', 'brain.mjs'));
  const extracted = extractRules(gateText, brainText);
  const collected = collectDecisions(root, { limit });
  const records = collected.decisions.map((d) => buildEvidence(d, extracted, {}));
  const count = (c) => records.filter((r) => r.coverage === c).length;
  const summary = {
    decisions_traced: records.length,
    rules_extracted: extracted.rules.length + extracted.mergeRules.length,
    full: count('full'),
    partial: count('partial'),
    none: count('none'),
    unparsed_lines: records.filter((r) => r.operation === 'unparsed').length,
    triage_records: collected.triageCount,
    rejected_files_untraced: collected.rejectedFilesUntraced,
    extraction_degraded: extracted.degraded,
  };
  return { gateVersion: extracted.gateVersion, extracted, rules: extracted.rules, records, summary };
}

// ---------------------------------------------------------------- writeBundle

export function writeBundle(path, bundle) {
  const bad = String(path).split('/').find((s) => s === 'knowledge' || s === 'core' || s === 'inbox');
  if (bad) throw new Error(`writeBundle refused: target path is inside protected directory "${bad}/"`);
  writeFileSync(path, JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx' });
}

// ---------------------------------------------------------------- CLI

function main(argv) {
  const opts = { root: resolve(dirname(fileURLToPath(import.meta.url)), '..'), limit: 50, json: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') opts.root = resolve(argv[++i]);
    else if (a === '--limit') opts.limit = Number(argv[++i]);
    else if (a === '--json') opts.json = true;
    else if (a === '--out') opts.out = argv[++i];
    else {
      console.error(`unknown argument: ${a}\nusage: decision-trace.mjs [--root DIR] [--limit N] [--json] [--out FILE]`);
      process.exit(2);
    }
  }
  if (!Number.isFinite(opts.limit) || opts.limit < 0) {
    console.error('--limit must be a non-negative number');
    process.exit(2);
  }
  const bundle = traceRoot(opts.root, { limit: opts.limit });
  if (opts.out) {
    writeBundle(opts.out, bundle);
    console.log(`bundle written to ${opts.out}`);
    return;
  }
  if (opts.json) {
    console.log(JSON.stringify(bundle, null, 2));
    return;
  }
  const s = bundle.summary;
  console.log(`gate version: ${bundle.gateVersion}`);
  console.log(`rules extracted: ${s.rules_extracted} (degraded: ${s.extraction_degraded})`);
  console.log(`decisions traced: ${s.decisions_traced}`);
  console.log(`triage records: ${s.triage_records}`);
  console.log(`coverage: full ${s.full} / partial ${s.partial} / no-recorded-reason ${s.none}`);
  console.log(`unparsed lines: ${s.unparsed_lines}`);
  console.log(`rejected files untraced: ${s.rejected_files_untraced}`);
  for (const r of bundle.records) console.log(`${r.evidence_id}  ${r.operation}  ${r.target}  ${r.coverage}`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) main(process.argv.slice(2));
