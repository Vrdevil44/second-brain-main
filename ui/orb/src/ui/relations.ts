import type { Edge } from '../data/types';
import { CORTEX_PALETTE } from '../scene/cortex';
import type { V3 } from '../scene/math';

export interface Rel {
  kind: string;
  /** Short, readable name ("Served by"). */
  label: string;
  color: V3;
  /** Node ids of the records this relation touches. */
  facts: Set<string>;
  /** Pairs of record node ids to draw an arc between. */
  links: Array<[string, string]>;
}

export const relLabel = (kind: string): string => { const s = kind.replace(/[_-]+/g, ' ').trim().toLowerCase(); return s ? s[0]!.toUpperCase() + s.slice(1) : kind; };
const hashOf = (s: string): number => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
/** One steady colour per relation kind, from the cortex palette (same colour in the legend and on the orb). */
export const relColor = (kind: string): V3 => CORTEX_PALETTE[hashOf(kind) % CORTEX_PALETTE.length]!;

const HUB_CAP = 10;

/**
 * Relations between records. An edge between two records links them directly. An edge from a record to something else
 * (a person, a stack) links the records that share it, so the orb can show how records relate even when the other end
 * is not a record. Sorted by how many records each kind touches.
 */
export function relations(edges: readonly Edge[], recordIds: ReadonlySet<string>): Rel[] {
  const byKind = new Map<string, { facts: Set<string>; links: Map<string, [string, string]>; hubs: Map<string, Set<string>> }>();
  const slot = (k: string) => { let s = byKind.get(k); if (!s) { s = { facts: new Set(), links: new Map(), hubs: new Map() }; byKind.set(k, s); } return s; };
  for (const e of edges) {
    const a = recordIds.has(e.from), b = recordIds.has(e.to);
    if (!a && !b) continue;
    const s = slot(e.kind);
    if (a && b) { s.facts.add(e.from); s.facts.add(e.to); const [x, y] = e.from < e.to ? [e.from, e.to] : [e.to, e.from]; s.links.set(`${x}|${y}`, [x, y]); continue; }
    const rec = a ? e.from : e.to, hub = a ? e.to : e.from;
    s.facts.add(rec);
    let m = s.hubs.get(hub); if (!m) { m = new Set(); s.hubs.set(hub, m); } m.add(rec);
  }
  const out: Rel[] = [];
  for (const [kind, s] of byKind) {
    for (const members of s.hubs.values()) {
      const list = [...members].sort().slice(0, HUB_CAP);
      for (let i = 0; i + 1 < list.length; i++) s.links.set(`${list[i]}|${list[i + 1]}`, [list[i]!, list[i + 1]!]);
    }
    out.push({ kind, label: relLabel(kind), color: relColor(kind), facts: s.facts, links: [...s.links.values()] });
  }
  return out.sort((x, y) => y.facts.size - x.facts.size || (x.kind < y.kind ? -1 : 1));
}

/** Record node ids touched by any of the chosen kinds (null when none are chosen). */
export function touched(rels: readonly Rel[], chosen: ReadonlySet<string>): Set<string> | null {
  if (chosen.size === 0) return null;
  const ids = new Set<string>(); rels.filter((r) => chosen.has(r.kind)).forEach((r) => r.facts.forEach((f) => ids.add(f)));
  return ids;
}
