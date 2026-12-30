import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const data = JSON.parse(readFileSync('portal/docs-data.json', 'utf8'));
const html = readFileSync('portal/docs.html', 'utf8');
const js = readFileSync('portal/docs.js', 'utf8');

test('docs fixture is synthetic, shaped by the repo templates and has depth', () => {
  assert.equal(data.synthetic, true);
  assert.ok(data.orgs.length >= 10);
  assert.ok(data.templates.length >= 30);
  assert.ok(data.assets.length >= 100);
  const states = new Set(data.assets.map((a) => a.lastVerified));
  assert.ok(states.size > 5, 'mixed verification dates');
});

test('vault reference fields only ever hold vault:// pointers', () => {
  const vaultFields = new Map();
  for (const t of data.templates) for (const f of t.fields) if (f.type === 'vault_ref') vaultFields.set(t.slug + '.' + f.name, true);
  assert.ok(vaultFields.size > 0);
  for (const a of data.assets) for (const f of data.templates.find((t) => t.slug === a.template).fields) {
    if (f.type === 'vault_ref') assert.match(String(a.values[f.name]), /^(vault:\/\/.*)?$/);
  }
});

test('guides are labelled placeholders until the real library is supplied', () => {
  assert.ok(data.guides.length >= 1);
  for (const g of data.guides) assert.equal(g.placeholder, true);
  assert.match(js, /Placeholders only/);
});

test('docs page keeps the strict CSP and loads only same-origin data', () => {
  assert.match(html, /default-src 'none'; script-src 'self'; style-src 'self'/);
  assert.ok(!/style=/.test(html));
  assert.ok(!/api\.github\.com|knowledge-base/.test(js + html));
  assert.match(js, /fetch\('docs-data\.json'/);
});
