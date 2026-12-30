// emotional-weight — MASTER-PLAN Part 1 "Know Thyself", system 5 of 5 (KP5).
// Distinct emotional weights for deeply personal facts (core personal anchors).
// A SEPARATE AXIS from confidence (KP2): additive field, never overrides
// confidence. Research/compass: constitution article 4 locked decision #3
// (his words 2026-10-17: "Primary personal anchors carry distinct top-band weights.
// weight. Emotions never override confidence."). Mummy (1.0, irreplaceable)
// and primary-anchor (1.0, grounding) share the top band but are SEPARATE entries with
// distinct tiers/rationales — never lumped (constitution article 5).
// Design: spec kp5-emotional-weight-spec-v1.md (hidden_files), API-seat Sonnet
// stage-3 APPROVE-WITH-CHANGES (M1-M4 honored; M5 n/a — no mutation logic exists;
// A2/A3 adopted; A5 noted — deletion is his call = new registry version).
//
// INVARIANTS: (1) zero writes outside .brain/ + inbox/ew-annotations/; knowledge/
// is READ-ONLY and inbox/proposals/ (the merge-only queue) is never written —
// annotations are registry-verified, not fact proposals, so they stage in
// inbox/ew-annotations/ (KP5 cloud-fixes F4);
// (2) locked registry rows are immutable — the module exposes NO command that
// mutates them; any weight change = his call = a new registry version;
// (3) corrupt registry -> EMOTION_REGISTRY_CORRUPT, exit 2, zero writes;
// (4) deterministic: same fixture -> byte-identical annotations; (5) unknown
// person -> no annotation, never guessed; (6) nothing consumes the registry
// in this scene — rollback = delete .brain/emotional-weights.json.
//
// LOCAL-ONLY. Exit 0 ok, 1 usage, 2 refused/corrupt.
import { readFileSync, existsSync, mkdirSync, writeFileSync, renameSync, readdirSync } from 'node:fs';
import { join, relative, extname } from 'node:path';
import { createHash } from 'node:crypto';

export const EMOTIONAL_WEIGHT_VERSION = '1.0.0';
export const REGISTRY_FILE = '.brain/emotional-weights.json';
export const PROPOSALS_DIR = 'inbox/proposals'; // merge-only queue; legacy EW-F-*.md live here (read-only)
export const ANNOTATIONS_DIR = 'inbox/ew-annotations';
export const EXPECTED_SCHEMA_VERSION = 1;

export const EXIT_OK = 0;
export const EXIT_USAGE = 1;
export const EXIT_REFUSED = 2;

export const EMOTIONAL_WEIGHT_USAGE = `brain emotional-weight [--json|--assign|--report|--verify]

MASTER-PLAN Phase 1 "Know Thyself", system 5 of 5 (KP5): the brain's emotional
axis — distinct emotional weights for deeply personal facts (core personal anchors,\npapa). Separate axis from confidence (KP2); additive field, never overrides
confidence. $0, zero-dep, LOCAL-ONLY.

  --report   show the emotional-weight axis report (default)
  --seed     write the constitution-locked v1 registry (refuses if present)
  --assign   scan active knowledge/ fact lines, stage annotations in
             inbox/ew-annotations/ (idempotent; knowledge/ and inbox/proposals/
             are never written)
  --verify   assert registry integrity + full-body annotation consistency
  --json     machine-readable output`;

// ---------- registry ----------
// The ONLY seeded emotional weights — his constitution articles 4-5, 2026-10-19.
// All rows locked: immutable without his word (new registry version).
// A3: weights rounded to 3dp on write.
export const SEED_PEOPLE = {
  'person-mother': {
    display: 'Mummy (family-a Dixit)',
    weight: 1.0,
    tier: 'irreplaceable',
    locked: true,
    set_by: 'owner',
    set_at: '2026-10-19',
    rationale: "his words: 'wo mere liye sab kuch thi' — her place is hers alone, never lumped"
  },
  'person-primary-anchor': {
    display: 'Primary Anchor',
    weight: 1.0,
    tier: 'grounding',
    locked: true,
    set_by: 'owner',
    set_at: '2026-10-19',
    rationale: 'his love and sunshine, his steadiest grounding — apni apni jagah, apna apna weight'
  },
  'person-father': {
    display: 'Papa',
    weight: 0.9,
    tier: 'mission',
    locked: true,
    set_by: 'owner',
    set_at: '2026-10-19',
    rationale: 'saving for him is the most important goal'
  }
};
// M1/A1-adjacent: word boundaries mandatory on every variant. "family-a" in
// THIS brain always means his mother (constitution-pinned), never the actress.
export const MENTIONS = {
  'person-mother': [/\bmumm?(y|i)\b/i, /\bmother\b/i, /\bfamily-a\b/i],
  'person-primary-anchor': [/\\bprimary-anchor\\b/i],
  'person-father': [/\bpapa\b/i, /\bdad\b/i]
};
// NOTE 2026-10-19: /\bmother\b/ added after measuring the real corpus —
// "mother" (12 hits) dominates the written register while "mummy" (0 hits) is
// his spoken register. Same for /\bdad\b/ (29 hits) vs "papa" (0).
// Stable tie-break order when a fact mentions several seeded people: the
// chosen person_key is recorded so the tie is auditable.
export const TIE_BREAK_ORDER = ['person-mother', 'person-primary-anchor', 'person-father'];

export const REGISTRY_PEOPLE_KEYS = ['display', 'weight', 'tier', 'locked', 'set_by', 'set_at', 'rationale'];

export class EmotionalWeightError extends Error {
  constructor(code, reason) { super(reason); this.name = 'EmotionalWeightError'; this.code = code; }
}
const refuse = (code, reason) => { throw new EmotionalWeightError(code, reason); };

const nowDate = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const iso = (d) => d.toISOString();
const round3 = (n) => Math.round(n * 1000) / 1000;
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

// Canonical seed digest — verify() pins locked rows against it.
export function seedDigest() {
  const canon = JSON.stringify({ version: EXPECTED_SCHEMA_VERSION, axis: 'emotion', people: SEED_PEOPLE });
  return sha256(canon);
}

export function buildSeedRegistry() {
  const people = {};
  for (const [k, v] of Object.entries(SEED_PEOPLE)) people[k] = { ...v, weight: round3(v.weight) };
  return {
    version: EXPECTED_SCHEMA_VERSION,
    axis: 'emotion',
    updated_at: iso(nowDate()),
    people
  };
}

// ---------- validation ----------
// validateRegistry(r) -> {ok:true} | {ok:false, error}. Strict: unknown keys refused,
// weight bound [0,1], locked rows must equal the seed byte-for-byte.
export function validateRegistry(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, error: 'not an object' };
  if (r.version !== EXPECTED_SCHEMA_VERSION) return { ok: false, error: `schema version ${r.version} != ${EXPECTED_SCHEMA_VERSION}` };
  if (r.axis !== 'emotion') return { ok: false, error: `axis ${r.axis} != emotion` };
  if (!r.people || typeof r.people !== 'object' || Array.isArray(r.people)) return { ok: false, error: 'missing people map' };
  const seed = SEED_PEOPLE;
  for (const key of Object.keys(r.people)) {
    const row = r.people[key];
    const srow = Object.hasOwn(seed, key) ? seed[key] : null;
    if (!srow) return { ok: false, error: `unseeded person ${key} — the tool never guesses people` };
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { ok: false, error: `row ${key} is not an object` };
    for (const k of Object.keys(row)) {
      if (!REGISTRY_PEOPLE_KEYS.includes(k)) return { ok: false, error: `unknown key ${k} on ${key}` };
    }
    for (const k of REGISTRY_PEOPLE_KEYS) {
      if (!(k in row)) return { ok: false, error: `missing key ${k} on ${key}` };
    }
    if (typeof row.weight !== 'number' || Number.isNaN(row.weight) || row.weight < 0 || row.weight > 1) {
      return { ok: false, error: `weight out of [0,1] on ${key}` };
    }
    if (row.locked !== true) return { ok: false, error: `${key} locked must be true` };
    // M2: locked rows are immutable — any deviation from the seed refuses.
    for (const k of REGISTRY_PEOPLE_KEYS) {
      const want = k === 'weight' ? round3(srow[k]) : srow[k];
      if (JSON.stringify(row[k]) !== JSON.stringify(want)) {
        return { ok: false, error: `locked row ${key} mutated at ${k} — his word required` };
      }
    }
  }
  // F7: key set must EQUAL the locked seed set — a deleted locked row is refused.
  for (const key of Object.keys(seed)) {
    if (!Object.hasOwn(r.people, key)) return { ok: false, error: `locked row ${key} missing — his word required` };
  }
  return { ok: true };
}

export function loadRegistry(root) {
  const p = join(root, REGISTRY_FILE);
  if (!existsSync(p)) refuse('EMOTION_REGISTRY_CORRUPT', `registry missing: ${REGISTRY_FILE}`);
  let raw;
  try { raw = readFileSync(p, 'utf8'); } catch (e) { refuse('EMOTION_REGISTRY_CORRUPT', `registry unreadable: ${e.message}`); }
  let r;
  try { r = JSON.parse(raw); } catch (e) { refuse('EMOTION_REGISTRY_CORRUPT', `registry not JSON: ${e.message}`); }
  const v = validateRegistry(r);
  if (!v.ok) refuse('EMOTION_REGISTRY_CORRUPT', v.error);
  return r;
}

export function saveRegistry(root, registry) {
  const v = validateRegistry(registry);
  if (!v.ok) refuse('EMOTION_REGISTRY_CORRUPT', `refusing to save invalid registry: ${v.error}`);
  const p = join(root, REGISTRY_FILE);
  mkdirSync(join(root, '.brain'), { recursive: true });
  const body = JSON.stringify(registry, null, 2) + '\n';
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, body);
  renameSync(tmp, p);
  return p;
}

// ---------- mention matching ----------
// matchPerson(text, people) -> {person_key, emotional_weight, tier, mention} | null.
// M1: word-boundary regexes only — "dad" does not match "Baghdad"/"dada",
// "papa" does not match "papaya", "mummy" does not match "yummy mummy".
// F7: weight/tier come from the LOADED registry's people (default: the seed,
// bootstrap only); the seed remains the lock-pinning reference in validateRegistry.
export function matchPerson(text, people = SEED_PEOPLE) {
  let best = null;
  for (const key of TIE_BREAK_ORDER) {
    const row = people[key];
    if (!row) continue;
    for (const re of MENTIONS[key]) {
      const m = text.match(re);
      if (m) {
        if (!best || row.weight > best.emotional_weight) {
          best = { person_key: key, emotional_weight: round3(row.weight), tier: row.tier, mention: m[0] };
        }
        break;
      }
    }
  }
  return best;
}

// ---------- fact scanning ----------
// readFactLine(line) -> {fact_id, status, text} | null.
// DELIBERATE NARROW RE-IMPLEMENTATION (id + status + text only) of the fact.v1
// line reader — NOT the full brain.mjs parser (no validation of dates/src/conf/
// key/ev). brain.mjs is never imported: it executes the CLI on import.
// Anchor `[F-NNNN] `, reject the spec-v3 `YYYY-MM-DD active|superseded-by:`
// shape, split on the FIRST and LAST `|` (two distinct delimiters required),
// read `status:` from the prefix tokens only.
const FACT_ANCHOR_RE = /^\[F-(\d{4,})\] (.*)$/;
const SPEC_V3_RE = /^\d{4}-\d{2}-\d{2} (active|superseded-by:)/;
export function readFactLine(line) {
  const m = FACT_ANCHOR_RE.exec(line);
  if (!m) return null;
  const rest = m[2];
  if (SPEC_V3_RE.test(rest)) return null;
  const p1 = rest.indexOf('|');
  const p2 = rest.lastIndexOf('|');
  if (p1 < 0 || p2 === p1) return null;
  const tok = rest.slice(0, p1).split(/\s+/).find((t) => t.startsWith('status:'));
  if (!tok || tok.length === 'status:'.length) return null;
  return { fact_id: `F-${m[1]}`, status: tok.slice('status:'.length), text: rest.slice(p1 + 1, p2).trim() };
}

// scanFacts(root) -> {facts:[{fact_id,file,text}], skips:{superseded,contested,malformed}}.
// Walks knowledge/**/*.md; admits a line only when readFactLine parses it AND
// status is exactly 'active' (F1/M12). Mention matching later sees ONLY the
// text segment (F2). Stable (file, fact_id) order.
export function scanFacts(root) {
  const kdir = join(root, 'knowledge');
  if (!existsSync(kdir)) refuse('EMOTION_INPUT_CORRUPT', 'knowledge/ missing');
  const facts = [];
  const skips = { superseded: 0, contested: 0, malformed: 0 };
  const walkFiles = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walkFiles(p);
      else if (e.isFile() && extname(p) === '.md') {
        for (const raw of readFileSync(p, 'utf8').split('\n')) {
          const line = raw.replace(/\r$/, '');
          if (!/^\[F-\d{4,}\]/.test(line)) continue;
          const f = readFactLine(line);
          if (!f) skips.malformed++;
          else if (f.status === 'active') facts.push({ fact_id: f.fact_id, file: relative(root, p), text: f.text });
          else if (f.status === 'superseded') skips.superseded++;
          else skips.contested++;
        }
      }
    }
  };
  walkFiles(kdir);
  facts.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.fact_id < b.fact_id ? -1 : a.fact_id > b.fact_id ? 1 : 0));
  return { facts, skips };
}
const skipTotal = (s) => s.superseded + s.contested + s.malformed;

// ---------- annotations ----------
// buildProposals(facts, people) -> rows. proposal_id = EW-<fact_id> (idempotent).
// kind 'emotional-weight-annotation' is ADDITIVE metadata — never a confidence
// override. Rows stage in inbox/ew-annotations/ (NOT the merge queue); knowledge/
// untouched. First row per fact_id wins so file names stay unique.
export function buildProposals(facts, people = SEED_PEOPLE) {
  const rows = [];
  const seen = new Set();
  for (const f of facts) {
    if (seen.has(f.fact_id)) continue;
    const hit = matchPerson(f.text, people);
    if (!hit) continue; // unknown person -> no annotation, never guessed
    seen.add(f.fact_id);
    rows.push({
      proposal_id: `EW-${f.fact_id}`,
      kind: 'emotional-weight-annotation',
      fact_id: f.fact_id,
      person_key: hit.person_key,
      emotional_weight: hit.emotional_weight,
      tier: hit.tier,
      basis: { mention: hit.mention, file: f.file },
      status: 'proposed',
      proposed_by: 'emotional-weight'
    });
  }
  return rows;
}

const annotationName = (row) => `${row.fact_id}.md`;

// Pure deterministic template: no timestamps, no randomness, no credential shapes.
export function renderProposal(row) {
  return `---
proposal_id: ${row.proposal_id}
kind: ${row.kind}
fact_id: ${row.fact_id}
person_key: ${row.person_key}
emotional_weight: ${row.emotional_weight}
tier: ${row.tier}
status: ${row.status}
proposed_by: ${row.proposed_by}
---

# Emotional-weight annotation for ${row.fact_id}

Additive annotation only — this proposal never touches confidence.
Emotional weight is a separate axis (constitution article 4 #3).

- person: ${row.person_key} (${row.tier})
- emotional_weight: ${row.emotional_weight}
- basis: mention "${row.basis.mention}" in ${row.basis.file}
`;
}

// seed(root) -> {seeded, path, seed_digest}. Writes the constitution-locked
// v1 registry iff absent; an existing registry is never overwritten.
export function seed(root) {
  const p = join(root, REGISTRY_FILE);
  if (existsSync(p)) refuse('EMOTION_ALREADY_SEEDED', `${REGISTRY_FILE} exists — locked rows are immutable`);
  const reg = buildSeedRegistry();
  saveRegistry(root, reg);
  return { seeded: true, path: relative(root, p), seed_digest: seedDigest(), people: Object.keys(reg.people) };
}

// assign() -> {assigned, skipped_existing, stale, fact_lines_scanned, annotations_total, skips}.
// Writes ONLY inbox/ew-annotations/<F-NNNN>.md. Idempotent: identical content is
// skipped; differing content is counted stale and left untouched (fail-closed).
export function assign(root) {
  const registry = loadRegistry(root); // fail-closed first
  const { facts, skips } = scanFacts(root);
  const rows = buildProposals(facts, registry.people);
  const dir = join(root, ANNOTATIONS_DIR);
  if (rows.length) mkdirSync(dir, { recursive: true });
  let assigned = 0, skipped = 0, stale = 0;
  for (const row of rows) {
    const p = join(dir, annotationName(row));
    const body = renderProposal(row);
    if (!existsSync(p)) {
      const tmp = `${p}.${process.pid}.tmp`;
      writeFileSync(tmp, body);
      renameSync(tmp, p);
      assigned++;
    } else if (readFileSync(p, 'utf8') === body) skipped++;
    else stale++; // differing content: never overwrite
  }
  return {
    assigned, skipped_existing: skipped, stale,
    fact_lines_scanned: facts.length + skipTotal(skips),
    annotations_total: rows.length,
    skips
  };
}

// verify() -> report. Refuses on registry corruption. Full-body byte compare of
// renderProposal(row) vs each staged annotation (F8); staged files with no
// expected row (incl. superseded-fact annotations, A3) are orphans. Legacy
// EW-F-*.md in inbox/proposals/ are counted only (A1). Absent dir tolerated (A4).
export function verify(root) {
  const registry = loadRegistry(root);
  const { facts, skips } = scanFacts(root);
  const rows = buildProposals(facts, registry.people);
  const dir = join(root, ANNOTATIONS_DIR);
  const staged = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).sort()
    : [];
  const expected = new Set(rows.map(annotationName));
  const drifts = [];
  let present = 0;
  for (const row of rows) {
    const name = annotationName(row);
    if (!staged.includes(name)) continue; // not yet assigned — not a drift
    present++;
    const want = renderProposal(row);
    const found = readFileSync(join(dir, name), 'utf8');
    if (found !== want) drifts.push({ file: name, expected: want, found });
  }
  const orphans = staged.filter((n) => !expected.has(n));
  const pdir = join(root, PROPOSALS_DIR);
  const legacy = existsSync(pdir) ? readdirSync(pdir).filter((n) => /^EW-F-.*\.md$/.test(n)).length : 0;
  return {
    registry_ok: true,
    schema_version: registry.version,
    seed_digest: seedDigest(),
    people: Object.keys(registry.people),
    fact_lines_scanned: facts.length + skipTotal(skips),
    annotations_expected: rows.length,
    annotations_present: present,
    legacy_proposals: legacy,
    orphans,
    drifts,
    clean: drifts.length === 0 && orphans.length === 0
  };
}

// report(root): absent registry -> advisory (registry_status 'missing', seed
// weights for counts); corrupt registry -> loadRegistry throws (F5, fail-closed).
export function report(root) {
  const registry_present = existsSync(join(root, REGISTRY_FILE));
  const registry = registry_present ? loadRegistry(root) : null;
  const { facts, skips } = scanFacts(root);
  const rows = buildProposals(facts, registry ? registry.people : SEED_PEOPLE);
  const scanned = facts.length + skipTotal(skips);
  const per_person = {};
  for (const r of rows) {
    per_person[r.person_key] = per_person[r.person_key] || { count: 0, weight: r.emotional_weight, tier: r.tier };
    per_person[r.person_key].count++;
  }
  return {
    registry_present,
    registry_status: registry_present ? 'ok' : 'missing',
    seed_digest: seedDigest(),
    people: registry ? Object.entries(registry.people).map(([k, v]) => ({
      person_key: k, display: v.display, weight: v.weight, tier: v.tier, locked: v.locked
    })) : [],
    fact_lines_scanned: scanned,
    facts_annotated: rows.length,
    coverage: scanned ? rows.length / scanned : 0,
    per_person,
    skips,
    note: 'emotional_weight is a separate axis from confidence; it never overrides confidence (constitution article 4 #3)'
  };
}

// ---------- CLI ----------
export function parseArgs(argv) {
  const a = { json: false, seed: false, assign: false, report: false, verify: false };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--seed') a.seed = true;
    else if (t === '--assign') a.assign = true;
    else if (t === '--report') a.report = true;
    else if (t === '--verify') a.verify = true;
    else if (t === '--help' || t === '-h') { a.help = true; }
    else throw new EmotionalWeightError('USAGE', `unknown flag ${t}`);
  }
  const modes = [a.seed, a.assign, a.report, a.verify].filter(Boolean).length;
  if (modes > 1) throw new EmotionalWeightError('USAGE', 'one of --seed/--assign/--report/--verify');
  if (modes === 0) a.report = true;
  return a;
}

export function renderJson(v) { return JSON.stringify(v, null, 2); }

export function renderText(v, args) {
  if (args.seed) return `emotional-weight seed: registry written to ${v.path} (${v.people.join(', ')}), digest ${v.seed_digest.slice(0, 12)}...`;
  if (args.assign) return `emotional-weight assign: scanned ${v.fact_lines_scanned} fact lines, assigned ${v.assigned} new annotations in ${ANNOTATIONS_DIR}/, skipped ${v.skipped_existing} existing, stale ${v.stale}`;
  if (args.verify) {
    const d = (v.drifts.length ? `\nDRIFTS:\n${v.drifts.map((x) => `  ${x.file}: staged content differs from expected`).join('\n')}` : '')
      + (v.orphans.length ? `\nORPHANS:\n${v.orphans.map((x) => `  ${x}`).join('\n')}` : '');
    return `emotional-weight verify: registry v${v.schema_version} ok, seed ${v.seed_digest.slice(0, 12)}..., ${v.annotations_expected} annotations expected, ${v.annotations_present} present, ${v.legacy_proposals} legacy, ${v.clean ? 'CLEAN' : 'DRIFT DETECTED'}${d}`;
  }
  const lines = v.people.map((p) => `  ${p.person_key}: ${p.display} — weight ${p.weight} (${p.tier}, locked)`);
  const pp = Object.entries(v.per_person).map(([k, x]) => `  ${k}: ${x.count} facts @ ${x.weight}`).join('\n');
  return `emotional-weight axis (registry ${v.registry_present ? 'present' : 'MISSING'}, seed ${v.seed_digest.slice(0, 12)}...)
${lines.join('\n')}
coverage: ${v.facts_annotated}/${v.fact_lines_scanned} fact lines (${(v.coverage * 100).toFixed(1)}%); skipped superseded ${v.skips.superseded}, contested ${v.skips.contested}, malformed ${v.skips.malformed}
${pp}
note: ${v.note}`;
}

export function runEmotionalWeight(root, args) {
  if (args.seed) return seed(root);
  if (args.assign) return assign(root);
  if (args.verify) return verify(root);
  return report(root);
}
