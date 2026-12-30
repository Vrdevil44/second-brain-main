/* Documentation view: organizations, assets from templates, revisions, verify, templates, guides.
 * Synthetic fixture (docs-data.json). Edits are kept in this browser (localStorage) until the backend
 * endpoints exist. No network except same-origin docs-data.json. */
(() => {
  'use strict';
  const KEY = 'sb.docs.edits.v1';
  const GROUP_ORDER = ['At a Glance', 'Agreements and Exceptions', 'Infrastructure Register', 'Network Detail', 'Services and Applications', 'Protection', 'Lifecycle Records'];
  const main = document.getElementById('dx-main');
  let D = null; let edits = {}; let view = { tab: 'orgs', org: null, group: null, asset: null, q: '' };

  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); }
    for (const kid of kids.flat()) if (kid != null) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  };
  const load = () => { try { edits = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { edits = {}; } };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(edits)); } catch { /* storage full or blocked */ } };
  const tpl = (slug) => D.templates.find((t) => t.slug === slug);
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const asset = (a) => { const e = edits[a.id]; return e ? { ...a, values: { ...a.values, ...(e.values || {}) }, lastVerified: e.lastVerified || a.lastVerified, revisions: [...a.revisions, ...(e.revisions || [])] } : a; };
  const assetsOf = (orgId) => D.assets.filter((a) => a.orgId === orgId).map(asset);
  const ageDays = (iso) => Math.floor((Date.parse(today() + 'T00:00:00Z') - Date.parse(iso + 'T00:00:00Z')) / 86400000);
  const isEmpty = (v) => v === '' || v == null || (Array.isArray(v) && !v.length);
  function stateOf(a) {
    const t = tpl(a.template);
    if (t.fields.some((f) => f.required && f.type !== 'checkbox' && isEmpty(a.values[f.name]))) return 'missing';
    return ageDays(a.lastVerified) > D.freshnessDays ? 'stale' : 'fresh';
  }
  const pill = (s, n) => el('span', { class: 'pill ' + s, text: (n != null ? n + ' ' : '') + s });
  const health = (list) => { const c = { fresh: 0, stale: 0, missing: 0 }; list.forEach((a) => { c[stateOf(a)]++; }); return c; };

  function render() {
    document.querySelectorAll('#dx-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === view.tab));
    main.replaceChildren();
    if (!D) return;
    if (view.tab === 'templates') return renderTemplates();
    if (view.tab === 'guides') return renderGuides();
    if (view.org && view.asset) return renderAsset();
    if (view.org) return renderOrg();
    renderOrgs();
  }

  function renderOrgs() {
    const q = view.q.toLowerCase();
    const search = el('input', { class: 'dx-search', type: 'search', placeholder: 'Search organizations', value: view.q, 'aria-label': 'Search organizations', oninput: (e) => { view.q = e.target.value; const pos = e.target.selectionStart; render(); const i = main.querySelector('.dx-search'); i.focus(); i.setSelectionRange(pos, pos); } });
    const rows = D.orgs.filter((o) => !q || (o.name + ' ' + o.industry + ' ' + o.id).toLowerCase().includes(q)).map((o) => {
      const h = health(assetsOf(o.id));
      return el('tr', { class: 'row', tabindex: '0', onclick: () => { view = { ...view, org: o.id, group: null, asset: null }; render(); }, onkeydown: (e) => { if (e.key === 'Enter') { view = { ...view, org: o.id, group: null, asset: null }; render(); } } },
        el('td', { text: o.id }), el('td', { text: o.name }), el('td', { text: o.industry }), el('td', { text: o.users + ' users · ' + o.devices + ' devices' }), el('td', { text: o.lead || '' }),
        el('td', {}, pill('fresh', h.fresh), pill('stale', h.stale), pill('missing', h.missing)));
    });
    main.append(el('p', { class: 'dx-muted', text: D.orgs.length + ' synthetic organizations. Every organization shows the same sidebar, like IT Glue.' }), search,
      el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['ID', 'Organization', 'Industry', 'Size', 'Technical lead', 'Health'].map((h) => el('th', { text: h })))), el('tbody', {}, rows)));
  }

  function renderOrg() {
    const o = D.orgs.find((x) => x.id === view.org); const all = assetsOf(o.id);
    const groups = GROUP_ORDER.map((g) => ({ g, items: all.filter((a) => tpl(a.template).group === g) })).filter((x) => x.items.length || x.g === 'At a Glance' || x.g === 'Agreements and Exceptions');
    if (!view.group) view.group = groups[0].g;
    const side = el('nav', { class: 'dx-side', 'aria-label': 'Organization sections' });
    side.append(el('button', { type: 'button', class: view.group === '__all' ? 'on' : '', onclick: () => { view.group = '__all'; render(); } }, el('span', { text: 'All items' }), el('span', { class: 'count', text: all.length })));
    for (const { g, items } of groups) {
      const bad = items.filter((a) => stateOf(a) !== 'fresh').length;
      side.append(el('button', { type: 'button', class: view.group === g ? 'on' : '', onclick: () => { view.group = g; render(); } }, el('span', { text: g }), el('span', { class: 'count', text: items.length + (bad ? ' · ' + bad + '!' : '') })));
    }
    const shown = view.group === '__all' ? all : (groups.find((x) => x.g === view.group) || { items: [] }).items;
    const h = health(all);
    const list = shown.length ? el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Item', 'Type', 'Owner', 'Last verified', 'State'].map((t) => el('th', { text: t })))),
      el('tbody', {}, shown.map((a) => el('tr', { class: 'row', tabindex: '0', onclick: () => { view.asset = a.id; render(); }, onkeydown: (e) => { if (e.key === 'Enter') { view.asset = a.id; render(); } } },
        el('td', { text: a.name }), el('td', { text: tpl(a.template).name }), el('td', { text: a.owner }), el('td', { text: a.lastVerified + ' (' + ageDays(a.lastVerified) + 'd)' }), el('td', {}, pill(stateOf(a))))))) : el('p', { class: 'dx-muted', text: 'Nothing documented in this group yet. This group always shows; the brain flags it as missing.' });
    main.append(el('div', { class: 'dx-crumbs' }, el('a', { onclick: () => { view = { ...view, org: null, asset: null }; render(); }, text: 'Organizations' }), ' / ' + o.name),
      el('div', { class: 'dx-card' }, el('h2', { text: o.name }), el('div', { class: 'dx-muted', text: o.legal + ' · ' + o.industry + ' · ' + o.tier + ' · stack ' + o.archetype + ' · account manager ' + o.manager }), el('div', {}, pill('fresh', h.fresh), pill('stale', h.stale), pill('missing', h.missing))),
      el('div', { class: 'dx-org' }, side, el('div', {}, list)));
  }

  function renderAsset() {
    const base = D.assets.find((a) => a.id === view.asset); const a = asset(base); const t = tpl(a.template); const o = D.orgs.find((x) => x.id === a.orgId);
    const inputs = {};
    const form = el('div', { class: 'dx-form' });
    for (const f of t.fields) {
      const v = a.values[f.name]; let inp;
      if (f.type === 'long_text') inp = el('textarea', { rows: '3' }); else if (f.type === 'select') inp = el('select', {}, ...(f.options || []).map((op) => el('option', { value: op, text: op }))); else if (f.type === 'checkbox') inp = el('input', { type: 'checkbox' }); else if (f.type === 'number') inp = el('input', { type: 'number' }); else if (f.type === 'date') inp = el('input', { type: 'date' }); else inp = el('input', { type: 'text' });
      if (f.type === 'checkbox') inp.checked = !!v; else if (f.type === 'multi_select') inp.value = Array.isArray(v) ? v.join(', ') : String(v || ''); else inp.value = v == null ? '' : v;
      if (f.type === 'vault_ref') inp.classList.add('vault');
      if (f.required && f.type !== 'checkbox' && isEmpty(v)) inp.classList.add('empty');
      inputs[f.name] = inp;
      form.append(el('label', { class: f.type === 'long_text' ? 'wide' : '' }, el('span', {}, f.label, f.required ? el('span', { class: 'req', text: ' *' }) : null, f.type === 'vault_ref' ? ' · vault reference only, no secret stored' : ''), inp));
    }
    const getValues = () => { const out = {}; for (const f of t.fields) { const i = inputs[f.name]; out[f.name] = f.type === 'checkbox' ? i.checked : f.type === 'number' ? (i.value === '' ? '' : Number(i.value)) : f.type === 'multi_select' ? i.value.split(',').map((s) => s.trim()).filter(Boolean) : i.value; } return out; };
    const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    const doSave = (verifyOnly) => {
      const cur = verifyOnly ? a.values : getValues(); const e = edits[a.id] || { values: {}, revisions: [] };
      const changed = t.fields.filter((f) => !same(cur[f.name], a.values[f.name]));
      if (!changed.length && !verifyOnly) return;
      const rev = { rev: a.revisions.length + 1, at: today(), by: 'You (demo)', note: verifyOnly ? 'Verified, still correct' : 'Edited ' + changed.map((f) => f.label).join(', '), diff: changed.map((f) => ({ f: f.label, from: a.values[f.name], to: cur[f.name] })) };
      e.values = { ...e.values, ...Object.fromEntries(changed.map((f) => [f.name, cur[f.name]])) }; e.lastVerified = today(); e.revisions = [...(e.revisions || []), rev];
      edits[a.id] = e; save(); render();
    };
    const fmt = (x) => Array.isArray(x) ? x.join(', ') : String(x == null || x === '' ? '(empty)' : x);
    const revs = [...a.revisions].reverse().map((r) => el('div', { class: 'dx-rev' }, el('div', {}, 'r' + r.rev + ' · ', el('small', { text: r.at + ' · ' + r.by })), el('div', { text: r.note }), ...(r.diff || []).map((d) => el('div', { class: 'dx-diff' }, d.f + ': ', el('del', { text: fmt(d.from) }), ' → ', el('ins', { text: fmt(d.to) })))));
    const rel = a.related.map((id) => { const r = D.assets.find((x) => x.id === id); return r ? el('a', { onclick: () => { view.asset = id; render(); }, text: r.name + ' · ' + stateOf(asset(r)) }) : null; });
    main.append(el('div', { class: 'dx-crumbs' }, el('a', { onclick: () => { view = { ...view, org: null, asset: null }; render(); }, text: 'Organizations' }), ' / ', el('a', { onclick: () => { view.asset = null; render(); }, text: o.name }), ' / ' + t.name),
      el('div', { class: 'dx-asset' },
        el('div', {}, el('div', { class: 'dx-card' }, el('h2', { text: a.name }), el('div', { class: 'dx-muted', text: t.description || t.group }), el('div', {}, pill(stateOf(a)), el('span', { class: 'dx-muted', text: ' owner ' + a.owner + ' · last verified ' + a.lastVerified + ' · re-verify every ' + D.freshnessDays + ' days' })), form,
          el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: () => doSave(false), text: 'Save revision' }), el('button', { type: 'button', class: 'dx-btn', onclick: () => doSave(true), text: 'Verify, still correct' }), el('button', { type: 'button', class: 'dx-btn', onclick: () => { view.asset = null; render(); }, text: 'Back' })))),
        el('div', {}, el('div', { class: 'dx-card' }, el('h2', { text: 'Related items' }), el('div', { class: 'dx-rel' }, ...(rel.some(Boolean) ? rel : [el('span', { class: 'dx-muted', text: 'None linked yet.' })]))), el('div', { class: 'dx-card' }, el('h2', { text: 'Revision history' }), ...revs))));
  }

  function renderTemplates() {
    const byGroup = GROUP_ORDER.map((g) => ({ g, items: D.templates.filter((t) => t.group === g) })).filter((x) => x.items.length);
    main.append(el('p', { class: 'dx-muted', text: D.templates.length + ' asset templates. A template is the expected structure for a kind of item; each client gets the ones it needs, and the brain checks the required fields.' }),
      ...byGroup.map(({ g, items }) => el('div', { class: 'dx-card' }, el('h2', { text: g }), ...items.map((t) => el('details', {}, el('summary', { text: t.name + ' · ' + t.fields.length + ' fields · ' + t.fields.filter((f) => f.required).length + ' required' }), el('div', { class: 'dx-muted', text: t.description }), el('ul', {}, ...t.fields.map((f) => el('li', { text: f.label + ' (' + f.type + (f.required ? ', required' : '') + ')' }))))))));
  }

  function renderGuides() {
    main.append(el('div', { class: 'dx-note', text: 'Placeholders only. The MSP standard guide library (user creation with hybrid, cloud and on-prem branches, profiles, main operations) has not been supplied. Nothing here is real guidance.' }),
      el('div', { class: 'dx-card' }, el('h2', { text: 'Three levels' }), el('p', { class: 'dx-muted', text: 'Guides apply to every client. Client profile documents belong to one organization. User profile documents belong to one person.' })),
      ...D.guides.map((g) => el('div', { class: 'dx-card' }, el('h2', { text: g.title }), el('pre', { text: g.body }))));
  }

  document.getElementById('dx-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; view = { tab: b.dataset.tab, org: null, group: null, asset: null, q: '' }; render(); });
  document.getElementById('dx-reset').addEventListener('click', () => { edits = {}; save(); render(); });
  load();
  fetch('docs-data.json', { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then((d) => { D = d; render(); })
    .catch(() => { main.replaceChildren(el('p', { class: 'dx-muted', text: 'Could not load docs-data.json.' })); });
})();
