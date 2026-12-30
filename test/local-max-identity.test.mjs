// LM-1 local-max-identity tests — Max wrote directly (mechanical scene;
// Sonnet stage-3 review supplied the assertion targets, applied in code).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, cpSync, readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

import {
  buildIdentity, verifyIdentity, extractPromises, scanForSecrets, guardDest,
  completenessProof, parseArgs, SOURCES, PROMISES_FILE, MANIFEST_FILE,
  IDENTITY_VERSION, IDENTITY_LABEL, BODY_LABEL, shannonEntropy,
} from '../scripts/local-max-identity.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

function fakeHomeWith(selfExtra = '') {
  const home = mkdtempSync(join(tmpdir(), 'lm1-home-'));
  mkdirSync(join(home, 'memory', 'max'), { recursive: true });
  mkdirSync(join(home, 'memory', 'company'), { recursive: true });
  const selfMd = `# SELF\n\n## My promises\n\n1. **Promise one** — do the thing.\n2. **Promise two** — do the other thing.\n${selfExtra}\n## How I think\n\n- think well\n`;
  writeFileSync(join(home, 'memory', 'max', 'SELF.md'), selfMd);
  writeFileSync(join(home, 'SOUL.md'), '# SOUL\n\nwarm and sharp\n');
  writeFileSync(join(home, 'memory', 'company', 'RULEBOOK.md'), '# RULES\n\nlaw one\n');
  writeFileSync(join(home, 'memory', 'company', 'LESSONS.md'), '# LESSONS\n\nlesson one\n');
  return home;
}

test('build writes verbatim copies + PROMISES.md + manifest', () => {
  const home = fakeHomeWith();
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  const { destDir, manifest } = buildIdentity({ root, home });
  assert.equal(destDir, join(root, 'local-max', 'identity', IDENTITY_VERSION));
  for (const src of SOURCES) {
    const want = readFileSync(join(home, src.rel), 'utf8');
    const got = readFileSync(join(destDir, src.name), 'utf8');
    assert.equal(got, want, `${src.name} must be a verbatim byte copy`);
  }
  const promises = readFileSync(join(destDir, PROMISES_FILE), 'utf8');
  assert.match(promises, /^## My promises/m);
  assert.equal((promises.match(/^\d+\.\s+\*\*/gm) || []).length, 2);
  assert.equal(manifest.promise_count, 2);
  assert.equal(manifest.identity, IDENTITY_LABEL);
  assert.equal(manifest.body, BODY_LABEL);
  const mpath = join(destDir, MANIFEST_FILE);
  assert.ok(existsSync(mpath));
  assert.deepEqual(JSON.parse(readFileSync(mpath, 'utf8')), manifest);
});

test('verify passes on a fresh build; completeness_proof recomputes', () => {
  const home = fakeHomeWith();
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  const { manifest } = buildIdentity({ root, home });
  const v = verifyIdentity({ root, home });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.pass)));
  const proof = completenessProof({
    version: manifest.version,
    identity: manifest.identity,
    body: manifest.body,
    fileHashes: manifest.files.map((f) => ({ file: f.file, sha256: f.sha256 })),
  });
  assert.equal(proof, manifest.completeness_proof);
});

test('verify detects a tampered file', () => {
  const home = fakeHomeWith();
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  buildIdentity({ root, home });
  const p = join(root, 'local-max', 'identity', IDENTITY_VERSION, 'SOUL.md');
  writeFileSync(p, readFileSync(p, 'utf8') + '\nTAMPERED\n');
  const v = verifyIdentity({ root, home });
  assert.equal(v.ok, false);
  assert.ok(v.checks.some((c) => c.name === 'file-sha256:SOUL.md' && !c.pass));
  // completeness_proof seals the manifest's recorded hashes, so it still
  // recomputes — the per-file check is what catches the tamper.
});

test('extractPromises is anchor-tolerant and fail-closed', () => {
  const { body, count } = extractPromises('# S\n\n##   My Promises  \n\n1. **A** — x.\n2. **B** — y.\n\n## Next\n\nz\n');
  assert.equal(count, 2);
  assert.match(body, /Promise|##/s);
  assert.throws(() => extractPromises('# S\n\n## Other\n\n1. **A** — x.\n'), /start anchor/);
  assert.throws(() => extractPromises('# S\n\n## My promises\n\nno numbered lines\n'), /no promise lines/);
});

test('secret scan fails the build closed on a planted key', () => {
  const home = fakeHomeWith('\nmy key: sk-ant-api03-FAKEFAKEFAKEFAKE1234\n');
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  assert.throws(() => buildIdentity({ root, home }), /secret scan hit/);
  assert.ok(!existsSync(join(root, 'local-max', 'identity', IDENTITY_VERSION, 'SELF.md')),
    'no bundle bytes may land when the scan fails');
});

test('secret scan catches high-entropy tokens, ignores doc paths', (t) => {
  const token = 'aB3xY9qW2eR5tY7uI1oP4sD6fG8hJ0kL3mN6bV9cX2zQ5wE8';
  assert.ok(shannonEntropy(token) > 4.5);
  const hits = scanForSecrets([{ name: 'X.md', text: `token ${token} here` }]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].pattern, 'high-entropy-token');
  // doc paths with slashes must not trip the entropy check
  const clean = scanForSecrets([{ name: 'Y.md', text: 'see docs/proposals/01-over-budget-curation-ownership for detail' }]);
  assert.equal(clean.length, 0);
  // real sources scan clean
  const homeReal = process.env.HOME;
  // Environment gate (A11 CI fix, 2026-10-26): the real identity sources
  // live in the owner's home directory, not in the repo.
  if (!SOURCES.every((s) => existsSync(join(homeReal, s.rel)))) {
    t.skip('real identity sources not present in this environment');
    return;
  }
  const realFiles = SOURCES.map((s) => ({ name: s.name, text: readFileSync(join(homeReal, s.rel), 'utf8') }));
  assert.equal(scanForSecrets(realFiles).length, 0, 'real identity sources must be secret-clean');
});

test('guardDest refuses path escape', () => {
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  assert.throws(() => guardDest(root, '..', 'evil.md'), /path escape/);
  assert.throws(() => guardDest(root, IDENTITY_VERSION, '..', '..', 'x'), /path escape/);
  assert.doesNotThrow(() => guardDest(root, IDENTITY_VERSION, 'SELF.md'));
});

test('build is idempotent except built_at (review #5-B)', () => {
  const home = fakeHomeWith();
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  const m1 = buildIdentity({ root, home }).manifest;
  const files1 = {};
  for (const f of ['SELF.md', 'SOUL.md', 'RULEBOOK.md', 'LESSONS.md', PROMISES_FILE]) {
    files1[f] = readFileSync(join(root, 'local-max', 'identity', IDENTITY_VERSION, f), 'utf8');
  }
  const m2 = buildIdentity({ root, home }).manifest;
  assert.equal(m2.completeness_proof, m1.completeness_proof);
  for (const f of Object.keys(files1)) {
    assert.equal(readFileSync(join(root, 'local-max', 'identity', IDENTITY_VERSION, f), 'utf8'), files1[f]);
  }
});

test('round-trip: build → copy (simulated transit) → verify from the copy', () => {
  const home = fakeHomeWith();
  const rootA = mkdtempSync(join(tmpdir(), 'lm1-a-'));
  const rootB = mkdtempSync(join(tmpdir(), 'lm1-b-'));
  buildIdentity({ root: rootA, home });
  cpSync(join(rootA, 'local-max'), join(rootB, 'local-max'), { recursive: true });
  const v = verifyIdentity({ root: rootB, home });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.pass)));
});

test('parseArgs usage errors', () => {
  assert.throws(() => parseArgs(['--bogus']), /usage/);
  assert.deepEqual(parseArgs([]), { json: false, build: true, verify: true });
  assert.deepEqual(parseArgs(['--verify']), { json: false, build: false, verify: true });
});

test('never writes knowledge/, inbox/, or portal/', () => {
  const home = fakeHomeWith();
  const root = mkdtempSync(join(tmpdir(), 'lm1-root-'));
  for (const d of ['knowledge', 'inbox', 'portal']) mkdirSync(join(root, d));
  buildIdentity({ root, home });
  for (const d of ['knowledge', 'inbox', 'portal']) {
    const entries = [];
    const walk = (p) => {
      for (const e of readdirSync(p, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(p, e.name));
        else entries.push(join(p, e.name));
      }
    };
    walk(join(root, d));
    assert.equal(entries.length, 0, `${d}/ must stay untouched`);
  }
});
