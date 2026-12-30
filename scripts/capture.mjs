#!/usr/bin/env node
// capture — adapter runner + daily-dump sink used by .github/workflows/capture.yml.
// Zero dependencies. Exit codes: 0 ok · 1 invalid input · 2 usage.
//   normalize --adapter <name> --raw <raw.json> --out <input.json>   run an adapter; prints key=value lines (GITHUB_OUTPUT safe)
//   append --envelope <file>                                        dedupe + secret pass + write daily-dump/ or inbox/quarantine/
// Output values are only fixed words, UUIDs, validated paths and our own pattern labels — never captured text.
import { readFileSync, writeFileSync, appendFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UUID_RE, canonicalUtc, EnvelopeError } from './envelope.mjs';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const P = (...a) => join(ROOT, ...a);
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const ADAPTER_NAME_RE = /^[a-z][a-z0-9-]*$/;

// Same patterns as SECRET_PATTERNS in scripts/brain.mjs (brain.mjs runs main() on import, so they are duplicated, not imported).
// Keep in sync: whatever doctor flags in daily-dump/ must be caught here first.
const SECRET_PATTERNS = [
  ['openai-style key', /\bsk-(proj-|ant-)[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{20,}/],
  ['github token', /\bghp_[A-Za-z0-9]{10,}/],
  ['github pat', /github_pat_[A-Za-z0-9_]{10,}/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack token', /\bxox[bap]-[A-Za-z0-9-]{8,}/],
  ['private key block', /-----BEGIN [A-Z ]*(PRIVATE KEY|KEY BLOCK)?-----/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.?[A-Za-z0-9_-]*/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
  ['password assignment', /password\s*[:=]/i],
  ['totp secret', /otpauth:\/\//i],
];
// Returns Map(lineNo -> label). Never the matched text.
function scanSecrets(text) {
  const hits = new Map();
  text.split('\n').forEach((line, i) => {
    for (const [label, re] of SECRET_PATTERNS) if (re.test(line)) { hits.set(i + 1, label); return; }
  });
  return hits;
}

function vancouverDate(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

function frontmatterField(env, key) {
  const fm = env.split('\n---\n')[0];
  const m = fm.match(new RegExp(`^${key}: "?([^"\\n]+)"?$`, 'm'));
  return m ? m[1] : null;
}

function uuidExists(uuid) {
  const needle = `client_uuid: "${uuid}"`;
  for (const dir of [P('daily-dump'), P('inbox', 'quarantine')]) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.md') && read(join(dir, f)).split('\n').includes(needle)) return true;
    }
  }
  return false;
}

export function append(envelope) {
  const uuid = frontmatterField(envelope, 'client_uuid');
  const capturedAt = frontmatterField(envelope, 'captured_at');
  const id = frontmatterField(envelope, 'id');
  if (!uuid || !UUID_RE.test(uuid) || !id || !/^[0-9A-Z]{26}$/.test(id)) throw new EnvelopeError('envelope has no valid id/client_uuid');
  const date = vancouverDate(canonicalUtc(capturedAt));
  if (uuidExists(uuid)) return { status: 'duplicate', client_uuid: uuid };

  const hits = scanSecrets(envelope);
  if (hits.size) {
    const dest = P('inbox', 'quarantine', `${date}-${id}.md`);
    mkdirSync(dirname(dest), { recursive: true });
    const body = envelope.split('\n').map((l, i) => (hits.has(i + 1) ? `[REDACTED line ${i + 1}: ${hits.get(i + 1)}]` : l)).join('\n');
    // the redacted copy keeps client_uuid so a re-run dedupes instead of re-quarantining forever
    const kept = body.includes(`client_uuid: "${uuid}"`) ? body : body.replace(/^---\n/, `---\nclient_uuid: "${uuid}"\n`);
    writeFileSync(dest, kept.replace(/\n*$/, '\n') + `QUARANTINED: ${[...new Set(hits.values())].join(', ')} detected\n`);
    return { status: 'quarantined', client_uuid: uuid, path: `inbox/quarantine/${date}-${id}.md`, reason: [...new Set(hits.values())].join(',') };
  }

  const dest = P('daily-dump', `${date}.md`);
  mkdirSync(dirname(dest), { recursive: true });
  const sep = existsSync(dest) && read(dest).trim() ? '\n' : '';
  appendFileSync(dest, sep + envelope.replace(/\n*$/, '\n'));
  return { status: 'ingested', client_uuid: uuid, path: `daily-dump/${date}.md` };
}

export async function runAdapter(name, raw) {
  if (!ADAPTER_NAME_RE.test(name)) throw new EnvelopeError(`bad adapter name: ${name}`);
  const dir = P('adapters', name);
  const manifest = JSON.parse(read(join(dir, 'manifest.json')));
  for (const k of ['name', 'version', 'source', 'ext_namespace', 'normalize', 'dedupe']) if (manifest[k] === undefined) throw new EnvelopeError(`manifest.json missing "${k}"`);
  if (manifest.name !== name || manifest.dedupe !== 'client_uuid') throw new EnvelopeError('manifest name must match its directory and dedupe must be client_uuid');
  const mod = await import(pathToFileURL(join(dir, manifest.normalize)).href);
  const input = mod.normalize(raw, {});
  if (input.source !== manifest.source) throw new EnvelopeError(`normalize returned source "${input.source}", manifest says "${manifest.source}"`);
  return input;
}

const emit = (o) => { for (const [k, v] of Object.entries(o)) console.log(`${k}=${v}`); };
const HELP = `capture normalize --adapter <name> --raw <raw.json> --out <input.json>
capture append --envelope <file>
normalize runs adapters/<name>/normalize.mjs and writes envelope input; prints has_media, media_path.
append dedupes on client_uuid, scans for secrets, then writes daily-dump/YYYY-MM-DD.md (America/Vancouver
date) or a redacted copy in inbox/quarantine/; prints status=ingested|duplicate|quarantined.`;

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') { console.log(HELP); return cmd ? 0 : 2; }
  const f = {};
  for (let i = 0; i < rest.length; i += 2) f[rest[i].replace(/^--/, '')] = rest[i + 1];
  try {
    if (cmd === 'normalize' && f.adapter && f.raw && f.out) {
      const input = await runAdapter(f.adapter, JSON.parse(read(f.raw)));
      writeFileSync(f.out, JSON.stringify(input));
      const mp = input.media_pointer ? input.media_pointer.split('/').slice(1).join('/') : '';
      emit({ has_media: !!mp, media_path: mp, client_uuid: input.client_uuid });
      return 0;
    }
    if (cmd === 'append' && f.envelope) { emit(append(read(f.envelope))); return 0; }
    console.error(HELP);
    return 2;
  } catch (e) {
    if (!(e instanceof EnvelopeError) && !(e instanceof SyntaxError) && e.code !== 'ENOENT') throw e;
    console.error(`capture: ${e.message}`);
    return 1;
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
