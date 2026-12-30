// Pure fold: events -> state. The one canonical counter lives here (countsOf).
// Used by the generator, indexer, verifier and (per build spec) the backend.
export function emptyState(registry) {
  return {
    registry: JSON.parse(JSON.stringify(registry)),
    entities: new Map(),   // id -> {id,type,name,aliases[],born,alive,fields:{key:{value,verified_at,set_at}},mergedInto?}
    relations: new Map(),  // rid -> {rid,verb,from,to,attrs,born,ended?}
    asks: new Map(), heals: new Map(), lastSeq: 0, lastT: null, eventCount: 0,
    log: new Map(),        // entity id -> last N events (for context packs)
  };
}
const dayOf = (t) => t.slice(0, 10);
export function apply(s, e) {
  s.lastSeq = e.seq; s.lastT = e.t; s.eventCount++;
  const note = (id) => { if (!id) return; const a = s.log.get(id) || []; a.push(e); if (a.length > 8) a.shift(); s.log.set(id, a); };
  switch (e.kind) {
    case 'type.registered': s.registry.entity_types.push(e.type); break;
    case 'relation.registered': s.registry.relation_types.push(e.relation); break;
    case 'entity.created':
      s.entities.set(e.id, { id: e.id, type: e.type, name: e.name, aliases: e.aliases || [], born: e.t, alive: true, fields: {} }); note(e.id); break;
    case 'entity.renamed': { const x = s.entities.get(e.id); x.aliases.push(x.name); x.name = e.name; note(e.id); break; }
    case 'field.set': { const x = s.entities.get(e.id); if (x) { x.fields[e.key] = { value: e.value, verified_at: e.verified_at || e.t, set_at: e.t }; note(e.id); } break; }
    case 'field.verified': { const x = s.entities.get(e.id); if (x && x.fields[e.key]) { x.fields[e.key].verified_at = e.t; note(e.id); } break; }
    case 'relation.added': s.relations.set(e.rid, { rid: e.rid, verb: e.verb, from: e.from, to: e.to, attrs: e.attrs || {}, born: e.t }); note(e.from); note(e.to); break;
    case 'relation.ended': { const r = s.relations.get(e.rid); if (r) { r.ended = e.t; r.reason = e.reason; note(r.from); note(r.to); } break; }
    case 'entity.departed': { const x = s.entities.get(e.id); x.departed = e.t; note(e.id); break; }
    case 'entity.merged': {
      const f = s.entities.get(e.from), i = s.entities.get(e.into);
      i.aliases.push(f.name, ...f.aliases); f.alive = false; f.mergedInto = e.into;
      for (const r of s.relations.values()) { if (r.ended) continue; if (r.from === e.from) r.from = e.into; if (r.to === e.from) r.to = e.into; }
      for (const r of s.relations.values()) if (r.verb === 'CORE_LINK' && !r.ended && r.to === e.into) { if ([...s.relations.values()].filter((q) => q.verb === 'CORE_LINK' && !q.ended && q.to === e.into).length > 1 && r.born >= e.t.slice(0,0)) { r.ended = e.t; r.reason = 'merged duplicate'; break; } }
      note(e.into); break; }
    case 'ask.raised': s.asks.set(e.qid, { qid: e.qid, id: e.id, key: e.key, question: e.question, raised: e.t, open: true }); note(e.id); break;
    case 'ask.answered': { const a = s.asks.get(e.qid); if (a) { a.open = false; a.answered = e.t; } break; }
    case 'heal.proposed': s.heals.set(e.hid, { hid: e.hid, rule: e.rule, detail: e.detail, ids: e.ids || [], open: true, raised: e.t }); break;
    case 'heal.resolved': { const h = s.heals.get(e.hid); if (h) { h.open = false; h.outcome = e.outcome; } break; }
    case 'sleep.consolidated': break;
    default: throw new Error('unknown event kind ' + e.kind);
  }
}
export function fold(events, registry, uptoSeq = Infinity, uptoT = null) {
  const s = emptyState(registry);
  for (const e of events) { if (e.seq > uptoSeq) break; if (uptoT && e.t > uptoT) break; apply(s, e); }
  return s;
}
// THE canonical count. Every surface must cite this function's output.
export function countsOf(s) {
  const hidden = new Set(s.registry.relation_types.filter((r) => r.hidden_in_counts).map((r) => r.verb));
  const things = [...s.entities.values()].filter((e) => e.alive).length;
  const relations = [...s.relations.values()].filter((r) => !r.ended && !hidden.has(r.verb)).length;
  const facts = [...s.entities.values()].filter((e) => e.alive).reduce((n, e) => n + Object.keys(e.fields).length, 0);
  const byType = {};
  for (const e of s.entities.values()) if (e.alive) byType[e.type] = (byType[e.type] || 0) + 1;
  const byVerb = {};
  for (const r of s.relations.values()) if (!r.ended) byVerb[r.verb] = (byVerb[r.verb] || 0) + 1;
  return { things, relations, facts, byType, byVerb, openAsks: [...s.asks.values()].filter((a) => a.open).length, openHeals: [...s.heals.values()].filter((h) => h.open).length };
}
export function freshness(s, e, asOf) {
  const t = s.registry.entity_types.find((x) => x.id === e.type);
  const out = {};
  for (const [k, f] of Object.entries(e.fields)) {
    const def = (t?.fields || []).find((d) => d.key === k);
    const age = Math.floor((Date.parse(asOf) - Date.parse(f.verified_at)) / 86400000);
    out[k] = { age_days: age, state: def?.fresh_days ? (age > def.fresh_days ? 'stale' : 'fresh') : 'static' };
  }
  return out;
}
export { dayOf };
