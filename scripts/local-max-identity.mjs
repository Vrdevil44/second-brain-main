#!/usr/bin/env node
// local-max-identity.mjs — LM-1: identity transplant for Local Max.
// LOCAL-ONLY — VM-local identity packaging. Builds a versioned, checksummed,
// secret-free identity bundle (SELF.md, SOUL.md, RULEBOOK.md, LESSONS.md,
// PROMISES.md + identity-manifest.json) under <root>/local-max/identity/v1/,
// which the box-side Local Max (LM-3 runtime) boots from. VM builds it; the
// box is the durable home; the repo copy is git-tracked.
//
// NOTICE: this never writes knowledge/, inbox/, or portal/. All destinations
// are guarded: any path escaping local-max/identity/ throws before any write.
// Sources are Max's own identity files on the VM ($HOME); the bundle carries
// NO secrets — a secret-scan runs on every build and every verify, and the
// build is fail-closed (any hit aborts with a non-zero exit).
//
// Review: API-seat Sonnet stage 3 (APPROVE-WITH-CHANGES, all applied:
// extraction brittleness #1, secret-scan gaps #2, manifest fields #3,
// path-escape guard #4, idempotency semantics #5-B, round-trip test note).
import {
  readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync,
} from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { fileURLToPath } from 'node:url';

export const IDENTITY_VERSION = 'v1';
export const MANIFEST_FORMAT_VERSION = '1.0.0';
export const REQUIRED_RUNTIME = 'lm-3';
export const MIN_LM3_VERSION = '>=0.1.0';
export const IDENTITY_LABEL = 'max';
export const BODY_LABEL = 'box-local';
// Advisory-only: LM-3 MUST warn on expiry, MUST NOT refuse boot (fail-proof law).
export const DEPRECATED_AFTER_DAYS = 180;

// Section extraction anchors (review #1: case/level/qualifier-tolerant, fail-closed).
export const PROMISES_SECTION_RE = /^##\s+My promises?\b.*$/im;
export const PROMISE_LINE_RE = /^\d+\.\s+\*\*[^*]+\*\*/;
export const HEADING_RE = /^##\s+/m;

export const SOURCES = [
  { name: 'SELF.md',     rel: 'memory/max/SELF.md',        role: 'identity' },
  { name: 'SOUL.md',     rel: 'SOUL.md',                   role: 'soul' },
  { name: 'RULEBOOK.md', rel: 'memory/company/RULEBOOK.md', role: 'rules' },
  { name: 'LESSONS.md',  rel: 'memory/company/LESSONS.md',  role: 'rules' },
];
export const PROMISES_FILE = 'PROMISES.md';
export const MANIFEST_FILE = 'identity-manifest.json';

// Review #2: known secret families. Manifest hashes are NOT scanned (scans run
// on content files only; the manifest is derived from them).
export const SECRET_PATTERNS = [
  { name: 'private-key',   re: /-----BEGIN (RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/ },
  { name: 'certificate',   re: /-----BEGIN CERTIFICATE-----/ },
  { name: 'anthropic-key', re: /sk-ant-[A-Za-z0-9-]{10,}/ },
  { name: 'generic-sk',    re: /sk-[a-z0-9]{32}/ },
  { name: 'google-key',    re: /AIza[0-9A-Za-z_-]{20,}/ },
  { name: 'google-oauth',  re: /ya29\.[0-9A-Za-z\-_]+/ },
  { name: 'aws-key',       re: /AKIA[0-9A-Z]{16}/ },
  { name: 'github-pat',    re: /ghp_[A-Za-z0-9]{20,}/ },
  { name: 'surrogate',     re: /hsurr:[A-Za-z0-9_-]+/ },
  { name: 'discord-hook',  re: /discord\.com\/api\/webhooks\/[\d/\w-]+/ },
  { name: 'password-assign', re: /\bpassword\s*[:=]\s*\S+/i },
  { name: 'email-password',  re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b(?=[\s\S]{0,80}password)/i },
];
// Review #2: high-entropy alphanumeric tokens (base64-ish secrets). Hex-like
// strings (git shas, hashes) sit ~4.0 bits/char; 4.5 separates them from
// genuinely random tokens. Manifest hash fields are excluded from the scan.
export const ENTROPY_MIN_LEN = 40;
export const ENTROPY_THRESHOLD = 4.5;

export function sha256Hex(s) {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

export function shannonEntropy(s) {
  const freq = new Map();
  for (const ch of s) freq.set(ch, (freq.get(ch) || 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

// Review #4: hard path-escape guard — every destination is resolved and must
// sit under <root>/local-max/identity/ before ANY fs operation.
export function guardDest(root, ...parts) {
  const base = resolve(root, 'local-max', 'identity');
  const dest = resolve(base, ...parts);
  if (dest !== base && !dest.startsWith(base + '/')) {
    throw new Error(`SECURITY: path escape attempt: ${dest}`);
  }
  return dest;
}

export function readSource(home, rel) {
  return readFileSync(join(home, rel), 'utf8');
}

// Review #1: tolerant section extraction with anchor verification, fail-closed.
export function extractPromises(selfMd) {
  const start = selfMd.search(PROMISES_SECTION_RE);
  if (start < 0) {
    throw new Error('PROMISES extraction failed: start anchor "## My promises" not found in SELF.md');
  }
  const afterStart = selfMd.slice(start);
  const firstLineEnd = afterStart.indexOf('\n');
  const bodyStart = start + firstLineEnd + 1;
  const rest = selfMd.slice(bodyStart);
  const nextHeading = rest.search(HEADING_RE);
  const end = nextHeading < 0 ? selfMd.length : bodyStart + nextHeading;
  const heading = selfMd.slice(start, bodyStart).trimEnd();
  const body = selfMd.slice(bodyStart, end).replace(/\s+$/, '');
  const lines = body.split('\n').filter((l) => PROMISE_LINE_RE.test(l));
  if (lines.length < 1) {
    throw new Error('PROMISES extraction failed: no promise lines matched in section');
  }
  return { heading, body: `${heading}\n\n${body}\n`, count: lines.length };
}

export function scanForSecrets(files) {
  // files: [{ name, text }]. Returns [{ file, pattern, match }] hits.
  const hits = [];
  const tokenRe = /[A-Za-z0-9]{40,}/g;
  for (const { name, text } of files) {
    for (const { name: pname, re } of SECRET_PATTERNS) {
      const m = text.match(re);
      if (m) hits.push({ file: name, pattern: pname, match: m[0].slice(0, 24) + '…' });
    }
    for (const m of text.matchAll(tokenRe)) {
      const tok = m[0];
      if (tok.length >= ENTROPY_MIN_LEN && shannonEntropy(tok) > ENTROPY_THRESHOLD) {
        hits.push({ file: name, pattern: 'high-entropy-token', match: tok.slice(0, 24) + '…' });
      }
    }
  }
  return hits;
}

export function completenessProof({ version, identity, body, fileHashes }) {
  // Review #5-B: built_at is EXCLUDED — verify ignores it, so rebuilds are
  // byte-identical in everything the proof covers.
  const sorted = [...fileHashes].sort((a, b) => a.file.localeCompare(b.file));
  return sha256Hex(JSON.stringify({ version, identity, body, files: sorted }));
}

export function buildIdentity({ root, home } = {}) {
  const r = root || defaultRoot();
  const h = home || defaultHome();
  const destDir = guardDest(r, IDENTITY_VERSION);

  // Build everything in memory first; the secret scan gates ALL writes.
  const contentFiles = [];
  const sources = [];
  for (const src of SOURCES) {
    const text = readSource(h, src.rel);
    sources.push({ file: src.rel, sha256: sha256Hex(text) });
    contentFiles.push({ name: src.name, text, role: src.role });
  }

  const selfText = contentFiles.find((f) => f.name === 'SELF.md').text;
  const { body: promisesText, count: promiseCount } = extractPromises(selfText);
  contentFiles.push({ name: PROMISES_FILE, text: promisesText, role: 'promises' });

  // Fail-closed secret scan on the exact bytes that would ship — before any write.
  const hits = scanForSecrets(contentFiles.map(({ name, text }) => ({ name, text })));
  if (hits.length > 0) {
    throw new Error(`SECURITY: secret scan hit ${hits.length}x — refusing to write bundle: ${JSON.stringify(hits[0])}`);
  }

  mkdirSync(destDir, { recursive: true });
  for (const f of contentFiles) {
    writeFileSync(guardDest(r, IDENTITY_VERSION, f.name), f.text);
  }

  const builtAt = new Date().toISOString();
  const files = contentFiles.map((f) => ({
    file: f.name,
    sha256: sha256Hex(f.text),
    required: true,
    role: f.role,
  }));
  const manifest = {
    format_version: MANIFEST_FORMAT_VERSION,
    version: IDENTITY_VERSION,
    identity: IDENTITY_LABEL,
    body: BODY_LABEL,
    required_runtime: REQUIRED_RUNTIME,
    min_lm3_version: MIN_LM3_VERSION,
    source_host: hostname(),
    built_at: builtAt,
    // Advisory only: LM-3 warns on expiry, never refuses boot (fail-proof law).
    deprecated_after: new Date(Date.parse(builtAt) + DEPRECATED_AFTER_DAYS * 864e5).toISOString(),
    promise_count: promiseCount,
    sources,
    files,
    completeness_proof: completenessProof({
      version: IDENTITY_VERSION,
      identity: IDENTITY_LABEL,
      body: BODY_LABEL,
      fileHashes: files.map((f) => ({ file: f.file, sha256: f.sha256 })),
    }),
  };
  const manifestDest = guardDest(r, IDENTITY_VERSION, MANIFEST_FILE);
  writeFileSync(manifestDest, JSON.stringify(manifest, null, 2) + '\n');
  return { destDir, manifest };
}

export function verifyIdentity({ root, home } = {}) {
  const r = root || defaultRoot();
  const h = home || defaultHome();
  const checks = [];
  const destDir = guardDest(r, IDENTITY_VERSION);
  const check = (name, pass, detail = '') => checks.push({ name, pass, detail });

  if (!existsSync(join(destDir, MANIFEST_FILE))) {
    return { ok: false, checks: [{ name: 'manifest-present', pass: false, detail: 'no bundle built yet' }] };
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(destDir, MANIFEST_FILE), 'utf8'));
  } catch (e) {
    return { ok: false, checks: [{ name: 'manifest-parse', pass: false, detail: String(e.message) }] };
  }

  check('manifest-version', manifest.version === IDENTITY_VERSION, manifest.version);
  check('manifest-format', manifest.format_version === MANIFEST_FORMAT_VERSION, manifest.format_version);
  check('identity-label', manifest.identity === IDENTITY_LABEL && manifest.body === BODY_LABEL,
    `${manifest.identity}/${manifest.body}`);
  check('required-runtime', manifest.required_runtime === REQUIRED_RUNTIME, manifest.required_runtime);

  const expected = new Map((manifest.files || []).map((f) => [f.file, f.sha256]));
  const contentTexts = [];
  for (const [fname, want] of expected) {
    const p = guardDest(r, IDENTITY_VERSION, fname);
    if (!existsSync(p)) {
      check(`file-present:${fname}`, false, 'missing');
      continue;
    }
    const text = readFileSync(p, 'utf8');
    check(`file-present:${fname}`, true);
    check(`file-sha256:${fname}`, sha256Hex(text) === want,
      want ? want.slice(0, 12) : 'no recorded hash');
    if (fname !== MANIFEST_FILE) contentTexts.push({ name: fname, text });
  }

  // Review #1: extraction anchors still present in the CURRENT source.
  let anchorsOk = false;
  let promiseCount = 0;
  try {
    const selfMd = readSource(h, SOURCES[0].rel);
    const { count } = extractPromises(selfMd);
    anchorsOk = true;
    promiseCount = count;
  } catch (e) {
    anchorsOk = false;
  }
  check('promise-extraction-anchors-present', anchorsOk);
  check('promise-count-matches-manifest', anchorsOk && promiseCount === manifest.promise_count,
    `manifest=${manifest.promise_count} current=${promiseCount}`);

  const promisesPath = guardDest(r, IDENTITY_VERSION, PROMISES_FILE);
  if (existsSync(promisesPath)) {
    const lines = readFileSync(promisesPath, 'utf8').split('\n')
      .filter((l) => /^\d+\.\s/.test(l));
    check('promise-format-stable', lines.length > 0 && lines.every((l) => PROMISE_LINE_RE.test(l)),
      `${lines.length} numbered lines`);
  }

  // Review #5-B: proof recomputed over everything EXCEPT built_at.
  const proof = completenessProof({
    version: manifest.version,
    identity: manifest.identity,
    body: manifest.body,
    fileHashes: (manifest.files || []).map((f) => ({ file: f.file, sha256: f.sha256 })),
  });
  check('completeness-proof', proof === manifest.completeness_proof,
    (manifest.completeness_proof || '').slice(0, 12));

  const hits = scanForSecrets(contentTexts);
  check('secret-scan-clean', hits.length === 0,
    hits.length ? JSON.stringify(hits[0]) : `${contentTexts.length} files clean`);

  const ok = checks.every((c) => c.pass);
  return { ok, checks };
}

export function defaultRoot() {
  return resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
}

export function defaultHome() {
  return process.env.HOME || homedir();
}

export function parseArgs(argv) {
  const a = { json: false, build: false, verify: false };
  for (const t of argv) {
    if (t === '--json') a.json = true;
    else if (t === '--build') a.build = true;
    else if (t === '--verify') a.verify = true;
    else throw new Error(`usage: brain local-max-identity [--json] [--build] [--verify]`);
  }
  if (!a.build && !a.verify) { a.build = true; a.verify = true; }
  return a;
}

export function renderJson(result) {
  return JSON.stringify(result, null, 2);
}

export function renderText(result) {
  const lines = [];
  if (result.built) {
    lines.push(`local-max-identity: built ${result.built.files.length} files → ${relative(process.cwd(), result.built.destDir)}`);
    lines.push(`  completeness_proof ${result.built.manifest.completeness_proof.slice(0, 16)}… promises=${result.built.manifest.promise_count}`);
  }
  for (const c of result.verify.checks) {
    lines.push(`  [${c.pass ? 'ok' : 'FAIL'}] ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  }
  lines.push(`local-max-identity: ${result.verify.ok ? 'VERIFY OK' : 'VERIFY FAILED'}`);
  return lines.join('\n');
}

export function runIdentity(args) {
  const root = defaultRoot();
  const out = {};
  if (args.build) out.built = buildIdentity({ root });
  if (args.verify) out.verify = verifyIdentity({ root });
  if (!out.verify) out.verify = verifyIdentity({ root });
  return out;
}
