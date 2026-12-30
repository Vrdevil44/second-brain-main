#!/usr/bin/env node
// forget — owner-ordered removal of ONE fact from the working tree and every derived store (acceptance 24). Zero dependencies.
// Exit codes: 0 ok · 1 fact not found / bad state · 2 usage.
// Usage: BRAIN_ROOT=. node scripts/forget.mjs F-NNNN [--apply] [--include-core] [--json]     (default: dry-run, nothing written)
// What it does (--apply): the fact line in knowledge/ becomes a tombstone (never deleted, SYNC.md section 3); copies of its text in
// inbox/processed|rejected are redacted; .brain/brain.db is rebuilt from scratch; core/ lines are touched ONLY with --include-core.
// What it CANNOT do: git history keeps the old text, daily-dump/ is immutable raw history, GitHub issues and the capture repo are
// outside this repo. Those are reported as residue. Removing them is an owner-ordered purge (SYNC.md section 6, docs/purge-rehearsal.md).
// Tombstone shape: doctor's status enum is frozen (active|superseded|contested), so the line is `status:superseded superseded_by:<own id>`
// with text `[forgotten DATE]`; the search index hides superseded facts by default, and the key/ev/conf no longer carry the content.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, rmSync, renameSync } from 'node:fs';
import { join, dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.BRAIN_ROOT || join(SCRIPTS, '..'));
const P = (...a) => join(ROOT, ...a);
const rel = (p) => relative(ROOT, p).split(sep).join('/');
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
class Exit extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const die = (code, msg) => { throw new Exit(code, msg); };
const ID_RE = /^F-\d{4,}$/;
const MIN_NEEDLE = 8; // shorter strings match too much to be a trustworthy residue signal

function today() {
  const d = process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}
function walk(dir) {
  let out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names.sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out = out.concat(walk(p));
    else out.push(p);
  }
  return out;
}
const git = (args) => {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return { ok: r.status === 0, out: (r.stdout || '').trim() };
};

// [F-N] <prefix> | text | <provenance>; parse from the edges, text may contain " | " (schema/fact.v1.md)
function parseLine(line) {
  const m = /^\[(F-\d+)\] (.*)$/.exec(line);
  if (!m) return null;
  const rest = m[2];
  const a = rest.indexOf(' | '); const b = rest.lastIndexOf(' | ');
  if (a < 0 || b <= a) return null;
  return { id: m[1], prefix: rest.slice(0, a), text: rest.slice(a + 3, b), prov: rest.slice(b + 3) };
}
const field = (s, k) => (new RegExp(`(?:^|\\s)${k}:(\\S+)`).exec(s) || [])[1] || '';

function findFact(id) {
  for (const abs of walk(P('knowledge')).filter((f) => f.endsWith('.md'))) {
    const lines = read(abs).split('\n');
    const idx = lines.findIndex((l) => l.startsWith(`[${id}] `));
    if (idx >= 0) {
      const f = parseLine(lines[idx]);
      if (f) return { abs, lines, idx, ...f };
    }
  }
  return null;
}

function tombstone(f, date) {
  const recorded = field(f.prefix, 'recorded');
  const from = (field(f.prefix, 'valid').split('..')[0]) || recorded;
  const until = date < from ? from : date;
  const src = field(f.prov, 'src') || 'muse';
  return `[${f.id}] recorded:${recorded} valid:${from}..${until} status:superseded superseded_by:${f.id} | [forgotten ${date}] | src:${src} conf:observed key:forgotten-${f.id.toLowerCase()} ev:—`;
}

// strings whose presence outside the tombstone means residue: the fact text, any quoted evidence, and the F-ID itself
function needlesOf(f) {
  const ev = /\bev:(.*)$/.exec(f.prov)?.[1] || '';
  const quoted = [...ev.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  return [...new Set([f.text, ...quoted])].filter((n) => n.length >= MIN_NEEDLE && !n.startsWith('[forgotten'));
}
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
function hitsIn(text, needles, id) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    const l = norm(line);
    if (needles.some((n) => l.includes(norm(n))) || new RegExp(`\\b${id}\\b`).test(line)) hits.push(i + 1);
  });
  return hits;
}
// NOTE: redact removes content, not the id — a forgotten fact's F-ID stays permanently in the append-only,
// git-committed portal/graph-history.jsonl (rows carry ids/beats/counts only, never text). Not rewritten here.
const redactLine = (line, needles, id) => {
  let out = line;
  for (const n of needles) out = out.split(n).join('[forgotten]');
  return out.replace(new RegExp(`\\b${id}\\b`, 'g'), '[forgotten-id]');
};

function classify(file) {
  if (file === 'INDEX.md' || file === 'index.json') return 'derived'; // regenerated from the cleaned tree, never hand-edited
  if (file.startsWith('core/')) return 'core';
  if (/^inbox\/(processed|rejected)\//.test(file)) return 'archive';
  if (file.startsWith('knowledge/')) return 'knowledge';
  if (file.startsWith('daily-dump/')) return 'immutable';
  return 'other';
}

function plan(id) {
  const f = findFact(id);
  if (!f) die(1, `${id} not found in knowledge/`);
  const date = today();
  const already = f.text.startsWith('[forgotten');
  const needles = already ? [] : needlesOf(f);
  const self = rel(f.abs);
  // residue scan over every tracked-or-untracked text file we own; never .git or the db (handled separately)
  const scan = [];
  for (const abs of walk(ROOT)) {
    const r = rel(abs);
    if (r.startsWith('.git/') || r.startsWith('.brain/brain.db') || r.startsWith('node_modules/') || !/\.(md|json|jsonl|txt)$/.test(r)) continue;
    let text; try { text = read(abs); } catch { continue; }
    let hits = hitsIn(text, needles, id);
    if (r === self) hits = hits.filter((n) => n - 1 !== f.idx); // the line we are about to tombstone
    if (hits.length) scan.push({ file: r, kind: classify(r), lines: hits });
  }
  // supersede chain / disputes that name this fact: other facts that may carry the same information
  const related = [];
  for (const s of scan.filter((x) => x.kind === 'knowledge')) {
    const ls = read(P(s.file)).split('\n');
    for (const n of s.lines) {
      const p = parseLine(ls[n - 1] || '');
      if (p && p.id !== id) related.push({ id: p.id, file: s.file, link: new RegExp(`(superseded_by|contests):${id}\\b`).test(ls[n - 1]) ? 'linked' : 'same-text' });
    }
  }
  const hist = needles.length ? needles.map((n) => git(['log', '--all', '--format=%h', '-S', n]).out.split('\n').filter(Boolean)) : [];
  const commits = [...new Set(hist.flat())];
  const dbPath = P('.brain', 'brain.db');
  return { f, date, already, needles, scan, related, commits, dbExists: existsSync(dbPath) };
}

function writeAtomic(path, content) {
  const tmp = `${path}.brain-tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

function apply(pl, { includeCore }) {
  const { f, date, needles } = pl;
  const done = { tombstoned: null, redacted: [], coreRedacted: [], coreSkipped: [], db: 'absent', index: 'absent', peersUnlinked: [] };
  // 1. the fact itself (+ drop a one-way contest link on its dispute peer)
  if (!pl.already) {
    f.lines[f.idx] = tombstone(f, date);
    const peer = field(f.prefix, 'contests') || field(f.prov, 'contests');
    if (peer) {
      const pf = findFact(peer);
      if (pf && pf.abs !== f.abs) {
        pf.lines[pf.idx] = pf.lines[pf.idx].replace(new RegExp(` contests:${f.id}\\b`), '');
        writeAtomic(pf.abs, pf.lines.join('\n'));
        done.peersUnlinked.push(peer);
      } else if (pf) f.lines[pf.idx] = f.lines[pf.idx].replace(new RegExp(` contests:${f.id}\\b`), '');
    }
    const text = f.lines.join('\n').replace(/^(---\n[\s\S]*?)^updated:.*$/m, `$1updated: ${date}`);
    writeAtomic(f.abs, text);
    done.tombstoned = rel(f.abs);
  }
  // 2. copies of the text: archives always, core/ only when the owner said so; knowledge/immutable/other are residue, not edited
  for (const s of pl.scan) {
    if (s.kind === 'archive' || (s.kind === 'core' && includeCore)) {
      const abs = P(s.file);
      const out = read(abs).split('\n').map((l, i) => (s.lines.includes(i + 1) ? redactLine(l, needles, f.id) : l)).join('\n');
      writeAtomic(abs, out);
      (s.kind === 'core' ? done.coreRedacted : done.redacted).push(s.file);
    } else if (s.kind === 'core') done.coreSkipped.push(s.file);
  }
  // 3. INDEX.md quotes core/ summaries, so it is regenerated from the cleaned tree (the generator is the only writer of that file)
  if (existsSync(P('INDEX.md')) && existsSync(P('scripts', 'build-index.mjs'))) {
    const r = spawnSync(process.execPath, [P('scripts', 'build-index.mjs')], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: ROOT } });
    if (r.status !== 0) die(1, `INDEX.md regeneration failed: ${(r.stderr || r.stdout).split('\n')[0]}`);
    done.index = needles.some((n) => norm(read(P('INDEX.md'))).includes(norm(n))) ? 'REGENERATED-BUT-STILL-CONTAINS-TEXT' : 'regenerated, text absent';
  }
  // 4. FTS index: delete the file and its WAL/SHM, rebuild from the (now clean) tree, then prove the old text is gone from the bytes
  if (pl.dbExists) {
    for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(P('.brain', `brain.db${suffix}`), { force: true });
    const r = spawnSync(process.execPath, [join(SCRIPTS, 'search.mjs'), '--reindex', '--full'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: ROOT } });
    if (r.status !== 0) die(1, `brain.db rebuild failed: ${(r.stderr || r.stdout).split('\n')[0]}`);
    const bytes = readFileSync(P('.brain', 'brain.db')).toString('utf8').toLowerCase();
    const leaked = needles.filter((n) => bytes.includes(n.toLowerCase()));
    done.db = leaked.length ? 'REBUILT-BUT-STILL-CONTAINS-TEXT' : 'rebuilt, text absent';
  }
  return done;
}

function report(id, pl, done, applied) {
  const L = [];
  L.push(`forget ${id} (${applied ? 'APPLIED' : 'dry-run, nothing written'})`);
  L.push(pl.already ? `  fact: already a tombstone (original text unknown, scanning for ${id} only)` : `  fact: ${rel(pl.f.abs)}:${pl.f.idx + 1} -> ${applied ? 'tombstoned' : 'would become'} "[forgotten ${pl.date}]" (status:superseded superseded_by:${id}, key/ev/conf scrubbed)`);
  if (pl.scan.some((x) => x.kind === 'derived')) L.push(`  INDEX.md: ${applied ? done.index : 'mentions it (core summary); would be regenerated by build-index'}`);
  L.push(`  brain.db: ${applied ? done.db : pl.dbExists ? 'would delete and rebuild from scratch' : 'not present, nothing to purge'}`);
  const byKind = (k) => pl.scan.filter((s) => s.kind === k);
  for (const s of byKind('archive')) L.push(`  ${applied ? 'redacted' : 'would redact'}: ${s.file} (lines ${s.lines.join(',')})`);
  for (const s of byKind('core')) L.push(applied && done.coreRedacted.includes(s.file) ? `  redacted (core, --include-core): ${s.file} (lines ${s.lines.join(',')})` : `  OWNER ACTION: ${s.file} lines ${s.lines.join(',')} mention it; core/ is red tier: pass --include-core on the same --apply run (the text is unrecoverable once tombstoned), or edit by hand`);
  L.push('RESIDUE (not removed by forget):');
  const res = [...byKind('knowledge'), ...byKind('immutable'), ...byKind('other')];
  for (const s of res) L.push(`  ${s.kind === 'immutable' ? 'immutable raw history' : s.kind === 'knowledge' ? 'other knowledge page' : 'other file'}: ${s.file} (lines ${s.lines.join(',')})`);
  for (const r of pl.related) L.push(`  related fact ${r.id} in ${r.file} (${r.link}): decide separately whether it needs forgetting`);
  L.push(`  git history: ${pl.commits.length ? `${pl.commits.length} commit(s) still contain the original text (${pl.commits.slice(0, 5).join(' ')}${pl.commits.length > 5 ? ' ...' : ''})` : 'no commit found containing the text (pickaxe search; a rewritten or paraphrased copy would not match)'}`);
  L.push('  The tombstone commit does NOT remove the old text from history, clones or forks. True purge (git filter-repo + force-push) is owner-ordered only: SYNC.md section 6, docs/purge-rehearsal.md.');
  L.push('  Outside this repo, check by hand: GitHub issues (capture workflow redacts only quarantined ones), dream-brain-capture media, Gmail/Calendar sources of pulled proposals, the iPhone Shortcut outbox, paraphrases in core/hot.md.');
  if (!applied) L.push('Re-run with --apply to perform the changes above. Nothing is committed either way; review `git diff`, then commit.');
  return L.join('\n');
}

function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`forget — owner-ordered removal of one fact (acceptance 24); dry-run unless --apply

Usage: BRAIN_ROOT=. node scripts/forget.mjs F-NNNN [--apply] [--include-core] [--json]
  (default)       report what would change and what would remain; writes nothing
  --apply         tombstone the fact, redact inbox/processed|rejected copies, rebuild .brain/brain.db
  --include-core  also redact matching lines in core/ (red tier; owner-ordered only)
  --json          machine-readable report
History, daily-dump/, GitHub issues and the capture repo are NOT touched: reported as residue (SYNC.md section 6).`);
    return 0;
  }
  const flags = argv.filter((a) => a.startsWith('--'));
  const pos = argv.filter((a) => !a.startsWith('--'));
  const unknown = flags.filter((a) => !['--apply', '--dry-run', '--include-core', '--json'].includes(a));
  if (unknown.length) die(2, `unknown option: ${unknown[0]}`);
  if (flags.includes('--apply') && flags.includes('--dry-run')) die(2, '--apply and --dry-run are mutually exclusive');
  if (pos.length !== 1 || !ID_RE.test(pos[0])) die(2, 'needs exactly one fact id like F-0042');
  const id = pos[0];
  const doApply = flags.includes('--apply');
  const pl = plan(id);
  const done = doApply ? apply(pl, { includeCore: flags.includes('--include-core') }) : null;
  if (flags.includes('--json')) {
    console.log(JSON.stringify({
      id, applied: doApply, page: rel(pl.f.abs), alreadyForgotten: pl.already, dbExists: pl.dbExists, done,
      residue: { files: pl.scan.filter((s) => ['knowledge', 'immutable', 'other'].includes(s.kind)), related: pl.related, gitCommits: pl.commits, gitHistoryRetains: pl.commits.length > 0 },
      pending: pl.scan.filter((s) => s.kind === 'archive' || s.kind === 'core'),
    }, null, 2));
  } else console.log(report(id, pl, done, doApply));
  return 0;
}
try { process.exitCode = main(process.argv.slice(2)); } catch (e) {
  if (!(e instanceof Exit)) throw e;
  console.error(`forget: ${e.message}`);
  process.exitCode = e.code;
}
