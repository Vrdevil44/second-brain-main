// self-growth-research — S2 research step + answering chain (design §A3–A7,
// ◆3/5/8/9/10/11/15). DRY MODE ONLY in the paths exercised here: no live
// fire, no network — all fetches go through the injected fetchFn (offline
// replay); the real fetch path is never called.
//
// The research step reuses window-pull as-is (Tier-1 first, Tier-2 only with
// its existing approval record, raw staging under inbox/raw with window-pull
// frontmatter, .brain/window-pulls.jsonl logging) and the S1 question store
// (pick counts, park transitions, core filing for children, depth sidecar).
// Landing is the post-gate application: it takes claims carrying
// gatePassed: true and applies the ◆8 corroboration gate + reuse-first
// append to the EXISTING node page; it is not a bypass of the intake/write
// gate. Births are SHADOW-ONLY: filed as BIRTH PROPOSAL demands, logged,
// never auto-approved.
//
// Pinned judgment calls (test header): (1) researchStep records an 'empty'
// research outcome itself when a live pull yields zero claims; 'unresolved'
// is recorded by the driver via recordResearchOutcome. (2) landResearchClaims
// is the post-gate landing application — gatePassed claims + corroboration
// gate + reuse-first append.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { readQuestions, writeQuestions, validateQuestion, fileCoreQuestion, parkQuestion, markAwaitingLanding, normalizeQuestionKey, withQuestionsLock } from './question-store.mjs';
import { triageQuestion } from './self-growth-triage.mjs';
import { reduceClaims, RATE_GAP_MS } from './window-pull.mjs';
import { ALLOWLIST_HOSTS } from './cross-verify.mjs';
import { readLearnBudget, researchPickCap } from './learn-budget.mjs';
import { isBrakeTripped } from './self-growth-brake.mjs';
import { addDemand } from './demands.mjs';

// ---------- constants (design §A3–A7) ----------
export const RESEARCH_PICK_CAP = 5;
export const WEEKLY_PULL_CEILING_RUNS = 5;
export const PULL_RUN_GAP_MS = 30 * 60 * 1000;
export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const DEPTH_CAP = 2;
export const CHILD_CAP_PER_CYCLE = 5;
export const EMPTY_RESEARCH_PARK_AFTER = 2;
export const REAL_PICK_PARK_AFTER = 3;
export const PARKED_TTL_DAYS = 90;
export const BIRTH_LINEAGE_THRESHOLD = 3;
export const BIRTH_ORPHAN_THRESHOLD = 5;
export const BIRTH_MIN_SOURCES = 2;
export const LIVE_ENABLE_CRITERIA = {
  firstLiveRuns: 1,
  fetchCap: 5,
  ownerNotified: true,
  ownerCanWatch: true,
  reviewBeforeStanding: true,
  standingEnablement: false,
};

// ---------- small helpers ----------
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const nowIso = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date()).toISOString();
const nowDay = () => nowIso().slice(0, 10);
// Lowercased, punctuation-stripped, whitespace-collapsed (the S1 dedupe key
// normalization, shared so pick/reuse/landing all compare the same way).
const normText = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };

// Sidecar JSON maps (.brain/, tmp-file + rename like the S1 sidecars).
// A missing or unparseable sidecar reads as empty — these are counters, not
// the question store itself; a corrupt counter never blocks a read.
function readJsonMap(path) {
  if (!existsSync(path)) return {};
  try { const o = JSON.parse(readFileSync(path, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; }
}
function writeJsonMap(path, obj) {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  renameSync(tmp, path);
}

function hostOfClaim(c) {
  if (typeof c?.host === 'string' && c.host.trim()) return c.host.trim().toLowerCase();
  if (typeof c?.sourceUrl === 'string' && c.sourceUrl.trim()) {
    try { return new URL(c.sourceUrl.trim()).hostname.toLowerCase(); } catch { return null; }
  }
  return null;
}

// ---------- switches (A4/◆11) ----------
// The owner's 2026-10-22 switch is the file .brain/window-pull-enabled;
// absent = OFF.
export function isWindowEnabled(root) {
  return existsSync(join(root, '.brain', 'window-pull-enabled'));
}

// The consolidate.mjs gate convention: BRAIN_WRITES unset/'1' = writes ok,
// '0' = blocked.
export function writesEnabled(env = process.env) {
  return env?.BRAIN_WRITES !== '0';
}

// ---------- pick (A3/◆9) ----------
const dedupeKeysPath = (root) => join(root, '.brain', 'question-dedupe-keys.json');
const pickCountsPath = (root) => join(root, '.brain', 'question-pick-counts.json');

// The entity a question was filed with, from the S1 filing sidecar
// (.brain/question-dedupe-keys.json holds the normalized entity key when the
// question was filed with one). The sidecar key is normalized (lowercased),
// so the original case is restored from the question text when the entity
// appears there; a question filed without an entity yields null.
function pickEntity(root, row) {
  const keys = readJsonMap(dedupeKeysPath(root));
  const key = keys[row.id];
  if (typeof key !== 'string' || !key) return null;
  if (key === normalizeQuestionKey(row.question)) return null; // filed without an entity
  const q = String(row.question ?? '');
  const idx = q.toLowerCase().indexOf(key.toLowerCase());
  if (idx >= 0) return q.slice(idx, idx + key.length);
  return key;
}

export function readPickCounts(root) {
  return readJsonMap(pickCountsPath(root));
}

// The default pick cap (S3.2/◆16): when `cap` is NOT passed explicitly, it
// comes from the learn-budget state file when present (questions alloc ->
// researchPickCap), else RESEARCH_PICK_CAP (5). At the new allocation
// (questions 15) the derived cap is 5 — no behaviour change.
function defaultPickCap(root) {
  const alloc = readLearnBudget(root);
  if (alloc && typeof alloc.questions === 'number') return researchPickCap(alloc.questions);
  return RESEARCH_PICK_CAP;
}

// Picks queued, asked_to 'self' questions only, ordered priority (high,
// normal, low) then age (oldest created_at first), at most cap (default
// from the learn budget, else RESEARCH_PICK_CAP). Dry picks are FREE and
// WEIGHTLESS (◆9): they do not increment pick_count, do not draw budget,
// and can never park a question.
// A real pick increments the persisted pick count for that question.
// Picking never changes a row (no state/history write) — counts live in the
// .brain/question-pick-counts.json sidecar.
// While the auto-brake is tripped (◆19) picking HALTS: zero picks, even in
// dry mode, even with an explicit cap — a read-only check of the brake
// state file, no new coupling.
export function pickResearchQuestions({ root, cap, dryRun }) {
  const counts = readPickCounts(root);
  if (isBrakeTripped(root)) return { ok: true, picks: [], pickCounts: { ...counts } };
  const limit = cap ?? defaultPickCap(root);
  const rows = readQuestions(root)
    .filter((r) => r.state === 'queued' && r.asked_to === 'self')
    .sort((a, b) => (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9)
      || (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const picked = rows.slice(0, Math.max(0, limit));
  if (dryRun !== true) {
    for (const p of picked) counts[p.id] = (counts[p.id] ?? 0) + 1;
    writeJsonMap(pickCountsPath(root), counts);
  }
  const picks = picked.map((r) => ({
    id: r.id, question: r.question, priority: r.priority,
    entity: pickEntity(root, r), pickCount: counts[r.id] ?? 0,
  }));
  return { ok: true, picks, pickCounts: { ...counts } };
}

// ---------- tiers (mirrors window-pull.mjs resolveTarget/hasApproval) ----------
function readTiers(root) {
  const p = join(root, 'config', 'window-tiers.json');
  if (!existsSync(p)) return {};
  try { const o = JSON.parse(readFileSync(p, 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

function hasApproval(root, host) {
  const p = join(root, 'core', 'approvals', 'session-log.md');
  if (!existsSync(p)) return false;
  return readFileSync(p, 'utf8').split('\n').some((l) => l.includes(`scope: window-pull:${host}`));
}

const wikiUrl = (q) => `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=5&format=json`;

// Tier-2 match wins; otherwise Tier-1 (pinned allowlist host).
function resolveTarget(root, query) {
  for (const [host, cfg] of Object.entries(readTiers(root))) {
    if (cfg && cfg.tier === 2 && cfg.match && query.includes(cfg.match)) {
      return { tier: 2, host, url: `https://${host}/?q=${encodeURIComponent(query)}`, approved: hasApproval(root, host) };
    }
  }
  return { tier: 1, host: 'en.wikipedia.org', url: wikiUrl(query), approved: true };
}

async function doFetch(fetchFn, url) {
  const res = await fetchFn(url, { headers: { 'user-agent': 'dream-brain-window-pull/1.0' }, timeout: 15000, maxBytes: 500000 });
  if (!res || res.ok === false) return { ok: false, reason: `http ${res && res.status ? res.status : 'error'}` };
  const text = String(await res.text()).slice(0, 500000);
  return { ok: true, text };
}

// The window-pulls log row (window-pull.mjs shape): the audit trail for
// every pull attempt, refused or skipped included.
function appendPullLog(root, row) {
  const full = {
    ts: nowIso(), itemRef: row.itemRef, tier: row.tier ?? null, domain: row.domain ?? null,
    url: row.url ?? null, contentSha256: row.contentSha256 ?? null, bytes: row.bytes ?? 0,
    outcome: row.outcome, reason: row.reason ?? null, rawPath: row.rawPath ?? null,
  };
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, '.brain', 'window-pulls.jsonl'), JSON.stringify(full) + '\n');
}

// ---------- weekly pull ceiling (S3.3/◆11) ----------
// At most WEEKLY_PULL_CEILING_RUNS (5) standing runs per rolling 7 days,
// DERIVED from .brain/window-pulls.jsonl timestamps — no separate counter,
// no new state file. A "run" is derived by clustering pull-log rows by
// timestamp: rows whose ts falls within 30 minutes of the previous row
// belong to the same run; a gap > 30 min starts a new run. Refused/
// skipped-only rows still count as runs (they are pull attempts). Dry-run
// plans are NOT pulls and never appear in the log, so they never count.
function readPullLogRows(root) {
  const p = join(root, '.brain', 'window-pulls.jsonl');
  if (!existsSync(p)) return [];
  const out = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const r = JSON.parse(t);
      if (r && typeof r === 'object' && typeof r.ts === 'string') out.push(r);
    } catch { /* a malformed log line never blocks the ceiling check */ }
  }
  return out;
}

export function countWeeklyPullRuns(root) {
  const now = Date.parse(nowIso());
  const start = now - WEEK_MS;
  const ts = readPullLogRows(root)
    .map((r) => Date.parse(r.ts))
    .filter((t) => !Number.isNaN(t) && t >= start && t <= now)
    .sort((a, b) => a - b);
  let runs = 0;
  let prev = null;
  for (const t of ts) {
    if (prev === null || t - prev > PULL_RUN_GAP_MS) runs += 1;
    prev = t;
  }
  return runs;
}

// ---------- research step (A4/◆4/◆11) ----------
// picks are [{ id, query }] (query prebuilt by the caller via
// buildResearchQuery from self-growth-triage.mjs). fetchFn is injected
// (offline replay); its shape mirrors window-pull's defaultFetch.
// sleep is an injectable rate-gap (default the real 2 s gap).
export async function researchStep({ root, picks, fetchFn, dryRun, sleep }) {
  const sleepFn = typeof sleep === 'function' ? sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const list = Array.isArray(picks) ? picks : [];

  // Dry run (◆4): the plan is written ONLY under .brain/; zero fetches,
  // zero egress, budgetDraw 0, nothing staged, no question state changes.
  if (dryRun === true) {
    const plan = list.map((p) => ({ itemRef: p.id, query: p.query ?? null, outcome: 'would-pull', url: null }));
    const stamp = nowIso().replace(/[-:]/g, '').replace(/\..*$/, '');
    const planPath = `.brain/research-plan-${stamp}.json`;
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(join(root, planPath), JSON.stringify({
      mode: 'dry-run', generated_at: nowIso(),
      picks: list.map((p) => ({ id: p.id, query: p.query ?? null })), plan,
    }, null, 2) + '\n');
    return { ok: true, mode: 'dry-run', outcome: 'dry-run', reason: 'dry run: plan only, zero egress', fetches: 0, budgetDraw: 0, staged: [], plan, planPath };
  }

  // Switch OFF (◆11): zero egress, questions stay queued.
  if (!isWindowEnabled(root)) {
    return {
      ok: true, mode: 'off', outcome: 'off-skipped', reason: 'window switch is OFF; no egress',
      fetches: 0, budgetDraw: 0, staged: [],
      plan: list.map((p) => ({ itemRef: p.id, outcome: 'off-skipped', reason: 'window switch OFF' })),
      planPath: null,
    };
  }

  // BRAIN_WRITES=0 (◆11): blocks inbox/raw staging.
  if (!writesEnabled()) {
    return {
      ok: true, mode: 'live', outcome: 'writes-blocked', reason: 'BRAIN_WRITES=0 blocks inbox/raw staging',
      fetches: 0, budgetDraw: 0, staged: [], plan: [], planPath: null,
    };
  }

  // Weekly pull ceiling (S3.3/◆11): 5 standing runs per rolling 7 days,
  // derived from the pull log. At the ceiling the step refuses BEFORE any
  // fetch: zero egress, zero fetches, nothing staged, no question state
  // changes — even with the window switch ON and picks supplied.
  if (countWeeklyPullRuns(root) >= WEEKLY_PULL_CEILING_RUNS) {
    return {
      ok: true, mode: 'live', outcome: 'ceiling',
      reason: `weekly pull ceiling reached: ${WEEKLY_PULL_CEILING_RUNS} standing runs in the rolling 7 days`,
      fetches: 0, budgetDraw: 0, staged: [],
      plan: list.map((p) => ({ itemRef: p.id, outcome: 'ceiling', reason: 'weekly pull ceiling reached' })),
      planPath: null,
    };
  }

  const plan = [];
  const staged = [];
  const counts = { pulled: 0, refused: 0, skipped: 0 };
  let fetches = 0;
  let stoppedBySwitch = false;

  for (const pick of list) {
    // The switch is re-checked BEFORE EVERY fetch (◆11).
    if (!isWindowEnabled(root)) {
      stoppedBySwitch = true;
      plan.push({ itemRef: pick.id, outcome: 'switch-off', reason: 'window switch removed mid-run' });
      break;
    }
    const query = typeof pick?.query === 'string' ? pick.query : '';
    if (!query) {
      counts.skipped += 1;
      plan.push({ itemRef: pick.id, outcome: 'skipped', reason: 'no query built for this pick' });
      appendPullLog(root, { itemRef: pick.id, outcome: 'skipped', reason: 'no query built for this pick' });
      continue;
    }
    const target = resolveTarget(root, query);
    // Tier-2 only with its existing approval record; unapproved is refused,
    // never fetched.
    if (target.tier === 2 && !target.approved) {
      counts.refused += 1;
      const reason = `no approval record (scope: window-pull:${target.host})`;
      plan.push({ itemRef: pick.id, outcome: 'refused', reason, url: target.url });
      appendPullLog(root, { itemRef: pick.id, tier: 2, domain: target.host, url: target.url, outcome: 'refused', reason });
      continue;
    }
    if (fetches > 0) await sleepFn(RATE_GAP_MS);
    fetches += 1;
    let got;
    try { got = await doFetch(fetchFn, target.url); } catch (e) { got = { ok: false, reason: `fetch failed: ${e.message}` }; }
    const base = { itemRef: pick.id, tier: target.tier, domain: target.host, url: target.url };
    if (!got.ok) {
      counts.skipped += 1;
      plan.push({ itemRef: pick.id, outcome: 'skipped', reason: got.reason, url: target.url });
      appendPullLog(root, { ...base, outcome: 'skipped', reason: got.reason });
      continue;
    }
    const claims = reduceClaims(got.text);
    if (!claims.length) {
      // A pull that yields zero claims stages nothing, leaves the question
      // queued, and records an 'empty' research outcome for it (pinned
      // judgment call 1).
      counts.skipped += 1;
      plan.push({ itemRef: pick.id, outcome: 'skipped', reason: 'empty result', url: target.url });
      appendPullLog(root, { ...base, outcome: 'skipped', reason: 'empty result', bytes: Buffer.byteLength(got.text) });
      recordResearchOutcome({ root, questionId: pick.id, outcome: 'empty' });
      continue;
    }
    const body = claims.join('\n---\n');
    const contentSha256 = sha256(body);
    const stamp = nowIso();
    const name = `window-${stamp.slice(0, 10).replace(/-/g, '')}-${pick.id}-${contentSha256.slice(0, 8)}.md`;
    const rel = join('inbox', 'raw', name);
    const fm = [
      `source: external:${target.host}`, 'window-pull: true', `pulled_at: ${stamp}`,
      'x-verify-skip: true', `source_url: ${target.url}`, `item_ref: ${pick.id}`,
      `content_sha256: ${contentSha256}`,
    ];
    mkdirSync(join(root, 'inbox', 'raw'), { recursive: true });
    writeFileSync(join(root, rel), `---\n${fm.join('\n')}\n---\n${body}\n`);
    appendPullLog(root, { ...base, outcome: 'pulled', contentSha256, bytes: Buffer.byteLength(got.text), rawPath: rel });
    staged.push({ itemRef: pick.id, rawPath: rel });
    counts.pulled += 1;
    plan.push({ itemRef: pick.id, outcome: 'pulled', url: target.url, rawPath: rel });
    markAwaitingLanding({ root, id: pick.id });
  }

  let outcome;
  if (stoppedBySwitch) outcome = 'switch-off';
  else if (counts.pulled > 0) outcome = 'pulled';
  else if (counts.refused > 0) outcome = 'refused-only';
  else if (counts.skipped > 0) outcome = 'skipped-only';
  else outcome = 'nothing-to-do';
  return {
    ok: true, mode: 'live', outcome,
    reason: stoppedBySwitch ? 'window switch removed mid-run' : `${counts.pulled} pulled, ${counts.refused} refused, ${counts.skipped} skipped`,
    fetches, budgetDraw: 0, staged, plan, planPath: null,
  };
}

// ---------- corroboration (A5/◆8) ----------
// Pure, over claims [{ text, host?, sourceUrl?, tier? }]; host is taken from
// `host` or derived from sourceUrl. A claim text is corroborated iff the same
// normalized claim text comes from >= 2 DISTINCT hosts, or from ONE Tier-1
// authoritative host (the pinned Tier-1 allowlist: en.wikipedia.org +
// DuckDuckGo, as in window-pull/cross-verify). Two claims from the same host
// never corroborate; empty claims never corroborate. sources is the
// distinct-host list.
export function checkCorroboration(claims) {
  const list = Array.isArray(claims) ? claims : [];
  const groups = new Map(); // normalized text -> Set of hosts
  const allHosts = new Set();
  for (const c of list) {
    const text = normText(c?.text);
    if (!text) continue;
    const host = hostOfClaim(c);
    if (host) allHosts.add(host);
    if (!groups.has(text)) groups.set(text, new Set());
    if (host) groups.get(text).add(host);
  }
  let corroborated = false;
  let reason = 'empty claims never corroborate';
  for (const [, hosts] of groups) {
    if (hosts.size >= 2) {
      corroborated = true;
      reason = `corroborated by ${hosts.size} distinct hosts`;
      break;
    }
    if (hosts.size === 1 && ALLOWLIST_HOSTS.includes([...hosts][0])) {
      corroborated = true;
      reason = 'corroborated by one Tier-1 authoritative host';
      break;
    }
  }
  if (!corroborated && groups.size) reason = 'only one distinct host and no Tier-1 authoritative source';
  return { ok: true, corroborated, reason, sources: [...allHosts].sort() };
}

// ---------- landing (A5/◆3/◆8) ----------
// Mint the next fact id from .brain/next-id (never below the highest F-id
// already on any knowledge page — ids are never reused). Advances the
// counter past every id minted in this call.
function mintFactIds(root, count) {
  let max = 0;
  const counterPath = join(root, '.brain', 'next-id');
  if (existsSync(counterPath)) {
    const m = /^F-(\d+)\s*$/.exec(readFileSync(counterPath, 'utf8'));
    if (m) max = Math.max(max, Number(m[1]) - 1);
  }
  const kdir = join(root, 'knowledge');
  if (existsSync(kdir)) {
    for (const f of readdirSync(kdir)) {
      if (!f.endsWith('.md')) continue;
      let text;
      try { text = readFileSync(join(kdir, f), 'utf8'); } catch { continue; }
      for (const m of text.matchAll(/\[F-(\d+)\]/g)) max = Math.max(max, Number(m[1]));
    }
  }
  const ids = Array.from({ length: count }, (_, i) => `F-${String(max + 1 + i).padStart(4, '0')}`);
  if (count > 0) {
    mkdirSync(join(root, '.brain'), { recursive: true });
    writeFileSync(counterPath, `F-${String(max + 1 + count).padStart(4, '0')}\n`);
  }
  return ids;
}

const factLineFor = (factId, text, host, questionId) => {
  const day = nowDay();
  return `[${factId}] recorded:${day} valid:${day}..none status:active | ${text} | src:web-claim host:${host} ev:${questionId} "${text}"`;
};

// The post-gate landing application: claims carry gatePassed: true and are
// applied here with the ◆8 corroboration gate + reuse-first append to the
// EXISTING node page. Only gate-passed claims are considered; a claim
// without gatePassed: true is rejected with a gate reason. Each surviving
// claim (grouped by normalized text — one fact per distinct claim) must
// pass the corroboration gate or it is rejected with a corroboration reason.
// ok is false only for call-level failures (unknown question, question not
// in awaiting-landing, missing node page).
export function landResearchClaims({ root, questionId, claims, targetNodeId }) {
  const rows = readQuestions(root);
  const q = rows.find((r) => r.id === questionId);
  if (!q) return { ok: false, code: 'NOT_FOUND', reason: `no question ${questionId}`, landed: [], rejected: [] };
  if (q.state !== 'awaiting-landing') {
    return { ok: false, code: 'BAD_TRANSITION', reason: `${questionId} is ${q.state}; landing needs awaiting-landing`, landed: [], rejected: [] };
  }
  const pagePath = join(root, 'knowledge', `${targetNodeId}.md`);
  if (!existsSync(pagePath)) {
    return { ok: false, code: 'NOT_FOUND', reason: `no node page knowledge/${targetNodeId}.md`, landed: [], rejected: [] };
  }
  const landed = [];
  const rejected = [];
  const groups = new Map(); // normalized text -> { text, claims }
  for (const c of claims ?? []) {
    if (c?.gatePassed !== true) {
      rejected.push({ text: c?.text ?? '', host: hostOfClaim(c), reason: 'gate: claim did not pass the intake/write gate (gatePassed is not true)' });
      continue;
    }
    const key = normText(c?.text);
    if (!key) {
      rejected.push({ text: c?.text ?? '', host: hostOfClaim(c), reason: 'corroboration: empty claim text can never corroborate' });
      continue;
    }
    if (!groups.has(key)) groups.set(key, { text: String(c.text).trim(), claims: [] });
    groups.get(key).claims.push(c);
  }
  const survivors = [...groups.values()];
  const ids = mintFactIds(root, survivors.filter((g) => checkCorroboration(g.claims).corroborated).length);
  let n = 0;
  const lines = [];
  for (const g of survivors) {
    const chk = checkCorroboration(g.claims);
    if (!chk.corroborated) {
      rejected.push({ text: g.text, host: hostOfClaim(g.claims[0]), reason: `corroboration: ${chk.reason}` });
      continue;
    }
    const host = hostOfClaim(g.claims[0]) ?? 'unknown';
    const factId = ids[n++];
    lines.push(factLineFor(factId, g.text, host, questionId));
    landed.push({ factId, nodeId: targetNodeId, host, text: g.text });
  }
  if (lines.length) {
    let page = readFileSync(pagePath, 'utf8');
    if (page && !page.endsWith('\n')) page += '\n';
    writeFileSync(pagePath, page + lines.join('\n') + '\n');
  }
  return { ok: true, landed, rejected };
}

// ---------- answering (A6/◆10) ----------
function findFactLine(pagePath, factId) {
  if (!existsSync(pagePath)) return null;
  const esc = factId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^\\[${esc}\\]`);
  for (const line of readFileSync(pagePath, 'utf8').split('\n')) {
    if (re.test(line)) return line;
  }
  return null;
}

function factExistsElsewhere(root, factId, exceptNodeId) {
  const kdir = join(root, 'knowledge');
  if (!existsSync(kdir)) return false;
  const esc = factId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\[${esc}\\]`);
  for (const f of readdirSync(kdir)) {
    if (!f.endsWith('.md') || f === `${exceptNodeId}.md`) continue;
    try { if (re.test(readFileSync(join(kdir, f), 'utf8'))) return true; } catch { /* unreadable → ignore */ }
  }
  return false;
}

// The fact line's ev token(s): `ev:<token>` up to whitespace; comma-separated
// tokens are split.
function evTokensOfFactLine(line) {
  const m = /ev:([^\s"]+)/.exec(line);
  return m ? m[1].split(',').map((t) => t.trim()).filter(Boolean) : [];
}

// awaiting-landing -> answered ONLY when the fact line with factId on the
// target node's page carries the question id in its ev (◆10). A fact on
// another node is NOT an answer even when it shares the entity; a fact
// whose ev does not cite the question id is NOT an answer. On success the
// row is answered (answered_at set, ev gains the fact id, history entry
// 'answered') and the question's research outcome counts reset (resolved).
export function markAnsweredByLanding({ root, questionId, factId, targetNodeId }) {
  const rows = readQuestions(root);
  const i = rows.findIndex((r) => r.id === questionId);
  if (i < 0) return { ok: false, code: 'NOT_FOUND', reason: `no question ${questionId}` };
  const q = rows[i];
  if (q.state !== 'awaiting-landing') {
    return { ok: false, code: 'BAD_TRANSITION', reason: `${questionId} is ${q.state}; answering by landing needs awaiting-landing` };
  }
  const targetPage = join(root, 'knowledge', `${targetNodeId}.md`);
  const line = findFactLine(targetPage, factId);
  if (!line) {
    if (factExistsElsewhere(root, factId, targetNodeId)) {
      return { ok: false, code: 'NOT_AN_ANSWER', reason: `${factId} is on another node, not ${targetNodeId}; a fact on another node is not an answer` };
    }
    return { ok: false, code: 'NOT_FOUND', reason: `no fact line ${factId} on ${targetNodeId}` };
  }
  if (!evTokensOfFactLine(line).includes(questionId)) {
    return { ok: false, code: 'NOT_AN_ANSWER', reason: `${factId} on ${targetNodeId} does not cite ${questionId} in its ev` };
  }
  const at = nowIso();
  const next = {
    ...q, state: 'answered', answered_at: at,
    ev: q.ev.includes(factId) ? [...q.ev] : [...q.ev, factId],
    history: [...q.history, { state: 'answered', at, note: 'answered' }],
  };
  const v = validateQuestion(next);
  if (!v.ok) return { ok: false, code: 'INVALID', reason: v.errors.join('; ') };
  const updated = [...rows];
  updated[i] = next;
  const w = withQuestionsLock(root, () => { writeQuestions(root, updated); return { ok: true }; });
  if (w && w.ok === false) return { ok: false, code: w.code, reason: w.reason };
  recordResearchOutcome({ root, questionId, outcome: 'resolved' });
  return { ok: true, question: next };
}

// ---------- research outcomes + anti-spin parking (A6/◆9/◆10) ----------
const outcomesPath = (root) => join(root, '.brain', 'research-outcomes.json');
export function readResearchOutcomes(root) {
  return readJsonMap(outcomesPath(root));
}

// outcome: 'empty' | 'unresolved' | 'resolved'. 'empty' increments the
// empty count; at EMPTY_RESEARCH_PARK_AFTER (2) the question is parked
// (from queued or awaiting-landing). 'unresolved' increments the
// real-pick-no-resolution count; at REAL_PICK_PARK_AFTER (3) the question
// is parked. 'resolved' resets both counts to 0. With dryRun: true the
// call is a no-op (◆9: a dry pick can never park): no count moves, parked
// is false. Parking uses the S1 parkQuestion transition, so a parked
// question is surfaced once by the sweep, expires after PARKED_TTL_DAYS,
// and unpark is manual.
export function recordResearchOutcome({ root, questionId, outcome, dryRun }) {
  const counts = readResearchOutcomes(root);
  const cur = counts[questionId] ?? { empty: 0, unresolved: 0 };
  if (dryRun === true) {
    return { ok: true, parked: false, emptyCount: cur.empty, unresolvedCount: cur.unresolved };
  }
  if (outcome === 'resolved') {
    counts[questionId] = { empty: 0, unresolved: 0 };
    writeJsonMap(outcomesPath(root), counts);
    return { ok: true, parked: false, emptyCount: 0, unresolvedCount: 0 };
  }
  if (outcome !== 'empty' && outcome !== 'unresolved') {
    return { ok: false, code: 'INVALID', reason: `unknown outcome ${outcome}`, parked: false, emptyCount: cur.empty, unresolvedCount: cur.unresolved };
  }
  const q = readQuestions(root).find((r) => r.id === questionId);
  if (!q) {
    return { ok: false, code: 'NOT_FOUND', reason: `no question ${questionId}`, parked: false, emptyCount: cur.empty, unresolvedCount: cur.unresolved };
  }
  let parked = false;
  if (outcome === 'empty') {
    cur.empty += 1;
    if (cur.empty >= EMPTY_RESEARCH_PARK_AFTER) {
      if (q.state === 'parked') parked = true;
      else parked = parkQuestion({ root, id: questionId }).ok === true;
    }
  } else {
    cur.unresolved += 1;
    if (cur.unresolved >= REAL_PICK_PARK_AFTER) {
      if (q.state === 'parked') parked = true;
      else parked = parkQuestion({ root, id: questionId }).ok === true;
    }
  }
  counts[questionId] = cur;
  writeJsonMap(outcomesPath(root), counts);
  return { ok: true, parked, emptyCount: cur.empty, unresolvedCount: cur.unresolved };
}

// ---------- recursion (A7/◆3) ----------
const depthPath = (root) => join(root, '.brain', 'question-depth.json');
export function readQuestionDepth(root) {
  return readJsonMap(depthPath(root));
}

function hasRelevanceAnchor(entity, graph, domains) {
  const e = normText(entity);
  if (!e) return false;
  for (const n of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (normText(n?.name) === e || normText(n?.id) === e) return true;
  }
  for (const d of Array.isArray(domains) ? domains : []) {
    if (normText(d) === e) return true;
  }
  return false;
}

// A child is filed (via fileCoreQuestion: source core, asked_to self, same
// passId) ONLY if: the claim is gate-passed (◆3); the claim's tier is 1
// (Tier-1 only); the child re-passes the A2 triage fork (triageFn({ question,
// entity, graph, sourceClass: 'general' }) -> { ok, route, class, reason };
// route must be 'research'); the child has a relevance anchor — its entity
// matches an existing node (id or name, case-insensitive) or a domain in
// `domains`; depth < DEPTH_CAP; the per-cycle child cap (default
// CHILD_CAP_PER_CYCLE) is not yet reached. A child question carries NO URLs
// or fetch targets from claim text. Filed children record depth + parentId
// in the depth sidecar. depth is the PARENT question's depth (0 for a root
// question). skipped is [{ entity, reason }] with reasons naming the failing
// check ('gate', 'tier', 'triage', 'no-relevance-anchor', 'depth-cap',
// 'child-cap', 'duplicate').
export function deriveChildQuestions({ root, parentQuestionId, claims, depth, graph, domains, triageFn, passId, cap }) {
  const maxChildren = cap ?? CHILD_CAP_PER_CYCLE;
  const parentDepth = typeof depth === 'number' ? depth : 0;
  const triage = typeof triageFn === 'function'
    ? triageFn
    : (args) => triageQuestion({ root, question: args.question, entity: args.entity, sourceClass: 'general', graph: args.graph });
  const children = [];
  const skipped = [];
  const filedEntities = new Set();
  for (const claim of claims ?? []) {
    const entity = typeof claim?.entity === 'string' ? claim.entity.trim() : '';
    const skip = (reason) => skipped.push({ entity, reason });
    if (claim?.gatePassed !== true) { skip('gate: claim did not pass the intake/write gate'); continue; }
    if (claim?.tier !== 1) { skip(`tier: child questions seed from Tier-1 claims only (got tier ${claim?.tier ?? 'unknown'})`); continue; }
    if (!(parentDepth < DEPTH_CAP)) { skip(`depth-cap: parent at depth ${parentDepth} is at the depth cap ${DEPTH_CAP}`); continue; }
    // The child question carries no URLs or fetch targets from claim text.
    const cleanText = String(claim?.text ?? '').replace(/https?:\/\/\S+/g, '').replace(/www\.\S+/g, '').replace(/\s+/g, ' ').trim();
    const childText = entity ? `What is new about ${entity}? ${cleanText}` : cleanText;
    let triaged;
    try {
      triaged = triage({ question: childText, entity, graph, sourceClass: 'general' });
    } catch (e) {
      triaged = { ok: false, route: 'parked', reason: String(e?.message ?? e) };
    }
    if (!triaged || triaged.ok === false || triaged.route !== 'research') {
      skip(`triage: child does not re-pass the A2 fork (${triaged?.reason ?? triaged?.route ?? 'no route'})`);
      continue;
    }
    if (!hasRelevanceAnchor(entity, graph, domains)) { skip('no-relevance-anchor: entity matches no existing node or domain'); continue; }
    const ekey = normText(entity);
    if (ekey && filedEntities.has(ekey)) { skip('duplicate: a child for this entity was already filed this cycle'); continue; }
    if (children.length >= maxChildren) { skip(`child-cap: per-cycle child cap ${maxChildren} reached`); continue; }
    // Filed with entity null: the S1 dedupe key would otherwise collide with
    // the parent question when parent and child share an entity (the child
    // is a follow-up, not the same question). The entity still anchors the
    // child via the claim and the depth sidecar.
    const filed = fileCoreQuestion({
      root, question: childText, askedTo: 'self', entity: null,
      passId: typeof passId === 'string' && passId.trim() ? passId : `child-${parentQuestionId}`,
    });
    if (!filed.ok) {
      if (filed.code === 'DUPLICATE_QUESTION') skip('duplicate: this child question is already filed');
      else if (filed.code === 'CORE_FILING_CAP') skip(`child-cap: core filing cap reached (${filed.reason})`);
      else skip(`filing refused: ${filed.reason}`);
      continue;
    }
    if (ekey) filedEntities.add(ekey);
    const depths = readQuestionDepth(root);
    depths[filed.question.id] = { depth: parentDepth + 1, parentId: parentQuestionId };
    writeJsonMap(depthPath(root), depths);
    children.push(filed.question);
  }
  return { ok: true, children, skipped };
}

// ---------- births (A7/◆5/◆6/◆7) ----------
// Pure reuse check (◆7): a match when the normalized candidate name
// (lowercased, punctuation-stripped) equals an existing node name or alias,
// equals a domain, matches an alias, or is a substring of / contains an
// existing node name or domain (either direction, shorter side >= 4 chars).
// matches is [{ id?, name, via }] with via 'name' | 'alias' |
// 'near-duplicate' | 'domain'.
export function checkReuseBeforeBirth({ graph, domains, candidateName, aliases }) {
  const cand = normText(candidateName);
  const candAliases = (Array.isArray(aliases) ? aliases : []).map(normText).filter(Boolean);
  const matches = [];
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const doms = (Array.isArray(domains) ? domains : []).map((d) => ({ raw: d, norm: normText(d) })).filter((d) => d.norm);
  const pushOnce = (m) => { if (!matches.some((x) => x.via === m.via && x.name === m.name && x.id === m.id)) matches.push(m); };
  // Exact node name.
  for (const n of nodes) {
    const name = normText(n?.name);
    if (name && name === cand) pushOnce({ id: n.id, name: n.name, via: 'name' });
  }
  // Alias: a candidate alias equals a node name, or the candidate name
  // equals a node's alias.
  for (const n of nodes) {
    const name = normText(n?.name);
    const nodeAliases = (Array.isArray(n?.aliases) ? n.aliases : []).map(normText);
    if ((name && candAliases.includes(name)) || nodeAliases.includes(cand)) {
      pushOnce({ id: n.id, name: n.name, via: 'alias' });
    }
  }
  // Exact domain.
  for (const d of doms) if (d.norm === cand) pushOnce({ name: d.raw, via: 'domain' });
  // Near-duplicate: substring either direction over node names.
  for (const n of nodes) {
    const name = normText(n?.name);
    if (!name || name === cand) continue;
    if (Math.min(name.length, cand.length) >= 4 && (name.includes(cand) || cand.includes(name))) {
      pushOnce({ id: n.id, name: n.name, via: 'near-duplicate' });
    }
  }
  // Near-duplicate over domains.
  for (const d of doms) {
    if (d.norm === cand) continue;
    if (Math.min(d.norm.length, cand.length) >= 4 && (d.norm.includes(cand) || cand.includes(d.norm))) {
      pushOnce({ name: d.raw, via: 'domain' });
    }
  }
  return { ok: true, reuse: matches.length > 0, matches };
}

// Threshold (◆5): >= BIRTH_LINEAGE_THRESHOLD distinct ANSWERED root
// lineages whose facts had NO home domain (a parent + its children share
// one rootId = ONE lineage), OR >= BIRTH_ORPHAN_THRESHOLD orphan facts on
// ONE theme from >= BIRTH_MIN_SOURCES distinct sources. Below threshold
// proposal is null and nothing is filed. At threshold the reuse check runs
// first (◆7): a reuse hit files nothing (proposal null, reason names
// 'reuse'). Otherwise a BIRTH PROPOSAL demand is filed via the demands
// store (kind skill|research, budget 0.01 — the store requires budget_usd >
// 0, and 0.01 is the established "no spend required" value for core-filed
// demands; source 'core') with the evidence bundle in its ev/rationale, and
// proposal is { demandId, kind, shadowOnly: true, evidence } —
// loop-originated births are SHADOW-ONLY in v1 (◆6): filed and logged,
// status 'proposed', never auto-approved; the rationale names SHADOW.
export function evaluateBirthEvidence({ root, lineages, orphanFacts, candidate, graph, domains, kind }) {
  const k = kind ?? 'research';
  const qualifying = (lineages ?? []).filter((l) => l?.answered === true && l?.hadHomeDomain === false);
  const lineageRoots = [...new Set(qualifying.map((l) => l.rootId).filter(Boolean))];
  const lineageHosts = [...new Set(qualifying.flatMap((l) => l?.sources ?? []).filter(Boolean))];
  const byTheme = new Map();
  for (const f of orphanFacts ?? []) {
    const theme = f?.theme;
    if (!theme) continue;
    if (!byTheme.has(theme)) byTheme.set(theme, { count: 0, sources: new Set() });
    const g = byTheme.get(theme);
    g.count += 1;
    for (const s of f?.sources ?? []) if (s) g.sources.add(s);
  }
  let orphanHit = null;
  for (const [theme, g] of byTheme) {
    if (g.count >= BIRTH_ORPHAN_THRESHOLD && g.sources.size >= BIRTH_MIN_SOURCES) {
      orphanHit = { theme, count: g.count, sources: [...g.sources] };
      break;
    }
  }
  let evidence = null;
  if (lineageRoots.length >= BIRTH_LINEAGE_THRESHOLD) evidence = { lineages: lineageRoots, hosts: lineageHosts };
  else if (orphanHit) evidence = { theme: orphanHit.theme, orphanFacts: orphanHit.count, sources: orphanHit.sources };
  if (!evidence) {
    return {
      ok: true, proposal: null,
      reason: `below birth threshold: ${lineageRoots.length} distinct answered root lineages with no home domain, no orphan theme at ${BIRTH_ORPHAN_THRESHOLD} facts from ${BIRTH_MIN_SOURCES} sources`,
    };
  }
  const reuse = checkReuseBeforeBirth({ graph, domains, candidateName: candidate?.name, aliases: candidate?.aliases ?? [] });
  if (reuse.reuse) {
    return {
      ok: true, proposal: null,
      reason: `reuse: ${reuse.matches.map((m) => `${m.name} (${m.via})`).join(', ')} already exists; no birth filed`,
    };
  }
  const isOrphan = Boolean(evidence.theme);
  const name = candidate?.name ?? 'unnamed';
  const statement = `BIRTH PROPOSAL (shadow-only): ${name} — ${k}`;
  const rationale = isOrphan
    ? `SHADOW-ONLY birth proposal (v1): ${orphanHit.count} orphan facts on theme "${orphanHit.theme}" from ${orphanHit.sources.length} distinct sources (${orphanHit.sources.join(', ')}). Loop-originated births are SHADOW-ONLY: filed and logged, never auto-approved; owner approval required.`
    : `SHADOW-ONLY birth proposal (v1): ${lineageRoots.length} distinct answered root lineages with no home domain (${lineageRoots.join(', ')}), sources: ${lineageHosts.join(', ') || 'none'}. Loop-originated births are SHADOW-ONLY: filed and logged, never auto-approved; owner approval required.`;
  const ev = isOrphan ? [evidence.theme] : [...lineageRoots];
  const filed = addDemand({ root, kind: k, statement, rationale, budget: 0.01, source: 'core', asksHim: false, ev });
  if (!filed.ok) return { ok: false, code: filed.code, reason: filed.reason, proposal: null };
  return { ok: true, proposal: { demandId: filed.demand.id, kind: k, shadowOnly: true, evidence } };
}

// ---------- live enablement (A4/◆15) ----------
// The ◆15 criteria in plain words. Standing enablement itself is a
// ship-time owner decision recorded in the lane receipt — the build never
// assumes it.
export function liveEnableChecklist() {
  return [
    'First live run: ONE run only (firstLiveRuns: 1).',
    'Fetch cap 5 on the first live run.',
    'Owner notified before the live run.',
    'Owner can watch the live run as it happens.',
    'Review the window-pulls log and the landed facts before any standing enablement is proposed.',
    'Standing enablement is a separate owner decision — never assumed by the build.',
  ];
}
