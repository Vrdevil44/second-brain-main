import type { Answered, BrainState, ExportFile, Fact, Health, HistoryItem, RecordDetail, RecordPatch } from './types';

// The only door between the view and any data. Always async, so a network
// source (the box) can replace the synthetic one without touching the UI.
export interface DataSource {
  loadState(): Promise<BrainState>;
  feedFact(text: string): Promise<Fact | null>;
  confirmAsk(askId: string): Promise<Fact | null>;
  /** Answer a stale or missing fact. Local state only. Null if blank or nothing to answer. */
  answerFact(factId: number, answer: string): Promise<Answered | null>;
  /** Record detail for the panel. Null if the fact is unknown. */
  getRecord(factId: number): Promise<RecordDetail | null>;
  /** Save allow-listed fields. Throws a short, safe message when refused. */
  patchRecord(factId: number, patch: RecordPatch): Promise<RecordDetail | null>;
  /** Ids of the facts matching a text search, from the server when it can, else null (the page then filters what it has). */
  searchRecords(query: string): Promise<Set<number> | null>;
  getHealth(): Promise<Health>;
  searchFacts(query: string): Promise<Fact[]>;
  /** Newest first. `limit` caps the list. */
  getHistory(limit?: number): Promise<HistoryItem[]>;
  /** A synthetic export as JSON text. Live: the backend's own export. Offline: a labelled sample of the built-in data. */
  exportSnapshot(): Promise<ExportFile>;
  undoLastFeed(): Promise<boolean>;
  reset(): Promise<void>;
}
