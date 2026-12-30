/* Knowledge Base live board. One long scroll: tiles, section chips, circuit board, data-flow strip and 14 sections.
 * Data: /api/kb/*, /api/msp/*, /api/doc/*, /api/outward/status, /api/stream (SSE). Synthetic backend only; nothing reads knowledge-base.json. */
(() => {
  'use strict';
  const BASE = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  const NS = 'http://www.w3.org/2000/svg';
  const main = document.getElementById('dx-main');
  const nf = new Intl.NumberFormat();
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v); } for (const kid of kids.flat()) if (kid != null && kid !== false) n.append(kid); return n; };
  const sv = (tag, attrs, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'text') n.textContent = v; else n.setAttribute(k, String(v)); } for (const kid of kids.flat()) if (kid) n.append(kid); return n; };
  const pill = (cls, text) => el('span', { class: 'pill ' + cls, text });
  async function api(path, opts = {}) {
    let r; try { r = await fetch(BASE + path, { cache: 'no-store', method: opts.method || 'GET', headers: opts.body ? { 'content-type': 'application/json' } : undefined, body: opts.body ? JSON.stringify(opts.body) : undefined }); } catch { const e = new Error('offline'); e.offline = true; throw e; }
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
    const [m, g, graph, pr, q, cl, out, h, feed] = await Promise.all([api('/api/kb/metrics'), api('/api/kb/growth?days=' + rangeDays), api('/api/doc/graph'), api('/api/kb/processes'), api('/api/msp/questions'), api('/api/msp/changelog'), api('/api/outward/status').catch(() => null), api('/api/msp/health'), api('/api/kb/feed?limit=200')]);
    D = { m, g, graph, pr, q, cl, out, h, feed };
  }
  const series = (streams) => { const beats = (D.g.beats || []); let n = 0; const s = beats.map((b) => { if (!streams || streams.includes(b.stream)) n += 1; return n; }); return s.length ? s : [0]; };
  const spark = (vals) => { const W = 120, H = 34, mx = Math.max(1, ...vals), mn = Math.min(...vals); const pts = vals.map((v, i) => [vals.length > 1 ? (i / (vals.length - 1)) * W : W, H - 3 - ((v - mn) / Math.max(1, mx - mn)) * (H - 6)]); const d = pts.map((p) => p.join(',')).join(' L'); return sv('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, sv('path', { class: 'sa', d: 'M0,' + H + ' L' + d + ' L' + W + ',' + H + ' Z' }), sv('path', { class: 'sp', d: 'M' + d })); };
  const tiles = () => { const m = D.m, d = m.documentation, s = m.msp; const rel = D.graph.edgeCount; return [
    ['Entities', m.totals.entities, 'clients, documents, records', series(), 'c1'], ['Documents', d.documents, d.verifiedDocs + ' verified · ' + d.draftDocs + ' draft', series(['doc-core']), 'c2'], ['Things on the graph', D.graph.nodeCount, 'nodes on the loaded graph', series(['doc-core', 'msp']), 'c3'],
    ['Relations', rel, 'edges on the loaded graph', series(['doc-core']), 'c4'], ['In the inbox now', s.openQuestions + m.activity.dumpsIngested, s.openQuestions + ' questions · ' + m.activity.dumpsIngested + ' dumps', series(['dump', 'msp']), 'c5'],
    ['Revisions kept', d.revisions, 'every change keeps a version', series(['doc-core']), 'c6'], ['Hands procedures', m.screenHands.procedures, m.screenHands.auditEntries + ' audit entries', series(['screen-hands']), 'c7'], ['Freshness', m.totals.freshnessPct + '%', s.fresh + ' fresh · ' + s.stale + ' stale of ' + s.total, series(['msp']), 'c8']]; };

  /* ---------- chrome ---------- */
  const modeEl = document.getElementById('dx-mode');
  function chip() { const age = Math.round((Date.now() - lastEvt) / 1000); const ok = streamState === 'open'; modeEl.textContent = (ok ? 'LIVE' : streamState === 'down' ? 'BOX OFFLINE' : 'RECONNECTING') + (beat != null ? ' · beat ' + beat : '') + ' · data ' + age + 's old'; modeEl.className = 'dx-badge ' + (ok ? 'on' : 'off'); }
  setInterval(chip, 1000);
  document.getElementById('kb-docs').addEventListener('click', (e) => { const on = document.body.classList.toggle('show-docs'); e.currentTarget.setAttribute('aria-pressed', String(on)); e.currentTarget.textContent = on ? 'Hide docs' : 'Show docs'; });

  /* ---------- skeleton ---------- */
  const R = {}; // refs
  function skeleton() {
    R.tiles = el('div', { class: 'kb-tiles' });
    const rangeBtns = [['3 weeks', 21], ['3 months', 90], ['All', 3650]].map(([t, d]) => el('button', { type: 'button', class: 'kb-chip' + (rangeDays === d ? ' on' : ''), 'data-d': d, text: t, onclick: () => { rangeDays = d; main.querySelectorAll('.kb-range .kb-chip').forEach((b) => b.classList.toggle('on', Number(b.dataset.d) === d)); refresh(); } }));
    const nav = el('nav', { class: 'kb-nav', 'aria-label': 'Sections' }, SECTIONS.map(([id, label, c]) => el('button', { type: 'button', class: 'kb-chip ' + c, 'data-s': id, onclick: () => { const t = document.getElementById('kb-sec-' + id); if (t) { if (t.tagName === 'DETAILS') t.open = true; t.scrollIntoView({ behavior: 'smooth', block: 'start' }); } } }, el('i', { class: 'kb-dot' }), label)));
    R.sec = {};
    const opened = store.get('sb.kb.open', {});
    const card = (id, title, sub, docsNote, acc = true) => { const body = el('div', { class: 'kb-body' }); const note = el('p', { class: 'kb-docs-note', text: docsNote }); R.sec[id] = body;
      if (!acc) return el('section', { class: 'kb-card', id: 'kb-sec-' + id }, el('h2', { text: title }), el('div', { class: 'kb-sub', text: sub }), note, body);
      const d = el('details', { class: 'kb-card', id: 'kb-sec-' + id }, el('summary', {}, title), el('div', { class: 'kb-sub', text: sub }), note, body); d.open = true; d.addEventListener('toggle', () => { const o = store.get('sb.kb.open', {}); o[id] = d.open; store.set('sb.kb.open', o); }); return d; };
    const d = (id) => SECTIONS.find((s) => s[0] === id)[1];
    main.replaceChildren(
      el('div', { class: 'kb-h' }, el('i', { class: 'kb-dot' }), 'How the brain works, right now'), R.tiles,
      el('div', { class: 'kb-range' }, 'History range', rangeBtns), nav,
      card('circuit', d('circuit'), 'The structure: where data enters, is checked, is filed and is quoted back. Click any component.', 'Rounded ends are where data enters or leaves. The diamond is a decision. A moving dash is a real event travelling its path, and a lit outline means that stage just changed.', false),
      card('flowview', 'Data Flow, Live', 'The traffic on that circuit: five stages in a row.', 'A lit ring means the stage count really changed or an event touched it just now. When nothing happens this strip is quiet.', false),
      card('flow', d('flow'), 'Every note takes the journey a letter takes through a good post office: received, checked, filed, shelved, then quoted back to you.', 'Step through the journey one stage at a time. The matching stage lights up on the board.'),
      card('feed', d('feed'), 'The 20 latest events, newest first, live.', 'Each row is one real write: who did it (the stream), when, and what changed.'),
      card('loop', d('loop'), 'Between answers the brain does housekeeping rounds.', 'The highlighted phase is the one the loop is in right now.'),
      card('lifecycle', d('lifecycle'), 'Follow one fact on its whole journey. Every stage has a real count.', 'Each card says what comes in, what the stage does and what leaves, with the live count at the bottom.'),
      card('facts', d('facts'), 'The whole library, counted once.', 'Totals, relation kinds, documents by state and where relations come from.'),
      card('growth', d('growth'), 'How the brain grew over the chosen history range.', 'Cumulative events over time. With one day of data it shows what that day is made of.'),
      card('findings', d('findings'), 'What the brain is still chewing on, or waiting to be told. Answer questions here.', 'Answering a question marks the record fresh and writes to the changelog. Use synthetic text only.'),
      card('changes', d('changes'), 'Stored facts are never deleted. They retire like old editions to the back room.', 'The latest writes and what each action was.'),
      card('system', d('system'), 'Under the floorboards: engine room gauges read from the machines, nothing estimated.', 'Backend health, the processes that run it, and an editable map of how the parts connect.'),
      card('activity', d('activity'), 'Where the writes are coming from.', 'Counts of events by stream and by action over the log window.'),
      card('window', d('window'), 'One guarded window to the public web. Facts may come in, personal context never goes out.', 'Only procedures and vulnerabilities may be checked, and never passwords, secrets, emails, names or client data.'),
      card('log', d('log'), 'The ship\u2019s log, newest first, written only when something actually happened.', 'Keeps loading as you scroll.'),
      card('build', d('build'), 'The workshop board: what is built, what is on the bench, what is still on the drawing board.', 'Phases with their status.'),
      card('standing', d('standing'), 'How fresh and how complete the brain is overall.', 'Freshness of client records and how many documents a person has verified.'));
    main.querySelectorAll('.kb-card').forEach((c, i) => c.style.setProperty('--i', String(i)));
    // current-section highlight
    const secEls = SECTIONS.map(([id]) => document.getElementById('kb-sec-' + id));
    const onScroll = () => { let cur = SECTIONS[0][0]; for (const [i, e] of secEls.entries()) if (e && e.getBoundingClientRect().top < 170) cur = SECTIONS[i][0]; nav.querySelectorAll('.kb-chip').forEach((b) => b.classList.toggle('cur', b.dataset.s === cur)); };
    window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
    buildBoard(); buildFlowStrip();
    walk(0); buildLoop();
  }

  /* ---------- circuit board ---------- */
  const COMP = { capture: ['pill', 20, 70, 170, 90], gate: ['diamond', 290, 115], consolidation: ['rect', 380, 70, 170, 90], graph: ['rect', 600, 70, 170, 90], ask: ['pill', 820, 70, 150, 90], outward: ['rect', 20, 255, 170, 90], rejected: ['rect', 225, 255, 130, 90], loop: ['rect', 380, 255, 170, 90], index: ['rect', 600, 255, 170, 90], worker: ['rect', 820, 255, 150, 90] };
  const EDGES = [['capture', 'gate', 'M190,115 L235,115'], ['gate', 'consolidation', 'M345,115 L380,115', 'accept'], ['consolidation', 'graph', 'M550,115 L600,115'], ['graph', 'ask', 'M770,115 L820,115'], ['gate', 'rejected', 'M290,170 L290,255', 'reject'], ['consolidation', 'loop', 'M465,160 L465,255', 'loops'], ['graph', 'index', 'M685,160 L685,255', 'index'], ['outward', 'rejected', 'M190,300 L225,300', 'asks'], ['loop', 'index', 'M550,300 L600,300'], ['index', 'worker', 'M770,300 L820,300']];
  const edgeEls = []; const cmpEls = {}; const cmpVals = {};
  function buildBoard() {
    const svg = sv('svg', { class: 'kb-board', viewBox: '0 0 1000 380', role: 'img', 'aria-label': 'Circuit board of how data moves through the brain' });
    svg.append(sv('rect', { class: 'lane', x: 10, y: 8, width: 980, height: 34, rx: 6 }), sv('rect', { class: 'lane', x: 10, y: 205, width: 980, height: 34, rx: 6 }));
    for (const [x, y, t] of [[20, 30, 'INGEST'], [215, 30, 'VALIDATION'], [380, 30, 'STORAGE'], [820, 30, 'RETRIEVAL'], [20, 227, 'OUTWARD'], [380, 227, 'MIND']]) svg.append(sv('text', { class: 'lane-t', x, y, text: t }));
    for (const [a, b, d, label] of EDGES) { const p = sv('path', { class: 'ed', d }); edgeEls.push([a, b, p]); svg.append(p); if (label) { const m = d.match(/M(\d+),(\d+) L(\d+),(\d+)/); const x = (Number(m[1]) + Number(m[3])) / 2, y = (Number(m[2]) + Number(m[4])) / 2; svg.append(sv('text', { class: 'ed-l', x: m[1] === m[3] ? x + 8 : x, y: m[1] === m[3] ? y : y - 8, 'text-anchor': m[1] === m[3] ? 'start' : 'middle', text: label })); } }
    for (const [id, c] of Object.entries(COMP)) {
      const g = sv('g', { class: 'cmp', tabindex: '0', role: 'button', 'aria-label': STAGES[id].t, 'data-id': id });
      let cx, cy; if (c[0] === 'diamond') { cx = c[1]; cy = c[2]; g.append(sv('path', { d: 'M' + cx + ',' + (cy - 55) + ' L' + (cx + 55) + ',' + cy + ' L' + cx + ',' + (cy + 55) + ' L' + (cx - 55) + ',' + cy + ' Z' })); }
      else { cx = c[1] + c[3] / 2; cy = c[2] + c[4] / 2; g.append(sv('rect', { x: c[1], y: c[2], width: c[3], height: c[4], rx: c[0] === 'pill' ? 40 : 10 })); }
      const a = sv('text', { class: 'a', x: cx, y: cy - 4, text: STAGES[id].t }); const b = sv('text', { class: 'b', x: cx, y: cy + 18, text: '…' }); g.append(a, b); cmpEls[id] = g; cmpVals[id] = b;
      g.addEventListener('click', () => openDrawer(id)); g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDrawer(id); } });
      svg.append(g);
    }
    R.sec.circuit.replaceChildren(el('div', { class: 'kb-scroll' }, svg), el('div', { class: 'kb-legend', text: 'Rounded ends: where data enters or leaves. Diamond: a decision. A moving dash is one real event on its path. Counters change only when their source changes. Click a component for its stage detail. When nothing happens this board is quiet.' }));
  }
  function counts() { const m = D.m, d = m.documentation, s = m.msp, o = D.out; const pr = D.pr.processes || []; return {
    capture: (s.openQuestions + m.activity.dumpsIngested) + ' waiting', gate: d.draftDocs + ' drafts', consolidation: d.revisions + ' revisions', graph: D.graph.nodeCount + ' things', ask: 'side panel', outward: o ? (o.recentChecksCount ? o.recentChecksCount + ' checks' : 'idle, advisory') : 'unknown',
    rejected: (s.stale + s.missingInfo) + ' to fix', loop: beat != null ? 'beat ' + beat : 'awake', index: d.documents + ' docs', worker: (pr.find((p) => p.id === 'watchdog') || {}).recentRestarts + ' restarts' }; }
  const lastCounts = {};
  function paintBoard() { const c = counts(); const changed = []; for (const [id, t] of Object.entries(c)) { setText(cmpVals[id], t); if (lastCounts[id] != null && lastCounts[id] !== t) changed.push(id); lastCounts[id] = t; } if (changed.length) hot(changed); paintStrip(c); }
  const hotTimers = {};
  function hot(ids) { for (const id of ids) { const n = cmpEls[id]; if (n) { n.classList.add('hot'); clearTimeout(hotTimers[id]); hotTimers[id] = setTimeout(() => n.classList.remove('hot'), 3000); } stripEls[id] && (stripEls[id].btn.classList.add('hot'), clearTimeout(hotTimers['s' + id]), hotTimers['s' + id] = setTimeout(() => stripEls[id].btn.classList.remove('hot'), 3000)); }
    for (const [a, b, p] of edgeEls) if (ids.includes(a) || ids.includes(b)) { p.classList.add('hot'); clearTimeout(hotTimers[a + b]); hotTimers[a + b] = setTimeout(() => p.classList.remove('hot'), 3000); } }

  /* ---------- flow strip ---------- */
  const stripEls = {}; const STRIP = ['capture', 'gate', 'consolidation', 'graph', 'ask'];
  function buildFlowStrip() { const row = el('div', { class: 'kb-strip' }); STRIP.forEach((id, i) => { const b = el('b', { text: STAGES[id].t }); const s = el('span', { text: '…' }); const btn = el('button', { type: 'button', class: 'kb-stage', onclick: () => openDrawer(id) }, el('div', { class: 'c' }, el('i')), b, s); stripEls[id] = { btn, s }; row.append(btn); if (i < STRIP.length - 1) row.append(el('div', { class: 'kb-arrow' })); }); R.sec.flowview.replaceChildren(row, el('div', { class: 'kb-legend', text: 'The circuit above is the structure; this strip is the traffic on it. A lit ring means that stage count really changed or an event just touched it. Click a stage for its detail.' })); }
  function paintStrip(c) { for (const id of STRIP) setText(stripEls[id].s, c[id]); }

  /* ---------- drawer ---------- */
  const drawer = document.getElementById('kb-drawer'); let drawerId = null;
  function openDrawer(id) {
    drawerId = id; const s = STAGES[id]; for (const [k, n] of Object.entries(cmpEls)) n.classList.toggle('sel', k === id);
    const ev = (D.feed.entries || []).filter((e) => !s.streams.length || s.streams.includes(e.stream)).slice(0, 10);
    drawer.replaceChildren(el('div', { class: 'kb-line' }, el('h2', { text: s.t }), el('span', { class: 'kb-spacer' }), el('button', { type: 'button', class: 'dx-btn dx-ghost', text: 'Close', onclick: closeDrawer })),
      el('p', { text: s.does }), el('p', { class: 'dx-muted', text: 'In: ' + s.inn }), el('p', { class: 'dx-muted', text: 'Out: ' + s.out }), el('p', {}, el('strong', { text: 'Now: ' }), lastCounts[id] || ''),
      el('h3', { text: 'Last events' }), ev.length ? el('div', { class: 'kb-feedl' }, ev.map((e) => el('div', {}, el('span', { class: 'ty ty-' + tyc(e.stream), text: e.stream }), el('time', { text: ago(e.at) }), el('span', { text: e.summary || e.action })))) : el('p', { class: 'dx-muted', text: 'No events for this stage in the window.' }),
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
    const kinds = {}; for (const e of D.graph.edges || []) kinds[e.relation] = (kinds[e.relation] || 0) + 1; const stale = d.staleDocs, ver = d.verifiedDocs, dra = d.draftDocs - stale; const tot = Math.max(1, ver + dra + stale);
    const C = 2 * Math.PI * 30; const arcs = []; let off = 0; for (const [v, col] of [[ver, '#3ddc97'], [dra, '#9a86ff'], [stale, '#9aa0b4']]) { const len = (v / tot) * C; arcs.push(sv('circle', { cx: 40, cy: 40, r: 30, fill: 'none', stroke: col, 'stroke-width': 10, 'stroke-dasharray': len + ' ' + (C - len), 'stroke-dashoffset': -off, transform: 'rotate(-90 40 40)' })); off += len; }
    const contains = kinds.CONTAINS_DOC || 0; const relTot = Math.max(1, D.graph.edgeCount);
    R.sec.facts.replaceChildren(line(el('span', { text: 'Documents ' }), el('strong', { text: nf.format(d.documents) }), el('span', { class: 'dx-muted', text: ' · vault pointers ' + d.passwords + ' · configurations ' + d.configurations + ' · clients ' + d.organizations })), el('div', { class: 'kb-phases' }, Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => el('span', { class: 'kb-chip', text: k.replace(/_/g, ' ') + ' ' + v }))),
      el('div', { class: 'kb-two' }, el('div', {}, el('h3', { text: 'Documents by state' }), el('div', { class: 'kb-line' }, sv('svg', { class: 'kb-donut', width: 90, height: 90, viewBox: '0 0 80 80' }, ...arcs, sv('text', { x: 40, y: 45, text: nf.format(d.documents) })), el('div', {}, el('div', { text: 'Verified ' + ver }), el('div', { text: 'Draft ' + dra }), el('div', { text: 'Stale ' + stale })))), el('div', {}, el('h3', { text: 'Relations by origin' }), bar((contains / relTot) * 100), el('div', { class: 'dx-muted', text: 'Containment ' + contains + ' · other typed ' + (relTot - contains) + ' · untyped 0' }))));
    // growth
    R.sec.growth.replaceChildren(chart(D.g.points || [], D.g.totalEvents), el('div', { class: 'dx-muted', text: nf.format(D.g.totalEvents || 0) + ' events in range (client updates, dumps, document revisions). Source: backend event log.' }));
    // findings
    const qs = D.q.questions || [];
    R.sec.findings.replaceChildren(line(el('strong', { text: D.q.questionCount + ' open questions' }), el('span', { class: 'dx-muted', text: ' · ' + s.stale + ' stale · ' + s.missingInfo + ' missing information' })), ...qs.map((x) => { const inp = el('input', { type: 'text', placeholder: 'Your answer (synthetic data only)' }); return el('div', { class: 'kb-card' }, el('strong', { text: x.label }), ' ', pill(x.status === 'stale' ? 'stale' : 'missing', x.status), el('p', { text: x.question }), el('div', { class: 'kb-edit' }, inp, el('button', { type: 'button', class: 'dx-btn dx-primary', text: 'Answer', onclick: async () => { if (!inp.value.trim()) return; try { await api('/api/msp/answer', { method: 'POST', body: { questionId: x.questionId, clientId: x.clientId, field: x.field, answer: inp.value.trim() } }); await refresh(); } catch (e) { inp.value = ''; inp.placeholder = 'Could not save: ' + e.message; } } }))); }), qs.length ? null : el('p', { class: 'dx-muted', text: 'Nothing is waiting for an answer.' }));
    // changes
    const cl = D.cl.entries || []; const byA = {}; cl.forEach((c) => { byA[c.action] = (byA[c.action] || 0) + 1; });
    R.sec.changes.replaceChildren(line(el('span', { text: 'Latest changelog entries: ' + D.cl.total }), ...Object.entries(byA).map(([k, v]) => el('span', { class: 'kb-chip', text: k + ' ' + v }))), line(el('span', { text: 'Revisions kept ' + d.revisions + ' · retired versions stay readable.' })), el('div', { class: 'kb-feedl' }, cl.slice(0, 12).map((c) => el('div', {}, el('span', { class: 'ty', text: c.action }), el('time', { text: ago(c.at) }), el('span', { text: [c.dumpId, c.clientId, (c.linkedClients || []).join(', ')].filter(Boolean).join(' · ') })))));
    // system
    const sysBox = R.sec.system; const pr = D.pr.processes || [];
    if (!sysBox.dataset.mounted) { sysBox.dataset.mounted = '1'; sysBox.replaceChildren(el('div', { id: 'kb-sysinfo' }), el('div', { id: 'kb-procmap' })); mountProc(); }
    document.getElementById('kb-sysinfo').replaceChildren(line(el('span', { text: 'Backend commit ' + (D.h.commit || 'unknown') + ' · up ' + Math.round(D.h.uptimeSeconds / 60) + ' min · writes ' + D.h.writeAuth + ' · ' + D.h.datasetRecordCount + ' records · state ' + D.h.stateStatus })), el('table', { class: 'dx-table' }, el('thead', {}, el('tr', {}, ...['Process', 'Status', 'Detail'].map((t) => el('th', { text: t })))), el('tbody', {}, pr.map((p) => el('tr', {}, el('td', { text: p.label }), el('td', {}, pill(/running|active/.test(p.status) ? 'fresh' : 'stale', p.status)), el('td', { class: 'dx-muted', text: p.sseClients != null ? p.sseClients + ' live clients' : p.recentRestarts != null ? p.recentRestarts + ' restarts' : '' }))))));
    // activity
    const bs = {}, ba = {}; E.forEach((e) => { bs[e.stream] = (bs[e.stream] || 0) + 1; ba[e.action.replace(/_v\d+$/, '')] = (ba[e.action.replace(/_v\d+$/, '')] || 0) + 1; }); const mx = Math.max(1, ...Object.values(bs));
    R.sec.activity.replaceChildren(el('h3', { text: 'By stream' }), ...Object.entries(bs).map(([k, v]) => el('div', { class: 'kb-act' }, el('span', { text: k }), bar((v / mx) * 100), el('strong', { text: v }))), el('h3', { text: 'By action' }), ...Object.entries(ba).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => el('div', { class: 'kb-act' }, el('span', { text: k }), bar((v / Math.max(...Object.values(ba))) * 100), el('strong', { text: v }))));
    // outward
    const o = D.out; R.sec.window.replaceChildren(o ? el('div', {}, line(pill(o.recentChecksCount ? 'fresh' : 'stale', 'State: idle, advisory, local only'), el('span', { text: ' ' + o.recentChecksCount + ' checks recorded' })), line(el('span', { text: 'Allowed: ' + o.allowedKinds.join(', ') + '.' })), line(el('span', { class: 'dx-muted', text: 'Never sent out: ' + o.blockedCategories.join(', ') + '.' }))) : el('p', { class: 'dx-muted', text: 'The outward window did not answer.' }));
    // build
    const ph = [['Local backend and portal', 'done'], ['Documentation core with revisions', 'done'], ['One world: documents merged into the brain', 'done'], ['Screen Hands record and learn', 'done'], ['Knowledge Base live board', 'running'], ['AI context and graph service', 'planned'], ['Self-hosted TOTP display', 'planned']];
    R.sec.build.replaceChildren(line(el('span', { text: 'Backend commit ' + (D.h.commit || '?') + ' · ' + d.templates + ' templates · ' + m.screenHands.procedures + ' Hands procedures · ' + d.organizations + ' documented clients' })), ...ph.map(([t, st], i) => line(pill(st === 'done' ? 'fresh' : st === 'running' ? 'stale' : 'missing', st), el('span', { text: 'Phase ' + i + ' · ' + t }))));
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
    const more = () => { const E = D.feed.entries || []; const next = E.slice(shown, shown + 40); next.forEach((e) => box.insertBefore(el('div', {}, el('time', { text: new Date(e.at).toLocaleString() }), el('span', { class: 'ty ty-' + tyc(e.stream), text: e.stream }), el('span', { text: e.summary || e.action })), sentinel)); shown += next.length; sentinel.textContent = shown >= E.length ? 'End of log · ' + nf.format(D.feed.total) + ' entries' : 'Scroll for more · ' + shown + ' of ' + nf.format(D.feed.total); };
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


  function mountProc() { const host = document.getElementById('kb-procmap'); const remount = async () => { try { host.replaceChildren(await renderProcess(remount)); } catch { /* offline handled elsewhere */ } }; remount(); }

  /* ---------- live ---------- */
  let timer = null;
  async function refresh() { try { await load(); } catch (e) { streamState = 'down'; chip(); if (!D) main.replaceChildren(el('div', { class: 'dx-note err', text: e.offline ? 'The backend is not answering. Start it with npm run dev:all. Nothing is shown from a stored copy.' : 'Error: ' + e.message })); return; }
    if (!R.tiles || !R.tiles.isConnected) skeleton();
    R.tiles.replaceChildren(...tiles().map(([label, val, note, s, c]) => el('div', { class: 'kb-tile kb-' + c }, el('small', { text: label }), el('b', { text: typeof val === 'number' ? nf.format(val) : val }), el('div', { class: 'note', text: note }), spark(s))));
    paintBoard(); paintSections(); if (drawerId) openDrawer(drawerId); lastEvt = Date.now(); chip(); }
  function stream() {
    let es; try { es = new EventSource(BASE + '/api/stream'); } catch { streamState = 'down'; return; }
    es.onopen = () => { streamState = 'open'; chip(); };
    es.onerror = () => { streamState = es.readyState === 2 ? 'down' : 'connecting'; chip(); };
    const onEvt = (ev) => { lastEvt = Date.now(); streamState = 'open'; let d = {}; try { d = JSON.parse(ev.data); } catch { /* ignore */ } const b = d.beat != null ? d.beat : (d.state && d.state.beat); if (b != null) beat = b; if (ev.type === 'beat') hot(['loop']); else if (ev.type !== 'ping' && ev.type !== 'state') { hot(/doc|org|password|config/i.test(ev.data || '') ? ['capture', 'gate', 'consolidation', 'graph', 'index'] : ['capture', 'gate', 'graph']); clearTimeout(timer); timer = setTimeout(refresh, 1200); } chip(); if (D) paintLoop(); };
    for (const n of ['state', 'beat', 'graph', 'core.pulse', 'doorbell', 'message']) es.addEventListener(n, onEvt);
  }
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  refresh().then(() => { stream(); const h = location.hash.slice(1); const t = h && document.getElementById(h); if (t) { if (t.tagName === 'DETAILS') t.open = true; t.scrollIntoView(); } });
})();
