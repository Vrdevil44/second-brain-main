// counts.mjs — THE canonical census. Every "how many" the brain publishes reads from here.
//
// DEFINITIONS (part of the spec):
//   FACT   = a line starting [F-NNNN] in knowledge/**/*.md. Counted as a record: duplicate ids count once per line.
//            core/facts.jsonl (C-NNNN rows) is NOT a fact here; it is reported separately as graph coreFacts.
//   ACTIVE = status active | contested (countsAsActive, defined once, below). superseded and dormant are not.
//   NODE   = an entry in portal/graph.json: a THING (one knowledge page, facts inside) or, in legacy graphs, one F-id fact.
//            factsAsNodes counts the facts carried in either shape; things/factsInThings report the thing shape.
//   The HUD word "facts" means ACTIVE facts ("live" in this module), always.
//
// Pure: fs + path only, imports nothing from brain.mjs / build-graph.mjs / backend, never writes.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const countsAsActive = (status) => status === 'active' || status === 'contested';

const FACT_RE = /^\[F-\d+\]/;
const FACT_ID_RE = /^F-\d+$/;
const blank = () => ({ total: 0, active: 0, contested: 0, superseded: 0, dormant: 0, live: 0 });

function tally(into, status) {
  into.total++;
  if (status in into && status !== 'total' && status !== 'live') into[status]++;
  if (countsAsActive(status)) into.live++;
}

function mdFiles(dir) {
  let names;
  try { names = readdirSync(dir).sort(); } catch { return []; }
  const out = [];
  for (const n of names) {
    const p = join(dir, n);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) out.push(...mdFiles(p));
    else if (n.endsWith('.md')) out.push(p);
  }
  return out;
}

// Same status extraction as build-graph's parseFacts: the prefix before the first "|", default active.
export function factStatus(line) {
  const first = line.indexOf('|');
  return (first < 0 ? line : line.slice(0, first)).match(/\bstatus:(\S+)/)?.[1] ?? 'active';
}

// root -> { facts, byDomain, byPage, pages }. byPage keys are relative to knowledge/ (e.g. "topics/a.md"); domain = first path segment.
// Layout fallback (Max, 2026-10-31): brain.mjs PAGE_DIRS also honours the legacy
// layout where domain dirs sit at the root (people/, projects/, topics/) with no
// knowledge/ wrapper — test fixtures and old clones use it. When knowledge/ is
// absent the census scans those dirs (byPage keys relative to the root) so the
// canonical census counts the same pages brain.mjs counts. When knowledge/
// exists nothing changes.
const LEGACY_DOMAIN_DIRS = ['people', 'projects', 'topics'];
export function census(root) {
  const kdir = join(root, 'knowledge');
  const facts = blank();
  const byDomain = {};
  const byPage = {};
  let scanBase = kdir;
  let files = existsSync(kdir) ? mdFiles(kdir) : [];
  if (!existsSync(kdir)) {
    scanBase = root;
    files = LEGACY_DOMAIN_DIRS.flatMap((d) => (existsSync(join(root, d)) ? mdFiles(join(root, d)) : []));
  }
  for (const abs of files) {
    const rel = relative(scanBase, abs).split(sep).join('/');
    const domain = rel.includes('/') ? rel.split('/')[0] : '';
    let text;
    try { text = readFileSync(abs, 'utf8'); } catch { continue; }
    for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
      if (!FACT_RE.test(line)) continue;
      const status = factStatus(line);
      tally(facts, status);
      if (domain) tally(byDomain[domain] ??= blank(), status);
      tally(byPage[rel] ??= blank(), status);
    }
  }
  return { facts, byDomain, byPage, pages: files.length };
}

// A built graph.json -> its own census, for cross-checking against census().facts.
export function graphCensus(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const isFact = (n) => FACT_ID_RE.test(n.id);
  const isThing = (n) => Array.isArray(n.facts);
  const things = nodes.filter(isThing);
  const factsInThings = things.reduce((t, n) => t + n.facts.length, 0);
  return {
    nodes: nodes.length,
    edges: Array.isArray(graph?.edges) ? graph.edges.length : 0,
    hubs: nodes.filter((n) => n.node === 'domain-hub').length,
    core: nodes.filter((n) => n.id === 'core').length,
    coreFacts: Array.isArray(graph?.coreFacts) ? graph.coreFacts.length : 0,
    projected: {
      skills: nodes.filter((n) => n.domain === 'skills').length,
      dictionaries: nodes.filter((n) => n.domain === 'library' && !isFact(n) && !isThing(n)).length,
      questions: nodes.filter((n) => n.domain === 'conversations').length,
    },
    // Facts the graph carries in EITHER shape (legacy fact nodes + facts inside thing nodes).
    factsAsNodes: nodes.filter(isFact).length + factsInThings,
    things: things.length,
    factsInThings,
  };
}

// What the live-state surface serves as `facts`. The census wins only when it was generated from exactly the graph being served.
export function liveFacts({ censusJson, graphJson, graphHash }) {
  const live = censusJson?.facts?.live;
  if (censusJson?.generatedFrom && censusJson.generatedFrom === graphHash && Number.isFinite(live)) return { facts: live, source: 'census' };
  if (graphJson && Array.isArray(graphJson.nodes)) return { facts: graphCensus(graphJson).factsAsNodes, source: 'graph' };
  return { facts: null, source: 'none' };
}
