import { describe, expect, it } from 'vitest';
import { SyntheticSource } from '../src/data/SyntheticSource';
import { buildQueue, summarize } from '../src/ui/summary';

const NOW = Date.UTC(2026, 11, 29);
const make = () => new SyntheticSource(() => NOW);
const idOf = async (s: SyntheticSource, key: string) => (await s.loadState()).facts.find((f) => f.key === key)!.id;

describe('summary counts', () => {
  it('start at fresh 8, stale 7, missing 3, flagged 1, total 19', async () => {
    expect(summarize(await make().loadState())).toEqual({ fresh: 8, stale: 7, missing: 3, alarm: 1, total: 19 });
  });

  it('update live: a stale answer moves one count from stale to fresh', async () => {
    const s = make();
    await s.answerFact(await idOf(s, 'Internet provider'), 'Sample ISP, 2 Gbps');
    expect(summarize(await s.loadState())).toEqual({ fresh: 9, stale: 6, missing: 3, alarm: 1, total: 19 });
  });

  it('update live: a missing answer moves one count from missing to fresh', async () => {
    const s = make();
    await s.answerFact(await idOf(s, 'Escalation contact'), 'Contact E');
    const sm = summarize(await s.loadState());
    expect([sm.fresh, sm.missing]).toEqual([9, 2]);
    expect(sm.fresh + sm.stale + sm.missing + sm.alarm).toBe(sm.total);
  });
});

describe('question queue', () => {
  const KEYS = [
    'Wi-Fi controller model', 'Escalation contact', 'Backup software seats', // missing first, by id
    'Internet provider', 'Last restore test', 'Domain renewal', 'After hours contact', // then oldest first
    'Admin accounts', 'Server move', 'Retention',
    'Endpoint protection', // flagged, 3 days
  ];

  it('is oldest first: missing leads, then most days since verified', async () => {
    const q = buildQueue(await make().loadState());
    expect(q.map((i) => i.key)).toEqual(KEYS);
    expect(q.map((i) => i.days).slice(3, 10)).toEqual([210, 185, 150, 140, 120, 100, 95]);
  });

  it('carries the exact question for each item', async () => {
    const q = buildQueue(await make().loadState());
    expect(q[0]!.question).toBe('What is the wi-fi controller model?');
    expect(q[3]!.question).toBe('Is internet provider still "Sample ISP, 1 Gbps"?');
  });

  it('an answered question leaves the queue and the order of the rest is unchanged', async () => {
    const s = make();
    await s.answerFact(await idOf(s, 'Domain renewal'), 'Renewed to 2028');
    const q = buildQueue(await s.loadState());
    expect(q.map((i) => i.key)).toEqual(KEYS.filter((k) => k !== 'Domain renewal'));
  });

  it('answering everything empties the queue and the counts', async () => {
    const s = make();
    for (const k of KEYS) await s.answerFact(await idOf(s, k), 'ok');
    const st = await s.loadState();
    expect(buildQueue(st)).toEqual([]);
    expect(summarize(st)).toEqual({ fresh: 19, stale: 0, missing: 0, alarm: 0, total: 19 });
  });
});
