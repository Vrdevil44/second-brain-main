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
  let demoSnap = null;
  async function demoData(path) {
    if (!demoSnap) { const r = await fetch('demo-snapshot.json'); demoSnap = (await r.json()).data || {}; }
    const key = '/api/screen-hands' + path;
    if (key in demoSnap) return demoSnap[key];
    const base = key.split('?')[0];
    const hit = Object.keys(demoSnap).find((k) => k.split('?')[0] === base);
    if (hit) return demoSnap[hit];
    const e = new Error('offline'); e.offline = true; throw e;
  }
  async function api(path, opts) { let r; try { r = await fetch(BASE + path, opts ? { ...opts, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) } : { cache: 'no-store' }); } catch { if (!opts) { setMode(false); return demoData(path); } const e = new Error('offline'); e.offline = true; throw e; } const j = await r.json().catch(() => ({})); j._http = r.status; return j; }
  const setMode = (live) => { modeEl.textContent = live ? 'LIVE · demo procedures · ' + new URL(BASE).host : 'DEMO · synthetic snapshot'; modeEl.className = 'dx-badge ' + (live ? 'live' : 'off'); };
  const pill = (s, t) => el('span', { class: 'pill ' + s, text: t || s });
  const risksOf = (s) => RISKS.filter(([, re]) => re.test([s.op, s.target, s.label, s.value].filter(Boolean).join(' '))).map(([r]) => r);
  const go = (p) => { view = { ...view, ...p }; msg = null; render(); };
  const age = (iso) => { if (!iso) return null; const d = Math.floor((Date.now() - Date.parse(iso)) / 86400000); return d <= 0 ? 'today' : d + 'd ago'; };

  async function render() {
    document.querySelectorAll('#dx-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === view.tab));
    try {
      main.replaceChildren(el('p', { class: 'dx-muted', text: 'Loading…' }));
      const node = view.tab === 'audit' ? await renderAudit() : view.tab === 'sessions' ? await renderSessions() : view.id ? await renderProc() : await renderList();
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

  /* Recording sessions: share-screen dump -> steps -> learned procedure -> replay (dry run first). The live screen capture runs on the Windows machine; here steps are recorded or pasted in by hand. */
  const OPS = ['inspect', 'find', 'read', 'focus', 'click', 'setValue', 'verify'];
  async function renderSessions() {
    const r = await api('/sessions'); const sessions = r.sessions || [];
    const name = el('input', { type: 'text', placeholder: 'Session name, e.g. Reset a locked user' }); const app = el('input', { type: 'text', placeholder: 'App, e.g. Browser (Synthetic Demo)' }); const win = el('input', { type: 'text', placeholder: 'Window title (optional)' });
    const start = async () => { if (!name.value.trim() || !app.value.trim()) { msg = { err: true, text: 'Name and app are needed.' }; render(); return; } try { const j = await api('/sessions', { method: 'POST', body: { name: name.value.trim(), app: app.value.trim(), windowTitle: win.value.trim() || undefined } }); view = { ...view, sid: j.sessionId }; msg = { text: 'Recording started: ' + j.sessionId + '. Add the steps you saw.' }; render(); } catch (e) { msg = { err: true, text: 'Could not start: ' + e.message }; render(); } };
    const sel = sessions.find((x) => x.sessionId === view.sid);
    let detail = null;
    if (sel) {
      const op = el('select', {}, ...OPS.map((o) => el('option', { value: o, text: o }))); const target = el('input', { type: 'text', placeholder: 'Target, e.g. button:Save' }); const label = el('input', { type: 'text', placeholder: 'What it does' }); const value = el('input', { type: 'text', placeholder: 'Value (setValue only)' });
      const add = async () => { try { await api('/sessions/' + encodeURIComponent(sel.sessionId) + '/steps', { method: 'POST', body: { op: op.value, target: target.value.trim(), label: label.value.trim() || undefined, value: value.value || undefined } }); msg = { text: 'Step added.' }; render(); } catch (e) { msg = { err: true, text: e.status === 422 ? 'Refused: ' + e.message + ' (passwords and personal data are never recorded).' : 'Could not add: ' + e.message }; render(); } };
      const promote = async () => { try { const j = await api('/sessions/' + encodeURIComponent(sel.sessionId) + '/promote', { method: 'POST', body: {} }); msg = { text: 'Learned. It is now the procedure ' + j.procedureId + '. Open it under Procedures and dry run it.' }; view = { ...view, tab: 'procedures', id: j.procedureId, sid: null }; render(); } catch (e) { msg = { err: true, text: 'Could not promote: ' + e.message }; render(); } };
      detail = el('div', { class: 'dx-card' }, el('h2', { text: sel.name }), el('div', { class: 'dx-muted', text: sel.app + ' · ' + sel.status + ' · ' + sel.steps.length + ' steps' + (sel.promotedProcedureId ? ' · learned as ' + sel.promotedProcedureId : '') }),
        el('ol', { class: 'dx-steps' }, sel.steps.map((s) => el('li', {}, el('strong', { text: s.op }), ' ' + (s.label || s.target) + ' ', el('span', { class: 'dx-muted', text: '→ ' + s.target + (s.value ? ' = "' + s.value + '"' : '') })))),
        sel.status === 'promoted' ? el('p', { class: 'dx-muted', text: 'Already learned. Replay it from Procedures.' }) : el('div', {}, el('div', { class: 'dx-form' }, el('label', {}, 'Step', op), el('label', {}, 'Target', target), el('label', {}, 'Label', label), el('label', {}, 'Value', value)),
          el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn', text: 'Add step', onclick: add }), el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Learn: save as procedure', onclick: promote }))));
    }
    return el('div', {}, el('div', { class: 'dx-note', text: 'Share-screen, learn, replay. Record what you saw on a screen (or paste a dump of it as steps), turn it into a procedure, then replay it as a dry run. Passwords and personal data are refused. The live screen capture itself runs on the Windows machine, not in this page.' }),
      el('div', { class: 'dx-card' }, el('h2', { text: 'Start a recording' }), el('div', { class: 'dx-form' }, el('label', {}, 'Name', name), el('label', {}, 'App', app), el('label', {}, 'Window', win)), el('div', { class: 'dx-actions' }, el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Start recording', onclick: start }))),
      detail, el('div', { class: 'dx-card' }, el('h2', { text: 'Sessions · ' + sessions.length }), sessions.length ? el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Name', 'App', 'Steps', 'State'].map((h) => el('th', { text: h })))), el('tbody', {}, sessions.map((x) => el('tr', { class: 'row', tabindex: '0', onclick: () => { view = { ...view, sid: x.sessionId }; render(); } }, el('td', { text: x.name }), el('td', { text: x.app }), el('td', { text: x.steps.length }), el('td', {}, pill(x.status === 'promoted' ? 'fresh' : 'missing', x.status)))))) : el('p', { class: 'dx-muted', text: 'No recordings yet.' })));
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
