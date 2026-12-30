// Builds portal/docs-data.json: SYNTHETIC documentation fixture for the Docs view.
// Inputs are the repo's own synthetic files only (demo/framework, demo/clients). No personal data.
// Usage: node portal/build-docs-data.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const defs = JSON.parse(readFileSync(join(root, 'demo/framework/asset_type_definitions.json'), 'utf8'));
const csv = readFileSync(join(root, 'demo/clients/master/clients.csv'), 'utf8').trim().split(/\r?\n/);
const AS_OF = '2026-12-30';
const ASOF_MS = Date.parse(AS_OF + 'T00:00:00Z');
const FRESH_DAYS = 90;
const ORG_LIMIT = 12;

function parseCsvLine(line) {
  const out = []; let cur = ''; let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out;
}
const header = parseCsvLine(csv[0]);
const orgs = csv.slice(1, 1 + ORG_LIMIT).map((l) => { const c = parseCsvLine(l); const o = {}; header.forEach((h, i) => { o[h] = c[i]; }); return o; });

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = hash(seed); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];
const WORDS = ['primary', 'standard', 'managed', 'secondary', 'branch', 'core', 'edge', 'legacy', 'cloud', 'hybrid'];
function iso(ms) { return new Date(ms).toISOString().slice(0, 10); }

const ALWAYS = new Set(['site_summary', 'after_hours_access', 'firewall', 'identity_mfa', 'backup_job', 'directory_services', 'email_mail_flow', 'domain', 'endpoint_security']);
const templates = defs.asset_types.map((t) => ({
  slug: t.slug, name: t.display_name, group: t.sidebar_group, sidebar: t.sidebar !== false,
  description: t.description, relatesTo: t.relates_to || [], freshnessDays: FRESH_DAYS,
  fields: t.fields.map((f) => ({ name: f.name, label: f.label, type: f.type, required: !!f.required, options: f.options || null, help: f.help || null })),
}));
const bySlug = new Map(templates.map((t) => [t.slug, t]));

function fieldValue(org, tpl, f, r) {
  const p = org.display_name;
  switch (f.type) {
    case 'select': return f.options && f.options.length ? pick(r, f.options) : 'Standard';
    case 'multi_select': return f.options && f.options.length ? f.options.slice(0, 1 + Math.floor(r() * 2)) : [];
    case 'checkbox': return r() > 0.4;
    case 'number': return Math.round(1 + r() * 40);
    case 'date': return iso(ASOF_MS - Math.floor(r() * 300) * 86400000);
    case 'vault_ref': return 'vault://' + org.client_id.toLowerCase() + '/' + tpl.slug + '/' + f.name;
    case 'url': return 'https://' + org.client_id.toLowerCase() + '.example.test/' + f.name;
    case 'phone': return '+1-555-01' + String(Math.floor(r() * 90) + 10);
    case 'email': return f.name.replace(/_/g, '.') + '@' + org.client_id.toLowerCase() + '.example.test';
    case 'asset_ref': return '';
    case 'long_text': return p + ': ' + pick(r, WORDS) + ' ' + f.label.toLowerCase() + ' recorded during the last review. Synthetic demo text.';
    default: return pick(r, WORDS) + ' ' + f.label.toLowerCase() + ' (' + p + ')';
  }
}

const assets = [];
for (const org of orgs) {
  const r = rng(org.client_id);
  const chosen = templates.filter((t) => ALWAYS.has(t.slug) || r() < 0.38);
  for (const tpl of chosen) {
    const id = org.client_id.toLowerCase() + '-' + tpl.slug;
    const ra = rng(id);
    const values = {};
    for (const f of tpl.fields) {
      let v = fieldValue(org, tpl, f, ra);
      if (f.required && f.type !== 'checkbox' && ra() < 0.07) v = '';
      values[f.name] = v;
    }
    const age = ra() < 0.3 ? 95 + Math.floor(ra() * 120) : Math.floor(ra() * 80);
    assets.push({
      id, orgId: org.client_id, template: tpl.slug,
      name: tpl.name + ' · ' + org.display_name,
      owner: org.technical_lead || 'Unassigned',
      lastVerified: iso(ASOF_MS - age * 86400000),
      values, related: [],
      revisions: [{ rev: 1, at: iso(ASOF_MS - (age + 20) * 86400000), by: org.technical_lead || 'seed', note: 'Created (synthetic seed)' }],
    });
  }
}
const idx = new Map(assets.map((a) => [a.id, a]));
for (const a of assets) {
  for (const s of bySlug.get(a.template).relatesTo) {
    const target = idx.get(a.orgId.toLowerCase() + '-' + s);
    if (target) a.related.push(target.id);
  }
}

// Placeholder guides. NOT the MSP standard guide library: that content has not been supplied yet.
const guides = [
  { id: 'g-placeholder-user-creation', level: 'guide', title: 'User creation (placeholder)', body: '# User creation\n\nPLACEHOLDER. The real MSP standard guide is not loaded yet. It will branch by hybrid, cloud-only and on-prem once supplied.\n', lastVerified: AS_OF, placeholder: true },
  { id: 'g-placeholder-offboarding', level: 'guide', title: 'User offboarding (placeholder)', body: '# User offboarding\n\nPLACEHOLDER. Awaiting the standard guide.\n', lastVerified: AS_OF, placeholder: true },
];
const out = { generated: 'build-docs-data.mjs', synthetic: true, asOf: AS_OF, freshnessDays: FRESH_DAYS, orgs: orgs.map((o) => ({ id: o.client_id, name: o.display_name, legal: o.legal_name, industry: o.industry, size: o.size_band, users: Number(o.user_count), devices: Number(o.device_count), tier: o.tier_name, archetype: o.stack_archetype, lead: o.technical_lead, manager: o.account_manager, flags: o.compliance_flags })), templates, assets, guides };
writeFileSync(join(root, 'portal/docs-data.json'), JSON.stringify(out));
console.log('orgs', out.orgs.length, 'templates', templates.length, 'assets', assets.length);
