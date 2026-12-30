// portal-outward.test.mjs — tonight chain item 7: the outward node, and
// Phase B item 3 (outward v2, 2026-11-18): the projected DOM label is
// gone — the node itself carries the hover affordance (cursor + mesh
// highlight, existing palette only) and stays clickable via the
// screen-space outwardHit test. The panel is a LIVE flow view: while it
// is open, outwardOnLiveState re-renders it from each new live-state
// beat (the kbOnLiveState pattern); while closed it does no work.
// Where no window block has been reported, the panel says so — never a
// fabricated state. Backend question text arrives already clipped at a
// word boundary (backend/window-block.mjs clipWords); the portal
// renders it byte-identical, never a second truncation.
//
// Tests drafted by the Claude API seat (non-builder), reviewed and
// rewritten by the coordinator (the two outwardPanelModel tests are the
// original item-7 tests, kept verbatim). QA separation: the builder
// runs this file, never edits it. FAIL-FIRST: every v2 test below
// fails on pre-build HEAD (verified by the coordinator before the
// build commit).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const UNI = readFileSync(path.join(ROOT, 'portal', 'universe.js'), 'utf8');
const CSS = readFileSync(path.join(ROOT, 'portal', 'styles.css'), 'utf8');
const HTML = readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');

function loadModel() {
  const m = APP.match(/function outwardPanelModel\(win\) \{[\s\S]*?\n  \}/);
  assert.ok(m, 'outwardPanelModel is defined in portal/app.js');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(`outwardPanelModel = ${m[0].replace('function outwardPanelModel', 'function outwardPanelModel')}`, ctx);
  return ctx.outwardPanelModel;
}

test('outwardPanelModel: a reported window block renders its real state', () => {
  const model = loadModel();
  const out = JSON.parse(JSON.stringify(model({
    enabled: false, state: 'off', why: 'The outward window switch is off (owner rule), so the brain is not pulling anything from the web.',
    pulls: [{ at: '2026-11-16T04:00:00Z', source: 'en.wikipedia.org', outcome: 'pulled' }],
    questions_open: 3, questions: [{ text: 'Q?', status: 'queued', source: 'core' }],
  })));
  assert.equal(out.reported, true);
  assert.equal(out.stateWord, 'Off');
  assert.match(out.why, /switch is off/);
  assert.equal(out.pulls.length, 1);
  assert.equal(out.questionsOpen, 3);
});

test('outwardPanelModel: no window block is an honest not-reported, never a fake state', () => {
  const model = loadModel();
  const out = JSON.parse(JSON.stringify(model(null)));
  assert.equal(out.reported, false);
  assert.equal(out.stateWord, 'Not reported');
  assert.deepEqual(out.pulls, []);
  assert.equal(out.questionsOpen, 0);
});

test('the universe outward node is label-free, state-coloured and clickable', () => {
  assert.ok(!UNI.includes('outward-node-label'), 'no projected DOM label anywhere in universe.js');
  assert.ok(!CSS.includes('.outward-node-label'), 'the label CSS rules are gone from styles.css');
  const fx = UNI.slice(UNI.indexOf('function membraneFx'), UNI.indexOf('function membraneFx') + 4200);
  assert.ok(!fx.includes('m.label'), 'membraneFx keeps no label handle');
  assert.ok(fx.includes('st.window'), 'appearance is driven by the real window block');
  assert.ok(fx.includes('outwardHit'), 'a screen-space hit test powers hover/click (live meshes are raycast-off by construction)');
  assert.ok(UNI.includes('onOutwardClick'), 'clicks route to the app through the init api');
  assert.ok(fx.includes("'pointer'"), 'hover shows a pointer cursor over the node');
  assert.ok(fx.includes('pointerleave'), 'leaving the canvas clears the hover state');
});

test('the app opens the outward panel from the freshest live state', () => {
  assert.ok(APP.includes('onOutwardClick'), 'the init api passes the click callback');
  assert.ok(APP.includes('function renderOutwardPanel'), 'the panel render lives in renderOutwardPanel');
  const open = APP.slice(APP.indexOf('function openOutwardPanel'));
  assert.ok(open.slice(0, 900).includes('renderOutwardPanel'), 'open renders through renderOutwardPanel');
  assert.ok(HTML.includes('id="outward-panel"'), 'the panel markup exists');
  assert.ok(HTML.includes('id="outward-close"'), 'the panel can be closed');
});

test('storeSseState feeds the outward live hook on every beat', () => {
  const store = APP.slice(APP.indexOf('function storeSseState'), APP.indexOf('function storeSseState') + 1200);
  assert.ok(store.includes('outwardOnLiveState(b)'), 'storeSseState calls outwardOnLiveState(b), mirroring kbOnLiveState');
  const load = APP.slice(APP.indexOf('async function loadLiveStateLive'), APP.indexOf('async function loadLiveStateLive') + 900);
  assert.ok(load.includes('outwardOnLiveState('), 'the poll/fallback path feeds the hook too, so the panel stays live without SSE');
});

// Behavioural harness: extract the panel functions into one vm context
// with a tiny DOM stub (the portal-outward vm-extraction style). The
// stub's textContent setter clears children, so a re-render must
// rebuild the lists — child counts below pin that it does.
function makePanel() {
  class El {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this._text = '';
      this.hidden = false;
    }
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children = []; this._text = String(v == null ? '' : v); }
    appendChild(c) { this.children.push(c); return c; }
  }
  const elements = {
    'outward-panel': new El('aside'),
    'outward-state': new El('span'),
    'outward-why': new El('p'),
    'outward-pulls': new El('ul'),
    'outward-qcount': new El('span'),
    'outward-questions': new El('ul'),
  };
  const ctx = {
    document: {
      querySelector: (sel) => elements[String(sel).slice(1)] || null,
      createElement: (tag) => new El(tag),
    },
  };
  ctx.$ = (sel) => ctx.document.querySelector(sel);
  vm.createContext(ctx);
  vm.runInContext('var outwardBeatSeen = -1; var liveSseState = null; var liveStateFloor = null;', ctx);
  for (const name of ['outwardPanelModel', 'renderOutwardPanel', 'outwardOnLiveState', 'openOutwardPanel']) {
    const m = APP.match(new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}'));
    assert.ok(m, name + ' is defined in portal/app.js');
    vm.runInContext(name + ' = ' + m[0], ctx);
  }
  return { ctx, elements };
}

test('outwardOnLiveState re-renders an open panel on each new beat', () => {
  const { ctx, elements } = makePanel();
  elements['outward-panel'].hidden = false;
  ctx.outwardOnLiveState({
    beat: 10,
    window: { enabled: false, state: 'off', why: 'switch off', pulls: [], questions_open: 0, questions: [] },
  });
  assert.equal(elements['outward-state'].textContent, 'Off');
  assert.equal(elements['outward-pulls'].children.length, 1, 'empty pulls render exactly one placeholder row');
  assert.equal(elements['outward-pulls'].children[0].textContent, 'No pulls recorded.');
  ctx.outwardOnLiveState({
    beat: 11,
    window: {
      enabled: true, state: 'idle', why: 'idle now',
      pulls: [{ at: '2026-11-18T04:00:00Z', source: 'en.wikipedia.org', outcome: 'pulled' }],
      questions_open: 1, questions: [{ text: 'What is a quasar?', status: 'queued', source: 'core' }],
    },
  });
  assert.equal(elements['outward-state'].textContent, 'Idle', 'the new beat re-rendered without reopening');
  assert.equal(elements['outward-pulls'].children.length, 1, 'the placeholder row was replaced, not appended to');
  assert.ok(elements['outward-pulls'].children[0].textContent.includes('en.wikipedia.org'));
  assert.equal(elements['outward-questions'].children.length, 1);
  assert.equal(elements['outward-questions'].children[0].textContent, 'What is a quasar?');
  assert.equal(elements['outward-qcount'].textContent, '(1 open)');
});

test('outwardOnLiveState no-ops while the panel is closed', () => {
  const { ctx, elements } = makePanel();
  ctx.liveSseState = {
    st: { beat: 5, window: { enabled: false, state: 'off', why: 'w', pulls: [], questions_open: 0, questions: [] } },
  };
  ctx.openOutwardPanel();
  assert.equal(elements['outward-panel'].hidden, false, 'open unhides the panel');
  assert.equal(elements['outward-state'].textContent, 'Off');
  const before = ['outward-state', 'outward-why', 'outward-pulls', 'outward-qcount', 'outward-questions']
    .map((id) => elements[id].textContent);
  elements['outward-panel'].hidden = true; // the close button
  ctx.outwardOnLiveState({
    beat: 6,
    window: {
      enabled: true, state: 'active', why: 'x',
      pulls: [{ at: '2026-11-18T04:00:00Z', source: 's', outcome: 'pulled' }],
      questions_open: 0, questions: [],
    },
  });
  const after = ['outward-state', 'outward-why', 'outward-pulls', 'outward-qcount', 'outward-questions']
    .map((id) => elements[id].textContent);
  assert.deepEqual(after, before, 'a beat arriving while closed changes nothing in the panel');
});

test('outwardOnLiveState never regresses to an older beat and ignores window-less beats', () => {
  const { ctx, elements } = makePanel();
  elements['outward-panel'].hidden = false;
  ctx.outwardOnLiveState({
    beat: 11,
    window: { enabled: true, state: 'idle', why: 'idle now', pulls: [], questions_open: 0, questions: [] },
  });
  assert.equal(elements['outward-state'].textContent, 'Idle');
  ctx.outwardOnLiveState({
    beat: 9,
    window: { enabled: true, state: 'active', why: 'x', pulls: [], questions_open: 0, questions: [] },
  });
  assert.equal(elements['outward-state'].textContent, 'Idle', 'an out-of-order older beat does not repaint the panel');
  ctx.outwardOnLiveState({ beat: 12 });
  assert.equal(elements['outward-state'].textContent, 'Idle', 'a beat with no window block leaves the panel as it was');
});

test('the panel renders backend-clipped question text byte-identical (no second truncation)', () => {
  const clipped = ('alpha beta gamma delta '.repeat(6)).slice(0, 119).replace(/\s\S*$/, '') + '…';
  assert.ok(clipped.length <= 120, 'the clipped fixture fits the backend cap, got ' + clipped.length);
  assert.ok(clipped.endsWith('…'), 'the clipped fixture carries the ellipsis');
  const { ctx, elements } = makePanel();
  elements['outward-panel'].hidden = false;
  ctx.outwardOnLiveState({
    beat: 1,
    window: {
      enabled: true, state: 'active', why: 'why',
      pulls: [], questions_open: 1,
      questions: [{ text: clipped, status: 'queued', source: 'core' }],
    },
  });
  assert.equal(elements['outward-questions'].children.length, 1);
  assert.equal(elements['outward-questions'].children[0].textContent, clipped, 'the rendered text is the clipped text, byte for byte');
  const render = APP.match(/function renderOutwardPanel\([^)]*\) \{[\s\S]*?\n  \}/);
  assert.ok(render, 'renderOutwardPanel is defined in portal/app.js');
  assert.ok(!render[0].includes('.text.slice'), 'the render path never slices question text');
});
