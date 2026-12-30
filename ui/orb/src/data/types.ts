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
  missingInfo?: boolean; // the backend's missing-information flag (can be set on a stale record)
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

export type RecordStatus = 'active' | 'attention' | 'remediation';
/** One client record, as the detail and edit view reads it. Same shape live or mock. */
export interface RecordDetail {
  factId: number;
  label: string;
  state: 'fresh' | 'stale' | 'missing';
  ageDays: number;
  lastVerified: string | null;     // YYYY-MM-DD
  status: RecordStatus | null;
  complianceReviewed: boolean;
  migrationPlanConfirmed: boolean;
  notes: string | null;
  domain: string | null;
  question: string | null;
}
/** The only fields an edit may carry. Mirrors the backend allow-list. */
export interface RecordPatch {
  name?: string;
  domain?: string;
  notes?: string;
  lastVerified?: string;
  complianceReviewed?: boolean;
  migrationPlanConfirmed?: boolean;
  status?: RecordStatus;
}

/** Backend health, as the small dot shows it. `unavailable`: the backend is up but has no health endpoint yet. */
export interface Health { kind: 'ok' | 'unavailable' | 'down' | 'mock'; uptimeSeconds: number | null; records: number | null; /** persisted, seed-only or corrupt-fallback, when the backend says */ state?: string | null; /** the backend requires a write token for answers and edits (null: it did not say) */ writeAuth?: boolean | null }

/** A synthetic export, ready to save as a file. `origin` says where it came from: the backend, or the labelled offline sample. */
export interface ExportFile { filename: string; json: string; origin: 'live' | 'mock'; recordCount: number }
