#!/usr/bin/env node
// curiosity-harness.mjs — MASTER-PLAN Part 1 Phase 2 "Want to Know More",
// acceptance gate ("Curiosity ledger steering beats random focus selection,
// measured over 2 weeks").
// Replays closed curiosity windows and scores two focus strategies against
// reality: (a) the ledger's own steering — "next beat, focus the domain
// with the highest allocation error" (--steer's exact comparator); (b) a
// seeded uniform random domain pick. The strategy whose picked domain
// captured more ACTUAL focus wins the window. Aggregates into the Phase-2
// adoption gate verdict. Advisory only: nothing consumes the verdict yet
// (curiosity weight stays 0 until the review phase ratifies it).
//
// Spec: hidden_files/curiosity-harness-spec-v1.md (stage-3 review
// APPROVE-WITH-CHANGES, M1-M5 applied). LOCAL-ONLY.
//
// INVARIANTS:
//  (1) reads .brain/curiosity-ledger.jsonl, NEVER writes it (or knowledge/,
//      core/, portal/, inbox/, or any demand/question store);
//  (2) writes ONLY .brain/curiosity-harness.jsonl (append-only);
//  (3) reads only window ids, domain names, and 3dp score strings — NEVER
//      statement, rationale, question, or answer text (source-scan test);
//  (4) zero model calls, zero network, zero new deps;
//  (5) fully deterministic: fixed seed, lexicographic order, integer
//      thousandths score math, 3dp output strings;
//  (6) refusals are thrown HarnessError {code} with zero partial writes;
//  (7) every function takes {root}; nothing pins the real repo.
import { readFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const HARNESS_VERSION = '1.0.0';
export const HARNESS_FILE = '.brain/curiosity-harness.jsonl';
export const LEDGER_FILE = '.brain/curiosity-ledger.jsonl';
export const DEFAULT_SEED = 42;
export const WINDOW_RE = /^\d{4}-\d{2}-\d{2}$/;
// Outcome score shape: ledger writes both via q3() ("0.100", never 0.1).
const SCORE_RE = /^\d+\.\d{3}$/;

export const EXIT_OK = 0;
export const EXIT_WARN = 1;    // success with warnings (missing_domain rows)
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

class HarnessError extends Error { constructor(code, message) { super(message); this.code = code; } }
const refuse = (code, message) => { throw new HarnessError(code, message); };
// Ledger score convention: 3dp strings. Keep output byte-faithful.
const q3 = (n) => (Math.round(Number(n) * 1000) / 1000).toFixed(3);
// Integer thousandths — no float arithmetic in score comparisons.
const k3 = (s) => Math.round(Number(s) * 1000);
const k3str = (k) => (k / 1000).toFixed(3);
const num = (s) => Number(s);

// ---------- PRNG (mulberry32; seed recorded per row, audit-ready) ----------
export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- stores ----------
// The harness is a consumer of the ledger log, not its validator's
// replacement — but it must not repair or trust corrupt input, so every
// line is shape-checked here (fail-closed, HARNESS_INPUT_CORRUPT).
function readLedgerLog(root) {
  const p = join(root, LEDGER_FILE);
  if (!existsSync(p)) return null; // ledger never ran — absence, not corruption
  const rows = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { refuse('HARNESS_INPUT_CORRUPT', `${LEDGER_FILE} unparseable line`); }
    if (r.kind !== 'prediction' && r.kind !== 'outcome') refuse('HARNESS_INPUT_CORRUPT', `${LEDGER_FILE} bad row kind`);
    if (typeof r.window !== 'string' || !WINDOW_RE.test(r.window)) refuse('HARNESS_INPUT_CORRUPT', `${LEDGER_FILE} bad window`);
    if (typeof r.domain !== 'string' || !r.domain) refuse('HARNESS_INPUT_CORRUPT', `${LEDGER_FILE} bad domain`);
    if (r.kind === 'outcome') {
      if (!SCORE_RE.test(String(r.actual))) refuse('HARNESS_INPUT_CORRUPT', `${LEDGER_FILE} bad outcome actual score`);
      if (!SCORE_RE.test(String(r.allocation_error))) refuse('HARNESS_INPUT_CORRUPT', `${LEDGER_FILE} bad outcome allocation_error score`);
    }
    rows.push(r);
  }
  return rows;
}
function readHarnessLog(root) {
  const p = join(root, HARNESS_FILE);
  if (!existsSync(p)) return [];
  const rows = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { refuse('HARNESS_CORRUPT', `${HARNESS_FILE} unparseable line`); }
    if (r.kind !== 'comparison' || typeof r.window !== 'string' || !WINDOW_RE.test(r.window)) {
      refuse('HARNESS_CORRUPT', `${HARNESS_FILE} bad comparison row`);
    }
    rows.push(r);
  }
  return rows;
}
function appendHarnessRows(root, rows) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, HARNESS_FILE), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
}

// Closed window = ≥1 outcome row (spec §4a). Sorted chronologically
// (lexicographic on YYYY-MM-DD ids).
function closedWindows(ledgerRows) {
  const set = new Set(ledgerRows.filter((r) => r.kind === 'outcome').map((r) => r.window));
  return [...set].sort();
}
// Per advice window: domain -> outcome row (later rows win on duplicates,
// mirroring the Map-keyed lookup in curiosity-ledger steer()).
function outcomesByDomain(ledgerRows, window) {
  const m = new Map();
  for (const r of ledgerRows) {
    if (r.kind === 'outcome' && r.window === window) m.set(r.domain, r);
  }
  return m;
}
// §4b: the ledger pick replays --steer's EXACT comparator (byte-faithful
// tie order: error desc, ties -> lexicographic domain asc). Both
// strategies use the same latest-closed-before-W window, so domain churn
// can't bias either side.
function ledgerPick(adviceOuts) {
  const ranked = [...adviceOuts.entries()]
    .map(([domain, r]) => ({ domain, allocation_error: r.allocation_error }))
    .sort((a, b) => num(b.allocation_error) - num(a.allocation_error) || (a.domain < b.domain ? -1 : 1));
  return ranked.length ? ranked[0].domain : null;
}

// ---------- evaluate ----------
export function evaluate({ root, seed = DEFAULT_SEED, windows = null }) {
  const ledgerRows = readLedgerLog(root);
  const closed = ledgerRows ? closedWindows(ledgerRows) : [];
  if (!closed.length) {
    return { ok: true, exitCode: EXIT_OK, output: { evaluated: 0, windows: [], note: 'no closed windows', warnings: [] } };
  }
  const harnessRows = readHarnessLog(root);
  const done = new Set(harnessRows.map((r) => r.window));
  // The earliest closed window seeds the steer signal and is never
  // evaluated (no prior advice existed at its start) — spec §4a.
  let todo = closed.filter((w, i) => i > 0 && !done.has(w));
  if (windows !== null && windows !== undefined) todo = todo.slice(-windows);
  if (!todo.length) {
    return { ok: true, exitCode: EXIT_OK, output: { evaluated: 0, windows: [], note: 'nothing new', warnings: [] } };
  }
  const rng = mulberry32(Number(seed) | 0);
  const rows = [];
  const warnings = [];
  for (const W of todo) {
    // Advice available at W's start: latest closed window strictly before
    // W. History can't shift, so this replay is deterministic.
    const advice = closed.filter((w) => w < W).pop();
    const adviceOuts = outcomesByDomain(ledgerRows, advice);
    const candidates = [...adviceOuts.keys()].sort();
    const pick = ledgerPick(adviceOuts);
    const randPick = candidates[Math.floor(rng() * candidates.length)];
    const wOuts = outcomesByDomain(ledgerRows, W);
    const rowWarnings = [];
    const scoreOf = (domain) => {
      const o = wOuts.get(domain);
      if (!o) { rowWarnings.push(`missing_domain:${domain}`); return '0.000'; }
      return o.actual;
    };
    const ledgerScore = scoreOf(pick);
    const randomScore = scoreOf(randPick);
    const lk = k3(ledgerScore), rk = k3(randomScore);
    const winner = lk === rk ? 'tie' : (lk > rk ? 'ledger' : 'random');
    rows.push({
      kind: 'comparison',
      // at = the evaluated window's date, NOT wall-clock: two --evaluate
      // runs over the same ledger log with the same seed produce
      // byte-identical appended rows (spec §6 determinism).
      at: `${W}T00:00:00.000Z`,
      window: W, seed: Number(seed) | 0,
      ledger_pick: pick, ledger_score: k3str(lk),
      random_pick: randPick, random_score: k3str(rk),
      winner,
      basis: { advice_window: advice, warnings: rowWarnings },
    });
    warnings.push(...rowWarnings);
  }
  appendHarnessRows(root, rows);
  const exitCode = warnings.length ? EXIT_WARN : EXIT_OK;
  return {
    ok: true, exitCode,
    output: { evaluated: rows.length, windows: rows.map((r) => r.window), warnings, exitCode },
  };
}

// ---------- report ----------
// §4e pre-registered decision rule. Means in integer thousandths; win_rate
// excludes ties from the denominator; all-ties -> INSUFFICIENT_DATA.
export function report({ root }) {
  const rows = readHarnessLog(root);
  if (!rows.length) {
    return {
      ok: true, exitCode: EXIT_OK,
      output: { verdict: 'INSUFFICIENT_DATA', windows_evaluated: 0, note: 'no comparison rows yet' },
    };
  }
  const wins = rows.map((r) => r.window).sort();
  const n = rows.length;
  const spanDays = (Date.UTC(...sp(wins[n - 1])) - Date.UTC(...sp(wins[0]))) / 86400000 + 1;
  let sumL = 0, sumR = 0, lw = 0, rw = 0, ties = 0;
  for (const r of rows) {
    sumL += k3(r.ledger_score); sumR += k3(r.random_score);
    if (r.winner === 'ledger') lw++;
    else if (r.winner === 'random') rw++;
    else ties++;
  }
  const decided = lw + rw;
  const winRate = decided === 0 ? null : lw / decided;
  const gate = n >= 10 && spanDays >= 14;
  const verdict = !gate ? 'INSUFFICIENT_DATA'
    : winRate === null ? 'INSUFFICIENT_DATA'
    : (sumL > sumR && lw * 2 > decided) ? 'BEATS_RANDOM'
    : 'DOES_NOT_BEAT';
  return {
    ok: true, exitCode: EXIT_OK,
    output: {
      verdict,
      windows_evaluated: n,
      span_days: spanDays,
      earliest_window: wins[0],
      latest_window: wins[n - 1],
      mean_ledger: (sumL / n / 1000).toFixed(3),
      mean_random: (sumR / n / 1000).toFixed(3),
      ledger_wins: lw, random_wins: rw, ties,
      win_rate: winRate === null ? null : winRate.toFixed(3),
    },
  };
}
function sp(w) {
  const [y, m, d] = w.split('-').map(Number);
  return [y, m - 1, d];
}

// ---------- CLI ----------
export const CURIOSITY_HARNESS_USAGE = `brain curiosity-harness [--json] [--evaluate] [--report] [--windows N] [--seed N]
Phase-2 acceptance gate (MASTER-PLAN "Want to Know More", LOCAL-ONLY).
Replays closed curiosity windows: the ledger's own steering (highest
allocation error via --steer's exact comparator) vs seeded uniform random
domain pick. The strategy whose picked domain captured more actual focus
wins the window; aggregates into the Phase-2 adoption verdict.
  --evaluate   score unevaluated closed windows, append comparison rows (idempotent)
  --report     aggregate comparison rows: means, win rate, gate verdict (read-only)
  --windows N  cap evaluated windows to the newest N (WARNING: can drop span below 14 days -> INSUFFICIENT_DATA)
  --seed N     PRNG seed (default 42; recorded per row so reports are auditable)
  --json       machine output. Exit 0 ok; 1 success-with-warnings; 2 refused/corrupt.
Reads .brain/curiosity-ledger.jsonl (never writes it).
Writes ONLY .brain/curiosity-harness.jsonl (append-only comparison rows).
No knowledge/, core/, portal/, inbox/ writes. No model calls, no network.`;

export function parseArgs(argv) {
  const a = { json: false, evaluate: false, report: false, windows: null, seed: DEFAULT_SEED, help: false, error: null };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--evaluate') a.evaluate = true;
    else if (t === '--report') a.report = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else if (t === '--windows') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v <= 0) { a.error = '--windows needs a positive integer'; break; }
      a.windows = v;
    } else if (t === '--seed') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v < 0) { a.error = '--seed needs a non-negative integer'; break; }
      a.seed = v;
    } else { a.error = `unknown arg ${t}`; break; }
  }
  if (!a.error && a.evaluate && a.report) a.error = 'pick one of --evaluate, --report';
  return a;
}

export function runHarness({ root, args }) {
  if (args.evaluate) return evaluate({ root, seed: args.seed, windows: args.windows });
  return report({ root }); // default and --report: read-only aggregation
}

export function renderJson(output) {
  return JSON.stringify(output);
}
export function renderText(output) {
  const L = [];
  if (output.verdict !== undefined) {
    L.push(`curiosity-harness report verdict=${output.verdict} windows=${output.windows_evaluated ?? 0}`);
    if (output.windows_evaluated > 0) {
      L.push(`  span=${output.span_days}d (${output.earliest_window}..${output.latest_window})`);
      L.push(`  mean_ledger=${output.mean_ledger} mean_random=${output.mean_random}`);
      L.push(`  wins ledger=${output.ledger_wins} random=${output.random_wins} ties=${output.ties} win_rate=${output.win_rate}`);
    }
    if (output.note) L.push(`  note: ${output.note}`);
    return L.join('\n');
  }
  L.push(`curiosity-harness evaluate evaluated=${output.evaluated}${output.windows.length ? ` windows=${output.windows.join(',')}` : ''}`);
  if (output.note) L.push(`  note: ${output.note}`);
  for (const w of output.warnings) L.push(`  warning: ${w}`);
  return L.join('\n');
}
