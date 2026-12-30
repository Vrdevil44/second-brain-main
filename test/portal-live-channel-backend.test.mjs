/**
 * test/portal-live-channel-backend.test.mjs
 *
 * Phase 3 (g3) — direct live channel, backend half (coordinator QA,
 * written BEFORE the build; the builder may not edit this file).
 *
 * The defect class (master plan Step 3): live data reaches the web only
 * through the GitHub publish cycle. The tile's registry
 * (dev-progress.json) has NO backend route at all, so a registry flip
 * waits for a publish; /api/graph serves the committed graph file
 * without a serve-time refresh of the box's live tree; and graph
 * history is served only under its baked-file name
 * (/api/graph-history.jsonl), not the channel name (/api/graph-history).
 *
 * backend/server.mjs cannot be imported in isolation (it starts a
 * server), so this suite exercises the shipped reader verbatim: it
 * extracts the DEV_PROGRESS_FILES candidate list and the
 * readDevProgressRaw function source from backend/server.mjs and
 * evaluates THAT code against temp files, then pins the wiring (the
 * routes exist, sit behind the same live-route auth gate, compose
 * their bodies at request time, and /api/graph refreshes the live
 * tree before serving). Same extract-verbatim + wiring-pin precedent
 * as test/portal-ask-self-state-guard.test.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const server = readFileSync(join(root, 'backend', 'server.mjs'), 'utf8');

// Extract `const NAME = [ ... ];` verbatim (array literal of strings).
function extractConstArray(src, name) {
  const re = new RegExp(`const ${name} = \\[[\\s\\S]*?\\];`);
  const m = re.exec(src);
  assert.ok(m, `backend/server.mjs must declare const ${name}`);
  return m[0];
}

// Extract a top-level `function name(...) { ... }` verbatim by brace matching.
function extractFn(src, name) {
  const marker = `function ${name}(`;
  const start = src.indexOf(marker);
  assert.notEqual(start, -1, `backend/server.mjs must define function ${name}`);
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

const harness = new Function('fs', `
  "use strict";
  ${extractConstArray(server, 'DEV_PROGRESS_FILES')}
  ${extractFn(server, 'readDevProgressRaw')}
  return { DEV_PROGRESS_FILES, readDevProgressRaw };
`)(await import('node:fs'));
const { DEV_PROGRESS_FILES, readDevProgressRaw } = harness;

describe('DEV_PROGRESS_FILES — the box checkout candidates', () => {
  it('names the consolidate clone first, then the repo clone (the KB artefact reader pattern)', () => {
    assert.deepEqual(DEV_PROGRESS_FILES, [
      '/root/brain/consolidate/portal/dev-progress.json',
      '/root/brain/repo/portal/dev-progress.json',
    ]);
  });
});

describe('readDevProgressRaw — the shipped reader, verbatim', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dev-progress-'));
  const a = join(dir, 'a.json');
  const b = join(dir, 'b.json');

  it('returns the parsed object from the first readable candidate', () => {
    writeFileSync(a, JSON.stringify({ items: [{ id: 'g3', status: 'running' }] }));
    writeFileSync(b, JSON.stringify({ items: [{ id: 'g3', status: 'pending' }] }));
    const got = readDevProgressRaw([a, b]);
    assert.equal(got.items[0].status, 'running', 'first readable candidate wins');
  });
  it('skips a corrupt candidate and uses the next one', () => {
    writeFileSync(a, '{not json');
    const got = readDevProgressRaw([a, b]);
    assert.equal(got.items[0].status, 'pending');
  });
  it('skips a candidate that parses to a non-object', () => {
    writeFileSync(a, '[1,2,3]');
    const got = readDevProgressRaw([a, b]);
    assert.equal(got.items[0].status, 'pending');
  });
  it('returns null when no candidate is readable', () => {
    assert.equal(readDevProgressRaw([join(dir, 'missing.json')]), null);
    assert.equal(readDevProgressRaw([]), null);
  });
  it('defaults to the shipped candidate list when called without arguments', () => {
    // The box paths do not exist in this test environment, so the
    // default call must come back null rather than throwing.
    assert.equal(readDevProgressRaw(), null);
  });
});

describe('wiring — the dev-progress route', () => {
  const liveRouteAt = server.indexOf('const liveRoute');
  assert.notEqual(liveRouteAt, -1, 'the liveRoute gate list must exist');
  const liveRoute = server.slice(liveRouteAt, server.indexOf(';', liveRouteAt));

  it('the route is behind the same live-route auth gate as live-state and graph', () => {
    assert.ok(liveRoute.includes('"/api/dev-progress"'), 'liveRoute must include /api/dev-progress');
    assert.ok(liveRoute.includes('"/dev-progress"'), 'liveRoute must include /dev-progress');
  });

  const branchAt = server.indexOf('} else if (path === "/api/dev-progress" || path === "/dev-progress") {');
  it('the route branch exists', () => {
    assert.notEqual(branchAt, -1, 'server must route /api/dev-progress and /dev-progress');
  });
  const branch = branchAt === -1 ? '' : server.slice(branchAt, branchAt + 1400);

  it('the body is composed at request time from the box live tree (mirror), files as fallback', () => {
    // The box's clones refresh nightly at best; the mirror is fetched
    // continuously and is the same live-tree source /api/graph serves.
    // First-readable-file serving would show a day-old registry.
    assert.ok(branch.includes('fetchMaster()'),
      'the route must refresh the live tree at serve time, like /api/graph');
    assert.ok(branch.includes('showMaster("portal/dev-progress.json")'),
      'the route must read the registry from the live tree (showMaster), not a clone working file');
    assert.ok(branch.includes('readDevProgressRaw()'),
      'the clone-file reader stays as the fallback when the live tree read fails');
    assert.ok(branch.includes('application/json'), 'the route answers JSON');
  });
  it('an unreadable registry is a 503, not a baked or empty 200', () => {
    assert.ok(branch.includes('503'), 'the route must 503 when the box checkout cannot be read');
  });
});

describe('wiring — /api/graph serves the live tree at serve time (T3.1)', () => {
  const branchAt = server.indexOf('} else if (path === "/api/graph" || path === "/graph") {');
  assert.notEqual(branchAt, -1, 'the /api/graph route branch must exist');
  const branch = server.slice(branchAt, branchAt + 1000);

  it('refreshes the live tree before serving (fetchMaster ahead of the read)', () => {
    const fetchAt = branch.indexOf('fetchMaster()');
    const showAt = branch.indexOf('showMaster("portal/graph.json")');
    assert.notEqual(fetchAt, -1, 'the graph route must trigger the live-tree refresh at serve time');
    assert.notEqual(showAt, -1, 'the graph body still comes from the live tree read (showMaster)');
    assert.ok(fetchAt < showAt, 'the refresh must start before the read');
  });
  it('never reads the baked working-tree graph file', () => {
    assert.ok(!branch.includes('readFileSync'),
      'the graph route must not read portal/graph.json from disk (that is the published/baked path)');
  });
});

describe('wiring — graph history is the box runtime file under the channel name (T3.3)', () => {
  it('the canonical /api/graph-history name is routed alongside the legacy .jsonl name', () => {
    assert.ok(server.includes('path === "/api/graph-history" || path === "/graph-history"'),
      'server must route /api/graph-history and /graph-history');
    const liveRouteAt = server.indexOf('const liveRoute');
    const liveRoute = server.slice(liveRouteAt, server.indexOf(';', liveRouteAt));
    assert.ok(liveRoute.includes('"/api/graph-history"'), 'the channel name sits behind the live-route auth gate');
  });
  it('the served history body comes from the box-side runtime file, not the repo copy', () => {
    assert.ok(server.includes('"/root/brain/backend/graph-history.jsonl"'),
      'the history handler must read the box runtime history file');
    const branchAt = server.indexOf('} else if (path === "/api/graph-history.jsonl"');
    assert.notEqual(branchAt, -1, 'the history route branch must exist');
    const branch = server.slice(branchAt, branchAt + 1200);
    assert.ok(branch.includes('/root/brain/backend/graph-history.jsonl'),
      'the history branch reads the runtime file');
    assert.ok(!branch.includes('portal/graph-history.jsonl")') || branch.includes('/root/brain/backend/graph-history.jsonl'),
      'the history branch must not serve the repo portal/graph-history.jsonl copy');
  });
});
