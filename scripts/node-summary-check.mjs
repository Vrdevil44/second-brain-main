#!/usr/bin/env node
// node-summary-check.mjs — NODE CONTENT lane (Phase 1): stamp, verify,
// list-stale and census for the maintained node-summary block on knowledge
// pages (SYNC.md §9). Zero dependencies. Importable without side effects.
//
//   node scripts/node-summary-check.mjs (--list-stale | --census | --verify <page>)
//        [--root DIR] [--json] [--before FILE]

import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SECRET_PATTERNS } from './build-graph.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');

const BLOCK_START = '<!-- node-summary';
const BLOCK_END = '<!-- /node-summary -->';
const META_KEYS = [/^wiring-/, /^wiki-.*-provenance$/, /^gap-/, /-internal-mentions$/, /-provenance$/, /-parent-chain$/];
const HISTORY = /\b(earlier|previously|had planned|was planned|at the time)\b/i;

const lf = (t) => String(t).replace(/\r\n/g, '\n');

// ---------- facts ----------
export function factLinesOf(text) {
  return lf(text).split('\n').map((l) => l.trim()).filter((l) => /^\[F-\d+\]/.test(l));
}

export function parseFactLine(line) {
  const segs = line.split('|');
  const prefix = segs[0];
  const prov = segs.length > 1 ? segs[segs.length - 1] : '';
  const text = segs.slice(1, -1).join('|').trim();
  return {
    id: (prefix.match(/^\[(F-\d+)\]/) || [])[1] || null,
    status: (prefix.match(/\bstatus:(\S+)/) || [])[1] || null,
    supersededBy: (prefix.match(/\bsuperseded_by:(F-\d+)/) || [])[1] || null,
    key: (prov.match(/\bkey:(\S+)/) || [])[1] || null,
    text,
    line,
  };
}

export function isStubText(text) {
  return /^Moved:/.test(text) || /^Pointer only:/.test(text)
    || ((/^Superseded\b/.test(text) || /^Closed:/.test(text)) && /canonical F-\d+/.test(text));
}

export function isMetaFact(fact) {
  if (fact.key && META_KEYS.some((re) => re.test(fact.key))) return true;
  return isStubText(fact.text);
}

// ---------- page structure ----------
function frontmatterOf(text) {
  const m = lf(text).match(/^---\n([\s\S]*?)\n---/);
  if (!m) return { fm: '', end: 0 };
  return { fm: m[1], end: m[0].length };
}
const fmField = (fm, name) => { const m = fm.match(new RegExp(`^${name}:\\s*(.*)$`, 'm')); return m ? m[1].trim() : null; };
const bodyOf = (text) => { const t = lf(text); return t.slice(frontmatterOf(t).end); };

function blockLineRange(text) {
  const b = extractBlock(text);
  return b && !b.error ? [b.startIdx, b.endIdx] : null;
}

// Body lines (after frontmatter) with the summary block, markers inclusive, removed.
function bodyLinesOutsideBlock(text) {
  const t = lf(text);
  const range = blockLineRange(t);
  const fmEnd = frontmatterOf(t).end;
  const skip = fmEnd ? t.slice(0, fmEnd).split('\n').length : 0;
  return t.split('\n').filter((_, i) => i >= skip && !(range && i >= range[0] && i <= range[1]));
}

export function introLinesOf(text) {
  return bodyLinesOutsideBlock(text).map((l) => l.trim())
    .filter((l) => l && !/^#/.test(l) && !/^\[F-\d+\]/.test(l) && !/^<!--/.test(l));
}

export function computeStamp(pageText, factLineById) {
  const t = lf(pageText);
  const lines = factLinesOf(t);
  const facts = lines.map(parseFactLine);
  const ids = new Set(facts.map((f) => f.id));
  const parent = fmField(frontmatterOf(t).fm, 'parent') || '-';
  const input = [...lines, `parent:${parent}`, ...introLinesOf(t)];
  for (const f of facts) {
    if (f.supersededBy && !ids.has(f.supersededBy) && factLineById && factLineById.has(f.supersededBy)) {
      input.push(factLineById.get(f.supersededBy).trim());
    }
  }
  return createHash('sha256').update(input.join('\n')).digest('hex').slice(0, 8);
}

// ---------- block ----------
export function extractBlock(text) {
  const lines = lf(text).split('\n');
  const starts = [];
  lines.forEach((l, i) => { if (l.startsWith(BLOCK_START)) starts.push(i); });
  if (!starts.length) return null;
  if (starts.length > 1) return { error: 'multiple node-summary blocks' };
  const startIdx = starts[0];
  let endIdx = -1;
  for (let i = startIdx + 1; i < lines.length; i++) if (lines[i].trim() === BLOCK_END) { endIdx = i; break; }
  if (endIdx < 0) return { error: 'unterminated node-summary block' };
  const s = lines[startIdx];
  const facts = s.match(/\bfacts=(\d+)/);
  const stamp = s.match(/\bstamp=([0-9a-f]+)/);
  const refreshed = s.match(/\brefreshed=(\d{4}-\d{2}-\d{2})/);
  return {
    attrs: { facts: facts ? Number(facts[1]) : null, stamp: stamp ? stamp[1] : null, refreshed: refreshed ? refreshed[1] : null },
    inner: lines.slice(startIdx + 1, endIdx).join('\n'),
    startIdx,
    endIdx,
  };
}

const CITE_GROUP = /\(([^()]*)\)/g;
function citedIds(line) {
  const ids = [];
  for (const g of line.matchAll(CITE_GROUP)) for (const m of g[1].matchAll(/F-\d+/g)) ids.push(m[0]);
  return ids;
}
const stripCites = (line) => line.replace(CITE_GROUP, (g, inner) => (/F-\d+/.test(inner) ? ' ' : g));
const wc = (s) => s.split(/\s+/).filter(Boolean).length;

export function verifyBlock(pageText, factLineById) {
  const t = lf(pageText);
  const b = extractBlock(t);
  if (!b) return ['missing summary block'];
  if (b.error) return [b.error];
  const problems = [];
  const map = factLineById || new Map();
  const facts = factLinesOf(t).map(parseFactLine);
  const byId = new Map(facts.map((f) => [f.id, f]));
  const active = facts.filter((f) => f.status === 'active');

  // 2. staleness
  if (b.attrs.facts !== active.length) problems.push(`stale: marker facts=${b.attrs.facts} but page has ${active.length} active facts`);
  const stamp = computeStamp(t, map);
  if (b.attrs.stamp !== stamp) problems.push(`stale: marker stamp=${b.attrs.stamp} but page stamp is ${stamp}`);

  const inner = b.inner;
  const innerLines = inner.split('\n');

  // 3. heading
  const first = innerLines.find((l) => l.trim());
  if (first === undefined || first !== '## Summary') problems.push("first line of the block must be exactly '## Summary'");

  // 4. parser poison
  for (const l of innerLines) {
    if (/\[\s*F-\d+\s*\]/.test(l)) problems.push(`bracketed fact id in block line: ${l.trim()}`);
    if (l.includes('→')) problems.push(`relation arrow in block line: ${l.trim()}`);
    if (l.includes('—')) problems.push(`em-dash in block line: ${l.trim()}`);
  }

  // 5. length
  const si = innerLines.findIndex((l) => l.trim() === '## Summary');
  if (si >= 0) {
    const para = [];
    for (let i = si + 1; i < innerLines.length; i++) {
      if (/^###/.test(innerLines[i])) break;
      if (innerLines[i].trim()) para.push(innerLines[i].trim());
    }
    const n = wc(para.join(' '));
    if (n > 60) problems.push(`summary paragraph is ${n} words (max 60)`);
  }
  for (const l of innerLines) {
    if (/^\s*- /.test(l) && wc(l.replace(/^\s*- /, '')) > 40) problems.push(`bullet over 40 words: ${l.trim().slice(0, 60)}...`);
  }

  // 6. citations + 7. lexical guard
  const allCited = new Set();
  for (const l of innerLines) {
    const cites = citedIds(l);
    if (!cites.length) continue;
    for (const id of new Set(cites)) {
      allCited.add(id);
      if (!byId.has(id)) { problems.push(`cited fact ${id} is not a fact on this page`); continue; }
      const f = byId.get(id);
      if (f.status !== 'active' && !HISTORY.test(l)) problems.push(`cited ${f.status} fact ${id} needs history framing (earlier/previously/...)`);
    }
    const corpus = [...new Set(cites)].map((id) => (byId.get(id) || { text: '' }).text).join(' ').toLowerCase();
    const body = stripCites(l).replace(/^\s*- /, '');
    const tokens = new Set(body.match(/\b\d+(?:[.,]\d+)*\b/g) || []);
    // first word of the line and sentence-initial words (after . ! ? + whitespace) are sentence case, not names
    const words = [...body.matchAll(/[A-Za-z]+/g)].slice(1)
      .filter((m) => !/[.!?]\s+$/.test(body.slice(0, m.index)))
      .map((m) => m[0]);
    for (const w of words) if (/^[A-Z][a-z]/.test(w) || /^[A-Z]{2,}$/.test(w)) tokens.add(w);
    for (const tok of tokens) if (!corpus.includes(tok.toLowerCase())) problems.push(`lexical: '${tok}' not found in cited facts (${[...new Set(cites)].join(', ')})`);
  }

  // 8. coverage
  const content = active.filter((f) => !isMetaFact(f));
  const citedContent = content.filter((f) => allCited.has(f.id));
  if (content.length <= 12) {
    for (const f of content) if (!allCited.has(f.id)) problems.push(`coverage: active fact ${f.id} is not cited`);
  } else {
    const want = content.length - citedContent.length;
    const m = inner.match(/(\d+) further facts/);
    if (!m || Number(m[1]) !== want) problems.push(`coverage: block needs a line '${want} further facts'`);
  }

  // 9. secrets
  for (const [label, re] of SECRET_PATTERNS) if (re.test(inner)) problems.push(`secret-shaped string in block (${label})`);

  return problems;
}

// ---------- whole-file guard ----------
function stripBlock(text) {
  const t = lf(text);
  const r = blockLineRange(t);
  if (!r) return t;
  return t.split('\n').filter((_, i) => i < r[0] || i > r[1]).join('\n');
}
export function wholeFileGuard(beforeText, afterText) {
  const norm = (t) => t.replace(/^updated:.*$/m, 'updated:');
  let a = norm(stripBlock(beforeText));
  let z = norm(stripBlock(afterText));
  if (!/^## Facts\s*$/m.test(a) && /^## Facts\s*$/m.test(z)) z = z.replace(/^## Facts\s*$/m, '');
  const seq = (t) => t.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  const x = seq(a), y = seq(z);
  const same = x.length === y.length && x.every((l, i) => l === y[i]);
  return same ? [] : ['whole-file guard: content outside the summary block changed'];
}

// ---------- tree ----------
function walkMd(dir) {
  const out = [];
  let ents = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walkMd(p));
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out.sort();
}
const pagesOf = (root) => walkMd(join(root, 'knowledge')).map((p) => ({ path: p, rel: relative(root, p).split(sep()).join('/'), text: lf(readFileSync(p, 'utf8')) }));
function sep() { return process.platform === 'win32' ? '\\' : '/'; }

export function loadFactMap(root) {
  const map = new Map();
  for (const pg of pagesOf(root)) for (const l of factLinesOf(pg.text)) { const id = parseFactLine(l).id; if (id) map.set(id, l); }
  return map;
}

function summaryState(text, map) {
  const lines = factLinesOf(text);
  const b = extractBlock(text);
  if (!b) return { state: lines.length ? 'missing' : null, lines };
  if (b.error) return { state: 'stale', lines };
  const active = lines.filter((l) => parseFactLine(l).status === 'active').length;
  const ok = b.attrs.facts === active && b.attrs.stamp === computeStamp(text, map);
  return { state: ok ? 'current' : 'stale', lines };
}

export function listStale(root) {
  const map = loadFactMap(root);
  const out = [];
  for (const pg of pagesOf(root)) {
    const { state, lines } = summaryState(pg.text, map);
    if (!lines.length || state === 'current' || !state) continue;
    out.push({ page: pg.rel, id: fmField(frontmatterOf(pg.text).fm, 'id'), facts: lines.length, state });
  }
  return out;
}

const zero = () => ({ pages: 0, titleOnly: 0, thin: 0, rich: 0, summaryPresent: 0, summaryCurrent: 0, summaryStale: 0, summaryMissing: 0 });
export function census(root) {
  const map = loadFactMap(root);
  const totals = zero();
  const byKind = {};
  for (const pg of pagesOf(root)) {
    const kind = fmField(frontmatterOf(pg.text).fm, 'kind') || 'unknown';
    const k = (byKind[kind] ||= zero());
    const n = bodyOf(pg.text).split('\n').map((l) => l.trim())
      .filter((l) => l && !/^#/.test(l) && !/^\[F-\d+\]/.test(l) && !/^<!--/.test(l)).length;
    const cls = n === 0 ? 'titleOnly' : n <= 5 ? 'thin' : 'rich';
    const { state } = summaryState(pg.text, map);
    for (const o of [totals, k]) {
      o.pages++; o[cls]++;
      if (state === 'current') { o.summaryPresent++; o.summaryCurrent++; }
      else if (state === 'stale') { o.summaryPresent++; o.summaryStale++; }
      else if (state === 'missing') o.summaryMissing++;
    }
  }
  return { totals, byKind };
}

// ---------- CLI ----------
function main(argv) {
  const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const root = resolve(opt('--root') || REPO);
  const json = argv.includes('--json');
  if (argv.includes('--list-stale')) {
    const r = listStale(root);
    if (json) console.log(JSON.stringify(r, null, 2));
    else { for (const s of r) console.log(`${s.state}\t${s.page}\t${s.id}\t${s.facts} facts`); console.log(`${r.length} page(s) need a summary refresh`); }
    return 0;
  }
  if (argv.includes('--census')) {
    const r = census(root);
    if (json) console.log(JSON.stringify(r, null, 2));
    else {
      const line = (n, o) => `${n}: pages=${o.pages} titleOnly=${o.titleOnly} thin=${o.thin} rich=${o.rich} present=${o.summaryPresent} current=${o.summaryCurrent} stale=${o.summaryStale} missing=${o.summaryMissing}`;
      console.log(line('TOTAL', r.totals));
      for (const [k, o] of Object.entries(r.byKind)) console.log(line(k, o));
    }
    return 0;
  }
  const vi = argv.indexOf('--verify');
  if (vi >= 0 && argv[vi + 1]) {
    const page = resolve(argv[vi + 1]);
    const text = lf(readFileSync(page, 'utf8'));
    const problems = verifyBlock(text, loadFactMap(root));
    const before = opt('--before');
    if (before) problems.push(...wholeFileGuard(readFileSync(before, 'utf8'), text));
    if (!problems.length) { console.log('OK'); return 0; }
    for (const p of problems) console.log(p);
    return 1;
  }
  console.error('usage: node scripts/node-summary-check.mjs (--list-stale | --census | --verify <page>) [--root DIR] [--json] [--before FILE]');
  return 2;
}

const invokedPath = (() => { try { return pathToFileURL(realpathSync(process.argv[1] || '')).href; } catch { return ''; } })();
if (import.meta.url === invokedPath) process.exitCode = main(process.argv.slice(2));
