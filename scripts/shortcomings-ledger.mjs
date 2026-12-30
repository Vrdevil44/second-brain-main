// shortcomings-ledger.mjs — P6-T4 (6B). LOCAL-ONLY: capability-gap operational data shown here, never sent to portal/ or any model/API sink.
// The brain's ledger of ITSELF (R12): recurring ask topics from the 5E question funnel + repeated pipeline rejection codes from
// .brain/reflexion-notes.md, filed as capped CANDIDATE rows in core/shortcomings.jsonl. Process notes only (C6) — never facts about him.
// A-2 VERIFIED 2026-10-17: tick.mjs's P6-T3.4 self-critique writes ONLY to the tick-log markdown (.brain/tick-log/, 30-day rotation,
// read by the next tick) — it never touches .brain/reflexion-notes.md. reflexion-notes.md is therefore the correct and only
// Reflexion feed for this ledger; the tick log is a separate operational trail, deliberately not scanned here.
//
// ZERO-UNVALIDATED-WRITES POSITION: this module writes candidate rows and verdict rows, and the Part D invariant holds for KNOWLEDGE
// (no fact/constitution/relation file is touched — the only writes are to core/shortcomings.jsonl, operational metadata, the
// sanctioned 5E question-store precedent). On "conditioned on his accept/reject": the gate is PROCEDURAL, not cryptographic — the CLI
// cannot tell him from an agent. What is enforced: (a) `scan` files CANDIDATES only — candidates are never counted as tracked and never
// drive action; only accepted rows are; (b) `--accept` requires his transcribed note + the `transcribed via CLI` history marker, so
// every promotion leaves an audit trail; (c) rejected topics never auto-re-candidate.
//
// INVARIANTS: rows are never deleted (a full ledger is a council decision, 6C — there is NO auto-pruning); ledger rows carry ids + FIXED
// notes only; this module is never imported by tick/sync (no scheduled work can reach it); no model, no network, no subprocess; the only
// writes are its own store, counter and lock. It reads the question funnel ONLY through the single pinned import below and never
// touches the funnel store, the reflexion notes, demand stores, knowledge/, facts, relations, the constitution or INDEX.md.
// Summaries are written ONCE and go stale as the funnel changes — DELIBERATE (idempotency); do not "fix" it.
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readQuestions } from './question-store.mjs';
import { appendNodeLedger } from './node-lifecycle.mjs';
import { acquireLock } from './node-observer-state.mjs';
import { POLICY } from './core.mjs';

export const MAX_ENTRIES = 200; // open rows only (candidate|accepted); resolved/rejected are history and never roll off
export const STATUSES = ['candidate', 'accepted', 'rejected', 'resolved'];
export const TOPIC_KINDS = ['questions', 'pipeline'];
export const ORIGINS = ['questions-self', 'questions-stale', 'pipeline'];
export const TRANSCRIBED_MARKER = 'transcribed via CLI';
export const SHORTCOMINGS_USAGE = 'usage: brain shortcomings [--json] | scan [--json] | verdict --id <S-NNNN> --accept|--reject [--note <t>] [--json] | resolve --id <S-NNNN> --by <D-NNNN|note> [--json]';
const NOTE_MAX = 120;
const ROW_KEYS = ['id', 'topic_kind', 'topic_key', 'origin', 'summary', 'sources', 'status', 'his_verdict_at', 'resolved_at', 'resolved_ref', 'created_at', 'history'];
const SID_RE = /^S-\d{4,}$/;
const QID_RE = /^Q-\d{4,}$/;
const DID_RE = /^D-\d{4,}$/;
const CODE_RE = /^[A-Z][A-Z0-9_]*$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const KEY_RE = /^(q:[0-9a-f]{16}|r:[A-Z][A-Z0-9_]*)$/;
const TZ = 'America/Vancouver';
const DAY_MS = 86400000;
const vanFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

// The EXACT fixed stopword list (RC-9). Hardcoded; do not edit without a spec change.
export const STOPWORDS = new Set(('a an the and or but of to in on for with is are was were be been it its this that these those i me my we our you your he she they ' +
  'them his her their as at by from into not no do does did can could should would will just very how what when where which who why if then than so such about').split(' '));

export class ShortcomingError extends Error { constructor(code, reason) { super(reason); this.name = 'ShortcomingError'; this.code = code; } }
const refuse = (code, reason) => { throw new ShortcomingError(code, reason); };
const guard = (fn) => {
  try { return fn(); } catch (e) {
    if (e instanceof ShortcomingError) return { ok: false, code: e.code, reason: e.message };
    if (e && e.name === 'QuestionStoreError') return { ok: false, code: e.code, reason: e.message }; // STORE_CORRUPT etc. pass through, nothing written
    throw e;
  }
};

export const storePath = (root) => join(root, 'core', 'shortcomings.jsonl');
export const counterPath = (root) => join(root, '.brain', 'next-shortcoming-id');
export const lockPath = (root) => join(root, '.brain', 'shortcomings.lock');
const reflexionPath = (root) => join(root, '.brain', 'reflexion-notes.md');

const clockOf = (env) => (env && env.BRAIN_NOW ? new Date(env.BRAIN_NOW) : new Date());
const vanDay = (d) => vanFmt.format(d);
const dayDiff = (laterIso, earlierIso) => Math.round((Date.parse(vanDay(new Date(laterIso)) + 'T00:00:00Z') - Date.parse(vanDay(new Date(earlierIso)) + 'T00:00:00Z')) / DAY_MS);
const validDay = (s) => DAY_RE.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
const isoOk = (s) => typeof s === 'string' && ISO_RE.test(s) && !Number.isNaN(Date.parse(s));
const idNum = (id) => Number(id.slice(2));
const padId = (n) => `S-${String(n).padStart(4, '0')}`;

// ---------- signature (pure) ----------
// lowercase -> strip non [a-z0-9 ] -> split -> drop STOPWORDS -> top 3 by frequency, ties alphabetical -> join '|'.
// Returns null when fewer than 3 distinct content tokens remain (excluded from grouping, counted as tooShort).
// KNOWN LIMITATION: with all frequencies 1 the alphabetical tiebreak can collide unrelated topics; fuzzy merging is banned by
// design, so a collision surfaces as ONE candidate and his verdict disambiguates.
export function sig(q) {
  const toks = String(q ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter((t) => t && !STOPWORDS.has(t));
  const freq = new Map();
  for (const t of toks) freq.set(t, (freq.get(t) || 0) + 1);
  if (freq.size < 3) return null;
  return [...freq.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, 3).map(([t]) => t).join('|');
}
export const questionTopicKey = (signature) => 'q:' + createHash('sha256').update(signature).digest('hex').slice(0, 16);

// ---------- validation ----------
export function validateShortcoming(r) {
  const e = [];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, errors: ['row is not an object'] };
  for (const k of Object.keys(r)) if (!ROW_KEYS.includes(k)) e.push(`unknown key "${k}"`);
  for (const k of ROW_KEYS) if (!(k in r)) e.push(`missing key "${k}"`);
  if (e.length) return { ok: false, errors: e };
  if (typeof r.id !== 'string' || !SID_RE.test(r.id)) e.push('id must match S-NNNN');
  if (!TOPIC_KINDS.includes(r.topic_kind)) e.push(`topic_kind must be one of ${TOPIC_KINDS.join('|')}`);
  if (typeof r.topic_key !== 'string' || !KEY_RE.test(r.topic_key)) e.push('topic_key malformed');
  else if ((r.topic_kind === 'questions') !== r.topic_key.startsWith('q:')) e.push('topic_key does not match topic_kind');
  if (!ORIGINS.includes(r.origin)) e.push(`origin must be one of ${ORIGINS.join('|')}`);
  else if ((r.topic_kind === 'pipeline') !== (r.origin === 'pipeline')) e.push('origin does not match topic_kind');
  if (typeof r.summary !== 'string' || !r.summary.trim() || r.summary.length > NOTE_MAX) e.push(`summary must be 1..${NOTE_MAX} chars`);
  const s = r.sources;
  if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).sort().join() !== 'question_ids,reflexion_codes') e.push('sources must be exactly {question_ids, reflexion_codes}');
  else {
    if (!Array.isArray(s.question_ids) || s.question_ids.some((x) => typeof x !== 'string' || !QID_RE.test(x))) e.push('sources.question_ids must be Q-NNNN ids');
    if (!Array.isArray(s.reflexion_codes) || s.reflexion_codes.some((x) => typeof x !== 'string' || !CODE_RE.test(x))) e.push('sources.reflexion_codes must be CODEs');
  }
  if (!STATUSES.includes(r.status)) e.push(`status must be one of ${STATUSES.join('|')}`);
  if (!(r.his_verdict_at === null || isoOk(r.his_verdict_at))) e.push('his_verdict_at must be null or ISO');
  if (!(r.resolved_at === null || isoOk(r.resolved_at))) e.push('resolved_at must be null or ISO');
  if (!(r.resolved_ref === null || (typeof r.resolved_ref === 'string' && r.resolved_ref.trim() && r.resolved_ref.length <= NOTE_MAX))) e.push(`resolved_ref must be null, D-NNNN or a 1..${NOTE_MAX} char note`);
  if (!isoOk(r.created_at)) e.push('created_at must be ISO');
  if (!Array.isArray(r.history) || r.history.length < 1) e.push('history must be a non-empty array');
  else r.history.forEach((h, i) => {
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.keys(h).sort().join() !== 'at,note,state') e.push(`history[${i}] must be exactly {state, at, note}`);
    else if (!STATUSES.includes(h.state) || !isoOk(h.at) || typeof h.note !== 'string' || h.note.length > NOTE_MAX) e.push(`history[${i}] malformed`);
  });
  if (!e.length) { // status consistency: a row cannot claim a verdict/resolution it has no timestamp for
    if (r.status === 'candidate' && (r.his_verdict_at !== null || r.resolved_at !== null)) e.push('candidate cannot carry verdict/resolution timestamps');
    if ((r.status === 'accepted' || r.status === 'rejected') && (r.his_verdict_at === null || r.resolved_at !== null)) e.push(`${r.status} needs his_verdict_at and no resolved_at`);
    if (r.status === 'resolved' && (r.his_verdict_at === null || r.resolved_at === null || r.resolved_ref === null)) e.push('resolved needs his_verdict_at, resolved_at and resolved_ref');
    if (r.status !== 'resolved' && r.resolved_ref !== null) e.push('resolved_ref only allowed on resolved rows');
  }
  return e.length ? { ok: false, errors: e } : { ok: true };
}

// ---------- store ----------
// Missing file = empty store. An unparseable/invalid/duplicate row REFUSES (never skipped): skipping would hide it, rewriting would destroy it.
export function readShortcomings(root) {
  const p = storePath(root);
  if (!existsSync(p)) return [];
  const seen = new Set();
  return readFileSync(p, 'utf8').split('\n').map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => l.trim()).map(({ l, n }) => {
    let r;
    try { r = JSON.parse(l); } catch { return refuse('STORE_CORRUPT', `core/shortcomings.jsonl:${n} unparseable; refusing rather than skipping rows`); }
    const v = validateShortcoming(r);
    if (!v.ok) return refuse('STORE_CORRUPT', `core/shortcomings.jsonl:${n} invalid: ${v.errors.join('; ')}`);
    if (seen.has(r.id)) return refuse('STORE_CORRUPT', `core/shortcomings.jsonl:${n} duplicate id ${r.id}`);
    seen.add(r.id);
    return r;
  });
}

function commitRows(root, before, after) {
  const have = new Set(after.map((r) => r.id));
  if (before.some((r) => !have.has(r.id))) refuse('INVALID', 'a write would delete a row; rows are never deleted');
  for (const r of after) { const v = validateShortcoming(r); if (!v.ok) refuse('INVALID', `${r.id}: ${v.errors.join('; ')}`); }
  mkdirSync(join(root, 'core'), { recursive: true });
  const p = storePath(root);
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, after.map((r) => JSON.stringify(r)).join('\n') + '\n');
  renameSync(tmp, p);
}

// RC-10: next id = max(counter file, max existing id + 1) on EVERY write — heals cross-clone collisions. A garbled counter refuses.
function nextIdNum(root, rows) {
  const maxUsed = rows.reduce((m, r) => Math.max(m, idNum(r.id)), 0);
  const p = counterPath(root);
  if (!existsSync(p)) return maxUsed + 1;
  const m = /^S-(\d{4,})\s*$/.exec(readFileSync(p, 'utf8'));
  if (!m) return refuse('COUNTER_CORRUPT', '.brain/next-shortcoming-id is not S-NNNN; refusing to guess an id');
  return Math.max(Number(m[1]), maxUsed + 1);
}

function withLock(root, fn) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  const release = acquireLock(lockPath(root));
  if (!release) return refuse('SHORTCOMING_LOCK_HELD', '.brain/shortcomings.lock held; remove only if no shortcomings command is running');
  try { return fn(); } finally { release(); }
}

// Store rename FIRST, then the node ledger. A failure between leaves the store consistent and the ledger row missing (the ledger is secondary).
const ledger = (root, event, id, note) => appendNodeLedger(root, { event, ids: [id], note });
const hist = (state, note, at) => ({ state, at, note });
const isOpen = (r) => r.status === 'candidate' || r.status === 'accepted';

// ---------- reflexion feed ----------
// ONLY lines starting "- " are candidates; header lines are ignored. Missing file = empty feed.
const REFLEX_RE = /^- (\S+) PROCESS reject raw=.*? sha=([0-9a-f]{12}) reason=([A-Z][A-Z0-9_]*)(?: |$)/;
export function parseReflexion(root) {
  const p = reflexionPath(root);
  const out = { entries: [], malformed: 0 };
  if (!existsSync(p)) return out;
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.startsWith('- ')) continue;
    const m = REFLEX_RE.exec(line);
    if (!m || !validDay(m[1])) { out.malformed++; continue; }
    out.entries.push({ date: m[1], sha: m[2], code: m[3] });
  }
  return out;
}

// ---------- scan ----------
function questionGroups(root, now) {
  const nowIso = now.toISOString();
  const groups = new Map();
  let tooShort = 0;
  for (const q of readQuestions(root)) {
    const stale = (q.state === 'queued' || q.state === 'asked') && dayDiff(nowIso, q.created_at) > q.ttl_days;
    const revealing = (q.asked_to === 'self' && q.state !== 'answered') || stale;
    if (!revealing) continue;
    const s = sig(q.question);
    if (s === null) { tooShort++; continue; }
    if (!groups.has(s)) groups.set(s, []);
    groups.get(s).push({ id: q.id, created_at: q.created_at, self: q.asked_to === 'self', stale });
  }
  return { groups, tooShort };
}

// Pure: what the funnel + notes currently say, before any store comparison. Candidate objects carry sort/compare helpers only.
function detect(root, now) {
  const cands = [];
  const { groups, tooShort } = questionGroups(root, now);
  for (const [s, ms] of groups) {
    if (ms.length < 2) continue;
    const sorted = [...ms].sort((a, b) => (a.id < b.id ? -1 : 1));
    const first = ms.map((m) => m.created_at).sort()[0];
    const self = ms.some((m) => m.self);
    cands.push({
      topic_kind: 'questions', topic_key: questionTopicKey(s), origin: self ? 'questions-self' : 'questions-stale',
      summary: `recurring ${self ? 'self-asked' : 'stale-question'} topic: ${ms.length} questions, ${ms.filter((m) => m.stale).length} stale, first ${vanDay(new Date(first))}`,
      sources: { question_ids: sorted.map((m) => m.id), reflexion_codes: [] },
      members: sorted, firstAt: first,
    });
  }
  const refl = parseReflexion(root);
  const byCode = new Map();
  for (const e of refl.entries) { if (!byCode.has(e.code)) byCode.set(e.code, []); byCode.get(e.code).push(e); }
  for (const [code, es] of byCode) {
    const shas = new Set(es.map((e) => e.sha));
    if (shas.size < 2) continue;
    const dates = es.map((e) => e.date).sort();
    cands.push({
      topic_kind: 'pipeline', topic_key: `r:${code}`, origin: 'pipeline',
      summary: `pipeline rejection code ${code} seen ${shas.size} distinct inputs, last ${dates[dates.length - 1]}`,
      sources: { question_ids: [], reflexion_codes: [code] },
      entries: es, firstAt: dates[0],
    });
  }
  return { cands, tooShort, malformedReflexionLines: refl.malformed };
}

export function scanShortcomings(root, env = process.env) {
  return guard(() => withLock(root, () => {
    const now = clockOf(env);
    const rows = readShortcomings(root);
    const { cands, tooShort, malformedReflexionLines } = detect(root, now); // may refuse (corrupt funnel) BEFORE any write
    const nextN = nextIdNum(root, rows);
    const out = { added: [], suppressedRejected: 0, growthSinceVerdict: {}, tooShort, malformedReflexionLines, capHit: false };
    const fresh = [];
    for (const c of cands.sort((a, b) => (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : a.topic_key < b.topic_key ? -1 : 1))) {
      const same = rows.filter((r) => r.topic_key === c.topic_key);
      if (same.some(isOpen)) continue;
      if (same.some((r) => r.status === 'rejected')) { // his rejection is final; report growth, never re-candidate
        out.suppressedRejected++;
        const verdictAt = same.filter((r) => r.status === 'rejected').map((r) => r.his_verdict_at).sort().pop();
        const grown = (c.members || []).filter((m) => Date.parse(m.created_at) > Date.parse(verdictAt)).map((m) => m.id);
        if (grown.length) out.growthSinceVerdict[c.topic_key] = grown;
        continue;
      }
      const resolved = same.filter((r) => r.status === 'resolved');
      if (resolved.length) { // a resolved topic re-files ONLY on evidence newer than the latest resolution
        const at = resolved.map((r) => r.resolved_at).sort().pop();
        const newer = c.topic_kind === 'questions'
          ? c.members.some((m) => Date.parse(m.created_at) > Date.parse(at))
          : c.entries.some((e) => e.date > vanDay(new Date(at)));
        if (!newer) continue;
      }
      fresh.push(c);
    }
    const open = rows.filter(isOpen).length;
    const room = Math.max(0, MAX_ENTRIES - open);
    if (fresh.length > room) out.capHit = true;
    const adding = fresh.slice(0, room);
    const at = now.toISOString();
    const newRows = adding.map((c, i) => ({
      id: padId(nextN + i), topic_kind: c.topic_kind, topic_key: c.topic_key, origin: c.origin, summary: c.summary,
      sources: c.sources, status: 'candidate', his_verdict_at: null, resolved_at: null, resolved_ref: null,
      created_at: at, history: [hist('candidate', 'filed by scan', at)],
    }));
    if (newRows.length) {
      commitRows(root, rows, [...rows, ...newRows]);
      writeFileSync(counterPath(root), `${padId(nextN + newRows.length)}\n`); // only after the rows landed
      for (const r of newRows) ledger(root, 'shortcoming-candidate', r.id, 'candidate filed');
    }
    out.added = newRows.map((r) => r.id);
    return { ok: true, ...out };
  }));
}

// ---------- mutations ----------
// Transcribes HIS verdict from chat. candidate -> accepted|rejected ONLY. --accept REQUIRES a non-empty note (the audit trail).
export function verdictShortcoming({ root, id, accept, note }) {
  return guard(() => withLock(root, () => {
    const text = note === undefined || note === null ? '' : String(note).replace(/\s+/g, ' ').trim();
    if (accept && !text) refuse('INVALID', 'accepting requires his transcribed note (what he decided)');
    const marked = text ? `${TRANSCRIBED_MARKER}: ${text}` : TRANSCRIBED_MARKER;
    if (marked.length > NOTE_MAX) refuse('INVALID', `note too long: marker + note must fit ${NOTE_MAX} chars (note max ${NOTE_MAX - TRANSCRIBED_MARKER.length - 2})`);
    const rows = readShortcomings(root);
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return refuse('NOT_FOUND', `no shortcoming ${id}`);
    const cur = rows[i];
    if (cur.status !== 'candidate') return refuse('BAD_TRANSITION', `${id} is ${cur.status}; a verdict needs candidate`);
    const at = clockOf(process.env).toISOString();
    const state = accept ? 'accepted' : 'rejected';
    const next = { ...cur, status: state, his_verdict_at: at, history: [...cur.history, hist(state, marked, at)] };
    const copy = [...rows]; copy[i] = next;
    commitRows(root, rows, copy);
    ledger(root, accept ? 'shortcoming-accepted' : 'shortcoming-rejected', id, state);
    return { ok: true, shortcoming: next };
  }));
}

// accepted -> resolved ONLY. ref = D-NNNN (format-checked, existence NOT verified) or a 1..120 char note (REQUIRED: no silent resolves).
export function resolveShortcoming({ root, id, ref }) {
  return guard(() => withLock(root, () => {
    const r0 = ref === undefined || ref === null ? '' : String(ref).replace(/\s+/g, ' ').trim();
    if (!r0) refuse('INVALID', 'resolve requires a D-NNNN id or a note');
    if (r0.length > NOTE_MAX) refuse('INVALID', `resolve note must be 1..${NOTE_MAX} chars`);
    const rows = readShortcomings(root);
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return refuse('NOT_FOUND', `no shortcoming ${id}`);
    const cur = rows[i];
    if (cur.status !== 'accepted') return refuse('BAD_TRANSITION', `${id} is ${cur.status}; resolve needs accepted`);
    const at = clockOf(process.env).toISOString();
    const next = { ...cur, status: 'resolved', resolved_at: at, resolved_ref: r0, history: [...cur.history, hist('resolved', DID_RE.test(r0) ? 'resolved by demand' : 'resolved by note', at)] };
    const copy = [...rows]; copy[i] = next;
    commitRows(root, rows, copy);
    ledger(root, 'shortcoming-resolved', id, 'resolved');
    return { ok: true, shortcoming: next };
  }));
}

// ---------- read-only list ----------
// LOCAL-ONLY display: re-runs the pure sig() over the source questions at READ time; falls back to q:<hash12> when a source is unavailable.
export function topicDisplay(row, questions) {
  if (row.topic_kind === 'pipeline') return row.topic_key.slice(2);
  const fallback = `q:${row.topic_key.slice(2, 14)}`;
  const byId = new Map((questions || []).map((q) => [q.id, q]));
  for (const id of row.sources.question_ids) {
    const q = byId.get(id);
    if (!q) continue;
    const s = sig(q.question);
    if (s !== null && questionTopicKey(s) === row.topic_key) return s;
  }
  return fallback;
}

export function listShortcomings(root, env = process.env) {
  return guard(() => {
    if (!existsSync(join(root, 'core'))) return refuse('NO_CORE', 'core/ directory missing');
    const rows = readShortcomings(root);
    let questions = [];
    try { questions = readQuestions(root); } catch { questions = []; } // display only: a corrupt funnel degrades to q:<hash> labels, never blocks the list
    const nowIso = clockOf(env).toISOString();
    const open = rows.filter(isOpen).length;
    return {
      ok: true,
      rows: rows.map((r) => ({
        id: r.id, status: r.status, topic: topicDisplay(r, questions), origin: r.origin,
        questions: r.sources.question_ids.length, codes: r.sources.reflexion_codes,
      })),
      awaitingVerdict: rows.filter((r) => r.status === 'candidate' && r.his_verdict_at === null && dayDiff(nowIso, r.created_at) > POLICY.pending_ttl_days).map((r) => r.id),
      recentlyResolved: rows.filter((r) => r.status === 'resolved' && dayDiff(nowIso, r.resolved_at) <= POLICY.pending_ttl_days).map((r) => r.id),
      openCount: open, maxEntries: MAX_ENTRIES, capWarning: open >= MAX_ENTRIES,
    };
  });
}

export function renderShortcomingsText(rep) {
  const L = rep.rows.length ? rep.rows.map((r) => `${r.id} [${r.status}] ${r.topic} :: ${r.questions} questions, codes ${r.codes.length ? r.codes.join(',') : 'none'}`) : ['no shortcomings recorded'];
  L.push('', `AWAITING-HIS-VERDICT (candidates older than ${POLICY.pending_ttl_days}d): ${rep.awaitingVerdict.length ? rep.awaitingVerdict.join(', ') : 'none'}`);
  L.push(`RECENTLY RESOLVED (${POLICY.pending_ttl_days}d): ${rep.recentlyResolved.length ? rep.recentlyResolved.join(', ') : 'none'}`);
  if (rep.capWarning) L.push('', `WARNING: capHit — ${rep.openCount}/${rep.maxEntries} open rows; a full ledger is a council decision (no auto-pruning).`);
  return L.join('\n');
}
