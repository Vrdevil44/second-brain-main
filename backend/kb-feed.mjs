// kb-feed.mjs — pure builders for the KB realtime dashboard backend feed
// (portal-face-design-2026-11-15.md section 7; tonight chain item 9).
// No IO, no imports: the box server reads the artefacts and feeds them
// here; every block names its artefact and stays ABSENT (null) when the
// artefact is missing or malformed — the payload never carries a
// placeholder for these fields.
//
//   buildMergeBlock     <- .brain/last-merge.json (parsed server-side)
//   buildGateBlock      <- last-merge.json `rejected` + inbox/rejected/ count
//   buildSemanticBlock  <- semantic-prod census via the ask module's
//                          indexInfo probe (embeddings index + corpus)
//   buildLearnBlock     <- .brain/health-learn.json (scripts/health-learn.mjs;
//                          ids and counts only, strictly validated)
//   parseAskLog         <- backend.log `portal-ask` lines
//   buildProcessesBlock <- the process-events builder's event stream
//   buildTrainingBlock  <- knowledge/ fact-id set difference (the refresh
//                          driver's own method) + RUNS.md tail date
//
// There is deliberately NO audit builder: no per-run doctor artefact
// exists on the box or in the repo (doctor output is transient in
// consolidate/CI logs), so health.audit stays absent rather than
// fabricated. The kb-feed tests pin that absence.

function validDateMs(s) {
  if (typeof s !== 'string' || !s) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

function count(x) {
  return typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null;
}

// .brain/last-merge.json: {at, merged, rejected, duplicates, ids[]}.
// Counts ride verbatim from the artefact; `facts` is the ids length and
// appears only when the artefact carries the ids array.
export function buildMergeBlock(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ms = validDateMs(raw.at);
  if (ms === null) return null;
  const merged = count(raw.merged);
  const rejected = count(raw.rejected);
  const duplicates = count(raw.duplicates);
  if (merged === null || rejected === null || duplicates === null) return null;
  const out = { at: new Date(ms).toISOString(), merged, rejected, duplicates };
  if (Array.isArray(raw.ids)) out.facts = raw.ids.length;
  return out;
}

function intCount(x) {
  return Number.isInteger(x) && x >= 0 ? x : null;
}

function strList(x) {
  return Array.isArray(x) && x.every((s) => typeof s === 'string') ? [...x] : null;
}

// .brain/health-learn.json (scripts/health-learn.mjs): what the brain knows
// it does not know. Strict: any malformed present piece nulls the whole
// block; optional sections (parked_questions, low_gravity) stay absent when
// the artefact omits them; only known keys are copied.
export function buildLearnBlock(raw) {
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  if (!isObj(raw)) return null;
  const ms = validDateMs(raw.generated_at);
  if (ms === null) return null;
  const { gaps, contradictions, weak } = raw;
  if (!isObj(gaps) || !isObj(contradictions) || !isObj(weak)) return null;

  if (!Array.isArray(gaps.domains)) return null;
  const domains = [];
  for (const d of gaps.domains) {
    if (!isObj(d) || typeof d.domain !== 'string' || !d.domain) return null;
    const nodes = intCount(d.nodes);
    const facts = intCount(d.facts);
    if (nodes === null || facts === null) return null;
    domains.push({ domain: d.domain, nodes, facts });
  }
  const thin = strList(gaps.thin_domains);
  if (!thin) return null;
  if (!isObj(gaps.stub_nodes) || !isObj(gaps.missing_places)) return null;
  const stubCount = intCount(gaps.stub_nodes.count);
  const stubIds = strList(gaps.stub_nodes.ids);
  const missCount = intCount(gaps.missing_places.count);
  const missNames = strList(gaps.missing_places.names);
  if (stubCount === null || !stubIds || missCount === null || !missNames) return null;

  if (!isObj(contradictions.superseded_wired)) return null;
  const swCount = intCount(contradictions.superseded_wired.count);
  const swIds = strList(contradictions.superseded_wired.fact_ids);
  if (swCount === null || !swIds) return null;
  const outContra = { superseded_wired: { count: swCount, fact_ids: swIds } };
  if ('parked_questions' in contradictions) {
    if (!isObj(contradictions.parked_questions)) return null;
    const pc = intCount(contradictions.parked_questions.count);
    if (pc === null) return null;
    outContra.parked_questions = { count: pc };
  }

  if (!isObj(weak.relationless_nodes)) return null;
  const rel = intCount(weak.relationless_nodes.count);
  if (rel === null) return null;
  const outWeak = {};
  if ('low_gravity' in weak) {
    if (!Array.isArray(weak.low_gravity)) return null;
    const lg = [];
    for (const e of weak.low_gravity) {
      if (!isObj(e) || typeof e.id !== 'string' || !e.id) return null;
      if (typeof e.gravity !== 'number' || !Number.isFinite(e.gravity) || e.gravity < 0 || e.gravity > 1) return null;
      lg.push({ id: e.id, gravity: e.gravity });
    }
    outWeak.low_gravity = lg;
  }
  outWeak.relationless_nodes = { count: rel };

  return {
    generated_at: new Date(ms).toISOString(),
    gaps: {
      domains,
      thin_domains: thin,
      stub_nodes: { count: stubCount, ids: stubIds },
      missing_places: { count: missCount, names: missNames },
    },
    contradictions: outContra,
    weak: outWeak,
  };
}

// Gate state: how many the last merge/gate run rejected (the same
// last-merge.json artefact) plus the size of the rejection pile
// (inbox/rejected/, counted server-side). Each half is independent.
export function buildGateBlock(input = {}) {
  const { mergeRaw, pile } = input && typeof input === 'object' ? input : {};
  const out = {};
  if (mergeRaw && typeof mergeRaw === 'object' && !Array.isArray(mergeRaw)) {
    const r = count(mergeRaw.rejected);
    if (r !== null) out.rejected_last_run = r;
  }
  const p = count(pile);
  if (p !== null) out.pile = p;
  return Object.keys(out).length ? out : null;
}

// Semantic corpus census, from the ask module's indexInfo probe over
// semantic-prod: index_rows (embeddings.jsonl rows for the live model),
// corpus facts (the active pool the ask reads), the model stamp, and
// the index file's mtime as `at`.
export function buildSemanticBlock(input = {}) {
  const { indexRows, corpusFacts, model, mtimeMs } = input && typeof input === 'object' ? input : {};
  const rows = count(indexRows);
  const facts = count(corpusFacts);
  if (rows === null || rows === 0 || facts === null || facts === 0) return null;
  if (typeof model !== 'string' || !model) return null;
  const out = { rows, facts, stamp: model };
  if (typeof mtimeMs === 'number' && Number.isFinite(mtimeMs) && mtimeMs > 0) {
    out.at = new Date(mtimeMs).toISOString();
  }
  return out;
}

// Ask activity from the backend log: `portal-ask` lines carry the
// buildAskLogPayload JSON ({at, status, total_ms, retrieval_ms, ...}).
// Only answered asks (status 200) count; `today` is the UTC day of
// nowMs. Null timings in the payload are omitted, never zeroed.
export function parseAskLog(text, nowMs) {
  if (typeof text !== 'string' || !text) return null;
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  let last = null;
  let lastMs = -1;
  let todayCount = 0;
  for (const line of text.split('\n')) {
    const i = line.indexOf('portal-ask ');
    if (i === -1) continue;
    let p = null;
    try { p = JSON.parse(line.slice(i + 'portal-ask '.length).trim()); } catch (e) { continue; }
    if (!p || typeof p !== 'object' || p.status !== 200) continue;
    const ms = validDateMs(p.at);
    if (ms === null) continue;
    if (p.at.slice(0, 10) === today) todayCount++;
    if (ms > lastMs) { lastMs = ms; last = p; }
  }
  if (!last) return null;
  const out = { last_at: new Date(lastMs).toISOString() };
  const total = count(last.total_ms);
  if (total !== null) out.last_total_ms = total;
  const retrieval = count(last.retrieval_ms);
  if (retrieval !== null) out.last_retrieval_ms = retrieval;
  out.today = todayCount;
  return out;
}

// Pipeline state summarised from the process-events builder's stream
// (buildEventStream output, served as live-state `activity`). Counts
// per kind plus the newest event; junk rows never reach the stream,
// but a bad timestamp is still dropped here rather than trusted.
export function buildProcessesBlock(events) {
  if (!Array.isArray(events) || !events.length) return null;
  const byKind = {};
  let total = 0;
  let lastMs = -1;
  let lastAt = null;
  let lastKind = null;
  for (const e of events) {
    if (!e || typeof e !== 'object' || typeof e.kind !== 'string' || !e.kind) continue;
    const ms = validDateMs(e.t);
    if (ms === null) continue;
    total++;
    byKind[e.kind] = (byKind[e.kind] || 0) + 1;
    if (ms >= lastMs) { lastMs = ms; lastAt = new Date(ms).toISOString(); lastKind = e.kind; }
  }
  if (!total) return null;
  return { total, by_kind: byKind, last_at: lastAt, last_kind: lastKind };
}

// The refresh driver's fact-id regex (embedding-refresh-driver.sh
// --check: git grep -o -E 'F-[0-9]{3,}' over knowledge/). Applied to
// full file text, exactly like the driver's grep.
const FACT_ID_RE = /F-\d{3,}/g;

export function extractFactIds(text) {
  if (typeof text !== 'string' || !text) return [];
  return [...new Set(text.match(FACT_ID_RE) || [])].sort();
}

// Training trigger state, the driver's own computation: facts merged
// since the last refresh = |current knowledge/ ids minus baseline
// knowledge/ ids| (a set difference, not a high-water mark), and the
// outer bound = last completed run + 7 days. Each field appears only
// when its inputs are grounded.
export function buildTrainingBlock(input = {}) {
  const { currentIds, baselineIds, lastRunAt } = input && typeof input === 'object' ? input : {};
  const out = {};
  const toSet = (x) => (x instanceof Set ? x : Array.isArray(x) ? new Set(x) : null);
  const cur = toSet(currentIds);
  const base = toSet(baselineIds);
  if (cur && base) {
    let n = 0;
    for (const id of cur) if (!base.has(id)) n++;
    out.facts_since_refresh = n;
  }
  const ms = validDateMs(lastRunAt);
  if (ms !== null) out.next_outer_date = new Date(ms + 7 * 24 * 3600 * 1000).toISOString();
  return Object.keys(out).length ? out : null;
}
