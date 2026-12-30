// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDate, shownDate } from '../src/ui/ago';
import { createPanel } from '../src/ui/panel';
import type { Fact, RecordDetail } from '../src/data/types';

// 2026-12-30 02:30 UTC is the evening of Dec 29 in Vancouver
const EVENING = Date.UTC(2026, 11, 30, 2, 30);
let tz: string | undefined;
beforeEach(() => { tz = process.env.TZ; process.env.TZ = 'America/Vancouver'; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(EVENING); });
afterEach(() => { vi.useRealTimers(); if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; document.body.replaceChildren(); });

describe('dates show in local time, never the UTC day', () => {
  it('an evening in Vancouver is still the 29th, although UTC says the 30th', () => {
    expect(new Date(EVENING).toISOString().slice(0, 10)).toBe('2026-12-30');
    expect(localDate(EVENING)).toBe('2026-12-29');
  });
  it('a record the server stamped fresh today (UTC date) shows the local day; older dates are untouched', () => {
    expect(shownDate('2026-12-30', 0, EVENING)).toBe('2026-12-29');
    expect(shownDate('2026-11-24', 36, EVENING)).toBe('2026-11-24');
    expect(shownDate(null, 0, EVENING)).toBeNull();
  });
  it('the Focus panel shows the local day for a fresh-today record, and the same on the After line', async () => {
    const detail: RecordDetail = { factId: 1, label: 'CL-005', state: 'fresh', ageDays: 0, lastVerified: '2026-12-30', status: 'active', complianceReviewed: true, migrationPlanConfirmed: true, notes: null, domain: 'projects', question: null };
    const root = document.createElement('div'); document.body.appendChild(root);
    const before = { id: 1, nodeId: 'n', region: 'r', kind: 'client', key: 'CL-005', value: '2026-11-24', source: '', daysSinceVerified: 36, state: 'stale' } as Fact;
    const after = { ...before, value: '2026-12-30', daysSinceVerified: 0, state: 'fresh' } as Fact;
    const panel = createPanel(root, async () => ({ before, after }), () => {}, { load: async () => detail, save: async () => detail });
    panel.open(before, 'q'); await vi.advanceTimersByTimeAsync(5);
    expect(root.querySelector('.st .d')!.textContent).toBe('2026-12-29');
    const input = root.querySelector<HTMLInputElement>('input[name=a]')!; input.value = 'ok';
    root.querySelector('form.ans')!.dispatchEvent(new Event('submit', { cancelable: true })); await vi.advanceTimersByTimeAsync(5);
    expect(root.querySelector('.note .after')!.textContent).toBe('After: Fresh · today · 2026-12-29');
    expect(root.textContent).not.toContain('2026-12-30');
  });
});
