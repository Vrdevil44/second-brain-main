import type { Answered, BrainState, Fact, HistoryItem } from './types';

// The only door between the view and any data. Always async, so a network
// source (the box) can replace the synthetic one without touching the UI.
export interface DataSource {
  loadState(): Promise<BrainState>;
  feedFact(text: string): Promise<Fact | null>;
  confirmAsk(askId: string): Promise<Fact | null>;
  /** Answer a stale or missing fact. Local state only. Null if blank or nothing to answer. */
  answerFact(factId: number, answer: string): Promise<Answered | null>;
  searchFacts(query: string): Promise<Fact[]>;
  /** Newest first. `limit` caps the list. */
  getHistory(limit?: number): Promise<HistoryItem[]>;
  undoLastFeed(): Promise<boolean>;
  reset(): Promise<void>;
}
