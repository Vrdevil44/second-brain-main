// Unified Graph Construction Service — builds ONE deterministic brain graph
// enforcing the explicit hierarchy:
//   Core -> Company -> Clients -> projects / contacts / environments / sub-clients
// Combines synthetic MSP client records + Documentation Core (orgs -> domains/projects/
// environments/passwords/configs/+revisions) + Screen Hands procedures.
// Synthetic data only; never loads portal/knowledge-base.json or plaintext secrets.

import { createHash } from "node:crypto";
import { buildSyntheticOrbGraph, DEFAULT_WINDOW_DAYS } from "./msp-self-healing.mjs";
import { buildDocBrainGraph, loadDocStore } from "./msp-doc-core.mjs";
import { listProcedures } from "./screen-hands.mjs";

export const GRAPH_HIERARCHY = [
  "core",
  "company",
  "clients",
  "projects|contacts|environments|sub-clients"
];

export function buildUnifiedBrainGraph({
  graph,
  stateFile,
  changelogFile,
  docStoreFile,
  proceduresFile,
  v2Counts = null,
  includeRevisions = false,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const mspGraph = buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays, asOf });
  if (!mspGraph.ok) return mspGraph;

  const docGraph = buildDocBrainGraph({ storeFile: docStoreFile, includeRevisions });
  const docStore = loadDocStore(docStoreFile);
  const procs = listProcedures({ storeFile: proceduresFile });

  const nodeMap = new Map();
  const edgeMap = new Map();

  const addNode = (n) => {
    if (!n || !n.id) return;
    if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
  };
  const addEdge = (source, target, relation) => {
    if (!source || !target || source === target) return;
    const key = `${source}|${target}|${relation || "LINKED"}`;
    if (!edgeMap.has(key)) edgeMap.set(key, { source, target, relation: relation || "LINKED" });
  };

  // Level 0: Core Intelligence
  addNode({
    id: "core",
    name: "Core Intelligence",
    label: "Core Intelligence",
    domain: "core",
    kind: "core",
    level: 0,
    status: "active"
  });

  // Level 1: Company Hub
  addNode({
    id: "company-msp",
    name: "MSP Company",
    label: "MSP Company",
    domain: "company",
    kind: "company",
    level: 1,
    status: "active"
  });
  addEdge("core", "company-msp", "OWNS_COMPANY");

  // Level 2: Clients Hub
  addNode({
    id: "hub-clients",
    name: "Clients",
    label: "Clients",
    domain: "clients",
    kind: "domain-hub",
    level: 2,
    status: "active"
  });
  addEdge("company-msp", "hub-clients", "HAS_CLIENTS");

  // 1) Synthetic MSP nodes & edges (every client connects under Core -> Company -> Clients)
  const clientNodeIds = new Set();
  for (const n of mspGraph.nodes || []) {
    const isClient = n.type === "client" || n.domain === "clients" || String(n.id).startsWith("client-");
    const subKind = isClient
      ? "client"
      : n.type === "person"
        ? "contact"
        : (n.type === "place" || n.type === "stack" || n.type === "tool")
          ? "environment"
          : "project";
    addNode({ ...n, layer: "msp", hierarchyKind: subKind, level: isClient ? 3 : 4 });
    if (isClient) {
      clientNodeIds.add(n.id);
      addEdge("hub-clients", n.id, "HAS_CLIENT");
    }
  }
  for (const e of mspGraph.edges || []) {
    const srcIsClient = clientNodeIds.has(e.source);
    const tgtNode = nodeMap.get(e.target);
    let rel = e.relation || "RELATED";
    if (srcIsClient && tgtNode) {
      if (tgtNode.hierarchyKind === "contact") rel = e.relation || "HAS_CONTACT";
      else if (tgtNode.hierarchyKind === "environment") rel = e.relation || "HAS_ENVIRONMENT";
      else if (tgtNode.hierarchyKind === "project") rel = e.relation || "HAS_PROJECT";
    }
    addEdge(e.source, e.target, rel);
  }

  // 2) Documentation Core nodes & edges (organizations -> domains/environments/projects/sub-clients)
  for (const n of docGraph.nodes || []) {
    const isOrg = n.kind === "organization";
    const hKind = isOrg
      ? "client"
      : n.kind === "configuration"
        ? "environment"
        : n.kind === "document"
          ? "project"
          : n.kind === "password-pointer"
            ? "environment"
            : "domain-hub";
    addNode({ ...n, layer: "doc-core", hierarchyKind: hKind, level: isOrg ? 3 : 4 });
    if (isOrg) {
      clientNodeIds.add(n.id);
      addEdge("hub-clients", n.id, "HAS_CLIENT");
    }
  }
  for (const e of docGraph.edges || []) {
    addEdge(e.source, e.target, e.relation || "CONTAINS");
  }

  // Multi-site organizations get explicit sub-client / site branch nodes under the client
  for (const org of docStore.organizations || []) {
    if (Array.isArray(org.sites) && org.sites.length > 0) {
      for (const site of org.sites) {
        const siteId = `site-${org.orgId}-${String(site).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        addNode({
          id: siteId,
          name: `${org.name} · ${site}`,
          label: `${site} (Site)`,
          domain: "clients",
          kind: "sub-client",
          hierarchyKind: "sub-client",
          orgId: org.orgId,
          level: 4,
          layer: "doc-core",
          status: "active"
        });
        addEdge(org.orgId, siteId, "HAS_SUB_CLIENT");
      }
    }
  }

  // 3) Screen Hands procedures hub & procedure nodes under Company
  if ((procs.procedures || []).length > 0) {
    addNode({
      id: "hub-screen-hands",
      name: "Screen Hands Procedures",
      label: "Screen Hands Procedures",
      domain: "automation",
      kind: "domain-hub",
      hierarchyKind: "project",
      layer: "screen-hands",
      level: 2,
      status: "active"
    });
    addEdge("company-msp", "hub-screen-hands", "HAS_CAPABILITY");
    for (const p of procs.procedures) {
      addNode({
        id: p.procedureId,
        name: p.name,
        label: p.name,
        domain: "automation",
        kind: "procedure",
        hierarchyKind: "project",
        layer: "screen-hands",
        level: 3,
        status: p.lastVerified ? "verified" : "draft",
        stepCount: Array.isArray(p.steps) ? p.steps.length : 0
      });
      addEdge("hub-screen-hands", p.procedureId, "HAS_PROCEDURE");
    }
  }

  const nodes = Array.from(nodeMap.values()).sort((a, b) => a.id.localeCompare(b.id));
  const edges = Array.from(edgeMap.values()).sort((a, b) =>
    `${a.source}|${a.target}|${a.relation}`.localeCompare(`${b.source}|${b.target}|${b.relation}`)
  );

  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ nodes: nodes.map((n) => [n.id, n.status || "", n.state || ""]), edges }))
    .digest("hex")
    .slice(0, 16);

  const canonical = v2Counts && typeof v2Counts === "object"
    ? {
        source: "v2-event-store",
        things: Number(v2Counts.things) || 0,
        relations: Number(v2Counts.relations) || 0,
        facts: Number(v2Counts.facts) || 0,
        openAsks: Number(v2Counts.openAsks) || 0,
        openHeals: Number(v2Counts.openHeals) || 0
      }
    : null;

  return {
    ok: true,
    status: 200,
    source: "unified-graph-builder",
    builtAt: new Date().toISOString(),
    fingerprint,
    ...(canonical ? { canonical } : {}),
    hierarchy: GRAPH_HIERARCHY,
    hierarchySummary: {
      coreId: "core",
      companyId: "company-msp",
      clientsHubId: "hub-clients",
      clientCount: clientNodeIds.size
    },
    includeRevisions: Boolean(includeRevisions),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    counts: {
      ...(canonical ? { canonical } : {}),
      msp: mspGraph.counts,
      docCore: docGraph.counts,
      procedures: procs.count || 0
    },
    nodes,
    edges
  };
}
