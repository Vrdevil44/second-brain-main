// Unified Graph Construction Service — builds ONE deterministic brain graph
// combining: Core intelligence -> Synthetic MSP client records + Documentation Core
// (organizations -> domains -> documents/passwords/configurations/+revisions) + Screen Hands procedures.
// Synthetic data only; never loads portal/knowledge-base.json or plaintext secrets.

import { createHash } from "node:crypto";
import { buildSyntheticOrbGraph, DEFAULT_WINDOW_DAYS } from "./msp-self-healing.mjs";
import { buildDocBrainGraph } from "./msp-doc-core.mjs";
import { listProcedures } from "./screen-hands.mjs";

export function buildUnifiedBrainGraph({
  graph,
  stateFile,
  changelogFile,
  docStoreFile,
  proceduresFile,
  includeRevisions = false,
  windowDays = DEFAULT_WINDOW_DAYS,
  asOf
} = {}) {
  const mspGraph = buildSyntheticOrbGraph({ graph, stateFile, changelogFile, windowDays, asOf });
  if (!mspGraph.ok) return mspGraph;

  const docGraph = buildDocBrainGraph({ storeFile: docStoreFile, includeRevisions });
  const procs = listProcedures({ storeFile: proceduresFile });

  const nodeMap = new Map();
  const edgeMap = new Map();

  const addNode = (n) => {
    if (!n || !n.id) return;
    if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
  };
  const addEdge = (source, target, relation) => {
    if (!source || !target) return;
    const key = `${source}|${target}|${relation || "LINKED"}`;
    if (!edgeMap.has(key)) edgeMap.set(key, { source, target, relation: relation || "LINKED" });
  };

  // Single core hub
  addNode({
    id: "core",
    name: "Core Intelligence",
    label: "Core Intelligence",
    domain: "core",
    kind: "core",
    status: "active"
  });

  // 1) Synthetic MSP living-documentation nodes & edges
  for (const n of mspGraph.nodes || []) {
    addNode({ ...n, layer: "msp" });
    if (n.type === "client" || n.domain === "clients") {
      addEdge("core", n.id, "MONITORS_CLIENT");
    }
  }
  for (const e of mspGraph.edges || []) {
    addEdge(e.source, e.target, e.relation || "RELATED");
  }

  // 2) Documentation Core nodes & edges (organizations -> domains -> end nodes)
  for (const n of docGraph.nodes || []) {
    addNode({ ...n, layer: "doc-core" });
    if (n.kind === "organization") {
      addEdge("core", n.id, "REMEMBERS_ORG");
    }
  }
  for (const e of docGraph.edges || []) {
    addEdge(e.source, e.target, e.relation || "CONTAINS");
  }

  // 3) Screen Hands procedures hub & procedure nodes
  if ((procs.procedures || []).length > 0) {
    addNode({
      id: "hub-screen-hands",
      name: "Screen Hands Procedures",
      label: "Screen Hands Procedures",
      domain: "automation",
      kind: "domain-hub",
      layer: "screen-hands",
      status: "active"
    });
    addEdge("core", "hub-screen-hands", "HAS_CAPABILITY");
    for (const p of procs.procedures) {
      addNode({
        id: p.procedureId,
        name: p.name,
        label: p.name,
        domain: "automation",
        kind: "procedure",
        layer: "screen-hands",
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

  return {
    ok: true,
    status: 200,
    source: "unified-graph-builder",
    builtAt: new Date().toISOString(),
    fingerprint,
    includeRevisions: Boolean(includeRevisions),
    nodeCount: nodes.length,
    edgeCount: edges.length,
    counts: {
      msp: mspGraph.counts,
      docCore: docGraph.counts,
      procedures: procs.count || 0
    },
    nodes,
    edges
  };
}
