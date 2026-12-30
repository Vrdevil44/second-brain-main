/* Nebula layer: tinted dust clouds behind the core, following it on screen. Pure CSS layers, moved with transforms only (cheap).
 * The cloud grows with what the brain holds: more clients and documents make a thicker atmosphere. */
(() => {
  'use strict';
  const host = document.createElement('div'); host.id = 'nebula'; host.setAttribute('aria-hidden', 'true');
  for (const c of ['n-halo', 'n-cloud n-a', 'n-cloud n-b', 'n-cloud n-c', 'n-dust', 'n-orbit n-o1', 'n-orbit n-o2']) { const d = document.createElement('div'); d.className = 'n-l ' + c; host.append(d); }
  document.body.prepend(host);
  let last = '';
  const tick = () => {
    const U = window.BrainUniverse; const p = U && U.coreScreen ? U.coreScreen() : null;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) { const t = 'translate(' + Math.round(p.x) + 'px,' + Math.round(p.y) + 'px)'; if (t !== last) { host.style.transform = t; last = t; } if (p.r) host.style.setProperty('--r', Math.round(p.r) + 'px'); host.classList.add('on'); }
  };
  setInterval(tick, 120);
  document.addEventListener('visibilitychange', tick);
})();
