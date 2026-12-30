#!/usr/bin/env node
// position-sweep — measurement probe for research dossier 02's semantic-summarizer
// flip condition (see ~/workspace/goals/dream-virtual-brain-build/files/
// research-dossier-02-semantic-summarizer-flip-watch-2026-11-22.md; the dossier is
// the spec for this tool).
//
// MEASUREMENT ONLY. This script never changes production ask behaviour: it calls
// the real ask path's building blocks (retrieveFacts, buildPrompt,
// validateCitationSet, invokeLocalmind) read-only, with the gold fact forcibly
// re-placed at each top-k slot in turn, and records accuracy by slot.
//
// The flip condition (dossier 02, condition 1): a position sweep on the real ask
// path showing a material mid-slot accuracy drop — mid-slot accuracy down >= 0.10
// (10 points) versus the edge slots (slot 1 and slot W) — is the measurement that
// would justify building a deterministic semantic-summarizer layer over the
// ledger. Anything less is not evidence the condition is met.
//
//   node scripts/position-sweep.mjs [--json] [--legs a|b|all] [--model NAME]
//        [--ollama-url URL] [--queries PATH] [--slots N] [--write PATH]
//
// Legs:
//   a  structural — no model call. For each slot, build the real diet prompt with
//      the gold fact placed at that slot and check the gold fact's own prompt line
//      still carries every expect needle (catches prompt-diet truncation pushing
//      the gold fact, or its needles, out of the prompt).
//   b  model — the full ask path: validateCitationSet over invokeLocalmind with
//      the gold fact placed at that slot; the answer must carry every needle.
//      Measured only when the env probe finds the requested model in the local
//      Ollama tags; otherwise reported NOT MEASURED with the reason (not an error).
//
// The identity digest below mirrors ask.mjs's internal gateIdentity: the same
// three files from local-max/identity/v1/, the same char caps, the same
// `### NAME\n` + head rendering, joined with '\n\n', missing files skipped.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadQueries } from './golden-run.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.BRAIN_ROOT || join(HERE, '..'));
const ELIGIBLE_KINDS = ['exact', 'relation', 'paraphrase', 'move'];
const FLIP_DROP = 0.10;
const DEFAULT_MODEL = process.env.LOCALMIND_MODEL || 'local-max-v1-distill-20261120:latest';
const DEFAULT_OLLAMA_URL = process.env.POSITION_SWEEP_OLLAMA_URL || process.env.OLLAMA_URL || 'http://127.0.0.1:11434';

// ---- pure functions (contract pinned by test/position-sweep.test.mjs) ---------------

// Eligible: a needle-judged kind (exact|relation|paraphrase|move), not report-only,
// with a non-empty expect_fid and a non-empty expect. Input order preserved; the
// input array is not mutated.
export function eligibleQueries(queries) {
  return (queries || []).filter((q) => q
    && ELIGIBLE_KINDS.includes(q.kind)
    && !q.report_only
    && Array.isArray(q.expect_fid) && q.expect_fid.length > 0
    && Array.isArray(q.expect) && q.expect.length > 0);
}

// Return a NEW array with the gold hit moved to slot (1-based, clamped into
// [1, hits.length]); every other hit keeps its relative order and object identity.
// Returns null when the gold fid is absent. The input array is never mutated.
export function placeAtSlot(hits, goldFid, slot) {
  const idx = hits.findIndex((h) => h && h.fid === goldFid);
  if (idx < 0) return null;
  const s = Math.min(Math.max(1, slot), hits.length);
  const out = hits.slice();
  const [gold] = out.splice(idx, 1);
  out.splice(s - 1, 0, gold);
  return out;
}

// Plain case-sensitive includes of every expect needle, mirroring golden-run's
// needle judging. Empty or non-string answers fail.
export function judgeAnswer(q, answer) {
  if (typeof answer !== 'string' || answer.length === 0) return false;
  return (q.expect || []).every((n) => answer.includes(n));
}

// The facts-block line for a fid: a prompt line STARTING with "[FID]". A fid
// merely mentioned inside another fact's text does not count.
export function factLineOf(prompt, fid) {
  if (typeof prompt !== 'string') return null;
  const prefix = `[${fid}]`;
  for (const line of prompt.split('\n')) {
    if (line.startsWith(prefix)) return line;
  }
  return null;
}

// Aggregate {slot, pass} rows into per-slot {pass, total, accuracy}.
export function slotAccuracy(rows) {
  const perSlot = {};
  for (const r of rows || []) {
    const e = perSlot[r.slot] || (perSlot[r.slot] = { pass: 0, total: 0, accuracy: 0 });
    e.total++;
    if (r.pass) e.pass++;
    e.accuracy = e.pass / e.total;
  }
  return perSlot;
}

// The flip verdict over a slot -> accuracy map (values may be bare accuracies or
// slotAccuracy entries carrying .accuracy). edge = mean accuracy of slot 1 and
// slot W (the highest slot present); mid = mean of the interior slots. With
// fewer than 3 slots there is no mid, so the sweep is not measurable.
export function flipVerdict(perSlotAccuracies) {
  const entries = Object.entries(perSlotAccuracies || {})
    .map(([k, v]) => [Number(k), typeof v === 'number' ? v : (v && typeof v.accuracy === 'number' ? v.accuracy : NaN)])
    .filter(([k, v]) => Number.isFinite(k) && Number.isFinite(v))
    .sort((a, b) => a[0] - b[0]);
  if (entries.length < 3) return { measurable: false, edge: null, mid: null, drop: null, conditionMet: false };
  const edge = (entries[0][1] + entries[entries.length - 1][1]) / 2;
  const interior = entries.slice(1, -1).map(([, v]) => v);
  const mid = interior.reduce((a, b) => a + b, 0) / interior.length;
  const drop = edge - mid;
  return { measurable: true, edge, mid, drop, conditionMet: drop >= FLIP_DROP };
}

// ---- ask-path plumbing ----------------------------------------------------------------

// Mirrors gateIdentity in local-max/ask/v1/ask.mjs (see header note).
function identityDigest(root) {
  const dir = join(root, 'local-max', 'identity', 'v1');
  const parts = [['SELF.md', 6000], ['SOUL.md', 2000], ['PROMISES.md', 2000]]
    .map(([f, n]) => (existsSync(join(dir, f)) ? `### ${f}\n${readFileSync(join(dir, f), 'utf8').slice(0, n)}` : ''))
    .filter(Boolean);
  return parts.join('\n\n');
}

let _ask = null;
async function askModule() {
  if (!_ask) _ask = await import(pathToFileURL(join(ROOT, 'local-max/ask/v1/ask.mjs')).href);
  return _ask;
}

// Leg B env probe, in golden-run's probeEnv style: the leg is measured only when
// the requested model is present in the Ollama tags response.
export async function probeModel({ ollamaUrl, model }) {
  const url = ollamaUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { measured: false, reason: `ollama tags at ${url} returned HTTP ${res.status}` };
    const data = await res.json();
    const names = (data.models || []).map((m) => m.name);
    if (names.includes(model)) return { measured: true, reason: `model ${model} present in ollama tags at ${url}` };
    return { measured: false, reason: `model ${model} not present in ollama tags at ${url}` };
  } catch (e) {
    return { measured: false, reason: `ollama not reachable at ${url}: ${e.message}` };
  }
}

function gitSha() {
  const r = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

// ---- the sweep --------------------------------------------------------------------------

export async function runSweep({ queriesPath, legs = 'all', model = DEFAULT_MODEL, ollamaUrl = DEFAULT_OLLAMA_URL, slotsCap = null } = {}) {
  const ask = await askModule();
  const { retrieveFacts, buildPrompt, validateCitationSet, invokeLocalmind, PROMPT_DIET } = ask;
  const queries = eligibleQueries(loadQueries(queriesPath));
  const digest = identityDigest(ROOT);
  const wantA = legs === 'a' || legs === 'all';
  const wantB = legs === 'b' || legs === 'all';

  let probe = { measured: false, reason: 'leg b not requested' };
  if (wantB) probe = await probeModel({ ollamaUrl, model });

  const rows = [];
  const goldNotRetrieved = [];
  const rowsA = [];
  const rowsB = [];

  for (const q of queries) {
    const { hits } = retrieveFacts(q.q, { root: ROOT, semantic: false });
    const gi = hits.findIndex((h) => h && (q.expect_fid || []).includes(h.fid));
    if (gi < 0) { goldNotRetrieved.push(q.id); continue; }
    const goldFid = hits[gi].fid;
    const naturalRank = gi + 1;
    let W = Math.min(hits.length, PROMPT_DIET.factsMax);
    if (slotsCap) W = Math.min(W, slotsCap);
    for (let s = 1; s <= W; s++) {
      const placed = placeAtSlot(hits, goldFid, s);
      const prompt = buildPrompt({ identityDigest: digest, facts: placed, history: [], question: q.q, diet: true });
      const row = { id: q.id, slot: s, gold_fid: goldFid, natural_rank: naturalRank, pass_a: null, pass_b: null };
      if (wantA) {
        const line = factLineOf(prompt, goldFid);
        row.pass_a = Boolean(line) && q.expect.every((n) => line.includes(n));
        rowsA.push({ slot: s, pass: row.pass_a });
      }
      if (wantB && probe.measured) {
        const res = await validateCitationSet(
          { question: q.q, prompt, hits: placed, request_id: `sweep-${q.id}-${s}` },
          {},
          (r) => invokeLocalmind({ prompt: r.prompt, facts: r.hits }, { ollamaUrl, model }),
        );
        const hasAnswer = typeof res.answer === 'string' && res.answer.length > 0;
        row.pass_b = hasAnswer && judgeAnswer(q, res.answer);
        if (!hasAnswer) {
          row.b_error = res.error || res.refusal_reason || 'no_answer';
          if (res.detail) row.b_detail = res.detail;
        }
        rowsB.push({ slot: s, pass: row.pass_b });
      }
      rows.push(row);
    }
  }

  const perSlotA = slotAccuracy(rowsA);
  const perSlotB = slotAccuracy(rowsB);
  return {
    recorded_at: new Date().toISOString(),
    git_sha: gitSha(),
    env: { ollama_url: ollamaUrl, model, model_measured: wantB && probe.measured, reason: probe.reason },
    eligible: queries.length,
    gold_not_retrieved: goldNotRetrieved,
    legs: {
      a: wantA
        ? { per_slot: perSlotA, flip: flipVerdict(perSlotA) }
        : { measured: false, reason: 'leg a not requested' },
      b: wantB && probe.measured
        ? { measured: true, per_slot: perSlotB, flip: flipVerdict(perSlotB) }
        : { measured: false, reason: wantB ? probe.reason : 'leg b not requested' },
    },
    rows,
  };
}

// ---- CLI ----------------------------------------------------------------------------------

function parse(argv) {
  const o = {
    json: false, legs: 'all', model: DEFAULT_MODEL, ollamaUrl: DEFAULT_OLLAMA_URL,
    queries: join(ROOT, '.brain/eval/golden-queries.jsonl'), slots: null, write: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--legs') o.legs = argv[++i];
    else if (a === '--model') o.model = argv[++i];
    else if (a === '--ollama-url') o.ollamaUrl = argv[++i];
    else if (a === '--queries') o.queries = resolve(argv[++i]);
    else if (a === '--slots') o.slots = parseInt(argv[++i], 10);
    else if (a === '--write') o.write = resolve(argv[++i]);
    else { console.error(`position-sweep: unknown argument ${a}`); process.exit(2); }
  }
  if (!['a', 'b', 'all'].includes(o.legs)) { console.error('position-sweep: --legs a|b|all'); process.exit(2); }
  if (o.slots !== null && (!Number.isFinite(o.slots) || o.slots < 1)) { console.error('position-sweep: --slots must be a positive integer'); process.exit(2); }
  return o;
}

function slotLine(name, perSlot) {
  const parts = Object.entries(perSlot)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([s, e]) => `slot ${s}: ${e.pass}/${e.total} (${e.accuracy.toFixed(3)})`);
  return `  ${name}: ${parts.length ? parts.join('  ') : '(no rows)'}`;
}
function flipLine(name, flip) {
  if (!flip.measurable) return `  ${name} flip: NOT MEASURED (fewer than 3 slots; no mid to compare)`;
  return `  ${name} flip: edge=${flip.edge.toFixed(3)} mid=${flip.mid.toFixed(3)} drop=${flip.drop.toFixed(3)} conditionMet=${flip.conditionMet}`;
}

async function main() {
  const o = parse(process.argv.slice(2));
  const out = await runSweep({ queriesPath: o.queries, legs: o.legs, model: o.model, ollamaUrl: o.ollamaUrl, slotsCap: o.slots });
  if (o.write) writeFileSync(o.write, JSON.stringify(out, null, 2) + '\n');
  if (o.json) process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  else {
    console.log(`position-sweep @ ${out.git_sha}  eligible=${out.eligible}  gold_not_retrieved=[${out.gold_not_retrieved.join(' ')}]`);
    if (out.legs.a.per_slot) { console.log(slotLine('leg a (structural)', out.legs.a.per_slot)); console.log(flipLine('leg a', out.legs.a.flip)); }
    else console.log(`  leg a: NOT MEASURED (${out.legs.a.reason})`);
    if (out.legs.b.measured) { console.log(slotLine('leg b (model)', out.legs.b.per_slot)); console.log(flipLine('leg b', out.legs.b.flip)); }
    else console.log(`  leg b: NOT MEASURED (${out.legs.b.reason})`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
