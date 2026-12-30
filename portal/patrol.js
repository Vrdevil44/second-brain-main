/* Core patrol: the core visits end nodes one by one, stale and missing first, and says what it found.
 * Reads real freshness from the backend (/api/msp/questions, /api/doc/orgs). It only looks; asking a person is the only thing it raises.
 * Fixing a stale fact is a backend job (not built yet): the card says so instead of pretending. */
(() => {
  'use strict';
  const BASE = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  const btn = document.getElementById('toggle-patrol'); if (!btn) return;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const get = async (p) => { const r = await fetch(BASE + p, { cache: 'no-store' }); if (!r.ok) throw new Error(p); return r.json(); };
  let on = false; let timer = null; let queue = []; let i = 0; const log = []; let card = null; let round = 0;
  async function plan() {
    const [q, o] = await Promise.all([get('/api/msp/questions'), get('/api/doc/orgs').catch(() => ({ organizations: [] }))]);
    const items = [];
    for (const x of q.questions || []) items.push({ id: x.clientId, name: String(x.label || x.clientId).replace(/^CL-\d+ . /, ''), verdict: x.status === 'stale' ? 'stale ' + x.ageDays + ' days, question raised for a person' : 'missing information, question raised', tone: 'warn' });
    for (const org of o.organizations || []) items.push({ id: org.orgId, name: org.name, verdict: 'documents are drafts until a person verifies them', tone: 'info' });
    return items;
  }
  function paint(cur) {
    if (!card) { card = el('aside', 'patrol-card'); card.setAttribute('role', 'status'); card.setAttribute('aria-label', 'Core patrol'); document.body.append(card); }
    card.hidden = !on; if (!on) return;
    card.replaceChildren(el('div', 'pc-h', 'Core patrol · round ' + round), el('div', 'pc-now', cur ? 'Checking ' + cur.name : 'Planning the route'),
      ...log.slice(-5).reverse().map((l) => { const r = el('div', 'pc-row ' + l.tone); r.append(el('b', null, l.name), el('span', null, l.verdict)); return r; }),
      el('div', 'pc-foot', 'Only looks and asks. Fixing stale facts needs the backend routine.'));
  }
  async function step() {
    if (!on) return;
    if (!queue.length || i >= queue.length) { try { queue = await plan(); } catch { queue = []; } i = 0; round++; if (!queue.length) { paint(null); return; } }
    const cur = queue[i++]; paint(cur);
    try { if (window.BrainUniverse && BrainUniverse.visit) BrainUniverse.visit(cur.id); } catch { /* scene not ready */ }
    log.push(cur); if (log.length > 40) log.shift(); setTimeout(() => paint(cur), 0);
  }
  function set(v) { on = v; btn.setAttribute('aria-pressed', String(on)); btn.classList.toggle('on', on); clearInterval(timer); if (on) { step(); timer = setInterval(step, 2600); } else paint(null); try { sessionStorage.setItem('sb.patrol', on ? '1' : '0'); } catch { /* blocked */ } }
  btn.addEventListener('click', () => set(!on));
  let init = location.hash === '#patrol'; try { init = init || sessionStorage.getItem('sb.patrol') === '1'; } catch { /* blocked */ }
  if (init) setTimeout(() => set(true), 6000);
})();
