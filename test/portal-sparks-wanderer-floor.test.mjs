/**
 * test/portal-sparks-wanderer-floor.test.mjs
 *
 * QA seat, fail-first — written BEFORE the build; the builder may not edit
 * this file.
 *
 * Owner decision 2026-11-22: a bounded AMBIENT WANDERER FLOOR is restored on
 * top of the real-event sparks. 6-8 wanderer sparks are alive at all times on
 * a drawn graph, randomly walking REAL relations (core -> domain hubs, hubs
 * -> end nodes, end -> end, back and forth), so the graph always looks alive
 * until the brain has enough real activity of its own.
 *
 * Hard guards that stay law: zero nodes or zero edges drawn = exactly zero
 * wanderers; wanderers pause while the tab is hidden; reduced-motion parks
 * the engine; wanderers are NOT events and never increment eventPackets;
 * window.__sparks keeps ambientActive (wanderers) and eventPackets (real
 * events) honestly separated.
 *
 * Harness: test/portal-sparks-real-events.test.mjs (real universe.js in a vm
 * against a fake force graph; FakeGeo records setDrawRange counts). Walk
 * connectivity is pinned at scheduler level with the loadFn pattern of
 * test/u2-sparks.test.mjs.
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

// ---------- fake geometry / material / mesh ----------------------------------
const drawLog = []; // every setDrawRange count, in call order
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
  setDrawRange(start, count) { drawLog.push(count); }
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
  const target = {
    graphData(d) {
      if (d === undefined) return store.data;
      store.data = d;
      return proxy;
    },
    scene() { return { add() {}, remove() {} }; },
    cameraPosition() { return proxy; },
    refresh() { return proxy; },
    linkDirectionalParticles(v) { if (v === undefined) return store.particles; store.particles = v; return proxy; },
    onNodeHover(fn) { registry.hover = fn; return proxy; },
    onNodeClick(fn) { registry.click = fn; return proxy; },
    onLinkHover(fn) { registry.linkHover = fn; return proxy; },
    onBackgroundClick(fn) { registry.bgClick = fn; return proxy; },
    d3Force() { const f = { strength() { return f; }, distance() { return f; }, radius() { return f; }, iterations() { return f; } }; return f; },
    controls() { return { addEventListener() {}, removeEventListener() {} }; },
    renderer() { return { setPixelRatio() {}, domElement: new FakeEl('canvas') }; },
  };
  const proxy = new Proxy(target, {
    get(t, prop) { if (prop in t) return t[prop]; return () => proxy; },
    set(t, prop, v) { t[prop] = v; return true; },
  });
  return proxy;
}

// ---------- one isolated world per test ----------------------------------------
function makeWorld() {
  const rafQueue = [];
  const timers = [];
  let vnow = 1_000_000;
  const registry = {};
  const graph = makeGraph(registry);
  const doc = new FakeEl('#document');
  doc.createElement = (tag) => new FakeEl(tag);
  doc.createElementNS = (ns, tag) => new FakeEl(tag);
  doc.hidden = false; doc.body = new FakeEl('body'); doc.documentElement = new FakeEl('html');
  const ctx = {
    console,
    setTimeout: (fn, ms) => { timers.push({ fn, at: vnow + (ms || 0) }); return timers.length; },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    setInterval: (fn, ms) => { timers.push({ fn, at: vnow + ms, every: ms }); return timers.length; },
    clearInterval: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
    requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    performance: { now: () => vnow },
    document: doc, navigator: { maxTouchPoints: 0 }, devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    ForceGraph3D: () => () => graph,
    addEventListener: () => {}, removeEventListener: () => {},
    innerWidth: 1200, innerHeight: 800, fetch: () => new Promise(() => {}),
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(UNI, ctx, { filename: 'universe.js' });
  const BU = ctx.window.BrainUniverse;

  function runTimers(ms, step = 50) {
    for (let t = 0; t < ms; t += step) {
      vnow += step;
      for (const tm of timers) {
        while (tm.fn && tm.at <= vnow) { const f = tm.fn; if (tm.every) tm.at += tm.every; else tm.fn = null; try { f(); } catch (e) { /* harness */ } }
      }
    }
  }
  function runFrames() {
    const q = rafQueue.splice(0, rafQueue.length);
    for (const cb of q) { try { cb(vnow); } catch (e) { /* harness */ } }
  }
  function advance(ms, step = 50) {
    for (let t = 0; t < ms; t += step) { runTimers(step, step); runFrames(); }
  }
  function startRunning(graphData = GRAPH) {
    drawLog.length = 0;
    BU.init(new FakeEl('div'), graphData, {});
    graph.graphData().nodes.forEach((n, i) => {
      if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
      n.x = ((i * 37) % 400) - 200;
      n.y = ((i * 53) % 300) - 150;
      n.z = ((i * 91) % 200) - 100;
    });
    advance(20_000);
  }
  return { ctx, doc, BU, graph, advance, startRunning, drawLog };
}

const BAND_LO = 6;
const BAND_HI = 8;
const inBand = (n) => Number.isInteger(n) && n >= BAND_LO && n <= BAND_HI;

test('fixture: harness loaded the real portal/graph.json, not a shrunk or substituted graph', () => {
  // Counts are read dynamically because the graph grows by brain merges.
  const onDisk = JSON.parse(readFileSync(path.join(ROOT, 'portal', 'graph.json'), 'utf8'));
  assert.equal(GRAPH.nodes.length, onDisk.nodes.length);
  assert.equal(GRAPH.edges.length, onDisk.edges.length);
  assert.ok(GRAPH.nodes.length >= 100, `nodes ${GRAPH.nodes.length} < 100`);
  assert.ok(GRAPH.edges.length >= 200, `edges ${GRAPH.edges.length} < 200`);
});

// ---------- 1. floor band -------------------------------------------------------
test('floor band: running on the real graph settles at 6..8 wanderers, cap reads 8', () => {
  const w = makeWorld();
  w.startRunning();
  assert.equal(w.ctx.window.__sparks.state, 'running', 'layer must be running');
  w.advance(10_000);
  const sp = w.ctx.window.__sparks;
  assert.equal(sp.ambientCap, 8, 'ambientCap must read 8, got ' + sp.ambientCap);
  assert.ok(inBand(sp.ambientActive), 'ambientActive must be within 6..8, got ' + sp.ambientActive);
});

// ---------- 2. continuity -------------------------------------------------------
test('floor is continuous: stays within 6..8 at many later times (no one-shot decay)', () => {
  const w = makeWorld();
  w.startRunning();
  w.advance(10_000);
  const seen = [];
  for (let i = 0; i < 12; i++) {
    w.advance(7_300);
    seen.push(w.ctx.window.__sparks.ambientActive);
  }
  assert.ok(seen.every(inBand), 'every sample within 6..8, saw ' + seen.join(','));
  w.advance(120_000);
  assert.ok(inBand(w.ctx.window.__sparks.ambientActive),
    'still within 6..8 after two more minutes, got ' + w.ctx.window.__sparks.ambientActive);
});

// ---------- 3. empty means zero -------------------------------------------------
test('empty graph (0 nodes, 0 links): ambientActive is exactly 0 at every sample', () => {
  const w = makeWorld();
  w.startRunning({ nodes: [], edges: [], links: [] });
  for (let i = 0; i < 12; i++) {
    w.advance(5_000);
    const sp = w.ctx.window.__sparks;
    assert.ok(sp, '__sparks published');
    assert.strictEqual(sp.ambientActive, 0, 'sample ' + i + ': ambientActive must be exactly 0, got ' + sp.ambientActive);
  }
  assert.ok(w.drawLog.every((c) => c === 0), 'nothing drawn on an empty graph');
});

// ---------- 4. honest counters --------------------------------------------------
test('honest counters: wanderers alone never move eventPackets', () => {
  const w = makeWorld();
  w.startRunning();
  for (let i = 0; i < 12; i++) {
    w.advance(5_000);
    const sp = w.ctx.window.__sparks;
    assert.strictEqual(sp.eventPackets, 0, 'slice ' + i + ': eventPackets must stay exactly 0, got ' + sp.eventPackets);
  }
  // Fail-first guard: the zero above is only meaningful if wanderers really ran.
  assert.ok(inBand(w.ctx.window.__sparks.ambientActive),
    'wanderers must actually be running for the counter check to mean anything, got ' + w.ctx.window.__sparks.ambientActive);
});

// ---------- 5. walk connectivity (scheduler level) ------------------------------
const src = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');
function loadFn(begin, end, name) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, 'markers present: ' + begin);
  return new Function(src.slice(a, b) + '\nreturn ' + name + ';')();
}
const sparksStep = loadFn('// SPARKS-SCHEDULER:begin', '// SPARKS-SCHEDULER:end', 'sparksStep');
function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
const keyOf = (e) => e.source + '|' + e.target + '|' + e.type;

test('walk connectivity: new wanderer edges continue from the previous edges, far above random re-picks', () => {
  // A 400-node chain: an edge has only 2 neighbours out of 399, so a random
  // lane re-pick lands next to the previous 3 edges ~1.5% of the time, while
  // a true walk (continue from an endpoint of what just ran) lands next to
  // them almost always. byNode indexes both endpoints so the walk may go
  // back and forth.
  const N = 400;
  const main = [];
  const byNode = new Map();
  const add = (id, e) => { if (!byNode.has(id)) byNode.set(id, []); byNode.get(id).push(e); };
  for (let i = 0; i < N - 1; i++) {
    const e = { source: 'N' + i, target: 'N' + (i + 1), type: 'CONTEXT' };
    main.push(e); add(e.source, e); add(e.target, e);
  }
  const core = [{ source: 'core', target: 'hub-a', type: 'DOMAIN' }, { source: 'core', target: 'hub-b', type: 'DOMAIN' }];
  const reach = [{ source: 'hub-r', target: 'R-0', type: 'DOMAIN' }, { source: 'hub-r', target: 'R-1', type: 'DOMAIN' }];
  const ctx = { main, core, reach, byNode, fresh: new Set(), rng: lcg(20261122), cap: 3,
    coreShare: 0.1, reachShare: 0.05, freshShare: 0 };
  const state = { active: [], bag: [], bagCycle: 0 };

  let respawns = 0;
  let connected = 0;
  for (let i = 0; i < 3000; i++) {
    const before = state.active.map((a) => ({ source: a.s, target: a.t, type: a.type }));
    sparksStep(state, ctx);
    const now = state.active.map((a) => ({ source: a.s, target: a.t, type: a.type }));
    const beforeKeys = new Set(before.map(keyOf));
    const fresh = now.filter((e) => !beforeKeys.has(keyOf(e)));
    if (i > 0) {
      const nowKeys = new Set(now.map(keyOf));
      const gone = before.filter((e) => !nowKeys.has(keyOf(e)));
      // Re-picks only: a step where something expired and something new appeared.
      if (gone.length && fresh.length) {
        const ends = new Set();
        for (const e of before) { ends.add(e.source); ends.add(e.target); }
        for (const e of fresh) {
          respawns++;
          if (ends.has(e.source) || ends.has(e.target)) connected++;
        }
      }
    }
  }
  assert.ok(respawns >= 200, 'enough re-picks observed to measure, got ' + respawns);
  const rate = connected / respawns;
  assert.ok(rate >= 0.6,
    'new edges must continue from the previous edges\' endpoints (walk), rate ' + rate.toFixed(3) + ' over ' + respawns + ' re-picks; random re-picks sit near 0.02');
});
