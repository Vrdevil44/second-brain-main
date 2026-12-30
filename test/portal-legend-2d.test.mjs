/**
 * test/portal-legend-2d.test.mjs
 *
 * 2D LEGEND FIX lane — QA, written BEFORE the build; the builder may not
 * edit this file.
 *
 * THE DEFECT: portal/index.html's static bottom legend
 * (`aside.legend`, 8 hard-coded items: People, Projects, Topics, Places,
 * Skills, Patterns, Library, Systems) shows only in 2D. Its dots take
 * colour from `var(--dot-color, var(--text-3))` (styles.css) but no JS
 * ever sets --dot-color on legend dots, so they render uniformly grey;
 * there are no counts; the Core entry is missing; and the last item can
 * be hidden behind the Ask bar (#askbar, fixed bottom-centre, z-index 9
 * vs legend z-index 5).
 *
 * THE BUILD CONTRACT PINNED HERE: portal/app.js gains a top-level
 * `function syncLegend2d(...)` which
 *  - finds the legend via document.querySelector('.legend') and the ask
 *    bar via document.querySelector('#askbar') (or the $ helper),
 *  - ensures one .legend-item per kind in the live registry (kindSlots
 *    order), matched by data-kind if present else by label text
 *    (trim+lowercase, ignoring any count element), creating missing
 *    items as `<span class="legend-item"><i class="dot"></i>Label</span>`,
 *  - sets each item's .dot colour via
 *    dot.style.setProperty('--dot-color', hex) with the live kindHex hex,
 *  - gives each item exactly one .u-legend-count element whose
 *    textContent is the live count for that kind: nodes n with
 *    kindOfNode(n) === kind (domain hubs count under their kind),
 *    updating in place on repeated calls (idempotent),
 *  - ensures a Core item: label "Core", dot --dot-color === CORE_COLOR,
 *    count === number of nodes with String(n.id) === 'core',
 *  - lifts the legend above the ask bar when their rects overlap:
 *    sets inline style bottom to a value > 18 (the default) and
 *    >= (window.innerHeight - askRect.top) + 4; and clears a lift it
 *    previously set when a later call finds no overlap.
 *
 * HARNESS: syncLegend2d / kindOfNode are extracted from portal/app.js
 * with the brace-matching extractFn (portal-graph-delta-facts.test.mjs
 * precedent); normKind is a const arrow in app.js, so it is extracted
 * by its declaration line. The fake DOM follows the BarEl precedent in
 * portal-brainbar.test.mjs, extended with the style / rect / selector
 * surface this contract needs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');
const SLOTS = JSON.parse(readFileSync(path.join(ROOT, 'portal', 'kind-slots.json'), 'utf8')).slots;

// Brace-matching extractor (the portal-graph-delta-facts.test.mjs precedent).
function extractFn(src, name) {
  const at = src.indexOf('function ' + name);
  assert.ok(at !== -1, name + ' is defined');
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(at, i + 1); }
  }
  throw new Error('unbalanced braces extracting ' + name);
}

// normKind is declared as `const normKind = (k) => ...;` — take its line.
function extractNormKind(src) {
  const m = /const normKind\s*=\s*.+;/.exec(src);
  assert.ok(m, 'normKind is defined');
  return m[0];
}

function constValue(src, name) {
  const m = new RegExp("const " + name + "\\s*=\\s*'([^']+)'").exec(src);
  assert.ok(m, name + ' const is declared in app.js');
  return m[1];
}
const CORE_COLOR = constValue(APP, 'CORE_COLOR');
const UNASSIGNED_COLOR = constValue(APP, 'UNASSIGNED_COLOR');

// ---------------------------------------------------------------------------
// Fake DOM
// ---------------------------------------------------------------------------
class FakeStyle {
  constructor() { this._props = {}; }
  setProperty(k, v) { this._props[k] = String(v); this[k] = String(v); }
  getPropertyValue(k) {
    if (Object.prototype.hasOwnProperty.call(this._props, k)) return this._props[k];
    return typeof this[k] === 'string' ? this[k] : '';
  }
  removeProperty(k) { const old = this.getPropertyValue(k); delete this._props[k]; delete this[k]; return old; }
}
// Read a style value however it was set (setProperty or direct assignment).
function styleVal(el, prop) {
  if (!el || !el.style) return '';
  if (typeof el.style.getPropertyValue === 'function') {
    const v = el.style.getPropertyValue(prop);
    if (v) return v;
  }
  return typeof el.style[prop] === 'string' ? el.style[prop] : '';
}

class FakeText {
  constructor(t) { this.nodeType = 3; this.textContent = String(t); this.children = []; }
}

class El {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this._text = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.attrs = {};
    this.dataset = {};
    this.style = new FakeStyle();
    this._rect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
    const classes = new Set();
    this._classes = classes;
    this.classList = {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
      toggle: (c, on) => { if (on === undefined) on = !classes.has(c); if (on) classes.add(c); else classes.delete(c); return on; },
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this._classes.add(c)); }
  get id() { return this.attrs.id || ''; }
  set id(v) { this.attrs.id = String(v); }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.children = []; this._text = String(v == null ? '' : v); }
  get childNodes() {
    const out = [];
    if (this._text) out.push(new FakeText(this._text));
    out.push(...this.children);
    return out;
  }
  get firstChild() { return this.childNodes[0] || null; }
  get innerHTML() {
    return this._text + this.children.map((c) =>
      '<' + c.tagName.toLowerCase() + (c.className ? ' class="' + c.className + '"' : '') + '>' + c.innerHTML + '</' + c.tagName.toLowerCase() + '>').join('');
  }
  set innerHTML(v) {
    const html = String(v == null ? '' : v);
    this.children = []; this._text = '';
    // Minimal parse for the shapes this lane creates:
    // `<i class="dot"></i>Label` and `<small class="u-legend-count">3</small>`.
    const tagRe = /<([a-zA-Z0-9]+)([^>]*)>([\s\S]*?)<\/\1>/g;
    let last = 0; let m;
    const pushText = (t) => { if (t) this._text += t.replace(/<[^>]*>/g, ''); };
    while ((m = tagRe.exec(html))) {
      pushText(html.slice(last, m.index));
      const child = new El(m[1]);
      const cls = /class\s*=\s*"([^"]*)"/.exec(m[2]) || /class\s*=\s*'([^']*)'/.exec(m[2]);
      if (cls) child.className = cls[1];
      child.innerHTML = m[3];
      this.children.push(child);
      last = m.index + m[0].length;
    }
    pushText(html.slice(last));
  }
  appendChild(c) {
    if (typeof c === 'string') { this._text += c; return new FakeText(c); }
    if (c && c.nodeType === 3) { this._text += c.textContent; return c; }
    this.children.push(c); return c;
  }
  append(...args) { for (const a of args) this.appendChild(a); }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
  remove() { /* parent tracking is not needed by this harness */ }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[key] = String(v);
    }
  }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {}
  getBoundingClientRect() { return { ...this._rect }; }
  _matches(sel) {
    if (sel.startsWith('.')) return this._classes.has(sel.slice(1));
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    return this.tagName === sel.toUpperCase();
  }
  _walk(out) { for (const c of this.children) { out.push(c); if (c._walk) c._walk(out); } return out; }
  querySelector(sel) { return this._walk([]).find((e) => e._matches && e._matches(sel)) || null; }
  querySelectorAll(sel) { return this._walk([]).filter((e) => e._matches && e._matches(sel)); }
}

// ---------------------------------------------------------------------------
// Fixture + harness
// ---------------------------------------------------------------------------
const KIND_SLOTS = SLOTS.map((s) => ({ kind: s.kind, hex: s.hex }));
const KIND_HEX = new Map(KIND_SLOTS.map((s) => [s.kind, s.hex]));
const LABEL_OF = (kind) => kind.charAt(0).toUpperCase() + kind.slice(1);

// Known counts: people 3 (hub + 2 things), projects 2 (hub + 1 thing),
// topics 1, skills 1, places / patterns / library / systems 0, core 1.
function fixtureNodes() {
  return [
    { id: 'core', label: 'Core' },
    { id: 'domain-people', label: 'People', node: 'domain-hub' },
    { id: 'domain-projects', label: 'Projects', node: 'domain-hub' },
    { id: 'p1', label: 'Person One', domain: 'people', node: 'p1' },
    { id: 'p2', label: 'Person Two', domain: 'People', node: 'p2' },
    { id: 'pr1', label: 'Project One', domain: 'projects', node: 'pr1' },
    { id: 't1', label: 'Topic One', domain: 'topics', node: 't1' },
    { id: 's1', label: 'Skill One', domain: 'skills', node: 's1' },
  ];
}
const EXPECTED_COUNTS = { people: 3, projects: 2, topics: 1, places: 0, skills: 1, patterns: 0, library: 0, systems: 0 };

function makeLegend() {
  const legend = new El('aside');
  legend.className = 'legend';
  legend._rect = { top: 750, bottom: 782, left: 18, right: 600, width: 582, height: 32, x: 18, y: 750 };
  for (const s of KIND_SLOTS) {
    const item = new El('span');
    item.className = 'legend-item';
    const dot = new El('i');
    dot.className = 'dot';
    item.appendChild(dot);
    item._text = LABEL_OF(s.kind); // mirrors index.html: text after the <i>
    legend.appendChild(item);
  }
  return legend;
}

function makeHarness(opts = {}) {
  const legend = makeLegend();
  const askbar = new El('div');
  askbar.id = 'askbar';
  askbar.hidden = !!opts.askHidden;
  askbar._rect = opts.askRect || { top: 100, bottom: 150, left: 200, right: 600, width: 400, height: 50, x: 200, y: 100 };
  const roots = [legend, askbar];
  const findInRoots = (sel, all) => {
    const out = [];
    for (const r of roots) {
      if (r._matches(sel)) out.push(r);
      out.push(...r.querySelectorAll(sel));
    }
    return all ? out : (out[0] || null);
  };
  const documentFake = {
    createElement: (tag) => new El(tag),
    createTextNode: (t) => new FakeText(t),
    querySelector: (sel) => findInRoots(sel, false),
    querySelectorAll: (sel) => findInRoots(sel, true),
    body: new El('body'),
  };
  const $ = (sel) => documentFake.querySelector(sel);
  const windowFake = { innerHeight: 800, innerWidth: 1200 };
  const sandbox = {
    console,
    document: documentFake,
    window: windowFake,
    $,
    graphData: { nodes: fixtureNodes(), edges: [] },
    kindSlots: KIND_SLOTS.map((s) => ({ ...s })),
    kindHex: new Map(KIND_HEX),
    viewMode: '2d',
    CORE_COLOR,
    UNASSIGNED_COLOR,
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', bottom: '18px' }),
  };
  windowFake.document = documentFake;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  // Extract the real kind rules + the function under test. On the
  // unmodified tree extractFn(APP, 'syncLegend2d') asserts — every test
  // below therefore fails first, which is the point.
  vm.runInContext(`
    ${extractNormKind(APP)}
    ${extractFn(APP, 'kindOfNode')}
    ${extractFn(APP, 'syncLegend2d')}
    globalThis.__sync = syncLegend2d;
    globalThis.__kindOfNode = kindOfNode;
  `, sandbox);
  return { sandbox, legend, askbar, sync: sandbox.__sync };
}

// Item lookup exactly as the contract specifies: data-kind if present,
// else label text (trim+lowercase) ignoring any count element.
function labelOf(item) {
  const counts = item.querySelectorAll('.u-legend-count');
  let txt = item.textContent;
  for (const c of counts) txt = txt.replace(c.textContent, '');
  return txt.trim().toLowerCase();
}
function itemFor(legend, kind) {
  const items = legend.querySelectorAll('.legend-item');
  return items.find((it) => {
    const dk = (typeof it.getAttribute === 'function' && it.getAttribute('data-kind')) || it.dataset.kind;
    if (dk) return String(dk).trim().toLowerCase() === kind;
    return labelOf(it) === kind;
  }) || null;
}
function countText(item) {
  const counts = item.querySelectorAll('.u-legend-count');
  assert.equal(counts.length, 1, 'item "' + labelOf(item) + '" carries exactly one .u-legend-count, found ' + counts.length);
  return counts[0].textContent.trim();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
test('source: syncLegend2d is declared as a top-level function in portal/app.js', () => {
  assert.ok(/function syncLegend2d\s*\(/.test(APP), 'portal/app.js must declare `function syncLegend2d(...)`');
  assert.equal(CORE_COLOR, '#f1f4fa', 'CORE_COLOR source value');
  assert.equal(UNASSIGNED_COLOR, '#8d99b3', 'UNASSIGNED_COLOR source value');
});

test('colours: every registry dot gets its exact kind-slots hex via --dot-color', () => {
  const h = makeHarness();
  h.sync();
  for (const s of KIND_SLOTS) {
    const item = itemFor(h.legend, s.kind);
    assert.ok(item, 'legend has an item for kind ' + s.kind);
    const dot = item.querySelector('.dot');
    assert.ok(dot, 'item for ' + s.kind + ' has a .dot');
    assert.equal(styleVal(dot, '--dot-color'), s.hex,
      'dot for ' + s.kind + ' is coloured with its registry hex');
  }
});

test('counts: each item shows the live graph count, including "0" for empty kinds', () => {
  const h = makeHarness();
  h.sync();
  for (const kind of ['people', 'projects', 'topics', 'places', 'patterns', 'systems']) {
    const item = itemFor(h.legend, kind);
    assert.ok(item, 'legend has an item for kind ' + kind);
    assert.equal(countText(item), String(EXPECTED_COUNTS[kind]),
      'count for ' + kind + ' (domain hubs count under their kind)');
  }
});

test('core: a Core item exists with CORE_COLOR and the core-node count', () => {
  const h = makeHarness();
  h.sync();
  const item = itemFor(h.legend, 'core');
  assert.ok(item, 'a Core legend item exists after sync (it is absent from the static HTML)');
  const dot = item.querySelector('.dot');
  assert.ok(dot, 'Core item has a .dot');
  assert.equal(styleVal(dot, '--dot-color'), CORE_COLOR, 'Core dot uses CORE_COLOR');
  assert.equal(countText(item), '1', 'Core count is the number of nodes with id "core"');
});

test('idempotent: a second sync after the graph changes updates counts without duplicating items or counts', () => {
  const h = makeHarness();
  h.sync();
  const before = h.legend.querySelectorAll('.legend-item').length;
  assert.equal(before, KIND_SLOTS.length + 1, 'first sync yields the 8 registry items plus Core');
  h.sandbox.graphData.nodes.push({ id: 'p3', label: 'Person Three', domain: 'people', node: 'p3' });
  h.sync();
  const items = h.legend.querySelectorAll('.legend-item');
  assert.equal(items.length, before, 'second sync creates no duplicate items');
  for (const it of items) {
    assert.equal(it.querySelectorAll('.u-legend-count').length, 1,
      'item "' + labelOf(it) + '" still carries exactly one count element');
    assert.equal(it.querySelectorAll('.dot').length, 1,
      'item "' + labelOf(it) + '" still carries exactly one dot');
  }
  assert.equal(countText(itemFor(h.legend, 'people')), '4', 'people count updated in place to the new live count');
  assert.equal(countText(itemFor(h.legend, 'projects')), '2', 'unchanged kinds keep their count');
  assert.equal(styleVal(itemFor(h.legend, 'people').querySelector('.dot'), '--dot-color'), KIND_HEX.get('people'),
    'colours survive the second sync');
});

test('overlap: when the ask bar overlaps the legend, sync lifts the legend above it', () => {
  const askRect = { top: 740, bottom: 790, left: 200, right: 600, width: 400, height: 50, x: 200, y: 740 };
  const h = makeHarness({ askRect });
  h.sync();
  const bottom = styleVal(h.legend, 'bottom');
  assert.ok(bottom, 'an overlapping ask bar causes an inline bottom to be set on the legend');
  const v = parseFloat(bottom);
  assert.ok(v > 18, 'lifted bottom (' + bottom + ') exceeds the default bottom of 18');
  assert.ok(v >= (800 - askRect.top) + 4,
    'lifted bottom (' + bottom + ') clears the ask bar top plus 4px (needs >= ' + ((800 - askRect.top) + 4) + ')');
});

test('no overlap: a later non-overlapping sync clears a lift set by an earlier overlapping sync', () => {
  const askRect = { top: 740, bottom: 790, left: 200, right: 600, width: 400, height: 50, x: 200, y: 740 };
  const h = makeHarness({ askRect });
  h.sync();
  assert.ok(parseFloat(styleVal(h.legend, 'bottom')) > 18, 'precondition: the overlapping sync lifted the legend');
  h.askbar._rect = { top: 600, bottom: 650, left: 200, right: 600, width: 400, height: 50, x: 200, y: 600 };
  h.sync();
  const after = styleVal(h.legend, 'bottom');
  assert.ok(!after || parseFloat(after) <= 18,
    'with no overlap the stale lifted bottom is cleared, got "' + after + '"');
});
