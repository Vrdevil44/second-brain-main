#!/usr/bin/env node
// tick.mjs — consciousness-loop scanner (P4-T3). Zero dependencies.
//
// SCANS and REPORTS. Never writes to knowledge/, inbox/ or portal/; the only
// file it touches is its own log, .brain/tick-log/YYYY-MM-DD.md (append).
// Always exits 0 — a scanner, not a gate.
//
// P6-T3 additions:
//   - Reflexion: reads yesterday's "### Self-critique" first, appends today's.
//   - 30-day rotation: prunes tick-log files older than 30 days.
//
//   node scripts/tick.mjs [--now=YYYY-MM-DD[THH:MM]] [--no-log]
//
// stdout: {nudges, contradictions, stale, orphans, inbox_backlog, prev_critique, critique, generated_at}

import { readFileSync, readdirSync, statSync, mkdirSync, appendFileSync, existsSync, unlinkSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NUDGE_HOURS = 48;
const INBOX_STALE_HOURS = 24;
const CONFLICT_TYPES = new Set(['CONTRADICTS', 'CHALLENGES']);
// Working-set sections whose past-dated bullets are already resolved/automated.
const QUIET_SECTIONS = /^(filed|background)/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const args = process.argv.slice(2);
const nowArg = args.find((a) => a.startsWith('--now='))?.slice(6);
const NOW = nowArg ? new Date(nowArg) : new Date();
const writeLog = !args.includes('--no-log');

const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const TODAY = isoDay(NOW);
const dayNum = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000);
const rel = (p) => relative(ROOT, p);

// ---------- 1. nudges: dated bullets in the working set ----------

// Dates in one bullet: ISO (2026-10-14) or "Oct 14" / "Mon Oct 12" / "Oct 16–17".
// Year-less dates take the current year, rolled forward if >180 days past.
function datesIn(text) {
  const out = [];
  for (const m of text.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)) out.push(m[1]);
  const re = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:\s*[–-]\s*(\d{1,2}))?\b/g;
  for (const m of text.matchAll(re)) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    for (const d of [m[2], m[3]].filter(Boolean)) {
      let y = NOW.getFullYear();
      let iso = `${y}-${pad(mo + 1)}-${pad(Number(d))}`;
      if (dayNum(TODAY) - dayNum(iso) > 180) iso = `${y + 1}-${pad(mo + 1)}-${pad(Number(d))}`;
      if (!Number.isNaN(Date.parse(iso))) out.push(iso);
    }
  }
  return [...new Set(out)];
}

function scanNudges() {
  const file = join(ROOT, '.brain/working-set.md');
  if (!existsSync(file)) return [];
  const bullets = [];
  let section = '';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) { section = h[1]; continue; }
    if (/^\s*[-*]\s+/.test(line)) bullets.push({ section, text: line.replace(/^\s*[-*]\s+/, '').trim() });
    else if (/^\s+\S/.test(line) && bullets.length) bullets.at(-1).text += ' ' + line.trim(); // wrapped continuation
  }
  const nudges = [];
  for (const b of bullets) {
    for (const date of datesIn(b.text)) {
      const days = dayNum(date) - dayNum(TODAY);
      const hoursAway = days * 24;
      let kind = null;
      if (days < 0) kind = QUIET_SECTIONS.test(b.section) ? null : 'overdue';
      else if (hoursAway <= NUDGE_HOURS) kind = 'upcoming';
      if (kind) nudges.push({ kind, date, days_away: days, section: b.section, text: b.text });
    }
  }
  return nudges.sort((a, b) => a.date.localeCompare(b.date));
}

// ---------- fact lines in knowledge/ ----------

function* mdFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* mdFiles(p);
    else if (name.endsWith('.md')) yield p;
  }
}

const FACT_RE = /^\[(F-\d+)\]\s+recorded:(\S+)\s+valid:(\S*?)\.\.(\S*)\s+status:(\S+)/;

function scanStale() {
  const dir = join(ROOT, 'knowledge');
  if (!existsSync(dir)) return [];
  const seen = new Set();
  const stale = [];
  for (const f of mdFiles(dir)) {
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      const m = line.match(FACT_RE);
      if (!m) continue;
      const [, id, , from, until, status] = m;
      if (status !== 'active' || !/^\d{4}-\d{2}-\d{2}$/.test(until) || until >= TODAY) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      const text = line.split('|')[1]?.trim() ?? '';
      stale.push({ id, valid_from: from, valid_until: until, days_past: dayNum(TODAY) - dayNum(until), file: rel(f), text });
    }
  }
  return stale.sort((a, b) => a.valid_until.localeCompare(b.valid_until));
}

// ---------- graph: contradictions + orphans ----------

function scanGraph() {
  const file = join(ROOT, 'portal/graph.json');
  if (!existsSync(file)) return { contradictions: [], orphans: [] };
  const g = JSON.parse(readFileSync(file, 'utf8'));
  const nodes = g.nodes ?? [];
  const edges = g.edges ?? g.links ?? [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const brief = (id) => {
    const n = byId.get(id);
    return { id, label: n?.label ?? null, status: n?.status ?? null, date: n?.date ?? null };
  };
  const contradictions = edges
    .filter((e) => CONFLICT_TYPES.has(e.type ?? e.rel))
    .map((e) => ({ type: e.type ?? e.rel, a: brief(e.source), b: brief(e.target) }));
  const connected = new Set();
  for (const e of edges) { connected.add(e.source); connected.add(e.target); }
  const orphans = nodes
    .filter((n) => !connected.has(n.id))
    .map((n) => ({ id: n.id, label: n.label, domain: n.domain, status: n.status, date: n.date }));
  return { contradictions, orphans };
}

// ---------- inbox backlog ----------

function scanInbox() {
  const dir = join(ROOT, 'inbox');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (!st.isFile()) continue; // processed/ and rejected/ are already handled
    const ageH = (NOW - st.mtime) / 3600000;
    if (ageH > INBOX_STALE_HOURS) out.push({ file: rel(p), age_hours: Math.round(ageH), modified: st.mtime.toISOString() });
  }
  return out.sort((a, b) => b.age_hours - a.age_hours);
}

// ---------- P6-T3.4: reflexion self-critique ----------
// Each tick reads the previous day's "### Self-critique" section first, so
// yesterday's observations inform today's scan. The critique itself is
// mechanical: deltas vs yesterday's section counts + what looks noisy.

function prevDayCritique() {
  const y = new Date(NOW.getTime() - 86400000);
  const f = join(ROOT, '.brain/tick-log', `${isoDay(y)}.md`);
  if (!existsSync(f)) return null;
  const text = readFileSync(f, 'utf8');
  const m = text.match(/^### Self-critique[^\n]*\n([\s\S]*)/m);
  if (!m) return null;
  const body = m[1].split(/\n### /)[0]; // stop at any later section (critique is last, so usually all of it)
  return body.trim().split('\n').map((l) => l.replace(/^-\s*/, '').trim()).filter(Boolean);
}

function yesterdayCounts() {
  const y = new Date(NOW.getTime() - 86400000);
  const f = join(ROOT, '.brain/tick-log', `${isoDay(y)}.md`);
  const counts = {};
  if (!existsSync(f)) return counts;
  for (const m of readFileSync(f, 'utf8').matchAll(/^### (.+?) \((\d+)\)/gm)) counts[m[1]] = Number(m[2]);
  return counts;
}

function sectionCounts(r) {
  return {
    'Nudges': r.nudges.length,
    'Contradictions / challenges': r.contradictions.length,
    'Stale (valid range ended, still active)': r.stale.length,
    'Orphans (no edges)': r.orphans.length,
    [`Inbox backlog (>${INBOX_STALE_HOURS}h unmerged)`]: r.inbox_backlog.length,
  };
}

function selfCritique(r) {
  const L = [];
  const prev = yesterdayCounts();
  const cur = sectionCounts(r);
  const deltas = [];
  for (const [k, v] of Object.entries(cur)) {
    if (k in prev && prev[k] !== v) deltas.push(`${k}: ${prev[k]} -> ${v}`);
  }
  L.push(deltas.length ? `Movement since yesterday — ${deltas.join('; ')}.` : 'No section movement since yesterday.');
  const noisy = [];
  if (r.orphans.length > 10) noisy.push(`${r.orphans.length} orphans (graph may need a rewire pass)`);
  if (r.stale.length > 5) noisy.push(`${r.stale.length} stale facts awaiting re-observation`);
  if (r.inbox_backlog.length > 3) noisy.push(`${r.inbox_backlog.length} stale inbox files (consolidate falling behind)`);
  L.push(noisy.length ? `Noisy: ${noisy.join('; ')}.` : 'Noise levels normal.');
  const missed = [];
  if (r.contradictions.length) missed.push(`${r.contradictions.length} open contradiction(s) still unresolved`);
  if (r.stale.length && !deltas.some((d) => d.startsWith('Stale'))) missed.push('stale set unchanged — nothing re-observed');
  L.push(missed.length ? `Possibly missed: ${missed.join('; ')}.` : 'Nothing obviously missed.');
  return L;
}

// ---------- P6-T3.7: 30-day rotation of tick-log ----------
function rotateTickLog() {
  if (!writeLog) return 0;
  const dir = join(ROOT, '.brain/tick-log');
  if (!existsSync(dir)) return 0;
  const cutoff = dayNum(TODAY) - 30;
  let pruned = 0;
  for (const name of readdirSync(dir)) {
    const m = name.match(/^(\d{4}-\d{2}-\d{2})\.md$/);
    if (!m || dayNum(m[1]) >= cutoff) continue;
    try { unlinkSync(join(dir, name)); pruned++; } catch { /* keep going */ }
  }
  return pruned;
}

const clip = (s, n = 110) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function renderLog(r) {
  const L = [`## Tick ${r.generated_at}`, ''];
  if (r.prev_critique && r.prev_critique.length) {
    L.push(`Yesterday's self-critique (read first):`, ...r.prev_critique.map((c) => `> ${c}`), '');
  }
  const sec = (title, items, fmt) => {
    L.push(`### ${title} (${items.length})`);
    L.push(...(items.length ? items.map((i) => `- ${fmt(i)}`) : ['- none']), '');
  };
  sec('Nudges', r.nudges, (n) => `**${n.kind}** ${n.date} (${n.days_away}d) [${n.section}] ${clip(n.text)}`);
  sec('Contradictions / challenges', r.contradictions, (c) =>
    `${c.type}: ${c.a.id} ↔ ${c.b.id} — "${clip(c.a.label ?? '', 60)}" vs "${clip(c.b.label ?? '', 60)}"`);
  sec('Stale (valid range ended, still active)', r.stale, (s) =>
    `${s.id} ended ${s.valid_until} (${s.days_past}d ago) ${s.file} — ${clip(s.text, 80)}`);
  sec('Orphans (no edges)', r.orphans, (o) => `${o.id} [${o.status}] ${clip(o.label ?? '', 90)}`);
  sec(`Inbox backlog (>${INBOX_STALE_HOURS}h unmerged)`, r.inbox_backlog, (i) => `${i.file} (${i.age_hours}h)`);
  if (r.errors.length) sec('Scanner errors', r.errors, (e) => e);
  L.push(`### Self-critique (P6-T3 reflexion — read by tomorrow's tick)`, ...r.critique.map((c) => `- ${c}`), '');
  return L.join('\n') + '\n';
}

function main() {
  const errors = [];
  const guard = (name, fn, fallback) => {
    try { return fn(); } catch (e) { errors.push(`${name}: ${e.message}`); return fallback; }
  };
  const nudges = guard('nudges', scanNudges, []);
  const stale = guard('stale', scanStale, []);
  const { contradictions, orphans } = guard('graph', scanGraph, { contradictions: [], orphans: [] });
  const inbox_backlog = guard('inbox', scanInbox, []);
  const prev_critique = guard('reflexion-read', prevDayCritique, null);
  const report = { nudges, contradictions, stale, orphans, inbox_backlog, generated_at: NOW.toISOString(), prev_critique };
  if (errors.length) report.errors = errors;
  report.critique = selfCritique({ ...report, errors: report.errors ?? [] });
  const pruned = guard('rotate', rotateTickLog, 0);
  if (pruned) report.ticklog_pruned_30d = pruned;

  if (writeLog) {
    try {
      const dir = join(ROOT, '.brain/tick-log');
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `${TODAY}.md`), renderLog({ ...report, errors }) + '\n');
    } catch (e) {
      report.errors = [...(report.errors ?? []), `log: ${e.message}`];
    }
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}

try {
  main();
} catch (e) {
  process.stdout.write(JSON.stringify({ nudges: [], contradictions: [], stale: [], orphans: [], inbox_backlog: [], prev_critique: null, critique: [], generated_at: new Date().toISOString(), errors: [e.message] }) + '\n');
}
process.exitCode = 0;
