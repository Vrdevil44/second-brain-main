/* Knowledge Base live board. One long scroll: tiles, section chips, circuit board, data-flow strip and 14 sections.
 * Data: /api/kb/*, /api/msp/*, /api/doc/*, /api/outward/status, /api/training/status, /api/stream (SSE). Synthetic backend only. */
(() => {
  'use strict';
  const BASE = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  const NS = 'http://www.w3.org/2000/svg';
  const main = document.getElementById('dx-main');
  const nf = new Intl.NumberFormat();
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); } for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid); return n; };
  const sv = (tag, attrs, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'text') n.textContent = v; else n.setAttribute(k, String(v)); } for (const kid of kids.flat()) if (kid) n.append(kid); return n; };
  const pill = (cls, text) => el('span', { class: 'pill ' + cls, text });
  let demoSnap = null;
  async function demoData(path) {
    if (!demoSnap) { const r = await fetch('demo-snapshot.json'); demoSnap = (await r.json()).data || {}; }
    if (path in demoSnap) return demoSnap[path];
    const base = path.split('?')[0];
    const hit = Object.keys(demoSnap).find((k) => k.split('?')[0] === base);
    if (hit) return demoSnap[hit];
    const e = new Error('offline'); e.offline = true; throw e;
  }
  async function api(path, opts = {}) {
    let r; try { r = await fetch(BASE + path, { cache: 'no-store', method: opts.method || 'GET', headers: opts.body ? { 'content-type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined }); } catch { if (!opts.method || opts.method === 'GET') return demoData(path); const e = new Error('offline'); e.offline = true; throw e; }
    const j = await r.json().catch(() => ({})); if (!r.ok || j.ok === false) { const e = new Error(j.error || 'HTTP ' + r.status); e.status = r.status; throw e; } return j;
  }
  const w10 = (pct) => 'kb-w' + Math.max(0, Math.min(100, Math.round(pct / 10) * 10));
  const bar = (pct) => el('div', { class: 'kb-bar' }, el('i', { class: w10(pct) }));
  const ago = (iso) => { const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000)); return s < 90 ? s + 's ago' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };
  const setText = (n, t) => { if (n && n.textContent !== String(t)) n.textContent = t; };
  const store = { get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* blocked */ } } };

  const SECTIONS = [
    ['circuit', 'The System, Live', 'c1'], ['flowview', 'Data Flow', 'c2'], ['flow', 'Flow', 'c1'], ['feed', 'Live Feed', 'c2'], ['loop', 'The Loop', 'c3'], ['lifecycle', 'Data Lifecycle', 'c3'], ['facts', 'Facts & Relations', 'c6'],
    ['growth', 'Growth', 'c7'], ['findings', 'Findings', 'c5'], ['changes', 'Changes', 'c6'], ['system', 'System', 'c8'], ['activity', 'Activity', 'c5'], ['window', 'Outward Window', 'c4'], ['log', 'Log', 'c8'], ['build', 'The Build', 'c5'], ['standing', 'Global Standing', 'c6']
  ];
  const STAGES = {
    capture: { t: 'Capture', does: 'Notes, dumps and open questions arrive here and are timestamped, untouched.', inn: 'A note, a dump or a question', out: 'A waiting item for the gate', streams: ['dump', 'msp'], link: ['docs.html', 'Open Documentation'] },
    gate: { t: 'Write Gate', does: 'Checks that an item is specific, sourced and free of secrets before it is filed. New documents start as drafts until a person verifies them.', inn: 'A waiting item', out: 'Accepted, or sent back with a reason', streams: ['doc-core'], link: ['docs.html', 'Open Documentation'] },
    consolidation: { t: 'Consolidation', does: 'Files accepted items. Every change keeps a revision so nothing is deleted, only retired.', inn: 'Accepted items', out: 'Revisions and filed records', streams: ['doc-core'], link: ['docs.html', 'Open Documentation'] },
    graph: { t: 'Knowledge Graph', does: 'One node per thing: core, company, clients, their documents, domains, configurations and vault pointers.', inn: 'Filed records', out: 'A graph the portal can draw and Ask can cite', streams: ['doc-core', 'msp'], link: ['index.html', 'Open the brain graph'] },
    ask: { t: 'Ask', does: 'Answers questions from documents, client records and ingested notes, and names where each answer came from.', inn: 'A question', out: 'An answer with sources', streams: [], link: ['index.html', 'Open Ask in the brain'] },
    outward: { t: 'Outward Window', does: 'An advisory, local-only check for procedures and vulnerabilities. Passwords, secrets, emails, names and client data never go out.', inn: 'A procedure or vulnerability topic', out: 'An advisory note', streams: [], link: null },
    rejected: { t: 'Stale and missing', does: 'Records past the freshness window or missing required facts. They turn into questions for a person.', inn: 'Records that failed the check', out: 'Pending questions', streams: ['msp'], link: null },
    loop: { t: 'Think Loop', does: 'Between answers: read a little, flag what is off, walk the shelves, tidy what changed.', inn: 'Records and questions', out: 'Flags and refreshed records', streams: [], link: null },
    index: { t: 'Search index', does: 'Makes documents and notes findable by Ask.', inn: 'Filed documents', out: 'Ranked matches', streams: ['doc-core'], link: null },
    worker: { t: 'Local worker', does: 'The watchdog keeps the backend and portal up and restarts them if they stop.', inn: 'Process health', out: 'Restarts, logged', streams: [], link: null }
  };

  /* ---------- data ---------- */
  let D = null; let rangeDays = 21; let beat = null; let lastEvt = Date.now(); let streamState = 'connecting';
  async function load() {
    const [m, g, graph, pr, q, cl, out, h, feed, v2, orgs, tr, bld, v2h, box, totp, cfg] = await Promise.all([api('/api/kb/metrics'), api('/api/kb/growth?days=' + rangeDays), api('/api/doc/graph'), api('/api/kb/processes'), api('/api/msp/questions'), api('/api/msp/changelog'), api('/api/outward/status').catch(() => null), api('/api/msp/health'), api('/api/kb/feed?limit=200'), api('/api/v2/counts').catch(() => null), api('/api/doc/orgs').catch(() => null), api('/api/training/status').catch(() => null), api('/api/kb/build').catch(() => null), api('/api/v2/health').catch(() => null), api('/api/box/status').catch(() => null), api('/api/totp/entries').catch(() => null), api('/api/settings').catch(() => null)]);
    let drafts = []; let docTotals = { verified: 0, draft: 0, stale: 0, reviewed: 0 };
    if (orgs && orgs.organizations) { const lists = await Promise.all(orgs.organizations.map((o) => api('/api/doc/orgs/' + encodeURIComponent(o.orgId) + '/documents').then((r) => (r.documents || []).map((d) => Object.assign({ orgName: o.name }, d))).catch(() => []))); const all = lists.flat(); all.forEach((d) => { docTotals[d.status] = (docTotals[d.status] || 0) + 1; }); drafts = all.filter((d) => d.status !== 'verified' && d.status !== 'stale').sort((a, b) => String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''))); docTotals.all = all.length; }
    D = { m, g, graph, pr, q, cl, out, h, feed, v2, drafts, docTotals, tr, bld, v2h, box, totp, cfg };
  }
  const series = (streams) => { const beats = (D.g.beats || []); let n = 0; const s = beats.map((b) => { if (!streams || streams.includes(b.stream)) n += 1; return n; }); return s.length ? s : [0]; };
  const spark = (vals) => { const W = 120, H = 34, mx = Math.max(1, ...vals), mn = Math.min(...vals); const pts = vals.map((v, i) => [vals.length > 1 ? (i / (vals.length - 1)) * W : W, H - 3 - ((v - mn) / Math.max(1, mx - mn)) * (H - 6)]); const d = pts.map((p) => p.join(',')).join(' L'); return sv('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, sv('path', { class: 'sa', d: 'M0,' + H + ' L' + d + ' L' + W + ',' + H + ' Z' }), sv('path', { class: 'sp', d: 'M' + d })); };
  // D1: every headline number comes from the one counter, /api/v2/counts. Falls back to the loaded graph only if it is missing.
  const tiles = () => { const m = D.m, d = D.docTotals, s = m.msp, v = D.v2; const things = v ? v.things : D.graph.nodeCount, rel = v ? v.relations : D.graph.edgeCount; const facts = v ? v.facts : null; const asks = v ? v.openAsks : s.openQuestions; return [
    ['Things', things, v ? 'one counter · /api/v2/counts' : 'loaded graph (counter offline)', series(['doc-core', 'msp']), 'c1'], ['Relations', rel, 'edges between things', series(['doc-core']), 'c4'], ['Facts', facts == null ? '–' : facts, 'recorded statements', series(['doc-core', 'msp']), 'c2'], ['Open asks', asks, s.openQuestions + ' client questions', series(['dump', 'msp']), 'c5'],
    ['Documents', d.all != null ? d.all : m.documentation.documents, (d.verified || 0) + ' verified · ' + (d.draft || 0) + ' draft', series(['doc-core']), 'c3'], ['Freshness', m.totals.freshnessPct, s.fresh + ' fresh · ' + s.stale + ' stale of ' + s.total, series(['msp']), 'c8', '%']]; };

  /* ---------- chrome ---------- */
  const modeEl = document.getElementById('dx-mode');
  // Verification flow: review queue with filter, bulk verify, age and a clear statement of what changes.
  const vf = { org: '', limit: 8, sel: new Set(), busy: false };
  function ageWords(iso) { const t = Date.parse(iso || ''); if (!t) return 'never reviewed'; const dd = Math.floor((Date.now() - t) / 86400000); return dd <= 0 ? 'updated today' : dd === 1 ? 'updated yesterday' : 'updated ' + dd + ' days ago'; }
  function renderVerify(D, ver, dt, d, vp) {
    const all = dt.all || d.documents || 0;
    const queue = D.drafts.filter((x) => !vf.org || x.orgName === vf.org);
    const shown = queue.slice(0, vf.limit);
    const orgs = [...new Set(D.drafts.map((x) => x.orgName))].sort();
    for (const id of [...vf.sel]) if (!D.drafts.some((x) => x.docId === id)) vf.sel.delete(id);
    const head = el('div', { class: 'kb-verhead' },
      el('div', { class: 'kb-bigpct' }, el('b', { text: Math.round(vp) + '%' }), el('span', { text: ver + ' of ' + all + ' verified' })), bar(vp));
    const why = el('p', { class: 'dx-muted kb-tiny', text: 'Verified means a person checked the document against reality. Freshness only rises as documents are verified or open questions are answered.' });
    const sel = el('select', { 'aria-label': 'Filter by organisation', onchange: (e) => { vf.org = e.target.value; vf.limit = 8; vf.sel.clear(); renderVerify(D, ver, dt, d, vp); } },
      el('option', { value: '', text: 'All organisations (' + D.drafts.length + ')' }), ...orgs.map((o) => el('option', { value: o, text: o + ' (' + D.drafts.filter((x) => x.orgName === o).length + ')', selected: o === vf.org ? 'selected' : null })));
    const status = el('div', { class: 'dx-muted kb-tiny', role: 'status' });
    const bulk = el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Verify selected (' + vf.sel.size + ')', disabled: vf.sel.size ? null : 'disabled', 'aria-label': 'Verify ' + vf.sel.size + ' selected documents',
      onclick: async () => {
        if (vf.busy || !vf.sel.size) return; vf.busy = true; const ids = [...vf.sel]; let ok = 0, bad = 0;
        for (const id of ids) { status.textContent = 'Verifying ' + (ok + bad + 1) + ' of ' + ids.length + '...'; try { await api('/api/doc/documents/' + encodeURIComponent(id), { method: 'PATCH', body: { status: 'verified', reason: 'Reviewed in Knowledge Base' } }); ok++; vf.sel.delete(id); } catch (er) { bad++; } }
        vf.busy = false; toast('Verified ' + ok + (bad ? ', ' + bad + ' failed' : '') + '. Verified documents: ' + (ver + ok) + ' of ' + all + '.'); await refresh();
      } });
    const selVisible = el('button', { type: 'button', class: 'dx-btn', text: 'Select shown', onclick: () => { shown.forEach((x) => vf.sel.add(x.docId)); renderVerify(D, ver, dt, d, vp); } });
    const clear = el('button', { type: 'button', class: 'dx-btn', text: 'Clear', onclick: () => { vf.sel.clear(); renderVerify(D, ver, dt, d, vp); } });
    const change = el('p', { class: 'dx-muted kb-tiny', text: vf.sel.size ? 'This marks ' + vf.sel.size + ' document' + (vf.sel.size === 1 ? '' : 's') + ' verified and keeps a new revision of each. The old version stays in history, so a document can go back to draft from Docs.' : 'Pick documents to verify together, or verify one at a time.' });
    const rows = shown.map((x) => el('div', { class: 'kb-vrow' },
      el('input', { type: 'checkbox', 'aria-label': 'Select ' + x.title, checked: vf.sel.has(x.docId) ? 'checked' : null, onchange: (e) => { if (e.target.checked) vf.sel.add(x.docId); else vf.sel.delete(x.docId); renderVerify(D, ver, dt, d, vp); } }),
      el('div', {}, el('strong', { text: x.title }), el('div', { class: 'dx-muted kb-tiny', text: x.orgName + ' · ' + x.domain + ' · ' + x.status + ' · ' + ageWords(x.updatedAt) })),
      el('button', { type: 'button', class: 'dx-btn kb-vbtn', text: 'Verify', 'aria-label': 'Verify ' + x.title, onclick: async (e) => { e.currentTarget.disabled = true; try { await api('/api/doc/documents/' + encodeURIComponent(x.docId), { method: 'PATCH', body: { status: 'verified', reason: 'Reviewed in Knowledge Base' } }); toast('Verified "' + x.title + '". Verified documents: ' + (ver + 1) + ' of ' + all + '.'); await refresh(); } catch (er) { e.currentTarget.disabled = false; toast('Could not verify: ' + er.message); } } })));
    const more = queue.length > shown.length ? el('button', { type: 'button', class: 'dx-btn', text: 'Show ' + Math.min(8, queue.length - shown.length) + ' more (' + (queue.length - shown.length) + ' left)', onclick: () => { vf.limit += 8; renderVerify(D, ver, dt, d, vp); } }) : null;
    R.sec.verify.replaceChildren(head, why, el('div', { class: 'kb-vtools' }, sel, selVisible, clear, bulk), change, status,
      el('div', { class: 'kb-vlist' }, rows.length ? rows : [el('p', { class: 'dx-muted', text: queue.length ? '' : 'Nothing waiting for review.' })]), ...(more ? [more] : []));
  }
  function chip() { const age = Math.round((Date.now() - lastEvt) / 1000); const ok = streamState === 'open'; if (!ok && streamState === 'down' && (/\.github\.io$/.test(location.hostname) || /[?&]demo=1\b/.test(location.search))) { modeEl.textContent = 'DEMO · recorded synthetic copy'; modeEl.className = 'dx-badge off'; return; } modeEl.textContent = (ok ? 'LIVE' : streamState === 'down' ? ((/\.github\.io$/.test(location.hostname) || /[?&]demo=1\b/.test(location.search)) ? 'DEMO' : 'BOX OFFLINE') : 'RECONNECTING') + (beat != null ? ' · beat ' + beat : '') + ' · data ' + age + 's old'; modeEl.className = 'dx-badge ' + (ok ? 'on' : 'off'); }
  setInterval(chip, 1000);
  document.getElementById('kb-docs').addEventListener('click', (e) => { const on = document.body.classList.toggle('show-docs'); e.currentTarget.setAttribute('aria-pressed', String(on)); e.currentTarget.textContent = on ? 'Hide docs' : 'Show docs'; });

  /* ---------- skeleton: a bento of 10 cards, everything above the fold ---------- */
  const R = {}; // refs
  let tileRefs = null;
  const DOC_NOTES = {
    circuit: 'Each box is a real backend stage. Clicking a stage opens its live event drawer; bright pulses fire when SSE events land.',
    verify: 'New onboarded documents start as drafts. Clicking Verify marks a document verified and records a new immutable revision.',
    act: 'Real-time stream of MSP updates, ingested dumps, document revisions, and Screen Hands runs, newest first.',
    growth: 'Tracks cumulative brain events over the selected window (3 weeks, 3 months, or all history).',
    findings: 'Records past their freshness SLA or missing operational facts surface here as questions. Answering clears the flag immediately.',
    life: 'Shows how a raw note moves from Capture through Write Gate and Consolidation into the Knowledge Graph and Ask index.',
    facts: 'Single-counter breakdown of documents by verification state and entities by type from /api/v2/counts.',
    sys: 'Engine room controls: backend and v2 store health, Box Tailnet bridge, local TOTP vault count, GPU training caps, outward advisories, and Settings.'
  };
  function tabCard(id, cls, title, sub, tabs, extra) {
    const panes = {}; const btns = [];
    const head = el('div', { class: 'kb-tabs', role: 'tablist', 'aria-label': title }, ...tabs.map(([k, label], i) => { const b = el('button', { type: 'button', role: 'tab', class: 'kb-tab' + (i === 0 ? ' on' : ''), 'data-k': k, 'aria-selected': String(i === 0), text: label }); btns.push(b); return b; }));
    const body = el('div', { class: 'kb-panes' });
    for (const [k] of tabs) { const p = el('div', { class: 'kb-pane' + (k === tabs[0][0] ? ' on' : ''), role: 'tabpanel', 'data-k': k }); panes[k] = p; R.sec[k] = p; body.append(p); }
    const pick = (k) => { btns.forEach((b) => { const on = b.dataset.k === k; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }); Object.entries(panes).forEach(([kk, p]) => p.classList.toggle('on', kk === k)); store.set('sb.kb.tab.' + id, k); };
    btns.forEach((b) => b.addEventListener('click', () => pick(b.dataset.k)));
    head.addEventListener('keydown', (e) => { if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return; const i = btns.findIndex((b) => b.classList.contains('on')); const n = btns[(i + (e.key === 'ArrowRight' ? 1 : btns.length - 1)) % btns.length]; n.focus(); pick(n.dataset.k); });
    const saved = store.get('sb.kb.tab.' + id, store.get('sb.kb.open.' + id, null)); if (saved && panes[saved]) pick(saved);
    return el('section', { class: 'kb-card ' + cls, id: 'kb-sec-' + id }, el('div', { class: 'kb-ch' }, el('h2', { text: title }), extra || null, head), sub ? el('div', { class: 'kb-sub', text: sub }) : null, DOC_NOTES[id] ? el('p', { class: 'kb-docnote', text: DOC_NOTES[id] }) : null, body);
  }
  function card(id, cls, title, sub, extra) { const body = el('div', { class: 'kb-body' }); R.sec[id] = body; return el('section', { class: 'kb-card ' + cls, id: 'kb-sec-' + id }, el('div', { class: 'kb-ch' }, el('h2', { text: title }), extra || null), sub ? el('div', { class: 'kb-sub', text: sub }) : null, DOC_NOTES[id] ? el('p', { class: 'kb-docnote', text: DOC_NOTES[id] }) : null, body); }
  function skeleton() {
    R.sec = {}; R.tiles = el('div', { class: 'kb-tiles' });
    const rangeBtns = el('div', { class: 'kb-range' }, ...[['3w', 21], ['3m', 90], ['All', 3650]].map(([t, d]) => el('button', { type: 'button', class: 'kb-chip' + (rangeDays === d ? ' on' : ''), 'data-d': d, text: t, 'aria-label': 'Growth range ' + t, onclick: () => { rangeDays = d; main.querySelectorAll('.kb-range .kb-chip').forEach((b) => b.classList.toggle('on', Number(b.dataset.d) === d)); refresh(); } })));
    const cmdBar = el('div', { class: 'kb-edit' },
      el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Sync now', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const res = await api('/api/msp/sync', { method: 'POST' }); hot(['consolidation', 'graph']); toast('Synced: ' + (res.summary ? res.summary.fresh + ' fresh, ' + res.summary.stale + ' stale' : 'reconciled') + '.'); await refresh(); } catch (er) { toast('Sync failed: ' + er.message); } finally { b.disabled = false; } } }),
      el('button', { type: 'button', class: 'dx-btn', text: 'Rebuild graph', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { const res = await api('/api/graph/rebuild', { method: 'POST' }); hot(['graph', 'index']); toast('Graph rebuilt: ' + res.nodeCount + ' nodes, ' + res.edgeCount + ' edges.'); await refresh(); } catch (er) { toast('Rebuild failed: ' + er.message); } finally { b.disabled = false; } } })
    );
    R.src = el('div', { class: 'kb-src', 'aria-live': 'polite' });
    main.replaceChildren(
      el('div', { class: 'kb-hero' }, el('div', { class: 'kb-h' }, el('i', { class: 'kb-dot' }), 'Command Center: how the brain works, right now'), cmdBar, R.src), R.tiles,
      card('circuit', 'k-circuit', 'The system, live', 'Where data enters, is checked, filed and quoted back. Click a stage.'),
      card('verify', 'k-verify', 'Verification', 'A person confirms each document. Verified documents count here.'),
      tabCard('act', 'k-act', 'Activity', null, [['feed', 'Live feed'], ['changes', 'Changes'], ['log', 'Log'], ['activity', 'Streams']]),
      card('growth', 'k-growth', 'Growth', 'Cumulative events over the range.', rangeBtns),
      card('findings', 'k-find', 'Open questions', 'Answer to refresh a record. Synthetic text only.'),
      tabCard('life', 'k-life', 'Lifecycle', null, [['lifecycle', 'Journey of a fact'], ['flow', 'Walkthrough'], ['loop', 'Think loop']]),
      card('facts', 'k-facts', 'Library mix', 'Counted once, from the one counter.'),
      tabCard('sys', 'k-sys', 'Machine room', null, [['system', 'Health'], ['training', 'GPU training'], ['settings', 'Settings'], ['procmap', 'Process map'], ['build', 'Build'], ['window', 'Outward window'], ['standing', 'Standing']]));
    R.sec.changes.classList.add('kb-scroll-y'); R.sec.log.classList.add('kb-scroll-y');
    main.querySelectorAll('.kb-card').forEach((c, i) => c.style.setProperty('--i', String(i)));
    spotlight(); buildBoard(); walk(0); buildLoop();
  }
  function spotlight() { if (matchMedia('(prefers-reduced-motion: reduce)').matches) return; main.addEventListener('pointermove', (e) => { const c = e.target.closest && e.target.closest('.kb-card, .kb-tile'); if (!c) return; const r = c.getBoundingClientRect(); c.style.setProperty('--mx', (e.clientX - r.left) + 'px'); c.style.setProperty('--my', (e.clientY - r.top) + 'px'); }, { passive: true }); }
  const toastEl = el('div', { class: 'kb-toast', role: 'status', 'aria-live': 'polite' }); document.body.append(toastEl); let toastT = null;
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), 4200); }
  const countUp = (node, to) => { const from = Number(node.dataset.v || 0); node.dataset.v = String(to); if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { node.textContent = nf.format(to); return; } const t0 = performance.now(), dur = 900; const step = (t) => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); node.textContent = nf.format(Math.round(from + (to - from) * e)); if (k < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); };

  /* ---------- circuit board ---------- */
  const COMP = { capture: ['pill', 20, 70, 170, 90], gate: ['diamond', 290, 115], consolidation: ['rect', 380, 70, 170, 90], graph: ['rect', 600, 70, 170, 90], ask: ['pill', 820, 70, 150, 90], outward: ['rect', 20, 255, 170, 90], rejected: ['rect', 225, 255, 130, 90], loop: ['rect', 380, 255, 170, 90], index: ['rect', 600, 255, 170, 90], worker: ['rect', 820, 255, 150, 90] };
  const EDGES = [['capture', 'gate', 'M190,115 L235,115'], ['gate', 'consolidation', 'M345,115 L380,115', 'accept'], ['consolidation', 'graph', 'M550,115 L600,115'], ['graph', 'ask', 'M770,115 L820,115'], ['gate', 'rejected', 'M290,170 L290,255', 'reject'], ['consolidation', 'loop', 'M465,160 L465,255', 'loops'], ['graph', 'index', 'M685,160 L685,255', 'index'], ['outward', 'rejected', 'M190,300 L225,300', 'asks'], ['loop', 'index', 'M550,300 L600,300'], ['index', 'worker', 'M770,300 L820,300']];
  const edgeEls = []; const cmpEls = {}; const cmpVals = {};
  function buildBoard() {
    const svg = sv('svg', { class: 'kb-board', viewBox: '0 0 1000 380', role: 'img', 'aria-label': 'Circuit board of how data moves through the brain' });
    svg.append(sv('rect', { class: 'lane', x: 10, y: 8, width: 980, height: 34, rx: 6 }), sv('rect', { class: 'lane', x: 10, y: 205, width: 980, height: 34, rx: 6 }));
    for (const [x, y, t] of [[20, 30, 'INGEST'], [215, 30, 'VALIDATION'], [380, 30, 'STORAGE'], [820, 30, 'RETRIEVAL'], [20, 227, 'OUTWARD'], [380, 227, 'MIND']]) svg.append(sv('text', { class: 'lane-t', x, y, text: t }));
    for (const [a, b, d, label] of EDGES) { const p = sv('path', { class: 'ed', d }); edgeEls.push([a, b, p]); svg.append(p); if (label) { const m = d.match(/M(\d+),(\d+) L(\d+),(\d+)/); const x = (Number(m[1]) + Number(m[3])) / 2, y = (Number(m[2]) + Number(m[4])) / 2; svg.append(sv('text', { class: 'ed-l', x: m[1] === m[3] ? x + 8 : x, y: m[1] === m[3] ? y : y - 8, 'text-anchor': m[1] === m[3] ? 'start' : 'middle', text: label })); } }
    EDGES.forEach(([, , d], i) => { svg.append(sv('circle', { class: 'pt', r: 2.6 }, sv('animateMotion', { dur: (2.6 + (i % 4) * 0.55) + 's', repeatCount: 'indefinite', path: d, begin: (i * 0.37) + 's' }))); });
    for (const [id, c] of Object.entries(COMP)) {
      const g = sv('g', { class: 'cmp', tabindex: '0', role: 'button', 'aria-label': STAGES[id].t, 'data-id': id });
      let cx, cy; if (c[0] === 'diamond') { cx = c[1]; cy = c[2]; g.append(sv('path', { d: 'M' + cx + ',' + (cy - 55) + ' L' + (cx + 55) + ',' + cy + ' L' + cx + ',' + (cy + 55) + ' L' + (cx - 55) + ',' + cy + ' Z' })); }
      else { cx = c[1] + c[3] / 2; cy = c[2] + c[4] / 2; g.append(sv('rect', { x: c[1], y: c[2], width: c[3], height: c[4], rx: c[0] === 'pill' ? 40 : 10 })); }
      const a = sv('text', { class: 'a', x: cx, y: cy - 4, text: STAGES[id].t }); const b = sv('text', { class: 'b', x: cx, y: cy + 18, text: '…' }); g.append(a, b); cmpEls[id] = g; cmpVals[id] = b;
      g.addEventListener('click', () => openDrawer(id)); g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrawer(id); } });
      svg.append(g);
    }
    R.sec.circuit.replaceChildren(el('div', { class: 'kb-scroll' }, svg), el('div', { class: 'kb-legend', text: 'Faint dots are ambient flow. A bright moving dash is a real event on its path. A lit outline means that stage just changed.' }));
  }
  function counts() { const m = D.m, d = m.documentation, s = m.msp, o = D.out; const pr = D.pr.processes || []; return {
    capture: (s.openQuestions + m.activity.dumpsIngested) + ' waiting', gate: d.draftDocs + ' drafts', consolidation: d.revisions + ' revisions', graph: (D.v2 ? D.v2.things : D.graph.nodeCount) + ' things', ask: 'side panel', outward: o ? (o.recentChecksCount ? o.recentChecksCount + ' checks' : 'idle, advisory') : 'unknown',
    rejected: (s.stale + s.missingInfo) + ' to fix', loop: beat != null ? 'beat ' + beat : 'awake', index: d.documents + ' docs', worker: (pr.find((p) => p.id === 'watchdog') || {}).recentRestarts + ' restarts' }; }
  const lastCounts = {};
  function paintBoard() { const c = counts(); const changed = []; for (const [id, t] of Object.entries(c)) { setText(cmpVals[id], t); if (lastCounts[id] != null && lastCounts[id] !== t) changed.push(id); lastCounts[id] = t; } if (changed.length) hot(changed); paintStrip(c); }
  const hotTimers = {};
  function hot(ids) { for (const id of ids) { const n = cmpEls[id]; if (n) { n.classList.add('hot'); clearTimeout(hotTimers[id]); hotTimers[id] = setTimeout(() => n.classList.remove('hot'), 3000); } stripEls[id] && (stripEls[id].btn.classList.add('hot'), clearTimeout(hotTimers['s' + id]), hotTimers['s' + id] = setTimeout(() => stripEls[id].btn.classList.remove('hot'), 3000)); }
    for (const [a, b, p] of edgeEls) if (ids.includes(a) || ids.includes(b)) { p.classList.add('hot'); clearTimeout(hotTimers[a + b]); hotTimers[a + b] = setTimeout(() => p.classList.remove('hot'), 3000); } }

  /* ---------- flow strip ---------- */
  const stripEls = {}; const STRIP = ['capture', 'gate', 'consolidation', 'graph', 'ask'];
  function buildFlowStrip() { const row = el('div', { class: 'kb-strip' }); STRIP.forEach((id, i) => { const b = el('b', { text: STAGES[id].t }); const s = el('span', { text: '…' }); const btn = el('button', { type: 'button', class: 'kb-stage', onclick: () => openDrawer(id) }, el('div', { class: 'c' }, el('i')), b, s); stripEls[id] = { btn, s }; row.append(btn); if (i < STRIP.length - 1) row.append(el('div', { class: 'kb-arrow' })); }); R.sec.flowview.replaceChildren(row, el('div', { class: 'kb-legend', text: 'The circuit above is the structure; this strip is the traffic on it. A lit ring means that stage count really changed or an event just touched it. Click a stage for its detail.' })); }
  function paintStrip(c) { for (const id of STRIP) if (stripEls[id]) setText(stripEls[id].s, c[id]); }

  /* ---------- drawer ---------- */
  const drawer = document.getElementById('kb-drawer'); let drawerId = null;
  function openDrawer(id) {
    drawerId = id; const s = STAGES[id]; for (const [k, n] of Object.entries(cmpEls)) n.classList.toggle('sel', k === id);
    const evList = el('div', { class: 'kb-feedl' });
    const renderEvs = (items) => {
      if (!items.length) return evList.replaceChildren(el('p', { class: 'dx-muted', text: 'No events for this stage in the window.' }));
      evList.replaceChildren(...items.map((e) => el('div', {}, el('span', { class: 'ty ty-' + tyc(e.stream || (e.kind || '').split('.')[0]), text: e.stream || e.kind || id }), el('time', { text: ago(e.at) }), el('span', { text: e.summary || e.action || e.kind }))));
    };
    const fallbackEv = (D.feed.entries || []).filter((e) => !s.streams.length || s.streams.includes(e.stream)).slice(0, 10);
    renderEvs(fallbackEv);
    api('/api/kb/stage/' + encodeURIComponent(id) + '/events?limit=10').then((r) => { if (drawerId === id && r && Array.isArray(r.events) && r.events.length) renderEvs(r.events); }).catch(() => {});
    drawer.replaceChildren(el('div', { class: 'kb-line' }, el('h2', { text: s.t }), el('span', { class: 'kb-spacer' }), el('button', { type: 'button', class: 'dx-btn dx-ghost', text: 'Close', onclick: closeDrawer })),
      el('p', { text: s.does }), el('p', { class: 'dx-muted', text: 'In: ' + s.inn }), el('p', { class: 'dx-muted', text: 'Out: ' + s.out }), el('p', {}, el('strong', { text: 'Now: ' }), lastCounts[id] || ''),
      el('h3', { text: 'Last events' }), evList,
      s.link ? el('p', {}, el('a', { class: 'dx-btn', href: s.link[0], text: s.link[1] })) : null);
    drawer.hidden = false; drawer.querySelector('button').focus();
  }
  function closeDrawer() { drawer.hidden = true; drawerId = null; Object.values(cmpEls).forEach((n) => n.classList.remove('sel')); }
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.hidden) closeDrawer(); });
  const tyc = (s) => ['doc-core', 'msp', 'dump', 'screen-hands'].includes(s) ? s : 'other';

  /* ---------- walkthrough, loop ---------- */
  const WALK = [['capture', 'A note, a dump or a question lands in the inbox. It is timestamped and left untouched.'], ['gate', 'The write gate checks it: specific enough, source attached, no secrets or private data.'], ['gate', 'It is accepted as a draft, or sent back with the reason written down.'], ['consolidation', 'Consolidation files it and keeps a revision, so the old version stays readable.'], ['graph', 'The graph gets one node per thing, with the new record inside its client.'], ['index', 'The search index picks the record up so Ask can find it.'], ['ask', 'A question is answered from documents, records and notes, and the answer names its sources.'], ['loop', 'Between answers the loop reads, flags what is stale and turns gaps into questions.']];
  let walkI = 0;
  function walk(i) { walkI = (i + WALK.length) % WALK.length; hot([WALK[walkI][0]]); R.sec.flow.replaceChildren(el('p', {}, el('strong', { text: 'Step ' + (walkI + 1) + ' of ' + WALK.length + ': ' }), WALK[walkI][1]), el('div', { class: 'kb-edit' }, el('button', { type: 'button', class: 'dx-btn', text: 'Back', onclick: () => walk(walkI - 1) }), el('span', { class: 'dx-muted', text: 'Step ' + (walkI + 1) + ' of ' + WALK.length }), el('button', { type: 'button', class: 'dx-btn', text: 'Next', onclick: () => walk(walkI + 1) }))); }
  const PHASES = ['Reading', 'Flagging', 'Traversing', 'Updating'];
  function buildLoop() { R.sec.loop.replaceChildren(el('div', { class: 'kb-phases', id: 'kb-phases' }), el('div', { class: 'dx-muted', id: 'kb-loopm' })); }
  function paintLoop() { const cur = (beat || 0) % PHASES.length; const p = document.getElementById('kb-phases'); p.replaceChildren(...PHASES.map((t, i) => el('span', { class: 'kb-chip' + (i === cur ? ' on' : ''), text: t }))); setText(document.getElementById('kb-loopm'), (beat != null ? 'beat ' + beat + ' · ' : '') + 'data ' + Math.round((Date.now() - lastEvt) / 1000) + 's old'); }

  /* ---------- sections ---------- */
  const line = (...k) => el('div', { class: 'kb-line' }, ...k);
  function paintSections() {
    const m = D.m, d = m.documentation, s = m.msp, E = D.feed.entries || [];
    const feedBox = R.sec.feed.querySelector('.kb-feedl'); const keep = feedBox ? feedBox.scrollTop : 0;
    const f20 = el('div', { class: 'kb-feedl' }, E.slice(0, 20).map((e) => el('div', {}, el('span', { class: 'ty ty-' + tyc(e.stream), text: e.stream }), el('time', { text: new Date(e.at).toLocaleTimeString() }), el('span', { text: e.summary || e.action })))); R.sec.feed.replaceChildren(f20); f20.scrollTop = keep;
    paintLoop();
    const life = [['Arrive', 'A note, dump or proposal lands in the inbox.', 'Timestamped and queued, untouched.', 'A waiting item.', (s.openQuestions + m.activity.dumpsIngested) + ' waiting'], ['Validate', 'The queued item with its source.', 'The gate checks specificity, source and private data.', 'Accepted, or sent back with a reason.', d.draftDocs + ' drafts awaiting review'], ['Merge or supersede', 'Accepted items.', 'Resolves the client, files the record, keeps a revision.', 'Records placed inside their client.', d.revisions + ' revisions kept'], ['Graph placement', 'Filed records and their relations.', 'One node per thing with every record inside it.', 'Nodes the portal draws and Ask cites.', D.graph.nodeCount + ' things on the graph'], ['Indexing', 'Document text.', 'Makes documents findable for Ask.', 'Searchable records.', d.documents + ' documents indexed'], ['Retrieval', 'A question from a person.', 'Finds matches in documents, records and notes.', 'An answer that cites what it used.', 'Ask answers on demand'], ['Enhancement', 'Records that are stale or incomplete.', 'The loop turns gaps into questions.', 'Sharper records.', s.openQuestions + ' open questions'], ['Restructure', 'A newer version of the same record.', 'The old version is superseded, never deleted.', 'One current record with history kept.', d.revisions - d.documents + ' superseded and kept']];
    R.sec.lifecycle.replaceChildren(el('div', { class: 'kb-cards8' }, life.map(([t, i, dd, o, n]) => el('div', {}, el('h3', { text: t }), el('p', {}, el('em', { text: 'IN' }), i), el('p', {}, el('em', { text: 'DOES' }), dd), el('p', {}, el('em', { text: 'OUT' }), o), el('strong', { text: n })))));
    const dt = D.docTotals; const ver = dt.verified || 0, rev = dt.reviewed || 0, sta = dt.stale || 0, dra = dt.draft || 0; const tot = Math.max(1, ver + rev + sta + dra);
    const C = 2 * Math.PI * 34; const arcs = []; let off = 0; for (const [v, col] of [[ver, '#3ddc97'], [rev, '#45d6e6'], [dra, '#9a86ff'], [sta, '#ffb84d']]) { const len = (v / tot) * C; const c = sv('circle', { class: 'arc', cx: 46, cy: 46, r: 34, fill: 'none', stroke: col, 'stroke-width': 11, 'stroke-dasharray': len + ' ' + (C - len), 'stroke-dashoffset': -off, transform: 'rotate(-90 46 46)' }); arcs.push(c); off += len; }
    const bt = D.v2 ? D.v2.byType : {}; const rows = Object.entries(bt).sort((a, b) => b[1] - a[1]).slice(0, 8); const mxT = Math.max(1, ...rows.map((r) => r[1]));
    R.sec.facts.replaceChildren(el('div', { class: 'kb-donutrow' }, sv('svg', { class: 'kb-donut', width: 104, height: 104, viewBox: '0 0 92 92', role: 'img', 'aria-label': 'Documents by state' }, sv('circle', { cx: 46, cy: 46, r: 34, fill: 'none', stroke: 'rgba(255,255,255,.06)', 'stroke-width': 11 }), ...arcs, sv('text', { x: 46, y: 52, text: nf.format(dt.all != null ? dt.all : d.documents) })), el('div', { class: 'kb-keys' }, ...[['Verified', ver, '#3ddc97'], ['Reviewed', rev, '#45d6e6'], ['Draft', dra, '#9a86ff'], ['Stale', sta, '#ffb84d']].map(([t, v, c]) => el('div', {}, el('i', { class: 'sw', 'data-c': c }), t + ' ', el('strong', { text: v })))), el('div', { class: 'dx-muted kb-tiny', text: 'vault pointers ' + d.passwords + ' · configs ' + d.configurations + ' · clients ' + d.organizations })),
      rows.length ? el('div', { class: 'kb-types' }, ...rows.map(([k, v]) => el('div', { class: 'kb-act' }, el('span', { text: k }), bar((v / mxT) * 100), el('strong', { text: nf.format(v) })))) : el('p', { class: 'dx-muted', text: 'Type breakdown needs /api/v2/counts.' }));
    // verification (D10)
    const vp = ver / tot * 100; const dr = D.drafts.slice(0, 5);
    renderVerify(D, ver, dt, d, vp);
    // growth
    R.sec.growth.replaceChildren(chart(D.g.points || [], D.g.totalEvents), el('div', { class: 'dx-muted', text: nf.format(D.g.totalEvents || 0) + ' events in range (client updates, dumps, document revisions). Source: backend event log.' }));
    // findings (filter null cleanly so DOM replaceChildren never renders literal "null")
    const qs = D.q.questions || [];
    const findingItems = [
      line(el('strong', { text: D.q.questionCount + ' open questions' }), el('span', { class: 'dx-muted', text: ' · ' + s.stale + ' stale · ' + s.missingInfo + ' missing information' })),
      ...qs.map((x) => { const inp = el('input', { type: 'text', placeholder: 'Your answer (synthetic data only)' }); return el('div', { class: 'kb-q' }, el('strong', { text: x.label }), ' ', pill(x.status === 'stale' ? 'stale' : 'missing', x.status), el('p', { text: x.question }), el('div', { class: 'kb-edit' }, inp, el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Answer', onclick: async () => { if (!inp.value.trim()) return; try { await api('/api/msp/answer', { method: 'POST', body: { questionId: x.questionId, clientId: x.clientId, field: x.field, answer: inp.value.trim() } }); toast('Answered ' + x.label); await refresh(); } catch (e) { inp.value = ''; inp.placeholder = 'Could not save: ' + e.message; } } }))); })
    ];
    if (!qs.length) findingItems.push(el('p', { class: 'dx-muted', text: 'Nothing is waiting for an answer.' }));
    R.sec.findings.replaceChildren(...findingItems);
    // changes
    const cl = D.cl.entries || []; const byA = {}; cl.forEach((c) => { byA[c.action] = (byA[c.action] || 0) + 1; });
    R.sec.changes.replaceChildren(line(el('span', { text: 'Latest changelog entries: ' + D.cl.total }), ...Object.entries(byA).map(([k, v]) => el('span', { class: 'kb-chip', text: k + ' ' + v }))), line(el('span', { text: 'Revisions kept ' + d.revisions + ' · retired versions stay readable.' })), el('div', { class: 'kb-feedl' }, cl.slice(0, 12).map((c) => el('div', {}, el('span', { class: 'ty', text: c.action }), el('time', { text: ago(c.at) }), el('span', { text: [c.dumpId, c.clientId, (c.linkedClients || []).join(', ')].filter(Boolean).join(' · ') })))));
    // system (with v2 event-store health, Box Tailnet bridge, and local TOTP vault metadata)
    const sysBox = R.sec.system; const pr = D.pr.processes || [];
    if (!sysBox.dataset.mounted) { sysBox.dataset.mounted = '1'; sysBox.replaceChildren(el('div', { id: 'kb-sysinfo' })); mountProc(); }
    const v2h = D.v2h; const box = D.box; const totp = D.totp;
    document.getElementById('kb-sysinfo').replaceChildren(
      line(el('span', { text: 'Backend commit ' + (D.h.commit || 'unknown') + ' · up ' + Math.round(D.h.uptimeSeconds / 60) + ' min · writes ' + D.h.writeAuth + ' · ' + D.h.datasetRecordCount + ' records · state ' + D.h.stateStatus })),
      v2h ? line(pill(v2h.count_drift ? 'stale' : 'fresh', 'v2 store: ' + (v2h.count_drift ? 'drift' : 'synced')), el('span', { class: 'dx-muted', text: 'seq ' + v2h.last_seq + ' · ' + v2h.open_asks + ' asks · ' + v2h.open_heals + ' heals · ' + v2h.stale_fields + ' stale fields' })) : null,
      box ? line(pill(box.configured && box.reachable ? 'fresh' : 'stale', 'Box bridge: ' + (box.configured ? (box.reachable ? 'connected' : 'offline') : 'local only')), el('span', { class: 'dx-muted', text: 'TOTP local vault: ' + (totp ? totp.count + ' entries (local only)' : 'unavailable') })) : null,
      el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Process', 'Status', 'Detail'].map((t) => el('th', { text: t })))), el('tbody', {}, pr.map((p) => el('tr', {}, el('td', { text: p.label }), el('td', {}, pill(/running|active/.test(p.status) ? 'fresh' : 'stale', p.status)), el('td', { class: 'dx-muted', text: p.sseClients != null ? p.sseClients + ' live clients' : p.recentRestarts != null ? p.recentRestarts + ' restarts' : '' })))))
    );
    // settings tab (live /api/settings)
    if (R.sec.settings) {
      const cfg = D.cfg && D.cfg.settings ? D.cfg.settings : null;
      if (cfg) {
        const owBtn = el('button', { type: 'button', class: 'dx-btn ' + (cfg.outwardWindowEnabled ? 'dx-primary' : ''), text: 'Outward window: ' + (cfg.outwardWindowEnabled ? 'ON' : 'OFF'), onclick: async (e) => { e.currentTarget.disabled = true; try { await api('/api/settings', { method: 'PATCH', body: { outwardWindowEnabled: !cfg.outwardWindowEnabled } }); toast('Outward window ' + (!cfg.outwardWindowEnabled ? 'enabled' : 'disabled') + '.'); await refresh(); } catch (er) { toast('Could not update setting: ' + er.message); e.currentTarget.disabled = false; } } });
        const sla = cfg.freshnessWindowDays || {};
        R.sec.settings.replaceChildren(
          line(owBtn, pill(cfg.aiEnabled ? 'stale' : 'fresh', 'AI model: ' + (cfg.aiEnabled ? 'ON' : 'OFF (default)'))),
          line(el('span', { text: 'Idle auto-lock: ' + cfg.idleLockMinutes + ' min' })),
          line(el('span', { class: 'dx-muted', text: 'Freshness SLAs: default ' + sla.default + 'd · backup ' + sla.backup + 'd · network ' + sla.network + 'd · compliance ' + sla.compliance + 'd' }))
        );
      } else {
        R.sec.settings.replaceChildren(el('p', { class: 'dx-muted', text: 'Settings endpoint /api/settings unavailable.' }));
      }
    }
    // activity
    const bs = {}, ba = {}; E.forEach((e) => { bs[e.stream] = (bs[e.stream] || 0) + 1; ba[e.action.replace(/_v\d+$/, '')] = (ba[e.action.replace(/_v\d+$/, '')] || 0) + 1; }); const mx = Math.max(1, ...Object.values(bs));
    R.sec.activity.replaceChildren(el('h3', { text: 'By stream' }), ...Object.entries(bs).map(([k, v]) => el('div', { class: 'kb-act' }, el('span', { text: k }), bar((v / mx) * 100), el('strong', { text: v }))), el('h3', { text: 'By action' }), ...Object.entries(ba).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => el('div', { class: 'kb-act' }, el('span', { text: k }), bar((v / Math.max(...Object.values(ba))) * 100), el('strong', { text: v }))));
    // outward (interactive advisory check with strict privacy boundary)
    const o = D.out;
    if (o) {
      const kindSel = el('select', { 'aria-label': 'Advisory kind' }, el('option', { value: 'vulnerability', text: 'vulnerability' }), el('option', { value: 'procedure', text: 'procedure' }));
      const qInp = el('input', { type: 'text', placeholder: 'Generic tool or procedure check (e.g. firewall SSL-VPN)' });
      const resBox = el('div', { class: 'dx-muted kb-tiny' });
      const runBtn = el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Run check', onclick: async () => {
        if (!qInp.value.trim()) return;
        runBtn.disabled = true;
        try {
          const r = await api('/api/outward/check', { method: 'POST', body: { kind: kindSel.value, query: qInp.value.trim() } });
          hot(['outward']);
          resBox.textContent = r.matchCount ? 'Matched ' + r.matchCount + ': ' + r.matches.map((x) => x.topic + ' (' + x.severity + ')').join('; ') : 'No advisory matches for "' + r.query + '".';
          toast('Outward check complete (' + r.matchCount + ' match).');
          await refresh();
        } catch (er) {
          hot(['rejected']);
          resBox.textContent = 'Blocked (' + (er.status || 'err') + '): ' + er.message;
          toast('Outward check blocked: ' + er.message);
        } finally { runBtn.disabled = false; }
      } });
      R.sec.window.replaceChildren(
        line(pill(o.recentChecksCount ? 'fresh' : 'stale', 'State: idle, advisory, local only'), el('span', { text: ' ' + o.recentChecksCount + ' checks recorded' })),
        line(el('span', { text: 'Allowed: ' + o.allowedKinds.join(', ') + '.' })),
        line(el('span', { class: 'dx-muted', text: 'Never sent out: ' + o.blockedCategories.join(', ') + '.' })),
        el('div', { class: 'kb-edit' }, kindSel, qInp, runBtn),
        resBox
      );
    } else {
      R.sec.window.replaceChildren(el('p', { class: 'dx-muted', text: 'The outward window did not answer.' }));
    }
    // GPU training lane (live from /api/training/status)
    const tr = D.tr;
    if (tr && R.sec.training) {
      const capPct = Math.min(100, Math.round((tr.quota.usedWeeklyGpuMinutes / Math.max(1, tr.caps.maxWeeklyGpuMinutes)) * 100));
      const rbBtn = tr.adapter.rollbackAvailable ? el('button', { type: 'button', class: 'dx-btn', text: 'Rollback to ' + tr.adapter.previousTag, onclick: async (e) => { e.currentTarget.disabled = true; try { const r = await api('/api/training/rollback', { method: 'POST', body: { reason: 'kb_command_center' } }); toast('Rolled back active adapter to ' + r.activeTag); await refresh(); } catch (er) { toast('Rollback failed: ' + er.message); e.currentTarget.disabled = false; } } }) : null;
      R.sec.training.replaceChildren(
        line(pill('fresh', 'Active: ' + tr.adapter.activeTag), tr.adapter.previousTag ? el('span', { class: 'dx-muted', text: 'Previous: ' + tr.adapter.previousTag }) : null, rbBtn),
        line(el('span', { text: 'Weekly GPU cap: ' + tr.quota.usedWeeklyGpuMinutes + ' / ' + tr.caps.maxWeeklyGpuMinutes + ' min (' + tr.caps.maxWeeklyGpuHours + 'h cap, ' + tr.caps.maxRunHours + 'h max run)' })),
        bar(capPct),
        line(el('span', { class: 'dx-muted', text: 'Refresh trigger: ' + tr.trigger.newFactsSinceLastRun + ' / ' + tr.caps.refreshFactsThreshold + ' new facts · ' + (tr.trigger.triggerReady ? 'READY' : 'waiting') })),
        el('table', { class: 'dx-table' },
          el('thead', {}, el('tr', {}, ...['Chunk', 'Rows (train/sealed)', 'Status'].map((t) => el('th', { text: t })))),
          el('tbody', {}, (tr.chunks || []).map((c) => el('tr', {}, el('td', { text: c.chunk }), el('td', { text: c.trainRows + ' / ' + c.sealedRows }), el('td', {}, pill(c.verified ? 'fresh' : 'stale', c.verified ? 'SHA-256 verified' : 'unverified'))))))
      );
    } else if (R.sec.training) {
      R.sec.training.replaceChildren(el('p', { class: 'dx-muted', text: 'Training lane endpoint /api/training/status unavailable.' }));
    }
    // build (live from /api/kb/build with fallback)
    const bld = D.bld;
    if (bld && Array.isArray(bld.phases) && bld.phases.length) {
      R.sec.build.replaceChildren(
        line(el('span', { text: 'Backend commit ' + (D.h.commit || '?') + ' · ' + bld.summary.pct + '% complete (' + bld.summary.done + '/' + bld.summary.total + ') · Next: ' + bld.summary.next })),
        bar(bld.summary.pct),
        ...bld.phases.map((p) => line(pill(p.status === 'done' ? 'fresh' : p.status === 'running' ? 'stale' : 'missing', p.status), el('span', { text: p.name + ' (' + p.completedItems + '/' + p.totalItems + ', gate: ' + p.gate + ')' })))
      );
    } else {
      const ph = [['Local backend and portal', 'done'], ['Documentation core with revisions', 'done'], ['One world: documents merged into the brain', 'done'], ['Screen Hands record and learn', 'done'], ['Knowledge Base live board', 'running'], ['AI context and graph service', 'planned'], ['Self-hosted TOTP display', 'planned']];
      R.sec.build.replaceChildren(line(el('span', { text: 'Backend commit ' + (D.h.commit || '?') + ' · ' + d.templates + ' templates · ' + m.screenHands.procedures + ' Hands procedures · ' + d.organizations + ' documented clients' })), ...ph.map(([t, st], i) => line(pill(st === 'done' ? 'fresh' : st === 'running' ? 'stale' : 'missing', st), el('span', { text: 'Phase ' + i + ' · ' + t }))));
    }
    // standing
    R.sec.standing.replaceChildren(line(el('span', { text: 'Client records fresh: ' + m.totals.freshnessPct + '%' })), bar(m.totals.freshnessPct), line(el('span', { text: 'Documents verified: ' + Math.round((ver / Math.max(1, d.documents)) * 100) + '% (' + ver + ' of ' + d.documents + ')' })), bar((ver / Math.max(1, d.documents)) * 100), line(el('span', { class: 'dx-muted', text: s.fresh + ' fresh · ' + s.stale + ' stale · ' + s.missingInfo + ' missing information' })));
    // log (infinite)
    if (!R.sec.log.dataset.mounted) mountLog();
  }
  function chart(points, total) {
    const W = 800, H = 220, P = 34; const svg = sv('svg', { class: 'kb-chart', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Cumulative events per day' });
    if (!points.length) return el('p', { class: 'dx-muted', text: 'No events yet.' });
    if (points.length === 1) { const p = points[0]; const parts = [['Client updates', p.mspUpdates], ['Dumps', p.dumps], ['Document revisions', p.docRevisions]]; const mx = Math.max(1, ...parts.map((x) => x[1])); parts.forEach(([label, v], i) => { const bw = 40 + (v / mx) * (W - 2 * P - 280); svg.append(sv('rect', { x: 200, y: 30 + i * 60, width: bw, height: 26, rx: 5, fill: '#9a86ff', opacity: 0.85 }), sv('text', { x: 190, y: 48 + i * 60, 'text-anchor': 'end', text: label }), sv('text', { x: 208 + bw, y: 48 + i * 60, text: nf.format(v) })); }); return el('div', {}, svg, el('div', { class: 'dx-muted', text: 'One day so far (' + p.date + '). The curve appears once there is more than one day.' })); }
    const maxV = Math.max(1, ...points.map((p) => p.cumulative)); const step = (W - 2 * P) / (points.length - 1); const xy = points.map((p, i) => [P + i * step, H - P - (p.cumulative / maxV) * (H - 2 * P)]);
    svg.append(sv('line', { class: 'ax', x1: P, y1: H - P, x2: W - P, y2: H - P }), sv('line', { class: 'ax', x1: P, y1: P, x2: P, y2: H - P }), sv('path', { class: 'ar', d: 'M' + xy[0][0] + ',' + (H - P) + ' L' + xy.map((q) => q.join(',')).join(' L') + ' L' + xy[xy.length - 1][0] + ',' + (H - P) + ' Z' }), sv('path', { class: 'ln', d: 'M' + xy.map((q) => q.join(',')).join(' L') }));
    xy.forEach((q, i) => { const last = i === xy.length - 1; svg.append(sv('circle', { cx: q[0], cy: q[1], r: last ? 6 : 3.5, fill: '#b9a8ff' })); if (points.length < 16 || i % Math.ceil(points.length / 12) === 0 || last) svg.append(sv('text', { x: q[0], y: H - 10, 'text-anchor': 'middle', text: points[i].date.slice(5) })); if (last) svg.append(sv('text', { x: q[0] - 8, y: q[1] - 10, 'text-anchor': 'end', text: nf.format(points[i].cumulative) })); });
    svg.append(sv('text', { x: P - 4, y: P + 4, 'text-anchor': 'end', text: nf.format(maxV) }), sv('text', { x: P - 4, y: H - P, 'text-anchor': 'end', text: '0' }));
    return svg;
  }
  /* log with infinite scroll */
  function mountLog() {
    R.sec.log.dataset.mounted = '1'; let shown = 0; const box = el('div', { class: 'kb-feedl' }); const sentinel = el('div', { class: 'dx-muted', text: '' }); box.append(sentinel);
    const more = () => { const E = D.feed.entries || []; const next = E.slice(shown, shown + 40); next.forEach((e) => box.insertBefore(el('div', {}, el('time', { text: new Date(e.at).toLocaleTimeString() }), el('span', { class: 'ty ty-' + tyc(e.stream), text: e.stream }), el('span', { text: e.summary || e.action })), sentinel)); shown += next.length; sentinel.textContent = shown >= E.length ? 'End of log · ' + nf.format(D.feed.total) + ' entries' : 'Scroll for more · ' + shown + ' of ' + nf.format(D.feed.total); };
    new IntersectionObserver((en) => { if (en.some((x) => x.isIntersecting)) more(); }, { root: box, rootMargin: '100px' }).observe(sentinel); R.sec.log.append(box); more();
  }

  /* Process graph: data flow of this very setup, status from /api/kb/processes, edited locally (kept in this browser). */
  const FLOW_KEY = 'sb.flow.v1';
  const DEFAULT_FLOW = { nodes: [['user', 'You (browser)', 0], ['portal', 'Portal 4173', 1], ['backend', 'Backend API 3000', 2], ['docs', 'Doc store (clients, revisions)', 3], ['msp', 'MSP records + changelog', 3], ['hands', 'Screen Hands', 3], ['vault', 'Local TOTP vault', 3], ['watch', 'Watchdog', 2]], edges: [['user', 'portal'], ['portal', 'backend'], ['backend', 'docs'], ['backend', 'msp'], ['backend', 'hands'], ['backend', 'vault'], ['watch', 'backend']] };
  const loadFlow = () => { try { const f = JSON.parse(localStorage.getItem(FLOW_KEY)); if (f && Array.isArray(f.nodes) && Array.isArray(f.edges)) return f; } catch { /* default */ } return JSON.parse(JSON.stringify(DEFAULT_FLOW)); };
  const saveFlow = (f) => { try { localStorage.setItem(FLOW_KEY, JSON.stringify(f)); } catch { /* storage blocked */ } };
  async function renderProcess(remount) {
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
    const edit = (fn) => () => { const f = loadFlow(); fn(f); saveFlow(f); remount(); };
    return el('div', {}, el('p', { class: 'dx-muted', text: 'Live data flow. Green box: running now (from the backend). Grey: no live signal. Edit it below: your changes stay in this browser.' }), svg,
      el('div', { class: 'kb-edit' }, name, col, el('button', { type: 'button', class: 'dx-btn', text: 'Add box', onclick: edit((f) => { if (name.value.trim()) f.nodes.push(['n' + Date.now(), name.value.trim(), Number(col.value)]); }) })),
      el('div', { class: 'kb-edit' }, from, ' → ', to, el('button', { type: 'button', class: 'dx-btn', text: 'Add arrow', onclick: edit((f) => { if (from.value !== to.value && !f.edges.some((e) => e[0] === from.value && e[1] === to.value)) f.edges.push([from.value, to.value]); }) }), el('button', { type: 'button', class: 'dx-btn', text: 'Remove arrow', onclick: edit((f) => { f.edges = f.edges.filter((e) => !(e[0] === from.value && e[1] === to.value)); }) }), el('button', { type: 'button', class: 'dx-btn', text: 'Remove selected box', onclick: edit((f) => { f.nodes = f.nodes.filter((n) => n[0] !== from.value); f.edges = f.edges.filter((e) => e[0] !== from.value && e[1] !== from.value); }) }), el('button', { type: 'button', class: 'dx-btn dx-ghost', text: 'Reset to default', onclick: edit((f) => { const d = JSON.parse(JSON.stringify(DEFAULT_FLOW)); f.nodes = d.nodes; f.edges = d.edges; }) })));
  }


  function mountProc() { const host = R.sec.procmap; const remount = async () => { try { host.replaceChildren(await renderProcess(remount)); } catch { /* offline handled elsewhere */ } }; remount(); }

  /* ---------- live ---------- */
  let timer = null;
  async function refresh() { try { await load(); } catch (e) { streamState = 'down'; chip(); if (!D) main.replaceChildren(el('div', { class: 'dx-note err', text: e.offline ? 'The backend is not answering. Start it with npm run dev:all. Nothing is shown from a stored copy.' : 'Error: ' + e.message })); return; }
    if (!R.tiles || !R.tiles.isConnected) skeleton();
    paintTiles();
    paintBoard(); paintSections(); if (drawerId) openDrawer(drawerId); lastEvt = Date.now(); chip(); }
  function paintTiles() {
    const T = tiles();
    if (!tileRefs || tileRefs.length !== T.length) { tileRefs = T.map(([label, , , , c]) => { const b = el('b', { 'aria-live': 'off' }); const u = el('span', { class: 'u' }); const note = el('div', { class: 'note' }); const sp = el('div', { class: 'sp-host' }); const n = el('div', { class: 'kb-tile kb-' + c }, el('small', { text: label }), el('div', { class: 'big' }, b, u), note, sp); R.tiles.append(n); n.style.setProperty('--i', String(R.tiles.children.length)); return { b, u, note, sp, n }; }); }
    T.forEach(([, val, note, s, , unit], i) => { const r = tileRefs[i]; const prev = r.b.dataset.v; if (typeof val === 'number') countUp(r.b, val); else r.b.textContent = val; if (prev != null && String(prev) !== String(val) && typeof val === 'number') { r.n.classList.add('flash'); setTimeout(() => r.n.classList.remove('flash'), 1400); } r.u.textContent = unit || ''; setText(r.note, note); r.sp.replaceChildren(spark(s)); });
    const v = D.v2; R.src.textContent = v ? 'Single counter: /api/v2/counts · as of ' + new Date(v.as_of).toLocaleString() + ' · seq ' + v.last_seq : 'Counter /api/v2/counts not reachable: showing the loaded graph';
  }
  function stream() {
    let es; try { es = new EventSource(BASE + '/api/stream'); } catch { streamState = 'down'; return; }
    es.onopen = () => { streamState = 'open'; chip(); };
    es.onerror = () => { streamState = es.readyState === 2 ? 'down' : 'connecting'; chip(); };
    const onEvt = (ev) => { lastEvt = Date.now(); streamState = 'open'; let d = {}; try { d = JSON.parse(ev.data); } catch { /* ignore */ } const b = d.beat != null ? d.beat : (d.state && d.state.beat); if (b != null) beat = b; if (ev.type === 'kb' && d.stage) { hot([d.stage]); clearTimeout(timer); timer = setTimeout(refresh, 900); } else if (ev.type === 'beat') hot(['loop']); else if (ev.type !== 'ping' && ev.type !== 'state') { hot(/doc|org|password|config/i.test(ev.data || '') ? ['capture', 'gate', 'consolidation', 'graph', 'index'] : ['capture', 'gate', 'graph']); clearTimeout(timer); timer = setTimeout(refresh, 1200); } chip(); if (D) paintLoop(); };
    for (const n of ['state', 'beat', 'graph', 'kb', 'core.pulse', 'doorbell', 'message']) es.addEventListener(n, onEvt);
    // The v2 event store: every appended event refreshes the counter and the cards within about a second.
    try { const e2 = new EventSource(BASE + '/api/v2/stream'); e2.addEventListener('event', () => { lastEvt = Date.now(); hot(['capture', 'graph']); clearTimeout(timer); timer = setTimeout(refresh, 800); }); } catch { /* v2 stream not available */ }
  }
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  refresh().then(() => { stream(); const h = location.hash.slice(1); const t = h && document.getElementById(h); if (t) { if (t.tagName === 'DETAILS') t.open = true; t.scrollIntoView(); } });
})();
