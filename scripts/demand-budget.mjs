// demand-budget — Phase 5B runaway guard: hard caps + per-demand budgets (R8). Zero deps, deterministic, NO model calls, NO network.
// The constants below are a COUNCIL-LEVEL cost decision, not a runtime tweak: they live in code on purpose (no config file, no env override).
// All money math is integer cents. Guards are pure over `rows` (readDemands output) and NEVER import demands.mjs (one-way: demands -> here).
import { readFileSync, appendFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { estimateCall } from './processor-budget.mjs';

export const MAX_OPEN_DEMANDS = 10;             // at most 10 demands in open states
export const PER_DEMAND_BUDGET_USD = 1.00;      // no single demand may budget more
export const TOTAL_DEMAND_COMMITTED_USD = 5.00; // outstanding (budget - spent) on open demands
export const MONTHLY_DEMAND_SPEND_USD = 5.00;   // actual spend per calendar month
export const OPEN_STATUSES = ['proposed', 'approved', 'in-work'];
// OPEN_STATUSES is a literal (not imported from demands.mjs) to avoid an import cycle; test/demand-budget.test.mjs pins it
// to STATUSES minus acquired/demoted so the two cannot drift.

const C = (usd) => Math.round(usd * 100);
const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const usd2 = (cents) => (cents / 100).toFixed(2);

export class LedgerCorrupt extends Error { constructor(msg) { super(msg); this.code = 'DEMAND_LEDGER_CORRUPT'; } }

// ---------- pure guards ----------
export const openDemands = (rows) => rows.filter((r) => OPEN_STATUSES.includes(r.status));

export const committedCents = (rows) => openDemands(rows).reduce((n, r) => n + Math.max(0, C(r.budget_usd) - C(r.spent_usd)), 0);

// Calendar month in UTC. Scans every demand-ledger file of that month that exists; a corrupt line throws LedgerCorrupt (fail closed).
export function spentThisMonthCents(root, rows, now = nowDate()) { // `rows` unused by design: spend truth is the ledger; kept for the packet signature
  const month = now.toISOString().slice(0, 7);
  const dir = join(root, '.brain');
  if (!existsSync(dir)) return 0;
  const re = new RegExp(`^demand-ledger-${month}-\\d{2}\\.jsonl$`);
  let n = 0;
  for (const f of readdirSync(dir).sort()) {
    if (!re.test(f)) continue;
    for (const e of readDemandLedger(root, f.slice('demand-ledger-'.length, -'.jsonl'.length))) {
      if (e.mode === 'spend' && Number.isInteger(e.usd_cents)) n += e.usd_cents;
    }
  }
  return n;
}

export function checkAddGuards({ rows, root, budget, now = nowDate() }) {
  if (typeof budget !== 'number' || !Number.isFinite(budget)) return { ok: false, code: 'BAD_BUDGET', reason: 'budget must be a finite number' };
  const open = openDemands(rows).length;
  if (open >= MAX_OPEN_DEMANDS) return { ok: false, code: 'DEMAND_CAP_OPEN', reason: `${MAX_OPEN_DEMANDS} open demands already at cap; demote or deliver one before filing another` };
  if (C(budget) > C(PER_DEMAND_BUDGET_USD)) return { ok: false, code: 'DEMAND_CAP_PER_ITEM', reason: `demand budget $${usd2(C(budget))} exceeds the $${PER_DEMAND_BUDGET_USD.toFixed(2)} per-demand cap` };
  const committed = committedCents(rows);
  if (committed + C(budget) > C(TOTAL_DEMAND_COMMITTED_USD)) {
    return { ok: false, code: 'DEMAND_CAP_TOTAL', reason: `committed $${usd2(committed)} + new $${usd2(C(budget))} would exceed the $${TOTAL_DEMAND_COMMITTED_USD.toFixed(2)} outstanding cap` };
  }
  if (spentThisMonthCents(root, rows, now) >= C(MONTHLY_DEMAND_SPEND_USD)) {
    return { ok: false, code: 'DEMAND_CAP_MONTHLY', reason: `monthly demand spend already at the $${MONTHLY_DEMAND_SPEND_USD.toFixed(2)} cap; nothing filed this month could spend` };
  }
  return { ok: true };
}

// ---------- demand ledger (own implementation: processor-budget's appendLedger hardcodes path/seat and skips corrupt lines) ----------
export const demandLedgerPath = (root, date) => join(root, '.brain', `demand-ledger-${date}.jsonl`);

export function readDemandLedger(root, date) {
  const p = demandLedgerPath(root, date);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => l.trim()).map(({ l, n }) => {
    let r;
    try { r = JSON.parse(l); } catch { throw new LedgerCorrupt(`.brain/demand-ledger-${date}.jsonl:${n} unparseable; refusing rather than skipping`); }
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new LedgerCorrupt(`.brain/demand-ledger-${date}.jsonl:${n} is not an object`);
    return r;
  });
}

// ids + FIXED fields only: never demand text, never the user's free-text note. Same key already present -> skip (false).
export function appendDemandLedger(root, date, entry) {
  if (!entry || typeof entry.key !== 'string' || !entry.key) throw new Error('appendDemandLedger: entry.key is required');
  if (readDemandLedger(root, date).some((e) => e.key === entry.key)) return false;
  const row = { date, seat: 'demand-budget', mode: entry.mode, key: entry.key, id: entry.id, usd_cents: entry.usd_cents, spent_cents: entry.spent_cents, budget_cents: entry.budget_cents };
  if (entry.code) row.code = entry.code;
  const p = demandLedgerPath(root, date);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(row) + '\n');
  return true;
}

// ---------- estimate (advisory only, pure read) ----------
export function estimateWork({ rows, id, text }) {
  const d = rows.find((r) => r.id === id);
  if (!d) return { ok: false, code: 'NOT_FOUND', reason: `no demand ${id}` };
  const est = Number(estimateCall(text).usd.toFixed(4));
  const remaining = Math.max(0, C(d.budget_usd) - C(d.spent_usd)) / 100;
  return { ok: true, est_usd: est, remaining_usd: remaining, fits: Math.round(est * 1e4) <= Math.round(remaining * 1e4) }; // compared in 1/10000 USD, never float-vs-float
}
