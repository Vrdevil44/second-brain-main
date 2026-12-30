// God-thread box store: validation, merge, and atomic file read/write.
import fs from "node:fs";
import path from "node:path";

export const THREAD_MAX = 500;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
let tmpCounter = 0;

const OP_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const OP_STATES = ["proposed", "merged", "not-applied", "unknown", "refused", "gate-refused"];

// Thread expansion (owner spec 2026-11-15): every stored turn carries its
// owner-facing kind tags, derived here from kind + quote so the record
// format is the same on every device and the learning machinery can group
// turns without re-deriving. Vocabulary: question, answer, reply, update,
// demand.
export function deriveThreadTags(kind, quote, question, answer) {
  if (kind === "brain") return ["demand"];
  if (kind === "op" || kind === "filed") return ["update"];
  if (kind === "refusal") return ["answer"];
  const tags = [quote ? "reply" : "question"];
  if (answer) tags.push("answer");
  return tags;
}
function capOrNull(v, n) {
  if (v === null || v === undefined) return null;
  return typeof v === "string" && v.length <= n ? v : false;
}
function validateOpMeta(o) {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  if (typeof o.opId !== "string" || !OP_ID_RE.test(o.opId)) return null;
  if (o.op !== "add" && o.op !== "create") return null;
  if (!OP_STATES.includes(o.state)) return null;
  const node = capOrNull(o.node, 200), title = capOrNull(o.title, 200), text = capOrNull(o.text, 4000);
  if (node === false || title === false || text === false) return null;
  const out = { opId: o.opId, op: o.op, node, title, text, state: o.state };
  const g = o.gate;
  if (g && typeof g === "object" && typeof g.pass === "boolean" && Array.isArray(g.codes)) {
    out.gate = { pass: g.pass, codes: g.codes.filter((c) => typeof c === "string").map((c) => c.slice(0, 64)).slice(0, 20) };
  }
  return out;
}

export function validateThreadRecord(r, now) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  if (typeof r.question !== "string" || typeof r.answer !== "string") return null;
  if (!r.question && !r.answer) return null;
  if (typeof r.id !== "string" || !ID_RE.test(r.id)) return null;
  let ts = (typeof r.ts === "number" && Number.isFinite(r.ts) && r.ts > 0) ? r.ts : now;
  if (ts > now + DAY_MS) ts = now;
  const out = {
    id: r.id,
    ts,
    kind: r.kind === "filed" || r.kind === "refusal" || r.kind === "brain" || r.kind === "op" ? r.kind : "ask",
    question: r.question.slice(0, 4000),
    caption: typeof r.caption === "string" ? r.caption.slice(0, 2000) : "",
    answer: r.answer.slice(0, 8000),
    thinker: typeof r.thinker === "string" ? r.thinker.slice(0, 200) : "",
    warnings: Array.isArray(r.warnings)
      ? r.warnings.filter((w) => typeof w === "string").map((w) => w.slice(0, 500)).slice(0, 20)
      : [],
    cites: [],
    archived: r.archived === true,
  };
  if (Array.isArray(r.cites)) {
    for (const c of r.cites) {
      if (out.cites.length >= 50) break;
      if (c && typeof c === "object" && typeof c.fid === "string" && c.fid) {
        out.cites.push({
          fid: c.fid.slice(0, 64),
          lit: c.lit === true,
          snippet: typeof c.snippet === "string" ? c.snippet.slice(0, 1000) : "",
          confidence: (typeof c.confidence === "number" && Number.isFinite(c.confidence)) ? c.confidence : null,
        });
      }
    }
  }
  const q = r.quote;
  if (q && typeof q === "object" && typeof q.question === "string" && typeof q.answer === "string") {
    out.quote = { question: q.question.slice(0, 300), answer: q.answer.slice(0, 300) };
  }
  out.tags = deriveThreadTags(out.kind, out.quote || null, out.question, out.answer);
  if (typeof r.commitHref === "string" && /^https:\/\/github\.com\//.test(r.commitHref) && r.commitHref.length <= 500) {
    out.commitHref = r.commitHref;
    out.commitLabel = typeof r.commitLabel === "string" ? r.commitLabel.slice(0, 120) : "View commit on GitHub";
  }
  if (r.kind === "op") {
    const o = validateOpMeta(r.op);
    if (!o) return null;
    out.op = o;
  }
  if (typeof r.source === "string" && r.source) out.source = r.source.slice(0, 40);
  if (r.filedThis === true) out.filedThis = true;
  return out;
}

// Two call shapes: (arrayA, arrayB, clearedAt) -> array (legacy); ({records, dropped_total},
// {records, dropped_total}, clearedAt) -> {records, dropped_total}, where dropped_total is the
// larger of the two inputs plus whatever this merge's own cap trim removed.
export function mergeThreadRecords(existing, incoming, clearedAt) {
  const wrapped = (x) => x && typeof x === "object" && !Array.isArray(x) && Array.isArray(x.records);
  if (wrapped(existing) || wrapped(incoming)) {
    const a = wrapped(existing) ? existing : { records: existing };
    const b = wrapped(incoming) ? incoming : { records: incoming };
    const { records, trimmed } = mergeCore(a.records, b.records, clearedAt);
    const n = (x) => (Number.isFinite(x.dropped_total) && x.dropped_total > 0 ? Math.floor(x.dropped_total) : 0);
    return { records, dropped_total: Math.max(n(a), n(b)) + trimmed };
  }
  return mergeCore(existing, incoming, clearedAt).records;
}

function mergeCore(existing, incoming, clearedAt) {
  const byId = new Map();
  const brainAnswers = new Set();
  for (const r of existing || []) {
    byId.set(r.id, r);
    if (r.kind === "brain") brainAnswers.add(r.answer);
  }
  for (const r of incoming || []) {
    // Brain turns dedupe on answer text: two devices may raise the same demand.
    if (r.kind === "brain") {
      if (brainAnswers.has(r.answer)) continue;
      brainAnswers.add(r.answer);
    }
    const prev = byId.get(r.id);
    if (prev) {
      const merged = Object.assign({}, r, { archived: !!(prev.archived || r.archived) });
      if (prev.filedThis === true || r.filedThis === true) merged.filedThis = true;
      else delete merged.filedThis;
      byId.set(r.id, merged);
    } else {
      byId.set(r.id, r);
    }
  }
  let all = [...byId.values()];
  if (clearedAt > 0) all = all.filter((r) => !(r.ts <= clearedAt));
  all = all.map((r, i) => ({ r, i })).sort((a, b) => (a.r.ts - b.r.ts) || (a.i - b.i)).map((x) => x.r);
  return { records: all.slice(-THREAD_MAX), trimmed: Math.max(0, all.length - THREAD_MAX) };
}

export function readThreadFile(file) {
  const empty = { records: [], cleared_at: 0, updated_at: null };  // pinned shape: no dropped_total on the fallback; consumers default to 0
  try {
    const p = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!p || typeof p !== "object" || Array.isArray(p) || !Array.isArray(p.records)) return empty;
    return {
      records: p.records.filter((r) => r && typeof r === "object" && typeof r.id === "string"),
      cleared_at: typeof p.cleared_at === "number" ? p.cleared_at : 0,
      updated_at: typeof p.updated_at === "string" ? p.updated_at : null,
      dropped_total: Number.isFinite(p.dropped_total) && p.dropped_total > 0 ? Math.floor(p.dropped_total) : 0,
    };
  } catch (e) {
    return empty;
  }
}

export function writeThreadFile(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const all = state.records || [];
  const trimmed = Math.max(0, all.length - THREAD_MAX);
  // Persisted in the envelope: the larger of the file's own total and the caller's copy (a merge
  // may already have counted its own trim), plus whatever this write's cap trim removes.
  const passed = Number.isFinite(state.dropped_total) && state.dropped_total > 0 ? Math.floor(state.dropped_total) : 0;
  const prior = Math.max(readThreadFile(file).dropped_total || 0, passed);
  const out = {
    version: 1,
    updated_at: new Date().toISOString(),
    // Not `| 0`: that truncates epoch-ms to 32 bits.
    cleared_at: Number.isFinite(state.cleared_at) ? Math.floor(state.cleared_at) : 0,
    dropped_total: prior + trimmed,
    records: all.slice(-THREAD_MAX),
  };
  const tmp = file + ".tmp-" + process.pid + "-" + (++tmpCounter);
  fs.writeFileSync(tmp, JSON.stringify(out), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return out;
}
