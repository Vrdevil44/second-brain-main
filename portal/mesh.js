/* Mesh world: the documentation brain as a 3D mesh, inside out.
 * core (soul + memory) -> clients -> domain groups -> end nodes (documents, passwords as vault pointers, configurations).
 * Data: GET /api/doc/graph. Live: one EventSource chip plus a patch every 6s that updates nodes IN PLACE (no reload, positions kept).
 * Ask: one thread (the "god thread") on /api/msp/ask. Synthetic data only. */
(() => {
  'use strict';
  const BASE = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  const $ = (id) => document.getElementById(id);
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v); } for (const c of kids.flat().filter(Boolean)) n.append(c.nodeType ? c : document.createTextNode(String(c))); return n; };
  const LEVEL = { core: 0, organization: 1, 'domain-hub': 2 };
  const COLOR = { core: '#d9b8ff', organization: '#3fe0cf', 'domain-hub': '#6aa8ff', document: '#ff7ac6', configuration: '#ffb547', 'password-pointer': '#9aa7b8' };
  const SIZE = { core: 34, organization: 14, 'domain-hub': 7 };
  const STATUS_DIM = { stale: 0.45, 'needs-review': 0.7 };
  let Graph = null; let data = { nodes: [], links: [] }; let sig = ''; let pulse = 0; let chipOpen = false; let counts = null;
  const byId = new Map();

  function chip(state, text) { const c = $('mesh-chip'); c.textContent = text; c.className = 'dx-badge ' + (state === 'live' ? 'ok' : state === 'off' ? 'err' : ''); }
  const kindOf = (n) => n.kind || n.type || 'document';

  function build(g) {
    const nodes = [{ id: 'core', kind: 'core', name: 'Core intelligence', label: 'Core intelligence: soul + memory' }];
    const links = [];
    for (const n of g.nodes) nodes.push({ ...n, kind: kindOf(n) });
    for (const n of nodes) if (n.kind === 'organization') links.push({ source: 'core', target: n.id, relation: 'REMEMBERS' });
    for (const e of g.edges) links.push({ source: e.source, target: e.target, relation: e.relation });
    return { nodes, links };
  }
  /* Patch in place: keep existing node objects (and their positions), add new ones, drop gone ones. */
  function patch(next) {
    const keep = new Map(); let added = 0;
    for (const n of next.nodes) {
      const old = byId.get(n.id);
      if (old) { Object.assign(old, n); keep.set(n.id, old); } else { keep.set(n.id, n); added++; }
    }
    const removed = [...byId.keys()].filter((id) => !keep.has(id)).length;
    byId.clear(); for (const [k, v] of keep) byId.set(k, v);
    const links = next.links.map((l) => ({ ...l }));
    data = { nodes: [...byId.values()], links };
    Graph.graphData(data);
    return { added, removed };
  }
  function startPulse() { pulse = 1; const t0 = performance.now(); (function f(now) { pulse = Math.max(0, 1 - (now - t0) / 1400); Graph.nodeVal(Graph.nodeVal()); if (pulse > 0) requestAnimationFrame(f); })(t0); }

  /* Growth replay: the mesh is rebuilt from the core outward, layer by layer, so you can watch it grow.
   * Live patching pauses while it plays, then the real graph returns. */
  let replaying = false;
  async function replay() {
    if (replaying || !Graph) return; replaying = true; $('mesh-replay').disabled = true;
    const all = [...byId.values()]; const links = data.links.map((l) => ({ source: l.source.id || l.source, target: l.target.id || l.target, relation: l.relation }));
    const order = (n) => (n.kind === 'core' ? 0 : n.kind === 'organization' ? 1 : n.kind === 'domain-hub' ? 2 : 3);
    const sorted = [...all].sort((a, b) => order(a) - order(b));
    const total = sorted.length; const step = Math.max(1, Math.ceil(total / 40));
    for (let i = step; i <= total + step; i += step) {
      const ids = new Set(sorted.slice(0, i).map((n) => n.id));
      Graph.graphData({ nodes: sorted.slice(0, i), links: links.filter((l) => ids.has(l.source) && ids.has(l.target)).map((l) => ({ ...l })) });
      $('mesh-count').textContent = 'replay: ' + Math.min(i, total) + ' / ' + total + ' nodes';
      await new Promise((r) => setTimeout(r, 160));
    }
    Graph.graphData(data); $('mesh-count').textContent = total + ' nodes · ' + data.links.length + ' links'; replaying = false; $('mesh-replay').disabled = false; Graph.zoomToFit(600, 40);
  }

  function init() {
    const stage = $('mesh-stage');
    Graph = window.ForceGraph3D({ controlType: 'orbit' })(stage)
      .backgroundColor('#000000')
      .width(stage.clientWidth).height(stage.clientHeight)
      .dagMode('radialout').dagLevelDistance(46)
      .nodeId('id').nodeVal((n) => (SIZE[n.kind] || 3) * (n.kind === 'core' ? 1 + pulse * 0.6 : 1))
      .nodeColor((n) => COLOR[n.kind] || '#cccccc').nodeOpacity(0.88).nodeResolution(18)
      .nodeLabel((n) => '<div>' + String(n.label || n.name || n.id).replace(/[<>&]/g, '') + '</div>')
      .linkColor(() => 'rgba(120,160,200,0.35)').linkOpacity(0.5).linkWidth(0.6)
      .linkDirectionalParticles((l) => (l.relation === 'REMEMBERS' ? 2 : 0)).linkDirectionalParticleWidth(1.6)
      .onNodeClick((n) => { select(n); const d = 90 + (SIZE[n.kind] || 3) * 2; const r = 1 + d / Math.hypot(n.x || 1, n.y || 1, n.z || 1); Graph.cameraPosition({ x: (n.x || 0) * r, y: (n.y || 0) * r, z: (n.z || 0) * r }, n, 900); });
    window.addEventListener('resize', () => Graph.width(stage.clientWidth).height(stage.clientHeight));
    $('mesh-replay').addEventListener('click', replay);
    stage.dataset.ready = '1';
  }

  function select(n) {
    const box = $('mesh-detail'); box.replaceChildren();
    if (n.kind === 'core') {
      const c = counts || {};
      box.append(el('h2', { text: 'Core intelligence' }), el('p', { class: 'dx-muted', text: 'Soul: the standards it follows (ten guide categories, adaptive per client). Memory: everything it has recorded.' }),
        el('p', { text: (c.organizations || 0) + ' clients · ' + (c.documents || 0) + ' documents · ' + (c.revisions || 0) + ' revisions · ' + (c.passwords || 0) + ' vault pointers · ' + (c.configurations || 0) + ' configurations' }));
      return;
    }
    box.append(el('h2', { text: n.label || n.name || n.id }), el('div', { class: 'dx-muted', text: [n.kind, n.domain, n.level, n.status].filter(Boolean).join(' · ') }));
    if (n.orgId) box.append(el('p', {}, el('a', { href: 'docs.html', text: 'Open in Documentation' })));
  }

  async function load(first) {
    if (replaying) return;
    try {
      const r = await fetch(BASE + '/api/doc/graph', { cache: 'no-store' }); if (!r.ok) throw new Error('http ' + r.status);
      const g = await r.json(); counts = g.counts;
      const s = JSON.stringify([g.counts, g.nodes.map((n) => n.id + (n.status || '') + (n.version || '')), g.edges.length]);
      $('mesh-count').textContent = (g.nodeCount || g.nodes.length) + ' nodes · ' + (g.edgeCount || g.edges.length) + ' links';
      const emptyNote = document.querySelector('.mesh-empty'); if (emptyNote) emptyNote.remove();
      if (!g.nodes.length) { $('mesh-stage').append(el('div', { class: 'mesh-empty' }, el('div', {}, el('p', { text: 'The mesh has only its core so far.' }), el('p', {}, el('a', { href: 'docs.html', text: 'Add a client in Documentation' }), ' and it grows here by itself.')))); }
      if (s !== sig) { const res = patch(build(g)); if (!first && sig) startPulse(); sig = s; if (first) setTimeout(() => Graph.zoomToFit(800, 40), 1800); void res; }
      if (!chipOpen) chip('retry', 'POLLING');
    } catch (e) { chip('off', 'BOX OFFLINE'); }
  }

  function stream() {
    if (typeof EventSource !== 'function') return;
    let fails = 0;
    const open = () => {
      const es = new EventSource(BASE + '/api/stream');
      const alive = () => { chipOpen = true; fails = 0; chip('live', 'LIVE'); };
      for (const n of ['state', 'beat', 'graph', 'ping']) es.addEventListener(n, alive);
      es.addEventListener('graph', () => load(false)); es.onopen = alive;
      es.onerror = () => { try { es.close(); } catch { /* closed */ } chipOpen = false; fails++; chip(fails >= 3 ? 'off' : 'retry', fails >= 3 ? 'BOX OFFLINE' : 'RECONNECTING'); setTimeout(open, [2000, 5000, 15000, 60000][Math.min(fails, 4) - 1]); };
    };
    open();
  }

  function ask() {
    const thread = $('mesh-thread');
    $('mesh-form').addEventListener('submit', async (ev) => {
      ev.preventDefault(); const q = $('mesh-q').value.trim(); if (!q) return; $('mesh-q').value = '';
      thread.append(el('div', { class: 'mesh-q', text: q })); const a = el('div', { class: 'mesh-a', text: 'Looking…' }); thread.append(a); thread.scrollTop = thread.scrollHeight;
      try {
        const r = await (await fetch(BASE + '/api/msp/ask?q=' + encodeURIComponent(q.slice(0, 200)) + '&limit=5')).json();
        a.replaceChildren(r.answer || 'No match.', el('small', { text: 'Answered by the local rules engine, no AI model. Source: ' + (r.source || 'msp records') + '.' }));
      } catch { a.textContent = 'The box is not answering.'; }
      thread.scrollTop = thread.scrollHeight;
    });
  }

  init(); ask(); stream(); load(true); setInterval(() => load(false), 6000);
})();
