import type { GraphPayload } from '../data/graph';
import { toGraph } from '../data/graph';
import type { MspSummary } from '../data/msp';
import type { BrainState } from '../data/types';

export interface Summary { fresh: number; stale: number; missing: number; alarm: number; total: number }

/** Counts for the strip. Flagged nodes are counted apart from plain stale ones. */
export function summarizeGraph(g: GraphPayload): Summary {
  const n = (p: (x: GraphPayload['nodes'][number]) => boolean) => g.nodes.filter(p).length;
  return {
    fresh: n((x) => x.state === 'fresh'),
    stale: n((x) => x.state === 'stale' && !x.flagged),
    missing: n((x) => x.state === 'missing'),
    alarm: n((x) => x.flagged),
    total: g.nodes.length,
  };
}
export const summarize = (st: BrainState): Summary => summarizeGraph(toGraph(st));

export const isAllClear = (s: Summary) => s.total > 0 && s.stale + s.missing + s.alarm === 0;

export interface QueueItem { factId: number; key: string; state: 'stale' | 'missing' | 'alarm'; days: number; question: string }

/**
 * Open questions, oldest first. Missing nodes have never been answered, so they lead.
 * Then the rest by age (most days first), ties by id. Answered nodes are fresh, so they drop out.
 */
export function queueFromGraph(g: GraphPayload): QueueItem[] {
  const items: QueueItem[] = [];
  for (const x of g.nodes) {
    if (x.state === 'fresh' || x.question === null) continue;
    items.push({ factId: x.id, key: x.label, state: x.state === 'missing' ? 'missing' : x.flagged ? 'alarm' : 'stale', days: x.ageDays, question: x.question });
  }
  const rank = (i: QueueItem) => (i.state === 'missing' ? 0 : 1);
  return items.sort((a, b) => rank(a) - rank(b) || b.days - a.days || a.factId - b.factId);
}
export const buildQueue = (st: BrainState): QueueItem[] => queueFromGraph(toGraph(st));

/**
 * The one set of numbers every part of the page shows: the top strip, the open-question button, the queue and the domain list.
 * Always counted over all records (a filter dims the orb and narrows the lists, it never changes these totals).
 */
export interface Tally extends Summary { open: number }
export function tallyOf(g: GraphPayload): Tally { return { ...summarizeGraph(g), open: queueFromGraph(g).length }; }

/**
 * Live (Synced): the numbers are the backend's own summary (totalRecords, fresh, stale, missingInfo, openQuestions), never a tally of sample data.
 * `missing` is the server's "missing information" flag count, which can overlap with stale, exactly as the server reports it.
 */
export const tallyFromSummary = (s: MspSummary): Tally => ({ fresh: s.fresh, stale: s.stale, missing: s.missingInfo, alarm: 0, total: s.totalRecords, open: s.openQuestions });
