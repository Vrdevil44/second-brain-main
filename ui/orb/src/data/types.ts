// Shapes the view uses. Same as the design's BRAIN data layer, but typed.
export type FactState = 'fresh' | 'stale' | 'missing' | 'alarm';

export interface Region { id: string; name: string; color: string }

export interface Fact {
  id: number;
  nodeId: string;
  region: string;        // region name
  kind: string;
  key: string;
  value: string;
  source: string;
  daysSinceVerified: number;
  state: FactState;      // computed by the source, never stored
}

export interface Answered { before: Fact; after: Fact }
export interface Edge { from: string; to: string; kind: string }
export interface Ask { id: string; factId: number; question: string }
export interface HistoryItem { ts: string; action: string; detail: string; canUndo: boolean }

export interface BrainState {
  regions: Region[];
  facts: Fact[];
  edges: Edge[];
  asks: Ask[];
  coherence: number;
  fresh: number;
  feeds: number;
}
