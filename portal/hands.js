/* Screen Hands: procedure list, steps with risk gates, dry-run vs run, approval prompt, audit log.
 * Backed by /api/screen-hands/*. Synthetic demo procedures only. This page cannot press keys on the
 * machine: the executor (Windows UI Automation) does the work and honours the physical Esc key. */
(() => {
  'use strict';
  const BASE = ((window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000') + '/api/screen-hands';
  const RISKS = [['send', /\b(send|submit|publish|post|email|message|reply|dispatch)\b/i], ['delete', /\b(delete|remove|drop|purge|wipe|destroy|uninstall|revoke)\b/i], ['pay', /\b(pay|payment|checkout|purchase|charge|billing|invoice|transfer)\b/i], ['credential', /\b(credential|login|sign[- ]?in|authenticate|mfa|totp|key)\b/i], ['quit_close', /\b(quit|exit|close|shutdown|terminate|kill)\b/i]];
  const main = document.getElementById('dx-main'); const modeEl = document.getElementById('dx-mode'); const killEl = document.getElementById('dx-kill');
  let view = { tab: 'procedures', id: null }; let msg = null; let lastRun = null;
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); } for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid))); return n; };
  async function api(path, opts) { let r; try { r = await fetch(BASE + path, opts ? { ...opts, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : { cache: 'no-store' }); } catch { const e = new Error('offline'); e.offline = true; throw e; } const j = await r.json().catch(() => ({})); j._http = r.status; return j; }
  const setMode = (live) => { modeEl.textContent = live ? 'LIVE · demo procedures · ' + new URL(BASE).host : 'BOX OFFLINE · ' + new URL(BASE).host; modeEl.className = 'dx-badge ' + (live ? 'live' : 'off'); };
  const pill = (s, t) => el('span', { class: 'pill ' + s, text: t || s });
  const risksOf = (s) => RISKS.filter(([, re]) => re.test([s.op, s.target, s.label, s.value].filter(Boolean).join(' '))).map(([r]) => r);
  const go = (p) => { view = { ...view, ...p }; msg = null; render(); };
  const age = (iso) => { if (!iso) return null; const d = Math.floor((Date.now() - Date.parse(iso)) / 86400000); return d <= 0 ? 'today' : d + 'd ago'; };

  async function render() {
    document.querySelectorAll('#dx-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === view.tab));
    try {
      main.replaceChildren(el('p', { class: 'dx-muted', text: 'Loading…' }));
      const node = view.tab === 'audit' ? await renderAudit() : view.id ? await renderProc() : await renderList();
      setMode(true); main.replaceChildren(...[msg ? el('div', { class: 'dx-note' + (msg.err ? ' err' : ''), role: 'status', text: msg.text }) : null, node].filter(Boolean));
    } catch (e) { setMode(false); main.replaceChildren(el('div', { class: 'dx-note err', text: e.offline ? 'The backend is not answering. Start it with npm run dev:all, then Reload.' : 'Error: ' + e.message })); }
  }

  const DEMOS = [
    { name: 'Send the weekly stale-records digest', app: 'Mail client (synthetic demo)', windowTitle: 'Inbox', steps: [{ op: 'focus', target: 'New message', label: 'Open a new message' }, { op: 'setValue', target: 'Body', label: 'Paste the digest text', value: 'Weekly digest (demo)' }, { op: 'click', target: 'Send', label: 'Send the message' }] },
    { name: 'Remove a stale user from the directory', app: 'Directory console (synthetic demo)', windowTitle: 'Users', steps: [{ op: 'find', target: 'Search users', label: 'Find the user' }, { op: 'click', target: 'Delete user', label: 'Delete the account' }, { op: 'verify', target: 'User list', label: 'Confirm the user is gone' }] },
  ];
  async function renderList() {
    const r = await api('/procedures'); const procs = r.procedures || [];
    const seed = async () => { for (const d of DEMOS) await api('/procedures', { method: 'POST', body: d }); msg = { text: 'Added two synthetic procedures that need approval (a send and a delete).' }; render(); };
    return el('div', {}, el('div', { class: 'dx-actions dx-top-actions' }, el('button', { type: 'button', class: 'dx-btn', onclick: seed, text: 'Add 2 demo procedures with gated steps' })),
      el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Procedure', 'App', 'Steps', 'Gated', 'Last verified', 'Version'].map((h) => el('th', { text: h })))),
        el('tbody', {}, procs.map((p) => { const g = [...new Set(p.steps.flatMap(risksOf))]; return el('tr', { class: 'row', tabindex: '0', onclick: () => go({ id: p.procedureId }), onkeydown: (e) => { if (e.key === 'Enter') go({ id: p.procedureId }); } }, el('td', { text: p.name }), el('td', { text: p.app }), el('td', { text: p.steps.length }), el('td', {}, g.length ? g.map((x) => pill('missing', x)) : pill('fresh', 'none')), el('td', {}, p.lastVerified ? age(p.lastVerified) : pill('missing', 'never')), el('td', { text: 'v' + p.version })); }))));
  }

  async function renderProc() {
    const r = await api('/procedures/' + encodeURIComponent(view.id)); const p = r.procedure || r;
    if (!p || !p.steps) return el('div', { class: 'dx-note err', text: 'Procedure not found.' });
    const gatedRisks = [...new Set(p.steps.flatMap(risksOf))];
    const runBox = el('div', { class: 'dx-card dx-inner' });
    const showRun = () => {
      runBox.replaceChildren();
      if (!lastRun || lastRun.id !== p.procedureId) { runBox.append(el('span', { class: 'dx-muted', text: 'No run yet in this session.' })); return; }
      const j = lastRun.res;
      const state = j.requiresApproval ? 'PAUSED: approval needed for ' + j.unapprovedRisks.join(', ') : j.ok ? (lastRun.dry ? 'DRY RUN OK: nothing was clicked or typed' : 'RAN') : (j.execution && /ENOENT/.test(j.execution.error || '') ? 'EXECUTOR UNAVAILABLE: Screen Hands runs on Windows (UI Automation). The safety gate passed here, nothing ran.' : 'FAILED: ' + (j.error || (j.execution && j.execution.error) || 'unknown'));
      runBox.append(el('div', {}, pill(j.ok ? 'fresh' : j.requiresApproval ? 'stale' : 'missing', lastRun.dry ? 'dry run' : 'run'), ' ' + state), ...(j.abortedByEsc ? [el('div', { class: 'dx-note err', text: 'Stopped by Esc before the next step.' })] : []));
    };
    const run = async (dry, approved) => { const res = await api('/replay', { method: 'POST', body: { procedureId: p.procedureId, dryRun: dry, approvedRisks: approved } }); lastRun = { id: p.procedureId, dry, res }; render(); };
    const approveBox = el('div', { class: 'dx-card dx-inner' });
    if (gatedRisks.length) {
      const boxes = gatedRisks.map((rk) => { const c = el('input', { type: 'checkbox', id: 'ap-' + rk }); return [c, rk]; });
      approveBox.append(el('strong', { text: 'Approval needed before a real run' }), el('p', { class: 'dx-muted', text: 'These steps can send, delete, pay, use credentials or close things. Tick each kind you accept for this one run. Password fields are always refused, no tick can change that.' }), ...boxes.map(([c, rk]) => el('label', { class: 'dx-check' }, c, ' ' + rk)),
        el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: () => run(false, boxes.filter(([c]) => c.checked).map(([, rk]) => rk)), text: 'Run for real with these approvals' })));
    } else approveBox.append(el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', onclick: () => run(false, []), text: 'Run for real' })));
    showRun();
    return el('div', {}, el('div', { class: 'dx-crumbs' }, el('a', { onclick: () => go({ id: null }), text: 'Procedures' }), ' / ' + p.name),
      el('div', { class: 'dx-asset' }, el('div', { class: 'dx-card' }, el('h2', { text: p.name }), el('div', { class: 'dx-muted', text: p.app + (p.windowTitle ? ' · window "' + p.windowTitle + '"' : '') + ' · v' + p.version + ' · last verified ' + (p.lastVerified ? age(p.lastVerified) : 'never') }),
        el('ol', { class: 'dx-steps' }, p.steps.map((s) => el('li', {}, el('strong', { text: s.op }), ' ' + (s.label || s.target) + ' ', el('span', { class: 'dx-muted', text: '→ ' + s.target + (s.value ? ' = "' + s.value + '"' : '') }), ' ', ...risksOf(s).map((x) => pill('missing', 'gate: ' + x))))),
        el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn', onclick: () => run(true, []), text: 'Dry run (check the gate, touch nothing)' }), el('button', { type: 'button', class: 'dx-btn', onclick: () => go({ id: null }), text: 'Back' })), runBox),
        el('div', {}, approveBox)));
  }

  async function renderAudit() {
    const r = await api('/audit?limit=100'); const rows = r.entries || [];
    return el('div', {}, el('p', { class: 'dx-muted', text: 'Every inspect, replay, refusal and approval request is logged. Newest first. ' + (r.total ?? rows.length) + ' entries.' }),
      rows.length ? el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['When', 'Action', 'Procedure', 'Detail'].map((h) => el('th', { text: h })))), el('tbody', {}, rows.map((e) => el('tr', {}, el('td', { text: e.at || e.ts || '' }), el('td', {}, pill(/refus|block|approval/.test(e.action) ? 'stale' : 'fresh', e.action)), el('td', { text: e.procedureId || '' }), el('td', { class: 'dx-muted', text: Object.entries(e).filter(([k, v]) => !['at', 'ts', 'action', 'procedureId'].includes(k) && v !== null && v !== undefined && v !== '').map(([k, v]) => k + '=' + (Array.isArray(v) ? v.join('/') : v)).join(' · ') }))))) : el('p', { class: 'dx-muted', text: 'No entries yet. Run a dry run on a procedure.' }));
  }

  document.getElementById('dx-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) go({ tab: b.dataset.tab, id: null }); });
  document.getElementById('dx-reload').addEventListener('click', () => go({}));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { killEl.textContent = 'Esc pressed. This page cannot stop the executor; press Esc on the machine that is running it.'; killEl.className = 'dx-badge off'; } });
  render();
})();
