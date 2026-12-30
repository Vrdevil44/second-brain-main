/**
 * test/portal-mode-word-freshness.test.mjs
 *
 * Portal mode-word FIX lane — QA, written BEFORE the build; the builder
 * may not edit this file.
 *
 * THE DEFECT (owner's live tab, 2026-11-22): the portal's mode word
 * (LIVE / FALLBACK / BAKED) flaps. The page displayed
 * "LIVE · beat 2778 · data 1 day old" and flipped LIVE/FALLBACK within
 * minutes as the SSE channel flapped.
 *
 * WHY: liveModeWord() returns 'LIVE' purely from sseHealthy() — SSE
 * channel health (open + recent ping). It has no data-freshness input, so
 * a healthy channel carrying day-old state reads LIVE, and the word then
 * tracks every channel flap. Law 0: LIVE must never display when the data
 * is stale.
 *
 * WHAT THIS SUITE PINS: liveModeWord() is 'LIVE' only when BOTH the
 * channel is healthy AND the newest live-state data is fresh. Healthy +
 * stale -> FALLBACK; no state ever received -> not LIVE; BAKED (no
 * graphData or no liveApiBase) unchanged; and the word is stable across
 * an SSE health flap while the data stays stale.
 *
 * HARNESS: the contiguous region from `const sseHealthy` through the end
 * of the `const liveModeWord = ...;` declaration is extracted from
 * portal/app.js and evaluated against controlled stubs. Both freshness
 * holders (freshState, liveSseState) are stubbed consistently, so the fix
 * may read either.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');

// Scan from `start` to the terminating `;` at bracket depth 0, skipping
// string / template / regex-free comment content well enough for a decl.
function extractRegion(src) {
  const start = src.indexOf('const sseHealthy');
  assert.ok(start >= 0, 'const sseHealthy not found in portal/app.js');
  const lm = src.indexOf('const liveModeWord', start);
  assert.ok(lm >= 0, 'const liveModeWord not found after sseHealthy');
  let depth = 0;
  let quote = null;
  for (let i = lm; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') depth--;
    else if (c === ';' && depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('could not find end of liveModeWord declaration');
}

const region = extractRegion(app);

function makeHarness() {
  let liveSseOpen = false;
  let lastPingAt = 0;
  let liveSseDelivered = false;
  let liveSseConstructedAt = 0;
  let graphData = {};
  let freshState = null;
  let liveSseState = null;
  let apiBase = 'https://live.example';
  const liveApiBase = () => apiBase;
  // eslint-disable-next-line no-eval
  const liveModeWordFn = eval(`${region}\n;liveModeWord;`);
  return function modeWord(s) {
    if ('liveSseOpen' in s) liveSseOpen = s.liveSseOpen;
    if ('lastPingAt' in s) lastPingAt = s.lastPingAt;
    if ('liveSseDelivered' in s) liveSseDelivered = s.liveSseDelivered;
    if ('liveSseConstructedAt' in s) liveSseConstructedAt = s.liveSseConstructedAt;
    if ('graphData' in s) graphData = s.graphData;
    if ('apiBase' in s) apiBase = s.apiBase;
    if ('ts' in s) {
      if (s.ts === null) { freshState = null; liveSseState = null; }
      else {
        freshState = { ts: s.ts };
        liveSseState = { st: { ts: s.ts }, at: Date.parse(s.ts) };
      }
    }
    return liveModeWordFn();
  };
}

describe('portal mode word honours data freshness (Law 0)', () => {
  const NOW = Date.parse('2026-11-22T18:00:00.000Z');
  const realNow = Date.now;
  const iso = (ms) => new Date(ms).toISOString();
  const fresh = iso(NOW - 5_000);
  const stale = iso(NOW - 24 * 3600_000);
  const healthy = { liveSseOpen: true, lastPingAt: NOW, liveSseDelivered: true };
  const unhealthy = { liveSseOpen: false };

  before(() => { Date.now = () => NOW; });
  after(() => { Date.now = realNow; });

  it('1. SSE healthy + fresh ts -> LIVE', () => {
    const w = makeHarness();
    assert.equal(w({ ...healthy, ts: fresh }), 'LIVE');
  });

  it('2. SSE healthy + 24h-old ts -> FALLBACK', () => {
    const w = makeHarness();
    assert.equal(w({ ...healthy, ts: stale }), 'FALLBACK');
  });

  it('3. SSE unhealthy + fresh ts -> FALLBACK', () => {
    const w = makeHarness();
    assert.equal(w({ ...unhealthy, ts: fresh }), 'FALLBACK');
  });

  it('4. SSE unhealthy + no graphData / no liveApiBase -> BAKED', () => {
    const w = makeHarness();
    assert.equal(w({ ...unhealthy, ts: fresh, graphData: null }), 'BAKED');
    const w2 = makeHarness();
    assert.equal(w2({ ...unhealthy, ts: fresh, apiBase: null }), 'BAKED');
  });

  it('5. SSE flap while data stays stale -> always FALLBACK, never LIVE', () => {
    const w = makeHarness();
    const seen = [];
    for (let i = 0; i < 6; i++) {
      seen.push(w({ ...(i % 2 === 0 ? healthy : unhealthy), ts: stale }));
    }
    assert.deepEqual(seen, Array(6).fill('FALLBACK'));
  });

  it('6. SSE healthy but no state ever received -> FALLBACK (not LIVE)', () => {
    const w = makeHarness();
    assert.equal(w({ ...healthy, ts: null }), 'FALLBACK');
  });
});
