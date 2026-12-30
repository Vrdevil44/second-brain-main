#!/usr/bin/env node
// window-pull — outward window backend (data-in only; spec outward-window-backend-spec-v1 rev.2).
// Pulls PUBLIC factual text for approved demands / unknown-zone / queued questions and stages it as
// RAW inbox items for the existing intake machinery. Nothing is written to knowledge pages.
//
// EGRESS MODULE: the source item (never the derived query) must pass assertEgressAllowed(..., 'public-web');
// the query is a strict capitalized-entity whitelist with a name blocklist; hosts are the pinned Tier-1
// allowlist from cross-verify.mjs or Tier-2 hosts with a `scope: window-pull:<host>` approval record.
import https from 'node:https';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ALLOWLIST_HOSTS, judgeScope } from './cross-verify.mjs';
import { assertEgressAllowed } from './classify.mjs';
import { readDemands } from './demands.mjs';
import { readQuestions } from './question-store.mjs';

export { ALLOWLIST_HOSTS };
export const RATE_GAP_MS = 2000;
export const MAX_FETCH_PER_RUN = 20;
export const CLAIMS_PER_PULL_CAP = 10;
export const FETCH_TIMEOUT_MS = 15000;
export const FETCH_MAX_BYTES = 500000;
export const WINDOW_PULL_UA = 'dream-brain-window-pull/1.0';

const DEDUPE_DAYS = 30;
const DAY_MS = 86400000;
const NAME_BLOCKLIST = ['owner-alias', 'private-contact']; // write-gate lexicon: names never leave
const ENTITY_TOKEN_RE = /^[A-Z][\w.'-]*$/;
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const defaultNow = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const logPath = (root) => join(root, '.brain', 'window-pulls.jsonl');
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------- query ----------
export function buildQuery(text) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return { ok: false, reason: 'empty query source' };
  for (const t of tokens) {
    if (!ENTITY_TOKEN_RE.test(t)) return { ok: false, reason: `non-entity token "${t}" (whitelist: capitalized entities only)` };
    if (NAME_BLOCKLIST.includes(t.toLowerCase().replace(/[^a-z]/g, ''))) return { ok: false, reason: 'name blocklist hit' };
  }
  const query = tokens.join(' ');
  if (judgeScope(query, 'general') !== 'publicly-known') return { ok: false, reason: 'query matches personal-scope pattern' };
  return { ok: true, query };
}

// ---------- queue ----------
function readBoundaryTags(root) {
  const p = join(root, '.brain', 'boundary-tags.jsonl');
  if (!existsSync(p)) return [];
  const rows = [];
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { const r = JSON.parse(l); if (r && typeof r === 'object') rows.push(r); } catch { /* defensive: skip bad line */ }
  }
  return rows;
}

export function buildQueue({ root }) {
  const queue = [];
  const demands = readDemands(root)
    .filter((d) => d.status === 'approved' || d.status === 'in-work')
    .sort((a, b) => byStr(a.created_at, b.created_at) || byStr(a.id, b.id));
  for (const d of demands) queue.push({ kind: 'demand', ref: d.id, text: d.statement, class: d.class });

  const questions = readQuestions(root);
  const queued = questions.filter((q) => q.state === 'queued');
  const queuedIds = new Set(queued.map((q) => q.id));
  const byId = new Map(questions.map((q) => [q.id, q]));
  const seen = new Set();
  const zones = readBoundaryTags(root)
    .filter((r) => r.tag === 'unknown-zone' && typeof r.qid === 'string' && !queuedIds.has(r.qid))
    .sort((a, b) => byStr(String(b.sampled_at), String(a.sampled_at)) || byStr(a.qid, b.qid));
  for (const z of zones) {
    if (seen.has(z.qid)) continue;
    seen.add(z.qid);
    const q = byId.get(z.qid);
    queue.push({ kind: 'unknown-zone', ref: z.qid, text: q ? q.question : null, class: q ? q.class : null });
  }

  queued.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) || byStr(a.created_at, b.created_at) || byStr(a.id, b.id));
  for (const q of queued) queue.push({ kind: 'question', ref: q.id, text: q.question, class: q.class });
  return queue;
}

// ---------- tiers ----------
function readTiers(root) {
  const p = join(root, 'config', 'window-tiers.json');
  if (!existsSync(p)) return {};
  try { const o = JSON.parse(readFileSync(p, 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

function hasApproval(root, host) {
  const p = join(root, 'core', 'approvals', 'session-log.md');
  if (!existsSync(p)) return false;
  const needle = `scope: window-pull:${host}`;
  return readFileSync(p, 'utf8').split('\n').some((l) => l.includes(needle));
}

// Tier-2 match wins; otherwise Tier-1 (pinned allowlist).
function resolveTarget(root, query) {
  for (const [host, cfg] of Object.entries(readTiers(root))) {
    if (cfg && cfg.tier === 2 && cfg.match && query.includes(cfg.match)) {
      return { tier: 2, host, url: `https://${host}/?q=${encodeURIComponent(query)}`, approved: hasApproval(root, host) };
    }
  }
  return { tier: 1, host: 'en.wikipedia.org', url: wikiUrl(query), approved: true };
}

const wikiUrl = (q) => `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=5&format=json`;

// ---------- fetch ----------
function defaultFetch(url, { headers, timeout, maxBytes }) {
  return new Promise((resolve, reject) => {
    const req = https.get(String(url), { timeout, headers }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > maxBytes) { req.destroy(new Error('response exceeds byte cap')); return; } chunks.push(c); });
      res.on('end', () => { const data = Buffer.concat(chunks).toString('utf8'); resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => data }); });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('fetch timeout')));
    req.on('error', reject);
  });
}

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function doFetch(fetchFn, url) {
  const res = await fetchFn(url, { headers: { 'user-agent': WINDOW_PULL_UA }, timeout: FETCH_TIMEOUT_MS, maxBytes: FETCH_MAX_BYTES });
  if (!res || res.ok === false) return { ok: false, reason: `http ${res && res.status ? res.status : 'error'}` };
  const text = String(await res.text()).slice(0, FETCH_MAX_BYTES);
  return { ok: true, text };
}

// ---------- reduce (never split raw API JSON) ----------
export function reduceClaims(bodyText) {
  const claims = [];
  const add = (...parts) => { const c = parts.map((p) => String(p ?? '').trim()).filter(Boolean).join(': '); if (c) claims.push(c); };
  let j;
  try { j = JSON.parse(bodyText); } catch { j = undefined; }
  if (Array.isArray(j) && Array.isArray(j[1])) {
    const [, titles, descs = [], urls = []] = j;
    titles.forEach((t, i) => add(t, descs[i], urls[i]));
  } else if (j && typeof j === 'object' && !Array.isArray(j)) {
    add(j.Heading, j.AbstractText, j.AbstractURL);
    for (const r of Array.isArray(j.RelatedTopics) ? j.RelatedTopics : []) if (r && r.Text) add(r.Text, r.FirstURL);
  } else if (j === undefined) {
    add(String(bodyText).replace(/\s+/g, ' ').slice(0, 1000));
  }
  return [...new Set(claims)].slice(0, CLAIMS_PER_PULL_CAP);
}

// ---------- log / dedupe ----------
function readLog(root) {
  const p = logPath(root);
  if (!existsSync(p)) return [];
  const rows = [];
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try { rows.push(JSON.parse(l)); } catch { /* skip torn line */ }
  }
  return rows;
}

function frontmatterOf(text) {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  const fm = {};
  if (m) for (const l of m[1].split('\n')) { const i = l.indexOf(':'); if (i > 0) fm[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return fm;
}

function stagedUrls(root) {
  const urls = new Set();
  for (const dir of ['inbox/raw', 'inbox/proposals']) {
    const d = join(root, dir);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (!f.endsWith('.md')) continue;
      try { const fm = frontmatterOf(readFileSync(join(d, f), 'utf8')); if (fm.source_url) urls.add(fm.source_url); } catch { /* unreadable → ignore */ }
    }
  }
  return urls;
}

// ---------- run ----------
export async function runWindowPull({ root, fetch, now, limit = 5, dryRun = false, force = false, sleep, onStep } = {}) {
  const clock = now instanceof Date ? now : defaultNow();
  const fetchFn = fetch || defaultFetch;
  const sleepFn = sleep || realSleep;
  const cap = Math.max(0, Math.min(Number.isFinite(limit) ? limit : 5, MAX_FETCH_PER_RUN));
  const counts = { queued: 0, pulled: 0, refused: 0, skipped: 0, deduped: 0, fetches: 0 };
  const plan = [];
  const recent = new Set();
  for (const r of readLog(root)) {
    if (r.outcome === 'pulled' && clock - new Date(r.ts) < DEDUPE_DAYS * DAY_MS) recent.add(r.itemRef);
  }
  const staged = stagedUrls(root);
  const queue = buildQueue({ root });
  counts.queued = queue.length;

  // Step stream: onStep sink, else (non-dry) .brain/window-steps.jsonl. A failing sink never breaks a pull.
  const emit = (fields) => {
    try {
      const row = { ts: clock.toISOString(), step: fields.step, itemRef: fields.itemRef ?? null, domain: fields.domain ?? null, detail: fields.detail ?? null };
      if (onStep) onStep(row);
      else if (!dryRun) { mkdirSync(join(root, '.brain'), { recursive: true }); appendFileSync(join(root, '.brain', 'window-steps.jsonl'), JSON.stringify(row) + '\n'); }
    } catch { /* sink failure is non-fatal */ }
  };
  emit({ step: 'open', detail: String(queue.length) });

  const record = (row) => {
    const full = { ts: clock.toISOString(), itemRef: row.itemRef, tier: row.tier ?? null, domain: row.domain ?? null, url: row.url ?? null, contentSha256: row.contentSha256 ?? null, bytes: row.bytes ?? 0, outcome: row.outcome, reason: row.reason ?? null, rawPath: row.rawPath ?? null };
    counts[row.outcome] += 1;
    plan.push({ itemRef: full.itemRef, outcome: full.outcome, reason: full.reason, url: full.url });
    emit({ step: 'done', itemRef: full.itemRef, domain: full.domain, detail: full.outcome });
    if (!dryRun) { mkdirSync(join(root, '.brain'), { recursive: true }); appendFileSync(logPath(root), JSON.stringify(full) + '\n'); }
  };

  for (const item of queue) {
    if (counts.fetches >= cap) break;
    if (!force && recent.has(item.ref)) { counts.deduped += 1; continue; }

    // gate the SOURCE ITEM, never the derived query
    if (item.text == null) { record({ itemRef: item.ref, outcome: 'skipped', reason: 'no source text to gate (fail-closed)' }); continue; }
    try {
      assertEgressAllowed({ id: item.ref, text: item.text, user_tag: item.class }, 'public-web');
    } catch (e) { record({ itemRef: item.ref, outcome: 'skipped', reason: `privacy gate: ${e.message}` }); continue; }

    const q = buildQuery(item.text);
    if (!q.ok) { record({ itemRef: item.ref, outcome: 'skipped', reason: `query refused: ${q.reason}` }); continue; }

    const target = resolveTarget(root, q.query);
    emit({ step: 'searching', itemRef: item.ref, domain: target.host, detail: q.query });
    if (target.tier === 2 && !target.approved) {
      record({ itemRef: item.ref, tier: 2, domain: target.host, url: target.url, outcome: 'refused', reason: `no approval record (scope: window-pull:${target.host})` });
      continue;
    }
    if (target.tier === 1 && !ALLOWLIST_HOSTS.includes(target.host)) {
      record({ itemRef: item.ref, tier: 1, domain: target.host, url: target.url, outcome: 'refused', reason: 'host not on pinned allowlist' });
      continue;
    }
    if (!force && staged.has(target.url)) { counts.deduped += 1; continue; }

    if (dryRun) { counts.fetches += 1; plan.push({ itemRef: item.ref, outcome: 'would-pull', url: target.url }); emit({ step: 'done', itemRef: item.ref, detail: 'would-pull' }); continue; }

    if (counts.fetches > 0) await sleepFn(RATE_GAP_MS);
    counts.fetches += 1;
    emit({ step: 'fetching', itemRef: item.ref, domain: target.host });
    let got;
    try { got = await doFetch(fetchFn, target.url); } catch (e) { got = { ok: false, reason: `fetch failed: ${e.message}` }; }
    const base = { itemRef: item.ref, tier: target.tier, domain: target.host, url: target.url };
    if (!got.ok) { record({ ...base, outcome: 'skipped', reason: got.reason }); continue; }
    const claims = reduceClaims(got.text);
    if (!claims.length) { record({ ...base, outcome: 'skipped', reason: 'empty result', bytes: Buffer.byteLength(got.text) }); continue; }

    emit({ step: 'claims', itemRef: item.ref, domain: target.host, detail: String(claims.length) });
    const body = claims.join('\n---\n');
    const contentSha256 = sha256(body);
    const stamp = clock.toISOString();
    const name = `window-${stamp.slice(0, 10).replace(/-/g, '')}-${item.ref}-${contentSha256.slice(0, 8)}.md`;
    const rel = join('inbox', 'raw', name);
    const fm = [`source: external:${target.host}`, 'window-pull: true', `pulled_at: ${stamp}`, 'x-verify-skip: true', `source_url: ${target.url}`, `item_ref: ${item.ref}`, `content_sha256: ${contentSha256}`];
    mkdirSync(join(root, 'inbox', 'raw'), { recursive: true });
    writeFileSync(join(root, rel), `---\n${fm.join('\n')}\n---\n${body}\n`);
    record({ ...base, outcome: 'pulled', contentSha256, bytes: Buffer.byteLength(got.text), rawPath: rel });
  }

  let outcome;
  if (counts.pulled > 0 || (dryRun && counts.fetches > 0)) outcome = dryRun ? 'dry-run' : 'pulled';
  else if (counts.refused > 0) outcome = 'refused-only';
  else if (counts.skipped > 0) outcome = 'skipped-only';
  else outcome = 'nothing-to-do';
  emit({ step: 'close', detail: outcome });
  return { ok: true, outcome, dryRun, counts, plan };
}

// ---------- activity (derived from the log at read time; the UI contract) ----------
export function windowActivity({ root }) {
  return readLog(root).map((r) => ({ ts: r.ts, itemRef: r.itemRef, tier: r.tier, domain: r.domain, url: r.url, outcome: r.outcome, reason: r.reason, bytes: r.bytes, contentSha256: r.contentSha256, rawPath: r.rawPath }));
}
