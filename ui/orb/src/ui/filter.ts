import type { GraphNode, GraphPayload } from '../data/graph';
import type { Summary } from './summary';

export type Chip = 'fresh' | 'stale' | 'missing' | 'alarm';
export const CHIPS: Chip[] = ['fresh', 'stale', 'missing', 'alarm'];

/** Which count a node belongs to. Same rule as the strip: flagged nodes are counted apart from plain stale ones. */
export const chipOf = (n: GraphNode): Chip => (n.flagged ? 'alarm' : n.state);

/** Words in the query must all appear in the record's name or question. Empty query matches nothing special (returns null = no text filter). */
export function localMatch(g: GraphPayload, query: string): Set<number> | null {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const ids = new Set<number>();
  for (const n of g.nodes) {
    const hay = `${n.label} ${n.question ?? ''}`.toLowerCase();
    if (words.every((w) => hay.includes(w))) ids.add(n.id);
  }
  return ids;
}

/** Chip counts for the current text filter. With no text filter these equal the summary counts. */
export function chipCounts(g: GraphPayload, text: Set<number> | null): Summary {
  const c: Summary = { fresh: 0, stale: 0, missing: 0, alarm: 0, total: 0 };
  for (const n of g.nodes) {
    if (text && !text.has(n.id)) continue;
    c[chipOf(n)]++; c.total++;
  }
  return c;
}

/** The ids that stay visible: the text matches, and (when any chip is on) the node's chip is on. Null means nothing is filtered. */
export function visibleIds(g: GraphPayload, text: Set<number> | null, chips: ReadonlySet<Chip>): Set<number> | null {
  if (!text && chips.size === 0) return null;
  const out = new Set<number>();
  for (const n of g.nodes) {
    if (text && !text.has(n.id)) continue;
    if (chips.size > 0 && !chips.has(chipOf(n))) continue;
    out.add(n.id);
  }
  return out;
}
