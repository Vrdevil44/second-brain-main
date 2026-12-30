import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync('portal/hands.html', 'utf8');
const js = readFileSync('portal/hands.js', 'utf8');

test('hands page keeps the strict CSP and talks only to the local backend', () => {
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.match(html, /connect-src 'self' http:\/\/127\.0\.0\.1:3000/);
  assert.ok(!/style=/.test(html));
  assert.match(js, /\/api\/screen-hands/);
});

test('every gated kind needs an explicit tick and password fields are never offered', () => {
  for (const r of ['send', 'delete', 'pay', 'credential', 'quit_close']) assert.ok(js.includes("'" + r + "'"), r);
  assert.match(js, /Password fields are always refused/);
  assert.match(js, /approvedRisks/);
});

test('hands page is honest about the executor and about Esc', () => {
  assert.match(js, /EXECUTOR UNAVAILABLE/);
  assert.match(js, /cannot stop the executor/);
  assert.match(js, /DRY RUN OK: nothing was clicked or typed/);
});
