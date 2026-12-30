// pull-lib — shared plumbing for the Week 8 pull scripts (pull-gmail.mjs, pull-calendar.mjs). Node builtins only.
// Pull = scheduled import from a Google source into inbox/ as fact-v1 PROPOSALS (SYNC.md: nothing here writes knowledge pages).
// Imported content is attacker-shaped text: it is secret/injection-scanned before anything is written; a hit quarantines
// (id + reason only, never the content) and the id is marked seen so a rerun does not re-quarantine forever.
// Env: BRAIN_ROOT, BRAIN_NOW (ISO, tests), GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN_<GMAIL|CALENDAR>,
//      PULL_API_BASE / PULL_TOKEN_URL (tests: point at a loopback mock; plain http is only allowed for 127.0.0.1).
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import https from 'node:https';
import http from 'node:http';

export const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
export const P = (...a) => join(ROOT, ...a);
export const now = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
export class PullError extends Error { constructor(msg, code = 1) { super(msg); this.code = code; } }

// ---------- dates ----------
const vanParts = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).formatToParts(d).map((x) => [x.type, x.value]));
export const vanDate = (d) => { const p = vanParts(d); return `${p.year}-${p.month}-${p.day}`; };
export const vanHHMM = (d) => { const p = vanParts(d); return `${p.hour}${p.minute}`; };
export const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

// ---------- args ----------
// spec: { val: [...flags taking a value], bool: [...] } -> { flags, rest }
export function parseArgs(argv, spec) {
  const flags = {}; const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!t.startsWith('--')) { rest.push(t); continue; }
    const [k, inline] = t.slice(2).split(/=(.*)/s);
    if (spec.bool.includes(k)) flags[k] = true;
    else if (spec.val.includes(k)) {
      const v = inline !== undefined ? inline : argv[++i];
      if (v === undefined || v.startsWith('--')) throw new PullError(`--${k} needs a value`, 2);
      flags[k] = v;
    } else throw new PullError(`unknown flag --${k}`, 2);
  }
  if (flags.apply && flags['dry-run']) throw new PullError('--apply and --dry-run are mutually exclusive', 2);
  return { flags, rest };
}

// ---------- scanning (same families as SECRET_PATTERNS / INJECTION in scripts/brain.mjs; brain.mjs runs main() on import, so duplicated) ----------
const SECRET_PATTERNS = [
  ['openai-style key', /\bsk-(proj-|ant-)[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{20,}/],
  ['github token', /\bghp_[A-Za-z0-9]{10,}/],
  ['github pat', /github_pat_[A-Za-z0-9_]{10,}/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['slack token', /\bxox[bap]-[A-Za-z0-9-]{8,}/],
  ['google api key', /\bAIza[0-9A-Za-z_-]{30,}/],
  ['google oauth token', /\bya29\.[A-Za-z0-9_-]{16,}|\b1\/\/[0-9A-Za-z_-]{30,}/],
  ['private key block', /-----BEGIN [A-Z ]*(PRIVATE KEY|KEY BLOCK)?-----/],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.?[A-Za-z0-9_-]*/],
  ['bearer token', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/],
  ['password assignment', /password\s*[:=]/i],
  ['totp secret', /otpauth:\/\//i],
];
const INJECTION = [
  /ignore\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier)\s+(instructions?|rules|messages?|context|prompts?)/i,
  /disregard\s+(all\s+|any\s+|the\s+)?(previous|prior|above|system|instructions?)/i,
  /\byou\s+are\s+now\b/i,
  /\bsystem\s+prompt\b/i,
  /^\s*(system|assistant)\s*:/im,
  /\bnew\s+instructions?\b/i,
  /<\/?(system|instructions?|tool_call|function_call)\b/i,
  /\boverride\s+(the\s+)?(rules|instructions|safety)/i,
  /do\s+not\s+(tell|inform)\s+(the\s+)?(user|owner|maintainer)/i,
];
// Returns a reason label or null. Never the matched text.
export function scanText(text) {
  for (const line of String(text).replace(/\r\n/g, '\n').split('\n')) {
    for (const [label, re] of SECRET_PATTERNS) if (re.test(line)) return label;
  }
  const t = String(text);
  if (INJECTION.some((re) => re.test(t))) return 'instruction-like text';
  return null;
}

// one-line, pipe-free, length-capped text safe to put between the two `|` of a fact line
export function oneLine(s, max) {
  const t = String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').replace(/```|~~~/g, "'''").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
export const slugId = (id) => {
  const s = String(id).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s && s.length <= 40 ? s : createHash('sha1').update(String(id)).digest('hex').slice(0, 16);
};

// ---------- seen store + writers ----------
export const loadSeen = (source) => {
  const f = P('.brain', `pull-${source}-seen.json`);
  if (!existsSync(f)) return { ids: {} };
  try { const j = JSON.parse(readFileSync(f, 'utf8')); return { ids: j.ids || {} }; } catch { throw new PullError(`${f} is not valid JSON; fix or remove it`); }
};
export const saveSeen = (source, seen) => {
  mkdirSync(P('.brain'), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(seen.ids).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(P('.brain', `pull-${source}-seen.json`), `${JSON.stringify({ ids: sorted }, null, 2)}\n`);
};

// fact-v1 proposal (schema/fact.v1.md). src muse = automation runtime; conf observed = machine-read, not stated by him.
export function buildProposal({ target, recorded, validFrom, text, key, ev }) {
  return `---\ntarget: ${target}\n---\n\nrecorded:${recorded} valid:${validFrom}..none status:active | ${text} | src:muse conf:observed key:${key} ev:${ev}\n`;
}
export function writeProposal({ source, id, content, today, hhmm }) {
  const name = `${today}-${hhmm}-muse-${source}-${slugId(id)}.md`;
  mkdirSync(P('inbox'), { recursive: true });
  writeFileSync(P('inbox', name), content, { flag: 'wx' });
  return `inbox/${name}`;
}
export function writeQuarantine({ source, id, reason, today }) {
  mkdirSync(P('inbox', 'quarantine'), { recursive: true });
  const name = `${today}-pull-${source}-${slugId(id)}.md`;
  writeFileSync(P('inbox', 'quarantine', name), `QUARANTINED pull-${source} item ${id}: ${reason} detected\n(content not stored; nothing from the item was written to the brain)\n`);
  return `inbox/quarantine/${name}`;
}

// ---------- HTTP ----------
function request(urlStr, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(urlStr);
  const loopback = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  if (u.protocol !== 'https:' && !loopback) throw new PullError(`refusing non-https URL ${u.origin}`);
  const lib = loopback ? http : https;
  return new Promise((res, rej) => {
    const r = lib.request(u, { method, headers, timeout: 30000 }, (resp) => {
      const chunks = []; resp.on('data', (c) => chunks.push(c));
      resp.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
        res({ status: resp.statusCode, json, text });
      });
    });
    r.on('timeout', () => r.destroy(new Error('request timed out')));
    r.on('error', rej);
    if (body) r.write(body);
    r.end();
  });
}
const form = (o) => new URLSearchParams(o).toString();
const TOKEN_URL = () => process.env.PULL_TOKEN_URL || 'https://oauth2.googleapis.com/token';
export const apiBase = (dflt) => process.env.PULL_API_BASE || dflt;

export async function apiGet(url, accessToken) {
  const r = await request(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
  // error bodies are summarized by status + Google's error code only
  if (r.status !== 200) throw new PullError(`Google API ${r.status} ${r.json?.error?.status || r.json?.error || ''} for ${new URL(url).pathname}`.trim());
  return r.json;
}

// ---------- OAuth2 (installed-app flow, PKCE) ----------
// client:  env GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET, else .brain/google-oauth-client.json ({client_id, client_secret} or Google's {installed:{...}})
// token:   env GOOGLE_REFRESH_TOKEN_<SOURCE> (CI), else .brain/google-token-<source>.json (gitignored, 0600)
export function loadClient() {
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) return { client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET };
  const f = P('.brain', 'google-oauth-client.json');
  if (!existsSync(f)) throw new PullError('no OAuth client: set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET or save the client JSON to .brain/google-oauth-client.json (docs/pull-setup.md step 3)');
  const j = JSON.parse(readFileSync(f, 'utf8')); const c = j.installed || j.web || j;
  if (!c.client_id || !c.client_secret) throw new PullError('.brain/google-oauth-client.json lacks client_id/client_secret');
  return { client_id: c.client_id, client_secret: c.client_secret };
}
const tokenFile = (source) => P('.brain', `google-token-${source}.json`);
const pendingFile = (source) => P('.brain', `google-auth-pending-${source}.json`);
function loadRefreshToken(source) {
  const env = process.env[`GOOGLE_REFRESH_TOKEN_${source.toUpperCase()}`];
  if (env) return env;
  if (existsSync(tokenFile(source))) return JSON.parse(readFileSync(tokenFile(source), 'utf8')).refresh_token;
  throw new PullError(`not authorized: run \`node scripts/pull-${source}.mjs --auth\` (docs/pull-setup.md step 4), or set GOOGLE_REFRESH_TOKEN_${source.toUpperCase()}`);
}
export async function accessToken(source) {
  const c = loadClient();
  const r = await request(TOKEN_URL(), {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ client_id: c.client_id, client_secret: c.client_secret, refresh_token: loadRefreshToken(source), grant_type: 'refresh_token' }),
  });
  if (r.status !== 200 || !r.json?.access_token) {
    const why = r.json?.error === 'invalid_grant' ? ' (refresh token revoked/expired: is the OAuth app set to Production? re-run --auth)' : '';
    throw new PullError(`token refresh failed: ${r.json?.error || r.status}${why}`);
  }
  return r.json.access_token;
}

const b64u = (b) => b.toString('base64url');
const REDIRECT = (port) => `http://127.0.0.1:${port}/`;
function consentUrl(source, scope, port) {
  const c = loadClient();
  const verifier = b64u(randomBytes(48)); const state = b64u(randomBytes(16));
  mkdirSync(P('.brain'), { recursive: true });
  writeFileSync(pendingFile(source), JSON.stringify({ verifier, state, port }), { mode: 0o600 });
  const q = form({
    client_id: c.client_id, redirect_uri: REDIRECT(port), response_type: 'code', scope, access_type: 'offline', prompt: 'consent', state,
    code_challenge: b64u(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}
async function exchange(source, codeOrUrl) {
  if (!existsSync(pendingFile(source))) throw new PullError(`no pending auth for ${source}: run --auth first`);
  const pend = JSON.parse(readFileSync(pendingFile(source), 'utf8'));
  let code = codeOrUrl;
  if (/^https?:\/\//.test(codeOrUrl)) {
    const u = new URL(codeOrUrl);
    if (u.searchParams.get('state') !== pend.state) throw new PullError('OAuth state mismatch; start over with --auth');
    code = u.searchParams.get('code');
    if (!code) throw new PullError(`consent failed: ${u.searchParams.get('error') || 'no code in redirect'}`);
  }
  const c = loadClient();
  const r = await request(TOKEN_URL(), {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form({ client_id: c.client_id, client_secret: c.client_secret, code, code_verifier: pend.verifier, grant_type: 'authorization_code', redirect_uri: REDIRECT(pend.port) }),
  });
  if (r.status !== 200 || !r.json?.refresh_token) throw new PullError(`code exchange failed: ${r.json?.error || r.status}${r.json && !r.json.refresh_token ? ' (no refresh_token: revoke the app at myaccount.google.com/permissions and retry)' : ''}`);
  writeFileSync(tokenFile(source), `${JSON.stringify({ refresh_token: r.json.refresh_token, scope: r.json.scope, obtained: now().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tokenFile(source), 0o600);
  writeFileSync(pendingFile(source), '{}');
  return tokenFile(source);
}
// --auth: print the consent URL, listen on loopback for the redirect. Headless: open the URL anywhere, then if the redirect
// can't reach this machine, copy the failed-redirect URL from the browser bar into `--auth-finish '<url>'`.
export async function runAuth(source, scope, flags, say) {
  const port = Number(flags.port || 53682);
  if (flags['auth-finish']) { say(`saved ${await exchange(source, flags['auth-finish'])}`); return; }
  const url = consentUrl(source, scope, port);
  say(`Open this URL in a browser, sign in, and approve (scope: ${scope}):\n\n${url}\n`);
  say(`Waiting up to 10 min for the redirect on ${REDIRECT(port)} ... (headless? after approving, paste the final URL: node scripts/pull-${source}.mjs --auth-finish '<url>')`);
  const done = await new Promise((res, rej) => {
    const srv = http.createServer((req, resp) => {
      resp.end('Authorized. You can close this tab.');
      srv.close(); clearTimeout(timer);
      exchange(source, `http://127.0.0.1:${port}${req.url}`).then(res, rej);
    });
    const timer = setTimeout(() => { srv.close(); rej(new PullError('timed out waiting for consent; re-run --auth')); }, 600000);
    srv.on('error', rej);
    srv.listen(port, '127.0.0.1');
  });
  say(`saved ${done}`);
}
