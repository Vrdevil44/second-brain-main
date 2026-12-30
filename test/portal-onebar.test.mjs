// One Bar S1 shell guards — static-contract style (handout D1-D8).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(ROOT, 'portal', f), 'utf8');
const APP = read('app.js');
const UNI = read('universe.js');
const HTML = read('index.html');
const CSS = read('styles.css');

const between = (src, a, b) => {
  const i = src.indexOf(a);
  const j = src.indexOf(b);
  return i === -1 || j <= i ? '' : src.slice(i, j);
};
const count = (src, needle) => src.split(needle).length - 1;
const S7 = between(APP, '// ==== S7:begin ====', '// ==== S7:end ====');
const S7_HTML = HTML.split('<!-- S7:begin -->').slice(1).map((c) => c.split('<!-- S7:end -->')[0]);

test('D1: universe u-search retired via S7 CSS only; universe.js untouched', () => {
  assert.equal(count(UNI, 'searchWrap.hidden'), 0);
  const S7CSS = CSS.split('/* ==== S7:begin ==== */')[1].split('/* ==== S7:end ==== */')[0];
  assert.match(S7CSS, /\.u-search\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('D2: collapsed-by-default via CSS class, set once at boot', () => {
  assert.match(CSS, /body\.onebar-collapsed #askbar\s*\{\s*display:\s*none;\s*\}/);
  assert.equal(count(APP, "document.body.classList.add('onebar-collapsed');"), 1);
  assert.ok(APP.indexOf("classList.add('onebar-collapsed')") > APP.indexOf('// Boot'));
});

test('D3: topbar search toggle hidden by one added line after creation', () => {
  assert.equal(count(APP, 'searchBtn.hidden = true;'), 1);
  assert.ok(APP.indexOf("searchBtn.id = 'search-toggle';") < APP.indexOf('searchBtn.hidden = true;'));
});

test('D4: toggle icon sits in S7 html markers with aria state and a magnifier', () => {
  assert.equal(count(HTML, '<!-- S7:begin -->'), count(HTML, '<!-- S7:end -->'));
  const block = S7_HTML.find((b) => b.includes('id="onebar-toggle"'));
  assert.ok(block, 'toggle inside S7 html markers');
  assert.match(block, /class="onebar-toggle"/);
  assert.match(block, /aria-label="Open search and ask"/);
  assert.match(block, /aria-expanded="false"/);
  assert.match(block, /<svg[\s\S]*<circle cx="11" cy="11" r="7"\/>[\s\S]*<\/svg>/);
  assert.ok(HTML.indexOf('id="onebar-toggle"') > HTML.indexOf('id="askbar"'));
});

test('D4: icon positions — default/3D, 2D above zoom stack, mobile 2D', () => {
  assert.match(CSS, /\.onebar-toggle\s*\{[^}]*right:\s*16px;[^}]*bottom:\s*20px;/);
  assert.match(CSS, /body:not\(\.view-3d\) \.onebar-toggle\s*\{\s*bottom:\s*172px;\s*right:\s*18px;/);
  assert.match(CSS, /@media \(max-width: 640px\)\s*\{\s*body:not\(\.view-3d\) \.onebar-toggle\s*\{\s*bottom:\s*160px;\s*right:\s*12px;/);
  const z = /\.onebar-toggle\s*\{[^}]*z-index:\s*(\d+)/.exec(CSS);
  assert.ok(z && Number(z[1]) >= 6 && Number(z[1]) < 19, 'above canvas, below panels');
});

test('D6: results container is first child of #askbar inside S7 html markers', () => {
  const block = S7_HTML.find((b) => b.includes('id="onebar-results"'));
  assert.ok(block);
  assert.match(block, /<div[^>]*id="onebar-results"[^>]*\bhidden\b/);
  const open = HTML.indexOf('<section class="askbar" id="askbar"');
  const afterOpen = HTML.slice(HTML.indexOf('>', open) + 1);
  assert.match(afterOpen, /^\s*<!-- S7:begin -->\s*<div[^>]*id="onebar-results"/);
});

test('D5: S7 markers balanced in app.js, one owner', () => {
  assert.equal(count(APP, '// ==== S7:begin ===='), 1);
  assert.equal(count(APP, '// ==== S7:end ===='), 1);
  assert.ok(S7.length > 0);
  assert.match(S7, /const oneBar = \{\};/);
  assert.match(S7, /onebar-collapsed/);
  assert.match(S7, /aria-expanded/);
  assert.match(S7, /#askbar-input'\)\.focus\(\)/);
  assert.match(S7, /'input', oneBar\.render/);
  assert.match(S7, /#askbar-go'\)\.addEventListener\('click', oneBar\.clear\)/);
});

test('D5: Escape never steals from the S4 panel', () => {
  assert.match(S7, /e\.defaultPrevented/);
  assert.match(S7, /#askbar-panel'\)\.hidden\) return/);
});

test('D6: no innerHTML/insertAdjacentHTML/outerHTML anywhere in the S7 slice', () => {
  assert.ok(S7.length > 0);
  assert.doesNotMatch(S7, /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('D5: S7 never assigns #askbar hidden', () => {
  assert.doesNotMatch(S7, /\$\('#askbar'\)/);
  assert.doesNotMatch(S7, /getElementById\('askbar'\)/);
  assert.doesNotMatch(S7, /querySelector\('#askbar'\)/);
  assert.doesNotMatch(S7, /\bbar\.hidden\b/);
});

test('D6: results use expandedSearch (max 20) + relations, "No matches" row', () => {
  // Since Increment 1 (2026-11-15): S7 consumes expandedSearch's merged
  // results unconditionally — expandedSearch itself routes to the universe's
  // searchNodes/searchRelations when it is ready, else the graphData
  // fallback. Gating the read on BrainUniverse existing re-broke search
  // whenever universe.js was absent.
  assert.match(S7, /expandedSearch\(q\)/);
  assert.match(S7, /merged\.nodes/);
  assert.match(S7, /merged\.rels/);
  assert.match(S7, /slice\(0, 20\)/);
  assert.match(S7, /q\.length < 2/);
  assert.match(S7, /'No matches'/);
  assert.match(S7, /focus\(r\.from\)/);
});

test('D8: S7 does not touch fetch', () => {
  assert.doesNotMatch(S7, /fetch\(/);
});
