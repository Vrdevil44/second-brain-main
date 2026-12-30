import { describe, expect, it } from 'vitest';
import { createGraphSource, MockGraphSource, toGraph } from '../src/data/graph';
import { SyntheticSource } from '../src/data/SyntheticSource';
import { isAllClear, queueFromGraph, summarize, summarizeGraph } from '../src/ui/summary';
import { step } from '../src/ui/nav';

const NOW = Date.UTC(2026, 11, 29);
const make = () => new SyntheticSource(() => NOW);

describe('graph adapter shape', () => {
  it('every node has the contract fields and a valid state', async () => {
    const g = await new MockGraphSource(make()).loadGraph();
    expect(g.nodes).toHaveLength(19);
    for (const n of g.nodes) {
      expect(Object.keys(n).sort()).toEqual(['ageDays', 'flagged', 'id', 'label', 'missingInfo', 'question', 'region', 'state']);
      expect(['fresh', 'stale', 'missing']).toContain(n.state);
      expect(Number.isInteger(n.ageDays)).toBe(true);
    }
  });
  it('fresh nodes have no question, every other node has one', async () => {
    const g = await new MockGraphSource(make()).loadGraph();
    for (const n of g.nodes) expect(n.question === null).toBe(n.state === 'fresh');
  });
  it('the flagged node is stale and flagged, and ids are unique', async () => {
    const g = await createGraphSource(make()).loadGraph();
    expect(g.nodes.filter((n) => n.flagged).map((n) => [n.label, n.state])).toEqual([['Endpoint protection', 'stale']]);
    expect(new Set(g.nodes.map((n) => n.id)).size).toBe(19);
  });
});

describe('graph counts reconcile with the strip', () => {
  it('match the state-based summary, and add up to the total', async () => {
    const s = make(), st = await s.loadState(), g = toGraph(st), sum = summarizeGraph(g);
    expect(sum).toEqual(summarize(st));
    expect(sum).toEqual({ fresh: 8, stale: 7, missing: 3, alarm: 1, total: 19 });
    expect(sum.fresh + sum.stale + sum.missing + sum.alarm).toBe(g.nodes.length);
    expect(queueFromGraph(g)).toHaveLength(sum.stale + sum.missing + sum.alarm);
  });
  it('stay reconciled after an answer', async () => {
    const s = make(); const g0 = await new MockGraphSource(s).loadGraph();
    await s.answerFact(g0.nodes.find((n) => n.label === 'Domain renewal')!.id, 'Renewed');
    const g1 = await new MockGraphSource(s).loadGraph();
    expect(summarizeGraph(g1)).toEqual({ fresh: 9, stale: 6, missing: 3, alarm: 1, total: 19 });
    expect(queueFromGraph(g1)).toHaveLength(10);
  });
});

describe('keyboard queue order', () => {
  const setup = async () => { const s = make(); return { s, q: queueFromGraph(await new MockGraphSource(s).loadGraph()) }; };
  it('next from nothing opens the oldest (first missing), previous opens the last', async () => {
    const { q } = await setup();
    expect(step(q, null, 1)!.key).toBe('Wi-Fi controller model');
    expect(step(q, null, -1)!.key).toBe('Endpoint protection');
  });
  it('walks the whole queue in order and wraps around', async () => {
    const { q } = await setup();
    const seen: string[] = []; let cur: number | null = null;
    for (let i = 0; i < q.length + 1; i++) { const n: { key: string; factId: number } = step(q, cur, 1)!; seen.push(n.key); cur = n.factId; }
    expect(seen.slice(0, q.length)).toEqual(q.map((i) => i.key));
    expect(seen[q.length]).toBe(q[0]!.key);
    expect(step(q, q[0]!.factId, -1)!.key).toBe(q[q.length - 1]!.key);
  });
  it('after the open node is answered, next lands on the node that took its place', async () => {
    const { s, q } = await setup();
    const at = q.findIndex((i) => i.key === 'Domain renewal');
    await s.answerFact(q[at]!.factId, 'ok');
    const q2 = queueFromGraph(await new MockGraphSource(s).loadGraph());
    expect(step(q2, q[at]!.factId, 1, at)!.key).toBe(q[at + 1]!.key);
    expect(step(q2, q[at]!.factId, -1, at)!.key).toBe(q[at - 1]!.key);
  });
  it('an empty queue gives nothing', () => { expect(step([], null, 1)).toBeNull(); });
});

describe('all-clear transition', () => {
  it('is false at start, false one answer short, true after the last answer', async () => {
    const s = make();
    expect(isAllClear(summarizeGraph(await new MockGraphSource(s).loadGraph()))).toBe(false);
    const q = queueFromGraph(await new MockGraphSource(s).loadGraph());
    for (const [i, it] of q.entries()) {
      await s.answerFact(it.factId, 'ok');
      expect(isAllClear(summarizeGraph(await new MockGraphSource(s).loadGraph()))).toBe(i === q.length - 1);
    }
    const g = await new MockGraphSource(s).loadGraph();
    expect(queueFromGraph(g)).toEqual([]);
    expect(summarizeGraph(g)).toEqual({ fresh: 19, stale: 0, missing: 0, alarm: 0, total: 19 });
  });
  it('is false for an empty graph', () => { expect(isAllClear({ fresh: 0, stale: 0, missing: 0, alarm: 0, total: 0 })).toBe(false); });
});

import { stepDir } from '../src/ui/keys';
describe('queue keys', () => {
  const ev = (key: string, target: unknown = null, mods: object = {}) => ({ key, target: target as EventTarget | null, ctrlKey: false, metaKey: false, altKey: false, ...mods });
  const input = { tagName: 'INPUT', isContentEditable: false };
  it('N, ] and PageDown go next; P, [ and PageUp go previous', () => {
    expect(['n', 'N', ']', 'PageDown'].map((k) => stepDir(ev(k)))).toEqual([1, 1, 1, 1]);
    expect(['p', 'P', '[', 'PageUp'].map((k) => stepDir(ev(k)))).toEqual([-1, -1, -1, -1]);
  });
  it('letters are ignored while typing, so answers can contain n, p, [ and ]', () => {
    expect(['n', 'p', '[', ']'].map((k) => stepDir(ev(k, input)))).toEqual([0, 0, 0, 0]);
  });
  it('arrows and page keys still step from inside the answer box', () => {
    expect([stepDir(ev('ArrowDown', input)), stepDir(ev('ArrowUp', input)), stepDir(ev('PageDown', input))]).toEqual([1, -1, 1]);
  });
  it('arrows outside a field are left to the orb, and modifier combos are ignored', () => {
    expect([stepDir(ev('ArrowDown')), stepDir(ev('n', null, { ctrlKey: true }))]).toEqual([0, 0]);
  });
});
