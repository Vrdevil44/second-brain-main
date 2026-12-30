/**
 * test/portal-sparks-empty-guard.test.mjs
 *
 * Sparks empty-drawn-set guard — coordinator QA, written BEFORE the build;
 * the builder may not edit this file.
 *
 * The defect (owner-flagged 2026-11-20, screenshots): in history-replay /
 * sleep states the graph draws 0 nodes and 0 edges, yet spark streaks still
 * travel through the empty space. Sparks with no nodes are fake aliveness —
 * the owner's rule is that a spark must mean a real data update/pull on a
 * real node. The owner ACCEPTED the blank replay itself (fresh-system
 * benchmark ruling); only the sparks are wrong.
 *
 * Mechanism (verified read-only): the history slider's applyRow calls
 * BrainUniverse.setVisibleNodeIds(...); universe.js stores the filter as
 * S.s5vis / S.s5keys and hides nodes/links through visibility accessors.
 * The spark engine never consulted that filter: spawn pools are built from
 * the FULL link list and the frame draws SP.state.active unconditionally.
 *
 * This suite pins the fix, behaviourally, on the real portal/universe.js:
 *  (a) sparksTick prunes active + strike sparks whose endpoints are
 *      S5-hidden, and skips the scheduler top-up while the DRAWN set is
 *      empty;
 *  (b) sparksFrame draws nothing while the drawn set is empty (covers
 *      sparks already in flight when a row changes — frames run with NO
 *      ticks in that test, so no prune can mask a missing frame guard);
 *  (c) the s5vis-null live path is untouched: with no filter, and with a
 *      filter that keeps the whole graph visible, sparks spawn and draw
 *      exactly as before.
 *
 * CRITICAL PRECISION: the drawn set is S.s5vis ∩ current graph node ids,
 * NOT S.s5vis alone. At the genesis row s5vis holds 574 historical ids
 * (non-empty) while the drawn intersection is 0 — the genesis fixture
 * below mirrors exactly that: 574 ids, none of them in the graph.
 *
 * Harness follows test/portal-sparks-selfheal.test.mjs: the real
 * universe.js runs in a vm against a fake force graph; timers and rAF are
 * stepped separately so ticks and frames can be isolated. FakeGeo records
 * every setDrawRange count so a test can see what the spark layer would
 * actually have drawn.
 *
 * COORDINATOR AMENDMENT, Phase 7 (2026-11-21): T7.1 retired the ambient
 * lane (owner 2026-11-19 real-sparks requirement supersedes the
 * 2026-11-17 interim ambient allowance). In-flight sparks in this suite
 * are now REAL EVENT PACKETS injected through BrainUniverse.eventPacket
 * (the same seam the portal uses for ask/merge events) instead of
 * ambient spawns. The guard's law is unchanged and now stronger: an
 * empty drawn set draws zero sparks, whatever their source.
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
const GRAPH_IDS = new Set(GRAPH.nodes.map((n) => String(n.id)));

// The genesis row: 574 recorded node ids, none surviving into today's graph.
const GENESIS_IDS = Array.from({ length: 574 }, (_, i) => 'hist-node-' + i);
assert.ok(GENESIS_IDS.every((id) => !GRAPH_IDS.has(id)), 'fixture: genesis ids must not intersect the graph');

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
  function startRunning() {
    drawLog.length = 0;
    BU.init(new FakeEl('div'), GRAPH, {});
    // Give every node a mesh (glow template source) and a fixed position so
    // the spark layer can start and sparksDraw has real geometry to write.
    graph.graphData().nodes.forEach((n, i) => {
      if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
      n.x = ((i * 37) % 400) - 200;
      n.y = ((i * 53) % 300) - 150;
      n.z = ((i * 91) % 200) - 100;
    });
    advance(20_000);
    assert.equal(ctx.window.__sparks && ctx.window.__sparks.state, 'running', 'layer must start, got ' + (ctx.window.__sparks && ctx.window.__sparks.state));
  }
  // Advance (bounded) until the ambient lane has live sparks; returns the
  // last published active count seen.
  function untilActive(maxMs = 15_000) {
    let seen = 0;
    for (let t = 0; t < maxMs && seen <= 0; t += 500) {
      advance(500);
      seen = (ctx.window.__sparks && ctx.window.__sparks.active) || 0;
    }
    return seen;
  }
  function lastDrawCount() { return drawLog.length ? drawLog[drawLog.length - 1] : null; }
  // Phase 7: put REAL event packets in flight (distinct rendered edges —
  // the per-relation 60 s cooldown is real time, so never reuse an edge).
  const packetEdges = GRAPH.edges.filter((e) => e && String(e.source) !== String(e.target)).slice(0, 8);
  let packetIdx = 0;
  function injectPackets(n) {
    let fired = 0;
    for (let i = 0; i < n && packetIdx < packetEdges.length; i++) {
      if (BU.eventPacket(packetEdges[packetIdx++])) fired++;
    }
    return fired;
  }
  return { ctx, doc, BU, graph, advance, runTimers, runFrames, startRunning, untilActive, lastDrawCount, drawLog, injectPackets };
}

// Ambient wanderer floor bound: at most 8 wanderers x 12 trail segments x 2 vertices per frame.
const FLOOR_MAX_DRAW = 8 * 12 * 2;
function assertIdleFloorOnly(w, label) {
  const amb = w.ctx.window.__sparks.ambientActive;
  assert.ok(amb >= 6 && amb <= 8, label + ': only the wanderer floor is active, ambientActive within 6..8, got ' + amb);
  assert.ok(w.drawLog.length > 0 && w.drawLog.every((c) => c <= FLOOR_MAX_DRAW),
    label + ': draw counts bounded by the floor (<= ' + FLOOR_MAX_DRAW + '), got ' + w.drawLog.slice(-5).join(','));
}

// ---------- (c) live path untouched ---------------------------------------------

// Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
test('live view (no S5 filter): idle draws nothing; a real event packet draws', () => {
  const w = makeWorld();
  w.startRunning();
  w.drawLog.length = 0;
  w.advance(5000);
  assertIdleFloorOnly(w, 'idle live view');
  assert.equal(w.ctx.window.__sparks.eventPackets, 0, 'no event packets in flight while idle');
  assert.ok(w.injectPackets(1) >= 1, 'a real event packet must fire on a rendered edge');
  w.advance(600);
  assert.ok(w.lastDrawCount() > 0, 'frame must draw the event packet, last draw count ' + w.lastDrawCount());
});

// Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
test('filter keeping the whole graph visible: real events behave exactly as live', () => {
  const w = makeWorld();
  w.startRunning();
  // s5vis non-null but drawn set = the full graph (intersection non-empty):
  // the guard must NOT engage — this pins intersection semantics, not
  // "any filter turns sparks off".
  w.BU.setVisibleNodeIds([...GRAPH_IDS], GRAPH.edges.map((e) => [e.source, e.target]));
  w.drawLog.length = 0;
  w.advance(3000);
  assertIdleFloorOnly(w, 'idle under a full-visible filter');
  assert.ok(w.injectPackets(1) >= 1, 'event packet fires under the filter');
  w.advance(600);
  assert.ok(w.lastDrawCount() > 0, 'frame must keep drawing real events when the drawn set is the full graph');
});

// ---------- (a) tick prune + no top-up while the drawn set is empty --------------

test('genesis row (574 historical ids, drawn set empty): ticks prune in-flight event packets and never top up', () => {
  const w = makeWorld();
  w.startRunning();
  assert.ok(w.injectPackets(3) >= 1, 'event packets in flight before the row change');
  w.advance(300);
  assert.ok(w.lastDrawCount() > 0, 'packets drawing before the row change');
  w.BU.setVisibleNodeIds(GENESIS_IDS, []);
  // Ticks only: the tick must prune strike sparks whose endpoints are
  // S5-hidden. Frames afterwards must draw nothing.
  w.runTimers(2000);
  w.drawLog.length = 0;
  w.runFrames();
  assert.equal(w.lastDrawCount(), 0, 'after tick prune, frames draw nothing at the genesis row');
  assert.equal(w.ctx.window.__sparks.active, 0, 'ambient buffer stays 0 (no scheduler top-up), got ' + w.ctx.window.__sparks.active);
  w.runTimers(2000);
  w.runFrames();
  assert.equal(w.lastDrawCount(), 0, 'still nothing drawn across further ticks');
});

// ---------- (b) frame draws nothing while the drawn set is empty -----------------

test('genesis row: frames draw nothing even with sparks in flight (no ticks run)', () => {
  const w = makeWorld();
  w.startRunning();
  assert.ok(w.injectPackets(3) >= 1, 'event packets in flight before the row change');
  w.advance(300);
  assert.ok(w.lastDrawCount() > 0, 'sanity: packets were drawing before the row change');
  w.BU.setVisibleNodeIds(GENESIS_IDS, []);
  const mark = w.drawLog.length;
  // Frames only — no timer ever fires, so sparksTick cannot prune anything;
  // only a guard inside sparksFrame itself can keep the canvas empty.
  for (let i = 0; i < 6; i++) w.runFrames();
  const after = w.drawLog.slice(mark);
  assert.ok(after.length > 0, 'frames must still run (draw-range writes expected)');
  assert.ok(after.every((c) => c === 0), 'every frame after the row change must draw 0 sparks, got ' + after.join(','));
});

// ---------- recovery: clearing the filter restores live sparks -------------------

test('clearing the filter (back to live) restores real-event sparks', () => {
  const w = makeWorld();
  w.startRunning();
  w.BU.setVisibleNodeIds(GENESIS_IDS, []);
  w.runTimers(2000);
  assert.equal(w.ctx.window.__sparks.active, 0, 'guard engaged at the genesis row');
  w.BU.setVisibleNodeIds(null);
  assert.ok(w.injectPackets(1) >= 1, 'event packet fires once the filter clears');
  w.advance(600);
  assert.ok(w.lastDrawCount() > 0, 'frame must draw real events again in the live view');
});
