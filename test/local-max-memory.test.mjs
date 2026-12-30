// LM-2 local-max-memory tests — Max wrote directly (mechanical scene;
// Sonnet stage-3 review supplied the assertion targets, applied in code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, appendFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

import {
  buildMemory, verifyMemory, readMirror, collectMirrorFiles, scanMemoryForSecrets,
  guardDest, guardCanonical, parseProposal, gateCheck, mergeProposal,
  issueApprovalToken, parseArgs, bundleProof, writeConventionMd,
  maskKnownSafe,
  MEMORY_VERSION, MANIFEST_FILE, OWNERSHIP_FILE, CONVENTION_FILE,
  CANONICAL_WRITER, LOCAL_MAX_ROLE, EXCLUDED_PATHS, WRITE_PROOF_LEDGER,
  FRESH_HOURS, DEGRADED_HOURS,
} from '../scripts/local-max-memory.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

function fakeHome() {
  const home = mkdtempSync(join(tmpdir(), 'lm2-home-'));
  mkdirSync(join(home, 'memory', 'people'), { recursive: true });
  mkdirSync(join(home, 'memory', 'groups'), { recursive: true });
  mkdirSync(join(home, 'memory', 'max', 'journal'), { recursive: true });
  writeFileSync(join(home, 'MEMORY.md'), '# MEMORY\n\ncurated facts live here\n');
  writeFileSync(join(home, 'memory', '2026-10-19.md'), '# today\n\nnote one\n');
  writeFileSync(join(home, 'memory', 'people', 'alice.md'), '# Alice\n\nfriend\n');
  writeFileSync(join(home, 'memory', 'groups', 'crew.md'), '# Crew\n\nthe team\n');
  writeFileSync(join(home, 'memory', 'max', 'journal', '2026-10-19.md'), '# journal\n\nself reflection\n');
  return home;
}

function fakeRootWithIdentity() {
  // LM-1 identity manifest stub: review #5 cross-reference needs it.
  const root = mkdtempSync(join(tmpdir(), 'lm2-root-'));
  const dir = join(root, 'local-max', 'identity', 'v1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'identity-manifest.json'), JSON.stringify({ identity: 'max', body: 'box-local' }));
  return root;
}

function validProposal(token, bundleSha) {
  return `---\napproval_token: ${token}\nbased_on_mirror: ${bundleSha}\ntarget_file: ${WRITE_PROOF_LEDGER}\ntarget_section_hash: append\n---\nlocal max test fact: the sky is blue\n`;
}

test('build writes verbatim mirror + manifests + ownership + convention', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  const { destDir, manifest, ownership, fileCount } = buildMemory({ root, home });
  assert.equal(destDir, join(root, 'local-max', 'memory', MEMORY_VERSION));
  assert.equal(manifest.kind, 'memory-mirror');
  assert.equal(manifest.stale_behavior, 'refuse_reads');
  assert.deepEqual(manifest.excluded_paths, EXCLUDED_PATHS);
  assert.ok(typeof manifest.exclusion_reason === 'string' && manifest.exclusion_reason.length > 0);
  assert.ok(fileCount >= 5);
  for (const f of manifest.files) {
    const want = readFileSync(join(home, f.rel), 'utf8');
    const got = readFileSync(join(destDir, f.rel), 'utf8');
    assert.equal(got, want, `${f.rel} must be a verbatim byte copy`);
  }
  assert.equal(ownership.writer, CANONICAL_WRITER);
  assert.equal(ownership.local_max_role, LOCAL_MAX_ROLE);
  assert.equal(ownership.local_identity_manifest, '../../identity/v1/identity-manifest.json');
  assert.equal(ownership.stale_behavior, 'refuse_reads');
  assert.ok(ownership.degraded_mode.allow_read_only_if_stale_under_hours === DEGRADED_HOURS);
  assert.ok(existsSync(join(destDir, CONVENTION_FILE)));
  assert.match(writeConventionMd(), /re-mirror and\s+resubmit/);
});

test('verify passes on fresh build; all review-driven checks present', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  const { manifest } = buildMemory({ root, home });
  const v = verifyMemory({ root, home });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.pass)));
  const names = new Set(v.checks.map((c) => c.name));
  for (const n of ['stale-behavior', 'excluded-paths-declared', 'excluded-absent:memory/bank/',
      'excluded-absent:memory/index/', 'ownership-present', 'ownership-writer',
      'ownership-role', 'ownership-stale-behavior', 'ownership-covers-all-mirror-paths',
      'ownership-identity-ref', 'identity-body-vs-writer', 'secret-scan-clean',
      'freshness', 'bundle-sha256']) {
    assert.ok(names.has(n), `missing check: ${n}`);
  }
  const proof = bundleProof({
    version: manifest.version,
    writer: manifest.writer,
    role: manifest.local_max_role,
    fileHashes: manifest.files.map((f) => ({ rel: f.rel, sha256: f.sha256 })),
  });
  assert.equal(proof, manifest.bundle_sha256);
});

test('verify detects a tampered file', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  buildMemory({ root, home });
  const p = join(root, 'local-max', 'memory', MEMORY_VERSION, 'MEMORY.md');
  writeFileSync(p, readFileSync(p, 'utf8') + '\nTAMPERED\n');
  const v = verifyMemory({ root, home });
  assert.equal(v.ok, false);
  assert.ok(v.checks.some((c) => c.name === 'file-sha256:MEMORY.md' && !c.pass));
});

test('identity-body-vs-writer fails when LM-1 manifest is missing', () => {
  const home = fakeHome();
  const root = mkdtempSync(join(tmpdir(), 'lm2-root-'));
  buildMemory({ root, home });
  const v = verifyMemory({ root, home });
  assert.ok(v.checks.some((c) => c.name === 'identity-body-vs-writer' && !c.pass));
});

test('staleness: verify fails past 24h; readMirror degrades 24-72h, refuses beyond', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  buildMemory({ root, home });
  const mpath = join(root, 'local-max', 'memory', MEMORY_VERSION, MANIFEST_FILE);
  const backdate = (h) => {
    const m = JSON.parse(readFileSync(mpath, 'utf8'));
    m.built_at = new Date(Date.now() - h * 36e5).toISOString();
    writeFileSync(mpath, JSON.stringify(m, null, 2) + '\n');
  };
  backdate(25);
  const v = verifyMemory({ root, home });
  assert.ok(v.checks.some((c) => c.name === 'freshness' && !c.pass), 'verify must FAIL on stale mirror');
  assert.equal(v.ok, false);
  // degraded read: warns on stderr but returns content
  backdate(30);
  let warned = '';
  const origWrite = process.stderr.write;
  process.stderr.write = (s) => { warned += s; return true; };
  let text;
  try {
    text = readMirror({ root, rel: 'MEMORY.md', nowMs: Date.now() });
  } finally {
    process.stderr.write = origWrite;
  }
  assert.match(warned, /DEGRADED/);
  assert.equal(text, readFileSync(join(home, 'MEMORY.md'), 'utf8'));
  // beyond degraded window: refuse reads
  backdate(73);
  assert.throws(() => readMirror({ root, rel: 'MEMORY.md', nowMs: Date.now() }), /STALE MIRROR/);
});

test('gateCheck: each invalid input rejects; valid accepts', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  const { manifest } = buildMemory({ root, home });
  const token = issueApprovalToken();
  const base = { root, home, expectedToken: token };
  const good = validProposal(token, manifest.bundle_sha256);
  assert.equal(gateCheck({ ...base, proposalText: good }).decision, 'accept');
  assert.equal(gateCheck({ ...base, proposalText: 'no frontmatter here' }).decision, 'reject');
  assert.equal(gateCheck({ ...base, proposalText: good.replace('approval_token:', 'approval_tokex:') }).decision, 'reject');
  assert.equal(gateCheck({ ...base, proposalText: good.replace(token, 'wrong-token') }).decision, 'reject');
  assert.equal(gateCheck({ ...base, proposalText: good.replace(manifest.bundle_sha256, '0'.repeat(64)) }).decision, 'reject');
  assert.equal(gateCheck({ ...base, proposalText: good.replace(WRITE_PROOF_LEDGER, 'memory/other.md') }).decision, 'reject');
  assert.equal(gateCheck({ ...base, proposalText: good.replace('target_section_hash: append', 'target_section_hash: abc123') }).decision, 'reject');
  assert.equal(gateCheck({ ...base, proposalText: good.replace('local max test fact: the sky is blue', '') }).decision, 'reject');
});

test('gate rejection is read-only: canonical ledger untouched', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  const { manifest } = buildMemory({ root, home });
  const token = issueApprovalToken();
  const bad = validProposal('wrong-token', manifest.bundle_sha256);
  const r = mergeProposal({ root, home, proposalText: bad, expectedToken: token });
  assert.equal(r.merged, false);
  assert.ok(!existsSync(join(home, WRITE_PROOF_LEDGER)), 'rejected proposal must not touch canonical memory');
});

test('mergeProposal: accepted proposal appends to canonical ledger, re-mirror carries it', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  const { manifest } = buildMemory({ root, home });
  const token = issueApprovalToken();
  const good = validProposal(token, manifest.bundle_sha256);
  const r = mergeProposal({ root, home, proposalText: good, expectedToken: token });
  assert.equal(r.merged, true);
  const ledger = readFileSync(join(home, WRITE_PROOF_LEDGER), 'utf8');
  assert.ok(ledger.includes('local max test fact: the sky is blue'));
  const line = JSON.parse(ledger.trim().split('\n').at(-1));
  assert.equal(line.body, 'local max test fact: the sky is blue');
  assert.ok(line.ts && line.proposal_sha256 && line.approval_token_sha256);
  // re-mirror carries the merged content (review #2, step 7)
  const { manifest: m2 } = buildMemory({ root, home });
  assert.ok(m2.files.some((f) => f.rel === WRITE_PROOF_LEDGER));
  assert.ok(readFileSync(join(root, 'local-max', 'memory', MEMORY_VERSION, WRITE_PROOF_LEDGER), 'utf8')
    .includes('local max test fact: the sky is blue'));
});

test('secret scan fails the build closed on a planted key', () => {
  const home = fakeHome();
  writeFileSync(join(home, 'memory', '2026-10-19.md'), '# today\n\nleaked: sk-ant-api03-FAKEFAKEFAKEFAKE1234\n');
  const root = fakeRootWithIdentity();
  assert.throws(() => buildMemory({ root, home }), /secret scan hit/);
  assert.ok(!existsSync(join(root, 'local-max', 'memory', MEMORY_VERSION, 'MEMORY.md')),
    'no bundle bytes may land when the scan fails');
});

test('secret scan calibration on the real corpus: 0 true hits, exemptions documented', (t) => {
  // Review #4: calibration evidence lives in the test.
  // Full corpus (~4.9MB): 0 true hits. False-positive classes handled:
  // masked (avcand IDs, SSH fingerprints, prose password negations) and
  // exempted (password-prose-word). email-password additionally tightened:
  // only fires on credential-shaped usage (assignment/quoted value).
  const home = process.env.HOME;
  const files = collectMirrorFiles(home);
  // Environment gate (A11 CI fix, 2026-10-26): the calibration corpus is
  // the owner's real ~/memory tree, which exists only on his machines.
  if (files.length <= 50) { t.skip('real memory corpus not present in this environment'); return; }
  assert.ok(files.length > 50, 'real memory corpus must be substantial');
  assert.equal(maskKnownSafe('id avcand_YXZhdGFyLW9wdGlvbnMtMTc5MDgwMzk0NDYxNDEx token'), 'id AVCAND_ID token');
  assert.equal(maskKnownSafe('fp SHA256:cdUIMdtMy1ikIXSo5Tx3MgiM1/260QcvvdFMAKLvOqA'), 'fp SSH_FINGERPRINT');
  assert.equal(maskKnownSafe('Vault has no saved google.com password.'), 'Vault has NOPW_SAVED.');
  const { hits, exemptions } = scanMemoryForSecrets(files);
  assert.equal(hits.length, 0, `real corpus must be secret-clean: ${JSON.stringify(hits.slice(0, 2))}`);
  assert.ok(exemptions.some((e) => e.reason === 'prose-word-exemption'),
    'the password-prose exemption must still be the documented false positive');
  // But a real credential-shaped leak still fires:
  const leak = scanMemoryForSecrets([{ name: 't.md', text: 'login for ops@example.com password: s3cret-hunter2-value' }]);
  assert.ok(leak.hits.some((h) => h.pattern === 'email-password'), 'credential-shaped email+password must fire');
  // ...while the same words in prose do not:
  const prose = scanMemoryForSecrets([{ name: 't.md', text: 'ops@example.com must submit the Google password via the secure capture form' }]);
  assert.equal(prose.hits.length, 0, 'prose password-noun must not fire');
  assert.ok(files.every((f) => !f.rel.startsWith('memory/bank/') && !f.rel.startsWith('memory/index/')),
    'excluded paths never enter the mirror');
});

test('secret scan: Figma design URLs are masked as public share IDs (calibration #7, 2026-11-23)', () => {
  // The Figma file key sits in the share URL itself (figma.com/design/<key>/...)
  // — a public share identifier, not a credential, same class as the Google
  // URL IDs of calibration #6. Before this mask, the URL's >=40-char token run
  // (com/design/<key>/Second...) tripped the high-entropy check and failed
  // the 2026-11-23 mirror build on memory/2026-11-22.md.
  assert.equal(
    maskKnownSafe('file: https://www.figma.com/design/OQQ4Kkp3eXBKVeJfGEFxHg/Second-Brain-UI-Master done'),
    'file: https://www.FIGMA_URL_ID done');
  const figmaLine = scanMemoryForSecrets([{ name: 't.md', text: '- New canonical Figma file: "Second Brain — UI Master", https://www.figma.com/design/OQQ4Kkp3eXBKVeJfGEFxHg/Second-Brain-%E2%80%94-UI-Master — single page.' }]);
  assert.equal(figmaLine.hits.length, 0, `Figma URL must not trip the scan: ${JSON.stringify(figmaLine.hits)}`);
  // A bare high-entropy token outside any URL still trips the scan:
  const bare = scanMemoryForSecrets([{ name: 't.md', text: 'token dump: kX9fQ2wZ8vN4mJ7pL3sT6yH1bR5cA0dF9gK2nM8qW4eU7iO1' }]);
  assert.ok(bare.hits.some((h) => h.pattern === 'high-entropy-token'), 'bare credential-shaped token must still fire');
});

test('manifest size is UTF-8 byte length, not string length, for non-ASCII files (245)', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  // é is 2 bytes in UTF-8 and — is 3 bytes, so character length != byte length.
  const content = '# Café — résumé\n\nnaïve façade — déjà vu\n';
  const byteLength = Buffer.byteLength(content, 'utf8');
  assert.notEqual(content.length, byteLength, 'fixture must have differing char and byte lengths');
  writeFileSync(join(home, 'MEMORY.md'), content);
  const collected = collectMirrorFiles(home).find((f) => f.rel === 'MEMORY.md');
  assert.equal(collected.size, byteLength, 'collectMirrorFiles size must be byte length');
  const { manifest } = buildMemory({ root, home });
  const entry = manifest.files.find((f) => f.rel === 'MEMORY.md');
  assert.equal(entry.size, byteLength, 'manifest size must be byte length');
});

test('guards refuse path escapes', () => {
  const root = mkdtempSync(join(tmpdir(), 'lm2-root-'));
  const home = fakeHome();
  assert.throws(() => guardDest(root, '..', 'evil.md'), /path escape/);
  assert.throws(() => guardDest(root, MEMORY_VERSION, '..', '..', 'x'), /path escape/);
  assert.doesNotThrow(() => guardDest(root, MEMORY_VERSION, 'MEMORY.md'));
  assert.throws(() => guardCanonical(home, '../SOUL.md'), /outside memory/);
  assert.throws(() => guardCanonical(home, '../../etc/x'), /outside memory/);
  assert.doesNotThrow(() => guardCanonical(home, WRITE_PROOF_LEDGER));
});

test('parseArgs usage errors', () => {
  assert.throws(() => parseArgs(['--bogus']), /usage/);
  assert.deepEqual(parseArgs([]), { json: false, build: true, verify: true });
  assert.deepEqual(parseArgs(['--verify']), { json: false, build: false, verify: true });
});

test('issueApprovalToken produces unique tokens', () => {
  const a = issueApprovalToken();
  const b = issueApprovalToken();
  assert.match(a, /^lm2-[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

test('build is idempotent except built_at', () => {
  const home = fakeHome();
  const root = fakeRootWithIdentity();
  const m1 = buildMemory({ root, home }).manifest;
  const before = readFileSync(join(root, 'local-max', 'memory', MEMORY_VERSION, 'MEMORY.md'), 'utf8');
  const m2 = buildMemory({ root, home }).manifest;
  assert.equal(m2.bundle_sha256, m1.bundle_sha256);
  assert.equal(readFileSync(join(root, 'local-max', 'memory', MEMORY_VERSION, 'MEMORY.md'), 'utf8'), before);
});
