/**
 * test/u2-sparks.test.mjs
 *
 * U2 SPARKS guard v4 — written by Max BEFORE the v2 build (QA
 * separation; the builder runs this file, never edits it).
 *
 * v4 supersedes v3 for the v2 amendment (owner, 2026-10-27):
 * more sparks (cap 45, floor 20), guaranteed NODE coverage via
 * a shuffle-bag, a fresh-edge lane (immediate, never bag-delayed),
 * a REACH pool for relation-less nodes, growth waves from a pure
 * wavePlan, honest per-cycle coverage counters, and the SHIMMER
 * layer (owner eye test: the no-lines universe felt empty —
 * relations return at low alpha with a per-link twinkle; the
 * v3 "lines hidden via linkVisibility" pin is RETIRED here by
 * Max for that reason, recorded in the v2 plan).
 *
 * Contracts (identical in the builder handout):
 *
 * Scheduler — between // SPARKS-SCHEDULER:begin / :end
 *   function sparksStep(state, ctx) -> state
 *   state = { active: [{s,t,type,ttl,pool}], bag: [nodeId],
 *             bagCycle: int }
 *   ctx   = { main:[e], core:[e], reach:[e], fresh:Set<key>,
 *             byNode: Map<nodeId, e[]>, rng, cap,
 *             coreShare, reachShare, freshShare }
 *   e = {source, target, type} (string ids); key = s|t|type.
 *   Per call: ttl decays, expired drop; top up to cap by lanes:
 *   fresh lane (weighted pick among fresh pool edges), core lane
 *   (uniform), reach lane (uniform), else the NODE BAG: pop the
 *   next node, pick a uniform incident main edge of it; refill
 *   (shuffled) only when empty, bagCycle++ per refill. Lanes
 *   fall through when unavailable. An edge is never active
 *   twice at once, whatever lane offered it.
 *
 * Waves — between // SPARKS-WAVE:begin / :end
 *   function wavePlan(ctx) -> [{s,t,type}...]   (pure)
 *   ctx = { coreEdges:[e] (core->hub DOMAIN), hubEdges:[e]
 *           (hub->fact DOMAIN), nodeDate: Map<id, string>,
 *           hubDomain: Map<hubId, domain>, rng, rotate: int }
 *   For each domain (rng-shuffled order): the core->hub edge,
 *   then hub->newest edge, newest rotating among the domain's
 *   top-3 by date via ctx.rotate. Missing edges skip the
 *   domain. Only edges from the given sets are ever returned.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNI = path.join(ROOT, 'portal', 'universe.js');
const src = fs.readFileSync(UNI, 'utf8');

function sliceBetween(begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, `markers present: ${begin}`);
  return src.slice(a, b);
}
const sparksSlice = () => sliceBetween('// ==== U2-SPARKS:begin ====', '// ==== U2-SPARKS:end ====');
function loadFn(begin, end, name) {
  const code = sliceBetween(begin, end);
  return new Function(`${code}\nreturn ${name};`)();
}
const loadScheduler = () => loadFn('// SPARKS-SCHEDULER:begin', '// SPARKS-SCHEDULER:end', 'sparksStep');
const loadBoltPath = () => loadFn('// SPARKS-BOLT:begin', '// SPARKS-BOLT:end', 'boltPath');
const loadQualified = () => loadFn('// SPARKS-QUAL:begin', '// SPARKS-QUAL:end', 'sparksQualified');

function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
const key = (e) => `${e.source}|${e.target}|${e.type}`;

function makeWorld() {
  const main = [];
  const byNode = new Map();
  for (let i = 0; i < 60; i++) {
    const e = { source: 'F-' + i, target: 'F-' + (i + 1), type: 'CONTEXT' };
    main.push(e);
    if (!byNode.has(e.source)) byNode.set(e.source, []);
    byNode.get(e.source).push(e);
  }
  const core = [];
  for (let i = 0; i < 10; i++) core.push({ source: 'core', target: 'hub-' + i, type: 'DOMAIN' });
  const reach = [];
  for (let i = 0; i < 8; i++) reach.push({ source: 'hub-r', target: 'R-' + i, type: 'DOMAIN' });
  return { main, core, reach, byNode };
}
function baseCtx(w, over = {}) {
  return { main: w.main, core: w.core, reach: w.reach, fresh: new Set(), byNode: w.byNode,
    rng: lcg(42), cap: 45, coreShare: 0.34, reachShare: 0.10, freshShare: 0.15, ...over };
}
function spawnLog(step, state, ctx, steps) {
  const spawns = [];
  let prev = new Set();
  for (let i = 0; i < steps; i++) {
    step(state, ctx);
    const now = new Set(state.active.map((a) => key({ source: a.s, target: a.t, type: a.type })));
    for (const k of now) if (!prev.has(k)) spawns.push(k);
    prev = now;
  }
  return spawns;
}

describe('U2 v2 — structure', () => {
  it('slice exists; cap is 55–65 with the pressure floor kept at 20', () => {
    const s = sparksSlice();
    const cap = s.match(/SPARKS_MAX_ACTIVE\s*=\s*(\d+)/);
    assert.ok(cap && +cap[1] >= 150 && +cap[1] <= 200, 'cap in 150–200 (v4: owner asked 150-200 sparks, 2026-10-27)');
    assert.ok(/SPARKS_MIN_ACTIVE\s*=\s*20/.test(s), 'floor stays 20');
  });

  it('trail buffers are sized for the longest (wave) trail', () => {
    const s = sparksSlice();
    assert.ok(/TRAIL[\s\S]{0,240}(16|MAX)/i.test(s) || /Math\.max\([^)]*TRAIL/i.test(s),
      'buffer sizing accounts for the 16-segment wave trail');
  });

  it('shimmer: named low-alpha band + twinkle in the slice', () => {
    const s = sparksSlice();
    const m = s.match(/SHIMMER[A-Z_]*\s*=\s*(0\.\d+)/);
    assert.ok(m, 'a SHIMMER_* alpha constant exists');
    const v = parseFloat(m[1]);
    assert.ok(v >= 0.15 && v <= 0.4, `shimmer base alpha ${v} in the visible-at-rest band (owner 2026-11-17)`);
    assert.ok(/twinkle|shimmer/i.test(s), 'twinkle logic present');
    assert.ok(/linkVisibility/.test(s), 'visibility is shimmer-driven now');
  });

  it('focus mode + reduced motion survive', () => {
    const s = sparksSlice();
    assert.ok(/selected|focus/i.test(s) && /opacity/i.test(s) && /(0\.9|1)\b/.test(s), 'focus solid path');
    assert.ok(/reducedMotion|prefers-reduced-motion/.test(s), 'reduced motion honoured');
  });

  it('observability: coverage + waves counters ride __sparks', () => {
    const s = sparksSlice();
    assert.ok(/nodesSparked/.test(s) && /nodesTotal/.test(s), 'coverage fields present');
    assert.ok(/boltsRun/.test(s), 'boltsRun counter present (waves retired into bolts, v3)');
  });

  it('non-regression: nav info hidden, focus/dim machinery survives', () => {
    assert.ok(src.includes('showNavInfo(false)'), 'nav info stays hidden');
    assert.ok(/DIM|LINK_OPACITY/.test(src), 'focus/dim machinery still present');
  });
});

describe('U2 v2 — scheduler behaviour (executed)', () => {
  it('sparksStep exists and keeps cap, real edges only, no duplicates', () => {
    const step = loadScheduler();
    const w = makeWorld();
    const poolKeys = new Set([...w.main, ...w.core, ...w.reach].map(key));
    const state = { active: [], bag: [], bagCycle: 0 };
    const ctx = baseCtx(w);
    for (let i = 0; i < 300; i++) {
      step(state, ctx);
      assert.ok(state.active.length <= 45, `cap at step ${i}`);
      const seen = new Set();
      for (const a of state.active) {
        const k = key({ source: a.s, target: a.t, type: a.type });
        assert.ok(poolKeys.has(k), `real edge ${k}`);
        assert.ok(!seen.has(k), `no dupe ${k}`);
        seen.add(k);
      }
    }
    assert.ok(state.active.length >= 35, 'pool stays well populated');
  });

  it('node coverage: one bag cycle offers every bag node a spark', () => {
    const step = loadScheduler();
    const w = makeWorld();
    const state = { active: [], bag: [], bagCycle: 0 };
    const ctx = baseCtx(w, { rng: lcg(7), coreShare: 0, reachShare: 0, freshShare: 0 });
    const touched = new Set();
    let prev = new Set();
    let guard = 0;
    while (state.bagCycle < 1 && guard++ < 3000) {
      step(state, ctx);
      const now = new Set(state.active.map((a) => key({ source: a.s, target: a.t, type: a.type })));
      for (const k of now) if (!prev.has(k)) { const [s] = k.split('|'); touched.add(s); }
      prev = now;
    }
    assert.ok(state.bagCycle >= 1, 'a full bag cycle completed');
    for (const node of w.byNode.keys()) assert.ok(touched.has(node), `node ${node} was offered a spark`);
  });

  it('fresh lane: a fresh edge fires early and far more often than a plain one', () => {
    const step = loadScheduler();
    const w = makeWorld();
    const freshEdge = w.main[0];
    const plainEdge = w.main[30];
    const state = { active: [], bag: [], bagCycle: 0 };
    const ctx = baseCtx(w, { rng: lcg(1234), fresh: new Set([key(freshEdge)]) });
    const spawns = spawnLog(step, state, ctx, 500);
    const firstFresh = spawns.indexOf(key(freshEdge));
    assert.ok(firstFresh !== -1 && firstFresh < 60, `fresh edge fired early (spawn #${firstFresh})`);
    const f = spawns.filter((k) => k === key(freshEdge)).length;
    const p = spawns.filter((k) => k === key(plainEdge)).length;
    assert.ok(f > p * 1.5, `fresh ${f} vs plain ${p}`);
  });

  it('core and reach shares land in their bands', () => {
    const step = loadScheduler();
    const w = makeWorld();
    const state = { active: [], bag: [], bagCycle: 0 };
    const ctx = baseCtx(w, { rng: lcg(99) });
    const spawns = spawnLog(step, state, ctx, 500);
    const coreN = spawns.filter((k) => w.core.some((e) => key(e) === k)).length;
    const reachN = spawns.filter((k) => w.reach.some((e) => key(e) === k)).length;
    const cs = coreN / spawns.length; const rs = reachN / spawns.length;
    assert.ok(cs >= 0.12 && cs <= 0.6, `core share ${cs.toFixed(2)}`);
    assert.ok(rs >= 0.02 && rs <= 0.25, `reach share ${rs.toFixed(2)}`);
  });

  it('empty pools never crash and never invent edges', () => {
    const step = loadScheduler();
    const state = { active: [], bag: [], bagCycle: 0 };
    const ctx = { main: [], core: [], reach: [], fresh: new Set(), byNode: new Map(),
      rng: lcg(1), cap: 45, coreShare: 0.34, reachShare: 0.1, freshShare: 0.15 };
    for (let i = 0; i < 50; i++) step(state, ctx);
    assert.equal(state.active.length, 0);
  });
});

describe('U2 v3 — boltPath behaviour (executed)', () => {
  function boltCtx(over = {}) {
    const coreEdges = [
      { source: 'core', target: 'hub-a', type: 'DOMAIN' },
      { source: 'core', target: 'hub-b', type: 'DOMAIN' },
    ];
    const hubEdges = []; const nodeDate = new Map();
    for (let i = 1; i <= 4; i++) {
      hubEdges.push({ source: 'hub-a', target: 'A-' + i, type: 'DOMAIN' });
      nodeDate.set('A-' + i, '2026-10-0' + i);
      hubEdges.push({ source: 'hub-b', target: 'B-' + i, type: 'DOMAIN' });
      nodeDate.set('B-' + i, '2026-09-0' + i);
    }
    const rel = [
      { source: 'A-1', target: 'B-2', type: 'SUPPORTS' },
      { source: 'A-2', target: 'A-3', type: 'CAUSES' },
    ];
    const relByNode = new Map();
    for (const e of rel) for (const n of [e.source, e.target]) {
      if (!relByNode.has(n)) relByNode.set(n, []);
      relByNode.get(n).push(e);
    }
    return { coreEdges, hubEdges, relByNode, nodeDate, rng: lcg(5), ...over };
  }

  it('boltPath returns a continuous path of real edges, core first', () => {
    const boltPath = loadBoltPath();
    for (let seed = 1; seed <= 40; seed++) {
      const ctx = boltCtx({ rng: lcg(seed) });
      const path = boltPath(ctx);
      assert.ok(path.length >= 2 && path.length <= 3, `length ${path.length} in 2–3`);
      assert.equal(path[0].source, 'core', 'starts at the core');
      const allowed = new Set([...ctx.coreEdges, ...ctx.hubEdges,
        ...[...ctx.relByNode.values()].flat()].map(key));
      for (const e of path) assert.ok(allowed.has(key(e)), `real edge ${key(e)}`);
      for (let i = 1; i < path.length; i++) {
        assert.equal(path[i].source, path[i - 1].target, 'legs connect head-to-tail');
      }
    }
  });

  it('boltPath: third hop follows a real relation when one exists', () => {
    const boltPath = loadBoltPath();
    let three = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const p = boltPath(boltCtx({ rng: lcg(seed) }));
      if (p.length === 3) { three++; assert.ok(p[2].type !== 'DOMAIN', 'third hop is a real relation'); }
    }
    assert.ok(three >= 5, `some bolts take the third hop (${three}/60)`);
  });

  it('boltPath: third hop uses OUTGOING relations only', () => {
    const boltPath = loadBoltPath();
    // B-2 has ONLY an incoming relation (X -> B-2); it must never gain a third hop.
    const ctx = boltCtx();
    ctx.relByNode.set('B-2', [{ source: 'X-9', target: 'B-2', type: 'SUPPORTS' }]);
    let landed = 0;
    for (let seed = 1; seed <= 80; seed++) {
      const p = boltPath(boltCtx({ rng: lcg(seed), relByNode: ctx.relByNode }));
      if (p.length >= 2 && p[1].target === 'B-2') {
        landed++;
        assert.equal(p.length, 2, 'no third hop from an incoming-only node');
      }
    }
    assert.ok(landed >= 3, `bolts did land on B-2 (${landed}/80)`);
  });

  it('boltPath: graceful gaps — no core edges means no path; a bare hub gives one leg', () => {
    const boltPath = loadBoltPath();
    assert.deepEqual(boltPath(boltCtx({ coreEdges: [] })), []);
    const p = boltPath(boltCtx({ hubEdges: [] }));
    assert.equal(p.length, 1, 'core spoke alone');
    assert.equal(p[0].source, 'core');
  });

  it('boltPath with preferNewest ends at the newest fact of the chosen hub', () => {
    const boltPath = loadBoltPath();
    for (let seed = 1; seed <= 20; seed++) {
      const p = boltPath(boltCtx({ rng: lcg(seed), preferNewest: true }));
      assert.ok(p.length >= 2, 'path reaches a fact');
      const hub = p[0].target;
      const newest = hub === 'hub-a' ? 'A-4' : 'B-4';
      assert.equal(p[1].target, newest, `newest of ${hub}`);
    }
  });
});

/* ---- v2.1 strikePlan + waves: RETIRED in v3 (owner's traversal
 * brief, 2026-10-27): core strikes and growth waves are replaced
 * by boltPath above; the whole-network light-up leaves random
 * strikes. strikesRun stays on __sparks (bolts count into it). */

/* ---- v3 QUALIFIED LINES (owner: criteria-based permanent lines)
 * sparksQualified — between // SPARKS-QUAL:begin / :end
 *   function sparksQualified(type, s, t) -> bool
 *   true for typed relations (the QUALIFIED_TYPES list) and for
 *   DOMAIN edges touching the core; CONTEXT and hub spokes are
 *   NOT qualified. */
describe('U2 v3 — qualified lines (executed)', () => {
  it('sparksQualified classifies by type, core contact and connectedness', () => {
    const q = loadQualified();
    const connected = new Set(['A-1', 'B-2']);
    for (const t of ['CAUSES', 'CAUSED-BY', 'SUPPORTS', 'ENABLES', 'REFINES',
      'EXTENDS', 'CHALLENGES', 'BLOCKS', 'UPDATES', 'INSTANCE']) {
      assert.equal(q(t, 'A', 'B', connected), true, `${t} qualified`);
    }
    assert.equal(q('CONTEXT', 'A-1', 'B-2', connected), false, 'CONTEXT never qualified');
    assert.equal(q('DOMAIN', 'core', 'hub-a', connected), true, 'core spoke qualified');
    assert.equal(q('DOMAIN', 'hub-a', 'A-1', connected), true, 'spoke of a connected fact qualified');
    assert.equal(q('DOMAIN', 'A-1', 'hub-a', connected), true, 'spoke (reversed) qualified');
    assert.equal(q('DOMAIN', 'hub-a', 'Z-9', connected), false, 'spoke of an unconnected fact not qualified');
    assert.equal(q('DOMAIN', 'hub-a', 'Z-9', new Set()), false, 'empty connected set safe');
    assert.equal(q('causes', 'A', 'B', connected), true, 'case-insensitive');
    assert.equal(q(undefined, 'A', 'B', connected), false, 'missing type safe');
  });

  it('qualified lines render in their own alpha band', () => {
    const s = sparksSlice();
    const m = s.match(/QUAL_ALPHA\s*=\s*(0\.\d+)/);
    assert.ok(m && parseFloat(m[1]) >= 0.22 && parseFloat(m[1]) <= 0.40,
      `QUAL_ALPHA ${m && m[1]} in 0.22–0.40`);
  });

  it('load cuts landed: digest at 1 Hz, glow refresh coalesced at 250 ms', () => {
    const s = sparksSlice();
    assert.ok(/SHIMMER_DIGEST_MS\s*=\s*1000/.test(s), 'shimmer digest 1000 ms');
    assert.ok(/GLOW_REFRESH_MS\s*=\s*250/.test(s), 'glow refresh 250 ms');
  });

  it('the glow throttle cannot be defeated by a zero reset', () => {
    assert.ok(!/glowAt\s*=\s*0/.test(sparksSlice()), 'no glowAt = 0 reset in the slice');
  });

  it('bolt cadence pins: events every ~0.6–1.2 s', () => {
    const s = sparksSlice();
    const mn = s.match(/BOLT_GAP_MIN_MS\s*=\s*(\d+)/);
    const mx = s.match(/BOLT_GAP_MAX_MS\s*=\s*(\d+)/);
    assert.ok(mn && +mn[1] >= 500 && +mn[1] <= 800, `bolt gap min ${mn && mn[1]}`);
    assert.ok(mx && +mx[1] >= 900 && +mx[1] <= 1300, `bolt gap max ${mx && mx[1]}`);
  });
});

/* ---- v4.2 STORM TUNING + PEER STRIKES (Max, owner amendment 7) ----
 * peerPlan — between // SPARKS-PEER:begin / :end
 *   function peerPlan(ctx) -> {edge, nodes:[a,b]} | null
 *   ctx = { links:[e], rng } — one uniform random link and its
 *   two endpoints; null when there are no links. */
const loadPeerPlan = () => loadFn('// SPARKS-PEER:begin', '// SPARKS-PEER:end', 'peerPlan');

describe('U2 v4.2 — storm tuning + peer strikes', () => {
  it('shimmer floor (owner 2026-11-17): every data edge is clearly visible at rest', () => {
    const s = sparksSlice();
    const base = s.match(/SHIMMER_BASE\s*=\s*(0\.\d+)/);
    assert.ok(base && parseFloat(base[1]) >= 0.2, 'SHIMMER_BASE >= 0.2');
    const dom = s.match(/SHIMMER_DOMAIN\s*=\s*(0\.\d+)/);
    assert.ok(dom && parseFloat(dom[1]) >= 0.15, 'SHIMMER_DOMAIN >= 0.15 (the 49 degree-1 spokes)');
  });

  it('sparksRestAlpha never returns below EDGE_REST_FLOOR for any edge kind, twinkle phase or static', () => {
    const consts = ['SHIMMER_BASE', 'SHIMMER_DOMAIN', 'QUAL_ALPHA', 'EDGE_REST_FLOOR']
      .map((n) => src.match(new RegExp(`const ${n}\\s*=\\s*[0-9.]+;`))[0]).join('\n');
    const fn = src.match(/function sparksRestAlpha[\s\S]*?\n  \}\n/)[0];
    const restAlpha = new Function(`${consts}\n${fn}\nreturn { sparksRestAlpha, EDGE_REST_FLOOR };`)();
    for (const q of [false, true]) for (const d of [false, true]) for (const sn of [null, -1, -0.5, 0, 1]) {
      const a = restAlpha.sparksRestAlpha(q, d, sn);
      assert.ok(a >= restAlpha.EDGE_REST_FLOOR && a >= 0.16, `q=${q} domain=${d} sn=${sn} alpha ${a} >= floor`);
    }
  });

  it('peerPlan returns a real link and its endpoints; null on empty', () => {
    const peerPlan = loadPeerPlan();
    const links = [
      { source: 'A', target: 'B', type: 'SUPPORTS' },
      { source: 'B', target: 'C', type: 'CAUSES' },
      { source: 'C', target: 'D', type: 'CONTEXT' },
    ];
    const seen = new Set();
    for (let i = 0; i < 60; i++) {
      const p = peerPlan({ links, rng: lcg(i + 1) });
      assert.ok(p && links.some((e) => key(e) === key(p.edge)), 'real link');
      assert.deepEqual([...p.nodes].sort(), [p.edge.source, p.edge.target].sort(), 'endpoints match');
      seen.add(key(p.edge));
    }
    assert.ok(seen.size >= 2, 'peer picks vary');
    assert.equal(peerPlan({ links: [], rng: lcg(1) }), null, 'empty -> null');
  });
});

/* ---- v4.3 THUNDER VISIBILITY FIX (Max, owner report 2026-10-27:
 * "I dont see thunder effect"). Root cause found by Max in code:
 * both directors were gated on SP.ema > 24, but SP.ema is the rAF
 * FRAME-INTERVAL average — any device under ~42 fps (most phones
 * with this scene) sits above 24 ms forever, so strikes and waves
 * were postponed indefinitely while sparks kept running. The 24 ms
 * logic stays ONLY for cap/trail degradation; the directors get
 * their own ceiling, STRIKE_EMA_MAX_MS, high enough that only a
 * truly struggling device pauses the storm.
 *
 * ---- v4.4 SUPERSEDES the v4.3 director tests (owner, later the
 * same morning: on mobile the storm shows ONLY at the start, then
 * stops). His phone is the test — any fps-derived gate can still
 * strangle the storm once the scene gets busy, and the cap
 * ratchet (600 fast frames to recover one step) never climbs
 * back on a phone. v4.4 law: the directors carry NO ema gate at
 * all; degradation recovers promptly (fast > 120); the shimmer
 * digest skips heavy frames instead of feeding the spiral; and a
 * watchdog revives a stalled rAF loop from the scheduler tick. */
/* ---- v4 (owner eye test on v3): sparks 150–200, thunder on
 * every relation kind, qualified ~50%, no load-then-hide flash.
 * fieldPath — between // SPARKS-FIELD:begin / :end
 *   function fieldPath(ctx) -> [e] or [e, e]
 *   ctx = { links:[e], outBy: Map<nodeId, e[]>, rng }
 *   One uniform link, plus (when the target has outgoing
 *   edges) one continuation with probability ~0.5. */
const loadFieldPath = () => loadFn('// SPARKS-FIELD:begin', '// SPARKS-FIELD:end', 'fieldPath');

describe('U2 v4 — field bolts + first frame', () => {
  it('fieldPath returns real continuous edges; empty world is empty', () => {
    const fieldPath = loadFieldPath();
    const links = [
      { source: 'A', target: 'B', type: 'CONTEXT' },
      { source: 'B', target: 'C', type: 'DOMAIN' },
      { source: 'C', target: 'D', type: 'CAUSES' },
      { source: 'X', target: 'Y', type: 'CONTEXT' },
    ];
    const outBy = new Map();
    for (const e of links) {
      if (!outBy.has(e.source)) outBy.set(e.source, []);
      outBy.get(e.source).push(e);
    }
    let two = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const p = fieldPath({ links, outBy, rng: lcg(seed) });
      assert.ok(p.length >= 1 && p.length <= 2, 'length 1–2');
      assert.ok(links.includes(p[0]), 'first leg is a real link object');
      if (p.length === 2) {
        two++;
        assert.equal(p[1].source, p[0].target, 'continuation is continuous');
        assert.ok(links.includes(p[1]), 'second leg real');
      }
    }
    assert.ok(two >= 5, `continuations happen (${two}/60)`);
    assert.deepEqual(fieldPath({ links: [], outBy: new Map(), rng: lcg(1) }), []);
  });

  it('first frame: shimmer accessor + visibility are installed in the constructor chain, before graphData', () => {
    const i = src.indexOf('ForceGraph3D(');
    const j = src.indexOf('.graphData(', i);
    assert.ok(i !== -1 && j > i, 'constructor chain located');
    const chain = src.slice(i, j);
    assert.ok(/linkColor\(sparksShimmerAccessor/.test(chain), 'shimmer accessor in the constructor chain');
    assert.ok(/linkVisibility\(/.test(chain) && /composeLinkVis|s5vis/.test(chain), 'composed visibility in the constructor chain');
  });
});

describe('U2 v4.4 — the storm cannot be fps-gated', () => {
  it('the strike director carries no ema condition at all', () => {
    const a = src.indexOf('function sparksStrikeTick');
    const b = src.indexOf('function sparksGlowRefresh');
    assert.ok(a !== -1 && b > a, 'strike director located');
    assert.ok(!/ema/.test(src.slice(a, b)), 'no ema anywhere in the strike director');
  });

  it('the wave director is retired — no invocation remains (v3)', () => {
    assert.ok(!/sparksWaveTick\(/.test(sparksSlice()), 'wave director never invoked');
  });

  it('no STRIKE_EMA_MAX_MS remains (the gate itself is gone)', () => {
    assert.ok(!/STRIKE_EMA_MAX_MS/.test(sparksSlice()), 'gate constant removed');
  });

  it('degradation recovers promptly and a stalled frame loop is revived', () => {
    const s = sparksSlice();
    assert.ok(/fast\s*>\s*120/.test(s), 'recovery threshold is 120 fast frames');
    assert.ok(/cancelAnimationFrame\(SP\.raf\)/.test(s), 'watchdog cancels a stalled rAF');
  });
});

