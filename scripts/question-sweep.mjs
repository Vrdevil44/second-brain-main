#!/usr/bin/env node
// question-sweep — Phase 5E: thin READ-ONLY lister over the question funnel store.
//
// Lists stale (past-TTL) questions in state queued|asked|parked, each labeled "unconfirmed"
// (the E2 discipline: funnel content never serves as evidence for anything).
// The default TTL is DEFAULT_QUESTION_TTL_DAYS from question-store.mjs (the POLICY.pending_ttl_days reuse, stored per
// row at filing so a later policy change never retroactively shifts old questions).
//
// Age clock: queued -> starts at created_at; asked -> RESTARTS at the `asked` history entry's `at` (a question asked
// yesterday must not go stale the moment it is marked asked); parked -> RESTARTS at the `parked` history entry's `at`
// (S1: a parked row expires after its TTL, surfaced — never deleted). The ageDays convention mirrors pending-sweep.mjs
// exactly: midnight-truncated "now", full-timestamp entry.
//
// A stale question is never deleted and never auto-sent — the sweep IS the escalation (surfacing). There is no
// escalate command and no question-escalated event.
//
// Usage: question-sweep.mjs [--json]
// Exit codes: 0 ok (always, including missing/empty store) · 2 usage error.
// This script performs zero writes: no ledger mutation, no new files, stdout only.
// Unlike pending-sweep.mjs (which runs main() at import and cannot be imported), this module exports staleQuestions()
// as a pure function; `brain questions sweep` routes through it, not a child process.
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readQuestions, DEFAULT_QUESTION_TTL_DAYS } from './question-store.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const today = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()).toISOString();
const day = (iso) => iso.slice(0, 10);
const MS_PER_DAY = 86400000;
const UNCONFIRMED = 'unconfirmed';

const ageDays = (now, entryAt) => {
  if (typeof entryAt !== 'string') return NaN;
  const t = Date.parse(entryAt);
  if (Number.isNaN(t)) return NaN;
  return Math.floor((Date.parse(day(now)) - t) / MS_PER_DAY);
};

// One-line summary: whitespace-collapsed, truncated to ~120 chars (the pending-sweep convention).
const summaryOf = (q) => String(q.question ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);

// Pure: no writes, no locks. {root, now}: now is a Date or ISO string. Missing/empty store -> [].
// A corrupt store throws (fail-closed and loud: silently listing zero stale questions would hide it).
export function staleQuestions({ root, now }) {
  const nowIso = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const out = [];
  for (const q of readQuestions(root)) {
    if (q.state !== 'queued' && q.state !== 'asked' && q.state !== 'parked') continue;
    const startAt = q.state === 'asked'
      ? [...q.history].reverse().find((h) => h.state === 'asked')?.at
      : q.state === 'parked'
        ? [...q.history].reverse().find((h) => h.state === 'parked')?.at
        : q.created_at;
    const age = ageDays(nowIso, startAt);
    if (Number.isNaN(age) || age < q.ttl_days) continue;
    out.push({
      id: q.id, state: q.state, age_days: age, class: q.class, asked_to: q.asked_to,
      summary: summaryOf(q), label: UNCONFIRMED,
    });
  }
  return out;
}

export { DEFAULT_QUESTION_TTL_DAYS };

const usage = () => {
  console.error('usage: question-sweep.mjs [--json]');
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
  const items = staleQuestions({ root: ROOT, now: today() });
  if (json) {
    process.stdout.write(JSON.stringify(items, null, 2) + '\n');
  } else {
    for (const i of items) {
      const sum = i.summary ? ` :: ${i.summary}` : '';
      process.stdout.write(`${i.id} [unconfirmed] state=${i.state} age_days=${i.age_days} class=${i.class} asked_to=${i.asked_to}${sum}\n`);
    }
  }
  process.exit(0);
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
