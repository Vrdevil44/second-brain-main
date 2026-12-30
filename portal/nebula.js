/* Atmosphere layer: a faint hollow shell around the core, thin orbits, and real counts written along the orbits.
 * Position and size follow the camera every frame (transforms only), so zooming and diving stay smooth. */
(() => {
  'use strict';
  const host = document.createElement('div'); host.id = 'nebula'; host.setAttribute('aria-hidden', 'true');
  /* the glass shell, arcs, orbits and moon are drawn in 3D by universe.js; this layer only carries the numbers */
  // HUD labels on the orbit ends: [key, caption, orbit tilt deg, orbit half-width factor, side]
  const HUD = [['things', 'THINGS', -18, 1.25, -1], ['relations', 'RELATIONS', -18, 1.25, 1], ['facts', 'FACTS', 24, 1.15, -1], ['asks', 'OPEN ASKS', 24, 1.15, 1]];
  const labels = HUD.map((h) => { const d = document.createElement('div'); d.className = 'n-hud'; d.innerHTML = '<b></b><i>' + h[1] + '</i>'; host.append(d); return d; });
  document.body.prepend(host);
  const read = () => {
    let v = {}; try { v = (window.__brainVitals && window.__brainVitals.read && window.__brainVitals.read()) || {}; } catch { /* vitals not ready */ }
    const chip = document.getElementById('nodes-chip'); const m = chip && /(\d[\d,]*)\s*nodes/.exec(chip.textContent || '');
    return { things: m ? m[1] : '', relations: v.relations, facts: v.facts, asks: v.demands };
  };
  let lastR = 0, lastRead = 0, vals = {};
  const frame = (t) => {
    const U = window.BrainUniverse; const p = U && U.coreScreen ? U.coreScreen() : null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      host.style.transform = 'translate3d(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px,0)';
      if (Math.abs(p.r - lastR) > 0.5) { lastR = p.r; host.style.setProperty('--r', p.r.toFixed(1) + 'px'); HUD.forEach((h, i) => { const a = p.r * h[3], rad = h[2] * Math.PI / 180; labels[i].style.transform = 'translate3d(' + (h[4] * a * Math.cos(rad)).toFixed(1) + 'px,' + (h[4] * a * Math.sin(rad) * 1).toFixed(1) + 'px,0)'; }); }
      host.classList.add('on');
    }
    if (t - lastRead > 500) { lastRead = t; vals = read(); labels.forEach((l, i) => { const v = vals[HUD[i][0]]; l.firstChild.textContent = v == null || v === '' ? '' : String(v); l.style.display = v == null || v === '' ? 'none' : ''; }); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  // The moon works while the Outward Window has a recent check (generic tool and procedure terms only; nothing private is sent).
  const API = 'http://127.0.0.1:3000';
  const seen = new Set();
  const poll = async () => { try { const r = await fetch(API + '/api/outward/status', { cache: 'no-store' }); if (!r.ok) return; const j = await r.json(); for (const c of j.recentChecks || []) { const k = c.at + c.action; if (!seen.has(k)) { seen.add(k); if (Date.now() - Date.parse(c.at) < 60000 && window.BrainUniverse && BrainUniverse.outwardPulse) BrainUniverse.outwardPulse(); } } } catch { /* backend offline */ } };
  poll(); setInterval(poll, 8000);
})();
