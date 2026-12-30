#!/usr/bin/env node
// cross-verify — Phase 6E (AUTOX): auto cross-verification, "google it" style.
// His directive 2026-10-16: when a fact arrives, the brain saves it AND judges
// personal-context vs publicly-known; public info gets auto cross-verified from
// the internet (minimalist) instead of staying merely contextual.
//
// EGRESS MODULE — outbound HTTPS ONLY through fetchAllowed() to the pinned
// host allowlist below. The classifier (classify.mjs) is the SOLE outbound
// authority: only classification 'general' can become publicly-known, and a
// subordinate heuristic may only DOWNGRADE to personal-context, never authorize.
// E2 HOLDS: verification is EVIDENCE, never entry permission. Corroboration never
// bypasses the validation gate; this module never writes core/ and never flips
// a proposal to validated. Frontmatter writes are guarded to exactly 4 fields.
// $0 API, $0 outbound services (free endpoints, no keys).
//
// Write allowlist: proposal frontmatter (4 fields only) +
// .brain/cross-verify-ledger.jsonl (append-only) + .brain/cross-verify-cache.jsonl.
import { readFileSync, writeFileSync, appendFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import https from 'node:https';

// ---------- constants ----------
export const ALLOWLIST_HOSTS = ['en.wikipedia.org', 'api.duckduckgo.com'];
const FM_ALLOWED = new Set(['x-verified', 'x-verify-src', 'x-verify-ts', 'x-verify-conflict']);
const RATE_GAP_MS = 2000;
const MAX_CLAIMS_PER_RUN = 10;
const MAX_FETCH_PER_RUN = 20;
const CACHE_WINDOW_MS = 30 * 24 * 3600 * 1000;
const STALE_WARN_HOURS = 48;
const TRUNCATE_AT = 200;

// ---------- small utils ----------
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
const stripHtml = (s) => String(s || '').replace(/<[^>]*>/g, '');

function parseFM(text) {
  const m = String(text).match(/^---\n([\s\S]*?)\n---/);
  if (!m) return { fm: {}, body: String(text), has: false };
  const fm = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { fm, body: String(text).slice(m[0].length), has: true };
}

function writeFMFile(path, fm, body) {
  const lines = Object.entries(fm).map(([k, v]) => `${k}: ${v}`);
  const sep = body.startsWith('\n') ? '' : '\n';
  writeFileSync(path, `---\n${lines.join('\n')}\n---${sep}${body}`);
}

// ---------- scope judgment: fail-closed, classifier is the SOLE authority ----------
// judgeScope(factText, classification) -> 'publicly-known' | 'personal-context'
// 'publicly-known' IFF classification === 'general' AND the downgrade heuristic
// does NOT fire. The heuristic may ONLY downgrade, NEVER authorize.
const DOWNGRADE_RES = [
  /\bi\s+(think|feel|heard|believe|recall|remember)\b/i,
  /\bmy\s+(mother|father|dad|mom|mummy|wife|girlfriend|husband|brother|sister|son|daughter|parent|parents|family)\b/i,
  /\bmy\s+(salary|savings|health|diagnosis|income|pay)\b/i,
  /\b(i|my|mine|me)\b/i,
];
export function judgeScope(factText, classification) {
  if (classification !== 'general') return 'personal-context';
  const t = String(factText || '');
  for (const re of DOWNGRADE_RES) if (re.test(t)) return 'personal-context';
  return 'publicly-known';
}

// ---------- claim extraction: fail-closed ----------
const ENTITY = "[A-Z][\\w.'-]*(?:\\s+[A-Z][\\w.'-]*)*";
function parseClaimText(clause) {
  const t = String(clause || '').trim();
  let m = t.match(new RegExp(`^(${ENTITY})\\s+(launched|released)\\s+(.+)$`, 'i'));
  if (m) return { entity: m[1], verb: m[2].toLowerCase(), object: m[3].trim(), year: (/(\d{4})/.exec(m[3]) || [])[1] || null, role: null };
  m = t.match(new RegExp(`^(${ENTITY})\\s+was\\s+(born|founded)\\s+in\\s+(.+)$`, 'i'));
  if (m) return { entity: m[1], verb: m[2].toLowerCase(), object: m[3].trim(), year: (/(\d{4})/.exec(m[3]) || [])[1] || null, role: null };
  m = t.match(new RegExp(`^(${ENTITY})\\s+is\\s+the\\s+(.+?)\\s+of\\s+(.+)$`, 'i'));
  if (m) return { entity: m[1], verb: 'role', role: m[2].trim(), object: m[3].trim(), year: null };
  return null;
}
const CLAUSE_SPLIT = /;|\s+and\s+|\s+but\s+|\s+while\s+|\s+whereas\s+/i;

export function extractClaim(factText) {
  let t = String(factText || '').trim().replace(/\s+/g, ' ');
  if (!t) return { refused: true, reason: 'ambiguous' };
  if (t.length > TRUNCATE_AT) {
    const head = t.slice(0, TRUNCATE_AT);
    const bi = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '));
    if (bi < 0) return { refused: true, reason: 'ambiguous' };
    t = head.slice(0, bi + 1).trim();
  }
  const clauses = t.split(CLAUSE_SPLIT).map((c) => c.trim()).filter(Boolean);
  const parsed = clauses.map((c) => ({ clause: c, parts: parseClaimText(c) }));
  const good = parsed.filter((p) => p.parts);
  if (good.length === 0) return { refused: true, reason: 'ambiguous' };
  if (good.length > 1 || clauses.length > 1) return { refused: true, reason: 'multi-clause' };
  return { claim: good[0].clause };
}

// ---------- normalization ----------
export function normalizeValue(v) {
  let s = String(v ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
  let prev;
  do { prev = s; s = s.replace(/(\d),(\d)/g, '$1$2'); } while (s !== prev);
  s = s.replace(/[^a-z0-9.\s]/g, '').replace(/\s+/g, ' ').trim();
  return s;
}

// ---------- network gate: the ONLY outbound path ----------
export async function fetchAllowed(url, { fetch, onRefusal } = {}) {
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { /* malformed -> refused below */ }
  if (!ALLOWLIST_HOSTS.includes(host)) {
    if (typeof onRefusal === 'function') {
      try { onRefusal({ ts: new Date().toISOString(), host, url: String(url) }); } catch { /* logging must not break the gate */ }
    }
    return { refused: true, host };
  }
  return fetch(url);
}

function defaultFetch(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(String(url), { timeout: 15000, headers: { 'user-agent': 'dream-brain-cross-verify/1.0' } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; if (data.length > 500000) req.destroy(); });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, text: async () => data }));
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('fetch timeout')); });
    req.on('error', reject);
  });
}

const wikiUrl = (entity) => `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(entity)}&format=json&srlimit=5`;
const ddgUrl = (entity) => `https://api.duckduckgo.com/?q=${encodeURIComponent(entity)}&format=json&no_html=1&skip_disambig=1`;

function normalizeResults(host, bodyText) {
  let data;
  try { data = JSON.parse(String(bodyText)); } catch { return []; }
  const out = [];
  if (Array.isArray(data)) {
    for (const r of data) out.push({ title: String(r.title || ''), text: String(r.text || '') });
  } else if (data && typeof data === 'object') {
    const s = data.query && data.query.search;
    if (Array.isArray(s)) for (const r of s) out.push({ title: String(r.title || ''), text: stripHtml(r.snippet || '') });
    if (Array.isArray(data.Results)) for (const r of data.Results) out.push({ title: '', text: String(r.Text || '') });
    if (data.AbstractText) out.push({ title: '', text: String(data.AbstractText) });
  }
  return out.map((r) => ({ ...r, host }));
}

const VERB_STEMS = { launched: 'launch', released: 'releas', born: 'born', founded: 'found' };

function candidatesFor(host, results, parts) {
  const cands = [];
  const entLow = parts.entity.toLowerCase();
  for (const r of results) {
    if (/\(disambiguation\)/i.test(r.title || '')) continue;
    if (/^\s*(category|list of)\b/i.test(r.title || '')) continue;
    const sentences = String(r.text || '').split(/(?<=[.!?])\s+/);
    for (const sent of sentences) {
      const low = sent.toLowerCase();
      if (!low.includes(entLow)) continue;
      let value = null;
      if (parts.verb === 'role') {
        if (!low.includes(parts.role.toLowerCase())) continue;
        const m = sent.match(/is\s+the\s+(.+?)\s+of/i);
        if (!m) continue;
        value = m[1];
      } else {
        const stem = VERB_STEMS[parts.verb];
        if (!stem || !low.includes(stem)) continue;
        if (parts.year) {
          const m = sent.match(/(\d{4})/);
          if (!m) continue;
          value = m[1];
        } else {
          value = parts.object;
        }
      }
      cands.push({ host, value: normalizeValue(value) });
    }
  }
  return cands;
}

// ---------- verification: minimalist "google it" ----------
export async function verifyClaim(claim, env = {}) {
  const fetch = env.fetch || defaultFetch;
  const hostDelay = env.hostDelay;
  const now = env.now || Date.now;
  const rateState = env.rateState || {};
  const fetchBudget = env.fetchBudget || { used: 0, max: MAX_FETCH_PER_RUN };
  const onRefusal = env.onRefusal;
  const noteArr = [];
  const note = (s) => noteArr.push(s);

  const ex = extractClaim(claim);
  if (ex.refused) return { verdict: 'unknown', sources: [], notes: `extract-refused:${ex.reason}` };
  const parts = parseClaimText(ex.claim);
  if (!parts) return { verdict: 'unknown', sources: [], notes: 'extract-refused:ambiguous' };
  const claimVal = normalizeValue(parts.year || parts.role || parts.object || '');

  const urls = { 'en.wikipedia.org': wikiUrl(parts.entity), 'api.duckduckgo.com': ddgUrl(parts.entity) };
  const perHost = [];
  for (const host of ALLOWLIST_HOSTS) {
    if (fetchBudget.used >= fetchBudget.max) { note('budget-hit'); break; }
    const t = now();
    const last = rateState[host];
    const wait = last == null ? 0 : Math.max(0, RATE_GAP_MS - (t - last));
    if (wait > 0 && typeof hostDelay === 'function') await hostDelay(host, wait);
    rateState[host] = now();
    let resp;
    try {
      resp = await fetchAllowed(urls[host], { fetch, onRefusal });
      fetchBudget.used++;
    } catch (e) { note(`source-unavailable:${host}`); continue; }
    if (resp && resp.refused) { note(`host-refused:${resp.host}`); continue; }
    let body = '';
    try { body = typeof resp.text === 'function' ? await resp.text() : String(resp); }
    catch (e) { note(`source-unavailable:${host}`); continue; }
    if (!resp.ok) { note(`source-unavailable:${host}`); continue; }
    perHost.push({ host, results: normalizeResults(host, body) });
  }

  const cands = [];
  for (const { host, results } of perHost) cands.push(...candidatesFor(host, results, parts));

  const contra = cands.filter((c) => c.value && c.value !== claimVal);
  if (contra.length > 0) {
    const hosts = [...new Set(contra.map((c) => c.host))];
    return { verdict: 'contradicted', sources: hosts, notes: noteArr.concat([`conflict:${parts.verb}:${claimVal}-vs-${contra[0].value}`]).join('; ') };
  }
  const agreeHosts = [...new Set(cands.filter((c) => c.value && c.value === claimVal).map((c) => c.host))];
  if (agreeHosts.length >= 2) return { verdict: 'corroborated', sources: agreeHosts, notes: noteArr.join('; ') };
  if (agreeHosts.length === 1) note(`single-source:${agreeHosts[0]}`);
  return { verdict: 'unknown', sources: agreeHosts, notes: noteArr.join('; ') };
}

// ---------- frontmatter write guard: EXACTLY these four fields ----------
export function assertFrontmatterAllowed(fields) {
  for (const k of Object.keys(fields || {})) {
    if (!FM_ALLOWED.has(k)) throw new Error(`cross-verify: frontmatter field not allowed: ${k}`);
  }
}

// ---------- cache (30-day dedupe window) ----------
function readCache(cachePath) {
  const map = new Map();
  let raw = '';
  try { raw = readFileSync(cachePath, 'utf8'); } catch { return map; }
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const e = JSON.parse(s);
      const h = e.hash || sha256(e.claim || '');
      map.set(h, e);
    } catch { /* skip malformed lines */ }
  }
  return map;
}
function appendCache(cachePath, entry) {
  appendFileSync(cachePath, JSON.stringify(entry) + '\n');
}
const cacheFresh = (ts, nowMs) => {
  const t = Date.parse(ts);
  return !isNaN(t) && nowMs - t <= CACHE_WINDOW_MS;
};

export function pruneCache(root, env = {}) {
  const NOW = env.NOW || new Date().toISOString();
  const nowMs = Date.parse(NOW);
  const cachePath = join(root, '.brain', 'cross-verify-cache.jsonl');
  let raw = '';
  try { raw = readFileSync(cachePath, 'utf8'); } catch { return { removed: 0 }; }
  const keep = [];
  let removed = 0;
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const e = JSON.parse(s);
      if (cacheFresh(e.ts, nowMs)) keep.push(s);
      else removed++;
    } catch { removed++; }
  }
  writeFileSync(cachePath, keep.length ? keep.join('\n') + '\n' : '');
  return { removed };
}

// ---------- main run over inbox proposals ----------
export async function processProposals(root, env = {}) {
  const NOW = env.NOW || new Date().toISOString();
  const now = env.now || Date.now;
  const limit = env.limit ?? MAX_CLAIMS_PER_RUN;
  const propDir = join(root, 'inbox', 'proposals');
  const brainDir = join(root, '.brain');
  mkdirSync(brainDir, { recursive: true });
  const ledgerPath = join(brainDir, 'cross-verify-ledger.jsonl');
  const cachePath = join(brainDir, 'cross-verify-cache.jsonl');
  const log = (entry) => appendFileSync(ledgerPath, JSON.stringify({ ts: NOW, ...entry }) + '\n');
  const onRefusal = (evt) => log({ kind: 'refusal', host: evt.host, url: evt.url });

  let files = [];
  try { files = readdirSync(propDir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort(); } catch { /* no proposals dir */ }
  const items = [];
  for (const f of files) {
    const p = join(propDir, f);
    let text;
    try { text = readFileSync(p, 'utf8'); } catch { continue; }
    const { fm, body } = parseFM(text);
    const classification = fm.classification || fm.class || 'personal';
    const scope = fm.scope || judgeScope(body, classification);
    if (scope !== 'publicly-known') { log({ kind: 'scope-skip', file: f, scope }); continue; }
    const lines = body.split('\n').map((s) => s.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const factText = lines.join(' ');
    const ex = extractClaim(factText);
    if (ex.refused) { log({ kind: 'extract-refused', file: f, reason: ex.reason }); continue; }
    const h = sha256(ex.claim);
    if (fm['x-verified'] && env.forceRefresh !== h) continue; // already verified
    items.push({ file: f, path: p, fm, body, claim: ex.claim, hash: h });
  }
  items.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));

  const cache = readCache(cachePath);
  const rateState = {};
  const fetchBudget = { used: 0, max: MAX_FETCH_PER_RUN };
  let processed = 0, determined = 0;
  const claimsOut = [];
  for (const it of items.slice(0, limit)) {
    if (fetchBudget.used >= fetchBudget.max) break;
    processed++;
    let verdict, sources, notes;
    const hit = cache.get(it.hash);
    if (hit && cacheFresh(hit.ts, Date.parse(NOW)) && env.forceRefresh !== it.hash) {
      verdict = hit.verdict; sources = hit.sources; notes = (hit.notes ? hit.notes + '; ' : '') + 'cache-hit';
    } else {
      const r = await verifyClaim(it.claim, {
        fetch: env.fetch || defaultFetch, hostDelay: env.hostDelay, now,
        rateState, fetchBudget, onRefusal,
      });
      verdict = r.verdict; sources = r.sources; notes = r.notes;
      appendCache(cachePath, { hash: it.hash, claim: it.claim, verdict, sources, notes, ts: NOW });
      cache.set(it.hash, { hash: it.hash, claim: it.claim, verdict, sources, notes, ts: NOW });
    }
    if (verdict !== 'unknown') determined++;
    const fields = {
      'x-verified': verdict,
      'x-verify-src': (sources || []).join(','),
      'x-verify-ts': NOW,
    };
    if (verdict === 'contradicted') fields['x-verify-conflict'] = 'true';
    assertFrontmatterAllowed(fields);
    writeFMFile(it.path, { ...it.fm, ...fields }, it.body);
    log({ kind: 'verify', file: it.file, claim: it.claim, verdict, sources, notes });
    claimsOut.push({ file: it.file, claim: it.claim, verdict, sources });
  }
  return { processed, verified: determined, ledgerPath, cachePath, claims: claimsOut, ts: NOW };
}

// ---------- CP1 sub-check: stale publicly-known proposals (bounded WARNs, never FAIL) ----------
export function checkStalePublicProposals(root, env = {}) {
  const NOW = env.NOW || new Date().toISOString();
  const nowMs = Date.parse(NOW);
  const propDir = join(root, 'inbox', 'proposals');
  let files = [];
  try { files = readdirSync(propDir).filter((f) => f.endsWith('.md') && f !== 'README.md'); } catch { return []; }
  const out = [];
  for (const f of files) {
    const p = join(propDir, f);
    let text;
    try { text = readFileSync(p, 'utf8'); } catch { continue; }
    const { fm, body } = parseFM(text);
    const classification = fm.classification || fm.class || 'personal';
    const scope = fm.scope || judgeScope(body, classification);
    if (scope !== 'publicly-known') continue;
    if (fm['x-verified']) continue;
    let mt;
    try { mt = statSync(p).mtimeMs; } catch { continue; }
    const ageHours = (nowMs - mt) / 3600000;
    if (ageHours <= STALE_WARN_HOURS) continue;
    const retries = parseInt(fm['retry-count'] || '0', 10) || 0;
    if (retries >= 3) continue;
    out.push({ file: f, ageHours: Math.round(ageHours * 10) / 10, retries });
  }
  return out;
}

// ---------- CLI ----------
export function parseArgs(argv) {
  const a = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--prune') a.prune = true;
    else if (t === '--limit') {
      const v = parseInt(argv[++i], 10);
      if (!Number.isInteger(v) || v <= 0) return { error: '--limit needs a positive integer' };
      a.limit = v;
    } else if (t === '--force-refresh') {
      const v = argv[++i];
      if (!v) return { error: '--force-refresh needs a claim hash' };
      a.forceRefresh = v;
    } else return { error: `unknown flag: ${t}` };
  }
  return a;
}

export function renderText(report) {
  const lines = [`cross-verify ${report.ts || ''}: processed ${report.processed}, determined ${report.verified}`];
  for (const c of report.claims || []) {
    lines.push(`  [${c.verdict}] ${c.file}: ${c.claim} (${(c.sources || []).join(',')})`);
  }
  if (report.stale && report.stale.length) {
    lines.push(`stale publicly-known proposals (>${STALE_WARN_HOURS}h, no x-verified):`);
    for (const s of report.stale) lines.push(`  WARN ${s.file}: ${s.ageHours}h old, retries ${s.retries}`);
  }
  return lines.join('\n');
}

export function renderJson(report) {
  return JSON.stringify(report, null, 2);
}
