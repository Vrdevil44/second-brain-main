#!/usr/bin/env node
// pull-calendar — Google Calendar -> inbox/ proposals (BUILD-PLAN Week 8). Node builtins only.
// Window: last 7 days .. next 30 days (America/Vancouver dates) unless --since/--until. One proposal per event, with attendee and outcome slots.
// PRIVACY: events with visibility private/confidential get title + date only — no attendees, times, location or description, no emails.
//   --since <YYYY-MM-DD>  --until <YYYY-MM-DD>   window (until is inclusive)       --calendar <id>   default 'primary'
//   --dry-run (default) · --apply (write proposals + .brain/pull-calendar-seen.json) · --json
//   --target <page>  knowledge page id the proposals target (default proj-second-brain)
//   --auth | --auth-finish '<url>' [--port n]   OAuth consent flow (owner completes it in a browser)
//   --fixture <dir>  read Calendar-API-shaped *.json events instead of calling Google (tests)
// Dedupe: event id in .brain/pull-calendar-seen.json (an edited event is NOT re-imported). Secret/injection hit -> inbox/quarantine/ stub.
// Env: BRAIN_ROOT, BRAIN_NOW. Exit: 0 ok · 1 error · 2 usage.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  PullError, now, vanDate, vanHHMM, addDays, isYmd, parseArgs, scanText, oneLine, slugId, loadSeen, saveSeen,
  buildProposal, writeProposal, writeQuarantine, accessToken, apiGet, apiBase, runAuth,
} from './pull-lib.mjs';

const SOURCE = 'calendar';
const SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const SPEC = { val: ['since', 'until', 'calendar', 'target', 'fixture', 'port', 'auth-finish'], bool: ['dry-run', 'apply', 'json', 'auth', 'help'] };
const HELP = readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n');

const isPrivate = (e) => e.visibility === 'private' || e.visibility === 'confidential';
const startOf = (e) => e.start?.dateTime || e.start?.date || '';
const dayOf = (e) => (e.start?.date ? e.start.date : startOf(e) ? vanDate(new Date(startOf(e))) : '');
const timeOf = (e) => (e.start?.dateTime ? `${vanHHMM(new Date(e.start.dateTime)).replace(/(\d\d)(\d\d)/, '$1:$2')} PT` : 'all day');
// displayName preferred; email only when there is no name. Self and resource rooms are skipped.
const people = (e) => (e.attendees || []).filter((a) => !a.self && !a.resource).map((a) => oneLine(a.displayName || a.email || '', 40)).filter(Boolean);

export function toProposal(e, { target, today }) {
  const day = dayOf(e);
  const title = oneLine(e.summary || '(untitled)', 120);
  const past = day < today;
  let text;
  if (isPrivate(e)) text = `Private calendar event "${title}" on ${day}.`;
  else {
    const who = people(e);
    const where = e.location ? `; where: ${oneLine(e.location, 80)}` : '';
    text = `Calendar event "${title}" on ${day} ${timeOf(e)}${where}; attendees: ${who.length ? who.slice(0, 12).join(', ') : 'none listed'}; outcome: ${past ? 'unrecorded (add what was decided)' : 'pending'}.`;
  }
  return buildProposal({ target, recorded: today, validFrom: day, text: oneLine(text, 700), key: `calendar-${slugId(e.id)}`, ev: `calendar:${e.id}` });
}

function loadFixture(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}
async function fetchEvents({ calendar, since, until }) {
  const tok = await accessToken(SOURCE);
  const base = apiBase('https://www.googleapis.com/calendar/v3');
  const out = []; let pageToken = '';
  do {
    const q = new URLSearchParams({
      timeMin: new Date(`${since}T00:00:00Z`).toISOString(), timeMax: new Date(`${addDays(until, 1)}T00:00:00Z`).toISOString(),
      singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
    });
    if (pageToken) q.set('pageToken', pageToken);
    const page = await apiGet(`${base}/calendars/${encodeURIComponent(calendar)}/events?${q}`, tok);
    out.push(...(page.items || []));
    pageToken = page.nextPageToken || '';
  } while (pageToken);
  return out;
}

export async function run(argv, say = console.log) {
  const { flags } = parseArgs(argv, SPEC);
  if (flags.help) { say(HELP); return 0; }
  if (flags.auth || flags['auth-finish']) { await runAuth(SOURCE, SCOPE, flags, say); return 0; }
  const when = now(); const today = vanDate(when); const hhmm = vanHHMM(when);
  const since = flags.since || addDays(today, -7);
  const until = flags.until || addDays(today, 30);
  if (!isYmd(since) || !isYmd(until)) throw new PullError('--since/--until must be YYYY-MM-DD', 2);
  if (since > until) throw new PullError('--since is after --until', 2);
  const target = flags.target || 'proj-second-brain';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(target)) throw new PullError('--target must be a page id', 2);
  const apply = !!flags.apply;
  const seen = loadSeen(SOURCE);

  const raw = flags.fixture || process.env.PULL_FIXTURE_DIR
    ? loadFixture(flags.fixture || process.env.PULL_FIXTURE_DIR)
    : await fetchEvents({ calendar: flags.calendar || 'primary', since, until });

  const rep = { source: SOURCE, mode: apply ? 'apply' : 'dry-run', since, until, target, imported: [], quarantined: [], skipped_seen: 0, filtered_window: 0, skipped_cancelled: 0 };
  for (const e of raw.slice().sort((a, b) => (startOf(a) < startOf(b) ? -1 : 1))) {
    if (!e.id) continue;
    if (e.status === 'cancelled') { rep.skipped_cancelled++; continue; }
    const day = dayOf(e);
    if (!day || day < since || day > until) { rep.filtered_window++; continue; } // local re-check, also covers fixtures
    if (seen.ids[e.id]) { rep.skipped_seen++; continue; }
    // scan EVERYTHING on the event, including fields a private event would drop: a secret anywhere means the event is not trusted
    const bad = scanText(JSON.stringify([e.summary, e.description, e.location, (e.attendees || []).map((a) => [a.displayName, a.email])]));
    if (bad) {
      const file = apply ? writeQuarantine({ source: SOURCE, id: e.id, reason: bad, today }) : null;
      rep.quarantined.push({ id: e.id, reason: bad, file });
      if (apply) seen.ids[e.id] = { on: today, outcome: 'quarantined' };
      continue;
    }
    const file = apply ? writeProposal({ source: SOURCE, id: e.id, content: toProposal(e, { target, today }), today, hhmm }) : null;
    rep.imported.push({ id: e.id, title: oneLine(e.summary || '(untitled)', 80), day, private: isPrivate(e), file });
    if (apply) seen.ids[e.id] = { on: today, outcome: 'proposed' };
  }
  if (apply) saveSeen(SOURCE, seen);

  if (flags.json) say(JSON.stringify(rep, null, 2));
  else {
    say(`pull-calendar (${rep.mode}) ${since}..${until} -> ${target}`);
    for (const i of rep.imported) say(`  ${apply ? 'wrote' : 'would write'} ${i.file || `proposal for ${i.id}`}  ${i.day} "${i.title}"${i.private ? ' [private: title only]' : ''}`);
    for (const q of rep.quarantined) say(`  QUARANTINED ${q.id}: ${q.reason}${q.file ? ` -> ${q.file}` : ''} (content never written)`);
    say(`  ${rep.imported.length} new · ${rep.quarantined.length} quarantined · ${rep.skipped_seen} already seen · ${rep.filtered_window} outside window · ${rep.skipped_cancelled} cancelled`);
    if (!apply) say('  dry-run: nothing written. Re-run with --apply.');
  }
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  run(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    console.error(`pull-calendar: ${e.message}`);
    process.exit(e instanceof PullError ? e.code : 1);
  });
}
