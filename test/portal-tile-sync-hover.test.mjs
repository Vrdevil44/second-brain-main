// System-refinement tile: live sync (change-only refetch) + hover list model.
// Extraction style matches the other portal suites: functions cut from app.js, run in a vm sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../portal/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../portal/styles.css', import.meta.url), 'utf8');

const fn = (name) => {
  const m = app.match(new RegExp('\\n  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  \\}\\n'));
  assert.ok(m, 'function ' + name + ' found');
  return m[0];
};
const WORDS = "const KB_DEV_STATUS_WORD = { done: 'done', running: 'running', paused: 'paused', pending: 'next', parked: 'parked' };\n"
  + "const KB_DEV_PHASES = ['NOW', 'A', 'B', 'C', 'D', 'E', 'F'];\n";

const sandbox = (extra = {}) => {
  const ctx = vm.createContext({ Date, Object, Array, JSON, ...extra });
  vm.runInContext(WORDS + fn('kbDevProgressModel') + fn('kbDevListModel') + fn('kbDevProgressChanged')
    + '\nthis.model = kbDevProgressModel; this.list = kbDevListModel; this.changed = kbDevProgressChanged;', ctx);
  return ctx;
};

test('kbDevListModel: fixed phase order, parked listed, unknown phase in trailing Other', () => {
  const c = sandbox();
  const dev = c.model({ updated: '2026-11-17', items: [
    { phase: 'B', label: 'b1', status: 'pending' },
    { phase: 'NOW', label: 'n1', status: 'done' },
    { phase: 'A', label: 'a1', status: 'running' },
    { phase: 'F', label: 'f1', status: 'parked' },
    { phase: 'Z9', label: 'z1', status: 'paused' },
    { phase: 'A', label: 'a2', status: 'pending' },
    { phase: '', label: 'nophase', status: 'pending' },
  ] }, '2026-11-17');
  const groups = c.list(dev);
  assert.equal(JSON.stringify(groups.map((g) => g.phase)), JSON.stringify(['NOW', 'A', 'B', 'F', 'Other']));
  assert.equal(groups[1].items.map((i) => i.label).join(), 'a1,a2');
  assert.equal(groups[3].items[0].status, 'parked', 'parked rows are listed');
  assert.equal(groups[4].items.map((i) => i.label).join(), 'z1,nophase', 'nothing dropped');
  assert.equal(groups[1].items[1].word, 'pending', 'panel uses the plain status word, not the feed "next"');
  assert.equal(c.list(null).length, 0);
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), dev.items.length);
});

test('kbDevProgressChanged: raw text compare', () => {
  const c = sandbox();
  assert.equal(c.changed('', '{"a":1}'), true);
  assert.equal(c.changed('{"a":1}', '{"a":1}'), false);
  assert.equal(c.changed('{"a":1}', '{"a":2}'), true);
  assert.equal(c.changed('{"a":1}', null), false);
});

// loader: refetch on every call, silent on failure, re-render only on change or stale flip
const loaderCtx = (responses, today) => {
  const calls = { fetch: 0, render: 0 };
  const ctx = vm.createContext({
    Date, Object, Array, JSON, calls,
    kbDevProgress: null, kbDevProgressText: '', kbDevStale: null, kbDevFetching: false, kbDevFeedTimer: 1,
    kbTodayIso: () => ctx.today, today,
    guardedFetch: async () => { const r = responses[Math.min(calls.fetch++, responses.length - 1)]; if (r instanceof Error) throw r; return r; },
    kbRenderDashboard: () => { calls.render++; },
    kbDevFeedTick() {}, setInterval() { return 1; },
  });
  vm.runInContext(WORDS + fn('kbDevProgressModel') + fn('kbDevProgressChanged') + fn('kbLoadDevProgress')
    + '\nthis.load = kbLoadDevProgress;', ctx);
  return ctx;
};
const ok = (obj) => ({ ok: true, text: async () => JSON.stringify(obj) });
const file = (status) => ({ updated: '2026-11-17', items: [{ phase: 'A', label: 'x', status }, { phase: 'A', label: 'y', status: 'done' }] });

test('kbLoadDevProgress: refetches each call, re-renders only on a real change', async () => {
  const c = loaderCtx([ok(file('pending')), ok(file('pending')), ok(file('running'))], '2026-11-17');
  await c.load(); assert.equal(c.calls.render, 1, 'first load renders');
  await c.load(); assert.equal(c.calls.fetch, 2, 'no load-once guard: it fetched again');
  assert.equal(c.calls.render, 1, 'identical text: no re-render');
  await c.load(); assert.equal(c.calls.render, 2, 'changed text: re-render');
  assert.equal(c.kbDevProgress.items[0].status, 'running');
});

test('kbLoadDevProgress: stale flip re-renders with unchanged text; failures are silent', async () => {
  const c = loaderCtx([ok(file('pending')), ok(file('pending')), new Error('net'), { ok: false }, { ok: true, text: async () => 'not json' }], '2026-11-17');
  await c.load();
  c.today = '2026-11-18'; // tab open across midnight
  await c.load(); assert.equal(c.calls.render, 2, 'stale flag flipped');
  const good = c.kbDevProgress;
  await c.load(); await c.load(); await c.load();
  assert.equal(c.calls.render, 2);
  assert.equal(c.kbDevProgress, good, 'last good data kept');
  assert.equal(c.kbDevFetching, false, 'in-flight guard released');
});

test('wiring: refetch on open, poll stops on close, no raw rose/pink chips, panel outside the tile', () => {
  const refresh = fn('kbRefreshLive');
  assert.doesNotMatch(refresh, /if \(!kbDevProgress\) kbLoadDevProgress/);
  assert.match(refresh, /kbLoadDevProgress\(\);/);
  assert.match(fn('closeKb'), /kbStopDevPoll\(\)/);
  assert.match(fn('openKb'), /kbStartDevPoll\(\)/);
  assert.match(app, /setInterval\(kbDevPollTick, 30000\)/);
  const chips = css.match(/\.kb-devchip[^\n]*/g).join('\n');
  assert.doesNotMatch(chips, /--kb-(rose|pink)/);
  assert.match(css, /\.kb-devlist \{ position: fixed; z-index: 28;/);
});
