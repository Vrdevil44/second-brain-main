import { describe, expect, it } from 'vitest';
import { SyntheticSource } from '../src/data/SyntheticSource';

describe('SyntheticSource', () => {
  const NOW = Date.UTC(2026, 11, 29);
  const make = () => new SyntheticSource(() => NOW);

  it('loads 6 regions, 19 facts, and computes freshness', async () => {
    const s = await make().loadState();
    expect(s.regions).toHaveLength(6);
    expect(s.facts).toHaveLength(19);
    expect(s.facts.find((f) => f.key === 'Endpoint protection')!.state).toBe('alarm');
    expect(s.facts.find((f) => f.key === 'After hours contact')!.state).toBe('stale');
    expect(s.asks.length).toBe(s.facts.filter((f) => f.state !== 'fresh').length);
  });

  it('feeds a new fact, then undoes it', async () => {
    const src = make();
    const f = await src.feedFact('Firewall model is Sample FW-70');
    expect(f!.value).toBe('Sample FW-70');
    expect(f!.state).toBe('fresh');
    expect(await src.undoLastFeed()).toBe(true);
    expect((await src.loadState()).facts.find((x) => x.key === 'Firewall model')!.value).toBe('Sample FW-40');
  });

  it('rejects text that is not "name is value"', async () => {
    expect(await make().feedFact('hello there')).toBeNull();
  });

  it('confirming an ask makes the fact fresh again', async () => {
    const src = make();
    await src.loadState();
    const f = await src.confirmAsk('a1');
    expect(f!.state).toBe('fresh');
  });

  it('search finds by key or value', async () => {
    expect((await make().searchFacts('vlan')).map((f) => f.key)).toContain('Guest Wi-Fi VLAN');
  });
});
