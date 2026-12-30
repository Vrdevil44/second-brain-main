/* Atmosphere layer: a faint hollow shell around the core, thin orbits, and real counts written along the orbits.
 * Position and size follow the camera every frame (transforms only), so zooming and diving stay smooth. */
(() => {
  'use strict';
  const host = document.createElement('div'); host.id = 'nebula'; host.setAttribute('aria-hidden', 'true');
  /* the glass shell and the orbit arcs are drawn in 3D by universe.js; this layer only carries the numbers */
  // Number tags that ride on the orbit arcs drawn in 3D by universe.js: [key, caption].
  const HUD = [['things', 'THINGS'], ['relations', 'RELATIONS'], ['facts', 'FACTS'], ['asks', 'OPEN ASKS']];
  const labels = HUD.map((h) => { const d = document.createElement('button'); d.type = 'button'; d.className = 'n-hud'; d.dataset.key = h[0]; d.setAttribute('aria-label', h[1] + ': open the core. Drag to spin this orbit.'); d.innerHTML = '<b></b><i>' + h[1] + '</i>'; host.append(d); return d; });
  document.body.prepend(host);
  const read = () => {
    let v = {}; try { v = (window.__brainVitals && window.__brainVitals.read && window.__brainVitals.read()) || {}; } catch { /* vitals not ready */ }
    const chip = document.getElementById('nodes-chip'); const m = chip && /(\d[\d,]*)\s*nodes/.exec(chip.textContent || '');
    return { things: m ? m[1] : '', relations: v.relations, facts: v.facts, asks: v.demands };
  };
  // Drag a label to spin its orbit; a click without movement opens the core panel.
  labels.forEach((l, i) => {
    let sx = 0, lx = 0, moved = false, down = false;
    l.addEventListener('pointerdown', (e) => { down = true; moved = false; sx = lx = e.clientX; try { l.setPointerCapture(e.pointerId); } catch { /* ignore */ } });
    l.addEventListener('pointermove', (e) => { if (!down) return; const dx = e.clientX - lx; lx = e.clientX; if (Math.abs(e.clientX - sx) > 4) moved = true; if (moved && window.BrainUniverse && BrainUniverse.spinRing) BrainUniverse.spinRing(HUD[i][0], dx * 0.006); });
    const up = () => { if (!down) return; down = false; if (window.BrainUniverse && BrainUniverse.spinRing) BrainUniverse.spinRing(HUD[i][0], 0, true); if (!moved && window.BrainUniverse && BrainUniverse.selectNode) BrainUniverse.selectNode('core'); };
    l.addEventListener('pointerup', up); l.addEventListener('pointercancel', up);
  });
  let lastRead = 0, vals = {}; const pos = [];
  const frame = (t) => {
    const U = window.BrainUniverse; const tags = U && U.ringTags ? U.ringTags() : null;
    if (tags) {
      host.classList.add('on');
      tags.forEach((g) => {
        const i = HUD.findIndex((h) => h[0] === g.key); if (i < 0 || !Number.isFinite(g.x) || !Number.isFinite(g.y)) return;
        const p = pos[i] || (pos[i] = { x: g.x, y: g.y });
        const k = 0.35; p.x += (g.x - p.x) * k; p.y += (g.y - p.y) * k; // one low-pass: no jitter from the per-frame projection
        const f = Math.max(0, Math.min(1, g.front)); const l = labels[i];
        l.style.transform = 'translate3d(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px,0)';
        l.style.opacity = (Math.pow(f, 1.6) * 0.95).toFixed(2); l.style.pointerEvents = f > 0.55 ? 'auto' : 'none';
      });
    }
    if (t - lastRead > 500) { lastRead = t; vals = read(); labels.forEach((l, i) => { const v = vals[HUD[i][0]]; l.firstChild.textContent = v == null || v === '' ? '' : String(v); l.dataset.empty = v == null || v === '' ? '1' : ''; }); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // The moon works while the Outward Window has a recent check (generic tool and procedure terms only; nothing private is sent).
  const API = 'http://127.0.0.1:3000';
  const seen = new Set();
  const poll = async () => { try { const r = await fetch(API + '/api/outward/status', { cache: 'no-store' }); if (!r.ok) return; const j = await r.json(); for (const c of j.recentChecks || []) { const k = c.at + c.action; if (!seen.has(k)) { seen.add(k); if (Date.now() - Date.parse(c.at) < 60000 && window.BrainUniverse && BrainUniverse.outwardPulse) BrainUniverse.outwardPulse(); } } } catch { /* backend offline */ } };
  poll(); setInterval(poll, 8000);
})();
