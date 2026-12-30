// publish-morph.mjs — locked-fact masking for the publish path.
//
// Owner's design (2026-11-23): personal facts in the brain carry a LOCKED
// fact type with a reason ("personal fact"). The brain's internal store
// keeps the real facts untouched, and his authenticated portal keeps
// working exactly as today. Anything that LEAVES the brain in plaintext
// (the publish payload copied into the public repo) must morph locked
// content before it ships: real names and identifying details are
// replaced by consistent neutral placeholders, so the same entity always
// maps to the same placeholder and graph structure, counts and dynamics
// stay truthful. Encrypted-envelope payloads (graph.json, live-state.json,
// knowledge-base.json, mfa.json) are NOT touched here; they keep their
// existing protection.
//
// CLASSIFICATION RULE (deterministic, derived from the brain's own data —
// no hand list of people):
//   Locked entities = every node in portal/graph.json whose kind is
//   "person", "group" or "place". Reason recorded for each: "personal
//   fact". The employer's name (F12) has no node of its own; it enters
//   the denylist through the locked employer-people nodes that carry it
//   in their label and slug (e.g. the manager node's "Example Corp manager").
//   Variants morphed for each locked entity:
//     1. the node id and its slug body (hyphen, space and underscore
//        forms);
//     2. the graph label, the label with parentheticals removed (cut at
//        the first comma), and each parenthetical's content (nicknames);
//     3. for person nodes only: capitalised name sequences harvested
//        from the first sentence of the node's own knowledge-page
//        Summary — the leading sequence, a sequence following
//        "name was/is" or "known as", a sequence containing a quoted
//        nickname (the nickname alone is also a variant, and the
//        sequence with the nickname removed), or a sequence sharing a
//        word with the node's label/title/slug. Sequences made only of
//        generic role words are dropped;
//     4. single-word parts of the forms above, length >= 3, excluding
//        the stoplist below (generic role/family/common words are not
//        identifying on their own and are never morphed in prose; the
//        entity's slug still morphs wherever it appears as an id).
//        All-caps tokens of length >= 2 (initialisms like KP) and tokens
//        containing a digit (F12) are kept.
//   Matching: longest variant first. A variant matches case-insensitively
//   when it is at least 4 characters or contains a digit, otherwise
//   case-sensitively. Matches require a non-alphanumeric boundary on
//   both sides, so fact ids (F-1234), hashes and longer words are never
//   partially rewritten.
//   Placeholders: "<id-prefix>-locked-<NNN>", numbered per prefix in
//   sorted node-id order. The same graph always yields the same map.
//   Placeholder ids satisfy the graph-history ID_RE shape, so morphed
//   history rows stay well-formed.
//
// Usage:
//   node scripts/publish-morph.mjs <siteDir> [--root <repoRoot>] [--report]
//   --report prints the classification table and changes nothing.
// The module is also imported by portal/checks/publish-morph.checks.mjs.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LOCKED_KINDS = ['person', 'group', 'place'];
export const LOCKED_REASON = 'personal fact';
// Plaintext payload files in the published site tree that pass through
// the morph. Encrypted envelopes are deliberately absent from this list.
export const PAYLOAD_FILES = ['phases.json', 'graph-history.jsonl', 'census.json', 'dev-progress.json', 'sync-status.json', 'kind-slots.json', 'aliases.json'];

// Generic words that are not identifying on their own (roles, kinship
// words, common nouns that appear in labels). They are excluded as
// single-word prose variants only; multiword forms still morph.
const STOPWORDS = new Set([
  'the', 'and', 'of', 'by', 'for', 'net', 'dev', 'max', 'sir', 'dr', 'mr', 'mrs', 'ms',
  'general', 'manager', 'director', 'founder', 'chief', 'president', 'specialist',
  'coordinator', 'owner', 'roommate', 'father', 'mother', 'papa', 'dad', 'mom',
  'mummy', 'maa', 'bhai', 'bhaiya', 'brother', 'sister', 'camp', 'network',
  'team', 'house', 'lead', 'head', 'group', 'media', 'support', 'vendor',
]);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Capitalised name sequences in a sentence: 2+ capitalised words, an
// optional quoted nickname may sit between words ("Kimberley 'Kim'
// Hutmacher"). Returns [{ text, nickname|null }] with quotes stripped.
function nameSequences(sentence) {
  const out = [];
  const re = /[A-Z][A-Za-z]*(?:\s+(?:'[A-Z][A-Za-z]*'\s+)?(?:[A-Z]\.?\s+)?[A-Z][A-Za-z]*)+/g;
  let m;
  while ((m = re.exec(sentence)) !== null) {
    const raw = m[0];
    const nick = /'([A-Z][A-Za-z]*)'/.exec(raw);
    out.push({ text: raw.replace(/'/g, ''), nickname: nick ? nick[1] : null, index: m.index });
  }
  return out;
}

function firstSentence(pageText) {
  const sec = pageText.split('## Summary')[1];
  if (!sec) return '';
  const line = sec.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
  const end = line.search(/\. /);
  return end === -1 ? line : line.slice(0, end + 1);
}

// Build the classification: [{ id, kind, reason, placeholder, variants }]
// from the repo at `root`. Pure and deterministic.
export function buildClassification(root) {
  const graph = JSON.parse(readFileSync(join(root, 'portal', 'graph.json'), 'utf8'));
  const locked = (graph.nodes || [])
    .filter((n) => LOCKED_KINDS.includes(n.kind))
    .sort((a, b) => cmp(a.id, b.id));

  const counters = {};
  const entities = locked.map((n) => {
    const prefix = n.id.split('-')[0];
    counters[prefix] = (counters[prefix] || 0) + 1;
    return {
      id: n.id, kind: n.kind, reason: LOCKED_REASON, label: n.label || '', path: n.path || '',
      placeholder: `${prefix}-locked-${String(counters[prefix]).padStart(3, '0')}`,
      variants: new Set(),
    };
  });
  const byId = new Map(entities.map((e) => [e.id, e]));
  const claimed = new Map(); // variant string -> entity id (first claim wins)

  const claim = (e, variant, { force = false } = {}) => {
    const v = (variant || '').trim().replace(/\s+/g, ' ');
    if (!v) return;
    // A single generic word (role, kinship, common noun) is not
    // identifying on its own: never a prose variant, even when it is an
    // entity's whole label or slug body ("Father", "owner", "max").
    // Structural forms (ids, hyphenated slug bodies, digit tokens) are
    // exempt — they only occur as identifiers, never as prose words.
    if (!/[\s\-_]/.test(v) && !/\d/.test(v) && STOPWORDS.has(v.toLowerCase())) return;
    if (!force && claimed.has(v) && claimed.get(v) !== e.id) return;
    claimed.set(v, e.id);
    e.variants.add(v);
  };
  const wordParts = (e, text, { force = false } = {}) => {
    for (const tok of text.split(/[^A-Za-z0-9]+/)) {
      if (!tok) continue;
      const low = tok.toLowerCase();
      if (STOPWORDS.has(low)) continue;
      if (tok.length >= 3) claim(e, tok, { force });
      else if (tok.length === 2 && tok === tok.toUpperCase() && /[A-Z]/.test(tok)) claim(e, tok, { force });
    }
  };

  // Pass 1: id, slug and label forms for every locked entity.
  for (const e of entities) {
    const n = byId.get(e.id);
    const body = e.id.slice(e.id.indexOf('-') + 1);
    claim(e, e.id, { force: true });
    claim(e, body, { force: true });
    claim(e, body.replace(/-/g, ' '), { force: true });
    claim(e, body.replace(/-/g, '_'), { force: true });
    const label = e.label;
    if (label) {
      claim(e, label, { force: true });
      const noParen = label.replace(/\([^)]*\)/g, '').trim().replace(/\s+/g, ' ');
      claim(e, noParen, { force: true });
      claim(e, noParen.split(',')[0].trim(), { force: true });
      for (const p of label.matchAll(/\(([^)]*)\)/g)) claim(e, p[1], { force: true });
      // Whole whitespace-separated label tokens as written (e.g. a
      // dotted employer name) so they morph whole, not by first part.
      for (const tok of label.split(/\s+/)) {
        const t = tok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
        if (t && !STOPWORDS.has(t.toLowerCase()) && (t.length >= 3 || /\d/.test(t))) claim(e, t, { force: true });
      }
      wordParts(e, label, { force: true });
      wordParts(e, body, { force: true });
    }
  }

  // Pass 2 (person nodes only): name sequences harvested from the first
  // sentence of the node's own knowledge-page Summary.
  for (const e of entities) {
    if (e.kind !== 'person' || !e.path) continue;
    const pagePath = join(root, e.path);
    if (!existsSync(pagePath)) continue;
    const sentence = firstSentence(readFileSync(pagePath, 'utf8'));
    if (!sentence) continue;
    const ownWords = new Set(e.label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    for (const seq of nameSequences(sentence)) {
      const words = seq.text.split(/\s+/);
      if (words.every((w) => STOPWORDS.has(w.toLowerCase()))) continue;
      const leading = seq.index === 0;
      const before = sentence.slice(0, seq.index).toLowerCase();
      const namedIntro = /\b(name was|name is|known as)\s*$/.test(before);
      const sharesWord = words.some((w) => ownWords.has(w.toLowerCase()));
      if (!leading && !namedIntro && !sharesWord && !seq.nickname) continue;
      claim(e, seq.text);
      if (seq.nickname) {
        claim(e, seq.nickname);
        claim(e, seq.text.replace(new RegExp(`\\s+${esc(seq.nickname)}(?=\\s|$)`), ''));
        claim(e, seq.nickname, { force: false });
      }
      if (leading || namedIntro) wordParts(e, seq.text);
    }
  }

  return entities.map((e) => ({ ...e, variants: [...e.variants].sort((a, b) => b.length - a.length || cmp(a, b)) }));
}

// Compile the replacement passes. Returns { morphText, entities }.
export function buildMorph(root) {
  const entities = buildClassification(root);
  const ciMap = new Map(); // lowercase variant -> placeholder
  const csMap = new Map(); // exact variant -> placeholder
  for (const e of entities) {
    for (const v of e.variants) {
      if (v.length >= 4 || /\d/.test(v)) { if (!ciMap.has(v.toLowerCase())) ciMap.set(v.toLowerCase(), e.placeholder); }
      else if (!csMap.has(v)) csMap.set(v, e.placeholder);
    }
  }
  const makePass = (map, flags, keyOf) => {
    if (!map.size) return null;
    const alts = [...map.keys()].sort((a, b) => b.length - a.length || cmp(a, b)).map(esc).join('|');
    const re = new RegExp(`(?<![A-Za-z0-9])(?:${alts})(?![A-Za-z0-9])`, flags);
    return (text) => text.replace(re, (m) => map.get(keyOf(m)) ?? m);
  };
  const ciPass = makePass(ciMap, 'gi', (m) => m.toLowerCase());
  const csPass = makePass(csMap, 'g', (m) => m);
  const morphText = (text) => {
    if (typeof text !== 'string' || !text) return text;
    let out = text;
    if (ciPass) out = ciPass(out);
    if (csPass) out = csPass(out);
    return out;
  };
  return { morphText, entities };
}

// Recursively morph every string value in a parsed JSON value.
export function morphValue(value, morphText) {
  if (typeof value === 'string') return morphText(value);
  if (Array.isArray(value)) return value.map((v) => morphValue(v, morphText));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = morphValue(v, morphText);
    return out;
  }
  return value;
}

// Morph the plaintext payload files inside a published site tree.
// Returns [{ file, changed }] for the files that were present.
export function morphSiteTree(siteDir, root) {
  const { morphText, entities } = buildMorph(root);
  const results = [];
  for (const file of PAYLOAD_FILES) {
    const path = join(siteDir, file);
    if (!existsSync(path)) continue;
    const before = readFileSync(path, 'utf8');
    let after = before;
    if (file.endsWith('.jsonl')) {
      after = before.split('\n').map((line) => {
        if (!line.trim()) return line;
        return JSON.stringify(morphValue(JSON.parse(line), morphText));
      }).join('\n');
    } else if (file.endsWith('.json')) {
      const parsed = JSON.parse(before);
      const morphed = morphValue(parsed, morphText);
      // Value comparison, not bytes: a file with no locked content
      // keeps its original formatting and is never rewritten.
      if (JSON.stringify(morphed) !== JSON.stringify(parsed)) after = JSON.stringify(morphed, null, 2) + '\n';
    } else {
      after = morphText(before);
    }
    if (after !== before) writeFileSync(path, after);
    results.push({ file, changed: after !== before });
  }
  return { results, entities };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const siteDir = args.find((a) => !a.startsWith('--'));
  const rootIdx = args.indexOf('--root');
  const root = rootIdx !== -1 ? resolve(args[rootIdx + 1]) : resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const report = args.includes('--report');
  if (report || !siteDir) {
    const entities = buildClassification(root);
    console.log(`locked entities: ${entities.length} (reason: ${LOCKED_REASON})`);
    for (const e of entities) console.log(`${e.placeholder}  <-  ${e.id} [${e.kind}] variants=${e.variants.length}`);
    if (!siteDir) process.exit(0);
  }
  const { results } = morphSiteTree(siteDir, root);
  for (const r of results) console.log(`morph: ${r.file} ${r.changed ? 'CHANGED' : 'unchanged'}`);
}
