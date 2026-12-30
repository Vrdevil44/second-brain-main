import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const live = readFileSync(new URL('../portal/live.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../portal/index.html', import.meta.url), 'utf8');

test('live link: one EventSource to the backend stream, chip states are honest', () => {
  assert.equal((live.match(/new EventSource/g) || []).length, 1);
  assert.match(live, /\/api\/stream/);
  for (const s of ['LIVE', 'RECONNECTING', 'BOX OFFLINE']) assert.ok(live.includes(s), s);
  assert.match(live, /\[2000, 5000, 15000, 60000\]/);
});

test('live link: loaded by the portal and uses no inline styles or eval', () => {
  assert.match(html, /<script src="live\.js/);
  assert.doesNotMatch(live, /eval\(|\.style\.cssText|innerHTML/);
});
