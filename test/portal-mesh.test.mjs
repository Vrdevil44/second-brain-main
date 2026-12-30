import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync('portal/mesh.js', 'utf8');
const html = readFileSync('portal/mesh.html', 'utf8');

test('mesh world: inside-out radial layers from a core, live patch in place', () => {
  assert.match(js, /dagMode\('radialout'\)/);
  assert.match(js, /id: 'core'/);
  assert.match(js, /soul/); assert.match(js, /memory/i);
  assert.equal((js.match(/new EventSource/g) || []).length, 1);
  assert.match(js, /Object\.assign\(old, n\)/); // existing nodes kept, positions survive
  for (const s of ['LIVE', 'RECONNECTING', 'BOX OFFLINE']) assert.ok(js.includes(s), s);
});

test('mesh world: one Ask thread, same-origin and local backend only, no inline style or eval', () => {
  assert.match(js, /\/api\/msp\/ask/);
  assert.match(html, /style-src 'self'/); assert.doesNotMatch(html, /style="/);
  assert.doesNotMatch(js, /eval\(|innerHTML/);
  assert.match(readFileSync('portal/index.html', 'utf8'), /href="mesh\.html"/);
});
