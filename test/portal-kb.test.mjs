import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync('portal/kb.js', 'utf8');
const html = readFileSync('portal/kb.html', 'utf8');

test('Knowledge Base page: tiles, questions, infinite feed, growth chart, editable process graph, admin', () => {
  for (const t of ['dashboard', 'questions', 'feed', 'process', 'admin']) assert.ok(html.includes('data-tab="' + t + '"'), t);
  for (const p of ['/api/kb/metrics', '/api/kb/feed', '/api/kb/growth', '/api/kb/processes', '/api/msp/questions', '/api/msp/answer']) assert.ok(js.includes(p), p);
  assert.match(js, /IntersectionObserver/); assert.match(js, /Add arrow/); assert.match(js, /Remove selected box/);
});
test('Knowledge Base page: synthetic only, no inline style, never reads knowledge-base.json, linked from the main page', () => {
  assert.doesNotMatch(js + html, /knowledge-base\.json/); assert.doesNotMatch(html, /style="/); assert.doesNotMatch(js, /innerHTML|eval\(/);
  assert.match(html, /style-src 'self'/);
  assert.match(readFileSync('portal/index.html', 'utf8'), /id="open-kb" href="kb\.html"/);
});
