// Thread v2 portal behaviour — written by the coordinator BEFORE the build
// (QA separation; the builder runs this file, never edits it).
// buildArchivedTurn is extracted from portal/app.js and run in a vm with a
// minimal fake DOM, the same technique as the god-thread tests.
// V2 contract: resting surface = question + answer only (+ quote); tags,
// caption, thinker, warnings, facts-used and actions live behind hover
// (a .askbar-turn-meta line) and a click modal on the existing .modal pattern.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');

// ---------- minimal fake DOM ----------

class FakeTextNode {
  constructor(text) {
    this.nodeValue = text;
    this.textContent = text;
  }
}

class FakeElement {
  constructor(tag) {
    this.tag = tag;
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.children = [];
    this.listeners = {};
    this.parentNode = null;
    this.ownerDocument = null;
    this.focused = false;
    this.attributes = {};
  }

  appendChild(el) {
    if (el && typeof el === 'object') {
      el.parentNode = this;
      this.children.push(el);
    }
    return el;
  }

  removeChild(el) {
    const idx = this.children.indexOf(el);
    if (idx !== -1) this.children.splice(idx, 1);
    return el;
  }

  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }

  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }

  fire(type, event = {}) {
    const e = { target: this, currentTarget: this, ...event };
    if (this.listeners[type]) this.listeners[type].forEach((fn) => fn(e));
  }

  focus() {
    this.focused = true;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  click() { this.fire('click'); }

  get textContent() {
    let text = '';
    this.children.forEach((el) => {
      if (el.nodeValue !== undefined) text += el.nodeValue;
      else if (el.textContent !== undefined) text += el.textContent;
    });
    return text;
  }

  querySelectorAll(sel) {
    const results = [];
    if (sel.startsWith('.')) {
      const wanted = sel.slice(1);
      const walk = (el) => {
        if (el.className && el.className.split(/\s+/).includes(wanted)) results.push(el);
        if (el.children) el.children.forEach(walk);
      };
      walk(this);
    }
    return results;
  }

  querySelector(sel) {
    const found = this.querySelectorAll(sel);
    return found.length ? found[0] : null;
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement('div');
    this.body.ownerDocument = this;
    this.activeElement = null;
    this.listeners = {};
  }

  createElement(tag) {
    const el = new FakeElement(tag);
    el.ownerDocument = this;
    return el;
  }

  createTextNode(text) { return new FakeTextNode(text); }

  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }

  fire(type, event = {}) {
    const e = { target: this, currentTarget: this, ...event };
    if (this.listeners[type]) this.listeners[type].forEach((fn) => fn(e));
  }

  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  querySelector(sel) { return this.body.querySelector(sel); }
}

// ---------- vm extraction (brace-matched, same as god-thread tests) ----------

function extractFn(name, ctx) {
  const marker = name + ' = function';
  const i = APP.indexOf(marker);
  assert.ok(i !== -1, 'app.js must define askBar.' + name);
  const open = APP.indexOf('{', i);
  let d = 0;
  let end = -1;
  for (let j = open; j < APP.length; j++) {
    if (APP[j] === '{') d++;
    else if (APP[j] === '}') { d--; if (!d) { end = j; break; } }
  }
  assert.ok(end !== -1, 'unbalanced braces for ' + name);
  const src = 'askBar.' + name + ' = ' + APP.slice(i + marker.length - 'function'.length, end + 1) + ';';
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx.askBar[name];
}

function makeTurn(rec) {
  const doc = new FakeDocument();
  const calls = { setQuote: [], fileThis: [], focusFid: [] };
  const ctx = {
    document: doc,
    QUOTE_CHIP_MAX: 120,
    askBar: {
      turnTags: (r) => (r.tags && r.tags.length ? r.tags : ['question']),
      snippet: (text, max) => String(text).slice(0, max),
      ageWords: () => '2h ago',
      setQuote: (r) => calls.setQuote.push(r),
      fileThis: (r, btn) => calls.fileThis.push({ rec: r, btn }),
      focusFid: (fid) => calls.focusFid.push(fid),
      fillFiledLine: (line, r) => {
        line.appendChild(doc.createTextNode('Filed: ' + (r.answer || '')));
      },
    },
  };
  const buildArchivedTurn = extractFn('buildArchivedTurn', ctx);
  const turn = buildArchivedTurn(rec);
  return { turn, doc, calls };
}

// ---------- (a) resting render ----------

test('(a) resting render: question + answer (+ quote) only, nothing else', () => {
  const { turn, doc } = makeTurn({
    kind: 'ask',
    quote: { question: 'quoted question' },
    question: 'Main question?',
    caption: 'Some caption',
    answer: 'The answer',
    tags: ['question'],
    thinker: 'localmind',
    warnings: ['w1'],
    cites: [{ fid: 'F-0001', lit: true, snippet: 'Fact snippet here', confidence: 0.9 }],
  });

  assert(turn.querySelector('.askbar-turn-q'), 'has .askbar-turn-q');
  assert.match(turn.querySelector('.askbar-turn-q').textContent, /Main question\?/);
  assert(turn.querySelector('.askbar-turn-answer'), 'has .askbar-turn-answer');
  assert.match(turn.querySelector('.askbar-turn-answer').textContent, /The answer/);
  assert(turn.querySelector('.askbar-turn-quote'), 'has .askbar-turn-quote');
  assert.match(turn.querySelector('.askbar-turn-quote').textContent, /quoted question/);

  assert(!turn.querySelector('.askbar-tags'), 'NO .askbar-tags at rest');
  assert(!turn.querySelector('.askbar-turn-caption'), 'NO .askbar-turn-caption at rest');
  assert(!turn.querySelector('.askbar-details'), 'NO .askbar-details at rest');
  assert(!turn.querySelector('.askbar-details-btn'), 'NO .askbar-details-btn at rest');
  assert(!turn.querySelector('.askbar-actions'), 'NO .askbar-actions at rest');
  assert(!turn.querySelector('.askbar-cite-btn'), 'NO .askbar-cite-btn at rest');
  assert(!turn.querySelector('.askbar-prov'), 'NO .askbar-prov at rest');
  assert(!turn.querySelector('.askbar-warnings'), 'NO .askbar-warnings at rest');
  assert(!doc.body.querySelector('.modal-backdrop'), 'NO modal in body at rest');
});

// ---------- (b) hover/focus meta line ----------

test('(b) hover/focus shows meta line with tags, caption, thinker, age', () => {
  const { turn } = makeTurn({
    kind: 'ask',
    question: 'Q?',
    answer: 'A',
    caption: 'The caption',
    tags: ['question'],
    thinker: 'localmind',
    ts: 1794700000000,
  });

  const meta = turn.querySelector('.askbar-turn-meta');
  assert(meta, 'has .askbar-turn-meta');
  assert.strictEqual(meta.hidden, true, 'meta hidden at rest');

  turn.fire('mouseenter');
  assert.strictEqual(meta.hidden, false, 'meta visible after mouseenter');
  assert.match(meta.textContent, /Question/, 'meta has tag text');
  assert.match(meta.textContent, /The caption/, 'meta has caption');
  assert.match(meta.textContent, /the brain's small local model/, 'meta has thinker');
  assert.match(meta.textContent, /2h ago/, 'meta has age');

  turn.fire('mouseleave');
  assert.strictEqual(meta.hidden, true, 'meta hidden after mouseleave');

  turn.fire('focus');
  assert.strictEqual(meta.hidden, false, 'meta visible after focus');

  turn.fire('blur');
  assert.strictEqual(meta.hidden, true, 'meta hidden after blur');
});

// ---------- (c) click opens modal ----------

test('(c) click opens modal with full detail and working buttons', () => {
  const rec = {
    kind: 'ask',
    question: 'Q?',
    answer: 'A',
    caption: 'The caption',
    tags: ['question'],
    thinker: 'localmind',
    warnings: ['w1'],
    cites: [{ fid: 'F-0001', lit: true, snippet: 'Fact snippet here', confidence: 0.9 }],
    ts: 1794700000000,
  };
  const { turn, doc, calls } = makeTurn(rec);

  turn.fire('click');

  const backdrop = doc.body.querySelector('.modal-backdrop');
  assert(backdrop, 'modal-backdrop exists');
  const modal = backdrop.querySelector('.modal');
  assert(modal, 'modal exists inside backdrop');

  assert.match(modal.textContent, /The caption/, 'modal shows caption');
  assert.match(modal.textContent, /the brain's small local model/, 'modal shows thinker');
  assert.match(modal.textContent, /w1/, 'modal shows warning');
  assert.match(modal.textContent, /Fact snippet here/, 'modal shows cite snippet');

  const citeBtn = modal.querySelector('.askbar-cite-btn');
  assert(citeBtn, 'modal has cite button');
  citeBtn.fire('click');
  assert.deepStrictEqual(calls.focusFid, ['F-0001'], 'cite button click calls focusFid');

  const quoteBtn = modal.querySelector('.askbar-quote-btn');
  assert(quoteBtn, 'modal has reply button');
  quoteBtn.fire('click');
  assert.strictEqual(calls.setQuote.length, 1, 'reply button calls setQuote');
  assert.strictEqual(calls.setQuote[0], rec, 'setQuote called with the record');

  const fileBtn = modal.querySelector('.askbar-filethis-btn');
  assert(fileBtn, 'modal has file button');
  fileBtn.fire('click');
  assert.strictEqual(calls.fileThis.length, 1, 'file button calls fileThis');

  assert.strictEqual(turn.getAttribute('aria-expanded'), 'true', 'turn has aria-expanded true');
});

// ---------- (d) Esc / backdrop close + focus return ----------

test('(d) Esc closes modal and returns focus; backdrop-click closes', () => {
  const { turn, doc } = makeTurn({
    kind: 'ask',
    question: 'Q?',
    answer: 'A',
  });

  turn.fire('click');
  let backdrop = doc.body.querySelector('.modal-backdrop');
  assert(backdrop, 'modal open after click');

  doc.fire('keydown', { key: 'Escape' });
  backdrop = doc.body.querySelector('.modal-backdrop');
  assert(!backdrop, 'modal gone after Escape');
  assert.strictEqual(turn.focused, true, 'focus returned to turn');

  turn.fire('click');
  backdrop = doc.body.querySelector('.modal-backdrop');
  assert(backdrop, 'modal open again');

  backdrop.fire('click', { target: backdrop });
  backdrop = doc.body.querySelector('.modal-backdrop');
  assert(!backdrop, 'modal gone after backdrop click');
});

// ---------- (e) doubled-text ----------

test('(e) doubled-text: op record shows its text once; caption === answer shows once', () => {
  const { turn } = makeTurn({
    kind: 'op',
    question: '/op create Guide :: Body text',
    answer: 'Op proposed: create Guide.',
    caption: '',
    op: { op: 'create', title: 'Guide', text: 'Body text', state: 'proposed' },
    ts: 1794700000000,
    tags: [],
  });

  assert.strictEqual(turn.querySelectorAll('.askbar-turn-answer').length, 1, 'one answer element');
  assert.strictEqual(turn.querySelector('.askbar-turn-answer').textContent, 'Body text', 'answer is the op text');
  assert(!turn.querySelector('.askbar-turn-caption'), 'NO caption element at rest for op');
  assert(!turn.textContent.includes('Op proposed'), 'Op proposed not in resting text');

  const { turn: turn2 } = makeTurn({
    kind: 'ask',
    question: 'Q?',
    caption: 'Same words',
    answer: 'Same words',
  });

  assert.strictEqual(turn2.querySelectorAll('.askbar-turn-answer').length, 1, 'one answer element');
  assert.strictEqual(turn2.querySelector('.askbar-turn-answer').textContent, 'Same words', 'answer shown once');
  assert(!turn2.querySelector('.askbar-turn-caption'), 'NO caption element at rest');
});

// ---------- (f) smoke ----------

test('(f) smoke: filed record and minimal record render', () => {
  const { turn: filed } = makeTurn({
    kind: 'filed',
    answer: 'Filed answer',
  });
  assert(filed.querySelector('.askbar-turn-answer'), 'filed record renders');
  assert.match(filed.textContent, /Filed:/, 'filed line rendered');

  const { turn: minimal } = makeTurn({
    question: 'Just Q?',
    answer: 'Just A',
  });
  assert(minimal.querySelector('.askbar-turn-q'), 'minimal has question');
  assert(minimal.querySelector('.askbar-turn-answer'), 'minimal has answer');
});
