// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { HybridSource } from '../src/data/HybridSource';
import { LiveSource } from '../src/data/LiveSource';
import { MspDown, MspRefused } from '../src/data/msp';
import type { Fact } from '../src/data/types';
import { ago } from '../src/ui/ago';
import { createChanges } from '../src/ui/changes';
import { createPanel } from '../src/ui/panel';
import { buildQueue, summarize } from '../src/ui/summary';
import { BASE, fakeServer } from './helpers/fakeServer';

const make = (srv: ReturnType<typeof fakeServer>) => new HybridSource(new LiveSource(BASE, srv.fetch, 500));
afterEach(() => { document.body.replaceChildren(); });

describe('refetch after a live answer', () => {
  it('reads graph, summary and questions again after the POST, in that order', async () => {
    const srv = fakeServer(), src = make(srv), st = await src.loadState();
    srv.calls.length = 0;
    await src.answerFact(st.facts[1]!.id, 'ok');
    await src.loadState();
    const seq = srv.calls.map((c) => `${c.method} ${c.url.slice(BASE.length).split('?')[0]}`);
    expect(seq[0]).toBe('POST /api/msp/answer');
    expect(seq.slice(1).sort()).toEqual(['GET /api/msp/graph', 'GET /api/msp/questions', 'GET /api/msp/summary']);
  });
  it('strip and queue follow the server, including changes the page could not guess', async () => {
    const srv = fakeServer(); srv.alsoFresh = 'client-cl-003';
    const src = make(srv), st = await src.loadState();
    await src.answerFact(st.facts.find((f) => f.key.includes('Sample Two'))!.id, 'ok');
    const st2 = await src.loadState(), sum = summarize(st2);
    expect([sum.fresh, sum.stale, sum.missing]).toEqual([3, 0, 1]); // local clearing alone would say 2, 1, 1
    expect(sum.fresh).toBe(src.summary!.fresh);
    expect(buildQueue(st2).map((i) => i.key)).toEqual(['CL-004 · Sample Four']);
  });
});

describe('refusal and backend-down keep the typed text', () => {
  const fact: Fact = { id: 1, nodeId: 'client-cl-002', region: 'Network', kind: 'client', key: 'CL-002 · Sample Two', value: '2026-11-24', source: 's', daysSinceVerified: 36, state: 'stale' };
  const setup = (onSubmit: () => Promise<never>) => {
    const root = document.createElement('div'); document.body.appendChild(root);
    const panel = createPanel(root, onSubmit);
    panel.open(fact, 'Please confirm.');
    const input = root.querySelector('input')!, note = root.querySelector('.note')!;
    const send = async (text: string) => { input.value = text; root.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); await new Promise((r) => setTimeout(r, 0)); };
    return { root, panel, input, note, send };
  };
  it('a refused answer shows the short message and leaves the text in the box', async () => {
    const t = setup(async () => { throw new MspRefused('That looks like a secret. Not saved.'); });
    await t.send('my half-typed answer');
    expect(t.note.textContent).toBe('That looks like a secret. Not saved.');
    expect(t.input.value).toBe('my half-typed answer');
  });
  it('backend down shows the offline message, keeps the text, and the form stays usable', async () => {
    const t = setup(async () => { throw new MspDown('Backend offline. Showing sample data.'); });
    await t.send('keep me');
    expect(t.note.textContent).toBe('Backend offline. Showing sample data.');
    expect(t.input.value).toBe('keep me');
    expect(t.root.querySelector('form')!.hidden).toBe(false);
  });
  it('an unexpected error shows a generic line, never the raw error', async () => {
    const t = setup(async () => { throw new Error(''); });
    await t.send('abc');
    expect(t.note.textContent).toBe('Not saved.');
  });
  it('Escape closes the panel but the draft comes back when it is reopened', async () => {
    const t = setup(async () => { throw new MspDown('x'); });
    t.input.value = 'draft text';
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(t.root.querySelector<HTMLElement>('.lb-panel')!.hidden).toBe(true);
    t.panel.open(fact, 'Please confirm.');
    expect(t.root.querySelector('input')!.value).toBe('draft text');
  });
});

describe('changelog view', () => {
  const answerTwo = async (srv: ReturnType<typeof fakeServer>, src: HybridSource) => {
    const st = await src.loadState();
    await src.answerFact(st.facts.find((f) => f.key.includes('Sample Two'))!.id, 'a');
    await src.answerFact(st.facts.find((f) => f.key.includes('Sample Four'))!.id, 'b');
  };
  it('live: newest first, names the record, asks the server for a capped list', async () => {
    const srv = fakeServer(), src = make(srv); await answerTwo(srv, src);
    srv.calls.length = 0;
    const items = await src.getHistory(8);
    expect(srv.calls.map((c) => c.url)).toEqual([`${BASE}/api/msp/changelog?limit=8`]);
    expect(items.map((i) => i.detail)).toEqual(['CL-004 · Sample Four', 'CL-002 · Sample Two']);
    expect(await src.getHistory(1)).toHaveLength(1);
  });
  it('live but empty: quiet empty state, no rows, no text', async () => {
    const srv = fakeServer(), src = make(srv); await src.loadState();
    const root = document.createElement('div'); document.body.appendChild(root);
    const c = createChanges(root); c.render(await src.getHistory(8)); c.toggle();
    expect(root.querySelectorAll('li')).toHaveLength(0);
    const empty = root.querySelector('[role=status]')!;
    expect(empty.getAttribute('aria-label')).toBe('No changes yet');
    expect(empty.querySelector('svg')).not.toBeNull();
  });
  it('rows show a check, the record and a short age, and never the typed answer', async () => {
    const srv = fakeServer(), src = make(srv); await answerTwo(srv, src);
    const root = document.createElement('div'); document.body.appendChild(root);
    const c = createChanges(root); c.render(await src.getHistory(8));
    const rows = [...root.querySelectorAll('li')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.querySelector('.k')!.textContent).toBe('CL-004 · Sample Four');
    expect(rows[0]!.querySelector('svg')).not.toBeNull();
    expect(root.textContent).not.toMatch(/ a$| b$/);
  });
  it('mock fallback shows only the answers given on this page, newest first', async () => {
    const srv = fakeServer(); srv.down = true;
    const src = make(srv), st = await src.loadState();
    expect(await src.getHistory(8)).toEqual([]); // the "Loaded" line is not a change
    const stale = st.facts.filter((f) => f.state === 'stale');
    await src.answerFact(stale[0]!.id, 'x'); await src.answerFact(stale[1]!.id, 'y');
    const items = await src.getHistory(8);
    expect(items.map((i) => i.detail)).toEqual([stale[1]!.key, stale[0]!.key]);
    expect(items.every((i) => i.action === 'Answered')).toBe(true);
  });
  it('live that dies while the list is open falls back to the mock list and says so', async () => {
    const srv = fakeServer(), src = make(srv); await answerTwo(srv, src);
    const modes: string[] = []; src.onMode((m) => modes.push(m));
    srv.down = true;
    expect(await src.getHistory(8)).toEqual([]);
    expect(modes).toEqual(['mock']);
  });
  it('short ages', () => {
    const now = Date.UTC(2026, 11, 30, 12);
    expect(['2026-12-30T11:59:40Z', '2026-12-30T11:55:00Z', '2026-12-30T09:00:00Z', '2026-12-27T12:00:00Z', 'nope'].map((t) => ago(t, now))).toEqual(['now', '5m', '3h', '3d', '']);
  });
});
