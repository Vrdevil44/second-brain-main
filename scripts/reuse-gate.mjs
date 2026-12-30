#!/usr/bin/env node
// reuse-gate.mjs — SYNC.md §8 gate 2 ("Reuse first"), Wave 7 increment 1, SHADOW MODE.
//
// Question answered: has a candidate NEW container/page FAILED the update-existing test?
//   verdict 'reuse' = an existing page can hold the material (the create would be converted/rejected)
//   verdict 'clear' = the candidate failed the update-existing test (a create MAY proceed — in shadow
//                     mode nothing proceeds; the verdict is only reported)
// Checks (all four always run so the evidence is complete; the verdict takes the first that fires):
//   1 slug · 2 alias · 3 title/label overlap · 4 retrieval door (shared retrieval-core).
//
// READ-ONLY. The gate reads knowledge/, core/aliases.jsonl and core/facts.jsonl and writes NOTHING to
// the brain. Its only output is the verdict object and, for --shadow-sweep, one file under reports/.
// Safe with BRAIN_WRITES=0; needs no write permission. Not wired into consolidate.mjs or any merge path.
//
// Door access: IMPORT. retrieval-core.mjs is pure (no fs, no network), so the gate composes
// parseFactLine/activePool/rankFacts/unrecordedVerdict over its own corpus scan, keyword-only and
// deterministic: no Ollama, no door call log. (lookup.mjs's contract is module-private.)
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, relative, dirname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as core from './retrieval-core.mjs';
import { readAliases } from './node-lifecycle.mjs';

// Minimum door fusion score (retrieval-core rankFacts `score` = 1/(60+rank) + 0.02*coverage, keyword-only
// here) the top hit must reach for the door check to call REUSE. Shadow mode exists to calibrate this:
// the sweep report (reports/reuse-gate-shadow-*.md) is the evidence; do not tune it from anywhere else.
// Initial value 0.0215: the #1 hit always earns the rank term 1/60 = 0.01667, so the threshold really
// gates literal query-word coverage; 0.0215 is rank-0 plus >= 24% coverage by a single fact (0.02*0.24 =
// 0.0048), a floor above incidental one-or-two-word overlap on a long name+text query yet below a genuine
// restatement, which a charter shares many content words with.
export const REUSE_GATE_DOOR_THRESHOLD = 0.0215;
export const LABEL_OVERLAP_MIN = 0.5; // check 3: share of the candidate's content tokens found in one page label
const TOP_HITS = 5;
const QUERY_CHARS = 2000;

// Directory -> id prefix, the repo convention (build-graph KIND_BY_DOMAIN; page ids are proj-/topic-/person-...).
// Pages normally carry an explicit frontmatter `id:`; the prefix form is the fallback for id-less pages.
const PREFIX_BY_DOMAIN = { people: 'person', projects: 'proj', topics: 'topic', places: 'place', patterns: 'pattern', library: 'lib' };

export class GateError extends Error {
  constructor(code, message) { super(message); this.name = 'GateError'; this.code = code; }
}

export const slugify = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const normName = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const prefixFor = (domain) => {
  const d = String(domain ?? '').toLowerCase().trim();
  return PREFIX_BY_DOMAIN[d] || (Object.values(PREFIX_BY_DOMAIN).includes(d) ? d : d ? slugify(d) : null);
};
const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const fmPick = (content, key) => {
  const m = FM_RE.exec(content);
  const mm = m && m[1].match(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm'));
  return mm ? mm[1].replace(/^(["'])(.*)\1$/, '$2') : null;
};
const wordsOf = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const hasWord = (set, t) => set.has(t) || set.has(t + 's') || (t.endsWith('s') && set.has(t.slice(0, -1)));

function walkMd(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

// One read-only scan: pages (top-level knowledge/<domain>/*.md, `_`-skipped, same reach as build-graph
// loadFiles), every fact with its host page, aliases. Fail closed on corrupt aliases; a missing file is empty.
export function loadCorpus(root) {
  const kdir = join(root, 'knowledge');
  if (!existsSync(kdir)) throw new GateError('CORPUS_UNAVAILABLE', 'knowledge/ missing');
  const pages = [];
  const facts = [];
  const byFile = new Map();
  for (const d of readdirSync(kdir, { withFileTypes: true }).filter((x) => x.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    for (const p of walkMd(join(kdir, d.name)).sort()) {
      const content = readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
      const name = p.split(sep).pop();
      const top = dirname(p) === join(kdir, d.name);
      const stem = name.replace(/\.md$/, '');
      const prefix = PREFIX_BY_DOMAIN[d.name] || slugify(d.name);
      const id = fmPick(content, 'id') || `${prefix}-${stem}`;
      let page = null;
      if (top && !name.startsWith('_')) {
        const h1 = /^#\s+(.+?)\s*$/m.exec(content.replace(FM_RE, ''));
        page = { id, domain: d.name, file: relative(root, p), stem, label: fmPick(content, 'title') || (h1 && h1[1]) || stem, facts: [] };
        pages.push(page);
      }
      byFile.set(p, { id, page });
      for (const line of content.split('\n')) {
        const r = core.parseFactLine(line);
        if (!r) continue;
        facts.push({ ...r, page: id });
        if (page) page.facts.push(r);
      }
    }
  }
  const cj = join(root, 'core', 'facts.jsonl');
  if (existsSync(cj)) {
    for (const line of readFileSync(cj, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const r = core.parseFactJsonRow(line);
      if (r) facts.push({ ...r, page: null });
    }
  }
  const ids = new Set(pages.map((p) => p.id));
  let aliasRaw = null;
  const ap = join(kdir, 'library', 'aliases.json');
  if (existsSync(ap)) {
    try { aliasRaw = JSON.parse(readFileSync(ap, 'utf8')); }
    catch (e) { throw new GateError('ALIASES_CORRUPT', `knowledge/library/aliases.json: ${e.message}`); }
    if (!aliasRaw || typeof aliasRaw !== 'object' || Array.isArray(aliasRaw)) throw new GateError('ALIASES_CORRUPT', 'knowledge/library/aliases.json: not an object');
  }
  let redirects;
  try { redirects = readAliases(root); } catch (e) { throw new GateError('ALIASES_CORRUPT', e.message); }
  return { pages, ids, facts, aliasRaw, redirects, groups: core.aliasGroupsFrom(aliasRaw), pool: core.activePool(facts) };
}

// ---- check 1: slug -----------------------------------------------------------------------------
function slugCheck(c, corpus) {
  const slug = slugify(c.name);
  if (!slug) return { check: 'slug', outcome: 'pass', detail: 'candidate name has no slug' };
  const prefix = prefixFor(c.domain);
  const exactIds = [slug, prefix && `${prefix}-${slug}`].filter(Boolean);
  const exact = corpus.pages.find((p) => exactIds.includes(p.id));
  if (exact) return { check: 'slug', outcome: 'reuse', strength: 'strong', target: exact.id, detail: `slug "${slug}" is existing page id ${exact.id}` };
  // Same stem under another domain: the material may still belong there, but identity is less certain.
  const stemOf = (p) => (p.id.includes('-') ? p.id.slice(p.id.indexOf('-') + 1) : p.id);
  const cross = corpus.pages.filter((p) => stemOf(p) === slug || p.stem === slug);
  if (cross.length) return { check: 'slug', outcome: 'reuse', strength: 'likely', target: cross[0].id, detail: `slug "${slug}" matches the stem of ${cross.map((p) => p.id).join(', ')} (different or unstated domain)` };
  return { check: 'slug', outcome: 'pass', detail: `slug "${slug}"${prefix ? ` / ${prefix}-${slug}` : ''} matches no page id` };
}

// ---- check 2: alias ----------------------------------------------------------------------------
// aliases.json shapes: {groups:[[a,b,c]...]} (live) and a flat {alias: pageId} map (redirect form).
// core/aliases.jsonl {source,target} redirect rows count too (merged pages).
function aliasCheck(c, corpus) {
  const keys = new Set([normName(c.name), slugify(c.name).replace(/-/g, ' ')].filter(Boolean));
  const slug = slugify(c.name);
  const resolveId = (v) => corpus.ids.has(v) ? v : null;
  const found = [];
  const raw = corpus.aliasRaw || {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'groups' || typeof v !== 'string') continue;
    if (keys.has(normName(k))) found.push({ via: `alias "${k}" -> ${v}`, target: resolveId(v), missing: v });
  }
  for (const g of corpus.groups) {
    // groups hold interchangeable names; a member that is a page's id-stem or slugged label names the page
    if (![...keys].some((k) => g.some((m) => normName(m) === k))) continue;
    for (const m of g) {
      const pg = corpus.pages.find((p) => p.stem === slugify(m) || slugify(p.label) === slugify(m));
      if (pg) found.push({ via: `alias group [${g.join(', ')}] -> ${pg.id}`, target: pg.id });
    }
  }
  for (const r of corpus.redirects) if (r.source === slug || keys.has(normName(r.source))) found.push({ via: `redirect ${r.source} -> ${r.target}`, target: resolveId(r.target), missing: r.target });
  const hit = found.find((f) => f.target);
  if (hit) return { check: 'alias', outcome: 'reuse', strength: 'strong', target: hit.target, detail: hit.via };
  if (found.length) return { check: 'alias', outcome: 'pass', detail: `alias found but its target is not an existing page (${found.map((f) => f.missing || f.via).join(', ')})` };
  return { check: 'alias', outcome: 'pass', detail: `no alias for "${normName(c.name)}"` };
}

// ---- check 3: title/label overlap ---------------------------------------------------------------
function labelCheck(c, corpus) {
  const toks = core.tokens(c.name);
  if (!toks.length) return { check: 'label', outcome: 'pass', detail: 'candidate name has no content tokens' };
  let best = null;
  for (const p of corpus.pages) {
    const ws = wordsOf(`${p.label} ${p.stem.replace(/-/g, ' ')}`);
    const matched = toks.filter((t) => hasWord(ws, t));
    const share = matched.length / toks.length;
    if (!best || share > best.share || (share === best.share && p.label.length < best.p.label.length)) best = { p, share, matched };
  }
  // two matched tokens minimum (one for a one-word name): sweep 2026-11-13 showed a lone generic token ("log") reuse-matching an unrelated page
  if (best && best.share >= LABEL_OVERLAP_MIN && best.matched.length >= Math.min(2, toks.length)) {
    return { check: 'label', outcome: 'reuse', strength: 'likely', target: best.p.id, detail: `${best.matched.length}/${toks.length} name tokens [${best.matched.join(', ')}] appear in label "${best.p.label}" (${best.p.id})` };
  }
  return { check: 'label', outcome: 'pass', detail: best && best.share > 0 ? `best label overlap ${best.matched.length}/${toks.length} ("${best.p.label}") is under ${LABEL_OVERLAP_MIN * 100}%` : 'no page label shares a name token' };
}

// ---- check 4: retrieval door ---------------------------------------------------------------------
function doorCheck(c, corpus) {
  const door = { status: 'unavailable', topHits: [] };
  try {
    const query = `${c.name} ${c.text || ''}`.slice(0, QUERY_CHARS);
    const pool = corpus.pool;
    const pageOf = new Map(pool.map((f) => [f.fid, f.page]));
    const byFid = new Map(pool.map((f) => [f.fid, f]));
    const ranked = core.rankFacts(query, pool, { topK: TOP_HITS, aliases: corpus.groups });
    const matched = ranked.hits.map((h) => byFid.get(h.fid));
    const v = matched.length ? core.unrecordedVerdict(query, pool, matched) : { unrecorded: true, coverage: 0 };
    door.topHits = ranked.hits.map((h) => ({ id: h.fid, page: pageOf.get(h.fid) ?? null, score: h.score }));
    door.coverage = v.coverage;
    door.threshold = REUSE_GATE_DOOR_THRESHOLD;
    if (v.unrecorded) {
      door.status = 'unrecorded';
      return { door, ev: { check: 'door', outcome: 'pass', detail: `door answers Unrecorded (coverage ${v.coverage}); ${ranked.hits.length} raw hit(s) not evidence` } };
    }
    door.status = 'ok';
    const top = door.topHits[0];
    const sums = new Map();
    for (const h of door.topHits) if (h.page) sums.set(h.page, (sums.get(h.page) || 0) + h.score);
    const topPage = [...sums.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
    const concentrated = Boolean(top && top.page && top.page === topPage);
    const hitsOnTop = door.topHits.filter((h) => h.page === topPage).length;
    const summary = `top ${top.id} score ${top.score} (threshold ${REUSE_GATE_DOOR_THRESHOLD}), coverage ${v.coverage}, ${hitsOnTop}/${door.topHits.length} top hits on ${topPage ?? 'no page'}`;
    if (top.score >= REUSE_GATE_DOOR_THRESHOLD && concentrated) {
      return { door, ev: { check: 'door', outcome: 'reuse', strength: 'likely', target: topPage, detail: summary } };
    }
    return { door, ev: { check: 'door', outcome: 'pass', detail: `${summary}; ${top.score < REUSE_GATE_DOOR_THRESHOLD ? 'below threshold' : 'top hit not on the concentrating page'}` } };
  } catch (e) {
    return { door, ev: { check: 'door', outcome: 'unavailable', detail: `door unavailable: ${e && e.message}` } };
  }
}

// evaluateCandidate({name, domain?, text}, {root, corpus?}) -> verdict object. Reads only.
// Throws GateError only for corrupt inputs (the CLI maps that to exit 2); a bad door degrades to evidence.
export async function evaluateCandidate(candidate, { root = process.cwd(), corpus } = {}) {
  const c = { name: String(candidate?.name ?? ''), domain: candidate?.domain, text: String(candidate?.text ?? '') };
  if (!c.name.trim()) throw new GateError('BAD_CANDIDATE', 'candidate needs a name');
  const corp = corpus || loadCorpus(resolve(root));
  const { door, ev } = doorCheck(c, corp);
  const evidence = [slugCheck(c, corp), aliasCheck(c, corp), labelCheck(c, corp), ev];
  // Strong beats likely; within a strength the check order (slug, alias, label, door) breaks ties.
  const fired = evidence.filter((e) => e.outcome === 'reuse');
  const win = fired.find((e) => e.strength === 'strong') || fired[0] || null;
  return {
    verdict: win ? 'reuse' : 'clear',
    strength: win ? win.strength : null,
    target: win ? win.target : null,
    evidence: evidence.map(({ check, outcome, detail, strength, target }) => ({ check, outcome, ...(strength ? { strength } : {}), ...(target ? { target } : {}), detail })),
    door,
  };
}

// ---- shadow sweep ------------------------------------------------------------------------------
// Probes with no home in the brain: the gate should CLEAR these. They measure the false-reuse rate the
// self-sweep cannot (a page checked against itself always has a home).
const NOVEL_PROBES = [
  ['Astrophotography log', 'Tracking nebula imaging sessions, telescope collimation notes and dark-sky site ratings.'],
  ['Sourdough starter journal', 'Feeding schedule, hydration ratios, proofing temperatures and crumb results for weekly loaves.'],
  ['Beekeeping hive inspections', 'Queen sightings, brood patterns, varroa mite counts and honey harvest weights per hive.'],
  ['Marathon training plan', 'Weekly long run distances, tempo paces, taper schedule and race day nutrition.'],
  ['Houseplant watering tracker', 'Which ferns and succulents need water, light exposure and repotting dates.'],
  ['Piano practice repertoire', 'Etudes, sight-reading drills, metronome targets and recital pieces.'],
  ['Aquarium water chemistry', 'Nitrate readings, pH adjustments, tank cycle notes and fish stocking levels.'],
  ['Chess opening repertoire', 'Sicilian Najdorf lines, endgame tablebase studies and tournament rating history.'],
];

export async function shadowSweep({ root, out, date = core.localDate() } = {}) {
  root = resolve(root || process.cwd());
  const corpus = loadCorpus(root);
  const reportsDir = join(root, 'reports');
  const outPath = resolve(out || join(reportsDir, `reuse-gate-shadow-${date}.md`));
  if (relative(reportsDir, outPath).startsWith('..') || !outPath.endsWith('.md')) throw new GateError('BAD_OUT', `--out must be a .md file under ${reportsDir}`);
  const rows = [];
  for (const p of corpus.pages) {
    const text = p.facts.slice(0, 3).map((f) => f.text).join(' ');
    const v = await evaluateCandidate({ name: p.label, domain: p.domain, text }, { root, corpus });
    const by = Object.fromEntries(v.evidence.map((e) => [e.check, e]));
    rows.push({ page: p, text, v, by });
  }
  const probes = [];
  for (const [name, text] of NOVEL_PROBES) probes.push({ name, v: await evaluateCandidate({ name, text }, { root, corpus }) });

  const n = rows.length;
  const pct = (k) => `${k} (${n ? ((100 * k) / n).toFixed(1) : '0.0'}%)`;
  const reuse = rows.filter((r) => r.v.verdict === 'reuse');
  const clear = rows.filter((r) => r.v.verdict === 'clear');
  const strong = reuse.filter((r) => r.v.strength === 'strong').length;
  const likely = reuse.length - strong;
  const firedBy = (c) => rows.filter((r) => r.by[c].outcome === 'reuse').length;
  const doorOk = rows.filter((r) => r.v.door.status === 'ok').length;
  const doorSelf = rows.filter((r) => r.by.door.outcome === 'reuse' && r.by.door.target === r.page.id).length;
  const doorElse = rows.filter((r) => r.by.door.outcome === 'reuse' && r.by.door.target !== r.page.id);
  const disagree = reuse.filter((r) => r.v.target !== r.page.id);
  const noFacts = rows.filter((r) => !r.page.facts.length);
  const doorOnlyClear = rows.filter((r) => r.by.door.outcome !== 'reuse');
  // Distribution of the #1 door score when the door is judged on its own, to see where a threshold would bite.
  const scores = rows.map((r) => r.v.door.topHits[0]?.score ?? 0).sort((a, b) => a - b);
  const q = (f) => (scores.length ? scores[Math.min(scores.length - 1, Math.floor(f * scores.length))] : 0);
  const probeScores = probes.map((p) => p.v.door.topHits[0]?.score ?? 0);
  const probeFalse = probes.filter((p) => p.v.verdict === 'reuse');

  const L = [];
  L.push(`# Reuse gate — shadow sweep ${date}`, '');
  L.push('SYNC.md §8 gate 2, shadow mode (Wave 7 increment 1). Every existing knowledge page is evaluated as if it were proposed today',
    '(name = page label, domain = its directory, text = its first 3 fact lines). READ-ONLY: nothing but this report was written.', '');
  L.push(`- root: \`${root}\``, `- pages swept: ${n} · active-pool facts: ${corpus.pool.length}`, `- REUSE_GATE_DOOR_THRESHOLD: ${REUSE_GATE_DOOR_THRESHOLD} · LABEL_OVERLAP_MIN: ${LABEL_OVERLAP_MIN}`, '');
  L.push('## Distribution', '', `- reuse: ${pct(reuse.length)} — strong ${strong}, likely ${likely}`, `- clear: ${pct(clear.length)} (calibration findings: the gate would have let these pages be born)`, '');
  L.push('Which check fires (a page may fire several):', '',
    `- slug: ${firedBy('slug')} · alias: ${firedBy('alias')} · label: ${firedBy('label')} · door: ${firedBy('door')}`,
    `- door status ok: ${doorOk}/${n}; door reuse naming the page itself: ${doorSelf}; door reuse naming ANOTHER page: ${doorElse.length}`,
    `- door score of the #1 hit, p10/p50/p90: ${q(0.1)} / ${q(0.5)} / ${q(0.9)}`, '');
  L.push('## Novel-candidate controls (should CLEAR)', '', `${probes.length - probeFalse.length}/${probes.length} cleared; #1 door scores: ${probeScores.join(', ')}`, '');
  for (const p of probes) L.push(`- ${p.v.verdict === 'clear' ? 'clear' : '**REUSE**'} — ${p.name}${p.v.target ? ` -> ${p.v.target} (${p.v.evidence.filter((e) => e.outcome === 'reuse').map((e) => e.check + ': ' + e.detail).join('; ')})` : ''}`);
  L.push('');
  L.push(`## Pages the gate calls CLEAR against its own brain (${clear.length})`, '');
  if (!clear.length) L.push('none');
  for (const r of clear) L.push(`- ${r.page.id} "${r.page.label}" (${r.page.facts.length} facts) — door: ${r.by.door.detail}`);
  L.push('', `## Strong/likely disagreements: reuse verdict targets a different page (${disagree.length})`, '');
  if (!disagree.length) L.push('none');
  for (const r of disagree.slice(0, 60)) L.push(`- ${r.page.id} "${r.page.label}" -> ${r.v.target} [${r.v.strength}] via ${r.v.evidence.filter((e) => e.outcome === 'reuse').map((e) => e.check).join('+')}`);
  if (disagree.length > 60) L.push(`- … ${disagree.length - 60} more`);
  L.push('', `## Door reuse naming ANOTHER page than the one swept (${doorElse.length}) — the real disagreement signal`, '');
  if (!doorElse.length) L.push('none');
  for (const r of doorElse) L.push(`- ${r.page.id} "${r.page.label}" -> door says ${r.by.door.target} (${r.by.door.detail})`);
  L.push('', `## Door-only view: pages the door check alone would NOT catch (${doorOnlyClear.length})`, '',
    'Slug/label are self-evident for a page checked against itself, so the door is the check that carries real information.', '');
  for (const r of doorOnlyClear.slice(0, 40)) L.push(`- ${r.page.id} (${r.page.facts.length} facts): ${r.by.door.detail}`);
  if (doorOnlyClear.length > 40) L.push(`- … ${doorOnlyClear.length - 40} more`);
  L.push('', `## Pages with no fact lines (${noFacts.length})`, '', noFacts.length ? noFacts.map((r) => r.page.id).join(', ') : 'none', '');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, L.join('\n'));
  return { outPath, pages: n, reuse: reuse.length, strong, likely, clear: clear.length, disagree: disagree.length, probeFalse: probeFalse.length, doorSelf, doorOnlyClear: doorOnlyClear.length };
}

// ---- CLI ---------------------------------------------------------------------------------------
const USAGE = 'usage: node scripts/reuse-gate.mjs --name "<name>" [--domain <d>] --text "<text>" [--root <dir>] [--json]\n' +
  '       node scripts/reuse-gate.mjs --shadow-sweep [--root <dir>] [--out reports/reuse-gate-shadow-<date>.md]\n';
function parseArgs(argv) {
  const o = { json: false, sweep: false };
  const val = { '--name': 'name', '--domain': 'domain', '--text': 'text', '--root': 'root', '--out': 'out' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--shadow-sweep') o.sweep = true;
    else if (val[a] && i + 1 < argv.length) o[val[a]] = argv[++i];
    else return null;
  }
  return o;
}
export async function main(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  const o = parseArgs(argv);
  if (!o || (!o.sweep && !o.name)) { stderr.write(USAGE); return 1; }
  const root = resolve(o.root || process.env.BRAIN_ROOT || process.cwd());
  try {
    if (o.sweep) {
      const r = await shadowSweep({ root, out: o.out && resolve(root, o.out) });
      stdout.write(`shadow sweep: ${r.pages} pages · reuse ${r.reuse} (strong ${r.strong}, likely ${r.likely}) · clear ${r.clear} · disagreements ${r.disagree}\nreport: ${r.outPath}\n`);
      return 0;
    }
    const v = await evaluateCandidate({ name: o.name, domain: o.domain, text: o.text }, { root });
    if (o.json) stdout.write(JSON.stringify(v, null, 2) + '\n');
    else {
      stdout.write(`${v.verdict.toUpperCase()}${v.strength ? ` (${v.strength})` : ''}${v.target ? ` -> ${v.target}` : ''}\n`);
      for (const e of v.evidence) stdout.write(`  ${e.check.padEnd(5)} ${e.outcome.padEnd(11)} ${e.detail}\n`);
      stdout.write(`  door  ${v.door.status}${v.door.topHits.length ? ': ' + v.door.topHits.map((h) => `${h.id}@${h.page ?? '-'} ${h.score}`).join(', ') : ''}\n`);
    }
    return 0;
  } catch (e) {
    if (e instanceof GateError && e.code === 'BAD_OUT') { stderr.write(`${e.code}: ${e.message}\n`); return 1; }
    stderr.write(`${(e && e.code) || 'UNEXPECTED'}: ${e && e.message}\n`);
    return 2;
  }
}
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = await main(process.argv.slice(2));
