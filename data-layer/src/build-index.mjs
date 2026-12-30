// Builds the AI-queryable index from events. node build-index.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fold, apply, emptyState, countsOf, freshness } from './fold.mjs';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'registry.v1.json'), 'utf8'));
const events = fs.readFileSync(path.join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const asOf = events.at(-1).t;
const s = fold(events, registry);
const tdef = (id) => s.registry.entity_types.find((t) => t.id === id);
const lensOf = (type) => (s.registry.lenses.find((l) => l.types.includes(type)) || { id: tdef(type)?.lens || 'Other' }).id;
const nm = (id) => s.entities.get(id)?.name || id;
const idx = path.join(root, 'index'); fs.mkdirSync(path.join(idx, 'timeline'), { recursive: true });
// adjacency (active, non core)
const adj = new Map();
for (const r of s.relations.values()) { if (r.ended || r.verb === 'CORE_LINK') continue;
  const def = s.registry.relation_types.find((x) => x.verb === r.verb);
  (adj.get(r.from) || adj.set(r.from, []).get(r.from)).push({ verb: r.verb, dir: 'out', other: r.to, attrs: r.attrs, rid: r.rid });
  (adj.get(r.to) || adj.set(r.to, []).get(r.to)).push({ verb: def?.inverse || r.verb, dir: 'in', other: r.from, attrs: r.attrs, rid: r.rid }); }
const tok = (t) => t.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s.@-]/g, ' ').split(/\s+/).filter((x) => x.length > 1);
const inverted = {}; const ents = []; const packs = [];
for (const e of s.entities.values()) {
  if (!e.alive) continue;
  const fr = freshness(s, e, asOf); const nb = adj.get(e.id) || [];
  const rec = { id: e.id, type: e.type, lens: e.type === 'Core' ? null : lensOf(e.type), name: e.name, aliases: e.aliases, born: e.born, departed: e.departed || null,
    fields: Object.fromEntries(Object.entries(e.fields).map(([k, f]) => [k, { value: f.value, verified_at: f.verified_at, ...fr[k] }])),
    links: nb.map((n) => ({ verb: n.verb, dir: n.dir, id: n.other, name: nm(n.other), attrs: n.attrs })), degree: nb.length };
  ents.push(rec);
  const text = [e.name, ...e.aliases, e.type, rec.lens, ...Object.values(e.fields).map((f) => String(f.value)), ...nb.map((n) => nm(n.other))].join(' ');
  for (const t of new Set(tok(text))) (inverted[t] ||= []).push(e.id);
  const t = tdef(e.type);
  const roles = nb.filter((n) => n.attrs && n.attrs.role).map((n) => nm(n.other) + ' (' + n.attrs.role + ')');
  const md = [`# ${e.name}`, `type: ${e.type} | lens: ${rec.lens} | id: ${e.id}${e.departed ? ' | departed ' + e.departed.slice(0, 10) : ''}`,
    ...(t?.headings || []).map((h) => `## ${h}`),
    '### Fields', ...Object.entries(rec.fields).map(([k, f]) => `- ${k}: ${f.value} (verified ${f.verified_at.slice(0, 10)}, ${f.state}${f.state === 'stale' ? ' ' + f.age_days + 'd' : ''})`),
    '### Links', ...nb.map((n) => `- ${n.verb} ${nm(n.other)} [${n.other}]${n.attrs && Object.keys(n.attrs).length ? ' ' + JSON.stringify(n.attrs) : ''}`),
    ...(roles.length ? ['### Roles', ...roles.map((r) => '- ' + r)] : []),
    '### Recent changes', ...(s.log.get(e.id) || []).map((x) => `- ${x.t.slice(0, 10)} ${x.kind}${x.key ? ' ' + x.key : ''}${x.verb ? ' ' + x.verb : ''}`)].join('\n');
  packs.push({ id: e.id, type: e.type, md });
}
fs.writeFileSync(path.join(idx, 'entities.jsonl'), ents.map((x) => JSON.stringify(x)).join('\n') + '\n');
fs.writeFileSync(path.join(idx, 'inverted.json'), JSON.stringify(inverted));
fs.writeFileSync(path.join(idx, 'context-packs.jsonl'), packs.map((x) => JSON.stringify(x)).join('\n') + '\n');
const counts = countsOf(s); fs.writeFileSync(path.join(idx, 'counts.json'), JSON.stringify({ as_of: asOf, last_seq: s.lastSeq, ...counts }, null, 1));
// per-day timeline: counts + events summary (drives the slider, burst bars and replay)
const days = []; const st = emptyState(registry); let i = 0; const d0 = Date.parse(events[0].t.slice(0, 10));
const lastDay = Math.floor((Date.parse(events.at(-1).t.slice(0, 10)) - d0) / 86400000);
for (let d = 0; d <= lastDay; d++) { const date = new Date(d0 + d * 86400000).toISOString().slice(0, 10); const todays = [];
  while (i < events.length && events[i].t.slice(0, 10) === date) { apply(st, events[i]); todays.push(events[i]); i++; }
  const c = countsOf(st); const kinds = {}; todays.forEach((e) => kinds[e.kind] = (kinds[e.kind] || 0) + 1);
  days.push({ day: d, date, seq_to: st.lastSeq, things: c.things, relations: c.relations, facts: c.facts, open_asks: c.openAsks, open_heals: c.openHeals, events: todays.length, kinds,
    headline: todays.filter((e) => ['entity.created','entity.merged','type.registered','relation.registered','entity.departed','heal.proposed','heal.resolved'].includes(e.kind)).slice(0, 4).map((e) => e.kind + ' ' + (e.name || e.id || e.from || (e.type && e.type.id) || (e.relation && e.relation.verb) || e.rule || e.hid)) }); }
fs.writeFileSync(path.join(idx, 'timeline', 'days.json'), JSON.stringify(days));
fs.writeFileSync(path.join(idx, 'stale.json'), JSON.stringify(ents.flatMap((e) => Object.entries(e.fields).filter(([, f]) => f.state === 'stale').map(([k, f]) => ({ id: e.id, name: e.name, field: k, age_days: f.age_days }))).sort((a, b) => b.age_days - a.age_days), null, 1));
console.log('entities', ents.length, 'tokens', Object.keys(inverted).length, 'days', days.length, 'counts', counts.things, counts.relations, counts.facts);
