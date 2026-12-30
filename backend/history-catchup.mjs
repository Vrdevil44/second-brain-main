// H1 catch-up row. Pure: given the served base history rows and the repo
// graph, return one v1 row recording exactly what the history has not yet
// recorded, or null. Computed at serve time by server.mjs; never written to
// the base file, so it disappears once the repo's own history catches up.
const edgeKey = (s, t, ty) => s + '>' + t + '>' + ty;

export function computeCatchupRow(baseRows, graph, graphBlob) {
  if (!Array.isArray(baseRows) || !baseRows.length || !graph) return null;
  const gNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const gEdges = Array.isArray(graph.edges) ? graph.edges : [];

  const alive = new Set();
  const edgesSeen = new Set();
  for (const r of baseRows) {
    for (const id of r.born_nodes) alive.add(id);
    for (const id of r.died_nodes) alive.delete(id);
    for (const e of r.born_edges) edgesSeen.add(edgeKey(e[0], e[1], e[2]));
  }
  const head = baseRows[baseRows.length - 1];

  const graphIds = new Set(gNodes.map((n) => String(n.id)));
  for (const id of alive) if (!graphIds.has(id)) return null; // graph behind: never invent a shrink row
  if (gNodes.length < head.counts.nodes || gEdges.length < head.counts.edges) return null;

  const bornNodes = [...graphIds].filter((id) => !alive.has(id)).sort();
  const seen = new Set();
  const bornEdges = [];
  for (const e of gEdges) {
    const k = edgeKey(e.source, e.target, e.type);
    if (edgesSeen.has(k) || seen.has(k)) continue;
    seen.add(k);
    bornEdges.push([e.source, e.target, e.type]);
  }
  bornEdges.sort((a, b) => (a[0] + a[1] + a[2] < b[0] + b[1] + b[2] ? -1 : 1));

  if (!bornNodes.length && gNodes.length === head.counts.nodes && gEdges.length === head.counts.edges) return null;

  return {
    v: 1,
    beat: head.beat + 1,
    at: new Date().toISOString(),
    born_nodes: bornNodes,
    died_nodes: [],
    born_edges: bornEdges,
    counts: { nodes: gNodes.length, edges: gEdges.length },
    graph_blob: graphBlob,
    catchup: true,
  };
}
