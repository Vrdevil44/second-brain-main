// portal-connection-ladder.test.mjs — tonight chain item 5.
// Diagnosis (portal-face D3): the FALLBACK stall came from a flat 60s SSE
// retry backoff, a 45s health grace granted at construct time (a stream
// that never opened read as LIVE), and a watchdog that never supervised
// never-opened streams. The fix: a 2/5/15/60 retry ladder, health grace
// bounded to a 10s first-ping window, and watchdog supervision of
// constructed-but-undelivered streams.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = readFileSync(path.join(ROOT, 'portal', 'app.js'), 'utf8');

test('sseRetryDelay: the ladder is 2s, 5s, 15s, then 60s capped', () => {
  const m = APP.match(/const sseRetryDelay = \(failures\) => ([^;]+);/);
  assert.ok(m, 'sseRetryDelay is defined as a pure function of the failure count');
  const SSE_RETRY_LADDER = [2000, 5000, 15000, 60000];
  const delay = eval(`(failures) => ${m[1]}`);
  assert.equal(delay(0), 2000);
  assert.equal(delay(1), 5000);
  assert.equal(delay(2), 15000);
  assert.equal(delay(3), 60000);
  assert.equal(delay(9), 60000, 'the ladder caps at 60s');
});

test('no flat 60s retry assignment remains in the stream code', () => {
  assert.ok(!APP.includes('liveSseRetryAt = Date.now() + 60000'),
    'the onerror path must go through the ladder, not a flat minute');
  const onerr = APP.slice(APP.indexOf('es.onerror'));
  assert.ok(onerr.slice(0, 400).includes('sseRetryDelay'), 'onerror schedules via sseRetryDelay');
});

test('health grace is a first-ping window, not the 45s ping window', () => {
  const healthy = APP.slice(APP.indexOf('const sseHealthy'), APP.indexOf('const liveModeWord'));
  assert.ok(healthy.includes('10000'), 'sseHealthy grants at most a 10s first-ping window');
  assert.ok(healthy.includes('liveSseDelivered'), 'health distinguishes delivered from merely constructed');
});

test('the watchdog supervises never-opened streams', () => {
  const wd = APP.slice(APP.indexOf('// Watchdog: a stream that stopped pinging'));
  const block = wd.slice(0, 1400);
  assert.ok(block.includes('!liveSseDelivered'), 'watchdog checks for a constructed stream that never delivered');
  assert.ok(block.includes('10000'), 'a never-delivered stream is dropped after the first-ping window');
  assert.ok(block.includes('sseRetryDelay'), 'the redial goes through the ladder');
});

test('any delivered event marks the stream alive and resets the ladder', () => {
  assert.ok(APP.includes('liveSseDelivered = true'), 'event handlers mark delivery');
  assert.ok(APP.includes('liveSseFailures = 0'), 'delivery resets the failure count');
});
