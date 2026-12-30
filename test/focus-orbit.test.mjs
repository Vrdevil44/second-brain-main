/**
 * test/focus-orbit.test.mjs
 *
 * FOCUS-ORBIT PROTOTYPE — written by the QA lane BEFORE the build
 * (QA separation; the builder runs this file, never edits it).
 * Brain-core lane, backlog item 12; portal-face design §3
 * (hidden_files/portal-face-design-2026-11-15.md) + owner FOCUS DEPTH
 * amendment (backlog, 2026-11-15 22:28 point 4).
 *
 * Executes the real portal/universe.js against the real portal/graph.json
 * in a vm with DOM/Three stubs (harness style copied from
 * test/portal-sparks-live-repro.test.mjs), and probes the orbit through
 * the existing tap/pinch focus path. No product file is touched.
 *
 * PINNED DEFINITIONS (the contract the builder implements on
 * window.BrainUniverse):
 *  D1  ORBIT_PROTOTYPE_ID === 'topic-money' — ONE constant gates the
 *      prototype, so removal/extension is one line. No other node gets it.
 *      (Design §3: node topic-money only, label "Money". The graph today
 *      carries 103 facts on it — design said 101; the tests pin the RULE,
 *      not the count, and compute expectations from node.facts[].)
 *  D2  Trigger = the node BECOMES the focused node through the EXISTING
 *      tap/pinch focus path: BU.selectNode(id) (tap) or BU.focusNode(id)
 *      (pinch/zoom, camera + tap). Hover alone is NOT focus — no ring.
 *      Camera distance is not a separate gate: "focused" is the level.
 *      (FOCUS DEPTH: at the zoomed-in/focused level the focused node's own
 *      facts become visible as tiny sub-nodes — the chips ARE that surface.)
 *  D3  Count: up to 12 chips on desktop; up to 8 at the phone breakpoint
 *      (matchMedia max-width: 640px — the same breakpoint the motion
 *      budget in universe.js uses). topic-money carries far more facts
 *      than either cap, so both caps bind exactly: 12 / 8.
 *  D4  Selection is DATA, checkable: MOST RECENT 12 BY FACT DATE
 *      (8 on mobile). Tie note: the 12th and 13th facts on the live
 *      graph both date 2026-11-12, so the pin is the no-strictly-newer
 *      property (no excluded fact is strictly newer than any shown chip),
 *      NOT an exact id set; plus determinism across re-focus.
 *  D5  Chip text comes ONLY from the node's real facts — never invented
 *      text. Chip text = the fact's SHORT FORM + its date, from
 *      node.facts[] (the same records the node panel lists — one source).
 *      Short form = the fact's `label` (the truncated form in graph.json;
 *      every label is a prefix of its `text`, which is the full essay form
 *      the panel body shows). Pinned: chip.text contains the fact's label
 *      verbatim AND its date verbatim, stays short (label + date +
 *      separator), and chip.factId resolves to a real fact in node.facts[].
 *  D6  Chips face the camera (sprites) and sit spread on a slow ring
 *      around the node in the live layer. Ring rotation is PRESENTATIONAL
 *      only (it represents nothing, same class as camera fly-to): the
 *      chip SET must not move while the ring turns.
 *  D7  Chips dim with the EXISTING focus dimming rules (universe.js:
 *      DIM = 0.15, DIM_HOVER = 0.10): full-bright (1) while their node
 *      is the focus anchor, DIM_HOVER while another node anchors a hover.
 *      Hover is not defocus — the ring stays up, dimmed.
 *  D8  Exit: defocus (BU.clearSelection) removes the ring INSTANTLY
 *      (no frames pumped); focusing any other node drops it too.
 *  D9  Mobile legibility gate, as a STATIC rule: ORBIT_MIN_SPRITE_SCALE
 *      is a positive number (minimum sprite scale at the phone camera
 *      distance); every rendered chip's scale is >= it; if the gate
 *      cannot be met the ring is suppressed (active false) rather than
 *      rendering illegible chips. The scale formula itself is the
 *      builder's; the invariant is pinned here.
 *  D10 (FOCUS DEPTH) The chips are the focused node's facts as tiny
 *      sub-nodes — covered by D2 (only at the focused level) + D5
 *      (only real facts). Item 12 still stops for the owner's judgment
 *      after the topic-money proof; the prototype does not spread.
 *  D11 Camera-distance suppression gate (ORBIT_MAX_CAM_DIST = 600
 *      world units, camera to target): beyond 600 the ring is
 *      SUPPRESSED, not shrunk — getOrbitState() returns active false,
 *      suppressed true, chips [], nodeId still 'topic-money' (the
 *      selection is untouched; only the rendering is gated), and the
 *      layer is cleared. Zooming back inside 600 re-renders the ring
 *      (active true, full chip set) without re-selecting — the selection
 *      never leaves topic-money. The gate is re-evaluated on the focus
 *      funnel (updateFocus/syncOrbit), so a camera move alone does not
 *      flip it; a focus-path call (re-tap of the focused node) drives
 *      the re-check. FAIL-FIRST: without the gate, syncOrbit would
 *      build the layer at any distance and getOrbitState() would return
 *      active true with 12 chips at z = 700, failing every assertion
 *      in the far-camera leg.
 *
 * CONTRACT probed on window.BrainUniverse (builder implements these):
 *  BU.ORBIT_PROTOTYPE_ID, BU.ORBIT_MAX_CHIPS (= 12),
 *  BU.ORBIT_MOBILE_MAX_CHIPS (= 8), BU.ORBIT_MIN_SPRITE_SCALE (> 0),
 *  BU.getOrbitState() -> { active, nodeId, chips, mobile, suppressed,
 *    rotation } with chips = [{ factId, text, date, angle, scale,
 *    opacity, facing }] (facing === 'camera', or billboard === true).
 *  getOrbitState() may return null when inactive (read as inactive).
 *
 * FAIL-FIRST: on HEAD (a5ee2ff) every test below fails with the
 * missing-feature signal (undefined constant / getOrbitState is not a
 * function). A passing test on unbuilt code would be a bad test — there
 * is deliberately no passing setup test in this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');
const GRAPH = JSON.parse(readFileSync(path.join(ROOT, 'portal', 'graph.json'), 'utf8'));

// ---------- fake geometry / material / mesh (copied from the sparks repro) ---
class FakeAttr {
  constructor(array, itemSize) { this.array = array; this.itemSize = itemSize; this.needsUpdate = false; }
  setUsage() {}
}
class FakeGeo {
  constructor() { this.attributes = { position: new FakeAttr(new Float32Array(12), 3) }; this.boundingSphere = null; }
  clone() { const g = new FakeGeo(); g.attributes = this.attributes; return g; }
  computeBoundingSphere() { this.boundingSphere = { radius: 1 }; }
  scale() {}
  setAttribute(name, attr) { this.attributes[name] = attr; }
  setDrawRange() {}
  dispose() {}
}
class FakeMat { clone() { return new FakeMat(); } dispose() {} }
class FakeMesh { constructor(geo, mat) { this.geometry = geo; this.material = mat; this.isMesh = true; } }

// ---------- fake DOM ----------------------------------------------------------
class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.style = { setProperty() {}, removeProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() { return false; }, contains() { return false; } };
    this.dataset = {};
    this.hidden = false;
    this.textContent = '';
    this.value = '';
    this.className = '';
    this.clientWidth = 1200; this.clientHeight = 800;
    this._listeners = {};
  }
  append(...kids) { this.children.push(...kids); }
  appendChild(k) { this.children.push(k); return k; }
  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  removeEventListener() {}
  setAttribute() {}
  getAttribute() { return null; }
  removeAttribute() {}
  querySelector() { return new FakeEl('span'); }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return { width: 1200, height: 800, top: 0, left: 0, right: 1200, bottom: 800 }; }
  focus() {} blur() {} remove() {} click() {}
}

// ---------- fake force graph ----------------------------------------------------
function makeGraph(registry) {
  const store = { data: { nodes: [], links: [] }, particles: null };
  // Harness camera position, mutable: D11 drives it past
  // ORBIT_MAX_CAM_DIST (600). camera() returns the SAME position object
  // every call, so the engine's cameraDistToTarget() sees the move.
  const camPos = { x: 0, y: 0, z: 400 };
  const target = {
    graphData(d) {
      if (d === undefined) return store.data;
      store.data = d;
      for (const n of d.nodes || []) if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
      return proxy;
    },
    scene() { return { add() {}, remove() {} }; },
    cameraPosition() { return proxy; },
    camera() { return { position: camPos }; },
    setCamPos(x, y, z) { camPos.x = x; camPos.y = y; camPos.z = z; return proxy; },
    controls() { return { target: { x: 0, y: 0, z: 0 } }; },
    refresh() { return proxy; },
    linkDirectionalParticles(v) { if (v === undefined) return store.particles; store.particles = v; return proxy; },
    onNodeHover(fn) { registry.hover = fn; return proxy; },
    onNodeClick(fn) { registry.click = fn; return proxy; },
    onLinkHover(fn) { registry.linkHover = fn; return proxy; },
    onBackgroundClick(fn) { registry.bgClick = fn; return proxy; },
    d3Force() { const f = { strength() { return f; }, distance() { return f; }, radius() { return f; }, iterations() { return f; } }; return f; },
    controls2() { return {}; },
    renderer() { return { setPixelRatio() {}, domElement: new FakeEl('canvas') }; },
  };
  const proxy = new Proxy(target, {
    get(t, prop) { if (prop in t) return t[prop]; return () => proxy; },
    set(t, prop, v) { t[prop] = v; return true; },
  });
  return proxy;
}

// ---------- vm boot (one context per breakpoint) --------------------------------
// matchMedia is per-boot: the mobile boot reports max-width: 640px matches,
// so the engine's own breakpoint detection (motion.mql) engages at init.
function boot(mobileMatches) {
  const rafQueue = [];
  const intervals = [];
  const registry = {};
  const graph = makeGraph(registry);
  const documentStub = new FakeEl('#document');
  documentStub.createElement = (tag) => new FakeEl(tag);
  documentStub.createElementNS = (ns, tag) => new FakeEl(tag);
  documentStub.hidden = false;
  documentStub.body = new FakeEl('body');
  documentStub.documentElement = new FakeEl('html');

  let fakeNow = 1_000_000;
  const mql = {
    matches: !!mobileMatches,
    _listeners: [],
    addEventListener(t, fn) { if (t === 'change') this._listeners.push(fn); },
    removeEventListener(t, fn) { const i = this._listeners.indexOf(fn); if (i >= 0) this._listeners.splice(i, 1); },
    addListener(fn) { this._listeners.push(fn); },
    removeListener(fn) { const i = this._listeners.indexOf(fn); if (i >= 0) this._listeners.splice(i, 1); },
  };
  const ctx = {
    console,
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); if (t.unref) t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    performance: { now: () => fakeNow },
    document: documentStub,
    navigator: { maxTouchPoints: 0 },
    devicePixelRatio: 1,
    matchMedia: () => mql,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    ForceGraph3D: () => () => graph,
    addEventListener: () => {},
    removeEventListener: () => {},
    innerWidth: mobileMatches ? 390 : 1200,
    innerHeight: mobileMatches ? 844 : 800,
    fetch: () => new Promise(() => {}),
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(UNI, ctx, { filename: 'universe.js' });
  const BU = ctx.window.BrainUniverse;

  function pumpFrames(n, stepMs = 16.7) {
    for (let i = 0; i < n; i++) {
      fakeNow += stepMs;
      const q = rafQueue.splice(0, rafQueue.length);
      for (const cb of q) { try { cb(fakeNow); } catch (e) { /* harness: frame errors are not the subject */ } }
    }
  }
  function runIntervals() { for (const iv of intervals) { try { iv.fn(); } catch (e) { /* ditto */ } } }

  const data = JSON.parse(JSON.stringify(GRAPH));
  BU.init(new FakeEl('div'), data, {});
  pumpFrames(10);
  return { BU, registry, graph, pumpFrames, runIntervals };
}

const desktop = boot(false);
const mobile = boot(true);

// ---------- graph facts used below --------------------------------------------------
const MONEY = GRAPH.nodes.find((n) => n.id === 'topic-money');
const MONEY_FACTS = MONEY ? MONEY.facts || [] : [];
const MONEY_BY_ID = new Map(MONEY_FACTS.map((f) => [f.id, f]));
// Another fact-carrying thing node (not the prototype) for the D8b probe.
const OTHER_FACT_NODE = GRAPH.nodes.find((n) =>
  n.id !== 'topic-money' && Array.isArray(n.facts) && n.facts.length > 0);

// Strict probe: getOrbitState MUST exist on the built engine. Calling a
// missing function throws TypeError — that IS the fail-first signal, so
// there is deliberately no optional chaining on the call itself. A null
// return is tolerated as "inactive" (the only shape freedom allowed).
function orbitState(env) {
  const s = env.BU.getOrbitState();
  if (s == null) return { active: false, nodeId: null, chips: [], mobile: false, suppressed: false, rotation: 0 };
  return {
    active: !!s.active,
    nodeId: s.nodeId ?? null,
    chips: Array.isArray(s.chips) ? s.chips : [],
    mobile: !!s.mobile,
    suppressed: !!s.suppressed,
    rotation: typeof s.rotation === 'number' ? s.rotation : 0,
  };
}

// D4: most-recent-by-date, tiebreak-agnostic. No excluded fact may be
// strictly newer than any shown chip (ISO dates compare lexicographically).
function assertMostRecent(chips, wantCount) {
  assert.equal(chips.length, wantCount,
    `want ${wantCount} chips, got ${chips.length}`);
  assert.equal(new Set(chips.map((c) => c.factId)).size, chips.length,
    'chip fact ids must be unique');
  const chipDates = chips.map((c) => {
    const f = MONEY_BY_ID.get(c.factId);
    assert.ok(f, `chip fact ${c.factId} is not a fact of topic-money`);
    return f.date || '';
  });
  const minChip = chipDates.slice().sort()[0];
  for (const f of MONEY_FACTS) {
    if (chips.some((c) => c.factId === f.id)) continue;
    assert.ok((f.date || '') <= minChip,
      `excluded fact ${f.id} dated ${f.date} is strictly newer than a shown chip (oldest shown ${minChip}) — selection is not most-recent-by-date`);
  }
}

// D5: chip text = the fact's short form (label) + its date, nothing invented.
function assertChipText(chips) {
  for (const c of chips) {
    const f = MONEY_BY_ID.get(c.factId);
    assert.ok(f, `chip ${c.factId} has no fact in node.facts[] — invented text`);
    assert.equal(c.date, f.date, `chip for ${f.id} must carry the fact's date`);
    assert.ok(typeof c.text === 'string' && c.text.length > 0,
      `chip for ${f.id} has no text`);
    assert.ok(c.text.includes(f.label),
      `chip text for ${f.id} must contain the fact's short form (label) verbatim`);
    assert.ok(c.text.includes(f.date),
      `chip text for ${f.id} must contain the fact's date`);
    assert.ok(c.text.length <= f.label.length + (f.date || '').length + 6,
      `chip text for ${f.id} must stay the short form + date, not the full text (len ${c.text.length} vs label ${f.label.length} + date)`);
  }
}

function focusMoney(env) {
  env.BU.clearSelection();
  env.BU.selectNode('topic-money');
  assert.equal(env.BU.getSelectedId(), 'topic-money', 'tap path focuses topic-money');
  const st = orbitState(env);
  assert.equal(st.active, true, 'ring active once topic-money is the focused node');
  assert.equal(st.nodeId, 'topic-money', 'ring belongs to the focused node');
  return st;
}

// ---------- D1: the single constant --------------------------------------------------
test('D1: single prototype constant — topic-money only, caps 12 / 8, legibility floor', () => {
  assert.ok(desktop.BU.isReady(), 'engine ready on the real graph');
  assert.equal(desktop.BU.ORBIT_PROTOTYPE_ID, 'topic-money',
    'one constant gates the prototype (removal/extension is one line)');
  assert.equal(desktop.BU.ORBIT_MAX_CHIPS, 12, 'desktop chip cap is 12');
  assert.equal(desktop.BU.ORBIT_MOBILE_MAX_CHIPS, 8, 'phone chip cap is 8');
  assert.ok(typeof desktop.BU.ORBIT_MIN_SPRITE_SCALE === 'number' && desktop.BU.ORBIT_MIN_SPRITE_SCALE > 0,
    'legibility floor is a positive number (minimum sprite scale at the phone camera distance)');
  assert.ok(MONEY && MONEY.label === 'Money' && MONEY_FACTS.length > 12,
    `topic-money ("Money") must carry more facts than either cap so both caps bind (has ${MONEY_FACTS.length})`);
});

// ---------- D2: the focus-path trigger --------------------------------------------------
test('D2a: tap focus (selectNode) raises the ring on topic-money', () => {
  const st = focusMoney(desktop);
  assert.equal(st.chips.length, Math.min(12, MONEY_FACTS.length),
    'up to 12 chips on desktop');
  desktop.BU.clearSelection();
});

test('D2b: pinch/zoom focus (focusNode) raises the ring on topic-money', () => {
  desktop.BU.clearSelection();
  assert.equal(desktop.BU.focusNode('topic-money'), true, 'focusNode accepts topic-money');
  assert.equal(desktop.BU.getSelectedId(), 'topic-money', 'pinch/zoom path focuses topic-money');
  const st = orbitState(desktop);
  assert.equal(st.active, true, 'ring active once topic-money is the focused node');
  assert.equal(st.nodeId, 'topic-money', 'ring belongs to the focused node');
  assert.equal(st.chips.length, Math.min(12, MONEY_FACTS.length),
    'up to 12 chips on desktop');
  desktop.BU.clearSelection();
});

test('D2c: hover alone is not focus — no ring', () => {
  desktop.BU.clearSelection();
  const node = desktop.graph.graphData().nodes.find((n) => String(n.id) === 'topic-money');
  assert.ok(node && typeof desktop.registry.hover === 'function', 'hover handler captured');
  desktop.registry.hover(node);
  assert.equal(desktop.BU.getSelectedId(), null, 'hover does not select');
  assert.equal(orbitState(desktop).active, false, 'hover alone must not raise the ring');
  desktop.registry.hover(null);
});

// ---------- D3/D4: count + most-recent selection --------------------------------------------------
test('D4: chips are the most recent 12 by fact date, deterministic across re-focus', () => {
  const first = focusMoney(desktop);
  assertMostRecent(first.chips, Math.min(12, MONEY_FACTS.length));
  const idsFirst = first.chips.map((c) => c.factId).sort().join(',');
  desktop.BU.clearSelection();
  const second = focusMoney(desktop);
  assertMostRecent(second.chips, Math.min(12, MONEY_FACTS.length));
  assert.equal(second.chips.map((c) => c.factId).sort().join(','), idsFirst,
    'same graph, same 12 facts every time — selection is deterministic, not a fresh draw');
  desktop.BU.clearSelection();
});

// ---------- D5: chip text from real facts only --------------------------------------------------
test('D5: chip text is the fact short form + date, from node.facts[] only', () => {
  const st = focusMoney(desktop);
  assertChipText(st.chips);
  desktop.BU.clearSelection();
});

// ---------- D6: sprites face camera, rotation is presentation --------------------------------------------------
test('D6a: chips face the camera and spread around the ring', () => {
  const st = focusMoney(desktop);
  for (const c of st.chips) {
    assert.ok(c.facing === 'camera' || c.billboard === true,
      `chip ${c.factId} must face the camera (sprite)`);
    assert.ok(typeof c.angle === 'number' && Number.isFinite(c.angle)
      && c.angle >= 0 && c.angle < 2 * Math.PI,
      `chip ${c.factId} angle must be a ring position in [0, 2pi)`);
  }
  // Spread: no empty hemisphere — every gap between consecutive sorted
  // angles is < pi.
  const angles = st.chips.map((c) => c.angle).sort((a, b) => a - b);
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i];
    const b = angles[(i + 1) % angles.length];
    const gap = (b - a + 2 * Math.PI) % (2 * Math.PI);
    assert.ok(gap > 0 && gap < Math.PI,
      `chips must spread around the ring (gap ${gap.toFixed(2)} rad after angle ${a.toFixed(2)})`);
  }
  desktop.BU.clearSelection();
});

test('D6b: ring rotation is presentational — membership never moves while it turns', () => {
  const before = focusMoney(desktop);
  const idsBefore = before.chips.map((c) => c.factId).sort().join(',');
  const rotBefore = before.rotation;
  const anglesBefore = before.chips.map((c) => c.angle).sort((a, b) => a - b);
  desktop.pumpFrames(120);
  const after = orbitState(desktop);
  assert.equal(after.active, true, 'ring still up after frames');
  assert.equal(after.chips.length, before.chips.length, 'chip count stable across frames');
  assert.equal(after.chips.map((c) => c.factId).sort().join(','), idsBefore,
    'rotation must not change WHICH facts show — membership is data, rotation is presentation');
  const anglesAfter = after.chips.map((c) => c.angle).sort((a, b) => a - b);
  const rotated = after.rotation !== rotBefore
    || anglesAfter.some((a, i) => a !== anglesBefore[i]);
  assert.ok(rotated, 'the ring rotates (rotation value or chip angles advance over 120 frames)');
  desktop.BU.clearSelection();
});

// ---------- D7: dimming follows the existing focus rules --------------------------------------------------
test('D7: chips dim with the existing focus dimming rules', () => {
  const st = focusMoney(desktop);
  for (const c of st.chips) {
    assert.equal(c.opacity, 1, `chip ${c.factId} renders full-bright while its node is focused`);
  }
  // Hover-anchor another node: the focus pass dims everything outside the
  // hover neighbourhood to DIM_HOVER (universe.js: 0.10). Hover is not
  // defocus, so the ring stays up — dimmed.
  const core = desktop.graph.graphData().nodes.find((n) => String(n.id) === 'core');
  assert.ok(core && typeof desktop.registry.hover === 'function', 'hover handler captured');
  desktop.registry.hover(core);
  const dimmed = orbitState(desktop);
  assert.equal(dimmed.active, true, 'hover is not defocus: the ring stays up');
  for (const c of dimmed.chips) {
    assert.equal(c.opacity, 0.10, `chip ${c.factId} dims to DIM_HOVER while another node anchors the hover`);
  }
  desktop.registry.hover(null);
  const restored = orbitState(desktop);
  for (const c of restored.chips) {
    assert.equal(c.opacity, 1, `chip ${c.factId} returns to full-bright when the hover lifts`);
  }
  desktop.BU.clearSelection();
});

// ---------- D8: exit --------------------------------------------------
test('D8a: defocus removes the ring instantly', () => {
  focusMoney(desktop);
  desktop.BU.clearSelection();
  // No pumpFrames: removal is instant, not animated out.
  const st = orbitState(desktop);
  assert.equal(st.active, false, 'clearSelection must drop the ring at once');
  assert.equal(st.chips.length, 0, 'no chips linger after defocus');
});

test('D8b: no other node gets a ring', () => {
  desktop.BU.clearSelection();
  desktop.BU.selectNode('core');
  assert.equal(desktop.BU.getSelectedId(), 'core', 'core focuses');
  assert.equal(orbitState(desktop).active, false, 'the core never gets an orbit ring');
  assert.ok(OTHER_FACT_NODE, 'the real graph provides another fact-carrying node');
  desktop.BU.selectNode(OTHER_FACT_NODE.id);
  assert.equal(desktop.BU.getSelectedId(), OTHER_FACT_NODE.id, 'other node focuses');
  assert.equal(orbitState(desktop).active, false,
    `${OTHER_FACT_NODE.id} carries facts but is not the prototype — no ring`);
  // Focusing away from topic-money drops its ring.
  focusMoney(desktop);
  desktop.BU.selectNode('core');
  assert.equal(desktop.BU.getSelectedId(), 'core', 'focus moved to the core');
  assert.equal(orbitState(desktop).active, false, 'focusing another node drops the topic-money ring');
  desktop.BU.clearSelection();
});

// ---------- D3/D9: mobile --------------------------------------------------
test('D9: at the phone breakpoint 8 chips render, each above the legibility floor', () => {
  assert.ok(mobile.BU.isReady(), 'mobile engine ready on the real graph');
  mobile.BU.clearSelection();
  mobile.BU.selectNode('topic-money');
  assert.equal(mobile.BU.getSelectedId(), 'topic-money', 'tap path focuses topic-money on mobile');
  const st = orbitState(mobile);
  assert.equal(st.active, true, 'ring renders at the phone breakpoint');
  assert.equal(st.suppressed, false, 'legibility gate passed — the ring renders, not suppressed');
  const want = Math.min(8, MONEY_FACTS.length);
  assert.equal(st.chips.length, want, `phone breakpoint shows ${want} chips, not 12`);
  const min = mobile.BU.ORBIT_MIN_SPRITE_SCALE;
  assert.ok(typeof min === 'number' && min > 0, 'legibility floor is a positive number');
  for (const c of st.chips) {
    assert.ok(typeof c.scale === 'number' && c.scale >= min,
      `chip ${c.factId} scale ${c.scale} is below the legibility floor ${min} at the phone camera distance`);
  }
  // Same selection rule, 8-deep; same real-facts-only text rule.
  assertMostRecent(st.chips, want);
  assertChipText(st.chips);
  mobile.BU.clearSelection();
});

// ---------- D11: camera-distance suppression gate --------------------------------
// The gate lives in syncOrbit() (universe.js), re-evaluated on the focus
// funnel (updateFocus). A camera move alone does not flip it, so each leg
// re-taps the already-focused node: tapNode on the selected node toggles
// focus depth and calls updateFocus -> syncOrbit, without changing the
// selection (getSelectedId stays 'topic-money' throughout).
test('D11: beyond 600 the ring suppresses; back inside 600 it re-renders without re-selecting', () => {
  desktop.BU.clearSelection();
  const before = focusMoney(desktop);
  assert.equal(before.chips.length, Math.min(12, MONEY_FACTS.length),
    'ring up at the default camera distance (400)');
  assert.equal(desktop.BU.getSelectedId(), 'topic-money', 'topic-money focused');

  // Zoom out past ORBIT_MAX_CAM_DIST (600): harness camera to z = 700,
  // target stays at the origin, so the distance is 700.
  desktop.graph.setCamPos(0, 0, 700);
  desktop.BU.selectNode('topic-money'); // re-tap: re-runs the gate, selection unchanged
  assert.equal(desktop.BU.getSelectedId(), 'topic-money',
    're-tap does not change the selection');
  desktop.pumpFrames(30); // the frame loop must not resurrect the ring
  const far = orbitState(desktop);
  assert.equal(far.active, false, 'ring suppressed beyond 600 world units');
  assert.equal(far.suppressed, true, 'suppression flag set beyond 600');
  assert.equal(far.chips.length, 0, 'no chips render while suppressed');
  assert.equal(far.nodeId, 'topic-money', 'selection untouched by suppression');

  // Zoom back inside 600 and re-tap: the ring re-renders, same selection.
  desktop.graph.setCamPos(0, 0, 400);
  desktop.BU.selectNode('topic-money');
  assert.equal(desktop.BU.getSelectedId(), 'topic-money',
    'selection never left topic-money — no re-select needed');
  const near = orbitState(desktop);
  assert.equal(near.active, true, 'ring re-renders once the camera is back inside 600');
  assert.equal(near.suppressed, false, 'suppression flag clears inside 600');
  assert.equal(near.nodeId, 'topic-money', 'ring belongs to the focused node');
  assert.equal(near.chips.length, Math.min(12, MONEY_FACTS.length),
    'full chip set returns without re-selecting');
  assertMostRecent(near.chips, Math.min(12, MONEY_FACTS.length));
  desktop.BU.clearSelection();
});
