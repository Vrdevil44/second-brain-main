// runtime-reconcile.test.mjs — fail-first tests for REA Phase 2
// (scripts/runtime-reconcile.mjs). Drafted by the Claude API seat (QA,
// stage 6), repaired and pinned by the lane coordinator. The builder may
// not edit this file.
//
// Contract under test (plan: phase-d-rea2-plan-2026-11-18.md, WS1 + A8/A8b/A9):
// - EFFECTS: writes mentions only the --out bundle; network describes GET only.
// - collectStaticTargets({ root }): route candidates are '/'-literals of
//   backend/server.mjs passing the shape filter (no whitespace; first segment
//   not a filesystem root); portalFiles are portal/ files with sha256 digests.
// - probeRoute({ baseUrl, route, timeoutMs, proxy }): ONE GET, never POST;
//   returns { status, contentType, bytes, sha256, partial }; body reads capped
//   at 64 KB; text/event-stream returns partial after the first chunk; the
//   result never contains body text.
// - reconcile({ root, baseUrl, portalUrl, proxy, budgetMs, probeTimeoutMs,
//   probeFn?, fetchFn? }): Evidence bundle { summary, records }; record.target
//   is a string (route path or served asset path); summary.target is
//   { scheme, host_sha256_12 }; the bundle never contains body text, the base
//   hostname, or a proxy URL. Unreachable base -> summary.coverage 'none',
//   records carry unknowns, no throw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(__dirname, '..');
const hash256 = (data) => createHash('sha256').update(data).digest('hex');

let mod;
const servers = [];

test.before(async () => {
  mod = await import(join(projectRoot, 'scripts', 'runtime-reconcile.mjs'));
});

test.after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
});

async function startFixture(handlers, methodLog) {
  const server = createServer((req, res) => {
    if (methodLog) methodLog.push(req.method);
    const h = handlers[`${req.method} ${req.url}`] || handlers[req.url];
    if (h) return h(req, res);
    res.writeHead(404);
    res.end();
  });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${server.address().port}`;
}

function fixtureRoot(files) {
  const root = mkdtempSync(join(os.tmpdir(), 'rt-'));
  for (const [rel, content] of Object.entries(files)) {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  return root;
}

const MINI_SERVER = `
export function route(path, method) {
  if (path === "/api/ping") return 200;
  if (path === "/api/users") return 200;
  const logFile = "/root/brain/logs/backend.log";
  return 404;
}
`;

test('probeRoute: 200 JSON route, digest and byte count exact, no body text returned', async () => {
  const body = JSON.stringify({ status: 'ok', data: 'SECRET-MARKER-12345' });
  const baseUrl = await startFixture({
    'GET /api/ping': (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(body); },
  });
  const r = await mod.probeRoute({ baseUrl, route: { path: '/api/ping' }, timeoutMs: 5000 });
  assert.equal(r.status, 200);
  assert.equal(r.sha256, hash256(body));
  assert.equal(r.bytes, Buffer.byteLength(body));
  assert.equal(r.partial, false);
  assert.equal(r.contentType, 'application/json');
  assert(!JSON.stringify(r).includes('SECRET-MARKER-12345'), 'body text leaked into probe result');
});

test('probeRoute: 401 route still yields status and digest', async () => {
  const baseUrl = await startFixture({
    'GET /api/secure': (req, res) => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{"error":"unauthorized"}'); },
  });
  const r = await mod.probeRoute({ baseUrl, route: { path: '/api/secure' }, timeoutMs: 5000 });
  assert.equal(r.status, 401);
  assert.match(r.sha256, /^[a-f0-9]{64}$/);
});

test('probeRoute: body reads capped at 64 KB, partial set', async () => {
  const baseUrl = await startFixture({
    'GET /api/large': (req, res) => { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(Buffer.alloc(200 * 1024, 'x')); },
  });
  const r = await mod.probeRoute({ baseUrl, route: { path: '/api/large' }, timeoutMs: 5000 });
  assert.equal(r.status, 200);
  assert.ok(r.bytes <= 65536, `bytes ${r.bytes} exceeds the 64 KB cap`);
  assert.equal(r.partial, true);
});

test('probeRoute: text/event-stream returns partial without waiting for the stream to end', async () => {
  const baseUrl = await startFixture({
    'GET /api/stream': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: chunk1\n\n');
      const id = setTimeout(() => { try { res.write('data: chunk2\n\n'); res.end(); } catch { /* closed */ } }, 10000);
      res.on('close', () => clearTimeout(id));
    },
  });
  const start = Date.now();
  const r = await mod.probeRoute({ baseUrl, route: { path: '/api/stream' }, timeoutMs: 5000 });
  assert.equal(r.status, 200);
  assert.equal(r.partial, true);
  assert.ok(Date.now() - start < 3000, 'stream probe must stop at the first chunk, not ride the timeout');
});

test('collectStaticTargets: shape filter keeps routes, drops filesystem paths, digests portal files', async () => {
  const portalContent = 'console.log("portal");';
  const root = fixtureRoot({
    'backend/server.mjs': MINI_SERVER,
    'portal/index.js': portalContent,
  });
  try {
    const { routes, portalFiles } = await mod.collectStaticTargets({ root });
    const paths = routes.map((r) => r.path);
    assert.ok(paths.includes('/api/ping'));
    assert.ok(paths.includes('/api/users'));
    assert.ok(!paths.includes('/root/brain/logs/backend.log'), 'filesystem path must be filtered out');
    const pf = portalFiles.find((p) => p.path === 'portal/index.js');
    assert.ok(pf, 'portal/index.js must be listed');
    assert.equal(pf.digest, hash256(portalContent));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reconcile: a route only ever receives GET; unprobeable behaviour stays an unknown', async () => {
  const methods = [];
  const root = fixtureRoot({
    'backend/server.mjs': `
export function route(path, method) {
  if (path === "/api/create") return 201;
  if (path === "/api/list") return 200;
  return 404;
}
`,
  });
  try {
    const baseUrl = await startFixture({
      'GET /api/list': (req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); },
      'POST /api/create': (req, res) => { res.writeHead(201); res.end(); },
    }, methods);
    const bundle = await mod.reconcile({ root, baseUrl, portalUrl: null, budgetMs: 10000, probeTimeoutMs: 2000 });
    assert.ok(!methods.includes('POST'), 'reconcile must never send a non-GET request');
    const rec = bundle.records.find((r) => r.target === '/api/create');
    assert.ok(rec, 'a record exists for /api/create');
    assert.ok(rec.unknowns.length > 0, 'behaviour that GET cannot prove stays in unknowns');
    const list = bundle.records.find((r) => r.target === '/api/list');
    assert.ok(list && list.observations.some((o) => o.includes('200')), 'observed status is recorded as an observation');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reconcile: portal assets matched by digest; mismatch is an inference; unlisted asset flagged', async () => {
  const matchContent = 'console.log("matching");';
  const repoMismatch = 'console.log("repo-version");';
  const root = fixtureRoot({
    'backend/server.mjs': MINI_SERVER,
    'portal/match.js': matchContent,
    'portal/mismatch.js': repoMismatch,
  });
  try {
    const page = '<html><head><script src="/match.js?v=abc123"></script><script src="/mismatch.js"></script><script src="/untracked.js"></script></head></html>';
    const baseUrl = await startFixture({
      'GET /': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(page); },
      'GET /match.js': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end(matchContent); },
      'GET /mismatch.js': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('console.log("served-version");'); },
      'GET /untracked.js': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/javascript' }); res.end('console.log("untracked");'); },
    });
    const bundle = await mod.reconcile({ root, baseUrl, portalUrl: `${baseUrl}/`, budgetMs: 10000, probeTimeoutMs: 2000 });
    const match = bundle.records.find((r) => r.target === '/match.js');
    assert.ok(match && match.observations.length > 0, 'digest-equal asset records an observation');
    const mismatch = bundle.records.find((r) => r.target === '/mismatch.js');
    assert.ok(mismatch && mismatch.inferences.length > 0, 'digest-different asset records an inference');
    const untracked = bundle.records.find((r) => r.target === '/untracked.js');
    assert.ok(untracked && (untracked.inferences.length > 0 || untracked.unknowns.length > 0), 'served asset with no repo file is flagged');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reconcile: unreachable base resolves with coverage none and named unknowns', async () => {
  const root = fixtureRoot({ 'backend/server.mjs': MINI_SERVER });
  try {
    const bundle = await mod.reconcile({ root, baseUrl: 'http://127.0.0.1:1', portalUrl: null, budgetMs: 3000, probeTimeoutMs: 500 });
    assert.equal(bundle.summary.coverage, 'none');
    assert.ok(bundle.records.length > 0, 'records exist even when nothing was observed');
    assert.ok(bundle.records.every((r) => Array.isArray(r.unknowns)), 'every record carries an unknowns array');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reconcile: bundle hygiene — no body text, no hostname, host is a digest prefix', async () => {
  const root = fixtureRoot({
    'backend/server.mjs': `
export function route(path) {
  if (path === "/api/secret") return 200;
  return 404;
}
`,
  });
  try {
    const baseUrl = await startFixture({
      'GET /api/secret': (req, res) => { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('SECRET-MARKER-12345'); },
    });
    const bundle = await mod.reconcile({ root, baseUrl, portalUrl: null, budgetMs: 10000, probeTimeoutMs: 2000 });
    const s = JSON.stringify(bundle);
    assert.ok(!s.includes('SECRET-MARKER-12345'), 'response body text must never enter the bundle');
    assert.ok(!s.includes('127.0.0.1'), 'the base hostname must never enter the bundle');
    assert.equal(bundle.summary.target.scheme, 'http');
    assert.match(bundle.summary.target.host_sha256_12, /^[a-f0-9]{12}$/);
    for (const r of bundle.records) {
      assert.equal(r.operation, 'reconcile');
      assert.ok(r.evidence_id, 'record carries an evidence_id');
      for (const k of ['observations', 'inferences', 'unknowns', 'limitations']) assert.ok(Array.isArray(r[k]), `record.${k} is an array`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('EFFECTS: writes confined to the out bundle; network is GET-only', () => {
  assert.ok(mod.EFFECTS, 'EFFECTS is exported');
  assert.ok(JSON.stringify(mod.EFFECTS.writes).includes('--out'), 'writes names the --out bundle');
  assert.ok(!JSON.stringify(mod.EFFECTS.network).includes('POST'), 'network description must not include non-GET methods');
});

test('source guard: self-inspect imports no network modules', () => {
  const src = readFileSync(join(projectRoot, 'scripts', 'self-inspect.mjs'), 'utf8');
  assert.ok(!src.includes("from 'node:http'") && !src.includes('from "node:http"'), 'self-inspect must not import node:http');
  assert.ok(!src.includes("from 'node:https'") && !src.includes('from "node:https"'), 'self-inspect must not import node:https');
  assert.ok(!src.includes("from 'node:net'") && !src.includes('from "node:net"'), 'self-inspect must not import node:net');
});
