import { describe, expect, it, vi } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { toGraph } from '../src/data/graph';
import { MspDown, MspRefused, parseGraph } from '../src/data/msp';
import { buildQueue, summarize } from '../src/ui/summary';

const BASE = 'http://127.0.0.1:3000';
type Client = { id: string; label: string; state: 'fresh' | 'stale' | 'missing-info'; age: number | null; reasons: string[] };

/** A tiny stand-in for the synthetic MSP backend: same shapes as docs/msp-api-contract.md, made-up names. */
function fakeServer(over: { status?: number; body?: unknown } = {}) {
  const clients: Client[] = [
    { id: 'client-cl-001', label: 'CL-001 · Sample One', state: 'fresh', age: 0, reasons: [] },
    { id: 'client-cl-002', label: 'CL-002 · Sample Two', state: 'stale', age: 36, reasons: ['stale_past_30d_window'] },
    { id: 'client-cl-003', label: 'CL-003 · Sample Three', state: 'stale', age: 40, reasons: ['stale_past_30d_window', 'missing_compliance_confirmation'] },
    { id: 'client-cl-004', label: 'CL-004 · Sample Four', state: 'missing-info', age: 5, reasons: ['missing_compliance_confirmation'] },
  ];
  const s = { down: false, calls: [] as Array<{ url: string; method: string; body?: unknown }>, clients, over };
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
    if (path.startsWith('/api/msp/questions')) return json(200, { questions: clients.filter((c) => c.state !== 'fresh').map((c) => ({ questionId: 'Q-' + c.id, clientId: c.id, question: `${c.label}: please confirm.` })) });
    if (path === '/api/msp/answer') {
      const c = clients.find((x) => x.id === body.clientId);
      if (!c) return json(404, { ok: false });
      if (String(body.answer).includes('sk-secret')) return json(422, { ok: false });
      const before = { status: c.state === 'fresh' ? 'fresh' : 'stale', ageDays: c.age, lastVerified: '2026-11-24', reasons: [...c.reasons] };
      c.state = 'fresh'; c.age = 0; c.reasons = [];
      return json(200, { ok: true, status: 200, clientId: c.id, before, after: { status: 'fresh', ageDays: 0, lastVerified: '2026-12-30', reasons: [] }, remainingQuestions: clients.filter((x) => x.state !== 'fresh').length });
    }
    return json(404, {});
  });
  return Object.assign(s, { fetch: fetchImpl as unknown as typeof fetch });
}
const make = (srv: ReturnType<typeof fakeServer>) => new HybridSource(new LiveSource(BASE, srv.fetch, 500));

describe('live success', () => {
  it('reads graph and questions from the loopback backend and switches to live', async () => {
    const srv = fakeServer(), src = make(srv), seen: string[] = [];
    src.onMode((m) => seen.push(m));
    const st = await src.loadState();
    expect(src.mode).toBe('live'); expect(seen).toEqual(['live']);
    expect(srv.calls.map((c) => c.url).sort()).toEqual([`${BASE}/api/msp/graph`, `${BASE}/api/msp/questions?limit=50`]);
    expect(st.facts.map((f) => f.key)).toEqual(['CL-001 · Sample One', 'CL-002 · Sample Two', 'CL-003 · Sample Three', 'CL-004 · Sample Four']); // hub node ignored
    expect(st.facts.map((f) => f.state)).toEqual(['fresh', 'stale', 'stale', 'missing']);
    expect(st.asks.map((a) => a.question)).toEqual(['CL-002 · Sample Two: please confirm.', 'CL-003 · Sample Three: please confirm.', 'CL-004 · Sample Four: please confirm.']);
  });
  it('strip counts reconcile with the server summary', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(), sum = summarize(st), server = src.summary!;
    expect(sum.fresh).toBe(server.fresh);
    expect(sum.stale).toBe(server.stale);
    expect(sum.missing).toBe(server.totalRecords - server.fresh - server.stale);
    expect(sum.total).toBe(server.totalRecords);
    expect(buildQueue(st)).toHaveLength(server.openQuestions);
    expect(toGraph(st).nodes).toHaveLength(4);
  });
  it('queue is missing first, then oldest', async () => {
    const q = buildQueue(await make(fakeServer()).loadState());
    expect(q.map((i) => i.key)).toEqual(['CL-004 · Sample Four', 'CL-003 · Sample Three', 'CL-002 · Sample Two']);
  });
});

describe('backend down falls back to the mock', () => {
  it('network failure gives the local synthetic data and mode mock', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv), st = await src.loadState();
    expect(src.mode).toBe('mock'); expect(st.facts).toHaveLength(19);
    expect(src.summary).toBeNull();
  });
  it('HTTP 503 and malformed payloads also fall back', async () => {
    for (const over of [{ status: 503 }, { status: 200, body: { nope: true } }, { status: 200, body: { ok: true, summary: {}, nodes: [] } }]) {
      const src = make(fakeServer(over)); await src.loadState();
      expect(src.mode).toBe('mock');
    }
  });
  it('recovers by itself when the backend comes back, and tells the UI', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv), seen: string[] = []; src.onMode((m) => seen.push(m));
    await src.loadState(); srv.down = false;
    const st = await src.loadState();
    expect(seen).toEqual(['live']); expect(src.mode).toBe('live'); expect(st.facts).toHaveLength(4);
  });
  it('mock mode still answers locally and sends nothing to the network', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv), st = await src.loadState(); srv.calls.length = 0;
    const res = await src.answerFact(st.facts.find((f) => f.state === 'stale')!.id, 'ok');
    expect(res!.after.state).toBe('fresh'); expect(srv.calls).toHaveLength(0);
  });
  it('parseGraph rejects a node with an unknown state', () => {
    expect(() => parseGraph({ ok: true, summary: { source: 's', windowDays: 30, asOf: 'x', totalRecords: 1, fresh: 0, stale: 1, missingInfo: 0, openQuestions: 1 }, nodes: [{ id: 'a', label: 'A', isClientRecord: true, state: 'weird' }] })).toThrow(MspDown);
  });
});

describe('answer posts to the backend and clears the flag', () => {
  it('POSTs clientId and the trimmed answer, then shows before and after from the server response', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    const f = st.facts.find((x) => x.key.includes('Sample Three'))!;
    srv.calls.length = 0;
    const res = (await src.answerFact(f.id, '  Confirmed, no changes  '))!;
    expect(srv.calls).toEqual([{ url: `${BASE}/api/msp/answer`, method: 'POST', body: { clientId: 'client-cl-003', answer: 'Confirmed, no changes' } }]);
    expect([res.before.state, res.before.daysSinceVerified]).toEqual(['stale', 40]);
    expect([res.after.state, res.after.daysSinceVerified, res.after.value]).toEqual(['fresh', 0, '2026-12-30']);
  });
  it('after a reload the strip counts and the queue reflect the cleared flag', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    await src.answerFact(st.facts.find((x) => x.key.includes('Sample Two'))!.id, 'ok');
    const st2 = await src.loadState(), sum = summarize(st2);
    expect([sum.fresh, sum.stale, sum.missing]).toEqual([2, 1, 1]);
    expect(sum.fresh).toBe(src.summary!.fresh);
    expect(buildQueue(st2).map((i) => i.key)).toEqual(['CL-004 · Sample Four', 'CL-003 · Sample Three']);
  });
  it('blank or already fresh answers send nothing', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(); srv.calls.length = 0;
    expect(await src.answerFact(st.facts[1]!.id, '   ')).toBeNull();
    expect(await src.answerFact(st.facts[0]!.id, 'x')).toBeNull();
    expect(srv.calls).toHaveLength(0);
  });
  it('a refused answer throws a short message and stays live', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    await expect(src.answerFact(st.facts[1]!.id, 'sk-secret-123')).rejects.toThrowError(new MspRefused('That looks like a secret. Not saved.'));
    expect(src.mode).toBe('live');
  });
  it('if the backend dies during submit, it says so and switches to the mock', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState(); srv.down = true;
    await expect(src.answerFact(st.facts[1]!.id, 'ok')).rejects.toThrow('Backend offline. Showing sample data.');
    expect(src.mode).toBe('mock');
  });
});
