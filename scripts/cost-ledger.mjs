// cost-ledger — the one schema for reports/cost-runs.jsonl. Zero dependencies.
//
// Two line shapes live in the file, forever:
//   consolidate (no "v"): {"ts","job","model","tokens_in","tokens_out","usd","exit"}
//       written by scripts/consolidate.mjs; never changes. Always an actual, $0 local run.
//   v2: {"v":2,"ts","job","seat","usd","est","note?","exit?"}
//       written by scripts/cost-run.mjs (and the runners wired to it).
// parseLine() reads both into one normal form; summarize() aggregates them.
// Not atomic across concurrent appenders — a single appendFileSync of one line under
// PIPE_BUF (4KB) ending in "\n" is as good as POSIX gives; nothing here claims more.

export const MAX_LINE_BYTES = 4096;
export const LEDGER_REL = 'reports/cost-runs.jsonl';

const isoOk = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const nameOk = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(s);

// → { ok:true, shape:'v2'|'consolidate', rec:{ts,job,seat,usd,est,exit,note} } | { ok:false, why }
export function parseLine(raw) {
  let o;
  try { o = JSON.parse(raw); } catch { return { ok: false, why: 'not json' }; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { ok: false, why: 'not an object' };
  if (!isoOk(o.ts)) return { ok: false, why: 'bad ts' };
  if (typeof o.job !== 'string' || !o.job) return { ok: false, why: 'bad job' };
  if (typeof o.usd !== 'number' || !Number.isFinite(o.usd) || o.usd < 0) return { ok: false, why: 'bad usd' };
  if (o.v === undefined) {
    // consolidate shape: model stands in for seat; every such line is an actual spend figure
    if (typeof o.model !== 'string') return { ok: false, why: 'bad model' };
    return { ok: true, shape: 'consolidate', rec: { ts: o.ts, job: o.job, seat: o.model, usd: o.usd, est: false, exit: o.exit ?? null, note: null } };
  }
  if (o.v !== 2) return { ok: false, why: `unknown v ${JSON.stringify(o.v)}` };
  if (!nameOk(o.seat)) return { ok: false, why: 'bad seat' };
  if (typeof o.est !== 'boolean') return { ok: false, why: 'bad est' };
  return { ok: true, shape: 'v2', rec: { ts: o.ts, job: o.job, seat: o.seat, usd: o.usd, est: o.est, exit: o.exit ?? null, note: typeof o.note === 'string' ? o.note : null } };
}

// Build one v2 line (with trailing \n), validating inputs. Throws Error with a usable message.
// The note is truncated (never rejected) so the whole line stays <= MAX_LINE_BYTES.
export function buildV2Line({ job, seat, usd, est = false, note = null, exit = null, now = new Date() }) {
  if (!nameOk(job)) throw new Error('--job is required: 1-64 chars of [A-Za-z0-9._:-], starting alphanumeric');
  if (!nameOk(seat)) throw new Error('--seat is required: 1-64 chars of [A-Za-z0-9._:-], starting alphanumeric');
  const n = typeof usd === 'string' && usd.trim() !== '' ? Number(usd) : usd;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error('--usd must be a number >= 0');
  const rec = { v: 2, ts: now.toISOString(), job, seat, usd: n, est: Boolean(est) };
  if (exit !== null && exit !== undefined) rec.exit = Number(exit);
  const base = Buffer.byteLength(JSON.stringify(rec) + '\n');
  if (note) {
    // JSON escaping can grow a string up to 6x (\u00XX); shrink until the real line fits.
    let s = String(note);
    const room = MAX_LINE_BYTES - base - Buffer.byteLength(',"note":""');
    s = Buffer.from(s).subarray(0, Math.max(0, Math.min(room, 1000))).toString('utf8').replace(/�$/, '');
    for (;;) {
      const line = JSON.stringify(s ? { ...rec, note: s } : rec) + '\n';
      if (Buffer.byteLength(line) <= MAX_LINE_BYTES) return line;
      s = s.slice(0, Math.floor(s.length * 0.8));
    }
  }
  return JSON.stringify(rec) + '\n';
}

// text = whole file. → { jobs:[{job,runs,actual_usd,est_usd,est_runs,failed_runs}], parsed, malformed, by_shape, window_days, total_actual_usd, total_est_usd }
export function summarize(text, { days = null, now = new Date() } = {}) {
  const cutoff = days ? now.getTime() - days * 86400000 : null;
  const jobs = new Map();
  const out = { jobs: [], parsed: 0, malformed: 0, by_shape: { consolidate: 0, v2: 0 }, window_days: days, total_actual_usd: 0, total_est_usd: 0 };
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    const p = parseLine(raw);
    if (!p.ok) { out.malformed++; continue; }
    out.parsed++; out.by_shape[p.shape]++;
    if (cutoff !== null && Date.parse(p.rec.ts) < cutoff) continue;
    const j = jobs.get(p.rec.job) || { job: p.rec.job, runs: 0, actual_usd: 0, est_usd: 0, est_runs: 0, failed_runs: 0 };
    j.runs++;
    if (p.rec.est) { j.est_usd += p.rec.usd; j.est_runs++; } else j.actual_usd += p.rec.usd;
    if (p.rec.exit) j.failed_runs++;
    jobs.set(p.rec.job, j);
  }
  const r4 = (x) => Math.round(x * 1e4) / 1e4;
  out.jobs = [...jobs.values()].sort((a, b) => a.job.localeCompare(b.job)).map((j) => ({ ...j, actual_usd: r4(j.actual_usd), est_usd: r4(j.est_usd) }));
  out.total_actual_usd = r4(out.jobs.reduce((s, j) => s + j.actual_usd, 0));
  out.total_est_usd = r4(out.jobs.reduce((s, j) => s + j.est_usd, 0));
  return out;
}
