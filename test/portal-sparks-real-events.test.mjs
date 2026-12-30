/**
 * test/portal-sparks-real-events.test.mjs
 *
 * Phase 7, task T7.1 — coordinator QA, written BEFORE the build; the
 * builder may not edit this file.
 *
 * The law (owner 2026-11-19, superseding the 2026-11-17 interim ambient
 * allowance; breakdown T7.1): sparks are wired to REAL EVENTS ONLY —
 * ask, merge, consolidation, outward. No fabricated activity. A
 * genuinely quiet minute shows the real heartbeat and idle processes,
 * not invented sparks.
 *
 * Acceptance pinned here, behaviourally, on the real portal/universe.js:
 *  (a) an idle minute produces NO sparks at all: the spark layer draws
 *      zero vertices in every frame, the ambient buffer stays empty,
 *      and the event-packet counter never moves;
 *  (b) a real event (an event packet through BrainUniverse.eventPacket,
 *      the seam the portal fires for ask/merge/stream events) produces
 *      a spark that travels and completes, after which the scene
 *      returns to the wanderer floor — events do not echo or self-sustain.
 *
 * Harness follows test/portal-sparks-empty-guard.test.mjs: the real
 * universe.js runs in a vm against a fake force graph; FakeGeo records
 * every setDrawRange count so a test can see what the spark layer would
 * actually have drawn.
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
  function startRunning() {
    drawLog.length = 0;
    BU.init(new FakeEl('div'), GRAPH, {});
    graph.graphData().nodes.forEach((n, i) => {
      if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
      n.x = ((i * 37) % 400) - 200;
      n.y = ((i * 53) % 300) - 150;
      n.z = ((i * 91) % 200) - 100;
    });
    advance(20_000);
    assert.equal(ctx.window.__sparks && ctx.window.__sparks.state, 'running', 'layer must start, got ' + (ctx.window.__sparks && ctx.window.__sparks.state));
  }
  function lastDrawCount() { return drawLog.length ? drawLog[drawLog.length - 1] : null; }
  const packetEdges = GRAPH.edges.filter((e) => e && String(e.source) !== String(e.target)).slice(0, 8);
  let packetIdx = 0;
  function injectPackets(n) {
    let fired = 0;
    for (let i = 0; i < n && packetIdx < packetEdges.length; i++) {
      if (BU.eventPacket(packetEdges[packetIdx++])) fired++;
    }
    return fired;
  }
  return { ctx, doc, BU, graph, advance, runTimers, runFrames, startRunning, lastDrawCount, drawLog, injectPackets };
}

// ---------- (a) the idle minute -------------------------------------------------

test('idle minute: only the wanderer floor is alive, drawing stays bounded, no event packets invented', () => {
  const w = makeWorld();
  w.startRunning();
  w.drawLog.length = 0;
  // A genuinely quiet minute, sampled in 5 s slices: only wanderers may appear.
  for (let slice = 0; slice < 12; slice++) {
    w.advance(5000);
    const sp = w.ctx.window.__sparks;
    // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
    assert.ok(sp.ambientActive >= 6 && sp.ambientActive <= 8, 'slice ' + slice + ': ambientActive must sit in the wanderer floor 6..8, got ' + sp.ambientActive);
    assert.equal(sp.ambientCap, 8, 'slice ' + slice + ': ambientCap must be 8');
    assert.equal(sp.eventPackets, 0, 'slice ' + slice + ': no event packets may be invented');
  }
  assert.ok(w.drawLog.length > 0, 'frames ran during the idle minute');
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  // Wanderers are the only activity: drawn vertices are bounded by the floor
  // (8 wanderers x at most 2 + 16 trail segments x 2 vertices each).
  const maxVerts = 8 * 2 * (16 + 2);
  assert.ok(w.drawLog.some((c) => c > 0), 'the wanderer floor must actually draw something on idle');
  assert.ok(w.drawLog.every((c) => c <= maxVerts),
    'idle draw count bounded by the wanderer floor (<= ' + maxVerts + '), saw max ' + Math.max(...w.drawLog));
});

// ---------- (b) a real event sparks, completes, and silence returns --------------

test('real event: an event packet travels on its relation, completes, and the scene returns to the wanderer floor', () => {
  const w = makeWorld();
  w.startRunning();
  w.drawLog.length = 0;
  w.advance(3000);
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.ok(w.ctx.window.__sparks.ambientActive >= 6, 'only the wanderer floor before the event');
  assert.ok(w.injectPackets(1) >= 1, 'the event packet must fire on a real rendered relation');
  w.advance(600);
  assert.ok(w.lastDrawCount() > 0, 'the packet must be drawn while it travels');
  assert.ok((w.ctx.window.__sparks.eventPackets || 0) >= 1, 'the event-packet counter records the real event');
  // EVENT_PACKET_MS is 3000; well past it the packet is done and nothing
  // may keep the scene alive on its own (no echo, no ambient refill).
  w.advance(9000);
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.ok(w.ctx.window.__sparks.ambientActive <= 8, 'no ambient refill beyond the wanderer floor after the event');
  assert.equal(w.ctx.window.__sparks.eventPackets, 1, 'the event does not echo or self-sustain into more event packets');
  w.advance(3000);
  assert.ok(w.ctx.window.__sparks.ambientActive >= 6 && w.ctx.window.__sparks.ambientActive <= 8,
    'after the event completes the scene returns to the wanderer floor, got ' + w.ctx.window.__sparks.ambientActive);
});
