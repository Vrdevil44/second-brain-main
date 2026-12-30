import type { DataSource } from './DataSource';
import { LiveSource } from './LiveSource';
import { MspDown } from './msp';
import { SyntheticSource } from './SyntheticSource';
import type { Answered, BrainState, Fact, HistoryItem } from './types';

export type Mode = 'live' | 'mock';

/**
 * Live backend first, local synthetic mock automatically when the backend is down.
 * Every loadState tries the backend again, so it recovers on its own. The UI shows `mode`.
 */
export class HybridSource implements DataSource {
  mode: Mode = 'mock';
  private listeners: Array<(m: Mode) => void> = [];

  constructor(private readonly live: LiveSource, private readonly mock: DataSource = new SyntheticSource()) {}

  onMode(cb: (m: Mode) => void) { this.listeners.push(cb); }
  private set(m: Mode) { if (m !== this.mode) { this.mode = m; this.listeners.forEach((l) => l(m)); } }
  get summary() { return this.mode === 'live' ? this.live.summary : null; }

  async loadState(): Promise<BrainState> {
    try { const s = await this.live.loadState(); this.set('live'); return s; }
    catch (e) { if (!(e instanceof MspDown)) throw e; this.set('mock'); return this.mock.loadState(); }
  }
  async answerFact(factId: number, answer: string): Promise<Answered | null> {
    if (this.mode === 'mock') return this.mock.answerFact(factId, answer);
    try { return await this.live.answerFact(factId, answer); }
    catch (e) { if (e instanceof MspDown) { this.set('mock'); throw new MspDown('Backend offline. Showing sample data.'); } throw e; }
  }
  private pick(): DataSource { return this.mode === 'live' ? this.live : this.mock; }
  feedFact(t: string): Promise<Fact | null> { return this.pick().feedFact(t); }
  confirmAsk(id: string): Promise<Fact | null> { return this.pick().confirmAsk(id); }
  searchFacts(q: string): Promise<Fact[]> { return this.pick().searchFacts(q); }
  /** Answers only, newest first. Live changelog when up; on the mock, the answers given on this page. */
  async getHistory(limit = 8): Promise<HistoryItem[]> {
    if (this.mode === 'live') {
      try { return await this.live.getHistory(limit); }
      catch (e) { if (!(e instanceof MspDown)) throw e; this.set('mock'); }
    }
    return (await this.mock.getHistory()).filter((h) => h.action === 'Answered').slice(0, limit);
  }
  undoLastFeed(): Promise<boolean> { return this.pick().undoLastFeed(); }
  reset(): Promise<void> { return this.pick().reset(); }
}
