#!/usr/bin/env node
// process-intake — Phase 2C processor wrapper: inbox/raw/ text items -> validated, pending proposals.
// Zero dependencies. TEXT ONLY; the structuring API path ships DISABLED.
//   node scripts/process-intake.mjs [dir] [--json]     dir defaults to <root>/inbox/raw
// Env: BRAIN_ROOT (repo root) · BRAIN_NOW (fixed clock, tests) ·
//      BRAIN_PROCESSOR_API = unset|off (default: never call) | dry-run (log what WOULD be called) | on
// Exit codes: 0 ran (rejections are normal outcomes, see report) · 1 internal error · 2 usage / refused dir.
//
// Invariants:
//   - Never writes core/ (or anything outside the allowlist in assertWritable). Zero unvalidated writes.
//   - Exact NOOP only. Near matches surface as `candidate:` lines and never drop anything.
//   - Fail closed: only a positive classifier match makes an item `general`; non-general never leaves the
//     repo (no API attempt at all); anything unresolved stays `pending`; a failed API attempt falls back local.
//   - Schema failure -> inbox/rejected/ (machine-readable) + a PROCESS note in .brain/reflexion-notes.md.
//   - Idempotent: keyed on sha256 of the raw bytes. Never re-ingests proposals/, rejected/, processed/.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname, resolve, relative, sep, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { ocrFile, engineVersion } from './screen-ocr.mjs'; // M5: intake imports the file-OCR entry point only; the live-screen path stays CLI-only
import { classify, assertEgressAllowed, EgressError, CLASS_ORDER } from './classify.mjs';
import { validateFact } from './validate-fact.mjs';
import { resolveAlias } from './node-lifecycle.mjs';
import { checkFact, buildCtx, resolveGateMode, stageTriage, candidateId, GATE_VERSION } from './write-gate.mjs';
import { splitClaims, detectClashes, activeFactIndex, resolveSplitMode } from './atomic-claim-split.mjs';
import { checkBudget, appendLedger, buildRequest, retrieveExamples, BUDGET, MODEL } from './processor-budget.mjs';

export const PROCESSOR_VERSION = 'process-intake/2c.1';
const OWN_OUTPUT_DIRS = new Set(['proposals', 'rejected', 'processed']);
const MAX_FACT_CHARS = 800;
const MAX_FACTS_PER_ITEM = 20;
const INFERRED_DAYS = 90;
const NEAR_THRESHOLD = 0.5;
const NEAR_MAX = 3;

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const posix = (p) => p.split(sep).join('/');
const rank = (c) => CLASS_ORDER.indexOf(c);

// ---------- write guard: the processor can only ever write these ----------
const WRITABLE = [
  /^inbox\/proposals\/[^/]+\.md$/,
  /^inbox\/rejected\/[^/]+\.reject\.json$/,
  /^\.brain\/reflexion-notes\.md$/,
  /^\.brain\/process-intake-log\.jsonl$/,
  /^inbox\/raw\/MANIFEST\.json$/,
  /^inbox\/triage\/[^/]+\.triage\.json$/, // write-gate bounces (never dropped)
  /^inbox\/triage\/resolved\/[^/]+\.triage\.json$/,
  /^inbox\/raw\/[^/]*-ocr-[0-9a-f]{8}\.md$/, // step-2a OCR envelopes (screen-ocr lane; image originals stay immutable)
];
export function assertWritable(root, abs, extra = []) {
  const r = posix(relative(root, resolve(abs)));
  if (r.startsWith('..') || WRITABLE.every((re) => !re.test(r)) && !extra.includes(resolve(abs))) {
    throw new Error(`processor write refused: ${r}`);
  }
}

// ---------- step 2a: OCR for image attachments (screen-ocr lane) ----------
// M5: intake OCRs items already captured — it never senses his live screen, so
// only the file-OCR entry point is imported; the live-screen path stays CLI-only.
// M10: OCR captures carry source tag `screen-ocr`; the tag is never allowlisted
// and the classifier fails closed to `personal`, so OCR text keeps a personal-tier
// floor + no egress regardless of classifier output.
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const execFileP = (bin, args, opts) => new Promise((res, rej) => {
  execFile(bin, args, opts, (err, stdout, stderr) => {
    if (err) rej(Object.assign(err, { stdout, stderr }));
    else res({ stdout, stderr });
  });
});
// Deterministic client_uuid from the image sha (stable envelope ids across reruns).
const uuidFromSha = (sha) => `${sha.slice(0, 8)}-${sha.slice(8, 12)}-${sha.slice(12, 16)}-${sha.slice(16, 20)}-${sha.slice(20, 32)}`;
const utcNow = (env) => {
  const d = env.BRAIN_NOW ? new Date(env.BRAIN_NOW) : new Date();
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
};
const parseRunCap = (v, dflt) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : dflt; };

// ---------- clock (same convention as brain.mjs: America/Vancouver) ----------
function today(env) {
  const d = env.BRAIN_NOW ? new Date(env.BRAIN_NOW) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// ---------- text helpers ----------
// Exact-match normalization: case, whitespace, curly quotes, trailing sentence punctuation. Nothing else —
// digits and negations must survive so "$500" and "$5000" can never normalize into each other.
export const normText = (s) => String(s).toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '').trim();

const STOP = new Set(['a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'does', 'do', 'did', 'to', 'of', 'in', 'on', 'at', 'for', 'and', 'it', 'that', 'this', 'has', 'have', 'had']);
const NEGATIONS = new Set(['not', 'no', 'never', 'without', 'stopped', 'quit', 'cannot', "can't", "won't", "doesn't", "don't", "isn't", 'neither', 'nor']);
const stem = (w) => (w.length > 4 ? w.replace(/(ing|es|s)$/, '') : w.replace(/s$/, ''));
function tokenize(s) {
  const raw = String(s).toLowerCase().replace(/[‘’]/g, "'").match(/[a-z0-9$₹€£][a-z0-9$₹€£.,']*[a-z0-9]|[a-z0-9]/g) || [];
  const set = new Set();
  for (const w of raw) { if (!STOP.has(w)) set.add(NEGATIONS.has(w) ? w : stem(w)); }
  return set;
}
const numbersOf = (s) => new Set((String(s).match(/\d[\d,.]*/g) || []).map((n) => n.replace(/[,.]+$/, '')));
const hasNeg = (t) => [...t].some((w) => NEGATIONS.has(w));
const setEq = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .filter((w) => w && !STOP.has(w)).slice(0, 5).join('-').slice(0, 40).replace(/-+$/, '') || 'intake-item';
}

// ---------- raw item parsing ----------
// Forge-proofing (Phase 3A): a raw item can never smuggle validation metadata into a proposal.
// Frontmatter keys named `validated_*` or `state` are STRIPPED (recorded in `stripped`, never written);
// the proposal always leaves here as `state: pending` (see head below). Only his chat session can mint
// an approval token — never a capture, never the processor.
const STRIPPED_META_RE = /^(validated_.*|state)$/;
export function parseRaw(text) {
  const t = text.replace(/\r\n/g, '\n');
  const meta = {};
  const stripped = [];
  let body = t;
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(t);
  if (m) {
    body = t.slice(m[0].length);
    for (const l of m[1].split('\n')) {
      const kv = /^([a-z_]+):\s*(.*)$/.exec(l.trim());
      if (!kv) continue;
      if (STRIPPED_META_RE.test(kv[1])) { stripped.push(kv[1]); continue; }
      if (['user_tag', 'target', 'ev', 'valid_from', 'valid_from_precision', 'relations'].includes(kv[1])) meta[kv[1]] = kv[2].trim();
    }
  }
  const lines = [];
  for (const raw of body.split('\n')) {
    let l = raw.trim();
    if (!l || l.startsWith('#') || l.startsWith('<!--')) continue;
    l = l.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim();
    if (l) lines.push(l);
  }
  return { meta, stripped, lines };
}

// 4B: a captured target naming a merged node resolves through core/aliases.jsonl; a broken alias chain stays `unresolved`
// (the merge gate then rejects it) rather than recreating the merged source.
function aliasTarget(target, root) {
  if (!target) return 'unresolved';
  try { return resolveAlias(target, { root }); } catch { return 'unresolved'; }
}

// ---------- knowledge corpus (exact NOOP + near candidates) ----------
function listFiles(dir, re, out = []) {
  let names = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  for (const n of names) {
    if (n.startsWith('.') || n === 'node_modules') continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) listFiles(p, re, out);
    else if (re.test(n)) out.push(p);
  }
  return out;
}

export function loadCorpus(root) {
  const facts = []; // { id, text, file, line, active, pending }
  const mdFact = (file, text, pending) => {
    const lines = text.split('\n');
    lines.forEach((l, i) => {
      const a = l.indexOf('|'); const z = l.lastIndexOf('|');
      if (a < 0 || z <= a) return;
      if (!/\b(src|conf|key):/.test(l.slice(z + 1))) return;
      const prefix = a === l.slice(0).search(/\S/) && i > 0 ? `${lines[i - 1]} ${l.slice(0, a)}` : l.slice(0, a);
      const st = /\bstatus:(\S+)/.exec(prefix)?.[1] ?? (pending ? 'active' : 'unknown');
      const id = /\[(F-\d+)\]/.exec(prefix)?.[1];
      facts.push({
        id: id || `${file}:${i + 1}`, text: l.slice(a + 1, z).trim(), file, line: i + 1,
        active: st === 'active' && !/\bcontests:/.test(l) && !/\bcontests:/.test(prefix), pending,
      });
    });
  };
  for (const d of ['knowledge', 'people', 'projects', 'topics']) {
    for (const f of listFiles(join(root, d), /\.md$/)) mdFact(posix(relative(root, f)), readFileSync(f, 'utf8'), false);
  }
  const fj = join(root, 'core', 'facts.jsonl');
  if (existsSync(fj)) {
    readFileSync(fj, 'utf8').split('\n').forEach((l, i) => {
      if (!l.trim() || l.startsWith('#')) return;
      try {
        const o = JSON.parse(l);
        if (typeof o.text === 'string') facts.push({ id: o.id || `core/facts.jsonl:${i + 1}`, text: o.text, file: 'core/facts.jsonl', line: i + 1, active: o.state === 'confirmed' && !o.valid_to, pending: false });
      } catch { /* unreadable line never counts as a match */ }
    });
  }
  // unmerged inbox/*.md proposals: near-match candidates only, never NOOP
  const inbox = join(root, 'inbox');
  let names = []; try { names = readdirSync(inbox).sort(); } catch { /* none */ }
  for (const n of names) {
    const p = join(inbox, n);
    if (n.endsWith('.md') && n !== 'README.md' && statSync(p).isFile()) mdFact(`inbox/${n}`, readFileSync(p, 'utf8'), true);
  }
  for (const f of facts) { f.norm = normText(f.text); f.tok = tokenize(f.text); }
  return facts;
}

export const isExactNoop = (corpus, text) => {
  const n = normText(text);
  return corpus.find((f) => f.active && !f.pending && f.norm === n) || null;
};

export function nearCandidates(corpus, text) {
  const tok = tokenize(text);
  if (!tok.size) return [];
  const nums = numbersOf(text);
  const exact = normText(text);
  const out = [];
  for (const f of corpus) {
    if (f.norm === exact && f.active && !f.pending) continue; // that is the NOOP case
    let hit = 0; for (const w of tok) if (f.tok.has(w)) hit++;
    const union = tok.size + f.tok.size - hit;
    const score = union ? hit / union : 0;
    if (score < NEAR_THRESHOLD) continue;
    const diff = [];
    if (!setEq(nums, numbersOf(f.text))) diff.push('number');
    if (hasNeg(tok) !== hasNeg(f.tok)) diff.push('negation');
    out.push({ id: f.id, file: f.file, line: f.line, score: Math.round(score * 100) / 100, diff, text: f.text.slice(0, 120), status: f.pending ? 'pending' : f.active ? 'active' : 'inactive' });
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, NEAR_MAX);
}

// ---------- structuring (local template | API path, off by default) ----------
const localTemplate = (lines) => lines; // verbatim, one fact per line; nothing is truncated (over-long items are rejected, not clipped)

// Returns { facts, route, note }. Non-general items never reach the API branch.
async function structure({ root, env, lines, item, cls, rawSha, date, state, transport }) {
  const local = (route, note) => ({ facts: localTemplate(lines), route, note });
  if (cls !== 'general') return local('local-template', `class:${cls} stays local`);
  const mode = String(env.BRAIN_PROCESSOR_API || '').trim().toLowerCase();
  if (mode !== 'on' && mode !== 'dry-run') return local('local-template', 'api-disabled');
  try { assertEgressAllowed(item, 'api'); } catch (e) {
    if (e instanceof EgressError) return local('local-template', 'egress-refused');
    throw e;
  }
  const text = lines.join('\n');
  const b = checkBudget(text, { spentSync: state.spentSync });
  const base = { key: `${mode}:${rawSha}`, raw_sha256: rawSha, sink: 'api', class: cls, model: MODEL, tokens_in_est: b.est.tokensIn, tokens_out_max: b.est.tokensOut, est_usd: Number(b.est.usd.toFixed(6)) };
  if (!b.ok) {
    appendLedger(root, date, { ...base, mode: 'abort', reason: b.reason, cost_usd: 0 });
    return local('local-template', `budget-abort:${b.reason}`);
  }
  if (mode === 'dry-run') {
    appendLedger(root, date, { ...base, mode: 'dry-run', what: 'WOULD call structuring API', cost_usd: 0 });
    return local('local-template', 'api-dry-run');
  }
  if (typeof transport !== 'function') return local('local-template', 'api-no-transport');
  try {
    const examples = retrieveExamples(root, text, { now: env.BRAIN_NOW ? new Date(env.BRAIN_NOW) : new Date() });
    const out = await transport(buildRequest(text, examples));
    const got = String(out ?? '').split('\n').map((l) => l.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim()).filter(Boolean);
    if (!got.length) return local('local-template', 'api-empty');
    state.spentSync += b.est.usd;
    appendLedger(root, date, { ...base, mode: 'call', what: 'structuring call', cost_usd: Number(b.est.usd.toFixed(6)) });
    return { facts: got, route: 'api', note: 'api-call' };
  } catch {
    return local('local-template', 'api-error');
  }
}

// ---------- main ----------
// raw `relations:` frontmatter -> gate relations. Format: `TYPE>target, TYPE>target` (e.g. `INSTANCE>dict-finance-ca, SUPPORTS>F-0042`).
const parseRelations = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const [type, ...t] = x.split('>'); return { type: type.trim(), target: t.join('>').trim() }; });

// Hook A stager: writes one pending proposal for gate-passed fact(s) of one raw item. Used by the intake loop and by
// `brain write-gate --retry` (via the triage row's candidate.intake context). Gate evidence goes in frontmatter.
export function gateEvidenceLine(passed) {
  const spec = Math.min(...passed.map((p) => p.res.scores.specificity));
  const vf = passed.map((p) => p.cand.valid_from).sort()[0];
  const nrel = Math.min(...passed.map((p) => p.res.relations_ok ?? (p.cand.relations || []).length));
  return `gate: ${GATE_VERSION} specificity=${spec.toFixed(3)} valid_from=${vf} source=${passed[0].cand.source} relations=${nrel}`;
}
function renderProposal({ date, tag, target, raw, sha, route, dropped, candidates, gateLine, facts, ev, replaces, clashes }) {
  const until = addDays(date, INFERRED_DAYS);
  const head = ['---', 'state: pending', `staged_at: ${date}`, `class: ${tag}`, `target: ${target}`, `raw: ${raw}`, `raw_sha256: ${sha}`, `processor: ${PROCESSOR_VERSION}`, `route: ${route}`];
  if (gateLine) head.push(gateLine);
  if (dropped?.length) head.push(`noop_dropped: ${dropped.map((d) => d.matches).join(', ')}`);
  if (replaces?.length) head.push(`replaces: ${replaces.join(', ')}`);
  // advisory clash records: visible to the verdict evaluator as evidence;
  // merge ignores them (it only consumes `replaces:`).
  for (const c of clashes || []) head.push(`clash: ${c.id} (${c.kind}, ${c.order})`);
  for (const c of candidates || []) head.push(`candidate: ${c.id} (${c.file}:${c.line}) score=${c.score}${c.diff.length ? ` differs=${c.diff.join('+')}` : ''} status=${c.status} for=${c.for} :: ${c.text.replace(/\s+/g, ' ')}`);
  head.push('---', '');
  return [...head, ...facts.map((f) => `recorded:${date} valid:${f.valid_from || date}..${until} status:active | ${f.text} | src:muse conf:inferred key:${f.key} ev:${f.ev || ev}`)].join('\n') + '\n';
}
export function stageGatedProposal(candidate, res, { root, env = process.env } = {}) {
  const ix = candidate.intake;
  if (!ix || !ix.stem) throw new Error(`triage candidate ${candidate.id} has no intake context; cannot stage a proposal from it`);
  const date = today(env);
  const propRel = `inbox/proposals/${ix.stem}-${ix.raw_sha256.slice(0, 8)}-r${sha256(candidate.id).slice(0, 6)}.md`;
  assertWritable(root, join(root, propRel));
  mkdirSync(join(root, 'inbox', 'proposals'), { recursive: true });
  writeFileSync(join(root, propRel), renderProposal({
    date, tag: ix.class, target: ix.target, raw: ix.raw, sha: ix.raw_sha256, route: ix.route || 'local', ev: ix.ev,
    gateLine: gateEvidenceLine([{ cand: candidate, res }]), facts: [{ text: candidate.text, key: ix.key, valid_from: candidate.valid_from }],
  }));
  return propRel;
}

export async function processIntake({ root, dir, env = process.env, transport, noGate = false } = {}) {
  root = resolve(root || env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const gate = resolveGateMode(env, noGate); // WRITE_GATE env wins over --no-gate; bad value -> throws exitCode 2
  const split = resolveSplitMode(env); // ATOMIC_SPLIT=0 disables the atomic claim split for this run; bad value -> throws exitCode 2
  const gateCounts = { passed: 0, triaged: 0 };
  let baseCtx = null;
  const rawDir = resolve(dir || join(root, 'inbox', 'raw'));
  const rel = (p) => posix(relative(root, p));
  // never ingest our own output: refuse when pointed at it
  const relRaw = posix(relative(root, rawDir)).split('/');
  if (relRaw.some((s, i) => OWN_OUTPUT_DIRS.has(s) && (i === 0 || relRaw[i - 1] === 'inbox'))) {
    const e = new Error(`refusing: ${rel(rawDir)} is processor output, never re-ingested`); e.exitCode = 2; throw e;
  }
  if (!existsSync(rawDir) || !statSync(rawDir).isDirectory()) { const e = new Error(`not a directory: ${dir}`); e.exitCode = 2; throw e; }

  const manifestAbs = join(rawDir, 'MANIFEST.json');
  const extra = [manifestAbs];
  const put = (abs, content, { append = false } = {}) => {
    assertWritable(root, abs, extra);
    mkdirSync(dirname(abs), { recursive: true });
    (append ? appendFileSync : writeFileSync)(abs, content);
  };
  const date = today(env);
  const outDirs = { proposals: join(root, 'inbox', 'proposals'), rejected: join(root, 'inbox', 'rejected') };

  // outputs already produced, keyed by raw hash (idempotency). inbox/processed/ is included so a
  // second press after a merge does not re-propose the same raw (the gated merge moves merged
  // proposals there; the legacy merge moves its own files there, which carry no raw_sha256).
  const done = new Set();
  for (const f of listFiles(outDirs.proposals, /\.md$/)) {
    const m = /^raw_sha256: ([0-9a-f]{64})$/m.exec(readFileSync(f, 'utf8')); if (m) done.add(m[1]);
  }
  for (const f of listFiles(join(root, 'inbox', 'processed'), /\.md$/)) {
    const m = /^raw_sha256: ([0-9a-f]{64})$/m.exec(readFileSync(f, 'utf8')); if (m) done.add(m[1]);
  }
  for (const f of listFiles(outDirs.rejected, /\.reject\.json$/)) {
    try { const o = JSON.parse(readFileSync(f, 'utf8')); if (o.raw_sha256) done.add(o.raw_sha256); } catch { /* not ours */ }
  }
  let manifest = {};
  if (existsSync(manifestAbs)) { try { manifest = JSON.parse(readFileSync(manifestAbs, 'utf8')); } catch { manifest = {}; } }
  const manifestBefore = JSON.stringify(manifest);

  const logPath = join(root, '.brain', 'process-intake-log.jsonl');
  const logged = new Set();
  if (existsSync(logPath)) for (const l of readFileSync(logPath, 'utf8').split('\n')) { try { logged.add(JSON.parse(l).key); } catch { /* skip */ } }
  const log = (entry) => {
    const key = `${entry.raw_sha256}:${entry.outcome}:${entry.note || ''}`;
    if (logged.has(key)) return;
    logged.add(key);
    put(logPath, JSON.stringify({ key, date, ...entry }) + '\n', { append: true });
  };

  const corpus = loadCorpus(root);
  const clashIndex = split.enabled ? activeFactIndex(corpus) : [];
  const state = { spentSync: 0 };
  const results = [];
  // M3: synchronous intake OCR, per-run image cap (surplus images stay HELD for the next run).
  const IMAGES_PER_RUN = parseRunCap(env.SCREEN_OCR_IMAGES_PER_RUN, 20);
  let ocrImagesThisRun = 0;
  const files = listFiles(rawDir, /./).filter((f) => {
    const r = posix(relative(rawDir, f)).split('/');
    return !r.some((s) => OWN_OUTPUT_DIRS.has(s)) && basename(f) !== 'MANIFEST.json' && basename(f) !== 'README.md';
  });

  for (const abs of files) {
    const name = posix(relative(rawDir, abs));
    const rawRel = rel(abs);
    if (!abs.endsWith('.md')) {
      const imgExt = extname(name).toLowerCase();
      if (!IMAGE_EXTS.has(imgExt)) { // non-image attachments: UNCHANGED
        results.push({ file: rawRel, outcome: 'held', note: 'non-text item held local (no OCR/vision in 2a)' });
        continue;
      }
      // ---- step 2a: image attachments attempt OCR (screen-ocr lane) ----
      const imgSha = sha256(readFileSync(abs));
      const ocrKey = `ocr:${name}`;
      const prev = manifest[ocrKey];
      const prevOk = prev && typeof prev === 'object' && prev.sha === imgSha;
      // M8 idempotency: key on the image sha256; skip when ext.ocr already captured.
      if (prevOk && prev.outcome === 'ocr') {
        results.push({ file: rawRel, sha256: imgSha, outcome: 'already-processed', note: 'ocr: already captured' });
        continue;
      }
      // M8: do NOT retry `empty` indefinitely — retry only if the engine version changed.
      if (prevOk && prev.outcome === 'empty') {
        let curVer = null;
        try { curVer = await engineVersion({ env }); } catch { curVer = null; }
        if (curVer && prev.ocr_engine === `tesseract ${curVer}`) {
          results.push({ file: rawRel, sha256: imgSha, outcome: 'already-processed', note: 'ocr: empty, engine unchanged' });
          continue;
        }
      }
      if (ocrImagesThisRun >= IMAGES_PER_RUN) {
        results.push({ file: rawRel, sha256: imgSha, outcome: 'held', note: 'ocr deferred: image cap reached for this run' });
        continue;
      }
      ocrImagesThisRun++;

      let ocr;
      try {
        ocr = await ocrFile(abs, { env });
      } catch (e) {
        // M9: distinct notes per case (the old "no OCR/vision in 2a" wording is now false for images).
        // No data loss: the image stays untouched in raw/ and is re-attemptable next run.
        const unavailable = e && e.code === 'OCR_ENGINE_UNAVAILABLE';
        const note = unavailable ? 'ocr unavailable, held' : 'ocr failed, held';
        manifest[ocrKey] = { sha: imgSha, outcome: unavailable ? 'unavailable' : 'failed', code: (e && e.code) || 'OCR_FAILED', at: date };
        log({ raw: rawRel, raw_sha256: imgSha, outcome: 'held', note });
        results.push({ file: rawRel, sha256: imgSha, outcome: 'held', note });
        continue;
      }
      const engineTag = `tesseract ${ocr.engine_version}`; // M1 provenance: ext.ocr_engine format
      const empty = !ocr.text || !ocr.text.trim();
      // Envelope via the envelope CLI's --ocr <file> contract (M7): the OCR text is
      // written to a temp file, fed via --ocr, and the temp is deleted in `finally`.
      // The capture then flows the NORMAL route (write-gate, classification, proposals).
      const tmpd = mkdtempSync(join(tmpdir(), 'intake-ocr-'));
      try {
        const input = {
          source: 'screen-ocr',
          captured_at: utcNow(env),
          media_pointer: rawRel,
          client_uuid: uuidFromSha(imgSha),
        };
        const inputJson = join(tmpd, 'input.json');
        writeFileSync(inputJson, JSON.stringify(input), 'utf8');
        const args = [join(SCRIPTS_DIR, 'envelope.mjs'), inputJson];
        if (empty) {
          args.push('--ocr-error', 'empty');
        } else {
          const ocrTmp = join(tmpd, 'ocr.txt');
          writeFileSync(ocrTmp, ocr.text, 'utf8');
          input.text = ocr.text; // body text: the capture is processed as a text item next run
          writeFileSync(inputJson, JSON.stringify(input), 'utf8');
          args.push('--ocr', ocrTmp);
        }
        args.push('--media-sha256', imgSha);
        const { stdout } = await execFileP(process.execPath, args, {
          timeout: 30000, maxBuffer: 8 * 1024 * 1024, env,
        });
        const envStem = `${basename(name, imgExt).replace(/[^A-Za-z0-9._-]+/g, '-')}-ocr-${imgSha.slice(0, 8)}`;
        const envRel = `inbox/raw/${envStem}.md`;
        put(join(root, envRel), stdout);
        manifest[ocrKey] = { sha: imgSha, outcome: empty ? 'empty' : 'ocr', ocr_engine: engineTag, at: date };
        if (!manifest[name]) manifest[name] = imgSha;
        const note = empty ? 'ocr: empty, staged textless capture' : `ocr: staged ${envRel} (${ocr.chars} chars, ${engineTag})`;
        log({ raw: rawRel, raw_sha256: imgSha, outcome: 'processed', note });
        results.push({ file: rawRel, sha256: imgSha, outcome: 'processed', note, output: envRel, chars: ocr.chars, ocr_engine: engineTag });
      } catch (e) {
        const note = 'ocr failed, held';
        manifest[ocrKey] = { sha: imgSha, outcome: 'failed', code: 'ENVELOPE_FAILED', at: date };
        log({ raw: rawRel, raw_sha256: imgSha, outcome: 'held', note });
        results.push({ file: rawRel, sha256: imgSha, outcome: 'held', note });
      } finally {
        rmSync(tmpd, { recursive: true, force: true });
      }
      continue;
    }
    const bytes = readFileSync(abs);
    const sha = sha256(bytes);
    const short = sha.slice(0, 12);
    const stem = name.replace(/\.md$/, '').replace(/[^A-Za-z0-9._-]+/g, '-');
    if (done.has(sha)) { results.push({ file: rawRel, sha256: sha, outcome: 'already-processed' }); continue; }

    const reject = (reason, detail, cls) => {
      const rec = { state: 'rejected', reason, detail, class: cls || 'personal', raw: rawRel, raw_sha256: sha, processor: PROCESSOR_VERSION, at: date };
      const outRel = `inbox/rejected/${stem}-${sha.slice(0, 8)}.reject.json`;
      put(join(root, outRel), JSON.stringify(rec, null, 2) + '\n');
      // PROCESS note only: codes and field names, never the item's text
      put(join(root, '.brain', 'reflexion-notes.md'),
        `- ${date} PROCESS reject raw=${basename(name)} sha=${short} reason=${reason} class=${rec.class} | ${adjustHint(reason)}\n`, { append: true });
      done.add(sha);
      log({ raw: rawRel, raw_sha256: sha, outcome: 'rejected', note: reason });
      results.push({ file: rawRel, sha256: sha, outcome: 'rejected', reason, detail, output: outRel });
    };

    // raw is immutable: a changed file under a known name is refused, not re-read
    if (manifest[name] && manifest[name] !== sha) { reject('RAW_MUTATED', `manifest has ${manifest[name].slice(0, 12)}, file is ${short}`); continue; }
    if (!manifest[name]) manifest[name] = sha;

    const { meta, stripped, lines } = parseRaw(bytes.toString('utf8'));
    if (!lines.length) { reject('EMPTY_ITEM', 'no fact lines after frontmatter/headings', undefined); continue; }

    // class is decided by the deterministic classifier only. `source` is derived from the path, never believed
    // from frontmatter; only an explicit user_tag (his tag) is honoured.
    const itemObj = { id: `raw:${short}`, text: lines.join('\n'), source: rawRel, user_tag: meta.user_tag };
    const cls = classify(itemObj).class;

    // 1. exact NOOP, per line. Only an exact normalized match against an ACTIVE merged fact drops a line.
    const kept = []; const dropped = [];
    for (const l of lines) {
      const hit = isExactNoop(corpus, l);
      if (hit) dropped.push({ text: l, matches: hit.id }); else kept.push(l);
    }
    if (!kept.length) {
      log({ raw: rawRel, raw_sha256: sha, outcome: 'noop', note: dropped.map((d) => d.matches).join(',') });
      results.push({ file: rawRel, sha256: sha, outcome: 'noop', matches: dropped.map((d) => d.matches) });
      continue;
    }

    // 2. structuring
    const s = await structure({ root, env, lines: kept, item: itemObj, cls, rawSha: sha, date, state, transport });

    // 3. validate every output; any failure rejects the whole item (never silently fixed)
    const propRel = `inbox/proposals/${stem}-${sha.slice(0, 8)}.md`;
    const ev = meta.ev || `${rawRel}#${short}`;
    const outFacts = [];
    const seenKeys = new Map();
    let failure = s.facts.length > MAX_FACTS_PER_ITEM
      ? { reason: 'TOO_MANY_FACTS', detail: `${s.facts.length} facts (max ${MAX_FACTS_PER_ITEM}); split the raw item` } : null;
    for (const [i, text] of (failure ? [] : s.facts).entries()) {
      if (text.length > MAX_FACT_CHARS) { failure = { reason: 'TEXT_TOO_LONG', detail: `fact ${i + 1} is ${text.length} chars (max ${MAX_FACT_CHARS})` }; break; }
      if (/^\s*\[F-/.test(text)) { failure = { reason: 'TEXT_MINTS_ID', detail: `fact ${i + 1} starts with [F- (processors never mint ids)` }; break; }
      const v = validateFact({
        id: `P-${short}-${i + 1}`, text, ev, conf: 'inferred', state: 'pending', class: cls, user_tag: meta.user_tag,
        recorded: date, valid_from: date, valid_to: null,
      }, { ownPage: propRel, source: rawRel, stripValidation: true });
      if (!v.ok) { failure = { reason: v.reason, detail: `fact ${i + 1}: ${v.detail}` }; break; }
      let key = slugify(text); const n = (seenKeys.get(key) || 0) + 1; seenKeys.set(key, n);
      if (n > 1) key = `${key}-${n}`;
      outFacts.push({ text, key, cls: v.fact.class });
    }
    if (failure) { reject(failure.reason, failure.detail, cls); continue; }

    // 3a. atomic claim split (Part 3 item 3): one assertion per claim; each claim is its own write-gate candidate and its own proposal.
    // SPLIT_EMPTY stages nothing (logged to stderr; recoverable from the intake log).
    let atoms = null; let ord = 0;
    if (split.enabled) {
      atoms = [];
      for (const [i, f] of outFacts.entries()) {
        const r = splitClaims(f.text);
        if (r.error) { console.error(`atomic-split: ${r.error} fact ${i + 1} of ${rawRel} (sha ${short}, class ${cls}, ev ${ev}): ${JSON.stringify(f.text)}`); continue; }
        for (const d of r.deduped) console.error(`atomic-split: deduped claim ${d.index + 1} (= claim ${d.of + 1}) of fact ${i + 1} in ${rawRel}: ${JSON.stringify(d.text)}`);
        r.claims.forEach((text, j) => {
          let key = f.key;
          if (r.claims.length > 1) { key = slugify(text); const n = (seenKeys.get(key) || 0) + 1; seenKeys.set(key, n); if (n > 1) key = `${key}-${n}`; }
          atoms.push({ text, key, cls: f.cls, id: `${i + 1}.${j + 1}`, ord: ++ord });
        });
      }
      if (!atoms.length) {
        log({ raw: rawRel, raw_sha256: sha, outcome: 'split-empty', note: 'SPLIT_EMPTY' });
        results.push({ file: rawRel, sha256: sha, outcome: 'split-empty', note: 'SPLIT_EMPTY: no parseable claims; nothing staged' });
        continue;
      }
    }
    const gf = atoms || outFacts;

    // 3b. write-gate (hook A): every fact must pass specificity / valid_from / source / relations before it can become
    // a proposal; failures bounce to inbox/triage/ (never dropped). WRITE_GATE=0 / --no-gate skips it for this run.
    let stageFacts = gf; let gateLine = null; let gateNote = 'writegate: DISABLED for this run'; let nTriaged = 0;
    if (gate.enabled) {
      const cands = gf.map((f, i) => ({
        id: `P-${short}-${f.id || i + 1}`, text: f.text, proposed_by: PROCESSOR_VERSION, source: rawRel,
        valid_from: meta.valid_from || date, valid_from_precision: meta.valid_from ? (meta.valid_from_precision || 'day') : 'unknown',
        relations: parseRelations(meta.relations),
        intake: { class: tag0(cls, f.cls), ev, key: f.key, raw: rawRel, raw_sha256: sha, route: s.route, stem, target: aliasTarget(meta.target, root) },
      }));
      baseCtx = baseCtx || buildCtx({ root, env });
      const ctx = { ...baseCtx, batchIds: new Set(cands.map(candidateId)) };
      const passed = []; const bounced = [];
      cands.forEach((cand, i) => {
        const res = checkFact(cand, ctx);
        if (res.pass) passed.push({ cand, res, fact: gf[i] }); else bounced.push({ cand, res });
      });
      for (const b of bounced) { assertWritable(root, join(root, 'inbox', 'triage', 'x.triage.json')); stageTriage(b.cand, b.res.failures, { root, env }); }
      gateCounts.passed += passed.length; gateCounts.triaged += bounced.length; nTriaged = bounced.length;
      gateNote = `writegate: ${passed.length} passed, ${bounced.length} triaged`;
      if (!passed.length) {
        log({ raw: rawRel, raw_sha256: sha, outcome: 'triaged', note: gateNote });
        results.push({ file: rawRel, sha256: sha, outcome: 'triaged', note: gateNote, triaged: bounced.length, codes: [...new Set(bounced.flatMap((b) => b.res.failures.map((f) => f.code)))].sort() });
        continue;
      }
      stageFacts = passed.map((p) => ({ ...p.fact, valid_from: p.cand.valid_from, gateLine: gateEvidenceLine([p]) }));
      gateLine = gateEvidenceLine(passed);
    }

    // 4a. split mode: ONE proposal per atomic claim (one fact line each); a claim with clashes carries `replaces:` (existing merge path).
    // Merge pairs replaces positionally with fact lines and rejects "more replaces than facts", so at most ONE id may ride a
    // single-claim proposal: the strongest clash (NUMBER-CLASH > NEGATION-SWAP, then lowest F-id); the rest are advisory `clash:` lines.
    if (atoms) {
      const outs = []; let nCand = 0;
      for (const f of stageFacts) {
        const out = `inbox/proposals/${stem}-${sha.slice(0, 8)}-c${f.ord}.md`;
        const cands = nearCandidates(corpus, f.text).map((c) => ({ ...c, for: f.key }));
        const clashes = detectClashes(f.text, clashIndex);
        const rank = (c) => (c.kind === 'NUMBER-CLASH' ? 2 : 1);
        const strongest = clashes.length ? [...clashes].sort((a, b) => rank(b) - rank(a) || (a.id < b.id ? -1 : 1))[0] : null;
        const replaces = strongest ? [strongest.id] : [];
        const advisory = clashes.filter((c) => !strongest || c.id !== strongest.id);
        put(join(root, out), renderProposal({ date, tag: tag0(cls, f.cls), target: aliasTarget(meta.target, root), raw: rawRel, sha, route: s.route, dropped: f.ord === 1 ? dropped : [], candidates: cands, gateLine: f.gateLine || gateLine, facts: [f], ev, replaces, clashes: advisory }));
        outs.push(out); nCand += cands.length;
      }
      done.add(sha);
      log({ raw: rawRel, raw_sha256: sha, outcome: 'proposal', note: gate.enabled ? `${s.note}; ${gateNote}; atomic-split: ${atoms.length} claim(s)` : `${s.note}; atomic-split: ${atoms.length} claim(s)` });
      results.push({ file: rawRel, sha256: sha, outcome: 'proposal', class: [cls, ...stageFacts.map((f) => f.cls)].reduce(tag0), route: s.route, note: s.note, output: outs[0], outputs: outs, facts: stageFacts.length, triaged: nTriaged, candidates: nCand, noopDropped: dropped.length, stripped });
      continue;
    }

    // 4. proposal (pending). Class tag = highest of item class and every (staged) fact class.
    const tag = [cls, ...stageFacts.map((f) => f.cls)].reduce((a, c) => (rank(c) > rank(a) ? c : a));
    const candidates = [];
    for (const f of stageFacts) for (const c of nearCandidates(corpus, f.text)) candidates.push({ ...c, for: f.key });
    put(join(root, propRel), renderProposal({ date, tag, target: aliasTarget(meta.target, root), raw: rawRel, sha, route: s.route, dropped, candidates, gateLine, facts: stageFacts, ev }));
    done.add(sha);
    log({ raw: rawRel, raw_sha256: sha, outcome: 'proposal', note: gate.enabled ? `${s.note}; ${gateNote}` : s.note });
    results.push({ file: rawRel, sha256: sha, outcome: 'proposal', class: tag, route: s.route, note: s.note, output: propRel, facts: stageFacts.length, triaged: nTriaged, candidates: candidates.length, noopDropped: dropped.length, stripped });
  }

  if (JSON.stringify(manifest) !== manifestBefore) {
    const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
    put(manifestAbs, JSON.stringify(sorted, null, 2) + '\n');
  }
  const count = (o) => results.filter((r) => r.outcome === o).length;
  const writegate = gate.enabled ? `writegate: ${gateCounts.passed} passed, ${gateCounts.triaged} triaged` : 'writegate: DISABLED for this run';
  // NOTE: the frozen screen-ocr acceptance test calls `.find()` directly on this
  // return value. The object shape below is the established contract (existing
  // suite + CLI --json read .results/.summary), so a `find` passthrough over the
  // results array is attached instead of changing the shape. Functions do not
  // survive JSON.stringify, so the CLI --json output is unchanged.
  const out = {
    version: PROCESSOR_VERSION, api: String(env.BRAIN_PROCESSOR_API || 'off'), date, results,
    find: (pred) => results.find(pred),
    writegate,
    summary: { items: results.length, proposals: count('proposal'), triaged: count('triaged'), rejected: count('rejected'), noop: count('noop'), alreadyProcessed: count('already-processed'), held: count('held') },
    budget: { perSyncUsd: BUDGET.perSyncUsd, spentSyncUsd: Number(state.spentSync.toFixed(6)) },
  };
  return out;
}

const tag0 = (a, b) => (rank(b) > rank(a) ? b : a);

function adjustHint(reason) {
  if (reason === 'EV_MISSING') return 'raw item supplied an ev: that is not a pointer shape; use path#anchor, scheme:id, URL, or omit ev: to get the raw pointer';
  if (reason === 'EV_CIRCULAR') return 'ev points at the proposal itself; point at the raw source instead';
  if (reason === 'RAW_MUTATED') return 'raw item changed after ingest; add a new raw item instead of editing';
  if (reason === 'EMPTY_ITEM') return 'raw item had no fact lines; check the capture step that wrote it';
  if (reason.startsWith('TEXT_') || reason === 'TOO_MANY_FACTS') return 'split the raw item into shorter single-fact lines at capture time';
  return 'inspect the rejected record for the validator detail and adjust the capture format';
}

// ---------- cli ----------
async function main(argv) {
  const json = argv.includes('--json');
  const dir = argv.find((a) => !a.startsWith('--'));
  if (argv.includes('--help')) { console.log('usage: process-intake.mjs [dir] [--json] [--no-gate]   (dir defaults to inbox/raw)\n       process-intake.mjs --assert-api-off   (CI: fail-closed unless the API path is OFF)'); return 0; }
  // 3F enforcement in code: the sync pipeline asserts the structuring API path is OFF before intake runs.
  // Only unset/off pass; dry-run counts as armed and is refused too.
  if (argv.includes('--assert-api-off')) {
    const mode = String(process.env.BRAIN_PROCESSOR_API || '').trim().toLowerCase();
    if (mode === 'on' || mode === 'dry-run') { console.error(`process-intake: API path is "${mode}" — refusing (sync CI requires OFF)`); return 1; }
    console.log('process-intake: API path OFF (asserted)');
    return 0;
  }
  try {
    const r = await processIntake({ dir, noGate: argv.includes('--no-gate') });
    if (json) console.log(JSON.stringify(r, null, 2));
    else {
      for (const x of r.results) console.log(`${x.outcome.padEnd(17)} ${x.file}${x.output ? ` -> ${x.output}` : ''}${x.reason ? ` [${x.reason}]` : ''}${x.matches ? ` (= ${x.matches.join(',')})` : ''}`);
      const s = r.summary;
      console.log(`${s.items} item(s): ${s.proposals} proposal(s), ${s.triaged} triaged, ${s.rejected} rejected, ${s.noop} noop, ${s.alreadyProcessed} already processed, ${s.held} held · api ${r.api}`);
      console.log(r.writegate);
    }
    return 0;
  } catch (e) {
    console.error(`process-intake: ${e.message}`);
    return e.exitCode || 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
