#!/usr/bin/env node
/**
 * scripts/build-training-pairs.mjs — T1 embedding-refresh pair builder.
 *
 * Reads knowledge/**.md fact lines (never core/facts.jsonl, whose C- rows
 * duplicate knowledge facts) and emits chunk2-format training rows:
 *   positives: {anchor, positive, tag} from relation arrows, dictionary
 *              terms and alias groups; negatives: {anchor, positive, tag:"NEG"}.
 * Deterministic (seeded RNG, sorted walk), zero dependencies, no network.
 *
 * Lane 3: merge-segment pairs only for hubs with 2..3 direct constituents,
 * capped at 2 segments per hub. --fixed-negatives <path> (or env
 * BUILD_PAIRS_FIXED_NEGATIVES) reuses the NEG rows of a reference
 * pairs-train.jsonl instead of the seeded draw.
 *
 * CLI: node scripts/build-training-pairs.mjs --out <dir> [--seed N]
 *        [--alias-cap N] [--exclude-areas a,b] [--fixed-negatives <path>]
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SEED = 20261026;
export const ALIAS_CAP = 10;
const INACTIVE = new Set(['superseded', 'retracted', 'retired', 'archived']);
const ARROW_RE = /→ ([A-Z-]+) \[(F-\d+)\]/g;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates, in place.
function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function parseFactLine(line) {
  const m = /^\[(F-\d+)\]\s+(.*)$/.exec(line);
  if (!m) return null;
  const parts = m[2].split(' | ');
  if (parts.length < 2) return null;
  const text = (parts.length >= 3 ? parts.slice(1, -1) : parts.slice(1)).join(' | ').trim();
  const status = (/status:(\S+)/.exec(parts[0]) || [])[1] || 'active';
  return { fid: m[1], text, status };
}

function walkMd(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out);
    else if (e.isFile() && e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const stripArrows = (t) => t.replace(/\s*→ [A-Z-]+ \[F-\d+\]/g, '').trim();

function loadFacts(root) {
  const kdir = path.join(root, 'knowledge');
  const facts = [];
  if (!fs.existsSync(kdir)) return facts;
  const files = walkMd(kdir).map((p) => path.relative(kdir, p)).sort();
  const seen = new Set();
  for (const rel of files) {
    const area = rel.includes(path.sep) ? rel.split(path.sep)[0] : '';
    for (const line of fs.readFileSync(path.join(kdir, rel), 'utf8').split('\n')) {
      const f = parseFactLine(line);
      if (!f || INACTIVE.has(f.status) || seen.has(f.fid)) continue;
      seen.add(f.fid);
      facts.push({ ...f, area, clean: stripArrows(f.text) });
    }
  }
  return facts;
}

// fid -> {status, by, text} over ALL fact lines (inactive included); first occurrence wins.
function loadSupersession(root) {
  const kdir = path.join(root, 'knowledge');
  const map = new Map();
  if (!fs.existsSync(kdir)) return map;
  for (const rel of walkMd(kdir).map((p) => path.relative(kdir, p)).sort()) {
    const area = rel.includes(path.sep) ? rel.split(path.sep)[0] : '';
    for (const line of fs.readFileSync(path.join(kdir, rel), 'utf8').split('\n')) {
      const f = parseFactLine(line);
      if (!f || map.has(f.fid)) continue;
      const head = line.replace(/^\[F-\d+\]\s+/, '').split(' | ')[0];
      const by = (/superseded_by:(F-\d+)/.exec(head) || [])[1] || null;
      map.set(f.fid, { status: f.status, by, text: f.text, area });
    }
  }
  return map;
}

function loadDictionary(root) {
  const dir = path.join(root, 'knowledge', 'library', 'dictionaries');
  const rows = [];
  if (!fs.existsSync(dir)) return rows;
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
    let body = fs.readFileSync(path.join(dir, name), 'utf8');
    if (body.startsWith('---')) {
      const end = body.indexOf('\n---', 3);
      body = end === -1 ? '' : body.slice(end + 4);
    }
    let term = null;
    let def = [];
    const flush = () => {
      if (term && def.length) rows.push({ anchor: term, positive: def.join(' '), tag: `DICT->${term}` });
      term = null;
      def = [];
    };
    for (const line of body.split('\n')) {
      if (line.trim().startsWith('[F-')) continue; // merged fact lines are corpus facts, not definition text
      if (/^#{1,6}\s/.test(line)) {
        flush();
        const m = /^## (.+?)\s*$/.exec(line); // terms are `## ` only
        if (m) term = m[1];
      } else if (term && line.trim()) {
        def.push(line.trim());
      }
    }
    flush();
  }
  return rows;
}

function loadAliasGroups(root) {
  const p = path.join(root, 'knowledge', 'library', 'aliases.json');
  if (!fs.existsSync(p)) return [];
  try {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return (j.groups || []).filter((g) => Array.isArray(g) && g.length > 1);
  } catch { return []; }
}

const wordRe = (w) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'iu');

export function loadFixedNegatives(filePath) {
  let body;
  try {
    body = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    throw new Error(`cannot read fixed negatives file ${filePath}: ${e.message}`);
  }
  const rows = [];
  for (const [i, line] of body.split('\n').entries()) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch (e) {
      throw new Error(`fixed negatives: malformed JSON at line ${i + 1} of ${filePath}`);
    }
    if (!validRefRow(row)) throw new Error(`fixed negatives: invalid row at line ${i + 1} of ${filePath}`);
    rows.push(row);
  }
  return rows;
}

const validRefRow = (r) =>
  r !== null && typeof r === 'object' && typeof r.anchor === 'string' &&
  typeof r.positive === 'string' && typeof r.tag === 'string';

export function buildPairs({ root, seed = SEED, aliasCap = ALIAS_CAP, excludeAreas = [], fixedNegatives } = {}) {
  if (fixedNegatives !== undefined && fixedNegatives !== null &&
      (!Array.isArray(fixedNegatives) || !fixedNegatives.every(validRefRow))) {
    throw new Error('fixedNegatives must be an array of rows with string anchor/positive/tag');
  }
  const rnd = mulberry32(seed);
  const excluded = new Set(excludeAreas);
  const allFacts = loadFacts(root);
  const facts = allFacts.filter((f) => !excluded.has(f.area));
  const byId = new Map(facts.map((f) => [f.fid, f]));
  const positives = [];
  const posKeys = new Set();
  const key = (a, b) => [a, b].sort().join(' || ');

  // relation: one pair per terminal pair, arrow text stripped from both sides.
  // Routes in order: direct, resolved-target, mined (first route wins).
  const supers = loadSupersession(root);
  const resolve = (fid) => {
    const visited = new Set();
    let cur = fid;
    while (supers.has(cur)) {
      if (visited.has(cur)) return null;
      visited.add(cur);
      const by = supers.get(cur).by;
      if (!by) return cur;
      cur = by;
    }
    return null;
  };
  const relCount = { direct: 0, resolved_target: 0, resolved_mined: 0 };
  const relSeen = new Set();
  const emitRelation = (src, tgt, route) => {
    if (!src || !tgt || src.fid === tgt.fid) return;
    const tag = `${src.fid}->${tgt.fid}`;
    if (relSeen.has(tag) || posKeys.has(key(src.clean, tgt.clean))) return;
    relSeen.add(tag);
    positives.push({ anchor: src.clean, positive: tgt.clean, tag });
    posKeys.add(key(src.clean, tgt.clean));
    relCount[route]++;
  };
  // merge hubs: terminals with 2..3 DISTINCT direct superseded_by pointers
  // at them (transitive chain ancestors do not count), present in byId.
  // The count is over the unfiltered inbound map (people-area and inactive
  // constituents count). Lane 3: large cleanup hubs (>3) dropped out of
  // segment scope; they are bulk merges, not meaningful splits.
  const inbound = new Map();
  for (const [fid, s] of supers) {
    if (!s.by) continue;
    if (!inbound.has(s.by)) inbound.set(s.by, new Set());
    inbound.get(s.by).add(fid);
  }
  const hubs = new Set();
  for (const [term, fids] of inbound) {
    if (fids.size >= 2 && fids.size <= 3 && byId.has(term)) hubs.add(term);
  }
  let segCount = 0;
  const hubSegCount = new Map();
  const HUB_SEG_CAP = 2;
  const segSeen = new Set();
  const emitSegment = (src, origFid, terminal) => {
    if (!src || !terminal) return;
    if (!hubs.has(terminal.fid)) return;
    if (origFid === terminal.fid || origFid === src.fid) return;
    const orig = supers.get(origFid);
    if (!orig || orig.status !== 'superseded') return;
    if (excluded.has(orig.area)) return;
    const origClean = stripArrows(orig.text);
    if (!origClean || origClean === src.clean || origClean === terminal.clean) return;
    const tag = `${src.fid}->${origFid}#segment`;
    if (segSeen.has(tag) || posKeys.has(key(src.clean, origClean))) return;
    // Per-hub cap, checked after every guard (a rejected candidate never
    // takes a slot). Candidates arrive in the builder's deterministic
    // emission order (facts in sorted-path order, resolved-target route
    // before resolved-mined, arrows in text order); the first two emitted
    // for a hub win.
    const used = hubSegCount.get(terminal.fid) || 0;
    if (used >= HUB_SEG_CAP) return;
    segSeen.add(tag);
    positives.push({ anchor: src.clean, positive: origClean, tag });
    posKeys.add(key(src.clean, origClean));
    segCount++;
    hubSegCount.set(terminal.fid, used + 1);
  };
  for (const f of facts) {
    for (const m of f.text.matchAll(ARROW_RE)) emitRelation(f, byId.get(m[2]), 'direct');
  }
  for (const f of facts) {
    for (const m of f.text.matchAll(ARROW_RE)) {
      if (byId.has(m[2])) continue;
      const terminal = byId.get(resolve(m[2]));
      emitRelation(f, terminal, 'resolved_target');
      emitSegment(f, m[2], terminal);
    }
  }
  for (const [fid, s] of supers) {
    if (s.status !== 'superseded') continue;
    const src = byId.get(resolve(fid));
    if (!src) continue;
    for (const m of s.text.matchAll(ARROW_RE)) {
      const terminal = byId.get(resolve(m[2]));
      emitRelation(src, terminal, 'resolved_mined');
      emitSegment(src, m[2], terminal);
    }
  }
  const relation = relCount.direct + relCount.resolved_target + relCount.resolved_mined;

  // dictionary: always kept
  const dict = loadDictionary(root);
  for (const r of dict) {
    positives.push(r);
    posKeys.add(key(r.anchor, r.positive));
  }

  // alias: per group, cap in UNORDERED pairs, emitted in both directions
  let alias = 0;
  for (const group of loadAliasGroups(root)) {
    const res = group.map(wordRe);
    const hits = facts.map((f) => new Set(res.flatMap((re, i) => (re.test(f.clean) ? [i] : []))));
    const cand = [];
    for (let i = 0; i < facts.length; i++) {
      if (!hits[i].size) continue;
      for (let j = i + 1; j < facts.length; j++) {
        if (!hits[j].size) continue;
        const cross = [...hits[i]].some((a) => [...hits[j]].some((b) => a !== b));
        // pairs already positive (e.g. a relation arrow) are not re-emitted as alias
        if (cross && facts[i].clean !== facts[j].clean && !posKeys.has(key(facts[i].clean, facts[j].clean))) cand.push([i, j]);
      }
    }
    shuffle(cand, rnd);
    const tag = `ALIAS->${group[0]}`;
    for (const [i, j] of cand.slice(0, Math.max(0, aliasCap))) {
      const a = facts[i].clean;
      const b = facts[j].clean;
      positives.push({ anchor: a, positive: b, tag }, { anchor: b, positive: a, tag });
      posKeys.add(key(a, b));
      alias += 2;
    }
  }

  // negatives: seeded cross-area fact pairs, balanced with positives.
  // If a tiny tree has fewer distinct cross-area pairs than positives,
  // top up by re-drawing from the pool so the balance contract holds.
  let negatives = [];
  let fixedStats = null;
  if (fixedNegatives !== undefined && fixedNegatives !== null) {
    const negRows = fixedNegatives
      .filter((r) => r.tag === 'NEG')
      .map((r) => ({ anchor: r.anchor, positive: r.positive, tag: r.tag }));
    const valid = new Set(facts.map((f) => f.clean));
    const kept = new Set();
    for (const r of negRows) {
      if (!valid.has(r.anchor) || !valid.has(r.positive)) continue;
      const k = key(r.anchor, r.positive);
      if (posKeys.has(k) || kept.has(k)) continue;
      kept.add(k);
      negatives.push({ anchor: r.anchor, positive: r.positive, tag: 'NEG' });
    }
    fixedStats = {
      negatives_fixed: true,
      negatives_reference: negRows.length,
      negatives_dropped: negRows.length - negatives.length,
      negatives_reference_sha256: crypto.createHash('sha256').update(JSON.stringify(negRows)).digest('hex'),
    };
  } else {
  const pool = [];
  for (let i = 0; i < facts.length; i++) {
    for (let j = i + 1; j < facts.length; j++) {
      if (facts[i].area === facts[j].area) continue;
      if (posKeys.has(key(facts[i].clean, facts[j].clean))) continue;
      pool.push([i, j]);
    }
  }
  shuffle(pool, rnd);
  const want = positives.length;
  for (let n = 0; n < want && pool.length; n++) {
    const [i, j] = pool[n % pool.length];
    negatives.push({ anchor: facts[i].clean, positive: facts[j].clean, tag: 'NEG' });
  }
  }

  const stats = {
    relation_pairs: relation,
    relation_direct: relCount.direct,
    relation_resolved_target: relCount.resolved_target,
    relation_resolved_mined: relCount.resolved_mined,
    relation_merge_segment: segCount,
    dictionary_pairs: dict.length,
    alias_pairs: alias,
    negatives: negatives.length,
    positives: positives.length,
    seed,
    alias_cap: aliasCap,
    exclude_areas: [...excluded].sort(),
    graph_facts: allFacts.length,
    date: new Date().toISOString().slice(0, 10),
    ...fixedStats,
  };
  return { positives, negatives, stats };
}

function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help' || argv[i] === '-h') opt.help = true;
    else if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i];
  }
  if (opt.help || !opt.out) {
    console.log('usage: node scripts/build-training-pairs.mjs --out <dir> [--seed N] [--alias-cap N] [--exclude-areas a,b] [--fixed-negatives <path>]');
    return opt.help ? 0 : 1;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const fixedPath = opt['fixed-negatives'] || process.env.BUILD_PAIRS_FIXED_NEGATIVES || '';
  let fixedNegatives;
  if (fixedPath) {
    try {
      fixedNegatives = loadFixedNegatives(fixedPath);
    } catch (e) {
      console.error(e.message);
      return 1;
    }
  }
  const { positives, negatives, stats } = buildPairs({
    fixedNegatives,
    root,
    seed: opt.seed ? Number(opt.seed) : SEED,
    aliasCap: opt['alias-cap'] ? Number(opt['alias-cap']) : ALIAS_CAP,
    excludeAreas: opt['exclude-areas'] ? opt['exclude-areas'].split(',').map((s) => s.trim()).filter(Boolean) : [],
  });
  fs.mkdirSync(opt.out, { recursive: true });
  const rows = [...positives, ...negatives].map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.writeFileSync(path.join(opt.out, 'pairs-train.jsonl'), rows);
  fs.writeFileSync(path.join(opt.out, 'pairs-stats.json'), JSON.stringify(stats, null, 2) + '\n');
  if (fixedPath) console.log(`FIXED NEGATIVES: reusing reference set from ${fixedPath}`);
  console.log(JSON.stringify(stats, null, 2));
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
