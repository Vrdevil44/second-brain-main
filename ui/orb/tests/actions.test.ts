// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { SyntheticSource } from '../src/data/SyntheticSource';
import { askLine, firstMatch, runDump, runSync } from '../src/ui/actions';
import { saveFile } from '../src/ui/download';
import { createShell, type ShellHandlers } from '../src/ui/shell';
import { BASE, fakeServer } from './helpers/fakeServer';

afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks(); });
const make = (srv: ReturnType<typeof fakeServer>) => new HybridSource(new LiveSource(BASE, srv.fetch, 500));

describe('Sync: refetch and honest result', () => {
  it('reloads, checks health, and reports Synced when live', async () => {
    const order: string[] = [];
    const r = await runSync({ reload: async () => { order.push('reload'); }, health: async () => { order.push('health'); }, mode: () => 'live' });
    expect(r).toEqual({ state: 'done', message: 'Synced' }); expect(order).toEqual(['reload', 'health']);
  });
  it('mocked fetch: a sync reads graph, summary, questions again; with the backend down it says offline and keeps labelled sample data', async () => {
    const srv = fakeServer(), src = make(srv); await src.loadState();
    const before = srv.calls.length;
    let ok = await runSync({ reload: async () => { await src.loadState(); }, health: async () => { await src.getHealth(); }, mode: () => src.mode });
    expect(ok.state).toBe('done');
    expect(srv.calls.slice(before).map((c) => c.url.replace(BASE, '')).sort()).toEqual(expect.arrayContaining(['/api/msp/graph', '/api/msp/summary', '/api/msp/questions?limit=50', '/api/msp/health']));
    srv.down = true;
    ok = await runSync({ reload: async () => { await src.loadState(); }, health: async () => { await src.getHealth(); }, mode: () => src.mode });
    expect(ok).toEqual({ state: 'offline', message: 'Backend offline. Showing labelled sample data.' }); expect(src.mode).toBe('mock');
    srv.down = false;
    ok = await runSync({ reload: async () => { await src.loadState(); }, health: async () => { await src.getHealth(); }, mode: () => src.mode });
    expect(ok.state).toBe('done'); expect(src.mode).toBe('live'); // recovers by itself
  });
  it('an unexpected error is a calm failure, not a crash', async () => {
    expect(await runSync({ reload: async () => { throw new Error('boom'); }, health: async () => {}, mode: () => 'live' })).toEqual({ state: 'failed', message: 'Sync failed. Try again.' });
    expect((await runSync({ reload: async () => {}, health: async () => { throw new Error('x'); }, mode: () => 'live' })).state).toBe('failed');
  });
});

describe('Sync button', () => {
  const mount = (onSync: ShellHandlers['onSync']) => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const shell = createShell(root, { onQueue() {}, onChanges() {}, onMode() {}, onDomain() {}, onRelation() {}, onSync, onDump: async () => '', onAskType: async () => '', onAsk: async () => '', onAskClear() {} });
    return { root, shell, btn: root.querySelector<HTMLButtonElement>('[aria-label="Sync"]')!, msg: () => root.querySelector('.lb-msg')!.textContent };
  };
  it('shows Syncing (disabled, busy), then Synced for a moment, then Sync again', async () => {
    vi.useFakeTimers();
    let release!: (v: { state: 'done'; message: string }) => void;
    const t = mount(() => new Promise((r) => { release = r; }));
    t.btn.click();
    expect([t.btn.textContent, t.btn.disabled, t.btn.getAttribute('aria-busy')]).toEqual(['Syncing', true, 'true']);
    t.btn.click(); // a second click while syncing does nothing
    release({ state: 'done', message: 'Synced' }); await vi.advanceTimersByTimeAsync(0);
    expect([t.btn.textContent, t.btn.disabled, t.btn.dataset['state'], t.msg()]).toEqual(['Synced', false, 'done', 'Synced']);
    await vi.advanceTimersByTimeAsync(2100);
    expect([t.btn.textContent, t.btn.dataset['state']]).toEqual(['Sync', 'idle']);
  });
  it('offline stays labelled Offline with the honest message; a failure goes back to Sync', async () => {
    const off = mount(async () => ({ state: 'offline' as const, message: 'Backend offline. Showing labelled sample data.' }));
    off.btn.click(); await new Promise((r) => setTimeout(r, 0));
    expect([off.btn.textContent, off.msg()]).toEqual(['Offline', 'Backend offline. Showing labelled sample data.']);
    const bad = mount(async () => { throw new Error('x'); });
    bad.btn.click(); await new Promise((r) => setTimeout(r, 0));
    expect([bad.btn.textContent, bad.btn.disabled, bad.msg()]).toEqual(['Sync', false, 'Sync failed. Try again.']);
  });
});

describe('Dump: synthetic export download', () => {
  it('live: saves the backend export as JSON, named by date, with a count', async () => {
    const srv = fakeServer(), src = make(srv); await src.loadState();
    const saved: Array<[string, string]> = [];
    const msg = await runDump(src, (n, t) => saved.push([n, t]));
    expect(saved).toHaveLength(1); expect(saved[0]![0]).toBe('synthetic-export-2026-12-30.json');
    const body = JSON.parse(saved[0]![1]); expect(body.source).toBe('synthetic-msp-copy'); expect(body.records).toHaveLength(4);
    expect(msg).toBe('Saved synthetic-export-2026-12-30.json (4 synthetic records)');
    expect(srv.calls.filter((c) => c.url.endsWith('/api/msp/export')).every((c) => c.method === 'GET')).toBe(true); // read only
  });
  it('offline: a labelled sample export of the built-in data, never anything else', async () => {
    const srv = fakeServer(); srv.down = true; const src = make(srv); await src.loadState();
    const saved: Array<[string, string]> = []; const msg = await runDump(src, (n, t) => saved.push([n, t]));
    const body = JSON.parse(saved[0]![1]);
    expect(saved[0]![0]).toMatch(/^synthetic-sample-export-\d{4}-\d\d-\d\d\.json$/);
    expect(body.source).toBe('synthetic-sample-offline'); expect(body.label).toMatch(/^SYNTHETIC SAMPLE DATA/); expect(body.records).toHaveLength(19);
    expect(Object.keys(body.records[0]).sort()).toEqual(['daysSinceVerified', 'key', 'region', 'state', 'value']);
    expect(msg).toBe('Offline: saved the labelled sample export (19 records)');
  });
  it.each(['error', 'bad'] as const)('backend export %s: falls back to the labelled sample and marks the page offline', async (mode) => {
    const srv = fakeServer(), src = make(srv); await src.loadState(); srv.exportMode = mode;
    const saved: string[] = []; const msg = await runDump(src, (n) => saved.push(n));
    expect(saved[0]).toMatch(/^synthetic-sample-export-/); expect(msg).toMatch(/^Offline/); expect(src.mode).toBe('mock');
  });
  it('a failed save is a calm message', async () => {
    const msg = await runDump(new SyntheticSource(), () => { throw new Error('blocked'); });
    expect(msg).toBe('Could not save the export.');
  });
  it('the mock export carries what was done on the page (changelog) and is synthetic only', async () => {
    const s = new SyntheticSource(); await s.answerFact(1, 'yes');
    const body = JSON.parse((await s.exportSnapshot()).json); expect(body.changelog.length).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toMatch(/https?:|@|token/i);
  });
  it('saveFile hands a Blob to the browser as a download and cleans up; no network', () => {
    const urls: string[] = []; const clicks: string[] = [];
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => { urls.push('u'); return 'blob:x'; };
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => { urls.push('r'); };
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicks.push(`${this.download}|${this.href}`); });
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    saveFile('a.json', '{}');
    expect(clicks).toEqual(['a.json|blob:x']); expect(urls[0]).toBe('u'); expect(document.querySelector('a[download]')).toBeNull(); expect(f).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it('the Dump button shows a calm message when the export itself fails', async () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    createShell(root, { onQueue() {}, onChanges() {}, onMode() {}, onDomain() {}, onRelation() {}, onSync: async () => ({ state: 'done' as const, message: '' }), onDump: async () => { throw new Error('x'); }, onAskType: async () => '', onAsk: async () => '', onAskClear() {} });
    const b = root.querySelector<HTMLButtonElement>('[aria-label="Dump a synthetic export"]')!; b.click(); await new Promise((r) => setTimeout(r, 0));
    expect([root.querySelector('.lb-msg')!.textContent, b.disabled]).toEqual(['Could not save the export.', false]);
  });
});

describe('Ask: filter, focus, calm empty states', () => {
  const facts = [
    { id: 0, nodeId: 'a', region: 'People', kind: 'c', key: 'CL-001 · Rossi', value: '', source: '', daysSinceVerified: 1, state: 'fresh' as const },
    { id: 1, nodeId: 'b', region: 'People', kind: 'c', key: 'CL-002 · Rossi Two', value: '', source: '', daysSinceVerified: 40, state: 'stale' as const },
    { id: 2, nodeId: 'c', region: 'People', kind: 'c', key: 'CL-003 · Other', value: '', source: '', daysSinceVerified: 50, state: 'missing' as const },
  ];
  it('askLine: empty is silent, no match is calm, one match names it, several are counted', () => {
    expect(askLine('', [])).toBe(''); expect(askLine('  ', facts)).toBe('');
    expect(askLine('zzz', [])).toBe('No match'); expect(askLine('two', [facts[1]!])).toBe('CL-002 · Rossi Two'); expect(askLine('rossi', facts.slice(0, 2))).toBe('2 found');
  });
  it('firstMatch opens the open question first, then the first match; nothing when there is no match', () => {
    expect(firstMatch(facts, new Set([0, 1]), [1, 2])!.id).toBe(1);   // queue order wins
    expect(firstMatch(facts, new Set([0]), [1, 2])!.id).toBe(0);      // fresh match still opens
    expect(firstMatch(facts, new Set(), [1])).toBeNull(); expect(firstMatch(facts, null, [1])).toBeNull();
  });
  it('mocked fetch: the server search finds the record, which Ask then opens', async () => {
    const srv = fakeServer(); srv.recordsList = true; const src = make(srv); const st = await src.loadState();
    const ids = (await src.searchRecords('Sample Two'))!;
    const f = firstMatch(st.facts, ids, []); expect(f!.key).toBe('CL-002 · Sample Two');
    expect(askLine('Sample Two', st.facts.filter((x) => ids.has(x.id)))).toBe('CL-002 · Sample Two');
    srv.down = true; expect(await src.searchRecords('Sample')).toBeNull(); // backend down: the page filters what it has
  });
});
