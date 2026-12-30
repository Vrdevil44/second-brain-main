import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const portal = join(dirname(fileURLToPath(import.meta.url)), '..', 'portal');
const read = (f) => readFileSync(join(portal, f), 'utf8');
const html = read('index.html');
const app = read('app.js');
const universe = read('universe.js');

test('index.html has no static script tag for universe.js or vendor/', () => {
  const tags = html.match(/<script\b[^>]*>/gi) || [];
  assert.ok(tags.length > 0);
  for (const t of tags) {
    assert.ok(!/universe\.js/.test(t), `static universe script: ${t}`);
    assert.ok(!/vendor\//.test(t), `static vendor script: ${t}`);
    assert.ok(!/3d-force-graph/.test(t), `static 3d-force-graph script: ${t}`);
  }
});

test('app.js loads 3D files only via dynamic injection after unlock', () => {
  assert.ok(app.includes('vendor/3d-force-graph'));
  assert.ok(app.includes('universe.js'));
  assert.ok(app.includes("document.createElement('script')"));
  const start = app.indexOf('async function loadGraph');
  assert.ok(start > 0, 'loadGraph present');
  // Every reference to the 3D files sits in the view-mode loader, which runs
  // only from renderView(); loadGraph calls it only after decryption.
  const loader = app.indexOf('async function renderView');
  assert.ok(loader > 0);
  for (const needle of ['vendor/3d-force-graph', 'universe.js']) {
    const all = [...app.matchAll(new RegExp(needle.replace(/[.]/g, '\\.'), 'g'))].map((m) => m.index);
    for (const i of all) assert.ok(i > loader && i < start + 1e9 && i > app.indexOf('function loadScriptOnce'), `${needle} outside loader`);
  }
  const body = app.slice(start, app.indexOf('function buildGraph'));
  const decrypt = body.indexOf('unlockWithPassword');
  const render = body.indexOf('renderView()');
  assert.ok(decrypt > 0 && render > decrypt, 'renderView() must follow unlock in loadGraph');
});

test('CSP allows no unsafe-eval / unsafe-inline', () => {
  const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/);
  assert.ok(m, 'CSP meta present');
  assert.ok(!m[1].includes('unsafe-eval'));
  assert.ok(!m[1].includes('unsafe-inline'));
  assert.ok(m[1].includes("script-src 'self'"));
});

test('universe.js never touches browser storage or the URL hash', () => {
  for (const bad of ['localStorage', 'sessionStorage', 'indexedDB', 'location.hash']) {
    assert.ok(!universe.includes(bad), `universe.js contains ${bad}`);
  }
  // universe.js may poll same-origin static JSON only (live view + sync dial);
  // every other network surface stays banned.
  const fetchCalls = [...universe.matchAll(/fetch\(/g)];
  const literalFetches = [...universe.matchAll(/fetch\(\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]);
  assert.equal(fetchCalls.length, literalFetches.length, 'all universe.js fetch() calls use literal URLs');
  for (const url of literalFetches) {
    assert.ok(['sync-status.json', 'live-state.json'].includes(url), `universe.js fetches non-allowlisted URL: ${url}`);
  }
  assert.ok(!/XMLHttpRequest|WebSocket/.test(universe), 'no XHR/WebSocket in universe.js');
});
