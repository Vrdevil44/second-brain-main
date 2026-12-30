#!/usr/bin/env node
// propose-dormant — lists dormant candidates per LIFECYCLE.md. PROPOSALS ONLY; never compresses anything.
// Candidate reasons:
//   stale      — the fact's valid: window ended before today
//   untouched  — recorded 180+ days ago and no git commit has touched the line since
//                (last touch = `git log -S "[F-XXXX]"`; falls back to recorded: when the fact is uncommitted)
//   refined    — another fact points at it with → REFINES (it has a sharper successor)
// Only status:active facts are considered; superseded facts are already out of the live set.
// Zero dependencies (node builtins + git CLI). Exit 0 always; prints "no dormant candidates" when clean.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, sep, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const TODAY = new Date().toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const CUTOFF = addDays(TODAY, -180); // untouched 180+ days
const P = (...a) => join(ROOT, ...a);
const REL_SEG_RE = /→\s*([A-Z][A-Z0-9-]*)\s*\[F-(\d{4,})\]/g;

function walk(dir) {
  let out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names.sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out;
}

// Last commit date that touched each "[F-XXXX]" under knowledge/, from ONE git
// pass (newest-first patch stream; first sighting of an id wins). The old
// per-fact `git log -S` ran ~1.1s per fact x ~987 active facts (~18 min) and
// read as a hang. A commit whose diff mentions the id counts as a touch.
function lastTouches() {
  const out = new Map();
  let log;
  try {
    log = execFileSync('git', ['log', '--format=COMMIT %ci', '-p', '--', 'knowledge/'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return out; }
  let date = null;
  for (const line of log.split('\n')) {
    if (line.startsWith('COMMIT ')) { date = line.slice(7, 17); continue; }
    if (!date) continue;
    const hits = line.match(/\[(F-\d{4,})\]/g);
    if (!hits) continue;
    for (const hit of hits) {
      const id = hit.slice(1, -1);
      if (!out.has(id)) out.set(id, date);
    }
  }
  return out;
}

function facts() {
  const list = [];
  for (const p of walk(P('knowledge')).filter((f) => f.endsWith('.md'))) {
    const rel = relative(ROOT, p).split(sep).join('/');
    for (const line of readFileSync(p, 'utf8').replace(/\r\n/g, '\n').split('\n')) {
      const m = line.match(/^\[(F-\d{4,})\] (.*)$/);
      if (!m) continue;
      const rest = m[2];
      const p1 = rest.indexOf('|'), p2 = rest.lastIndexOf('|');
      if (p1 < 0 || p1 === p2) continue;
      const prefix = rest.slice(0, p1), text = rest.slice(p1 + 1, p2);
      if (!/\bstatus:active\b/.test(prefix)) continue;
      const recorded = (prefix.match(/recorded:(\S+)/) || [])[1] || null;
      const valid = (prefix.match(/valid:(\S+)/) || [])[1] || null;
      const refines = [];
      REL_SEG_RE.lastIndex = 0;
      let rm;
      while ((rm = REL_SEG_RE.exec(text))) if (rm[1] === 'REFINES') refines.push(`F-${rm[2]}`);
      list.push({ id: m[1], file: rel, recorded, valid, refines });
    }
  }
  return list;
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`propose-dormant — list dormant candidates per LIFECYCLE.md (proposals only, never compresses)

Usage: BRAIN_ROOT=. node scripts/propose-dormant.mjs [--help]
Reasons: stale (valid: window ended) · untouched (recorded 180+ days ago, no git
touch since) · refined (target of an incoming → REFINES link). Review each
candidate by hand before any compression run; nothing is compressed silently.`);
    return;
  }
  const all = facts();
  const refinedTargets = new Map(); // target id -> [refiner ids]
  for (const f of all) for (const t of f.refines) {
    if (!refinedTargets.has(t)) refinedTargets.set(t, []);
    refinedTargets.get(t).push(f.id);
  }
  const candidates = [];
  const touches = lastTouches();
  for (const f of all) {
    const reasons = [];
    if (f.valid && f.valid !== 'none') {
      const vm = f.valid.match(/^(?:\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2}|none)$/);
      if (vm && vm[1] !== 'none' && vm[1] < TODAY) reasons.push(`stale: valid window ended ${vm[1]}`);
    }
    const touch = touches.get(f.id) || f.recorded;
    if (touch && touch < CUTOFF) reasons.push(`untouched since ${touch} (180+ days)`);
    if (refinedTargets.has(f.id)) reasons.push(`superseded by REFINES from ${refinedTargets.get(f.id).join(', ')}`);
    if (reasons.length) candidates.push({ ...f, reasons });
  }
  if (!candidates.length) { console.log('no dormant candidates.'); return; }
  console.log(`dormant candidates — proposals only, nothing compressed (${TODAY}):`);
  for (const c of candidates)
    console.log(`- \`${c.id}\` — ${c.reasons.join('; ')} · ${c.file}`);
  console.log(`${candidates.length} candidate(s). Review each by hand before any compression run (LIFECYCLE.md rule 6).`);
}

main(process.argv.slice(2));
