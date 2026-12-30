// portal-kb-bars.test.mjs — KB Activity Monitoring bars (2026-11-16, owner
// eye check): the four per-kind bars (arrival 5, merge 4, birth 2,
// training 1) all render at the same full width in the owner's tab, though
// the code computes 100/80/40/20. Written BEFORE the fix (fail-first).
//
// Root cause pinned here: portal/index.html serves
//   style-src 'self'
// with no 'unsafe-inline', so the browser REFUSES style attributes —
// including ones set from script via setAttribute('style', ...). Their
// declarations are recorded on the element but never applied. el() applied
// every style that way, so the fill's width never reached the CSSOM:
// .kb-bar-fill is display:block with no CSS width, so width fell back to
// auto and every bar filled its track. CSSOM assignment (el.style) is
// governed by script-src, which this script already satisfies, so the
// width must arrive through the style PROPERTY, not the attribute.
//
// The stub document below models exactly that production behaviour:
// setAttribute('style', v) records the attribute without applying it,
// while node.style behaves like a CSSStyleDeclaration (cssText parses
// into properties). Laws: no board text, labels or numbers change; the
// fix lives in how el() applies a style, nowhere else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'portal', 'app.js');
const HTML = path.join(ROOT, 'portal', 'index.html');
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

// ---- stub DOM that models the page CSP -------------------------------------
function makeStyle() {
  const style = { width: '' };
  Object.defineProperty(style, 'cssText', {
    get() { return this._css || ''; },
    set(v) {
      this._css = String(v);
      // A browser parses the declaration block into individual properties.
      for (const decl of String(v).split(';')) {
        const i = decl.indexOf(':');
        if (i > 0) this[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
      }
    },
  });
  return style;
}

function makeNode(tag) {
  const node = {
    tag, attrs: {}, children: [], style: makeStyle(), hidden: false, className: '',
    setAttribute(k, v) {
      // CSP style-src 'self' (no 'unsafe-inline'): a style attribute is
      // recorded on the element but its declarations are NOT applied, so
      // node.style is deliberately left untouched here.
      this.attrs[k] = String(v);
    },
    addEventListener() {},
    append(...cs) { this.children.push(...cs); },
    set textContent(v) { this._text = String(v); },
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

function loadEl() {
  const app = srcOf(APP);
  const body = fnBody(app, 'el');
  assert.ok(body, 'el() must exist in app.js');
  const api = vm.runInNewContext(
    '"use strict";\n' + app.slice(app.indexOf('const SVG_NS'), app.indexOf('function el')) + body + '\n({ el });',
    { document: documentStub });
  return api.el;
}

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
const textOf = (node) => {
  let s = '';
  const rec = (x) => {
    if (typeof x === 'string') { s += x; return; }
    if (!x || typeof x !== 'object') return;
    for (const c of x.children || []) rec(c);
  };
  rec(node);
  return s;
};

// ---- 1. The premise: the page CSP refuses style attributes ------------------
test('index.html CSP: style-src allows the stylesheet but not inline style attributes', () => {
  const html = srcOf(HTML);
  const m = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  assert.ok(m, 'the CSP meta tag exists');
  const styleSrc = /style-src ([^;]+)/.exec(m[1]);
  assert.ok(styleSrc, 'style-src is declared');
  assert.ok(!styleSrc[1].includes("'unsafe-inline'"),
    "style-src has no 'unsafe-inline', so style attributes are refused and widths must be applied via the style property");
});

// ---- 2. el() must apply a style through the CSSOM, not the attribute --------
test('el(): a style lands on the style property, where the CSP lets it apply', () => {
  const el = loadEl();
  const fill = el('span', { class: 'kb-bar-fill', style: 'width:80%' });
  assert.equal(fill.style.width, '80%',
    'the width must reach el.style.width; as a setAttribute style it is recorded but refused by the page CSP, so the bar renders at auto (full) width');
});

// ---- 3. The Activity board: four bars, four widths, same numbers ------------
test('activity bars: widths are proportional (100/80/40/20) and labels/counts unchanged', () => {
  const el = loadEl();
  const slice = kbSlice();
  const block = fnBody(slice, 'kbBlock');
  const activity = fnBody(slice, 'kbRenderActivity');
  assert.ok(block && activity, 'kbBlock and kbRenderActivity must exist in the slice');
  const api = vm.runInNewContext(
    'let kbDashOpen = {};\n' + block + '\n' + activity + '\n({ render: kbRenderActivity });',
    {
      el,
      nf: new Intl.NumberFormat('en-US'),
      fmtFreshAge: () => 'just now',
    });
  // The shape kbDashboardModel hands kbRenderActivity (processes.byKind,
  // sorted by count desc): the owner's live counts.
  const m = {
    liveness: { beat: 2883, ts: null, throughput1h: null, queueDepth: null },
    processes: {
      total: 12, lastKind: 'arrival',
      byKind: [
        { kind: 'arrival', n: 5 },
        { kind: 'merge', n: 4 },
        { kind: 'birth', n: 2 },
        { kind: 'training', n: 1 },
      ],
    },
  };
  const board = api.render(m);
  assert.ok(board, 'the activity board renders');
  const fills = findAll(board, (x) => x.className === 'kb-bar-fill');
  assert.equal(fills.length, 4, 'four bars render');
  assert.deepEqual(fills.map((f) => f.style.width), ['100%', '80%', '40%', '20%'],
    'each fill carries its proportional width on the style property (the attribute alone is refused by the CSP)');
  const rows = findAll(board, (x) => x.className === 'kb-bar-row');
  assert.deepEqual(rows.map((r) => textOf(r)), ['arrival5', 'merge4', 'birth2', 'training1'],
    'kind labels and counts are unchanged');
});

// ---- 4. The count numerals read at a glance (owner addition, 2026-11-16) -----
// Typography only: the numeral beside each bar must be visibly larger and
// bolder than the 13px row text it sits in. Values, labels and board text
// do not change; this pins the .kb-bar-n rule in the stylesheet.
test('activity bar numerals: larger and bolder than the row text', () => {
  const css = srcOf(path.join(ROOT, 'portal', 'styles.css'));
  const rule = /\.kb-bar-n \{([^}]*)\}/.exec(css);
  assert.ok(rule, 'the .kb-bar-n rule exists');
  const size = /font-size: (\d+(?:\.\d+)?)px/.exec(rule[1]);
  assert.ok(size && Number(size[1]) >= 16,
    'the numeral is visibly larger than the 13px row text (font-size >= 16px declared on .kb-bar-n)');
  const weight = /font-weight: (\d+|bold)/.exec(rule[1]);
  assert.ok(weight && (weight[1] === 'bold' || Number(weight[1]) >= 700),
    'the numeral is bold, so the count reads at a glance');
});
