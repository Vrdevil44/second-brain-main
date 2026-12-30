// graph-history.mjs — growth-data backend: append-only birth log of portal/graph.json at sync beats.
// Spec: hidden_files/graph-history-spec-v1.md rev.2 (APPROVE-WITH-CHANGES, approved for build).
// LOCAL-ONLY, zero dependencies (node builtins + local git), no network, no model calls.
// Rows carry F-IDs, beats, timestamps and counts ONLY — never labels or fact text.
// Capture appends to the working tree and NEVER commits; the portal-sync commit stages the file.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ID_RE = /^(F-\d+|C-\d+|core|domain-[a-z0-9-]+|skill-[a-z0-9-]+|dict-[a-z0-9-]+|person-[a-z0-9-]+|place-[a-z0-9-]+|topic-[a-z0-9-]+|proj-[a-z0-9-]+|pattern-[a-z0-9-]+|lib-[a-z0-9-]+|flower-[a-z0-9-]+|client-[a-z0-9-]+|msp-[a-z0-9-]+)$/;
// C-NNNN = the historical core-capsule node scheme (pre-F-ID, e.g. beat 97);
// the backfill walks the full graph.json history, so rows must accept it.
// skill-<slug> / dict-<slug> = the skill and dictionary hub nodes build-graph.mjs added after beat 1117. They are
// slugs of file names, not fact text. The old four-shape regex rejected every row built from a graph holding them,
// so capture skipped nightly ("born_nodes has a non-id entry") and the log froze at beat 1117.
// person-/place-/topic-/proj-/pattern-/lib-/flower-/client-/msp- = the thing-node prefixes (client-/msp- are the synthetic MSP demo nodes) of the 2026-11-15 restructure
// (one thing = one node, facts inside things). Without them the same freeze recurred at the restructure: every
// capture row was rejected and the portal dropped the whole log. The prefix list is the kind-prefix registry;
// test/graph-history.test.mjs derives the required set from the live graph, so a future kind fails loudly there
// until this list is extended — in both files at once.
// Keep portal/app.js S5_ID_RE in step: its parseHistory drops the whole log on an id it does not recognise.
export const HISTORY_REL = 'portal/graph-history.jsonl';
const GRAPH_REL = 'portal/graph.json';
const LIVE_STATE_REL = 'portal/live-state.json';
const BLOB_RE = /^[0-9a-f]{40}([0-9a-f]{24})?$/; // git object id: sha1 (40) or sha256 (64) hex

const defaultRoot = () => resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const defaultNow = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const isId = (x) => typeof x === 'string' && ID_RE.test(x);
const isCount = (x) => Number.isInteger(x) && x >= 0;
const edgeKey = (e) => `${e.source}>${e.target}>${e.type}`;
const tripleCmp = (a, b) => cmp(a.join('>'), b.join('>'));

// Optional per-capture metrics block (KB visual upgrade, 2026-11-16):
// headline numbers recorded at the same moment as the graph snapshot,
// so every Knowledge Base tile can grow a real series over time. Only
// the keys below, only non-negative integers; anything else is dropped
// at write time (sanitizeMetrics) and refused at validation time.
export const METRIC_KEYS = ['facts_total', 'facts_live', 'inbox', 'merged_last', 'open_questions', 'asks_today', 'semantic_rows'];

export function sanitizeMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return null;
  const out = {};
  for (const key of METRIC_KEYS) {
    if (isCount(metrics[key])) out[key] = metrics[key];
  }
  return Object.keys(out).length ? out : null;
}

// ---------- validation ----------
// prevBeat (optional): the beat of the LAST row already in the log. A row to be appended must be strictly
// newer; the log's reader and the box's refresh-history.sh validator both assume strictly increasing beats.
// Reading is deliberately NOT gated on it (readHistory validates rows one by one), so an old bad row never
// turns the whole log corrupt; only the writer (runCapture) passes prevBeat.
export function validateRow(row, { prevBeat } = {}) {
  const errors = [];
  if (!row || typeof row !== 'object' || Array.isArray(row)) return { ok: false, errors: ['row is not an object'] };
  if (row.v !== 1) errors.push('v must be 1');
  if (!Number.isInteger(row.beat)) errors.push('beat must be an integer');
  else if (Number.isInteger(prevBeat) && row.beat <= prevBeat) errors.push(`beat ${row.beat} must be greater than the last row's beat ${prevBeat}`);
  if (typeof row.at !== 'string') errors.push('at must be a string');
  for (const k of ['born_nodes', 'died_nodes']) {
    if (!Array.isArray(row[k])) errors.push(`${k} must be an array`);
    else if (!row[k].every(isId)) errors.push(`${k} has a non-id entry`);
  }
  if (!Array.isArray(row.born_edges)) errors.push('born_edges must be an array');
  else if (!row.born_edges.every((t) => Array.isArray(t) && t.length === 3 && isId(t[0]) && isId(t[1]) && typeof t[2] === 'string' && t[2] !== '')) errors.push('born_edges must be [source,target,type] triples with id-shaped endpoints');
  if (!row.counts || !isCount(row.counts.nodes) || !isCount(row.counts.edges)) errors.push('counts.nodes/edges must be non-negative integers');
  if (row.counts && row.counts.facts !== undefined && !isCount(row.counts.facts)) errors.push('counts.facts must be a non-negative integer when present');
  if (row.metrics !== undefined) {
    if (!row.metrics || typeof row.metrics !== 'object' || Array.isArray(row.metrics)) errors.push('metrics must be an object when present');
    else {
      for (const [k, v] of Object.entries(row.metrics)) {
        if (!METRIC_KEYS.includes(k)) errors.push(`metrics has unknown key ${k}`);
        else if (!isCount(v)) errors.push(`metrics.${k} must be a non-negative integer`);
      }
    }
  }
  if (typeof row.graph_blob !== 'string' || !BLOB_RE.test(row.graph_blob)) errors.push('graph_blob must be a 40-hex git object id (64-hex sha256 tolerated)');
  return { ok: errors.length === 0, errors };
}

// ---------- diff / row ----------
export function diffGraphs(oldG, newG) {
  const oldIds = new Set((oldG?.nodes || []).map((n) => n.id));
  const newIds = new Set((newG?.nodes || []).map((n) => n.id));
  const oldEdges = new Set((oldG?.edges || []).map(edgeKey));
  const seen = new Set();
  const born_edges = [];
  for (const e of newG?.edges || []) {
    const k = edgeKey(e);
    if (oldEdges.has(k) || seen.has(k)) continue;
    seen.add(k);
    born_edges.push([e.source, e.target, e.type]);
  }
  return {
    born_nodes: [...newIds].filter((id) => !oldIds.has(id)).sort(cmp),
    born_edges: born_edges.sort(tripleCmp), // died edges are not tracked (A4 = births/formation only)
    died_nodes: [...oldIds].filter((id) => !newIds.has(id)).sort(cmp),
  };
}

export function makeRow({ beat, at, diff, counts, graphBlob, genesis, metrics }) {
  const row = {
    v: 1,
    beat,
    at,
    born_nodes: [...diff.born_nodes].sort(cmp),
    born_edges: diff.born_edges.map((t) => [...t]).sort(tripleCmp),
    died_nodes: [...diff.died_nodes].sort(cmp),
    counts: { nodes: counts.nodes, edges: counts.edges, ...(counts.facts !== undefined ? { facts: counts.facts } : {}) },
    graph_blob: graphBlob,
  };
  const clean = sanitizeMetrics(metrics);
  if (clean) row.metrics = clean;
  if (genesis) row.genesis = true;
  return row;
}

// ---------- read ----------
export function readHistory(path) {
  if (!existsSync(path)) return { rows: [], skipped: [] };
  const buf = readFileSync(path);
  const rows = [];
  const skipped = [];
  let offset = 0;
  while (offset < buf.length) {
    const nl = buf.indexOf(0x0a, offset);
    const end = nl === -1 ? buf.length : nl;
    const text = buf.subarray(offset, end).toString('utf8');
    if (text.trim() !== '') {
      try {
        const row = JSON.parse(text);
        const v = validateRow(row);
        if (v.ok) rows.push(row);
        else skipped.push({ offset, error: v.errors.join('; ') });
      } catch (e) {
        skipped.push({ offset, error: `invalid JSON: ${e.message}` });
      }
    }
    offset = nl === -1 ? buf.length : nl + 1;
  }
  return { rows, skipped };
}

export function assertHistoryOk(path) {
  const { skipped } = readHistory(path);
  if (skipped.length) {
    const s = skipped[0];
    throw new Error(`corrupt graph-history row at byte offset ${s.offset} (${s.error}); ${skipped.length} corrupt row(s) in ${path}`);
  }
}

// ---------- reader views ----------
export function atBeat(rows, n, { currentIds } = {}) {
  const eligible = rows.filter((r) => r.beat <= n); // file order preserved; last wins ties
  if (!eligible.length) return { snapshot_beat: null, birth_beat: {}, counts: null, absent_ids: [] };
  const last = eligible[eligible.length - 1];
  const birth_beat = {};
  for (const r of eligible) for (const id of r.born_nodes) if (!(id in birth_beat)) birth_beat[id] = r.beat;
  let absent_ids = [];
  if (currentIds) {
    const cur = new Set(currentIds);
    absent_ids = Object.keys(birth_beat).filter((id) => !cur.has(id)).sort(cmp);
    if (absent_ids.length) console.error(`graph-history: warning: ${absent_ids.length} cumulative id(s) absent from the current graph (ghost ids)`);
  }
  return { snapshot_beat: last.beat, birth_beat, counts: { ...last.counts }, absent_ids };
}

export function summarize(rows) {
  if (!rows.length) return { first_beat: null, last_beat: null, row_count: 0, total_births: 0, births_per_10_beats: {} };
  const buckets = {};
  let total = 0;
  for (const r of rows) {
    if (r.genesis) continue; // genesis is the starting state, not growth
    const n = r.born_nodes.length;
    total += n;
    const b = Math.floor(r.beat / 10) * 10;
    buckets[b] = (buckets[b] || 0) + n;
  }
  const beats = rows.map((r) => r.beat);
  return { first_beat: Math.min(...beats), last_beat: Math.max(...beats), row_count: rows.length, total_births: total, births_per_10_beats: buckets };
}

export function appendRow(historyPath, row) {
  mkdirSync(dirname(historyPath), { recursive: true });
  appendFileSync(historyPath, JSON.stringify(row) + '\n'); // O_APPEND
}

// ---------- replay verification ----------
// The portal's "Replay sleep" may only play a row that is backed by a consolidation record. A row earned that the same
// way beat 765 did (S5 build, 2026-10-24): the ids it records as born are EXACTLY the ids merged by the nightly
// consolidate report(s) that ran inside the row's window (after the previous row's `at`, up to this row's `at`;
// reports are dated days, the run lands ~02:15 PT, so a report dates to <date>T10:00Z). Any difference, in either
// direction, leaves the row unverified: a partly matching row cannot honestly be called "a consolidation". The portal
// cannot read reports (one GET, history only), so portal/app.js REPLAY_VERIFIED_BEATS is the baked result of this
// function; test/replay-verified.test.mjs keeps every listed beat provable.
export function replayVerifiedBeats(rows, reports) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i]; const p = rows[i - 1];
    if (r.genesis || !r.born_nodes.length) continue;
    const merged = new Set();
    for (const rep of reports) {
      const t = Date.parse(`${rep.date}T10:00:00Z`);
      if (t > Date.parse(p.at) && t <= Date.parse(r.at)) for (const id of rep.ids) merged.add(id);
    }
    if (merged.size === r.born_nodes.length && r.born_nodes.every((id) => merged.has(id))) out.push(r.beat);
  }
  return out;
}

export function readReports(root = defaultRoot()) {
  const dir = join(root, 'reports');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort().map((f) => {
    const m = /^- merged: \d+ \(([^)]*)\)/m.exec(readFileSync(join(dir, f), 'utf8'));
    return { date: f.slice(0, 10), ids: m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : [] };
  });
}

// ---------- git helpers (local only) ----------
const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
const parseGraph = (text) => {
  const g = JSON.parse(text);
  if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) throw new Error('graph has no nodes/edges arrays');
  return g;
};

// ---------- capture ----------
export function runCapture({ root = defaultRoot() } = {}) {
  const historyPath = join(root, HISTORY_REL);
  const sizeBefore = existsSync(historyPath) ? statSync(historyPath).size : null;
  const rollback = () => {
    try {
      if (sizeBefore === null) { if (existsSync(historyPath)) unlinkSync(historyPath); }
      else if (existsSync(historyPath) && statSync(historyPath).size !== sizeBefore) truncateSync(historyPath, sizeBefore);
    } catch (e) { console.error(`graph-history: rollback failed: ${e.message}`); }
  };
  try {
    const liveState = JSON.parse(readFileSync(join(root, LIVE_STATE_REL), 'utf8'));
    const beat = liveState.beat;
    if (!Number.isInteger(beat)) throw new Error('live-state.json beat is not an integer');
    const graphPath = join(root, GRAPH_REL);
    const newG = parseGraph(readFileSync(graphPath, 'utf8'));
    const { rows, skipped } = readHistory(historyPath);
    if (skipped.length) throw new Error(`history is corrupt at byte offset ${skipped[0].offset}`);
    // -w stores the blob in the object db so the next capture can cat-file it even if the sync commit hasn't landed
    const newBlob = git(root, ['hash-object', '-w', graphPath]).trim();
    let prevBlob; let prevText;
    if (rows.length) {
      prevBlob = rows[rows.length - 1].graph_blob;
      prevText = git(root, ['cat-file', '-p', prevBlob]);
    } else {
      prevBlob = git(root, ['rev-parse', `HEAD:${GRAPH_REL}`]).trim(); // M7: empty log -> HEAD's graph
      prevText = git(root, ['show', `HEAD:${GRAPH_REL}`]);
    }
    if (newBlob === prevBlob) return { outcome: 'no-change' };
    const diff = diffGraphs(parseGraph(prevText), newG);
    const facts = newG.nodes.reduce((t, n) => t + (Array.isArray(n.facts) ? n.facts.length : (Number.isInteger(n.factCount) ? n.factCount : 0)), 0);
    // Metrics for the KB headline tiles, read at this same moment from
    // the sources of record. census.json is fresh here: build-graph
    // writes it beside graph.json in the step consolidate runs just
    // before this capture. Each source is read on its own; a missing
    // or malformed source omits only its own keys, and metrics never
    // fail a capture.
    const metrics = {};
    if (isCount(liveState.inbox)) metrics.inbox = liveState.inbox;
    const health = liveState.health && typeof liveState.health === 'object' ? liveState.health : null;
    if (health && health.ask && isCount(health.ask.today)) metrics.asks_today = health.ask.today;
    if (health && health.semantic && isCount(health.semantic.rows)) metrics.semantic_rows = health.semantic.rows;
    try {
      const census = JSON.parse(readFileSync(join(root, 'portal', 'census.json'), 'utf8'));
      if (census && census.facts) {
        if (isCount(census.facts.total)) metrics.facts_total = census.facts.total;
        if (isCount(census.facts.live)) metrics.facts_live = census.facts.live;
      }
    } catch { /* census unreadable: facts metrics omitted this capture */ }
    try {
      const merge = JSON.parse(readFileSync(join(root, '.brain', 'last-merge.json'), 'utf8'));
      if (merge && isCount(merge.merged)) metrics.merged_last = merge.merged;
    } catch { /* no merge record yet */ }
    try {
      const core = JSON.parse(readFileSync(join(root, '.brain', 'core-state.json'), 'utf8'));
      if (core && Array.isArray(core.open_questions)) metrics.open_questions = core.open_questions.length;
    } catch { /* no core state yet */ }
    const row = makeRow({ beat, at: defaultNow().toISOString(), diff, counts: { nodes: newG.nodes.length, edges: newG.edges.length, facts }, graphBlob: newBlob, metrics });
    const v = validateRow(row, { prevBeat: rows.length ? rows[rows.length - 1].beat : undefined });
    if (!v.ok) throw new Error(`row failed validation: ${v.errors.join('; ')}`);
    appendRow(historyPath, row);
    return { outcome: 'captured', row };
  } catch (e) {
    rollback();
    console.error(`graph-history: capture skipped: ${e.message}`);
    return { outcome: 'skipped' };
  }
}

// ---------- backfill ----------
export function runBackfill({ root = defaultRoot() } = {}) {
  const historyPath = join(root, HISTORY_REL);
  const existing = readHistory(historyPath);
  if (existing.rows.length || existing.skipped.length) throw new Error(`refusing to backfill: ${HISTORY_REL} already has rows`);

  const commits = git(root, ['log', '--format=%H%x09%cI%x09%s', '--', GRAPH_REL])
    .split('\n').filter(Boolean).map((l) => { const [h, at, ...s] = l.split('\t'); return { h, at, subject: s.join('\t') }; })
    .reverse(); // oldest -> newest

  const rows = [];
  let commitsSkipped = 0;
  let rolloverBirths = 0;
  let prevG = { nodes: [], edges: [] };
  let rolled = { nodes: new Set(), edges: new Map(), died: new Set() };

  for (const c of commits) {
    let g; let blob;
    try {
      g = parseGraph(git(root, ['show', `${c.h}:${GRAPH_REL}`]));
      blob = git(root, ['rev-parse', `${c.h}:${GRAPH_REL}`]).trim();
    } catch { commitsSkipped++; continue; }
    const d = diffGraphs(prevG, g);
    prevG = g; // chain predecessor is always the previous commit, beat-bearing or not
    for (const id of d.born_nodes) rolled.nodes.add(id);
    for (const t of d.born_edges) rolled.edges.set(t.join('>'), t);
    for (const id of d.died_nodes) rolled.died.add(id);
    const m = /\(beat (\d+)\)/.exec(c.subject);
    if (!m) { commitsSkipped++; continue; }
    // Two sync commits can carry the same beat (beat 1324, 2026-11-01); the log's readers need strictly increasing
    // beats, so a commit that does not advance the beat is skipped like a beat-less one: its births roll into the
    // next row (nothing is lost, only the intermediate snapshot).
    if (rows.length && Number(m[1]) <= rows[rows.length - 1].beat) { commitsSkipped++; continue; }
    const ids = new Set(g.nodes.map((n) => n.id));
    const eks = new Set(g.edges.map(edgeKey));
    const diff = {
      born_nodes: [...rolled.nodes].filter((id) => ids.has(id)),
      born_edges: [...rolled.edges.entries()].filter(([k]) => eks.has(k)).map(([, t]) => t),
      died_nodes: [...rolled.died].filter((id) => !ids.has(id)),
    };
    const genesis = rows.length === 0;
    if (!genesis) rolloverBirths += diff.born_nodes.length - d.born_nodes.length;
    // Genesis is the starting state, not growth: deaths relative to the
    // prototype era (e.g. n0-n19 ids, long gone) are noise — the row carries
    // the full starting set as born_nodes and an empty died_nodes.
    if (genesis) diff.died_nodes = [];
    const row = makeRow({ beat: Number(m[1]), at: c.at, diff, counts: { nodes: g.nodes.length, edges: g.edges.length }, graphBlob: blob, genesis });
    const v = validateRow(row);
    if (!v.ok) throw new Error(`backfill row for ${c.h} failed validation: ${v.errors.join('; ')}`);
    rows.push(row);
    rolled = { nodes: new Set(), edges: new Map(), died: new Set() };
  }

  mkdirSync(dirname(historyPath), { recursive: true });
  const tmp = `${historyPath}.tmp-${process.pid}`;
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r) + '\n').join(''));
  renameSync(tmp, historyPath);
  return { rowsWritten: rows.length, commitsSkipped, rolloverBirths, beatsCovered: rows.map((r) => r.beat) };
}
