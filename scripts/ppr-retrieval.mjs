#!/usr/bin/env node
// Personalized PageRank retrieval over portal/graph.json (HippoRAG pattern).
// Seeds = FTS5 hits (scripts/search.mjs) + keyword overlap on node labels; zero dependencies.
// Usage: node scripts/ppr-retrieval.mjs --query "search terms" [--top 10]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { search } from './search.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tokens = (s) => (s.toLowerCase().match(/[a-z0-9]{2,}/g) || []);

export function ppr(graph, query, { top = 10, d = 0.85, iters = 50, eps = 1e-9, fts = true } = {}) {
  const adj = new Map(graph.nodes.map((n) => [n.id, new Set()]));
  for (const e of graph.edges) if (adj.has(e.source) && adj.has(e.target)) { adj.get(e.source).add(e.target); adj.get(e.target).add(e.source); }
  // seeds: label keyword overlap weighted by rarity, plus FTS5 fact hits
  const qt = [...new Set(tokens(query))], toks = graph.nodes.map((n) => new Set(tokens(n.label)));
  const seed = new Map();
  for (const t of qt) {
    const df = toks.filter((s) => s.has(t)).length;
    graph.nodes.forEach((n, i) => { if (toks[i].has(t)) seed.set(n.id, (seed.get(n.id) || 0) + Math.log(1 + graph.nodes.length / df)); });
    if (fts) for (const h of search(t, { tier: 'fts' }).hits) if (adj.has(h.id)) seed.set(h.id, (seed.get(h.id) || 0) + 1);
  }
  if (!seed.size) return [];
  const z = [...seed.values()].reduce((a, b) => a + b, 0);
  let r = new Map([...adj.keys()].map((id) => [id, (seed.get(id) || 0) / z]));
  for (let k = 0; k < iters; k++) {
    const next = new Map([...adj.keys()].map((id) => [id, (1 - d) * (seed.get(id) || 0) / z]));
    let dangling = 0;
    for (const [id, nb] of adj) {
      if (!nb.size) { dangling += r.get(id); continue; }
      const share = d * r.get(id) / nb.size;
      for (const m of nb) next.set(m, next.get(m) + share);
    }
    for (const [id, s] of seed) next.set(id, next.get(id) + d * dangling * s / z); // dangling mass returns to seeds
    const delta = [...next].reduce((a, [id, v]) => a + Math.abs(v - r.get(id)), 0);
    r = next; if (delta < eps) break;
  }
  // depth = BFS hops from nearest seed
  const depth = new Map([...seed.keys()].map((id) => [id, 0])); const q = [...depth.keys()];
  for (let i = 0; i < q.length; i++) for (const m of adj.get(q[i])) if (!depth.has(m)) { depth.set(m, depth.get(q[i]) + 1); q.push(m); }
  return [...r].filter(([id]) => depth.has(id)).sort((a, b) => b[1] - a[1]).slice(0, top)
    .map(([id, score]) => ({ id, score: +score.toFixed(6), depth: depth.get(id) }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = process.argv.slice(2), arg = (k) => a[a.indexOf(k) + 1];
  const query = a.includes('--query') ? arg('--query') : '';
  if (!query) { console.error('usage: ppr-retrieval.mjs --query "terms" [--top 10]'); process.exit(2); }
  const graph = JSON.parse(readFileSync(join(ROOT, 'portal/graph.json'), 'utf8'));
  console.log(JSON.stringify(ppr(graph, query, { top: +(arg('--top') || 10) }), null, 1));
}
