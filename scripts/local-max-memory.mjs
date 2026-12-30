#!/usr/bin/env node
// local-max-memory.mjs — LM-2: memory graft for Local Max.
// LOCAL-ONLY — VM-local memory packaging. Builds a versioned, checksummed,
// freshness-enforced read mirror of the canonical brain memory
// (~/MEMORY.md, ~/memory/*.md, people/, groups/, journal/) under
// <root>/local-max/memory/v1/, which the box-side Local Max (LM-3 runtime)
// reads from. VM builds it; the box is the durable home; the repo copy is
// git-tracked.
//
// SINGLE-WRITER DISCIPLINE (packet law): datacenter-Max is the SOLE writer of
// canonical memory. Local Max NEVER writes canonical files directly — its
// write channel is proposal-staging into inbox/proposals/ (the 7B convention),
// merged only through the E2 validation gate. ownership.json declares this;
// verifyMemory cross-references LM-1's identity manifest to prevent a
// corrupted local bundle masquerading as the canonical writer.
//
// NOTICE: this never writes knowledge/, inbox/, or portal/ (except staging
// nothing itself — the script only builds/verifies its own bundle dir, and the
// mergeProposal() helper appends to the canonical write-proof LEDGER ONLY).
// All destinations are guarded: any path escaping local-max/memory/ throws
// before any write. The build is fail-closed: any secret-scan hit aborts.
//
// Review: API-seat Sonnet stage 3 (APPROVE-WITH-CHANGES, all 5 mandatory
// applied: #1 stale mirror refuses reads (plus degraded-mode rec), #2 full
// write-path proof incl. gate fidelity, #3 excluded_paths declared in
// manifest, #4 secret-scan calibrated on the real corpus with a documented
// prose exemption, #5 identity-manifest cross-reference; recommendations
// #6 collision-detection hashes on proposals and #7 degraded 24–72h zone
// adopted).
import {
  readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, appendFileSync,
} from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  SECRET_PATTERNS, ENTROPY_MIN_LEN, ENTROPY_THRESHOLD, shannonEntropy,
} from './local-max-identity.mjs';

export const MEMORY_VERSION = 'v1';
export const MANIFEST_FORMAT_VERSION = '1.0.0';
export const MANIFEST_FILE = 'mirror-manifest.json';
export const OWNERSHIP_FILE = 'ownership.json';
export const CONVENTION_FILE = 'WRITE-CONVENTION.md';
export const CANONICAL_WRITER = 'datacenter-max';
export const LOCAL_MAX_ROLE = 'proposal-writer';
export const PROPOSAL_DIR = 'inbox/proposals/';
// Review #1 + rec #7: 24h = fresh; 24–72h = degraded (read-only + warning);
// >72h = refuse_reads. Verify fails freshness past 24h (review #1).
export const FRESH_HOURS = 24;
export const DEGRADED_HOURS = 72;
// Review #3: excluded paths are declared, not prose.
export const EXCLUDED_PATHS = ['memory/bank/', 'memory/index/'];
export const EXCLUSION_REASON = 'derived-rebuild-on-vm';
// The single canonical write target local Max may propose to in v1.
export const WRITE_PROOF_LEDGER = 'memory/max/local-max-writeproof.jsonl';
export const APPROVAL_TOKEN_BYTES = 16;

export function sha256Hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

export function defaultRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..');
}

export function defaultHome() {
  return process.env.HOME || homedir();
}

// Review #4: hard path-escape guard — every bundle destination is resolved
// and must sit under <root>/local-max/memory/ before ANY fs operation.
export function guardDest(root, ...parts) {
  const base = resolve(root, 'local-max', 'memory');
  const dest = resolve(base, ...parts);
  if (dest !== base && !dest.startsWith(base + '/')) {
    throw new Error(`SECURITY: path escape attempt: ${dest}`);
  }
  return dest;
}

// Guard for canonical targets: resolves under $HOME and must sit inside
// $HOME/memory/ (never elsewhere on the VM).
export function guardCanonical(home, rel) {
  const base = resolve(home, 'memory');
  const dest = resolve(home, rel);
  if (dest !== base && !dest.startsWith(base + '/')) {
    throw new Error(`SECURITY: canonical target outside memory/: ${rel}`);
  }
  return dest;
}

export function collectMirrorFiles(home) {
  // Walk the canonical memory tree; skip EXCLUDED_PATHS (review #3).
  const files = [];
  const push = (rel) => {
    const p = join(home, rel);
    if (!existsSync(p)) return;
    const text = readFileSync(p, 'utf8');
    files.push({ rel, text, size: Buffer.byteLength(text, 'utf8'), sha256: sha256Hex(text) });
  };
  push('MEMORY.md');
  const memDir = join(home, 'memory');
  if (existsSync(memDir)) {
    for (const e of readdirSync(memDir, { withFileTypes: true })) {
      if (!e.isFile() || !/^\d{4}-\d{2}-\d{2}\.md$/.test(e.name)) continue;
      push(`memory/${e.name}`);
    }
  }
  const walk = (dirRel) => {
    const dir = join(home, dirRel);
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const rel = `${dirRel}/${e.name}`;
      if (e.isDirectory()) {
        if (EXCLUDED_PATHS.includes(rel + '/') || EXCLUDED_PATHS.includes(rel)) continue;
        walk(rel);
      } else if (e.isFile()) {
        if (!/\.(md|json|jsonl|yaml|txt)$/.test(rel)) continue;
        push(rel);
      }
    }
  };
  walk('memory/people');
  walk('memory/groups');
  walk('memory/max/journal');
  // The write-proof ledger is part of the mirror when it exists (review #2:
  // re-mirror must carry merged content).
  if (existsSync(join(home, WRITE_PROOF_LEDGER))) push(WRITE_PROOF_LEDGER);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

// Review #4: known-safe contexts masked BEFORE scanning (calibration-
// documented, 2026-10-19, real corpus):
// - avcand_<base64> avatar candidate IDs (memory/2026-09-30.md)
// - SHA256:<base64> SSH host-key fingerprints — public, not secrets
//   (memory/2026-10-13.md)
// - "no password" / "has no saved <x> password" / "*-password-screen" prose
//   negations about vault/browser state (memory/2026-10-04.md)
const MASK_REPLACEMENTS = [
  [/avcand_[A-Za-z0-9+/=]{20,}/g, 'AVCAND_ID'],
  [/SHA256:[A-Za-z0-9+/=]{20,}/g, 'SSH_FINGERPRINT'],
  [/no password/gi, 'NOPW'],
  [/no saved \S+ password/gi, 'NOPW_SAVED'],
  [/password-screen/gi, 'PW_SCREEN'],
  // 2026-10-22 calibration #6: Google Docs/Drive/Sheets/Slides URL IDs are
  // long high-entropy tokens (docs.google.com/document/d/<id>) — public
  // share identifiers, not credentials. Masked before the entropy check.
  [/(docs|drive|sheets|slides)\.google\.com\/[^\s)"']+/g, 'GOOGLE_URL_ID'],
  // 2026-11-23 calibration #7: Figma file keys in figma.com/design/<key>/...
  // URLs are the same class — the key is the file's public share identifier
  // (it sits in the share URL itself), not a credential. Masked before the
  // entropy check. Owner approved 2026-11-23 ("Figma key allowed hai").
  [/figma\.com\/[^\s)"']+/g, 'FIGMA_URL_ID'],
];
export function maskKnownSafe(text) {
  let t = String(text);
  for (const [re, rep] of MASK_REPLACEMENTS) t = t.replace(re, rep);
  return t;
}

// Review #4: memory is prose-heavy, so the LM-1 password-assign pattern
// false-positives on ordinary prose ("password: he pasted the machine
// password..."). Exemption: a bare lowercase word (prose) is not a credential.
// Calibration (2026-10-19): scanned the FULL real corpus (~4.9MB, 100+ files)
// = 5 false positives (3 avcand IDs, 1 SSH fingerprint, 1 email+prose-password),
// 0 true hits; all 5 exempted/documented.
// - avcand_<base64> avatar candidate IDs, SHA256:<base64> SSH host-key
//   fingerprints, and documented prose negations (no password / has no saved
//   <x> password / *-password-screen), per MASK_REPLACEMENTS above.
export function scanMemoryForSecrets(files) {
  const raw = [];
  for (const f of files) {
    const name = f.name ?? f.rel ?? 'unknown';
    const text = maskKnownSafe(f.text);
    for (const { name: pname, re } of SECRET_PATTERNS) {
      if (pname === 'email-password') {
        // Tightened for prose corpora: the email must be followed (<=80 chars)
        // by a credential-shaped password (assignment or quoted value), not a
        // bare noun ("submit the Google password via the secure capture").
        const emailRe = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi;
        let em;
        while ((em = emailRe.exec(text))) {
          const window = text.slice(em.index + em[0].length, em.index + em[0].length + 80);
          const pw = window.search(/password/i);
          if (pw < 0) continue;
          const after = window.slice(pw + 8, pw + 8 + 12);
          if (/^\s*[:=]/.test(after) || /^\s+["']/.test(after)) {
            raw.push({ file: name, pattern: pname, match: em[0] });
          }
        }
        continue;
      }
      const m = text.match(re);
      if (m) raw.push({ file: name, pattern: pname, match: m[0] });
    }
    const tokenRe = /[A-Za-z0-9+/=]{40,}/g;
    for (const m of text.matchAll(tokenRe)) {
      const tok = m[0];
      if (tok.length >= ENTROPY_MIN_LEN && shannonEntropy(tok) > ENTROPY_THRESHOLD) {
        raw.push({ file: name, pattern: 'high-entropy-token', match: tok });
      }
    }
  }
  const hits = [];
  const exemptions = [];
  for (const hit of raw) {
    if (hit.pattern === 'password-assign') {
      const val = hit.match.replace(/^password\s*[:=]\s*/i, '').trim().split(/\s/)[0] || '';
      if (/^[a-z]{1,12}$/.test(val)) {
        exemptions.push({ ...hit, match: hit.match.slice(0, 24) + '…', reason: 'prose-word-exemption' });
        continue;
      }
      // Calibration (2026-11-15): a log line reporting an HTTP status code
      // next to the word password ("wrong password = 401 not 429",
      // memory/2026-11-13.md) is not a credential assignment. Exempt only a
      // bare 3-digit HTTP status code (100-599), ignoring trailing prose
      // punctuation (the failure logs quote the match as `password = 401…`).
      // Any real assigned secret (mixed/longer value) still hits.
      const core = val.replace(/[^A-Za-z0-9]+$/, '');
      if (/^\d{3}$/.test(core) && Number(core) >= 100 && Number(core) <= 599) {
        exemptions.push({ ...hit, match: hit.match.slice(0, 24) + '…', reason: 'http-status-code-exemption' });
        continue;
      }
    }
    hits.push({ ...hit, match: hit.match.slice(0, 24) + '…' });
  }
  return { hits, exemptions };
}

export function bundleProof({ version, writer, role, fileHashes }) {
  const sorted = [...fileHashes].sort((a, b) => a.rel.localeCompare(b.rel));
  return sha256Hex(JSON.stringify({ version, writer, role, files: sorted }));
}

export function writeConventionMd() {
  return `# Local Max write convention (LM-2)

Single-writer discipline: datacenter-Max is the SOLE writer of canonical
memory (~/MEMORY.md, ~/memory/**). Local Max NEVER writes canonical files
directly. Its write channel is proposal-staging: stage a signed proposal in
the box repo's \`inbox/proposals/\`, then datacenter-Max reads it byte-identical
and merges it through the E2 validation gate. Unvalidated items wait; no merge
without an approval token.

Proposal format (review #6 — collision detection):

\`\`\`markdown
---
approval_token: <issued by datacenter-Max, per-session>
based_on_mirror: <bundle_sha256 of the mirror this proposal was written against>
target_file: memory/max/local-max-writeproof.jsonl
target_section_hash: append
---
<the fact to record, one claim>
\`\`\`

Gate checks (deterministic, in gateCheck()): token valid; based_on_mirror ==
current bundle_sha256 (stale base is rejected with "stale base; re-mirror and
resubmit"); target_file is the v1-supported ledger; target_section_hash is
'append' (v1 supports append-only); body non-empty and secret-clean. Rejected
proposals REMAIN staged in inbox/proposals/ — rejection is read-only on the
staging area. Accepted proposals append one JSONL line to the canonical
write-proof ledger; the next --build carries the merged content into the
mirror, closing the loop (review #2).

Freshness: a mirror older than ${FRESH_HOURS}h is stale and MUST NOT be read
silently. 24–72h = degraded read-only mode (warning emitted). >72h = refuse
reads entirely (review #1). Local Max must re-run \`brain local-max-memory
--build\` (or wait for the next driver run) to get a fresh mirror.
`;
}

export function buildMemory({ root, home } = {}) {
  const r = root || defaultRoot();
  const h = home || defaultHome();
  const destDir = guardDest(r, MEMORY_VERSION);

  // Build in memory first; the secret scan gates ALL writes (fail-closed).
  const files = collectMirrorFiles(h);
  if (files.length === 0) throw new Error('no mirror sources found — refusing to ship an empty mind');
  const { hits } = scanMemoryForSecrets(files);
  if (hits.length > 0) {
    throw new Error(`SECURITY: secret scan hit ${hits.length}x — refusing to write bundle: ${JSON.stringify(hits[0])}`);
  }

  mkdirSync(destDir, { recursive: true });
  for (const f of files) {
    const dest = guardDest(r, MEMORY_VERSION, f.rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, f.text);
  }
  const conventionDest = guardDest(r, MEMORY_VERSION, CONVENTION_FILE);
  writeFileSync(conventionDest, writeConventionMd());

  const builtAt = new Date().toISOString();
  const manifest = {
    format_version: MANIFEST_FORMAT_VERSION,
    version: MEMORY_VERSION,
    kind: 'memory-mirror',
    built_at: builtAt,
    source_host: h,
    fresh_hours: FRESH_HOURS,
    degraded_hours: DEGRADED_HOURS,
    stale_behavior: 'refuse_reads',
    excluded_paths: EXCLUDED_PATHS,
    exclusion_reason: EXCLUSION_REASON,
    files: files.map((f) => ({ rel: f.rel, sha256: f.sha256, size: f.size })),
    bundle_sha256: bundleProof({
      version: MEMORY_VERSION,
      writer: CANONICAL_WRITER,
      role: LOCAL_MAX_ROLE,
      fileHashes: files.map((f) => ({ rel: f.rel, sha256: f.sha256 })),
    }),
    writer: CANONICAL_WRITER,
    local_max_role: LOCAL_MAX_ROLE,
  };
  writeFileSync(guardDest(r, MEMORY_VERSION, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');

  const ownership = {
    format_version: MANIFEST_FORMAT_VERSION,
    writer: CANONICAL_WRITER,
    local_max_role: LOCAL_MAX_ROLE,
    proposal_dir: PROPOSAL_DIR,
    stale_behavior: 'refuse_reads',
    degraded_mode: {
      allow_read_only_if_stale_under_hours: DEGRADED_HOURS,
      emit_warning: 'USING STALE MIRROR (built {age}h ago). Proposals may conflict.',
    },
    // Review #5: cross-reference LM-1's identity manifest — body must never
    // equal the writer. A local bundle claiming body=datacenter-max is corrupt.
    // Path is relative to the bundle dir (local-max/memory/v1/).
    local_identity_manifest: '../../identity/v1/identity-manifest.json',
    identity_constraint: 'body=local-max ONLY; if body=datacenter-max REJECT all writes',
    paths: files.map((f) => f.rel),
    target_ledger: WRITE_PROOF_LEDGER,
  };
  writeFileSync(guardDest(r, MEMORY_VERSION, OWNERSHIP_FILE), JSON.stringify(ownership, null, 2) + '\n');

  return { destDir, manifest, ownership, fileCount: files.length };
}

export function readManifest({ root } = {}) {
  const r = root || defaultRoot();
  return JSON.parse(readFileSync(guardDest(r, MEMORY_VERSION, MANIFEST_FILE), 'utf8'));
}

export function mirrorAgeHours(manifest, nowMs = Date.now()) {
  return (nowMs - Date.parse(manifest.built_at)) / 36e5;
}

// Review #1: freshness-enforced read. Local Max (LM-3) must read the mirror
// through this, never raw file reads: stale mirrors are inert, not silently
// wrong. >DEGRADED_HOURS refuses; FRESH–DEGRADED warns.
export function readMirror({ root, rel, nowMs = Date.now() } = {}) {
  const manifest = readManifest({ root });
  const age = mirrorAgeHours(manifest, nowMs);
  if (age > DEGRADED_HOURS) {
    throw new Error(`STALE MIRROR: built ${age.toFixed(1)}h ago (> ${DEGRADED_HOURS}h). Re-run: brain local-max-memory --build`);
  }
  if (age > FRESH_HOURS) {
    process.stderr.write(`WARNING: using DEGRADED mirror (built ${age.toFixed(1)}h ago). Proposals may conflict.\n`);
  }
  const relClean = String(rel).replace(/^[/\\]+/, '');
  const p = guardDest(root || defaultRoot(), MEMORY_VERSION, relClean);
  return readFileSync(p, 'utf8');
}

export function parseProposal(text) {
  const m = String(text).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!m) return { fields: {}, body: '', error: 'missing YAML frontmatter --- block' };
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-z_]+):\s*(.+?)\s*$/);
    if (kv) fields[kv[1]] = kv[2];
  }
  return { fields, body: m[2].trim() };
}

// Review #2: the E2 gate in code. Deterministic; read-only on staging.
// Rejection leaves the proposal staged (never merges, never deletes).
// Production validation (his judgment) happens before this mechanical check:
// a proposal only reaches the gate with a real approval token datacenter-Max
// issued for it.
export function gateCheck({ root, home, proposalText, expectedToken, nowMs = Date.now() }) {
  const r = root || defaultRoot();
  const reasons = [];
  const reject = (why) => { reasons.push(why); return { decision: 'reject', reasons }; };
  const { fields, body, error } = parseProposal(proposalText);
  if (error) return reject(`frontmatter: ${error}`);
  for (const k of ['approval_token', 'based_on_mirror', 'target_file', 'target_section_hash']) {
    if (!fields[k]) return reject(`frontmatter: missing required field "${k}"`);
  }
  if (!expectedToken || fields.approval_token !== expectedToken) {
    return reject('approval token invalid or missing — no merge without approval token');
  }
  const manifest = readManifest({ root: r });
  if (mirrorAgeHours(manifest, nowMs) > FRESH_HOURS) {
    return reject('stale base: mirror is stale — re-mirror and resubmit');
  }
  if (fields.based_on_mirror !== manifest.bundle_sha256) {
    return reject('stale base: based_on_mirror != current bundle_sha256 — re-mirror and resubmit');
  }
  if (fields.target_file !== WRITE_PROOF_LEDGER) {
    return reject(`target_file "${fields.target_file}" not supported in v1 (only ${WRITE_PROOF_LEDGER})`);
  }
  if (fields.target_section_hash !== 'append') {
    return reject('target_section_hash must be "append" in v1 (append-only ledger)');
  }
  if (!body) return reject('empty body — nothing to merge');
  const { hits } = scanMemoryForSecrets([{ name: 'proposal.md', text: proposalText }]);
  if (hits.length > 0) return reject(`secret scan hit: ${hits[0].pattern} — proposal refused`);
  return { decision: 'accept', reasons: ['gate passed: token valid, base fresh, target+section supported, body non-empty, secret-clean'] };
}

export function issueApprovalToken() {
  const bytes = [];
  for (let i = 0; i < APPROVAL_TOKEN_BYTES; i++) {
    bytes.push(Math.floor(Math.random() * 256));
  }
  return 'lm2-' + Buffer.from(bytes).toString('hex');
}

// Merge an accepted proposal into the canonical write-proof ledger.
// Append-only; NEVER deletes or rewrites canonical content.
export function mergeProposal({ root, home, proposalText, expectedToken, nowMs = Date.now() }) {
  const r = root || defaultRoot();
  const h = home || defaultHome();
  const gate = gateCheck({ root: r, home: h, proposalText, expectedToken, nowMs });
  if (gate.decision !== 'accept') return { merged: false, gate };
  const ledgerPath = guardCanonical(h, WRITE_PROOF_LEDGER);
  const { body } = parseProposal(proposalText);
  const line = JSON.stringify({
    ts: new Date(nowMs).toISOString(),
    proposal_sha256: sha256Hex(body),
    approval_token_sha256: sha256Hex(expectedToken),
    body,
  }) + '\n';
  appendFileSync(ledgerPath, line);
  return { merged: true, gate, ledger: WRITE_PROOF_LEDGER };
}

export function verifyMemory({ root, home } = {}) {
  const r = root || defaultRoot();
  const h = home || defaultHome();
  const checks = [];
  const check = (name, pass, detail = '') => checks.push({ name, pass, detail });
  const destDir = guardDest(r, MEMORY_VERSION);

  if (!existsSync(join(destDir, MANIFEST_FILE))) {
    return { ok: false, checks: [{ name: 'manifest-present', pass: false, detail: 'no bundle built yet' }] };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(destDir, MANIFEST_FILE), 'utf8'));
  } catch (e) {
    return { ok: false, checks: [{ name: 'manifest-parse', pass: false, detail: String(e.message) }] };
  }
  check('manifest-version', manifest.version === MEMORY_VERSION, manifest.version);
  check('manifest-format', manifest.format_version === MANIFEST_FORMAT_VERSION, manifest.format_version);
  check('stale-behavior', manifest.stale_behavior === 'refuse_reads', manifest.stale_behavior);
  // Review #3: excluded paths declared in the manifest.
  check('excluded-paths-declared',
    Array.isArray(manifest.excluded_paths) &&
    EXCLUDED_PATHS.every((p) => manifest.excluded_paths.includes(p)) &&
    typeof manifest.exclusion_reason === 'string' && manifest.exclusion_reason.length > 0,
    (manifest.excluded_paths || []).join(','));
  for (const p of EXCLUDED_PATHS) {
    check(`excluded-absent:${p}`, !existsSync(guardDest(r, MEMORY_VERSION, p.replace(/\/$/, ''))),
      'must not exist in bundle');
  }

  const expected = new Map((manifest.files || []).map((f) => [f.rel, f.sha256]));
  const contentTexts = [];
  for (const [rel, want] of expected) {
    const p = guardDest(r, MEMORY_VERSION, rel);
    if (!existsSync(p)) { check(`file-present:${rel}`, false, 'missing'); continue; }
    const text = readFileSync(p, 'utf8');
    check(`file-present:${rel}`, true);
    check(`file-sha256:${rel}`, sha256Hex(text) === want, want ? want.slice(0, 12) : 'no recorded hash');
    contentTexts.push({ name: rel, text });
  }
  const proof = bundleProof({
    version: manifest.version,
    writer: manifest.writer,
    role: manifest.local_max_role,
    fileHashes: (manifest.files || []).map((f) => ({ rel: f.rel, sha256: f.sha256 })),
  });
  check('bundle-sha256', proof === manifest.bundle_sha256, (manifest.bundle_sha256 || '').slice(0, 12));

  // Review #1: freshness is a FAILING check when stale (verify), not a warning.
  const age = mirrorAgeHours(manifest);
  check('freshness', age <= FRESH_HOURS, `${age.toFixed(1)}h old (limit ${FRESH_HOURS}h)`);

  // Ownership + identity cross-reference (review #5).
  let ownership;
  try {
    ownership = JSON.parse(readFileSync(guardDest(r, MEMORY_VERSION, OWNERSHIP_FILE), 'utf8'));
  } catch (e) {
    ownership = null;
  }
  check('ownership-present', !!ownership);
  if (ownership) {
    check('ownership-writer', ownership.writer === CANONICAL_WRITER, ownership.writer);
    check('ownership-role', ownership.local_max_role === LOCAL_MAX_ROLE, ownership.local_max_role);
    check('ownership-stale-behavior', ownership.stale_behavior === 'refuse_reads', ownership.stale_behavior);
    const paths = new Set(ownership.paths || []);
    check('ownership-covers-all-mirror-paths', [...expected.keys()].every((rel) => paths.has(rel)),
      `${expected.size} manifest files vs ${paths.size} owned paths`);
    check('ownership-identity-ref',
      ownership.local_identity_manifest === '../../identity/v1/identity-manifest.json' &&
      typeof ownership.identity_constraint === 'string',
      ownership.local_identity_manifest || '');
    // Review #5: cross-reference LM-1's identity manifest — body must never
    // equal the writer. The bundle dir is local-max/memory/v1/, so the
    // identity manifest sits at ../../identity/v1/identity-manifest.json.
    // resolve() normalizes the constant segments, so this cannot escape
    // <root>/local-max/.
    const idPath = resolve(r, 'local-max', 'identity', 'v1', 'identity-manifest.json');
    if (existsSync(idPath)) {
      try {
        const idm = JSON.parse(readFileSync(idPath, 'utf8'));
        check('identity-body-vs-writer', idm.body !== ownership.writer,
          `identity.body=${idm.body} writer=${ownership.writer}`);
      } catch (e) {
        check('identity-body-vs-writer', false, `identity manifest unreadable: ${e.message}`);
      }
    } else {
      check('identity-body-vs-writer', false, 'LM-1 identity manifest missing on this checkout');
    }
  }

  const { hits, exemptions } = scanMemoryForSecrets(contentTexts);
  check('secret-scan-clean', hits.length === 0,
    hits.length ? JSON.stringify(hits[0]) : `${contentTexts.length} files clean (${exemptions.length} prose exemptions)`);

  const ok = checks.every((c) => c.pass);
  return { ok, checks, ageHours: age };
}

export function runMemory({ json = false, build = true, verify = true } = {}) {
  const root = defaultRoot();
  const home = defaultHome();
  let manifest = null;
  if (build) {
    ({ manifest } = buildMemory({ root, home }));
  }
  let v = { ok: true, checks: [], skipped: !verify };
  if (verify) {
    v = verifyMemory({ root, home });
  }
  return {
    ok: (!build || manifest !== null) && (v.skipped || v.ok),
    built: !!manifest,
    verify: v,
    manifest,
  };
}

export function parseArgs(argv) {
  const a = { json: false, build: true, verify: true };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--build') { a.build = true; a.verify = false; }
    else if (t === '--verify') { a.build = false; a.verify = true; }
    else throw new Error(`usage: brain local-max-memory [--json] [--build] [--verify]\nunknown flag: ${t}`);
  }
  return a;
}

export function renderText(r) {
  const lines = [`local-max-memory: ${r.ok ? 'OK' : 'FAIL'} (built=${r.built})`];
  for (const c of r.verify.checks || []) {
    lines.push(`  [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}${c.detail ? ' — ' + c.detail : ''}`);
  }
  if (r.verify.skipped) lines.push('  (verify skipped)');
  return lines.join('\n');
}

export function renderJson(r) {
  return JSON.stringify(r, null, 2);
}
