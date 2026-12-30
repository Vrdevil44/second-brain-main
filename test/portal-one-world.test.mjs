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
