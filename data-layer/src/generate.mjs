// Deterministic synthetic history generator. node generate.mjs [seed]
// All names are invented. No real person, client, or vendor is represented.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'out'); fs.mkdirSync(OUT, { recursive: true });
const registry = JSON.parse(fs.readFileSync(path.join(here, 'registry.v1.json'), 'utf8'));
let seed = Number(process.argv[2] || 20261230);
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const START = Date.parse('2026-07-03T00:00:00Z'), DAYS = 180;
const iso = (day, h = 9, m = 0) => new Date(START + day * 86400000 + h * 3600000 + m * 60000).toISOString();
const dateOnly = (day) => iso(day).slice(0, 10);
const events = []; let seq = 0, rid = 0, qid = 0, hid = 0;
const ev = (day, kind, body, actor = 'system') => events.push({ day: Math.min(day, DAYS), gi: events.length, kind, actor, ...body });
const ents = new Map();
const mk = (day, id, type, name, fields = {}, aliases = [], actor = 'system') => {
  ents.set(id, { id, type, name }); ev(day, 'entity.created', { id, type, name, aliases }, actor);
  if (id !== 'core') rel(day, 'CORE_LINK', 'core', id);
  for (const [k, v] of Object.entries(fields)) ev(day, 'field.set', { id, key: k, value: v }, actor);
};
const rel = (day, verb, from, to, attrs = {}, actor = 'system') => { const r = 'r-' + String(++rid).padStart(4, '0'); ev(day, 'relation.added', { rid: r, verb, from, to, attrs }, actor); return r; };

const first = ['Lucia','Yuki','Marcus','Tom','Aisha','Chris','Harpreet','Emily','Kevin','Priya','Dmitri','Noor','Elena','Sam','Jordan','Mei','Omar','Sofia','Liam','Ines','Raj','Hana','Theo','Zara','Nico','Amara','Felix','Leila','Owen','Ruth'];
const last = ['Fernandez','Tanabe','Whitfield','Becker','Bello','Petrakis','Gill','Sorensen','Nakamura','Raman','Volkov','Haddad','Marek','Okafor','Lindqvist','Chen','Farouk','Costa','Doyle','Moreau','Iyer','Sato','Brandt','Khan','Lopez','Adeyemi','Novak','Rahimi','Hughes','Ito'];
const usedNames = new Set(); const nameGen = () => { let n; do { n = pick(first) + ' ' + pick(last); } while (usedNames.has(n)); usedNames.add(n); return n; };
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---- day 0 baseline
ev(0, 'entity.created', { id: 'core', type: 'Core', name: 'Core', aliases: [] }); ents.set('core', { type: 'Core' });
mk(0, 'company-aldercrest', 'Company', 'Aldercrest Technology Group', { legal_name: 'Aldercrest Technology Group Ltd', timezone: 'America/Vancouver' });
rel(0, 'OWNS_COMPANY', 'core', 'company-aldercrest');
const staff = [];
for (const [n, t] of [['Lucia Fernandez','Service delivery lead'],['Yuki Tanabe','Senior engineer'],['Tom Becker','Engineer'],['Priya Raman','Engineer'],['Dmitri Volkov','Security analyst'],['Noor Haddad','Account manager']]) {
  usedNames.add(n); const id = 'person-' + slug(n); staff.push(id);
  mk(0, id, 'Person', n, { title: t, email: slug(n).replace('-', '.') + '@aldercrest.example', phone: '604-555-01' + int(10, 99) });
  rel(0, 'EMPLOYS', 'company-aldercrest', id, { role: 'staff', active: true });
}
const stds = [['PIPEDA','Privacy'],['PCI DSS','Card payments'],['BC PIPA','Privacy'],['Provincial health privacy law','Health data'],['Cyber insurance requirements','Insurance'],['CIS Controls v8','Baseline']];
const stdIds = stds.map(([n, f]) => { const id = 'std-' + slug(n); mk(0, id, 'Standard', n, { framework: f, scope: 'Client-facing systems' }); return id; });
const svcs = ['Managed backup','Firewall management','Microsoft 365 administration','Helpdesk','Endpoint monitoring'];
const svcIds = svcs.map((n) => { const id = 'svc-' + slug(n); mk(0, id, 'Service', n, { owner_team: 'Service delivery', state: 'up' }); rel(0, 'PROVIDES', 'company-aldercrest', id); return id; });
const procs = ['Backup verification','New user onboarding','Offboarding','Firewall change review','Patch window','Incident triage','Quarterly access review','Restore drill'];
const procIds = procs.map((n) => { const id = 'proc-' + slug(n); mk(0, id, 'Procedure', n, { owner: pick(staff).replace('person-','').replace('-',' '), last_run: dateOnly(0) }); return id; });
const decs = [['Harbour standard stack','accepted'],['Appliance continuity pattern','accepted'],['Lean essentials stack','accepted'],['Legacy mixed environments','proposed'],['Practical value stack','accepted']];
decs.forEach(([n, s], i) => mk(0, 'dec-' + (i + 1), 'Decision', 'Decision record: ' + n, { status: s }));
const vendors = [];
const addVendor = (day, name, service) => { const id = 'vendor-' + slug(name); vendors.push(id); mk(day, id, 'Vendor', name, { service, support_line: '1-800-555-0' + int(100, 199) }); return id; };
['Harbourline ISP','Cobalt Firewalls','Summit Cloud Backup'].forEach((n, i) => addVendor(0, n, ['Internet circuits','Firewall hardware','Cloud backup'][i]));
const addContract = (day, vendorId, clientId, label) => {
  const id = 'contract-' + slug(label); const num = pick(['HL','CF','SC','NW','MX']) + '-' + int(10, 99);
  mk(day, id, 'Contract', label + ' ' + num, { number: num, start: dateOnly(day), renewal: dateOnly(day + int(200, 700)), sla: pick(['4h','8h','NBD']) });
  rel(day, 'SUPPLIES', vendorId, id); rel(day, 'UNDER_CONTRACT', id, clientId, { renewal: dateOnly(day + 365), sla: '8h' }); return id;
};

// ---- clients, onboarded in waves
const industries = ['Manufacturing','Healthcare and dental','Accounting and finance','Retail and hospitality','Engineering','Nonprofit','Real estate','Legal'];
const cities = ['Seattle, WA','Portland, OR','Calgary, AB','Metro Vancouver, BC','Fraser Valley, BC','Victoria, BC','Kelowna, BC','Spokane, WA'];
const cname = [['Rossi','Fabrication'],['Alder','Manufacturing'],['Westbrook','Wellness Clinic'],['Juniper','Machining'],['Johansson','Property Management'],['Clearwater','Chartered Accountants'],['Birchfield','Hotel'],['MacLeod','Engineering'],['Ahmed','Medical Clinic'],['Kestrel','Logistics'],['Harrow','Legal LLP'],['Pinecrest','Dental'],['Ostrander','Foods'],['Delmar','Architects'],['Silvergate','Credit Union'],['Tamarack','Outfitters'],['Northgate','Realty'],['Larch','Veterinary'],['Quillfeather','Print'],['Marlow','Housing Society'],['Eastbank','Pharmacy'],['Brightwater','Marine'],['Cedarline','Insurance'],['Fenwick','Law Office']];
const clients = [];
const wave = (i) => i < 6 ? int(1, 14) : i < 14 ? int(15, 70) : int(71, 150);
cname.forEach(([a, b], i) => {
  const day = wave(i), id = 'client-cl-' + String(i + 1).padStart(3, '0'), name = a + ' ' + b, ind = industries[i % industries.length];
  clients.push({ id, day, name, ind });
  mk(day, id, 'Client', name, { tier: String(int(1, 3)), users: int(8, 120), devices: int(10, 180), contract_end: dateOnly(day + int(300, 1500)), industry: ind }, [a + ' ' + b.split(' ')[0]], pick(staff).replace('person-', '').replace('-', ' '));
  rel(day, 'HAS_CLIENT', 'company-aldercrest', id, { since: dateOnly(day) });
  const mgr = pick(staff.slice(0, 4)); rel(day, 'MANAGED_BY', id, mgr, { role: 'primary' });
  const nsites = rnd() < .3 ? 2 : 1;
  for (let s = 0; s < nsites; s++) {
    const sid = id + '-site-' + (s + 1); mk(day, sid, 'Site', name + ' site ' + (s + 1) + ' (' + pick(cities) + ')', { address: int(100, 9999) + ' Example Street', isp: pick(['Harbourline ISP','Other carrier']), circuit_id: 'CKT-' + int(1000, 9999) });
    rel(day, 'LOCATED_AT', id, sid);
    for (let a = 0, n = int(2, 4); a < n; a++) {
      const aid = sid + '-asset-' + (a + 1); mk(day + 1, aid, 'Asset', pick(['Firewall','Switch 24p','Access point','NAS','Hypervisor host']) + ' ' + (a + 1) + ' at ' + name, { model: pick(['T45','T85','XS124','UAP-6','DS923']), serial: 'SN' + int(100000, 999999), warranty_end: dateOnly(day + int(100, 900)) });
      rel(day + 1, 'RUNS', sid, aid);
    }
  }
  for (let c = 0, n = int(1, 3); c < n; c++) { const pn = nameGen(), pid = 'person-' + slug(pn); mk(day, pid, 'Person', pn, { title: pick(['Office manager','Owner','Operations lead','Finance lead']), email: slug(pn).replace('-', '.') + '@' + slug(name) + '.example', phone: '604-555-0' + int(100, 999) }); rel(day, 'EMPLOYS', id, pid, { role: 'contact', active: true }); if (c === 0) clients[i].contact = pid; }
  for (const sid of [pick(stdIds), pick(stdIds)].filter((v, k, arr) => arr.indexOf(v) === k)) rel(day, 'SUBJECT_TO', id, sid, { evidence_due: dateOnly(day + 365) });
  for (const sv of [pick(svcIds), pick(svcIds)].filter((v, k, arr) => arr.indexOf(v) === k)) rel(day, 'CONSUMES', id, sv);
  rel(day, 'FOLLOWS', id, pick(procIds));
  addContract(day, pick(vendors.slice(0, 3)), id, name + ' services');
});
// scenario S5: a new type is registered by an admin (no code change)
ev(100, 'type.registered', { type: { id: 'DomainRegistration', label: 'Domain registration', color: '#ffd479', lens: 'Assets', fields: [{ key: 'domain', type: 'text' }, { key: 'registrar', type: 'text' }, { key: 'expiry', type: 'date', fresh_days: 60 }], headings: ['Overview', 'Renewal'] } }, 'person-noor-haddad');
const localReg = JSON.parse(JSON.stringify(registry)); localReg.entity_types.push(events.at(-1).type);
for (let i = 0; i < 6; i++) { const c = clients[i]; const d = Math.max(101 + i, c.day + 1); mk(d, 'dom-' + (i + 1), 'DomainRegistration', slug(c.name) + '.example', { domain: slug(c.name) + '.example', registrar: 'Example Registrar', expiry: dateOnly(d + int(40, 400)) }); rel(d, 'RUNS', c.id + '-site-1', 'dom-' + (i + 1), {}); }
// S1: new vendor Northwind serves 3 clients under different contracts; S6: a new relation verb RESELLS
const nw = addVendor(118, 'Northwind Telecom', 'Internet and voice');
[0, 2, 5].forEach((i, k) => addContract(119 + k, nw, clients[i].id, clients[i].name + ' Northwind'));
ev(124, 'relation.registered', { relation: { verb: 'RESELLS', inverse: 'RESOLD_BY', group: 'Money', from: ['Person'], to: ['Vendor'], fields: ['territory'] } }, 'person-noor-haddad');
// S2: one person, two roles: a client contact is also a Northwind reseller rep
const dual = clients[0].contact; rel(126, 'EMPLOYS', nw, dual, { role: 'reseller rep', active: true }, 'person-noor-haddad'); rel(126, 'RESELLS', dual, nw, { territory: 'Fraser Valley' }, 'person-noor-haddad');
// S3: client acquired by another
const acq = clients[4], parent = clients[1]; rel(133, 'PART_OF', acq.id, parent.id, { since: dateOnly(133), reason: 'acquisition' }, 'person-noor-haddad');
// incidents
for (let i = 0; i < 26; i++) { const d = int(5, 178), c = pick(clients.filter((x) => x.day < d)); if (!c) continue; const id = 'inc-' + String(i + 1).padStart(3, '0'); mk(d, id, 'Incident', 'INC-' + (1000 + i) + ' ' + pick(['Backup job failed','Firewall high CPU','Phishing report','ISP outage','Disk space alert','VPN drops']), { severity: pick(['low','medium','high']), resolved: dateOnly(d + int(0, 3)) }); rel(d, 'AFFECTED', id, c.id); rel(d + 1, 'RESOLVED_BY', id, pick(staff)); }
// S4: duplicate company entity created by a sloppy import, then healed
mk(150, 'company-aldercrest-dup', 'Company', 'Aldercrest Tech Group', { legal_name: 'Aldercrest Technology Group Ltd' }, [], 'import');
ev(151, 'heal.proposed', { hid: 'h-' + ++hid, rule: 'duplicate-entity', detail: 'Aldercrest Tech Group looks like Aldercrest Technology Group', ids: ['company-aldercrest-dup', 'company-aldercrest'] });
ev(152, 'entity.merged', { from: 'company-aldercrest-dup', into: 'company-aldercrest' }, 'person-lucia-fernandez'); ev(152, 'heal.resolved', { hid: 'h-1', outcome: 'merged' }, 'person-lucia-fernandez');
// staff departure with unowned clients
const tom = 'person-tom-becker'; ev(160, 'entity.departed', { id: tom }, 'person-lucia-fernandez');
for (const e of events.filter((x) => x.kind === 'relation.added')) if (e.verb === 'MANAGED_BY' && e.to === tom && e.day < 160) { ev(160, 'relation.ended', { rid: e.rid, reason: 'person departed' }); }
ev(160, 'heal.proposed', { hid: 'h-' + ++hid, rule: 'unowned-client', detail: 'Clients without an active manager after departure', ids: [tom] });
{ const orphan = events.filter((x) => x.kind === 'relation.added' && x.verb === 'MANAGED_BY' && x.to === tom && x.day < 160).map((x) => x.from); for (const c of orphan) rel(162, 'MANAGED_BY', c, 'person-priya-raman', { role: 'primary' }, 'person-lucia-fernandez'); ev(162, 'heal.resolved', { hid: 'h-' + hid, outcome: 'reassigned to Priya Raman' }, 'person-lucia-fernandez'); }
// synonym-type healing proposal (Site vs DomainRegistration is not synonym; propose for low use pair)
ev(170, 'heal.proposed', { hid: 'h-' + ++hid, rule: 'synonym-type', detail: 'Types Incident and Decision have low use; left as is on review', ids: [] }); ev(171, 'heal.resolved', { hid: 'h-' + hid, outcome: 'rejected, types are distinct' }, 'person-lucia-fernandez');
// field decay, verification, questions
for (const e of events.filter((x) => x.kind === 'field.set' && !['model','serial','number','start','framework','legal_name','timezone'].includes(x.key))) {
  const t = localReg.entity_types.find((x) => x.id === (ents.get(e.id)?.type)); const def = t?.fields.find((f) => f.key === e.key); const fd = def?.fresh_days; if (!fd) continue;
  let d = e.day; while (true) { d += fd + int(-10, 40); if (d > DAYS) break; const roll = rnd(); if (roll < .6) ev(d, 'field.verified', { id: e.id, key: e.key }, pick(staff)); else if (roll < .8) { const q = 'q-' + String(++qid).padStart(4, '0'); ev(d, 'ask.raised', { qid: q, id: e.id, key: e.key, question: 'Is ' + e.key + ' still correct for ' + ents.get(e.id).name + '?' }); if (rnd() < .7) { ev(Math.min(DAYS, d + int(1, 6)), 'ask.answered', { qid: q, answer: 'confirmed' }, pick(staff)); ev(Math.min(DAYS, d + int(1, 6)), 'field.verified', { id: e.id, key: e.key }, pick(staff)); } } else break; }
}
for (let d = 14; d <= DAYS; d += 14) ev(d, 'sleep.consolidated', { facts: int(6, 30) });

// ---- order and write
events.sort((a, b) => a.day - b.day || a.gi - b.gi);
const perDay = {};
const out = events.map((e, i) => { const { day, gi, ...rest } = e; const k = (perDay[day] = (perDay[day] || 0) + 1) - 1; const o = { seq: i + 1, t: new Date(START + day * 86400000 + 8 * 3600000 + k * 7000).toISOString(), ...rest }; if (o.kind === 'field.set') { o.verified_at = o.t; } return o; });
// verified_at for created fields
fs.writeFileSync(path.join(OUT, 'events.jsonl'), out.map((e) => JSON.stringify(e)).join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'registry.v1.json'), JSON.stringify(JSON.parse(fs.readFileSync(path.join(here, 'registry.v1.json'), 'utf8')), null, 2));
console.log('events', out.length, 'span', out[0].t, out.at(-1).t);
