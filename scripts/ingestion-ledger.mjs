// ingestion-ledger.mjs — P6-T2 (6A). LOCAL-ONLY: intake/sync/tick operational data shown here, never sent to portal/ or any model/API sink.
// Read-only by construction: this module imports no write primitives. It REPORTS gaps; the council (6C) decides.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const LEDGER_USAGE = 'usage: brain ledger [--json]';
const TZ = 'America/Vancouver';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const OUTCOMES = ['proposal', 'rejected', 'noop', 'already-processed', 'held'];
const SECTION_RES = {
  nudges: /^###\s+Nudges\b/im,
  contradictions: /^###\s+Contradictions\s*\/\s*challenges\b/im,
  stale: /^###\s+Stale\b/im,
  orphans: /^###\s+Orphans\b/im,
  selfCritique: /^###\s+Self-critique\b/im,
};
const DAY_MS = 86400000;

const vanFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
// Vancouver calendar date (YYYY-MM-DD) of a timestamp; null for anything unparseable (never throws).
function vancouverDay(v) {
  try {
    if (v === undefined || v === null || v === '') return null;
    const d = v instanceof Date ? v : new Date(v);
    if (Number.isNaN(d.getTime())) return null;
    const s = vanFmt.format(d);
    return DAY_RE.test(s) ? s : null;
  } catch { return null; }
}
// Calendar-day arithmetic on YYYY-MM-DD strings (UTC noon avoids DST edges).
const dayNum = (s) => Date.parse(`${s}T12:00:00Z`) / DAY_MS;
function nowOf(env) { // fail-open: missing/unparseable BRAIN_NOW -> wall clock
  const raw = env && env.BRAIN_NOW;
  if (raw) { const d = new Date(raw); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
}
const asDay = (v) => (typeof v === 'string' && DAY_RE.test(v) ? v : null);

// Returns { rows, corrupt, mismatches } for a JSONL log. Missing file = nothing; unreadable file = one corrupt count, never a throw.
function readJsonl(path, requiredField) {
  const out = { rows: [], corrupt: 0, mismatches: 0 };
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if (e && e.code === 'ENOENT') return out;
    out.corrupt = 1;
    return out;
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { out.corrupt++; continue; }
    if (!o || typeof o !== 'object' || Array.isArray(o) || o[requiredField] === undefined || o[requiredField] === null || o[requiredField] === '') { out.corrupt++; continue; }
    if (o.schema_version !== undefined && o.schema_version !== 1) out.mismatches++; // forward-compat: noted, still read, never corrupt
    out.rows.push(o);
  }
  return out;
}

export function readIngestionLedger(root, env = process.env) { // eslint-disable-line no-unused-vars
  const brain = join(root, '.brain');
  const intakeLog = readJsonl(join(brain, 'process-intake-log.jsonl'), 'outcome');
  const syncLog = readJsonl(join(brain, 'sync-log.jsonl'), 'status');
  const intake = intakeLog.rows.map((o) => ({ date: asDay(o.date), raw_sha256: typeof o.raw_sha256 === 'string' ? o.raw_sha256 : null, outcome: String(o.outcome), note: o.note === undefined ? null : o.note }));
  const syncs = syncLog.rows.map((o) => ({ at: o.at === undefined ? null : o.at, status: String(o.status), step: o.step === undefined ? null : o.step, reason: o.reason === undefined ? null : o.reason }));

  const ticks = [];
  let names = [];
  try { names = readdirSync(join(brain, 'tick-log')).sort(); } catch { /* absent or unreadable: no ticks */ }
  for (const n of names) {
    const m = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(n);
    if (!m) continue;
    let text = '';
    try { text = readFileSync(join(brain, 'tick-log', n), 'utf8'); } catch { /* unreadable tick: all sections false */ }
    const sections = {};
    for (const [k, re] of Object.entries(SECTION_RES)) sections[k] = re.test(text);
    ticks.push({ date: m[1], sections });
  }

  let reflexionNotes = 0;
  try { reflexionNotes = readFileSync(join(brain, 'reflexion-notes.md'), 'utf8').split('\n').filter((l) => l.trim()).length; } catch { reflexionNotes = 0; }

  const ledger = { intake, syncs, ticks, reflexionNotes, corruptLines: intakeLog.corrupt + syncLog.corrupt };
  Object.defineProperty(ledger, 'schemaMismatches', { value: intakeLog.mismatches + syncLog.mismatches, enumerable: false });
  Object.defineProperty(ledger, 'root', { value: root, enumerable: false });
  return ledger;
}

export function findIngestionGaps(ledger, env = process.env) {
  const gaps = [];
  const today = vancouverDay(nowOf(env));
  const intakeDays = [...new Set(ledger.intake.map((r) => r.date).filter(Boolean))].sort();
  // sync dial v2: only a real completed sync (status "ok") covers an intake day. A "skipped" peek-skip row means the
  // brain was watching but synced nothing, so it must not mask a gap (reported as "watched, no sync").
  const syncDays = new Set(ledger.syncs.filter((s) => s.status === 'ok').map((s) => vancouverDay(s.at)).filter(Boolean));
  const watchedDays = new Set(ledger.syncs.filter((s) => s.status === 'skipped').map((s) => vancouverDay(s.at)).filter(Boolean));
  const tickDays = new Set(ledger.ticks.map((t) => t.date));
  const countOn = (d) => ledger.intake.filter((r) => r.date === d).length;

  for (const d of intakeDays) if (!syncDays.has(d)) gaps.push({ kind: 'intake-no-sync', date: d, detail: `${countOn(d)} intake item(s), no sync-log entry that day${watchedDays.has(d) ? ' (watched, no sync)' : ''}` });

  for (const s of ledger.syncs) {
    if (s.status !== 'failed') continue;
    const d = vancouverDay(s.at);
    if (!d) continue;
    const age = dayNum(today) - dayNum(d); // 0 = today; window is 0..6 (day 8 excluded)
    if (age >= 0 && age <= 6) gaps.push({ kind: 'failed-syncs', date: d, detail: `${s.step ?? 'sync'}: ${s.reason ?? 'no reason logged'} (at ${s.at})` });
  }

  for (const d of intakeDays) if (!tickDays.has(d)) gaps.push({ kind: 'intake-no-tick', date: d, detail: `${countOn(d)} intake item(s), no tick-log file that day` });

  // proposed-never-cleared: proposal rows older than 7 calendar days whose sha12 still appears in inbox/proposals/
  const stale = new Map(); // sha12 -> earliest row date
  for (const r of ledger.intake) {
    if (r.outcome !== 'proposal' || !r.date || !/^[0-9a-f]{64}$/i.test(r.raw_sha256 || '')) continue;
    if (dayNum(today) - dayNum(r.date) <= 7) continue;
    const k = r.raw_sha256.slice(0, 12).toLowerCase();
    if (!stale.has(k) || r.date < stale.get(k)) stale.set(k, r.date);
  }
  if (stale.size) {
    let files = null;
    let err = null;
    try { files = readdirSync(join(ledger.root, 'inbox', 'proposals')); } catch (e) { err = e; }
    if (err) {
      gaps.push({ kind: 'proposed-never-cleared-unknown', date: null, detail: `cannot read inbox/proposals/: ${err.code ?? 'ERROR'} ${err.message}` });
    } else {
      for (const [k, d] of [...stale].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))) {
        const hits = files.filter((f) => f.toLowerCase().includes(k)).sort();
        if (hits.length) gaps.push({ kind: 'proposed-never-cleared', date: d, detail: `sha12 ${k} still in inbox/proposals/: ${hits.join(', ')}` });
      }
    }
  }
  return gaps;
}

// Per-day summary: intake counts by outcome, sync status counts, tick presence + sections.
export function summarizeDays(ledger) {
  const days = new Map();
  const day = (d) => { if (!days.has(d)) days.set(d, { date: d, intake: { total: 0, byOutcome: {} }, syncs: {}, tick: { present: false, sections: [] } }); return days.get(d); };
  for (const r of ledger.intake) {
    if (!r.date) continue;
    const x = day(r.date);
    x.intake.total++;
    x.intake.byOutcome[r.outcome] = (x.intake.byOutcome[r.outcome] || 0) + 1;
  }
  for (const s of ledger.syncs) {
    const d = vancouverDay(s.at);
    if (!d) continue;
    const x = day(d);
    x.syncs[s.status] = (x.syncs[s.status] || 0) + 1;
  }
  for (const t of ledger.ticks) {
    const x = day(t.date);
    x.tick = { present: true, sections: Object.keys(t.sections).filter((k) => t.sections[k]) };
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function buildReport(root, env = process.env) {
  const ledger = readIngestionLedger(root, env);
  return { days: summarizeDays(ledger), gaps: findIngestionGaps(ledger, env), reflexionNotes: ledger.reflexionNotes, corruptLines: ledger.corruptLines, ledger };
}

export function renderReportText(report) {
  const lines = [];
  for (const d of report.days) {
    const intake = d.intake.total ? OUTCOMES.concat(Object.keys(d.intake.byOutcome).filter((o) => !OUTCOMES.includes(o))).filter((o) => d.intake.byOutcome[o]).map((o) => `${o}=${d.intake.byOutcome[o]}`).join(' ') : 'none';
    const sync = Object.keys(d.syncs).length ? Object.entries(d.syncs).map(([k, v]) => `${k}=${v}`).join(' ') : 'none';
    const tick = d.tick.present ? `yes (${d.tick.sections.join(', ') || 'no known sections'})` : 'no';
    lines.push(`${d.date}  intake: ${intake} | sync: ${sync} | tick: ${tick}`);
  }
  if (!report.days.length) lines.push('no ledger days');
  lines.push('', `gaps (${report.gaps.length}):`);
  if (!report.gaps.length) lines.push('  none');
  for (const g of report.gaps) lines.push(`  ${g.kind} ${g.date ?? '-'} :: ${g.detail}`);
  lines.push('', `reflexion notes: ${report.reflexionNotes} | corrupt log lines: ${report.corruptLines}`);
  return lines.join('\n');
}

export function reportJson(report) {
  const { ledger, ...rest } = report; // eslint-disable-line no-unused-vars
  return rest;
}

// Thin CLI. Exit codes: 0 ok (even with corrupt lines) · 1 ledger cannot be constructed · 2 usage.
export function main(argv, root, env = process.env) {
  const flags = argv.filter((a) => a.startsWith('-'));
  if (argv.length !== flags.length || flags.some((f) => f !== '--json') || flags.length > 1) { console.error(LEDGER_USAGE); return 2; }
  try { readdirSync(join(root, '.brain')); } catch (e) { console.error(`brain ledger: cannot read .brain/: ${e.code ?? 'ERROR'}`); return 1; }
  const report = buildReport(root, env);
  if (report.ledger.schemaMismatches) console.error(`brain ledger: ${report.ledger.schemaMismatches} log row(s) with a newer schema_version (read anyway, not counted corrupt)`);
  console.log(flags.length ? JSON.stringify(reportJson(report), null, 2) : renderReportText(report));
  return 0;
}

export { LEDGER_USAGE };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
  process.exitCode = main(process.argv.slice(2), root, process.env);
}
