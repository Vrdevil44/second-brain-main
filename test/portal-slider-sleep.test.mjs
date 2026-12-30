// test/portal-slider-sleep.test.mjs — S5 growth slider + sleep face guards.
// PRE-WRITTEN by Max BEFORE the S5 build dispatch (S4 pattern). The builder
// RUNS these guards, never edits them. Guards (ax)-(bn) per the FINAL packet
// hidden_files/s5-slider-sleep-build-packet.md (Claude CLI Sonnet stage-3,
// APPROVE-WITH-CHANGES D1-D21 + Max corrections M-R1/M-R2).
// On a clean tree (no S5 code) most guards FAIL by design — that is the
// self-check proving the guards bite. A guard must never crash on missing
// slices: missing code fails, it does not throw the runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : '');

function slice(text, begin, end) {
  const a = text.indexOf(begin);
  if (a < 0) return '';
  const b = text.indexOf(end, a + begin.length);
  return b < 0 ? '' : text.slice(a + begin.length, b);
}
const appJs = read('portal/app.js');
const uniJs = read('portal/universe.js');
const css = read('portal/styles.css');
const html = read('portal/index.html');
const jsSlice = slice(appJs, '// ==== S5:begin ====', '// ==== S5:end ====')
  + '\n' + slice(uniJs, '// ==== S5:begin ====', '// ==== S5:end ====');
const cssSlice = slice(css, '/* ==== S5:begin ==== */', '/* ==== S5:end ==== */');
const htmlSlice = slice(html, '<!-- S5:begin -->', '<!-- S5:end -->');

// Load the S5 slice in a vm sandbox; returns the sliderSleep namespace or null.
function loadSliderSleep() {
  if (!jsSlice.trim()) return null;
  const sandbox = { console, sliderSleep: undefined };
  vm.createContext(sandbox);
  try {
    vm.runInContext(jsSlice, sandbox, { timeout: 5000 });
  } catch {
    return null;
  }
  return sandbox.sliderSleep || null;
}

const ID_RE = /^(F-\d+|C-\d+|core|domain-[a-z0-9-]+)$/; // script's own ID_RE (M-R1)
const FIXTURE = (() => {
  try { return JSON.parse(read('test/fixtures/slider-sleep-snapshot.json')); } catch { return null; }
})();
const ROW_KEYS = new Set(['v', 'beat', 'at', 'born_nodes', 'died_nodes', 'born_edges', 'counts', 'graph_blob', 'genesis']);

test('(ax) slider renders: native range input + label + counts, focus-visible parity', () => {
  assert.match(htmlSlice, /<input[^>]*type=["']range["']/);
  assert.match(htmlSlice, /id=["'][^"']*(slider|range)[^"']*["']/i);
  assert.ok(htmlSlice.length > 0 && /beat/i.test(htmlSlice));
  const hovers = [...cssSlice.matchAll(/:hover/g)].length;
  const focusVis = [...cssSlice.matchAll(/:focus-visible/g)].length;
  assert.ok(hovers === 0 || focusVis >= hovers, 'every :hover needs a :focus-visible rule');
});

test('(ay) planVisible pure function exists with the D13 return shape', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.planVisible === 'function', 'sliderSleep.planVisible missing');
  assert.ok(typeof ss.formatLabel === 'function', 'sliderSleep.formatLabel missing (D14)');
  assert.ok(typeof ss.inputToRow === 'function', 'sliderSleep.inputToRow missing (D15)');
});

test('(az) deaths exact + final row == full graph, against the real snapshot (D12)', () => {
  assert.ok(FIXTURE, 'fixture missing');
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.planVisible === 'function');
  const rows = FIXTURE.history_rows;
  const out98 = ss.planVisible(rows, 1);
  const died = new Set(rows[1].died_nodes);
  assert.equal(out98.visibleNodes.filter((id) => died.has(id)).length, 0);
  // MAX RULING 2026-10-24 (manager, non-builder; product untouched):
  // a rows-only call cannot know which 10 of the 1539 cumulative born
  // triples fall outside the graph edge set (all 10 have both endpoints
  // in graph.json, so no rows-only rule drops them). Runtime always
  // passes the graph (sliderSleep.graph via graphFacts), so the exact
  // final-row assertion must pass the same graph input runtime uses.
  const graph = { edgeKeys: new Set(FIXTURE.graph_edges.map((e) => e.join('>'))) };
  const last = ss.planVisible(rows, rows.length - 1, graph);
  assert.deepEqual([...last.visibleNodes].sort(), [...FIXTURE.graph_ids].sort());
  // Spread (S4 precedent): direct deepEqual of a vm-realm array fails on
  // prototype even when contents are equal; spreading moves it to the
  // main realm, as the nodes assertion above already does.
  assert.deepEqual(
    [...last.visibleEdges.map((e) => e.join('>'))].sort(),
    [...FIXTURE.graph_edges.map((e) => e.join('>'))].sort(),
  );
});

test('(ba) edge filter + counts identity (D13)', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.planVisible === 'function');
  const rows = FIXTURE.history_rows;
  for (let i = 0; i < rows.length; i++) {
    const out = ss.planVisible(rows, i);
    assert.equal(out.counts, rows[i].counts, 'counts must BE the row counts object');
    const vis = new Set(out.visibleNodes);
    const gids = new Set(FIXTURE.graph_ids);
    for (const [s, t] of out.visibleEdges) {
      assert.ok(vis.has(s) && vis.has(t), `edge ${s}>${t} references a hidden node`);
      assert.ok(gids.has(s) && gids.has(t), `edge ${s}>${t} references a non-graph id`);
    }
  }
});

test('(bb) formatLabel numbers are exactly the allowed set (D14)', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.formatLabel === 'function');
  const rows = FIXTURE.history_rows;
  const drawn = { nodes: 551, edges: 351 };
  const label = ss.formatLabel(rows[0], 0, rows.length, drawn);
  const nums = (label.match(/\d+/g) || []).map(Number);
  const allowed = new Set([rows[0].beat, rows[0].counts.nodes, rows[0].counts.edges, drawn.nodes, drawn.edges]);
  for (const d of [2026, 10, 16]) allowed.add(d); // genesis date parts (America/Vancouver)
  for (const n of nums) assert.ok(allowed.has(n), `label number ${n} is not in the allowed set`);
  assert.ok(nums.includes(rows[0].counts.nodes) && nums.includes(rows[0].counts.edges));
});

test('(bc) inputToRow behavioural: every index maps, out of range throws/clamps (D15)', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.inputToRow === 'function');
  const n = FIXTURE.history_rows.length;
  for (let v = 0; v < n; v++) assert.equal(ss.inputToRow(v, n), v);
  let threw = false;
  try { const r = ss.inputToRow(n, n); threw = r < 0 || r >= n ? false : true; } catch { threw = true; }
  assert.ok(threw || ss.inputToRow(n, n) === n - 1, 'out-of-range input must throw or clamp');
});

test('(bd) restore exactness: mock-universe state machine (D15)', () => {
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.setRow === 'function', 'sliderSleep.setRow missing');
  assert.ok(typeof ss.startReplay === 'function', 'sliderSleep.startReplay missing');
  assert.ok(typeof ss.exitReplay === 'function', 'sliderSleep.exitReplay missing');
  const mock = { visible: null, dim: false, glow: new Set() };
  const uni = {
    setVisibleNodeIds: (ids) => { mock.visible = new Set(ids); },
    setSleepDim: (on) => { mock.dim = on; },
    glowNodes: (ids) => { for (const id of ids) mock.glow.add(id); },
    clearGlow: () => { mock.glow = new Set(); },
  };
  ss.setRow(FIXTURE.history_rows.length - 1, FIXTURE.history_rows, uni);
  assert.deepEqual([...mock.visible].sort(), [...FIXTURE.graph_ids].sort());
  assert.equal(mock.dim, false);
  ss.startReplay(FIXTURE.history_rows.length - 1, FIXTURE.history_rows, uni);
  assert.equal(mock.dim, true);
  assert.deepEqual([...mock.glow].sort(), [...FIXTURE.history_rows.at(-1).born_nodes].sort());
  ss.exitReplay(FIXTURE.history_rows.length - 1, FIXTURE.history_rows, uni);
  assert.equal(mock.dim, false);
  assert.deepEqual([...mock.visible].sort(), [...FIXTURE.graph_ids].sort());
  assert.equal(mock.glow.size, 0, 'replay exit restores the prior (empty) glow snapshot');
});

test('(be) native keyboard: no custom arrow/home/end handlers, Escape only in replay (D16)', () => {
  assert.ok(!/ArrowLeft|ArrowRight|Home|End/.test(jsSlice) || !/addEventListener\s*\(\s*['"]keydown['"]/.test(jsSlice),
    'slice must not add custom arrow/home/end key handlers');
  assert.ok(/Escape/.test(jsSlice), 'slice must handle Escape to exit replay');
});

test('(bf) no-game regex', () => {
  assert.ok(!/(score|level|streak|reward|achievement)/i.test(jsSlice + cssSlice + htmlSlice));
});

test('(bg) no-label leak, no graph_blob read', () => {
  assert.ok(!/rows?\[[^\]]*\]\.label/.test(jsSlice), 'slice must never read a label off a history row');
  assert.ok(!/graph_blob/.test(jsSlice), 'slice must never read graph_blob');
});

test('(bh) light/premium fence: no new script src, transform/opacity only, reduced motion (D20/D21)', () => {
  assert.ok(!/<script[^>]+src=/.test(htmlSlice), 'no new <script src> in the S5 slice');
  assert.ok(/prefers-reduced-motion|matchMedia/.test(jsSlice + cssSlice), 'reduced-motion path required');
  assert.ok(!/left\s*:|top\s*:/.test(cssSlice) || /transform|opacity/.test(cssSlice));
});

test('(bi) test-file hash recorded at dispatch (placeholder: hash checked by Max, not by the test)', () => {
  assert.ok(true, 'Max re-checks the test file hash after the build; the builder never edits tests');
});

test('(bj) edit-guard: no forbidden paths, additive diffs, S5 markers present', () => {
  // Static part: markers must exist in every file the slice touches.
  assert.ok(jsSlice.trim().length > 0, 'S5 JS slice missing (markers absent)');
  assert.ok(cssSlice.trim().length > 0, 'S5 CSS slice missing');
  assert.ok(htmlSlice.trim().length > 0, 'S5 HTML slice missing');
});

test('(bk) one-GET rule: exactly one same-origin GET of graph-history.jsonl (D9)', () => {
  const fetches = [...jsSlice.matchAll(/fetch\s*\(/g)].length;
  assert.equal(fetches, 1, `expected exactly one fetch(, found ${fetches}`);
  assert.ok(/graph-history\.jsonl/.test(jsSlice), 'the one fetch must target graph-history.jsonl');
  assert.ok(!/live-state/.test(jsSlice), 'slider/replay must not fetch live-state');
});

test('(bl) real-snapshot guard: every row validates against the frozen snapshot (D12)', () => {
  assert.ok(FIXTURE, 'fixture missing');
  const ss = loadSliderSleep();
  assert.ok(ss && typeof ss.planVisible === 'function');
  const rows = FIXTURE.history_rows;
  let prevBeat = -Infinity;
  rows.forEach((row, i) => {
    for (const k of Object.keys(row)) assert.ok(ROW_KEYS.has(k), `row key ${k} not in whitelist`);
    assert.ok(row.beat > prevBeat, 'beats must strictly increase');
    prevBeat = row.beat;
    if (i === 0) assert.equal(row.genesis, true);
    else assert.ok(!row.genesis, 'genesis only on the first row');
    for (const id of [...row.born_nodes, ...row.died_nodes]) assert.match(id, ID_RE);
    for (const [s, t] of row.born_edges) { assert.match(s, ID_RE); assert.match(t, ID_RE); }
    const out = ss.planVisible(rows, i);
    assert.equal(out.visibleNodes.length, row.counts.nodes, `row ${row.beat} node count mismatch`);
    assert.ok(out.visibleEdges.length >= row.counts.edges, `row ${row.beat} edge count below row counts`);
  });
});

test('(bm) REPLAY_VERIFIED_BEATS gating (D3/D15)', () => {
  assert.ok(/REPLAY_VERIFIED_BEATS/.test(jsSlice), 'REPLAY_VERIFIED_BEATS constant missing');
  assert.ok(/765/.test(jsSlice), 'beat 765 must be in the verified list');
  assert.ok(/No verified consolidation record for this row/.test(jsSlice));
});

test('(bn) aria-valuetext from formatLabel, no forbidden calls (D16)', () => {
  assert.ok(/aria-valuetext/.test(jsSlice), 'aria-valuetext must be set from formatLabel');
  assert.ok(!/graphData\s*\(/.test(jsSlice), 'graphData() is forbidden (D11)');
  assert.ok(!/graph_blob/.test(jsSlice));
});
