import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync('portal/kb.js', 'utf8');
const html = readFileSync('portal/kb.html', 'utf8');

test('Knowledge Base live board: tiles, chips, circuit, flow strip, 14 sections, drawer, live stream', () => {
  for (const p of ['/api/kb/metrics', '/api/kb/feed', '/api/kb/growth', '/api/kb/processes', '/api/msp/questions', '/api/msp/answer', '/api/outward/status', '/api/stream', '/api/doc/graph', '/api/msp/changelog']) assert.ok(js.includes(p), p);
  for (const id of ['circuit', 'flowview', 'flow', 'feed', 'loop', 'lifecycle', 'facts', 'growth', 'findings', 'changes', 'system', 'activity', 'window', 'log', 'build', 'standing']) assert.ok(js.includes("'" + id + "'"), id);
  for (const t of ['EventSource', 'IntersectionObserver', 'kb-drawer', 'Escape', 'Add arrow', 'Remove selected box', 'sb.kb.open']) assert.ok(js.includes(t), t);
  assert.match(html, /id="kb-docs"/); assert.match(html, /id="kb-drawer"/);
});
test('Knowledge Base page: synthetic only, no inline style, never reads knowledge-base.json, linked from the main page', () => {
  assert.doesNotMatch(js + html, /knowledge-base\.json/); assert.doesNotMatch(html, /style="/); assert.doesNotMatch(js, /innerHTML|eval\(/);
  assert.match(html, /style-src 'self'/);
  assert.match(readFileSync('portal/index.html', 'utf8'), /id="open-kb" href="kb\.html"/);
});
