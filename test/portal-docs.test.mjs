import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const html = readFileSync('portal/docs.html', 'utf8');
const js = readFileSync('portal/docs.js', 'utf8');

test('docs page is live on /api/doc and keeps the strict CSP', () => {
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.match(html, /connect-src 'self' http:\/\/127\.0\.0\.1:3000 http:\/\/localhost:3000/);
  assert.ok(!/style=/.test(html));
  assert.match(js, /\/api\/doc/);
  assert.ok(!/api\.github\.com|knowledge-base/.test(js + html));
});

test('docs page never stores or shows a secret and says so', () => {
  assert.match(js, /A secret is never stored or shown here/);
  assert.match(js, /vault reference/i);
  assert.ok(!/type: 'password'/.test(js));
});

test('docs page is honest when the backend is down and about placeholder guides', () => {
  assert.match(js, /The backend is not answering/);
  assert.match(js, /has not been supplied and is not invented/);
  assert.match(js, /placeholder: guide content not supplied yet/);
});

test('the old static fixture is gone', () => {
  assert.equal(existsSync('portal/docs-data.json'), false);
});
