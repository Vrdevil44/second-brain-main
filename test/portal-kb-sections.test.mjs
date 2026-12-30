// portal-kb-sections.test.mjs — KB visual upgrade, Increment 2 (owner
// order 2026-11-16): every Knowledge Base section gets its own accent
// from the same palette as the numbers strip, and the docs view mirrors
// the accents for the sections it documents. Accents are stamped as a
// per-section CSS variable (--sec / --bar) so section internals stay
// untouched; the palette stays out of the red family (reserved for
// alarm / status by the standing design law).
//
// Harness mirrors portal-kb-visual.test.mjs (same stub DOM / CSP model).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const CSS = path.join(ROOT, 'portal', 'styles.css');
const srcOf = (p) => readFileSync(p, 'utf8');

function kbSlice() {
  const app = srcOf(APP);
  const a = app.indexOf('// ==== KB:begin ====');
  const b = app.indexOf('// ==== KB:end ====');
  if (a === -1 || b === -1 || b <= a) return '';
  return app.slice(a, b);
}

function fnBody(src, name) {
  const i = src.indexOf('function ' + name);
  if (i === -1) return '';
  const paren = src.indexOf('(', i);
  let pd = 0;
  let j = paren;
  for (; j < src.length; j++) {
    if (src[j] === '(') pd++;
    else if (src[j] === ')') { pd--; if (!pd) break; }
  }
  const open = src.indexOf('{', j);
  let d = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 1); }
  }
  return '';
}

function declOf(src, name) {
  const i = src.indexOf('const ' + name);
  if (i === -1) return '';
  const open = src.indexOf('{', i);
  if (open === -1) return '';
  let d = 0;
  for (let k = open; k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}') { d--; if (!d) return src.slice(i, k + 2); }
  }
  return '';
}

function makeStyle() {
  const style = { width: '' };
  Object.defineProperty(style, 'cssText', {
    get() { return this._css || ''; },
    set(v) {
      this._css = String(v);
      for (const decl of String(v).split(';')) {
        const i = decl.indexOf(':');
        if (i > 0) this[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
      }
    },
  });
  style.setProperty = function (k, v) { this[k] = String(v); };
  return style;
}

function makeNode(tag) {
  const node = {
    tag, attrs: {}, children: [], style: makeStyle(), hidden: false, className: '', dataset: {},
    listeners: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener(k, fn) { this.listeners[k] = fn; },
    append(...cs) { this.children.push(...cs); },
    set textContent(v) { this._text = String(v); if (!v) this.children = []; },
    get textContent() {
      return (this._text || '') + this.children.filter((c) => typeof c === 'string').join('');
    },
  };
  return node;
}

const documentStub = {
  createElement: (tag) => makeNode(tag),
  createElementNS: (ns, tag) => makeNode(tag),
};

const walk = (node, fn) => {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const c of node.children || []) walk(c, fn);
};
const findAll = (root, pred) => {
  const out = [];
  walk(root, (x) => { if (pred(x)) out.push(x); });
  return out;
};

function elParts() {
  const app = srcOf(APP);
  return app.slice(app.indexOf('const SVG_NS'), app.indexOf('function el')) + fnBody(app, 'el');
}

// ---------- palette wiring (increment 2) ----------

test('palette wiring (increment 2): bars, section heads, rail and docs read the shared vars', () => {
  const css = srcOf(CSS);
  assert.match(css, /\.kb-bar-fill[^}]*var\(--bar/, 'activity bars take their per-kind accent');
  assert.match(css, /\.kb-dash-section-head \.kb-dash-icon[^}]*var\(--sec/,
    'section head icons take the section accent');
  assert.match(css, /\.kb-rail-chip::before[^}]*var\(--sec/, 'rail chips carry a section accent dot');
  assert.match(css, /\.kb-nav-item[^}]*var\(--sec/, 'docs nav items take the doc accent');
  assert.match(css, /\.kb-body h1[^}]*var\(--sec/, 'docs headings take the doc accent');
});

// ---------- section accents ----------

test('section accents: every KB section id is stamped with its palette colour', () => {
  const slice = kbSlice();
  const bundle = elParts()
    + '\n' + declOf(slice, 'KB_SECTION_ACCENTS') + '\n'
    + fnBody(slice, 'kbApplySectionAccents')
    + '\n;({ apply: kbApplySectionAccents, map: KB_SECTION_ACCENTS });';
  const api = vm.runInNewContext(bundle, { document: documentStub });
  assert.equal(typeof api.apply, 'function', 'the section accent post-pass exists');
  const mk = (id) => { const n = makeNode('section'); n.attrs.id = id; return n; };
  const dash = makeNode('div');
  const heads = makeNode('div'); heads.attrs.class = 'kb-headlines';
  dash.children = [mk('kb-sec-growth'), mk('kb-sec-facts'), mk('kb-sec-circuit'),
    mk('kb-sec-build'), heads];
  api.apply(dash);
  assert.equal(dash.children[0].style['--sec'], 'var(--kb-lime)', 'growth section takes lime');
  assert.equal(dash.children[1].style['--sec'], 'var(--kb-orchid)', 'facts section takes orchid');
  assert.equal(dash.children[2].style['--sec'], 'var(--kb-cyan)', 'circuit section takes cyan');
  assert.equal(dash.children[3].style['--sec'], 'var(--kb-orange)', 'build section takes orange');
  assert.equal(heads.style['--sec'], undefined, 'non-section children are untouched');
  for (const id of ['circuit', 'flowview', 'flow', 'feed', 'loop', 'lifecycle', 'facts',
    'growth', 'findings', 'changes', 'system', 'activity', 'window', 'log', 'build', 'standing']) {
    assert.ok(api.map[id], 'section ' + id + ' has an accent');
  }
  assert.doesNotThrow(() => { api.apply(null); api.apply({}); api.apply({ children: [{}] }); },
    'the post-pass never throws on an odd tree');
});

// ---------- activity bars ----------

test('activity bars: each kind takes its metric colour; unknown kinds keep the fallback', () => {
  const slice = kbSlice();
  const bundle = elParts()
    + '\n' + declOf(slice, 'KB_BAR_ACCENTS') + '\n'
    + fnBody(slice, 'kbRenderActivity')
    + '\nkbRenderActivity;';
  const render = vm.runInNewContext(bundle, {
    document: documentStub, nf: new Intl.NumberFormat('en-US'),
    kbBlock: (id, title, intro, kids) => {
      const n = makeNode('section');
      n.attrs.id = 'kb-sec-' + id;
      n.children = kids;
      return n;
    },
  });
  const m = { processes: { byKind: [
    { kind: 'arrival', n: 5 }, { kind: 'merge', n: 4 }, { kind: 'birth', n: 2 },
    { kind: 'training', n: 1 }, { kind: 'other', n: 3 },
  ], total: 15 } };
  const node = render(m);
  const fills = findAll(node, (x) => x.className === 'kb-bar-fill');
  assert.equal(fills.length, 5, 'one bar per kind');
  assert.match(fills[0].style.cssText, /--bar:var\(--kb-amber\)/, 'arrival bar is amber');
  assert.match(fills[1].style.cssText, /--bar:var\(--kb-pink\)/, 'merge bar is pink');
  assert.match(fills[2].style.cssText, /--bar:var\(--kb-green\)/, 'birth bar is green');
  assert.match(fills[3].style.cssText, /--bar:var\(--kb-lime\)/, 'training bar is lime');
  assert.doesNotMatch(fills[4].style.cssText, /--bar/, 'an unknown kind keeps the CSS fallback');
  assert.match(fills[0].style.cssText, /width:100%/, 'widths are unchanged (5 of 5)');
});

// ---------- docs accents ----------

test('docs: every KB doc id has an accent, and nav + body are stamped with it', () => {
  const slice = kbSlice();
  const accents = declOf(slice, 'KB_DOC_ACCENTS');
  assert.ok(accents, 'the docs accent map exists');
  const map = vm.runInNewContext(accents + '\nKB_DOC_ACCENTS;', Object.create(null));
  for (const id of ['overview', 'architecture', 'how-it-works', 'algorithms', 'log-feed',
    'plan-and-gates', 'accomplishments', 'dictionary', 'faq', 'tech-stack',
    'what-the-parts-are', 'manifest']) {
    assert.ok(map[id], 'doc ' + id + ' has an accent');
  }
  assert.equal(map['architecture'], '--kb-cyan', 'architecture mirrors the circuit cyan');
  assert.equal(map['tech-stack'], '--kb-steel', 'tech stack takes steel, the systems colour');
  assert.match(fnBody(slice, 'kbRenderNav'), /--sec/, 'the docs nav stamps each item with its accent');
  assert.match(fnBody(slice, 'kbShowSection'), /--sec/, 'the docs body is stamped with the section accent');
});

// ---------- wiring guard (increment 2) ----------

test('wiring: the dashboard render applies the section accent post-pass', () => {
  const slice = kbSlice();
  const dash = fnBody(slice, 'kbRenderDashboard');
  assert.match(dash, /kbApplySectionAccents/, 'kbRenderDashboard calls the section accent post-pass');
});
