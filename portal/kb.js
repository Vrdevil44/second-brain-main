/* Knowledge Base view on the synthetic backend: dashboard tiles, pending questions, live log feed (infinite scroll),
 * growth chart, editable process graph, admin. Data: /api/kb/*, /api/msp/*, /api/doc/*. Nothing here reads knowledge-base.json. */
(() => {
  'use strict';
  const BASE = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  const NS = 'http://www.w3.org/2000/svg';
  const main = document.getElementById('dx-main');
  let view = { tab: 'dashboard' }; let msg = null; let growthDays = 14; let feedLimit = 40; let observer = null; let liveTimer = null;
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); } for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid.nodeType ? kid : document.createTextNode(String(kid))); return n; };
  const sv = (tag, attrs, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'text') n.textContent = v; else if (k === 'class') n.setAttribute('class', v); else n.setAttribute(k, String(v)); } for (const kid of kids.flat()) if (kid) n.append(kid); return n; };
  const pill = (cls, text) => el('span', { class: 'pill ' + cls, text });
  const nf = new Intl.NumberFormat();
  async function api(path, opts = {}) {
    let r; try { r = await fetch(BASE + path, { cache: 'no-store', method: opts.method || 'GET', headers: opts.body ? { 'content-type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined }); } catch { const e = new Error('offline'); e.offline = true; throw e; }
    const j = await r.json().catch(() => ({})); if (!r.ok || j.ok === false) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; throw e; } return j;
  }
  const setMode = (ok) => { const b = document.getElementById('dx-mode'); b.textContent = ok ? 'LIVE · synthetic · ' + BASE.replace('http://', '') : 'BOX OFFLINE'; b.className = 'dx-badge ' + (ok ? 'on' : 'off'); };
  const fail = (e) => { setMode(false); main.replaceChildren(el('div', { class: 'dx-note err', text: e.offline ? 'The backend is not answering. Start it with npm run dev:all. Nothing is shown from a stored copy.' : 'Error: ' + e.message })); };
  const w10 = (pct) => 'kb-bar-fill kb-w' + (Math.max(0, Math.min(100, Math.round(pct / 10) * 10)));
  const bar = (pct) => el('div', { class: 'kb-bar' }, el('i', { class: w10(pct) }));
  const tile = (n, label, sub) => el('div', { class: 'kb-t' }, el('b', { text: nf.format(n) }), el('span', { text: label }), sub ? el('div', { class: 'dx-muted', text: sub }) : null);

  async function renderDashboard() {
    const [m, g] = await Promise.all([api('/api/kb/metrics'), api('/api/kb/growth?days=' + growthDays)]);
    const d = m.documentation, s = m.msp;
    const docPct = d.documents ? Math.round((d.verifiedDocs / d.documents) * 100) : 0;
    return el('div', {},
      el('div', { class: 'kb-tiles' },
        tile(m.totals.entities, 'entities in the brain', m.totals.freshnessPct + '% fresh'), tile(s.total, 'client records', s.fresh + ' fresh · ' + s.stale + ' stale · ' + s.missingInfo + ' missing'),
        tile(d.organizations, 'documented clients'), tile(d.documents, 'documents', d.verifiedDocs + ' verified · ' + d.draftDocs + ' draft'),
        tile(d.revisions, 'revisions kept'), tile(d.passwords, 'vault pointers', 'no secrets stored'), tile(d.configurations, 'configurations'), tile(d.templates, 'templates'),
        tile(m.screenHands.procedures, 'Screen Hands procedures', m.screenHands.auditEntries + ' audit entries'), tile(s.openQuestions, 'pending questions'), tile(m.activity.changelogEntries, 'changelog entries'), tile(m.activity.dumpsIngested, 'dumps ingested')),
      el('div', { class: 'dx-card' }, el('h2', { text: 'Progress' }), el('div', { class: 'dx-muted', text: 'Records fresh: ' + m.totals.freshnessPct + '%' }), bar(m.totals.freshnessPct), el('div', { class: 'dx-muted', text: 'Documents verified: ' + docPct + '% (' + d.verifiedDocs + ' of ' + d.documents + ')' }), bar(docPct)),
      el('div', { class: 'dx-card' }, el('h2', { text: 'Live growth' }), el('div', { class: 'dx-actions' }, ...[7, 14, 30].map((n) => el('button', { type: 'button', class: 'dx-btn' + (growthDays === n ? ' dx-primary' : ''), onclick: () => { growthDays = n; render(); }, text: n + ' days' }))), chart(g.points || [], g.totalEvents)));
  }
  function chart(points, total) {
    const W = 800, H = 220, P = 30; const svg = sv('svg', { class: 'kb-chart', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Cumulative events per day' });
    if (!points.length) return el('p', { class: 'dx-muted', text: 'No events yet.' });
    if (points.length === 1) { // one day so far: show what it is made of
      const p = points[0]; const parts = [['Client updates', p.mspUpdates], ['Dumps', p.dumps], ['Document revisions', p.docRevisions]]; const mx = Math.max(1, ...parts.map((x) => x[1]));
      parts.forEach(([label, v], i) => { const bw = 40 + (v / mx) * (W - 2 * P - 260); svg.append(sv('rect', { x: 200, y: 30 + i * 60, width: bw, height: 26, rx: 5, fill: '#9a86ff', opacity: 0.85 }), sv('text', { x: 190, y: 48 + i * 60, 'text-anchor': 'end', text: label }), sv('text', { x: 208 + bw, y: 48 + i * 60, text: nf.format(v) })); });
      return el('div', {}, svg, el('div', { class: 'dx-muted', text: nf.format(total) + ' events on ' + p.date + '. The curve appears once there is more than one day.' }));
    }
    const maxV = Math.max(1, ...points.map((p) => p.cumulative)); const step = points.length > 1 ? (W - 2 * P) / (points.length - 1) : 0;
    const xy = points.map((p, i) => [P + (points.length > 1 ? i * step : (W - 2 * P) / 2), H - P - (p.cumulative / maxV) * (H - 2 * P)]);
    svg.append(sv('line', { class: 'ax', x1: P, y1: H - P, x2: W - P, y2: H - P }), sv('line', { class: 'ax', x1: P, y1: P, x2: P, y2: H - P }));
    if (xy.length > 1) svg.append(sv('path', { class: 'ar', d: 'M' + xy[0][0] + ',' + (H - P) + ' L' + xy.map((q) => q.join(',')).join(' L') + ' L' + xy[xy.length - 1][0] + ',' + (H - P) + ' Z' }), sv('path', { class: 'ln', d: 'M' + xy.map((q) => q.join(',')).join(' L') }));
    xy.forEach((q, i) => svg.append(sv('circle', { cx: q[0], cy: q[1], r: 3.5, fill: '#b9a8ff' }), sv('text', { x: q[0], y: H - 10, 'text-anchor': 'middle', text: points[i].date.slice(5) }), sv('text', { x: q[0], y: q[1] - 8, 'text-anchor': 'middle', text: nf.format(points[i].cumulative) })));
    return el('div', {}, svg, el('div', { class: 'dx-muted', text: nf.format(total) + ' events in this window (client updates, dumps, document revisions).' }));
  }

  async function renderQuestions() {
    const q = await api('/api/msp/questions');
    if (!q.questions.length) return el('p', { class: 'dx-muted', text: 'Nothing is waiting for an answer.' });
    return el('div', {}, el('p', { class: 'dx-muted', text: q.questionCount + ' pending. Answering marks the record fresh and is written to the changelog.' }),
      ...q.questions.map((x) => { const inp = el('input', { type: 'text', placeholder: 'Your answer (synthetic data only)' });
        return el('div', { class: 'dx-card dx-inner' }, el('strong', { text: x.label }), pill(x.status === 'stale' ? 'stale' : 'missing', x.status), el('p', { text: x.question }), el('div', { class: 'kb-edit' }, inp, el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Answer', onclick: async () => { if (!inp.value.trim()) return; try { await api('/api/msp/answer', { method: 'POST', body: { clientId: x.clientId, answer: inp.value.trim(), questionId: x.questionId } }); msg = { text: 'Answered ' + x.label + '. It is fresh now.' }; render(); } catch (e) { fail(e); } } }))); }));
  }

  function renderFeed() {
    const list = el('div', { class: 'kb-feed' }); const sentinel = el('div', { class: 'kb-sentinel', text: 'Loading…' }); let total = 0;
    const load = async () => {
      try {
        const f = await api('/api/kb/feed?limit=' + feedLimit); total = f.total;
        list.replaceChildren(...f.entries.map((e) => el('div', { class: 'kb-row' }, el('time', { datetime: e.at, text: new Date(e.at).toLocaleString() }), el('span', { class: 'dx-muted', text: e.stream }), el('span', { text: e.summary || e.action }))));
        sentinel.textContent = f.entries.length >= total ? 'End of log · ' + nf.format(total) + ' entries' : 'Scroll for more · showing ' + f.entries.length + ' of ' + nf.format(total);
        if (f.entries.length < total && observer) { observer.disconnect(); observer.observe(sentinel); }
      } catch (e) { fail(e); }
    };
    observer = new IntersectionObserver((en) => { if (en.some((x) => x.isIntersecting) && feedLimit < 500) { feedLimit += 40; observer.disconnect(); load(); } }, { rootMargin: '200px' });
    load();
    return el('div', {}, el('p', { class: 'dx-muted', text: 'Newest first, with timestamps. The list keeps loading as you scroll.' }), list, sentinel);
  }

  /* Process graph: data flow of this very setup, status from /api/kb/processes, edited locally (kept in this browser). */
  const FLOW_KEY = 'sb.flow.v1';
  const DEFAULT_FLOW = { nodes: [['user', 'You (browser)', 0], ['portal', 'Portal 4173', 1], ['backend', 'Backend API 3000', 2], ['docs', 'Doc store (clients, revisions)', 3], ['msp', 'MSP records + changelog', 3], ['hands', 'Screen Hands', 3], ['vault', 'Local TOTP vault', 3], ['watch', 'Watchdog', 2]], edges: [['user', 'portal'], ['portal', 'backend'], ['backend', 'docs'], ['backend', 'msp'], ['backend', 'hands'], ['backend', 'vault'], ['watch', 'backend']] };
  const loadFlow = () => { try { const f = JSON.parse(localStorage.getItem(FLOW_KEY)); if (f && Array.isArray(f.nodes) && Array.isArray(f.edges)) return f; } catch { /* default */ } return JSON.parse(JSON.stringify(DEFAULT_FLOW)); };
  const saveFlow = (f) => { try { localStorage.setItem(FLOW_KEY, JSON.stringify(f)); } catch { /* storage blocked */ } };
  async function renderProcess() {
    const pr = await api('/api/kb/processes'); const status = { portal: 'portal-main', backend: 'backend-api', watch: 'watchdog' }; const byId = new Map(pr.processes.map((p) => [p.id, p]));
    const flow = loadFlow(); const W = 1000, H = 420, colW = 250; const cols = new Map();
    for (const n of flow.nodes) { const c = n[2]; (cols.get(c) || cols.set(c, []).get(c)).push(n); }
    const pos = new Map(); for (const [c, arr] of cols) arr.forEach((n, i) => pos.set(n[0], { x: 30 + c * colW, y: 40 + i * (H - 60) / Math.max(arr.length, 1) + 6 }));
    const svg = sv('svg', { class: 'kb-flow', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Data flow between the parts of the brain' });
    svg.append(sv('defs', {}, sv('marker', { id: 'arr', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto' }, sv('path', { d: 'M0,0 L10,5 L0,10 z', fill: '#9a86ff' }))));
    for (const [a, b] of flow.edges) { const p = pos.get(a), q = pos.get(b); if (p && q) svg.append(sv('path', { class: 'ed' + (byId.get(status[a]) || byId.get(status[b]) ? ' pulse' : ''), d: 'M' + (p.x + 205) + ',' + (p.y + 16) + ' C' + (p.x + 235) + ',' + (p.y + 16) + ' ' + (q.x - 30) + ',' + (q.y + 16) + ' ' + q.x + ',' + (q.y + 16) })); }
    for (const n of flow.nodes) { const p = pos.get(n[0]); const pr0 = byId.get(status[n[0]]); const st = pr0 ? (/running|active/.test(pr0.status) ? 'up' : 'down') : 'unk'; svg.append(sv('g', { class: 'nd ' + st }, sv('rect', { x: p.x, y: p.y, width: 205, height: 32 }), sv('text', { x: p.x + 10, y: p.y + 20, text: n[1] }))); }
    const from = el('select', {}, ...flow.nodes.map((n) => el('option', { value: n[0], text: n[1] }))); const to = el('select', {}, ...flow.nodes.map((n) => el('option', { value: n[0], text: n[1] })));
    const name = el('input', { type: 'text', placeholder: 'New box name' }); const col = el('select', {}, ...[0, 1, 2, 3].map((c) => el('option', { value: c, text: 'column ' + (c + 1) })));
    const edit = (fn) => () => { const f = loadFlow(); fn(f); saveFlow(f); render(); };
    return el('div', {}, el('p', { class: 'dx-muted', text: 'Live data flow. Green box: running now (from the backend). Grey: no live signal. Edit it below: your changes stay in this browser.' }), svg,
      el('div', { class: 'kb-edit' }, name, col, el('button', { type: 'button', class: 'dx-btn', text: 'Add box', onclick: edit((f) => { if (name.value.trim()) f.nodes.push(['n' + Date.now(), name.value.trim(), Number(col.value)]); }) })),
      el('div', { class: 'kb-edit' }, from, ' → ', to, el('button', { type: 'button', class: 'dx-btn', text: 'Add arrow', onclick: edit((f) => { if (from.value !== to.value && !f.edges.some((e) => e[0] === from.value && e[1] === to.value)) f.edges.push([from.value, to.value]); }) }), el('button', { type: 'button', class: 'dx-btn', text: 'Remove arrow', onclick: edit((f) => { f.edges = f.edges.filter((e) => !(e[0] === from.value && e[1] === to.value)); }) }), el('button', { type: 'button', class: 'dx-btn', text: 'Remove selected box', onclick: edit((f) => { f.nodes = f.nodes.filter((n) => n[0] !== from.value); f.edges = f.edges.filter((e) => e[0] !== from.value && e[1] !== from.value); }) }), el('button', { type: 'button', class: 'dx-btn dx-ghost', text: 'Reset to default', onclick: edit((f) => { const d = JSON.parse(JSON.stringify(DEFAULT_FLOW)); f.nodes = d.nodes; f.edges = d.edges; }) })));
  }

  async function renderAdmin() {
    const [h, pr, m] = await Promise.all([api('/api/msp/health'), api('/api/kb/processes'), api('/api/kb/metrics')]);
    return el('div', {},
      el('div', { class: 'dx-card' }, el('h2', { text: 'Backend' }), el('div', { class: 'dx-muted', text: 'Commit ' + (h.commit || 'unknown') + ' · up ' + Math.round(h.uptimeSeconds / 60) + ' min · write auth ' + h.writeAuth + ' · ' + h.datasetRecordCount + ' records · state ' + h.stateStatus }), el('div', { class: 'dx-muted', text: 'Live stream clients: ' + ((pr.processes.find((p) => p.id === 'backend-api') || {}).sseClients ?? 0) })),
      el('div', { class: 'dx-card' }, el('h2', { text: 'Processes' }), el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Process', 'Status', 'Detail'].map((t) => el('th', { text: t })))), el('tbody', {}, pr.processes.map((p) => el('tr', {}, el('td', { text: p.label }), el('td', {}, pill(/running|active/.test(p.status) ? 'fresh' : 'stale', p.status)), el('td', { class: 'dx-muted', text: Object.entries(p).filter(([k]) => !['id', 'label', 'status'].includes(k) && p[k] != null).map(([k, v]) => k + '=' + v).join(' · ') })))))),
      el('div', { class: 'dx-card' }, el('h2', { text: 'Data' }), el('p', { class: 'dx-muted', text: m.documentation.organizations + ' documented clients, ' + m.documentation.documents + ' documents. Demo clients can be added from Documentation.' }), el('div', { class: 'dx-actions' }, el('a', { class: 'dx-btn', href: 'docs.html', text: 'Open Documentation' }), el('a', { class: 'dx-btn', href: 'hands.html', text: 'Open Screen Hands' }), el('a', { class: 'dx-btn', href: 'index.html', text: 'Back to the brain' }))));
  }

  async function render() {
    document.querySelectorAll('#dx-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === view.tab));
    if (observer) observer.disconnect();
    try {
      main.replaceChildren(el('p', { class: 'dx-muted', text: 'Loading…' }));
      const node = view.tab === 'questions' ? await renderQuestions() : view.tab === 'feed' ? renderFeed() : view.tab === 'process' ? await renderProcess() : view.tab === 'admin' ? await renderAdmin() : await renderDashboard();
      setMode(true); main.replaceChildren(...[msg ? el('div', { class: 'dx-note', role: 'status', text: msg.text }) : null, node].filter(Boolean)); msg = null;
    } catch (e) { fail(e); }
  }
  document.getElementById('dx-tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { view.tab = b.dataset.tab; feedLimit = 40; render(); } });
  document.getElementById('dx-reload').addEventListener('click', render);
  // Live: refresh the dashboard and feed every 8 seconds while the page is visible (the backend stream has no doc event for these views yet).
  liveTimer = setInterval(() => { if (!document.hidden && (view.tab === 'dashboard' || view.tab === 'process')) render(); }, 8000);
  render();
})();
