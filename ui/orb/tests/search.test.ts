// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { toGraph } from '../src/data/graph';
import { parseHealth, parseRecordList } from '../src/data/msp';
import { chipCounts, localMatch, visibleIds, type Chip } from '../src/ui/filter';
import { createQueue } from '../src/ui/queue';
import { createStrip, healthLabel, type StripHandlers } from '../src/ui/strip';
import { summarizeGraph } from '../src/ui/summary';
import { SyntheticSource } from '../src/data/SyntheticSource';
import { BASE, fakeServer } from './helpers/fakeServer';

const make = (srv: ReturnType<typeof fakeServer>) => new HybridSource(new LiveSource(BASE, srv.fetch, 500));
afterEach(() => { document.body.replaceChildren(); });
const NOW = Date.UTC(2026, 11, 29);

describe('text filter and chip counts (pure)', () => {
  it('no query means no text filter, and chip counts equal the summary', async () => {
    const g = toGraph(await new SyntheticSource(() => NOW).loadState());
    expect(localMatch(g, '   ')).toBeNull();
    expect(chipCounts(g, null)).toEqual(summarizeGraph(g));
    expect(visibleIds(g, null, new Set())).toBeNull();
  });
  it('all words must match the name or the question, any case', async () => {
    const g = toGraph(await new SyntheticSource(() => NOW).loadState());
    const names = (ids: Set<number>) => g.nodes.filter((n) => ids.has(n.id)).map((n) => n.label);
    expect(names(localMatch(g, 'BACKUP')!)).toEqual(expect.arrayContaining(['Backup software seats']));
    expect(names(localMatch(g, 'wi-fi controller')!)).toEqual(['Wi-Fi controller model']);
    expect(names(localMatch(g, 'wi-fi nonsense')!)).toEqual([]);
    expect(localMatch(g, 'what is the')!.size).toBe(3); // the three missing-info questions
  });
  it('chip counts follow the text filter and always add up to the matches', async () => {
    const g = toGraph(await new SyntheticSource(() => NOW).loadState());
    const text = localMatch(g, 'backup')!, c = chipCounts(g, text);
    expect(c.total).toBe(text.size);
    expect(c.fresh + c.stale + c.missing + c.alarm).toBe(c.total);
    expect(c.total).toBeLessThan(summarizeGraph(g).total);
  });
  it('chips narrow the visible set: one chip, two chips (OR), and text plus chip (AND)', async () => {
    const g = toGraph(await new SyntheticSource(() => NOW).loadState()), sum = summarizeGraph(g);
    const only = (...c: Chip[]) => visibleIds(g, null, new Set(c))!;
    expect(only('missing').size).toBe(sum.missing);
    expect(only('stale', 'alarm').size).toBe(sum.stale + sum.alarm);
    const text = localMatch(g, 'backup')!;
    const both = visibleIds(g, text, new Set<Chip>(['missing']))!;
    expect([...both].every((id) => text.has(id) && g.nodes.find((n) => n.id === id)!.state === 'missing')).toBe(true);
  });
});

describe('records endpoint with fallback', () => {
  it('uses GET /api/msp/records?q= when the endpoint exists', async () => {
    const srv = fakeServer(); srv.recordsList = true;
    const src = make(srv), st = await src.loadState(); srv.calls.length = 0;
    const ids = (await src.searchRecords('sample two'))!;
    expect(srv.calls.map((c) => `${c.method} ${c.url.slice(BASE.length)}`)).toEqual(['GET /api/msp/records?q=sample%20two&limit=200']);
    expect([...ids]).toEqual([st.facts.find((f) => f.key.includes('Sample Two'))!.id]);
    expect(src.mode).toBe('live');
  });
  it('404 means null: the page filters the nodes it already has, and stays live', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    expect(await src.searchRecords('two')).toBeNull();
    expect(src.mode).toBe('live');
    const text = localMatch(toGraph(st), 'two')!;
    expect([...text]).toEqual([st.facts.find((f) => f.key.includes('Sample Two'))!.id]);
  });
  it('a reply that is not a list also falls back, and unknown clients are ignored', async () => {
    expect(parseRecordList({ ok: true })).toBeNull();
    expect(parseRecordList({ records: [{ nope: 1 }] })).toBeNull();
    expect(parseRecordList({ records: [{ id: 'a' }, { clientId: 'b' }] })).toEqual(['a', 'b']);
    const srv = fakeServer(); srv.recordsList = true;
    const src = make(srv); await src.loadState();
    expect((await src.searchRecords('zzz'))!.size).toBe(0);
  });
  it('backend down: null, and the page switches to the mock', async () => {
    const srv = fakeServer(); srv.recordsList = true;
    const src = make(srv); await src.loadState(); srv.down = true;
    expect(await src.searchRecords('two')).toBeNull();
    expect(src.mode).toBe('mock');
  });
  it('mock mode never calls the network for search', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv); await src.loadState(); srv.calls.length = 0;
    expect(await src.searchRecords('x')).toBeNull();
    expect(srv.calls).toHaveLength(0);
  });
});

describe('health', () => {
  it('live: healthy with uptime and record count', async () => {
    const srv = fakeServer(); srv.health = 'ok';
    const src = make(srv); await src.loadState();
    const h = await src.getHealth();
    expect(h).toEqual({ kind: 'ok', uptimeSeconds: 7260, records: 4, state: 'persisted', writeAuth: false });
    expect(healthLabel(h)).toBe('Healthy, up 2h, 4 records');
  });
  it('no health endpoint yet (404) is "unavailable", not down, and the page stays live', async () => {
    const srv = fakeServer(), src = make(srv); await src.loadState();
    expect((await src.getHealth()).kind).toBe('unavailable');
    expect(src.mode).toBe('live');
  });
  it('an unhealthy reply is down', async () => {
    const srv = fakeServer(); srv.health = 'bad';
    const src = make(srv); await src.loadState();
    expect((await src.getHealth()).kind).toBe('down');
  });
  it('backend down: reports down and switches to the mock; then mock reports mock without a request', async () => {
    const srv = fakeServer(); srv.health = 'ok';
    const src = make(srv); await src.loadState(); srv.down = true;
    expect((await src.getHealth()).kind).toBe('down');
    expect(src.mode).toBe('mock');
    srv.calls.length = 0;
    expect((await src.getHealth()).kind).toBe('mock');
    expect(srv.calls).toHaveLength(0);
  });
  it('reads common field names and ignores the rest', () => {
    expect(parseHealth({ status: 'ok', uptime: 90, recordCount: 10, extra: 1 })).toEqual({ kind: 'ok', uptimeSeconds: 90, records: 10, state: null, writeAuth: null });
    expect(parseHealth({ ok: true })).toEqual({ kind: 'ok', uptimeSeconds: null, records: null, state: null, writeAuth: null });
    expect(healthLabel(parseHealth({ ok: true, status: 200, uptimeSeconds: 30, datasetRecordCount: 10, stateStatus: 'corrupt-fallback' }))).toBe('Healthy, up 30s, 10 records, state reseeded');
    expect(parseHealth('nope').kind).toBe('down');
  });
});

describe('strip: chips, search field and health dot', () => {
  const mount = () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const calls: string[] = [];
    const h: StripHandlers = { onToken: () => true, onQueue: () => calls.push('queue'), onRetry: () => {}, onChanges: () => {}, onChip: (c) => calls.push(`chip:${c}`), onQuery: (t) => calls.push(`q:${t}`) };
    const strip = createStrip(root, h);
    const sum = { fresh: 8, stale: 7, missing: 3, alarm: 1, total: 19 };
    const view = (over = {}) => strip.update({ counts: sum, base: sum, open: 11, queueOpen: false, changesOpen: false, chips: new Set<Chip>(), ...over });
    return { root, strip, calls, view, sum, input: () => root.querySelector<HTMLInputElement>('[data-search]')! };
  };
  const labels = (root: HTMLElement) => [...root.querySelectorAll('button[aria-pressed]')].map((b) => b.getAttribute('aria-label')).filter((l) => /: \d/.test(l ?? ''));
  it('chips show the summary counts and are buttons that report a click', () => {
    const t = mount(); t.view();
    expect(labels(t.root).slice(0, 4)).toEqual(['Fresh: 8', 'Stale: 7', 'Missing information: 3', 'Flagged: 1']);
    t.root.querySelector<HTMLButtonElement>('[aria-label="Stale: 7"]')!.click();
    expect(t.calls).toEqual(['chip:stale']);
  });
  it('with a text filter the chips say "n of total" and an active chip is marked pressed', () => {
    const t = mount();
    t.view({ counts: { fresh: 1, stale: 2, missing: 0, alarm: 0, total: 3 }, chips: new Set<Chip>(['stale']) });
    expect(t.root.querySelector('[aria-label="Stale: 2 of 7"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(t.root.querySelector('[aria-label="Missing information: 0 of 3"]')).not.toBeNull();
  });
  it('all clear shows one quiet leaf chip that is not a button', () => {
    const t = mount(); const clear = { fresh: 19, stale: 0, missing: 0, alarm: 0, total: 19 };
    t.view({ counts: clear, base: clear, open: 0 });
    expect(t.root.querySelector('span[aria-label="All clear: 19 fresh"]')).not.toBeNull();
    expect(t.root.querySelector('button[aria-label^="Stale"]')).toBeNull();
  });
  it('typing reports the text; Escape clears the text first, and only a second Escape closes the field', () => {
    const t = mount(); t.view(); t.strip.openSearch();
    expect(t.strip.searchOpen()).toBe(true);
    const i = t.input(); i.value = 'backup'; i.dispatchEvent(new Event('input'));
    expect(t.calls).toEqual(['q:backup']);
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect([i.value, t.strip.searchOpen(), t.calls.at(-1)]).toEqual(['', true, 'q:']);
    i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(t.strip.searchOpen()).toBe(false);
    expect(i.parentElement!.style.display).toBe('none'); // really hidden, not just flagged
  });
  it('the search field starts hidden', () => {
    const t = mount(); t.view();
    expect(t.input().parentElement!.style.display).toBe('none');
    t.strip.openSearch(); expect(t.input().parentElement!.style.display).toBe('flex');
  });
  it('the clear-filter button clears the text and turns off every chip', () => {
    const t = mount(); t.view({ chips: new Set<Chip>(['missing', 'stale']) }); t.strip.openSearch();
    const i = t.input(); i.value = 'x'; i.dispatchEvent(new Event('input')); t.calls.length = 0;
    t.root.querySelector<HTMLButtonElement>('[aria-label="Clear filter"]')!.click();
    expect(i.value).toBe(''); expect(t.calls.sort()).toEqual(['chip:missing', 'chip:stale', 'q:']);
  });
  it('the health dot is quiet: mock, healthy with uptime, unavailable and down are each told apart', () => {
    const t = mount(); const dot = () => t.root.querySelector<HTMLElement>('[data-health]')!;
    expect([dot().dataset['health'], dot().title]).toEqual(['mock', 'Sample data']);
    t.strip.setHealth({ kind: 'ok', uptimeSeconds: 7260, records: 10 });
    expect([dot().dataset['health'], dot().title, dot().textContent]).toEqual(['ok', 'Healthy, up 2h, 10 records', '2h']);
    t.strip.setHealth({ kind: 'unavailable', uptimeSeconds: null, records: null });
    expect([dot().dataset['health'], dot().textContent]).toEqual(['unavailable', '']);
    t.strip.setHealth({ kind: 'down', uptimeSeconds: null, records: null });
    expect(dot().title).toBe('Backend not healthy');
  });
});

describe('queue under a filter', () => {
  it('a filter that hides every open question shows "No matches", not "All clear"', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const q = createQueue(root, () => {}); q.render([], true);
    expect(root.querySelector('[role=status]')!.getAttribute('aria-label')).toBe('No matches');
    expect(root.textContent).not.toContain('All clear');
    q.render([], false);
    expect(root.textContent).toContain('All clear');
  });
});
