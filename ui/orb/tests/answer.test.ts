import { describe, expect, it } from 'vitest';
import { SyntheticSource } from '../src/data/SyntheticSource';

const NOW = Date.UTC(2026, 11, 29);
const make = () => new SyntheticSource(() => NOW);
const find = async (s: SyntheticSource, key: string) => (await s.loadState()).facts.find((f) => f.key === key)!;

describe('staleness states', () => {
  it('shows fresh, stale and missing together, with exact counts', async () => {
    const st = await make().loadState();
    const n = (k: string) => st.facts.filter((f) => f.state === k).length;
    expect([n('fresh'), n('stale'), n('missing'), n('alarm')]).toEqual([8, 7, 3, 1]);
  });

  it('asks the exact question for a missing fact and a stale fact', async () => {
    const st = await make().loadState();
    const q = (key: string) => st.asks.find((a) => a.factId === st.facts.find((f) => f.key === key)!.id)!.question;
    expect(q('Wi-Fi controller model')).toBe('What is the wi-fi controller model?');
    expect(q('After hours contact')).toBe('Is after hours contact still "Contact B"?');
  });

  it('a missing fact has no value and is 0 days old', async () => {
    const f = await find(make(), 'Escalation contact');
    expect([f.state, f.value, f.daysSinceVerified]).toEqual(['missing', '', 0]);
  });
});

describe('answering', () => {
  it('stale becomes fresh, with a before and after, and its question goes away', async () => {
    const s = make();
    const before = await find(s, 'After hours contact');
    const res = await s.answerFact(before.id, 'Contact C');
    expect(res!.before).toMatchObject({ state: 'stale', value: 'Contact B', daysSinceVerified: 140 });
    expect(res!.after).toMatchObject({ state: 'fresh', value: 'Contact C', daysSinceVerified: 0 });
    const st = await s.loadState();
    expect(st.asks.some((a) => a.factId === before.id)).toBe(false);
    expect(st.facts.filter((f) => f.state === 'stale')).toHaveLength(6);
  });

  it('missing becomes fresh with the typed value', async () => {
    const s = make();
    const m = await find(s, 'Backup software seats');
    const res = await s.answerFact(m.id, '  12 seats  ');
    expect(res!.before.state).toBe('missing');
    expect(res!.after).toMatchObject({ state: 'fresh', value: '12 seats' });
  });

  it('a flagged (alarm) fact also clears when answered', async () => {
    const s = make();
    const a = await find(s, 'Endpoint protection');
    expect((await s.answerFact(a.id, 'All devices covered'))!.after.state).toBe('fresh');
  });

  it('blank answers and fresh facts change nothing', async () => {
    const s = make();
    const m = await find(s, 'Wi-Fi controller model');
    expect(await s.answerFact(m.id, '   ')).toBeNull();
    expect((await find(s, 'Wi-Fi controller model')).state).toBe('missing');
    const fresh = await find(s, 'Backup target');
    expect(await s.answerFact(fresh.id, 'x')).toBeNull();
    expect(await s.answerFact(9999, 'x')).toBeNull();
  });

  it('records the answer in history, and reset puts the flags back', async () => {
    const s = make();
    const m = await find(s, 'Escalation contact');
    await s.answerFact(m.id, 'Contact D');
    expect((await s.getHistory())[0]).toMatchObject({ action: 'Answered', detail: 'Escalation contact' });
    await s.reset();
    expect((await find(s, 'Escalation contact')).state).toBe('missing');
  });
});
