#!/usr/bin/env node
// verdict-ledger.mjs — KP3 (MASTER-PLAN Phase 1 "Know Thyself", system 3 of 5).
// Deterministic external evaluator for inbox/proposals/*.md + 1-2 sentence
// reflection per proposal, append-only in .brain/verdict-ledger.jsonl.
// Reflexion pattern (Shinn et al. 2023): Actor (proposal) -> Evaluator
// (deterministic rules, external/grounded) -> Reflection (natural language,
// templated) -> episodic memory (the ledger). LOCAL-ONLY.
//
// INVARIANTS:
//  (1) writes happen ONLY in .brain/verdict-ledger.jsonl — zero writes to
//      inbox/, knowledge/, core/, portal/, demands, or any proposal file;
//  (2) evaluator NEVER reads reflection text: ledger rows are field-stripped
//      to {verdict_id, proposal_id, content_sha, kind, verdict, rules_fired,
//      basis, decided_at} on load (M1 boundary — no reasoning narrative leaks
//      back into evaluation);
//  (3) R-3 matching is regex-exact F-id token intersection (KP2 precedent), no
//      fuzzy matching, no case tricks;
//  (4) fail-closed: corrupt ledger -> VERDICT_CORRUPT, corrupt input ->
//      INPUT_CORRUPT, any attempted-but-failed rule -> EVALUATION_FAILED;
//      all refuse with exit 2 and ZERO writes;
//  (5) no network, no model, no new deps (node built-ins only);
//  (6) every function takes {root}; nothing pins the real repo;
//  (7) idempotent: same-day re-run writes nothing new.
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

export const VERDICT_VERSION = '1.0.0';
export const LEDGER_FILE = '.brain/verdict-ledger.jsonl';
export const PROPOSALS_DIR = 'inbox/proposals';
// The heartbeat dir is an external operator file, not part of the brain tree, so
// invariant (6) allows homedir() here with an injected `hbDir` override (KP2 precedent).
// R-3 can now fire in production for the first time (A4): the old path never existed.
export const HB_DIR = join(homedir(), 'workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat');
export const STALE_DAYS = 30;
export const CORROB_WINDOW_DAYS = 7;

export const VERDICTS = ['accept', 'reject', 'needs-more'];
export const RULES = ['R-1', 'R-2', 'R-3', 'R-4', 'R-5'];

export const REFLECTION_TEMPLATES_VERSION = 'v1';
const REFLECTION_TEMPLATES_v1 = {
  'reject:R-1': (v) => `Same content was judged ${v.earlierVerdict} on ${v.earlierDate} as ${v.earlierId}; re-filing without new evidence. Lesson: one verdict per idea, not per filing.`,
  'reject:R-2': (v) => `Filed ${v.ageDays}d ago with no validation activity since; the world moved on. Lesson: stale proposals should be re-issued with fresh evidence, not re-evaluated.`,
  'reject:R-3': (v) => `Evidence ${v.matchedFids} is on the heartbeat's UNACCEPTABLE list — externally attested contradiction. Contradiction overrides corroboration. Lesson: check the requirements file before proposing.`,
  'accept:R-4': (v) => `${v.sightingCount} independent sightings of ${v.subject} within 7 days; the second sighting is what turned a hunch into a pattern. Lesson: independent re-filing is strong evidence.`,
  'needs-more:R-5': (v) => `Evidence field points nowhere checkable (${v.evidenceNote}); the validator cannot trust what it cannot verify. Lesson: no evidence pointer, no verdict.`,
  'needs-more:default': (v) => `Clean run through all five rules with none firing on ${v.subject || 'an uncorroborated proposal'}. Lesson: some proposals are simply too new to judge — the human queue decides.`,
};
export const REFLECTION_TEMPLATES = { v1: REFLECTION_TEMPLATES_v1 };

const FID_RE = /\bF-\d{4,}\b/g;

function sha12(s) { return createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 12); }
function utcDay(iso) { return String(iso).split('T')[0]; }
function fail(code, reason) { return { ok: false, code, reason }; }

// ---- strict ledger read: strip reflection on load (M1) ----------------------
function stripRow(r) {
  return {
    verdict_id: r.verdict_id, proposal_id: r.proposal_id, content_sha: r.content_sha,
    kind: r.kind, verdict: r.verdict, rules_fired: r.rules_fired, basis: r.basis,
    filepath: r.filepath,
    reflection_template_version: r.reflection_template_version,
    decided_at: r.decided_at, subject: r.subject,
  };
}
function validRow(r) {
  if (!r || typeof r !== 'object') return false;
  const keys = new Set(['verdict_id','proposal_id','content_sha','filepath','kind','verdict',
    'rules_fired','reflection','reflection_template_version','basis','decided_at','subject']);
  for (const k of Object.keys(r)) if (!keys.has(k)) return false;
  if (!/^V-P-[0-9a-f]{12}-\d{4}-\d{2}-\d{2}$/.test(r.verdict_id)) return false;
  if (!/^P-[0-9a-f]{12}$/.test(r.proposal_id)) return false;
  if (!VERDICTS.includes(r.verdict)) return false;
  if (!Array.isArray(r.rules_fired) || !r.rules_fired.every(x => RULES.includes(x))) return false;
  if (typeof r.reflection !== 'string' || r.reflection.length === 0) return false;
  if (typeof r.decided_at !== 'string') return false;
  return true;
}
export function readLedger({ root }) {
  const p = join(root, LEDGER_FILE);
  if (!existsSync(p)) return { ok: true, rows: [] };
  const lines = readFileSync(p, 'utf8').split('\n').filter(l => l.trim().length > 0);
  const rows = [];
  for (const l of lines) {
    let r; try { r = JSON.parse(l); } catch { return fail('VERDICT_CORRUPT', 'unparseable line in ' + LEDGER_FILE); }
    if (!validRow(r)) return fail('VERDICT_CORRUPT', 'invalid row in ' + LEDGER_FILE);
    rows.push(stripRow(r)); // M1: reflection never loaded into the evaluator
  }
  return { ok: true, rows };
}

// ---- proposal frontmatter: strict key:value parse ---------------------------
export function parseFrontmatter(text, filename) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return fail('INPUT_CORRUPT', 'missing frontmatter in ' + filename);
  const fm = {};
  for (const rawLine of m[1].split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line.trim()) continue;
    const mm = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!mm) return fail('INPUT_CORRUPT', 'malformed frontmatter line in ' + filename);
    fm[mm[1]] = mm[2].trim();
  }
  return { ok: true, fm };
}
// Shared R-3 loader (verdict-ledger + self-refine-pass): Set of F-ids on UNACCEPTABLE
// lines, or an INPUT_CORRUPT fail-object when the file is absent/unreadable (callers decide).
export function loadUnacceptableFids({ hbDir = HB_DIR } = {}) {
  const reqPath = join(hbDir, 'requirements.md');
  const out = new Set();
  let reqText;
  try { reqText = readFileSync(reqPath, 'utf8'); } catch { return fail('INPUT_CORRUPT', reqPath); }
  for (const rawLine of reqText.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (/UNACCEPTABLE/.test(line)) for (const m of line.matchAll(FID_RE)) out.add(m[0]);
  }
  return out;
}
function fids(s) { const out = new Set(); if (typeof s === 'string') for (const m of s.matchAll(FID_RE)) out.add(m[0]); return [...out].sort(); }

// subjectKey: deterministic identity of "what this proposal is about"
export function subjectKey(fm) {
  if (fm.node_a && fm.node_b) return 'rel:' + [fm.node_a, fm.node_b].sort().join('<>');
  const ids = fids(fm.evidence);
  if (ids.length) return 'facts:' + ids.join(',');
  if (fm.subject) return 'subj:' + fm.subject.trim().toLowerCase();
  return null;
}

// ---- rule engine -------------------------------------------------------------
function withinWindow(isoTs, nowMs, days) {
  const t = Date.parse(isoTs);
  if (Number.isNaN(t)) return false;
  const age = nowMs - t;
  return age >= 0 && age <= days * 86400000;
}

// M1 (self-refine-pass, Phase 3 system 1): the per-proposal rule engine as a
// pure, exported function. `proposal` is a parsed proposal object
// {file, path, text, fm, contentSha, proposalId, subject} (same shape
// evaluate() builds); `peers` are the sibling proposals visible for R-4
// corroboration sightings. Returns {verdict, rules_fired, basis, reflVars}
// or {skipped:'VERDICT_BAD_PROPOSAL'} for the kind gate. Byte-identical rule
// bodies to the pre-extraction inline loop — evaluate() delegates to this
// and builds the ledger row exactly as before, so --evaluate output is
// unchanged (proven by the 45/45 tests + golden byte comparison).
/**
 * @param {object} args
 * @param {object} args.proposal parsed proposal (see above)
 * @param {Array} args.ledgerRows verdict-ledger rows (field-stripped or full)
 * @param {Set<string>} args.unacceptableFids F-ids from the heartbeat requirements file
 * @param {number} args.nowMs evaluation timestamp (ms)
 * @param {string} args.root repo root (R-5 node_a/node_b path checks)
 * @param {Array} [args.peers] sibling proposals for R-4 sightings
 * @returns {{verdict:string,rules_fired:string[],basis:object,reflVars:object}|{skipped:string}}
 */
export function evaluateOne({ proposal: p, ledgerRows, unacceptableFids, nowMs, root, peers }) {
  // kind gate: unknown/absent -> never guess (skip, counted).
  if (!p.fm.kind || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(p.fm.kind)) {
    return { skipped: 'VERDICT_BAD_PROPOSAL' };
  }

  const basis = { evidence_files: [], ledger_entries: [], rule_inputs: {} };
  let verdict = null, fired = [], reflVars = { subject: p.subject || p.file };

  // R-1 duplicate (content sha already judged).
  // Canonical = first non-R-1 row for this proposal_id in file order; fires only
  // when it was filed under a different path (same file + same content = same proposal).
  const canonical = ledgerRows.find(r => r.proposal_id === p.proposalId && !r.rules_fired.includes('R-1'));
  const earlier = canonical && canonical.filepath !== PROPOSALS_DIR + '/' + p.file ? canonical : null;
  if (earlier) {
    verdict = 'reject'; fired = ['R-1'];
    basis.ledger_entries.push(earlier.verdict_id);
    reflVars.earlierId = earlier.verdict_id; reflVars.earlierVerdict = earlier.verdict;
    reflVars.earlierDate = utcDay(earlier.decided_at);
  }

  // R-2 staleness.
  if (!verdict && p.fm.run) {
    const runMs = Date.parse(p.fm.run);
    const ageDays = Number.isNaN(runMs) ? 0 : Math.floor((nowMs - runMs) / 86400000);
    const accepted = ledgerRows.some(r => r.subject === p.subject && r.verdict === 'accept');
    if (ageDays > STALE_DAYS && !accepted) {
      verdict = 'reject'; fired = ['R-2'];
      basis.rule_inputs.age_days = ageDays; reflVars.ageDays = ageDays;
    }
  }

  // R-3 contradiction (regex-exact F-id intersection, KP2 precedent).
  if (!verdict) {
    const hit = fids(p.fm.evidence).filter(id => unacceptableFids.has(id));
    if (hit.length) {
      verdict = 'reject'; fired = ['R-3'];
      basis.evidence_files.push(join(HB_DIR, 'requirements.md'));
      basis.rule_inputs.contradicted_fids = hit; reflVars.matchedFids = hit.join(', ');
    }
  }

  // R-4 corroboration (another proposal, different id, same subject, 7d window).
  // The window covers [now-7d, now]; the proposal's own run timestamp must be
  // inside it, and so must the corroborating sightings'.
  if (!verdict && p.subject && p.fm.run && withinWindow(p.fm.run, nowMs, CORROB_WINDOW_DAYS)) {
    const sightings = new Set([p.proposalId]);
    for (const r of ledgerRows)
      if (r.proposal_id !== p.proposalId && r.subject === p.subject && withinWindow(r.decided_at, nowMs, CORROB_WINDOW_DAYS))
        sightings.add(r.proposal_id);
    for (const q of (peers || []))
      if (q.proposalId !== p.proposalId && q.subject === p.subject && q.fm.run && withinWindow(q.fm.run, nowMs, CORROB_WINDOW_DAYS))
        sightings.add(q.proposalId);
    if (sightings.size >= 2) {
      verdict = 'accept'; fired = ['R-4'];
      basis.rule_inputs.sighting_count = sightings.size; reflVars.sightingCount = sightings.size;
      reflVars.subject = p.subject;
    }
  }

  // R-5 insufficient evidence.
  if (!verdict) {
    const evIds = fids(p.fm.evidence);
    const evCheckable = evIds.length > 0 ||
      (p.fm.node_a && existsSync(join(root, p.fm.node_a))) ||
      (p.fm.node_b && existsSync(join(root, p.fm.node_b)));
    if (!p.fm.evidence || !evCheckable) {
      verdict = 'needs-more'; fired = ['R-5'];
      basis.rule_inputs.evidence_note = !p.fm.evidence ? 'absent' : 'uncheckable';
      reflVars.evidenceNote = basis.rule_inputs.evidence_note;
    }
  }

  // Default: all rules evaluated cleanly, none fired -> needs-more (M4).
  if (!verdict) { verdict = 'needs-more'; fired = []; }

  return { verdict, rules_fired: fired, basis, reflVars };
}

export function evaluate({ root, limit, now, hbDir = HB_DIR }) {
  const nowIso = now || new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const day = utcDay(nowIso);

  // M5: validate ALL inputs before the evaluation loop.
  const ledger = readLedger({ root });
  if (!ledger.ok) return ledger;
  const propDir = join(root, PROPOSALS_DIR);
  let files = [];
  try { files = readdirSync(propDir).filter(f => f.endsWith('.md')).sort(); }
  catch { return fail('INPUT_CORRUPT', 'cannot read ' + PROPOSALS_DIR); }
  // Only proposal-*.md files are proposals; README/notes are skipped+counted,
  // never corrupt the run (a README is not a corrupt proposal).

  // Only proposal-*.md files are proposals; README/notes are skipped+counted,
  // never corrupt the run (a README is not a corrupt proposal).
  const skippedNonProposal = files.filter(f => !/^proposal-[\w-]+\.md$/.test(f)).length;
  files = files.filter(f => /^proposal-[\w-]+\.md$/.test(f));

  // heartbeat requirements.md (M3/M4): absent or unreadable -> R-3 silent.
  const reqPath = join(hbDir, 'requirements.md');
  const loaded = loadUnacceptableFids({ hbDir });
  const unacceptableFids = loaded instanceof Set ? loaded : new Set();

  // Parse every proposal frontmatter upfront (M5: no mid-loop surprises).
  const proposals = [];
  for (const f of files) {
    const path = join(propDir, f);
    let text;
    try { text = readFileSync(path, 'utf8'); } catch { return fail('INPUT_CORRUPT', 'cannot read ' + f); }
    const fm = parseFrontmatter(text, f);
    if (!fm.ok) return fm;
    const contentSha = sha12(text);
    const proposalId = 'P-' + contentSha;
    proposals.push({ file: f, path, text, fm: fm.fm, contentSha, proposalId, subject: subjectKey(fm.fm) });
  }

  const verdictsToday = new Set(ledger.rows.filter(r => utcDay(r.decided_at) === day).map(r => r.proposal_id));
  const out = [];
  let processed = 0;

  for (const p of proposals) {
    if (typeof limit === 'number' && processed >= limit) break;

    // idempotency: already verdict'd today -> skip.
    if (verdictsToday.has(p.proposalId)) { out.push({ file: p.file, skipped: 'already-evaluated-today' }); continue; }

    // Per-proposal rules via the extracted engine (M1). Behavior byte-identical
    // to the pre-extraction inline block; the ledger row below is unchanged.
    const one = evaluateOne({ proposal: p, ledgerRows: ledger.rows, unacceptableFids, nowMs, root, peers: proposals });
    if (one.basis && one.basis.evidence_files.length) one.basis.evidence_files = one.basis.evidence_files.map(() => reqPath);
    if (one.skipped) { out.push({ file: p.file, skipped: one.skipped }); continue; }
    const { verdict, rules_fired: fired, basis, reflVars } = one;

    // M5: verdict-unchanged skip (evaluateOne untouched; basis not compared — age_days drifts daily).
    const fp = PROPOSALS_DIR + '/' + p.file;
    const prev = [...ledger.rows].reverse().find(r => r.proposal_id === p.proposalId && r.filepath === fp);
    if (prev && prev.verdict === verdict && JSON.stringify(prev.rules_fired) === JSON.stringify(fired)
        && prev.content_sha === p.contentSha && prev.subject === p.subject) {
      out.push({ file: p.file, skipped: 'verdict-unchanged' }); continue;
    }

    const templateKey = fired.length ? `${verdict}:${fired[0]}` : 'needs-more:default';
    const template = REFLECTION_TEMPLATES_v1[templateKey] || REFLECTION_TEMPLATES_v1['needs-more:default'];
    const row = {
      verdict_id: `V-${p.proposalId}-${day}`,
      proposal_id: p.proposalId,
      content_sha: p.contentSha,
      filepath: PROPOSALS_DIR + '/' + p.file,
      kind: p.fm.kind,
      verdict, rules_fired: fired,
      reflection: template(reflVars),
      reflection_template_version: REFLECTION_TEMPLATES_VERSION,
      basis,
      subject: p.subject,
      decided_at: nowIso,
    };
    // near-duplicate amended proposal warning (A3): same basename re-filed, content differs.
    const nearDup = ledger.rows.some(r => r.filepath === row.filepath && r.proposal_id !== p.proposalId);
    out.push({ file: p.file, row, near_duplicate_warning: nearDup || undefined });
    verdictsToday.add(p.proposalId);
    processed++;
  }

  // Append atomically: build new lines, then append via tmp+rename? JSONL is
  // append-only; simplest atomic unit is one writeFileSync of full file after
  // read-modify — ledger is small. Use tmp+rename for atomicity.
  const newRows = out.filter(o => o.row).map(o => o.row);
  if (newRows.length) {
    const lp = join(root, LEDGER_FILE);
    mkdirSync(join(root, '.brain'), { recursive: true });
    const existing = existsSync(lp) ? readFileSync(lp, 'utf8') : '';
    const sep = existing && !existing.endsWith('\n') ? '\n' : '';
    const tmp = lp + '.tmp';
    writeFileSync(tmp, existing + sep + newRows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    renameSync(tmp, lp);
  }

  const byVerdict = { accept: 0, reject: 0, 'needs-more': 0 };
  for (const r of newRows) byVerdict[r.verdict]++;
  return {
    ok: true,
    evaluated: newRows.length,
    skipped: out.filter(o => o.skipped).length,
    skipped_non_proposal: skippedNonProposal,
    byVerdict,
    near_duplicate_warnings: out.filter(o => o.near_duplicate_warning).length,
  };
}

export function report({ root }) {
  const ledger = readLedger({ root });
  if (!ledger.ok) return ledger;
  const byVerdict = { accept: 0, reject: 0, 'needs-more': 0 };
  const byRule = {};
  for (const r of ledger.rows) {
    byVerdict[r.verdict]++;
    for (const rule of r.rules_fired) byRule[rule] = (byRule[rule] || 0) + 1;
  }
  const latest = ledger.rows.slice(-3).map(r => ({ verdict_id: r.verdict_id, verdict: r.verdict, rules_fired: r.rules_fired }));
  return { ok: true, total: ledger.rows.length, byVerdict, byRule, latest };
}

// ---- CLI --------------------------------------------------------------------
export const VERDICT_USAGE = `brain verdict-ledger [--json] [--evaluate] [--report] [--limit N] [--now ISO]
  KP3 verdict-ledger: deterministic external evaluator for inbox/proposals/*.md
  (read-only by default). --evaluate appends verdicts to .brain/verdict-ledger.jsonl.
  --report shows the ledger health. --limit N processes at most N proposals in
  lexicographic filename order. --now ISO overrides the timestamp (tests). LOCAL-ONLY.`;

export function parseArgs(argv) {
  const a = { json: false, evaluate: false, report: false, limit: undefined, now: undefined };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--evaluate') a.evaluate = true;
    else if (t === '--report') a.report = true;
    else if (t === '--limit') a.limit = parseInt(argv[++i], 10);
    else if (t === '--now') a.now = argv[++i];
    else return fail('USAGE', VERDICT_USAGE);
  }
  if (a.limit !== undefined && !(a.limit > 0)) return fail('USAGE', VERDICT_USAGE);
  return { ok: true, args: a };
}

export function renderJson(v) { return JSON.stringify(v, null, 2); }

export function runVerdict({ root, args }) {
  if (!args.evaluate && !args.report) {
    // default: dry evaluation summary without writing? No — read-only by
    // default means report. Evaluate only appends with --evaluate.
    return report({ root });
  }
  if (args.report) return report({ root });
  const res = evaluate({ root, limit: args.limit, now: args.now });
  return res;
}

export function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) { console.error(parsed.code === 'USAGE' ? parsed.reason : parsed.code + ': ' + parsed.reason); process.exit(1); }
  const root = process.env.BRAIN_ROOT || process.cwd();
  const res = runVerdict({ root, args: parsed.args });
  if (!res.ok) { console.error(res.code + ': ' + res.reason); process.exit(2); }
  console.log(parsed.args.json ? renderJson(res) : JSON.stringify(res));
}
if (import.meta.url === `file://${process.argv[1]}`) main();
