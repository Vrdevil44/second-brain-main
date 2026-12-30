#!/usr/bin/env node
// build-index — regenerates INDEX.md (the L1 map) from the actual repo contents.
// Zero dependencies. Exit codes: 0 ok · 1 index stale (--check) · 2 usage.
// The token budget is an ALERT, not a gate: the map grows with the brain,
// so over-budget warns (flag for Sunday deep-run review) instead of failing
// merges. A fixed ceiling would just break again as the graph keeps growing.
// Usage: BRAIN_ROOT=. node scripts/build-index.mjs [--check] [--help]
// INDEX.md is GENERATED. Never hand-edit; on any conflict discard and rebuild.
// The Data section deliberately carries NO file counts (2026-11-12): a count is
// volatile state, not map content — every routine inbox filing changed the
// inbox count and made INDEX "stale", erroring doctor and flapping CI red
// until an unrelated commit happened to regenerate it. Live counts belong to
// the census (scripts/counts.mjs -> portal/census.json), never to the map.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, dirname, basename, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const OUT = join(ROOT, 'INDEX.md');
const TOKEN_BUDGET = 2000;
const PROTOCOL = ['SYNC.md', 'CLAUDE.md', 'schema/fact.v1.md'];
const REFERENCE = ['BOOK.md', 'MASTER-INDEX.md', 'BUILD-PLAN.md', 'free-system-setup.md', 'cost-tracker.md'];
const DATA = [
  ['knowledge/', 'curated pages'],
  ['daily-dump/', 'raw capture, immutable'],
  ['inbox/', 'proposals awaiting merge'],
  ['.brain/eval/', 'recall eval sets'],
];

// ---------- small utils ----------
class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg) => { throw new Exit(code, msg); };
const P = (...a) => join(ROOT, ...a);
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const tokens = (t) => Math.ceil(Buffer.byteLength(t) / 4);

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
// H1 with a leading "<file> — " prefix removed (it repeats the path we already print)
function title(file) {
  const h1 = read(P(file)).split('\n').find((l) => l.startsWith('# '));
  if (!h1) return '(no title)';
  const stem = basename(file).replace(/\.md$/, '').toLowerCase();
  const m = h1.slice(2).match(/^(\S+) — (.*)$/);
  return m && m[1].replace(/\.md$/, '').toLowerCase() === stem ? m[2] : h1.slice(2);
}
// core pages: first prose line (not heading/bullet), else first bullet
function coreSummary(file) {
  const lines = read(P(file)).split('\n').filter((l) => l.trim() && !l.startsWith('#') && !/^\s/.test(l));
  const prose = lines.find((l) => !l.startsWith('- '));
  return (prose || (lines[0] || '').replace(/^- /, '') || '(empty)').replace(/\*\*/g, '');
}
// scripts: first non-empty line of `node <script> --help`
function helpLine(file) {
  // Static extraction — NEVER execute scripts here. The old version ran each
  // script with `--help`, but several scripts (build-graph, core-think,
  // core-gravity, gen-lobes, gen-skill-registry) ignore --help and run with
  // side effects (graph rebuilds, think cycles, registry rewrites), which made
  // INDEX.md non-deterministic and broke the doctor's staleness check.
  // Convention: `// <name> — <description>` header comment.
  const src = read(P(file)).split('\n');
  for (const l of src.slice(0, 12)) {
    const m = l.match(/^\/\/\s*\S+\s+—\s*(.+?)\s*$/);
    if (m) return m[1];
  }
  for (const l of src.slice(0, 12)) {
    const m = l.match(/^\/\/\s*(.+?)\s*$/);
    if (m && !m[1].startsWith('!')) return m[1];
  }
  return '(no description)';
}

// ---------- relation-graph views (Stream B: brain-rewire P2) ----------
// Parses inline relation segments `→ TYPE [F-XXXX]` (RELATIONS.md) from
// knowledge/ fact text segments and renders three wiring views:
// Orphans, Most-contradicted, Relation clusters.
// Only inline segments count as relation links. `contests:` pointers (frozen
// fact.v1–v3 grammar) are surfaced inside Most-contradicted but do NOT make a
// fact a non-orphan. Dormant stubs keep the two-pipe shape, so they parse
// the same way and their relations keep resolving.
const REL_TYPES = ['CONTEXT', 'CAUSED-BY', 'CAUSES', 'ENABLES', 'BLOCKS', 'REFINES', 'SUPPORTS', 'CHALLENGES', 'CONTRADICTS', 'INSTANCE', 'COMPONENT', 'UPDATES', 'EXTENDS', 'DERIVES'];
const REL_SEG_RE = /→\s*([A-Z][A-Z0-9-]*)\s*\[F-(\d{4,})\]/g;
const SHOW_ORPHANS = 8, SHOW_TOP = 10;

function factGraph() {
  const facts = [];
  for (const p of walk(P('knowledge')).filter((f) => f.endsWith('.md'))) {
    const rel = relative(ROOT, p).split(sep).join('/');
    read(p).split('\n').forEach((line, i) => {
      const m = line.match(/^\[(F-\d{4,})\] (.*)$/);
      if (!m) return;
      const rest = m[2];
      const p1 = rest.indexOf('|'), p2 = rest.lastIndexOf('|');
      if (p1 < 0 || p1 === p2) return; // malformed — brain.mjs doctor flags it
      const text = rest.slice(p1 + 1, p2);
      const rels = [];
      REL_SEG_RE.lastIndex = 0;
      let rm;
      while ((rm = REL_SEG_RE.exec(text))) rels.push({ type: rm[1], target: `F-${rm[2]}`, known: REL_TYPES.includes(rm[1]) });
      const cm = rest.match(/(?:^|\s)contests:(F-\d{4,})/);
      facts.push({ id: m[1], file: rel, rels, contests: cm ? cm[1] : null });
    });
  }
  return facts;
}

function relationViewRows() {
  const facts = factGraph();
  const byId = new Map(facts.map((f) => [f.id, f]));
  const outDeg = new Map(), inDeg = new Map(), adj = new Map();
  const challenged = new Map(); // target id -> ["TYPE ← F-XXXX", ...]
  const dangling = [], unknownTypes = [];
  for (const f of facts) { outDeg.set(f.id, 0); inDeg.set(f.id, 0); adj.set(f.id, new Set()); }
  for (const f of facts) {
    for (const r of f.rels) {
      if (!r.known) unknownTypes.push(`\`${f.id}\` uses unknown type \`${r.type}\` (${f.file})`);
      if (!byId.has(r.target)) { dangling.push(`\`${f.id}\` →${r.type} \`${r.target}\` (${f.file})`); continue; }
      outDeg.set(f.id, outDeg.get(f.id) + 1);
      inDeg.set(r.target, inDeg.get(r.target) + 1);
      adj.get(f.id).add(r.target); adj.get(r.target).add(f.id);
      if (r.type === 'CONTRADICTS' || r.type === 'CHALLENGES') {
        if (!challenged.has(r.target)) challenged.set(r.target, []);
        challenged.get(r.target).push(`${r.type} ← ${f.id}`);
      }
    }
    if (f.contests && byId.has(f.contests)) {
      if (!challenged.has(f.contests)) challenged.set(f.contests, []);
      challenged.get(f.contests).push(`contests: ← ${f.id}`);
    }
  }
  const rows = [];
  // a. Orphans — no relation links in either direction
  rows.push('### Orphans (no relation links in either direction)');
  const orphans = facts.filter((f) => outDeg.get(f.id) === 0 && inDeg.get(f.id) === 0).map((f) => f.id).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  if (!orphans.length) rows.push('- none — every fact has at least one relation link');
  else rows.push(`- ${orphans.length} of ${facts.length}: ${orphans.slice(0, SHOW_ORPHANS).map((id) => `\`${id}\``).join(', ')}${orphans.length > SHOW_ORPHANS ? ` … (+${orphans.length - SHOW_ORPHANS} more)` : ''}`);
  // b. Most-contradicted — most incoming CONTRADICTS / CHALLENGES (plus contests:)
  rows.push('### Most-contradicted (incoming CONTRADICTS / CHALLENGES / contests:)');
  const ranked = [...challenged.entries()].sort((a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1));
  if (!ranked.length) rows.push('- none recorded yet');
  for (const [id, by] of ranked.slice(0, SHOW_TOP))
    rows.push(`- \`${id}\` — ${by.length} incoming: ${by.join('; ')} · ${byId.get(id).file}`);
  // c. Relation clusters — connected components over the undirected link graph
  // (direct links and shared link targets land in the same component)
  rows.push('### Relation clusters (shared link targets / direct links)');
  const seen = new Set(); const clusters = [];
  for (const f of facts) {
    if (seen.has(f.id)) continue;
    const comp = []; const stack = [f.id]; seen.add(f.id);
    while (stack.length) {
      const cur = stack.pop(); comp.push(cur);
      for (const nb of adj.get(cur)) if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
    }
    if (comp.length < 2) continue;
    comp.sort();
    let edges = 0;
    for (const id of comp) for (const nb of adj.get(id)) if (nb > id) edges++;
    clusters.push({ comp, edges });
  }
  clusters.sort((a, b) => b.comp.length - a.comp.length || b.edges - a.edges || (a.comp[0] < b.comp[0] ? -1 : 1));
  if (!clusters.length) rows.push('- none yet — no relation links in knowledge/');
  for (const c of clusters.slice(0, SHOW_TOP)) {
    const files = [...new Set(c.comp.map((id) => byId.get(id).file))];
    rows.push(`- ${c.comp.length} facts, ${c.edges} link${c.edges === 1 ? '' : 's'}: ${c.comp.map((id) => `\`${id}\``).join(', ')} — ${files.join(', ')}`);
  }
  if (dangling.length) {
    rows.push('### Dangling relation targets (point at unknown F-IDs)');
    for (const d of dangling.slice(0, SHOW_TOP)) rows.push(`- ${d}`);
    if (dangling.length > SHOW_TOP) rows.push(`- … (+${dangling.length - SHOW_TOP} more)`);
  }
  if (unknownTypes.length) {
    rows.push('### Unknown relation types (not in RELATIONS.md)');
    for (const u of unknownTypes.slice(0, SHOW_TOP)) rows.push(`- ${u}`);
  }
  return rows;
}

function build() {
  const out = ['# INDEX.md — brain map (GENERATED by scripts/build-index.mjs — do not edit)', ''];
  const section = (head, rows) => { if (rows.length) out.push(`## ${head}`, ...rows, ''); };
  const have = (f) => existsSync(P(f));

  const core = walk(P('core')).filter((p) => p.endsWith('.md')).map((p) => relative(ROOT, p).split(sep).join('/'));
  const order = ['core/hot.md', 'core/identity.md', 'core/telos.md', 'core/preferences.md', 'core/now.md'];
  core.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
  section('L0 — read first, every session', core.map((f) => `- \`${f}\` — ${coreSummary(f)}`));
  section('Protocol', PROTOCOL.filter(have).map((f) => `- \`${f}\` — ${title(f)}`));
  section('Build & reference', REFERENCE.filter(have).map((f) => `- \`${f}\` — ${title(f)}`));
  const scripts = walk(P('scripts')).filter((p) => p.endsWith('.mjs')).map((p) => relative(ROOT, p).split(sep).join('/'));
  section('Scripts', scripts.map((f) => `- \`${f}\` — ${helpLine(f)}`));
  section('Data', DATA.map(([d, what]) => `- \`${d}\` — ${what}`));
  section('Relation graph (wiring views)', relationViewRows());
  return out.join('\n').replace(/\n+$/, '\n');
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`build-index — regenerate INDEX.md from the repo contents (L0, protocol, reference, scripts, data)

Usage: BRAIN_ROOT=. node scripts/build-index.mjs [--check]
  --check   exit 1 if INDEX.md differs from what would be generated (writes nothing)
Idempotent: running twice produces identical output. Budget ~${TOKEN_BUDGET} tokens is an alert, not a gate.`);
    return;
  }
  const unknown = argv.filter((a) => a !== '--check');
  if (unknown.length) die(2, `unknown option: ${unknown[0]}`);
  const text = build();
  const t = tokens(text);
  if (argv.includes('--check')) {
    const cur = existsSync(OUT) ? read(OUT) : '';
    if (cur !== text) die(1, 'INDEX.md is stale: run node scripts/build-index.mjs');
    console.log(`INDEX.md is up to date (~${t} tokens)`);
    return;
  }
  writeFileSync(OUT, text);
  console.log(`wrote INDEX.md (~${t} tokens)`);
  if (t > TOKEN_BUDGET) console.error(`note: INDEX.md is over the ~${TOKEN_BUDGET}-token alert budget (~${t} tokens) — flag for Sunday deep-run review, not a failure`);
}

try { main(process.argv.slice(2)); } catch (e) {
  if (e instanceof Exit) { console.error(e.message); process.exit(e.code); }
  throw e;
}
