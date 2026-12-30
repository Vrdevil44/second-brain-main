/**
 * test/portal-live-channel-frontend.test.mjs
 *
 * Phase 3 (g3) — direct live channel, portal + publish half
 * (coordinator QA, written BEFORE the build; the builder may not
 * edit this file).
 *
 * The defect class (master plan Step 3): in LIVE mode the portal must
 * read graph, live-state, tile and history from the box backend base
 * it already uses for asks; the baked files under portal/ are
 * fallback-only, loaded only when the mode word is not LIVE. Today
 * live-state and the history slider already prefer the backend, but
 * the system-refinement tile (kbLoadDevProgress) and the KB growth
 * history (kbLoadHistory) read ONLY the baked files, the graph's
 * convergence to the box copy waits for the next SSE beat, and the
 * publish workflow still fires on data-only pushes, so the publish
 * cycle is still in the live-data path.
 *
 * portal/app.js is a browser script and cannot be imported in
 * isolation, so this suite exercises the shipped helpers verbatim
 * (extract + evaluate, the portal-ask-self-state-frontend precedent)
 * and pins the wiring in the loaders and the publish workflow.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'portal', 'app.js'), 'utf8');
const workflow = readFileSync(join(root, '.github', 'workflows', 'publish-portal.yml'), 'utf8');

// Extract a top-level `function name(...) { ... }` verbatim by brace matching.
function extractFn(src, name) {
  const marker = `function ${name}(`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `portal/app.js must define function ${name}`);
  let i = src.indexOf('{', start);
  assert.notEqual(i, -1, `${name} must have a body`);
  let depth = 0;
  let quote = null;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  assert.fail(`${name} body never closes`);
}

const urlHarness = new Function('window', `
  "use strict";
  ${extractFn(app, 'liveApiBase')}
  ${extractFn(app, 'devProgressLiveUrl')}
  return { liveApiBase, devProgressLiveUrl };
`)({ BRAIN_CONFIG: { LIVE_API_BASE: 'https://box.example/api' } });

const pickHarness = new Function(`
  "use strict";
  ${extractFn(app, 'kbLiveSource')}
  return { kbLiveSource };
`)();

describe('devProgressLiveUrl — the tile endpoint on the ask base', () => {
  it('builds the dev-progress URL from the same live base the asks use', () => {
    assert.equal(urlHarness.devProgressLiveUrl(), 'https://box.example/api/dev-progress');
  });
  it('returns empty when no live base is configured', () => {
    const h = new Function('window', `
      "use strict";
      ${extractFn(app, 'liveApiBase')}
      ${extractFn(app, 'devProgressLiveUrl')}
      return { devProgressLiveUrl };
    `)({ BRAIN_CONFIG: {} });
    assert.equal(h.devProgressLiveUrl(), '');
  });
});

describe('kbLiveSource — the LIVE-mode source pick, verbatim', () => {
  const { kbLiveSource } = pickHarness;
  it('LIVE mode with a live URL picks the backend source', () => {
    assert.equal(kbLiveSource('LIVE', 'https://box.example/api/dev-progress', 'dev-progress.json'),
      'https://box.example/api/dev-progress');
  });
  it('any non-LIVE mode word picks the baked file', () => {
    for (const word of ['FALLBACK', 'BAKED', '', null, undefined]) {
      assert.equal(kbLiveSource(word, 'https://box.example/api/dev-progress', 'dev-progress.json'),
        'dev-progress.json', `mode ${JSON.stringify(word)} must use the baked file`);
    }
  });
  it('LIVE mode without a usable live URL falls back to the baked file', () => {
    assert.equal(kbLiveSource('LIVE', '', 'dev-progress.json'), 'dev-progress.json');
    assert.equal(kbLiveSource('LIVE', null, 'dev-progress.json'), 'dev-progress.json');
    assert.equal(kbLiveSource('LIVE', undefined, 'dev-progress.json'), 'dev-progress.json');
  });
});

describe('wiring — the loaders consult the pick', () => {
  it('the fetch auth wrapper treats /dev-progress as a gated live route', () => {
    const line = app.slice(app.indexOf('const LIVE_GATED_PATHS'), app.indexOf(';', app.indexOf('const LIVE_GATED_PATHS')));
    assert.ok(line.includes("'/dev-progress'"), 'LIVE_GATED_PATHS must include /dev-progress so the bearer token rides along');
  });

  const tileAt = app.indexOf('async function kbLoadDevProgress()');
  assert.notEqual(tileAt, -1, 'kbLoadDevProgress must exist');
  const tile = app.slice(tileAt, tileAt + 1800);
  it('the tile loader picks its source through kbLiveSource and keeps the baked fetch as fallback', () => {
    assert.ok(tile.includes('kbLiveSource('), 'kbLoadDevProgress must consult kbLiveSource');
    assert.ok(tile.includes('devProgressLiveUrl()'), 'kbLoadDevProgress must build the live URL from devProgressLiveUrl');
    assert.ok(tile.includes("guardedFetch('dev-progress.json'"), 'the baked dev-progress.json fetch stays as the non-LIVE fallback');
  });

  const histAt = app.indexOf('async function kbLoadHistory()');
  assert.notEqual(histAt, -1, 'kbLoadHistory must exist');
  const hist = app.slice(histAt, histAt + 2200);
  it('the KB history loader picks its source through kbLiveSource and keeps the baked fetch as fallback', () => {
    assert.ok(hist.includes('kbLiveSource('), 'kbLoadHistory must consult kbLiveSource');
    assert.ok(hist.includes('historyLiveUrl()'), 'kbLoadHistory must build the live URL from historyLiveUrl');
    assert.ok(hist.includes("guardedFetch('graph-history.jsonl'"), 'the baked graph-history.jsonl fetch stays as the non-LIVE fallback');
  });

  const graphAt = app.indexOf('async function loadGraph()');
  assert.notEqual(graphAt, -1, 'loadGraph must exist');
  const graph = app.slice(graphAt, graphAt + 3200);
  it('after unlock, loadGraph converges to the box-served graph instead of waiting for a beat', () => {
    assert.ok(graph.includes('pageGraphHash'), 'loadGraph must record the loaded graph hash in pageGraphHash');
    assert.ok(graph.includes('convergeGraph(true'), 'loadGraph must trigger convergeGraph once the live token exists');
  });
});

describe('publish demotion — the workflow fires on code, not data (T3.5)', () => {
  const onBlock = workflow.slice(workflow.indexOf('on:'), workflow.indexOf('jobs:'));
  it('the push trigger no longer blankets portal/**', () => {
    assert.ok(!onBlock.includes("'portal/**'"), 'a data-only push under portal/ must not trigger a publish');
    assert.ok(!onBlock.includes('"portal/**"'), 'a data-only push under portal/ must not trigger a publish');
  });
  it('no live-data file is a publish trigger', () => {
    for (const f of ['portal/graph.json', 'portal/live-state.json', 'portal/graph-history.jsonl',
      'portal/dev-progress.json', 'portal/census.json', 'portal/sync-status.json']) {
      assert.ok(!onBlock.includes(`'${f}'`), `${f} is live data: it must not trigger a publish`);
    }
  });
  it('code files still trigger a publish', () => {
    assert.ok(onBlock.includes("'portal/app.js'"), 'portal/app.js is code: it must trigger a publish');
    assert.ok(onBlock.includes("'portal/index.html'"), 'portal/index.html is code: it must trigger a publish');
    assert.ok(onBlock.includes("'.github/workflows/publish-portal.yml'"), 'the workflow itself must trigger a publish');
  });
  it('the baked fallback copies stay in the publish build (fallback role intact)', () => {
    assert.ok(workflow.includes('cp src/portal/graph.json site/graph.json'), 'graph.json still ships as the baked fallback');
    assert.ok(workflow.includes('cp src/portal/dev-progress.json site/dev-progress.json'), 'dev-progress.json still ships as the baked fallback');
    assert.ok(workflow.includes('cp src/portal/graph-history.jsonl site/graph-history.jsonl'), 'graph-history.jsonl still ships as the baked fallback');
    assert.ok(workflow.includes('cp src/portal/live-state.json site/live-state.json'), 'live-state.json still ships as the baked fallback');
  });
});
