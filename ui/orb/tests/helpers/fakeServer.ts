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
  const log: Array<{ at: string; clientId: string; after: { status: string }; action?: string }> = [];
  const extra = new Map<string, { notes: string | null; domain: string; status: string; complianceReviewed: boolean; migrationPlanConfirmed: boolean; lastVerified: string }>();
  const ex = (c: Client) => { if (!extra.has(c.id)) extra.set(c.id, { notes: null, domain: 'projects', status: 'active', complianceReviewed: !c.reasons.includes('missing_compliance_confirmation'), migrationPlanConfirmed: true, lastVerified: '2026-11-24' }); return extra.get(c.id)!; };
  const rec = (c: Client) => ({ clientId: c.id, label: c.label, domain: ex(c).domain, status: ex(c).status, state: c.state, flagged: c.state !== 'fresh', hasMissingInfo: c.reasons.some((r) => r.startsWith('missing_')), ageDays: c.age, lastVerified: ex(c).lastVerified, reasons: c.reasons, openQuestionId: c.state === 'fresh' ? null : 'Q-' + c.id, openQuestion: c.state === 'fresh' ? null : `${c.label}: please confirm.`, complianceReviewed: ex(c).complianceReviewed, migrationPlanConfirmed: ex(c).migrationPlanConfirmed, notes: ex(c).notes });
  const s = { requireToken: null as string | null, tokens: [] as Array<{ method: string; url: string; token: string | null; contentType: string | null }>, down: false, recordsList: false, health: 'none' as 'none' | 'ok' | 'bad', exportMode: 'ok' as 'ok' | 'bad' | 'error', calls: [] as Array<{ url: string; method: string; body?: unknown }>, clients, over, log, alsoFresh: null as string | null };
  const summary = () => ({ source: 'synthetic-msp-copy', windowDays: 30, asOf: '2026-12-30', totalRecords: clients.length, fresh: clients.filter((c) => c.state === 'fresh').length,
    stale: clients.filter((c) => c.state === 'stale').length, missingInfo: clients.filter((c) => c.reasons.some((r) => r.startsWith('missing_'))).length, openQuestions: clients.filter((c) => c.state !== 'fresh').length });
  const json = (status: number, body: unknown) => ({ status, json: async () => body }) as Response;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url), method = init?.method ?? 'GET', body = init?.body ? JSON.parse(String(init.body)) : undefined;
    s.calls.push({ url: u, method, body });
    if (method !== 'GET') {
      const hd = new Headers(init?.headers as HeadersInit | undefined);
      s.tokens.push({ method, url: u.slice(BASE.length), token: hd.get('x-msp-write-token'), contentType: hd.get('content-type') });
      if (!s.down && s.requireToken !== null && hd.get('x-msp-write-token') !== s.requireToken) return json(401, { ok: false, status: 401, error: 'write_token_required' });
    }
    if (s.down) throw new TypeError('Failed to fetch');
    if (s.over.status) return json(s.over.status, s.over.body ?? {});
    const path = u.slice(BASE.length);
    if (path === '/api/msp/graph') return json(200, { ok: true, status: 200, summary: summary(), nodes: [
      ...clients.map((c) => ({ id: c.id, label: c.label, isClientRecord: true, state: c.state, hasMissingInfo: c.reasons.some((r) => r.startsWith('missing_')), ageDays: c.age, lastVerified: '2026-11-24', reasons: c.reasons, openQuestionField: null, openQuestionId: c.state === 'fresh' ? null : 'Q-' + c.id })),
      { id: 'msp-hub', label: 'Hub', isClientRecord: false }],
      edges: [
        { source: clients[0]!.id, target: 'msp-hub', type: 'SERVED_BY', weight: 1 }, { source: clients[1]!.id, target: 'msp-hub', type: 'SERVED_BY', weight: 1 }, { source: clients[2]!.id, target: 'msp-hub', type: 'SERVED_BY', weight: 1 },
        { source: clients[0]!.id, target: clients[3]!.id, type: 'DEPENDS_ON', weight: 1 }, { source: 'msp-hub', target: 'elsewhere', type: 'IGNORED', weight: 1 }, { nonsense: true }] });
    if (path === '/api/msp/export') {
      if (s.exportMode === 'error') return json(500, { ok: false, status: 500 });
      if (s.exportMode === 'bad') return json(200, { nonsense: true });
      return json(200, { ok: true, status: 200, source: 'synthetic-msp-copy', schemaVersion: 'msp-snapshot.v1', exportedAt: '2026-12-30T01:00:00.000Z', recordCount: clients.length, records: clients.map((c) => ({ clientId: c.id, label: c.label })), changelog: [] });
    }
    if (path === '/api/msp/health' || path.startsWith('/api/msp/health?')) {
      if (s.health === 'none') return json(404, { ok: false, status: 404 });
      return json(200, s.health === 'ok' ? { ok: true, status: 'ok', uptimeSeconds: 7260, datasetRecordCount: clients.length, stateStatus: 'persisted', version: '1.0.0', writeAuth: s.requireToken === null ? 'disabled' : 'enabled' } : { ok: false, status: 503 });
    }
    if (path === '/api/msp/records' || path.startsWith('/api/msp/records?')) {
      if (!s.recordsList) return json(404, { ok: false, status: 404 });
      const q = (new URL(u).searchParams.get('q') ?? '').toLowerCase();
      const hit = clients.filter((c) => c.label.toLowerCase().includes(q) || (q === 'compliance' && c.reasons.some((r) => r.includes('compliance'))));
      return json(200, { ok: true, status: 200, total: hit.length, count: hit.length, records: hit.map((c) => ({ clientId: c.id, label: c.label })) });
    }
    if (path.startsWith('/api/msp/records/')) {
      const c = clients.find((x) => x.id === decodeURIComponent(path.slice('/api/msp/records/'.length)));
      if (!c) return json(404, { ok: false, status: 404, error: 'synthetic record not found' });
      if (method === 'GET') return json(200, { ok: true, status: 200, record: rec(c) });
      const ALLOWED = ['name', 'domain', 'notes', 'lastVerified', 'complianceReviewed', 'migrationPlanConfirmed', 'status'];
      const bad = Object.keys(body ?? {}).filter((k) => !ALLOWED.includes(k));
      if (bad.length) return json(400, { ok: false, status: 400, error: 'unknown_field', fields: bad });
      if (!body || Object.keys(body).length === 0) return json(400, { ok: false, status: 400, error: 'patch body must include at least one allowed field' });
      if ('name' in body) {
        if (typeof body.name !== 'string') return json(400, { ok: false, status: 400, error: 'invalid_type', field: 'name', expected: 'string' });
        if (body.name.trim() === '') return json(400, { ok: false, status: 400, error: 'empty_value', field: 'name' });
        if (clients.some((x) => x.id !== c.id && x.label === body.name.trim())) return json(409, { ok: false, status: 409, error: 'duplicate_name', field: 'name' });
      }
      if ('domain' in body && !['projects', 'people', 'topics', 'places', 'patterns', 'library', 'systems'].includes(body.domain)) return json(400, { ok: false, status: 400, error: 'invalid_value', field: 'domain' });
      if ('notes' in body) {
        if (typeof body.notes !== 'string' || body.notes.trim() === '') return json(400, { ok: false, status: 400, error: 'empty_value', field: 'notes' });
        if (body.notes.length > 1000) return json(413, { ok: false, status: 413, error: 'notes exceeds 1000 character limit', field: 'notes' });
        if (body.notes.includes('sk-secret')) return json(422, { ok: false, status: 422, error: 'privacy_refused', field: 'notes' });
      }
      if ('lastVerified' in body && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.lastVerified))) return json(400, { ok: false, status: 400, error: 'invalid_date', field: 'lastVerified' });
      if ('status' in body && !['active', 'attention', 'remediation'].includes(body.status)) return json(400, { ok: false, status: 400, error: 'invalid_value', field: 'status' });
      for (const k of ['complianceReviewed', 'migrationPlanConfirmed']) if (k in body && typeof body[k] !== 'boolean') return json(400, { ok: false, status: 400, error: 'invalid_type', field: k, expected: 'boolean' });
      const e = ex(c);
      if (typeof body.name === 'string') c.label = body.name.trim();
      if (typeof body.domain === 'string') e.domain = body.domain;
      if (typeof body.notes === 'string') e.notes = body.notes;
      if (body.status) e.status = body.status;
      if (body.complianceReviewed === true) { e.complianceReviewed = true; c.reasons = c.reasons.filter((r) => r !== 'missing_compliance_confirmation'); }
      if (body.lastVerified) { e.lastVerified = body.lastVerified; c.age = Math.round((Date.UTC(2026, 11, 30) - Date.parse(body.lastVerified)) / 864e5); if (c.age <= 30) c.reasons = c.reasons.filter((r) => r !== 'stale_past_30d_window'); }
      c.state = c.reasons.includes('stale_past_30d_window') ? 'stale' : c.reasons.length ? 'missing-info' : 'fresh';
      log.push({ at: new Date(Date.UTC(2026, 11, 30, 1, log.length)).toISOString(), clientId: c.id, after: { status: c.state }, action: 'patch' } as never);
      return json(200, { ok: true, status: 200, clientId: c.id, patchedFields: Object.keys(body), record: rec(c) });
    }
    if (path === '/api/msp/summary') return json(200, summary());
    if (path.startsWith('/api/msp/changelog')) {
      const lim = Number(new URL(u).searchParams.get('limit') ?? 50);
      return json(200, { source: 'synthetic-msp-copy', total: log.length, count: Math.min(log.length, lim), limit: lim, entries: [...log].reverse().slice(0, lim).map((e) => ({ ...e, source: 'synthetic-msp-copy', questionId: 'Q-' + e.clientId, answer: 'x', before: {}, after: e.after, ...(e.action ? { action: e.action } : {}) })) });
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
