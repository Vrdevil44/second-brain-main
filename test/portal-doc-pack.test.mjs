import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../portal/doc-pack.js', import.meta.url), 'utf8');
const w = {}; new Function('window', src)(w);
const P = w.DOC_PACK;

test('guide pack covers the ten categories with sections and synthetic examples only', () => {
  assert.equal(P.categories.length, 10);
  for (const c of P.categories) for (const g of c.guides) {
    assert.ok(g.sections.length >= 3, g.title);
    for (const s of g.sections) assert.ok(s.h && s.hint && s.example, g.title + ' ' + s.h);
  }
  assert.doesNotMatch(src, /password\s*[:=]\s*\S|BEGIN [A-Z ]*KEY|otpauth:/i);
});

test('skeleton adapts to the identity model', () => {
  const doc = { title: 'User Creation & Onboarding Guide' };
  const cloud = P.skeleton(doc, 'cloud'); const onprem = P.skeleton(doc, 'on-prem');
  assert.match(cloud, /Create the account \(cloud\)/); assert.doesNotMatch(cloud, /\(on premises\)/);
  assert.match(onprem, /\(on premises\)/); assert.doesNotMatch(onprem, /\(hybrid\)/);
});
