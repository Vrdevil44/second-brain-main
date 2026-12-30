import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync('portal/app.js', 'utf8');
const html = readFileSync('portal/index.html', 'utf8');

test('portal never targets GitHub, the personal repo or the tailnet', () => {
  assert.ok(!/api\.github\.com/.test(app.replace(/\/\/.*$/gm, '')), 'no api.github.com in code');
  assert.match(app, /owner: '',\s*\n\s*repo: ''/);
  assert.ok(!/connect-src[^;]*(github|ts\.net)/.test(html));
  assert.match(html, /connect-src 'self' http:\/\/127\.0\.0\.1:3000 http:\/\/localhost:3000;/);
});

test('portal privacy guard blocks knowledge-base.json and hides the KB button', () => {
  assert.match(app, /const isKb = false;/);
  assert.match(app, /\$\('#open-kb'\)\.hidden = true;/);
});

test('Sync, Dump and Ask run locally against the synthetic backend', () => {
  assert.match(app, /async function localAsk\(\)/);
  assert.match(app, /function localDump\(\)/);
  assert.match(app, /\/api\/msp\/summary/);
  assert.match(app, /\/api\/msp\/ask\?q=/);
});

test('universe colours every synthetic MSP relation type', () => {
  const u = readFileSync('portal/universe.js', 'utf8');
  for (const t of ['MANAGED_BY', 'SERVED_BY', 'RUNS_STACK', 'TECH_LEAD', 'LOCATED_IN', 'IN_INDUSTRY', 'MEMBER_OF', 'SUBJECT_TO', 'STANDARD_OF', 'GOVERNED_BY', 'PART_OF']) {
    assert.ok(u.includes(`'${t}':`), t);
  }
});
