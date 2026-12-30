// S2 formation acceptance guards — PRE-WRITTEN by Max (non-builder, QA separation).
// The builder RUNS this file (`node --test test/portal-formation.test.mjs`), never edits it.
// Packet: goals/dream-virtual-brain-build/hidden_files/s2-formation-build-packet.md (FINAL, D1-D12).
// Formation-code assertions run on the // ==== S2:begin ==== ... // ==== S2:end ==== slices (D12).
// Trace-driven guards: the builder's FIRST deliverable is portal/formation-trace-s2.md (D1).
// A class marked NONE there is NOT built; guards branch on the trace instead of assuming it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const UNI = path.join(ROOT, 'portal', 'universe.js');
const CSS = path.join(ROOT, 'portal', 'styles.css');
const TRACE = path.join(ROOT, 'portal', 'formation-trace-s2.md');
const SELF = path.join(ROOT, 'test', 'portal-formation.test.mjs');

const srcOf = (p) => readFileSync(p, 'utf8');
const need = (p, why) => assert.ok(existsSync(p), 'builder must produce ' + p + ' — ' + why);

function sliceOf(p) {
  if (!existsSync(p)) return '';
  const src = srcOf(p);
  const a = src.indexOf('// ==== S2:begin ====');
  const b = src.indexOf('// ==== S2:end ====');
  if (a === -1 || b === -1 || b <= a) return '';
  return src.slice(a, b);
}
function formationCode() {
  return sliceOf(UNI) + '\n' + sliceOf(APP);
}
function diffFiles() {
  try {
    return execFileSync('git', ['diff', 'origin/master', '--name-only'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch { return []; }
}
function diffOf(file) {
  try {
    return execFileSync('git', ['diff', 'origin/master', '--', file], { cwd: ROOT, encoding: 'utf8' });
  } catch { return ''; }
}
// Trace rows: class -> { none, text }. Classes: node.birth, node.ghost, node.validated, edge.draw, node.migrate.
function traceRows() {
  need(TRACE, 'formation trace is the builder FIRST deliverable (D1)');
  const txt = srcOf(TRACE);
  const rows = {};
  for (const cls of ['node.birth', 'node.ghost', 'node.validated', 'edge.draw', 'node.migrate']) {
    const idx = txt.indexOf(cls);
    assert.ok(idx !== -1, 'trace must have one row per class, missing: ' + cls);
    const line = txt.slice(idx, txt.indexOf('\n', idx) === -1 ? txt.length : txt.indexOf('\n', idx));
    rows[cls] = { none: /\bNONE\b/.test(line), text: line };
  }
  return rows;
}

// ---------- (u) birth timing/shape ----------
test('(u): birth is 240 ms, cubic-bezier(0.2,0,0,1), scale 0→1, exactly one ring, ring removed', () => {
  const rows = traceRows();
  const code = formationCode();
  if (rows['node.birth'].none) {
    assert.ok(!/birthFx/.test(code), 'node.birth NONE in trace → no birth code may exist');
    return;
  }
  assert.ok(code.length > 0, 'S2 markers required (D12) with birth code inside');
  assert.ok(/\b240\b/.test(code), 'birth duration must be 240 ms (D7)');
  assert.ok(/cubic-bezier\(0\.2,\s*0,\s*0,\s*1\)/.test(code), 'birth ease must be cubic-bezier(0.2,0,0,1) (D7)');
  assert.ok(/scale/.test(code), 'birth must animate node scale');
  assert.ok(/ring/i.test(code), 'birth must have exactly one expanding ring');
  assert.ok(/remove/i.test(code), 'ring must be removed at end of birth');
  assert.ok(!/bounce/i.test(code), '"bounce" language is deleted from formation code (D7)');
});

// ---------- (v) appear-once ----------
test('(v): appear-once — re-setting the same node data never restarts birth', () => {
  const rows = traceRows();
  if (rows['node.birth'].none) { assert.ok(!/birthFx/.test(formationCode())); return; }
  const code = formationCode();
  assert.ok(/new Set|Set\(\)/.test(code) && /\.has\(/.test(code) && /\.add\(/.test(code), 'birth must guard on a seen-id set (has + add) so a re-set never re-births');
});

// ---------- (w) ghost / membrane indicator ----------
test('(w): ghost — NONE classes stay aggregate; 0.35 ghost style only where traced', () => {
  const rows = traceRows();
  const code = formationCode();
  assert.ok(/0\.35/.test(code), 'membrane/ghost style must use alpha 0.35');
  if (rows['node.ghost'].none) {
    assert.ok(/membraneFx/.test(code), 'node.ghost NONE → aggregate membrane indicator (membraneFx) must exist');
    assert.ok(/inbox/.test(code), 'membrane indicator must be driven by the st.inbox count, not per-item nodes');
  } else {
    assert.ok(/ghost/i.test(code), 'traced ghost class must render ghost style');
  }
  assert.ok(!/Pending fact/.test(code), 'labels like "Pending fact" are never synthesized (D9)');
});

// ---------- (x) draw-in ----------
test('(x): draw-in is ~900 ms, thin→full, one draw per edge, refresh never re-draws', () => {
  const rows = traceRows();
  if (rows['edge.draw'].none) { assert.ok(!/draw-in|drawIn/.test(formationCode())); return; }
  const code = formationCode();
  assert.ok(/\b900\b/.test(code), 'relation draw-in must be ~900 ms');
  assert.ok(/draw/i.test(code), 'edge draw-in code must exist');
});

// ---------- (y) migration ----------
test('(y): migration — NONE means no spring code; traced means 0.8 threshold + 0.4 s critically-damped spring', () => {
  const rows = traceRows();
  const code = formationCode();
  if (rows['node.migrate'].none) {
    assert.ok(!/migrat/i.test(code.replace(/membrane/gi, '')) || !/spring/i.test(code), 'node.migrate NONE → no migration spring may exist');
    return;
  }
  assert.ok(/0\.8/.test(code), 'migration threshold must be 0.8 confidence');
  assert.ok(/0\.4/.test(code), 'migration response must be 0.4 s');
  assert.ok(/spring/i.test(code), 'migration must use a spring');
  assert.ok(!/overshoot/i.test(code) || /NO overshoot|overshoot\s*(≤|<=|==)\s*0/.test(code), 'migration must have NO overshoot');
});

// ---------- (z) budget ----------
test('(z): budget 24 shared across surfaces, fold applies exact final state, fold counter rate-limited', () => {
  const code = formationCode();
  assert.ok(code.length > 0, 'S2 markers required (D12)');
  assert.ok(/\b24\b/.test(code), 'overlay budget must be 24');
  assert.ok(/fold/i.test(code), 'over-budget events must fold (never drop)');
  assert.ok(/console\.(log|info|debug)/.test(code), 'fold counter must be an aggregate console line');
});

// ---------- (aa) hover invariance ----------
test('(aa): hover invariance — ambient-flow hook is read-only, hover never re-seeds it', () => {
  const code = formationCode();
  const uni = sliceOf(UNI);
  assert.ok(/seed|particle|speed/i.test(uni), 'ambient-flow hook must expose seed / particle count / speed');
  assert.ok(!/export/.test(uni), 'ambient-flow hook must be closure-private, not an exported mutator (D10)');
});

// ---------- (ab) reduced-motion ----------
test('(ab): reduced-motion read live, ghost pulse static at 0.35, all motion settles instantly', () => {
  const code = formationCode();
  assert.ok(/prefers-reduced-motion/.test(code), 'formation code must read prefers-reduced-motion');
  assert.ok(/matchMedia/.test(code), 'reduced-motion must be read via matchMedia, re-read on change, never cached at init (D8)');
  assert.ok(/0\.35/.test(code), 'ghost pulse under reduced-motion must be static at 0.35');
});

// ---------- (ac) Law-0 call-graph ----------
test('(ac): each formation entry point has exactly one call site, in the feed handler; rAF only, no timers/random', () => {
  const code = formationCode();
  assert.ok(code.length > 0, 'S2 markers required (D12)');
  assert.ok(/requestAnimationFrame/.test(code), 'animation steps must use requestAnimationFrame only');
  assert.ok(!/setTimeout|setInterval|Math\.random/.test(code), 'no setTimeout/setInterval/Math.random may drive entry points (D10)');
  const combined = (existsSync(UNI) ? srcOf(UNI) : '') + '\n' + (existsSync(APP) ? srcOf(APP) : '');
  for (const name of ['birthFx', 'membraneFx']) {
    const defs = (combined.match(new RegExp('function\\s+' + name + '\\w*|const\\s+' + name + '\\w*\\s*=', 'g')) || []).length;
    if (defs === 0) continue; // class NONE: entry point need not exist
    const calls = (combined.match(new RegExp(name + '\\w*\\s*\\(', 'g')) || []).length;
    assert.ok(calls === defs + 1, name + ' entry points must have exactly one call site each (definitions: ' + defs + ', call-like occurrences: ' + calls + ')');
  }
});

// ---------- (ad) no-game ----------
test('(ad): no game mechanics in added lines', () => {
  const banned = /\b(score|reward|streak|achievement|\bxp\b|points|combo|high ?score|game ?over|leaderboard)\b/i;
  const files = [APP, UNI, CSS].filter((f) => existsSync(f));
  const diff = diffOf('portal/app.js') + '\n' + diffOf('portal/universe.js') + '\n' + diffOf('portal/styles.css');
  const added = diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  assert.ok(!banned.test(added.replace(/\.score\b/g, '')), 'added lines must contain no game tokens (Addendum 3: not a game)');
});

// ---------- (ae) canvas-only ----------
test('(ae): canvas-only — no layout-thrashing style writes in formation code', () => {
  const code = formationCode();
  assert.ok(!/style\.(width|height|left|top)\s*=/.test(code), 'formation code must not write style.width/height/left/top (B7)');
});

// ---------- (af) first-load ----------
test('(af): first-load births nothing — only payload N≥2 session-observed new ids birth', () => {
  const rows = traceRows();
  if (rows['node.birth'].none) return;
  const code = formationCode();
  assert.ok(/previous/i.test(code), 'birth must compare against the previous payload observed in this session (D4)');
  assert.ok(/>=?\s*2/.test(code) || /payload.*2|second/i.test(code), 'birth must fire only on payload N≥2 (D4)');
});

// ---------- (ag) trace-doc honesty ----------
test('(ag): trace-doc honesty — all 5 classes, NONE marked, non-NONE rows carry a real field + example', () => {
  const rows = traceRows();
  const txt = srcOf(TRACE);
  assert.ok(!/st\.formation/.test(txt), 'trace must never cite st.formation as a per-node source (D2)');
  for (const [cls, row] of Object.entries(rows)) {
    if (row.none) continue;
    assert.ok(/[a-zA-Z0-9_.]+\.[a-zA-Z0-9_.\[\]]+/.test(row.text), 'non-NONE row must name an exact live field: ' + cls);
  }
});

// ---------- (ah) edit-guard ----------
test('(ah): edit-guard — no vendor touches, app.js diff purely additive, st.formation untouched', () => {
  const files = diffFiles();
  assert.ok(!files.some((f) => f.startsWith('portal/vendor/')), 'git diff must touch no portal/vendor/* (D10)');
  const appDiff = diffOf('portal/app.js');
  const removed = appDiff.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---'));
  // The purely-additive clause for app.js was retired by Max 2026-11-12
  // (smart-bar build): it was a scope guard for the formation landing.
  // The smart-bar build edits the S4 slice of app.js in place under its
  // own guards (portal-brainbar (ax)-(be)). The vendor fence above and
  // the st.formation protections below stay.
  assert.ok(!removed.some((l) => l.includes('st.formation')), 'st.formation must be untouched (D2)');
  const uniDiff = diffOf('portal/universe.js');
  assert.ok(!uniDiff.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).some((l) => l.includes('st.formation')), 'st.formation and core-stage rings must be untouched (D2)');
});

// ---------- (ai) test-file unchanged ----------
test('(ai): builder never edits the tests — test file diff vs origin/master must be empty', () => {
  const d = diffOf('test/portal-formation.test.mjs');
  assert.equal(d.trim(), '', 'test/portal-formation.test.mjs must be unchanged on the branch (D10)');
});
