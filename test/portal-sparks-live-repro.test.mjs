/**
 * test/portal-sparks-live-repro.test.mjs
 *
 * SPARKS LIVE REPRO — written by the coordinator BEFORE the fix
 * (QA separation; the builder runs this file, never edits it).
 * Sibling of test/portal-sparks-events.test.mjs (Batch 3), which pins the
 * wiring by source shape. This file EXECUTES the real portal/universe.js
 * against the real portal/graph.json (121 thing-nodes / 248 edges) in a vm
 * with DOM/Three stubs, and counts event packets actually created.
 *
 * Live defect (owner's Chrome, 2026-11-15 18:39-18:44Z, Batch 3 frontend
 * confirmed live): ZERO pulses in four 30 s windows — hover on the Topics
 * hub, click-select on the Core, post-answer, idle. Root causes pinned here:
 *  R1: pulseNodeRelations plans only from SP.relByNode, which holds
 *      NON-DOMAIN edges only. Domain hubs and relation-less facts have
 *      none, so they can never pulse; the core's only entry is a
 *      core->core CONTEXT self-loop, whose packet has zero length
 *      (sparksDraw drops len < 1e-3 before advancing ph, so it never
 *      renders, never dies, and squats a calm-cap slot forever).
 *  R2: EXTENDS (4 edges) and UPDATES (0) are qualified relation types
 *      everywhere else in this file (QUALIFIED_TYPES, the pulse planner)
 *      but are missing from TYPE_COLORS, so S.types excludes them and
 *      computeVisible drops those edges from the 3D scene entirely:
 *      unrendered, unindexed, unpulsable. No thing-node has ONLY such
 *      edges on the current graph, so L8 probes a real EXTENDS edge
 *      directly instead of a node.
 *  R3: fireEventPacket refuses to fire while the A3 frame guard has shed
 *      motion (median frame > 24 ms). Event packets are one-shot and
 *      hard-capped (12 / 6 mobile, 60 s per relation); an fps gate on
 *      them is the same failure class the owner removed from the storm
 *      directors in v4.4 ("any fps-derived gate can still strangle").
 *
 * CONTRACT after the fix:
 *  L1: a fact with typed relations still pulses (baseline, no regression).
 *  L2: pulseNode on a domain hub creates 1..cap packets (its DOMAIN
 *      spokes are its real rendered lines — the bolt system travels them).
 *  L3: a self-loop edge never creates a packet (eventPacket === false).
 *  L4: selecting the core pulses its spokes (probed via 60 s cooldowns).
 *  L5: a relation-less fact (DOMAIN spoke only) pulses that spoke.
 *  L6: hover on a domain hub fires spoke packets (real onNodeHover path).
 *  L7: lightCitationNodes still pulses a resolvable cited fact.
 *  L8: a real EXTENDS edge pulses when fired directly (palette fix —
 *      no thing-node has only EXTENDS relations on the current graph).
 *  L9: with the frame guard driven into shed (40 ms frames), an event
 *      packet still fires. Runs LAST: shed state persists by design.
 * Calm preset is untouched throughout: caps, EVENT_PACKET_MS 3000,
 * 60 s per-relation cooldown, zero ambient spawning.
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
      for (const n of d.nodes || []) if (!n.__threeObj) n.__threeObj = new FakeMesh(new FakeGeo(), new FakeMat());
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

// ---------- vm context ------------------------------------------------------------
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
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }),
  ForceGraph3D: () => () => graph,
  addEventListener: () => {},
  removeEventListener: () => {},
  innerWidth: 1200,
  innerHeight: 800,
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
// Let live packets finish (SP.clock +> 3000 ms) and the tick sweep remove them,
// so the shared 12-packet calm cap never pollutes the next measurement.
// Steps stay at 16.7 ms so the A3 frame guard never trips (median frame
// > 24 ms sheds ambient/storm packets, then arrival fade). The guard does
// NOT block eventPacket (R3: fireEventPacket has no fps shed), so the
// cooldown probes read true firing; the small steps only keep ambient
// motion intact while the probes run.
// Every test retires BEFORE asserting: a thrown assert must not leak live
// packets into the next test (cap exhaustion reads as "fired" to the probes).
function retirePackets() { pumpFrames(230, 16.7); runIntervals(); pumpFrames(2); runIntervals(); }

BU.init(new FakeEl('div'), GRAPH, {});
pumpFrames(10);

// ---------- graph facts used below --------------------------------------------------
const edges = GRAPH.edges;
const incident = (id, pred) => edges.filter((e) => (String(e.source) === id || String(e.target) === id) && (!pred || pred(e)));
const nonDomain = (id) => incident(id, (e) => String(e.type).toUpperCase() !== 'DOMAIN');
const spokes = (id) => incident(id, (e) => String(e.type).toUpperCase() === 'DOMAIN' && String(e.source) !== String(e.target));
// The graph is now 121 thing-nodes (person-*, topic-*, ...) with ZERO F- fact
// nodes, so probes pick thing nodes by shape, not by F- id prefix.
// EXTENDS-edge endpoints are excluded from the typed/cited/shed picks: L8 fires
// a real EXTENDS edge directly, and its 60 s per-relation cooldown would read
// as "fired" if L1/L7/L9 touched that edge first. Derived from the graph, so a
// regen that moves the EXTENDS edges moves the exclusion with it.
const EXTENDS_ENDPOINTS = [...new Set(edges
  .filter((e) => String(e.type).toUpperCase() === 'EXTENDS')
  .flatMap((e) => [String(e.source), String(e.target)]))];
const factWith = (pred, exclude = []) => GRAPH.nodes.map((n) => String(n.id))
  .find((id) => !EXTENDS_ENDPOINTS.includes(id) && !exclude.includes(id) && pred(id));
// Two probe nodes sharing a non-DOMAIN edge would poison each other's 60 s
// cooldown probes, so cited/shed picks must not share one with an earlier pick.
const edgeKey = (e) => [String(e.source), String(e.target), String(e.type)].join('|');
const sharesNonDomainEdge = (a, b) => nonDomain(a).some((e) => nonDomain(b).some((f) => edgeKey(e) === edgeKey(f)));
// A real EXTENDS edge from the graph, fired directly in L8 (no thing-node has
// only EXTENDS relations, so there is no node-level probe for it).
const EXTENDS_EDGE = edges.find((e) => String(e.type).toUpperCase() === 'EXTENDS' && String(e.source) !== String(e.target));
// An edge the trigger already fired on sits in its 60 s cooldown: probing it
// with eventPacket returns false. An unfired edge returns true (and fires a
// probe packet — retired between tests).
function firedCount(id, list) {
  let n = 0;
  for (const e of list) if (!BU.eventPacket({ source: e.source, target: e.target, type: e.type })) n++;
  return n;
}

const FACT_TYPED = factWith((id) => nonDomain(id).length >= 2);
const FACT_SPOKE_ONLY = factWith((id) => nonDomain(id).length === 0 && spokes(id).length >= 1, [FACT_TYPED]);
// Cited needs >= 3, not >= 2: lightCitationNodes pulses the cited node (cap 2)
// before L7 probes its relations, so a third relation must remain unfired.
const FACT_CITED = factWith((id) => nonDomain(id).length >= 3 && !sharesNonDomainEdge(id, FACT_TYPED),
  [FACT_TYPED, FACT_SPOKE_ONLY]);
const FACT_SHED = factWith((id) => nonDomain(id).length >= 1 && !sharesNonDomainEdge(id, FACT_TYPED) && !sharesNonDomainEdge(id, FACT_CITED),
  [FACT_TYPED, FACT_SPOKE_ONLY, FACT_CITED]);

test('setup: engine ready on the real graph', () => {
  assert.ok(BU.isReady(), 'BrainUniverse ready');
  assert.ok(FACT_TYPED && FACT_SPOKE_ONLY && FACT_CITED && FACT_SHED && EXTENDS_EDGE,
    'real graph provides every test node kind + a real EXTENDS edge');
});

test('L1: a fact with typed relations pulses (baseline)', () => {
  const fired = BU.pulseNode(FACT_TYPED);
  retirePackets();
  assert.ok(fired >= 1, `pulseNode(${FACT_TYPED}) created ${fired} packets, want >= 1`);
});

test('L2: pulseNode on a domain hub creates packets on its spokes', () => {
  const fired = BU.pulseNode('domain-topics');
  retirePackets();
  assert.ok(fired >= 1 && fired <= 4, `pulseNode(domain-topics) created ${fired}, want 1..4 (spoke fallback, calm cap)`);
});

test('L3: a self-loop edge never creates a packet', () => {
  const fired = BU.eventPacket({ source: 'core', target: 'core', type: 'CONTEXT' });
  retirePackets();
  assert.equal(fired, false,
    'core->core self-loop must not consume a packet slot (zero-length, never renders, never dies)');
});

test('L4: selecting the core pulses its spokes', () => {
  BU.selectNode('core');
  const hit = firedCount('core', spokes('core').slice(0, 6));
  retirePackets();
  assert.ok(hit >= 1, `tap on core fired ${hit} of the probed spokes, want >= 1`);
});

test('L5: a relation-less fact pulses its DOMAIN spoke', () => {
  const fired = BU.pulseNode(FACT_SPOKE_ONLY);
  retirePackets();
  assert.ok(fired >= 1, `pulseNode(${FACT_SPOKE_ONLY}) created ${fired}, want >= 1 (spoke fallback)`);
});

test('L6: hover on a domain hub fires spoke packets', () => {
  const hub = graph.graphData().nodes.find((n) => String(n.id) === 'domain-people');
  assert.ok(hub && typeof registry.hover === 'function', 'hover handler captured');
  registry.hover(hub);
  // Exclude edges touching the core: L4 already probed the shared core<->hub
  // edge, and its 60 s cooldown would read as "fired" here.
  const probeSet = spokes('domain-people')
    .filter((e) => String(e.source) !== 'core' && String(e.target) !== 'core').slice(0, 6);
  const hit = firedCount('domain-people', probeSet);
  retirePackets();
  assert.ok(hit >= 1, `hover on domain-people fired ${hit} of the probed spokes, want >= 1`);
});

test('L7: lightCitationNodes pulses a resolvable cited fact', () => {
  const accepted = BU.lightCitationNodes([FACT_CITED], []);
  const hit = firedCount(FACT_CITED, nonDomain(FACT_CITED).slice(0, 6));
  retirePackets();
  assert.equal(accepted, true, 'citation lighting accepted');
  assert.ok(hit >= 1, `citation fired ${hit} of the probed relations, want >= 1`);
});

test('L8: an EXTENDS edge pulses (palette/indexed)', () => {
  const fired = BU.eventPacket({ source: EXTENDS_EDGE.source, target: EXTENDS_EDGE.target, type: EXTENDS_EDGE.type });
  retirePackets();
  assert.equal(fired, true,
    'a real EXTENDS edge must fire: EXTENDS is in TYPE_COLORS, so the edge is rendered and indexed (fireEventPacket requires SP.keys)');
});

test('L9: event packets still fire after the frame guard sheds motion', () => {
  pumpFrames(70, 40); // 40 ms frames: median over the 2 s window > 24 ms -> shed
  const e = nonDomain(FACT_SHED)[0];
  const fired = BU.eventPacket({ source: e.source, target: e.target, type: e.type });
  retirePackets();
  assert.equal(fired, true,
    'one-shot event packets are hard-capped already; the fps shed must not silence them');
});
