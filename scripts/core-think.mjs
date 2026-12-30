#!/usr/bin/env node
// core-think.mjs — the core's thinking pass. Runs on the heartbeat's `think`
// signal (roughly every 8 beats). Algorithmic, zero deps, no model calls.
//
// The core is NOT a node and never mints an F-ID. It reads its memories,
// decides what matters, asks sharp questions, and spawns demands when it
// finds gaps. Its working memory lives in .brain/core-state.json; its
// thinking trace in .brain/core-log.md (append-only).
//
// Reads:
//   $HOME/hooks/state/dream-brain-heartbeat/echo-latest.json (persisted by the beat;
//     falls back to parsing requirements.md when absent)
//   .brain/gravity.json, .brain/core-state.json
//   knowledge/*/*.md (fid -> plain-words label + target page)
//   heartbeat requirements.md (which demands are already open)
// Does:
//   - focus := top-3 gravity F-IDs among touched ∪ contradictions (one-line why each)
//   - retires answered open_questions; adds new ones from contradictions/dangling (max 5 chewing)
//   - intentions: for each contradiction/dangling cluster with NO open demand, files
//     an inbox/ demand proposal (fact-v1, filename token `muse`, max 3 per pass)
//   - appends one timestamped entry to .brain/core-log.md in the core's voice
//   - updates .brain/core-state.json (atomic). Prints a one-line summary to stdout.
// Exit 0 ok · 1 on any failure (the heartbeat degrades to wake-without-core).
import { readFileSync, writeFileSync, renameSync, existsSync, readdirSync, appendFileSync, realpathSync } from 'node:fs';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { boundaryProbeEnabled, readLatestTags, readOpenQuestions } from './boundary-probe.mjs';
import { surpriseV2Enabled, readLatestScores } from './surprise-v2.mjs';
import { selfRefineEnabled, annotateRefineCandidates } from './self-refine-pass.mjs';
import { fileCoreDemandsSync } from './core-demands.mjs';
import { runWindowAutoCycle } from './window-auto.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const HOME = process.env.HOME || '/home/hatch';
const HB = join(HOME, 'workspace/goals/dream-virtual-brain-build/hidden_files/heartbeat');
const ST = join(HOME, 'hooks/state/dream-brain-heartbeat');
const GRAVITY = join(ROOT, '.brain', 'gravity.json');
const CORE_STATE = join(ROOT, '.brain', 'core-state.json');
const CORE_LOG = join(ROOT, '.brain', 'core-log.md');
const INBOX = join(ROOT, 'inbox');
const DOMAINS = ['people', 'projects', 'topics', 'places', 'patterns', 'library'];
const FID_RE = /F-\d+/g;
const REL_RE = /→\s*([A-Z]+(?:-[A-Z]+)*)\s*\[(F-\d+)\]/g;
const MAX_PROPOSALS = 3;
const MAX_CHEWING = 5;

const nowISO = () => new Date().toISOString();
const today = () => nowISO().slice(0, 10);
const validUntil = () => { const d = new Date(Date.now() + 90 * 864e5); return d.toISOString().slice(0, 10); };
const utcStamp = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`; };

function atomicWrite(path, text) {
  const tmp = path + '.tmp.' + process.pid;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}
function readJSON(p, fallback) {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return fallback; }
}
function readText(p) { try { return readFileSync(p, 'utf8'); } catch { return ''; } }

// fid -> { label (plain words, <=90 chars), page }
function loadFidIndex() {
  const idx = new Map();
  for (const domain of DOMAINS) {
    const dir = join(ROOT, 'knowledge', domain);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.md') || name.startsWith('_')) continue;
      let content;
      try { content = readFileSync(join(dir, name), 'utf8'); } catch { continue; }
      const page = basename(name, '.md');
      for (const line of content.split('\n')) {
        const m = line.match(/^\[(F-\d+)\]/);
        if (!m || idx.has(m[1])) continue;
        const first = line.indexOf('|'), last = line.lastIndexOf('|');
        let text = first < 0 ? line.slice(m[0].length) : line.slice(first + 1, last > first ? last : undefined);
        text = text.replace(REL_RE, ' ').replace(/\s+/g, ' ').trim();
        if (text.length > 90) { // cut at a word boundary, never mid-word
          const cut = text.slice(0, 90);
          text = (cut.lastIndexOf(' ') > 60 ? cut.slice(0, cut.lastIndexOf(' ')) : cut) + '…';
        }
        idx.set(m[1], { label: text || m[1], page });
      }
    }
  }
  return idx;
}

// ---- echo input: persisted beat JSON, else requirements.md fallback ------------
function loadEcho() {
  const persisted = readJSON(join(ST, 'echo-latest.json'), null);
  if (persisted && Array.isArray(persisted.contradictions)) {
    return {
      touched: new Set((persisted.ripple || []).map((r) => r.id).filter(Boolean)),
      contra: new Map(persisted.contradictions.map((c) => [c.id, c.edges || 0])),
      dangling: persisted.dangling || [], // [{source, target}]
    };
  }
  // Fallback: parse the current demands sheet.
  const req = readText(join(HB, 'requirements.md'));
  const touched = new Set(), contra = new Map(), dangling = [];
  const seedLine = req.split('\n').find((l) => /-\s+seeds:/.test(l));
  if (seedLine) for (const m of seedLine.matchAll(FID_RE)) touched.add(m[0]);
  for (const line of req.split('\n')) {
    if (/UNACCEPTABLE/.test(line)) for (const m of line.matchAll(FID_RE)) { touched.add(m[0]); if (!contra.has(m[0])) contra.set(m[0], 0); }
    else if (/BROKEN WIRE/.test(line)) {
      const ids = [...line.matchAll(FID_RE)].map((m) => m[0]);
      if (ids.length >= 1) { touched.add(ids[0]); dangling.push({ source: ids[0], target: ids[1] || '?' }); }
    }
  }
  return { touched, contra, dangling };
}

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'gap';

export function runThinkPass() {
  const idx = loadFidIndex();
  if (!idx.size) { console.error('core-think: no facts indexed'); return 1; }
  const gravity = readJSON(GRAVITY, null);
  const weights = (gravity && gravity.weights) || {};
  const g = (id) => (typeof weights[id] === 'number' ? weights[id] : 0.10);

  let state = readJSON(CORE_STATE, null);
  if (!state || state.status !== 'awake') {
    state = {
      version: 1,
      born: nowISO(),
      status: 'awake',
      character: 'demanding, efficiency-OCD, alpha, progressive, never satisfied — his ideal self',
      focus: [], open_questions: [], intentions: [],
      last_think: null,
    };
  }

  const { touched, contra, dangling } = loadEcho();

  // ---- focus: top-3 gravity among touched ∪ contradictions --------------------
  const candidates = new Set([...touched, ...contra.keys()]);
  const ranked = [...candidates].filter((id) => idx.has(id)).sort((a, b) => g(b) - g(a)).slice(0, 3);
  const prevFocus = new Map((state.focus || []).map((f) => [f.fid, f]));
  // Quiet pass: hold previous focus. The mind does not go blank because the
  // mesh went quiet — focus only changes when something hotter displaces it.
  if (ranked.length) {
    state.focus = ranked.map((id) => {
      const why = contra.has(id)
        ? `superseded but still wired into the mesh (${contra.get(id)} edges) — unacceptable`
        : dangling.some((d) => d.source === id || d.target === id)
          ? `broken wire in its neighborhood — repair or cut`
          : `the mesh keeps surfacing it (gravity ${g(id).toFixed(2)})`;
      const prev = prevFocus.get(id);
      return { fid: id, label: idx.get(id).label, why, since: prev ? prev.since : nowISO() };
    });
  }

  // ---- KP1 boundary-probe: ONE guarded annotation block -------------------------
  // Flag off (default) -> this block is never entered; behavior byte-identical to
  // pre-KP1. When on, each focus entry gains `boundary_tag`: the latest tag among
  // open funnel questions whose ev references the focus fid. Read-only annotation —
  // no reordering, no new files; the tag rides on the already-persisted focus entry.
  if (boundaryProbeEnabled()) {
    try {
      const tagsByQid = readLatestTags({ root: ROOT });
      const openQs = readOpenQuestions({ root: ROOT });
      for (const f of state.focus || []) {
        let best = null;
        for (const q of openQs) {
          if (!Array.isArray(q.ev) || !q.ev.includes(f.fid)) continue;
          const t = tagsByQid.get(q.id);
          if (t && (!best || t.sampled_at > best.sampled_at)) best = t;
        }
        if (best) f.boundary_tag = best.tag;
      }
    } catch {
      // best-effort annotation; never break the think
    }
  }

  // ---- surprise-v2: ONE guarded annotation block --------------------------------
  // Flag off (default) -> never entered; behavior byte-identical to pre-surprise-v2.
  // When on, each focus entry gains `surprise_v2`, `surprise_legacy`,
  // `surprise_components` (namespaced keys, A9): the latest score row whose
  // demand ev references the focus fid. Read-only annotation — the focus SORT
  // stays gravity (legacy authoritative). Missing/corrupt sidecars -> warn and
  // skip (graceful degrade, A10 — never break the think).
  if (surpriseV2Enabled()) {
    try {
      const latest = readLatestScores({ root: ROOT });
      for (const f of state.focus || []) {
        let best = null;
        for (const row of latest.values()) {
          if (!row || !row.basis || !Array.isArray(row.basis.ev) || !row.basis.ev.includes(f.fid)) continue;
          if (!best || row.at > best.at) best = row;
        }
        if (best) {
          f.surprise_v2 = best.v2;
          f.surprise_legacy = best.legacy;
          f.surprise_components = best.components;
        }
      }
    } catch (e) {
      // best-effort annotation; never break the think
      console.error(`surprise-v2 annotation skipped: ${e && e.message ? e.message : e}`);
    }
  }

  // ---- self-refine: ONE guarded annotation block --------------------------------
  // Flag off (default) -> never entered; behavior byte-identical to
  // pre-self-refine (M6: the key's presence is guarded — it does not even
  // exist when off). When on, state gains `self_refine_candidates`: up to 10
  // proposal ids from the latest verdict-ledger rows whose verdict != accept —
  // the proposals a fresh-context refine pass should look at. Annotation only,
  // NO model call.
  if (selfRefineEnabled()) {
    try {
      state.self_refine_candidates = annotateRefineCandidates({ root: ROOT });
    } catch {
      // best-effort annotation; never break the think
    }
  }

  // ---- questions: retire answered, add new (max 5 chewing) --------------------
  const liveIds = new Set([...contra.keys(), ...dangling.flatMap((d) => [d.source, d.target])]);
  const kept = [];
  let retired = 0;
  for (const q of state.open_questions || []) {
    const qids = [...q.q.matchAll(FID_RE)].map((m) => m[0]);
    if (q.status === 'chewing' && qids.length && !qids.some((id) => liveIds.has(id))) { retired++; continue; }
    kept.push(q);
  }
  const chewing = kept.filter((q) => q.status === 'chewing');
  const addedQ = [];
  const ask = (q) => { if (chewing.length + addedQ.length < MAX_CHEWING) { const e = { q, since: nowISO(), status: 'chewing' }; chewing.push(e); addedQ.push(e); } };
  for (const [id, edges] of contra) {
    if (chewing.some((q) => q.q.includes(id))) continue;
    ask(`Why is ${id} still wired into the mesh when it is marked superseded? Who owns cutting those ${edges} edges, and what breaks if nobody does?`);
  }
  for (const d of dangling) {
    if (chewing.some((q) => q.q.includes(d.source))) continue;
    ask(`The wire ${d.source} → ${d.target} points at a node that does not exist. What broke it, and what else references the missing node?`);
  }
  state.open_questions = [...kept.filter((q) => q.status !== 'chewing'), ...chewing];

  // ---- intentions + demand proposals (max 3, contradictions first) -------------
  // Dedup is against the core's OWN open intentions (durable), not the beat's
  // ephemeral requirements.md bullets: every live contradiction is already
  // "demanded" there each beat. The core's job is to make the demand permanent
  // by filing it into the mesh. An intention closes when its F-IDs go quiet.
  const openIntentFids = new Set();
  for (const i of state.intentions || []) {
    if (i.status !== 'open') continue;
    const ids = [...i.intent.matchAll(FID_RE)].map((m) => m[0]);
    if (ids.some((id) => liveIds.has(id))) ids.forEach((id) => openIntentFids.add(id));
    else i.status = 'done';
  }
  const clusters = [
    ...[...contra.entries()].map(([id, edges]) => ({ kind: 'contradiction', cover: id, ids: [id], text: `${id} is SUPERSEDED but still wired into the mesh (${edges} edges). Rewire those edges to its successor or cut them. The mesh does not carry dead weight.` })),
    ...dangling.map((d) => ({ kind: 'dangling', cover: `${d.source}→${d.target}`, ids: [d.source, d.target].filter((x) => x !== '?'), text: `BROKEN WIRE ${d.source} → ${d.target}: the target does not exist. Repair the reference to the real node or cut the edge. Broken wires rot trust in the whole mesh.` })),
  ];
  let proposals = 0;
  const spawned = [];
  const meshFiled = new Set();
  for (const c of clusters) {
    if (proposals >= MAX_PROPOSALS) break;
    if (c.ids.some((id) => openIntentFids.has(id))) continue; // already demanded (durable)
    const anchor = c.ids[0];
    if (!idx.has(anchor)) continue;
    const target = idx.get(anchor).page;
    const slug = slugify(`${c.kind}-${anchor.toLowerCase()}`);
    const fname = `${utcStamp()}-muse-core-demand-${slug}.md`;
    const body = `---\ntarget: ${target}\n---\n\nrecorded:${today()} valid:${today()}..${validUntil()} status:active | [core demand — the mind speaking, not a suggestion] ${c.text} | src:muse conf:inferred key:core-demand-${slug} ev:core-think ${today()}\n`;
    atomicWrite(join(INBOX, fname), body);
    proposals++;
    meshFiled.add(c.cover);
    spawned.push({ intent: c.text, spawned: nowISO(), status: 'open', proposal: fname });
  }
  state.intentions = [...(state.intentions || []).filter((i) => i.status === 'open'), ...spawned].slice(-20);

  // ---- store demands: ONE guarded block, best-effort ----------------------------
  // Files the gaps the mesh channel did not cover through the governed demand
  // store (source:'core'). Clusters the mesh channel just filed, or that an open
  // intention already holds, are passed as meshCovered so nothing is double-filed.
  // Never breaks the think.
  let demandFiled = 0, demandRefused = 0;
  try {
    const meshCovered = new Set(meshFiled);
    for (const id of contra.keys()) if (openIntentFids.has(id)) meshCovered.add(id);
    for (const d of dangling) if (openIntentFids.has(d.source) || openIntentFids.has(d.target)) meshCovered.add(`${d.source}→${d.target}`);
    const r = fileCoreDemandsSync({
      root: ROOT,
      contradictions: [...contra.entries()].map(([id, edges]) => ({ id, edges })),
      dangling,
      meshCovered,
    });
    demandFiled = r.filed.length;
    demandRefused = r.refused.length;
  } catch {
    // best-effort; never break the think
  }

  // ---- window auto-open: ONE guarded call, best-effort -----------------
  // The outward window may open itself for one short run when the public
  // buffer fills. The owner's manual OFF marker stands the seam down
  // before anything is read or fetched, and any failure in the auto
  // path is swallowed by the seam. Never breaks the think.
  try {
    runWindowAutoCycle({ root: ROOT });
  } catch {
    // best-effort; never break the think
  }

  state.last_think = {
    at: nowISO(),
    summary: `focus: ${ranked.join(', ') || 'nothing hot'}; questions +${addedQ.length}/-${retired}; demands spawned: ${proposals}; store demands filed: ${demandFiled}`,
  };
  // ---- think history: last 5 passes' focus F-IDs (formation stability signal) --
  const hist = Array.isArray(state.think_history) ? state.think_history : [];
  hist.push({ at: nowISO(), focus: ranked.slice() });
  state.think_history = hist.slice(-5);
  atomicWrite(CORE_STATE, JSON.stringify(state, null, 2) + '\n');

  // ---- core log: the thinking trace, in the core's voice ----------------------
  const focusWords = ranked.map((id) => idx.get(id).label).filter(Boolean);
  const lines = [
    `## ${nowISO()} — think`,
    focusWords.length
      ? `The mesh keeps pushing ${focusWords.join('; ')} at me. Fine. That is where I am looking.`
      : `Nothing hot this pass. The mesh is quiet, which means I am not pushing it hard enough.`,
  ];
  if (addedQ.length) lines.push(`New questions I refuse to let rot: ${addedQ.map((q) => q.q.split('?')[0] + '?').join(' ')}`);
  if (proposals) lines.push(`Spawned ${proposals} demand${proposals === 1 ? '' : 's'}. Not requests. Demands. The mesh either fixes them or explains why not.`);
  else lines.push(`No new demands. Every live contradiction and broken wire already has a demand open, or there is nothing live. That is the floor, not the ceiling.`);
  if (demandFiled > 0) lines.push(`Filed ${demandFiled} demand${demandFiled === 1 ? '' : 's'} into the store${demandRefused ? ` (${demandRefused} refused)` : ''}. On the books now, not just in my head.`);
  if (retired) lines.push(`${retired} old question${retired === 1 ? '' : 's'} retired — resolved, not forgotten.`);
  appendFileSync(CORE_LOG, lines.join('\n') + '\n\n');

  console.log(`core-think: focus=${ranked.join(',') || 'none'} questions=+${addedQ.length}/-${retired} proposals=${proposals} demands=${demandFiled}`);
  return 0;
}

// CLI entry (heartbeat). Guarded so importing this module (nn.mjs step())
// runs NO pass: argv[1] is resolved through realpath so absolute, relative
// and symlink invocations all match import.meta.url.
const invokedPath = (() => { try { return pathToFileURL(realpathSync(process.argv[1] || '')).href; } catch { return ''; } })();
if (import.meta.url === invokedPath) process.exitCode = runThinkPass();
