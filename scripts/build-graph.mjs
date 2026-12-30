#!/usr/bin/env node
// build-graph.mjs — sanitized fact graph for the public portal.
// Reads knowledge/{people,projects,topics,places,patterns,library}/*.md, emits portal/graph.json ({ nodes, edges }).
// One node per fact id, one edge per relation segment. Labels are fact text with secrets redacted and a hard 120-char cap.
// Zero dependencies. Exit codes: 0 ok · 1 any build failure (parse failure, leaked label, empty/shrunken graph).
import { createHash } from 'node:crypto';
import { census, graphCensus, countsAsActive } from './counts.mjs';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAliases } from './node-lifecycle.mjs';
import { gatePromotion } from './promotion-gate.mjs';
import { readQuestionMetadata } from './question-store.mjs';
import { loadRegistry, ensureKinds, serializeRegistry, normKind } from './kind-slots.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const OUT = join(ROOT, 'portal', 'graph.json');

export const MAX_LABEL = 120;
const MIN_BOUNDARY = 60;
export const MAX_DROP = 0.3;

// Domains are dynamic: every subdirectory of knowledge/ is a domain, so the
// brain can define new ones (his rule 2026-10-16: allowed, but only when no
// existing domain fits). Falls back to the 6 canonical if unreadable.
function loadDomains() {
  try {
    return readdirSync(join(ROOT, 'knowledge'), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
  } catch { return ['people', 'projects', 'topics', 'places', 'patterns', 'library']; }
}
export const DOMAINS = loadDomains();

// Same patterns as SECRET_PATTERNS in scripts/capture.mjs (which does not export them, and brain.mjs runs main() on import, so they are duplicated).
// Keep in sync: whatever capture quarantines must never reach the public graph.
export const SECRET_PATTERNS = [
  ['openai-style key', /\bsk-(proj-|ant-)[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{20,}/],
  ['github token', /\bghp_[A-Za-z0-9]{10,}/],
  ['github pat', /github_pat_[A-Za-z0-9_]{10,}/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack token', /\bxox[bap]-[A-Za-z0-9-]{8,}/],
  ['private key block', /-----BEGIN [A-Z ]*(PRIVATE KEY|KEY BLOCK)?-----/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.?[A-Za-z0-9_-]*/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
  ['password assignment', /password\s*[:=]/i],
  ['totp secret', /otpauth:\/\//i],
];
const isSecret = (s) => SECRET_PATTERNS.some(([, re]) => re.test(s));

// Relation types, per RELATIONS.md. ALL 14 are directional: the edge is source -> target exactly as written
// ("[F-A] ... → CAUSED-BY [F-B]" gives { source: F-A, type: CAUSED-BY, target: F-B }). Reverse links are NOT
// created automatically, so nothing here is undirected and no mirrored edge is ever added.
// Relation types come from relations-registry.json (machine-readable mirror of
// RELATIONS.md). The brain MAY register new types there — his rule 2026-10-16:
// allowed, but ONLY when no existing type fits. Unknown (unregistered) types
// are reported loudly at build end, never silently dropped.
function loadRelationTypes() {
  try {
    const reg = JSON.parse(readFileSync(join(ROOT, 'relations-registry.json'), 'utf8'));
    const types = Object.keys(reg.types || {});
    if (types.length) return types;
  } catch { /* fall through to canonical 14 */ }
  return ['CONTEXT', 'CAUSED-BY', 'CAUSES', 'ENABLES', 'BLOCKS', 'REFINES', 'SUPPORTS', 'CHALLENGES', 'CONTRADICTS', 'INSTANCE', 'COMPONENT', 'UPDATES', 'EXTENDS', 'DERIVES'];
}
export const RELATION_TYPES = loadRelationTypes();
// Causal relation types (Hard Promotion Gate, spec 4.4). Correlational links (CONTEXT, COMPONENT, CO_OCCURS) never auto-upgrade into
// these; promotion-gate.mjs assertRelationUpgradeAllowed checks membership at runtime. The registry has no EXPLAINS yet (spec names
// it; kept so a future registration is covered) and CAUSED-BY is the inverse of CAUSES, so it is causal too.
export const CAUSAL_TYPES = new Set(['CAUSES', 'CAUSED-BY', 'EXPLAINS', 'ENABLES']);

// PROMOTION_GATE env: 0 skips the gate call entirely, 1/unset = on, anything else refuses (exit 2) — same semantics as WRITE_GATE.
export function resolvePromotionGateMode(env = process.env) {
  const raw = env.PROMOTION_GATE;
  if (raw === undefined || raw === '' || raw === '1') return true;
  if (raw === '0') return false;
  const e = new Error(`PROMOTION_GATE must be 0 or 1 (got "${raw}"); refusing — never a silent disable`); e.exitCode = 2; throw e;
}
const REL_RE = /→\s*([A-Z]+(?:-[A-Z]+)*)\s*\[(F-\d+)\]/g;

// Relation segments in a fact's text -> [{ type, target }] (malformed ids are ignored;
// unregistered types are collected and reported loudly — never silently dropped).
const unknownTypes = new Set();
export function extractRelations(text) {
  const out = [];
  for (const m of text.matchAll(REL_RE)) {
    if (RELATION_TYPES.includes(m[1])) out.push({ type: m[1], target: m[2] });
    else unknownTypes.add(m[1]);
  }
  return out;
}
export function reportUnknownTypes() {
  if (unknownTypes.size) {
    console.warn(`WARN: ${unknownTypes.size} unregistered relation type(s) ignored: ${[...unknownTypes].sort().join(', ')} — register in relations-registry.json, but ONLY if no existing type fits (his rule 2026-10-16)`);
  }
}

// File content -> [{ id, status, date, text, relations }]. Only lines starting with [F-<digits>] are facts.
export function parseFacts(content) {
  const facts = [];
  for (const line of content.replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(/^\[(F-\d+)\]/);
    if (!m) continue;
    const first = line.indexOf('|');
    const last = line.lastIndexOf('|');
    const head = first < 0 ? line : line.slice(0, first);
    const text = first < 0 ? '' : line.slice(first + 1, last > first ? last : undefined).trim();
    // fact.v2 optional cmt:"..." in the provenance block (after the last "|"); null when absent
    const cmt = last > first ? line.slice(last + 1).match(/(?:^|\s)cmt:(?:"([^"]*)"|(\S*))/) : null;
    const supersededBy = head.match(/\bsuperseded_by:(F-\d+)/)?.[1];
    facts.push({
      id: m[1],
      ...(supersededBy && { supersededBy }),
      status: head.match(/\bstatus:(\S+)/)?.[1] ?? 'active',
      date: head.match(/\brecorded:(\d{4}-\d{2}-\d{2})/)?.[1] ?? null,
      text,
      cmt: cmt ? (cmt[1] ?? cmt[2] ?? '') : null,
      relations: extractRelations(text),
    });
  }
  return facts;
}

// Wikilinks in fact text: [[target]] or [[target|label]]. The class excludes brackets, so a match never spans a ']'.
const WIKI_RE = /\[\[([^\[\]|]*)(?:\|([^\[\]]*))?\]\]/g;
export function extractWikilinks(text) {
  const clean = String(text).replace(/<!--[\s\S]*?-->/g, '').replace(/`[^`]*`/g, '');
  const out = [];
  for (const m of clean.matchAll(WIKI_RE)) {
    const target = m[1].trim();
    if (!target) continue;
    out.push({ target, label: (m[2] || '').trim() || target });
  }
  return out;
}
const renderWikilinks = (text) => text.replace(WIKI_RE, (_, t, l) => (l || '').trim() || t.trim());
export function reportUnresolvedWikilinks(list = []) {
  if (list.length) {
    const shown = list.slice(0, 20).map((u) => `[[${u.target}]] in ${u.from}`).join('; ');
    console.warn(`WARN: ${list.length} unresolved wikilink(s) ignored (no edge, no node): ${shown}${list.length > 20 ? '; ...' : ''}`);
  }
}

const stripRelations = (text) => text.replace(REL_RE, '').replace(/\s+/g, ' ').trim();

// Full text (before truncation) is checked, so a secret cut by the 120-char cap is still redacted.
export function sanitizeLabel(text) {
  const rendered = renderWikilinks(text);
  if (isSecret(text) || isSecret(rendered)) return '[redacted]';
  const chars = [...stripRelations(rendered)];
  if (chars.length <= MAX_LABEL) return chars.join('');
  // Over budget: cut at the last word boundary (ellipsis takes the 120th slot);
  // a boundary before MIN_BOUNDARY would leave a stub, so hard-cut instead.
  const head = chars.slice(0, MAX_LABEL - 1);
  const cut = chars[head.length] === ' ' ? head.length : head.lastIndexOf(' ');
  return (cut >= MIN_BOUNDARY ? head.slice(0, cut) : head).join('').trimEnd() + '…';
}

// Full relation-stripped fact text, redacted by the same secret check as the label.
export function sanitizeText(text) {
  const rendered = renderWikilinks(text);
  return isSecret(text) || isSecret(rendered) ? '[redacted]' : stripRelations(rendered);
}

// --- 4D: node lifecycle hooks (v2 Part D §4D) --------------------------------
// Per-file node page header, read TOLERANTLY: a malformed header never fails
// the public build — the page falls back to defaults (filename stem, folder
// kind, state active). This is the public payload path, not the merge path,
// so fail-soft is correct here; strict header validation lives in
// node-lifecycle.mjs for the merge/ledger machinery.
// state is EXPLICIT frontmatter state only (active|dormant|merged as written).
// Read-time computed dormancy is NEVER published: F3 keeps people-node
// dormancy local-only, and the 90-day dormancy window is still unconfirmed.
const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const KIND_BY_DOMAIN = { people: 'person', projects: 'project', topics: 'topic', places: 'place', patterns: 'pattern', library: 'library' };
export function nodeHeader(content, domain, name) {
  const m = FM_RE.exec(content);
  const pick = (key) => {
    if (!m) return null;
    const mm = m[1].match(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm'));
    return mm ? mm[1] : null;
  };
  const stem = String(name || '').replace(/\.md$/, '');
  const node = pick('id') || stem || domain;
  const kind = pick('kind') || KIND_BY_DOMAIN[domain] || 'topic';
  const raw = (pick('state') || 'active').trim().toLowerCase();
  const state = raw === 'dormant' || raw === 'merged' ? raw : 'active';
  // title/parent only when written: pages without them keep the exact legacy header shape.
  const unquote = (v) => v && v.replace(/^(["'])(.*)\1$/, '$2');
  const title = unquote(pick('title'));
  const parent = unquote(pick('parent'));
  return { node, kind, state, ...(title && { title }), ...(parent && { parent }) };
}
const humanize = (stem) => String(stem).replace(/[-_]+/g, ' ').trim().replace(/\b[a-z]/g, (c) => c.toUpperCase());

// One public lifecycle entry per fact-hosting node page: ids, kinds and
// states only — never fact text (F3). redirectsTo comes from core/aliases.jsonl
// (approval-gated merges only). For kind person, an explicit dormant state is
// redacted from the public entry (F3: people-node dormancy never leaves the box).
export function lifecycleEntries(headers, aliases) {
  const aliasMap = new Map((aliases || []).map((r) => [r.source, r.target]));
  const seen = new Map();
  for (const h of headers) {
    if (seen.has(h.node)) continue; // first file wins, same as duplicate fact ids
    const e = { node: h.node, kind: h.kind };
    if (h.state !== 'active' && !(h.kind === 'person' && h.state === 'dormant')) e.state = h.state;
    const t = aliasMap.get(h.node);
    if (t) e.redirectsTo = t;
    seen.set(h.node, e);
  }
  return [...seen.values()];
}

// --- Births 1: skills registry + dictionaries as graph citizens ----------------
// Both projections are structural only: registry lines and dictionary names/counts.
// Owner decision 2026-11-15: dictionary definitions enter the graph ONLY as governed fact lines merged onto the
// dictionary pages (a page carrying [F-] lines becomes a thing node, see loadFiles); the builder never scrapes prose into the graph.
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
// Split a table row on unescaped pipes; overflow cells join back into the description cell at `at` (default: the last
// column; a stray "|" in "What it does").
function splitRow(line, width, at = width - 1) {
  const body = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = body.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
  if (cells.length <= width) return cells;
  const extra = cells.length - width;
  return [...cells.slice(0, at), cells.slice(at, at + extra + 1).join(' | '), ...cells.slice(at + extra + 1)];
}
// skills/REGISTRY.md content -> [{ slug, tier, cost, what }]. First table only; missing/malformed table -> warn, [].
export function parseRegistry(content, log = (s) => console.error(s)) {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n');
  const sep = lines.findIndex((l) => /^\s*\|\s*:?-{3,}/.test(l));
  if (sep < 1) { log('build-graph: skills registry has no table; zero skills'); return []; }
  const header = splitRow(lines[sep - 1], 99);
  const width = header.length;
  const hi = header.findIndex((h) => h.toLowerCase() === 'what it does');
  const what = hi >= 0 ? hi : width - 1; // legacy registries without that header: last cell
  const rows = [];
  const seen = new Set();
  for (let i = sep + 1; i < lines.length; i++) {
    if (!lines[i].trim().startsWith('|') || /^##\s+Detail/.test(lines[i])) break;
    const cells = splitRow(lines[i], width, what);
    const slug = slugify((cells[0] || '').replace(/`/g, ''));
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    rows.push({ slug, tier: cells[1] || '', cost: cells[2] || '', what: cells[what] || '' });
  }
  if (!rows.length) log('build-graph: skills registry table has no rows; zero skills');
  return rows;
}
// knowledge/library/dictionaries/*.md -> [{ id, name, terms }]. Frontmatter id wins; label = title, else first "# ", else stem.
export function loadDictionaries(root) {
  const dir = join(root, 'knowledge', 'library', 'dictionaries');
  if (!existsSync(dir)) return [];
  const out = [];
  const seen = new Set();
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.md') || file.startsWith('_')) continue;
    const stem = file.replace(/\.md$/, '');
    let content;
    try { content = readFileSync(join(dir, file), 'utf8'); } catch { continue; }
    content = content.replace(/\r\n/g, '\n');
    const fm = FM_RE.exec(content);
    const pick = (key) => fm?.[1].match(new RegExp(`^${key}:[ \\t]*(.+?)[ \\t]*$`, 'm'))?.[1].replace(/^(["'])(.*)\1$/, '$2') || null;
    const body = (fm ? content.slice(fm[0].length) : content).replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[`~]*[ \t]*$|(?![\s\S]))/gm, '');
    const id = pick('id') || `dict-${stem}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: pick('title') || body.match(/^# +(.+?)\s*$/m)?.[1] || stem, terms: (body.match(/^## /gm) || []).length });
  }
  return out;
}
// Reads skills/REGISTRY.md; absent -> [] silently (graceful, same rule as facts).
export function loadSkills(root, log) {
  const p = join(root, 'skills', 'REGISTRY.md');
  if (!existsSync(p)) return [];
  try { return parseRegistry(readFileSync(p, 'utf8'), log); } catch (e) { (log || console.error)(`build-graph: skills registry unreadable: ${e.message}`); return []; }
}

// --- Births 2: pending brain questions as graph citizens -------------------------
// METADATA ONLY (privacy law): question/answer TEXT is local-only and never reaches graph.json.
// The store is consumed ONLY through question-store's sanctioned readQuestionMetadata export,
// which strips text inside the sanctioned reader — this file never names or opens the store file.
export const PROJECTED_DOMAINS = ['library', 'skills', 'conversations'];
const PROJECTED_QUESTION_STATES = new Set(['queued', 'asked']);
export function loadQuestions(root, log = (s) => console.error(s)) {
  const { rows, warnings } = readQuestionMetadata(root);
  if (warnings) log(`build-graph: question store: ${warnings} malformed or duplicate line(s) skipped`);
  const out = [];
  for (const r of rows) {
    if (!PROJECTED_QUESTION_STATES.has(r.state)) continue;
    out.push({ id: r.id, state: r.state, priority: r.priority, asked_to: r.asked_to, created: /^\d{4}-\d{2}-\d{2}/.test(r.created_at) ? r.created_at.slice(0, 10) : null, linked_demand_id: r.linked_demand_id });
  }
  return out;
}

// Automated fail-gate over emitted nodes: throws if any label leaks a secret pattern or is over-long.
// Thing nodes carry facts inside: every fact label and its FULL text is scanned too.
export function verifyGate(nodes, edges = [], relations = []) {
  const bad = [];
  const check = (id, o) => {
    if (o.label !== '[redacted]') {
      if (isSecret(o.label)) bad.push(`${id}: label matches a secret pattern`);
      else if ([...o.label].length > MAX_LABEL) bad.push(`${id}: label exceeds ${MAX_LABEL} chars`);
    }
    if (typeof o.text === 'string' && o.text !== '[redacted]' && isSecret(o.text)) bad.push(`${id}: text matches a secret pattern`);
  };
  for (const n of nodes) {
    check(n.id, n);
    if (Array.isArray(n.facts)) for (const f of n.facts) check(`${n.id}/${f.id}`, f);
  }
  for (const e of edges) if (typeof e.context === 'string' && e.context !== '[redacted]' && isSecret(e.context)) bad.push(`edge ${e.source}->${e.target}: context matches a secret pattern`);
  for (const r of relations) if (typeof r.context === 'string' && r.context !== '[redacted]' && isSecret(r.context)) bad.push(`relation ${r.via} ${r.source}->${r.target}: context matches a secret pattern`);
  if (bad.length) throw new Error(`sanitization gate failed:\n  ${bad.join('\n  ')}`);
}

// Gravity field for the core's center-pull layout: .brain/gravity.json is
// written by scripts/core-gravity.mjs. Missing/stale -> neutral 0.10 default.
function loadGravity() {
  try {
    const g = JSON.parse(readFileSync(join(ROOT, '.brain', 'gravity.json'), 'utf8'));
    if (g && g.weights && typeof g.weights === 'object') return g.weights;
  } catch { /* -> default */ }
  return {};
}
// Statuses kept off the published face. Dormant = owner-ordered echo parking (restorable); superseded = replaced history.
// Contested facts stay: they are live disagreements. The predicate itself lives in scripts/counts.mjs; this set is derived from it.
const EXCLUDED_STATUSES = new Set(['superseded', 'dormant'].filter((s) => !countsAsActive(s)));
// Pointer stubs carry no content of their own: they only redirect to another fact.
const isStubText = (text) => /^Moved:/.test(text) || /^Pointer only:/.test(text)
  || ((/^Superseded\b/.test(text) || /^Closed:/.test(text)) && /canonical F-\d+/.test(text));
// files: [{ domain, name, content, header }] -> { nodes, edges, lifecycle, coreFacts, excluded, redirects, droppedEdges }.
// log receives one string per duplicate id / dropped edge.
// A node is ONE THING (a knowledge page); its visible facts live inside it (owner law 2026-11-15).
// Excluded facts are filtered FIRST, so degree, gravity promotion, hub wiring and lifecycle hosts never see them.
export function buildGraph(files, log = (s) => console.error(s), opts = {}) {
  const byId = new Map();
  const excludedIds = new Set();
  const excluded = { superseded: 0, dormant: 0, stub: 0 };
  const stubIds = new Set();
  const supersededBy = new Map(); // superseded fact id -> successor id (resolved to visible below)
  const raw = [];
  const hosts = new Map(); // node page id -> header, for pages that contributed >= 1 fact
  const pages = new Map(); // node page id -> { header, domain, name }
  for (const { domain, name, content, header } of files) {
    const h = header || nodeHeader(content, domain, name);
    let contributed = false;
    for (const f of parseFacts(content)) {
      if (excludedIds.has(f.id)) { log(`build-graph: duplicate fact id ${f.id} in ${domain}; ignored`); continue; }
      if (EXCLUDED_STATUSES.has(f.status)) {
        excludedIds.add(f.id); excluded[f.status]++;
        if (f.status === 'superseded' && f.supersededBy) supersededBy.set(f.id, f.supersededBy);
        continue;
      }
      if (f.status === 'active' && isStubText(f.text)) { stubIds.add(f.id); excluded.stub++; continue; }
      if (byId.has(f.id)) { log(`build-graph: duplicate fact id ${f.id} in ${domain} (first seen in ${byId.get(f.id).domain}); ignored`); continue; }
      byId.set(f.id, { ...f, domain, node: h.node });
      raw.push(byId.get(f.id));
      contributed = true;
    }
    if (contributed && !hosts.has(h.node)) { hosts.set(h.node, h); pages.set(h.node, { header: h, domain, name }); }
  }
  const redirects = {};
  for (const [from, to] of [...supersededBy].sort(([a], [b]) => a.localeCompare(b))) if (byId.has(to)) redirects[from] = to;

  // Thing ids are page ids; a page id that would shadow the core or a domain hub is prefixed so node ids stay unique.
  const hubDomains = [...DOMAINS, ...PROJECTED_DOMAINS.filter((d) => !DOMAINS.includes(d))];
  const reserved = new Set(['core', ...hubDomains.map((d) => 'domain-' + d)]);
  const thingId = (pageId) => (reserved.has(pageId) ? `page-${pageId}` : pageId);
  const thingOf = (f) => thingId(f.node);

  const grav = loadGravity();
  const gravOf = (f) => (typeof grav[f.id] === 'number' ? grav[f.id] : 0.10);

  // Fact relation A -TYPE-> F-x becomes thing(A) -TYPE-> thing(F-x); weight = backing fact-relation count.
  const edgeMap = new Map();
  let droppedEdges = 0;
  const seenRel = new Set();
  const CONTEXT_MAX = 200;
  const contextOf = (f) => {
    const chars = [...sanitizeText(f.text)];
    return chars.length > CONTEXT_MAX ? chars.slice(0, CONTEXT_MAX).join('') + '…' : chars.join('');
  };
  const relations = [];
  for (const f of raw) {
    for (const r of f.relations) {
      const key = `${f.id}\u0000${r.type}\u0000${r.target}`;
      if (seenRel.has(key)) continue;
      if (excludedIds.has(r.target)) { log(`build-graph: dropped edge ${f.id} ${r.type} ${r.target} (target excluded)`); continue; }
      if (stubIds.has(r.target)) { log(`build-graph: dropped edge ${f.id} ${r.type} ${r.target} (target stub)`); continue; }
      if (!byId.has(r.target)) { log(`build-graph: dropped edge ${f.id} ${r.type} ${r.target} (unknown target)`); droppedEdges++; continue; }
      seenRel.add(key);
      const source = thingOf(f);
      const target = thingOf(byId.get(r.target));
      relations.push({ via: 'fact', source: f.id, sourceThing: source, type: r.type, target: r.target, targetThing: target, edge: source !== target, context: contextOf(f) });
      if (source === target) continue; // intra-thing: stays on the fact itself
      const ek = `${source}\u0000${r.type}\u0000${target}`;
      const e = edgeMap.get(ek);
      if (e) e.weight++;
      else edgeMap.set(ek, { source, target, type: r.type, weight: 1 });
    }
  }
  const edges = [...edgeMap.values()];
  // Place parent frontmatter: derived COMPONENT edge child -> parent (only between visible things).
  const derivedParent = new Set(); // `${childPage}\u0000${parentPage}` pairs whose derived edge was emitted
  for (const [pageId, { header }] of pages) {
    if (!header.parent) continue;
    const source = thingId(pageId);
    const target = pages.has(header.parent) ? thingId(header.parent) : null;
    if (!target) { log(`build-graph: dropped parent edge ${pageId} -> ${header.parent} (parent not a visible thing)`); continue; }
    if (source === target || edgeMap.has(`${source}\u0000COMPONENT\u0000${target}`)) continue;
    edges.push({ source, target, type: 'COMPONENT', weight: 1, derived: true });
    derivedParent.add(`${pageId}\u0000${header.parent}`);
  }
  // Parent rows cover every frontmatter pair across ALL input files, visible or not.
  const parentSeen = new Set();
  for (const { domain, name, content, header } of files) {
    const h = header || nodeHeader(content, domain, name);
    if (!h.parent) continue;
    const pk = `${h.node}\u0000${h.parent}`;
    if (parentSeen.has(pk)) continue;
    parentSeen.add(pk);
    relations.push({ via: 'parent-frontmatter', source: h.node, type: 'COMPONENT', target: h.parent, edge: derivedParent.has(pk) });
  }

  // Wikilinks: parsed ONLY from visible facts' text (never prose, frontmatter or excluded facts).
  const stemOf = (name) => String(name).replace(/\.md$/, '').split('/').pop();
  const idxStem = new Map();
  const idxTitle = new Map();
  const addIdx = (m, k, id) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(id); };
  for (const [pageId, { header, name }] of pages) {
    const id = thingId(pageId);
    addIdx(idxStem, stemOf(name), id);
    if (header.title) addIdx(idxTitle, header.title.toLowerCase(), id);
    addIdx(idxTitle, humanize(stemOf(name)).toLowerCase(), id);
  }
  const aliasMap = new Map((opts.aliases || []).map((r) => [r.source, r.target]));
  const resolveWikilink = (t) => {
    if (pages.has(t)) return thingId(t);
    if (/^F-\d+$/.test(t)) {
      const id = redirects[t] || t;
      return byId.has(id) ? thingOf(byId.get(id)) : null;
    }
    if (aliasMap.has(t)) {
      const visited = new Set([t]);
      let cur = aliasMap.get(t);
      while (aliasMap.has(cur) && !pages.has(cur)) {
        if (visited.has(cur)) return null;
        visited.add(cur);
        cur = aliasMap.get(cur);
      }
      if (pages.has(cur)) return thingId(cur);
    }
    for (const [idx, k] of [[idxStem, t], [idxTitle, t.toLowerCase()]]) {
      const hit = idx.get(k);
      if (hit) return hit.size === 1 ? [...hit][0] : null;
    }
    return null;
  };
  const unresolvedWikilinks = [];
  const linkPairs = new Map(); // ordered pair -> { source, target, weight, context }
  const linkOccurrences = [];
  for (const f of raw) {
    const source = thingOf(f);
    for (const { target: t } of extractWikilinks(f.text)) {
      const target = resolveWikilink(t);
      if (!target) { unresolvedWikilinks.push({ target: t, from: f.id }); continue; }
      if (target === source) continue;
      const pk = `${source}\u0000${target}`;
      const p = linkPairs.get(pk);
      if (p) p.weight++;
      else linkPairs.set(pk, { source, target, weight: 1, context: contextOf(f) });
      linkOccurrences.push({ pk, source, target, fact: f.id, context: contextOf(f) });
    }
  }
  const arrowPairs = new Set(edges.filter((e) => e.type !== 'DOMAIN').map((e) => `${e.source}\u0000${e.target}`));
  const emittedLinks = new Set();
  for (const [pk, p] of linkPairs) {
    if (arrowPairs.has(pk)) continue;
    edges.push({ source: p.source, target: p.target, type: 'CONTEXT', weight: p.weight, via: 'wikilink', context: p.context });
    emittedLinks.add(pk);
  }
  for (const o of linkOccurrences) relations.push({ via: 'wikilink', source: o.source, type: 'CONTEXT', target: o.target, edge: emittedLinks.has(o.pk), fact: o.fact, context: o.context });
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  relations.sort((a, b) => cmp(a.via, b.via) || cmp(a.source, b.source) || cmp(a.type, b.type) || cmp(a.target, b.target) || cmp(a.fact || '', b.fact || ''));
  const degree = new Map();
  for (const e of edges) for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) || 0) + 1);

  const gateOn = resolvePromotionGateMode();
  const gateRoot = opts.root || ROOT;
  const gateBlocked = new Set();
  const gateFact = new Map(); // thing id -> its max-gravity fact id (the promotion gate subject)
  const groups = new Map();
  for (const f of raw) {
    const id = thingOf(f);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(f);
  }
  const nodes = [];
  for (const [id, group] of groups) {
    const { header, domain, name } = pages.get(group[0].node);
    let top = group[0];
    for (const f of group) if (gravOf(f) > gravOf(top)) top = f;
    gateFact.set(id, top.id);
    const dates = group.map((f) => f.date).filter(Boolean).sort();
    const facts = group
      .map((f) => ({ id: f.id, label: sanitizeLabel(f.text), text: sanitizeText(f.text), date: f.date, relations: f.relations.map(({ type, target }) => ({ type, target })) }))
      .sort((a, b) => (a.date === b.date ? 0 : !a.date ? 1 : !b.date ? -1 : a.date < b.date ? 1 : -1) || a.id.localeCompare(b.id));
    nodes.push({
      id,
      label: header.title || humanize(String(name).replace(/\.md$/, '')),
      domain,
      kind: header.kind,
      node: group[0].node,
      status: 'active',
      date: dates.length ? dates[dates.length - 1] : null,
      factCount: facts.length,
      path: `knowledge/${domain}/${name}`,
      size: Math.min(12, 2 + Math.floor(Math.sqrt(facts.length)) + (degree.get(id) || 0)),
      gravity: Math.max(...group.map(gravOf)),
      facts,
    });
  }
  // Births 1 projection nodes: same field set as fact nodes. The text lives in `label` (where facts carry theirs).
  for (const sk of opts.skills || []) {
    const id = 'skill-' + sk.slug;
    if (byId.has(id) || nodes.some((n) => n.id === id)) continue;
    nodes.push({ id, label: sanitizeLabel(`${sk.slug} — Tier ${sk.tier} · ${sk.cost} · ${sk.what}`), domain: 'skills', node: 'skills-registry', status: 'active', date: null, size: 2, gravity: 0.10 });
  }
  for (const d of opts.dictionaries || []) {
    if (byId.has(d.id) || nodes.some((n) => n.id === d.id)) continue;
    nodes.push({ id: d.id, label: sanitizeLabel(`${d.name} — ${d.terms} ${d.terms === 1 ? 'term' : 'terms'}`), domain: 'library', node: d.id, status: 'active', date: null, size: 2, gravity: 0.10 });
  }
  // Births 2: conversation nodes carry metadata only (id, state, priority, asked_to, created date, linked demand id) - never question text.
  for (const q of opts.questions || []) {
    const id = 'question-' + q.id;
    if (byId.has(id) || nodes.some((n) => n.id === id)) continue;
    nodes.push({ id, label: sanitizeLabel(`Question ${q.id} · ${q.priority} · ${q.state}${q.asked_to ? ' · ' + q.asked_to : ''}`), domain: 'conversations', node: 'conversations', status: 'active', date: q.created, size: 2, gravity: 0.10, ...(q.linked_demand_id && { linked_demand_id: q.linked_demand_id }) });
  }
  const lifecycle = lifecycleEntries([...hosts.values()], opts.aliases || []);
  // THE core: one synthetic central node — the self. It carries the highest
  // gravity so the layout plants it at the absolute center, where every
  // beat's pulse originates. The confirmed facts live in `coreFacts`
  // (top-level payload), shown when the core is tapped. One core, never N.
  // Its SIZE GROWS with confirmed facts — visible learning: 23 facts →
  // size 13, caps at 16 (100+ facts). (his ask 2026-10-16)
  const coreFacts = opts.coreFacts || [];
  const coreSize = coreFacts.length ? Math.min(16, 8 + Math.floor(coreFacts.length / 4)) : 8;
  // The core exists whenever the brain has something to center (confirmed core facts or any visible fact).
  if ((coreFacts.length || raw.length) && !byId.has('core')) {
    nodes.push({
      id: 'core',
      label: 'Core',
      domain: 'core',
      node: 'core',
      status: 'active',
      date: null,
      size: coreSize,
      gravity: 1.0,
    });
    // Self-loop so the synthetic center never counts as orphan (his order 2026-10-16: zero orphans)
    // Typed DOMAIN (scaffolding, excluded from relation search) so no semantic self-edge exists in the graph.
    edges.push({ source: 'core', target: 'core', type: 'DOMAIN' });
  }
  // Domain hubs (his vision 2026-10-16): one synthetic node per domain, wired
  // core -> hub -> facts. Renders the mind's anatomy: the core in the center,
  // domain shells as its direct knowledge suppliers, fact nodes orbiting their
  // domain at a radius set by confidence (gravity). DOMAIN edges are visual
  // scaffolding only — the portal excludes them from relation search.
  // PROJECTED_DOMAINS are not knowledge/ subdirectories: each is live iff its projection produced >= 1 node.
  const liveDomains = new Set([...raw.map((f) => f.domain), ...nodes.map((n) => n.domain).filter((d) => PROJECTED_DOMAINS.includes(d))]);
  const hubIds = new Set(hubDomains.filter((d) => liveDomains.has(d)).map((d) => 'domain-' + d));
  for (const domain of hubDomains) {
    const hubId = 'domain-' + domain;
    if (byId.has(hubId)) continue;
    if (!liveDomains.has(domain)) continue; // zero remaining facts: no empty hub, no DOMAIN edge to core
    nodes.push({
      id: hubId,
      label: domain[0].toUpperCase() + domain.slice(1),
      domain: 'core',
      node: 'domain-hub',
      status: 'active',
      date: null,
      size: 9,
      gravity: 0.85,
    });
    edges.push({ source: 'core', target: hubId, type: 'DOMAIN' });
  }
  for (const n of nodes) {
    if (n.id === 'core' || hubIds.has(n.id)) continue;
    const hubId = 'domain-' + n.domain;
    if (hubIds.has(hubId)) edges.push({ source: n.id, target: hubId, type: 'DOMAIN' });
    // His call 2026-10-17: 0.8+ confidence nodes earn a DIRECT core link.
    // They reposition coreward but RETAIN all previous links/contexts.
    // (Gravity force already pulls them inward; this edge makes it visible.)
    // Hard Promotion Gate (Part 3 item 5): a >=0.8 fact needs evidence (G1/G2/G3) for the direct link; failures stay silent on
    // their domain hub unless opts.gateFailures. PROMOTION_GATE=0 skips the gate call entirely (pre-gate behavior).
    if (typeof n.gravity === 'number' && n.gravity >= 0.8) {
      // Things are gated on their max-gravity fact; projection nodes (no fact) are gated on their own id as before.
      if (!gateOn || gatePromotion(gateFact.get(n.id) || n.id, { root: gateRoot }).pass) edges.push({ source: 'core', target: n.id, type: 'DOMAIN' });
      else gateBlocked.add(n.id);
    }
  }
  if (opts.gateFailures) for (const n of nodes) n._gate_blocked = gateBlocked.has(n.id);
  return { nodes, edges, lifecycle, coreFacts, excluded, redirects, droppedEdges, relations, unresolvedWikilinks };
}

// --- Core capsule: the brain's confirmed core facts. core/facts.jsonl holds
// owner-approved, confirmed facts only — staged/probable facts never leave
// the box. The portal renders ONE central core node holding all of these
// (tap the core to read them), never one node per fact.
// Each row: {"id":"C-0001","text":"...","state":"confirmed","recorded":"2026-10-01",...}
export function loadCoreFacts(root) {
  const p = join(root, 'core', 'facts.jsonl');
  if (!existsSync(p)) return [];
  const out = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let r;
    try { r = JSON.parse(t); } catch { continue; }
    if (!r.id || !r.text) continue;
    if (r.conf !== 'confirmed' && r.state !== 'confirmed') continue;
    out.push({
      id: String(r.id),
      text: String(r.text),
      date: String(r.recorded || r.valid_from || '').slice(0, 10) || null,
    });
  }
  return out;
}

// Reads every .md under the six domains (skipping _-prefixed). Unreadable entries are failures, not skips.
// Each entry also carries the file name and its tolerant node-page header (4D).
export function loadFiles(root) {
  const files = [];
  const failures = [];
  for (const domain of DOMAINS) {
    const dir = join(root, 'knowledge', domain);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.md') || name.startsWith('_')) continue;
      try {
        const content = readFileSync(join(dir, name), 'utf8');
        files.push({ domain, name, content, header: nodeHeader(content, domain, name) });
      }
      catch (e) { failures.push(`knowledge/${domain}/${name}: ${e.message}`); }
    }
  }
  // Dictionary pages (one level only; the general scan stays flat): governed [F-] lines merged onto them form thing nodes.
  const dictDir = join(root, 'knowledge', 'library', 'dictionaries');
  if (existsSync(dictDir)) {
    for (const file of readdirSync(dictDir).sort()) {
      if (!file.endsWith('.md') || file.startsWith('_')) continue;
      const name = `dictionaries/${file}`;
      try {
        const content = readFileSync(join(dictDir, file), 'utf8');
        files.push({ domain: 'library', name, content, header: nodeHeader(content, 'library', name) });
      }
      catch (e) { failures.push(`knowledge/library/${name}: ${e.message}`); }
    }
  }
  return { files, failures };
}

// Facts carried by a graph in EITHER shape: thing graph = sum of facts arrays, legacy graph = count of F-id nodes.
export function graphFactCount(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  if (nodes.some((n) => Array.isArray(n.facts))) return nodes.reduce((t, n) => t + (Array.isArray(n.facts) ? n.facts.length : 0), 0);
  return nodes.filter((n) => /^F-\d+$/.test(n.id)).length;
}
// Fact count of the previously committed graph (either format), or null if absent/empty/unparseable.
export function previousFactCount(path) {
  try {
    const n = graphFactCount(JSON.parse(readFileSync(path, 'utf8')));
    return n > 0 ? n : null;
  } catch { return null; }
}

// Count of nodes in the previously committed graph, or null if absent/empty/unparseable.
export function previousNodeCount(path) {
  try {
    const prev = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(prev?.nodes) ? prev.nodes.length : null;
  } catch { return null; }
}

function main() {
  const { files, failures } = loadFiles(ROOT);
  if (failures.length) {
    for (const f of failures) console.error(`build-graph: parse failure: ${f}`);
    return 1;
  }
  // Alias table is approval-gated merge data; a malformed row fails the build
  // loudly (fail closed) rather than publishing stale redirects.
  let aliases;
  try { aliases = readAliases(ROOT); }
  catch (e) { console.error(`build-graph: alias table unreadable: ${e.message}`); return 1; }
  let built;
  try { built = buildGraph(files, undefined, { aliases, coreFacts: loadCoreFacts(ROOT), skills: loadSkills(ROOT), dictionaries: loadDictionaries(ROOT), questions: loadQuestions(ROOT), root: ROOT, gateFailures: process.argv.includes('--promotion-gate-failures') }); }
  catch (e) { if (e.exitCode === 2) { console.error(`build-graph: ${e.message}`); return 2; } throw e; }
  const { nodes, edges, lifecycle, coreFacts, excluded, redirects, droppedEdges, relations, unresolvedWikilinks } = built;
  // Refuse only when NOTHING would be emitted: no carried facts and no projection content
  // (skills, dictionaries, questions). Core and domain hubs alone are not content (2026-10-22).
  const things = nodes.filter((n) => Array.isArray(n.facts));
  const carried = things.reduce((t, n) => t + n.facts.length, 0);
  const hasProjection = nodes.some((n) => n.id !== 'core' && !String(n.id).startsWith('domain-') && !Array.isArray(n.facts));
  if (!carried && !hasProjection) { console.error(`build-graph: refusing to write an empty graph (${things.length} things, ${carried} facts)`); return 1; }
  const prev = previousFactCount(OUT);
  if (prev && carried < prev * (1 - MAX_DROP)) {
    console.error(`build-graph: facts carried fell from ${prev} to ${carried} (>${MAX_DROP * 100}% drop); refusing to overwrite portal/graph.json`);
    return 1;
  }
  // Contract: fact texts are redacted in place by sanitizeText ('[redacted]'); verifyGate is the hard gate on the final payload.
  try { verifyGate(nodes, edges, relations); } catch (e) { console.error(`build-graph: ${e.message}`); return 1; }
  for (const cf of coreFacts) {
    if (isSecret(cf.text)) { console.error(`build-graph: core fact ${cf.id} leaks a secret pattern; refusing to publish`); return 1; }
  }
  mkdirSync(dirname(OUT), { recursive: true });
  const graphText = JSON.stringify({ nodes, edges, lifecycle, coreFacts, redirects }, null, 2) + '\n';
  writeFileSync(OUT, graphText);
  // Contexts are sanitized, but this file must not be added to the publish or encrypt lists without a redaction review.
  const relPath = join(dirname(OUT), 'graph-relations.jsonl');
  const relText = relations.map((r) => JSON.stringify(r) + '\n').join('');
  if (!existsSync(relPath) || readFileSync(relPath, 'utf8') !== relText) writeFileSync(relPath, relText);
  // census.json lands with graph.json: deterministic (no timestamps), keyed to the exact graph bytes it sits beside.
  const graphJson = JSON.parse(graphText);
  writeFileSync(join(dirname(OUT), 'census.json'), JSON.stringify({ generatedFrom: createHash('sha256').update(graphText).digest('hex'), facts: census(ROOT).facts, graph: graphCensus(graphJson), droppedEdges }, null, 2) + '\n');
  // kind-slots.json: the one writer (design §3.4.5). Append-only; rewritten only when a kind is new.
  const slotsPath = join(dirname(OUT), 'kind-slots.json');
  const kinds = new Set();
  for (const n of nodes) {
    if (n.id === 'core') continue;
    const k = n.node === 'domain-hub' ? String(n.id).replace(/^domain-/, '') : n.domain;
    if (k && normKind(k) !== 'core') kinds.add(normKind(k));
  }
  const registry = loadRegistry(slotsPath);
  const known = new Set(registry.map((s) => s.kind));
  const grown = ensureKinds(registry, [...kinds].filter((k) => !known.has(k)).sort());
  const slotsText = serializeRegistry(grown);
  if (!existsSync(slotsPath) || readFileSync(slotsPath, 'utf8') !== slotsText) writeFileSync(slotsPath, slotsText);
  console.log(`graph: ${nodes.length} nodes, ${edges.length} edges, ${lifecycle.length} lifecycle, ${coreFacts.length} core facts -> portal/graph.json`);
  console.log(`graph: ${things.length} things carrying ${carried} facts, ${droppedEdges} dropped relation(s)`);
  console.log(`graph: excluded ${excluded.superseded + excluded.dormant} facts (${excluded.superseded} superseded, ${excluded.dormant} dormant), plus ${excluded.stub} stub`);
  const byVia = {};
  for (const r of relations) byVia[r.via] = (byVia[r.via] || 0) + 1;
  console.log(`graph: relations ${Object.keys(byVia).sort().map((v) => `${v} ${byVia[v]}`).join(', ') || 'none'}; ${unresolvedWikilinks.length} unresolved wikilink(s) -> portal/graph-relations.jsonl`);
  reportUnknownTypes();
  reportUnresolvedWikilinks(unresolvedWikilinks);
  return 0;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
