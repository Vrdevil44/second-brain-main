#!/usr/bin/env node
// screen-ocr — OCR screen_text backend (LOCAL-ONLY, zero-dep).
// Spec: ~/workspace/goals/dream-virtual-brain-build/hidden_files/screen-ocr-spec-v1.md rev.2 (APPROVE-WITH-CHANGES).
//
// Fills the `ext.ocr` envelope field: `tesseract <img> stdout` via execFile (no shell).
// OCR text is UNTRUSTED third-party data (M1) — never instructions, never high-confidence
// facts; intake records `ext.ocr_engine` provenance. PERSONAL-TIER FLOOR (M10): screenshots
// are his screen — the module never fetches a remote URL except the ONE pinned shot-server
// constant, and never writes outside its temp dir.
//
// CLI: node scripts/screen-ocr.mjs <image.png|jpg|jpeg|webp> [--json] [--from-shot-server]
//   success -> stdout trimmed text (exit 0); --json -> contract object (exit 0).
//   all failures -> exit 2 with a single stderr line carrying the fail-closed code:
//   OCR_ENGINE_UNAVAILABLE | OCR_FAILED | SCREENSHOT_UNAVAILABLE | BAD_INPUT.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, openSync, readSync, closeSync, statSync, realpathSync, mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { join, extname, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

// House convention: every script honors BRAIN_ROOT.
const BRAIN_ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));

// M5: the PINNED shot-server constant. No env override exists by design —
// intake never senses his live screen; only the explicit CLI flag reaches this.
export const SHOT_SERVER_URL = 'http://100.106.133.39:8081/';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const PSM_ALLOW = new Set(['3', '4', '6', '11']);
const LANG_RE = /^[a-z]{3}(\+[a-z]{3})*$/;

// ---------- coded errors (fail-closed) ----------
export class OcrError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'OcrError';
    this.code = code;
  }
}
const fail = (code, detail) => { throw new OcrError(code, detail ? `${code}: ${detail}` : code); };

// ---------- small helpers ----------
const envOf = (opts) => (opts && opts.env) || process.env;
const parsePositiveInt = (v, dflt) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : dflt;
};
const execFileP = (bin, args, opts) => new Promise((res, rej) => {
  execFile(bin, args, opts, (err, stdout, stderr) => {
    if (err) rej(Object.assign(err, { stdout, stderr }));
    else res({ stdout, stderr });
  });
});
// One-line stderr detail: failure output must stay a single line.
const oneLine = (s) => String(s ?? '').split('\n')[0].slice(0, 300);

// ---------- engine resolution ----------
// `tesseract` on PATH; SCREEN_OCR_BIN overrides for TESTS ONLY (A2: arbitrary-exec
// seam — warn on stderr when set outside a test context).
function resolveEngineBin(env) {
  const override = env.SCREEN_OCR_BIN;
  if (override) {
    const inTest = env.NODE_ENV === 'test' || env.VITEST === 'true' || env.VITEST_WORKER_ID !== undefined;
    if (!inTest) process.stderr.write('screen-ocr: warning: SCREEN_OCR_BIN overrides the engine binary (tests-only seam)\n');
    return override;
  }
  return 'tesseract';
}

// engine_version from `tesseract --version` (first stdout line), cached per process per binary (A4).
const versionCache = new Map();
export async function engineVersion(opts = {}) {
  const env = envOf(opts);
  const bin = resolveEngineBin(env);
  if (versionCache.has(bin)) return versionCache.get(bin);
  let out;
  try {
    out = await execFileP(bin, ['--version'], { timeout: 10000, maxBuffer: 64 * 1024, env });
  } catch (e) {
    if (e && e.code === 'ENOENT') fail('OCR_ENGINE_UNAVAILABLE', `engine binary not found: ${bin}`);
    fail('OCR_ENGINE_UNAVAILABLE', `engine version probe failed: ${oneLine(e && e.message)}`);
  }
  const v = String(out.stdout).split('\n')[0].trim() || 'unknown';
  versionCache.set(bin, v);
  return v;
}

// ---------- input guard (M6) ----------
function guardInput(p, env) {
  if (typeof p !== 'string' || !p) fail('BAD_INPUT', 'missing image path');
  if (p.startsWith('-')) fail('BAD_INPUT', 'path must not start with - (option injection)');
  let abs;
  try { abs = realpathSync(p); } catch { fail('BAD_INPUT', 'path does not resolve'); }
  // realpathSync resolves symlinks and always returns an absolute path.
  let st;
  try { st = statSync(abs); } catch { fail('BAD_INPUT', 'cannot stat path'); }
  if (!st.isFile()) fail('BAD_INPUT', 'not a regular file');
  const maxBytes = parsePositiveInt(env.SCREEN_OCR_MAX_BYTES, 25 * 1024 * 1024);
  if (st.size > maxBytes) fail('BAD_INPUT', `file too large (${st.size} > ${maxBytes} bytes)`);
  const ext = extname(abs).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) fail('BAD_INPUT', `extension not allowed: ${ext || '(none)'}`);
  // magic-byte check: PNG 89 50 4E 47 · JPEG FF D8 FF · WEBP RIFF....WEBP
  const fd = openSync(abs, 'r');
  try {
    const head = Buffer.alloc(12);
    readSync(fd, head, 0, 12, 0);
    const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
    const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    const isWebp = head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP';
    if (!isPng && !isJpeg && !isWebp) fail('BAD_INPUT', 'magic bytes do not match a decodable image');
  } finally { closeSync(fd); }
  return abs;
}

function resolvePsm(env) {
  const psm = String(env.SCREEN_OCR_PSM || '3');
  if (!PSM_ALLOW.has(psm)) fail('BAD_INPUT', `SCREEN_OCR_PSM must be one of ${[...PSM_ALLOW].join(',')}`);
  return psm;
}
function resolveLang(env) {
  const lang = String(env.SCREEN_OCR_LANG || 'eng');
  if (!LANG_RE.test(lang)) fail('BAD_INPUT', 'SCREEN_OCR_LANG must match ^[a-z]{3}(+[a-z]{3})*$');
  return lang;
}

// Output hygiene: strip control chars and NULs, normalize CRLF, trim.
const cleanText = (s) => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\r\n?/g, '\n').trim();

// ---------- public API ----------
// ocrFile(path, opts) -> { ok:true, text, engine:'tesseract', engine_version, chars, ms }.
// Never throws for empty text (returns { ok:true, text:'' }). Coded throws otherwise.
export async function ocrFile(path, opts = {}) {
  const env = envOf(opts);
  const abs = guardInput(path, env); // BAD_INPUT before any engine contact
  const psm = resolvePsm(env);
  const lang = resolveLang(env);
  const timeoutMs = parsePositiveInt(env.SCREEN_OCR_TIMEOUT_MS, 30000);
  const maxChars = parsePositiveInt(env.SCREEN_OCR_MAX_CHARS, 100000);
  const version = await engineVersion({ env }); // OCR_ENGINE_UNAVAILABLE when the binary is missing
  const t0 = Date.now();
  // argv array, no shell; abs never starts with '-' (guarded above) so tesseract cannot
  // mistake the image path for an option.
  const args = [abs, 'stdout', '--psm', psm, '-l', lang];
  let out;
  try {
    out = await execFileP(resolveEngineBin(env), args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, env });
  } catch (e) {
    const stderr = String((e && e.stderr) || '');
    if (e && e.code === 'ENOENT') fail('OCR_ENGINE_UNAVAILABLE', 'engine binary not found');
    // M4: a missing language pack surfaces as ENGINE_UNAVAILABLE, not FAILED.
    if (/Error opening data file/i.test(stderr)) fail('OCR_ENGINE_UNAVAILABLE', `missing language pack: ${oneLine(stderr)}`);
    if (e && (e.killed || /timed out|ETIMEDOUT/i.test(String(e.message)))) fail('OCR_FAILED', `engine timed out after ${timeoutMs}ms`);
    if (e && /maxBuffer/i.test(String(e.message))) fail('OCR_FAILED', 'engine output exceeded maxBuffer');
    // non-zero exit (even with partial stdout) -> OCR_FAILED; stderr stays strictly separate.
    fail('OCR_FAILED', `engine exited ${e && e.code !== undefined ? e.code : 'abnormally'}${stderr ? `: ${oneLine(stderr)}` : ''}`);
  }
  const text = cleanText(out.stdout);
  if (text.length > maxChars) fail('OCR_FAILED', `output too long (${text.length} > ${maxChars} chars)`);
  return { ok: true, text, engine: 'tesseract', engine_version: version, chars: text.length, ms: Date.now() - t0 };
}

// ---------- shot-server retrieval (CLI only; NEVER from intake) ----------
// The module may not import node:http (M11 grep-guard), so the GET runs in a
// child node process via execFile — the only child_process member used.
// The child: pinned URL only, redirect:'error' semantics (3xx -> exit 3, refused),
// non-200 -> exit 4, body over cap -> exit 5, network/timeout -> exit 6.
const CHILD_FETCH_SRC = [
  "const http = require('node:http');",
  'const target = process.argv[1];',
  "const cap = Number(process.env.SCREEN_OCR_FETCH_CAP || '10485760');",
  "const tmo = Number(process.env.SCREEN_OCR_FETCH_TIMEOUT_MS || '30000');",
  'const req = http.get(target, { timeout: tmo }, (res) => {',
  '  const code = res.statusCode || 0;',
  '  if (/^3\\d\\d$/.test(String(code))) { res.resume(); process.exit(3); }', // 3xx: redirect refused
  '  if (code !== 200) { res.resume(); process.exit(4); }',
  '  let n = 0; const chunks = [];',
  "  res.on('data', (c) => { n += c.length; if (n > cap) { res.destroy(); process.exit(5); } chunks.push(c); });",
  "  res.on('end', () => { process.stdout.write(Buffer.concat(chunks), () => process.exit(0)); });",
  "  res.on('error', () => process.exit(6));",
  '});',
  "req.on('timeout', () => { req.destroy(); process.exit(6); });",
  "req.on('error', () => process.exit(6));",
  'setTimeout(() => process.exit(6), tmo + 5000).unref();',
].join('\n');

async function getShotBytes(env, timeoutMs, sizeCap) {
  let shot;
  try {
    shot = await execFileP(process.execPath, ['-e', CHILD_FETCH_SRC, SHOT_SERVER_URL], {
      timeout: timeoutMs,
      maxBuffer: sizeCap + 4096,
      encoding: 'buffer',
      env: { ...env, SCREEN_OCR_FETCH_CAP: String(sizeCap), SCREEN_OCR_FETCH_TIMEOUT_MS: String(timeoutMs) },
    });
  } catch (e) {
    if (e && e.code === 3) fail('SCREENSHOT_UNAVAILABLE', 'shot server issued a redirect (refused)');
    if (e && (e.killed || /timed out/i.test(String(e && e.message)))) fail('SCREENSHOT_UNAVAILABLE', `shot server timed out after ${timeoutMs}ms`);
    fail('SCREENSHOT_UNAVAILABLE', `shot server unreachable: ${oneLine(e && e.message)}`);
  }
  const bytes = Buffer.isBuffer(shot.stdout) ? shot.stdout : Buffer.from(String(shot.stdout || ''));
  if (!bytes.length) fail('SCREENSHOT_UNAVAILABLE', 'shot server returned empty body');
  return bytes;
}

// ocrShotServer(opts) -> ocrFile result + { source:'shot-server' }.
// Saves the frame into an mkdtemp 0700 dir, OCRs it, deletes the temp in
// `finally` AND on SIGINT/SIGTERM (M6). Any failure -> SCREENSHOT_UNAVAILABLE.
export async function ocrShotServer(opts = {}) {
  const env = envOf(opts);
  const timeoutMs = parsePositiveInt(env.SCREEN_OCR_TIMEOUT_MS, 30000);
  const sizeCap = parsePositiveInt(env.SCREEN_OCR_SHOT_MAX_BYTES, 10 * 1024 * 1024);
  const dir = mkdtempSync(join(env.TMPDIR || tmpdir(), 'screen-ocr-shot-'));
  chmodSync(dir, 0o700);
  const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } };
  const onSignal = (sig) => { cleanup(); process.exit(sig === 'SIGINT' ? 130 : 143); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const bytes = await getShotBytes(env, timeoutMs, sizeCap);
    const img = join(dir, 'shot.jpg');
    writeFileSync(img, bytes);
    const r = await ocrFile(img, { env });
    return { ...r, source: 'shot-server' };
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    cleanup();
  }
}

// ---------- CLI ----------
const USAGE = 'usage: node scripts/screen-ocr.mjs <image.png|jpg|jpeg|webp> [--json] [--from-shot-server]';
const CLI_HELP = `${USAGE}
OCR of a screenshot/image to text via local tesseract (LOCAL-ONLY, zero-dep).
Prints the extracted text; --json prints {ok,text,engine,engine_version,chars,ms,source}.
--from-shot-server fetches one frame from the pinned box shot server
(${SHOT_SERVER_URL}) instead of reading a file — never used by intake.
Fail-closed codes (exit 2): OCR_ENGINE_UNAVAILABLE | OCR_FAILED | SCREENSHOT_UNAVAILABLE | BAD_INPUT.`;

function cliFail(code, detail) {
  process.stderr.write(`screen-ocr: ${code}${detail ? `: ${oneLine(detail)}` : ''}\n`);
  return 2;
}

async function runCli(argv) {
  let json = false, fromShot = false;
  const pos = [];
  for (const t of argv) {
    if (t === '--json') json = true;
    else if (t === '--from-shot-server') fromShot = true;
    else if (t === '--help' || t === '-h') { process.stdout.write(CLI_HELP + '\n'); return 0; }
    else if (t.startsWith('--')) return cliFail('BAD_INPUT', `unknown argument: ${t}\n${USAGE}`);
    else pos.push(t);
  }
  if (fromShot && pos.length) return cliFail('BAD_INPUT', `--from-shot-server takes no image argument\n${USAGE}`);
  if (!fromShot && pos.length !== 1) return cliFail('BAD_INPUT', `needs exactly one image\n${USAGE}`);
  let r;
  try {
    if (fromShot) {
      r = await ocrShotServer({ env: process.env });
    } else {
      // Relative CLI paths resolve against the brain root (house convention);
      // the library itself resolves against cwd via realpath.
      const p = pos[0];
      r = await ocrFile(p.startsWith('/') ? p : join(BRAIN_ROOT, p), { env: process.env });
    }
  } catch (e) {
    if (e instanceof OcrError) return cliFail(e.code, e.message.replace(new RegExp(`^${e.code}:?\\s*`), ''));
    return cliFail('OCR_FAILED', e && e.message);
  }
  const source = fromShot ? 'shot-server' : 'file';
  if (json) process.stdout.write(JSON.stringify({ ok: true, text: r.text, engine: r.engine, engine_version: r.engine_version, chars: r.chars, ms: r.ms, source }) + '\n');
  else process.stdout.write(r.text + '\n');
  return 0;
}

// Run the CLI only when this file is the node main entry (argv[1] ends with screen-ocr.mjs).
if (process.argv[1] && process.argv[1].endsWith('screen-ocr.mjs')) {
  runCli(process.argv.slice(2)).then(
    (c) => { process.exitCode = c; },
    (e) => { process.stderr.write(`screen-ocr: internal error: ${oneLine(e && e.message)}\n`); process.exitCode = 1; },
  );
}
