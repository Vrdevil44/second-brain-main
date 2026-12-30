// test/portal-voice-loop.test.mjs — S6 voice loop, minimal guards.
// PRE-WRITTEN by Max BEFORE the S6 build dispatch (S4/S5 pattern). The builder
// RUNS these guards, never edits them. Guards (bo)-(ce) per the FINAL packet
// hidden_files/s6-voice-loop-build-packet.md (Claude CLI Sonnet stage-3,
// APPROVE-WITH-CHANGES D1-D10).
// On a clean tree (no S6 code) most guards FAIL by design — that is the
// self-check proving the guards bite. A guard must never crash on missing
// slices: missing code fails, it does not throw the runner.
// VM CONTRACT (builder, read this): the S6 slice must be loadable in a vm
// context with the fakes below (document/window/askBar/speechSynthesis
// stubs). Top-level wiring must tolerate them: guarded element lookups,
// no unguarded reference to a real browser global. index.html carries TWO
// S6 blocks (Speak button in the panel head + hint line in the ask row);
// sliceAll() concatenates every S6 block in a file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8') : '');

function sliceAll(text, begin, end) {
  let out = '';
  let from = 0;
  for (;;) {
    const a = text.indexOf(begin, from);
    if (a < 0) break;
    const b = text.indexOf(end, a + begin.length);
    if (b < 0) break;
    out += text.slice(a + begin.length, b) + '\n';
    from = b + end.length;
  }
  return out;
}
const appJs = read('portal/app.js');
const css = read('portal/styles.css');
const html = read('portal/index.html');
const jsSlice = sliceAll(appJs, '// ==== S6:begin ====', '// ==== S6:end ====');
const cssSlice = sliceAll(css, '/* ==== S6:begin ==== */', '/* ==== S6:end ==== */');
const htmlSlice = sliceAll(html, '<!-- S6:begin -->', '<!-- S6:end -->');

const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1');

const HINT = 'Tip: if your keyboard has a mic key, you can dictate here — then tap Ask.';
const UNAVAILABLE = 'Speaking unavailable on this device';

// ---------- vm harness fakes ----------
class FakeEl {
  constructor(id) {
    this.id = id;
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.listeners = {};
    this.attrs = {};
  }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k]; }
  fire(t, e = {}) { for (const f of (this.listeners[t] || [])) f(e); }
  click() { this.fire('click'); }
}
class FakeUtterance {
  constructor(text) {
    this.text = text;
    this.voice = undefined;
    this.rate = undefined;
    this.pitch = undefined;
    this.lang = undefined;
    this.onend = null;
    this.onerror = null;
    this.listeners = {};
  }
  addEventListener(t, f) { (this.listeners[t] ||= []).push(f); }
  fire(t, e) {
    if (t === 'error' && typeof this.onerror === 'function') this.onerror(e || new Error('error'));
    if (t === 'end' && typeof this.onend === 'function') this.onend(e || {});
    for (const f of (this.listeners[t] || [])) f(e || {});
  }
}
function makeHarness({ withSynth = true } = {}) {
  const els = {};
  for (const id of ['askbar', 'askbar-panel', 'askbar-answer', 'askbar-thinker',
    'askbar-warnings', 'askbar-cites', 'askbar-asleep', 'askbar-input',
    'askbar-go', 'askbar-close', 'askbar-speak']) els[id] = new FakeEl(id);
  const synth = {
    cancelCalls: 0, speakCalls: [],
    cancel() { this.cancelCalls++; },
    speak(u) { this.speakCalls.push(u); },
  };
  const winListeners = {};
  const docListeners = {};
  const intervals = [];
  const documentFake = {
    visibilityState: 'visible',
    hidden: false,
    getElementById: (id) => els[id] || null,
    querySelector: () => null,
    createElement: () => new FakeEl('created'),
    addEventListener: (t, f) => { (docListeners[t] ||= []).push(f); },
  };
  const windowFake = {
    addEventListener: (t, f) => { (winListeners[t] ||= []).push(f); },
  };
  const askBarCalls = { submit: 0, close: 0, render: 0, show: 0, refresh: 0 };
  const askBarStub = {
    lastAnswer: null,
    submit() { askBarCalls.submit++; },
    closePanel() { askBarCalls.close++; },
    renderAnswer() { askBarCalls.render++; },
    showWords() { askBarCalls.show++; },
    refresh() { askBarCalls.refresh++; },
  };
  const sandbox = {
    console,
    voiceLoop: undefined,
    document: documentFake,
    window: windowFake,
    askBar: askBarStub,
    SpeechSynthesisUtterance: FakeUtterance,
    setInterval: (f) => { intervals.push(f); return intervals.length; },
    clearInterval: () => {},
    setTimeout: (f) => { f(); return 0; },
    clearTimeout: () => {},
    addEventListener: (t, f) => { (winListeners[t] ||= []).push(f); },
  };
  if (withSynth) {
    sandbox.speechSynthesis = synth;
    windowFake.speechSynthesis = synth;
  }
  vm.createContext(sandbox);
  return {
    sandbox, els, synth, winListeners, docListeners, askBarCalls, intervals,
    fireWindow(t, e) { for (const f of (winListeners[t] || [])) f(e || {}); },
    fireDocument(t, e) { for (const f of (docListeners[t] || [])) f(e || {}); },
    fireIntervals() { for (const f of [...intervals]) f(); },
  };
}
// Load the S6 slice into a harness; returns the harness + voiceLoop, or nulls.
function loadVoiceLoop(opts) {
  if (!jsSlice.trim()) return null;
  const h = makeHarness(opts);
  try {
    vm.runInContext(jsSlice, h.sandbox, { timeout: 5000 });
  } catch {
    return null;
  }
  const vl = h.sandbox.voiceLoop;
  if (!vl) return null;
  return { ...h, voiceLoop: vl };
}
function diffFiles() {
  try {
    return execFileSync('git', ['diff', 'origin/master', '--name-only'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  } catch { return []; }
}
function diffOf(file) {
  try { return execFileSync('git', ['diff', 'origin/master', '--', file], { cwd: ROOT, encoding: 'utf8' }); } catch { return ''; }
}
function removedLines(file) {
  return diffOf(file).split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---')).length;
}

test('(bo) markup: Speak button + exact hint inside #askbar, input still native, no mic button', () => {
  assert.match(htmlSlice, /id=["']askbar-speak["']/);
  assert.match(htmlSlice, /type=["']button["']/);
  assert.ok(htmlSlice.includes(HINT), 'hint line must carry the exact D1 wording');
  // Amended 2026-11-12 (Max, QA seat; owner order 2026-11-12, smart-bar
  // packet B1): the askbar input is now a multi-line <textarea
  // maxlength="2000">. The mic-button ban below still applies to the S6
  // slices this guard reads; the smart bar's mic button ships in the S4
  // block under the smart-bar packet, not here.
  const inputTag = /<textarea[^>]*id=["']askbar-input["'][^>]*>/.exec(html);
  assert.ok(inputTag, 'askbar input (textarea) must exist');
  assert.match(inputTag[0], /maxlength=["']2000["']/);
  assert.ok(!/mic-button|id=["']askbar-mic["']/i.test(htmlSlice), 'no mic button allowed');
  assert.ok(!/listening|waveform/i.test(htmlSlice), 'no listening indicator or waveform');
});

test('(bp) nextState: full transition table over idle/speaking', () => {
  const loaded = loadVoiceLoop();
  assert.ok(loaded, 'S6 slice must load in the vm harness and define voiceLoop');
  const { voiceLoop: vl } = loaded;
  assert.equal(typeof vl.nextState, 'function', 'voiceLoop.nextState must be a DOM-free pure function');
  assert.equal(vl.nextState('idle', 'speak'), 'speaking');
  for (const e of ['stop', 'end', 'error', 'submit', 'close', 'hide', 'render', 'pageshow']) {
    assert.equal(vl.nextState('speaking', e), 'idle', `speaking + ${e} must be idle`);
  }
  assert.equal(vl.nextState('speaking', 'speak'), 'speaking', 'speak while speaking restarts, never queues');
  for (const e of ['stop', 'end', 'error', 'submit', 'close', 'hide', 'render', 'pageshow']) {
    assert.equal(vl.nextState('idle', e), 'idle', `idle + ${e} stays idle`);
  }
});

test('(bq) fake-synth speak: cancel-before-speak, defaults only, stale callback ignored', () => {
  const loaded = loadVoiceLoop();
  assert.ok(loaded, 'S6 slice must load in the vm harness');
  const { voiceLoop: vl, synth } = loaded;
  assert.equal(typeof vl.speak, 'function');
  assert.equal(typeof vl.stop, 'function');
  vl.speak('hello answer', synth);
  assert.equal(synth.cancelCalls, 1, 'cancel() must precede every speak()');
  assert.equal(synth.speakCalls.length, 1);
  const u1 = synth.speakCalls[0];
  assert.equal(u1.text, 'hello answer');
  assert.equal(u1.voice, undefined, 'no voice selection allowed');
  assert.equal(u1.rate, undefined, 'no rate control allowed');
  assert.equal(u1.pitch, undefined, 'no pitch control allowed');
  assert.equal(u1.lang, undefined, 'no lang set on the utterance');
  vl.speak('second answer', synth);
  assert.equal(synth.cancelCalls, 2);
  assert.equal(synth.speakCalls.length, 2);
  // Stale callback: firing the first utterance's error must not wedge live speech.
  u1.fire('error');
  vl.speak('third answer', synth);
  assert.equal(synth.speakCalls.length, 3, 'speech must still work after a stale error callback');
  assert.equal(synth.speakCalls[2].text, 'third answer');
  vl.stop(synth);
  assert.ok(synth.cancelCalls >= 3, 'stop() must call cancel()');
  // Truly missing synth (no global, null arg): must not throw, must not speak.
  const noSynth = loadVoiceLoop({ withSynth: false });
  assert.ok(noSynth, 'S6 slice must load even without speechSynthesis');
  noSynth.voiceLoop.speak('x', null);
  assert.equal(noSynth.synth.speakCalls.length, 0, 'speak with no synth anywhere must not speak');
});

test('(br) no autoplay, dynamic: wrapped renders never speak, one click speaks once', () => {
  const loaded = loadVoiceLoop();
  assert.ok(loaded, 'S6 slice must load in the vm harness');
  const { sandbox, els, synth } = loaded;
  els['askbar-answer'].textContent = 'an answer to read';
  els['askbar-panel'].hidden = false;
  els['askbar-input'].disabled = false;
  sandbox.askBar.renderAnswer({ answer: 'an answer to read' });
  sandbox.askBar.showWords('refusal');
  sandbox.askBar.submit();
  sandbox.askBar.refresh();
  assert.equal(synth.speakCalls.length, 0, 'no wrapped render/submit/refresh path may speak');
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, 1, 'exactly one speak call after one Speak click');
  assert.equal(synth.speakCalls[0].text, 'an answer to read');
  const speakSites = [...jsSlice.matchAll(/\.speak\s*\(/g)].length;
  assert.ok(speakSites >= 1, 'slice must contain a speak call site inside voiceLoop.speak');
  assert.ok(/voiceLoop\.speak\s*=/.test(jsSlice), 'voiceLoop.speak must be defined once in the slice');
});

test('(bs) forbidden APIs + zero network, comments stripped', () => {
  const clean = stripComments(jsSlice + cssSlice + htmlSlice);
  for (const bad of ['SpeechRecognition', 'webkitSpeechRecognition', 'getUserMedia',
    'MediaRecorder', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'AudioContext']) {
    assert.ok(!clean.includes(bad), `forbidden: ${bad}`);
  }
  assert.ok(!/<script[^>]+src=/.test(htmlSlice), 'no new <script src> in the S6 slice');
  assert.ok(!/<audio/i.test(htmlSlice), 'no audio element in the S6 slice');
});

test('(bt) stop wiring, dynamic: pagehide + visibilitychange cancel speech, no keydown handler', () => {
  const loaded = loadVoiceLoop();
  assert.ok(loaded, 'S6 slice must load in the vm harness');
  const { els, synth, sandbox } = loaded;
  els['askbar-answer'].textContent = 'spoken text';
  els['askbar-panel'].hidden = false;
  els['askbar-input'].disabled = false;
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, 1, 'precondition: speech started');
  const cancelsBefore = synth.cancelCalls;
  loaded.fireWindow('pagehide');
  assert.ok(synth.cancelCalls > cancelsBefore, 'pagehide must cancel speech');
  els['askbar-speak'].click();
  const cancelsBefore2 = synth.cancelCalls;
  sandbox.document.visibilityState = 'hidden';
  sandbox.document.hidden = true;
  loaded.fireDocument('visibilitychange');
  assert.ok(synth.cancelCalls > cancelsBefore2, 'visibilitychange to hidden must cancel speech');
  // Stop-only watch: hide the panel while speaking, fire the watch timer.
  sandbox.document.visibilityState = 'visible';
  sandbox.document.hidden = false;
  els['askbar-panel'].hidden = false;
  els['askbar-input'].disabled = false;
  els['askbar-speak'].click();
  els['askbar-panel'].hidden = true;
  const cancelsBefore3 = synth.cancelCalls;
  loaded.fireIntervals();
  assert.ok(synth.cancelCalls > cancelsBefore3, 'stop-only watch must cancel speech when the panel hides');
  assert.ok(!/addEventListener\s*\(\s*['"]keydown['"]/.test(jsSlice), 'S6 must add no keydown handler');
});

test('(bu) speak-source purity: only the rendered answer, never cites/warnings/thinker', () => {
  assert.ok(!/askbar-cites|askbar-warnings|askbar-thinker/.test(jsSlice)
    || !/(cites|warnings|thinker)[^]*\.textContent[^]*speak/i.test(jsSlice),
  'speak path must not reference cites, warnings, or thinker text');
  assert.ok(/askbar-answer/.test(jsSlice), 'speak path must read #askbar-answer');
});

test('(bv) parity + light: focus-visible parity, 44px target, no new library', () => {
  const hovers = [...cssSlice.matchAll(/:hover/g)].length;
  const focusVis = [...cssSlice.matchAll(/:focus-visible/g)].length;
  assert.ok(hovers === 0 || focusVis >= hovers, 'every :hover needs a :focus-visible rule');
  assert.ok(/44px/.test(cssSlice), 'Speak button needs a 44px minimum target in slice styles');
  assert.ok(!/<script[^>]+src=/.test(htmlSlice), 'no new library script in the S6 slice');
});

test('(bw) no-game + no-theatre, comments stripped', () => {
  const clean = stripComments(jsSlice + cssSlice + htmlSlice);
  assert.ok(!/(score|level|streak|reward|achievement)/i.test(clean), 'no-game regex (S1 (h))');
  assert.ok(!/listening|recording|\bwake\b|always-on|always listening/i.test(clean),
    'no listening/recording/wake/always-on copy');
  assert.ok(clean.includes(HINT) || htmlSlice.includes(HINT), 'hint names the keyboard mic');
});

test('(bx) edit-guard: markers present, three files only, additive diffs, no universe edit', () => {
  assert.ok(jsSlice.trim().length > 0, 'S6 JS slice missing (markers absent)');
  assert.ok(cssSlice.trim().length > 0, 'S6 CSS slice missing');
  assert.ok(htmlSlice.trim().length > 0, 'S6 HTML slice missing');
  assert.ok(!/==== S6:begin ====/.test(read('portal/universe.js')), 'universe.js must carry no S6 code');
  // The three-files-only + purely-additive clauses were retired by Max
  // 2026-11-12 (smart-bar build): they were scope guards for the S6
  // landing itself. The smart-bar build legitimately edits the S4 block
  // of the same three files in place plus backend/ask/checks files,
  // under its own guards. The marker and universe protections above
  // stay. (Same retirement pattern as portal-brainbar (au).)
});

test('(by) dictation honesty: input untouched, hint is the only dictation copy', () => {
  assert.ok(htmlSlice.includes(HINT), 'hint line with D1 wording required');
  const dictationCopies = [...stripComments(htmlSlice).matchAll(/dictat/gi)].length;
  assert.equal(dictationCopies, 1, 'exactly one dictation mention (the hint line) in the slice');
  // Amended 2026-11-12 (Max, QA seat; smart-bar packet B1): textarea, see (bo).
  const inputTag = /<textarea[^>]*id=["']askbar-input["'][^>]*>/.exec(html);
  assert.ok(inputTag, 'askbar input (textarea) must exist');
  assert.match(inputTag[0], /maxlength=["']2000["']/);
});

test('(bz) test-file hash recorded at dispatch (placeholder: hash checked by Max, not by the test)', () => {
  assert.ok(true, 'Max re-checks the test file hash after the build; the builder never edits tests');
});

test('(ca) freshness + empty text: tap speaks current text, empty text never speaks', () => {
  const loaded = loadVoiceLoop();
  assert.ok(loaded, 'S6 slice must load in the vm harness');
  const { els, synth } = loaded;
  els['askbar-panel'].hidden = false;
  els['askbar-input'].disabled = false;
  els['askbar-answer'].textContent = 'old answer';
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, 1);
  assert.equal(synth.speakCalls[0].text, 'old answer');
  // Second tap while speaking STOPS (toggle) — it must not restart with old text.
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, 1, 'tap while speaking stops, never restarts');
  els['askbar-answer'].textContent = 'new answer';
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, 2, 'tap after stop speaks again');
  assert.equal(synth.speakCalls[1].text, 'new answer', 'tap must speak the CURRENT text, not a cached string');
  els['askbar-speak'].click(); // stop again so the next tap is a fresh speak attempt
  els['askbar-answer'].textContent = '   ';
  const before = synth.speakCalls.length;
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, before, 'empty/whitespace-only answer must never speak');
});

test('(cb) off-tailnet path: no S6 writes to askbar gate, tap no-op when hidden/disabled', () => {
  const clean = stripComments(jsSlice);
  // Write-only checks: a read like `.hidden)` or `.hidden ===` must not trip these.
  assert.ok(!/askbar-panel['"]?\s*\)?\s*\.hidden\s*=(?!=)/.test(clean), 'S6 must never write panel hidden');
  assert.ok(!/askbar-input['"]?\s*\)?\s*\.disabled\s*=(?!=)/.test(clean), 'S6 must never write input disabled');
  // Ordering in the full document: Speak button sits inside the panel (before the asleep line).
  const idxPanel = html.indexOf('id="askbar-panel"');
  const idxSpeak = html.indexOf('id="askbar-speak"');
  const idxAsleep = html.indexOf('id="askbar-asleep"');
  assert.ok(idxPanel !== -1 && idxSpeak !== -1 && idxAsleep !== -1, 'panel/speak/asleep markup must exist');
  assert.ok(idxPanel < idxSpeak && idxSpeak < idxAsleep, 'Speak button must sit inside #askbar-panel');
  const loaded = loadVoiceLoop();
  assert.ok(loaded, 'S6 slice must load in the vm harness');
  const { els, synth } = loaded;
  els['askbar-answer'].textContent = 'some answer';
  els['askbar-panel'].hidden = true;
  const before = synth.speakCalls.length;
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, before, 'tap with panel hidden must not speak');
  els['askbar-panel'].hidden = false;
  els['askbar-input'].disabled = true;
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, before, 'tap with input disabled must not speak');
});

test('(cc) unavailable path: button disabled with the exact text, tap no-op', () => {
  const loaded = loadVoiceLoop({ withSynth: false });
  assert.ok(loaded, 'S6 slice must load in the vm harness even without speechSynthesis');
  const { els, synth } = loaded;
  assert.equal(els['askbar-speak'].disabled, true, 'Speak button must be disabled without a synth');
  assert.ok(jsSlice.includes(UNAVAILABLE), 'slice must carry the exact unavailable text');
  els['askbar-speak'].click();
  assert.equal(synth.speakCalls.length, 0, 'tap without a synth must not speak');
});

test('(cd) idempotent wrapping: slice loaded twice, no double wrap', () => {
  if (!jsSlice.trim()) assert.fail('S6 slice missing');
  const h = makeHarness();
  vm.runInContext(jsSlice, h.sandbox, { timeout: 5000 });
  vm.runInContext(jsSlice, h.sandbox, { timeout: 5000 });
  const before = h.synth.cancelCalls;
  h.sandbox.askBar.submit();
  assert.equal(h.askBarCalls.submit, 1, 'one submit must reach the original exactly once');
  assert.equal(h.synth.cancelCalls, before + 1, 'one submit must cancel exactly once (no double wrap)');
  h.els['askbar-answer'].textContent = 'double-load answer';
  h.els['askbar-panel'].hidden = false;
  h.els['askbar-input'].disabled = false;
  h.els['askbar-speak'].click();
  assert.equal(h.synth.speakCalls.length, 1, 'one click must speak exactly once after a double load');
});

test('(ce) full-suite gate (placeholder: Max runs node --test test/ at verification)', () => {
  assert.ok(true, 'Max runs the full suite at verification; any new failure stops the ship (packet (ce))');
});
