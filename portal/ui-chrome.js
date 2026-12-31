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

/* Movement and Health blocks in the left slide-out. Real numbers from the backend, refreshed every 15 seconds. */
(() => {
  'use strict';
  const BASE = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const get = async (p) => { const r = await fetch(BASE + p, { cache: 'no-store' }); if (!r.ok) throw new Error(p); return r.json(); };
  const norm = (s) => String(s || '').toLowerCase().replace(/\b(msp|inc|llc|ltd|the|\(us\)|\(dup\))\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  let box = null;
  const mount = () => { const left = document.querySelector('.u-left'); if (!left) return null; if (!box || !box.isConnected) { box = el('div', 'dr-extra'); left.append(box); } return box; };
  const row = (label, n, href, tone) => { const a = el(href ? 'a' : 'div', 'dr-row' + (tone ? ' ' + tone : '')); if (href) a.href = href; a.append(el('span', null, label), el('small', null, String(n))); return a; };
  async function refresh() {
    const host = mount(); if (!host) return;
    try {
      const [feed, m, uni] = await Promise.all([get('/api/kb/feed?limit=200'), get('/api/kb/metrics'), get('/api/graph/unified').catch(() => null)]);
      const day = Date.now() - 86400000; const c = { born: 0, revised: 0, answered: 0, dumps: 0, hands: 0 };
      for (const e of feed.entries || []) { if (Date.parse(e.at) < day) continue; const a = String(e.action || ''); if (/^doc_v1$|^create$/.test(a)) c.born++; else if (/^doc_v\d+$/.test(a)) c.revised++; else if (a === 'answer') c.answered++; else if (a === 'dump') c.dumps++; else if (/hands|replay/.test(a + e.stream)) c.hands++; }
      const dup = new Map(); for (const n of (uni && uni.nodes) || []) { if (!/^(org-|company-|client-|msp-)/.test(String(n.id))) continue; const k = norm(n.name); if (k) dup.set(k, (dup.get(k) || 0) + 1); }
      const dups = [...dup.values()].filter((v) => v > 1).length;
      const health = [['Stale client records', m.msp.stale], ['Missing information', m.msp.missingInfo], ['Open questions', m.msp.openQuestions], ['Drafts to verify', m.documentation.draftDocs], ['Possible duplicates', dups]];
      host.replaceChildren(
        el('div', 'dr-h', 'Movement, last 24 hours'),
        row('Documents born', c.born, 'kb.html#kb-sec-feed'), row('Revised', c.revised, 'kb.html#kb-sec-feed'), row('Questions answered', c.answered, 'kb.html#kb-sec-findings'), row('Notes ingested', c.dumps, 'kb.html#kb-sec-log'), row('Hands activity', c.hands, 'hands.html'),
        el('div', 'dr-h', 'Health'), ...health.map(([l, n]) => row(l, n, n ? 'kb.html#kb-sec-findings' : null, n ? 'warn' : 'ok')));
    } catch {
      // On the public demo there is no backend to wait for; say so, matching app.js demo wording.
      const local = ['127.0.0.1', 'localhost', '::1'].includes(location.hostname);
      host.replaceChildren(el('div', 'dr-h', 'Movement and health'), el('div', 'dr-row', local ? 'Waiting for the backend' : 'DEMO MODE · synthetic data — live movement runs on the local backend'));
    }
  }
  setInterval(() => { if (document.body.classList.contains('legend-open')) refresh(); }, 15000);
  document.getElementById('toggle-legend')?.addEventListener('click', () => setTimeout(refresh, 50));
  setTimeout(refresh, 3000);
})();

/* Ask suggestions: three one-tap prompts above the composer while it is empty. They only fill the box; the person presses Ask. */
(() => {
  'use strict';
  const bar = document.getElementById('askbar'); const input = document.getElementById('askbar-input'); if (!bar || !input) return;
  const row = bar.querySelector('.askbar-row'); if (!row || bar.querySelector('.ask-chips')) return;
  const chips = document.createElement('div'); chips.className = 'ask-chips';
  for (const q of ['What is stale?', 'What changed this week?', 'Which clients are missing info?']) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = q;
    b.addEventListener('click', () => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); });
    chips.append(b);
  }
  row.before(chips);
  const sync = () => { chips.hidden = input.value.trim() !== ''; };
  input.addEventListener('input', sync); sync();
})();
