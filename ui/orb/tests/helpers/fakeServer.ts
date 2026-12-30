import { vi } from 'vitest';

export const BASE = 'http://127.0.0.1:3000';
export type Client = { id: string; label: string; state: 'fresh' | 'stale' | 'missing-info'; age: number | null; reasons: string[] };

/** A tiny stand-in for the synthetic MSP backend: same shapes as docs/msp-api-contract.md, made-up names. */
export function fakeServer(over: { status?: number; body?: unknown } = {}) {
  const clients: Client[] = [
    { id: 'client-cl-001', label: 'CL-001 · Sample One', state: 'fresh', age: 0, reasons: [] },
    { id: 'client-cl-002', label: 'CL-002 · Sample Two', state: 'stale', age: 36, reasons: ['stale_past_30d_window'] },
    { id: 'client-cl-003', label: 'CL-003 · Sample Three', state: 'stale', age: 40, reasons: ['stale_past_30d_window', 'missing_compliance_confirmation'] },
    { id: 'client-cl-004', label: 'CL-004 · Sample Four', state: 'missing-info', age: 5, reasons: ['missing_compliance_confirmation'] },
  ];
  const log: Array<{ at: string; clientId: string; after: { status: string } }> = [];
  const s = { down: false, calls: [] as Array<{ url: string; method: string; body?: unknown }>, clients, over, log, alsoFresh: null as string | null };
  const summary = () => ({ source: 'synthetic-msp-copy', windowDays: 30, asOf: '2026-12-30', totalRecords: clients.length, fresh: clients.filter((c) => c.state === 'fresh').length,
    stale: clients.filter((c) => c.state === 'stale').length, missingInfo: clients.filter((c) => c.reasons.some((r) => r.startsWith('missing_'))).length, openQuestions: clients.filter((c) => c.state !== 'fresh').length });
  const json = (status: number, body: unknown) => ({ status, json: async () => body }) as Response;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? 'GET', body = init?.body ? JSON.parse(String(init.body)) : undefined;
    s.calls.push({ url: u, method, body });
    if (s.down) throw new TypeError('Failed to fetch');
    if (s.over.status) return json(s.over.status, s.over.body ?? {});
    const path = u.slice(BASE.length);
    if (path === '/api/msp/graph') return json(200, { ok: true, status: 200, summary: summary(), nodes: [
      ...clients.map((c) => ({ id: c.id, label: c.label, isClientRecord: true, state: c.state, hasMissingInfo: c.reasons.some((r) => r.startsWith('missing_')), ageDays: c.age, lastVerified: '2026-11-24', reasons: c.reasons, openQuestionField: null, openQuestionId: c.state === 'fresh' ? null : 'Q-' + c.id })),
      { id: 'msp-hub', label: 'Hub', isClientRecord: false }] });
    if (path === '/api/msp/summary') return json(200, summary());
    if (path.startsWith('/api/msp/changelog')) {
      const lim = Number(new URL(u).searchParams.get('limit') ?? 50);
      return json(200, { source: 'synthetic-msp-copy', total: log.length, count: Math.min(log.length, lim), limit: lim, entries: [...log].reverse().slice(0, lim).map((e) => ({ ...e, source: 'synthetic-msp-copy', questionId: 'Q-' + e.clientId, answer: 'x', before: {}, after: e.after })) });
    }
    if (path.startsWith('/api/msp/questions')) return json(200, { questions: clients.filter((c) => c.state !== 'fresh').map((c) => ({ questionId: 'Q-' + c.id, clientId: c.id, question: `${c.label}: please confirm.` })) });
    if (path === '/api/msp/answer') {
      const c = clients.find((x) => x.id === body.clientId);
      if (!c) return json(404, { ok: false });
      if (String(body.answer).includes('sk-secret')) return json(422, { ok: false });
      const before = { status: c.state === 'fresh' ? 'fresh' : 'stale', ageDays: c.age, lastVerified: '2026-11-24', reasons: [...c.reasons] };
      c.state = 'fresh'; c.age = 0; c.reasons = [];
      log.push({ at: new Date(Date.UTC(2026, 11, 30, 1, log.length)).toISOString(), clientId: c.id, after: { status: 'fresh' } });
      const other = clients.find((x) => x.id === s.alsoFresh); if (other) { other.state = 'fresh'; other.age = 0; other.reasons = []; } // a server-side effect the page cannot guess
      return json(200, { ok: true, status: 200, clientId: c.id, before, after: { status: 'fresh', ageDays: 0, lastVerified: '2026-12-30', reasons: [] }, remainingQuestions: clients.filter((x) => x.state !== 'fresh').length });
    }
    return json(404, {});
  });
  return Object.assign(s, { fetch: fetchImpl as unknown as typeof fetch });
}
