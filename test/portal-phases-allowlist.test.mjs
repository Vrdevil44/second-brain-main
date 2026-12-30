// portal-phases-allowlist.test.mjs — the KB dashboard's Build section loads
// its tracker render copy from phases.json through guardedFetch. The
// same-origin privacy allowlist in assertAllowedRequest did not name
// phases.json, so the fetch threw on every load and the section showed its
// absence line forever (live test 2026-11-15 23:22 PT: file present and
// published, section unrendered).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('the same-origin fetch allowlist admits phases.json', () => {
  const src = fs.readFileSync(new URL('../portal/app.js', import.meta.url), 'utf8');
  const i = src.indexOf('function assertAllowedRequest');
  assert.ok(i !== -1, 'assertAllowedRequest exists');
  const block = src.slice(i, i + 2600);
  assert.match(block, /phases\.json/,
    'phases.json must be named in the same-origin GET allowlist or The Build section can never render');
});
