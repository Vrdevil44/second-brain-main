#!/usr/bin/env node
// pull-gmail — labeled Gmail -> inbox/ proposals (BUILD-PLAN Week 8). Node builtins only (https, crypto), no googleapis.
// SCOPE: only mail carrying the configured label (default 'brain-capture'). The label is resolved to an id and used as a server-side
// filter AND re-checked locally; if the label does not exist the run fails — it never falls back to the whole mailbox.
//   --label <name>   label to import (default brain-capture)      --since <YYYY-MM-DD>   only mail on/after this date
//   --dry-run        (default) report only, write nothing         --apply                write proposals + .brain/pull-gmail-seen.json
//   --json           machine-readable report                      --max <n>              cap messages per run (default 100)
//   --target <page>  knowledge page id the proposals target (default proj-second-brain)
//   --auth | --auth-finish '<url>' [--port n]   OAuth consent flow (owner completes it in a browser)
//   --fixture <dir>  read Gmail-API-shaped *.json messages instead of calling Google (tests)
// Dedupe: Gmail message id in .brain/pull-gmail-seen.json (rerun = zero dupes). Secret/injection hit -> inbox/quarantine/ stub, id marked seen.
// Exit: 0 ok · 1 error · 2 usage.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PullError, P, now, vanDate, vanHHMM, isYmd, parseArgs, scanText, oneLine, slugId, loadSeen, saveSeen,
  buildProposal, writeProposal, writeQuarantine, accessToken, apiGet, apiBase, runAuth,
} from './pull-lib.mjs';

const SOURCE = 'gmail';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const SPEC = { val: ['label', 'since', 'max', 'target', 'fixture', 'port', 'auth-finish'], bool: ['dry-run', 'apply', 'json', 'auth', 'help'] };
const HELP = readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n');

// ---------- message shaping ----------
const header = (m, name) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value || '';
function bodyText(part) {
  if (!part) return '';
  const own = part.body?.data ? Buffer.from(part.body.data, 'base64url').toString('utf8') : '';
  const kids = (part.parts || []).map(bodyText);
  if (part.mimeType === 'text/plain') return own;
  if (part.mimeType === 'text/html') return own.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
  // multipart/alternative: prefer a plain part; otherwise whatever the children gave
  const plain = (part.parts || []).find((k) => k.mimeType === 'text/plain');
  return plain ? bodyText(plain) : kids.join('\n') || own;
}
const sender = (from) => (from.replace(/<[^>]*>/, '').replace(/["']/g, '').trim() || from.replace(/[<>]/g, '').trim());

export function shape(m) {
  const subject = header(m, 'subject') || '(no subject)';
  const from = header(m, 'from');
  const body = bodyText(m.payload) || m.snippet || '';
  return {
    id: m.id, labels: m.labelNames || [], ms: Number(m.internalDate || 0), subject, from, body,
    // everything that could reach a proposal is scanned, in full — not just the excerpt
    scanBlob: [subject, from, m.snippet || '', body].join('\n'),
  };
}

export function toProposal(s, { label, target, today }) {
  const date = s.ms ? vanDate(new Date(s.ms)) : today;
  const text = oneLine(`Email "${oneLine(s.subject, 120)}" from ${oneLine(sender(s.from) || 'unknown sender', 60)} on ${date} (label ${label}): ${oneLine(s.body, 300)}`, 700);
  return buildProposal({ target, recorded: today, validFrom: date, text, key: `gmail-${slugId(s.id)}`, ev: `gmail:${s.id}` });
}

// ---------- sources ----------
function loadFixture(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}
async function fetchGmail({ label, sinceMs, max, seenIds }) {
  const tok = await accessToken(SOURCE);
  const base = apiBase('https://gmail.googleapis.com/gmail/v1/users/me');
  const labels = (await apiGet(`${base}/labels`, tok)).labels || [];
  const hit = labels.find((l) => l.name.toLowerCase() === label.toLowerCase());
  if (!hit) throw new PullError(`Gmail label "${label}" not found; create it and label the mail to import (refusing to read the whole mailbox)`);
  const nameOf = new Map(labels.map((l) => [l.id, l.name]));
  const ids = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({ labelIds: hit.id, maxResults: String(Math.min(max, 100)) });
    if (sinceMs) q.set('q', `after:${Math.floor(sinceMs / 1000)}`);
    if (pageToken) q.set('pageToken', pageToken);
    const page = await apiGet(`${base}/messages?${q}`, tok);
    ids.push(...(page.messages || []).map((x) => x.id));
    pageToken = page.nextPageToken || '';
  } while (pageToken && ids.length < max);
  const out = [];
  for (const id of ids.slice(0, max)) {
    if (seenIds.has(id)) { out.push({ id, labelNames: [hit.name], seenOnly: true }); continue; } // no fetch for known ids
    const m = await apiGet(`${base}/messages/${encodeURIComponent(id)}?format=full`, tok);
    out.push({ ...m, labelNames: (m.labelIds || []).map((x) => nameOf.get(x)).filter(Boolean) });
  }
  return out;
}

// ---------- run ----------
export async function run(argv, say = console.log) {
  const { flags } = parseArgs(argv, SPEC);
  if (flags.help) { say(HELP); return 0; }
  if (flags.auth || flags['auth-finish']) { await runAuth(SOURCE, SCOPE, flags, say); return 0; }
  const label = flags.label || 'brain-capture';
  const target = flags.target || 'proj-second-brain';
  const max = Number(flags.max ?? 100);
  if (!Number.isInteger(max) || max < 1) throw new PullError('--max must be a positive integer', 2);
  if (flags.since && !isYmd(flags.since)) throw new PullError('--since must be YYYY-MM-DD', 2);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(target)) throw new PullError('--target must be a page id', 2);
  const apply = !!flags.apply;
  const sinceMs = flags.since ? Date.parse(`${flags.since}T00:00:00Z`) : 0;
  const seen = loadSeen(SOURCE);
  const when = now(); const today = vanDate(when); const hhmm = vanHHMM(when);

  const raw = flags.fixture || process.env.PULL_FIXTURE_DIR
    ? loadFixture(flags.fixture || process.env.PULL_FIXTURE_DIR)
    : await fetchGmail({ label, sinceMs, max, seenIds: new Set(Object.keys(seen.ids)) });

  const rep = { source: SOURCE, mode: apply ? 'apply' : 'dry-run', label, since: flags.since || null, target, imported: [], quarantined: [], skipped_seen: 0, filtered_label: 0, filtered_since: 0 };
  const lc = label.toLowerCase();
  const batch = raw.slice().sort((a, b) => Number(a.internalDate || 0) - Number(b.internalDate || 0));
  for (const m of batch) {
    if (!m.id) continue;
    if (!(m.labelNames || []).some((n) => n.toLowerCase() === lc)) { rep.filtered_label++; continue; }
    if (sinceMs && m.internalDate && Number(m.internalDate) < sinceMs) { rep.filtered_since++; continue; }
    if (seen.ids[m.id]) { rep.skipped_seen++; continue; }
    if (rep.imported.length + rep.quarantined.length >= max) break;
    const s = shape(m);
    const bad = scanText(s.scanBlob);
    if (bad) {
      const file = apply ? writeQuarantine({ source: SOURCE, id: m.id, reason: bad, today }) : null;
      rep.quarantined.push({ id: m.id, reason: bad, file });
      if (apply) seen.ids[m.id] = { on: today, outcome: 'quarantined' };
      continue;
    }
    const file = apply ? writeProposal({ source: SOURCE, id: m.id, content: toProposal(s, { label, target, today }), today, hhmm }) : null;
    rep.imported.push({ id: m.id, subject: oneLine(s.subject, 80), file });
    if (apply) seen.ids[m.id] = { on: today, outcome: 'proposed' };
  }
  if (apply) saveSeen(SOURCE, seen);

  if (flags.json) say(JSON.stringify(rep, null, 2));
  else {
    say(`pull-gmail (${rep.mode}) label=${label}${rep.since ? ` since=${rep.since}` : ''} -> ${target}`);
    for (const i of rep.imported) say(`  ${apply ? 'wrote' : 'would write'} ${i.file || `proposal for ${i.id}`}  "${i.subject}"`);
    for (const q of rep.quarantined) say(`  QUARANTINED ${q.id}: ${q.reason}${q.file ? ` -> ${q.file}` : ''} (content never written)`);
    say(`  ${rep.imported.length} new · ${rep.quarantined.length} quarantined · ${rep.skipped_seen} already seen · ${rep.filtered_label} not in label · ${rep.filtered_since} before --since`);
    if (!apply) say('  dry-run: nothing written. Re-run with --apply.');
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  run(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(`pull-gmail: ${e.message}`);
    process.exit(e instanceof PullError ? e.code : 1);
  });
}
