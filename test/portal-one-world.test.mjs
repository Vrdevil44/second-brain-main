import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync('portal/app.js', 'utf8');
const uni = readFileSync('portal/universe.js', 'utf8');
const html = readFileSync('portal/index.html', 'utf8');

test('one world: documentation graph merges into the main graph under one core', () => {
  assert.match(app, /\/api\/doc\/graph/); assert.match(app, /function mergeDocWorld/);
  assert.match(app, /id: 'core'/); assert.match(app, /REMEMBERS/);
  assert.match(app, /await loadDocWorld\(false\)/); // before first paint
  assert.match(app, /rebuildGraphView\(\)/); // live refresh without reload
});
test('one world: documentation relations have colours, panel opens Documentation, mesh page only redirects', () => {
  for (const r of ['HAS_DOMAIN', 'CONTAINS_DOC', 'HAS_CONFIGURATION', 'HAS_VAULT_POINTER', 'REMEMBERS']) assert.ok(uni.includes("'" + r + "'"), r);
  assert.match(uni, /docs\.html#org=/);
  assert.match(readFileSync('portal/mesh.html', 'utf8'), /url=index\.html/);
  assert.match(html, /id="open-docs"/); assert.match(html, /id="open-hands"/);
  assert.doesNotMatch(html, /id="open-mesh"/);
});

test('purple theme restored, HEAD chip, camera kept on live rebuild, counters include documented items', () => {
  const css = readFileSync('portal/styles.css', 'utf8');
  assert.match(css, /Purple theme \(restored/); assert.doesNotMatch(css.slice(css.indexOf('Purple theme (restored'), css.indexOf('CSP-clean classes')), /ff7ab8|3fe0cf/);
  assert.match(app, /head-chip/); assert.match(app, /HEAD /);
  assert.match(app, /BrainUniverse\.getView/); assert.match(app, /BrainUniverse\.setView/);
  assert.match(uni, /getView\(\)/); assert.match(uni, /setView\(v\)/);
  assert.match(app, /clients · /);
});

test('audit fixes: HEAD chip is re-placed, gravity slider, growth replay, core links to the company, no literal null', () => {
  const hands = readFileSync('portal/hands.js', 'utf8');
  assert.match(app, /setInterval\(paintHead, 1000\)/);
  assert.match(uni, /u-gravity-range/); assert.match(uni, /replayGrowth\(\)/);
  assert.match(html, /id="open-replay"/); assert.match(app, /\/\^msp-\//);
  assert.doesNotMatch(hands, /abortedByEsc \? el\([^)]*\) : null/);
});

test('Clean chrome: icon top bar, left slide-out for domains and relations, core linked to every client anchor', () => {
  const html = readFileSync(new URL('../portal/index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../portal/styles.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../portal/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="toggle-legend"/); assert.match(html, /ui-chrome\.js/);
  assert.match(html, /id="open-replay"[^>]*aria-label="Replay"/);
  assert.match(css, /body\.legend-open \.u-left/); assert.match(css, /#vitals-strip \{/);
  assert.match(app, /Core links to the main level/);
});

test('movement panel fallback: demo host says DEMO MODE, localhost waits for backend', () => {
  const chrome = readFileSync(new URL('../portal/ui-chrome.js', import.meta.url), 'utf8');
  assert.match(chrome, /location\.hostname/);
  assert.match(chrome, /DEMO MODE · synthetic data — live movement runs on the local backend/);
  assert.match(chrome, /local \? 'Waiting for the backend'/);
});
