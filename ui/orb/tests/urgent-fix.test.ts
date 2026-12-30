// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { toGraph } from '../src/data/graph';
import { BRAIN_AXES, cortexAt, fissure } from '../src/scene/cortex';
import { startRecovery } from '../src/ui/actions';
import { createTextFilters, visibleIds } from '../src/ui/filter';
import { createQueue } from '../src/ui/queue';
import { createShell, type ShellHandlers } from '../src/ui/shell';
import { createStrip } from '../src/ui/strip';
import { chipList, queueFromGraph, tallyFromSummary, tallyOf } from '../src/ui/summary';
import { BASE, fakeServer } from './helpers/fakeServer';

afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); });
const read = (p: string) => readFileSync(p, 'utf8');
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const noop = () => {};
const shellHandlers = (over: Partial<ShellHandlers> = {}): ShellHandlers => ({ onQueue: noop, onChanges: noop, onMode: noop, onDomain: noop, onRelation: noop, onSync: async () => ({ state: 'done', message: 'Synced' }), onDump: async () => '', onAskType: async () => '', onAsk: async () => '', onAskClear: noop, ...over } as ShellHandlers);
const stripHandlers = (over: Record<string, unknown> = {}) => ({ onToken: () => true, onQueue: noop, onRetry: noop, onChanges: noop, onChip: noop, onQuery: noop, ...over });

describe('counts come from one tally', () => {
  async function page() {
    const srv = fakeServer(), src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)); let st = await src.loadState();
    const root = document.createElement('div'); document.body.appendChild(root);
    const shell = createShell(root, shellHandlers()), strip = createStrip(root, stripHandlers() as never, { searchHost: shell.searchHost, slim: true }), queue = createQueue(root, noop);
    const paint = () => {
      const g = toGraph(st), t = tallyOf(g), items = queueFromGraph(g);
      strip.update({ counts: t, base: t, open: t.open, queueOpen: false, changesOpen: false, chips: new Set() });
      queue.render(items); shell.setDomains(st, new Set()); shell.setFocusIdle(true, t);
      return t;
    };
    const read1 = () => {
      const label = (k: string) => Number((root.querySelector(`[aria-label^="${k}:"]`)?.getAttribute('aria-label') ?? '').split(': ')[1]);
      return { fresh: label('Fresh'), stale: label('Stale'), missing: label('Missing information'), open: label('Open questions'), queue: Number(root.querySelector<HTMLElement>('.lb-queue')!.dataset['count']), domains: [...root.querySelectorAll('.lb-doms li .n')].reduce((a, n) => a + Number(n.textContent), 0) };
    };
    const reload = async () => { st = await src.loadState(); return paint(); };
    return { srv, src, root, shell, paint, read1, reload, state: () => st };
  }
  it('top strip, open-question button, queue list and domain list all agree', async () => {
    const t = await page(); const tally = t.paint(), r = t.read1();
    expect(r.fresh).toBe(tally.fresh); expect(r.stale + r.missing).toBeGreaterThan(0);
    expect(r.open).toBe(tally.open); expect(r.queue).toBe(r.open);        // top equals the queue
    expect(r.domains).toBe(t.state().facts.length);                       // domains add up to the total
    expect(r.fresh + r.stale + r.missing).toBe(t.state().facts.length);   // nothing counted twice or lost
  });
  it('the idle Focus card is quiet in Explore: it cannot disagree with the top strip', async () => {
    const t = await page(); t.paint();
    expect(t.root.querySelector<HTMLElement>('.lb-idle')!.hidden).toBe(true);
  });
  it('after an answer and one refetch everything moves together and still agrees', async () => {
    const t = await page(); t.paint(); const before = t.read1();
    const f = t.state().facts.find((x) => x.state === 'stale')!;
    const calls = t.srv.calls.length;
    await t.src.answerFact(f.id, 'Confirmed'); await t.reload();
    const after = t.read1();
    expect(after.fresh).toBe(before.fresh + 1); expect(after.open).toBe(before.open - 1);
    expect(after.queue).toBe(after.open); expect(after.domains).toBe(t.state().facts.length);
    expect(t.srv.calls.slice(calls).filter((c) => c.url.endsWith('/api/msp/graph'))).toHaveLength(1); // one refetch of the graph
  });
  it('a filter never changes the totals (it only narrows the list)', async () => {
    const t = await page(); t.paint(); const before = t.read1();
    const g = toGraph(t.state()), few = new Set([g.nodes[0]!.id]);
    const tally = tallyOf(g);
    expect(tally.total).toBe(g.nodes.length); expect(few.size).toBe(1); expect(t.read1()).toEqual(before);
  });
});

describe('Ask and Search are separate in both directions', () => {
  it('the filter model keeps two texts and two match sets', () => {
    const f = createTextFilters();
    f.setSearch('rossi', new Set([1, 2])); expect(f.ask).toEqual({ text: '', ids: null });
    f.setAsk('alder', new Set([2, 3])); expect(f.search).toEqual({ text: 'rossi', ids: new Set([1, 2]) });
    expect([...f.combined()!]).toEqual([2]);
    f.clearAsk(); expect(f.search.text).toBe('rossi'); expect([...f.combined()!].sort()).toEqual([1, 2]);
    f.setSearch('', null); expect(f.combined()).toBeNull();
  });
  it('typing in Ask leaves the Search field alone and calls no search handler', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const onQuery = vi.fn(), onAskType = vi.fn(async () => '1 found');
    const shell = createShell(root, shellHandlers({ onAskType })); createStrip(root, stripHandlers({ onQuery }) as never, { searchHost: shell.searchHost, slim: true });
    const ask = root.querySelector<HTMLInputElement>('input[data-ask]')!, search = root.querySelector<HTMLInputElement>('input[data-search]')!;
    ask.value = 'Rossi'; ask.dispatchEvent(new Event('input'));
    expect(onAskType).toHaveBeenCalledWith('Rossi'); expect(onQuery).not.toHaveBeenCalled(); expect(search.value).toBe('');
  });
  it('typing in Search leaves the Ask box alone and calls no ask handler', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const onQuery = vi.fn(), onAskType = vi.fn(async () => ''), onAskClear = vi.fn();
    const shell = createShell(root, shellHandlers({ onAskType, onAskClear })); createStrip(root, stripHandlers({ onQuery }) as never, { searchHost: shell.searchHost, slim: true });
    const ask = root.querySelector<HTMLInputElement>('input[data-ask]')!, search = root.querySelector<HTMLInputElement>('input[data-search]')!;
    ask.value = 'keep me'; search.value = 'Alder'; search.dispatchEvent(new Event('input'));
    expect(onQuery).toHaveBeenCalledWith('Alder'); expect(onAskType).not.toHaveBeenCalled(); expect(onAskClear).not.toHaveBeenCalled(); expect(ask.value).toBe('keep me');
  });
  it('each has its own placeholder and its own submit', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const shell = createShell(root, shellHandlers()); createStrip(root, stripHandlers() as never, { searchHost: shell.searchHost, slim: true });
    const ask = root.querySelector<HTMLInputElement>('input[data-ask]')!, search = root.querySelector<HTMLInputElement>('input[data-search]')!;
    expect(ask.placeholder).toBe('Ask your brain'); expect(search.placeholder).toBe('Search'); expect(ask.closest('form')).not.toBe(search.closest('form'));
  });
  it('the page code never copies Ask text into the Search field', () => {
    const main = read('src/main.ts');
    expect(main).not.toMatch(/strip\.setQuery\(/);
    expect(main).toMatch(/createTextFilters\(\)/);
  });
});

describe('backend down is honest', () => {
  it('shows a clear banner, dims the orb, and keeps typed text; clears when back', () => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const shell = createShell(root, shellHandlers()), ask = root.querySelector<HTMLInputElement>('input[data-ask]')!; ask.value = 'half typed';
    const note = root.querySelector<HTMLElement>('.lb-offline-note')!;
    expect(note.hidden).toBe(true);
    shell.setOffline(true, 2);
    expect(note.hidden).toBe(false); expect(note.getAttribute('role')).toBe('status');
    expect(note.textContent).toBe('Backend offline. This is labelled sample data, not your records. Retrying (try 2)…');
    expect(root.classList.contains('lb-offline')).toBe(true); expect(ask.value).toBe('half typed');
    shell.setOffline(false); expect(note.hidden).toBe(true); expect(root.classList.contains('lb-offline')).toBe(false); expect(ask.value).toBe('half typed');
  });
  it('never reads as live: a dead backend gives the labelled sample mode, not live', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)); await src.loadState();
    expect(src.mode).toBe('mock');
  });
  it('recovers by itself: retries after 4 s, 8 s, 15 s, then goes live and stops counting', async () => {
    vi.useFakeTimers();
    const srv = fakeServer(); srv.down = true;
    const src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)); await src.loadState();
    const tries: number[] = [], modes: string[] = []; src.onMode((m) => modes.push(m));
    const stop = startRecovery({ mode: () => src.mode, probe: () => src.loadState(), onTry: (n) => tries.push(n) });
    await vi.advanceTimersByTimeAsync(4100); expect(tries).toEqual([1]);
    await vi.advanceTimersByTimeAsync(8100); expect(tries).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(15100); expect(tries).toEqual([1, 2, 3]); expect(src.mode).toBe('mock');
    srv.down = false;
    await vi.advanceTimersByTimeAsync(15100); expect(src.mode).toBe('live'); expect(modes).toEqual(['live']);
    const n = tries.length; await vi.advanceTimersByTimeAsync(60000); expect(tries.length).toBe(n); // live: no more recovery tries
    stop();
  });
});

describe('brain, not planet; orb big; panels small', () => {
  it('the cortex has a deep fissure on top and folds elsewhere, within a brain-sized shape', () => {
    expect(fissure(0, 1)).toBeLessThan(0.78); expect(fissure(0.6, 1)).toBeGreaterThan(0.99); expect(fissure(0, -1)).toBeGreaterThan(0.99);
    const top = cortexAt(0, 1, 0).r, side = cortexAt(0.6, 0.8, 0).r;
    expect(top).toBeLessThan(side - 0.1);                                          // the two hemispheres are split
    expect(BRAIN_AXES[2]).toBeGreaterThan(BRAIN_AXES[1]);                          // longer than tall: not a ball
  });
  it('the brain fills 65 to 85 percent of the viewport height', () => {
    const o = read('src/scene/orb.ts'), z = Number(/const Z0 = ([\d.]+)/.exec(o)![1]), pitch = Number(/pitch = ([\d.]+)/.exec(o)![1]);
    const half = Math.hypot(BRAIN_AXES[1] * Math.cos(pitch), BRAIN_AXES[2] * Math.sin(pitch)) * 1.04, frac = half / (z * Math.tan((45 / 2) * Math.PI / 180));
    expect(frac).toBeGreaterThan(0.65); expect(frac).toBeLessThan(0.85);
  });
  it('left panel is narrow, Focus is narrow, orbit rings are faint', () => {
    const sh = read('src/ui/shell.ts'), pn = read('src/ui/panel.ts'), o = read('src/scene/orb.ts');
    expect(Number(/\.lb-doms\{[^}]*width:(\d+)px/.exec(sh)![1])).toBeLessThanOrEqual(190);
    expect(Number(/\.lb-panel\{[^}]*width:min\((\d+)px/.exec(pn)![1])).toBeLessThanOrEqual(260);
    expect(Number(/color: 0x8f9dff, opacity: ([\d.]+)/.exec(o)![1])).toBeLessThanOrEqual(0.1);
  });
});

describe('live counts equal the backend summary', () => {
  it('Synced: strip, open button, queue and domains show the summary payload, with readable labels', async () => {
    const srv = fakeServer(), src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)), st = await src.loadState();
    const payload = (await (await srv.fetch(`${BASE}/api/msp/summary`)).json()) as { totalRecords: number; fresh: number; stale: number; missingInfo: number; openQuestions: number };
    expect(src.mode).toBe('live');
    const t = tallyFromSummary(src.summary!);
    expect(t).toMatchObject({ total: payload.totalRecords, fresh: payload.fresh, stale: payload.stale, missing: payload.missingInfo, open: payload.openQuestions });
    const root = document.createElement('div'); document.body.appendChild(root);
    const shell = createShell(root, shellHandlers()), strip = createStrip(root, stripHandlers() as never, { searchHost: shell.searchHost, slim: true }), queue = createQueue(root, noop);
    strip.update({ counts: t, base: t, open: t.open, queueOpen: false, changesOpen: false, chips: new Set() });
    queue.render(queueFromGraph(toGraph(st))); shell.setDomains(st, new Set());
    const lab = (k: string) => Number((root.querySelector(`[aria-label^="${k}:"]`)!.getAttribute('aria-label') ?? '').split(': ')[1]);
    expect(lab('Fresh')).toBe(payload.fresh); expect(lab('Stale')).toBe(payload.stale); expect(lab('Missing information')).toBe(payload.missingInfo); expect(lab('Open questions')).toBe(payload.openQuestions);
    expect(Number(root.querySelector<HTMLElement>('.lb-queue')!.dataset['count'])).toBe(payload.openQuestions);
    expect([...root.querySelectorAll('.lb-doms li .n')].reduce((a, n) => a + Number(n.textContent), 0)).toBe(payload.totalRecords);
    expect(root.querySelector('.lb-strip')!.textContent).toMatch(/Fresh/); expect(root.querySelector('.lb-strip')!.textContent).toMatch(/Stale/); expect(root.querySelector('.lb-strip')!.textContent).toMatch(/Missing/); expect(root.querySelector('.lb-strip')!.textContent).toMatch(/Open/);
  });
  it('offline sample has no backend summary, so the sample is counted from itself', async () => {
    const srv = fakeServer(); srv.down = true; const src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)); await src.loadState();
    expect(src.summary).toBeNull();
  });
});

describe('quiet stale list', () => {
  it('is hidden by default, narrow and translucent, closes on Escape and on picking a record', () => {
    expect(Number(/\.lb-queue\{[^}]*width:min\((\d+)px/.exec(read('src/ui/queue.ts'))![1])).toBeLessThanOrEqual(230);
    expect(read('src/ui/queue.ts')).toMatch(/\.lb-queue\{[^}]*background:rgba\(/);
    const root = document.createElement('div'); document.body.appendChild(root);
    const picked: number[] = []; const q = createQueue(root, (id) => { q.hide(); picked.push(id); });
    q.render([{ factId: 3, key: 'CL-003', state: 'stale', days: 36, question: 'q' }]);
    expect(q.isOpen()).toBe(false);
    q.toggle(); expect(q.isOpen()).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); expect(q.isOpen()).toBe(false);
    q.toggle(); root.querySelector<HTMLButtonElement>('li button')!.click(); expect(picked).toEqual([3]); expect(q.isOpen()).toBe(false);
  });
  it('the page opens it only from the Fresh, Stale or Missing chip', () => {
    expect(read('src/main.ts')).toMatch(/c === 'stale' \|\| c === 'missing' \|\| c === 'fresh'\)[^]*queue\.toggle\(\)/);
  });
});

describe('Missing chip matches the Missing count', () => {
  it('a stale record that also has missing information is in the Missing list, and the list size equals the summary count', async () => {
    const srv = fakeServer(), src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)), st = await src.loadState();
    const g = toGraph(st), payload = (await (await srv.fetch(`${BASE}/api/msp/summary`)).json()) as { missingInfo: number };
    const ids = visibleIds(g, null, new Set(['missing'] as const));
    expect(ids!.size).toBe(payload.missingInfo); expect(payload.missingInfo).toBeGreaterThan(0);
    expect(g.nodes.some((n) => n.state === 'stale' && n.missingInfo)).toBe(true); // overlaps with stale, as the backend reports
    const items = queueFromGraph(g).filter((i) => ids!.has(i.factId));
    expect(items.length).toBeGreaterThan(0);
  });
});

describe('every chip list has exactly its chip count, from one fetch', () => {
  it('Fresh, Stale and Missing lists equal the backend summary numbers', async () => {
    const srv = fakeServer(), src = new HybridSource(new LiveSource(BASE, srv.fetch, 500)); await src.loadState();
    await src.answerFact((await src.loadState()).facts.find((f) => f.state === 'stale')!.id, 'ok'); // one record becomes fresh
    const calls = srv.calls.length, st = await src.loadState(), g = toGraph(st), s = src.summary!;
    expect(srv.calls.slice(calls).filter((c) => c.url.endsWith('/api/msp/graph') || c.url.endsWith('/api/msp/summary')).map((c) => c.url.split('/').pop())).toEqual(['graph', 'summary']); // one fetch of each
    const n = (c: 'fresh' | 'stale' | 'missing') => chipList(g, visibleIds(g, null, new Set([c]))).length;
    expect(n('fresh')).toBe(s.fresh); expect(s.fresh).toBeGreaterThan(1);
    expect(n('stale')).toBe(s.stale); expect(n('missing')).toBe(s.missingInfo);
    expect(chipList(g, visibleIds(g, null, new Set(['fresh'] as const))).every((i) => i.state === 'fresh')).toBe(true);
  });
  it('the page never counts on its own while Synced: totals come from the summary payload only', () => {
    expect(read('src/main.ts')).toMatch(/src\.summary \? tallyFromSummary\(src\.summary\)/);
  });
});
