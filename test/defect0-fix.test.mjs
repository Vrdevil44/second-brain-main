/**
 * test/defect0-fix.test.mjs
 *
 * Wave D DEFECT-0 FIX ROUND (2026-11-13, continuation-3): DEFECT-0 passed
 * its curl/API proof but FAILED the owner's real-Chrome acceptance. The
 * coordinator's faithful browser reproduction (real Chromium, published
 * door, two runs) found every break on the portal side:
 *  - the live channel starts before the window session exists; tokenless
 *    401s arm the SSE 60 s retry lockout, so first live contact took
 *    ~70 s instead of seconds;
 *  - the fetch wrapper ran liveAuthFail on ANY gated 401 — including
 *    requests sent without (or with a superseded) token — killing the
 *    session the exchange had just issued;
 *  - askState called gate-off+tokenless 'gateoff' ("Live asking is paused
 *    while the portal gate is off.") and submit refused outright, while
 *    a session was seconds away;
 *  - the connection state rendered only inside the closed Updates panel.
 * Plan: ~/workspace/.d0fix-plan.md (Claude review: approve-with-changes,
 * all adopted). Written by the coordinator (QA) BEFORE the build; the
 * builder may not edit this file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const INDEX = readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, `slice markers present: ${begin}`);
  return src.slice(a, b);
}
const S4 = sliceOf(APP, '// ==== S4:begin ====', '// ==== S4:end ====');

function extractAssign(src, name) {
  const marker = `askBar.${name} = `;
  const at = src.indexOf(marker);
  assert.ok(at !== -1, `askBar.${name} assignment exists in the S4 slice`);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1) + ';'; }
  }
  throw new Error(`unbalanced braces extracting askBar.${name}`);
}

function extractFunction(src, name) {
  const marker = `function ${name}(`;
  const at = src.indexOf(marker);
  assert.ok(at !== -1, `function ${name} exists`);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  throw new Error(`unbalanced braces extracting ${name}`);
}

function loadAskBar() {
  const askState = extractAssign(S4, 'askState');
  const stateWords = extractAssign(S4, 'STATE_WORDS');
  const ctx = { askBar: {} };
  vm.runInNewContext(`${askState}\n${stateWords}`, ctx);
  return ctx.askBar;
}

test('askState: gate-off tokenless is connecting (or unreachable when the window is broken)', () => {
  const { askState } = loadAskBar();
  assert.equal(askState({ hasBase: true, gateOff: true }), 'connecting');
  assert.equal(askState({ hasBase: true, gateOff: true, windowBroken: false }), 'connecting');
  assert.equal(askState({ hasBase: true, gateOff: true, windowBroken: true }), 'unreachable');
  assert.equal(askState({ hasBase: true, gateOff: true, hasToken: true, live: true, sleeping: false }), 'live');
  assert.equal(askState({ hasBase: true, gateOff: false }), 'notoken');
  assert.equal(askState({ hasBase: true, gateOff: false, windowBroken: true }), 'notoken');
});

test('the false paused sentence is deleted everywhere; STATE_WORDS has connecting, no gateoff', () => {
  const PAUSED = 'Live asking is paused while the portal gate is off';
  assert.ok(!APP.includes(PAUSED), 'app.js no longer carries the paused sentence');
  assert.ok(!INDEX.includes(PAUSED), 'index.html no longer carries the paused sentence');
  const { STATE_WORDS } = loadAskBar();
  assert.equal(STATE_WORDS.connecting, 'Connecting to the brain…');
  assert.ok(!('gateoff' in STATE_WORDS), 'the gateoff words entry is removed');
  assert.ok(!APP.includes("gateState === 'gateoff'"), 'no code branches on the dead gateoff state');
});

test('liveAuthFailApplies: only a rejected CURRENT token trips the auth-fail path', () => {
  const fnText = extractFunction(APP, 'liveAuthFailApplies');
  const ctx = {};
  vm.runInNewContext(`${fnText}\nthis.f = liveAuthFailApplies;`, ctx);
  assert.equal(ctx.f(null, 'tok'), false, 'a tokenless request proves nothing');
  assert.equal(ctx.f(undefined, 'tok'), false);
  assert.equal(ctx.f('old-token', 'tok'), false, 'a superseded token proves nothing about the current one');
  assert.equal(ctx.f('tok', 'tok'), true, 'the current token was rejected: auth-fail applies');
  assert.equal(ctx.f('tok', null), false, 'no current token to protect');
  assert.equal(ctx.f('', ''), false);
});

test('fetch wrapper: the 401 branch is gated on the sent token equalling the current token', () => {
  const wrapper = sliceOf(APP, 'window.fetch = function', 'window.EventSource');
  assert.ok(wrapper.includes('sentToken'), 'the wrapper records the token it sent');
  assert.ok(/next\.headers\.Authorization/.test(wrapper), 'sentToken derives from the built Authorization header');
  const guardAt = wrapper.indexOf('if (!liveAuthFailApplies(sentToken, portalToken)) return res;');
  assert.ok(guardAt !== -1, 'the 401 branch early-returns when auth-fail does not apply');
  const failAt = wrapper.indexOf('await liveAuthFail()');
  assert.ok(failAt !== -1 && guardAt < failAt, 'the guard precedes the liveAuthFail call');
});

test('exchange success recycles the stream and kicks the channel immediately', () => {
  const exchange = sliceOf(APP, 'function exchangeDeviceToken', '// Gate-off window: mint');
  const okAt = exchange.indexOf('portalToken = body.token');
  assert.ok(okAt !== -1, 'exchange sets the session token');
  const kick = exchange.slice(okAt);
  const closeAt = kick.indexOf('liveSseEs.close()');
  const retryAt = kick.indexOf('liveSseRetryAt = 0');
  const openAt = kick.indexOf('ensureLiveStream()');
  assert.ok(closeAt !== -1, 'the prior stream is closed (it carries the old or no token)');
  assert.ok(retryAt !== -1 && retryAt > closeAt, 'the retry lockout is cleared after the close');
  assert.ok(openAt !== -1 && openAt > retryAt, 'the stream reopens with the fresh token');
  assert.ok(kick.includes('fetchLiveState()'), 'one immediate live-state fetch at token time');
  assert.ok(kick.includes('askBar.refresh'), 'the ask bar repaints at token time');
});

test('windowSession: force option exists; the broken-window latch is wired', () => {
  const mint = sliceOf(APP, 'function windowSession', 'function kickWindowSession');
  assert.ok(/opts\s*&&\s*opts\.force/.test(mint), 'a forced mint can bypass the 30 s client guard');
  assert.ok(APP.includes('windowBrokenFlag'), 'the broken-window latch exists');
  assert.ok(mint.includes('windowBrokenFlag = true'), 'definitive mint failure latches the window broken');
  assert.ok(mint.includes('404') && mint.includes('403'), 'mint 404/403 (window closed) latches immediately');
  const snap = sliceOf(APP, 'function askSnapshot', 'askBar.focusFid');
  assert.ok(/windowBroken\s*:/.test(snap), 'askSnapshot carries windowBroken into askState');
});

test('submit: a connecting ask waits for the session instead of refusing', () => {
  const submit = sliceOf(APP, 'askBar.submit = async function', 'askBar.refresh = function');
  const connAt = submit.indexOf("gateState === 'connecting'");
  assert.ok(connAt !== -1, 'submit handles the connecting state');
  assert.ok(submit.includes('deviceExchange'), 'an in-flight exchange is awaited before any forced mint');
  assert.ok(submit.includes('windowSession({ force: true })'), 'the bounded wait forces one fresh mint');
  assert.ok(/Promise\.race/.test(submit.slice(connAt, connAt + 1600)), 'the session wait is bounded (Promise.race timeout)');
  assert.ok(submit.includes("gateState === 'nobase'") && submit.includes("gateState === 'notoken'"),
    'the refusal branch keeps nobase/notoken only');
  const connBranch = submit.slice(connAt, submit.indexOf("const input = "));
  assert.ok(connBranch.includes('showWords('), 'a still-connecting ask surfaces its words visibly (D30 discipline)');
  assert.ok(connBranch.includes('askBar.busy = true'), 'busy is set before the wait (no double submit)');
});

test('main view: the mode chip is in the header and painted from liveModeWord', () => {
  assert.ok(INDEX.includes('id="mode-chip"'), 'index.html carries the header mode chip');
  const chip = extractFunction(APP, 'renderModeChip');
  assert.ok(chip.includes('liveModeWord()'), 'the chip paints the shared mode word');
  assert.ok(chip.includes('#mode-chip'), 'the chip targets #mode-chip');
  const freshness = sliceOf(APP, 'function renderFreshness', 'setInterval(renderFreshness');
  assert.ok(freshness.includes('renderModeChip()'), 'renderFreshness keeps the chip current');
});
