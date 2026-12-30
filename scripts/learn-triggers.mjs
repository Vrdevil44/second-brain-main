#!/usr/bin/env node
// learn-triggers.mjs — P6-T3 learning triggers (mechanical half). Zero dependencies.
//
// SCANS knowledge/ and APPENDS to .brain/ only. Never writes to knowledge/,
// inbox/, or portal/. Always exits 0 — a scanner, not a gate.
//
//   node scripts/learn-triggers.mjs [--now=YYYY-MM-DD] [--dry-run] [--help]
//
// Triggers:
//   1. lowconf->questions : active conf:inferred facts become question
//      candidates in .brain/question-backlog.md (P5 builds the engine; this
//      is detection + backlog only).
//   3. confidence-decay   : active conf:inferred|observed facts recorded >90d
//      ago get flagged, 3 per run (oldest-first, rotation via
//      .brain/decay-flagged.json), into .brain/tick-log/YYYY-MM-DD.md.
//   5. park-reflection    : when >=10 new facts merged since the last
//      reflection (.brain/last-reflection.json), write a structured
//      synthesis note to .brain/tick-log/.
//
// stdout: JSON summary of what each trigger did.

import { readFileSync, readdirSync, statSync, mkdirSync, appendFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAIN = join(ROOT, '.brain');
const TICKLOG = join(BRAIN, 'tick-log');

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`learn-triggers.mjs — P6-T3 learning triggers (mechanical half)\n\nUsage: node scripts/learn-triggers.mjs [--now=YYYY-MM-DD] [--dry-run]\n\n  1. lowconf->questions : inferred facts -> .brain/question-backlog.md\n  3. confidence-decay   : 90d+ un-reobserved facts -> tick log (3/run)\n  5. park-reflection    : >=10 new facts since last reflection -> synthesis note\n\nWrites only to .brain/. Never touches knowledge/, inbox/, portal/.\n`);
  process.exit(0);
}
const dryRun = args.includes('--dry-run');
const nowArg = args.find((a) => a.startsWith('--now='))?.slice(6);
const NOW = nowArg ? new Date(nowArg + 'T12:00:00Z') : new Date();
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const TODAY = isoDay(NOW);
const dayNum = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
const rel = (p) => relative(ROOT, p);

function* mdFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* mdFiles(p);
    else if (name.endsWith('.md')) yield p;
  }
}

// Minimal fact-line parse: [F-NNNN] recorded:D valid:A..B status:S | text | ... conf:C ... key:K ...
const FACT_RE = /^\[(F-\d+)\]\s+recorded:(\S+)\s+valid:\S*?\.\.\S*\s+status:(\S+)\s+\|\s*(.*?)\s*\|\s*(.*)$/;
function parseFact(line) {
  const m = line.match(FACT_RE);
  if (!m) return null;
  const prov = m[5];
  const conf = (prov.match(/\bconf:(stated|observed|inferred)\b/) || [])[1] || null;
  const key = (prov.match(/\bkey:([A-Za-z0-9][\w.-]*)/) || [])[1] || null;
  return { id: m[1], recorded: m[2], status: m[3], text: m[4], conf, key };
}

function scanFacts() {
  const dir = join(ROOT, 'knowledge');
  const out = [];
  if (!existsSync(dir)) return out;
  for (const f of mdFiles(dir)) {
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      const fact = parseFact(line);
      if (fact && fact.status === 'active') out.push({ ...fact, page: rel(f) });
    }
  }
  return out;
}

function appendTickLog(section, lines) {
  if (dryRun) return;
  mkdirSync(TICKLOG, { recursive: true });
  appendFileSync(join(TICKLOG, `${TODAY}.md`),
    `\n### ${section} (${TODAY})\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
}

// ---------- trigger 1: lowconf -> question backlog ----------
const BACKLOG = join(BRAIN, 'question-backlog.md');
const LOWCONF_PER_RUN = 5;

function backlogIds() {
  if (!existsSync(BACKLOG)) return new Set();
  const ids = new Set();
  for (const m of readFileSync(BACKLOG, 'utf8').matchAll(/\b(F-\d{4,})\b/g)) ids.add(m[1]);
  return ids;
}

function triggerLowConf(facts) {
  const seen = backlogIds();
  // Weakest first: inferred, oldest recorded. Skip already-queued.
  const cands = facts
    .filter((f) => f.conf === 'inferred' && !seen.has(f.id))
    .sort((a, b) => a.recorded.localeCompare(b.recorded))
    .slice(0, LOWCONF_PER_RUN);
  const lines = cands.map((f) =>
    `- [ ] ${f.id} (recorded ${f.recorded}, \`${f.page}\`, key:${f.key || '?'}) — Is it still true that "${f.text.slice(0, 90)}${f.text.length > 90 ? '…' : ''}"?`);
  if (lines.length && !dryRun) {
    const head = existsSync(BACKLOG) ? '' :
      `# Question backlog\n\n> P6-T3 trigger 1 (mechanical): low-confidence facts awaiting re-observation.\n> P5 owns the question engine; this file is detection + backlog only.\n> Check a box when the question is answered and the fact is re-observed or retired.\n\n`;
    appendFileSync(BACKLOG, head + `\n## ${TODAY}\n\n${lines.join('\n')}\n`);
  }
  return { queued: cands.map((f) => f.id) };
}

// ---------- trigger 3: 90-day confidence decay ----------
const DECAY_DAYS = 90;
const DECAY_PER_RUN = 3;
const DECAY_SEEN = join(BRAIN, 'decay-flagged.json');

function loadSeen() {
  try { return new Set(JSON.parse(readFileSync(DECAY_SEEN, 'utf8'))); }
  catch { return new Set(); }
}

function triggerDecay(facts) {
  const seen = loadSeen();
  const cutoff = dayNum(TODAY) - DECAY_DAYS;
  const cands = facts
    .filter((f) => (f.conf === 'inferred' || f.conf === 'observed')
      && /^\d{4}-\d{2}-\d{2}$/.test(f.recorded)
      && dayNum(f.recorded) <= cutoff
      && !seen.has(f.id))
    .sort((a, b) => a.recorded.localeCompare(b.recorded) || a.id.localeCompare(b.id));
  let picked = cands.slice(0, DECAY_PER_RUN);
  if (!picked.length && cands.length === 0 && facts.length) {
    // Everyone has been flagged at least once: rotate (the earliest flags are now oldest).
    seen.clear();
    picked = facts
      .filter((f) => (f.conf === 'inferred' || f.conf === 'observed')
        && /^\d{4}-\d{2}-\d{2}$/.test(f.recorded)
        && dayNum(f.recorded) <= cutoff)
      .sort((a, b) => a.recorded.localeCompare(b.recorded) || a.id.localeCompare(b.id))
      .slice(0, DECAY_PER_RUN);
  }
  const lines = picked.map((f) =>
    `${f.id} conf:${f.conf} recorded ${f.recorded} (${dayNum(TODAY) - dayNum(f.recorded)}d ago) \`${f.page}\` — "${f.text.slice(0, 80)}${f.text.length > 80 ? '…' : ''}" — re-observe, re-confirm, or retire via proposal`);
  if (picked.length) {
    appendTickLog('Confidence decay flags (90d un-reobserved)', lines);
    if (!dryRun) {
      for (const f of picked) seen.add(f.id);
      writeFileSync(DECAY_SEEN, JSON.stringify([...seen].sort(), null, 1) + '\n');
    }
  }
  return { flagged: picked.map((f) => f.id) };
}

// ---------- trigger 5: park reflection synthesis ----------
const REFLECT_EVERY = 10;
const REFLECT_STATE = join(BRAIN, 'last-reflection.json');

function readNextId() {
  try {
    const m = readFileSync(join(BRAIN, 'next-id'), 'utf8').trim().match(/^F-(\d{4,})$/);
    return m ? Number(m[1]) : null;
  } catch { return null; }
}

function triggerReflection(facts) {
  const nextId = readNextId();
  let state = {};
  try { state = JSON.parse(readFileSync(REFLECT_STATE, 'utf8')); } catch { /* first run */ }
  const since = state.next_id ?? nextId;
  const newCount = nextId !== null && since !== null ? nextId - since : 0;
  if (newCount < REFLECT_EVERY) return { new_since_last: newCount, threshold: REFLECT_EVERY, wrote: false };
  // Structured synthesis: the new facts, grouped by page, with confidence mix.
  const fresh = facts.filter((f) => {
    const n = Number(f.id.slice(2));
    return n >= since && n < nextId;
  });
  const byPage = new Map();
  for (const f of fresh) byPage.set(f.page, [...(byPage.get(f.page) || []), f]);
  const confMix = {};
  for (const f of fresh) confMix[f.conf || '?'] = (confMix[f.conf || '?'] || 0) + 1;
  const lines = [
    `${newCount} new facts since last reflection (F-${String(since).padStart(4, '0')}..F-${String(nextId - 1).padStart(4, '0')}).`,
    `Confidence mix: ${Object.entries(confMix).map(([k, v]) => `${k}:${v}`).join(', ') || '—'}.`,
    ...[...byPage.entries()].map(([page, fs]) =>
      `\`${page}\` (${fs.length}): ${fs.map((f) => f.id).join(', ')}`),
    `Note: mechanical synthesis only — themes, contradictions and promotions are for the model step / Max review.`,
  ];
  appendTickLog(`Park reflection synthesis (${newCount} new facts)`, lines);
  if (!dryRun) writeFileSync(REFLECT_STATE, JSON.stringify({ at: new Date().toISOString(), next_id: nextId, new_facts: newCount }, null, 1) + '\n');
  return { new_since_last: newCount, threshold: REFLECT_EVERY, wrote: true, facts: fresh.map((f) => f.id) };
}

// ---------- main ----------
function main() {
  const facts = scanFacts();
  const out = {
    generated_at: NOW.toISOString(),
    dry_run: dryRun,
    facts_scanned: facts.length,
    lowconf_questions: triggerLowConf(facts),
    confidence_decay: triggerDecay(facts),
    park_reflection: triggerReflection(facts),
  };
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

try { main(); } catch (e) {
  process.stdout.write(JSON.stringify({ error: e.message }) + '\n');
}
process.exitCode = 0;
