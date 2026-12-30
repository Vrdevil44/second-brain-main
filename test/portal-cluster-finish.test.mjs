/**
 * test/portal-cluster-finish.test.mjs
 *
 * CLUSTER FINISH — written by the coordinator BEFORE the build
 * (QA separation; the builder runs this file, never edits it).
 * Plan: build-plan-2026-11-15.md item 1 (gravity + clusters).
 *
 * Defect (live judging after the growth batch 0b82e09): no distinct
 * clumps around local hubs; still one radial mass around Core, just
 * spread out. Code causes in clusterGravity:
 *  - degree counts DOMAIN scaffolding edges (1,001 of 1,326), so a
 *    node's "local hub" is almost always its DOMAIN hub — real local
 *    neighbourhoods (incl. cross-domain ones) never win hub selection.
 *  - the pull weight 0.05/sqrt(degree) collapses against those inflated
 *    degrees (a domain hub with degree ~300 gives w ~ 0.003).
 *  - the 48-unit dead zone is wide relative to cluster scale (min
 *    spacing is 24), so clusters cannot tighten.
 *
 * CONTRACT pinned here (tune inside the existing force, no redesign):
 *  X1: hub selection uses REAL relations only — DOMAIN edges do not
 *      count toward degree or hub candidacy.
 *  X2: dead zone is 30 units: a satellite 40 units from its hub is
 *      pulled; one 20 units away is left alone (no collapse).
 *  X3: pull strength: base weight >= 0.10 with sqrt(real-degree)
 *      softening retained — a satellite 150 units from a degree-9 hub
 *      gains >= 4.0 velocity toward it in one alpha=1 application.
 *  X4: force-level simulation (clusterGravity only, d3-style alpha
 *      decay + velocity decay, the growth lane's sim discipline): two
 *      real-relation clusters starting mixed must separate — >= 90% of
 *      satellites end nearest their own hub and mean intra-hub
 *      distance shrinks >= 35%.
 * Force callbacks under test may use only S (with S.graph.graphData()),
 * hash01 and idOf as free variables — same discipline as the growth test.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

function bodyOf(src, from) {
  const start = src.indexOf('{', from);
  assert.ok(start !== -1, 'opening brace found');
  let depth = 0, i = start, mode = null;
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (mode === 'line') { if (c === '\n') mode = null; }
    else if (mode === 'block') { if (c === '*' && n === '/') { mode = null; i++; } }
    else if (mode === "'" || mode === '"' || mode === '`') { if (c === '\\') i++; else if (c === mode) mode = null; }
    else if (c === '/' && n === '/') mode = 'line';
    else if (c === '/' && n === '*') mode = 'block';
    else if (c === "'" || c === '"' || c === '`') mode = c;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
    i++;
  }
  assert.fail('unbalanced braces');
}

const hash01At = UNI.indexOf('function hash01(');
assert.ok(hash01At !== -1, 'module-level hash01 exists');
const hash01 = new Function('return function hash01' + UNI.slice(hash01At + 'function hash01'.length, UNI.indexOf('{', hash01At)) + bodyOf(UNI, hash01At))();

let idOf = (x) => (x && typeof x === 'object' ? x.id : x);
const idOfAt = UNI.indexOf('const idOf =');
if (idOfAt !== -1) {
  const end = UNI.indexOf(';', idOfAt);
  idOf = new Function('return (' + UNI.slice(idOfAt + 'const idOf ='.length, end).trim() + ');')();
}

function clusterForce(data) {
  const at = UNI.indexOf("d3Force('clusterGravity',");
  assert.ok(at !== -1, "force 'clusterGravity' is registered via d3Force");
  const cbAt = UNI.indexOf('(alpha) =>', at);
  assert.ok(cbAt !== -1, 'clusterGravity has an (alpha) => callback');
  const src = '(alpha) =>' + bodyOf(UNI, cbAt);
  const S = { graph: { graphData: () => data } };
  return new Function('S', 'hash01', 'idOf', 'return (' + src + ');')(S, hash01, idOf);
}

const mk = (id, x, y = 0, z = 0) => ({ id, gravity: 0.2, x, y, z, vx: 0, vy: 0, vz: 0 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// ---- X1: hub = real relations, not scaffolding -------------------------------
test('X1: hub selection ignores DOMAIN scaffolding (real hub wins)', () => {
  const dh = mk('domain-hub', -200, 40);       // degree 11 via DOMAIN only
  const rh = mk('real-hub', 200, 0);           // degree 5 via CONTEXT
  const x = mk('probe', 0, 0);
  const nodes = [dh, rh, x];
  const links = [{ source: dh, target: x, type: 'DOMAIN' }, { source: rh, target: x, type: 'CONTEXT' }];
  for (let i = 0; i < 10; i++) {
    const leaf = mk('dleaf-' + i, -210, 40 + i);
    nodes.push(leaf);
    links.push({ source: dh, target: leaf, type: 'DOMAIN' });
  }
  for (let i = 0; i < 4; i++) {
    const leaf = mk('rleaf-' + i, 210, i * 2);
    nodes.push(leaf);
    links.push({ source: rh, target: leaf, type: 'CONTEXT' });
  }
  clusterForce({ nodes, links })(1);
  assert.ok(x.vx > 0, 'probe must be pulled toward its REAL hub at +x, not the domain hub (vx=' + x.vx + ')');
});

// ---- X2: dead zone 30 ---------------------------------------------------------
test('X2a: satellite 40 units from its hub is pulled (dead zone < 40)', () => {
  const hub = mk('hub', 0, 0);
  const sat = mk('sat', 40, 0);
  const nodes = [hub, sat];
  const links = [{ source: hub, target: sat, type: 'CONTEXT' }];
  for (let i = 0; i < 5; i++) {
    const leaf = mk('leaf-' + i, -30, i * 10);
    nodes.push(leaf);
    links.push({ source: hub, target: leaf, type: 'CONTEXT' });
  }
  clusterForce({ nodes, links })(1);
  assert.ok(sat.vx < 0, 'satellite at 40 units must gain velocity toward hub at origin (vx=' + sat.vx + ')');
});

test('X2b: satellite 20 units from its hub is left alone (dead zone >= 20)', () => {
  const hub = mk('hub', 0, 0);
  const sat = mk('sat', 20, 0);
  const nodes = [hub, sat];
  const links = [{ source: hub, target: sat, type: 'CONTEXT' }];
  for (let i = 0; i < 5; i++) {
    const leaf = mk('leaf-' + i, -30, i * 10);
    nodes.push(leaf);
    links.push({ source: hub, target: leaf, type: 'CONTEXT' });
  }
  clusterForce({ nodes, links })(1);
  assert.ok(Math.abs(sat.vx) < 1e-9 && Math.abs(sat.vy) < 1e-9 && Math.abs(sat.vz) < 1e-9,
    'satellite inside the dead zone must not be pulled (v=' + sat.vx + ',' + sat.vy + ',' + sat.vz + ')');
});

// ---- X3: pull strength ---------------------------------------------------------
test('X3: pull at 150 units from a degree-9 hub is at least 4.0 (alpha=1)', () => {
  const hub = mk('hub', 0, 0);
  const sat = mk('sat', 150, 0);
  const nodes = [hub, sat];
  const links = [{ source: hub, target: sat, type: 'CONTEXT' }];
  for (let i = 0; i < 8; i++) {
    const leaf = mk('leaf-' + i, -40, i * 8);
    nodes.push(leaf);
    links.push({ source: hub, target: leaf, type: 'CONTEXT' });
  }
  clusterForce({ nodes, links })(1);
  const v = Math.hypot(sat.vx, sat.vy, sat.vz);
  assert.ok(sat.vx < 0 && v >= 4.0, 'velocity toward hub must be >= 4.0, got ' + v.toFixed(2));
});

// ---- X4: separation simulation ---------------------------------------------------
test('X4: two mixed clusters separate under the tuned force', () => {
  const hubA = mk('hub-a', -170, 0);
  const hubB = mk('hub-b', 170, 0);
  const nodes = [hubA, hubB];
  const links = [];
  const sats = [];
  // Deterministic pseudo-random band around the centre (mixed start).
  let seed = 42;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 12; i++) {
    const own = i % 2 === 0 ? hubA : hubB;
    const s = mk('sat-' + i, (rnd() - 0.5) * 90, (rnd() - 0.5) * 160, (rnd() - 0.5) * 160);
    s._own = own.id;
    nodes.push(s); sats.push(s);
    links.push({ source: own, target: s, type: 'CONTEXT' });
    // each hub also holds a couple of anchored members so its degree is real
    if (i < 4) {
      const anchor = mk('anchor-' + i, own.x + 25, (rnd() - 0.5) * 40, (rnd() - 0.5) * 40);
      nodes.push(anchor);
      links.push({ source: own, target: anchor, type: 'CONTEXT' });
    }
  }
  const data = { nodes, links };
  const intra = () => sats.reduce((sum, s) => sum + dist(s, s._own === 'hub-a' ? hubA : hubB), 0) / sats.length;
  const before = intra();
  const force = clusterForce(data);
  let alpha = 1;
  for (let tick = 0; tick < 300; tick++) {
    force(alpha);
    for (const n of nodes) {
      n.vx *= 0.6; n.vy *= 0.6; n.vz *= 0.6;
      n.x += n.vx; n.y += n.vy; n.z += n.vz;
    }
    alpha *= Math.pow(0.001, 1 / 300); // d3-style alpha decay 1 -> 0.001
  }
  const after = intra();
  let own = 0;
  for (const s of sats) if ((dist(s, hubA) < dist(s, hubB)) === (s._own === 'hub-a')) own++;
  assert.ok(after <= before * 0.65, 'mean intra-hub distance must shrink >= 35% (' + before.toFixed(1) + ' -> ' + after.toFixed(1) + ')');
  assert.ok(own / sats.length >= 0.9, '>= 90% of satellites must end nearest their own hub (got ' + own + '/' + sats.length + ')');
});
