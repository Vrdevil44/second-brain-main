/**
 * test/portal-ask-state.test.mjs
 *
 * Wave D DEFECT-1 (owner complaint 2026-11-13 ~10:08 PT): the ask bar in a
 * real browser sat disabled under "brain asleep — asking works on your home
 * network" because the reachability signal conflated "no token" (the
 * GATE_OFF door holds none by design) with "box unreachable", and the copy
 * claimed a network restriction that does not exist (the live base is a
 * public Funnel URL). The fix makes the bar state-aware: askBar.askState is
 * a DOM-free pure helper (like planLighting) and every user-facing line
 * derives from it truthfully.
 * Written by the coordinator (QA) BEFORE the build; the builder may not
 * edit this file.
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
const VITALS = readFileSync(path.join(ROOT, 'portal', 'vitals.js'), 'utf8');

function sliceOf(src, begin, end) {
  const a = src.indexOf(begin);
  const b = src.indexOf(end);
  assert.ok(a !== -1 && b > a, `slice markers present: ${begin}`);
  return src.slice(a, b);
}
const S4 = sliceOf(APP, '// ==== S4:begin ====', '// ==== S4:end ====');

// Extract `askBar.<name> = <expr>;` by brace counting from the first '{'.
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

function loadAskBar() {
  const askState = extractAssign(S4, 'askState');
  const stateWords = extractAssign(S4, 'STATE_WORDS');
  const ctx = { askBar: {} };
  vm.runInNewContext(`${askState}\n${stateWords}`, ctx);
  return ctx.askBar;
}

test('askState: the full state matrix with the planned precedence', () => {
  const { askState } = loadAskBar();
  assert.equal(typeof askState, 'function');
  const cases = [
    [{}, 'nobase'],
    [{ hasBase: false, gateOff: true, hasToken: true, live: true }, 'nobase'],
    [{ hasBase: true, gateOff: true }, 'connecting'],
    // DEFECT-0 FIX ROUND (2026-11-13): gate-off + tokenless is a transient
    // 'connecting' while the window session is being fetched — never the
    // old false 'gateoff' pause. A latched windowBroken (mint 404/403 or
    // repeated failures) reads honestly as 'unreachable' instead.
    [{ hasBase: true, gateOff: true, windowBroken: true }, 'unreachable'],
    [{ hasBase: true, gateOff: true, windowBroken: false }, 'connecting'],
    [{ hasBase: true, gateOff: true, hasToken: true, windowBroken: true, live: true, sleeping: false }, 'live'],
    // Locked mode (gateOff false) never reports 'connecting', broken or not.
    [{ hasBase: true, gateOff: false, windowBroken: true }, 'notoken'],
    [{ hasBase: true, windowBroken: true }, 'notoken'],
    // DEFECT-0 (owner correction 2026-11-13): in the gate-off window the
    // portal holds a window token, and gateOff blocks asking only when
    // tokenless — with a token the state falls through by contact.
    [{ hasBase: true, gateOff: true, hasToken: true, live: true, sleeping: false }, 'live'],
    [{ hasBase: true, gateOff: true, hasToken: true, live: false, sleeping: true }, 'asleep'],
    [{ hasBase: true, gateOff: true, hasToken: true }, 'unreachable'],
    [{ hasBase: true }, 'notoken'],
    [{ hasBase: true, live: true }, 'notoken'],
    [{ hasBase: true, hasToken: true }, 'unreachable'],
    [{ hasBase: true, hasToken: true, live: false, sleeping: false }, 'unreachable'],
    [{ hasBase: true, hasToken: true, live: true, sleeping: true }, 'asleep'],
    [{ hasBase: true, hasToken: true, live: false, sleeping: true }, 'asleep'],
    [{ hasBase: true, hasToken: true, live: true, sleeping: false }, 'live'],
    [{ hasBase: true, hasToken: true, live: true }, 'live'],
  ];
  for (const [snap, want] of cases) assert.equal(askState(snap), want, JSON.stringify(snap));
  assert.equal(askState(), 'nobase', 'askState is total over a missing snapshot');
  assert.equal(askState(null), 'nobase');
});

test('STATE_WORDS: one truthful line per state, no home-network, no em-dash', () => {
  const { STATE_WORDS } = loadAskBar();
  assert.deepEqual(Object.keys(STATE_WORDS).sort(), ['asleep', 'connecting', 'live', 'nobase', 'notoken', 'unreachable']);
  assert.equal(STATE_WORDS.live, '');
  for (const k of ['connecting', 'notoken', 'unreachable', 'asleep', 'nobase']) {
    assert.ok(typeof STATE_WORDS[k] === 'string' && STATE_WORDS[k].length > 10, `${k} has a real line`);
    assert.ok(!/home network/i.test(STATE_WORDS[k]), `${k} must not claim a home network`);
    assert.ok(!STATE_WORDS[k].includes('—'), `${k} follows the owner's no-em-dash drafting rule`);
  }
  assert.equal(STATE_WORDS.connecting, 'Connecting to the brain…');
  assert.equal(STATE_WORDS.asleep, 'The brain is asleep right now. Try again in a minute.');
});

test('the home-network claim is gone from every portal file', () => {
  for (const [name, src] of [['app.js', APP], ['index.html', INDEX], ['vitals.js', VITALS]]) {
    assert.ok(!/home network/i.test(src), `${name} must not mention a home network`);
  }
  assert.ok(!APP.includes('ASK_ASLEEP_WORDS'), 'the single misleading string constant is deleted');
  assert.ok(!APP.includes('switch shows nothing instead of a guess'), 'the Settings conflation line is deleted');
  assert.ok(APP.includes('The switch state could not be read just now.'), 'Settings null-state fallback is truthful in live/unreachable');
  assert.ok(APP.includes('live switch state is unavailable'), 'Settings null-state names the gate-off cause');
});

test('vitals feed exposes gateOff + hasToken; vitals.js never sleeps in gate-off', () => {
  const vit = sliceOf(APP, 'window.__brainVitals', 'fresherLiveState');
  assert.ok(/gateOff\s*:/.test(vit), 'read() returns gateOff');
  assert.ok(/hasToken\s*:/.test(vit), 'read() returns hasToken');
  const applySleep = sliceOf(VITALS, 'function applySleep', 'var syncText');
  assert.ok(/gateOff/.test(applySleep), 'applySleep consults gateOff');
});

test('refresh: disabled state comes from busy alone; the banner follows askState', () => {
  const refresh = sliceOf(APP, 'askBar.refresh = function', '// ---- thread');
  assert.ok(/askState\s*\(/.test(refresh), 'refresh computes the ask state');
  assert.ok(!/disabled\s*=\s*\([^)]*asleep/.test(refresh), 'asleep no longer disables the input or the button');
  assert.ok(/STATE_WORDS/.test(refresh), 'the banner line comes from STATE_WORDS');
});

test('submit: gate states short-circuit before the ask fetch; isAsleep is gone', () => {
  const submit = sliceOf(APP, 'askBar.submit = async function', 'askBar.refresh = function');
  assert.ok(/askState\s*\(/.test(submit), 'submit checks the ask state');
  const stateAt = submit.indexOf('askState(');
  const fetchAt = submit.indexOf('/api/portal-ask');
  assert.ok(stateAt !== -1 && fetchAt !== -1 && stateAt < fetchAt, 'the state check precedes the portal-ask fetch');
  assert.ok(!APP.includes('isAsleep'), 'isAsleep is deleted once both callers use askState');
});

test('submit: the gate short-circuit makes the caption VISIBLE (panel opened, D30)', () => {
  // The caption element lives inside #askbar-panel, which starts hidden.
  // Writing words into it without opening the panel is a silent no-op in a
  // real browser (the owner's 60-second watch, 2026-11-13) — the vm DOM
  // stub does not model `hidden`, so only this structural pin sees it.
  const submit = sliceOf(APP, 'askBar.submit = async function', 'askBar.refresh = function');
  const branch = submit.slice(submit.indexOf("gateState === 'nobase'"), submit.indexOf("const input = "));
  assert.ok(/openPanel\(\)|showWords\(/.test(branch),
    'the nobase/notoken branch opens the panel (or routes through showWords) before wording');
  const showWords = sliceOf(APP, 'askBar.showWords = function', 'askBar.onResponse');
  assert.ok(showWords.indexOf('openPanel()') !== -1
    && showWords.indexOf('openPanel()') < showWords.indexOf('setCaption('),
    'showWords keeps its open-then-word order');
});

test('the asleep banner element keeps its id and neutral default text', () => {
  assert.ok(INDEX.includes('id="askbar-asleep"'), 'banner element id unchanged (voice-loop suite depends on it)');
  const m = /<p class="askbar-asleep" id="askbar-asleep"[^>]*>([^<]*)<\/p>/.exec(INDEX);
  assert.ok(m, 'banner element present');
  assert.ok(!/asleep/i.test(m[1]) || /paused/i.test(m[1]), 'default banner text is neutral, not the old asleep claim');
});
