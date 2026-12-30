#!/usr/bin/env node
// envelope — shared capture envelope builder. Every adapter ends here: normalized input in, markdown envelope out.
// Zero dependencies. Exit codes: 0 ok · 1 invalid input · 2 usage.
// Usage: node scripts/envelope.mjs <input.json|-> [--ocr <file>] [--ocr-error <word>] [--media-sha256 <hex>]
// Input: {source, captured_at (UTC ISO-8601), text?, url?, media_pointer?, comment?, client_uuid, ext?: {<extras>}}
// Envelope = YAML frontmatter + body. The body is blockquoted so captured text can never forge a frontmatter fence.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SOURCE_RE = /^[a-z][a-z0-9-]*$/;
const EXT_KEY_RE = /^[a-z][a-z0-9_]*$/;
const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32

export class EnvelopeError extends Error {}
const bad = (msg) => { throw new EnvelopeError(msg); };

// Canonical UTC timestamp: seconds precision, ms only when non-zero.
export function canonicalUtc(s) {
  if (typeof s !== 'string' || !UTC_RE.test(s)) bad(`captured_at must be UTC ISO-8601 ending in Z, got ${JSON.stringify(s)}`);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) bad(`captured_at is not a real date: ${s}`);
  return d.toISOString().replace('.000Z', 'Z');
}

function b32(n, len) {
  let out = '';
  for (let i = 0; i < len; i++) { out = B32[Number(n & 31n)] + out; n >>= 5n; }
  return out;
}
// Deterministic ULID: 48-bit ms timestamp from captured_at (sortable) + 80 random-looking bits from sha256(client_uuid).
// Same client_uuid + captured_at always yields the same id.
export function ulid(clientUuid, capturedAt) {
  const ms = BigInt(new Date(capturedAt).getTime());
  const h = createHash('sha256').update(clientUuid.toLowerCase()).digest();
  let r = 0n;
  for (let i = 0; i < 10; i++) r = (r << 8n) | BigInt(h[i]);
  return b32(ms, 10) + b32(r, 16);
}

function yamlValue(v, indent) {
  if (typeof v === 'string') return JSON.stringify(v); // JSON strings are valid YAML double-quoted scalars (one line, escapes intact)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v === null) return 'null';
  if (Array.isArray(v)) return JSON.stringify(v);
  if (typeof v === 'object') return '\n' + yamlMap(v, indent + 2);
  return bad(`unsupported extras value type: ${typeof v}`);
}
function yamlMap(obj, indent) {
  const pad = ' '.repeat(indent);
  return Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => {
    if (!EXT_KEY_RE.test(k)) bad(`extras key not allowed: ${JSON.stringify(k)} (use ${EXT_KEY_RE})`);
    const val = yamlValue(v, indent);
    return val.startsWith('\n') ? `${pad}${k}:${val}` : `${pad}${k}: ${val}`;
  }).join('\n');
}

const quote = (t) => t.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');

// opts: {ocr?: string, ocrError?: string, mediaSha256?: string}
export function buildEnvelope(input, opts = {}) {
  if (!input || typeof input !== 'object') bad('input must be a JSON object');
  const { source, text, url, media_pointer: mediaPointer, comment, ext } = input;
  if (typeof source !== 'string' || !SOURCE_RE.test(source)) bad(`source must match ${SOURCE_RE}`);
  const clientUuid = typeof input.client_uuid === 'string' ? input.client_uuid.toLowerCase() : '';
  if (!UUID_RE.test(clientUuid)) bad('client_uuid must be a UUID');
  const capturedAt = canonicalUtc(input.captured_at);
  for (const [k, v] of [['text', text], ['url', url], ['media_pointer', mediaPointer], ['comment', comment]]) {
    if (v !== undefined && typeof v !== 'string') bad(`${k} must be a string`);
  }
  const hasText = typeof text === 'string' && text.trim() !== '';
  if (!hasText && !url && !mediaPointer) bad('envelope needs at least one of text, url, media_pointer');
  if (ext !== undefined && (typeof ext !== 'object' || ext === null || Array.isArray(ext))) bad('ext must be an object');

  // text that came straight from the owner is stated; a capture that is only a pointer/URL is observed
  const srcConf = hasText ? 'stated' : 'observed';
  const fm = [
    '---',
    `id: ${ulid(clientUuid, capturedAt)}`,
    `captured_at: ${capturedAt}`,
    `source: ${source}`,
    `src_conf: ${srcConf}`,
    `client_uuid: ${JSON.stringify(clientUuid)}`,
  ];
  if (url) fm.push(`url: ${JSON.stringify(url)}`);
  if (mediaPointer) fm.push(`media_pointer: ${JSON.stringify(mediaPointer)}`);
  if (comment) fm.push(`comment: ${JSON.stringify(comment)}`); // v3.1: verbatim share-time comment; consolidate -> cmt:
  if (opts.mediaSha256) fm.push(`media_sha256: ${JSON.stringify(opts.mediaSha256)}`);

  const extBlock = {};
  if (ext && Object.keys(ext).length) extBlock[source] = ext; // extras live under ext.<source>
  if (opts.ocr && opts.ocr.trim()) extBlock.ocr = opts.ocr.replace(/\r\n?/g, '\n').trim();
  else if (opts.ocrError) extBlock.ocr_error = opts.ocrError;
  if (Object.keys(extBlock).length) fm.push('ext:', yamlMap(extBlock, 2));
  fm.push('---');

  const body = [];
  if (hasText) body.push(quote(text));
  if (url) body.push(quote(url));
  return fm.join('\n') + '\n' + (body.length ? body.join('\n\n') + '\n' : '');
}

// ---------- CLI ----------
function main(argv) {
  const flags = {}; const pos = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--help' || argv[i] === '-h') { console.log(HELP); return 0; }
    if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[++i]; else pos.push(argv[i]);
  }
  if (pos.length !== 1) { console.error(HELP); return 2; }
  try {
    const input = JSON.parse(readFileSync(pos[0] === '-' ? 0 : pos[0], 'utf8'));
    const ocr = flags.ocr ? readFileSync(flags.ocr, 'utf8') : undefined;
    process.stdout.write(buildEnvelope(input, { ocr, ocrError: flags['ocr-error'], mediaSha256: flags['media-sha256'] }));
    return 0;
  } catch (e) {
    if (!(e instanceof EnvelopeError) && !(e instanceof SyntaxError)) throw e;
    console.error(`envelope: ${e.message}`);
    return 1;
  }
}
const HELP = `envelope <input.json|-> [--ocr <file>] [--ocr-error <word>] [--media-sha256 <hex>]
Builds a capture envelope (markdown + YAML frontmatter) on stdout from
{source, captured_at, text?, url?, media_pointer?, comment?, client_uuid, ext?}.
id is a ULID derived from client_uuid + captured_at; extras go under ext.<source>; OCR under ext.ocr.`;

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
