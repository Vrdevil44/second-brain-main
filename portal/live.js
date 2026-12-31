/* Live link: ONE EventSource to the backend stream plus a light change watcher.
 * - Chip: LIVE (stream delivering), RECONNECTING (retry ladder 2s, 5s, 15s, 60s), BOX OFFLINE (no stream, 3+ failures).
 * - On a backend change (summary differs) the core pulses and the needs-you line refreshes, no page reload.
 * Honest: the stream carries beats and state; msp and doc writes do not broadcast yet, so changes are seen by
 * comparing the summary every 8 seconds while the box answers. */
(() => {
  'use strict';
  const base = (window.BRAIN_CONFIG && window.BRAIN_CONFIG.MSP_BASE) || 'http://127.0.0.1:3000';
  // Public demo host: no backend is attached by design, so never dial the
  // loopback stream or claim RECONNECTING; the honest chip state is DEMO.
  const demoHost = /\.github\.io$/.test(location.hostname) || /[?&]demo=1\b/.test(location.search);
  const LADDER = [2000, 5000, 15000, 60000];
  let es = null; let failures = 0; let lastAt = 0; let open = false; let lastSummary = null; let watchBusy = false;
  const chip = document.createElement('span');
  chip.id = 'live-chip'; chip.className = 'live-chip'; chip.setAttribute('role', 'status'); chip.dataset.state = 'connecting'; chip.textContent = 'connecting…';
  const bar = document.querySelector('.topbar-actions');
  if (bar) bar.insertBefore(chip, bar.firstChild); else document.body.append(chip);

  function paint() {
    let state = 'live'; let text = 'LIVE';
    if (demoHost) { state = 'off'; text = 'DEMO'; }
    else if (!open && failures >= 3) { state = 'off'; text = 'BOX OFFLINE'; }
    else if (!open) { state = 'retry'; text = 'RECONNECTING'; }
    chip.dataset.state = state; chip.textContent = text;
    chip.title = state === 'live' ? 'Connected to ' + base + '. Last event ' + Math.max(0, Math.round((Date.now() - lastAt) / 1000)) + 's ago. Changes show without a reload.'
      : state === 'retry' ? 'Lost the stream, retrying. What you see may be out of date.' : (demoHost ? 'Public demo: a recorded synthetic copy. No live backend is attached.' : 'The box is not answering. You are looking at the baked synthetic graph.');
  }
  let docT = null;
  function connect() {
    if (typeof EventSource !== 'function') { chip.dataset.state = 'off'; chip.textContent = 'LOCAL'; chip.title = 'This browser has no live stream. Showing local synthetic data.'; return; }
    try { es = new EventSource(base + '/api/stream'); } catch { retry(); return; }
    const alive = () => { open = true; failures = 0; lastAt = Date.now(); paint(); };
    for (const name of ['state', 'beat', 'graph', 'ping']) es.addEventListener(name, alive);
    es.addEventListener('graph', () => { clearTimeout(docT); docT = setTimeout(() => { if (typeof window.__refreshDocWorld === 'function') window.__refreshDocWorld(); }, 600); });
    es.onopen = alive;
    es.onerror = () => { try { es.close(); } catch { /* already closed */ } es = null; open = false; failures++; paint(); retry(); };
  }
  // The v2 event store: every appended event refreshes the documentation world, the needs-you line and pulses the core.
  let v2T = null; let v2es = null;
  function connectV2() {
    if (v2es || typeof EventSource !== 'function') return;
    try { v2es = new EventSource(base + '/api/v2/stream'); } catch { return; }
    v2es.addEventListener('event', () => {
      lastAt = Date.now(); open = true; failures = 0; paint();
      clearTimeout(v2T); v2T = setTimeout(() => {
        if (typeof window.__refreshDocWorld === 'function') window.__refreshDocWorld();
        if (typeof window.__refreshNeedsYou === 'function') window.__refreshNeedsYou();
        try { if (window.BrainUniverse && window.BrainUniverse.syncSweep) window.BrainUniverse.syncSweep(); } catch { /* scene not ready */ }
        chip.dataset.pulse = '1'; setTimeout(() => { delete chip.dataset.pulse; }, 1500);
      }, 700);
    });
    v2es.onerror = () => { try { v2es.close(); } catch { /* closed */ } v2es = null; setTimeout(connectV2, 15000); };
  }
  function retry() { setTimeout(connect, LADDER[Math.min(failures, LADDER.length) - 1] || LADDER[0]); }

  async function watch() {
    if (watchBusy) return; watchBusy = true;
    try {
      const r = await fetch(base + '/api/msp/summary', { cache: 'no-store' }); if (!r.ok) throw new Error('x');
      const j = await r.json(); const sig = [j.totalRecords, j.fresh, j.stale, j.missingInfo, j.openQuestions, j.changelogTotal].join('|');
      if (lastSummary !== null && sig !== lastSummary) {
        try { if (window.BrainUniverse && window.BrainUniverse.syncSweep) window.BrainUniverse.syncSweep(); } catch { /* scene not ready */ }
        if (typeof window.__refreshNeedsYou === 'function') window.__refreshNeedsYou();
        chip.dataset.pulse = '1'; setTimeout(() => { delete chip.dataset.pulse; }, 1500);
      }
      lastSummary = sig; if (!open && es === null && failures === 0) connect();
    } catch { /* offline is shown by the stream chip */ }
    finally { watchBusy = false; }
  }
  if (demoHost) paint();
  else { connect(); connectV2(); watch(); setInterval(watch, 8000); setInterval(paint, 5000); }
})();
