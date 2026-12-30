#!/usr/bin/env node
// Builds clean synthetic MSP portal payloads from demo/clients/master/clients.csv
// and demo/stacks/decision_records/*.md so the 3D portal runs immediately on
// fictional Aldercrest Technology Group MSP data (zero personal data).
//
// Usage: node scripts/build-msp-demo-portal.mjs [--limit 10]
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORTAL = path.join(ROOT, 'portal');
const DEMO = path.join(ROOT, 'demo');

const limitArgIdx = process.argv.indexOf('--limit');
const CLIENT_LIMIT = limitArgIdx !== -1 ? Math.max(1, Number(process.argv[limitArgIdx + 1]) || 10) : 10;
const AS_OF = '2026-11-24';

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function slug(str) {
  return String(str).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const csvText = readFileSync(path.join(DEMO, 'clients', 'master', 'clients.csv'), 'utf8').trim();
const [headerLine, ...dataLines] = csvText.split(/\r?\n/);
const headers = parseCsvLine(headerLine);
const clients = dataLines.slice(0, CLIENT_LIMIT).map((line) => {
  const vals = parseCsvLine(line);
  const row = {};
  headers.forEach((h, i) => { row[h] = (vals[i] ?? '').trim(); });
  return row;
});

// Load stack decision record titles
const drDir = path.join(DEMO, 'stacks', 'decision_records');
const drMap = new Map();
for (const file of readdirSync(drDir).filter((f) => f.endsWith('.md'))) {
  const m = /^DR-(ARCH-\d+)/.exec(file);
  if (!m) continue;
  const text = readFileSync(path.join(drDir, file), 'utf8');
  const heading = (/^# +(.+)$/m.exec(text)?.[1] || m[1]).trim();
  const summary = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#') && !l.startsWith('|') && !l.startsWith('-')) || heading;
  drMap.set(m[1], { file: `demo/stacks/decision_records/${file}`, heading, summary: summary.trim() });
}

const nodesMap = new Map();
const edges = [];
const edgeKeys = new Set();
let factSeq = 1;
const nextFactId = () => `F-${String(factSeq++).padStart(4, '0')}`;

function addNode(n) {
  if (!nodesMap.has(n.id)) nodesMap.set(n.id, n);
  return nodesMap.get(n.id);
}

function addFact(nodeId, text, date = AS_OF, relations = []) {
  const node = nodesMap.get(nodeId);
  if (!node) return null;
  const id = nextFactId();
  const label = text.length > 100 ? text.slice(0, 99) + '…' : text;
  node.facts.push({ id, label, text, date, relations });
  node.factCount = node.facts.length;
  return id;
}

function addEdge(source, target, type, weight = 1) {
  const key = `${source}|${target}|${type}`;
  if (edgeKeys.has(key) || source === target) return;
  edgeKeys.add(key);
  edges.push({ source, target, type, weight });
}

// 1. Core MSP Hub
addNode({
  id: 'msp-aldercrest',
  label: 'Aldercrest Technology Group',
  domain: 'systems',
  kind: 'project',
  node: 'msp-aldercrest',
  status: 'active',
  date: AS_OF,
  factCount: 0,
  path: 'demo/framework/msp_identity.md',
  size: 18,
  gravity: 0.95,
  facts: []
});
addFact('msp-aldercrest', `Fictional MSP documentation universe running ${clients.length} active demo clients (scaled from 100-client master roster).`);
addFact('msp-aldercrest', 'All client identities, domains, RFC 1918 networks, and vault:// references are 100% synthetic.');
addFact('msp-aldercrest', 'Tracks 35 flexible asset types across 8 standardized stack archetypes.');

// 2. Framework library nodes
const frameworkDocs = [
  { id: 'lib-asset-types', label: 'Flexible Asset Types (35)', path: 'demo/framework/asset_type_definitions.json', desc: 'Schema defining 35 structured MSP documentation asset types (locations, firewalls, backups, domains, vault refs).' },
  { id: 'lib-taxonomy', label: 'MSP Documentation Taxonomy', path: 'demo/framework/taxonomy.md', desc: 'Hierarchical classification of client records, standards, SOPs, runbooks, and compliance artifacts.' },
  { id: 'lib-sidebar', label: 'Portal Sidebar Layout', path: 'demo/framework/sidebar_layout.md', desc: 'Standardized navigation structure for technician lookup across client documentation.' }
];
for (const doc of frameworkDocs) {
  addNode({
    id: doc.id,
    label: doc.label,
    domain: 'library',
    kind: 'library',
    node: doc.id,
    status: 'active',
    date: AS_OF,
    factCount: 0,
    path: doc.path,
    size: 11,
    gravity: 0.55,
    facts: []
  });
  addFact(doc.id, doc.desc);
  addEdge(doc.id, 'msp-aldercrest', 'PART_OF', 1.2);
}

// 3. Seed the selected MSP clients + their internal structure
for (const c of clients) {
  const clientId = `client-${c.client_id.toLowerCase()}`;
  const isAtRisk = /at-risk|legacy/i.test(c.status);
  addNode({
    id: clientId,
    label: `${c.client_id} · ${c.display_name}`,
    domain: 'projects',
    kind: 'project',
    node: clientId,
    status: isAtRisk ? 'attention' : 'active',
    date: AS_OF,
    factCount: 0,
    path: `demo/clients/${c.client_id.toLowerCase()}/overview.md`,
    size: Math.min(16, 9 + Math.ceil(Number(c.site_count || 1))),
    gravity: isAtRisk ? 0.78 : 0.62,
    facts: []
  });

  addFact(clientId, `${c.legal_name} (${c.industry}) — ${c.service_tier} (${c.tier_name}), status: ${c.status}, maturity score ${c.maturity_score}/5.`);
  addFact(clientId, `Footprint: ${c.user_count} users, ${c.device_count} devices across ${c.site_count} site(s) in ${c.primary_region}; contract ${c.contract_start_date} to ${c.renewal_date}.`);
  addFact(clientId, `Stack archetype ${c.stack_archetype}; admin credential pointer: vault://${c.client_id.toLowerCase()}/firewall-admin.`);
  if (c.compliance_flags) {
    addFact(clientId, `Compliance obligations: ${c.compliance_flags}.`);
  }
  if (c.notes) {
    addFact(clientId, `Operational note: ${c.notes}`);
  }
  addEdge(clientId, 'msp-aldercrest', 'SERVED_BY', 1.5);

  // Stack archetype node
  if (c.stack_archetype) {
    const archId = `pattern-${slug(c.stack_archetype)}`;
    const dr = drMap.get(c.stack_archetype);
    if (!nodesMap.has(archId)) {
      addNode({
        id: archId,
        label: dr ? dr.heading : c.stack_archetype,
        domain: 'patterns',
        kind: 'pattern',
        node: archId,
        status: c.stack_archetype === 'ARCH-08' ? 'legacy' : 'active',
        date: AS_OF,
        factCount: 0,
        path: dr ? dr.file : 'demo/stacks/archetypes.md',
        size: 12,
        gravity: 0.68,
        facts: []
      });
      addFact(archId, dr ? dr.summary : `Standard MSP technology stack archetype ${c.stack_archetype}.`);
      addEdge(archId, 'msp-aldercrest', 'STANDARD_OF', 1.1);
    }
    addEdge(clientId, archId, 'RUNS_STACK', 1.4);
  }

  // Account manager & Technical lead nodes
  for (const [role, name] of [['Account Manager', c.account_manager], ['Technical Lead', c.technical_lead]]) {
    if (!name) continue;
    const personId = `person-${slug(name)}`;
    if (!nodesMap.has(personId)) {
      addNode({
        id: personId,
        label: name,
        domain: 'people',
        kind: 'person',
        node: personId,
        status: 'active',
        date: AS_OF,
        factCount: 0,
        path: `demo/team/${slug(name)}.md`,
        size: 10,
        gravity: 0.52,
        facts: []
      });
      addFact(personId, `${name} — ${role} at Aldercrest Technology Group.`);
      addEdge(personId, 'msp-aldercrest', 'MEMBER_OF', 1.0);
    }
    addEdge(clientId, personId, role === 'Account Manager' ? 'MANAGED_BY' : 'TECH_LEAD', 1.1);
  }

  // Primary region node
  if (c.primary_region) {
    const placeId = `place-${slug(c.primary_region)}`;
    if (!nodesMap.has(placeId)) {
      addNode({
        id: placeId,
        label: c.primary_region,
        domain: 'places',
        kind: 'place',
        node: placeId,
        status: 'active',
        date: AS_OF,
        factCount: 0,
        path: `demo/regions/${slug(c.primary_region)}.md`,
        size: 9,
        gravity: 0.42,
        facts: []
      });
      addFact(placeId, `Regional service area covering Aldercrest clients in ${c.primary_region}.`);
    }
    addEdge(clientId, placeId, 'LOCATED_IN', 0.9);
  }

  // Industry topic node
  if (c.industry) {
    const indId = `topic-ind-${slug(c.industry)}`;
    if (!nodesMap.has(indId)) {
      addNode({
        id: indId,
        label: c.industry,
        domain: 'topics',
        kind: 'topic',
        node: indId,
        status: 'active',
        date: AS_OF,
        factCount: 0,
        path: `demo/industries/${slug(c.industry)}.md`,
        size: 10,
        gravity: 0.48,
        facts: []
      });
      addFact(indId, `Industry vertical served by Aldercrest Technology Group: ${c.industry}.`);
    }
    addEdge(clientId, indId, 'IN_INDUSTRY', 1.0);
  }

  // Compliance topic nodes
  if (c.compliance_flags) {
    for (const flag of c.compliance_flags.split(';').map((s) => s.trim()).filter(Boolean)) {
      const compId = `topic-comp-${slug(flag)}`;
      if (!nodesMap.has(compId)) {
        addNode({
          id: compId,
          label: flag,
          domain: 'topics',
          kind: 'topic',
          node: compId,
          status: 'active',
          date: AS_OF,
          factCount: 0,
          path: `demo/compliance/${slug(flag)}.md`,
          size: 11,
          gravity: 0.65,
          facts: []
        });
        addFact(compId, `Regulatory/security compliance requirement tracked across regulated clients: ${flag}.`);
        addEdge(compId, 'lib-taxonomy', 'GOVERNED_BY', 1.0);
      }
      addEdge(clientId, compId, 'SUBJECT_TO', 1.3);
    }
  }
}

const nodes = Array.from(nodesMap.values());
const totalFacts = nodes.reduce((sum, n) => sum + n.facts.length, 0);

const coreFacts = [
  { id: 'C-0001', label: 'Aldercrest Technology Group synthetic MSP demo universe', text: `Loaded ${clients.length} of 100 fictional client organizations with full stack, team, region, and compliance topology.`, date: AS_OF },
  { id: 'C-0002', label: 'Zero personal data guarantee', text: 'All entities, vault references, and operational notes come strictly from demo/clients/master/clients.csv.', date: AS_OF },
  { id: 'C-0003', label: 'Legacy ARCH-08 remediation radar', text: 'Clients on ARCH-08 (Rossi Foundation, Clearwaterline Chartered Accountants) are flagged for migration to ARCH-01.', date: AS_OF }
];

const graph = {
  demo: true, // synthetic data: portal shows the Demo data badge
  nodes,
  edges,
  lifecycle: {
    asOf: AS_OF,
    active: totalFacts,
    dormant: 0,
    superseded: 0,
    contested: 0
  },
  coreFacts,
  redirects: {}
};

const census = {
  generatedFrom: 'synthetic-msp-demo-v1',
  facts: {
    total: totalFacts,
    active: totalFacts,
    contested: 0,
    superseded: 0,
    dormant: 0,
    live: totalFacts
  },
  graph: {
    nodes: nodes.length,
    edges: edges.length,
    hubs: 6,
    core: 1,
    coreFacts: coreFacts.length,
    projected: { skills: 0, dictionaries: 0, questions: 0 },
    factsAsNodes: totalFacts,
    things: nodes.length,
    factsInThings: totalFacts
  },
  droppedEdges: 0
};

const liveState = {
  v: 1,
  beat: 1,
  ts: new Date().toISOString(),
  head: 'synthetic-msp-demo',
  nodes: nodes.length,
  inbox: 0,
  fail: 0,
  echo_c: 0,
  echo_d: 2,
  echo_touched: ['client-cl-003', 'client-cl-009'],
  touched: ['client-cl-003', 'client-cl-009', 'pattern-arch-08'],
  demands: [
    { id: 'D-001', headline: 'ARCH-08 legacy stack detected on CL-003 & CL-009 — plan migration to ARCH-01', severity: 'amber' },
    { id: 'D-002', headline: 'CL-009 Clearwaterline marked at-risk ahead of tax-season change freeze', severity: 'amber' }
  ],
  arrivals: [],
  core: {
    focus: [
      { label: `Synthetic MSP demo active: ${clients.length} clients, ${nodes.length} graph nodes, ${edges.length} links`, why: 'initial demo seed verified' },
      { label: 'Legacy ARCH-08 clients (CL-003, CL-009) queued for modernization to ARCH-01', why: 'mesh echo surfaced legacy stack links' },
      { label: 'Regulated healthcare & PCI clients (CL-004, CL-006, CL-007, CL-009) mapped to compliance controls', why: 'compliance graph coverage' }
    ],
    open_questions: 0,
    last_think: new Date().toISOString()
  },
  activity: [],
  formation: [],
  health: {
    ask: { today: 0 },
    semantic: { rows: totalFacts }
  },
  sync: { state: 'idle', words: 'Synthetic MSP dataset loaded' }
};

const syncStatus = {
  v: 2,
  at: new Date().toISOString(),
  state: 'idle',
  words: `Synthetic MSP demo synced (${clients.length} clients)`,
  dial: { percent: 100, label: 'synced' },
  pending: { captures: 0, bytes: 0, peek: [] },
  last: { at: new Date().toISOString(), captures: clients.length, bytes: 0, duration_s: 1 },
  estimate: { avg_bps: 0, eta_words: '-' },
  watch: { mode: 'local-demo', check_every: 'manual', trigger: 'npm run build:demo' },
  step: 'idle'
};

const phases = {
  v: 1,
  current: 'demo-seed',
  phases: [
    { id: 'phase-1', name: 'Synthetic MSP Seed (10 Clients)', status: 'active', summary: '10 fictional Aldercrest MSP clients wired into the 3D knowledge graph.' },
    { id: 'phase-2', name: 'Full 100-Client Universe', status: 'planned', summary: 'Scale generator to all 100 clients with per-client asset records and narratives.' },
    { id: 'phase-3', name: 'Live Self-Healing Engine', status: 'planned', summary: 'Connect local heartbeat, mesh echo, and automated documentation hygiene checks.' }
  ]
};

const devProgress = {
  v: 1,
  updatedAt: new Date().toISOString(),
  milestones: [
    { title: 'Clean repo consolidation into second-brain-main', status: 'done' },
    { title: `Synthetic MSP portal graph (${clients.length} clients)`, status: 'done' },
    { title: 'Local live portal verification', status: 'in_progress' }
  ]
};

writeFileSync(path.join(PORTAL, 'graph.json'), JSON.stringify(graph, null, 2));
writeFileSync(path.join(PORTAL, 'census.json'), JSON.stringify(census, null, 2));
writeFileSync(path.join(PORTAL, 'live-state.json'), JSON.stringify(liveState, null, 2));
writeFileSync(path.join(PORTAL, 'sync-status.json'), JSON.stringify(syncStatus, null, 2));
writeFileSync(path.join(PORTAL, 'aliases.json'), JSON.stringify({}, null, 2));
writeFileSync(path.join(PORTAL, 'phases.json'), JSON.stringify(phases, null, 2));
writeFileSync(path.join(PORTAL, 'dev-progress.json'), JSON.stringify(devProgress, null, 2));
// Growth timeline row in the format portal/app.js parseHistory reads:
// a genesis row carrying every synthetic node/edge id, so the clock button
// shows Beat 1 instead of "History unavailable". graph_blob is the git blob
// hash of the graph.json bytes written above.
const graphJson = JSON.stringify(graph, null, 2);
const graphBlob = createHash('sha1').update('blob ' + Buffer.byteLength(graphJson) + '\0' + graphJson).digest('hex');
writeFileSync(
  path.join(PORTAL, 'graph-history.jsonl'),
  JSON.stringify({
    v: 1, beat: 1, at: liveState.ts, genesis: true,
    born_nodes: nodes.map((n) => n.id).sort(),
    born_edges: edges.map((e) => [e.source, e.target, e.type]).sort(),
    died_nodes: [],
    counts: { nodes: nodes.length, edges: edges.length, facts: totalFacts },
    graph_blob: graphBlob,
  }) + '\n'
);

// Build knowledge-base.json from portal/knowledge-base/*.md
execFileSync(process.execPath, [path.join(PORTAL, 'build-kb.mjs')], { stdio: 'inherit' });

console.log(`Built synthetic MSP portal: ${clients.length} clients -> ${nodes.length} nodes, ${edges.length} edges, ${totalFacts} facts.`);
