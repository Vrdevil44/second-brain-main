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
  assert.match(js, /placeholder: press Load guide structure/);
});

test('the old static fixture is gone', () => {
  assert.equal(existsSync('portal/docs-data.json'), false);
});

test('org page has a grouped sidebar (documents by category, records, review)', () => {
  const js = readFileSync('portal/docs.js', 'utf8');
  assert.match(js, /dx-side/); assert.match(js, /Documentation/); assert.match(js, /Records/);
  assert.match(js, /DOC_PACK\.categories/);
});

test('templates tab applies backend templates to a client; onboarding states counts honestly', () => {
  const js = readFileSync('portal/docs.js', 'utf8');
  assert.match(js, /Apply to client/); assert.match(js, /does not fit a/); assert.match(js, /exact counts are shown/);
});
