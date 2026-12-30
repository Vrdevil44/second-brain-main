// retrieval-core — the ONE pure ranking core behind the retrieval door (Wave 4, Option A).
//
// Consumed by scripts/lookup.mjs (the door) and by the ask bundle (local-max/ask/v1/ask.mjs,
// synced into the bundle by `node scripts/local-max-ask.mjs --build`, exactly like
// local-max-shared.mjs and write-gate.mjs). Dependency-free BY DESIGN: no imports at all, no
// filesystem, no network, no clock except localDate() as a default. Callers load facts and
// vectors; this module only parses, filters and ranks. It reads nothing, so it cannot widen
// what either consumer can reach.
//
// What lives here: tokenising, alias expansion, fact-line parsing, status / stub / echo /
// stale classification, RRF + coverage blend + relative floor + echo/stale reserves + widen
// (rankFacts), and the door-only helpers (stubTarget, unrecordedVerdict).
// What does NOT: corpus layout and refusals (ask), embeddings I/O, rerank, CLI (door).
//
// FROZEN for ask: the hit shape {fid, snippet, score, confidence?, echo?, stale?, window_note?}
// and rankFacts' behaviour are byte-equivalent to the retrieveFacts body this was lifted from
// (test/retrieval-core-equivalence.test.mjs diffs them against the pre-extraction ask.mjs).

// ---- ranking constants (one exported object; report every change) --------------------------
export const RETRIEVAL_FLOOR = {
  relative: 0.55,        // a hit under 55% of the top blended score is dropped...
  coverageBoost: 0.02,   // ...unless it literally contains a query word. Boost per fraction of query words covered.
};
export const RANK = {
  rrfK: 60,              // rank-fusion constant (same as lookup's RRF_K)
  keywordTop: 40,        // keyword candidates fed to fusion
  semanticTop: 40,       // semantic candidates fed to fusion
  cosineFloor: 0.3,      // ask's semantic cosine floor
  widenBelow: 3,         // widen-before-nothing when fewer hits survive
};
// Door-only "Unrecorded" gate. Tuned on the golden set (see claude-wave4-build.md); ask never calls it.
export const UNRECORDED = {
  coverageFloor: 0.5,    // idf-weighted share of the query the top hits must cover literally
  cosineAccept: 0.6,     // a semantic match this strong is accepted without literal coverage (UNTUNED: no embeddings in the build env)
  topN: 8,               // hits whose text may jointly cover the query (= ask's topK)
};

export const STOP = new Set(['what', 'when', 'where', 'which', 'who', 'whom', 'this', 'that', 'with', 'from', 'have',
  'has', 'had', 'were', 'been', 'will', 'would', 'there', 'their', 'about', 'your', 'does', 'did', 'the', 'and',
  'for', 'are', 'was', 'you', 'his', 'her', 'how', 'why', 'can', 'tell', 'me']);
export const INACTIVE = new Set(['superseded', 'retracted', 'retired', 'archived', 'dormant']);
export const KNOWN_STATES = new Set(['active', 'contested', 'superseded', 'dormant', 'retracted', 'retired', 'archived']);
export const FID_RE = /^F-\d+$/;
// Pointer stubs carry no answer content. Mirrors isStubText in scripts/build-graph.mjs (the one repo
// definition; build-graph keeps its own copy because it is not dependency-shared with the bundle).
export const isStubText = (text) => /^Moved:/.test(text) || /^Pointer only:/.test(text)
  || ((/^Superseded\b/.test(text) || /^Closed:/.test(text)) && /canonical F-\d+/.test(text));

// A5: the validity window in a fact head, `valid:FROM..TO` with either side `none` (open).
// Returns {from, to} (null side = open) or null when absent or unparseable;
// an unparseable window means NO window, never an error.
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function validWindowOf(head) {
  const m = /(?:^|\s)valid:(\S+)/.exec(String(head ?? ''));
  if (!m) return null;
  const sides = m[1].split('..');
  if (sides.length !== 2) return null;
  const [from, to] = sides.map((x) => (x === 'none' ? null : x));
  if ((from !== null && !DATE_RE.test(from)) || (to !== null && !DATE_RE.test(to))) return null;
  return { from, to };
}
export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const isStaleAt = (w, now) => Boolean(w) && ((w.to !== null && now > w.to) || (w.from !== null && now < w.from));

export function parseFactLine(line) {
  const m = /^\[(F-\d+)\]\s+(.*)$/.exec(line);
  if (!m) return null;
  const parts = m[2].split(' | ');
  if (parts.length < 2) return null;
  const head = parts[0];
  const tail = parts.length >= 3 ? parts[parts.length - 1] : '';
  const text = (parts.length >= 3 ? parts.slice(1, -1) : parts.slice(1)).join(' | ').trim();
  const status = (/status:(\S+)/.exec(head) || [])[1] || 'active';
  return {
    fid: m[1], text, status,
    confidence: (/conf:(\S+)/.exec(tail) || [])[1],
    key: (/key:(\S+)/.exec(tail) || [])[1] || '',
    window: validWindowOf(head),
  };
}
export function parseFactJsonRow(line) {
  let r;
  try { r = JSON.parse(line); } catch { return null; }
  if (!r || typeof r.id !== 'string' || !FID_RE.test(r.id) || typeof r.text !== 'string') return null;
  // A5: compiled rows carry valid_from/valid_to (null = open); a `valid` string is a fallback.
  let window = null;
  if (typeof r.valid_from === 'string' || typeof r.valid_to === 'string') {
    const from = typeof r.valid_from === 'string' && r.valid_from !== 'none' ? r.valid_from : null;
    const to = typeof r.valid_to === 'string' && r.valid_to !== 'none' ? r.valid_to : null;
    if ((from === null || DATE_RE.test(from)) && (to === null || DATE_RE.test(to))) window = { from, to };
  } else if (typeof r.valid === 'string') window = validWindowOf(`valid:${r.valid}`);
  return { fid: r.id, text: r.text, status: KNOWN_STATES.has(r.state) ? r.state : 'active', confidence: r.conf, key: r.key || '', window };
}
// The answerable pool: not inactive, not a pointer stub, first occurrence of each id wins.
export function activePool(facts) {
  const seen = new Set();
  return facts.filter((f) => !INACTIVE.has(f.status) && !isStubText(f.text) && !seen.has(f.fid) && seen.add(f.fid));
}

export function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}
export function tokens(text) {
  return [...new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)))];
}
export const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

// Alias groups from the parsed aliases.json ({groups:[[papa, father, dad], ...]}): an array of
// lowercased member arrays, singletons and non-strings dropped. Anything malformed means no aliases.
export function aliasGroupsFrom(raw) {
  return (raw && Array.isArray(raw.groups) ? raw.groups : [])
    .filter(Array.isArray)
    .map((g) => g.filter((m) => typeof m === 'string').map((m) => m.toLowerCase()))
    .filter((g) => g.length > 1);
}
// Alias members to add for a token set: every other member of any group a token
// belongs to, minus tokens already present and members shorter than 3 chars.
export function aliasTerms(toks, groups) {
  const have = new Set(toks);
  const out = [];
  for (const g of groups || []) {
    if (!toks.some((t) => g.includes(t))) continue;
    for (const m of g) if (m.length >= 3 && !have.has(m)) { have.add(m); out.push(m); }
  }
  return out;
}
// The question with alias terms appended, for the embed call only. Identical
// string when nothing expands.
export function expandQueryText(question, aliases) {
  const extra = aliasTerms(tokens(question), aliases);
  return extra.length ? `${question} ${extra.join(' ')}` : question;
}
// A3: one detector. A fact is the system's own run output (an echo) iff its
// trimmed body starts with the [total-echo marker. Mentions later in the body do not count.
export const isEchoFact = (text) => String(text ?? '').trim().startsWith('[total-echo');
export const wordSet = (text) => new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
// Path runs (record paths, URLs) inside a fact's prose are stripped before
// lexical scoring: a query token that appears only as a path segment (the
// "owner" inside "ui-programme-owner-decisions") is not a content match.
export const stripPaths = (s) => String(s).replace(/(?:[a-z0-9._-]+\/)+[a-z0-9._-]*/gi, ' ');

// Per-corpus precomputation, memoized per facts-array identity (callers pass the same array on every
// call; the array is never mutated). Outputs are identical to computing them inline.
const scoredMemo = new WeakMap();
function scoredFor(facts) {
  let scored = scoredMemo.get(facts);
  if (!scored || scored.n !== facts.length) {
    scored = {
      n: facts.length,
      text: facts.map((f) => stripPaths(f.text.toLowerCase())),
      full: facts.map((f) => stripPaths((f.text + ' ' + f.key + (f.context ? ' ' + f.context : '')).toLowerCase())),
      words: null,
    };
    scoredMemo.set(facts, scored);
  }
  return scored;
}
// wordSet(text + ' ' + key) per fact (the expanded-term view), built once per corpus.
function wordSetsFor(facts) {
  const scored = scoredFor(facts);
  if (!scored.words) scored.words = facts.map((f) => wordSet(f.text + ' ' + f.key));
  return scored.words;
}

// Document frequency of each query term over a fact pool, same semantics as the df map in
// rankFacts: original tokens match as substrings, alias-expanded terms as whole words.
// Per-token df is memoized per facts-array identity (callers hand in the same corpus array repeatedly).
const dfMemo = new WeakMap();
export function termDocumentFrequency(question, facts, aliases) {
  const toks = tokens(question);
  const extra = aliasTerms(toks, aliases || []);
  let memo = dfMemo.get(facts);
  if (!memo) { memo = new Map(); dfMemo.set(facts, memo); }
  const termDf = {};
  for (const t of toks) {
    const k = 's:' + t;
    if (!memo.has(k)) memo.set(k, scoredFor(facts).text.reduce((n, x) => n + (x.includes(t) ? 1 : 0), 0));
    termDf[t] = memo.get(k);
  }
  for (const t of extra) {
    const k = 'w:' + t;
    if (!memo.has(k)) memo.set(k, wordSetsFor(facts).reduce((n, ws) => n + (ws.has(t) ? 1 : 0), 0));
    termDf[t] = memo.get(k);
  }
  return { termDf, poolSize: facts.length };
}

// ---- the ranking pipeline (lifted verbatim from ask.mjs retrieveFacts) -----------------------
// facts: the answerable pool (activePool output). Synchronous: the caller does any async embedding
// and hands the vector in as opts.queryVec; opts.getRows() returns Map(fid -> embedding) and is
// called lazily, only when a semantic pass actually runs.
//   opts: {topK, now, aliases, queryVec, getRows, wantSemantic, snippetChars (default 700)}
// Returns {hits, debug} where debug carries the counters ask reports.
export function rankFacts(question, facts, opts = {}) {
  const topK = opts.topK || 8;
  const snippetChars = opts.snippetChars || 700;
  const wantSemantic = Boolean(opts.wantSemantic);
  const toks = tokens(question);
  const extra = aliasTerms(toks, opts.aliases || []);
  const scored = scoredFor(facts);
  const scoredText = scored.text;
  const scoredFull = scored.full;
  const scoredById = new Map(facts.map((f, i) => [f.fid, scoredFull[i]]));
  // df and scoring both run over the expanded set (an expanded term missing from
  // df would make the log term NaN). Original tokens keep substring matching;
  // expanded terms match whole words only so "mom" cannot fire inside "moment".
  const df = new Map();
  for (const t of toks) df.set(t, facts.reduce((n, f, i) => n + (scoredText[i].includes(t) ? 1 : 0), 0));
  const wordSets = extra.length ? wordSetsFor(facts) : null;
  const words = extra.length ? new Map(facts.map((f, i) => [f.fid, wordSets[i]])) : null;
  for (const t of extra) df.set(t, facts.reduce((n, f) => n + (words.get(f.fid).has(t) ? 1 : 0), 0));
  const now = typeof opts.now === 'string' && DATE_RE.test(opts.now) ? opts.now : localDate();
  const echoIds = new Set(facts.filter((f) => isEchoFact(f.text)).map((f) => f.fid));
  const staleIds = new Set(facts.filter((f) => isStaleAt(f.window, now)).map((f) => f.fid));
  const kwAll = [];
  for (let fi = 0; fi < facts.length; fi++) {
    const f = facts[fi];
    const hay = scoredFull[fi];
    let s = 0;
    for (const t of toks) if (hay.includes(t)) s += Math.log(1 + facts.length / (1 + df.get(t)));
    for (const t of extra) if (words.get(f.fid).has(t)) s += Math.log(1 + facts.length / (1 + df.get(t)));
    if (s > 0) kwAll.push({ f, s });
  }
  kwAll.sort((a, b) => b.s - a.s || (a.f.fid < b.f.fid ? -1 : 1));

  const byId = new Map(facts.map((f) => [f.fid, f]));
  // A3/A5: the whole pipeline runs on the current pool first (not echo, not stale);
  // the live-echo pool and then the stale pool (echo or not) are reserves that rerun
  // the identical pipeline only when every earlier pass has no hits. df and the idf
  // base stay corpus-wide so current scoring is unchanged.
  const runPipeline = (inPool) => {
    const pool = facts.filter((f) => inPool(f.fid));
    const kw = kwAll.filter((x) => inPool(x.f.fid));
    const fused = new Map();
    const add = (fid, rank) => fused.set(fid, (fused.get(fid) || 0) + 1 / (RANK.rrfK + rank));
    kw.slice(0, RANK.keywordTop).forEach((x, i) => add(x.f.fid, i));
    let semanticUsed = false;
    if (wantSemantic && Array.isArray(opts.queryVec)) {
      const rows = opts.getRows();
      const sem = [];
      for (const f of pool) {
        const v = rows.get(f.fid);
        if (v && v.length === opts.queryVec.length) {
          const c = cosine(opts.queryVec, v);
          if (c >= RANK.cosineFloor) sem.push({ f, c });
        }
      }
      sem.sort((a, b) => b.c - a.c || (a.f.fid < b.f.fid ? -1 : 1));
      sem.slice(0, RANK.semanticTop).forEach((x, i) => add(x.f.fid, i));
      semanticUsed = sem.length > 0;
    }
    // W4: rank-only fusion (1/(60+rank)) throws away how strong each match is, and
    // the keyword leg matches substrings ("car" inside "career"), so near-flat
    // scores let generic identity facts outrank the one fact that says "car".
    // Blend in literal query-word coverage (whole words, plural-tolerant), then
    // drop non-literal hits under a relative floor when a literal match exists.
    const covOf = (f) => {
      if (!toks.length) return 0;
      const words = new Set((scoredById.get(f.fid) || '').split(/[^a-z0-9]+/).filter(Boolean));
      let n = 0;
      for (const t of toks) if (words.has(t) || words.has(t + 's') || (t.endsWith('s') && words.has(t.slice(0, -1)))) n++;
      return n / toks.length;
    };
    const blended = [...fused.entries()].map(([fid, rrf]) => {
      const coverage = covOf(byId.get(fid));
      return { fid, coverage, score: rrf + RETRIEVAL_FLOOR.coverageBoost * coverage };
    }).sort((a, b) => b.score - a.score || (a.fid < b.fid ? -1 : 1)).slice(0, topK);
    let kept = blended;
    let floorDropped = 0;
    if (blended.length && blended[0].coverage > 0) {
      const floor = blended[0].score * RETRIEVAL_FLOOR.relative;
      kept = blended.filter((x) => x.coverage > 0 || x.score >= floor);
      floorDropped = blended.length - kept.length;
    }
    const toHit = (f, score) => {
      const hit = { fid: f.fid, snippet: clip(f.text, snippetChars), score: Number(score.toFixed(6)) };
      if (echoIds.has(f.fid)) hit.echo = true;
      if (staleIds.has(f.fid)) { hit.stale = true; hit.window_note = f.window.to !== null && now > f.window.to ? `until ${f.window.to}` : `from ${f.window.from}`; }
      if (f.confidence !== undefined) hit.confidence = f.confidence;
      return hit;
    };
    const hits = kept.map(({ fid, score }) => toHit(byId.get(fid), score));
    // Widen-before-nothing: the W4 floor can drop alias-worded facts (coverage 0),
    // so when few hits survive and expansion happened, recall by whole-word entity.
    let widened = 0;
    if (hits.length < RANK.widenBelow && extra.length) {
      const have = new Set(hits.map((h) => h.fid));
      const widenScore = (hits.length ? hits[hits.length - 1].score : (kw.length ? kw[0].s : 0)) * 0.9;
      for (const { f } of kw) {
        if (hits.length >= RANK.widenBelow || hits.length >= topK) break;
        if (have.has(f.fid) || !extra.some((t) => words.get(f.fid).has(t))) continue;
        hits.push(toHit(f, widenScore));
        widened++;
      }
    }
    return { hits, semanticUsed, floorDropped, widened };
  };
  let run = runPipeline((id) => !echoIds.has(id) && !staleIds.has(id));
  let reserve = 0;
  let staleReserve = 0;
  if (run.hits.length === 0 && echoIds.size) { run = runPipeline((id) => echoIds.has(id) && !staleIds.has(id)); reserve = run.hits.length; }
  if (run.hits.length === 0 && staleIds.size) { run = runPipeline((id) => staleIds.has(id)); staleReserve = run.hits.length; }
  const { hits, semanticUsed, floorDropped, widened } = run;
  return {
    hits,
    debug: { topK, keyword_candidates: kwAll.length, semantic_used: semanticUsed, floor_dropped: floorDropped, expanded_terms: extra.length, widened, echo_reserve: reserve, stale_reserve: staleReserve },
  };
}

// ---- door-only helpers (ask does not call these) -----------------------------------------------
// Pointer target of a stub: the first `canonical F-NNNN` in the stub text. Returns null when the
// text names none (4 "Pointer only:" lines point outside the brain, 1 "Moved:" points at core prose).
export const stubTarget = (text) => (/canonical (F-\d+)/.exec(String(text ?? '')) || [])[1] || null;

// Follow stub -> target -> target... up to `depth` hops over `byId` (Map fid -> fact, ALL statuses).
// Returns the first non-stub, ACTIVE fact, or null (no target, missing, inactive, cycle, depth cap).
export function resolvePointer(stub, byId, depth = 3) {
  const seen = new Set([stub.fid]);
  let cur = stub;
  for (let hop = 0; hop < depth; hop++) {
    const id = stubTarget(cur.text);
    if (!id || seen.has(id)) return null;
    seen.add(id);
    const next = byId.get(id);
    if (!next) return null;
    if (isStubText(next.text)) { cur = next; continue; }
    return INACTIVE.has(next.status) ? null : next;
  }
  return null;
}

// Door "Unrecorded" verdict. The relevance rank alone cannot say "the brain does not know": a
// query always has a nearest neighbour. So: the top hits must cover an idf-weighted share of the
// query's content words literally (a word the corpus has never seen weighs the most), or the best
// semantic cosine must be above UNRECORDED.cosineAccept.
//   pool: the answerable facts; hitFacts: the top-ranked facts ([{text,key}]); bestCosine: number|null
// Returns {unrecorded, coverage}.
export function unrecordedVerdict(question, pool, hitFacts, { bestCosine = null } = {}) {
  if (bestCosine !== null && bestCosine >= UNRECORDED.cosineAccept) return { unrecorded: false, coverage: 1 };
  const toks = tokens(question);
  if (!toks.length || !hitFacts.length) return { unrecorded: true, coverage: 0 };
  const N = pool.length;
  const inText = (set, t) => set.has(t) || set.has(t + 's') || (t.endsWith('s') && set.has(t.slice(0, -1)));
  const poolWords = pool.map((f) => wordSet(f.text + ' ' + f.key));
  const covered = new Set();
  for (const f of hitFacts.slice(0, UNRECORDED.topN)) {
    const ws = wordSet(f.text + ' ' + f.key);
    for (const t of toks) if (inText(ws, t)) covered.add(t);
  }
  let total = 0, got = 0;
  for (const t of toks) {
    const df = poolWords.reduce((n, ws) => n + (inText(ws, t) ? 1 : 0), 0);
    const w = Math.log(1 + N / (1 + df));
    total += w;
    if (covered.has(t)) got += w;
  }
  const coverage = total ? got / total : 0;
  return { unrecorded: coverage < UNRECORDED.coverageFloor, coverage: Number(coverage.toFixed(4)) };
}

// Phase C: light stemmer for coverage matching (callers pass lowercase).
// 'savings'->'sav', 'saves'->'sav', 'located'->'locat', 'facts'->'fact'.
export function stemWord(w) {
  if (w.length > 5) return w.replace(/(ings|ing|ed|es)$/, '');
  if (w.length > 4) return w.replace(/(es|s)$/, '');
  return w;
}

// Phase C relevance gate input: idf-weighted share of the question's content words that the top
// hit facts cover literally (whole word, plural, stem, or a group-mate such as a synonym).
// A trailing y also matches its -ied/-ies stem ('study' ~ 'studied'); stemWord itself is unchanged.
//   hitFacts: [{text, key, context?}] best first. Returns {coverage, topCoverage, covered, missing}.
//   coverage is over the union of the first topN hit facts; topCoverage against hitFacts[0] alone.
const HINGLISH_FUNCTION_WORDS = new Set(['kaun', 'kya', 'kab', 'kahan', 'kaise', 'kyun', 'hai', 'hain', 'ho', 'tha', 'thi', 'mera', 'meri', 'mere', 'tum', 'aap', 'batao', 'aur', 'bhi', 'toh', 'kitna', 'kitni', 'kitne', 'gaya', 'gayi', 'raha', 'rahi', 'rahe', 'chahiye', 'kuch', 'abhi', 'yahan', 'wahan']);

export function recordedCoverage(question, pool, hitFacts, { groups = [], termDf = null, topN = 8 } = {}) {
  const allToks = tokens(question);
  const toks = allToks.filter((t) => !HINGLISH_FUNCTION_WORDS.has(t));
  // Nothing but function words left: nothing to decline on.
  if (allToks.length && !toks.length) return { coverage: 1, topCoverage: 1, covered: [], missing: [], topCoversRarest: true };
  if (!toks.length || !hitFacts || !hitFacts.length) return { coverage: 0, topCoverage: 0, covered: [], missing: toks, topCoversRarest: false };
  const N = pool.length;
  const setOf = (f) => wordSet(f.text + ' ' + f.key + ' ' + (f.context || ''));
  const candidates = (t) => {
    const out = new Set([t]);
    for (const g of groups) if (g.includes(t)) for (const m of g) out.add(m);
    return [...out];
  };
  const hasWord = (ws, stems, c) => ws.has(c) || ws.has(c + 's') || (c.endsWith('s') && ws.has(c.slice(0, -1)))
    || stems.has(stemWord(c)) || (c.endsWith('y') && stems.has(stemWord(c.slice(0, -1) + 'i')));
  const stemsOf = (ws) => new Set([...ws].map(stemWord));
  const coveredBy = (ws, stems, t) => candidates(t).some((c) => hasWord(ws, stems, c));
  const sets = hitFacts.slice(0, topN).map((f) => { const ws = setOf(f); return { ws, stems: stemsOf(ws) }; });
  let poolSets = null;
  const idf = (t) => {
    if (termDf) return Math.log(1 + N / (1 + (termDf[t] ?? 0)));
    if (!poolSets) poolSets = pool.map(setOf);
    return Math.log(1 + N / (1 + poolSets.reduce((n, ws) => n + (ws.has(t) ? 1 : 0), 0)));
  };
  const w = new Map(toks.map((t) => [t, idf(t)]));
  const total = [...w.values()].reduce((a, b) => a + b, 0);
  const ratio = (list) => {
    if (!total) return 0;
    let got = 0;
    for (const t of toks) if (list.some((s) => coveredBy(s.ws, s.stems, t))) got += w.get(t);
    return got / total;
  };
  const maxW = Math.max(...w.values());
  const topCoversRarest = toks.every((t) => w.get(t) < 0.9 * maxW || coveredBy(sets[0].ws, sets[0].stems, t));
  const covered = toks.filter((t) => sets.some((s) => coveredBy(s.ws, s.stems, t)));
  const missing = toks.filter((t) => !covered.includes(t));
  return {
    coverage: Number(ratio(sets).toFixed(4)),
    topCoverage: Number(ratio(sets.slice(0, 1)).toFixed(4)),
    covered, missing, topCoversRarest,
  };
}
