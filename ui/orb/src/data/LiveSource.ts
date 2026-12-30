import type { DataSource } from './DataSource';
import { localDate } from '../ui/ago';
import { validatePatch } from './validate';
import { answeredFrom, MspAuth, MspDown, MspRefused, mspToState, parseAnswer, parseChangelog, parseGraph, parseQuestions, parseHealth, parseRecord, parseRecordList, parseSummary, type MspSummary } from './msp';
import type { Answered, BrainState, ExportFile, Fact, Health, HistoryItem, RecordDetail, RecordPatch } from './types';

type Fetch = typeof fetch;
/** Plain messages for the backend's PATCH error codes. */
function refusal(status: number, body: unknown): string {
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const field = typeof b['field'] === 'string' ? b['field'] : '';
  if (status === 404) return 'That record is gone.';
  if (status === 409) return 'That name is already used. Nothing changed.';
  if (status === 429) return 'Too many edits. Try again in a minute.';
  if (status === 413) return 'Notes are too long (1000 max).';
  if (status === 422) return 'That looks like a secret. Not saved.';
  switch (b['error']) {
    case 'unknown_field': return "That field can't be edited.";
    case 'name_too_long': return 'Name is too long (120 max).';
    case 'empty_value': return field === 'notes' ? "Notes can't be empty." : field === 'name' ? "Name can't be empty." : "That value can't be empty.";
    case 'invalid_type': return 'That switch must be on or off.';
    case 'invalid_date': return 'Use a date like 2026-12-29.';
    case 'invalid_value': return field === 'domain' ? 'Pick one of the listed domains.' : 'Pick active, attention or remediation.';
    default: return 'Not saved.';
  }
}
const REFUSALS: Record<number, string> = { 400: 'Type an answer first.', 404: 'That record is gone.', 413: 'That answer is too long.', 422: 'That looks like a secret. Not saved.' };

/** Reads the synthetic MSP backend over loopback. Throws MspDown when it cannot be reached or sends something unexpected. */
export class LiveSource implements DataSource {
  private ids = new Map<number, string>();
  private facts = new Map<number, Fact>();
  private labels = new Map<string, string>();
  /** Names the user just saved, kept for this session in case the graph still carries the old label. Dropped once the graph agrees. */
  private renames = new Map<string, string>();
  /** Server-side summary from the last successful load (for reconciling the strip). */
  summary: MspSummary | null = null;

  constructor(private readonly base: string, private readonly doFetch: Fetch = (...a) => fetch(...a), private readonly timeoutMs = 3000, private readonly token: () => string | null = () => null) {}

  /** JSON headers for a write, plus the write token when one is stored. Never used for reads. */
  private writeHeaders(): Record<string, string> {
    const t = this.token();
    return t ? { 'Content-Type': 'application/json', 'x-msp-write-token': t } : { 'Content-Type': 'application/json' };
  }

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
    for (const n of graph.nodes) { const nm = this.renames.get(n.id); if (nm === undefined) continue; if (n.label === nm) this.renames.delete(n.id); else n.label = nm; }
    const { state, ids } = mspToState(graph, parseQuestions(q.body));
    this.labels = new Map(graph.nodes.map((n) => [n.id, n.label]));
    this.ids = ids; this.summary = summary; this.facts = new Map(state.facts.map((f) => [f.id, f]));
    return state;
  }

  async answerFact(factId: number, answer: string): Promise<Answered | null> {
    const text = answer.trim(), clientId = this.ids.get(factId), prev = this.facts.get(factId);
    if (!text || !clientId || !prev || prev.state === 'fresh') return null;
    const r = await this.call('/api/msp/answer', { method: 'POST', headers: this.writeHeaders(), body: JSON.stringify({ clientId, answer: text }) });
    if (r.status === 401 || r.status === 403) throw new MspAuth(this.token() !== null);
    if (r.status >= 400 && r.status < 500) throw new MspRefused(REFUSALS[r.status] ?? 'Not saved.');
    if (r.status !== 200) throw new MspDown(`http ${r.status}`);
    return answeredFrom(prev, parseAnswer(r.body));
  }

  async getRecord(factId: number): Promise<RecordDetail | null> {
    const clientId = this.ids.get(factId);
    if (!clientId) return null;
    const r = await this.call(`/api/msp/records/${encodeURIComponent(clientId)}`);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new MspDown(`http ${r.status}`);
    return parseRecord(r.body, factId);
  }

  async patchRecord(factId: number, patch: RecordPatch): Promise<RecordDetail | null> {
    const clientId = this.ids.get(factId);
    if (!clientId) return null;
    const v = validatePatch({ ...patch });
    if (!v.ok) throw new MspRefused(v.message); // stopped here, nothing is sent
    const r = await this.call(`/api/msp/records/${encodeURIComponent(clientId)}`, { method: 'PATCH', headers: this.writeHeaders(), body: JSON.stringify(v.patch) });
    if (r.status === 401 || r.status === 403) throw new MspAuth(this.token() !== null);
    if (r.status >= 400 && r.status < 500) throw new MspRefused(refusal(r.status, r.body));
    if (r.status !== 200) throw new MspDown(`http ${r.status}`);
    const rec = parseRecord(r.body, factId);
    if (v.patch.name) this.renames.set(clientId, rec.label);
    return rec;
  }

  /** Server-side search over GET /api/msp/records. Null when that endpoint is missing or answers with something else, so the page filters locally. */
  async searchRecords(query: string): Promise<Set<number> | null> {
    const r = await this.call(`/api/msp/records?q=${encodeURIComponent(query)}&limit=200`);
    if (r.status !== 200) return null;
    const ids = parseRecordList(r.body);
    if (!ids) return null;
    const byClient = new Map([...this.ids].map(([f, c]) => [c, f] as const));
    return new Set(ids.flatMap((c) => (byClient.has(c) ? [byClient.get(c)!] : [])));
  }

  /** Quiet health read. 404 means "no health endpoint yet", not "down". */
  async getHealth(): Promise<Health> {
    const r = await this.call('/api/msp/health');
    if (r.status === 404 || r.status === 405) return { kind: 'unavailable', uptimeSeconds: null, records: null };
    if (r.status !== 200) return { kind: 'down', uptimeSeconds: null, records: null };
    return parseHealth(r.body);
  }

  // Not part of the live contract yet.
  /** The backend's own synthetic export (read only, no token). Anything unexpected counts as the backend being down. */
  async exportSnapshot(): Promise<ExportFile> {
    const r = await this.call('/api/msp/export');
    const b = r.body as Record<string, unknown> | null;
    if (r.status !== 200 || !b || b['ok'] !== true || typeof b['source'] !== 'string' || !Array.isArray(b['records'])) throw new MspDown(`export http ${r.status}`);
    const day = typeof b['exportedAt'] === 'string' && Number.isFinite(Date.parse(b['exportedAt'])) ? localDate(new Date(b['exportedAt'])) : localDate();
    return { filename: `synthetic-export-${day}.json`, json: JSON.stringify(b, null, 2), origin: 'live', recordCount: b['records'].length };
  }
  async feedFact(): Promise<Fact | null> { return null; }
  async confirmAsk(): Promise<Fact | null> { return null; }
  async searchFacts(): Promise<Fact[]> { return []; }
  /** Newest first, answers and edits. Shows which record, and when. */
  async getHistory(limit = 8): Promise<HistoryItem[]> {
    const r = await this.call(`/api/msp/changelog?limit=${Math.max(1, Math.min(200, Math.floor(limit)))}`);
    if (r.status !== 200) throw new MspDown(`http ${r.status}`);
    return parseChangelog(r.body).map((c) => ({ ts: c.at, action: c.action === 'patch' ? 'Edited' : 'Answered', detail: this.labels.get(c.clientId) ?? c.clientId, canUndo: false }));
  }
  async undoLastFeed(): Promise<boolean> { return false; }
  async reset(): Promise<void> {}
}
