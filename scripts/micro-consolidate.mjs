#!/usr/bin/env node
// micro-consolidate.mjs — Phase 7B: micro-consolidation (awake replay, C2).
// LOCAL-ONLY — VM-local operational pass. Never leaves the VM, never touches
// the network, never calls a model. $0 API by construction.
//
// What it is: an idempotent, bounded, deterministic pass that runs when the
// brain's world changes — after relay.sh finishes OK (sync event) or a
// doorbell push event lands. It does schema-level housekeeping ONLY over
// knowledge nodes touched since the last pass: never intelligence work.
// This is the "awake replay": the always-awake core replays what just
// arrived and files it structurally.
//
// E2 (locked): ZERO writes to knowledge/. Relation candidates go to
// inbox/proposals/proposal-<sha12>.md with frontmatter — the validation gate
// reviews them; nothing is auto-applied. Unvalidated items keep
// state=pending. No salience changes (C9 deferred). No model calls.
//
// Lock protocol (reviewer R2/R4): the pass takes the SAME lock relay.sh uses
// ($STATE_DIR/.relay.lock) via `flock -n`. HEAD is captured BEFORE attempting
// the lock; the watermark is re-read AFTER acquiring it; the diff runs from
// the post-lock watermark to the captured HEAD. The watermark is written
// BEFORE the lock releases. A crash mid-run leaves the watermark unmoved, so
// the next run replays the diff (lossless). A trigger that finds the lock
// held exits 0 — that IS the coalescing mechanism (reviewer C3), logged at
// debug level, never an alarm.
//
// Triggers (post-event, never inline in any sync path):
//   relay-fastpoll.sh run_relay(): after relay.sh exits 0, backgrounds
//     `timeout 300 node scripts/micro-consolidate.mjs --trigger`.
//   doorbell-watch.sh: after a push-kind row lands in doorbell-events.jsonl,
//     backgrounds the same call.
// His JIT-doorbell rule: the pass never slows sync — triggers fire after the
// event is recorded, never inline.
import { readFileSync, writeFileSync, appendFileSync, renameSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ---------- constants ----------
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = join(SCRIPT_DIR, '..');
const DEFAULT_STATE_DIR = join(homedir(), 'workspace', 'brain-bridge');
const DEFAULT_MAX_CANDIDATES = 25;
const DEFAULT_TIME_BUDGET_MS = 300000; // 5 min hard cap (shell `timeout 300` wraps it too)
const STALE_DAYS = 30;
const STATE_FILE = '.micro-consolidate.json';
const SNAPSHOT_FILE = '.micro-consolidate-snapshot.json';
const LOG_FILE = 'micro-consolidate.log';
const LOCK_FILE = '.relay.lock';

export function sha12(s) {
  return createHash('sha256').update(String(s)).digest('hex').slice(0, 12);
}

// ---------- git helpers (read-only) ----------
function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function getHead(repo) {
  return git(repo, ['rev-parse', 'HEAD']);
}

// Reviewer R1: validate the watermark SHA before diffing. A watermark missing
// from history (rebase/amend/force-push) falls back to the empty tree —
// deterministic "all changed", never a crash.
export function resolveBase(repo, watermark) {
  if (watermark) {
    try {
      git(repo, ['cat-file', '-e', `${watermark}^{commit}`]);
      return watermark;
    } catch { /* fall through to empty tree */ }
  }
  return git(repo, ['hash-object', '-t', 'tree', '/dev/null']);
}

export function getTouchedFiles(repo, fromSha, toSha) {
  const out = git(repo, ['diff', '--name-only', fromSha, toSha, '--', 'knowledge/']);
  return out.split('\n').map((s) => s.trim()).filter(Boolean).sort();
}

function listKnowledgeFiles(repo) {
  const out = git(repo, ['ls-files', 'knowledge/']);
  return out.split('\n').map((s) => s.trim()).filter((s) => s.endsWith('.md')).sort();
}

// ---------- fact parsing ----------
// Facts are lines starting with [F-<digits>]; relations are `→ TYPE [F-x]`
// segments inside fact text (same grammar as scripts/build-graph.mjs).
const FACT_RE = /^\[(F-\d+)\]/;
const MENTION_RE = /\[(F-\d+)\]/g;
const REL_RE = /→\s*([A-Z]+(?:-[A-Z]+)*)\s*\[(F-\d+)\]/g;

export function loadNodeFacts(repo, files) {
  const map = new Map();
  for (const f of files) {
    const text = readFileSync(join(repo, f), 'utf8');
    const facts = [];
    const mentions = new Map(); // fid -> [char offsets]
    const edges = [];           // { type, target, sourceFact }
    let offset = 0;
    for (const line of text.split('\n')) {
      const fm = line.match(FACT_RE);
      if (fm) {
        const id = fm[1];
        facts.push({ id, text: line });
        for (const m of line.matchAll(MENTION_RE)) {
          const fid = m[1];
          if (!mentions.has(fid)) mentions.set(fid, []);
          mentions.get(fid).push(offset + m.index);
        }
        for (const m of line.matchAll(REL_RE)) {
          edges.push({ type: m[1], target: m[2], sourceFact: id });
        }
      }
      offset += line.length + 1;
    }
    map.set(f, { facts, mentions, edges });
  }
  return map;
}

// File-level adjacency: fact in file A with `→ TYPE [F-y]`, F-y defined in
// file B  =>  edge "A|B:TYPE". Sorted, unique, no self-edges.
export function buildAdjacency(nodeFacts, factIndex) {
  const adj = new Map();
  for (const [file, nf] of nodeFacts) {
    const set = new Set();
    for (const e of nf.edges) {
      const dst = factIndex.get(e.target);
      if (dst && dst !== file) set.add(`${file}|${dst}:${e.type}`);
    }
    if (set.size) adj.set(file, [...set].sort());
  }
  return adj;
}

// Deterministic co-mention candidates over the pool (touched files): pairs
// sharing >= 1 mentioned fact-id (not defined in either file) with no edge
// either way. Total order (reviewer R5): lexicographic `a|b`, then min
// mention-span offset. Cap applied AFTER sorting.
export function findCandidates(nodeFacts, adjacency, cap = 25, factIndex = null) {
  const files = [...nodeFacts.keys()].sort();
  const index = factIndex || (() => {
    const m = new Map();
    for (const [f, nf] of nodeFacts) for (const fact of nf.facts) if (!m.has(fact.id)) m.set(fact.id, f);
    return m;
  })();
  const hasEdge = (a, b) => {
    for (const e of (adjacency.get(a) || [])) if (e.startsWith(`${a}|${b}:`)) return true;
    for (const e of (adjacency.get(b) || [])) if (e.startsWith(`${b}|${a}:`)) return true;
    return false;
  };
  const out = [];
  for (let i = 0; i < files.length; i++) {
    for (let j = i + 1; j < files.length; j++) {
      const a = files[i], b = files[j];
      if (hasEdge(a, b)) continue;
      const ma = nodeFacts.get(a).mentions;
      const mb = nodeFacts.get(b).mentions;
      const shared = [];
      let minOffset = Infinity;
      for (const [fid, offsA] of ma) {
        if (!mb.has(fid)) continue;
        const home = index.get(fid);
        if (home === a || home === b) continue; // mention of a local fact, not a shared topic
        shared.push(fid);
        for (const o of offsA) if (o < minOffset) minOffset = o;
        for (const o of mb.get(fid)) if (o < minOffset) minOffset = o;
      }
      if (!shared.length) continue;
      shared.sort();
      out.push({ a, b, evidence: shared, offset: minOffset });
    }
  }
  out.sort((x, y) => {
    const ka = `${x.a}|${x.b}`, kb = `${y.a}|${y.b}`;
    if (ka < kb) return -1;
    if (ka > kb) return 1;
    return x.offset - y.offset;
  });
  return out.slice(0, Math.max(0, cap));
}

// Reviewer C1: proposal filenames carry the content hash — a replayed run
// rewrites the same file, never duplicates.
export function proposalFilename(c) {
  return `proposal-${sha12(`${c.a}|${c.b}|${c.evidence.join(',')}`)}.md`;
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

export function writeProposals(repo, candidates, nowIso) {
  const dir = join(repo, 'inbox', 'proposals');
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const c of candidates) {
    const fm = [
      'kind: relation-candidate',
      'source: micro-consolidate',
      `run: ${nowIso}`,
      `node_a: ${c.a}`,
      `node_b: ${c.b}`,
      `evidence: ${c.evidence.join(',')}`,
      'status: proposed',
    ];
    const body =
      `The awake-replay pass found that \`${c.a}\` and \`${c.b}\` both mention ` +
      `${c.evidence.map((f) => `[${f}]`).join(', ')} but have no relation between them.\n\n` +
      `Suggested next step for the validation gate: consider adding a typed relation ` +
      `between these nodes (see RELATIONS.md for the registered types). ` +
      `Nothing was auto-applied; this proposal waits for validation.`;
    const name = proposalFilename(c);
    atomicWrite(join(dir, name), `---\n${fm.join('\n')}\n---\n${body}\n`);
    written.push(name);
  }
  return written.sort();
}

// ---------- state ----------
export function readState(stateDir) {
  const p = join(stateDir, STATE_FILE);
  if (!existsSync(p)) return null;
  try {
    const s = JSON.parse(readFileSync(p, 'utf8'));
    if (s && typeof s.last_knowledge_sha === 'string') return s;
  } catch { /* corrupt -> treat as missing */ }
  return null;
}

export function writeState(stateDir, state) {
  atomicWrite(join(stateDir, STATE_FILE), JSON.stringify(state, null, 2) + '\n');
}

function appendLog(stateDir, line) {
  try { appendFileSync(join(stateDir, LOG_FILE), line + '\n'); } catch { /* log is best-effort */ }
}

// Lock probe: `flock -n <lock> true` exits 0 iff the lock is free right now.
export function isLockFree(lockPath) {
  const r = spawnSync('flock', ['-n', lockPath, 'true'], { stdio: 'ignore' });
  if (r.error) throw r.error;
  return r.status === 0;
}

// ---------- the pass (fully synchronous; no awaits inside) ----------
export function runMicroConsolidate(env = {}) {
  const t0 = Date.now();
  const elapsed = () => Date.now() - t0;
  const stateDir = env.STATE_DIR || DEFAULT_STATE_DIR;
  const repo = env.REPO_ROOT || DEFAULT_REPO_ROOT;
  const nowIso = env.NOW || new Date().toISOString();
  const cap = env.MAX_CANDIDATES ?? DEFAULT_MAX_CANDIDATES;
  const budget = env.TIME_BUDGET_MS ?? DEFAULT_TIME_BUDGET_MS;
  const bail = (reason) => ({
    status: 'timeout-bail', reason, touched: [], proposals: [],
    edges_added: [], edges_removed: [], stale: [], watermark: null, ms: elapsed(),
  });

  mkdirSync(stateDir, { recursive: true });
  const state = readState(stateDir);
  // R2: HEAD was captured BEFORE the lock attempt; main() passes it in.
  // The diff runs watermark -> that HEAD; the watermark advances to it.
  const head = env.HEAD_BEFORE || getHead(repo);

  if (elapsed() >= budget) return bail('pre-diff'); // reviewer C2: self-check before each expensive step
  const base = resolveBase(repo, state ? state.last_knowledge_sha : null);
  const touched = getTouchedFiles(repo, base, head).filter((f) => existsSync(join(repo, f)));

  if (elapsed() >= budget) return bail('pre-graph');
  const allFiles = listKnowledgeFiles(repo);
  const fullFacts = loadNodeFacts(repo, allFiles);
  const factIndex = new Map();
  for (const [f, nf] of fullFacts) {
    for (const fact of nf.facts) if (!factIndex.has(fact.id)) factIndex.set(fact.id, f);
  }
  const fullAdj = buildAdjacency(fullFacts, factIndex);

  if (!touched.length) {
    const s = { last_run: nowIso, last_knowledge_sha: head, runs: (state ? state.runs : 0) + 1 };
    writeState(stateDir, s);
    appendLog(stateDir, `${nowIso} noop: no knowledge changes since ${base.slice(0, 12)} (watermark -> ${head.slice(0, 12)})`);
    return { status: 'noop', touched: [], proposals: [], edges_added: [], edges_removed: [], stale: [], watermark: head, ms: elapsed() };
  }

  if (elapsed() >= budget) return bail('pre-candidates');
  const touchedFacts = new Map();
  for (const f of touched) if (fullFacts.has(f)) touchedFacts.set(f, fullFacts.get(f));
  const candidates = findCandidates(touchedFacts, fullAdj, cap, factIndex);
  const proposals = writeProposals(repo, candidates, nowIso);

  // Graph diff: touched subgraph adjacency vs last snapshot.
  let prev = {};
  try { prev = JSON.parse(readFileSync(join(stateDir, SNAPSHOT_FILE), 'utf8')); } catch { /* first run */ }
  const edges_added = [], edges_removed = [];
  const next = { ...prev };
  for (const f of touched) {
    const cur = fullAdj.get(f) || [];
    const was = Array.isArray(prev[f]) ? prev[f] : [];
    const wasSet = new Set(was), curSet = new Set(cur);
    for (const e of cur) if (!wasSet.has(e)) edges_added.push(`${f}: +${e}`);
    for (const e of was) if (!curSet.has(e)) edges_removed.push(`${f}: -${e}`);
    next[f] = cur;
  }
  edges_added.sort();
  edges_removed.sort();
  atomicWrite(join(stateDir, SNAPSHOT_FILE), JSON.stringify(next, null, 2) + '\n');

  // Stale flags (reviewer R3): of files changed this run, which were
  // previously untouched for >30 days. O(touched), not O(all files).
  const stale = [];
  for (const f of touched) {
    try {
      const stamps = git(repo, ['log', '--format=%ct', '-2', '--', f]).split('\n').filter(Boolean).map(Number);
      if (stamps.length >= 2) {
        const days = (stamps[0] - stamps[1]) / 86400;
        if (days > STALE_DAYS) stale.push({ file: f, days_idle: Math.floor(days) });
      }
    } catch { /* best-effort per file */ }
  }
  stale.sort((x, y) => (x.file < y.file ? -1 : x.file > y.file ? 1 : 0));

  // Reviewer R4: watermark write happens BEFORE the lock releases
  // (the lock releases when the re-exec'd child exits, after this returns).
  // A crash anywhere above leaves the watermark unmoved -> next run replays.
  const s = { last_run: nowIso, last_knowledge_sha: head, runs: (state ? state.runs : 0) + 1 };
  writeState(stateDir, s);
  const report = { status: 'ok', touched, proposals, edges_added, edges_removed, stale, watermark: head, ms: elapsed() };
  appendLog(stateDir,
    `${nowIso} ok: touched=${touched.length} proposals=${proposals.length} ` +
    `edges+${edges_added.length}/-${edges_removed.length} stale=${stale.length} ` +
    `watermark=${head.slice(0, 12)} (${report.ms}ms)`);
  return report;
}

// ---------- CLI ----------
export function parseArgs(argv) {
  const a = { trigger: false, json: false };
  for (const t of argv) {
    if (t === '--trigger') { a.trigger = true; continue; }
    if (t === '--json') { a.json = true; continue; }
    return { ...a, error: `unknown flag: ${t}` };
  }
  return a;
}

async function main() {
  // Internal lock-protocol flag: parent re-execs as
  //   flock -n <lock> node <script> --locked <headBefore> [flags]
  let headBefore = null;
  const argv = [];
  const raw = process.argv.slice(2);
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '--locked') { headBefore = raw[++i]; continue; }
    argv.push(raw[i]);
  }
  const args = parseArgs(argv);
  if (args.error) { console.error(`micro-consolidate: ${args.error}`); process.exit(2); }

  const stateDir = process.env.MC_STATE_DIR || DEFAULT_STATE_DIR;
  const repo = process.env.MC_REPO_ROOT || DEFAULT_REPO_ROOT;
  const lockPath = join(stateDir, LOCK_FILE);
  mkdirSync(stateDir, { recursive: true });

  if (headBefore === null) {
    // Not inside the lock yet: capture HEAD BEFORE attempting it (R2),
    // probe, and re-exec under `flock -n`.
    let head;
    try { head = getHead(repo); }
    catch (e) { console.error(`micro-consolidate: cannot read repo HEAD: ${e.message}`); process.exit(1); }
    let free;
    try { free = isLockFree(lockPath); }
    catch (e) { console.error(`micro-consolidate: lock probe failed: ${e.message}`); process.exit(1); }
    if (!free) {
      // Reviewer C3: this exit-0 IS the coalescing mechanism. Debug, not alarm.
      console.log('micro-consolidate: coalesced (lock held), exiting 0');
      process.exit(0);
    }
    const child = spawnSync('flock',
      ['-n', lockPath, process.execPath, process.argv[1], '--locked', head, ...argv],
      { stdio: 'inherit' });
    if (child.error) { console.error(`micro-consolidate: flock re-exec failed: ${child.error.message}`); process.exit(1); }
    if (child.status !== 0) {
      // Lost the probe->exec race: re-probe; if the lock is held now, this
      // was coalescing, not failure.
      let freeNow = false;
      try { freeNow = isLockFree(lockPath); } catch { /* keep false */ }
      if (!freeNow) { console.log('micro-consolidate: coalesced (lock lost in race), exiting 0'); process.exit(0); }
      process.exit(child.status ?? 1);
    }
    process.exit(0);
  }

  // Inside the lock: re-read the watermark AFTER acquiring it (R2) — that
  // happens inside runMicroConsolidate via readState. Diff watermark -> head.
  const env = {
    STATE_DIR: stateDir,
    REPO_ROOT: repo,
    NOW: process.env.BRAIN_NOW,
    MAX_CANDIDATES: process.env.MC_MAX_CANDIDATES ? parseInt(process.env.MC_MAX_CANDIDATES, 10) : undefined,
    TIME_BUDGET_MS: process.env.MC_TIME_BUDGET_MS ? parseInt(process.env.MC_TIME_BUDGET_MS, 10) : undefined,
    HEAD_BEFORE: headBefore,
  };
  try {
    const report = runMicroConsolidate(env);
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `micro-consolidate: ${report.status} touched=${report.touched.length} ` +
        `proposals=${report.proposals.length} edges+${report.edges_added.length}/-${report.edges_removed.length} ` +
        `stale=${report.stale.length} ${report.ms}ms`);
    }
  } catch (e) {
    console.error(`micro-consolidate failed: ${e && e.message ? e.message : e}`);
    process.exit(1);
  }
}

if (process.argv[1] && process.argv[1].endsWith('micro-consolidate.mjs')) {
  main();
}
