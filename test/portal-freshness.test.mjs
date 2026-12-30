// Portal keepers salvaged from the UI-1.1 suite at the 2026-10-21 rollback:
// the live-state monotonic freshness guard (item 8, owner-reported bug) and
// the bottom-left safe-inset chrome fix. The flow/flicker tests went with
// the rolled-back feature. Extraction style matches the other portal suites.
// scripts at two-space indent and run in a vm sandbox with stubbed collaborators.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../portal/app.js', import.meta.url), 'utf8');
const uni = readFileSync(new URL('../portal/universe.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../portal/styles.css', import.meta.url), 'utf8');
const vendor = readFileSync(new URL('../portal/vendor/3d-force-graph.min.js', import.meta.url), 'utf8');

const fn = (src, name) => {
  const m = src.match(new RegExp('\\n  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}\\n'));
  assert.ok(m, 'function ' + name + ' found');
  return m[0];
};

test('bottom-left chrome: stack + legend use a safe inset, never flush with the viewport edge', () => {
  const rule = (sel) => { const m = css.match(new RegExp('\\n' + sel.replace(/[.#]/g, '\\$&') + ' \\{[^}]*\\}')); assert.ok(m, sel); return m[0]; };
  // ui-live3 E1 (2026-11-23): the stack's left inset now reads the shared
  // --edge token (16px) instead of the literal 18px — the intent of this
  // guard (a safe inset, never flush with the viewport edge) is unchanged.
  assert.match(rule('#bottom-stack'), /left: max\(var\(--edge\), env\(safe-area-inset-left\)\)/);
  assert.match(rule('#bottom-stack'), /width: min\(300px, calc\(100vw - max\(18px, env\(safe-area-inset-left\)\) - 18px\)\)/);
  assert.match(rule('.legend'), /left: max\(18px, env\(safe-area-inset-left\)\)/);
  assert.match(css, /#bottom-stack \{\s*left: max\(12px, env\(safe-area-inset-left\)\);\s*right: max\(12px, env\(safe-area-inset-right\)\);/);
  assert.match(css, /\.legend \{ left: max\(12px, env\(safe-area-inset-left\)\);/);
  assert.doesNotMatch(rule('#bottom-stack'), /left: (0|-)/);
});

// ---- item 8: live-state monotonic freshness guard ---------------------------
test('item8: fresherLiveState keeps the max (beat, then ts)', () => {
  const ctx = vm.createContext({ Date, isFinite });
  vm.runInContext(fn(app, 'fresherLiveState') + '\nthis.f = fresherLiveState;', ctx);
  const f = ctx.f;
  const n739 = { beat: 739, ts: '2026-10-22T04:45:00Z' }, o517 = { beat: 517, ts: '2026-10-22T00:53:27Z' };
  let shown = f(null, n739);
  shown = f(shown, o517);
  assert.equal(shown, n739, 'beat 739 applied, 517 arrives, 739 kept');
  assert.equal(f(o517, n739), n739, 'older then newer: newer wins');
  const a = { beat: 5, ts: '2026-10-22T01:00:00Z' }, b = { beat: 5, ts: '2026-10-22T02:00:00Z' };
  assert.equal(f(a, b), b, 'equal beat: later ts wins');
  assert.equal(f(b, a), b, 'equal beat: earlier ts loses');
  assert.equal(f(n739, null), n739, 'null candidate -> current');
  assert.equal(f(n739, { foo: 1 }), n739, 'invalid candidate -> current');
  assert.equal(f(null, n739), n739, 'null current -> candidate');
});

test('item8: isOlderLiveState (universe mirror)', () => {
  const ctx = vm.createContext({ Date });
  vm.runInContext(fn(uni, 'isOlderLiveState') + '\nthis.f = isOlderLiveState;', ctx);
  const f = ctx.f;
  assert.equal(f({ beat: 739, ts: 'x' }, { beat: 517, ts: 'y' }), true);
  assert.equal(f({ beat: 517 }, { beat: 739 }), false);
  assert.equal(f({ beat: 5, ts: '2026-10-22T02:00:00Z' }, { beat: 5, ts: '2026-10-22T01:00:00Z' }), true);
  assert.equal(f({ beat: 5, ts: '2026-10-22T01:00:00Z' }, { beat: 5, ts: '2026-10-22T02:00:00Z' }), false);
  assert.equal(f({ beat: undefined, ts: undefined }, { beat: 1 }), false, 'nothing applied yet always applies');
  assert.equal(f(null, { beat: 1 }), false);
});

test('item8: loadLiveStateLive, SSE handler and pollLive route through the guard', () => {
  assert.match(fn(app, 'loadLiveStateLive'), /liveStateFloor = fresherLiveState\(liveStateFloor, st\)[\s\S]*return liveStateFloor/);
  assert.match(app, /fresherLiveState\(liveSseState\.st, b\) === b/);
  const poll = fn(uni, 'pollLive');
  assert.match(poll, /isOlderLiveState\(/);
  assert.match(poll, /S\.live\.appliedBeat = st\.beat/);
});
