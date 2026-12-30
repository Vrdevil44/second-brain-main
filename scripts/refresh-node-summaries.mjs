#!/usr/bin/env node
// refresh-node-summaries.mjs — NODE CONTENT lane (Phase 1): splice drafted
// summary blocks into stale knowledge pages, verify, and commit (SYNC.md §9).
// Zero dependencies. Importable without side effects.
//
//   node scripts/refresh-node-summaries.mjs --from-drafts DIR [--pages id1,id2]
//        [--limit N] [--root DIR] [--date YYYY-MM-DD] [--dry-run]

import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  extractBlock, computeStamp, factLinesOf, parseFactLine, loadFactMap,
  listStale, verifyBlock, wholeFileGuard,
} from './node-summary-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const lf = (t) => String(t).replace(/\r\n/g, '\n');

export function spliceBlock(pageText, innerBlock, { today, factLineById }) {
  let t = lf(pageText);
  // 1. bump frontmatter updated first (inside the frontmatter only)
  const fm = t.match(/^---\n([\s\S]*?)\n---/);
  if (fm) {
    const bumped = fm[0].replace(/^updated:.*$/m, `updated: ${today}`);
    t = bumped + t.slice(fm[0].length);
  }
  // 2. marker + block
  const active = factLinesOf(t).filter((l) => parseFactLine(l).status === 'active').length;
  const stamp = computeStamp(t, factLineById || new Map());
  const marker = `<!-- node-summary v1 facts=${active} stamp=${stamp} refreshed=${today} -->`;
  const block = `${marker}\n${innerBlock.trim()}\n<!-- /node-summary -->`;

  let out;
  const existing = extractBlock(t);
  if (existing && !existing.error) {
    // 3. replace in place
    const lines = t.split('\n');
    lines.splice(existing.startIdx, existing.endIdx - existing.startIdx + 1, ...block.split('\n'));
    out = lines.join('\n');
  } else {
    // 4. insert
    const lines = t.split('\n');
    const factIdx = lines.findIndex((l) => /^\[F-\d+\]/.test(l.trim()));
    const headIdx = lines.findIndex((l, i) => /^## Facts\s*$/.test(l) && (factIdx < 0 || i < factIdx));
    const pos = headIdx >= 0 ? headIdx : factIdx >= 0 ? factIdx : lines.length;
    const trimEnd = (a) => { const r = [...a]; while (r.length && !r[r.length - 1].trim()) r.pop(); return r; };
    const trimStart = (a) => { const r = [...a]; while (r.length && !r[0].trim()) r.shift(); return r; };
    const head = trimEnd(lines.slice(0, pos));
    let tail = trimStart(lines.slice(pos));
    if (factIdx >= 0 && headIdx < 0) tail = ['## Facts', '', ...tail];
    const parts = [head.join('\n'), block];
    if (tail.length) parts.push(tail.join('\n'));
    out = parts.join('\n\n');
  }
  return out.replace(/\n*$/, '\n');
}

export function isMergeActive(root) {
  let raw;
  try { raw = readFileSync(join(root, '.brain', 'merge.lock'), 'utf8'); } catch { return false; }
  const m = raw.match(/\d+/);
  if (!m) return false;
  try { process.kill(Number(m[0]), 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout || '').trim()}`);
}

function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const drafts = opt('--from-drafts');
  if (!drafts) { console.error('usage: node scripts/refresh-node-summaries.mjs --from-drafts DIR [--pages id1,id2] [--limit N] [--root DIR] [--date YYYY-MM-DD] [--dry-run]'); return 2; }
  const root = resolve(opt('--root') || REPO);
  const dry = argv.includes('--dry-run');
  const today = opt('--date') || new Date().toISOString().slice(0, 10);
  const limit = opt('--limit') !== undefined ? Number(opt('--limit')) : Infinity;
  const only = opt('--pages') ? new Set(opt('--pages').split(',').map((s) => s.trim()).filter(Boolean)) : null;

  if (isMergeActive(root)) { console.error('merge in progress (.brain/merge.lock holds a live pid); refusing to refresh'); return 2; }

  const map = loadFactMap(root);
  let stale = listStale(root);
  if (only) stale = stale.filter((s) => only.has(s.id));
  const report = { refreshed: [], failed: [], skipped: [] };
  const touched = [];
  for (const s of stale) {
    if (report.refreshed.length >= limit) break;
    const draft = join(resolve(drafts), `${s.id}.block.md`);
    if (!existsSync(draft)) { report.skipped.push(s.id); continue; }
    const file = join(root, s.page);
    const before = lf(readFileSync(file, 'utf8'));
    const after = spliceBlock(before, readFileSync(draft, 'utf8'), { today, factLineById: map });
    const problems = [...verifyBlock(after, map), ...wholeFileGuard(before, after)];
    if (problems.length) { report.failed.push({ id: s.id, problems }); continue; }
    if (!dry) { writeFileSync(file, after); touched.push(s.page); }
    report.refreshed.push(s.id);
  }
  console.log(JSON.stringify(report, null, 2));
  if (touched.length) {
    try {
      // INDEX regen rides the same pass (landing hygiene, owed since the
      // Phase 1 receipt): a refresh changes indexed pages, so INDEX.md is
      // regenerated here and lands in the same commit — otherwise doctor's
      // index-stale error fails the tree on the next check.
      const idx = spawnSync(process.execPath, [join(HERE, 'build-index.mjs')], { cwd: root, encoding: 'utf8' });
      if (idx.status !== 0) { console.error('build-index failed: ' + String(idx.stderr || idx.stdout || '')); return 1; }
      git(root, ['add', '--', ...touched, 'INDEX.md']);
      git(root, ['commit', '-m', `node summaries: refresh ${report.refreshed.join(',')}`]);
      git(root, ['push', 'origin', 'HEAD']);
    } catch (e) { console.error(e.message); return 1; }
  }
  return 0;
}

const invokedPath = (() => { try { return pathToFileURL(realpathSync(process.argv[1] || '')).href; } catch { return ''; } })();
if (import.meta.url === invokedPath) process.exitCode = main(process.argv.slice(2));
