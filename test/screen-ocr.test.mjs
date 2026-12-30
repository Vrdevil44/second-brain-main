// screen-ocr.test.mjs — red baseline (hand-written by Max, mechanical precedent).
// Spec: hidden_files/screen-ocr-spec-v1.md rev.2 (APPROVE-WITH-CHANGES).
// Contract under test: scripts/screen-ocr.mjs exports + `brain screen-ocr` CLI + intake step-2a wiring.
// The builder NEVER edits this file (QA separation). Fails only on the missing module.
import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, statSync, chmodSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');
const brainCli = join(repoRoot, 'scripts', 'brain.mjs');
const moduleRel = '../scripts/screen-ocr.mjs';

let ocr;
test.before(async () => {
  ocr = await import(moduleRel);
});

// ---------- fixtures ----------
const sandbox = () => mkdtempSync(join(tmpdir(), 'screen-ocr-test-'));

const STUB_SRC = `#!/usr/bin/env node
// fixture stub "tesseract" for screen-ocr tests. Behavior via STUB_OCR_MODE.
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('tesseract 5.3.4-stub\\n leptonica-1.83.1\\n');
  process.exit(0);
}
if (process.env.STUB_COUNT_FILE) fs.appendFileSync(process.env.STUB_COUNT_FILE, 'ocr-call\\n');
const mode = process.env.STUB_OCR_MODE || 'ok';
const out = (s) => process.stdout.write(s);
switch (mode) {
  case 'ok': out('STUBOCR The Eiffel Tower is 330 metres tall.\\n'); break;
  case 'fail': out('partial-bytes'); process.exitCode = 1; break;
  case 'slow': setTimeout(() => { out('too late\\n'); }, 120000); break;
  case 'big': out('x'.repeat(200000)); break;
  case 'stderr-noise': process.stderr.write('Warning: Estimating resolution as 300 dpi\\n'); out('clean text here\\n'); break;
  case 'empty': break;
  case 'no-lang': process.stderr.write('Error opening data file ./eng.traineddata\\n'); process.exitCode = 1; break;
  default: out('STUBOCR default\\n');
}
`;

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-filler-payload-padding-0000000000000000'),
]);
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from('JFIF-filler-payload-padding-0000000000000000'),
]);

const STUB_TEXT = 'STUBOCR The Eiffel Tower is 330 metres tall.';
const STUB_VERSION = '5.3.4-stub';

// Installs the stub engine into dir, returns { bin, countFile }.
function installStub(dir) {
  const bin = join(dir, 'stub-tesseract');
  writeFileSync(bin, STUB_SRC, { mode: 0o755 });
  chmodSync(bin, 0o755);
  const countFile = join(dir, 'ocr-calls.log');
  writeFileSync(countFile, '');
  return { bin, countFile };
}

const baseEnv = (dir, stub) => ({
  // PATH must ride along: the stub engine is a `#!/usr/bin/env node`
  // script, and env(1) finds node via PATH. Without it the stub only
  // runs where node happens to sit in env's fallback path (/usr/bin) —
  // true on the VM, false on GitHub runners (A11 CI fix, 2026-10-26).
  PATH: process.env.PATH,
  NODE_ENV: 'test',
  SCREEN_OCR_BIN: stub.bin,
  STUB_OCR_MODE: 'ok',
  STUB_COUNT_FILE: stub.countFile,
  TMPDIR: dir,
});

const runCli = (args, env) =>
  spawnSync(process.execPath, [join(repoRoot, 'scripts', 'screen-ocr.mjs'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    timeout: 30000,
  });

const ocrCalls = (stub) => readFileSync(stub.countFile, 'utf8').split('\n').filter(Boolean).length;

const treeSnapshot = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      out.push(p);
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
};

const grepInbox = (root, needle) => {
  const hits = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      try { if (readFileSync(p, 'utf8').includes(needle)) hits.push(p); } catch { /* binary */ }
    }
  };
  const inbox = join(root, 'inbox');
  if (existsSync(inbox)) walk(inbox);
  return hits;
};

// ---------- 1. stubbed engine: happy path / failures ----------
test('ocrFile happy path returns trimmed text + tesseract engine fields', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const r = await ocr.ocrFile(img, { env: baseEnv(dir, stub) });
  assert.equal(r.ok, true);
  assert.equal(r.text, STUB_TEXT);
  assert.equal(r.engine, 'tesseract');
  assert.ok(r.engine_version.includes(STUB_VERSION), `version carries stub marker, got ${r.engine_version}`);
  assert.equal(r.chars, STUB_TEXT.length);
  assert.equal(typeof r.ms, 'number');
});

test('ocrFile: engine non-zero exit -> OCR_FAILED', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), STUB_OCR_MODE: 'fail' };
  await assert.rejects(() => ocr.ocrFile(img, { env }), (e) => e.code === 'OCR_FAILED');
});

test('ocrFile: missing binary -> OCR_ENGINE_UNAVAILABLE', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), SCREEN_OCR_BIN: join(dir, 'no-such-engine-xyz') };
  await assert.rejects(() => ocr.ocrFile(img, { env }), (e) => e.code === 'OCR_ENGINE_UNAVAILABLE');
});

test('ocrFile: missing language pack surfaces as OCR_ENGINE_UNAVAILABLE, not OCR_FAILED', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), STUB_OCR_MODE: 'no-lang' };
  await assert.rejects(() => ocr.ocrFile(img, { env }), (e) => e.code === 'OCR_ENGINE_UNAVAILABLE');
});

test('SCREEN_OCR_BIN set outside test context logs a stderr warning (arbitrary-exec seam)', () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { SCREEN_OCR_BIN: stub.bin, STUB_OCR_MODE: 'ok', TMPDIR: dir };
  delete env.NODE_ENV;
  const r = runCli([img], { ...env, NODE_ENV: undefined });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /warn/i, 'override warning on stderr');
});

// ---------- 2. BAD_INPUT ----------
test('BAD_INPUT: .exe refused by extension allowlist', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const f = join(dir, 'evil.exe');
  writeFileSync(f, PNG_BYTES);
  await assert.rejects(() => ocr.ocrFile(f, { env: baseEnv(dir, stub) }), (e) => e.code === 'BAD_INPUT');
});

test('BAD_INPUT: .png with wrong magic bytes refused', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const f = join(dir, 'fake.png');
  writeFileSync(f, 'this is plain text, not a png');
  await assert.rejects(() => ocr.ocrFile(f, { env: baseEnv(dir, stub) }), (e) => e.code === 'BAD_INPUT');
});

test('BAD_INPUT: path starting with - refused (option injection)', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  await assert.rejects(() => ocr.ocrFile('-evil.png', { env: baseEnv(dir, stub) }), (e) => e.code === 'BAD_INPUT');
});

test('BAD_INPUT: file over SCREEN_OCR_MAX_BYTES refused', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const f = join(dir, 'big.png');
  writeFileSync(f, Buffer.concat([PNG_BYTES, Buffer.alloc(200, 0x41)]));
  const env = { ...baseEnv(dir, stub), SCREEN_OCR_MAX_BYTES: '64' };
  await assert.rejects(() => ocr.ocrFile(f, { env }), (e) => e.code === 'BAD_INPUT');
});

test('jpeg magic accepted (decodable image type)', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const f = join(dir, 'photo.jpg');
  writeFileSync(f, JPEG_BYTES);
  const r = await ocr.ocrFile(f, { env: baseEnv(dir, stub) });
  assert.equal(r.ok, true);
  assert.equal(r.text, STUB_TEXT);
});

// ---------- 3. --json shape ----------
test('CLI --json emits the full contract shape', () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const r = runCli([img, '--json'], baseEnv(dir, stub));
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const o = JSON.parse(r.stdout);
  assert.equal(o.ok, true);
  assert.equal(o.text, STUB_TEXT);
  assert.equal(o.engine, 'tesseract');
  assert.ok(String(o.engine_version).includes(STUB_VERSION));
  assert.equal(o.chars, STUB_TEXT.length);
  assert.equal(typeof o.ms, 'number');
  assert.equal(o.source, 'file');
});

test('CLI failure codes exit 2 with a single stderr line and clean stdout', () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const bad = join(dir, 'evil.exe');
  writeFileSync(bad, PNG_BYTES);
  const r = runCli([bad, '--json'], baseEnv(dir, stub));
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /BAD_INPUT/);
});

// ---------- 4. timeout ----------
test('timeout: stub sleeping past the seam -> OCR_FAILED (fast, no 30s wait)', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), STUB_OCR_MODE: 'slow', SCREEN_OCR_TIMEOUT_MS: '400' };
  const t0 = Date.now();
  await assert.rejects(() => ocr.ocrFile(img, { env }), (e) => e.code === 'OCR_FAILED');
  assert.ok(Date.now() - t0 < 20000, 'fails fast via the seam, not the real 30s');
});

// ---------- 5. oversized output ----------
test('oversized engine output -> OCR_FAILED and stdout stays clean', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), STUB_OCR_MODE: 'big', SCREEN_OCR_MAX_CHARS: '1000' };
  await assert.rejects(() => ocr.ocrFile(img, { env }), (e) => e.code === 'OCR_FAILED');
  const r = runCli([img], env);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
});

// ---------- 6. stderr noise ----------
test('stderr noise with exit 0 -> stdout text stays clean', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), STUB_OCR_MODE: 'stderr-noise' };
  const r = await ocr.ocrFile(img, { env });
  assert.equal(r.text, 'clean text here');
  assert.ok(!r.text.includes('Estimating resolution'));
});

// ---------- 7. temp hygiene ----------
test('temp hygiene: zero stray writes on success and on failure', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const tmpSandbox = mkdtempSync(join(dir, 'tmp-'));
  const img = join(dir, 'shot.png');
  writeFileSync(img, PNG_BYTES);
  const env = { ...baseEnv(dir, stub), TMPDIR: tmpSandbox };
  const before = treeSnapshot(tmpSandbox);
  await ocr.ocrFile(img, { env });
  assert.deepEqual(treeSnapshot(tmpSandbox), before, 'no stray temp dirs after success');
  const envFail = { ...env, STUB_OCR_MODE: 'fail' };
  await assert.rejects(() => ocr.ocrFile(img, { env: envFail }));
  assert.deepEqual(treeSnapshot(tmpSandbox), before, 'no stray temp dirs after failure');
  const beforeRepo = treeSnapshot(dir).filter((p) => !p.startsWith(tmpSandbox));
  assert.deepEqual(treeSnapshot(dir).filter((p) => !p.startsWith(tmpSandbox)), beforeRepo, 'nothing written outside the temp dir');
});

// ---------- 8. shot-server path ----------
test('SHOT_SERVER_URL is the pinned constant (no env override exists)', () => {
  assert.equal(ocr.SHOT_SERVER_URL, 'http://100.106.133.39:8081/');
});

test('ocrShotServer unreachable -> SCREENSHOT_UNAVAILABLE (fail-closed, exit 2 via CLI)', () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const r = runCli(['--from-shot-server', '--json'], { ...baseEnv(dir, stub), SCREEN_OCR_TIMEOUT_MS: '3000' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /SCREENSHOT_UNAVAILABLE/);
});

test('module source refuses 3xx as SCREENSHOT_UNAVAILABLE (redirect refusal pin)', () => {
  const src = readFileSync(join(repoRoot, 'scripts', 'screen-ocr.mjs'), 'utf8');
  assert.ok(/3\d\d/.test(src), 'a 3xx branch exists');
  assert.ok(src.includes('SCREENSHOT_UNAVAILABLE'), '3xx maps to SCREENSHOT_UNAVAILABLE');
});

// ---------- 9. intake wiring ----------
const fixtureBrain = (dir) => {
  const root = join(dir, 'brain');
  mkdirSync(join(root, 'inbox', 'raw'), { recursive: true });
  mkdirSync(join(root, '.brain'), { recursive: true });
  mkdirSync(join(root, 'core'), { recursive: true });
  return root;
};

test('intake: image + working stub -> envelope carries ext.ocr + ext.ocr_engine', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const root = fixtureBrain(dir);
  writeFileSync(join(root, 'inbox', 'raw', 'shot.png'), PNG_BYTES);
  const { processIntake } = await import('../scripts/process-intake.mjs');
  const env = { ...baseEnv(dir, stub), BRAIN_ROOT: root, WRITE_GATE: '0', ATOMIC_SPLIT: '0' };
  const results = await processIntake({ root, env });
  const r = results.find((x) => String(x.file).endsWith('shot.png'));
  assert.ok(r, 'image has a result entry');
  assert.notEqual(r.outcome, 'held', `image must flow, got ${r.outcome}:${r.note || ''}`);
  const textHits = grepInbox(root, STUB_TEXT);
  assert.ok(textHits.length > 0, 'OCR text landed under inbox/');
  const engineHits = grepInbox(root, 'ocr_engine');
  assert.ok(engineHits.length > 0, 'ext.ocr_engine provenance marker landed under inbox/');
  const versionHits = grepInbox(root, STUB_VERSION);
  assert.ok(versionHits.length > 0, 'engine version recorded with the OCR text');
});

test('intake: stub missing -> HELD with distinct "ocr unavailable" note', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const root = fixtureBrain(dir);
  writeFileSync(join(root, 'inbox', 'raw', 'shot.png'), PNG_BYTES);
  const { processIntake } = await import('../scripts/process-intake.mjs');
  const env = { ...baseEnv(dir, stub), BRAIN_ROOT: root, WRITE_GATE: '0', ATOMIC_SPLIT: '0', SCREEN_OCR_BIN: join(dir, 'no-such-engine-xyz') };
  const results = await processIntake({ root, env });
  const r = results.find((x) => String(x.file).endsWith('shot.png'));
  assert.ok(r);
  assert.equal(r.outcome, 'held');
  assert.equal(r.note, 'ocr unavailable, held');
  assert.ok(existsSync(join(root, 'inbox', 'raw', 'shot.png')), 'image bytes untouched');
});

test('intake: non-image attachment HELD as today (unchanged wording)', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const root = fixtureBrain(dir);
  writeFileSync(join(root, 'inbox', 'raw', 'doc.pdf'), Buffer.from('%PDF-1.4 fake'));
  const { processIntake } = await import('../scripts/process-intake.mjs');
  const env = { ...baseEnv(dir, stub), BRAIN_ROOT: root, WRITE_GATE: '0', ATOMIC_SPLIT: '0' };
  const results = await processIntake({ root, env });
  const r = results.find((x) => String(x.file).endsWith('doc.pdf'));
  assert.ok(r);
  assert.equal(r.outcome, 'held');
  assert.equal(r.note, 'non-text item held local (no OCR/vision in 2a)');
});

test('intake: double run -> single OCR (idempotent on the image sha)', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const root = fixtureBrain(dir);
  writeFileSync(join(root, 'inbox', 'raw', 'shot.png'), PNG_BYTES);
  const { processIntake } = await import('../scripts/process-intake.mjs');
  const env = { ...baseEnv(dir, stub), BRAIN_ROOT: root, WRITE_GATE: '0', ATOMIC_SPLIT: '0' };
  await processIntake({ root, env });
  await processIntake({ root, env });
  assert.equal(ocrCalls(stub), 1, 'second run never re-OCRs the same image');
});

// ---------- 10. empty OCR ----------
test('intake: empty OCR text -> ocr_error recorded, capture continues (not held)', async () => {
  const dir = sandbox();
  const stub = installStub(dir);
  const root = fixtureBrain(dir);
  writeFileSync(join(root, 'inbox', 'raw', 'shot.png'), PNG_BYTES);
  const { processIntake } = await import('../scripts/process-intake.mjs');
  const env = { ...baseEnv(dir, stub), BRAIN_ROOT: root, WRITE_GATE: '0', ATOMIC_SPLIT: '0', STUB_OCR_MODE: 'empty' };
  const results = await processIntake({ root, env });
  const r = results.find((x) => String(x.file).endsWith('shot.png'));
  assert.ok(r);
  assert.notEqual(r.outcome, 'held', 'empty OCR continues textless, not held');
  const hits = grepInbox(root, 'ocr_error');
  assert.ok(hits.length > 0, 'ocr_error recorded under inbox/');
});

// ---------- 11. privacy / import fences ----------
test('intake imports only ocrFile(), never the shot-server path (M5)', () => {
  const src = readFileSync(join(repoRoot, 'scripts', 'process-intake.mjs'), 'utf8');
  assert.ok(src.includes('ocrFile'), 'intake uses ocrFile');
  assert.ok(!src.includes('ocrShotServer'), 'intake never touches the shot-server path');
  assert.ok(!src.includes('SHOT_SERVER_URL'), 'intake never references the shot-server constant');
});

test('screen-ocr.mjs privacy grep-guard: no remote-fetch surface beyond the pinned shot constant', () => {
  const src = readFileSync(join(repoRoot, 'scripts', 'screen-ocr.mjs'), 'utf8');
  assert.ok(!/https:/.test(src), 'no https anywhere');
  assert.ok(!/\bfetch\s*\(/.test(src), 'no fetch(');
  assert.ok(!/node:dns/.test(src), 'no dns');
  assert.ok(!/node:net/.test(src), 'no net');
  const m = /import\s*\{([^}]*)\}\s*from\s*['"]node:child_process['"]/.exec(src);
  assert.ok(m, 'child_process imported');
  assert.equal(m[1].trim(), 'execFile', 'only execFile from child_process');
  assert.ok(src.includes('http://100.106.133.39:8081/'), 'the single pinned shot constant exists');
});

test('brain screen-ocr CLI is wired (help lists the command)', () => {
  const r = spawnSync(process.execPath, [brainCli, 'screen-ocr', '--help'], { encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.match(r.stdout, /screen-ocr/);
});
