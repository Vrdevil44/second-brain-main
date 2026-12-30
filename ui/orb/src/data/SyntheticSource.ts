import { validatePatch } from './validate';
import { localDate } from '../ui/ago';
import type { DataSource } from './DataSource';
import type { Answered, Ask, BrainState, Edge, ExportFile, Fact, FactState, HistoryItem, Region, RecordDetail, RecordPatch, RecordStatus, Health } from './types';

// Made-up client "Maple Dental". No personal data, ever.
type Row = [region: string, kind: string, key: string, value: string, days: number, staleAfter: number, source: string, critical?: boolean];
const ROWS: Row[] = [
  ['people', 'person', 'Office manager', 'Contact A', 12, 90, 'Onboarding form'],
  ['people', 'person', 'After hours contact', 'Contact B', 140, 90, 'Old email'],
  ['people', 'idea', 'Staff count', '18', 45, 90, 'Told in chat'],
  ['network', 'idea', 'Firewall model', 'Sample FW-40', 20, 90, 'Site visit'],
  ['network', 'idea', 'Internet provider', 'Sample ISP, 1 Gbps', 210, 180, 'Invoice'],
  ['network', 'idea', 'Guest Wi-Fi VLAN', 'VLAN 30', 60, 90, 'Config export'],
  ['security', 'concern', 'MFA coverage', '16 of 18 users', 8, 30, 'Admin report'],
  ['security', 'concern', 'Admin accounts', '3', 120, 90, 'Audit note'],
  ['security', 'concern', 'Endpoint protection', '2 devices missing', 3, 30, 'Alert', true],
  ['backup', 'concern', 'Last restore test', 'File restore passed', 185, 90, 'Ticket'],
  ['backup', 'idea', 'Backup target', 'Cloud, daily', 15, 90, 'Console'],
  ['backup', 'idea', 'Retention', '30 days', 95, 90, 'Policy doc'],
  ['projects', 'project', 'Laptop refresh', '6 of 10 done', 5, 30, 'Told in chat'],
  ['projects', 'project', 'Server move', 'Planned for spring', 100, 90, 'Meeting note'],
  ['licences', 'idea', 'Office suite seats', '20', 33, 90, 'Invoice'],
  ['licences', 'concern', 'Domain renewal', 'Due in March', 150, 90, 'Registrar email'],
  // empty value = information missing (nobody has recorded it yet)
  ['network', 'idea', 'Wi-Fi controller model', '', 0, 90, 'Not recorded'],
  ['people', 'person', 'Escalation contact', '', 0, 90, 'Not recorded'],
  ['licences', 'idea', 'Backup software seats', '', 0, 90, 'Not recorded'],
];

export const REGIONS: Region[] = [
  { id: 'people', name: 'People', color: '255,170,130' },
  { id: 'network', name: 'Network', color: '80,220,215' },
  { id: 'security', name: 'Security', color: '170,120,255' },
  { id: 'backup', name: 'Backup', color: '100,150,255' },
  { id: 'projects', name: 'Projects', color: '255,140,180' },
  { id: 'licences', name: 'Licences', color: '90,220,175' },
];

const EDGES: Edge[] = [
  ['n0', 'n1', 'team'], ['n3', 'n4', 'uplink'], ['n3', 'n5', 'serves'], ['n6', 'n7', 'access'],
  ['n8', 'n12', 'affects'], ['n9', 'n10', 'tests'], ['n10', 'n11', 'policy'], ['n12', 'n14', 'needs'],
  ['n13', 'n9', 'depends on'], ['n1', 'n3', 'contacts'], ['n5', 'n6', 'guards'],
].map(([from, to, kind]) => ({ from: from!, to: to!, kind: kind! }));

const DAY = 864e5;

interface StoredFact { id: number; nodeId: string; regionId: string; kind: string; key: string; value: string; source: string; lastVerified: string; staleAfterDays: number; critical: boolean }
interface Undo { before?: StoredFact; added?: number }
interface Hist { ts: string; action: string; detail: string; undo?: Undo }

export class SyntheticSource implements DataSource {
  private facts: StoredFact[] = [];
  private asks: Ask[] = [];
  private history: Hist[] = [];
  private extras = new Map<number, { notes: string | null; domain: string; status: RecordStatus; complianceReviewed: boolean; migrationPlanConfirmed: boolean }>();

  constructor(private now: () => number = Date.now) { this.seed(); }

  private ago(d: number) { return new Date(this.now() - d * DAY).toISOString(); }
  private seed() {
    this.facts = ROWS.map((r, i) => ({ id: i, nodeId: 'n' + i, regionId: r[0], kind: r[1], key: r[2], value: r[3], source: r[6], lastVerified: this.ago(r[4]), staleAfterDays: r[5], critical: !!r[7] }));
    this.asks = [];
    this.extras = new Map();
    this.history = [{ ts: new Date(this.now()).toISOString(), action: 'Loaded', detail: 'Made-up client: Maple Dental' }];
  }
  private age(f: StoredFact) { return Math.floor((this.now() - new Date(f.lastVerified).getTime()) / DAY); }
  private status(f: StoredFact): FactState { return f.critical ? 'alarm' : f.value === '' ? 'missing' : this.age(f) > f.staleAfterDays ? 'stale' : 'fresh'; }
  private view(f: StoredFact): Fact {
    const region = REGIONS.find((r) => r.id === f.regionId)!;
    return { id: f.id, nodeId: f.nodeId, region: region.name, kind: f.kind, key: f.key, value: f.value, source: f.source, daysSinceVerified: this.age(f), state: this.status(f) };
  }
  private record(action: string, detail: string, undo?: Undo) { this.history.push({ ts: new Date(this.now()).toISOString(), action, detail, ...(undo ? { undo } : {}) }); }
  private syncAsks() {
    for (const f of this.facts) {
      const s = this.status(f);
      if (s !== 'fresh' && !this.asks.some((a) => a.factId === f.id)) {
        this.asks.push({ id: 'a' + f.id, factId: f.id, question: s === 'alarm' ? `${f.key} is flagged: "${f.value}". Resolved?` : s === 'missing' ? `What is the ${f.key.toLowerCase()}?` : `Is ${f.key.toLowerCase()} still "${f.value}"?` });
      }
    }
  }

  async loadState(): Promise<BrainState> {
    this.syncAsks();
    const facts = this.facts.map((f) => this.view(f));
    const fresh = facts.filter((f) => f.state === 'fresh').length;
    return { regions: REGIONS, facts, edges: EDGES, asks: [...this.asks], coherence: facts.length ? (fresh / facts.length) * 100 : 0, fresh, feeds: this.history.filter((h) => h.action === 'Fed').length };
  }

  async feedFact(text: string): Promise<Fact | null> {
    const m = text.trim().match(/^(.+?)\s+(?:is|are|=)\s+(.+)$/i);
    if (!m) return null;
    const key = m[1]!.trim(), value = m[2]!.trim();
    let f = this.facts.find((x) => x.key.toLowerCase() === key.toLowerCase());
    let undo: Undo;
    if (f) {
      undo = { before: { ...f } };
      Object.assign(f, { value, source: 'Told in chat', lastVerified: this.ago(0), critical: false });
      this.asks = this.asks.filter((a) => a.factId !== f!.id);
    } else {
      const region = REGIONS.find((r) => key.toLowerCase().startsWith(r.name.toLowerCase())) ?? REGIONS.find((r) => r.id === 'projects')!;
      const id = 1 + Math.max(-1, ...this.facts.map((x) => x.id));
      f = { id, nodeId: 'n' + id, regionId: region.id, kind: 'idea', key, value, source: 'Told in chat', lastVerified: this.ago(0), staleAfterDays: 90, critical: false };
      this.facts.push(f);
      undo = { added: id };
    }
    this.record('Fed', `${f.key} is ${value}`, undo);
    return this.view(f);
  }

  async confirmAsk(askId: string): Promise<Fact | null> {
    const a = this.asks.find((x) => x.id === askId);
    if (!a) return null;
    const f = this.facts.find((x) => x.id === a.factId)!;
    f.lastVerified = this.ago(0); f.critical = false;
    this.asks = this.asks.filter((x) => x !== a);
    this.record('Confirmed', f.key);
    return this.view(f);
  }

  async answerFact(factId: number, answer: string): Promise<Answered | null> {
    const value = answer.trim();
    const f = this.facts.find((x) => x.id === factId);
    if (!value || !f) return null;
    const before = this.view(f);
    if (before.state === 'fresh') return null;
    Object.assign(f, { value, source: 'Answered on the orb', lastVerified: this.ago(0), critical: false });
    this.asks = this.asks.filter((a) => a.factId !== f.id);
    this.record('Answered', f.key);
    return { before, after: this.view(f) };
  }

  private detail(f: StoredFact): RecordDetail {
    this.syncAsks();
    const v = this.view(f), x = this.extras.get(f.id);
    return {
      factId: f.id, label: f.key, state: v.state === 'fresh' ? 'fresh' : v.state === 'missing' ? 'missing' : 'stale', ageDays: v.daysSinceVerified,
      lastVerified: localDate(new Date(f.lastVerified)), status: x?.status ?? 'active', complianceReviewed: x?.complianceReviewed ?? true, migrationPlanConfirmed: x?.migrationPlanConfirmed ?? true,
      notes: x?.notes ?? null, domain: x?.domain ?? 'projects', question: this.asks.find((a) => a.factId === f.id)?.question ?? null,
    };
  }
  async getRecord(factId: number): Promise<RecordDetail | null> {
    const f = this.facts.find((x) => x.id === factId);
    return f ? this.detail(f) : null;
  }
  /** Local edit of the allow-listed fields. Same rules as the backend. */
  async patchRecord(factId: number, patch: RecordPatch): Promise<RecordDetail | null> {
    const f = this.facts.find((x) => x.id === factId);
    if (!f) return null;
    const v = validatePatch({ ...patch });
    if (!v.ok) throw new Error(v.message);
    const cur = this.extras.get(f.id) ?? { notes: null, domain: 'projects', status: 'active' as RecordStatus, complianceReviewed: true, migrationPlanConfirmed: true };
    const p = v.patch;
    if (p.lastVerified) { const [y, m, d] = p.lastVerified.split('-').map(Number) as [number, number, number]; f.lastVerified = new Date(y, m - 1, d, 12).toISOString(); } // local noon of that day, so it shows as the same day here
    if (p.name && p.name !== f.key && this.facts.some((o) => o.id !== f.id && o.key === p.name)) throw new Error('That name is already used. Nothing changed.');
    if (p.name) f.key = p.name;
    this.extras.set(f.id, { domain: p.domain ?? cur.domain, notes: p.notes ?? cur.notes, status: p.status ?? cur.status, complianceReviewed: p.complianceReviewed ?? cur.complianceReviewed, migrationPlanConfirmed: p.migrationPlanConfirmed ?? cur.migrationPlanConfirmed });
    if (this.status(f) === 'fresh') this.asks = this.asks.filter((a) => a.factId !== f.id);
    this.record('Edited', f.key);
    return this.detail(f);
  }

  async searchRecords(): Promise<Set<number> | null> { return null; }
  async getHealth(): Promise<Health> { return { kind: 'mock', uptimeSeconds: null, records: this.facts.length }; }

  async searchFacts(query: string): Promise<Fact[]> {
    const q = query.toLowerCase();
    if (!q) return [];
    return this.facts.map((f) => this.view(f)).filter((f) => `${f.key} ${f.value}`.toLowerCase().includes(q));
  }

  async getHistory(limit = 200): Promise<HistoryItem[]> {
    return [...this.history].reverse().slice(0, limit).map((h) => ({ ts: h.ts, action: h.action, detail: h.detail, canUndo: !!h.undo }));
  }

  async exportSnapshot(): Promise<ExportFile> {
    const facts = this.facts.map((f) => this.view(f));
    const body = {
      ok: true, source: 'synthetic-sample-offline',
      label: 'SYNTHETIC SAMPLE DATA. Built-in offline mock, not read from the backend. Made-up client, no real data.',
      exportedAt: new Date(this.now()).toISOString(), recordCount: facts.length,
      records: facts.map((f) => ({ key: f.key, region: f.region, state: f.state, daysSinceVerified: f.daysSinceVerified, value: f.value })),
      changelog: this.history.map((h) => ({ ts: h.ts, action: h.action, detail: h.detail })),
    };
    return { filename: `synthetic-sample-export-${localDate(new Date(this.now()))}.json`, json: JSON.stringify(body, null, 2), origin: 'mock', recordCount: facts.length };
  }

  async undoLastFeed(): Promise<boolean> {
    const h = [...this.history].reverse().find((x) => x.action === 'Fed' && x.undo);
    if (!h || !h.undo) return false;
    const u = h.undo;
    if (u.before) {
      const f = this.facts.find((x) => x.id === u.before!.id)!;
      Object.assign(f, u.before);
      this.asks = this.asks.filter((a) => a.factId !== u.before!.id);
    } else {
      this.facts = this.facts.filter((x) => x.id !== u.added);
      this.asks = this.asks.filter((a) => a.factId !== u.added);
    }
    delete h.undo; h.action = 'Fed (undone)';
    this.record('Undo', h.detail);
    return true;
  }

  async reset(): Promise<void> { this.seed(); }
}
