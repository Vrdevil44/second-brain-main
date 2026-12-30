#!/usr/bin/env node
// consolidation-intel.mjs — Phase E: consolidation intelligence. Four deterministic sub-actions (no model, no network):
//   e1 summaries    delta-only refresh of due node-summary blocks (SYNC.md §9)
//   e2 merge-quality graph/merge self-check; files at most one governed core demand when poor
//   e3 distill      parked draft playbooks from repeated ops-log patterns (never applied)
//   e4 dict-shadow  shadow-mode dictionary term candidates (reports only, never the inbox)
// Zero dependencies. Importable without side effects.
//
//   node scripts/consolidation-intel.mjs [summaries|merge-quality|distill|dict-shadow|nightly]
//        [--root DIR] [--now ISO] [--limit N] [--dry-run] [--json]
//   one summary line per executed subcommand; exit 0 on success (poor merge quality is still 0), 2 on usage.
//   BRAIN_WRITES=0 puts every run* in detection-only mode (nothing written anywhere).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractBlock, computeStamp, factLinesOf, parseFactLine, isMetaFact, loadFactMap, verifyBlock, wholeFileGuard,
} from './node-summary-check.mjs';
import { spliceBlock, isMergeActive } from './refresh-node-summaries.mjs';
import { addDemand, readDemands } from './demands.mjs';
import { CORE_CEILING, countOpenCoreDemands } from './core-demands.mjs';
import { parseTerms } from './gen-dict-proposals.mjs';

const SELF = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(SELF), '..');

export const EFFECTS = {
  summaries: {
    reads: ['knowledge/**/*.md', '.brain/summary-refresh.jsonl (last record)', '.brain/merge.lock'],
    writes: ['refreshed knowledge pages (temp file + rename)', '.brain/summary-refresh.jsonl'],
    network: false,
    process: [],
  },
  mergeQuality: {
    reads: ['portal/graph.json', '.brain/last-merge.json', 'core/demands.jsonl'],
    writes: ['.brain/merge-quality.jsonl', 'at most one core demand via the demand store'],
    network: false,
    process: [],
  },
  distill: {
    reads: ['knowledge/patterns/ops-log.md', 'reports/playbook-drafts/'],
    writes: ['reports/playbook-drafts/<slug>.md', '.brain/distill.jsonl'],
    network: false,
    process: [],
  },
  dictShadow: {
    reads: ['knowledge/**/*.md', 'knowledge/library/dictionaries/*.md', 'knowledge/people/*.md'],
    writes: ['reports/dict-shadow/<domain>-<date>.md', '.brain/dict-shadow.jsonl'],
    network: false,
    process: [],
  },
};

export const THRESHOLDS = { ORPHAN_RATE_MAX: 0.60, CLUSTER_COVERAGE_MIN: 0.35, THIN_FACT_RATE_MAX: 0.40, MERGE_YIELD_MIN: 0.50 };
export const SUMMARY_MIN_DELTA = 5;
export const DISTILL_MIN_REPEATS = 3;
export const DISTILL_WINDOW_DAYS = 45;
export const DICT_MIN_FACTS = 3;

const DISTILL_EXCLUDED = new Set(['driver monitoring run', 'watch check']);
const OPEN = new Set(['proposed', 'approved', 'in-work']);
const SINCE_HEADER = '### Since the last refresh';

// ---------- shared helpers ----------
const lf = (t) => String(t).replace(/\r\n/g, '\n');
const toDate = (now) => (now instanceof Date ? now : new Date(now ?? Date.now()));
const isoOf = (now) => toDate(now).toISOString();
const dayOf = (now) => isoOf(now).slice(0, 10);
const effDry = (dryRun) => (dryRun !== undefined && dryRun !== null ? Boolean(dryRun) : process.env.BRAIN_WRITES === '0');
const rootOf = (root) => path.resolve(root || DEFAULT_ROOT);
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { const t = readText(p); if (t === null) return null; try { return JSON.parse(t); } catch { return null; } };

function appendJsonl(root, name, record) {
  const dir = path.join(root, '.brain');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, name), `${JSON.stringify(record)}\n`);
}

function walkMd(dir) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkMd(p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}

function knowledgePages(root) {
  return walkMd(path.join(root, 'knowledge')).map((abs) => ({
    abs,
    page: path.relative(root, abs).split(path.sep).join('/'),
    text: lf(fs.readFileSync(abs, 'utf8')),
  }));
}

const fmId = (text) => { const m = text.match(/^---\n([\s\S]*?)\n---/); const i = m && m[1].match(/^id:\s*(.+)$/m); return i ? i[1].trim() : null; };

// ====================================================================
// e1 — summaries
// ====================================================================
function lastRefusals(root) {
  const t = readText(path.join(root, '.brain', 'summary-refresh.jsonl'));
  if (!t) return [];
  const lines = t.split('\n').filter((l) => l.trim());
  if (!lines.length) return [];
  try { const r = JSON.parse(lines[lines.length - 1]); return Array.isArray(r.refused) ? r.refused : []; } catch { return []; }
}

export function planSummaryRefresh({ root, now } = {}) {
  root = rootOf(root);
  void now;
  const pages = knowledgePages(root);
  const factMap = loadFactMap(root);
  const prior = lastRefusals(root);
  const plan = { due: [], staleNotDue: [], missing: [], skippedRefusals: [] };
  for (const pg of pages) {
    const lines = factLinesOf(pg.text);
    const block = extractBlock(pg.text);
    if (!block) {
      if (lines.length) plan.missing.push({ page: pg.page, facts: lines.map(parseFactLine).filter((f) => f.status === 'active').length });
      continue;
    }
    if (block.error || block.attrs.facts === null) { plan.staleNotDue.push({ page: pg.page }); continue; }
    const active = lines.map(parseFactLine).filter((f) => f.status === 'active').length;
    const delta = active - block.attrs.facts;
    const stamp = computeStamp(pg.text, factMap);
    if (delta >= SUMMARY_MIN_DELTA) {
      const hit = prior.find((r) => r && r.page === pg.page && r.stamp === stamp);
      if (hit) plan.skippedRefusals.push({ page: pg.page, reason: hit.reason, stamp });
      else plan.due.push({ page: pg.page, id: fmId(pg.text), markerFacts: block.attrs.facts, activeFacts: active, delta });
    } else if (block.attrs.stamp !== stamp) {
      plan.staleNotDue.push({ page: pg.page });
    }
  }
  return plan;
}

const CITE_GROUP = /\(([^()]*)\)/g;
function citedInInner(inner) {
  const ids = new Set();
  for (const g of inner.matchAll(CITE_GROUP)) for (const m of g[1].matchAll(/F-\d+/g)) ids.add(m[0]);
  return ids;
}

// lead clause: cut at the first of → / — / 200 chars, <= 40 words, trailing punctuation stripped
function leadClause(text) {
  let end = Math.min(text.length, 200);
  for (const ch of ['→', '—']) { const i = text.indexOf(ch); if (i >= 0 && i < end) end = i; }
  const words = text.slice(0, end).trim().split(/\s+/).filter(Boolean).slice(0, 40);
  return words.join(' ').replace(/[\s.,;:!?-]+$/, '');
}
// hard cap: the checker counts the whole bullet body (cite group included) split on whitespace, max 40 words,
// so the clause gets 39; trim at word boundaries, and a clause that cannot fit is dropped
const BULLET_CLAUSE_MAX_WORDS = 39;
function fitClause(clause) {
  const words = clause.split(/\s+/).filter(Boolean).slice(0, BULLET_CLAUSE_MAX_WORDS);
  return words.join(' ').replace(/[\s.,;:!?-]+$/, '');
}
// A fact carrying an em-dash is cut mid-thought, so it gets no bullet (test 4); the lint also refuses ids and arrows.
const lintClean = (clause, fullText) => clause.length > 0
  && !/\[F-|\(F-|F-\d+|→|—/.test(clause) && !fullText.includes('—');

function composeInner(oldInner, bullets, citedBefore, activeFacts, markerFacts) {
  let lines = oldInner.split('\n');
  // mirror the checker: the further-facts line is the FIRST line matching /(\d+) further facts/, whatever its form
  const ff = lines.findIndex((l) => /(\d+) further facts/.test(l));
  if (ff >= 0) lines.splice(ff, 1);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const bulletLines = bullets.map((b) => `- ${b.clause} (${b.id})`);
  if (bulletLines.length) {
    const h = lines.findIndex((l) => l === SINCE_HEADER);
    if (h >= 0) {
      let i = h + 1;
      while (i < lines.length && !lines[i].trim()) i += 1;
      let last = i - 1;
      while (i < lines.length && /^\s*- /.test(lines[i])) { last = i; i += 1; }
      lines.splice(last + 1, 0, ...bulletLines);
    } else {
      lines = [...lines, '', SINCE_HEADER, '', ...bulletLines];
    }
  }
  const content = activeFacts.filter((f) => !isMetaFact(f));
  const after = new Set([...citedBefore, ...bullets.map((b) => b.id)]);
  const uncited = content.length - content.filter((f) => after.has(f.id)).length;
  if (content.length > 12) lines = [...lines, '', `${uncited} further facts`];
  void markerFacts;
  return lines.join('\n');
}

function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export function runSummaries({ root, now, limit = 3, dryRun } = {}) {
  root = rootOf(root);
  const plan = planSummaryRefresh({ root, now });
  if (effDry(dryRun)) return { ...plan, applied: [], refused: [] };

  const applied = [];
  const refused = [];
  const factMap = loadFactMap(root);
  const byPage = new Map(knowledgePages(root).map((p) => [p.page, p]));
  const stampOf = (pg) => computeStamp(pg.text, factMap);

  if (isMergeActive(root)) {
    for (const d of plan.due) {
      const pg = byPage.get(d.page);
      refused.push({ page: d.page, reason: 'merge lock active', stamp: pg ? stampOf(pg) : null });
    }
  } else {
    const order = [...plan.due].sort((a, b) => b.delta - a.delta || (a.page < b.page ? -1 : 1)).slice(0, limit);
    for (const d of order) {
      const pg = byPage.get(d.page);
      const oldText = pg.text;
      const stamp = stampOf(pg);
      const block = extractBlock(oldText);
      const active = factLinesOf(oldText).map(parseFactLine).filter((f) => f.status === 'active');
      const citedBefore = citedInInner(block.inner);
      const bullets = [];
      for (const f of active.slice(d.markerFacts)) {
        if (isMetaFact(f) || citedBefore.has(f.id)) continue;
        const clause = fitClause(leadClause(f.text));
        if (lintClean(clause, f.text)) bullets.push({ id: f.id, clause });
      }
      const inner = composeInner(block.inner, bullets, citedBefore, active, d.markerFacts);
      const newText = spliceBlock(oldText, inner, { today: dayOf(now), factLineById: factMap });
      const problems = [...verifyBlock(newText, factMap), ...wholeFileGuard(oldText, newText)];
      if (problems.length) { refused.push({ page: d.page, reason: problems[0], stamp }); continue; }
      atomicWrite(pg.abs, newText);
      applied.push(d.page);
    }
  }

  // refusals persist across runs: a skipped refusal is carried so the next run still skips it while its stamp holds
  const carried = plan.skippedRefusals.map((s) => ({ page: s.page, reason: s.reason, stamp: s.stamp }));
  appendJsonl(root, 'summary-refresh.jsonl', {
    at: isoOf(now), due: plan.due, applied, refused: [...refused, ...carried],
    staleNotDue: plan.staleNotDue, missing: plan.missing.length, skippedRefusals: plan.skippedRefusals,
  });
  return {
    at: isoOf(now), due: plan.due, applied, refused, staleNotDue: plan.staleNotDue, missing: plan.missing,
    skippedRefusals: plan.skippedRefusals,
  };
}

// ====================================================================
// e2 — merge-quality
// ====================================================================
export function computeMergeQuality({ root } = {}) {
  root = rootOf(root);
  const g = readJson(path.join(root, 'portal', 'graph.json'));
  const nodes = g && Array.isArray(g.nodes) ? g.nodes : [];
  const edges = g && Array.isArray(g.edges) ? g.edges : [];
  const factsOf = new Map(nodes.map((n) => [n.id, Array.isArray(n.facts) ? n.facts.length : 0]));
  const degree = new Map([...factsOf.keys()].map((id) => [id, 0]));
  const parent = new Map([...factsOf.keys()].map((id) => [id, id]));
  const find = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  for (const e of edges) {
    for (const end of [e.source, e.target]) if (degree.has(end)) degree.set(end, degree.get(end) + 1);
    if (parent.has(e.source) && parent.has(e.target)) parent.set(find(e.source), find(e.target));
  }
  const compSize = new Map();
  for (const id of parent.keys()) { const r = find(id); compSize.set(r, (compSize.get(r) || 0) + 1); }
  let facts = 0; let orphanFacts = 0; let clustered = 0; let thinFacts = 0;
  for (const [id, n] of factsOf) {
    facts += n;
    if (degree.get(id) === 0) orphanFacts += n;
    if (degree.get(id) <= 1) thinFacts += n;
    if (compSize.get(find(id)) >= 2) clustered += n;
  }
  const rate = (x) => (facts ? x / facts : 0);
  const lm = readJson(path.join(root, '.brain', 'last-merge.json'));
  let merge = null;
  if (lm && typeof lm === 'object') {
    const merged = Number(lm.merged) || 0; const rejected = Number(lm.rejected) || 0; const duplicates = Number(lm.duplicates) || 0;
    const denom = merged + rejected + duplicates;
    if (denom > 0) merge = { merged, rejected, duplicates, yield: merged / denom };
  }
  const thinFactRate = rate(thinFacts);
  const reasons = [];
  if (thinFactRate > THRESHOLDS.THIN_FACT_RATE_MAX) reasons.push('thin-fact-rate');
  if (merge && merge.yield < THRESHOLDS.MERGE_YIELD_MIN) reasons.push('merge-yield');
  reasons.sort();
  return {
    facts, orphanFacts, orphanRate: rate(orphanFacts), clusterCoverage: rate(clustered),
    thinFacts, thinFactRate, merge, poor: reasons.length > 0, reasons,
  };
}

function fileMergeDemand(root, m) {
  const token = `merge-quality:${m.reasons.join('+')}`;
  try {
    const demands = readDemands(root);
    if (demands.some((d) => OPEN.has(d.status) && String(d.statement).includes(`(${token})`))) return { demand: 'deduped' };
    if (countOpenCoreDemands(demands) >= CORE_CEILING) return { demand: 'refused', demandReason: `CORE_CEILING (${CORE_CEILING}) reached` };
    const r = addDemand({
      root, kind: 'brainstorm', source: 'core', budget: 0.01, asksHim: false,
      statement: `Merge quality poor (${token}): thin-fact rate and merge yield are logged in .brain/merge-quality.jsonl`,
      rationale: `thinFactRate=${m.thinFactRate} orphanRate=${m.orphanRate} clusterCoverage=${m.clusterCoverage} yield=${m.merge ? m.merge.yield : null}`,
      ev: ['.brain/merge-quality.jsonl'],
    });
    return r && r.ok ? { demand: 'filed' } : { demand: 'refused', demandReason: `${r && r.code}: ${r && r.reason}` };
  } catch (e) {
    return { demand: 'refused', demandReason: e.message };
  }
}

export function runMergeQuality({ root, now, dryRun } = {}) {
  root = rootOf(root);
  const dry = effDry(dryRun);
  const m = computeMergeQuality({ root });
  const out = { ...m, demand: 'none' };
  if (m.poor && !dry) Object.assign(out, fileMergeDemand(root, m));
  if (!dry) appendJsonl(root, 'merge-quality.jsonl', { at: isoOf(now), ...out });
  return out;
}

// ====================================================================
// e3 — distill
// ====================================================================
const normKey = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();

export function planDistill({ root, now } = {}) {
  root = rootOf(root);
  const text = readText(path.join(root, 'knowledge', 'patterns', 'ops-log.md'));
  const plan = { ripe: [], capped: [], unparsed: 0, scanned: 0 };
  if (text === null) return plan;
  const n = toDate(now);
  const today = n.toISOString().slice(0, 10);
  const cutoff = new Date(n.getTime() - DISTILL_WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
  const lines = lf(text).split('\n');
  const groups = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].startsWith('## ')) continue;
    plan.scanned += 1;
    const header = lines[i];
    const date = (header.match(/^## (\d{4}-\d{2}-\d{2})/) || [])[1];
    const sep = header.indexOf(' — ');
    let key = '';
    if (sep >= 0) {
      let rest = header.slice(sep + 3);
      const p = rest.indexOf(' (');
      if (p >= 0) rest = rest.slice(0, p);
      key = normKey(rest);
    }
    if (!date || !key) { plan.unparsed += 1; continue; }
    if (DISTILL_EXCLUDED.has(key) || date < cutoff || date > today) continue;
    let body = '';
    for (let j = i + 1; j < lines.length && !lines[j].startsWith('## '); j += 1) if (lines[j].trim()) { body = lines[j].trim(); break; }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ date, header, body });
  }
  for (const [key, entries] of groups) {
    if (entries.length < DISTILL_MIN_REPEATS) continue;
    const slug = key.replace(/ /g, '-').replace(/[^a-z0-9-]/g, '');
    if (!slug) continue;
    if (fs.existsSync(path.join(root, 'reports', 'playbook-drafts', `${slug}.md`))) continue;
    entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    plan.ripe.push({ key, slug, count: entries.length, entries });
  }
  plan.ripe.sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
  return plan;
}

export function runDistill({ root, now, limit = 2, dryRun } = {}) {
  root = rootOf(root);
  const dry = effDry(dryRun);
  const plan = planDistill({ root, now });
  const take = plan.ripe.slice(0, limit);
  const drafted = take.map((r) => r.slug);
  const ripeButCapped = plan.ripe.slice(limit).map((r) => r.slug);
  if (!dry) {
    const dir = path.join(root, 'reports', 'playbook-drafts');
    for (const r of take) {
      fs.mkdirSync(dir, { recursive: true });
      const dates = r.entries.map((e) => e.date);
      const doc = [
        '---', 'status: parked-draft', 'source: ops-log', `pattern: ${r.key}`, `entries: ${r.count}`,
        `first: ${dates[0]}`, `last: ${dates[dates.length - 1]}`, '---',
        `# Playbook draft (parked): ${r.key}`, '', '## Draft steps (extracted, not yet a procedure)', '',
        ...r.entries.map((e) => `- ${e.date}: ${e.body.slice(0, 200)}`), '',
      ].join('\n');
      fs.writeFileSync(path.join(dir, `${r.slug}.md`), doc);
    }
    appendJsonl(root, 'distill.jsonl', { at: isoOf(now), drafted, ripeButCapped, unparsed: plan.unparsed, scanned: plan.scanned });
  }
  return { drafted, ripeButCapped, unparsed: plan.unparsed, scanned: plan.scanned };
}

// ====================================================================
// e4 — dict-shadow
// ====================================================================
const normTerm = (s) => String(s).toLowerCase().trim();
const ACRONYM = /\b[A-Z]{2,6}\b/g;
const PHRASE = /\b[A-Z][a-z]+(?:\s+(?:(?:of|the|and)\s+)?[A-Z][a-z]+){1,2}\b/g;

export function planDictShadow({ root } = {}) {
  root = rootOf(root);
  const dictDir = path.join(root, 'knowledge', 'library', 'dictionaries');
  let files = [];
  try { files = fs.readdirSync(dictDir).filter((f) => f.endsWith('.md')).sort(); } catch { /* no dictionaries */ }
  const dicts = files.map((f) => ({
    domain: f.replace(/\.md$/, ''),
    terms: parseTerms(fs.readFileSync(path.join(dictDir, f), 'utf8')).map((t) => normTerm(t.term)),
  }));
  const allTerms = new Set(dicts.flatMap((d) => d.terms));
  const people = new Set();
  for (const abs of walkMd(path.join(root, 'knowledge', 'people'))) {
    const m = fs.readFileSync(abs, 'utf8').match(/^---\n([\s\S]*?)\n---/);
    const t = m && m[1].match(/^title:\s*(.+)$/m);
    if (t) people.add(normTerm(t[1].replace(/^["']|["']$/g, '')));
  }
  const facts = [];
  for (const pg of knowledgePages(root)) {
    for (const l of factLinesOf(pg.text)) {
      const f = parseFactLine(l);
      if (f.status === 'active' && f.id) facts.push({ id: f.id, text: f.text, lower: f.text.toLowerCase() });
    }
  }
  const phrases = new Set();
  for (const f of facts) {
    f.acronyms = new Set(f.text.match(ACRONYM) || []);
    f.phrases = new Set(f.text.match(PHRASE) || []);
    for (const p of f.phrases) phrases.add(p);
  }
  const phraseList = [...phrases].filter((p) => !allTerms.has(normTerm(p)) && !people.has(normTerm(p)));
  const domains = dicts.map((d) => {
    const cands = new Map(); // term -> [fact]
    const add = (term, f) => { if (!cands.has(term)) cands.set(term, []); cands.get(term).push(f); };
    for (const f of facts) {
      if (d.terms.filter((t) => t && f.lower.includes(t)).length < 2) continue;
      for (const a of f.acronyms) if (!allTerms.has(normTerm(a)) && !people.has(normTerm(a))) add(a, f);
      for (const p of phraseList) if (f.lower.includes(p.toLowerCase())) add(p, f);
    }
    const candidates = [];
    for (const [term, fs_] of cands) {
      if (fs_.length < DICT_MIN_FACTS) continue;
      const shortest = fs_.reduce((a, b) => (b.text.length < a.text.length ? b : a));
      candidates.push({ term, count: fs_.length, definition: shortest.text.slice(0, 200), factIds: fs_.map((f) => f.id) });
    }
    candidates.sort((a, b) => b.count - a.count || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
    return { domain: d.domain, candidates };
  });
  domains.sort((a, b) => (a.domain < b.domain ? -1 : 1));
  return { domains };
}

export function runDictShadow({ root, now, limit = 10, dryRun } = {}) {
  root = rootOf(root);
  const dry = effDry(dryRun);
  const plan = planDictShadow({ root });
  const out = plan.domains.map((d) => ({ domain: d.domain, cands: d.candidates.slice(0, limit) }));
  if (!dry) {
    const day = dayOf(now);
    for (const d of out) {
      if (d.cands.length) {
        const dir = path.join(root, 'reports', 'dict-shadow');
        fs.mkdirSync(dir, { recursive: true });
        const doc = [
          `# Dictionary shadow candidates: ${d.domain} (${day})`, '',
          'Shadow mode: proposals only, nothing here reaches the inbox or the dictionary.', '',
          ...d.cands.flatMap((c) => [
            `## ${c.term}`, '', `- occurrences: ${c.count}`, `- draft definition (extract, not rewritten): ${c.definition}`,
            `- source facts: ${c.factIds.join(', ')}`, '',
          ]),
        ].join('\n');
        fs.writeFileSync(path.join(dir, `${d.domain}-${day}.md`), doc);
      }
      appendJsonl(root, 'dict-shadow.jsonl', { at: isoOf(now), domain: d.domain, candidates: d.cands.length, terms: d.cands.map((c) => c.term) });
    }
  }
  return { domains: out.map((d) => ({ domain: d.domain, candidates: d.cands.length, terms: d.cands.map((c) => c.term) })) };
}

// ====================================================================
// nightly + CLI
// ====================================================================
export async function runNightly({ root, now, dryRun, limit } = {}) {
  const base = { root, now, dryRun };
  const lim = limit === undefined ? {} : { limit };
  const summaries = await runSummaries({ ...base, ...lim });
  const mergeQuality = await runMergeQuality(base);
  const distill = await runDistill({ ...base, ...lim });
  const dictShadow = await runDictShadow({ ...base, ...lim });
  return { summaries, mergeQuality, distill, dictShadow };
}

const round3 = (x) => Number(Number(x).toFixed(3));
const LINES = {
  summaries: (r) => `summaries: due ${r.due.length} applied ${r.applied.length} refused ${r.refused.length} missing ${r.missing.length}`,
  mergeQuality: (r) => `merge-quality: poor=${r.poor} thin=${round3(r.thinFactRate)} yield=${r.merge ? round3(r.merge.yield) : 'null'} demand=${r.demand}`,
  distill: (r) => `distill: drafted ${r.drafted.length} capped ${r.ripeButCapped.length} scanned ${r.scanned}`,
  dictShadow: (r) => `dict-shadow: ${r.domains.length ? r.domains.map((d) => `${d.domain} ${d.candidates}`).join(' ') : 'none'}`,
};
const USAGE = 'usage: node scripts/consolidation-intel.mjs [summaries|merge-quality|distill|dict-shadow|nightly] [--root DIR] [--now ISO] [--limit N] [--dry-run] [--json]';

export async function main(argv) {
  const cmds = ['summaries', 'merge-quality', 'distill', 'dict-shadow', 'nightly'];
  let cmd = 'nightly'; let root; let now; let limit; let dryRun; let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') dryRun = true;
    else if (a === '--json') json = true;
    else if (a === '--root' || a === '--now' || a === '--limit') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) { console.error(USAGE); return 2; }
      i += 1;
      if (a === '--root') root = v;
      else if (a === '--now') { now = new Date(v); if (Number.isNaN(now.getTime())) { console.error(USAGE); return 2; } }
      else { limit = Number(v); if (!Number.isInteger(limit) || limit < 0) { console.error(USAGE); return 2; } }
    } else if (cmds.includes(a) && i === argv.findIndex((x) => cmds.includes(x))) cmd = a;
    else { console.error(USAGE); return 2; }
  }
  now = now || new Date();
  const args = { root, now, dryRun, ...(limit === undefined ? {} : { limit }) };
  const results = {};
  if (cmd === 'summaries' || cmd === 'nightly') results.summaries = await runSummaries(args);
  if (cmd === 'merge-quality' || cmd === 'nightly') results.mergeQuality = await runMergeQuality({ root, now, dryRun });
  if (cmd === 'distill' || cmd === 'nightly') results.distill = await runDistill(args);
  if (cmd === 'dict-shadow' || cmd === 'nightly') results.dictShadow = await runDictShadow(args);
  if (json) console.log(JSON.stringify(cmd === 'nightly' ? results : Object.values(results)[0]));
  else for (const k of Object.keys(results)) console.log(LINES[k](results[k]));
  return 0;
}

let isMain = false;
try { isMain = Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF); } catch { /* not a CLI run */ }
if (isMain) main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 1; });
