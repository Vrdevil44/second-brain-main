// portal-graph-history-allowlist.test.mjs — the KB console's growth chart
// loads its series from portal/graph-history.jsonl through guardedFetch.
// The same-origin privacy allowlist in assertAllowedRequest must name
// graph-history.jsonl or the fetch throws and the chart can never render
// (the phases.json miss of 2026-11-15 is the standing lesson).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('the same-origin fetch allowlist admits graph-history.jsonl', () => {
  const src = fs.readFileSync(new URL('../portal/app.js', import.meta.url), 'utf8');
  const i = src.indexOf('function assertAllowedRequest');
  assert.ok(i !== -1, 'assertAllowedRequest exists');
  const block = src.slice(i, i + 2600);
  assert.match(block, /graph-history\.jsonl/,
    'graph-history.jsonl must be named in the same-origin GET allowlist or the KB growth chart can never render');
});
