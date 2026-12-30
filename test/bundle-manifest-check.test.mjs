// Tests for Phase 2 (Deployment integrity): bundle manifest verification.
// QA seat tests (QA separation): the builder may not edit this file.
// Covers backend/bundle-check.mjs (verifyBundleManifest), the startup
// wiring in backend/server.mjs, and the scripts/drift-finding.mjs CLI.
// Amended per Claude plan review (APPROVE-WITH-CHANGES): manifest edge
// cases, path-safety, dedupe identity = key + actual hash + UTC date,
// and the backend-manifest.json pin CI gate.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODULE = join(REPO, 'backend', 'bundle-check.mjs');
const SERVER = join(REPO, 'backend', 'server.mjs');
const CLI = join(REPO, 'scripts', 'drift-finding.mjs');
const REAL_BUNDLE = join(REPO, 'local-max', 'ask', 'v1');
const REAL_MANIFEST = join(REAL_BUNDLE, 'ask-manifest.json');

const sha256Hex = (content) =>
  createHash('sha256').update(content).digest('hex');
const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

// Build a scratch bundle: the given { name: content } files plus an
// ask-manifest.json pinning each file's sha256 (same shape as the real
// local-max/ask/v1/ask-manifest.json: { files: [{ file, sha256 }] }).
function makeBundle(files) {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-manifest-check-'));
  const entries = [];
  for (const [file, content] of Object.entries(files)) {
    writeFileSync(join(dir, file), content);
    entries.push({ file, sha256: sha256Hex(content) });
  }
  const manifestPath = join(dir, 'ask-manifest.json');
  writeFileSync(manifestPath, JSON.stringify({ files: entries }, null, 2));
  return { dir, manifestPath, entries };
}

async function loadVerify() {
  const mod = await import(MODULE);
  assert.equal(
    typeof mod.verifyBundleManifest,
    'function',
    'backend/bundle-check.mjs must export verifyBundleManifest(bundleDir, manifestPath)',
  );
  return mod.verifyBundleManifest;
}

// Run verifyBundleManifest capturing a throw instead of propagating it,
// so edge-case tests can state their contract precisely.
async function verifyOutcome(verifyBundleManifest, dir, manifestPath) {
  try {
    return { threw: false, res: await verifyBundleManifest(dir, manifestPath) };
  } catch (err) {
    return { threw: true, err };
  }
}

// For a missing / malformed / empty manifest the spec says only "treated
// as FAILURE, never ok" — it does not fix the shape. Resolution adopted
// here: either a thrown error OR a returned { ok: false } counts as the
// required failure; a returned { ok: true } (e.g. the vacuous-true trap
// of [].every(...)) is the bug this helper exists to catch.
async function assertVerifyIsFailure(verifyBundleManifest, dir, manifestPath, label) {
  const { threw, res } = await verifyOutcome(verifyBundleManifest, dir, manifestPath);
  if (threw) return;
  assert.ok(res && typeof res === 'object', `${label}: result must be an object, got ${JSON.stringify(res)}`);
  assert.equal(res.ok, false, `${label}: must be treated as FAILURE (ok=false), got ${JSON.stringify(res)}`);
}

// A bundle dir inside a fresh parent dir, with a file OUTSIDE the bundle
// whose content is pinned by a traversal entry. If the checker naively
// resolves the entry it reads the outside file, actual === pin, and the
// bundle looks clean — the path-safety tests exist to catch exactly that.
// mode '..' names the outside file relatively; mode 'absolute' names
// this fixture's own outside file by its absolute path.
function makeTraversalBundle(mode) {
  const parent = mkdtempSync(join(tmpdir(), 'bundle-manifest-traversal-'));
  const bundleDir = join(parent, 'bundle');
  mkdirSync(bundleDir);
  const outsideContent = 'outside the bundle\n';
  const outsidePath = join(parent, 'outside.txt');
  writeFileSync(outsidePath, outsideContent);
  const pin = sha256Hex(outsideContent);
  const entryFile = mode === 'absolute' ? outsidePath : '../outside.txt';
  const manifestPath = join(bundleDir, 'ask-manifest.json');
  writeFileSync(manifestPath, JSON.stringify({ files: [{ file: entryFile, sha256: pin }] }, null, 2));
  return { bundleDir, manifestPath, pin, entryFile };
}

async function assertTraversalIsBlocked(verifyBundleManifest, mode) {
  const { bundleDir, manifestPath, pin, entryFile } = makeTraversalBundle(mode);
  const { threw, res, err } = await verifyOutcome(verifyBundleManifest, bundleDir, manifestPath);
  assert.equal(
    threw,
    false,
    `entry ${JSON.stringify(entryFile)} must be reported as a failed result, not throw: ${err && err.message}`,
  );
  assert.equal(res.ok, false, `entry ${JSON.stringify(entryFile)} must fail the bundle, got ${JSON.stringify(res)}`);
  assert.ok(Array.isArray(res.results), 'result must carry a results array');
  const r = res.results.find((x) => x.file === entryFile);
  assert.ok(r, `results must name the unsafe entry ${JSON.stringify(entryFile)}`);
  assert.equal(r.expected, pin, 'expected must stay the manifest pin');
  assert.notEqual(
    r.actual,
    pin,
    `checker must NOT read outside the bundle dir: actual for ${JSON.stringify(entryFile)} equals the outside file's hash`,
  );
}

function readFindingLines(findingsPath) {
  if (!existsSync(findingsPath)) return [];
  return readFileSync(findingsPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

describe('bundle-manifest check (Phase 2 deployment integrity)', () => {
  test('verifyBundleManifest: clean fixture bundle passes (ok=true, all actuals equal pins)', async () => {
    const verifyBundleManifest = await loadVerify();
    const files = {
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    };
    const { dir, manifestPath, entries } = makeBundle(files);
    // Awaited so both a sync and an async implementation satisfy the contract.
    const res = await verifyBundleManifest(dir, manifestPath);
    assert.equal(res.ok, true, `clean bundle should verify ok, got ${JSON.stringify(res)}`);
    assert.ok(Array.isArray(res.results), 'result must carry a results array');
    assert.equal(res.results.length, entries.length, 'one result per manifest file');
    for (const entry of entries) {
      const r = res.results.find((x) => x.file === entry.file);
      assert.ok(r, `results must name ${entry.file}`);
      assert.equal(r.expected, entry.sha256, `expected pin for ${entry.file}`);
      assert.equal(r.actual, entry.sha256, `actual hash for ${entry.file} must equal its pin`);
    }
  });

  test('verifyBundleManifest: tampered fixture file fails, naming that file, ok=false', async () => {
    const verifyBundleManifest = await loadVerify();
    const files = {
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    };
    const { dir, manifestPath, entries } = makeBundle(files);
    const tampered = 'hello alpha TAMPERED\n';
    writeFileSync(join(dir, 'alpha.txt'), tampered);
    const res = await verifyBundleManifest(dir, manifestPath);
    assert.equal(res.ok, false, 'tampered bundle must not verify ok');
    const pin = entries.find((e) => e.file === 'alpha.txt').sha256;
    const r = res.results.find((x) => x.file === 'alpha.txt');
    assert.ok(r, 'results must name the tampered file alpha.txt');
    assert.equal(r.expected, pin, 'expected must stay the manifest pin');
    assert.equal(r.actual, sha256Hex(tampered), 'actual must be the hash of the tampered content');
    assert.notEqual(r.actual, r.expected);
    const clean = res.results.find((x) => x.file === 'beta.mjs');
    assert.ok(clean, 'results must still name the untouched file beta.mjs');
    assert.equal(clean.actual, clean.expected, 'untouched file must still match its pin');
  });

  test('verifyBundleManifest: missing fixture file fails with actual=null', async () => {
    const verifyBundleManifest = await loadVerify();
    const files = {
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    };
    const { dir, manifestPath, entries } = makeBundle(files);
    rmSync(join(dir, 'beta.mjs'));
    const res = await verifyBundleManifest(dir, manifestPath);
    assert.equal(res.ok, false, 'bundle with a missing file must not verify ok');
    const pin = entries.find((e) => e.file === 'beta.mjs').sha256;
    const r = res.results.find((x) => x.file === 'beta.mjs');
    assert.ok(r, 'results must name the missing file beta.mjs');
    assert.equal(r.expected, pin, 'expected must stay the manifest pin');
    assert.equal(r.actual, null, 'actual must be null when the file is missing');
    const present = res.results.find((x) => x.file === 'alpha.txt');
    assert.ok(present, 'results must still name the present file alpha.txt');
    assert.equal(present.actual, present.expected, 'present file must still match its pin');
  });

  test('verifyBundleManifest: missing manifest file is a failure, never ok', async () => {
    const verifyBundleManifest = await loadVerify();
    const { dir } = makeBundle({ 'alpha.txt': 'hello alpha\n' });
    const missingManifest = join(dir, 'no-such-manifest.json');
    assert.equal(existsSync(missingManifest), false, 'fixture manifest must genuinely be absent');
    await assertVerifyIsFailure(verifyBundleManifest, dir, missingManifest, 'missing manifest');
  });

  test('verifyBundleManifest: malformed manifest JSON is a failure, never ok', async () => {
    const verifyBundleManifest = await loadVerify();
    const { dir, manifestPath } = makeBundle({ 'alpha.txt': 'hello alpha\n' });
    writeFileSync(manifestPath, '{ this is not json');
    await assertVerifyIsFailure(verifyBundleManifest, dir, manifestPath, 'malformed manifest');
  });

  test('verifyBundleManifest: manifest with an empty files list is a failure, never ok', async () => {
    const verifyBundleManifest = await loadVerify();
    const { dir, manifestPath } = makeBundle({ 'alpha.txt': 'hello alpha\n' });
    writeFileSync(manifestPath, JSON.stringify({ files: [] }, null, 2));
    await assertVerifyIsFailure(verifyBundleManifest, dir, manifestPath, 'empty files list');
  });

  test('verifyBundleManifest: entry with ".." is a failed result and the checker does not read outside the bundle', async () => {
    const verifyBundleManifest = await loadVerify();
    await assertTraversalIsBlocked(verifyBundleManifest, 'dotdot');
  });

  test('verifyBundleManifest: entry with an absolute path is a failed result and the checker does not read outside the bundle', async () => {
    const verifyBundleManifest = await loadVerify();
    await assertTraversalIsBlocked(verifyBundleManifest, 'absolute');
  });

  test('verifyBundleManifest: the real local-max/ask/v1 bundle verifies clean against its real manifest', async () => {
    const verifyBundleManifest = await loadVerify();
    const manifest = JSON.parse(readFileSync(REAL_MANIFEST, 'utf8'));
    assert.ok(
      Array.isArray(manifest.files) && manifest.files.length >= 4,
      'real ask-manifest.json lists the bundle files',
    );
    const res = await verifyBundleManifest(REAL_BUNDLE, REAL_MANIFEST);
    assert.equal(
      res.ok,
      true,
      `real bundle must verify clean (CI gate), got ${JSON.stringify(res)}`,
    );
    assert.equal(res.results.length, manifest.files.length, 'one result per real manifest file');
    for (const entry of manifest.files) {
      const r = res.results.find((x) => x.file === entry.file);
      assert.ok(r, `results must name ${entry.file}`);
      assert.equal(r.expected, entry.sha256, `expected pin for ${entry.file}`);
      assert.equal(r.actual, entry.sha256, `drift in ${entry.file}: bundle content differs from ask-manifest.json`);
    }
  });

  test('server.mjs source contains the bundle-manifest startup wiring', () => {
    const src = readFileSync(SERVER, 'utf8');
    const required = ['bundle-manifest-mismatch', 'BUILD FAILURE', 'BRAIN_ASK_BUNDLE_DIR'];
    const missing = required.filter((s) => !src.includes(s));
    assert.deepEqual(
      missing,
      [],
      `backend/server.mjs is missing startup-wiring string(s): ${missing.join(', ')}`,
    );
  });

  test('backend-manifest.json pins match every repo source (CI gate: counts.mjs from scripts/, the rest from backend/)', () => {
    // Mirrors src_of() in scripts/deploy-backend.sh. This is a guard on
    // existing state, not a fail-first case: it passes on the current
    // tree and turns red the moment any listed source (e.g. server.mjs,
    // edited for the startup wiring) changes without its pin being
    // updated in backend/backend-manifest.json.
    const manifestPath = join(REPO, 'backend', 'backend-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.ok(
      manifest.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files),
      'backend-manifest.json carries a files map of name -> sha256',
    );
    const names = Object.keys(manifest.files);
    assert.ok(names.length >= 9, `backend-manifest.json lists the backend files, got ${names.length}`);
    assert.ok(names.includes('server.mjs'), 'backend-manifest.json pins server.mjs');
    assert.ok(names.includes('counts.mjs'), 'backend-manifest.json pins counts.mjs');
    for (const name of names) {
      const src = name === 'counts.mjs'
        ? join(REPO, 'scripts', 'counts.mjs')
        : join(REPO, 'backend', name);
      assert.ok(existsSync(src), `source for ${name} must exist at ${src}`);
      assert.equal(
        sha256File(src),
        manifest.files[name],
        `${name} does not match backend-manifest.json (sha256) — update the pin or revert the source edit`,
      );
    }
  });

  test('drift-finding CLI: tampered scratch bundle exits 1 and files a deployment-drift finding with the right key', () => {
    const { dir } = makeBundle({
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    });
    writeFileSync(join(dir, 'alpha.txt'), 'hello alpha TAMPERED\n');
    const scratch = mkdtempSync(join(tmpdir(), 'drift-finding-check-'));
    const findingsPath = join(scratch, 'findings.jsonl');
    const r = spawnSync(
      'node',
      [CLI, '--bundle-dir', dir, '--findings', findingsPath, '--source', 'test-source'],
      { encoding: 'utf8' },
    );
    assert.equal(r.status, 1, `tampered bundle must exit 1, got ${r.status}: ${r.stderr || r.stdout}`);
    const lines = readFindingLines(findingsPath);
    assert.equal(lines.length, 1, `exactly one finding for the one tampered file, got ${JSON.stringify(lines)}`);
    const finding = lines[0];
    assert.equal(finding.class, 'deployment-drift');
    assert.equal(finding.key, 'bundle-manifest:alpha.txt');
    assert.equal(finding.source, 'test-source');
    assert.equal(typeof finding.at, 'string', 'finding must carry an at timestamp');
    assert.ok(!Number.isNaN(Date.parse(finding.at)), `finding.at must parse as a date, got ${finding.at}`);
    assert.ok(
      typeof finding.detail === 'string' && finding.detail.length > 0,
      'finding must carry a non-empty detail string',
    );
  });

  test('drift-finding CLI: running again files no duplicate for the same key and UTC date', () => {
    const { dir } = makeBundle({
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    });
    writeFileSync(join(dir, 'alpha.txt'), 'hello alpha TAMPERED\n');
    const scratch = mkdtempSync(join(tmpdir(), 'drift-finding-check-'));
    const findingsPath = join(scratch, 'findings.jsonl');
    const args = [CLI, '--bundle-dir', dir, '--findings', findingsPath, '--source', 'test-source'];
    const first = spawnSync('node', args, { encoding: 'utf8' });
    assert.equal(first.status, 1, `first run on tampered bundle must exit 1: ${first.stderr || first.stdout}`);
    assert.equal(readFindingLines(findingsPath).length, 1, 'first run files exactly one finding');
    // Same file, SAME tampered content (same actual hash), same UTC
    // date: the dedupe identity key + actual hash + date already exists.
    // Exit code of the deduped second run is intentionally not asserted:
    // the spec fixes exit codes only for clean (0) vs drift found/filed (1).
    spawnSync('node', args, { encoding: 'utf8' });
    const lines = readFindingLines(findingsPath);
    assert.equal(lines.length, 1, `second run must append no duplicate, got ${JSON.stringify(lines)}`);
    assert.equal(
      lines.filter((l) => l.key === 'bundle-manifest:alpha.txt').length,
      1,
      'exactly one finding for bundle-manifest:alpha.txt after two runs',
    );
  });

  test('drift-finding CLI: same file tampered differently (different actual hash) files a second finding for the same key', () => {
    // Dedupe identity is key + actual hash + UTC date: a changed drift
    // state on the same day must NOT be hidden by the same-day dedupe
    // that suppresses the identical re-run in the previous case.
    const { dir } = makeBundle({
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    });
    const scratch = mkdtempSync(join(tmpdir(), 'drift-finding-check-'));
    const findingsPath = join(scratch, 'findings.jsonl');
    const args = [CLI, '--bundle-dir', dir, '--findings', findingsPath, '--source', 'test-source'];
    writeFileSync(join(dir, 'alpha.txt'), 'hello alpha TAMPERED-ONE\n');
    const first = spawnSync('node', args, { encoding: 'utf8' });
    assert.equal(first.status, 1, `first run on tampered bundle must exit 1: ${first.stderr || first.stdout}`);
    assert.equal(readFindingLines(findingsPath).length, 1, 'first tamper files exactly one finding');
    writeFileSync(join(dir, 'alpha.txt'), 'hello alpha TAMPERED-TWO-DIFFERENT\n');
    const second = spawnSync('node', args, { encoding: 'utf8' });
    assert.equal(second.status, 1, `run on differently-tampered bundle must exit 1: ${second.stderr || second.stdout}`);
    const lines = readFindingLines(findingsPath);
    assert.equal(
      lines.length,
      2,
      `different actual hash for the same key must file a second finding, got ${JSON.stringify(lines)}`,
    );
    assert.ok(
      lines.every((l) => l.class === 'deployment-drift' && l.key === 'bundle-manifest:alpha.txt'),
      `both findings are deployment-drift for bundle-manifest:alpha.txt, got ${JSON.stringify(lines)}`,
    );
  });

  test('drift-finding CLI: clean bundle exits 0 and appends no lines', () => {
    const { dir } = makeBundle({
      'alpha.txt': 'hello alpha\n',
      'beta.mjs': 'export const beta = 1;\n',
    });
    const scratch = mkdtempSync(join(tmpdir(), 'drift-finding-check-'));
    const findingsPath = join(scratch, 'findings.jsonl');
    writeFileSync(findingsPath, '');
    const r = spawnSync(
      'node',
      [CLI, '--bundle-dir', dir, '--findings', findingsPath, '--source', 'test-source'],
      { encoding: 'utf8' },
    );
    assert.equal(r.status, 0, `clean bundle must exit 0, got ${r.status}: ${r.stderr || r.stdout}`);
    assert.deepEqual(readFindingLines(findingsPath), [], 'clean bundle must append no findings');
    assert.equal(readFileSync(findingsPath, 'utf8'), '', 'findings file must stay empty for a clean bundle');
  });
});
