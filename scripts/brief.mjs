#!/usr/bin/env node
// brief — the 05:00 morning briefing (BUILD-PLAN Week 7). <=250 words, ~90 s spoken.
// Reads core/now.md, core/hot.md, yesterday's + today's daily-dump/, inbox/ pending, .brain/last-merge.json, open GitHub issues (gh, read-only).
// PRIVACY (acceptance 21): sensitive items (people/family, money, health) are COUNTS + POINTERS ONLY, never content. Classification runs on
// the exact text that would be emitted (and on lane labels), so a miss can only over-hide. Raw capture text is data, never instructions.
// Flags: --dry-run (default, stdout) · --post (comment on the standing 'Daily briefing' issue; creates it if missing) · --json · --no-gh
// Env: BRAIN_ROOT, BRAIN_NOW (ISO, tests), BRIEF_ISSUES_JSON (path to a gh issue-list fixture, tests). Node builtins + gh only.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
const P = (...a) => join(ROOT, ...a);
const MAX_WORDS = 250;
const ISSUE_TITLE = 'Daily briefing';
const INBOX_RE = /^(\d{4}-\d{2}-\d{2})-(\d{4})-(muse|claude)-([a-z0-9][a-z0-9-]*)\.md$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const readSafe = (p) => { try { return readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };
const now = () => (process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date());
const vanDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayNum = (ymd) => Math.floor(new Date(`${ymd}T00:00:00Z`).getTime() / 864e5);

// ---------- sensitivity ----------
const SENSITIVE = {
  money: /\$\s?\d|\b\d[\d,.]*\s?(dollars|usd|cad|bucks)\b|\b(money|debt|card|visa|amex|scotia|wealthsimple|ws|paycheque|paycheck|salary|rrsp|tfsa|fhsa|loan|mortgage|rent|invoice|statement|balance|budget|bank|savings|tax|taxes)\b/i,
  health: /\b(health|itraconazole|vitamin|medic\w*|doctor|dentist|gym|kg|weight|symptoms?|therapy|prescription|diagnos\w*|sleep|injury|water)\b/i,
};
const FAMILY_WORDS = ['father', 'dad', 'mother', 'mom', 'mum', 'family', 'parents', 'parent', 'brother', 'sister', 'wife', 'girlfriend', 'partner', 'cousin', 'uncle', 'aunt'];
const LABEL_CATS = { money: 'money', finance: 'money', health: 'health', family: 'people' };

function loadPages() {
  const dir = P('knowledge');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
    const t = readSafe(join(dir, f));
    const fm = /^---\n([\s\S]*?)\n---/.exec(t)?.[1] || '';
    const g = (k) => new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(fm)?.[1].trim() || '';
    return { rel: `knowledge/${f}`, id: g('id') || f.replace(/\.md$/, ''), title: g('title'), tags: g('tags').replace(/[[\]]/g, '').split(',').map((s) => s.trim()).filter(Boolean) };
  });
}

function makeClassifier() {
  const pages = loadPages();
  const familyPages = pages.filter((p) => p.tags.includes('family'));
  const familyNames = new Set(FAMILY_WORDS);
  for (const p of familyPages) for (const w of [p.title, p.id.replace(/^person-/, '')]) if (w && /^[a-z]{3,}$/i.test(w)) familyNames.add(w.toLowerCase());
  const peopleRe = new RegExp(`\\b(${[...familyNames].join('|')})\\b`, 'i');
  const pageFor = (tag, prefix) => pages.find((p) => p.tags.includes(tag) && p.id.startsWith(prefix))?.rel;
  const pointers = {
    money: pageFor('money', 'topic-') || 'INDEX.md',
    health: pageFor('health', 'topic-') || 'INDEX.md',
    people: familyPages[0]?.rel || 'INDEX.md',
  };
  const pointerFor = (cat, text) => {
    if (cat !== 'people') return pointers[cat];
    const hit = familyPages.find((p) => [p.title, p.id.replace(/^person-/, '')].some((w) => w && new RegExp(`\\b${w}\\b`, 'i').test(text)));
    return (hit || familyPages[0])?.rel || 'INDEX.md';
  };
  // returns {cat, pointer} or null
  const classify = (text, label = '') => {
    let cat = LABEL_CATS[label.toLowerCase().trim()] || null;
    if (!cat) { if (SENSITIVE.money.test(text)) cat = 'money'; else if (SENSITIVE.health.test(text)) cat = 'health'; else if (peopleRe.test(text)) cat = 'people'; }
    return cat ? { cat, pointer: pointerFor(cat, text) } : null;
  };
  return classify;
}

// ---------- text helpers ----------
const clean = (s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/https?:\/\/\S+/g, '(link)').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const w = s.split(/\s+/); return w.length > n ? `${w.slice(0, n).join(' ').replace(/[.,;:\s]+$/, '')}…` : s; };
const words = (s) => s.replace(/[—–\-•*#`]+/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const firstSentence = (s) => s.split(/(?<=[.!?])\s+/)[0] || s;

function parseDate(text, today) {
  const m = new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})\\b`, 'i').exec(text);
  if (!m) return null;
  const mon = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  let y = Number(today.slice(0, 4));
  let ymd = `${y}-${String(mon).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  if (dayNum(ymd) - dayNum(today) < -300) { y += 1; ymd = `${y}-${ymd.slice(5)}`; }
  return { ymd, days: dayNum(ymd) - dayNum(today) };
}

// ---------- sources ----------
function bullets(file) {
  const out = []; let cur = null;
  for (const line of readSafe(file).split('\n')) {
    if (/^- /.test(line)) { cur = line.slice(2); out.push(cur); }
    else if (cur !== null && /^\s+\S/.test(line)) out[out.length - 1] += ` ${line.trim()}`;
    else cur = null;
  }
  return out.map((b) => {
    const m = /^\*\*([^*]+?):?\*\*:?\s*(.*)$/s.exec(b);
    return m ? { label: m[1].trim(), text: m[2].trim() } : { label: '', text: b.trim() };
  });
}

function readCaptures(dates) {
  const seen = new Set(); const out = [];
  for (const d of dates) {
    const t = readSafe(P('daily-dump', `${d}.md`));
    if (!t) continue;
    for (const chunk of t.split(/^(?=---\nid: )/m)) {
      const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(chunk);
      if (!m) continue;
      const id = /^id:\s*(.+)$/m.exec(m[1])?.[1]?.trim();
      const at = /^captured_at:\s*(.+)$/m.exec(m[1])?.[1]?.trim() || '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, at, text: clean(m[2].split('\n').find((l) => l.trim()) || '') || '(empty)' });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

function readInbox(classify) {
  const dir = P('inbox');
  if (!existsSync(dir)) return { count: 0, items: [], oldest: null };
  const files = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && INBOX_RE.test(e.name)).map((e) => e.name).sort();
  const items = files.map((f) => {
    const t = readSafe(P('inbox', f));
    const target = /^target:\s*(\S+)/m.exec(t)?.[1] || f.match(INBOX_RE)[4];
    return { file: f, date: f.slice(0, 10), target, sens: classify(`${target} ${t}`) };
  });
  return { count: items.length, items, oldest: items[0]?.date || null };
}

function readIssues(noGh) {
  if (process.env.BRIEF_ISSUES_JSON) { try { return JSON.parse(readFileSync(process.env.BRIEF_ISSUES_JSON, 'utf8')); } catch { return null; } }
  if (noGh) return null;
  const r = spawnSync('gh', ['issue', 'list', '--state', 'open', '--limit', '100', '--json', 'number,title,labels'], { cwd: ROOT, encoding: 'utf8', timeout: 6000 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// ---------- build ----------
export function build(opts = {}) {
  const t = now(); const today = vanDate(t); const yesterday = addDays(today, -1);
  const classify = makeClassifier();
  const warnings = [];

  const capsRaw = readCaptures([yesterday, today]);
  const captures = { total: capsRaw.length, lines: [], withheld: new Map() };
  for (const c of capsRaw) {
    const s = classify(c.text);
    if (s) { const e = captures.withheld.get(s.cat) || { n: 0, pointers: new Set() }; e.n++; e.pointers.add(s.pointer); captures.withheld.set(s.cat, e); }
    else captures.lines.push(clip(c.text, 14));
  }

  const inbox = readInbox(classify);
  let last = null; try { last = JSON.parse(readSafe(P('.brain', 'last-merge.json'))); } catch { /* none */ }
  if (!last) warnings.push('no merge recorded (.brain/last-merge.json absent)');

  const issues = readIssues(opts.noGh);
  if (!issues) warnings.push('open issues unavailable (gh)');
  const openIssues = (issues || []).filter((i) => !i.labels?.some((l) => l.name === 'briefing'));
  const alarms = openIssues.filter((i) => i.labels?.some((l) => l.name === 'alarm'));
  const stuckCaptures = openIssues.filter((i) => i.labels?.some((l) => l.name === 'capture'));

  const nowBullets = bullets(P('core', 'now.md'));
  const anchors = []; const anchorsWithheld = new Map();
  for (const b of nowBullets) {
    const sentences = b.text.split(/(?<=[.!?])\s+/).map(clean).filter(Boolean);
    const dated = sentences.find((s) => parseDate(s, today));
    const snippet = clip(dated || sentences[0] || '', 16).replace(/[.]+$/, '');
    const label = clean(b.label);
    const s = classify(`${label} ${snippet}`, label);
    const d = parseDate(snippet, today);
    if (s) { const e = anchorsWithheld.get(s.cat) || { n: 0, pointers: new Set() }; e.n++; e.pointers.add(s.pointer); anchorsWithheld.set(s.cat, e); continue; }
    anchors.push({ text: label ? `${label}: ${snippet}` : snippet, days: d ? d.days : null });
  }
  // dated-and-upcoming first (soonest first), then the rest in file order
  const rank = (a) => (a.days !== null && a.days >= 0 ? a.days : 1e6);
  anchors.sort((a, b) => rank(a) - rank(b));

  // one attention item
  let attention = null;
  const hot = bullets(P('core', 'hot.md'));
  if (alarms.length) attention = { kind: 'alarm', text: `Alarm open: ${clip(clean(alarms[0].title), 14)} (issue #${alarms[0].number}).` };
  else if (last && last.rejected > 0) attention = { kind: 'rejected', text: `${last.rejected} proposal${last.rejected > 1 ? 's' : ''} rejected in the last merge — check inbox/processed/.` };
  else if (stuckCaptures.length) attention = { kind: 'stuck-capture', text: `${stuckCaptures.length} capture issue${stuckCaptures.length > 1 ? 's' : ''} still open (ingest stuck) — re-run the capture workflow.` };
  else if (inbox.oldest && dayNum(today) - dayNum(inbox.oldest) >= 1) attention = { kind: 'stale-inbox', text: `Oldest pending proposal is from ${inbox.oldest} — review it.` };
  else {
    const soon = hot.map((h) => { const txt = clean(`${h.label} ${h.text}`); return { txt, h, d: parseDate(txt, today) }; })
      .filter((x) => x.d && x.d.days >= 0 && x.d.days <= 3).sort((a, b) => a.d.days - b.d.days)[0];
    if (soon) {
      const snippet = clip(firstSentence(clean(soon.h.text)), 14).replace(/[.]+$/, '');
      const s = classify(`${soon.h.label} ${snippet}`, soon.h.label);
      attention = s
        ? { kind: 'hot-sensitive', text: `1 time-sensitive ${s.cat === 'people' ? 'personal' : s.cat} item in the next 3 days — see core/hot.md.` }
        : { kind: 'hot', text: `${snippet} (core/hot.md).` };
    }
  }
  if (!attention) attention = { kind: 'none', text: 'Nothing urgent. Clear to build.' };

  const gist = (m) => [...m.entries()].map(([c, e]) => `${e.n} ${c === 'people' ? 'people/family' : c}`).join(', ');
  const ptrs = (m) => [...new Set([...m.values()].flatMap((e) => [...e.pointers]))].join(', ');
  const nWithheld = (m) => [...m.values()].reduce((a, e) => a + e.n, 0);

  const data = {
    date: today,
    generated_at: t.toISOString(),
    captures: { total: captures.total, shown: captures.lines, withheld: Object.fromEntries([...captures.withheld].map(([k, v]) => [k, { count: v.n, pointers: [...v.pointers] }])) },
    proposals: {
      pending: inbox.count,
      shown: inbox.items.filter((i) => !i.sens).map((i) => ({ target: i.target, date: i.date })),
      withheld: inbox.items.filter((i) => i.sens).length,
      last_merge: last ? { at: last.at, merged: last.merged, rejected: last.rejected, duplicates: last.duplicates } : null,
    },
    anchors: { shown: anchors.map((a) => a.text), withheld: Object.fromEntries([...anchorsWithheld].map(([k, v]) => [k, { count: v.n, pointers: [...v.pointers] }])) },
    attention,
    open_issues: issues ? openIssues.length : null,
    warnings,
  };

  // render, shrinking until <= MAX_WORDS
  const render = (caps, anc, props) => {
    const L = [`Morning brief — ${today}`, ''];
    L.push(`Overnight captures (${captures.total})`);
    if (!captures.total) L.push('- None.');
    captures.lines.slice(0, caps).forEach((l) => L.push(`- ${l}`));
    if (captures.lines.length > caps) L.push(`- …and ${captures.lines.length - caps} more.`);
    if (captures.withheld.size) L.push(`- ${nWithheld(captures.withheld)} personal item${nWithheld(captures.withheld) > 1 ? 's' : ''} (${gist(captures.withheld)}) — see ${ptrs(captures.withheld)}`);
    L.push('', `Pending proposals (${inbox.count})`);
    if (!inbox.count) L.push('- None waiting.');
    const open = inbox.items.filter((i) => !i.sens);
    open.slice(0, props).forEach((i) => L.push(`- ${i.target} (${i.date})`));
    if (open.length > props) L.push(`- …and ${open.length - props} more.`);
    const hiddenP = inbox.items.length - open.length;
    if (hiddenP) L.push(`- ${hiddenP} personal proposal${hiddenP > 1 ? 's' : ''} — see inbox/`);
    if (last) L.push(`- Last merge: ${last.merged} merged, ${last.rejected} rejected.`);
    L.push('', "Today's anchors");
    if (!anchors.length && !anchorsWithheld.size) L.push('- None recorded.');
    anchors.slice(0, anc).forEach((a) => L.push(`- ${a.text}`));
    if (anchors.length > anc) L.push(`- …and ${anchors.length - anc} more in core/now.md.`);
    if (anchorsWithheld.size) L.push(`- ${nWithheld(anchorsWithheld)} personal item${nWithheld(anchorsWithheld) > 1 ? 's' : ''} (${gist(anchorsWithheld)}) — see ${ptrs(anchorsWithheld)}`);
    L.push('', 'Attention', attention.text);
    if (issues) L.push('', `Open issues: ${openIssues.length}.`);
    return L.join('\n');
  };
  let text = '';
  for (const [c, a, p] of [[5, 4, 3], [3, 4, 3], [3, 3, 2], [2, 3, 1], [1, 2, 1], [0, 1, 0]]) { text = render(c, a, p); if (words(text) <= MAX_WORDS) break; }
  if (warnings.length) text += `\n\n(${warnings.join('; ')})`;
  return { text, data, words: words(text) };
}

// ---------- post (gh) ----------
function gh(args, input) {
  const r = spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8', input, timeout: 30000 });
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${(r.stderr || r.stdout || '').trim().split('\n')[0]}`);
  return r.stdout.trim();
}

export function post(text, date) {
  const marker = `<!-- brain-brief:${date} -->`;
  spawnSync('gh', ['label', 'create', 'briefing', '--color', '5319E7', '--description', 'daily morning briefing', '--force'], { cwd: ROOT, encoding: 'utf8', timeout: 15000 });
  const found = JSON.parse(gh(['issue', 'list', '--label', 'briefing', '--state', 'all', '--limit', '20', '--json', 'number,title,state']) || '[]').find((i) => i.title === ISSUE_TITLE);
  let number;
  if (found) {
    number = found.number;
    if (found.state === 'CLOSED') gh(['issue', 'reopen', String(number)]);
  } else {
    const body = 'Standing issue for the 05:00 America/Vancouver morning briefing (`scripts/brief.mjs`, `.github/workflows/brief.yml`). One comment per day, edited in place on re-run.\n\nPrivacy: sensitive domains (people/family, money, health) appear as counts + pointers only. Keep email notifications OFF for this issue (Unsubscribe in the sidebar; repo Watch = "Participating and @mentions").';
    number = Number(/\/issues\/(\d+)/.exec(gh(['issue', 'create', '--title', ISSUE_TITLE, '--label', 'briefing', '--body-file', '-'], body))?.[1]);
    if (!number) throw new Error('could not parse created issue number');
  }
  const bodyJson = JSON.stringify({ body: `${marker}\n${text}` });
  const existing = gh(['api', '--paginate', `repos/{owner}/{repo}/issues/${number}/comments?per_page=100`, '--jq', `.[] | select(.body | startswith("${marker}")) | .id`]).split('\n').filter(Boolean).pop();
  if (existing) { gh(['api', '-X', 'PATCH', `repos/{owner}/{repo}/issues/comments/${existing}`, '--input', '-'], bodyJson); return { issue: number, action: 'updated' }; }
  gh(['api', '-X', 'POST', `repos/{owner}/{repo}/issues/${number}/comments`, '--input', '-'], bodyJson);
  return { issue: number, action: 'created' };
}

// ---------- main ----------
function main(argv) {
  const has = (f) => argv.includes(f);
  if (has('--help') || has('-h')) {
    console.log('brief — morning briefing (<=250 words, counts + pointers for sensitive items)\n\nUsage: node scripts/brief.mjs [--dry-run] [--post] [--json] [--no-gh]\n  --dry-run  print to stdout (default)\n  --post     comment on the standing "Daily briefing" issue (creates it if missing; updates today\'s comment on re-run)\n  --json     machine-readable output\n  --no-gh    skip the open-issues lookup');
    return 0;
  }
  if (has('--post') && has('--dry-run')) { console.error('brief: --post and --dry-run are mutually exclusive'); return 2; }
  const { text, data, words: n } = build({ noGh: has('--no-gh') });
  let posted = null;
  if (has('--post')) {
    try { posted = post(text, data.date); } catch (e) { console.error(`brief: ${e.message}`); return 1; }
  }
  if (has('--json')) console.log(JSON.stringify({ ...data, text, words: n, posted }, null, 2));
  else { console.log(text); console.error(`\n[${n} words${posted ? `; ${posted.action} on issue #${posted.issue}` : '; dry-run'}]`); }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
