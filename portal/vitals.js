// Vitals strip + freshness guard. Reads ONLY window.__brainVitals.read() (app.js export):
// no listeners on the feed, no network, no timers. Digits roll with compositor-only transforms.
(function () {
  'use strict';
  var POLL_MS = 250;
  var LABELS = [['facts', 'Facts'], ['relations', 'Relations'], ['beats', 'Beats'], ['demands', 'Open demands'], ['gate', 'Gate queue']];
  var DASH = '—';

  var root = document.getElementById('vitals-strip');
  if (!root) {
    root = document.createElement('div');
    root.id = 'vitals-strip';
    if (document.body) document.body.appendChild(root);
  }
  var uni = document.getElementById('universe');
  var cvs = document.getElementById('graph');
  var reduce = false;
  try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}

  function css(el, o) { for (var k in o) el.style[k] = o[k]; }
  css(root, { position: 'fixed', top: '64px', left: 'calc(var(--col-w, 344px) + 32px)', right: '16px', zIndex: '6', pointerEvents: 'none', display: 'flex', flexWrap: 'wrap', gap: '4px 16px', boxSizing: 'border-box', padding: '4px 10px', background: 'var(--surface-2)', borderRadius: 'var(--radius-sm)', fontSize: '12.5px', lineHeight: '1.4', color: '#a3a6b8', letterSpacing: '.02em' });
  root.setAttribute('role', 'status');
  root.setAttribute('aria-label', 'Brain vitals');

  // One metric = label + a row of single-glyph columns; only the changed columns roll.
  function metric(label) {
    var box = document.createElement('span');
    var lab = document.createElement('span');
    var val = document.createElement('span');
    lab.textContent = label + ' ';
    css(val, { display: 'inline-flex', overflow: 'hidden', height: '1.4em', color: '#e9eaf2', fontVariantNumeric: 'tabular-nums' });
    box.appendChild(lab);
    box.appendChild(val);
    root.appendChild(box);
    return { val: val, cols: [], text: null };
  }

  function roll(col, glyph, dir) {
    var old = col.textContent;
    col.textContent = glyph;
    if (reduce || typeof col.animate !== 'function' || old === '' || old === glyph) return;
    var ghost = document.createElement('span');
    ghost.textContent = old;
    css(ghost, { position: 'absolute', left: '0', top: '0' });
    col.appendChild(ghost);
    var opts = { duration: 600, easing: 'cubic-bezier(.2,.8,.2,1)' };
    col.animate([{ transform: 'translateY(' + (dir * 100) + '%)' }, { transform: 'translateY(0)' }], opts);
    var a = ghost.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(' + (-dir * 100) + '%)' }], opts);
    a.onfinish = function () { if (ghost.parentNode) ghost.parentNode.removeChild(ghost); };
  }

  function setValue(m, text) {
    if (m.text === text) return;
    var dir = (m.text && +text > +m.text) ? 1 : -1;
    m.text = text;
    while (m.cols.length < text.length) {
      var c = document.createElement('span');
      css(c, { position: 'relative', display: 'inline-block', textAlign: 'center' });
      m.val.appendChild(c);
      m.cols.push(c);
    }
    for (var i = 0; i < m.cols.length; i++) {
      var g = i < text.length ? text.charAt(i) : '';
      if (m.cols[i].textContent !== g) roll(m.cols[i], g, dir);
    }
  }

  var metrics = LABELS.map(function (l) { var m = metric(l[1]); setValue(m, DASH); return m; });
  var syncEl = document.createElement('span');
  root.appendChild(syncEl);

  function num(v) { return (typeof v === 'number' && isFinite(v)) ? String(Math.round(v)) : DASH; }

  function ageSecs(st, contactAt, now) {
    var ts = [st && Date.parse(st.ts), st && st.sync && Date.parse(st.sync.at), contactAt > 0 ? contactAt : NaN].filter(Number.isFinite);
    if (!ts.length) return null;
    return Math.max(0, Math.floor((now - Math.max.apply(null, ts)) / 1000));
  }

  var unlockedAt = 0;
  var sleeping = false;

  // Sleep ONLY when unlocked and 60 s have passed since the later of last contact / first-seen-unlocked.
  function applySleep(v, now) {
    if (v.unlocked && !unlockedAt) unlockedAt = now;
    var asleep = !(v.gateOff && !v.hasToken) && !!v.unlocked && now - Math.max(v.contactAt || 0, unlockedAt) >= 60000;
    if (asleep !== sleeping) {
      sleeping = asleep;
      if (uni) uni.classList.toggle('sleeping', asleep);
      if (cvs) cvs.classList.toggle('sleeping', asleep);
    }
    return asleep;
  }

  var syncText = null;
  function render(v, now) {
    var st = v && v.st;
    var vals = [
      v && v.demo && typeof v.facts === 'number' ? num(v.facts) : (v && v.census && v.census.facts ? num(v.census.facts.live) : (st && st.facts_source === 'census' ? num(st.facts) : DASH)),
      v && v.relations === null ? DASH : num(v && v.relations),
      st && num(st.beat),
      st && typeof st.demands_open === 'number' && isFinite(st.demands_open) ? String(Math.round(st.demands_open)) : (st && Array.isArray(st.demands) ? String(st.demands.length) : DASH),
      st && num(st.inbox),
    ];
    for (var i = 0; i < metrics.length; i++) setValue(metrics[i], vals[i] || DASH);
    var age = v ? ageSecs(st, v.contactAt, now) : null;
    var a = age === null ? DASH : age + 's';
    var t = (v && v.demo) ? 'Local demo · synthetic data' : (sleeping ? 'brain asleep · sync age ' + a : (age === null ? 'Sync age ' + DASH : 'Sync age ' + age + 's ago'));
    if (t !== syncText) { syncText = t; syncEl.textContent = t; }
  }

  var last = -Infinity;
  function tick() {
    requestAnimationFrame(tick);
    var now = Date.now();
    if (now - last < POLL_MS) return;
    last = now;
    var feed = window.__brainVitals;
    var v = null;
    try { v = feed && typeof feed.read === 'function' ? feed.read() : null; } catch (e) { v = null; }
    if (v) applySleep(v, now);
    render(v, now);
  }
  requestAnimationFrame(tick);
})();
