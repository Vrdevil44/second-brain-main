#!/usr/bin/env node
// Read-only query interface over out/index. This is the contract an on-box AI calls (CLI now, HTTP routes per the build spec).
// node query.mjs search "northwind renewal" | show <id> | context <id> | neighbors <id> [depth] | path <a> <b> | stale | counts | asof <YYYY-MM-DD> | health
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const idx = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'out', 'index');
const rd = (f) => fs.readFileSync(path.join(idx, f), 'utf8');
const ents = new Map(rd('entities.jsonl').trim().split('\n').map((l) => JSON.parse(l)).map((e) => [e.id, e]));
const inv = JSON.parse(rd('inverted.json'));
const tok = (t) => t.toLowerCase().replace(/[^a-z0-9\s.@-]/g, ' ').split(/\s+/).filter((x) => x.length > 1);
const [cmd, ...a] = process.argv.slice(2);
const out = (o) => console.log(typeof o === 'string' ? o : JSON.stringify(o, null, 1));
if (cmd === 'search') {
  const score = new Map();
  for (const t of tok(a.join(' '))) for (const id of inv[t] || []) score.set(id, (score.get(id) || 0) + 1 + (ents.get(id).name.toLowerCase().includes(t) ? 2 : 0));
  out([...score].sort((x, y) => y[1] - x[1]).slice(0, 8).map(([id, sc]) => ({ id, type: ents.get(id).type, name: ents.get(id).name, score: sc, lens: ents.get(id).lens })));
} else if (cmd === 'show') out(ents.get(a[0]) || 'Unrecorded');
else if (cmd === 'context') { const p = rd('context-packs.jsonl').trim().split('\n').map((l) => JSON.parse(l)).find((x) => x.id === a[0]); out(p ? p.md : 'Unrecorded'); }
else if (cmd === 'neighbors') { const depth = +(a[1] || 1); const seen = new Map([[a[0], 0]]); let fr = [a[0]]; for (let d = 1; d <= depth; d++) { const nx = []; for (const id of fr) for (const l of ents.get(id)?.links || []) if (!seen.has(l.id)) { seen.set(l.id, d); nx.push(l.id); } fr = nx; } out([...seen].map(([id, d]) => ({ id, name: ents.get(id)?.name, hops: d }))); }
else if (cmd === 'path') { const [s, t] = a; const prev = new Map([[s, null]]); const q = [s]; while (q.length) { const c = q.shift(); if (c === t) break; for (const l of ents.get(c)?.links || []) if (!prev.has(l.id)) { prev.set(l.id, { from: c, verb: l.verb }); q.push(l.id); } }
  if (!prev.has(t)) out('Unrecorded: no path'); else { const hops = []; for (let c = t; prev.get(c); c = prev.get(c).from) hops.unshift(`${ents.get(prev.get(c).from).name} -[${prev.get(c).verb}]-> ${ents.get(c).name}`); out(hops.join('\n')); } }
else if (cmd === 'stale') out(JSON.parse(rd('stale.json')).slice(0, 15));
else if (cmd === 'counts') out(JSON.parse(rd('counts.json')));
else if (cmd === 'asof') { const d = JSON.parse(rd('timeline/days.json')).find((x) => x.date === a[0]); out(d || 'Unrecorded: outside history'); }
else if (cmd === 'health') { const c = JSON.parse(rd('counts.json')); out({ open_asks: c.openAsks, open_heals: c.openHeals, stale_fields: JSON.parse(rd('stale.json')).length }); }
else out('usage: search|show|context|neighbors|path|stale|counts|asof|health');
