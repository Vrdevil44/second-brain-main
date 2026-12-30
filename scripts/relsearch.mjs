#!/usr/bin/env node
// relsearch — search the brain BY RELATION (companion to search.mjs text search).
// Relations live inline:  [F-0201] ... text ... → CAUSED-BY [F-0046] | src:...
// This tool walks the whole project (knowledge/*, always fresh — no index)
// and answers relation questions directly.
//
// Usage:
//   node scripts/relsearch.mjs --type CONTRADICTS            # every contradiction, both sides shown
//   node scripts/relsearch.mjs --type CONTRADICTS --json      # machine-readable
//   node scripts/relsearch.mjs --fact F-0201                 # everything wired to F-0201 (in + out)
//   node scripts/relsearch.mjs --between F-0001 F-0046       # relations between two facts
//   node scripts/relsearch.mjs --types                       # census: all 14 types with counts
//   node scripts/relsearch.mjs --orphans                     # facts with zero relations (either direction)
//
// Exit codes: 0 ok (hits or "none found") · 2 usage.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const DIRS = ['knowledge/people', 'knowledge/projects', 'knowledge/topics', 'knowledge/places', 'knowledge/patterns', 'knowledge/library'];
const FACT_RE = /^\[(F-\d+)\]\s+recorded:\S+\s+valid:\S+\s+status:(\S+)\s*\|\s*(.*)$/;
const REL_RE = /→\s*([A-Z][A-Z-]*)\s*\[(F-\d+)\]/g;

const die = (msg) => { console.error('usage: node scripts/relsearch.mjs --type TYPE | --fact F-XXXX | --between F-A F-B | --types | --orphans [--json]'); console.error(msg); process.exit(2); };
const normFid = (s) => { const m = /^F-(\d+)$/.exec((s || '').trim().toUpperCase()); return m ? 'F-' + m[1] : null; };

function listFiles() {
  const out = [];
  for (const d of DIRS) {
    let names = [];
    try { names = readdirSync(join(ROOT, d)); } catch { continue; }
    for (const n of names.sort()) {
      const abs = join(ROOT, d, n);
      if (n.endsWith('.md') && statSync(abs).isFile()) out.push(abs);
    }
  }
  return out;
}

function loadGraph() {
  const facts = new Map(); // F-ID -> {text, page, status}
  const edges = [];       // {from, type, to}
  for (const abs of listFiles()) {
    const page = relative(ROOT, abs).split(sep).join('/');
    let text;
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      const m = FACT_RE.exec(line.trim());
      if (!m) continue;
      const fid = m[1], status = m[2];
      let body = m[3];
      // strip trailing provenance: last '|' onwards
      const lastPipe = body.lastIndexOf('|');
      const factText = (lastPipe >= 0 ? body.slice(0, lastPipe) : body).trim();
      facts.set(fid, { text: factText.replace(/→\s*[A-Z][A-Z-]*\s*\[F-\d+\]/g, '').trim(), page, status });
      REL_RE.lastIndex = 0;
      let rm;
      while ((rm = REL_RE.exec(factText)) !== null) {
        edges.push({ from: fid, type: rm[1], to: rm[2] });
      }
    }
  }
  return { facts, edges };
}

const short = (t, n = 110) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const asJson = process.argv.includes('--json');

function emit(rows) {
  if (asJson) { console.log(JSON.stringify(rows, null, 1)); return; }
  if (!rows.length) { console.log('none found'); return; }
  for (const r of rows) console.log(r);
}

function main() {
  const a = process.argv.slice(2).filter((x) => x !== '--json');
  const { facts, edges } = loadGraph();
  const txt = (fid) => { const f = facts.get(fid); return f ? short(f.text) : '(unknown fact)'; };

  if (a[0] === '--types') {
    const counts = new Map();
    for (const e of edges) counts.set(e.type, (counts.get(e.type) || 0) + 1);
    const rows = [...counts.entries()].sort((x, y) => y[1] - x[1])
      .map(([t, c]) => asJson ? { type: t, count: c } : `${t}: ${c}`);
    emit(rows);
    if (!asJson) console.log(`\n${edges.length} relations across ${facts.size} facts`);
    return;
  }

  if (a[0] === '--type' && a[1]) {
    const type = a[1].toUpperCase();
    const hits = edges.filter((e) => e.type === type);
    emit(hits.map((e) => asJson
      ? { from: e.from, from_text: txt(e.from), type: e.type, to: e.to, to_text: txt(e.to) }
      : `[${e.from}] ${short(txt(e.from), 80)}\n    ${e.type} → [${e.to}] ${short(txt(e.to), 80)}\n`));
    if (!asJson) console.log(`${hits.length} × ${type}`);
    return;
  }

  if (a[0] === '--fact' && a[1]) {
    const fid = normFid(a[1]); if (!fid) die('bad F-ID: ' + a[1]);
    const f = facts.get(fid);
    if (!f) { console.log(`unknown fact ${fid}`); return; }
    const out = edges.filter((e) => e.from === fid || e.to === fid);
    emit(out.map((e) => asJson
      ? { from: e.from, type: e.type, to: e.to, direction: e.from === fid ? 'out' : 'in' }
      : (e.from === fid
          ? `[${fid}] —${e.type}→ [${e.to}] ${short(txt(e.to), 90)}`
          : `[${e.from}] —${e.type}→ [${fid}] ${short(txt(e.from), 90)}`)));
    if (!asJson) {
      console.log(`\n${fid}: ${short(f.text, 100)}`);
      console.log(`${out.length} relation(s), page: ${f.page}, status: ${f.status}`);
    }
    return;
  }

  if (a[0] === '--between' && a[1] && a[2]) {
    const fa = normFid(a[1]), fb = normFid(a[2]);
    if (!fa || !fb) die('bad F-IDs');
    const hits = edges.filter((e) => (e.from === fa && e.to === fb) || (e.from === fb && e.to === fa));
    emit(hits.map((e) => asJson
      ? { from: e.from, type: e.type, to: e.to }
      : `[${e.from}] —${e.type}→ [${e.to}]`));
    if (!asJson && !hits.length) console.log(`no direct relation between ${fa} and ${fb}`);
    return;
  }

  if (a[0] === '--orphans') {
    const wired = new Set();
    for (const e of edges) { wired.add(e.from); wired.add(e.to); }
    const orph = [...facts.entries()].filter(([fid, f]) => !wired.has(fid) && f.status === 'active');
    emit(orph.map(([fid, f]) => asJson
      ? { id: fid, text: f.text, page: f.page }
      : `[${fid}] ${short(f.text, 100)}  (${f.page})`));
    if (!asJson) console.log(`\n${orph.length} active orphans`);
    return;
  }

  die('nothing to do');
}

main();
