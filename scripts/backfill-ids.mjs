#!/usr/bin/env node
// backfill-ids.mjs — A1: give fact-shaped lines without an [F-NNNN] ID the next counter ID.
// Zero dependencies. Honors BRAIN_ROOT. Dry-run by default; --write applies.
//
//   node scripts/backfill-ids.mjs [--write] [--help]
//
// Output contract (pinned by tests):
//   ASSIGN <relpath>:<line> -> F-NNNN        one per numbered record
//   ASSIGN-TAIL <relpath>:<line> -> F-NNNN   numbered AND given a minimal tail (see TAIL_FIXES)
//   SKIP-SPAM <relpath>:<line>               building-spam, left for the hygiene slice
//   SKIP-DASH <relpath>:<line>               dash-prefixed head, never parsed as a fact
//   assigned N
//
// Edits are prefix-only (plus the declared tail for the two tail-less lines);
// CRLF and a missing trailing newline are preserved byte-for-byte.
// brain.mjs doctor imports findUnnumberedFacts + isSpamLine from here.

import { readFileSync, writeFileSync, renameSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FACT_HEAD = /^(?:- )?recorded:\d{4}-\d{2}-\d{2} valid:/;
const SPAM_RE = /hillside|visitor parking|strata|building management|smoking notice/i;
const HAS_TAIL = /\|\s*src:/;

// The two audited tail-less lines (REVIEW FOLD #3). Nothing else gets a tail.
const TAIL_FIXES = [
  { match: /^recorded:2026-10-16 .*\| WHERE IT FITS/, key: 'where-it-fits' },
  { match: /^recorded:2026-10-16 .*\| WHAT'S MISSING/, key: 'whats-missing' },
];

export const isSpamLine = (text) => SPAM_RE.test(text);

// Content-based detector shared with doctor. Returns 1-based lines; text has any trailing \r removed.
export function findUnnumberedFacts(content) {
  const out = [];
  content.split('\n').forEach((raw, i) => {
    const text = raw.replace(/\r$/, '');
    if (FACT_HEAD.test(text)) out.push({ line: i + 1, text });
  });
  return out;
}

// A non-blank, indented, non-list line directly under a fact head is a continuation of that record.
function findContinuations(content) {
  const lines = content.split('\n').map((l) => l.replace(/\r$/, ''));
  const bad = [];
  for (const f of findUnnumberedFacts(content)) {
    const next = lines[f.line];
    if (next !== undefined && /^\s+\S/.test(next) && !/^\s*([-*>]|\d+\.)\s/.test(next) && !FACT_HEAD.test(next.trim())) bad.push(f.line + 1);
  }
  return bad;
}

function tailFor(text, relPath) {
  const fix = TAIL_FIXES.find((t) => t.match.test(text));
  if (!fix || HAS_TAIL.test(text)) return null;
  const conf = /\binference\b/i.test(text) ? 'inferred' : 'observed';
  return ` | src:muse conf:${conf} key:${fix.key} ev:${relPath}`;
}

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('usage: node scripts/backfill-ids.mjs [--write]\nDry-run by default. Numbers fact-shaped lines lacking [F-NNNN] from .brain/next-id.');
    return 0;
  }
  const write = argv.includes('--write');
  const root = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const counterFile = join(root, '.brain', 'next-id');
  const m = existsSync(counterFile) && readFileSync(counterFile, 'utf8').trim().match(/^F-(\d{4,})$/);
  if (!m) { console.error('backfill-ids: .brain/next-id missing or malformed (want F-NNNN)'); return 1; }
  let next = Number(m[1]);
  const fid = (n) => `F-${String(n).padStart(4, '0')}`;

  const plans = []; const report = []; const stops = [];
  for (const abs of walk(join(root, 'knowledge'))) {
    const rel = relative(root, abs).split(sep).join('/');
    const shown = relative(join(root, 'knowledge'), abs).split(sep).join('/');
    const content = readFileSync(abs, 'utf8');
    const found = findUnnumberedFacts(content);
    if (!found.length) continue;
    for (const l of findContinuations(content)) stops.push(`${shown}:${l}`);
    const lines = content.split('\n');
    let changed = false;
    for (const f of found) {
      if (isSpamLine(f.text)) { report.push(`SKIP-SPAM ${shown}:${f.line}`); continue; }
      if (f.text.startsWith('- ')) { report.push(`SKIP-DASH ${shown}:${f.line}`); continue; }
      const id = fid(next++);
      const tail = tailFor(f.text, rel);
      const cr = lines[f.line - 1].endsWith('\r') ? '\r' : '';
      const body = cr ? lines[f.line - 1].slice(0, -1) : lines[f.line - 1];
      lines[f.line - 1] = `[${id}] ${body}${tail || ''}${cr}`;
      changed = true;
      report.push(`${tail ? 'ASSIGN-TAIL' : 'ASSIGN'} ${shown}:${f.line} -> ${id}`);
    }
    if (changed) plans.push({ abs, text: lines.join('\n') });
  }

  if (stops.length) {
    console.error(`backfill-ids: STOP — continuation line(s) under a fact head, one record may span lines (Max decides): ${stops.join(', ')}`);
    return 2;
  }
  for (const r of report) console.log(r);
  const assigned = report.filter((r) => r.startsWith('ASSIGN')).length;
  console.log(`assigned ${assigned}`);
  if (write && assigned) {
    for (const p of plans) writeFileSync(p.abs, p.text);
    const tmp = counterFile + '.tmp';
    writeFileSync(tmp, fid(next) + '\n');
    renameSync(tmp, counterFile);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main();
