import type { DataSource } from './DataSource';
import type { BrainState } from './types';

/**
 * Graph shape the UI reads. It mirrors the coming GET /api/msp/graph payload:
 * nodes with a fresh / stale / missing state, age in days, and the open question (if any).
 * `flagged` marks a node that was raised as a problem, not just old.
 * Only the synthetic mock below is wired in. No network call exists in this file.
 */
export type NodeState = 'fresh' | 'stale' | 'missing';
export interface GraphNode { id: number; label: string; region: string; state: NodeState; flagged: boolean; missingInfo: boolean; ageDays: number; question: string | null }
export interface GraphPayload { nodes: GraphNode[] }
export interface GraphSource { loadGraph(): Promise<GraphPayload> }

export function toGraph(st: BrainState): GraphPayload {
  const nodes = st.facts.map((f): GraphNode => ({
    id: f.id, label: f.key, region: f.region,
    state: f.state === 'fresh' ? 'fresh' : f.state === 'missing' ? 'missing' : 'stale',
    flagged: f.state === 'alarm', missingInfo: f.state === 'missing' || f.missingInfo === true,
    ageDays: f.daysSinceVerified,
    question: st.asks.find((a) => a.factId === f.id)?.question ?? null,
  }));
  return { nodes };
}

/** Local synthetic graph, derived from the synthetic source. */
export class MockGraphSource implements GraphSource {
  constructor(private readonly data: Pick<DataSource, 'loadState'>) {}
  async loadGraph(): Promise<GraphPayload> { return toGraph(await this.data.loadState()); }
}

// The one switch: later, return an HTTP graph source here when VITE_BOX_URL is set (in .env.local, never committed).
export function createGraphSource(data: DataSource): GraphSource {
  return new MockGraphSource(data);
}
