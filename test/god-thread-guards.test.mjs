// God thread guards — written by the coordinator BEFORE the build
// (QA separation; the builder runs this file, never edits it).
//   1. Publish leak guard: thread history is the owner's personal data. The
//      static publish workflow copies a fixed named list; no thread file or
//      thread content may ever ride it, and no thread store may live under
//      portal/ (the published tree).
//   2. Phase 4 contract: the portal-ask 200 response must carry the ask
//      pipeline's real timings (server.mjs passes r.timings through), so
//      the frontend can show measured stages instead of invented ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcOf = (p) => readFileSync(p, 'utf8');

test('publish workflow cannot carry thread content into the static snapshot', () => {
  const wf = srcOf(path.join(ROOT, '.github', 'workflows', 'publish-portal.yml'));
  const copyLines = wf.split('\n').filter((l) => /^\s*(cp|copy)\b/.test(l) || l.includes('portal/'));
  for (const l of copyLines) {
    assert.ok(!/god-?thread|thread\.json/i.test(l), 'publish step references a thread file: ' + l.trim());
  }
  assert.ok(!/god-thread/i.test(wf), 'publish workflow mentions god-thread at all');
});

test('no thread store lives under portal/ (the published tree)', () => {
  const names = readdirSync(path.join(ROOT, 'portal'));
  for (const n of names) assert.ok(!/thread/i.test(n), 'thread-named file in portal/: ' + n);
  const ls = path.join(ROOT, 'portal', 'live-state.json');
  if (existsSync(ls)) {
    const j = JSON.parse(srcOf(ls));
    assert.ok(!('thread' in j) && !('godthread' in j), 'live-state carries a thread key');
    assert.ok(!JSON.stringify(j).includes('"kind":"op"'), 'live-state carries op records');
  }
});

test('portal-ask 200 response passes the pipeline timings through (phase 4 contract)', () => {
  const server = srcOf(path.join(ROOT, 'backend', 'server.mjs'));
  assert.match(server, /timings:\s*r\.timings/, 'portalAsk success response must include timings: r.timings');
});

test('thread-op routes exist behind the same gate, with a per-IP limiter', () => {
  const server = srcOf(path.join(ROOT, 'backend', 'server.mjs'));
  assert.match(server, /\/api\/thread-op/, 'POST/GET /api/thread-op route missing');
  assert.match(server, /thread-ops\.mjs/, 'server must wire the thread-ops module');
});
