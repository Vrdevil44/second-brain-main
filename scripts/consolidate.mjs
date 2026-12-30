#!/usr/bin/env node
// consolidate — the nightly mechanical consolidation job (11 steps). The model step (skills/process-inbox.md) runs BEFORE
// this and may only add new files to inbox/ and reports/; this script validates, merges, doctors and pushes. Zero dependencies.
// Exit codes: 0 ok · 1 failed (alarm written to reports/ where git allowed) · 2 usage.
// Usage: BRAIN_ROOT=. node scripts/consolidate.mjs [--dry-run] [--help]
import { readFileSync, writeFileSync, appendFileSync, readdirSync, statSync, existsSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.BRAIN_ROOT || join(SCRIPTS, '..'));
const ZOMBIE_DAYS = 60;
const HOT_MAX_WORDS = 500;
const PUSH_ATTEMPTS = 3;
const PAGE_DIRS = ['knowledge', 'people', 'projects', 'topics'];
const DEFAULT_LIMITS = { people_projects_budget_bytes: 2048, topics_budget_bytes: 6144 };
const IDENT = ['-c', 'user.name=consolidate', '-c', 'user.email=consolidate@local'];
const NAMES = ['collect', 'validate', 'merge', 'index', 'curate', 'report', 'commit', 'push', 'doctor', 'revert-on-failure', 'summary'];

// ---------- small utils ----------
class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg) => { throw new Exit(code, msg); };
const P = (...a) => join(ROOT, ...a);
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const log = (n, msg) => console.log(`[consolidate] ${String(n).padStart(2)}/11 ${NAMES[n - 1]}: ${msg}`);

// ---------- safety switches (fail-closed; FounderOS pattern 7) ----------
// BRAIN_CRONS=0 -> cron-triggered mutations are refused entirely (exit 1).
// BRAIN_WRITES=0 -> read-only mode: validate + report only; every mutation
//   step is REFUSED (recorded in the TickReport, never silent).
// Unset defaults to '1'. Anything other than '0'/'1' -> refuse to run.
// Prompts suggest; gates enforce.
function gate(name) {
  const raw = process.env[name];
  const v = (raw === undefined ? '1' : String(raw)).trim();
  if (v !== '0' && v !== '1') die(1, `safety: ${name} must be 0 or 1, got ${JSON.stringify(raw)} — refusing to run (fail-closed)`);
  return v === '1';
}

// Shared run context so finish() (outside main's scope) can emit the
// TickReport and the per-run cost line without signature churn.
const RUN = { tick: null, writeTick: () => {}, writesOk: true, holdAlarmCommit: false };

function nowDate() { return process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date(); }
const today = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(nowDate()).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

// spawnSync's DEFAULT maxBuffer is 1 MiB: a child that prints more is killed
// with SIGTERM and error ENOBUFS, and its captured stdout is a truncated,
// unparseable prefix. The doctor's --json output passed 1 MiB on 2026-10-19
// (2,473 near-dup warnings alone, ~1.9 MB total and growing with the fact
// count), so every nightly after that died at the doctor step with SIGTERM
// and NO usable output — misread for three nights as a box OOM (the alarm's
// own memory snapshot showed ~2.1 GB available and 0 swap used; an OOM kill
// is SIGKILL, never SIGTERM). 256 MiB matches forget.mjs's git buffer and
// leaves ~100x headroom over today's output; the spawn error is now also
// surfaced (see node()) so a future buffer kill can never again masquerade
// as "no output".
const MAX_BUFFER = 1 << 28;
function git(args, opts = {}) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: MAX_BUFFER, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' }, ...opts });
  return { ok: r.status === 0, raw: r.stdout || '', out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
const node = (script, args) => {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: MAX_BUFFER, env: { ...process.env, BRAIN_ROOT: ROOT } });
  return { status: r.status, signal: r.signal || null, error: r.error ? `${r.error.code || 'spawn error'}: ${r.error.message}` : null, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
};
const brain = (args) => node(join(SCRIPTS, 'brain.mjs'), args);
// CONSOLIDATE_DOCTOR_SCRIPT swaps the doctor (test seam, like BRAIN_NOW)
const doctorScript = () => process.env.CONSOLIDATE_DOCTOR_SCRIPT || join(SCRIPTS, 'brain.mjs');

function walk(dir) {
  let out = []; let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names.sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out;
}
const parseJson = (s) => { try { return JSON.parse(s); } catch { return null; } };
const firstLine = (s) => (s || '').split('\n').find((l) => l.trim()) || '';

// ---------- git steps ----------
// The model step may only ADD new files: inbox/*.md and reports/*.md (never today's heartbeat name). Anything else = sandbox breach.
const MODEL_OK = /^(inbox\/[^/]+\.md|reports\/(?!\d{4}-\d{2}-\d{2}\.md$)[^/]+\.md)$/;
// Wave 6c ordering (secrets must never reach git history): 1) sandbox check on the untouched tree, 2) `brain quarantine-pending`
// redacts secret-bearing proposals (-> inbox/quarantine/) and model reports (in place) BEFORE any `git add`, 3) re-read the
// status, 4) stage the clean model files plus EXACTLY the paths the pass reported (its dests and tracked-source deletions), commit.
// Fail closed: a pass that cannot run or returns unparseable output stages nothing. Returns { staged, quarantined } or { error }.
function stageModelOutput() {
  const status = () => git(['status', '--porcelain', '-z', '--untracked-files=all']).raw.split('\0').filter(Boolean);
  const bad = [];
  for (const e of status()) if (!(e.startsWith('??') && MODEL_OK.test(e.slice(3)))) bad.push(e.slice(3));
  if (bad.length) die(1, `refusing to run: working tree has changes outside the sandbox contract (new files in inbox/ and reports/ only): ${bad.slice(0, 5).join(', ')}`);
  const q = brain(['quarantine-pending', '--json']);
  const pass = parseJson(q.out);
  if (q.error || !pass || !Array.isArray(pass.quarantined)) {
    return { error: `quarantine pass failed (${q.error || `exit ${q.status}`}): ${firstLine(q.err) || firstLine(q.out) || 'no usable output'}`, quarantined: [] };
  }
  const allowed = new Set(pass.quarantined.flatMap((x) => [x.dest, ...(x.tracked ? [x.file] : [])]));
  const ok = []; let staged = 0;
  const bad2 = [];
  for (const e of status()) {
    const path = e.slice(3);
    if (e.startsWith('??') && MODEL_OK.test(path)) { ok.push(path); staged++; } else if (allowed.has(path)) ok.push(path); else bad2.push(path);
  }
  if (bad2.length) return { error: `working tree changed outside the pass's reported paths: ${bad2.slice(0, 5).join(', ')}`, quarantined: pass.quarantined };
  if (ok.length) {
    const a = git(['add', '-A', '--', ...ok]);
    if (!a.ok) { git(['reset', '-q']); return { error: `git add failed: ${a.err}`, quarantined: pass.quarantined }; }
    const c = git([...IDENT, 'commit', '-q', '-m', 'auto: stage new inbox/reports files', '-m', ok.join('\n')]);
    if (!c.ok) { git(['reset', '-q']); return { error: `staging commit failed: ${c.err}`, quarantined: pass.quarantined }; }
  }
  return { staged, quarantined: pass.quarantined };
}

function hasOrigin() { return git(['remote']).out.split('\n').includes('origin'); }

// push; on rejection pull --rebase and retry. A rebase conflict only in generated INDEX.md is resolved by regenerating it;
// any other conflict aborts the rebase and burns an attempt.
function pushRetry() {
  if (!hasOrigin()) return { status: 'skipped', attempts: 0, detail: 'no origin remote' };
  const br = git(['rev-parse', '--abbrev-ref', 'HEAD']).out;
  let last = '';
  for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
    const push = git(['push', 'origin', 'HEAD']);
    if (push.ok) return { status: 'pushed', attempts: attempt };
    last = firstLine(push.err.split('\n').filter((l) => /rejected|error|fatal/.test(l)).join('\n')) || firstLine(push.err);
    console.log(`[consolidate]     push attempt ${attempt}/${PUSH_ATTEMPTS} rejected (${last}); pull --rebase`);
    if (attempt === PUSH_ATTEMPTS) break;
    if (!rebaseOntoOrigin(br)) continue;
    const chk = node(join(SCRIPTS, 'build-index.mjs'), ['--check']);
    if (chk.status !== 0) {
      node(join(SCRIPTS, 'build-index.mjs'), []);
      git(['add', 'INDEX.md']);
      git([...IDENT, 'commit', '-q', '-m', 'auto: regenerate INDEX.md after rebase']);
    }
  }
  return { status: 'failed', attempts: PUSH_ATTEMPTS, detail: last };
}

function rebaseOntoOrigin(br) {
  let r = git([...IDENT, 'pull', '--rebase', 'origin', br]);
  for (let i = 0; !r.ok && i < 5; i++) {
    const conflicted = git(['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
    if (!conflicted.length || conflicted.some((f) => f !== 'INDEX.md')) break;
    console.log('[consolidate]     rebase conflict in generated INDEX.md: regenerating');
    node(join(SCRIPTS, 'build-index.mjs'), []);
    git(['add', 'INDEX.md']);
    r = git([...IDENT, 'rebase', '--continue']);
  }
  if (r.ok) return true;
  console.log(`[consolidate]     rebase failed (${firstLine(r.err)}); aborting rebase`);
  git(['rebase', '--abort']);
  return false;
}

// ---------- curation (read-only: findings go in the report, changes go through inbox proposals) ----------
function loadLimits() {
  const lim = { ...DEFAULT_LIMITS };
  if (existsSync(P('.brain', 'limits'))) {
    for (const line of read(P('.brain', 'limits')).split('\n')) {
      const m = line.match(/^\s*([a-z_]+)\s*=\s*(\d+)\s*$/);
      if (m && m[1] in lim) lim[m[1]] = Number(m[2]);
    }
  }
  return lim;
}
function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/);
  const fm = {};
  if (m) for (const l of m[1].split('\n')) { const kv = l.match(/^([A-Za-z_-]+):\s*(.*)$/); if (kv) fm[kv[1]] = kv[2].trim(); }
  return fm;
}

function curate(day) {
  const limits = loadLimits();
  const found = { expired: [], zombies: [], overBudget: [], contradictions: [] };
  const pageSizes = [];
  const contestPairs = new Map(); // F-ID -> {page, line, key, text, contests}
  const seenInline = new Set(); // dedupe inline → CONTRADICTS/CHALLENGES edges
  for (const d of PAGE_DIRS) {
    for (const abs of walk(P(d)).filter((p) => p.endsWith('.md'))) {
      const rel = abs.slice(ROOT.length + 1).split('\\').join('/');
      const text = read(abs); const fm = frontmatter(text);
      for (const [i, line] of text.split('\n').entries()) {
        if (!line.startsWith('[F-')) continue;
        const pre = line.match(/^\[(F-\d+)\] recorded:(\S+) valid:\S*?\.\.(\S+) status:(\w+)/);
        if (!pre || pre[4] !== 'active') continue;
        const prov = line.slice(line.lastIndexOf(' | ') + 3);
        const txt = line.slice(line.indexOf('|') + 1, line.lastIndexOf('|')).trim();
        const cm = prov.match(/\bcontests:(F-\d+)\b/) || line.match(/\bcontests:(F-\d+)\b/);
        if (cm) contestPairs.set(pre[1], { id: pre[1], page: rel, line: i + 1, recorded: pre[2], contests: cm[1], key: (prov.match(/\bkey:(\S+)/) || [])[1] || '?', text: txt.slice(0, 80), kind: 'contests' });
        // inline relation markers: → CONTRADICTS [F-X] / → CHALLENGES [F-X]
        for (const im of txt.matchAll(/→\s*(CONTRADICTS|CHALLENGES)\s*\[(F-\d+)\]/g)) {
          const ekey = `${pre[1]}>${im[1]}>${im[2]}`;
          if (!seenInline.has(ekey)) {
            seenInline.add(ekey);
            found.contradictions.push({ a: pre[1], b: im[2], kind: im[1], key: (prov.match(/\bkey:(\S+)/) || [])[1] || '?', age_days: daysBetween(pre[2], day), pages: `${rel}:${i + 1}` });
          }
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(pre[3]) || pre[3] >= day) continue;
        if (/\bconf:inferred\b/.test(prov)) found.expired.push({ id: pre[1], page: rel, line: i + 1, until: pre[3], key: (prov.match(/\bkey:(\S+)/) || [])[1] || '?' });
      }
      const isGoal = /(^|\/)goals\//.test(rel) || fm.type === 'goal';
      if (isGoal && !/^(abandoned_or_paused|archived)$/.test(fm.status || '') && /^\d{4}-\d{2}-\d{2}$/.test(fm.updated || '')) {
        const age = daysBetween(fm.updated, day);
        if (age > ZOMBIE_DAYS) found.zombies.push({ page: rel, updated: fm.updated, days: age });
      }
      // No fixed budget — pages are whatever size they need to be.
      // Track sizes for the adaptive "largest pages" report (informational only).
      const factCount = (text.match(/^\[F-\d+\]/gm) || []).length;
      const bytes = Buffer.byteLength(text);
      pageSizes.push({ page: rel, bytes, facts: factCount });
    }
  }
  // Adaptive: flag pages above p90 by bytes-per-fact (outliers vs peers, not vs a fixed number).
  // Informational only — no action required.
  if (pageSizes.length > 0) {
    const bpf = pageSizes.map((p) => ({ ...p, bpf: p.facts > 0 ? p.bytes / p.facts : 0 }));
    bpf.sort((a, b) => a.bpf - b.bpf);
    const p90idx = Math.floor(bpf.length * 0.9);
    const p90 = bpf[p90idx] ? bpf[p90idx].bpf : 0;
    for (const p of bpf) {
      if (p.bpf > p90 && p.facts >= 3) {
        found.overBudget.push({ page: p.page, what: `${p.bytes} bytes, ${p.facts} facts (${Math.round(p.bpf)}/fact vs p90 ${Math.round(p90)})` });
      }
    }
  }
  if (existsSync(P('core', 'hot.md'))) {
    const words = read(P('core', 'hot.md')).split(/\s+/).filter(Boolean).length;
    if (words > HOT_MAX_WORDS) found.overBudget.push({ page: 'core/hot.md', what: `${words} words > ${HOT_MAX_WORDS}` });
  }
  // P6-T3.2: contradiction scan — mutual contests pairs still active.
  const seenPair = new Set();
  for (const [id, a] of contestPairs) {
    const b = contestPairs.get(a.contests);
    if (!b || b.contests !== id) continue; // one-sided or dangling: doctor's job
    const pairKey = [id, b.id].sort().join('~');
    if (seenPair.has(pairKey)) continue;
    seenPair.add(pairKey);
    const ageDays = Math.max(daysBetween(a.recorded, day), daysBetween(b.recorded, day));
    found.contradictions.push({ a: id, b: b.id, kind: 'contests', key: a.key, age_days: ageDays, pages: `${a.page}:${a.line} ↔ ${b.page}:${b.line}` });
  }
  found.contradictions.sort((x, y) => y.age_days - x.age_days);
  return found;
}

// ---------- report / alarm ----------
function reportBody(r) {
  const L = [];
  L.push('## Summary', '',
    `- pending at start: ${r.pending}`,
    `- merged: ${r.merged.length}${r.ids.length ? ` (${r.ids.join(', ')})` : ''}`,
    `- rejected (malformed, moved to inbox/rejected/): ${r.rejected.length}`,
    `- quarantined (secret detected, content redacted): ${r.quarantined.length}`,
    `- duplicates skipped: ${r.duplicates.length}`,
    `- expired inferred facts: ${r.cur.expired.length}`,
    `- zombie goals (>${ZOMBIE_DAYS}d): ${r.cur.zombies.length}`,
    `- open contradictions: ${r.cur.contradictions.length}`,
    `- over budget: ${r.cur.overBudget.length}`, '');
  const sect = (head, rows) => { if (rows.length) L.push(`## ${head}`, '', ...rows, ''); };
  sect('Merged', r.merged.map((m) => `- \`${m.file}\` → ${m.ids.length ? m.ids.join(', ') : '(no new facts)'} on \`${m.page}\``));
  sect('Rejected', r.rejected.map((x) => `- \`${x.file}\`: ${x.reason}`));
  sect('Quarantined', r.quarantined.map((x) => `- \`${x.file}\`: ${x.reason}`));
  sect('Duplicates skipped', r.duplicates.map((d) => `- \`${d.file}\` (already ${d.of.join(', ')})`));
  if (r.sibling && r.sibling.flagged > 0) {
    const sc = r.sibling.scores || {};
    sect('Sibling auto-merges (Phase 6: merge on confirmation)', [
      ...r.sibling.merged.map((m) => `- \`${m.sourceIds.join(', ')}\` → \`${m.targetId}\`: ${m.moved} moved, ${m.superseded} superseded`),
      ...r.sibling.refused.map((x) => `- \`${x.targetId}\`: refused — ${x.reason}`),
      `- scores: yield ${sc.yield} · fact-yield ${sc.factYield} · thin-fact rate ${sc.thinFactRateBefore} → ${sc.thinFactRateAfter}`,
    ]);
  }
  sect('Curation: open contradictions (P6-T3 scan — resolve via proposal, never silently)', r.cur.contradictions.map((c) => `- ${c.a} ${c.kind === 'contests' ? '↔' : `→ ${c.kind}`} ${c.b} key:${c.key} open ${c.age_days}d — ${c.pages}`));
  sect('Curation: expired inferred facts (re-observe or retire via proposal)', r.cur.expired.map((e) => `- ${e.id} \`${e.page}:${e.line}\` key:${e.key} expired ${e.until}`));
  sect('Curation: zombie goals (R7, archive via proposal)', r.cur.zombies.map((z) => `- \`${z.page}\` last updated ${z.updated} (${z.days}d)`));
  sect('Curation: largest pages (informational - outliers vs peers)', r.cur.overBudget.map((o) => `- \`${o.page}\`: ${o.what}`));
  return L.join('\n');
}

function writeReport(day, r) {
  const path = P('reports', `${day}.md`);
  mkdirSync(dirname(path), { recursive: true });
  const body = reportBody(r);
  if (!existsSync(path)) return writeFileSync(path, `# Nightly report ${day}\n\nGenerated by scripts/consolidate.mjs (mechanical, no timestamps: a quiet re-run changes nothing).\n\n${body}\n`);
  // a re-run on the same day only adds to the record when it did something
  if (r.pending > 0 || r.rejected.length || r.merged.length) writeFileSync(path, `${read(path).replace(/\n*$/, '\n')}\n---\n\n## Additional run\n\n${body}\n`);
}

function writeAlarm(day, stage, lines) {
  const path = P('reports', `${day}-ALARM.md`);
  mkdirSync(dirname(path), { recursive: true });
  const prev = existsSync(path) ? read(path).replace(/\n*$/, '\n\n') : `# ALARM ${day}\n\nscripts/consolidate.mjs failed. The nightly did not complete cleanly.\n\n`;
  writeFileSync(path, `${prev}## ${stage}\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`);
}

// ---------- main ----------
function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`consolidate — nightly mechanical consolidation: inbox proposals -> validated merge -> INDEX -> curation report -> commit -> push -> doctor

Usage: BRAIN_ROOT=. node scripts/consolidate.mjs [--dry-run]
  --dry-run   steps 1-2 only: show what would merge / be rejected, change nothing
Safety switches (fail-closed; unset = 1):
  BRAIN_CRONS=0   refuse cron-triggered mutations entirely (exit 1)
  BRAIN_WRITES=0  read-only mode: validate + report only, mutation steps REFUSED
Any other value refuses to run. Every run writes reports/tick-YYYY-MM-DD.json
(due/ran/refused/skipped/failed) and appends a cost line to reports/cost-runs.jsonl.
Steps: 1 collect · 2 validate (malformed -> inbox/rejected/) · 3 merge · 4 index · 5 curate · 6 report (reports/YYYY-MM-DD.md)
       7 commit · 8 push (rebase-retry x${PUSH_ATTEMPTS}) · 9 doctor (one retry on infra-flake no-output) · 10 revert merge + alarm on doctor failure · 11 summary
Quiet night: no merge, no index change; the dated report is the heartbeat the watchdog workflow checks.`);
    return 0;
  }
  const unknown = argv.filter((a) => a !== '--dry-run');
  if (unknown.length) die(2, `unknown option: ${unknown[0]}`);
  const writesOk = gate('BRAIN_WRITES'); // checked before BRAIN_CRONS so the message names the tighter lock
  const dry = argv.includes('--dry-run') || !writesOk; // BRAIN_WRITES=0 forces read-only mode
  if (git(['rev-parse', '--is-inside-work-tree']).out !== 'true') die(1, 'consolidate needs a git repository');
  const day = today();
  const alarms = [];
  // TickReport (FounderOS pattern 6): due / ran / refused / skipped / failed.
  // Failures are recorded, never silently dropped. Written to reports/tick-<day>.json.
  const tick = { job: 'consolidate', date: day, due: [...NAMES], ran: [], refused: [], skipped: [], failed: [], exit: null };
  const writeTick = () => {
    try { writeFileSync(P('reports', `tick-${day}.json`), JSON.stringify(tick, null, 1) + '\n'); }
    catch (e) { console.error(`[consolidate] tick report unwritable: ${e.message}`); }
  };
  RUN.tick = tick; RUN.writeTick = writeTick; RUN.writesOk = writesOk;
  if (!gate('BRAIN_CRONS')) {
    tick.refused = [...NAMES];
    tick.exit = 1;
    writeTick();
    console.error('[consolidate] REFUSED by BRAIN_CRONS=0 — cron-triggered mutations are blocked (fail-closed)');
    return 1;
  }
  if (!writesOk) console.error('[consolidate] BRAIN_WRITES=0 — read-only mode: validate + report only, mutation steps REFUSED');
  const fail = (stage, lines) => { alarms.push(stage); tick.failed.push(stage); writeAlarm(day, stage, lines); console.error(`[consolidate] ALARM ${stage}: ${lines[0]}`); };

  // 1 collect
  const collect = dry ? { staged: 0, quarantined: [] } : stageModelOutput();
  if (collect.error) {
    // fail closed: nothing was staged, and the alarm commit (`git add -A reports`) must not sweep the unscanned reports either
    RUN.holdAlarmCommit = true;
    fail('collect', [collect.error, 'nothing was staged or committed; unscanned model output stays untracked']);
    return finish(day, alarms, null);
  }
  const { staged } = collect;
  const inboxDir = P('inbox');
  const pending = existsSync(inboxDir) ? readdirSync(inboxDir).filter((n) => n.endsWith('.md') && n !== 'README.md' && statSync(join(inboxDir, n)).isFile()).sort() : [];
  log(1, `${pending.length} unmerged proposal(s)${staged ? `, ${staged} new file(s) staged from the model step` : ''}${collect.quarantined.length ? `, ${collect.quarantined.length} secret-bearing file(s) redacted before staging` : ''}`);
  tick.ran.push('collect');

  // 2 validate: brain's own dry-run is the validator (schema/fact.v1.md); malformed -> inbox/rejected/, secrets stay for merge to quarantine
  const dryRun = brain(['merge', '--dry-run', '--json']);
  const plan = parseJson(dryRun.out);
  if (!plan || plan.error || !Array.isArray(plan.rejected) || !Array.isArray(plan.merged) || !Array.isArray(plan.duplicates)) {
    if (dry) {
      // die() bypasses finish(): record the tick first so the failure is never silent.
      // (collect already pushed at its log line; only validate failed here.)
      tick.failed.push('validate');
      if (!writesOk) tick.refused.push(...NAMES.slice(2));
      else tick.skipped.push(...NAMES.slice(2));
      tick.exit = 1;
      writeTick();
      die(1, `validation failed: ${plan?.error || firstLine(dryRun.err) || 'unparseable dry-run output'}`);
    }
    fail('validate', [`brain merge --dry-run failed: ${plan?.error || firstLine(dryRun.err) || firstLine(dryRun.out) || 'unparseable dry-run output'}`, 'no proposals were merged or rejected']);
    return finish(day, alarms, null);
  }
  const malformed = plan.rejected.filter((x) => x.kind === 'proposal' && !x.redact);
  log(2, `${plan.merged.length} valid · ${malformed.length} malformed · ${plan.rejected.length - malformed.length} to quarantine · ${plan.duplicates.length} duplicate`);
  tick.ran.push('validate');
  if (dry) {
    for (const m of plan.merged) console.log(`  would merge ${m.file} -> ${m.page}`);
    for (const x of plan.rejected) console.log(`  would reject ${x.file}: ${x.reason}`);
    tick.ran.push('collect', 'validate');
    if (!writesOk) tick.refused.push(...NAMES.slice(2)); // BRAIN_WRITES=0: gate-blocked
    else tick.skipped.push(...NAMES.slice(2));           // --dry-run flag: user chose to skip
    tick.exit = 0;
    writeTick();
    return 0;
  }
  if (malformed.length) {
    mkdirSync(P('inbox', 'rejected'), { recursive: true });
    const paths = [];
    for (const x of malformed) {
      const base = x.file.split('/').pop();
      let dest = P('inbox', 'rejected', base); let n = 1;
      while (existsSync(dest)) dest = P('inbox', 'rejected', base.replace(/\.md$/, `-${++n}.md`));
      writeFileSync(dest, `${read(P(x.file)).replace(/\n*$/, '\n')}REJECTED: ${x.reason}\n`);
      unlinkSync(P(x.file));
      paths.push(dest.slice(ROOT.length + 1).split('\\').join('/'), x.file);
    }
    git(['add', '-A', '--', ...paths]);
    const c = git([...IDENT, 'commit', '-q', '-m', `auto: consolidate rejected ${malformed.length} malformed proposal(s)`, '-m', malformed.map((x) => `${x.file}: ${x.reason}`).join('\n')]);
    if (!c.ok) { fail('validate', [`commit of rejections failed: ${c.err}`]); return finish(day, alarms, null); }
  }

  // 3 merge
  const m = brain(['merge', '--json']);
  const res = parseJson(m.out);
  // A die under --json still emits an object ({dryRun:false, error, ...}), and without e.report it has no arrays: check `error`
  // first. Exit 1 with a well-formed report is legitimate when merge rejected/refused something (it exits 1 for those), so a
  // bad exit only counts when nothing explains it. Gate-refused-only ("nothing" + refused) is a held state, not a failure.
  const shapeOk = !!res && ['merged', 'rejected', 'duplicates'].every((k) => Array.isArray(res[k]));
  const mergeBad = !res || !!res.error || !shapeOk || (m.status !== 0 && !res.nothing && !res.rejected.length && !(res.refused || []).length);
  if (mergeBad) {
    git(['reset', '--hard', 'HEAD']); git(['clean', '-fdq']);
    fail('merge', [`brain merge failed (exit ${m.status}): ${(res && res.error) || firstLine(m.err) || firstLine(m.out)}`, 'working tree restored; proposals stay pending']);
    return finish(day, alarms, null);
  }
  // files the pre-staging pass already redacted never reach merge's rejected list: count them here (report/summary only,
  // not didMerge: they must not change the commit subject or mergeSha)
  const mergeQuarantined = res.rejected.filter((x) => x.redact);
  const quarantined = [...collect.quarantined.map((x) => ({ file: x.file, reason: x.reason, redact: true })), ...mergeQuarantined];
  const rejected = [...malformed, ...res.rejected.filter((x) => !x.redact)];
  let didMerge = res.merged.length + res.duplicates.length + mergeQuarantined.length + (res.media || []).length > 0;
  log(3, `${didMerge ? `merged ${res.merged.length} proposal(s), ${quarantined.length} quarantined` : 'nothing to merge'}${(res.refused || []).length ? `, ${res.refused.length} held by the gate` : ''}`);
  tick.ran.push('merge');

  // Phase 6 (g6): sibling pages whose shared facts are confirmed converge into one node. Fail-soft: never fails the run.
  let sibling = null;
  const sm = node(join(SCRIPTS, 'merge-on-confirmation.mjs'), ['nightly', '--json']);
  try {
    if (sm.status !== 0) throw new Error(`exit ${sm.status}`);
    sibling = JSON.parse(sm.out);
    if (!sibling || !Array.isArray(sibling.merged)) throw new Error('bad shape');
  } catch { sibling = null; log(4, 'sibling-merge: unavailable — continuing'); }
  if (sibling) {
    log(4, `sibling-merge: flagged ${sibling.flagged} · merged ${sibling.merged.length} set(s) · ${sibling.merged.reduce((n, x) => n + x.moved, 0)} fact(s) moved`);
    didMerge = didMerge || sibling.merged.length > 0;
  }

  // 4 index
  const idx = node(join(SCRIPTS, 'build-index.mjs'), []);
  const extraBudget = [];
  if (idx.status === 1 && /over budget/.test(idx.err)) extraBudget.push({ page: 'INDEX.md', what: firstLine(idx.err) });
  else if (idx.status !== 0) {
    git(['reset', '--hard', 'HEAD']); git(['clean', '-fdq']);
    fail('index', [`build-index failed: ${firstLine(idx.err) || firstLine(idx.out)}`, 'working tree restored; proposals stay pending']);
    return finish(day, alarms, null);
  }
  log(4, extraBudget.length ? `INDEX.md regenerated, ${extraBudget[0].what}` : firstLine(idx.out));
  tick.ran.push('index');

  // Portal graph rebuild (2026-11-15): build-graph used to be re-run ONLY by the 4h portal-sync cron, so a
  // merge's new facts stayed invisible in the portal for hours — that day's merges landed 09:40/09:58 PT while
  // the portal census sat frozen at 970 nodes until a manual refresh rebuilt it to 1014. Same failure mode as
  // graph-history below, same fix: rebuild here, after a successful merge + index, BEFORE the capture (the
  // capture diffs the graph it finds, so it must see the fresh one — portal-sync's step order, mirrored).
  // portal/graph.json + portal/census.json then ride step 7's `git add -A` with the merge. build-graph refuses
  // (exit != 0, writes nothing) on an empty graph, a >30% node drop, a gate failure or a secret leak, so a
  // failed rebuild leaves the previous graph untouched; like the capture it never fails the run — the failure
  // is logged and the merge stands.
  const bg = node(join(SCRIPTS, 'build-graph.mjs'), []);
  log(4, bg.status === 0 ? firstLine(bg.out) : `build-graph FAILED (portal graph left stale): ${firstLine(bg.err) || firstLine(bg.out) || `exit ${bg.status}`}`);

  // Wave 5: record the night's graph-history row (the beat/graph birth log behind the portal slider). Nothing else
  // called `graph-history --capture`, so the log froze at beat 1117 while the live beat moved on. It runs only here —
  // after a successful merge + index, never in --dry-run / BRAIN_WRITES=0 (both returned above) — and appends to the
  // working tree, so step 7's `git add -A` commits it with the merge (and a doctor-failure revert takes it back out).
  // Capture never fails the run: a refused row (e.g. a beat that did not advance) is logged and the nightly goes on.
  const ghc = brain(['graph-history', '--capture']);
  log(4, `graph-history: ${firstLine(ghc.out) || firstLine(ghc.err) || `exit ${ghc.status}`}`);

  // 5 curate
  const cur = curate(day);
  cur.overBudget.push(...extraBudget);
  log(5, `${cur.expired.length} expired inferred · ${cur.zombies.length} zombie goal(s) · ${cur.overBudget.length} over budget`);
  tick.ran.push('curate');

  // 6 report
  const rep = { pending: pending.length, merged: res.merged, ids: res.merged.flatMap((x) => x.ids), rejected, quarantined, duplicates: res.duplicates, cur, sibling };
  writeReport(day, rep);
  log(6, `reports/${day}.md`);
  tick.ran.push('report');

  // 7 commit
  let mergeSha = null;
  if (git(['status', '--porcelain']).out === '') { log(7, 'nothing changed, no commit'); tick.ran.push('commit'); }
  else {
    git(['add', '-A']);
    const subject = didMerge ? 'auto: brain merge' : `auto: consolidate report ${day}`;
    const c = git([...IDENT, 'commit', '-q', '-m', subject, '-m', `consolidate ${day}: merged ${res.merged.length}, rejected ${rejected.length}, quarantined ${quarantined.length}`]);
    if (!c.ok) { fail('commit', [`git commit failed: ${c.err}`]); return finish(day, alarms, rep); }
    if (didMerge) mergeSha = git(['rev-parse', 'HEAD']).out;
    log(7, `${subject}${mergeSha ? ` (${mergeSha.slice(0, 7)})` : ''}`);
    tick.ran.push('commit');
  }

  // 8 push
  let push = pushRetry();
  log(8, `${push.status}${push.attempts ? ` after ${push.attempts} attempt(s)` : ''}${push.detail ? ` (${push.detail})` : ''}`);
  tick.ran.push('push');
  if (push.status === 'failed') fail('push', [`push failed after ${PUSH_ATTEMPTS} attempts: ${push.detail}`, 'commits are local; the next run retries']);

  // 9 doctor
  // Infra-flake guard (2026-10-19): a child killed by signal (e.g. OOM SIGKILL) produces NO stdout
  // and NO stderr, which is indistinguishable from "doctor produced no output". A JS exception would
  // print to stderr, so no-output-at-all is classified as infra, not a data problem: wait out a
  // cooldown and retry the doctor ONCE before reverting a good merge and alarming.
  // (2026-10-21: the three "OOM" nights were NOT this — they were spawnSync's 1 MiB maxBuffer
  // killing the doctor with SIGTERM/ENOBUFS once its --json output outgrew the buffer. Fixed by
  // MAX_BUFFER above; a spawn error, if one ever recurs, is reported as itself, never as no-output.)
  const INFRA_RETRY_WAIT_S = Math.max(0, Number(process.env.CONSOLIDATE_INFRA_RETRY_WAIT_S || '60'));
  const runDoctor = () => {
    const d = node(doctorScript(), ['doctor', '--json']);
    const j = parseJson(d.out);
    return { status: d.status, signal: d.signal, error: d.error, out: d.out, err: d.err, json: j, ok: d.status === 0 && !!j && j.ok };
  };
  const isInfraFlake = (d) => !d.ok && !d.json && (!!d.signal || (!d.out && !d.err));
  let doc = runDoctor();
  let infraFlake = isInfraFlake(doc);
  if (infraFlake) {
    log(9, `no output from doctor${doc.signal ? ` (killed by signal ${doc.signal})` : ''} — infra flake suspected, waiting ${INFRA_RETRY_WAIT_S}s and retrying once`);
    if (INFRA_RETRY_WAIT_S > 0) spawnSync('sleep', [String(INFRA_RETRY_WAIT_S)]);
    doc = runDoctor();
    infraFlake = isInfraFlake(doc);
  }
  const dj = doc.json;
  const doctorOk = doc.ok;
  const doctorErrors = dj ? dj.findings.filter((f) => f.level === 'error').map((f) => `${f.code} ${f.file}${f.line ? ':' + f.line : ''} ${f.msg}`) : [doc.error ? `doctor spawn failed: ${doc.error}` : firstLine(doc.err) || 'doctor produced no output'];
  log(9, doctorOk ? `OK (${dj.warnings} warning(s))` : `FAILED (${doctorErrors.length} error(s))`);
  tick.ran.push('doctor');

  // 10 revert merge commit on doctor failure; proposals return to inbox/ with the revert
  if (!doctorOk) {
    const lines = [...doctorErrors.slice(0, 10).map((e) => `doctor: ${e}`)];
    if (infraFlake) {
      lines.unshift(`INFRA: doctor produced no usable output on both attempts${doc.signal ? ` (signal ${doc.signal})` : ''}${doc.error ? ` (spawn error: ${doc.error})` : ''} — an infra kill, not a data problem`);
      const fm = spawnSync('free', ['-m'], { encoding: 'utf8' });
      if (fm.status === 0 && fm.stdout) lines.push('memory at alarm time:\n' + fm.stdout.trim());
    }
    if (mergeSha) {
      const rv = git([...IDENT, 'revert', '--no-edit', mergeSha]);
      if (rv.ok) {
        // the revert puts the pre-merge INDEX.md back, but the proposals are pending again, so its inbox count is stale
        if (node(join(SCRIPTS, 'build-index.mjs'), ['--check']).status !== 0) {
          node(join(SCRIPTS, 'build-index.mjs'), []);
          git(['add', 'INDEX.md']);
          git([...IDENT, 'commit', '-q', '-m', 'auto: regenerate INDEX.md after revert']);
        }
        const again = node(doctorScript(), ['doctor', '--json']);
        const aj = parseJson(again.out);
        lines.push(`reverted merge commit ${mergeSha.slice(0, 7)}; proposals are pending in inbox/ again`);
        if (!(again.status === 0 && aj && aj.ok)) lines.push('WARNING: doctor still fails after the revert; the problem predates this merge');
        const rp = pushRetry();
        lines.push(`revert push: ${rp.status}`);
      } else {
        git(['revert', '--abort']);
        lines.push(`revert of ${mergeSha.slice(0, 7)} FAILED: ${firstLine(rv.err)}; manual action needed`);
      }
    } else lines.push('no merge commit in this run to revert (failure predates this run)');
    log(10, lines[lines.length - 1]);
    fail('doctor', lines);
  } else log(10, 'doctor green, nothing to revert');

  // P6-T3: learning triggers fire after a clean merge (low-conf questions,
  // 90-day decay flags, reflection synthesis). Writes only to .brain/.
  try {
    const lt = spawnSync('node', ['scripts/learn-triggers.mjs'], { encoding: 'utf8', maxBuffer: MAX_BUFFER });
    log(10, `learn-triggers: ${lt.status === 0 ? 'ok' : 'exit ' + lt.status}`);
  } catch (e) {
    log(10, `learn-triggers failed: ${e.message}`);
  }

  // Recursive gap detection: scan own facts for entity mentions without nodes.
  // Queues inbox proposals for the NEXT nightly merge (not this one).
  try {
    const gd = spawnSync('node', ['scripts/gap-detector.mjs'], { encoding: 'utf8', maxBuffer: MAX_BUFFER });
    log(10, `gap-detector: ${gd.status === 0 ? 'ok' : 'exit ' + gd.status}`);
  } catch (e) {
    log(10, `gap-detector failed: ${e.message}`);
  }

  // P7-T2: regenerate lobe views (generated, never hand-kept).
  try {
    const lb = spawnSync('node', ['scripts/gen-lobes.mjs'], { encoding: 'utf8', maxBuffer: MAX_BUFFER });
    log(10, `gen-lobes: ${lb.status === 0 ? 'ok' : 'exit ' + lb.status}`);
  } catch (e) {
    log(10, `gen-lobes failed: ${e.message}`);
  }

  // Phase D d3: nightly self-eval tripwire. The scorer scores its own (production) tree, so fixture roots skip.
  if (ROOT !== resolve(join(SCRIPTS, '..'))) {
    log(10, 'self-eval: skipped (fixture root)');
  } else {
    try {
      const r = spawnSync('node', [join(SCRIPTS, 'self-eval.mjs')], { encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: 120000 });
      if (r.status === 0) log(10, 'self-eval: no regression');
      else if (r.status === 1) log(10, 'self-eval: REGRESSION detected — demand filed (see .brain/eval/self-eval-history.jsonl)');
      else log(10, `self-eval: exit ${r.status ?? 'signal'} — ${String(r.stderr || r.error?.message || '').slice(0, 120)}`);
    } catch (e) {
      log(10, `self-eval skipped: ${e.message}`);
    }
  }
  // Phase E: consolidation intelligence (summary refresh, merge-quality self-check, distillation drafts, dictionary shadow proposals).
  if (ROOT !== resolve(join(SCRIPTS, '..'))) {
    log(10, 'consolidation-intel: skipped (fixture root)');
  } else {
    try {
      // BRAIN_NOW marks a deterministic test/replay context (a tests signal, e.g. brief.mjs): a replay must not
      // file demands, rewrite summaries, or write state. Production runs on the real clock and runs the step live.
      const intelArgs = [join(SCRIPTS, 'consolidation-intel.mjs'), 'nightly'];
      if (process.env.BRAIN_NOW) intelArgs.push('--dry-run');
      const r = spawnSync('node', intelArgs, { encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: Number(process.env.BRAIN_INTEL_TIMEOUT_MS || 120000) });
      const last = String(r.stdout || '').trim().split('\n').filter(Boolean).pop() || '';
      if (r.status === 0) log(10, `consolidation-intel: ok — ${last}`);
      else log(10, `consolidation-intel: exit ${r.status ?? 'signal'} — ${String(r.stderr || r.error?.message || last).slice(0, 120)}`);
    } catch (e) {
      log(10, `consolidation-intel skipped: ${e.message}`);
    }
  }
  // Ask-corpus refresh (2026-11-22): keep the live ask corpus (semantic-prod) in step with the
  // merge that just landed. Nothing in this chain used to touch it, so merged facts stayed
  // invisible to portal asks until a criteria-driven model refresh happened to rewire the
  // index — and a gate FAIL left even that undone (104 facts merged 2026-11-22, asks still
  // retrieved the 2026-11-15/16 snapshot). The script drift-checks and no-ops when in sync;
  // fail-soft like every step-10 sub-step.
  if (ROOT !== resolve(join(SCRIPTS, '..'))) {
    log(10, 'corpus-refresh: skipped (fixture root)');
  } else {
    try {
      const crArgs = [join(SCRIPTS, 'semantic-corpus-refresh.mjs')];
      if (process.env.BRAIN_NOW) crArgs.push('--dry-run');
      const r = spawnSync('node', crArgs, { encoding: 'utf8', maxBuffer: MAX_BUFFER, timeout: Number(process.env.BRAIN_CORPUS_REFRESH_TIMEOUT_MS || 1200000) });
      const last = String(r.stdout || '').trim().split('\n').filter(Boolean).pop() || '';
      if (r.status === 0) log(10, last.startsWith('corpus-refresh:') ? last : `corpus-refresh: ${last || 'ok'}`);
      else log(10, `corpus-refresh: exit ${r.status ?? 'signal'} — ${String(r.stderr || r.error?.message || last).slice(0, 120)}`);
    } catch (e) {
      log(10, `corpus-refresh skipped: ${e.message}`);
    }
  }
  tick.ran.push('revert-on-failure');

  return finish(day, alarms, rep, push);
}

// alarms are committed + pushed (best effort) so the failure is visible from anywhere; then the step 11 summary
// In read-only mode (BRAIN_WRITES=0) the alarm commit is skipped — the tick report on disk is the record.
function finish(day, alarms, rep, push) {
  if (alarms.length && RUN.writesOk && !RUN.holdAlarmCommit) {
    git(['add', '-A', 'reports']);
    const c = git([...IDENT, 'commit', '-q', '-m', `auto: consolidate ALARM ${day}`, '-m', alarms.join(', ')]);
    if (c.ok) { const p = pushRetry(); console.log(`[consolidate]     alarm committed, push ${p.status}`); }
  }
  const parts = rep ? [`merged ${rep.merged.length}`, `rejected ${rep.rejected.length}`, `quarantined ${rep.quarantined.length}`, `expired ${rep.cur.expired.length}`, `zombies ${rep.cur.zombies.length}`, `over-budget ${rep.cur.overBudget.length}`] : ['aborted early'];
  log(11, `${alarms.length ? 'FAILED [' + alarms.join(', ') + ']' : 'OK'} · ${parts.join(' · ')}${push ? ` · push ${push.status}` : ''}`);
  if (RUN.tick) {
    RUN.tick.ran.push('summary');
    RUN.tick.exit = alarms.length ? 1 : 0;
    RUN.writeTick();
    // Per-run cost line (FounderOS pattern 5): even local $0 runs log a line —
    // the habit is what makes the $10/mo budget enforceable when API seats run.
    try {
      appendFileSync(P('reports', 'cost-runs.jsonl'),
        JSON.stringify({ ts: new Date().toISOString(), job: 'consolidate', model: 'local', tokens_in: 0, tokens_out: 0, usd: 0, exit: RUN.tick.exit }) + '\n');
    } catch (e) { console.error(`[consolidate] cost line unwritable: ${e.message}`); }
  }
  return alarms.length ? 1 : 0;
}

try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
  if (e instanceof Exit) { console.error(e.message); process.exitCode = e.code; } else throw e;
}
