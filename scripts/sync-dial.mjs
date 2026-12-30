// sync-dial — sync dial v2 (spec rev.2.1 §4c/§4d/§4e). LOCAL-ONLY, zero-dependency.
// Shared step machine (bands, plain words, enum-mapped failure reasons), pure status-file builders used by
// sync-report.mjs, and the read-only `brain sync-dial` mirror. The mirror performs ZERO writes; the status
// builders are pure — only sync-report.mjs touches disk (inside the §2 write set).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { lowerMedian, parseJsonl } from './sync-estimate.mjs';

export const STEP_BANDS = Object.freeze({
  peek: { lo: 0, hi: 5, words: 'Checking for new arrivals…' },
  stage: { lo: 5, hi: 25, words: 'Staging N captures…' },
  verify: { lo: 25, hi: 45, words: 'Verifying M captures…' },
  merge: { lo: 45, hi: 80, words: 'Merging into the brain…' },
  publish: { lo: 80, hi: 100, words: 'Publishing…' },
});
export const STEPS = Object.freeze([...Object.keys(STEP_BANDS), 'idle', 'failed']);
export const REASONS = Object.freeze(['peek-empty', 'gate-error', 'step-failed', 'infra']);
export const REASON_WORDS = Object.freeze({
  'peek-empty': 'nothing new to sync',
  'gate-error': 'the peek gate could not decide',
  'step-failed': 'a pipeline step failed',
  infra: 'an infrastructure problem',
  redacted: 'details withheld',
});
export const SKIP_WORDS = 'Nothing new to sync — peeked, skipping';
export const IDLE_WORDS = 'All synced — watching for new arrivals';
export const STALLED_WORDS = 'Previous run stalled — recovered';
export const STALL_MS = 30 * 60 * 1000;
export const BUSY_STATES = Object.freeze(['busy', 'delivering', 'peek']);

// Half-open bands: lo belongs to the band, hi to the next one. 100 is terminal idle only.
export function stepForPercent(pct) {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  if (pct === 100) return 'idle';
  for (const [name, b] of Object.entries(STEP_BANDS)) if (pct >= b.lo && pct < b.hi) return name;
  return null;
}
export function inBand(step, pct) {
  if (step === 'idle') return pct === 100;
  const b = STEP_BANDS[step];
  return !!b && Number.isInteger(pct) && pct >= b.lo && pct < b.hi;
}

// Stalled-busy rule: busy-looking state older than 30 min -> idle/100 "Previous run stalled — recovered".
export function recoverStalled(st, now) {
  if (!st || typeof st !== 'object' || !BUSY_STATES.includes(st.state)) return { status: st, recovered: false };
  const at = typeof st.at === 'string' ? Date.parse(st.at) : NaN;
  if (Number.isNaN(at) || now.getTime() - at <= STALL_MS) return { status: st, recovered: false };
  return {
    recovered: true,
    status: { ...st, state: 'idle', step: 'idle', words: STALLED_WORDS, dial: { percent: 100, label: 'synced' }, pending: { captures: 0, bytes: 0, peek: [] } },
  };
}

const DEFAULTS = () => ({
  last: { at: '', captures: 0, bytes: 0, duration_s: 0 },
  estimate: { avg_bps: 0, eta_words: '-' },
  watch: { mode: 'continuous', check_every: '15m', trigger: 'doorbell + scheduled peek' },
});
const keep = (prev) => ({ ...DEFAULTS(), ...(prev && typeof prev === 'object' ? { last: prev.last, estimate: prev.estimate, watch: prev.watch } : {}) });
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// Pure builders for the file states the workflow owns (terminal states only — §4c honesty rule).
export function skipStatus(prev, at) {
  const k = keep(prev);
  return clean({ v: 2, at, state: 'idle', step: 'idle', words: SKIP_WORDS, dial: { percent: 100, label: 'synced' }, pending: { captures: 0, bytes: 0, peek: [] }, last: k.last, estimate: k.estimate, watch: k.watch });
}
export function okStatus(prev, at, { captures, bytes, durationS, proposalsNew }) {
  const k = keep(prev);
  const counts = [captures != null ? `${captures} capture(s)` : null, proposalsNew != null ? `${proposalsNew} proposal(s)` : null].filter(Boolean).join(', ');
  return clean({
    v: 2, at, state: 'idle', step: 'idle', words: counts ? `${IDLE_WORDS} (${counts})` : IDLE_WORDS,
    dial: { percent: 100, label: 'synced' }, pending: { captures: 0, bytes: 0, peek: [] },
    last: { at, captures: captures ?? 0, bytes: bytes ?? 0, duration_s: durationS ?? 0 }, estimate: k.estimate, watch: k.watch,
  });
}
export function failedStatus(prev, at, { step, reason }) {
  const k = keep(prev);
  const known = Object.hasOwn(STEP_BANDS, step) ? step : null;
  const why = REASON_WORDS[REASONS.includes(reason) ? reason : 'redacted'];
  return clean({
    v: 2, at, state: 'failed', step: known, words: known ? `Sync failed at ${known}: ${why}` : `Sync failed: ${why}`,
    dial: { percent: known ? STEP_BANDS[known].lo : 0, label: 'failed' },
    pending: prev && prev.pending ? prev.pending : { captures: 0, bytes: 0, peek: [] },
    last: k.last, estimate: k.estimate, watch: k.watch,
  });
}

// ---- CLI mirror: brain sync-dial [--json] [--history [--limit N]] ----------------------------------------

export const SYNC_DIAL_USAGE = 'usage: brain sync-dial [--json] [--history [--limit N]]';
const DEFAULT_LIMIT = 10;

export function parseSyncDialArgs(argv) {
  const a = { json: false, history: false, limit: DEFAULT_LIMIT, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--history') a.history = true;
    else if (t === '--limit') {
      const v = argv[++i];
      a.limitSet = true;
      if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 100) { a.error = '--limit must be an integer 1–100'; return a; }
      a.limit = Number(v);
    } else { a.error = `unknown argument: ${t}`; return a; }
  }
  if (a.json && a.history) a.error = '--json and --history are mutually exclusive';
  else if (a.limitSet && !a.history) a.error = '--limit requires --history';
  return a;
}

function readStatusFile(path) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return null; }
  try { const o = JSON.parse(text); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

// Live file first, repo fallback. A live file that is unreadable falls through to the repo copy.
export function readDial({ livePath, repoPath, now }) {
  for (const [source, p] of [['live', livePath], ['repo', repoPath]]) {
    const raw = p ? readStatusFile(p) : null;
    if (!raw) continue;
    const { status, recovered } = recoverStalled(raw, now);
    const est = status.estimate && typeof status.estimate === 'object' ? status.estimate : {};
    return {
      source, data: true, stalled_recovered: recovered,
      state: status.state ?? null, step: typeof status.step === 'string' ? status.step : null,
      percent: status.dial && typeof status.dial.percent === 'number' ? status.dial.percent : null,
      label: status.dial?.label ?? null, words: status.words ?? null, at: status.at ?? null,
      pending: { captures: status.pending?.captures ?? null, bytes: status.pending?.bytes ?? null },
      estimate: { eta_words: est.eta_words ?? null, basis: est.basis ?? null, statement: est.statement ?? null, avg_bps: est.avg_bps ?? status.avg_bps ?? null },
      last: status.last ?? null,
    };
  }
  return { source: null, data: false, words: 'no data yet' };
}

export function renderDialText(d) {
  if (!d.data) return 'sync dial: no data yet';
  const l = [
    `sync dial [${d.source}]: ${d.state ?? '?'}${d.step ? ` / ${d.step}` : ''} ${d.percent ?? '?'}%`,
    `  ${d.words ?? ''}`,
    `  pending: ${d.pending.captures ?? '?'} captures, ${d.pending.bytes ?? '?'} bytes`,
    `  estimate: ${d.estimate.eta_words ?? '-'}${d.estimate.basis ? ` (${d.estimate.basis})` : ''}${d.estimate.statement ? ` — ${d.estimate.statement}` : ''}`,
  ];
  if (d.last && d.last.at) l.push(`  last: ${d.last.at} · ${d.last.captures} captures, ${d.last.bytes} bytes, ${d.last.duration_s}s`);
  if (d.stalled_recovered) l.push(`  note: ${STALLED_WORDS} (view only — nothing written)`);
  return l.join('\n');
}

export function summarizeHistory(text, limit = DEFAULT_LIMIT) {
  const { rows, malformed } = parseJsonl(text);
  const logRows = rows.filter((r) => typeof r.status === 'string' && r.status);
  const malformedLines = malformed + (rows.length - logRows.length);
  const ordered = logRows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => String(a.r.at ?? '').localeCompare(String(b.r.at ?? '')) || String(a.r.run_id ?? '').localeCompare(String(b.r.run_id ?? '')) || a.i - b.i)
    .map((x) => x.r);
  const win = ordered.slice(-limit);
  const counts = {};
  for (const r of win) counts[r.status] = (counts[r.status] || 0) + 1;
  const fails = win.filter((r) => r.status === 'failed');
  const lf = fails.length ? fails[fails.length - 1] : null;
  const oks = win.filter((r) => r.status === 'ok');
  const durs = oks.filter((r) => typeof r.duration_s === 'number' && Number.isFinite(r.duration_s)).map((r) => r.duration_s);
  const ts = oks.map((r) => Date.parse(r.at)).filter((t) => !Number.isNaN(t));
  const gaps = ts.slice(1).map((t, i) => Math.round((t - ts[i]) / 1000));
  return {
    window: win.length, limit, malformed_lines: malformedLines, counts_by_status: counts,
    last_failure: lf ? { at: lf.at ?? null, step: lf.step ?? null, reason: lf.reason ?? null, reason_words: REASON_WORDS[lf.reason] ?? (lf.reason ? REASON_WORDS.redacted : null) } : null,
    ok_rows: oks.length,
    median_ok_duration_s: lowerMedian(durs),
    median_ok_gap_s: lowerMedian(gaps),
    note: oks.length ? null : 'no completed syncs yet',
    rows: win.map((r) => ({ at: r.at ?? null, status: r.status, reason: r.reason ?? null, run_id: r.run_id ?? null })),
  };
}

export function renderHistoryText(h) {
  const l = [`sync history (last ${h.window} of limit ${h.limit}, malformed lines ${h.malformed_lines}):`];
  l.push(`  counts: ${Object.entries(h.counts_by_status).map(([k, v]) => `${k}=${v}`).join(' ') || 'none'}`);
  l.push(h.last_failure ? `  last failure: ${h.last_failure.at} at ${h.last_failure.step ?? '?'} — ${h.last_failure.reason_words ?? 'no reason logged'}` : '  last failure: none');
  l.push(h.ok_rows ? `  median ok duration: ${h.median_ok_duration_s ?? 'n/a'}s · median gap between ok syncs: ${h.median_ok_gap_s ?? 'n/a'}s` : `  ${h.note}`);
  for (const r of h.rows) l.push(`  ${r.at ?? '-'} ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
  return l.join('\n');
}

// Returns {code, out, err}; the caller prints. Never writes.
export function runSyncDial(argv, { root, home = homedir(), liveOverride, now = new Date() } = {}) {
  const a = parseSyncDialArgs(argv);
  if (a.error) return { code: 2, out: '', err: `${a.error}\n${SYNC_DIAL_USAGE}` };
  if (a.history) {
    let text = '';
    try { text = readFileSync(join(root, '.brain', 'sync-log.jsonl'), 'utf8'); } catch { /* missing log: empty history */ }
    const h = summarizeHistory(text, a.limit);
    return { code: 0, out: renderHistoryText(h), err: '', data: h };
  }
  const livePath = liveOverride || join(home, 'workspace', 'brain-bridge', 'sync-status.json');
  const d = readDial({ livePath, repoPath: join(root, 'portal', 'sync-status.json'), now });
  return { code: 0, out: a.json ? JSON.stringify(d, null, 2) : renderDialText(d), err: '', data: d };
}
