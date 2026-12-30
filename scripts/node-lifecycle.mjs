// node-lifecycle — node schema + read-time lifecycle for knowledge pages (phase 4A). Zero deps, deterministic, no model calls.
// INVARIANTS: (1) dormancy is computed at read time and never persisted; (2) the ledger holds ids and counts only, never fact text;
// (3) NO auto-delete and NO auto-reject exist in this module — merge/dormancy/revival are recorded, never destructive;
// (4) 'dangling' is not a node state; (5) only confirmed facts can revive — pending proposals never do.
import { readFileSync, readdirSync, statSync, existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { acquireLock, writeJsonAtomic } from './node-observer-state.mjs';
import { join, dirname } from 'node:path';
import { DEMAND_EVENTS } from './demand-events.mjs';
import { QUESTION_EVENTS } from './question-events.mjs';
import { SHORTCOMING_EVENTS } from './shortcoming-events.mjs';

export const KIND_BY_FOLDER = { people: 'person', topics: 'topic', projects: 'project', patterns: 'pattern', places: 'place', library: 'library' };
export const KINDS = Object.values(KIND_BY_FOLDER);
export const STATES = ['active', 'dormant', 'merged'];
export const EVENTS = ['merge', 'dormancy-transition', 'revival', ...DEMAND_EVENTS, ...QUESTION_EVENTS, ...SHORTCOMING_EVENTS]; // 5E: the question funnel's three ledger names (question-queued|asked|answered), spread in from question-events.mjs; 6B: the four shortcoming-* names from shortcoming-events.mjs
// Default pending his confirmation — The owner has not yet confirmed the 90-day window.
export const DORMANCY_WINDOW_DAYS = 90;
const DAY = 86400000;

export function frontmatter(content) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!m) return null;
  const fm = {};
  for (const l of m[1].split(/\r?\n/)) { const k = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(l); if (k) fm[k[1]] = k[2].trim(); }
  return fm;
}

// Tolerant of missing kind/state (defaults: kind from folder, state active) and extra keys; invalid values throw.
export function parseNodeHeader(content, folder) {
  const fm = frontmatter(content);
  if (!fm || !fm.id) throw new Error('node header: missing frontmatter id');
  const kind = fm.kind || KIND_BY_FOLDER[folder];
  const state = fm.state || 'active';
  if (!KINDS.includes(kind)) throw new Error(`node header ${fm.id}: invalid kind "${kind}"`);
  if (!STATES.includes(state)) throw new Error(`node header ${fm.id}: invalid state "${state}" (dangling is not a node state)`);
  return { id: fm.id, kind, state };
}

export function nodePages(root) {
  const out = [];
  for (const folder of Object.keys(KIND_BY_FOLDER)) {
    const dir = join(root, 'knowledge', folder);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) out.push({ folder, rel: `knowledge/${folder}/${f}`, path: join(dir, f) });
  }
  return out;
}

export function readNodes(root) {
  return nodePages(root).map((p) => ({ ...p, ...parseNodeHeader(readFileSync(p.path, 'utf8'), p.folder) }));
}

export const mentions = (text, id) => text.includes(id) && new RegExp(`(?<![\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`).test(text);
const jsonl = (path) => !existsSync(path) ? [] : readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const rowTime = (r) => Date.parse(r.confirmed_at || r.at || r.recorded || r.valid_from || '') || null;

function dumpDate(name, path) {
  const m = /(\d{4})-?(\d{2})-?(\d{2})/.exec(name);
  return m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`) : statSync(path).mtimeMs;
}

// Window references: confirmed facts, relations edges, in-window daily-dump mentions. Legacy page facts never count.
function windowRefs(nodeId, { root, now = Date.now() }, { factsOnly = false } = {}) {
  const since = now - DORMANCY_WINDOW_DAYS * DAY;
  const inWin = (t) => t === null || (t >= since && t <= now + DAY); // undated rows count as current
  const refs = { facts: 0, relations: 0, dumps: 0 };
  for (const r of jsonl(join(root, 'core', 'facts.jsonl'))) if (r.state === 'confirmed' && mentions(JSON.stringify(r), nodeId) && inWin(rowTime(r))) refs.facts++;
  if (factsOnly) return refs;
  for (const r of jsonl(join(root, 'core', 'relations.jsonl'))) if (mentions(JSON.stringify(r), nodeId) && inWin(rowTime(r))) refs.relations++;
  const dd = join(root, 'daily-dump');
  if (existsSync(dd)) for (const f of readdirSync(dd).filter((x) => x.endsWith('.md'))) {
    const p = join(dd, f);
    if (inWin(dumpDate(f, p)) && mentions(readFileSync(p, 'utf8'), nodeId)) refs.dumps++;
  }
  return refs;
}

export function declaredState(nodeId, root) {
  const n = readNodes(root).find((x) => x.id === nodeId);
  return n ? n.state : null;
}

// READ-TIME only; nothing is written. merged is sticky and never reads active.
export function isDormant(nodeId, { root, now = Date.now() }) {
  if (declaredState(nodeId, root) === 'merged') return false;
  const r = windowRefs(nodeId, { root, now });
  return r.facts + r.relations + r.dumps === 0;
}

// Revival comes ONLY from confirmed facts in core/facts.jsonl. Pending or dangling proposals and inbox items
// mentioning the node must NEVER revive it, so inbox/ and staging are deliberately not read here.
export function wouldRevive(nodeId, { root, now = Date.now() }) {
  if (declaredState(nodeId, root) === 'merged') return false;
  return windowRefs(nodeId, { root, now }, { factsOnly: true }).facts > 0;
}

// Ids and counts only — never fact text.
export function appendNodeLedger(root, { event, ids = [], note = '' }) {
  if (!EVENTS.includes(event)) throw new Error(`ledger: unknown node event "${event}"`);
  const path = join(root, 'core', 'staging', 'ledger.jsonl');
  mkdirSync(dirname(path), { recursive: true });
  const line = { at: new Date().toISOString(), kind: 'node-event', event, ids: ids.map(String), note: String(note).slice(0, 120) };
  appendFileSync(path, JSON.stringify(line) + '\n');
  return line;
}

// Pending merge proposals by convention: frontmatter type: node-merge + state: pending. Returns ids only (file stems).
export function pendingMergeProposals(root) {
  const dir = join(root, 'inbox', 'proposals');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const fm = frontmatter(readFileSync(join(dir, f), 'utf8'));
    if (fm && fm.type === 'node-merge' && fm.state === 'pending') out.push(fm.id || f.replace(/\.md$/, ''));
  }
  return out;
}

// Frontmatter + counts only. Reads headers, never fact lines.
export function nodesStatus(root, now = Date.now()) {
  const nodes = readNodes(root);
  const byKind = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const byState = Object.fromEntries(STATES.map((s) => [s, 0]));
  for (const n of nodes) { byKind[n.kind]++; byState[n.state]++; }
  const dormant = nodes.filter((n) => isDormant(n.id, { root, now })).map((n) => n.id);
  return { total: nodes.length, byKind, byState, dormantWindowDays: DORMANCY_WINDOW_DAYS, dormant, pendingMerges: pendingMergeProposals(root) };
}

// ---------- dormancy transitions (phase 4E) ----------
// Observer state lives in .brain/node-dormancy-seen.json {at, ids, seen}: the dormant set and the set of all node ids
// seen so far, as of the last observation. A brand-new page that is dormant on first sight is seeded silently (no row);
// only a page that was SEEN ACTIVE and later reads dormant emits active→dormant. `seen` is the only addition; everything
// else is unchanged from the reviewed design.
// It is gitignored local scratch (same class as .brain/merge-intent.json), never fact state. KNOWN LIMIT: it is per-clone —
// a fresh clone reseeds silently, and two divergent clones can each emit rows for the same transition (the ledger may hold
// duplicates; readers dedupe by event+ids+at). Ledger rows use FIXED notes only, never fact text.
// SEMANTIC: at-least-once. Ledger appends happen BEFORE the watermark write; a crash in between replays the rows next run.
// Single-writer assumed: an O_EXCL lockfile makes a concurrent run return 0 silently. A lock left by a crash blocks
// observation until it is removed by hand (fail closed: no writes).
const NOTE_DORMANT = 'active→dormant';
const NOTE_REVIVED = 'dormant→revived via confirmed fact';
const NOTE_ACTIVE = 'dormant→active';

function readWatermark(path) {
  if (!existsSync(path)) return { state: 'missing' };
  try {
    const w = JSON.parse(readFileSync(path, 'utf8'));
    const strArr = (a) => Array.isArray(a) && a.every((x) => typeof x === 'string');
    if (!w || typeof w !== 'object' || !strArr(w.ids) || !strArr(w.seen) || typeof w.at !== 'string' || Number.isNaN(Date.parse(w.at))) return { state: 'corrupt' };
    return { state: 'ok', at: Date.parse(w.at), ids: new Set(w.ids), seen: new Set(w.seen) };
  } catch { return { state: 'corrupt' }; }
}

// Returns the number of ledger rows written. Reads headers, facts.jsonl, relations.jsonl and daily-dump only (via
// isDormant/wouldRevive); inbox/ and proposals are never read, so pending proposals can neither revive nor un-dormant.
export function recordTransitions(root, { now = Date.now() } = {}) {
  const dir = join(root, '.brain');
  mkdirSync(dir, { recursive: true });
  const seenPath = join(dir, 'node-dormancy-seen.json');
  const lockPath = join(dir, 'node-dormancy-seen.lock');
  const release = acquireLock(lockPath);
  if (!release) return 0;
  try {
    const w = readWatermark(seenPath);
    if (w.state === 'ok' && now < w.at) return 0; // clock rolled back: no writes at all
    if (w.state === 'corrupt') process.stderr.write('node-dormancy-seen: corrupt, reseeded\n');
    const dormantNow = [];
    const seenNow = [];
    const rows = [];
    for (const n of readNodes(root)) { // merged nodes are skipped: the merge event already covers them
      if (n.state === 'merged') continue;
      seenNow.push(n.id);
      if (isDormant(n.id, { root, now })) {
        dormantNow.push(n.id);
        // active→dormant only for a page that was SEEN ACTIVE; a brand-new page is seeded silently
        if (w.state === 'ok' && w.seen.has(n.id) && !w.ids.has(n.id)) rows.push({ id: n.id, event: 'dormancy-transition', note: NOTE_DORMANT });
      } else if (w.state === 'ok' && w.ids.has(n.id)) {
        const revived = wouldRevive(n.id, { root, now });
        rows.push({ id: n.id, event: revived ? 'revival' : 'dormancy-transition', note: revived ? NOTE_REVIVED : NOTE_ACTIVE });
      }
    }
    const watermark = { at: new Date(now).toISOString(), ids: dormantNow, seen: seenNow };
    if (w.state !== 'ok') { writeJsonAtomic(seenPath, watermark); return 0; } // missing or corrupt: seed, no phantom history
    for (const r of rows) appendNodeLedger(root, { event: r.event, ids: [r.id], note: r.note }); // at-least-once: ledger first, watermark last
    writeJsonAtomic(seenPath, watermark);
    return rows.length;
  } finally {
    release();
  }
}

// ---------- alias table (phase 4B): core/aliases.jsonl rows {source,target,at,token} ----------
export class AliasError extends Error { constructor(msg) { super(msg); this.name = 'AliasError'; this.code = 'ALIAS_INVALID'; } }

// Strict reader: a missing file is an empty table; an unparseable row throws (never silently skipped).
export function readAliases(root) {
  const path = join(root, 'core', 'aliases.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter((l) => l.trim()).map((l, i) => {
    let r;
    try { r = JSON.parse(l); } catch { throw new AliasError(`core/aliases.jsonl:${i + 1}: invalid JSON`); }
    if (!r || typeof r.source !== 'string' || typeof r.target !== 'string' || !r.source || !r.target) throw new AliasError(`core/aliases.jsonl:${i + 1}: row needs source and target`);
    return r;
  });
}

// resolveAlias(id, {root}) -> the surviving node id. Follows chains (A->B, B->C => C). A cycle, or a chain that ends on a
// node that is itself merged without an alias row, throws AliasError (fail closed: callers must not recreate the node).
// An id with no alias row is returned unchanged.
export function resolveAlias(id, { root }) {
  const rows = readAliases(root);
  if (!rows.length) return id;
  const seen = new Set([id]);
  let cur = id;
  let hops = 0;
  for (;;) {
    const hit = rows.filter((r) => r.source === cur);
    if (hit.length === 0) break;
    if (new Set(hit.map((r) => r.target)).size > 1) throw new AliasError(`alias for ${cur} is ambiguous`);
    cur = hit[0].target;
    hops++;
    if (seen.has(cur)) throw new AliasError(`alias cycle through ${cur}`);
    seen.add(cur);
  }
  if (hops > 0 && declaredState(cur, root) === 'merged') throw new AliasError(`alias chain ends on merged node ${cur} with no alias row`);
  return cur;
}
