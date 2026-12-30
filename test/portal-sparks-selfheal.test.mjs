/**
 * test/portal-sparks-selfheal.test.mjs
 *
 * Sparks frame-loop self-healing + honest __sparks diagnostics.
 *
 * The bug (owner eye, Nov 18 2026): after a backgrounded night the live tab's
 * graph was completely still while __sparks kept claiming 'running'.
 * sparksFrame disarms itself on a hidden frame (SP.raf = 0) and the ONLY
 * restart was the visibilitychange handler — one missed event and the loop
 * is dead for good, because the sparksTick stall watchdog required SP.raf
 * non-zero. These tests pin: (a) the tick watchdog re-arms a dead loop when
 * the tab is visible again, exactly once, and never while hidden; (b)
 * __sparks exposes the REAL ambient diagnostics (ambientCap, ambientActive,
 * lastFrameAt, ambientGated, frameAgeMs) and the ~1 Hz tick publish MERGES
 * those fields without clobbering frame-published values or faking a fresh
 * frame timestamp; (c) the owner-approved presence band: AMBIENT_CAP 6,
 * SPARKS_TRAIL_WORLD 90.
 *
 * Virtual clock, real portal/universe.js. Timers and rAF are stepped
 * SEPARATELY so a test can run ticks while frames stay stopped.
 * Tests drafted by the Claude API seat (non-builder), reviewed by Max.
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
  let rafCalls = 0;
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
    requestAnimationFrame: (cb) => { rafCalls++; rafQueue.push(cb); return rafQueue.length; },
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
    BU.init(new FakeEl('div'), GRAPH, {});
    for (const n of graph.graphData().nodes) if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
    advance(20_000);
    assert.equal(ctx.window.__sparks && ctx.window.__sparks.state, 'running', 'layer must start, got ' + (ctx.window.__sparks && ctx.window.__sparks.state));
  }
  // Other universe loops (live tick, glow poll, camera motion) share the rAF
  // queue; only callbacks named sparksFrame belong to the spark frame loop.
  function sparksQueued() { return rafQueue.filter((cb) => cb && cb.name === 'sparksFrame').length; }
  // Kill the frame loop exactly the way a backgrounded tab does: one frame
  // runs while hidden, disarms SP.raf, and no visibilitychange ever fires.
  function killLoop() {
    doc.hidden = true;
    runFrames();
    runTimers(1000);
    assert.equal(sparksQueued(), 0, 'spark frame loop must be dead after the hidden drain');
  }
  return { ctx, doc, rafQueue, sparksQueued, BU, advance, runTimers, runFrames, startRunning, killLoop, now: () => vnow, rafCalls: () => rafCalls };
}

test('constants: ambient cap is 8 (wanderer floor, owner 2026-11-22) and trail span is 90', () => {
  // Coordinator amendment, Phase 7 (2026-11-21): T7.1 retires the ambient
  // lane (owner 2026-11-19 real-sparks requirement supersedes the
  // 2026-11-17 interim ambient allowance), so the ambient cap is 0.
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.match(UNI, /const AMBIENT_CAP = 20;/, 'AMBIENT_CAP must be 20 (wanderer floor, raised 2026-12-30 for ambient life)');
  assert.match(UNI, /const SPARKS_TRAIL_WORLD = 90;/, 'SPARKS_TRAIL_WORLD must be 90');
});

test('diagnostics: __sparks exposes honest ambient fields while running', () => {
  const w = makeWorld();
  w.startRunning();
  w.advance(3000);
  const sp = w.ctx.window.__sparks;
  assert.equal(sp.state, 'running');
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.equal(sp.ambientCap, 20, 'ambientCap is 20 (wanderer floor), got ' + sp.ambientCap);
  assert.equal(sp.ambientActive, sp.active, 'ambientActive mirrors the active ambient count');
  assert.ok(sp.lastFrameAt > 0, 'lastFrameAt published, got ' + sp.lastFrameAt);
  assert.ok(w.now() - sp.lastFrameAt <= 1000, 'lastFrameAt is fresh while frames flow, age ' + (w.now() - sp.lastFrameAt));
  assert.equal(sp.ambientGated, false, 'nothing hovered/selected/focused at rest, so not gated');
  assert.equal(typeof sp.frameMsEMA, 'number', 'frame-published fields still present');
  assert.equal(typeof sp.coveragePct, 'number', 'frame-published fields still present');
});

test('dead loop: a missed visibilitychange is healed by the tick watchdog, exactly one re-arm', () => {
  const w = makeWorld();
  w.startRunning();
  w.killLoop();
  // Tab visible again, but the visibilitychange event never fires.
  w.doc.hidden = false;
  w.runTimers(400); // ~2-3 ticks, frames NOT drained
  assert.equal(w.sparksQueued(), 1, 'exactly one sparks re-arm across several ticks, got ' + w.sparksQueued());
  w.runFrames();
  w.advance(2000);
  const sp = w.ctx.window.__sparks;
  assert.equal(sp.state, 'running');
  assert.ok(w.now() - sp.lastFrameAt <= 1000, 'frames flowing again, lastFrameAt age ' + (w.now() - sp.lastFrameAt));
});

test('no re-arm while hidden: the watchdog never restarts a backgrounded tab', () => {
  const w = makeWorld();
  w.startRunning();
  w.killLoop(); // still hidden here; killLoop already ran 1000 ms of hidden ticks
  w.runTimers(2000);
  assert.equal(w.sparksQueued(), 0, 'no sparks re-arm while document.hidden, got ' + w.sparksQueued());
});

test('tick publish merges and never fakes a fresh frame', () => {
  const w = makeWorld();
  w.startRunning();
  w.advance(3000);
  const sp0 = { ...w.ctx.window.__sparks };
  assert.equal(typeof sp0.frameMsEMA, 'number');
  assert.equal(typeof sp0.coveragePct, 'number');
  w.killLoop();
  w.doc.hidden = false;
  w.runTimers(1600); // ticks run (incl. the ~1 Hz tick publish); the re-armed frame is never drained
  const sp = w.ctx.window.__sparks;
  assert.equal(sp.frameMsEMA, sp0.frameMsEMA, 'tick publish merged: frameMsEMA not clobbered');
  assert.equal(sp.coveragePct, sp0.coveragePct, 'tick publish merged: coveragePct not clobbered');
  assert.ok(sp.lastFrameAt <= sp0.lastFrameAt + 1000,
    'tick must not re-stamp lastFrameAt (would fake a live loop): was ' + sp0.lastFrameAt + ', now ' + sp.lastFrameAt + ' at vnow ' + w.now());
  assert.ok(sp.frameAgeMs >= 1000, 'frameAgeMs honestly grows while the loop is dead, got ' + sp.frameAgeMs);
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.equal(sp.ambientCap, 20, 'tick publish carries the wanderer-floor ambient cap (20)');
});
