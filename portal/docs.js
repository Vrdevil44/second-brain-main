/* Documentation view, live on the synthetic doc API (/api/doc/*) of the local backend.
 * Organizations, documents at three levels with revisions, passwords (vault pointers only),
 * configurations, templates, adaptive onboarding. No fixture: if the backend is down it says so. */
(() => {
  'use strict';
  const BASE = ((window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000') + '/api/doc';
  const LEVELS = [['', 'All'], ['guide', 'Guides'], ['client-profile', 'Client profile'], ['user-profile', 'User profile']];
  const STATUSES = ['draft', 'reviewed', 'verified', 'stale'];
  const main = document.getElementById('dx-main'); const modeEl = document.getElementById('dx-mode');
  let view = { tab: 'orgs', orgId: null, sub: 'documents', level: '', docId: null, pwId: null, cfgId: null };
  let msg = null;

  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); }
    for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return n;
  };
  const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  let demoSnap = null;
  async function demoData(path) {
    if (!demoSnap) { const r = await fetch('demo-snapshot.json'); demoSnap = (await r.json()).data || {}; }
    const key = '/api/doc' + path;
    if (key in demoSnap) return demoSnap[key];
    const base = key.split('?')[0];
    const hit = Object.keys(demoSnap).find((k) => k.split('?')[0] === base);
    if (hit) return demoSnap[hit];
    const e = new Error('offline'); e.offline = true; throw e;
  }
  async function api(path, opts) {
    let r;
    try { r = await fetch(BASE + path, opts ? { ...opts, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : { cache: 'no-store' }); }
    catch { if (!opts) { setMode(false); return demoData(path); } const e = new Error('offline'); e.offline = true; throw e; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.ok === false) { const e = new Error(j.error || ('HTTP ' + r.status)); e.detail = j; throw e; }
    return j;
  }
  const setMode = (live) => { modeEl.textContent = live ? 'LIVE · synthetic · ' + new URL(BASE).host : 'DEMO · synthetic snapshot'; modeEl.className = 'dx-badge ' + (live ? 'live' : 'off'); };
  const pill = (s, text) => el('span', { class: 'pill ' + s, text: text || s });
  const stPill = (s) => pill(s === 'verified' ? 'fresh' : s === 'stale' ? 'stale' : s === 'draft' || s === 'needs-review' ? 'missing' : '', s);
  const note = () => msg ? el('div', { class: 'dx-note' + (msg.err ? ' err' : ''), role: 'status', text: msg.text }) : null;
  const go = (patch) => { view = { ...view, ...patch }; msg = null; render(); };
  const fail = (e) => { if (e.offline) { setMode(false); main.replaceChildren(el('div', { class: 'dx-note err', text: 'The backend is not answering. Start it with npm run dev:all, then Reload.' })); } else { msg = { err: true, text: 'Not saved: ' + e.message }; render(); } };

  async function render() {
    document.querySelectorAll('#dx-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === view.tab));
    try {
      main.replaceChildren(el('p', { class: 'dx-muted', text: 'Loading…' }));
      let node;
      if (view.tab === 'templates') node = await renderTemplates();
      else if (view.tab === 'onboard') node = await renderOnboard();
      else if (view.orgId && view.docId) node = await renderDoc();
      else if (view.orgId && view.pwId) node = await renderPw();
      else if (view.orgId && view.cfgId) node = await renderCfg();
      else if (view.orgId) node = await renderOrg();
      else node = await renderOrgs();
      setMode(true); main.replaceChildren(...[note(), node].filter(Boolean));
    } catch (e) { fail(e); }
  }

  async function renderOrgs() {
    const { organizations } = await api('/orgs');
    const body = organizations.length ? el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Organization', 'Identity', 'Users', 'Documents', 'Open questions'].map((h) => el('th', { text: h })))),
      el('tbody', {}, organizations.map((o) => { const c = o.counts || {}; return el('tr', { class: 'row', tabindex: '0', onclick: () => go({ orgId: o.orgId, sub: 'documents', level: '' }), onkeydown: (e) => { if (e.key === 'Enter') go({ orgId: o.orgId, sub: 'documents', level: '' }); } },
        el('td', { text: o.name }), el('td', { text: o.identityModel }), el('td', { text: o.userCount }), el('td', {}, pill('fresh', (c.verifiedDocs || 0) + ' verified'), pill('missing', (c.draftDocs || 0) + ' draft')), el('td', { text: c.openQuestions || 0 })); })))
      : el('div', { class: 'dx-card' }, el('h2', { text: 'No organizations yet' }), el('p', { class: 'dx-muted', text: 'Onboard a client and the brain builds the expected structure, or load three synthetic demo clients (cloud, hybrid, on-prem).' }));
    return el('div', {}, el('div', { class: 'dx-actions dx-top-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: () => go({ tab: 'onboard' }), text: 'Onboard a new client' }), el('button', { type: 'button', class: 'dx-btn', onclick: loadDemo, text: 'Load 3 demo clients' })), body);
  }
  async function loadDemo() {
    const demos = [{ name: 'Demo Cloud Studio', identityModel: 'cloud', userCount: 14, backupPlatform: 'M365 Backup' }, { name: 'Demo Hybrid Clinic', identityModel: 'hybrid', userCount: 38, mfaProvider: 'Duo', backupPlatform: 'Veeam' }, { name: 'Demo OnPrem Workshop', identityModel: 'on-prem', userCount: 22, m365Enabled: false, backupPlatform: 'Datto' }];
    try { for (const d of demos) { try { await api('/onboard', { method: 'POST', body: d }); } catch (e) { if (e.offline) throw e; } } msg = { text: 'Demo clients created from the onboarding rules. All of it is draft until reviewed.' }; render(); } catch (e) { fail(e); }
  }

  async function renderOnboard() {
    const { questions } = await api('/onboard/questions');
    const fields = {};
    const form = el('div', { class: 'dx-form' });
    for (const q of questions) {
      let inp;
      if (q.options) inp = el('select', {}, ...q.options.map((o) => el('option', { value: o, text: o })));
      else if (q.type === 'boolean') { inp = el('input', { type: 'checkbox' }); inp.checked = q.default !== false; }
      else if (q.type === 'number') { inp = el('input', { type: 'number' }); inp.value = q.default ?? ''; }
      else { inp = el('input', { type: 'text' }); inp.value = Array.isArray(q.default) ? q.default.join(', ') : (q.default ?? ''); }
      fields[q.id] = { q, inp };
      form.append(el('label', { class: q.type === 'string' && q.id === 'name' ? 'wide' : '' }, el('span', {}, q.question, q.required ? el('span', { class: 'req', text: ' *' }) : null), inp));
    }
    const preview = el('div', { class: 'dx-muted' });
    const answers = () => { const a = {}; for (const [id, { q, inp }] of Object.entries(fields)) { if (q.type === 'boolean') a[id] = inp.checked; else if (q.type === 'number') { if (inp.value !== '') a[id] = Number(inp.value); } else if (q.type === 'string[]') a[id] = inp.value.split(',').map((s) => s.trim()).filter(Boolean); else if (inp.value !== '') a[id] = inp.value; } return a; };
    const refresh = async () => {
      const a = answers(); if (!a.name) a.name = 'Preview';
      const r = await api('/onboard/preview', { method: 'POST', body: a }); const c = r.exactCounts; const t = r.templateSummary || {};
      preview.replaceChildren(el('strong', { text: 'Will create exactly: ' + c.documents + ' draft documents, ' + c.passwords + ' password pointers, ' + c.configurations + ' configurations, ' + c.openQuestions + ' review questions. ' }), 'For the ' + r.identityModel + ' setup' + (r.m365Enabled ? ' with Microsoft 365' : '') + ': ' + (t.eligibleCount || '?') + ' templates fit, ' + (t.willCreateCount || c.documents) + ' are core, ' + (t.skippedOptionalCount != null ? t.skippedOptionalCount : 0) + ' optional ones are left for you to apply later (Templates tab).');
    };
    for (const { inp } of Object.values(fields)) inp.addEventListener('change', () => refresh().catch(() => {}));
    fields.identityModel.inp.addEventListener('change', refresh); refresh().catch(() => {});
    const go2 = async () => { const a = answers(); if (!a.name) { msg = { err: true, text: 'A client name is needed.' }; render(); return; } try { const r = await api('/onboard', { method: 'POST', body: a }); msg = { text: 'Created ' + r.organization.name + ': ' + r.created.documents + ' documents, ' + r.created.passwords + ' password pointers, ' + r.created.configurations + ' configurations. Review each one.' }; view = { ...view, tab: 'orgs', orgId: r.orgId, sub: 'documents', level: '' }; render(); } catch (e) { fail(e); } };
    return el('div', { class: 'dx-card' }, el('h2', { text: 'Onboard a new client' }), el('p', { class: 'dx-muted', text: 'Answer a few questions. The expected structure is created at once as drafts: documents at three levels, password pointers (no secrets), configuration skeletons. You then review and edit everything.' }), form, el('div', { class: 'dx-card dx-inner' }, preview), el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: go2, text: 'Create the structure' }), el('button', { type: 'button', class: 'dx-btn', onclick: () => go({ tab: 'orgs' }), text: 'Cancel' })));
  }

  const CTYPES = [['hardware', 'Hardware'], ['networking', 'Networking'], ['apps', 'Apps and services'], ['backup', 'Backup']];
  const ctypeOf = (g) => { const t = ((g.type || '') + ' ' + (g.name || '')).toLowerCase(); return /backup|veeam|cove|dropsuite/.test(t) ? 'backup' : /firewall|switch|router|wireless|wifi|vpn|network|lan|wan|dns|dhcp/.test(t) ? 'networking' : /server|workstation|laptop|printer|ups|host|hardware|device/.test(t) ? 'hardware' : 'apps'; };
  let tplCache = null;
  const tpls = async () => { if (!tplCache) tplCache = await api('/templates'); return tplCache; };
  const tplFor = (t, d) => (t.templates || []).find((x) => x.title === d.title);
  async function renderOrg() {
    const o = await api('/orgs/' + encodeURIComponent(view.orgId)); const org = o.organization; const c = o.counts;
    const subs = [['documents', 'Documents', c.documents], ['passwords', 'Passwords', c.passwords], ['configurations', 'Configurations', c.configurations], ['questions', 'To review', (o.openQuestions || []).length]];
    const navBtn = (k, label, n, patch) => el('button', { type: 'button', class: 'dx-nav' + (view.sub === k && (patch.cat || null) === (view.cat || null) && (patch.ctype || null) === (view.ctype || null) ? ' on' : ''), onclick: () => go({ sub: k, cat: null, ctype: null, ...patch }), text: label + (n == null ? '' : ' · ' + n) });
    const T = await tpls(); const cats = (T.categories || []).map((x) => ({ id: x.id, name: x.label }));
    const side = el('nav', { class: 'dx-side', 'aria-label': 'Client sections' },
      el('div', { class: 'dx-navhead', text: 'Documentation' }), navBtn('documents', 'All documents', c.documents, {}), ...(view.sub === 'documents' ? cats.map((x) => navBtn('documents', x.name, null, { cat: x.id })) : []),
      el('div', { class: 'dx-navhead', text: 'Records' }), navBtn('passwords', 'Passwords (vault pointers)', c.passwords, {}), navBtn('configurations', 'Configurations', c.configurations, {}),
      ...(view.sub === 'configurations' ? CTYPES.map(([k, label]) => navBtn('configurations', label, null, { ctype: k })) : []),
      el('div', { class: 'dx-navhead', text: 'Review' }), navBtn('questions', 'To review', (o.openQuestions || []).length, {}));
    const tabs = null;
    let content;
    if (view.sub === 'documents') {
      const lv = el('div', { class: 'dx-subtabs' }, LEVELS.map(([k, label]) => el('button', { type: 'button', class: view.level === k ? 'on' : '', onclick: () => go({ level: k }), text: label })));
      const { documents } = await api('/orgs/' + encodeURIComponent(view.orgId) + '/documents' + (view.level ? '?level=' + view.level : ''));
      content = el('div', {}, lv, el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Document', 'Level', 'Domain', 'Version', 'State'].map((h) => el('th', { text: h })))),
        el('tbody', {}, documents.filter((d) => !view.cat || (tplFor(T, d) || {}).category === view.cat).map((d) => el('tr', { class: 'row', tabindex: '0', onclick: () => go({ docId: d.docId }), onkeydown: (e) => { if (e.key === 'Enter') go({ docId: d.docId }); } }, el('td', { text: d.title }), el('td', { text: d.level }), el('td', { text: d.domain }), el('td', { text: 'v' + d.version }), el('td', {}, stPill(d.status), d.contentSource && d.contentSource.includes('placeholder') ? pill('missing', 'placeholder') : null))))));
    } else if (view.sub === 'passwords') {
      const { passwords } = await api('/orgs/' + encodeURIComponent(view.orgId) + '/passwords');
      content = el('div', {}, el('p', { class: 'dx-muted', text: 'Pointers to the vault only. A secret is never stored or shown here.' }), el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Name', 'Category', 'Vault', 'Reference', 'MFA', 'Last rotated'].map((h) => el('th', { text: h })))),
        el('tbody', {}, passwords.map((p) => el('tr', { class: 'row', tabindex: '0', onclick: () => go({ pwId: p.pwId }), onkeydown: (e) => { if (e.key === 'Enter') go({ pwId: p.pwId }); } }, el('td', { text: p.name }), el('td', { text: p.category }), el('td', { text: p.vaultProvider }), el('td', { class: 'vault', text: p.vaultRef }), el('td', { text: p.mfaRequired ? 'yes' : 'no' }), el('td', {}, p.lastRotated || pill('missing', 'never')))))));
    } else if (view.sub === 'configurations') {
      const { configurations } = await api('/orgs/' + encodeURIComponent(view.orgId) + '/configurations');
      content = el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Name', 'Type', 'Vendor / model', 'Environment', 'Status'].map((h) => el('th', { text: h })))),
        el('tbody', {}, configurations.filter((g) => !view.ctype || ctypeOf(g) === view.ctype).map((g) => el('tr', { class: 'row', tabindex: '0', onclick: () => go({ cfgId: g.cfgId }), onkeydown: (e) => { if (e.key === 'Enter') go({ cfgId: g.cfgId }); } }, el('td', { text: g.name }), el('td', { text: g.type }), el('td', { text: [g.vendor, g.model].filter(Boolean).join(' ') || '(not filled in)' }), el('td', { text: g.environment }), el('td', {}, stPill(g.status))))));
    } else {
      content = el('div', {}, (o.openQuestions || []).length ? (o.openQuestions).map((q) => el('div', { class: 'dx-card dx-inner' }, el('a', { onclick: () => { if (q.targetType === 'document') go({ docId: q.targetId }); }, text: q.question }), el('div', { class: 'dx-muted', text: q.level + ' · ' + q.domain }))) : el('p', { class: 'dx-muted', text: 'Nothing waiting for review.' }));
    }
    return el('div', {}, el('div', { class: 'dx-crumbs' }, el('a', { onclick: () => go({ orgId: null }), text: 'Organizations' }), ' / ' + org.name),
      el('div', { class: 'dx-card' }, el('h2', { text: org.name }), el('div', { class: 'dx-muted', text: org.identityModel + ' identity · ' + org.userCount + ' users · MFA ' + org.mfaProvider + ' · backup ' + org.backupPlatform + ' · domains: ' + org.domains.join(', ') }), pill('fresh', c.verifiedDocs + ' verified'), pill('missing', c.draftDocs + ' draft')), el('div', { class: 'dx-orgwrap' }, side, el('div', { class: 'dx-orgmain' }, content)));
  }

  const back = (key) => () => go({ [key]: null });
  async function renderDoc() {
    const { document: d } = await api('/documents/' + encodeURIComponent(view.docId)); const revs = (await api('/documents/' + encodeURIComponent(view.docId) + '/revisions')).revisions || [];
    const title = el('input', { type: 'text', value: d.title }); const bodyEl = el('textarea', { rows: '12' }); bodyEl.value = d.body; const reason = el('input', { type: 'text', placeholder: 'Why this change (kept in the revision)' });
    const save = (extra) => async () => { try { await api('/documents/' + encodeURIComponent(d.docId), { method: 'PATCH', body: { title: title.value, body: bodyEl.value, reason: reason.value || undefined, ...extra } }); msg = { text: extra ? 'Marked ' + extra.status + '.' : 'Saved as a new revision.' }; render(); } catch (e) { fail(e); } };
    let im = ''; let orgObj = {}; try { orgObj = (await api('/orgs/' + encodeURIComponent(d.orgId || view.orgId))).organization || {}; im = orgObj.identityModel || ''; } catch (e) { im = ''; }
    const T = await tpls();
    const fillGuide = () => {
      const t = tplFor(T, d); if (!t) { reason.value = 'No template matches this title'; return; }
      if ((t.conditions || []).length && im && !t.conditions.includes(im)) { reason.value = 'This template is for ' + t.conditions.join('/') + ' setups, not ' + im; return; }
      bodyEl.value = ['# ' + t.title, '', String(t.bodyTemplate || '').replace(/\{\{(\w+)\}\}/g, (m, k) => (k === 'orgName' ? orgObj.name : orgObj[k] === undefined ? m : Array.isArray(orgObj[k]) ? orgObj[k].join(', ') : String(orgObj[k]))), '', ...(t.sections || []).flatMap((x) => ['## ' + (x.title || x), '_Fill in for this client._', ''])].join('\n');
      reason.value = 'Loaded template structure (' + (im || 'general') + ' setup)';
    };
    const rv = [...revs].reverse().map((r) => el('div', { class: 'dx-rev' }, el('div', {}, 'v' + (r.version ?? r.rev ?? '?') + ' · ', el('small', { text: (r.at || r.createdAt || '') + (r.reason ? ' · ' + r.reason : '') })), el('div', { class: 'dx-diff', text: (r.title || '') + (r.body ? ' — ' + String(r.body).slice(0, 90) : '') })));
    return el('div', {}, el('div', { class: 'dx-crumbs' }, el('a', { onclick: () => go({ orgId: null, docId: null }), text: 'Organizations' }), ' / ', el('a', { onclick: back('docId'), text: 'Documents' }), ' / ' + d.title),
      el('div', { class: 'dx-asset' }, el('div', { class: 'dx-card' }, el('h2', {}, d.title), el('div', {}, stPill(d.status), pill('', d.level), pill('', d.domain), pill('', 'v' + d.version), d.contentSource && d.contentSource.includes('placeholder') && d.version <= 1 ? pill('missing', 'placeholder: press Load template structure') : null),
        el('div', { class: 'dx-form' }, el('label', { class: 'wide' }, 'Title', title), el('label', { class: 'wide' }, 'Body (markdown)', bodyEl), el('label', { class: 'wide' }, 'Reason', reason)),
        el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn', onclick: fillGuide, text: 'Load template structure' }), el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: save(), text: 'Save revision' }), el('button', { type: 'button', class: 'dx-btn', onclick: save({ status: 'reviewed' }), text: 'Mark reviewed' }), el('button', { type: 'button', class: 'dx-btn', onclick: save({ status: 'verified', lastVerified: today() }), text: 'Verify, still correct' }), el('button', { type: 'button', class: 'dx-btn', onclick: back('docId'), text: 'Back' }))),
        el('div', { class: 'dx-card' }, el('h2', { text: 'Revision history' }), ...(rv.length ? rv : [el('span', { class: 'dx-muted', text: 'No revisions.' })]))));
  }
  async function renderPw() {
    const { passwords } = await api('/orgs/' + encodeURIComponent(view.orgId) + '/passwords'); const p = passwords.find((x) => x.pwId === view.pwId);
    const f = { vaultRef: el('input', { type: 'text', class: 'vault' }), username: el('input', { type: 'text' }), rotationDays: el('input', { type: 'number' }), notes: el('textarea', { rows: '3' }) };
    f.vaultRef.value = p.vaultRef; f.username.value = p.username || ''; f.rotationDays.value = p.rotationDays ?? ''; f.notes.value = p.notes || '';
    const save = (extra) => async () => { try { await api('/passwords/' + encodeURIComponent(p.pwId), { method: 'PATCH', body: { vaultRef: f.vaultRef.value, username: f.username.value, rotationDays: f.rotationDays.value === '' ? undefined : Number(f.rotationDays.value), notes: f.notes.value, ...extra } }); msg = { text: 'Saved.' }; render(); } catch (e) { fail(e); } };
    return el('div', { class: 'dx-card' }, el('div', { class: 'dx-crumbs' }, el('a', { onclick: back('pwId'), text: '← Passwords' })), el('h2', { text: p.name }), el('p', { class: 'dx-muted', text: p.category + ' · ' + p.vaultProvider + ' · MFA ' + (p.mfaRequired ? 'required' : 'not required') + ' · the secret itself lives in the vault, never here' }),
      el('div', { class: 'dx-form' }, el('label', { class: 'wide' }, 'Vault reference', f.vaultRef), el('label', {}, 'Username', f.username), el('label', {}, 'Rotation (days)', f.rotationDays), el('label', { class: 'wide' }, 'Notes', f.notes)),
      el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: save(), text: 'Save' }), el('button', { type: 'button', class: 'dx-btn', onclick: save({ lastRotated: today() }), text: 'Mark rotated today' }), el('button', { type: 'button', class: 'dx-btn', onclick: back('pwId'), text: 'Back' })));
  }
  async function renderCfg() {
    const { configurations } = await api('/orgs/' + encodeURIComponent(view.orgId) + '/configurations'); const g = configurations.find((x) => x.cfgId === view.cfgId);
    const f = {}; for (const k of ['vendor', 'model', 'serial', 'os']) { f[k] = el('input', { type: 'text' }); f[k].value = g[k] || ''; } f.notes = el('textarea', { rows: '3' }); f.notes.value = g.notes || '';
    const save = (extra) => async () => { try { await api('/configurations/' + encodeURIComponent(g.cfgId), { method: 'PATCH', body: { vendor: f.vendor.value, model: f.model.value, serial: f.serial.value, os: f.os.value, notes: f.notes.value, ...extra } }); msg = { text: 'Saved.' }; render(); } catch (e) { fail(e); } };
    return el('div', { class: 'dx-card' }, el('div', { class: 'dx-crumbs' }, el('a', { onclick: back('cfgId'), text: '← Configurations' })), el('h2', { text: g.name }), el('p', { class: 'dx-muted', text: g.type + ' · ' + g.environment + ' · status ' + g.status }),
      el('div', { class: 'dx-form' }, el('label', {}, 'Vendor', f.vendor), el('label', {}, 'Model', f.model), el('label', {}, 'Serial', f.serial), el('label', {}, 'OS / firmware', f.os), el('label', { class: 'wide' }, 'Notes', f.notes)),
      el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: save(), text: 'Save' }), el('button', { type: 'button', class: 'dx-btn', onclick: save({ status: 'verified', lastVerified: today() }), text: 'Verify, still correct' }), el('button', { type: 'button', class: 'dx-btn', onclick: back('cfgId'), text: 'Back' })));
  }
  const renderVars = (t, org) => String(t || '').replace(/\{\{(\w+)\}\}/g, (m, k) => { const v = k === 'orgName' ? org.name : org[k]; return v === undefined ? m : Array.isArray(v) ? v.join(', ') : String(v); });
  async function renderTemplates() {
    const [{ templates, categories, templateStandardUrl }, { organizations }] = await Promise.all([api('/templates'), api('/orgs')]);
    const pick = el('select', { 'aria-label': 'Apply to client' }, ...organizations.map((o) => el('option', { value: o.orgId, text: o.name + ' (' + o.identityModel + ')' })));
    const apply = async (t) => {
      const org = organizations.find((o) => o.orgId === pick.value); if (!org) { msg = { err: true, text: 'Add a client first (Onboard).' }; render(); return; }
      if ((t.conditions || []).length && !t.conditions.includes(org.identityModel)) { msg = { err: true, text: '"' + t.title + '" does not fit a ' + org.identityModel + ' client (it is for ' + t.conditions.join('/') + ').' }; render(); return; }
      try {
        const body = ['# ' + t.title, '', renderVars(t.bodyTemplate, org), '', ...(t.sections || []).flatMap((x) => ['## ' + (x.title || x), '_Fill in for this client._', ''])].join('\n');
        const r = await api('/orgs/' + encodeURIComponent(org.orgId) + '/documents', { method: 'POST', body: { title: t.title, level: t.level, domain: t.domain, conditions: t.conditions, body, status: 'draft' } });
        msg = { text: 'Applied "' + t.title + '" to ' + org.name + ' as a draft.' }; view = { ...view, tab: 'orgs', orgId: org.orgId, sub: 'documents', level: '', cat: null, docId: (r.document || {}).docId || null }; render();
      } catch (e) { fail(e); }
    };
    const fits = (t) => { const org = organizations.find((o) => o.orgId === pick.value); return !org || !(t.conditions || []).length || t.conditions.includes(org.identityModel); };
    return el('div', {}, el('div', { class: 'dx-note', text: templates.length + ' templates in ' + categories.length + ' categories (' + (templateStandardUrl ? 'IT Dock standard' : 'standard') + '). Pick a client, then Apply: the template becomes a draft with its sections. Templates that do not fit the client\'s setup say so. The editor is free text, so add or remove anything.' }),
      el('div', { class: 'dx-card dx-inner' }, el('label', {}, 'Apply to client ', pick)),
      ...categories.map((c) => el('div', { class: 'dx-card' }, el('h2', { text: c.label + ' · ' + c.count }),
        ...templates.filter((t) => t.category === c.id).map((t) => el('div', { class: 'dx-inner' }, el('strong', { text: t.title }), ' ', pill('', t.level), ...(t.conditions || []).map((x) => pill('', x)), ' ', el('button', { type: 'button', class: 'dx-btn', onclick: () => apply(t), text: 'Apply to client' }), el('p', { class: 'dx-muted', text: (t.sections || []).map((x) => x.title || x).join(' · ') }))))));
  }



  document.getElementById('dx-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go({ tab: b.dataset.tab, orgId: null, docId: null, pwId: null, cfgId: null }); });
  document.getElementById('dx-reload').addEventListener('click', () => go({}));
  { const m = /org=([^&]+)/.exec(location.hash || ''); if (m) view = { ...view, tab: 'orgs', orgId: decodeURIComponent(m[1]) }; }
  render();
})();
