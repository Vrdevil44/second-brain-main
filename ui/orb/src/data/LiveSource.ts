import type { DataSource } from './DataSource';
import { answeredFrom, MspDown, MspRefused, mspToState, parseAnswer, parseChangelog, parseGraph, parseQuestions, parseSummary, type MspSummary } from './msp';
import type { Answered, BrainState, Fact, HistoryItem } from './types';

type Fetch = typeof fetch;
const REFUSALS: Record<number, string> = { 400: 'Type an answer first.', 404: 'That record is gone.', 413: 'That answer is too long.', 422: 'That looks like a secret. Not saved.' };

/** Reads the synthetic MSP backend over loopback. Throws MspDown when it cannot be reached or sends something unexpected. */
export class LiveSource implements DataSource {
  private ids = new Map<number, string>();
  private facts = new Map<number, Fact>();
  private labels = new Map<string, string>();
  /** Server-side summary from the last successful load (for reconciling the strip). */
  summary: MspSummary | null = null;

  constructor(private readonly base: string, private readonly doFetch: Fetch = (...a) => fetch(...a), private readonly timeoutMs = 3000) {}

  private async call(path: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.doFetch(this.base + path, { ...init, signal: ctl.signal, cache: 'no-store' });
      let body: unknown = null;
      try { body = await res.json(); } catch { body = null; }
      return { status: res.status, body };
    } catch (e) {
      throw new MspDown(e instanceof Error ? e.message : 'network');
    } finally { clearTimeout(timer); }
  }

  async loadState(): Promise<BrainState> {
    // The strip, queue and orb all come from one fresh read of graph, summary and questions.
    const [g, m, q] = await Promise.all([this.call('/api/msp/graph'), this.call('/api/msp/summary'), this.call('/api/msp/questions?limit=50')]);
    if (g.status !== 200 || m.status !== 200 || q.status !== 200) throw new MspDown(`http ${g.status}/${m.status}/${q.status}`);
    const graph = parseGraph(g.body), summary = parseSummary(m.body);
    const { state, ids } = mspToState(graph, parseQuestions(q.body));
    this.labels = new Map(graph.nodes.map((n) => [n.id, n.label]));
    this.ids = ids; this.summary = summary; this.facts = new Map(state.facts.map((f) => [f.id, f]));
    return state;
  }

  async answerFact(factId: number, answer: string): Promise<Answered | null> {
    const text = answer.trim(), clientId = this.ids.get(factId), prev = this.facts.get(factId);
    if (!text || !clientId || !prev || prev.state === 'fresh') return null;
    const r = await this.call('/api/msp/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, answer: text }) });
    if (r.status >= 400 && r.status < 500) throw new MspRefused(REFUSALS[r.status] ?? 'Not saved.');
    if (r.status !== 200) throw new MspDown(`http ${r.status}`);
    return answeredFrom(prev, parseAnswer(r.body));
  }

  // Not part of the live contract yet.
  async feedFact(): Promise<Fact | null> { return null; }
  async confirmAsk(): Promise<Fact | null> { return null; }
  async searchFacts(): Promise<Fact[]> { return []; }
  /** Newest first, answers only. Shows which record, and when. */
  async getHistory(limit = 8): Promise<HistoryItem[]> {
    const r = await this.call(`/api/msp/changelog?limit=${Math.max(1, Math.min(200, Math.floor(limit)))}`);
    if (r.status !== 200) throw new MspDown(`http ${r.status}`);
    return parseChangelog(r.body).map((c) => ({ ts: c.at, action: 'Answered', detail: this.labels.get(c.clientId) ?? c.clientId, canUndo: false }));
  }
  async undoLastFeed(): Promise<boolean> { return false; }
  async reset(): Promise<void> {}
}
