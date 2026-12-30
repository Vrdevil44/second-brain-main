// Growth Law + local-gravity clusters — PRE-WRITTEN by the coordinator
// (non-builder, QA separation). The builder RUNS this file
// (`node --test test/portal-growth-clusters.test.mjs`), never edits it.
// Plan: build-plan-2026-11-15.md item 1 (GROWTH LAW, owner 2026-11-15).
//
// Defect: the 3D layout's outer bound was tuned for ~576 nodes (gravity shell
// rim ~390 renderer units). At 970 nodes the same volume is reused, so the
// brain reads congested/dense instead of growing. And nodes with strong
// neighbourhoods form no local clusters — everything collapses toward the
// centre mass with no minimum spacing.
//
// CONTRACT pinned here (behavioural, extracted from the real source):
//  G1: the brainGravity implied target radius GROWS with node count,
//      roughly cube-root (volume grows with N, density ~constant). The
//      scale never drops below 1: at or under the ~576 reference size,
//      today's geometry is the floor (no shrink).
//  G2: at the reference size (~576) today's geometry is roughly preserved,
//      and gravity ordering holds (higher gravity -> smaller target).
//  G3: the membrane keeps deriving its radius from edgeRadius() so the
//      shell expands with the grown layout.
//  C1: a force registered as 'minSpacing' pushes too-close node pairs
//      apart, leaves distant pairs untouched, and never emits NaN.
//  C2: a force registered as 'clusterGravity' pulls a node toward its
//      highest-degree neighbour (its local hub) regardless of domain/kind,
//      and does not move unlinked nodes.
// Force callbacks under test may use only S (with S.graph.graphData()),
// hash01 and idOf as free variables — the same discipline as brainGravity.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');

// Brace-match from the first '{' at/after `from`, skipping strings + comments.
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

// ---- Extract the real code under test --------------------------------------
const hash01At = UNI.indexOf('function hash01(');
assert.ok(hash01At !== -1, 'module-level hash01 exists');
const hash01 = new Function('return function hash01' + UNI.slice(hash01At + 'function hash01'.length, UNI.indexOf('{', hash01At)) + bodyOf(UNI, hash01At))();

let idOf = (x) => (x && typeof x === 'object' ? x.id : x);
const idOfAt = UNI.indexOf('const idOf =');
if (idOfAt !== -1) {
  const end = UNI.indexOf(';', idOfAt);
  idOf = new Function('return (' + UNI.slice(idOfAt + 'const idOf ='.length, end).trim() + ');')();
}

function extractForce(name) {
  const at = UNI.indexOf("d3Force('" + name + "',");
  assert.ok(at !== -1, "force '" + name + "' is registered via d3Force");
  const cbAt = UNI.indexOf('(alpha) =>', at);
  assert.ok(cbAt !== -1, "force '" + name + "' has an (alpha) => callback");
  const src = '(alpha) =>' + bodyOf(UNI, cbAt);
  return (data) => {
    const S = { graph: { graphData: () => data } };
    return new Function('S', 'hash01', 'idOf', 'return (' + src + ');')(S, hash01, idOf);
  };
}

// Pick a probe id whose gravity fill factor is comfortably mid-range, so the
// implied-target ratio reflects the shell scaling, not the floor.
function pickProbe() {
  for (let i = 0; i < 200; i++) {
    const id = 'probe-' + i;
    const fill = 0.12 + 0.88 * hash01(id + ':gr');
    if (fill >= 0.55 && fill <= 0.95) return { id, fill };
  }
  assert.fail('no probe id with mid-range fill found');
}
const PROBE = pickProbe();

function nodeSet(total, probeGravity) {
  const nodes = [];
  for (let i = 0; i < total - 1; i++) {
    nodes.push({ id: 'filler-' + i, gravity: 0.10, x: 50, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
  }
  const probe = { id: PROBE.id, gravity: probeGravity, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  nodes.push(probe);
  return { nodes, probe };
}

// Implied target radius of the probe under brainGravity: bisect the radius
// where the radial velocity change flips sign (sign-only => strength-free).
function impliedTarget(total, gravity, alpha = 1) {
  const { nodes, probe } = nodeSet(total, gravity);
  const force = extractForce('brainGravity')({ nodes, links: [] });
  const signAt = (r) => {
    probe.x = r; probe.y = 0; probe.z = 0; probe.vx = 0; probe.vy = 0; probe.vz = 0;
    force(alpha);
    return Math.sign(probe.vx);
  };
  let lo = 1, hi = 1200;
  assert.equal(signAt(lo), 1, 'inside any sane target, the force pushes outward');
  assert.equal(signAt(hi), -1, 'beyond any sane target, the force pulls inward');
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (signAt(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// ---- G: growth law ----------------------------------------------------------
test('G1: gravity target radius grows with node count, roughly cube-root', () => {
  const tSmall = impliedTarget(200, 0.10);
  const tLarge = impliedTarget(1600, 0.10);
  const ratio = tLarge / tSmall;
  assert.ok(ratio >= 1.25, 'target at N=1600 must grow well beyond N=200 (cube-root law, clamped variants included); ratio got ' + ratio.toFixed(2));
  assert.ok(ratio <= 2.8, 'growth must stay near cube-root, not linear; ratio got ' + ratio.toFixed(2));
  const preFix = 70 + 320 * 0.9 * PROBE.fill;
  assert.ok(tSmall >= 0.95 * preFix, 'below the reference size the layout must not shrink under today\'s geometry (' + tSmall.toFixed(1) + ' vs ' + preFix.toFixed(1) + ')');
});

test('G2: reference-size geometry roughly preserved; gravity ordering holds', () => {
  const g = 0.10;
  const preFix = 70 + 320 * (1 - g) * PROBE.fill; // today's formula at any N
  const tRef = impliedTarget(576, g);
  assert.ok(Math.abs(tRef - preFix) <= 0.30 * preFix,
    'at N=576 the target should stay near today\'s ' + preFix.toFixed(1) + ', got ' + tRef.toFixed(1));
  const tHigh = impliedTarget(970, 0.90);
  const tLow = impliedTarget(970, 0.10);
  assert.ok(tHigh < tLow, 'higher gravity must sit closer to the core (' + tHigh.toFixed(1) + ' < ' + tLow.toFixed(1) + ')');
});

test('G3: membrane radius still derives from edgeRadius() (shell follows growth)', () => {
  assert.ok(UNI.includes('edgeRadius() * 1.08'), 'membraneFx keeps R = edgeRadius() * 1.08');
});

// ---- C: clusters + spacing ----------------------------------------------------
test('C1: minSpacing separates too-close pairs, ignores distant pairs, never NaN', () => {
  const mk = (id, x) => ({ id, gravity: 0.1, x, y: 0, z: 0, vx: 0, vy: 0, vz: 0 });
  const a = mk('a', 0), b = mk('b', 3);
  extractForce('minSpacing')({ nodes: [a, b], links: [] })(1);
  assert.ok(a.vx < 0 && b.vx > 0, 'pair 3 units apart must be pushed apart (a.vx=' + a.vx + ', b.vx=' + b.vx + ')');

  const c = mk('c', 0), d = mk('d', 300);
  extractForce('minSpacing')({ nodes: [c, d], links: [] })(1);
  assert.ok(Math.abs(c.vx) < 1e-9 && Math.abs(d.vx) < 1e-9, 'pair 300 units apart must be untouched');

  const e = mk('e', 5), f = mk('f', 5); // coincident: must not blow up
  extractForce('minSpacing')({ nodes: [e, f], links: [] })(1);
  for (const n of [e, f]) {
    assert.ok(Number.isFinite(n.vx) && Number.isFinite(n.vy) && Number.isFinite(n.vz), 'coincident pair stays finite');
  }
});

test('C2: clusterGravity pulls a node toward its local hub across domains; unlinked nodes stay', () => {
  const hub = { id: 'hub', kind: 'projects', gravity: 0.5, x: 100, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  const nodes = [hub];
  const links = [];
  for (let i = 0; i < 8; i++) {
    const leaf = { id: 'leaf-' + i, kind: 'topics', gravity: 0.2, x: 90 + i, y: i * 3, z: 0, vx: 0, vy: 0, vz: 0 };
    nodes.push(leaf);
    links.push({ source: hub, target: leaf });
  }
  // Probe: a different kind/domain than the hub, linked only to the hub,
  // sitting far on the opposite side of the core.
  const probe = { id: 'probe-leaf', kind: 'people', gravity: 0.2, x: -150, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  nodes.push(probe);
  links.push({ source: hub, target: probe });
  const stray = { id: 'stray', kind: 'people', gravity: 0.2, x: -150, y: 80, z: 0, vx: 0, vy: 0, vz: 0 };
  nodes.push(stray);

  extractForce('clusterGravity')({ nodes, links })(1);
  assert.ok(probe.vx > 0, 'probe must gain velocity toward its hub at +x (vx=' + probe.vx + ')');
  assert.ok(Math.abs(stray.vx) < 1e-9 && Math.abs(stray.vy) < 1e-9 && Math.abs(stray.vz) < 1e-9,
    'unlinked node must not be moved by clusterGravity');
});
