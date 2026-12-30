#!/usr/bin/env node
// runtime-reconcile.mjs — REA rebuild phase 2: reconcile what the repo says
// (static route candidates and portal files, via self-inspect) with what a
// deployed instance answers to passive GET probes. Every answer is an Evidence
// record: observations, labelled inferences, named unknowns. Response bodies
// are only ever fed to sha256; they are never stored or echoed.

import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFileMapFs, inspect, evidence, writeBundle } from './self-inspect.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');

export const EFFECTS = {
  reads: ['files under --root via self-inspect (fs mode)'],
  writes: ['--out bundle only (exclusive create; refuses knowledge/, core/, inbox/)'],
  network: { get: ['--base-url', '--portal-url'], via: 'direct or one --proxy CONNECT tunnel' },
  process: ['parser worker processes inherited from self-inspect'],
};

const FS_ROOTS = new Set(['root', 'home', 'tmp', 'var', 'mnt', 'usr', 'etc', 'proc', 'sys']);
const SERVER_FILE = 'backend/server.mjs';
const ROUTE_CAP_BYTES = 65536;
const PAGE_CAP_BYTES = 512 * 1024;
const ASSET_CAP_BYTES = 4 * 1024 * 1024;

const LIMITATIONS = [
  'runtime observation only: GET probes from one vantage; no runtime behaviour behind auth or in non-GET methods is claimed',
  'route candidates come from a literal shape filter; the parser handler heuristic does not cover this repo\'s routing variable name, so a candidate may be a non-route string — its probe result is the only runtime evidence',
  'response bodies are never stored; records carry status, byte counts and sha256 digests only',
  'repo portal files not referenced by the page are not reported (portal/ holds non-page assets by design)',
];

const sha256hex = (data) => crypto.createHash('sha256').update(data).digest('hex');
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byTarget = (a, b) => byStr(a.target, b.target);

// ───────────────────────────── static side ─────────────────────────────

function isRouteCandidate(value) {
  if (!value.startsWith('/') || /\s/.test(value)) return false;
  return !FS_ROOTS.has(value.split('/')[1]);
}

export async function collectStaticTargets({ root }) {
  const fileMap = await buildFileMapFs(root);
  const insp = await inspect(fileMap, { select: [SERVER_FILE] });
  const found = new Set();
  for (const [value, files] of insp.literals) {
    if (files.some((f) => f.path === SERVER_FILE) && isRouteCandidate(value)) found.add(value);
  }
  const routes = [...found].sort(byStr).map((p) => ({ path: p, file: SERVER_FILE }));
  const portalFiles = fileMap.files
    .filter((f) => f.kind === 'file' && f.path.startsWith('portal/'))
    .map((f) => ({ path: f.path, digest: f.digest }))
    .sort((a, b) => byStr(a.path, b.path));
  return { routes, portalFiles, staticDigest: insp.digest };
}

// ───────────────────────────── HTTP core ─────────────────────────────

// One CONNECT tunnel through the proxy, wrapped in TLS for the target host.
function openTunnel(proxyUrl, host, port, onCreate, track) {
  const creq = http.request({
    host: proxyUrl.hostname,
    port: proxyUrl.port || 80,
    method: 'CONNECT',
    path: `${host}:${port}`,
    headers: { host: `${host}:${port}` },
    agent: false,
  });
  track(creq);
  creq.on('connect', (res, socket) => {
    if (res.statusCode !== 200) {
      socket.destroy();
      onCreate(Object.assign(new Error('proxy refused CONNECT'), { code: 'PROXY' }));
      return;
    }
    const secure = tls.connect({ socket, servername: host });
    secure.on('error', () => {});
    onCreate(null, secure);
  });
  creq.on('error', (err) => onCreate(err));
  creq.end();
}

function errorCode(err) {
  return typeof err?.code === 'string' && err.code ? err.code : (err?.name || 'error');
}

// GET only, redirects not followed, transport failures resolve (never throw).
function getRaw(urlString, { proxy = null, timeoutMs = 5000, capBytes = ROUTE_CAP_BYTES } = {}) {
  return new Promise((resolve) => {
    let target;
    try {
      target = new URL(urlString);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('scheme');
    } catch {
      resolve({ status: null, contentType: null, body: Buffer.alloc(0), partial: true, error: 'EBADURL' });
      return;
    }
    const secure = target.protocol === 'https:';
    let proxyUrl = null;
    if (proxy) {
      try { proxyUrl = new URL(proxy); } catch {
        resolve({ status: null, contentType: null, body: Buffer.alloc(0), partial: true, error: 'EBADPROXY' });
        return;
      }
    }

    let settled = false;
    let req = null;
    let res = null;
    let agent = null;
    const extra = [];
    const chunks = [];
    let total = 0;

    const cleanup = () => {
      clearTimeout(timer);
      for (const x of [req, res, ...extra]) { try { x?.destroy(); } catch { /* already gone */ } }
      try { agent?.destroy(); } catch { /* none */ }
    };
    const finish = (partial) => {
      if (settled) return;
      settled = true;
      const body = Buffer.concat(chunks).subarray(0, capBytes);
      const out = {
        status: res.statusCode,
        contentType: res.headers['content-type'] ?? null,
        body,
        partial,
      };
      cleanup();
      resolve(out);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ status: null, contentType: null, body: Buffer.alloc(0), partial: true, error });
    };
    const timer = setTimeout(() => (res ? finish(true) : fail('timeout')), timeoutMs);

    const headers = { host: target.host, accept: '*/*', 'user-agent': 'runtime-reconcile/1' };
    const options = { method: 'GET', headers };
    if (proxyUrl && !secure) {
      options.host = proxyUrl.hostname;
      options.port = proxyUrl.port || 80;
      options.path = target.href;
      options.agent = false;
    } else {
      options.host = target.hostname.replace(/^\[|\]$/g, '');
      options.port = target.port || (secure ? 443 : 80);
      options.path = `${target.pathname}${target.search}`;
      if (proxyUrl && secure) {
        agent = new https.Agent({ keepAlive: false });
        agent.createConnection = (_opts, cb) => openTunnel(proxyUrl, options.host, options.port, cb, (r) => extra.push(r));
        options.agent = agent;
      } else {
        options.agent = false;
      }
    }

    try {
      req = (secure ? https : http).request(options);
    } catch (err) {
      fail(errorCode(err));
      return;
    }
    req.on('error', (err) => (res ? finish(true) : fail(errorCode(err))));
    req.on('response', (r) => {
      res = r;
      const stream = String(r.headers['content-type'] ?? '').includes('text/event-stream');
      r.on('data', (chunk) => {
        if (settled) return;
        chunks.push(chunk);
        total += chunk.length;
        if (total > capBytes || stream) finish(true);
      });
      r.on('end', () => finish(false));
      r.on('error', () => finish(true));
      r.on('close', () => finish(true));
    });
    req.end();
  });
}

export async function probeRoute({ baseUrl, route, timeoutMs = 5000, proxy = null }) {
  const p = typeof route === 'string' ? route : route.path;
  const url = String(baseUrl).replace(/\/+$/, '') + p;
  const res = await getRaw(url, { proxy, timeoutMs, capBytes: ROUTE_CAP_BYTES });
  return {
    status: res.status,
    contentType: res.contentType,
    bytes: res.body.length,
    sha256: sha256hex(res.body),
    partial: res.partial,
    ...(res.error ? { error: res.error } : {}),
  };
}

// ───────────────────────────── reconciliation ─────────────────────────────

function routeRecord(route, probe, staticDigest) {
  const observations = [];
  const inferences = [];
  const unknowns = [];
  let coverage = 'full';
  let digest = staticDigest;
  if (probe === 'budget') {
    unknowns.push('probe budget exhausted before this route was probed');
    coverage = 'none';
  } else if (probe === 'no-base') {
    unknowns.push('no --base-url given: route not probed');
    coverage = 'none';
  } else if (probe.status === null) {
    unknowns.push(`probe failed (${probe.error ?? 'unknown'}): behaviour unobserved`);
    coverage = 'none';
    digest = probe.sha256;
  } else {
    digest = probe.sha256;
    observations.push(`GET ${route.path} -> ${probe.status} (${probe.contentType || 'no content-type'}, ${probe.bytes} bytes, sha256 ${probe.sha256})`);
    if (probe.status === 404 || probe.status === 405) {
      inferences.push('not served as a GET route from this vantage: non-route literal, another-method route, or absent in the deployed build');
    } else if (probe.status === 401 || probe.status === 403) {
      inferences.push('route exists and enforces auth from this vantage; behaviour behind auth unobserved');
    }
  }
  unknowns.push('non-GET behaviour unobserved — passive rule: only GET is ever sent');
  return evidence({ operation: 'reconcile', target: route.path, digest, observations, inferences, unknowns, coverage, limitations: LIMITATIONS });
}

function assetRecord(target, digest, { observations = [], inferences = [], unknowns = [], coverage }) {
  return evidence({ operation: 'reconcile', target, digest, observations, inferences, unknowns, coverage, limitations: LIMITATIONS });
}

async function reconcilePortal({ portalUrl, portalFiles, proxy, fetchFn, staticDigest, timeoutMs }) {
  const records = [];
  const tally = { assets: 0, matched: 0, mismatched: 0, unlisted: 0, unobserved: 0 };
  const portal = new URL(portalUrl);
  const get = async (url, capBytes) => {
    const r = await fetchFn(url, { capBytes, proxy, timeoutMs });
    return { ...r, body: Buffer.isBuffer(r?.body) ? r.body : Buffer.from(r?.body ?? '') };
  };

  const page = await get(portal.href, PAGE_CAP_BYTES);
  if (page.status !== 200 || page.error || page.partial) {
    const why = page.error ?? (page.partial ? 'page over size cap' : `status ${page.status}`);
    records.push(assetRecord(portal.pathname, staticDigest, {
      unknowns: [`portal page not fully observed (${why}): script assets unobserved`],
      coverage: 'none',
    }));
    return { records, tally };
  }

  const urls = new Map();
  for (const m of page.body.toString('utf8').matchAll(/<script[^>]+src="([^"]+)"/g)) {
    let u;
    try { u = new URL(m[1], portal); } catch { continue; }
    urls.set(u.href, u);
  }
  const byBase = new Map();
  for (const f of portalFiles) if (!byBase.has(path.posix.basename(f.path))) byBase.set(path.posix.basename(f.path), f);

  for (const u of [...urls.values()].sort((a, b) => byStr(a.href, b.href))) {
    tally.assets++;
    const servedPath = u.pathname;
    if (u.origin !== portal.origin) {
      tally.unobserved++;
      records.push(assetRecord(servedPath, staticDigest, {
        unknowns: ['asset bytes not fully observed (cross-origin asset: outside the declared network effects, not fetched)'],
        coverage: 'none',
      }));
      continue;
    }
    let asset = await get(u.href, ASSET_CAP_BYTES);
    // A cache-busting query some servers 404 on: fall back to the bare path once.
    if (asset.status !== 200 && !asset.error && u.search) asset = await get(u.origin + u.pathname, ASSET_CAP_BYTES);
    if (asset.status !== 200 || asset.error || asset.partial) {
      tally.unobserved++;
      const why = asset.error ?? (asset.partial ? 'over size cap' : `status ${asset.status}`);
      records.push(assetRecord(servedPath, staticDigest, {
        unknowns: [`asset bytes not fully observed (${why})`],
        coverage: 'none',
      }));
      continue;
    }
    const digest = sha256hex(asset.body);
    const base = path.posix.basename(servedPath);
    const repo = byBase.get(base);
    if (!repo) {
      tally.unlisted++;
      records.push(assetRecord(servedPath, digest, {
        observations: [`served ${base} (${asset.body.length} bytes, sha256 ${digest})`],
        inferences: ['served asset has no counterpart in the repo portal inventory'],
        coverage: 'full',
      }));
    } else if (repo.digest === digest) {
      tally.matched++;
      records.push(assetRecord(servedPath, digest, {
        observations: [`served asset digest equals repo digest for ${base} (sha256 ${digest})`],
        coverage: 'full',
      }));
    } else {
      tally.mismatched++;
      records.push(assetRecord(servedPath, digest, {
        observations: [`served digest for ${base}: sha256 ${digest}`, `repo digest for ${repo.path}: sha256 ${repo.digest}`],
        inferences: ['served digest differs from the repo file at this HEAD: deploy transform (build-id substitution at publish) or drift'],
        coverage: 'full',
      }));
    }
  }
  return { records, tally };
}

export async function reconcile({
  root,
  baseUrl = null,
  portalUrl = null,
  proxy = null,
  budgetMs = 60000,
  probeTimeoutMs = 5000,
  probeFn = probeRoute,
  fetchFn = (url, o = {}) => getRaw(url, { proxy: o.proxy, timeoutMs: o.timeoutMs, capBytes: o.capBytes }),
}) {
  const targets = await collectStaticTargets({ root });
  const deadline = Date.now() + budgetMs;

  const routeRecords = [];
  let answered = 0;
  for (const route of targets.routes) {
    let probe;
    if (!baseUrl) probe = 'no-base';
    else if (Date.now() > deadline) probe = 'budget';
    else {
      probe = await probeFn({ baseUrl, route, timeoutMs: probeTimeoutMs, proxy });
      if (probe.status !== null) answered++;
    }
    routeRecords.push(routeRecord(route, probe, targets.staticDigest));
  }

  let portalRecords = [];
  let portalSummary = null;
  if (portalUrl) {
    const p = await reconcilePortal({
      portalUrl,
      portalFiles: targets.portalFiles,
      proxy,
      fetchFn,
      staticDigest: targets.staticDigest,
      timeoutMs: Math.max(probeTimeoutMs, 10000),
    });
    portalRecords = p.records;
    portalSummary = p.tally;
  }

  const candidates = targets.routes.length;
  const coverage = answered === 0 ? 'none' : answered === candidates ? 'full' : 'partial';
  const observations = [
    `${candidates} route candidates, ${answered} answered a GET probe`,
    portalSummary
      ? `portal: ${portalSummary.assets} script assets, ${portalSummary.matched} matched, ${portalSummary.mismatched} mismatched, ${portalSummary.unlisted} unlisted, ${portalSummary.unobserved} unobserved`
      : 'portal: not reconciled (no --portal-url)',
  ];
  const summaryRecord = evidence({
    operation: 'reconcile',
    target: 'runtime-reconciliation',
    digest: targets.staticDigest,
    observations,
    coverage,
    limitations: LIMITATIONS,
  });

  const origin = baseUrl ?? portalUrl;
  let target = { scheme: null, host_sha256_12: null };
  if (origin) {
    try {
      const u = new URL(origin);
      target = { scheme: u.protocol.replace(/:$/, ''), host_sha256_12: sha256hex(u.host).slice(0, 12) };
    } catch { /* leave the null target */ }
  }

  return {
    summary: {
      target,
      routes: { candidates, answered },
      portal: portalSummary,
      coverage,
      static_digest: targets.staticDigest,
    },
    records: [summaryRecord, ...routeRecords.sort(byTarget), ...portalRecords.sort(byTarget)],
  };
}

// ───────────────────────────── CLI ─────────────────────────────

const USAGE = `usage: node scripts/runtime-reconcile.mjs reconcile [flags]
flags:
  --root DIR  --base-url URL  --portal-url URL  --proxy URL  --out FILE  --json
  --budget-ms N (60000)  --probe-timeout-ms N (5000)  --limit N (50)  --offset N (0)
`;

const VALUE_FLAGS = {
  '--root': 'root', '--base-url': 'baseUrl', '--portal-url': 'portalUrl', '--proxy': 'proxy', '--out': 'out',
  '--budget-ms': 'budgetMs', '--probe-timeout-ms': 'probeTimeoutMs', '--limit': 'limit', '--offset': 'offset',
};
const NUMERIC = new Set(['budgetMs', 'probeTimeoutMs', 'limit', 'offset']);

class UsageError extends Error {}

function parseArgs(argv) {
  const flags = { limit: 50, offset: 0, json: false, root: REPO_ROOT };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { flags.json = true; continue; }
    if (a.startsWith('--')) {
      const key = VALUE_FLAGS[a];
      if (!key) throw new UsageError(`unknown flag: ${a}`);
      const v = argv[++i];
      if (v === undefined) throw new UsageError(`flag ${a} needs a value`);
      if (NUMERIC.has(key)) {
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0) throw new UsageError(`flag ${a} needs a non-negative number`);
        flags[key] = n;
      } else flags[key] = v;
      continue;
    }
    pos.push(a);
  }
  return { cmd: pos[0], args: pos.slice(1), flags };
}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs(argv);
    if (parsed.cmd !== 'reconcile') throw new UsageError(`unknown command: ${parsed.cmd ?? '(none)'}`);
    if (parsed.args.length !== 0) throw new UsageError('reconcile takes 0 argument(s)');
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    process.stderr.write(`${err.message}\n${USAGE}`);
    return 2;
  }
  const { flags } = parsed;
  let bundle;
  try {
    const opts = { root: flags.root, baseUrl: flags.baseUrl ?? null, portalUrl: flags.portalUrl ?? null, proxy: flags.proxy ?? null };
    if (flags.budgetMs != null) opts.budgetMs = flags.budgetMs;
    if (flags.probeTimeoutMs != null) opts.probeTimeoutMs = flags.probeTimeoutMs;
    bundle = await reconcile(opts);
  } catch (err) {
    process.stderr.write(`runtime-reconcile: ${err.message}\n`);
    return 1;
  }
  const total = bundle.records.length;
  bundle = {
    summary: bundle.summary,
    paging: { offset: flags.offset, limit: flags.limit, total },
    records: bundle.records.slice(flags.offset, flags.offset + flags.limit),
  };
  if (flags.out) {
    try {
      writeBundle(flags.out, bundle);
    } catch (err) {
      process.stderr.write(`runtime-reconcile: ${err.message}\n`);
      return 1;
    }
    process.stdout.write(`bundle written to ${flags.out} (coverage ${bundle.summary.coverage}, ${bundle.summary.routes.answered}/${bundle.summary.routes.candidates} routes answered)\n`);
    return 0;
  }
  if (flags.json) {
    process.stdout.write(JSON.stringify(bundle, null, 2) + '\n');
    return 0;
  }
  const s = bundle.summary;
  const lines = [
    `coverage: ${s.coverage}`,
    `routes: ${s.routes.candidates} candidates, ${s.routes.answered} answered`,
    `portal: ${s.portal ? `${s.portal.assets} assets, ${s.portal.matched} matched, ${s.portal.mismatched} mismatched, ${s.portal.unlisted} unlisted, ${s.portal.unobserved} unobserved` : 'not reconciled'}`,
    `records: ${bundle.records.length} of ${total} (offset ${flags.offset}, limit ${flags.limit})`,
  ];
  for (const r of bundle.records) lines.push(`${r.target}  ${r.coverage}`);
  process.stdout.write(lines.join('\n') + '\n');
  return 0;
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(SELF)) {
  process.exitCode = await main(process.argv.slice(2));
}
