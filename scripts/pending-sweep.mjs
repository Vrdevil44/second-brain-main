#!/usr/bin/env node
// pending-sweep — Phase 3D: thin READ-ONLY lister over core/staging/ledger.jsonl.
//
// Lists stale (past-TTL) pending/dangling items, each labeled "unconfirmed"
// (E2: pending items never serve as evidence — they are always labeled).
// TTLs are imported from core.mjs POLICY (reused, never hardcoded).
//
// Usage: pending-sweep.mjs [--json]
// Exit codes: 0 ok (always, including missing/empty ledger) · 2 usage error.
// This script performs zero writes: no ledger mutation, no new files, stdout only.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POLICY, readJsonl } from './core.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const LEDGER = join(ROOT, 'core', 'staging', 'ledger.jsonl');

const today = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()).toISOString();
const day = (iso) => iso.slice(0, 10);
const MS_PER_DAY = 86400000;
const UNCONFIRMED = 'unconfirmed';
const STALE_STATES = new Set(['pending', 'dangling']);

const ttlFor = (state) => (state === 'pending' ? POLICY.pending_ttl_days : POLICY.dangling_review_days);

const ageDays = (now, stagedAt) => {
  if (typeof stagedAt !== 'string') return NaN;
  const t = Date.parse(stagedAt);
  if (Number.isNaN(t)) return NaN;
  return Math.floor((Date.parse(day(now)) - t) / MS_PER_DAY);
};

// One-line summary: whitespace-collapsed, truncated to ~120 chars.
const summaryOf = (e) => String(e.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

const staleItems = (now) => {
  const rows = readJsonl(LEDGER); // read-only; missing/empty ledger -> []
  const out = [];
  for (const e of rows) {
    if (!STALE_STATES.has(e.state)) continue;
    const age = ageDays(now, e.staged_at);
    if (Number.isNaN(age) || age < ttlFor(e.state)) continue;
    out.push({
      pid: e.pid, state: e.state, age_days: age, class: e.class ?? '',
      summary: summaryOf(e), label: UNCONFIRMED,
    });
  }
  return out;
};

const usage = () => {
  console.error('usage: pending-sweep.mjs [--json]');
};

const main = (argv) => {
  let json = false;
  for (const a of argv) {
    if (a === '--json') { json = true; continue; }
    if (a === '-h' || a === '--help') { usage(); process.exit(0); }
    console.error(`unknown flag: ${a}`);
    usage();
    process.exit(2);
  }
  const items = staleItems(today());
  if (json) {
    process.stdout.write(JSON.stringify(items, null, 2) + '\n');
  } else {
    for (const i of items) {
      const sum = i.summary ? ` :: ${i.summary}` : '';
      process.stdout.write(`${i.pid} [unconfirmed] state=${i.state} age_days=${i.age_days} class=${i.class}${sum}\n`);
    }
  }
  process.exit(0);
};

main(process.argv.slice(2));
