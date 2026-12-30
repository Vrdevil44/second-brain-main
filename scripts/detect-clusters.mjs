#!/usr/bin/env node
// detect-clusters — term-overlap clusters + orphan facts in the knowledge graph. READ-ONLY; writes nothing.
// Method (status:active facts only):
//   1. parse every [F-NNNN] line under knowledge/ (fact.v1–v3 grammar: first | ends prefix, last | starts provenance),
//      strip inline `→ TYPE [F-XXXX]` relation segments from the text (they are graph edges, not content).
//   2. tokenize (lowercase, non-alphanumeric split, stopwords + single chars dropped; purely numeric tokens too, as dates drown the signal), idf(t) = ln(N / df(t)),
//      drop terms with df < 2 (they cannot connect anything).
//   3. similarity score(A,B) = sum of idf(t) over terms shared by A and B; edge when score >= THRESHOLD.
//      THRESHOLD = 5 x the median of the NON-ZERO pairwise scores (the plain median over all pairs is 0,
//      since most fact pairs share nothing). Tuned once: 1.25-4x chain into one giant component; 5x gives tight clusters.
//   4. clusters = connected components of >= 3 facts, ranked by cohesion (mean pairwise shared-score in the component).
//   5. orphans = facts with no relation links in either direction (matches INDEX.md:
//      inline → segments only; dangling targets count for neither degree); each gets top-3
//      the fact's weighted terms and a page's weighted term vector (tf * idf over the whole page, own page excluded).
// Usage: BRAIN_ROOT=. node scripts/detect-clusters.mjs [--json] [--help]
// Zero dependencies (node builtins only). Exit 0 on success.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname, sep, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const P = (...a) => join(ROOT, ...a);
const REL_SEG_RE = /→\s*([A-Z][A-Z0-9-]*)\s*\[F-(\d{4,})\]/g;
const MEDIAN_FACTOR = 5;
const MIN_CLUSTER = 3;
const EXCERPT = 60;

const STOP = new Set(('a about after all also am an and any are as at be because been before being but by can could did do does ' +
  'doing don down during each few for from further had has have having he her here hers him his how i if in into is it its ' +
  'itself just me more most my no nor not now of off on once only or other our out over own same she should so some such than ' +
  'that the their them then there these they this those through to too under until up us very was we were what when where ' +
  'which while who whom why will with would you your yours yet via per etc ie eg may might must shall since upon within ' +
  'without across around between both either neither whether').split(/\s+/));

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

const strip = (text) => text.replace(REL_SEG_RE, ' ');

function tokenize(text) {
  return strip(text).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !/^\d+$/.test(t) && !STOP.has(t));
}

function load() {
  const facts = [];
  const pages = new Map(); // rel path -> full text (relation segments stripped)
  for (const p of walk(P('knowledge')).filter((f) => f.endsWith('.md'))) {
    const rel = relative(ROOT, p).split(sep).join('/');
    const body = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    pages.set(rel, body);
    for (const line of body.split('\n')) {
      const m = line.match(/^\[(F-\d{4,})\] (.*)$/);
      if (!m) continue;
      const rest = m[2];
      const p1 = rest.indexOf('|'), p2 = rest.lastIndexOf('|');
      if (p1 < 0 || p1 === p2) continue;
      const prefix = rest.slice(0, p1), raw = rest.slice(p1 + 1, p2);
      const status = (prefix.match(/\bstatus:(\S+)/) || [])[1] || null;
      const rels = new Set();
      REL_SEG_RE.lastIndex = 0;
      let rm;
      while ((rm = REL_SEG_RE.exec(raw))) rels.add(`F-${rm[2]}`);
      facts.push({ id: m[1], file: rel, status, text: strip(raw).replace(/\s+/g, ' ').trim(), rels });
    }
  }
  return { facts, pages };
}

const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const excerpt = (t) => (t.length > EXCERPT ? t.slice(0, EXCERPT).trimEnd() + '…' : t);

function analyze() {
  const { facts, pages } = load();
  const active = facts.filter((f) => f.status === 'active');
  const N = active.length;
  for (const f of facts) f.terms = new Set(tokenize(f.text));
  const df = new Map();
  for (const f of active) for (const t of f.terms) df.set(t, (df.get(t) || 0) + 1);
  const idf = new Map();
  for (const [t, c] of df) if (c >= 2) idf.set(t, Math.log(N / c));
  for (const f of facts) f.terms = new Set([...f.terms].filter((t) => idf.has(t)));

  // relation degrees over ALL facts (matches INDEX.md orphan definition):
  // only inline → segments count; dangling targets (not in byId) count for neither degree
  const byId = new Set(facts.map((f) => f.id));
  const outDeg = new Map(), inDeg = new Map();
  for (const f of facts) { outDeg.set(f.id, 0); inDeg.set(f.id, 0); }
  for (const f of facts) for (const t of f.rels) {
    if (!byId.has(t)) continue;
    outDeg.set(f.id, outDeg.get(f.id) + 1);
    inDeg.set(t, inDeg.get(t) + 1);
  }

  // pairwise scores via inverted index
  const inv = new Map();
  active.forEach((f, i) => { for (const t of f.terms) { if (!inv.has(t)) inv.set(t, []); inv.get(t).push(i); } });
  const scores = new Map(); // "i,j" -> {score, terms}
  for (const [t, idxs] of inv) {
    const w = idf.get(t);
    for (let a = 0; a < idxs.length; a++) for (let b = a + 1; b < idxs.length; b++) {
      const k = idxs[a] * N + idxs[b];
      const e = scores.get(k) || { score: 0, terms: [] };
      e.score += w; e.terms.push(t);
      scores.set(k, e);
    }
  }
  const vals = [...scores.values()].map((e) => e.score).sort((a, b) => a - b);
  const median = vals.length ? vals[Math.floor(vals.length / 2)] : 0;
  const threshold = median * MEDIAN_FACTOR;

  // connected components over edges >= threshold
  const parent = active.map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (const [k, e] of scores) {
    if (e.score < threshold) continue;
    const a = Math.floor(k / N), b = k % N;
    parent[find(a)] = find(b);
  }
  const comps = new Map();
  active.forEach((_, i) => { const r = find(i); if (!comps.has(r)) comps.set(r, []); comps.get(r).push(i); });

  const clusters = [];
  for (const members of comps.values()) {
    if (members.length < MIN_CLUSTER) continue;
    let sum = 0, pairs = 0;
    const termScore = new Map();
    for (let a = 0; a < members.length; a++) for (let b = a + 1; b < members.length; b++) {
      const e = scores.get(Math.min(members[a], members[b]) * N + Math.max(members[a], members[b]));
      pairs++;
      if (e) sum += e.score;
    }
    for (const i of members) for (const t of active[i].terms) {
      const inCluster = members.filter((j) => active[j].terms.has(t)).length;
      if (inCluster >= 2) termScore.set(t, idf.get(t) * inCluster);
    }
    clusters.push({
      size: members.length,
      cohesion: round(sum / pairs),
      terms: [...termScore].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([t]) => t),
      members: members.map((i) => ({ id: active[i].id, file: active[i].file, text: excerpt(active[i].text) })),
    });
  }
  clusters.sort((a, b) => b.cohesion - a.cohesion || b.size - a.size);

  // page vectors: tf * idf over the full page text
  const pageVec = new Map();
  for (const [rel, body] of pages) {
    const v = new Map();
    for (const t of tokenize(body)) if (idf.has(t)) v.set(t, (v.get(t) || 0) + 1);
    for (const [t, c] of v) v.set(t, (1 + Math.log(c)) * idf.get(t));
    pageVec.set(rel, v);
  }
  // orphans: no relation links in either direction (matches INDEX.md definition)
  const orphans = [];
  for (const f of facts) {
    if (outDeg.get(f.id) || inDeg.get(f.id)) continue;
    const sugg = [];
    for (const [rel, v] of pageVec) {
      if (rel === f.file) continue;
      let s = 0;
      const hits = [];
      for (const t of f.terms) if (v.has(t)) { const c = idf.get(t) * v.get(t); s += c; hits.push([t, c]); }
      if (s > 0) sugg.push({ page: rel, score: round(s), hits: hits.sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t) });
    }
    sugg.sort((a, b) => b.score - a.score || a.page.localeCompare(b.page));
    orphans.push({
      id: f.id, file: f.file, text: excerpt(f.text),
      suggested: sugg.slice(0, 3).map((s) => ({ page: s.page, score: s.score, reason: `shares: ${s.hits.join(', ')}` })),
    });
  }
  return { facts: facts.length, active: N, terms: idf.size, threshold: round(threshold), median: round(median), clusters, orphans };
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`detect-clusters — term-overlap clusters + orphan facts (read-only)

Usage: BRAIN_ROOT=. node scripts/detect-clusters.mjs [--json] [--help]
  --json   full JSON report on stdout
  (none)   compact human-readable summary
Clusters: connected components (>= ${MIN_CLUSTER} facts) of active facts sharing rare terms.
Orphans: active facts with no inline "→ TYPE [F-XXXX]" relation, with top-3 suggested target pages.`);
    return;
  }
  const r = analyze();
  if (argv.includes('--json')) { console.log(JSON.stringify(r, null, 2)); return; }
  console.log(`${r.active} active facts (of ${r.facts}), ${r.terms} linking terms, edge threshold ${r.threshold} (median ${r.median})`);
  console.log(`\nclusters: ${r.clusters.length}`);
  r.clusters.forEach((c, i) => {
    console.log(`#${i + 1} size ${c.size} cohesion ${c.cohesion} — ${c.terms.join(', ')}`);
    console.log(`   ${c.members.map((m) => m.id).join(' ')}`);
  });
  console.log(`\norphans: ${r.orphans.length}`);
  for (const o of r.orphans) {
    console.log(`- ${o.id} (${o.file}) ${o.text}`);
    for (const s of o.suggested) console.log(`    → ${s.page} (${s.reason})`);
  }
}

main(process.argv.slice(2));
