/**
 * test/portal-sparks-start-robust.test.mjs
 *
 * The spark layer must come alive on load even when the library's node objects (__threeObj) appear
 * late. The start used to give up after 40 x 500 ms (20 s); sparksOnData is the only other caller, so a
 * slow first digest / background tab left running=false for good: no ambient sparks, no hover packets,
 * no linger glow, while the static shimmer path kept working. Virtual clock, real portal/universe.js.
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

// ---------- fake geometry / material / mesh (glow template + trail layer) ----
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

function advance(ms, step = 100) {
  for (let t = 0; t < ms; t += step) {
    vnow += step;
    for (const tm of timers) {
      while (tm.fn && tm.at <= vnow) { const f = tm.fn; if (tm.every) tm.at += tm.every; else tm.fn = null; try { f(); } catch (e) { /* harness */ } }
    }
    const q = rafQueue.splice(0, rafQueue.length);
    for (const cb of q) { try { cb(vnow); } catch (e) { /* harness */ } }
  }
}

BU.init(new FakeEl('div'), GRAPH, {});

test('before the library builds node objects the layer is not running', () => {
  advance(30_000); // well past the old 20 s give-up
  assert.notEqual(ctx.window.__sparks && ctx.window.__sparks.state, 'running');
});

test('once node objects exist the layer starts; at rest it holds the wanderer floor (owner 2026-11-22)', () => {
  // Coordinator amendment, Phase 7 (2026-11-21): T7.1 retires the ambient
  // lane — a running layer at rest must show ZERO sparks until a real
  // event fires. User pulses (real events) must still fire.
  for (const n of graph.graphData().nodes) if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
  advance(15_000); // the slow 5 s heartbeat finds the template and starts the layer
  advance(6_000);
  const sp = ctx.window.__sparks;
  assert.equal(sp.state, 'running', 'state published: ' + (sp && sp.state));
  // Coordinator amendment, owner decision 2026-11-22: ambient wanderer floor (6-8) restored on top of event sparks; the events-only retirement is superseded for this floor only.
  assert.ok(sp.ambientActive >= 6 && sp.ambientActive <= 8, 'wanderer floor (6..8) at rest once settled, got ' + sp.ambientActive);
  assert.ok(BU.pulseNode('domain-topics') >= 1, 'hover/selection packets fire once running');
});
