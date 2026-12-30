// question-store — Phase 5E question funnel store: core/demand-questions.jsonl. Zero deps, deterministic, NO model calls, NO network.
// The brain's own questions: where they land, how they get queued, asked, answered, and surfaced. Questions TO HIM are
// queued only — Max asks him in chat (numbered, layman). Nothing here auto-sends anything, ever.
//
// INVARIANTS: (1) rows are never deleted — a stale question is surfaced by the sweep, never removed or auto-sent;
// (2) answers are transcriptions, never approval tokens and never fact writes — answering a linked question never
// touches the demand; (3) every function takes {root}; nothing pins the real repo; (4) refusals are
// {ok:false, code, reason} and leave no partial state; (5) ledger rows carry ids + FIXED notes only, never question or
// answer text; (6) this module never imports demands.mjs — linked_demand_id is FORMAT-checked only (a demand id that
// does not exist is NOT detected here; the asks_him derivation in demands.mjs passes already-validated fields in,
// never recomputed).
// PRIVACY: question/answer text must never reach a model/API sink without assertQuestionEgress() first (fails closed).
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { POLICY } from './core.mjs';
import { classify, assertEgressAllowed, CLASS_ORDER } from './classify.mjs';
import { appendNodeLedger } from './node-lifecycle.mjs';
import { acquireLock } from './node-observer-state.mjs';

// Reused, never hardcoded: the pending TTL is the funnel default until it gets its own POLICY key (a one-line change
// here). The value is stored per row at filing, so a later policy change never retroactively shifts old questions.
export const DEFAULT_QUESTION_TTL_DAYS = POLICY.pending_ttl_days;

export const ASKED_TO = ['max', 'devhouse', 'self'];
export const PRIORITIES = ['high', 'normal', 'low'];
export const QUESTION_STATES = ['queued', 'asked', 'answered', 'parked', 'awaiting-landing'];
export const QUESTION_SOURCES = ['max', 'devhouse', 'core'];
// S1 (self-growth design §A1/A6, ◆7/12/14): core filing cap per pass, weekly asks-him cap.
export const CORE_FILING_CAP = 5;
export const WEEKLY_ASKS_HIM_CAP = 3;
export const MOST_SENSITIVE = CLASS_ORDER[CLASS_ORDER.length - 1];
const NOTE_MAX = 120;
const QUESTION_MAX = 500;
const ANSWER_MAX = 1000;
const ROW_KEYS = ['id', 'question', 'answer', 'asked_to', 'priority', 'state', 'ttl_days', 'created_at', 'answered_at', 'linked_demand_id', 'ev', 'class', 'source', 'history'];
const QID_RE = /^Q-\d{4,}$/;
const DID_RE = /^D-\d{4,}$/; // format only — existence is NOT verified (no demands.mjs import, by design)
const EV_RE = /^[A-Za-z0-9][A-Za-z0-9._/#:-]{0,199}$/; // ids and page paths only, never fact text (mirrors demands.mjs)
const ISO_RE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const storePath = (root) => join(root, 'core', 'demand-questions.jsonl');
export const questionCounterPath = (root) => join(root, '.brain', 'next-question-id');
export const questionLockPath = (root) => join(root, '.brain', 'questions.lock');

export class QuestionStoreError extends Error { constructor(code, reason) { super(reason); this.name = 'QuestionStoreError'; this.code = code; } }
const refuse = (code, reason) => { throw new QuestionStoreError(code, reason); };
const guard = (fn) => {
  try { return fn(); } catch (e) { if (e instanceof QuestionStoreError) return { ok: false, code: e.code, reason: e.message }; throw e; }
};
const rank = (c) => CLASS_ORDER.indexOf(c);
const highest = (a, b) => (rank(b) > rank(a) ? b : a);

// ---------- S1: dedupe key, per-pass counts, ISO week ----------
// normalizeQuestionKey(question, entity): the dedupe key (◆7). Lowercased,
// whitespace-collapsed, punctuation-stripped. With an entity the key IS the
// entity: the same thing asked two ways is one question; without one the key
// is the normalized question text.
const normalizeText = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
export function normalizeQuestionKey(question, entity = null) {
  const e = normalizeText(entity ?? '');
  return e || normalizeText(question ?? '');
}

// The row schema (ROW_KEYS) carries neither the filing entity nor the pass, so
// S1 keeps two small sidecar maps in .brain (tmp-file + rename, like the
// counter): question id -> dedupe key, and passId -> core filings this pass.
// Both are read inside the questions lock, written only after the row lands;
// a refusal writes neither, so no partial state.
const dedupeKeysPath = (root) => join(root, '.brain', 'question-dedupe-keys.json');
const coreFilingCountsPath = (root) => join(root, '.brain', 'core-filing-counts.json');
function readJsonMap(path, label) {
  if (!existsSync(path)) return {};
  let data;
  try { data = JSON.parse(readFileSync(path, 'utf8')); } catch { return refuse('STORE_CORRUPT', `${label} unparseable; refusing rather than guessing`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return refuse('STORE_CORRUPT', `${label} is not an object; refusing rather than guessing`);
  return data;
}
function writeJsonMap(path, obj) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  renameSync(tmp, path);
}

// ISO week key (YYYY-Www, Monday-start): the weekly asks-him cap (◆12) counts
// 'max' rows created in the same ISO week as now.
function isoWeekKey(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3); // Thursday of this week
  const year = d.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week1Thu = new Date(Date.UTC(year, 0, 4 - ((jan4.getUTCDay() + 6) % 7) + 3));
  const week = 1 + Math.round((d.getTime() - week1Thu.getTime()) / (7 * 86400000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

// ---------- validation ----------
// validateQuestion(q) -> {ok:true} | {ok:false, errors:[...]} ; deterministic, strict (unknown keys refused).
export function validateQuestion(q) {
  const e = [];
  if (!q || typeof q !== 'object' || Array.isArray(q)) return { ok: false, errors: ['row is not an object'] };
  for (const k of Object.keys(q)) if (!ROW_KEYS.includes(k)) e.push(`unknown key "${k}"`);
  if (typeof q.id !== 'string' || !QID_RE.test(q.id)) e.push('id must match Q-NNNN');
  if (typeof q.question !== 'string' || q.question.trim().length < 1 || q.question.length > QUESTION_MAX) e.push(`question must be 1..${QUESTION_MAX} chars`);
  if (!(q.answer === null || (typeof q.answer === 'string' && q.answer.trim().length >= 1 && q.answer.length <= ANSWER_MAX))) e.push(`answer must be null or 1..${ANSWER_MAX} chars`);
  if (!ASKED_TO.includes(q.asked_to)) e.push(`asked_to must be one of ${ASKED_TO.join('|')}`);
  if (!PRIORITIES.includes(q.priority)) e.push(`priority must be one of ${PRIORITIES.join('|')}`);
  if (!QUESTION_STATES.includes(q.state)) e.push(`state must be one of ${QUESTION_STATES.join('|')}`);
  if (typeof q.ttl_days !== 'number' || !Number.isInteger(q.ttl_days) || q.ttl_days < 1 || q.ttl_days > 365) e.push('ttl_days must be an integer 1..365');
  if (typeof q.created_at !== 'string' || !ISO_RE.test(q.created_at) || Number.isNaN(Date.parse(q.created_at))) e.push('created_at must be an ISO date');
  if (!(q.answered_at === null || (typeof q.answered_at === 'string' && ISO_RE.test(q.answered_at) && !Number.isNaN(Date.parse(q.answered_at))))) e.push('answered_at must be null or an ISO date');
  if (!(q.linked_demand_id === null || (typeof q.linked_demand_id === 'string' && DID_RE.test(q.linked_demand_id)))) e.push('linked_demand_id must be null or D-NNNN');
  if (!Array.isArray(q.ev) || q.ev.some((x) => typeof x !== 'string' || !EV_RE.test(x))) e.push('ev must be an array of id/path pointers (no free text)');
  if (!CLASS_ORDER.includes(q.class)) e.push(`class must be one of ${CLASS_ORDER.join('|')}`);
  if (!QUESTION_SOURCES.includes(q.source)) e.push(`source must be one of ${QUESTION_SOURCES.join('|')}`);
  if (!Array.isArray(q.history) || q.history.length < 1) e.push('history must be a non-empty array');
  else q.history.forEach((h, i) => {
    if (!h || typeof h !== 'object' || Array.isArray(h) || Object.keys(h).sort().join() !== 'at,note,state') e.push(`history[${i}] must be exactly {state, at, note}`);
    else if (!QUESTION_STATES.includes(h.state) || typeof h.at !== 'string' || Number.isNaN(Date.parse(h.at)) || typeof h.note !== 'string' || h.note.length > NOTE_MAX) e.push(`history[${i}] malformed`);
  });
  return e.length ? { ok: false, errors: e } : { ok: true };
}

// Fail-closed classification, the demands.mjs classifyDemand precedent: a throw or a value outside the enum becomes
// the MOST sensitive class. classifyFn is injectable for tests only.
export function classifyQuestion({ question }, classifyFn = classify) {
  try {
    const c = classifyFn({ text: String(question) })?.class;
    return CLASS_ORDER.includes(c) ? c : MOST_SENSITIVE;
  } catch { return MOST_SENSITIVE; }
}

// The sanctioned gate for any FUTURE path that sends question/answer text to a model/API sink (none exists in 5E).
// Re-classifies the question + answer and never lets the result drop below the stored class. Throws EgressError.
export function assertQuestionEgress(question, sink, opts = {}) {
  return assertEgressAllowed({ id: question.id, text: `${question.question}\n${question.answer ?? ''}`, user_tag: question.class }, sink, opts);
}

// ---------- store ----------
// A missing file is an empty store (reads never write). An unparseable or schema-invalid row throws: a reader that skips
// rows would hide a corrupt question, and a writer that rewrites around one would destroy it.
export function readQuestions(root) {
  const p = storePath(root);
  if (!existsSync(p)) return [];
  const seen = new Set();
  return readFileSync(p, 'utf8').split('\n').map((l, i) => ({ l, n: i + 1 })).filter(({ l }) => l.trim()).map(({ l, n }) => {
    let r;
    try { r = JSON.parse(l); } catch { return refuse('STORE_CORRUPT', `core/demand-questions.jsonl:${n} unparseable; refusing rather than skipping rows`); }
    const v = validateQuestion(r);
    if (!v.ok) return refuse('STORE_CORRUPT', `core/demand-questions.jsonl:${n} invalid: ${v.errors.join('; ')}`);
    if (seen.has(r.id)) return refuse('STORE_CORRUPT', `core/demand-questions.jsonl:${n} duplicate id ${r.id}`);
    seen.add(r.id);
    return r;
  });
}

// Metadata-only projection read (births 2, sanctioned): the ONE path by which another script
// (build-graph) may consume the store. Returns ONLY projection fields — question/answer text is
// stripped here, inside the sanctioned reader, so no consumer can ever receive it. Tolerant by
// design (the public build must not fail on a corrupt line): unreadable file -> zero rows and
// warnings:1; malformed or non-object lines are skipped and counted. Dedupes by id, first wins.
export function readQuestionMetadata(root) {
  const p = storePath(root);
  if (!existsSync(p)) return { rows: [], warnings: 0 };
  let text;
  try { text = readFileSync(p, 'utf8'); } catch { return { rows: [], warnings: 1 }; }
  const rows = []; const seen = new Set(); let warnings = 0;
  for (const line of text.replace(/^\uFEFF/, '').split('\n')) {
    const t = line.replace(/\r$/, '').trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { warnings++; continue; }
    if (!r || typeof r !== 'object' || Array.isArray(r)) { warnings++; continue; }
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    if (!id) { warnings++; continue; }
    if (seen.has(id)) { warnings++; continue; }
    seen.add(id);
    const str = (v) => (typeof v === 'string' ? v.trim() : '');
    rows.push({ id, state: str(r.state), priority: str(r.priority) || 'normal', asked_to: str(r.asked_to), created_at: str(r.created_at), linked_demand_id: str(r.linked_demand_id) || null });
  }
  return { rows, warnings };
}

// Mutations are tmp-file + rename (all-or-nothing) — NOT appends, because row content changes on mark-asked/answer.
// History is what stays append-only.
export function writeQuestions(root, rows) {
  const p = storePath(root);
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  renameSync(tmp, p);
}

const idNum = (id) => Number(id.slice(2));
const padId = (n) => `Q-${String(n).padStart(4, '0')}`;

// .brain/next-question-id holds "Q-NNNN". Missing => max(existing ids)+1 — .brain/ is gitignored, so a fresh clone has
// rows but no counter (ids are never reused). Non-numeric content throws. Heal-don't-block (NOT the demands
// COUNTER_MISMATCH throw): a counter at or below an existing id (crash between row write and counter write) heals to
// max+1 instead of blocking every future question.
function nextQuestionId(root, rows) {
  const maxUsed = rows.reduce((m, r) => Math.max(m, idNum(r.id)), 0);
  const p = questionCounterPath(root);
  if (!existsSync(p)) return padId(maxUsed + 1);
  const m = /^Q-(\d{4,})\s*$/.exec(readFileSync(p, 'utf8'));
  if (!m) return refuse('COUNTER_CORRUPT', '.brain/next-question-id is not Q-NNNN; refusing to guess an id');
  return padId(Math.max(Number(m[1]), maxUsed + 1));
}

export function withQuestionsLock(root, fn) {
  mkdirSync(join(root, '.brain'), { recursive: true });
  const release = acquireLock(questionLockPath(root));
  if (!release) return refuse('QUESTION_LOCK_HELD', '.brain/questions.lock held; remove only if no questions command is running');
  try { return fn(); } finally { release(); }
}

const ledger = (root, event, id, note) => appendNodeLedger(root, { event, ids: [id], note });
const histEntry = (state, note, at) => ({ state, at, note });

// ---------- ask ----------
// Manual filing: Max, the dev house, and (post-promotion) the core all file through this one path, the same states,
// the same TTL. ev is [] — there is no --ev flag; derived questions copy the demand's ev via prepareQuestion.
export function askQuestion({ root, question, askedTo, priority = 'normal', ttlDays, demandId = null, source = 'max' }) {
  return guard(() => withQuestionsLock(root, () => {
    // S1: 'core' is a valid row source (validateQuestion accepts it) but the
    // core files ONLY via fileCoreQuestion — the caps + dedupe live there, and
    // letting the manual path file source 'core' would bypass all of them.
    // (The CLI usage already documents --source max|devhouse for this path.)
    if (source === 'core') return refuse('INVALID', "source 'core' files via fileCoreQuestion only (caps + dedupe enforced there)");
    const rows = readQuestions(root);
    const id = nextQuestionId(root, rows);
    const at = nowDate().toISOString();
    const row = {
      id, question: String(question), answer: null, asked_to: askedTo, priority, state: 'queued',
      ttl_days: ttlDays === undefined ? DEFAULT_QUESTION_TTL_DAYS : ttlDays,
      created_at: at, answered_at: null, linked_demand_id: demandId, ev: [],
      class: classifyQuestion({ question: String(question) }), source,
      history: [histEntry('queued', 'filed', at)],
    };
    const v = validateQuestion(row);
    if (!v.ok) return refuse('INVALID', v.errors.join('; '));
    writeQuestions(root, [...rows, row]);
    writeFileSync(questionCounterPath(root), `${padId(idNum(id) + 1)}\n`); // only after the row landed
    ledger(root, 'question-queued', id, 'filed');
    return { ok: true, question: row };
  }));
}

// ---------- S1: core filing (design §A1, ◆1/7/12/14) ----------
// fileCoreQuestion: the core's filing path (core-think, gap detector). Mirrors
// askQuestion/prepareQuestion: same row shape, same TTL, source 'core',
// asked_to 'self' for researchable, 'max' for asks-him. class is inherited
// scope (◆1): sourceClass raised by classification, never lowered. Enforces
// the per-pass core filing cap (◆14), dedupe against open AND answered rows
// (◆7), and the weekly asks-him cap (◆12, 'max' only). Every refusal happens
// before any write: no row, no counter bump, no sidecar bump, no ledger row.
export function fileCoreQuestion({ root, question, askedTo, priority = 'normal', entity = null, sourceClass = 'general', passId, ttlDays }) {
  return guard(() => withQuestionsLock(root, () => {
    if (typeof passId !== 'string' || !passId.trim()) return refuse('INVALID', 'passId is required (the core filing cap is per pass)');
    if (!CLASS_ORDER.includes(sourceClass)) return refuse('INVALID', `sourceClass must be one of ${CLASS_ORDER.join('|')}`);
    const rows = readQuestions(root);
    const id = nextQuestionId(root, rows);
    const at = nowDate().toISOString();
    const row = {
      id, question: String(question), answer: null, asked_to: askedTo, priority, state: 'queued',
      ttl_days: ttlDays === undefined ? DEFAULT_QUESTION_TTL_DAYS : ttlDays,
      created_at: at, answered_at: null, linked_demand_id: null, ev: [],
      class: highest(sourceClass, classifyQuestion({ question: String(question) })), source: 'core',
      history: [histEntry('queued', 'filed', at)],
    };
    const v = validateQuestion(row);
    if (!v.ok) return refuse('INVALID', v.errors.join('; '));
    // Dedupe (◆7): same entity (stored key) or same question text, against every
    // row — open, parked, and answered alike. A re-filing never mints a second row.
    const key = normalizeQuestionKey(question, entity);
    const textKey = normalizeQuestionKey(question);
    const keys = readJsonMap(dedupeKeysPath(root), '.brain/question-dedupe-keys.json');
    const dup = rows.find((r) => {
      const rk = keys[r.id] ?? normalizeQuestionKey(r.question);
      return rk === key || normalizeQuestionKey(r.question) === textKey;
    });
    if (dup) return refuse('DUPLICATE_QUESTION', `${dup.id} already asks this (key "${key}"); refusing a second row`);
    // Per-pass cap (◆14).
    const counts = readJsonMap(coreFilingCountsPath(root), '.brain/core-filing-counts.json');
    const filedThisPass = counts[passId] ?? 0;
    if (filedThisPass >= CORE_FILING_CAP) return refuse('CORE_FILING_CAP', `core filing cap ${CORE_FILING_CAP} reached for pass ${passId}`);
    // Weekly asks-him cap (◆12): at most 3 'max' questions surface per ISO week.
    if (askedTo === 'max') {
      const week = isoWeekKey(nowDate());
      const surfaced = rows.filter((r) => r.asked_to === 'max' && isoWeekKey(new Date(r.created_at)) === week).length;
      if (surfaced >= WEEKLY_ASKS_HIM_CAP) return refuse('WEEKLY_CAP', `weekly asks-him cap ${WEEKLY_ASKS_HIM_CAP} reached for ${week}`);
    }
    writeQuestions(root, [...rows, row]);
    writeFileSync(questionCounterPath(root), `${padId(idNum(id) + 1)}\n`); // only after the row landed
    writeJsonMap(dedupeKeysPath(root), { ...keys, [id]: key });
    writeJsonMap(coreFilingCountsPath(root), { ...counts, [passId]: filedThisPass + 1 });
    ledger(root, 'question-queued', id, 'filed');
    return { ok: true, question: row };
  }));
}

// ---------- 5E §3 derivation ----------
// prepareQuestion builds (but does not write) the question a demand filed with --asks-him derives. The caller MUST
// hold the questions lock — demands.mjs takes it INSIDE the demands lock (order demands -> questions, always; this
// module never takes demands.lock, so there is no cycle, no double-lock). Returns {ok:true, rows, question,
// nextCounter}; throws QuestionStoreError on ANY deterministic failure, BEFORE any write (prepare-then-commit): a
// corrupt .brain/next-question-id refuses before a single byte is written. The class/ev/source are copied from the
// already-validated demand row — never recomputed, so the question cannot drift from the demand.
export function prepareQuestion({ root, demand, now }) {
  const rows = readQuestions(root);
  const id = nextQuestionId(root, rows);
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  const question = {
    id, question: `Demand ${demand.id} needs him: ${String(demand.statement).slice(0, 400)}`,
    answer: null, asked_to: 'max', priority: 'high', state: 'queued',
    ttl_days: DEFAULT_QUESTION_TTL_DAYS, created_at: at, answered_at: null,
    linked_demand_id: demand.id, ev: [...demand.ev], class: demand.class, source: demand.source,
    history: [histEntry('queued', 'filed', at)],
  };
  const v = validateQuestion(question);
  if (!v.ok) refuse('INVALID', `derived question invalid: ${v.errors.join('; ')}`);
  try { mkdirSync(join(root, 'core'), { recursive: true }); } catch (e) { refuse('QUESTION_WRITE_FAILED', `could not ensure core/ exists: ${e.message}`); }
  return { ok: true, rows, question, nextCounter: `${padId(idNum(id) + 1)}\n` };
}

// ---------- lifecycle ----------
// mark-asked: queued -> asked ONLY. The question leaves the queue as a real ask — in chat for him, in the dev-house
// channel for devhouse. History notes are fixed templates; no question or answer text ever lands in history or ledger.
export function markAskedQuestion({ root, id }) {
  return guard(() => withQuestionsLock(root, () => {
    const rows = readQuestions(root);
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return refuse('NOT_FOUND', `no question ${id}`);
    const cur = rows[i];
    if (cur.state !== 'queued') return refuse('BAD_TRANSITION', `${id} is ${cur.state}; mark-asked needs queued`);
    const at = nowDate().toISOString();
    const next = { ...cur, state: 'asked', history: [...cur.history, histEntry('asked', 'asked', at)] };
    const v = validateQuestion(next);
    if (!v.ok) return refuse('INVALID', v.errors.join('; '));
    rows[i] = next;
    writeQuestions(root, rows);
    ledger(root, 'question-asked', id, 'asked');
    return { ok: true, question: next };
  }));
}

// answer: queued|asked -> answered (terminal). Records a TRANSCRIPTION of what was said in response — NOT an approval
// token, NOT a constitution change, NOT a fact write. If the answer holds new information about him, it routes through
// the Phase 3 validation gate as pending (the normal R5 path), never straight from the funnel into facts. Answering a
// linked question never touches the demand: no state change, no ledger row on the demand. There is no reopen: an
// answer that raises more questions is filed as a NEW question (append-only discipline).
export function answerQuestion({ root, id, text }) {
  return guard(() => withQuestionsLock(root, () => {
    const answer = String(text ?? '');
    if (!answer.trim() || answer.length > ANSWER_MAX) return refuse('INVALID', `answer must be 1..${ANSWER_MAX} chars`);
    const rows = readQuestions(root);
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return refuse('NOT_FOUND', `no question ${id}`);
    const cur = rows[i];
    if (cur.state !== 'queued' && cur.state !== 'asked') return refuse('BAD_TRANSITION', `${id} is ${cur.state}; answer needs queued or asked`);
    // Re-classify at answer time: the answer text is the sensitive part. The stored class never drops — without this a
    // sensitive-health answer would sit under general and a future class-gated sink could leak it.
    const cls = highest(cur.class, classifyQuestion({ question: answer }));
    const at = nowDate().toISOString();
    const next = { ...cur, state: 'answered', answer, answered_at: at, class: cls, history: [...cur.history, histEntry('answered', 'answered', at)] };
    const v = validateQuestion(next);
    if (!v.ok) return refuse('INVALID', v.errors.join('; '));
    rows[i] = next;
    writeQuestions(root, rows);
    ledger(root, 'question-answered', id, 'answered');
    return { ok: true, question: next };
  }));
}

// ---------- S1 lifecycle: parked + awaiting-landing (design §A1/A6, ◆10/14) ----------
// One shared transition: fixed history notes only, never question text.
// NOTE (S1 judgment call): unlike mark-asked/answer, these transitions write NO
// ledger row — the ledger's closed EVENTS enum lives in question-events.mjs
// (outside this lane's allowed files), which knows only
// question-queued|asked|answered; inventing a new event name here would throw.
// The row's own history entry is the audit trail for park/unpark/pull. If the
// driver wants ledger coverage, the three names belong in question-events.mjs.
// answerQuestion above already refuses from 'awaiting-landing' — it allows
// queued|asked only, and the landing rule that answers from awaiting-landing
// (ev + target node) is S2, not S1.
function transitionQuestion({ root, id, from, to, note }) {
  return guard(() => withQuestionsLock(root, () => {
    const rows = readQuestions(root);
    const i = rows.findIndex((r) => r.id === id);
    if (i < 0) return refuse('NOT_FOUND', `no question ${id}`);
    const cur = rows[i];
    if (!from.includes(cur.state)) return refuse('BAD_TRANSITION', `${id} is ${cur.state}; ${to} needs ${from.join(' or ')}`);
    const at = nowDate().toISOString();
    const next = { ...cur, state: to, history: [...cur.history, histEntry(to, note, at)] };
    const v = validateQuestion(next);
    if (!v.ok) return refuse('INVALID', v.errors.join('; '));
    rows[i] = next;
    writeQuestions(root, rows);
    return { ok: true, question: next };
  }));
}

// park: queued|asked|awaiting-landing -> parked. Parked is terminal unless Max
// unparks it manually: no ask, no answer, no re-park while parked.
export function parkQuestion({ root, id }) {
  return transitionQuestion({ root, id, from: ['queued', 'asked', 'awaiting-landing'], to: 'parked', note: 'parked' });
}

// unpark: parked -> queued (manual, Max only). The question is askable again.
export function unparkQuestion({ root, id }) {
  return transitionQuestion({ root, id, from: ['parked'], to: 'queued', note: 'unparked' });
}

// markAwaitingLanding: queued -> awaiting-landing, on pull. A pull in flight is
// never re-picked and never answered by transcription (that is the S2 landing rule).
export function markAwaitingLanding({ root, id }) {
  return transitionQuestion({ root, id, from: ['queued'], to: 'awaiting-landing', note: 'pulled' });
}

// read-only views (a corrupt store refuses; absence is empty)
export function listQuestions({ root, state, askedTo, priority }) {
  return guard(() => ({
    ok: true,
    questions: readQuestions(root).filter((r) => (!state || r.state === state) && (!askedTo || r.asked_to === askedTo) && (!priority || r.priority === priority)),
  }));
}

export function getQuestion({ root, id }) {
  return guard(() => {
    const q = readQuestions(root).find((r) => r.id === id);
    return q ? { ok: true, question: q } : refuse('NOT_FOUND', `no question ${id}`);
  });
}
