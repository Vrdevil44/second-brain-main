import { REGIONS } from './SyntheticSource';
import type { Answered, Ask, BrainState, Fact, FactState, Health, RecordDetail } from './types';

/**
 * Typed view of the synthetic MSP backend (docs/msp-api-contract.md): GET /api/msp/graph,
 * GET /api/msp/questions, POST /api/msp/answer on a loopback address. Synthetic data only.
 * Everything arriving from the network is checked here before the UI sees it.
 */
export type MspState = 'fresh' | 'stale' | 'missing-info';
export interface MspSummary { source: string; windowDays: number; asOf: string; totalRecords: number; fresh: number; stale: number; missingInfo: number; openQuestions: number }
export interface MspNode { id: string; label: string; isClientRecord: boolean; state: MspState; hasMissingInfo: boolean; ageDays: number | null; lastVerified: string | null; reasons: string[]; openQuestionId: string | null }
export interface MspEdge { source: string; target: string; type: string }
export interface MspGraph { summary: MspSummary; nodes: MspNode[]; edges: MspEdge[] }
export interface MspQuestion { questionId: string; clientId: string; question: string }
export interface MspAnswerSide { status: string; ageDays: number | null; lastVerified: string | null; reasons: string[] }
export interface MspAnswer { clientId: string; before: MspAnswerSide; after: MspAnswerSide; remainingQuestions: number }

/** The backend could not be reached, timed out, or sent something that is not the contract. */
export class MspDown extends Error { constructor(why: string) { super(why); this.name = 'MspDown'; } }
/** The backend wants a write token (401), or did not accept the one sent. The message is short and never contains the token. */
export class MspAuth extends Error { constructor(readonly rejected: boolean) { super(rejected ? 'That write token was not accepted.' : 'A write token is needed.'); this.name = 'MspAuth'; } }
/** The backend answered, but refused this request. The message is short and safe to show. */
export class MspRefused extends Error { constructor(message: string) { super(message); this.name = 'MspRefused'; } }

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown, why: string): string => { if (typeof x !== 'string') throw new MspDown(why); return x; };
const num = (x: unknown, why: string): number => { if (typeof x !== 'number' || !Number.isFinite(x)) throw new MspDown(why); return x; };
const numOrNull = (x: unknown, why: string): number | null => (x === null || x === undefined ? null : num(x, why));
const strOrNull = (x: unknown): string | null => (typeof x === 'string' ? x : null);
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : []);

export function parseSummary(s: unknown): MspSummary {
  if (!isObj(s)) throw new MspDown('summary shape');
  return {
    source: str(s['source'], 'summary.source'), windowDays: num(s['windowDays'], 'summary.windowDays'), asOf: str(s['asOf'], 'summary.asOf'),
    totalRecords: num(s['totalRecords'], 'summary.totalRecords'), fresh: num(s['fresh'], 'summary.fresh'), stale: num(s['stale'], 'summary.stale'),
    missingInfo: num(s['missingInfo'], 'summary.missingInfo'), openQuestions: num(s['openQuestions'], 'summary.openQuestions'),
  };
}

export function parseGraph(raw: unknown): MspGraph {
  if (!isObj(raw) || raw['ok'] !== true || !isObj(raw['summary']) || !Array.isArray(raw['nodes'])) throw new MspDown('graph shape');
  const summary = parseSummary(raw['summary']);
  const nodes: MspNode[] = [];
  for (const n of raw['nodes']) {
    if (!isObj(n) || n['isClientRecord'] !== true) continue; // only client records carry freshness
    const state = n['state'];
    if (state !== 'fresh' && state !== 'stale' && state !== 'missing-info') throw new MspDown('node.state');
    nodes.push({
      id: str(n['id'], 'node.id'), label: str(n['label'], 'node.label'), isClientRecord: true, state,
      hasMissingInfo: n['hasMissingInfo'] === true, ageDays: numOrNull(n['ageDays'], 'node.ageDays'), lastVerified: strOrNull(n['lastVerified']),
      reasons: strings(n['reasons']), openQuestionId: strOrNull(n['openQuestionId']),
    });
  }
  // relations: kept when well formed, skipped when not (they only decorate the orb)
  const edges: MspEdge[] = [];
  if (Array.isArray(raw['edges'])) for (const e of raw['edges']) if (isObj(e) && typeof e['source'] === 'string' && typeof e['target'] === 'string' && typeof e['type'] === 'string') edges.push({ source: e['source'], target: e['target'], type: e['type'] });
  return { summary, nodes, edges };
}

export function parseQuestions(raw: unknown): MspQuestion[] {
  if (!isObj(raw) || !Array.isArray(raw['questions'])) throw new MspDown('questions shape');
  return raw['questions'].map((q) => {
    if (!isObj(q)) throw new MspDown('question');
    return { questionId: str(q['questionId'], 'question.id'), clientId: str(q['clientId'], 'question.client'), question: str(q['question'], 'question.text') };
  });
}

const side = (x: unknown): MspAnswerSide => {
  if (!isObj(x)) throw new MspDown('answer side');
  return { status: str(x['status'], 'status'), ageDays: numOrNull(x['ageDays'], 'ageDays'), lastVerified: strOrNull(x['lastVerified']), reasons: strings(x['reasons']) };
};
export function parseAnswer(raw: unknown): MspAnswer {
  if (!isObj(raw) || raw['ok'] !== true) throw new MspDown('answer shape');
  return { clientId: str(raw['clientId'], 'answer.client'), before: side(raw['before']), after: side(raw['after']), remainingQuestions: num(raw['remainingQuestions'], 'answer.remaining') };
}

const hasMissing = (reasons: string[]) => reasons.some((r) => r.startsWith('missing_') || r.startsWith('legacy_'));
const OLD = 999; // age unknown on the server: show as very old
const factState = (state: MspState): FactState => (state === 'fresh' ? 'fresh' : state === 'missing-info' ? 'missing' : 'stale');

/** Pure mapping from the contract to the shapes the orb reads. Client records spread over the six lobes in a fixed order. */
export function mspToState(g: MspGraph, questions: MspQuestion[]): { state: BrainState; ids: Map<number, string> } {
  const nodes = [...g.nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ids = new Map<number, string>();
  const facts: Fact[] = nodes.map((n, i) => {
    ids.set(i, n.id);
    return {
      id: i, nodeId: n.id, region: REGIONS[i % REGIONS.length]!.name, kind: 'client', key: n.label, value: n.lastVerified ?? '',
      source: g.summary.source, daysSinceVerified: n.ageDays ?? OLD, state: factState(n.state), ...(n.hasMissingInfo ? { missingInfo: true } : {}),
    };
  });
  const byClient = new Map(questions.map((q) => [q.clientId, q] as const));
  const asks: Ask[] = [];
  nodes.forEach((n, i) => {
    const q = byClient.get(n.id);
    if (n.state !== 'fresh' && q) asks.push({ id: q.questionId, factId: i, question: q.question });
  });
  const fresh = facts.filter((f) => f.state === 'fresh').length;
  return { state: { regions: REGIONS, facts, edges: g.edges.map((e) => ({ from: e.source, to: e.target, kind: e.type })), asks, coherence: facts.length ? (fresh / facts.length) * 100 : 0, fresh, feeds: 0 }, ids };
}

export function answeredFrom(prev: Fact, a: MspAnswer): Answered {
  const mk = (s: MspAnswerSide, fallback: FactState): Fact => ({
    ...prev, value: s.lastVerified ?? '', daysSinceVerified: s.ageDays ?? OLD,
    state: s.status === 'fresh' ? 'fresh' : hasMissing(s.reasons) && fallback === 'missing' ? 'missing' : 'stale',
  });
  return { before: { ...prev }, after: mk(a.after, 'fresh') };
}

export interface MspChange { at: string; clientId: string; afterStatus: string; action: 'answer' | 'patch' }
/** GET /api/msp/changelog, newest first. Answer text is deliberately not read: the view shows who and when, not what was typed. */
export function parseChangelog(raw: unknown): MspChange[] {
  if (!isObj(raw) || !Array.isArray(raw['entries'])) throw new MspDown('changelog shape');
  return raw['entries'].map((e) => {
    if (!isObj(e)) throw new MspDown('changelog entry');
    return { at: str(e['at'], 'entry.at'), clientId: str(e['clientId'], 'entry.client'), afterStatus: isObj(e['after']) ? strOrNull(e['after']['status']) ?? '' : '', action: e['action'] === 'patch' ? 'patch' : 'answer' };
  });
}

const STATUS = ['active', 'attention', 'remediation'] as const;
/** GET or PATCH /api/msp/records/:id. Returns the record mapped to what the panel reads. */
export function parseRecord(raw: unknown, factId: number): RecordDetail {
  if (!isObj(raw) || raw['ok'] !== true || !isObj(raw['record'])) throw new MspDown('record shape');
  const r = raw['record'];
  const state = r['state'];
  if (state !== 'fresh' && state !== 'stale' && state !== 'missing-info') throw new MspDown('record.state');
  const status = STATUS.find((s) => s === r['status']) ?? null;
  return {
    factId, label: str(r['label'], 'record.label'), state: state === 'missing-info' ? 'missing' : state, ageDays: numOrNull(r['ageDays'], 'record.ageDays') ?? OLD,
    lastVerified: strOrNull(r['lastVerified']), status, complianceReviewed: r['complianceReviewed'] === true, migrationPlanConfirmed: r['migrationPlanConfirmed'] === true,
    notes: strOrNull(r['notes']), domain: strOrNull(r['domain']), question: strOrNull(r['openQuestion']),
  };
}

/** GET /api/msp/records?q=: the client ids that match. Accepts `records[].clientId` or `records[].id`. Null when the shape is not a list. */
export function parseRecordList(raw: unknown): string[] | null {
  if (!isObj(raw)) return null;
  const list = raw['records'] ?? raw['items'] ?? raw['results'];
  if (!Array.isArray(list)) return null;
  const ids: string[] = [];
  for (const r of list) {
    if (!isObj(r)) return null;
    const id = typeof r['clientId'] === 'string' ? r['clientId'] : typeof r['id'] === 'string' ? r['id'] : null;
    if (id === null) return null;
    ids.push(id);
  }
  return ids;
}

const pickNum = (o: Json, keys: string[]): number | null => {
  for (const k of keys) { const v = o[k]; if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v; }
  return null;
};
/** GET /api/msp/health: `{ ok, status, uptimeSeconds, datasetRecordCount, stateStatus, ... }`. Also reads a few common alternative names and ignores the rest. */
export function parseHealth(raw: unknown): Health {
  if (!isObj(raw)) return { kind: 'down', uptimeSeconds: null, records: null, state: null };
  const bad = raw['ok'] === false || raw['healthy'] === false || (typeof raw['status'] === 'string' && !['ok', 'healthy', 'up'].includes(raw['status'].toLowerCase()));
  return { kind: bad ? 'down' : 'ok', writeAuth: raw['writeAuth'] === 'enabled' || raw['writeAuth'] === true ? true : raw['writeAuth'] === 'disabled' || raw['writeAuth'] === false ? false : null, uptimeSeconds: pickNum(raw, ['uptimeSeconds', 'uptimeSec', 'uptime_s', 'uptime']), records: pickNum(raw, ['datasetRecordCount', 'records', 'recordCount', 'totalRecords']), state: typeof raw['stateStatus'] === 'string' ? raw['stateStatus'] : null };
}
