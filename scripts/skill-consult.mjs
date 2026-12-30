// skill-consult.mjs — Self-growth S4 (design §b B2, ◆13/17/18). ANNOTATE-ONLY
// consult path: given a demand or question, nn.scan over the skills'
// operational-block trigger text returns candidate skills with match reasons.
// V1 performs NO execution, files NO dispatch, writes NO graph nodes — it
// only annotates, and records each match as a DISTINCT event type
// (event 'consult', outcome 'annotated') in .brain/skill-runs.jsonl, carrying
// NO demand/question text. A consult never routes non-general-scope text to
// an egress-capable skill (tier 2 / cost api): the demand is classified
// FIRST (scripts/classify.mjs, fail-closed).
//
// Promotion is earned per skill (◆18): >= 20 logged consults and >= 80% of
// the last 20 accepted on Max's review -> execute-eligible; the registry
// records the promotion (gen-skill-registry.mjs).
//
// Exports: parseOperationalBlock, checkSkillTriggers, consultSkill,
//   recordConsult, reviewConsult, promotionStatus.
// All functions take { root, ... } — root defaults to BRAIN_ROOT env, now to
// BRAIN_NOW. Clocks are test-pinned via BRAIN_NOW fixtures.
import { readFileSync, existsSync, mkdirSync, appendFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { KINDS } from './demands.mjs';
import { classify } from './classify.mjs';
import { scan as nnScan } from './nn.mjs';

// ---------- small utils ----------
const resolveRoot = (root) => root ?? process.env.BRAIN_ROOT ?? process.cwd();
const resolveNow = (now) => now ?? process.env.BRAIN_NOW ?? new Date().toISOString();
const brainDir = (root) => join(root, '.brain');
const skillRunsPath = (root) => join(brainDir(root), 'skill-runs.jsonl');

function readJsonl(p) {
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function appendJsonl(p, row) {
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(row) + '\n');
}

// ---------- operational block (D1) ----------
// Section shape (bullet list, lowercase hyphenated keys; ends at the next
// `## ` heading or EOF). Returns null unless ALL nine keys are present.
export const BLOCK_KEYS = ['purpose', 'trigger-kinds', 'trigger-keywords', 'trigger-entities', 'trigger-graph', 'inputs', 'procedure', 'outputs', 'cost-tier'];
export function parseOperationalBlock(text) {
  const src = String(text ?? '');
  const idx = src.indexOf('## Operational block');
  if (idx < 0) return null;
  const rest = src.slice(idx + '## Operational block'.length);
  const end = rest.search(/\n## /);
  const section = end >= 0 ? rest.slice(0, end) : rest;
  const vals = {};
  for (const line of section.split('\n')) {
    const m = /^-\s*([a-z][a-z-]*):\s*(.*)$/.exec(line.trim());
    if (m) vals[m[1]] = m[2].trim();
  }
  if (!BLOCK_KEYS.every((k) => typeof vals[k] === 'string' && vals[k].length > 0)) return null;
  const split = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    purpose: vals.purpose,
    kinds: split(vals['trigger-kinds']).map((k) => k.toLowerCase()),
    keywords: split(vals['trigger-keywords']),
    entities: vals['trigger-entities'],
    graph: vals['trigger-graph'],
    inputs: vals.inputs,
    procedure: vals.procedure,
    outputs: vals.outputs,
    costTier: Number.parseInt(vals['cost-tier'], 10),
  };
}

// ---------- skill discovery (mirrors gen-skill-registry.mjs accept rule) ----------
// Top-level *.md or <dir>/SKILL.md only (plus imported/ and acquired/
// recursion); candidates/, scripts/, references/ and assets/ skipped.
const SKIP_DIRS = new Set(['candidates', 'scripts', 'references', 'assets']);
function discoverSkillFiles(root) {
  const skillsDir = join(root, 'skills');
  const out = [];
  if (!existsSync(skillsDir)) return out;
  const scanDir = (dir, prefix = '') => {
    for (const f of readdirSync(dir).sort()) {
      if (SKIP_DIRS.has(f)) continue;
      const full = join(dir, f);
      if (statSync(full).isDirectory()) {
        if (prefix === '') {
          const sm = join(full, 'SKILL.md');
          if (existsSync(sm) && statSync(sm).isFile()) out.push(`${f}/SKILL.md`);
          if (f === 'acquired') scanDir(full, 'acquired/');
          if (f === 'imported') scanDir(full, 'imported/');
        } else if (prefix === 'acquired/') {
          const sm = join(full, 'SKILL.md');
          if (existsSync(sm) && statSync(sm).isFile()) out.push(`${prefix}${f}/SKILL.md`);
        }
      } else if (f.endsWith('.md') && f !== 'REGISTRY.md' && f !== 'REQUEST-PROTOCOL.md') {
        out.push(prefix + f);
      }
    }
  };
  scanDir(skillsDir);
  return out;
}

function parseFrontmatter(text) {
  const m = String(text ?? '').match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if (v.length > 1 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    fm[k] = v;
  }
  return fm;
}

// -> [{ name, file, fm, block|null }] for every discoverable skill doc.
function loadSkills(root) {
  const out = [];
  for (const f of discoverSkillFiles(root)) {
    let text;
    try { text = readFileSync(join(root, 'skills', f), 'utf8'); } catch { continue; }
    const fm = parseFrontmatter(text);
    if (!fm || !fm.name) continue;
    out.push({ name: fm.name, file: f, fm, block: parseOperationalBlock(text) });
  }
  return out;
}

// ---------- D5: doctor check on triggers ----------
// Every trigger-kind must exist in the closed demand-kind enum KINDS, the
// block's cost-tier must match the frontmatter tier, and (tier, cost) must
// be one of (0, free), (1, subscription), (2, api). Skills without an
// operational block are skipped here — the missing block is the admission
// gate's job (◆17), not this check's.
// -> { ok, errors: [{ skill, issue }] }
export function checkSkillTriggers({ root } = {}) {
  root = resolveRoot(root);
  const errors = [];
  for (const s of loadSkills(root)) {
    if (!s.block) continue;
    for (const kind of s.block.kinds) {
      if (!KINDS.includes(kind)) {
        errors.push({ skill: s.name, issue: `trigger-kind '${kind}' is not a demand kind (KINDS: ${KINDS.join(', ')})` });
      }
    }
    const tier = Number(s.fm.tier);
    if (!Number.isInteger(s.block.costTier) || s.block.costTier !== tier) {
      errors.push({ skill: s.name, issue: `cost-tier ${s.block.costTier} does not match frontmatter tier ${s.fm.tier}` });
    }
    const cost = String(s.fm.cost ?? '');
    const pairOk = (tier === 0 && cost === 'free') || (tier === 1 && cost === 'subscription') || (tier === 2 && cost === 'api');
    if (!pairOk) {
      errors.push({ skill: s.name, issue: `tier/cost pair (${s.fm.tier}, ${cost}) is not one of (0, free), (1, subscription), (2, api)` });
    }
  }
  return { ok: errors.length === 0, errors };
}

// ---------- consult ledger ----------
// Consult rows are a DISTINCT event type: { v: 1, ts, skill,
// event: 'consult', outcome: 'annotated', reasons } — NO demand text.
export function recordConsult({ root, skill, reasons, now } = {}) {
  root = resolveRoot(root); now = resolveNow(now);
  const row = { v: 1, ts: now, skill, event: 'consult', outcome: 'annotated', reasons: Array.isArray(reasons) ? reasons : [] };
  appendJsonl(skillRunsPath(root), row);
  return row;
}

// Max's review of one consult: { v: 1, ts, skill, event: 'consult-review',
// outcome: 'accepted' | 'rejected', ref: consultTs }.
export function reviewConsult({ root, skill, consultTs, accepted, now } = {}) {
  root = resolveRoot(root); now = resolveNow(now);
  const row = { v: 1, ts: now, skill, event: 'consult-review', outcome: accepted ? 'accepted' : 'rejected', ref: consultTs };
  appendJsonl(skillRunsPath(root), row);
  return row;
}

// Promotion is earned (◆18): consults = count of event 'consult' rows for
// the skill (real run rows never count); acceptedOfLast20 = among the LAST
// 20 consult rows (by ts), how many have a matching accepted review.
// eligible iff consults >= 20 AND acceptedOfLast20 >= 16 (80% of 20).
export function promotionStatus({ root, skill } = {}) {
  root = resolveRoot(root);
  const rows = readJsonl(skillRunsPath(root));
  const consults = rows.filter((r) => r.skill === skill && r.event === 'consult');
  const sorted = [...consults].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const last20 = sorted.slice(-20);
  const acceptedRefs = new Set(rows
    .filter((r) => r.skill === skill && r.event === 'consult-review' && r.outcome === 'accepted')
    .map((r) => r.ref));
  const acceptedOfLast20 = last20.filter((r) => acceptedRefs.has(r.ts)).length;
  return { skill, consults: consults.length, acceptedOfLast20, eligible: consults.length >= 20 && acceptedOfLast20 >= 16 };
}

// ---------- D6/D7: the consult path ----------
// Trigger text for the scan: the skill name + its trigger kinds + keywords
// (the block's trigger core). Purpose prose and registry descriptions stay
// OUT — free prose shares stopwords with any question and would match
// everything.
function triggerText(s) {
  return [s.name, ...s.block.kinds, ...s.block.keywords].join(' ');
}

// Reasons cite the matched trigger: keyword / demand kind / skill name.
function matchReasons(s, qlow) {
  const reasons = [];
  for (const k of s.block.keywords) {
    if (k && qlow.includes(k.toLowerCase())) reasons.push(`keyword:${k}`);
  }
  for (const kind of s.block.kinds) {
    if (kind && qlow.includes(kind)) reasons.push(`kind:${kind}`);
  }
  const nameToks = s.name.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  const qToks = new Set(qlow.split(/[^a-z0-9]+/).filter(Boolean));
  if (nameToks.some((t) => qToks.has(t))) reasons.push(`name:${s.name}`);
  return reasons;
}

// consultSkill({ root, text, source, userTag, scanFn, now }) ->
//   { ok, scope, candidates: [{ skill, reasons, score }] }.
// The demand is classified FIRST (fail-closed); a non-'general' scope NEVER
// returns an egress-capable skill (tier 2 / cost api). scanFn defaults to
// nn.scan over trigger-text facts ({ fid: skill, text, key: skill,
// window: null }) with the (question, facts, opts) -> [{ fid, score }]
// contract. ANNOTATE-ONLY: one consult row per matched candidate, no
// execution, no dispatch, no graph-node write.
export async function consultSkill({ root, text, source, userTag, scanFn, now } = {}) {
  root = resolveRoot(root); now = resolveNow(now);
  const q = String(text ?? '');
  const { class: scope } = classify({ text: q, source, user_tag: userTag });
  const skills = loadSkills(root).filter((s) => s.block);
  const facts = skills.map((s) => ({ fid: s.name, text: triggerText(s), key: s.name, window: null }));
  const scan = scanFn ?? nnScan;
  // The seam accepts both shapes: the injected stub contract
  // (question, facts, opts) -> [{ fid, score }], and the real nn.scan,
  // which returns rankFacts' { hits: [{ fid, score, ... }], debug }.
  const raw = (await scan(q, facts, {})) ?? [];
  const hits = Array.isArray(raw) ? raw : (Array.isArray(raw.hits) ? raw.hits : []);
  const byName = new Map(skills.map((s) => [s.name, s]));
  const qlow = q.toLowerCase();
  const candidates = [];
  for (const h of hits) {
    const s = byName.get(h?.fid);
    if (!s) continue;
    // D7 personal-scope guard: egress-capable skills see general scope only.
    if (scope !== 'general' && (Number(s.fm.tier) === 2 || String(s.fm.cost ?? '').toLowerCase() === 'api')) continue;
    candidates.push({ skill: s.name, reasons: matchReasons(s, qlow), score: typeof h.score === 'number' ? h.score : 0 });
  }
  candidates.sort((a, b) => b.score - a.score || (a.skill < b.skill ? -1 : a.skill > b.skill ? 1 : 0));
  for (const c of candidates) recordConsult({ root, skill: c.skill, reasons: c.reasons, now });
  return { ok: true, scope, candidates };
}
