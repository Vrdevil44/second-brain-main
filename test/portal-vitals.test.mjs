// S1 sync-skeleton acceptance guards — PRE-WRITTEN by Max (non-builder, QA separation).
// The builder RUNS this file (`node --test test/portal-vitals.test.mjs`), never edits it.
// Packet: goals/dream-virtual-brain-build/hidden_files/s1-sync-skeleton-build-packet.md (+R1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VITALS = path.join(ROOT, 'portal', 'vitals.js');
const APP = path.join(ROOT, 'portal', 'app.js');
const UNIVERSE = path.join(ROOT, 'portal', 'universe.js');
const vitalsSrc = () => readFileSync(VITALS, 'utf8');

// ---------- source-scan helpers ----------

// Bodies of every setInterval/setTimeout call (paren-depth scan).
function timerBodies(s) {
  const bodies = [];
  const re = /set(Interval|Timeout)\s*\(/g;
  let m;
  while ((m = re.exec(s))) {
    let i = m.index + m[0].length, depth = 1;
    while (i < s.length && depth > 0) {
      const c = s[i];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      i++;
    }
    bodies.push(s.slice(m.index + m[0].length, i - 1));
  }
  return bodies;
}

// ---------- (b) no stepped DOM writes; transform animation required ----------
test('M6(b): no textContent/innerText/innerHTML/nodeValue writes inside timer callbacks; transform-based animation present', () => {
  const src = vitalsSrc();
  const banned = /(textContent|innerText|innerHTML|nodeValue)\s*=[^=]/;
  for (const body of timerBodies(src)) {
    assert.ok(!banned.test(body), 'banned DOM write inside a setInterval/setTimeout callback');
  }
  assert.ok(/(transform|translateY|\.animate\s*\()/.test(src), 'odometer animation must use transform/translateY/.animate(');
});

// ---------- (c) 60000 sleep threshold lives with classList + sleeping ----------
test('M6(c): 60000 (or 60*1000) co-occurs with classList and sleeping in one function', () => {
  const src = vitalsSrc();
  let ok = false;
  let idx = src.indexOf('sleeping');
  while (idx !== -1 && !ok) {
    const win = src.slice(Math.max(0, idx - 2000), idx + 2000);
    ok = win.includes('classList') && /(60000|60\s*\*\s*1000)/.test(win);
    idx = src.indexOf('sleeping', idx + 1);
  }
  assert.ok(ok, 'expected 60000, classList and sleeping within one function');
});

// ---------- (d) no listeners, no fetch in vitals.js ----------
test('M6(d): vitals.js adds no EventSource and performs no fetch', () => {
  const src = vitalsSrc();
  assert.ok(!src.includes('EventSource'), 'vitals.js must not touch EventSource (M2)');
  assert.ok(!/fetch\s*\(/.test(src), 'vitals.js must not call fetch (M2)');
});

// ---------- (e) app.js diff is additions-only; exports exactly __brainVitals ----------
// M6(e) pins the S1 scene invariant (additions-only app.js change for M1) to the
// commit that landed the S1 product code (2c8c0a2), not to origin/master — later
// scenes (S3's D1 remap) legitimately rewrite handler code. Maintained by Max
// (test author), 2026-10-23, after the S3 build tripped the stale master-diff form.
test('M6(e): portal/app.js diff is additions-only and exports __brainVitals with keys {st, contactAt, live, relations, unlocked}', () => {
  const diff = execFileSync('git', ['diff', '2c8c0a2^', '2c8c0a2', '--', 'portal/app.js'], { cwd: ROOT, encoding: 'utf8' });
  const lines = diff.split('\n');
  const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('---'));
  assert.equal(removed.length, 0, 'app.js diff must be additions-only, removed: ' + removed.slice(0, 3).join(' | '));
  const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  assert.ok(/window\.__brainVitals\s*=\s*Object\.freeze\(/.test(added), 'must export window.__brainVitals = Object.freeze(...)');
  for (const k of ['st', 'contactAt', 'live', 'relations', 'unlocked']) {
    assert.ok(new RegExp('\\b' + k + '\\s*:').test(added), 'export must include key: ' + k);
  }
  const otherExports = (added.match(/window\.__\w+\s*=/g) || []).length;
  assert.equal(otherExports, 1, 'exactly one window.__ export allowed, found ' + otherExports);
});

// ---------- vm harness for behavior tests ----------
function makeEl(id) {
  const classes = new Set();
  const el = {
    id, children: [], style: {}, dataset: {},
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
    },
    _text: '',
    get textContent() { return this._text + this.children.map((c) => (c && c.textContent) || '').join(''); },
    set textContent(v) { this._text = String(v); },
    appendChild(c) { this.children.push(c); return c; },
    setAttribute() {}, removeAttribute() {}, addEventListener() {}, removeEventListener() {},
    querySelectorAll() { return []; },
    querySelector(sel) {
      const m = /^#([\w-]+)$/.exec(sel || '');
      return m ? documentStub.getElementById(m[1]) : null;
    },
    getBoundingClientRect() { return { width: 100, height: 20, left: 0, top: 0 }; },
  };
  return el;
}

function makeHarness(readImpl, { noVitals = false } = {}) {
  let now = 1_000_000;
  const rafQueue = [];
  const timers = [];
  let timerId = 1;
  const errors = [];
  const els = {};
  const documentStub = {
    getElementById: (id) => els[id] || (els[id] = makeEl(id)),
    createElement: () => makeEl(''),
    querySelector: () => null,
    hidden: false, addEventListener() {}, removeEventListener() {},
  };
  const RealDate = Date;
  class FakeDate extends RealDate {
    static now() { return now; }
    constructor(...a) { super(...(a.length ? a : [now])); }
  }
  const sandbox = {
    window: noVitals ? {} : { __brainVitals: { read: readImpl } },
    document: documentStub,
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    setInterval: (cb, ms) => { const id = timerId++; timers.push({ id, cb, at: now + ms, ms }); return id; },
    setTimeout: (cb, ms) => { const id = timerId++; timers.push({ id, cb, at: now + ms, ms: 0 }); return id; },
    clearInterval: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    clearTimeout: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
    Date: FakeDate,
    performance: { now: () => now },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(VITALS, 'utf8'), sandbox, { filename: 'vitals.js' });
  function pump(ms, step = 50) {
    const end = now + ms;
    while (now < end) {
      now += step;
      const due = timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at);
      for (const t of due) {
        try { t.cb(); } catch (e) { errors.push(e); }
        if (t.ms > 0) t.at = now + t.ms;
        else { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }
      }
      const q = rafQueue.splice(0);
      for (const cb of q) { try { cb(now); } catch (e) { errors.push(e); } }
      if (errors.length) throw errors[0];
      if (rafQueue.length === 0 && !timers.some((t) => t.at <= end)) { now = end; break; }
    }
  }
  return { els, pump, setNow: (t) => { now = t; }, getNow: () => now };
}

function cannedRead({ unlocked, contactAt, beat = 100, nodes = 10, relations = 5 }) {
  return () => ({
    st: { beat, nodes, demands: [], inbox: 0, ts: new Date(1_000_000).toISOString() },
    contactAt, live: contactAt > 0, relations: unlocked ? relations : null, unlocked,
  });
}

// ---------- (f) sleep rule: false while locked; true 60 s after unlock w/o contact; false after contact ----------
test('M6(f): sleep rule — never while locked; sleeps 60 s after unlock with no contact; wakes on contact', () => {
  let state = { unlocked: false, contactAt: 1_000_000 };
  const h = makeHarness(() => cannedRead(state)());
  const uni = h.els['universe'] || { classList: { contains: () => false } };
  const graph = h.els['graph'] || { classList: { contains: () => false } };
  const sleeping = () => uni.classList.contains('sleeping') || graph.classList.contains('sleeping');

  h.pump(120_000); // two minutes, locked
  assert.ok(!sleeping(), 'must NOT sleep while locked');

  state = { unlocked: true, contactAt: 1_000_000 }; // unlock anchored here
  h.pump(59_000);
  assert.ok(!sleeping(), 'must NOT sleep before 60 s after unlock');
  h.pump(2_000);
  assert.ok(sleeping(), 'MUST sleep at 60 s after unlock with no contact');
  const strip = h.els['vitals-strip'];
  if (strip) assert.ok(/brain asleep/i.test(strip.textContent), 'strip must say the brain is asleep, got: ' + strip.textContent.slice(0, 80));

  state = { unlocked: true, contactAt: 1_200_000 }; // newer contact
  h.pump(500);
  assert.ok(!sleeping(), 'must wake instantly on newer contact');
});

// ---------- (i) Law-0 round trip: a new beat is visible within the ~1 s bound ----------
test('R2(i): a backend beat reaches the strip within 1000 ms', () => {
  let beat = 100;
  const h = makeHarness(() => cannedRead({ unlocked: true, contactAt: 9_999_999_999, beat })());
  h.pump(600);
  const strip = h.els['vitals-strip'];
  assert.ok(strip, 'strip element #vitals-strip must exist');
  assert.ok(strip.textContent.includes('100'), 'strip must show the current beat, got: ' + strip.textContent.slice(0, 120));
  beat = 101;
  const t0 = h.getNow();
  let seen = false;
  while (h.getNow() - t0 < 1000) {
    h.pump(100);
    if (strip.textContent.includes('101')) { seen = true; break; }
  }
  assert.ok(seen, 'new beat must be visible in the strip within 1000 ms (Law 0)');
});

// ---------- undefined feed: strip shows em-dash, does nothing else ----------
test('M2: undefined window.__brainVitals → strip shows "—" and stays inert', () => {
  const h = makeHarness(null, { noVitals: true });
  h.pump(2000);
  const strip = h.els['vitals-strip'];
  if (strip) assert.ok(strip.textContent.includes('—') || strip.textContent.trim() === '', 'strip must show — with no feed');
});

// ---------- (g) control-parity audit: bound or gap-filed (D2) ----------
test('R2(g): control parity — every space-explorer key is bound or gap-filed; no bound key listed as a gap', () => {
  const appSrc = readFileSync(APP, 'utf8');
  const uniSrc = readFileSync(UNIVERSE, 'utf8');
  const combined = appSrc + '\n' + uniSrc;
  assert.ok(/pointerdown/.test(combined), 'pointer (touch+mouse) handlers must exist');
  assert.ok(/wheel/.test(combined), 'wheel (touchpad pinch) handling must exist');
  assert.ok(/keydown/.test(combined), 'keyboard handlers must exist');
  // Each key: list of regexes (any match = bound). KeyX codes are case-sensitive
  // (\bKeyS\b must not match the word "keys"); e.key comparisons are not.
  const keyRes = [
    ['ArrowKeys', [/Arrow(Up|Down|Left|Right)/]],
    ['W', [/\bKeyW\b/, /e\.key\s*===\s*['"]w['"]/i]],
    ['A', [/\bKeyA\b/, /e\.key\s*===\s*['"]a['"]/i]],
    ['S', [/\bKeyS\b/, /e\.key\s*===\s*['"]s['"]/i]],
    ['D', [/\bKeyD\b/, /e\.key\s*===\s*['"]d['"]/i]],
    ['Q', [/\bKeyQ\b/, /e\.key\s*===\s*['"]q['"]/i]],
    ['E', [/\bKeyE\b/, /e\.key\s*===\s*['"]e['"]/i]],
    ['+', [/e\.key\s*===\s*['"]\+['"]/, /e\.key\s*===\s*['"]=['"]/]],
    ['-', [/e\.key\s*===\s*['"]-['"]/, /e\.key\s*===\s*['_"]/]],
    ['F', [/\bKeyF\b/, /e\.key\s*===\s*['"]f['"]/i]],
    ['Enter', [/['"]Enter['"]/]],
    ['Escape', [/Escape/]],
    ['Tab', [/['"]Tab['"]/]],
    ['?', [/['"]\?['"]/, /key map/i]],
  ];
  const bound = new Set();
  const unbound = new Set();
  for (const [name, res] of keyRes) (res.some((re) => re.test(combined)) ? bound : unbound).add(name);
  const gapFile = path.join(ROOT, 'portal', 'controls-gap-s1.md');
  if (unbound.size > 0) {
    assert.ok(existsSync(gapFile), 'missing keys must be gap-filed in portal/controls-gap-s1.md: ' + [...unbound].join(', '));
    const bullets = readFileSync(gapFile, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '))
      .map((l) => l.slice(2).split(':')[0].trim());
    const listed = new Set(bullets);
    for (const name of unbound) assert.ok(listed.has(name), 'gap file must list the unbound key: ' + name);
    for (const name of bound) assert.ok(!listed.has(name), 'gap file must NOT list the bound key: ' + name);
  }
  // unbound.size === 0 → no gap file required; nothing to assert.
});

// ---------- (h) not a game (D3): reviewer-set regex, 'level' excluded ----------
test('R2(h): no game mechanics — reviewer regex has zero matches in new code', () => {
  const banned = /\b(score|reward|streak|achievement|xp|points|combo|high ?score|game ?over)\b/i;
  assert.ok(!banned.test(vitalsSrc()), 'vitals.js must contain no game tokens');
  const diff = execFileSync('git', ['diff', 'origin/master', '--', 'portal/app.js'], { cwd: ROOT, encoding: 'utf8' });
  const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  assert.ok(!banned.test(added.replace(/\.score\b/g, '')), 'app.js additions must contain no game tokens');
});

// ---------- (D1) binding-audit artifact exists ----------
test('R1.1(D1): portal/binding-audit-s1.md exists with one row per displayed value', () => {
  const f = path.join(ROOT, 'portal', 'binding-audit-s1.md');
  assert.ok(existsSync(f), 'builder must write portal/binding-audit-s1.md');
  const src = readFileSync(f, 'utf8');
  const rows = src.split('\n').filter((l) => l.trim().startsWith('|')).length;
  assert.ok(rows >= 3, 'audit must contain a table with rows, found ' + rows);
});
