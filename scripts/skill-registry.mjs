// skill-registry — Phase 5D acquired-skill registry: demanded = STAYS. Zero deps, deterministic, NO model calls, NO network.
// registerSkill writes skills/acquired/<slug>.md and regenerates skills/REGISTRY.md (only ever via the generator child process).
// closeSkillWindow is the NELL-style demote: it closes the active window in the frontmatter. Skill files are NEVER deleted;
// the one exception is rolling back a file created by the CURRENT, uncommitted registerSkill call (the demand never left in-work).
// This module NEVER takes withLock and imports NOTHING from demands.mjs (one-way imports); it runs under the caller's withLock.
// Writes are repo-internal (skills/ tree only), so the 5A egress guard has no sink here. Not a source of facts: demands are not facts.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, lstatSync, unlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// closed 5A enum, restated (importing demands.mjs would make a cycle); a drift here fails closed in slugForDemand
const KINDS = ['skill', 'method', 'research', 'money', 'opportunity', 'technique', 'brainstorm'];
const ID_RE = /^D-\d+$/;
const SLUG_MAX = 60;

class Refusal extends Error { constructor(code, reason) { super(reason); this.code = code; } }
const refuse = (code, reason) => { throw new Refusal(code, reason); };

// store clock convention (BRAIN_NOW), same as demands.mjs; never a bare Date in logic so fixtures are deterministic
const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const today = () => nowDate().toISOString().slice(0, 10);

const acquiredDir = (root) => join(root, 'skills', 'acquired');
const registryPath = (root) => join(root, 'skills', 'REGISTRY.md');
const generatorPath = (root) => join(root, 'scripts', 'gen-skill-registry.mjs');

// ---------- slug ----------
// Collisions are impossible BY CONSTRUCTION only given 5A's invariant: demand ids are unique and immutable (the counter
// increments only on a successful append, and rows are never deleted). The slug embeds the id, so two demands never share one.
export function slugForDemand(d) {
  if (!d || typeof d !== 'object') return refuse('BAD_DEMAND', 'demand is not an object');
  if (typeof d.id !== 'string' || !ID_RE.test(d.id)) return refuse('BAD_DEMAND', 'id must match D-NNNN');
  if (!KINDS.includes(d.kind)) return refuse('BAD_DEMAND', `kind must be one of ${KINDS.join('|')}`);
  const head = `${d.id.toLowerCase()}-${d.kind}`;
  const words = String(d.statement ?? '').split(/\s+/)
    .map((w) => w.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, ''))
    .filter(Boolean).slice(0, 5);
  const slug = `${head}-${words.length ? words.join('-') : 'skill'}`.slice(0, SLUG_MAX).replace(/-+$/, '');
  return slug;
}

// ---------- frontmatter ----------
// single line only: lines equal to / starting with "---" are dropped (they could close the fence), whitespace collapsed
export const fmValue = (v) => String(v ?? '').split(/\r\n|\r|\n/).filter((l) => !l.trim().startsWith('---')).join(' ').replace(/\s+/g, ' ').trim();

const FM_RE = /^---\n([\s\S]*?)\n---/;
function parseSkill(text) {
  const m = FM_RE.exec(text);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"') && v.length > 1) || (v.startsWith("'") && v.endsWith("'") && v.length > 1)) v = v.slice(1, -1);
    fm[line.slice(0, i).trim()] = v;
  }
  return { fm, lines: m[1].split('\n'), rest: text.slice(m[0].length) };
}

export function skillFileForDemand(d) {
  const slug = slugForDemand(d);
  const ev = Array.isArray(d.ev) && d.ev.length ? d.ev.map(fmValue).join(', ') : 'none';
  const front = [
    '---',
    `name: ${slug}`,
    `description: ${fmValue(d.statement) || '(see Source demand below)'}`,
    'tier: 0',
    'cost: free',
    'owner: max',
    'limits: documentation entry; no runtime capability',
    'retirement: NELL-style: retire only via demoteDemand; never auto-deleted, never hand-deleted.',
    `tests: none (documentation entry); provenance: ${ev}; core/demands.jsonl ${d.id}`,
    `demand_id: ${d.id}`,
    'cross_apply:',
    'active: true',
    '---',
  ].join('\n');
  const body = [
    '',
    `# ${slug}`,
    '',
    '## Source demand',
    '',
    `- id: ${d.id}`,
    `- kind: ${d.kind}`,
    `- source: ${d.source}`,
    `- created_at: ${d.created_at}`,
    '',
    '### Statement',
    '',
    String(d.statement),
    '',
    '### Rationale',
    '',
    String(d.rationale),
    '',
  ].join('\n');
  return { slug, text: `${front}\n${body}` };
}

// ---------- scan ----------
// Accept rule (admission M3/M8): top-level *.md or <dir>/SKILL.md only, so
// script bundles register once and reference/candidate/script/asset docs stop
// adding WARN noise. candidates/, scripts/, references/ and assets/ subtrees
// are skipped everywhere (prevents demand_id hijack of real skills via
// filesFor/closeSkillWindow, and system-field spoofing).
const SCAN_SKIP_DIRS = new Set(['candidates', 'scripts', 'references', 'assets']);
function listMd(dir, rel = '') {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).sort()) {
    if (SCAN_SKIP_DIRS.has(f)) continue;
    const p = join(dir, f);
    let st; try { st = lstatSync(p); } catch { continue; }
    if (st.isDirectory()) out.push(...listMd(p, rel ? `${rel}/${f}` : f));
    else if (st.isFile() && f.endsWith('.md') && (rel === '' || f === 'SKILL.md')) out.push(p);
  }
  return out;
}

// every acquired file whose frontmatter demand_id == id; unreadable or malformed files are skipped, never crashed on
function filesFor(root, id) {
  const hits = [];
  for (const p of listMd(acquiredDir(root))) {
    let s; try { s = parseSkill(readFileSync(p, 'utf8')); } catch { continue; }
    if (s && s.fm.demand_id === id) hits.push(p);
  }
  return hits;
}

// read-only locate for demoteDemand: {ok:true, path|null} | {ok:false, code:'SKILL_DUPLICATE'}
export function locateSkillFile({ root, id }) {
  try {
    const hits = filesFor(root, id);
    if (hits.length > 1) return { ok: false, code: 'SKILL_DUPLICATE', reason: `${hits.length} skill files carry demand_id ${id}` };
    return { ok: true, path: hits[0] ?? null };
  } catch (e) { return { ok: false, code: 'SKILL_SCAN_ERROR', reason: String(e.message).slice(0, 120) }; }
}

// ---------- regen (the ONLY writer of REGISTRY.md) ----------
function regen(root) {
  const gen = generatorPath(root);
  if (!existsSync(gen)) return { ok: false, code: 'GENERATOR_MISSING', reason: 'scripts/gen-skill-registry.mjs not found under root' };
  const r = spawnSync(process.execPath, [gen], { cwd: root, shell: false, encoding: 'utf8', timeout: 30000 });
  if (r.error) return { ok: false, code: 'REGEN_FAILED', reason: `generator did not run: ${String(r.error.message).slice(0, 100)}` };
  if (r.status !== 0) return { ok: false, code: 'REGEN_FAILED', reason: `generator exit ${r.status}`, stderr: r.stderr };
  return { ok: true, stdout: r.stdout, stderr: r.stderr };
}

const snapshot = (p) => (existsSync(p) ? readFileSync(p) : null);
function restore(p, bytes) {
  if (bytes === null) { if (existsSync(p)) unlinkSync(p); } else writeFileSync(p, bytes);
}

// ---------- register ----------
// -> {ok:true, slug, path, recovered, rollback()} | {ok:false, code, reason}. Never throws.
// rollback() undoes ONLY this call's effects (new file removed, or an orphan's prior bytes restored; REGISTRY.md snapshot restored).
export function registerSkill({ root, demand }) {
  let undo = null;
  try {
    const { slug, text } = skillFileForDemand(demand);
    const dir = acquiredDir(root);
    const path = join(dir, `${slug}.md`);
    if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) return refuse('SKILL_EXISTS', 'skills/acquired is a symlink; refusing to write through it');
    let prior = null; // bytes of an orphan at the target path (same demand_id), restored on rollback instead of deleting
    if (existsSync(path) || lstatSafe(path)) {
      const st = lstatSync(path);
      if (!st.isFile()) return refuse('SKILL_EXISTS', `${slug}.md exists and is not a regular file`);
      const bytes = readFileSync(path);
      const s = parseSkill(bytes.toString('utf8'));
      if (!s || s.fm.demand_id !== demand.id) return refuse('SKILL_EXISTS', `skills/acquired/${slug}.md exists with a different or missing demand_id`);
      prior = bytes; // ORPHAN RECOVERY: same demand_id, deterministic rewrite
    }
    if (filesFor(root, demand.id).some((p) => p !== path)) return refuse('SKILL_DUPLICATE', `another skill file already carries demand_id ${demand.id}`);
    if (!existsSync(generatorPath(root))) return refuse('GENERATOR_MISSING', 'scripts/gen-skill-registry.mjs not found under root'); // before any write
    const regBytes = snapshot(registryPath(root));
    undo = () => { restore(path, prior); restore(registryPath(root), regBytes); };
    mkdirSync(dir, { recursive: true });
    writeFileSync(path, text);
    const g = regen(root);
    if (!g.ok) return refuse(g.code, g.reason);
    const reg = existsSync(registryPath(root)) ? readFileSync(registryPath(root), 'utf8') : '';
    if (!reg.includes(slug)) return refuse('REGISTRY_MISSING_ROW', `regenerated REGISTRY.md does not contain ${slug}`);
    if (String(g.stderr || '').split('\n').some((l) => /WARN/.test(l) && l.includes(slug))) return refuse('REGISTRY_WARN', `generator warned about ${slug}.md`);
    const rollback = undo;
    undo = null;
    return { ok: true, slug, path, recovered: prior !== null, rollback };
  } catch (e) {
    try { if (undo) undo(); } catch { /* best effort; the original reason is what matters */ }
    if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message };
    return { ok: false, code: 'REGISTER_ERROR', reason: String(e.message).slice(0, 120) };
  }
}

function lstatSafe(p) { try { return lstatSync(p); } catch { return null; } }

// ---------- close (demote) ----------
// Shared frontmatter-only close: body byte-identical, active:false + closed_at,
// limits prefixed once. Returns { text, changed } or null when unparseable.
function closeSkillFrontmatter(text, date) {
  const s = parseSkill(text);
  if (!s) return null;
  if (s.fm.active === 'false') return { text, changed: false };
  const lines = s.lines.filter((l) => !/^(active|closed_at)\s*:/.test(l));
  const li = lines.findIndex((l) => /^limits\s*:/.test(l));
  if (li >= 0) {
    const cur = lines[li].slice(lines[li].indexOf(':') + 1).trim();
    lines[li] = `limits: CLOSED ${date}; ${cur}`.trimEnd();
  } else lines.push(`limits: CLOSED ${date};`);
  lines.push('active: false', `closed_at: ${date}`);
  return { text: `---\n${lines.join('\n')}\n---${s.rest}`, changed: true };
}

// -> {ok:true, closed:false, reason} | {ok:true, closed:true, regenFailed?:true} | {ok:false, code}. Never throws.
export function closeSkillWindow({ root, id }) {
  try {
    const hits = filesFor(root, id);
    if (hits.length > 1) return { ok: false, code: 'SKILL_DUPLICATE', reason: `${hits.length} skill files carry demand_id ${id}` };
    if (!hits.length) return { ok: true, closed: false, reason: 'no linked skill file' };
    const path = hits[0];
    const r = closeSkillFrontmatter(readFileSync(path, 'utf8'), today());
    if (!r) return { ok: true, closed: false, reason: 'no linked skill file' };
    if (r.changed) writeFileSync(path, r.text);
    const g = regen(root);
    return g.ok ? { ok: true, closed: true } : { ok: true, closed: true, regenFailed: true };
  } catch (e) {
    return { ok: false, code: 'SKILL_WINDOW_ERROR', reason: String(e.message).slice(0, 120) };
  }
}

// Skill-file close by slug (admission retire path): shares closeSkillFrontmatter
// with closeSkillWindow (not a copy). Resolves skills/acquired/<slug>.md or
// skills/acquired/<slug>/SKILL.md. Never throws.
export function closeSkillWindowBySlug({ root, slug, now }) {
  try {
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) {
      return { ok: false, code: 'UNKNOWN_SKILL', reason: `bad slug ${slug}` };
    }
    const dir = acquiredDir(root);
    let path = null;
    for (const cand of [join(dir, `${slug}.md`), join(dir, slug, 'SKILL.md')]) {
      try { if (lstatSync(cand).isFile()) { path = cand; break; } } catch { /* next */ }
    }
    if (!path) return { ok: false, code: 'UNKNOWN_SKILL', reason: `no acquired skill ${slug}` };
    const date = (now ? String(now) : today()).slice(0, 10);
    const r = closeSkillFrontmatter(readFileSync(path, 'utf8'), date);
    if (!r) return { ok: false, code: 'SKILL_WINDOW_ERROR', reason: 'skill file has no parseable frontmatter' };
    if (r.changed) writeFileSync(path, r.text);
    const g = regen(root);
    return g.ok ? { ok: true, closed: true, path } : { ok: true, closed: true, path, regenFailed: true };
  } catch (e) {
    return { ok: false, code: 'SKILL_WINDOW_ERROR', reason: String(e.message).slice(0, 120) };
  }
}

// ---------- admit (skills admission pipeline) ----------
// Narrow additive install for a VERIFIED + SANDBOXED + APPROVED candidate.
// Mirrors registerSkill's write discipline: snapshot REGISTRY.md, write the
// skill, regen via the EXISTING generator child, require the
// REGISTRY_MISSING_ROW / REGISTRY_WARN checks, keep a rollback().
// Install layout: prompt-only -> skills/acquired/<slug>.md (single file);
// script -> skills/acquired/<slug>/ with SKILL.md (frontmatter rewritten
// line-wise to merge the admission keys; reserved keys were refused at
// verify, body byte-identical) + the full verified bundle.
// -> {ok:true, slug, path, rollback()} | {ok:false, code, reason}. Never throws.
// NEVER takes the admission lock itself: the caller (skill-admission.mjs) runs under it.
export function admitCandidate({ root, slug, bundleDir, admissionMeta }) {
  let undo = null;
  try {
    if (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) return refuse('BAD_SLUG', `bad slug ${slug}`);
    const meta = admissionMeta || {};
    const classification = meta.classification === 'script' ? 'script' : 'prompt-only';
    const dir = acquiredDir(root);
    const target = classification === 'script' ? join(dir, slug, 'SKILL.md') : join(dir, `${slug}.md`);
    let bundleText = null;
    try { bundleText = readFileSync(join(bundleDir, 'SKILL.md'), 'utf8'); } catch { return refuse('SCAN_FAILED', 'bundle SKILL.md unreadable'); }
    const parsed = parseSkill(bundleText);
    if (!parsed) return refuse('SCAN_FAILED', 'bundle SKILL.md has no parseable frontmatter');
    if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) return refuse('SKILL_EXISTS', 'skills/acquired is a symlink; refusing to write through it');
    if (lstatSafe(target)) return refuse('SKILL_EXISTS', `skills/acquired target for ${slug} already exists`);
    if (classification === 'script' && lstatSafe(join(dir, slug))) return refuse('SKILL_EXISTS', `skills/acquired/${slug}/ already exists`);
    for (const p of listMd(dir)) {
      if (p === target) continue;
      let s; try { s = parseSkill(readFileSync(p, 'utf8')); } catch { continue; }
      if (s && s.fm.name === slug) return refuse('SKILL_DUPLICATE', `another skill file already carries name ${slug}`);
    }
    if (!existsSync(generatorPath(root))) return refuse('GENERATOR_MISSING', 'scripts/gen-skill-registry.mjs not found under root'); // before any write
    // Frontmatter rewritten line-wise to merge the admission keys; body byte-identical.
    const admitKeys = {
      admitted_by: meta.admitted_by || 'skill-admission',
      admission_ts: meta.admission_ts || today(),
      candidate_sha: meta.candidate_sha || '',
      usefulness_score: meta.usefulness_score == null ? '' : String(meta.usefulness_score),
      source: meta.source || 'candidates',
      active: 'true',
    };
    const kept = parsed.lines.filter((l) => {
      const k = l.slice(0, l.indexOf(':') >= 0 ? l.indexOf(':') : l.length).trim();
      return !(k in admitKeys);
    });
    for (const [k, v] of Object.entries(admitKeys)) kept.push(`${k}: ${v}`);
    const admittedSkillMd = `---\n${kept.join('\n')}\n---${parsed.rest}`;
    const regBytes = snapshot(registryPath(root));
    const slugDir = join(dir, slug);
    undo = () => {
      if (classification === 'script') { try { rmSync(slugDir, { recursive: true, force: true }); } catch { /* best effort */ } }
      else restore(target, null);
      restore(registryPath(root), regBytes);
    };
    mkdirSync(classification === 'script' ? join(dir, slug) : dir, { recursive: true });
    if (classification === 'script') {
      // Full verified bundle; SKILL.md carries the merged frontmatter.
      for (const n of readdirSync(bundleDir).sort()) {
        const s = join(bundleDir, n), d = join(dir, slug, n);
        const st = lstatSync(s);
        if (st.isSymbolicLink()) continue; // verified bundles carry no symlinks
        if (n === 'SKILL.md') continue; // written below with merged frontmatter
        if (st.isDirectory()) { mkdirSync(d, { recursive: true }); copyTree(s, d); }
        else if (st.isFile()) writeFileSync(d, readFileSync(s));
      }
    }
    writeFileSync(target, admittedSkillMd);
    const g = regen(root);
    if (!g.ok) return refuse(g.code, g.reason);
    const reg = existsSync(registryPath(root)) ? readFileSync(registryPath(root), 'utf8') : '';
    if (!reg.includes(slug)) return refuse('REGISTRY_MISSING_ROW', `regenerated REGISTRY.md does not contain ${slug}`);
    if (String(g.stderr || '').split('\n').some((l) => /WARN/.test(l) && l.includes(slug))) return refuse('REGISTRY_WARN', `generator warned about ${slug}`);
    const rollback = undo;
    undo = null;
    return { ok: true, slug, path: target, classification, rollback };
  } catch (e) {
    try { if (undo) undo(); } catch { /* best effort; the original reason is what matters */ }
    if (e instanceof Refusal) return { ok: false, code: e.code, reason: e.message };
    return { ok: false, code: 'ADMIT_ERROR', reason: String(e.message).slice(0, 120) };
  }
}

function copyTree(src, dst) {
  for (const n of readdirSync(src).sort()) {
    const s = join(src, n), d = join(dst, n);
    const st = lstatSync(s);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) { mkdirSync(d, { recursive: true }); copyTree(s, d); }
    else if (st.isFile()) writeFileSync(d, readFileSync(s));
  }
}
