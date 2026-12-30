// Gap tests as automated checks. node verify.mjs  (exit 1 on any failure)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fold, countsOf } from './fold.mjs';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out');
const registry = JSON.parse(fs.readFileSync(path.join(root, 'registry.v1.json'), 'utf8'));
const events = fs.readFileSync(path.join(root, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const idx = (f) => fs.readFileSync(path.join(root, 'index', f), 'utf8');
const results = []; const t = (id, name, ok, detail = '') => results.push({ id, name, ok, detail });
const s = fold(events, registry); const c = countsOf(s);
const ents = idx('entities.jsonl').trim().split('\n').map(JSON.parse); const days = JSON.parse(idx('timeline/days.json')); const counts = JSON.parse(idx('counts.json'));
const types = new Set(s.registry.entity_types.map((x) => x.id)); const verbs = new Set(s.registry.relation_types.map((x) => x.verb));
t('V01', 'events strictly ordered by seq and time', events.every((e, i) => e.seq === i + 1 && (i === 0 || e.t >= events[i - 1].t)));
t('V02', 'every entity has a registered type', [...s.entities.values()].every((e) => types.has(e.type)), [...new Set([...s.entities.values()].filter((e) => !types.has(e.type)).map((e) => e.type))].join());
t('V03', 'every relation verb is registered (no silent grey)', [...s.relations.values()].every((r) => verbs.has(r.verb)));
t('V04', 'no relation points at a dead or merged entity', [...s.relations.values()].filter((r) => !r.ended).every((r) => s.entities.get(r.from)?.alive && s.entities.get(r.to)?.alive));
t('V05', 'ONE count: entities.jsonl, counts.json, last timeline day and fold agree', ents.length === c.things && counts.things === c.things && days.at(-1).things === c.things && days.at(-1).relations === c.relations && counts.relations === c.relations && days.at(-1).facts === c.facts, JSON.stringify([ents.length, c.things, days.at(-1).things]));
t('V06', 'core is linked to every live entity', [...s.entities.values()].filter((e) => e.alive && e.id !== 'core').every((e) => [...s.relations.values()].some((r) => r.verb === 'CORE_LINK' && !r.ended && r.to === e.id)));
t('V07', 'history spans 180 days with growth over time', days.length >= 180 && days[10].things < days[90].things && days[90].things < days.at(-1).things);
t('V08', 'S1 vendor with 3 contracts to different clients', s.entities.has('vendor-northwind-telecom') && [...s.relations.values()].filter((r) => r.verb === 'SUPPLIES' && r.from === 'vendor-northwind-telecom').length === 3);
const dual = [...s.relations.values()].filter((r) => r.verb === 'EMPLOYS' && !r.ended).reduce((m, r) => (m[r.to] = (m[r.to] || new Set()).add(r.from), m), {});
t('V09', 'S2 one person holds two roles at two organisations', Object.values(dual).some((v) => v.size >= 2));
t('V10', 'S3 client acquisition is a relation with a reason, history kept', [...s.relations.values()].some((r) => r.verb === 'PART_OF' && r.attrs.reason === 'acquisition'));
t('V11', 'S4 duplicate merged, alias kept, old id dead', s.entities.get('company-aldercrest-dup').alive === false && s.entities.get('company-aldercrest').aliases.includes('Aldercrest Tech Group'));
t('V12', 'S5 type registered at runtime and used', s.registry.entity_types.some((x) => x.id === 'DomainRegistration') && c.byType.DomainRegistration > 0);
t('V13', 'S6 relation verb registered at runtime and used', s.registry.relation_types.some((x) => x.verb === 'RESELLS') && c.byVerb.RESELLS > 0);
t('V14', 'S7 per-field staleness exists (stale and fresh both present)', JSON.parse(idx('stale.json')).length > 0 && ents.some((e) => Object.values(e.fields).some((f) => f.state === 'fresh')));
t('V15', 'S8 as-of query: counts differ between day 30 and day 150', days[30].things !== days[150].things);
t('V16', 'S9 one entity timeline replayable from the log', events.filter((e) => e.id === 'client-cl-001' || e.from === 'client-cl-001' || e.to === 'client-cl-001').length >= 8);
t('V17', 'departed person leaves no active unowned client', [...s.entities.values()].filter((e) => e.type === 'Client' && e.alive).every((cl) => [...s.relations.values()].some((r) => r.verb === 'MANAGED_BY' && !r.ended && r.from === cl.id && !s.entities.get(r.to).departed)));
t('V18', 'no real-looking secrets or personal markers', !/password|passwd|secret|@gmail|@outlook|\b\d{3}-\d{2}-\d{4}\b/i.test(idx('entities.jsonl')));
t('V19', 'all emails use .example domains', ents.flatMap((e) => Object.entries(e.fields).filter(([k]) => k === 'email')).every(([, f]) => /\.example$/.test(f.value)));
{ const tv = new Set(registry.relation_types.map((x) => x.verb)), tt = new Set(registry.entity_types.map((x) => x.id)); let ok = true, why = '';
  for (const e of events) { if (e.kind === 'relation.registered') tv.add(e.relation.verb); if (e.kind === 'type.registered') tt.add(e.type.id); if (e.kind === 'relation.added' && !tv.has(e.verb)) { ok = false; why = 'seq ' + e.seq + ' ' + e.verb; break; } if (e.kind === 'entity.created' && !tt.has(e.type)) { ok = false; why = 'seq ' + e.seq + ' ' + e.type; break; } }
  t('V20', 'types and verbs are registered BEFORE first use (replay-safe at every day)', ok, why); }
for (const r of results) console.log((r.ok ? 'PASS ' : 'FAIL ') + r.id + ' ' + r.name + (r.ok ? '' : '  <- ' + r.detail));
const bad = results.filter((r) => !r.ok); console.log(`\n${results.length - bad.length}/${results.length} pass`); process.exit(bad.length ? 1 : 0);
