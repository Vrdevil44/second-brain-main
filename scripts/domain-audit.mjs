#!/usr/bin/env node
// domain-audit.mjs — the standing domain-wiring self-audit (domain-relations
// design D4). READ-ONLY scan: it never writes knowledge, never edits the
// graph, never files inbox proposals. Its outputs are a markdown report
// (primary) and at most ONE aggregated demand per finding class per run,
// filed through demands.mjs. Fixes ride the governed path.
//
// Finding classes (stable dedupe keys):
//   HUB-ONLY           hub-only:<id>            member whose only edge is its DOMAIN edge, with >= 1 visible fact
//   NO-CLUSTER         no-cluster:<id>          member linked to no cluster in its domain while sharing a non-hub neighbour with cluster members (candidate)
//   MENTION-NO-EDGE    mention-no-edge:<a>-><b> A's visible facts name B (word-boundary, resolver name set), no edge, and (B in >= 2 of A's facts OR a shared non-hub neighbour)
//   PARENT-UNRENDERED  parent-unrendered:<p>   parent-frontmatter pairs recorded with edge:false, one counted finding per parent page
//   STUB-ONLY PAGE     stub-only:<id>          page whose active facts are all moved- pointer stubs and which has no graph node
//   MENTIONED-NO-NODE  (report only)            capitalized multi-word names in >= 3 facts with no page; filing missing nodes is gap-detector's job
//
// A decided/rejected registry (core/domain-audit-decided.jsonl, CLOSED_GAPS
// pattern) suppresses findings by key: a decided finding is logged as
// skipped, never re-demanded. Registry entries are added only by a governed
// decision, never by this checker.
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFiles, parseFacts } from './build-graph.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const humanize = (stem) => stem.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// The mention name set for a node: the same names the wikilink resolver
// indexes (page title, humanized stem) plus the graph label's head segment.
// Word-boundary matching only — a name never matches inside a longer word
// (the "hari inside Harjinder" artefact is the standing warning).
function namesFor(node, page) {
  const names = new Set();
  if (page && page.header && page.header.title) names.add(String(page.header.title));
  if (page && page.name) names.add(humanize(page.name.replace(/\.md$/, '').split('/').pop()));
  if (node && node.label) {
    const head = String(node.label).split(/[,(]/)[0].trim();
    if (head) names.add(head);
    names.add(String(node.label));
  }
  return [...names].filter((n) => n && n.length >= 3);
}

export function analyzeDomainWiring({ nodes, edges, pages, parentRows, decidedKeys = new Set() }) {
  const findings = [];
  const skippedDecided = [];
  const push = (f) => { if (decidedKeys.has(f.key)) skippedDecided.push(f.key); else findings.push(f); };

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const pageByNode = new Map();
  for (const p of pages) if (p.header && p.header.node) pageByNode.set(p.header.node, p);

  const hubs = new Set();
  const adj = new Map(); // id -> Map(neighbourId -> Set(types))
  const link = (a, b, t) => {
    if (!adj.has(a)) adj.set(a, new Map());
    if (!adj.get(a).has(b)) adj.get(a).set(b, new Set());
    adj.get(a).get(b).add(t);
  };
  for (const e of edges) {
    link(e.source, e.target, e.type); link(e.target, e.source, e.type);
    if (e.type === 'DOMAIN') hubs.add(e.target);
  }
  const nonHubNeighbours = (id) => [...(adj.get(id) || new Map()).keys()].filter((x) => !hubs.has(x) && x !== id);
  const hasEdge = (a, b) => (adj.get(a) || new Map()).has(b);

  // 1. HUB-ONLY
  for (const n of nodes) {
    if (hubs.has(n.id)) continue;
    if (!(n.factCount >= 1)) continue;
    const neighbours = [...(adj.get(n.id) || new Map()).keys()];
    if (neighbours.length === 1 && hubs.has(neighbours[0])) {
      push({
        cls: 'HUB-ONLY', key: `hub-only:${n.id}`,
        statement: `${n.id} is connected only to its domain hub; it carries ${n.factCount} fact(s) but links to nothing else`,
        evidence: `facts=${n.factCount}`,
      });
    }
  }

  // 2. NO-CLUSTER (candidate membership, stated as candidate)
  const clustersByDomain = new Map();
  for (const p of pages) {
    if (p.header && p.header.kind === 'group' && p.header.node) {
      const d = p.domain || (nodeById.get(p.header.node) || {}).domain;
      if (!clustersByDomain.has(d)) clustersByDomain.set(d, []);
      clustersByDomain.get(d).push(p.header.node);
    }
  }
  for (const [domain, clusters] of clustersByDomain) {
    const members = new Set();
    for (const c of clusters) for (const m of nonHubNeighbours(c)) members.add(m);
    const memberNeighbours = new Set();
    for (const m of members) for (const x of nonHubNeighbours(m)) memberNeighbours.add(x);
    for (const n of nodes) {
      if (n.domain !== domain || hubs.has(n.id) || clusters.includes(n.id) || members.has(n.id)) continue;
      if (clusters.some((c) => hasEdge(n.id, c))) continue;
      const shared = nonHubNeighbours(n.id).filter((x) => members.has(x) || memberNeighbours.has(x));
      if (shared.length) {
        push({
          cls: 'NO-CLUSTER', key: `no-cluster:${n.id}`,
          statement: `${n.id} is a candidate for a ${domain} cluster (shares neighbour ${shared[0]}) but is linked to no cluster page`,
          evidence: `shared=${shared.join(',')}`,
        });
      }
    }
  }

  // 3. MENTION-NO-EDGE — grouped per target node: a fact counts once even
  // when two name variants (title vs humanized stem) both match it.
  const namesByNode = new Map();
  for (const n of nodes) {
    if (hubs.has(n.id)) continue;
    const res = namesFor(n, pageByNode.get(n.id)).map((name) => ({ name, re: new RegExp(`\\b${escRe(name)}\\b`, 'i') }));
    if (res.length) namesByNode.set(n.id, res);
  }
  for (const a of nodes) {
    if (hubs.has(a.id) || !Array.isArray(a.facts)) continue;
    for (const [targetId, res] of namesByNode) {
      if (targetId === a.id || hasEdge(a.id, targetId)) continue;
      let hits = 0;
      const hitFacts = [];
      let matchedName = null;
      for (const f of a.facts) {
        if (!f.text) continue;
        const hit = res.find((r) => r.re.test(f.text));
        if (hit) { hits++; hitFacts.push(f.id); if (!matchedName) matchedName = hit.name; }
      }
      if (!hits) continue;
      const shared = nonHubNeighbours(a.id).filter((x) => nonHubNeighbours(targetId).includes(x));
      if (hits >= 2 || shared.length) {
        push({
          cls: 'MENTION-NO-EDGE', key: `mention-no-edge:${a.id}->${targetId}`,
          statement: `${a.id} names ${targetId} ("${matchedName}") in ${hits} fact(s) but no edge connects them`,
          evidence: `facts=${hitFacts.slice(0, 3).join(',')}${shared.length ? ` shared=${shared.join(',')}` : ''}`,
        });
      }
    }
  }

  // 4. PARENT-UNRENDERED — one counted finding per parent page
  const byParent = new Map();
  for (const r of parentRows) {
    if (r.edge === false) {
      if (!byParent.has(r.target)) byParent.set(r.target, []);
      byParent.get(r.target).push(r.source);
    }
  }
  for (const [parent, children] of byParent) {
    push({
      cls: 'PARENT-UNRENDERED', key: `parent-unrendered:${parent}`,
      statement: `${parent} is the recorded parent of ${children.length} page(s) but no hierarchy edge renders for any of them`,
      evidence: `children=${children.slice(0, 5).join(',')}`,
    });
  }

  // 5. STUB-ONLY PAGE
  for (const p of pages) {
    const nodeId = p.header && p.header.node;
    if (!nodeId || nodeById.has(nodeId)) continue;
    const facts = parseFacts(p.content || '');
    const active = facts.filter((f) => f.status === 'active' && !f.supersededBy);
    if (!active.length) continue;
    const rawLines = (p.content || '').split('\n');
    const stubOf = (f) => {
      const line = rawLines.find((l) => l.startsWith(`[${f.id}]`)) || '';
      return /key:moved-/.test(line) || /^(see|moved)\b/i.test(f.text || '');
    };
    if (active.every(stubOf)) {
      push({
        cls: 'STUB-ONLY', key: `stub-only:${nodeId}`,
        statement: `${nodeId} has ${active.length} active fact(s), all pointer stubs, so the thing is invisible in the graph`,
        evidence: `facts=${active.slice(0, 3).map((f) => f.id).join(',')}`,
      });
    }
  }

  // 6. MENTIONED-NO-NODE — report only. Conservative: capitalized multi-word
  // sequences in visible fact text, counted by distinct facts, names that
  // resolve to a page removed.
  const known = new Set();
  for (const res of namesByNode.values()) for (const r of res) known.add(r.name.toLowerCase());
  const mentionCounts = new Map();
  const NAME_RE = /\b([A-Z][a-zA-Z]+(?: [A-Z][a-zA-Z]+)+)\b/g;
  for (const n of nodes) {
    if (!Array.isArray(n.facts)) continue;
    for (const f of n.facts) {
      if (!f.text) continue;
      const seen = new Set();
      for (const m of f.text.matchAll(NAME_RE)) {
        let cand = m[1];
        if (cand.startsWith('The ')) cand = cand.slice(4);
        if (known.has(cand.toLowerCase()) || seen.has(cand)) continue;
        seen.add(cand);
        if (!mentionCounts.has(cand)) mentionCounts.set(cand, new Set());
        mentionCounts.get(cand).add(f.id);
      }
    }
  }
  const unresolvedMentions = [...mentionCounts.entries()]
    .filter(([, ids]) => ids.size >= 3)
    .map(([name, ids]) => ({ name, facts: ids.size, sample: [...ids].slice(0, 3) }))
    .sort((x, y) => y.facts - x.facts)
    .slice(0, 20);

  return { findings, skippedDecided, unresolvedMentions };
}

const CLASS_ORDER = ['HUB-ONLY', 'NO-CLUSTER', 'MENTION-NO-EDGE', 'PARENT-UNRENDERED', 'STUB-ONLY'];

// The demand discipline (design D4 + review): the report is the primary
// output; demands are at most ONE aggregated demand per finding class per
// run, and a class with an open domain-audit demand is never re-demanded.
export function demandPlan(findings, openClasses) {
  const plan = [];
  for (const cls of CLASS_ORDER) {
    const fs = findings.filter((f) => f.cls === cls);
    if (!fs.length || openClasses.has(cls)) continue;
    plan.push({
      cls,
      statement: `domain-audit: ${cls} — ${fs.length} finding(s): ${fs.slice(0, 3).map((f) => f.key).join(', ')}${fs.length > 3 ? ', …' : ''}`,
      rationale: fs.slice(0, 5).map((f) => `${f.key} — ${f.evidence}`).join('; '),
    });
  }
  return plan;
}

export function buildReport(analysis, { at } = {}) {
  const lines = [];
  lines.push(`# Domain audit — ${at || ''}`);
  lines.push('');
  lines.push('Read-only wiring scan (scripts/domain-audit.mjs). The report is the primary output; fixes ride the governed path.');
  lines.push('');
  for (const cls of CLASS_ORDER) {
    const fs = analysis.findings.filter((f) => f.cls === cls);
    lines.push(`## ${cls} — ${fs.length}`);
    for (const f of fs) lines.push(`- ${f.statement} (${f.evidence})`);
    lines.push('');
  }
  lines.push(`## MENTIONED-NO-NODE — ${analysis.unresolvedMentions.length} (report only)`);
  lines.push('Names in at least 3 facts with no page. Report only: filing proposals for missing nodes is gap-detector\'s job; this checker never grows a second filing path.');
  for (const m of analysis.unresolvedMentions) lines.push(`- ${m.name}: ${m.facts} facts (e.g. ${m.sample.join(', ')})`);
  lines.push('');
  if (analysis.skippedDecided.length) {
    lines.push(`## Decided findings skipped — ${analysis.skippedDecided.length}`);
    for (const k of analysis.skippedDecided) lines.push(`- ${k}`);
    lines.push('');
  }
  return lines.join('\n');
}

function readJsonl(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function main() {
  const args = process.argv.slice(2);
  const noDemands = args.includes('--no-demands');
  const reportPath = args.includes('--report') ? args[args.indexOf('--report') + 1] : null;

  const graph = JSON.parse(readFileSync(join(ROOT, 'portal', 'graph.json'), 'utf8'));
  const relations = readJsonl(join(ROOT, 'portal', 'graph-relations.jsonl'));
  const parentRows = relations.filter((r) => r.via === 'parent-frontmatter');
  const pages = loadFiles(ROOT).files;
  const decidedKeys = new Set(readJsonl(join(ROOT, 'core', 'domain-audit-decided.jsonl')).map((r) => r.key).filter(Boolean));

  const analysis = analyzeDomainWiring({ nodes: graph.nodes, edges: graph.edges, pages, parentRows, decidedKeys });
  const at = new Date().toISOString().slice(0, 10);
  const report = buildReport(analysis, { at });
  console.log(report);
  if (reportPath) { writeFileSync(reportPath, report); console.log(`report written: ${reportPath}`); }

  if (!noDemands) {
    const openClasses = new Set(
      readJsonl(join(ROOT, 'core', 'demands.jsonl'))
        .filter((d) => ['proposed', 'approved', 'in-work'].includes(d.status) && typeof d.statement === 'string' && d.statement.startsWith('domain-audit:'))
        .map((d) => d.statement.slice('domain-audit: '.length).split(' — ')[0]),
    );
    return import('./demands.mjs').then(({ addDemand }) => {
      for (const d of demandPlan(analysis.findings, openClasses)) {
        // The demand store rejects budget 0 (validateDemand: budget_usd must
        // be > 0, capped at the $1 per-demand ceiling). 0.01 is the truthful
        // minimum: these fixes are governed-path labour, no spend.
        const r = addDemand({ root: ROOT, kind: 'technique', statement: d.statement, rationale: `no spend required. ${d.rationale}`, budget: 0.01, source: 'core' });
        console.log(r && r.ok ? `demand filed (${d.cls}): ${r.demand.id}` : `demand refused (${d.cls}): ${r ? r.code || r.reason || 'unknown' : 'unknown'}`);
      }
    });
  }
  return null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
