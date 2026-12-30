/* Top-bar chrome: slide-out for domains and relations (left), remembered between visits. No network, no inline styles. */
(() => {
  'use strict';
  const btn = document.getElementById('toggle-legend'); if (!btn) return;
  const KEY = 'sb.legend.open';
  const set = (on) => { document.body.classList.toggle('legend-open', on); btn.setAttribute('aria-expanded', String(on)); try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* blocked */ } };
  let init = false; try { init = localStorage.getItem(KEY) === '1'; } catch { /* blocked */ }
  set(init);
  btn.addEventListener('click', () => set(!document.body.classList.contains('legend-open')));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('legend-open') && !e.target.closest('input, textarea, select')) set(false); });
})();
