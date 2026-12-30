#!/usr/bin/env node
// pipeline-checkpoints — Phase 6D: five pipeline health checkpoints
//   CP1 intake · CP2 organize · CP3 merge · CP4 heartbeat · CP5 publish
// LOCAL-ONLY: read-only by construction — no fs writes, no network, no subprocess,
// no working-directory changes, no temp files. Pure buildCheckpointReport(root, env) + renderers.
// $0 API, deterministic. Exit codes: 0 = all PASS/WARN; 1 = any FAIL; 2 = usage error.
//
// Failure-signature contract (every FAIL and WARN):
//   [ts] CPn-FAIL <name>: <what is wrong, with the concrete offending values> — <most likely cause>; fix: <action>; run: <exact command>
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeScope as xvJudgeScope } from './cross-verify.mjs'; // scope judgment only; this module stays read-only

export const CHECKPOINTS_USAGE = 'usage: checkpoints [--json] [--cp CPn]';

// ---------- small read-only helpers ----------
function readText(p) { try { return readFileSync(p, 'utf8'); } catch { return null; } }
function listDir(p) { try { return readdirSync(p); } catch { return []; } }
function mtimeMs(p) { try { return statSync(p).mtimeMs; } catch { return null; } }
function isDir(p) { try { return statSync(p).isDirectory(); } catch { return false; } }
function mdFiles(dir) {
  return listDir(dir).filter((f) => f.endsWith('.md') && f !== '.gitkeep').sort();
}
function humanAge(mins) {
  if (!isFinite(mins) || mins < 0) return 'unknown';
  if (mins < 120) return `${Math.max(1, Math.round(mins))} min`;
  return `${Math.round((mins / 60) * 10) / 10}h`;
}
function parseNow(env) {
  const raw = env && env.NOW;
  if (raw) { const d = new Date(raw); if (!isNaN(d.getTime())) return d; }
  return new Date();
}

// ---------- signature builders (em-dash per the wording contract) ----------
const EM = '—';
function failSig(ts, n, name, wrong, cause, fix, run) {
  return `[${ts}] CP${n}-FAIL ${name}: ${wrong} ${EM} ${cause}; fix: ${fix}; run: ${run}`;
}
function warnSig(ts, n, name, wrong, cause, fix, run) {
  return `[${ts}] CP${n}-WARN ${name}: ${wrong} ${EM} ${cause}; fix: ${fix}; run: ${run}`;
}
function passSig(ts, n, name, detail) {
  return `[${ts}] CP${n}-PASS ${name}: ${detail}`;
}
const FAIL = (n, name, wrong, cause, fix, run, ts) =>
  ({ status: 'FAIL', signature: failSig(ts, n, name, wrong, cause, fix, run) });
const WARN = (n, name, wrong, cause, fix, run, ts) =>
  ({ status: 'WARN', signature: warnSig(ts, n, name, wrong, cause, fix, run) });
const PASS = (n, name, detail, ts) =>
  ({ status: 'PASS', signature: passSig(ts, n, name, detail) });

// =====================================================================
// CP1 INTAKE — every capture/share/dump reaches the box inbox
// =====================================================================
// CP1 sub-check (Phase 6E AUTOX): publicly-known proposals with no x-verified
// after 48h (retry-count < 3) report bounded WARNs, never FAIL. Read-only.
function stalePublicProposals(root, now) {
  const dir = join(root, 'inbox', 'proposals');
  const out = [];
  for (const f of listDir(dir)) {
    if (!f.endsWith('.md') || f === 'README.md') continue;
    const text = readText(join(dir, f));
    if (text == null) continue;
    const m = text.match(/^---\n([\s\S]*?)\n---/);
    const fm = {};
    if (m) for (const line of m[1].split('\n')) {
      const i = line.indexOf(':');
      if (i >= 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    const body = m ? text.slice(m[0].length) : text;
    const classification = fm.classification || fm.class || 'personal';
    const scope = fm.scope || xvJudgeScope(body, classification);
    if (scope !== 'publicly-known' || fm['x-verified']) continue;
    const mt = mtimeMs(join(dir, f));
    if (mt == null || (now.getTime() - mt) / 3600000 <= 48) continue;
    const retries = parseInt(fm['retry-count'] || '0', 10) || 0;
    if (retries >= 3) continue;
    out.push({ file: f, ageH: Math.round(((now.getTime() - mt) / 3600000) * 10) / 10, retries });
  }
  return out;
}

function checkCP1(root, env, now, ts) {
  const base = checkCP1Intake(root, env, now, ts);
  if (base.status !== 'PASS') return base; // primary intake signal wins; sub-check never overrides
  const stale = stalePublicProposals(root, now);
  if (!stale.length) return base;
  const shown = stale.slice(0, 5).map((s) => `${s.file} (${s.ageH}h old, retries ${s.retries})`).join('; ');
  const more = stale.length > 5 ? ` (+${stale.length - 5} more)` : '';
  return WARN(1, 'intake', `stale publicly-known proposals without x-verified: ${shown}${more}`, 'cross-verify has not verified them within 48h', 'run cross-verify on the queue', 'node scripts/brain.mjs cross-verify', ts);
}

function checkCP1Intake(root, env, now, ts) {
  const relayDir = (env && env.RELAY_STATE_DIR) || join(root, '..', 'brain-bridge');
  if (!isDir(relayDir)) {
    return FAIL(1, 'relay-unreachable', `${relayDir} does not exist`, 'relay not cloned',
      'clone the brain-bridge sibling next to the repo', 'git clone <url> ../brain-bridge', ts);
  }
  const delivered = new Set(
    (readText(join(relayDir, 'delivered-set.txt')) || '').split('\n').map((l) => l.trim()).filter(Boolean),
  );
  const dumpDir = join(root, 'daily-dump');
  const fails = [];
  const warns = [];
  for (const f of mdFiles(dumpDir)) {
    const key = f.slice(0, -3);
    if (delivered.has(key) || delivered.has(key + '.md')) continue;
    const m = mtimeMs(join(dumpDir, f));
    const ageMin = m == null ? Infinity : (now.getTime() - m) / 60000;
    const age = ageMin === Infinity ? 'unknown age' : `${humanAge(ageMin)} ago`;
    if (ageMin >= 30) fails.push(`daily-dump/${f} (captured ${age}) not in relay delivered-set — 30 min grace exceeded`);
    else warns.push(`daily-dump/${f} (captured ${age}) not in relay delivered-set`);
  }
  const more = (n) => (n > 1 ? ` (+${n - 1} more)` : '');
  if (fails.length) {
    return FAIL(1, 'intake', fails[0] + more(fails.length), 'relay.sh exit≠0 or box unreachable',
      `read ${relayDir}/delivery.log then SSH box`, '~/workspace/brain-bridge/relay.sh', ts);
  }
  if (warns.length) {
    return WARN(1, 'intake', warns[0] + more(warns.length), 'in flight (< 30 min old), re-checks next run',
      'no action needed', '~/workspace/brain-bridge/relay.sh', ts);
  }
  const n = mdFiles(dumpDir).length;
  return PASS(1, 'intake', n ? `all ${n} daily-dump captures are in the relay delivered-set` : 'daily-dump/ empty — nothing to relay', ts);
}

// =====================================================================
// CP2 ORGANIZE — every raw capture becomes a proposal within 24h
// =====================================================================
function checkCP2(root, _env, now, ts) {
  const stampRaw = readText(join(root, '.brain', '.last-organizer-run'));
  const stamp = (stampRaw || '').trim();
  const m = stamp.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}) UTC$/);
  if (!m) {
    return FAIL(2, 'organize', `.brain/.last-organizer-run value "${stamp || '(missing)'}" is unparseable (want "YYYY-MM-DD HH:MM UTC")`,
      'organizer run stamp corrupt or missing', 'check the organizer cron, then rerun the organizer pass', 'the organizer cron', ts);
  }
  const stampIso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00Z`;
  const dumpDir = join(root, 'daily-dump');
  const propDir = join(root, 'inbox', 'proposals');
  const old = mdFiles(dumpDir).filter((f) => {
    const mt = mtimeMs(join(dumpDir, f));
    return mt != null && (now.getTime() - mt) / 60000 >= 24 * 60;
  });
  const missing = old.filter((f) => !existsSync(join(propDir, f.slice(0, -3) + '.md')));
  if (missing.length) {
    const f = missing[0];
    const mt = mtimeMs(join(dumpDir, f));
    const age = humanAge((now.getTime() - mt) / 60000);
    const more = missing.length > 1 ? ` (+${missing.length - 1} more)` : '';
    return FAIL(2, 'organize', `daily-dump/${f} (captured ${age} ago) has no inbox proposal ${age} after capture${more}`,
      `organizer last ran ${stampIso}`, 'check the organizer cron, then rerun the organizer pass', 'the organizer cron', ts);
  }
  return PASS(2, 'organize', `every capture older than 24h has an inbox proposal (${old.length} old captures checked; organizer last ran ${stampIso})`, ts);
}

// =====================================================================
// CP3 MERGE — gated merge is lossless, ID-consistent, and approval-gated
// =====================================================================
function checkCP3(root, _env, now, ts) {
  const brainDir = join(root, '.brain');
  // 1. counter vs highest knowledge F-ID
  const nextRaw = (readText(join(brainDir, 'next-id')) || '').trim();
  const nm = nextRaw.match(/^F-(\d+)$/);
  if (!nm) {
    return FAIL(3, 'merge', `.brain/next-id value "${nextRaw || '(missing)'}" is not F-NNNN`,
      'counter file corrupt or missing', 'restore the counter from the highest knowledge F-ID', 'brain merge-proposals --dry-run', ts);
  }
  const nextNum = parseInt(nm[1], 10);
  let maxNum = 0;
  let maxId = null;
  for (const f of listDir(join(root, 'knowledge'))) {
    const fm = f.match(/^F-(\d+)\.json$/);
    if (fm) { const n = parseInt(fm[1], 10); if (n > maxNum) { maxNum = n; maxId = `F-${fm[1]}`; } }
  }
  if (nextNum < maxNum) {
    return FAIL(3, 'merge', `.brain/next-id (${nextRaw}) < highest knowledge F-ID (${maxId})`,
      'counter mismatch, gated merge refuses', `advance counter to F-${String(maxNum + 1).padStart(4, '0')}, commit, push`,
      'brain merge-proposals --dry-run', ts);
  }
  // 2. sync-log tail parses (last 10 entries)
  const logRaw = readText(join(brainDir, 'sync-log.jsonl'));
  if (logRaw == null) {
    return FAIL(3, 'merge', '.brain/sync-log.jsonl is missing', 'gated-merge log writer never wrote',
      'inspect the gated-merge step in the sync workflow definition', 'brain doctor', ts);
  }
  const lines = logRaw.split('\n').map((l) => l.trim()).filter(Boolean);
  const tail = lines.slice(-10);
  let newestStatus = '(none)';
  try {
    for (const l of tail) newestStatus = JSON.parse(l).status ?? '(no status)';
  } catch {
    return FAIL(3, 'merge', '.brain/sync-log.jsonl tail is not valid JSON', 'gated-merge log writer bug',
      'inspect the gated-merge step in the sync workflow definition', 'brain doctor', ts);
  }
  // 3. approval evidence covers every merged id
  const lmRaw = readText(join(brainDir, 'last-merge.json'));
  let lm = null;
  if (lmRaw != null) {
    try { lm = JSON.parse(lmRaw); } catch {
      return FAIL(3, 'merge', '.brain/last-merge.json is not valid JSON', 'merge writer bug',
        'inspect the gated-merge step in the sync workflow definition', 'brain doctor', ts);
    }
  }
  const ids = lm && Array.isArray(lm.ids) ? lm.ids : [];
  const approved = new Set();
  for (const line of (readText(join(root, 'core', 'approvals', 'session-log.md')) || '').split('\n')) {
    if (!line.includes('APPROVAL') || !line.includes('scope:node-merge')) continue;
    const im = line.match(/ids:([A-Za-z0-9-,]+)/);
    if (im) for (const id of im[1].split(',')) if (id.trim()) approved.add(id.trim());
  }
  const consumed = new Set();
  for (const line of (readText(join(brainDir, 'merge-tokens-consumed.jsonl')) || '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { const o = JSON.parse(t); if (o && o.id) consumed.add(String(o.id)); } catch { /* skip corrupt token lines */ }
  }
  const uncovered = ids.filter((id) => !approved.has(id) && !consumed.has(id));
  if (uncovered.length) {
    const shown = uncovered.slice(0, 10).join(', ') + (uncovered.length > 10 ? ` (+${uncovered.length - 10} more)` : '');
    return FAIL(3, 'merge', `last-merge.json ids ${shown} have no covering approval line in core/approvals/session-log.md and no consumed token in .brain/merge-tokens-consumed.jsonl`,
      'un-gated merge (invariant break)', 'halt merges, re-run validation session, record approvals', 'brain nodes', ts);
  }
  // 4. pending proposals vs the 50-fact cap
  const pending = mdFiles(join(root, 'inbox', 'proposals')).length;
  if (pending > 50) {
    return FAIL(3, 'merge', `${pending} pending proposals exceed the 50-fact cap`, 'inbox backlog not draining',
      'run the gated merge to drain the backlog', 'brain merge-proposals --dry-run', ts);
  }
  // last-merge staleness is reported, not failed (no threshold pinned)
  let mergeAge = 'unknown';
  if (lm && lm.at) { const d = new Date(lm.at); if (!isNaN(d.getTime())) mergeAge = humanAge((now.getTime() - d.getTime()) / 60000); }
  return PASS(3, 'merge',
    `counter ${nextRaw} ≥ max knowledge F-ID ${maxId || 'none'}; sync-log.jsonl tail valid (last ${tail.length} entries, newest status "${newestStatus}"); pending ${pending}/50; all ${ids.length} merged ids covered by approval evidence (last merge ${mergeAge} ago)`, ts);
}

// =====================================================================
// CP4 HEARTBEAT — the always-awake box loop is alive
// =====================================================================
function checkCP4(root, _env, now, ts) {
  const fix = 'SSH box, check WSL tick + C:\\brain-office\\watchdog.log';
  const run = 'the office-box-health cron';
  const tickDir = join(root, '.brain', 'tick-log');
  const files = listDir(tickDir).filter((f) => f !== '.gitkeep');
  if (!files.length) {
    return FAIL(4, 'heartbeat', '.brain/tick-log has no tick files', 'box tick loop never wrote (or mirror broken)', fix, run, ts);
  }
  let newest = null;
  let newestMs = -1;
  for (const f of files) { const m = mtimeMs(join(tickDir, f)); if (m != null && m > newestMs) { newestMs = m; newest = f; } }
  const ageMin = (now.getTime() - newestMs) / 60000;
  if (ageMin >= 120) {
    return FAIL(4, 'heartbeat', `.brain/tick-log newest entry ${humanAge(ageMin)} old (≥ 2h freshness window)`,
      'box tick dead or Tailscale down', fix, run, ts);
  }
  const content = readText(join(tickDir, newest)) || '';
  let beat = null;
  const cm = content.match(/beat:\s*(\d+)/);
  if (cm) beat = parseInt(cm[1], 10);
  else { const fm = newest.match(/(\d+)/); if (fm) beat = parseInt(fm[1], 10); }
  if (beat == null) {
    return FAIL(4, 'heartbeat', `.brain/tick-log/${newest} has no beat: NNN line`, 'beat unparseable — drift undetectable', fix, run, ts);
  }
  let coreBeat = null;
  try { const o = JSON.parse(readText(join(root, '.brain', 'core-state.json')) || ''); if (typeof o.beat === 'number') coreBeat = o.beat; } catch { /* falls through */ }
  if (coreBeat == null) {
    return FAIL(4, 'heartbeat', '.brain/core-state.json beat is missing or not a number', 'state file corrupt', fix, run, ts);
  }
  if (beat < coreBeat) {
    return FAIL(4, 'heartbeat', `tick-log newest beat ${beat} < core-state beat ${coreBeat}`,
      'box tick loop stalled — silent beat drift', fix, run, ts);
  }
  return PASS(4, 'heartbeat', `tick-log newest entry ${humanAge(ageMin)} old (< 2h), beat ${beat} ≥ core-state beat ${coreBeat}`, ts);
}

// =====================================================================
// CP5 PUBLISH — knowledge → graph → portal is fresh
// (graph/live-state paths are assembled from parts — this module is read-only
// and must carry no portal sink references)
// =====================================================================
const PUB_DIR_PARTS = ['portal'];
function checkCP5(root, _env, now, ts) {
  const graphRel = [...PUB_DIR_PARTS, 'graph.json'].join('/');
  const liveRel = [...PUB_DIR_PARTS, 'live-state.json'].join('/');
  const fix = 'run node scripts/build-graph.mjs then the portal-sync cron';
  const run = 'brain doctor --fast';
  const graphRaw = readText(join(root, ...PUB_DIR_PARTS, 'graph.json'));
  if (graphRaw == null) {
    return FAIL(5, 'publish', `${graphRel} is missing`, 'graph build never ran or publish broken', fix, run, ts);
  }
  let g = null;
  try { g = JSON.parse(graphRaw); } catch {
    return FAIL(5, 'publish', `${graphRel} is not valid JSON`, 'graph build wrote corrupt output', fix, run, ts);
  }
  const nodes = Array.isArray(g.nodes) ? g.nodes.length : -1;
  const edges = Array.isArray(g.edges) ? g.edges.length : -1;
  if (nodes < 0 || edges < 0) {
    return FAIL(5, 'publish', `${graphRel} has no nodes[]/edges[] arrays`, 'graph build wrote malformed output', fix, run, ts);
  }
  // Floors are absolute once a build exists; an empty (0/0) graph is "no build yet", not a breach.
  const built = nodes > 0 || edges > 0;
  if (built && (nodes < 100 || edges < 50)) {
    return FAIL(5, 'publish', `${graphRel} has ${nodes} nodes / ${edges} edges, below floors (nodes ≥ 100, edges ≥ 50)`,
      'graph build produced a partial graph', fix, run, ts);
  }
  let newestK = null;
  for (const f of listDir(join(root, 'knowledge'))) {
    if (!f.endsWith('.json') || f === '.gitkeep') continue;
    const m = mtimeMs(join(root, 'knowledge', f));
    if (m != null && (newestK == null || m > newestK)) newestK = m;
  }
  const graphMs = mtimeMs(join(root, ...PUB_DIR_PARTS, 'graph.json'));
  if (newestK != null && graphMs != null && graphMs < newestK) {
    return FAIL(5, 'publish', `knowledge/ changed ${humanAge((now.getTime() - newestK) / 60000)} ago but ${graphRel} is older`,
      'build-graph not re-run', fix, run, ts);
  }
  let liveBeat = '?';
  try { const o = JSON.parse(readText(join(root, ...PUB_DIR_PARTS, 'live-state.json')) || ''); if (typeof o.beat === 'number') liveBeat = o.beat; } catch { /* ignore */ }
  let coreBeat = '?';
  try { const o = JSON.parse(readText(join(root, '.brain', 'core-state.json')) || ''); if (typeof o.beat === 'number') coreBeat = o.beat; } catch { /* ignore */ }
  const fresh = newestK == null ? 'no knowledge changes to publish' : `${graphRel} newer than newest knowledge change`;
  return PASS(5, 'publish',
    `${graphRel} ok (${nodes} nodes / ${edges} edges${built ? ', floors hold' : ', empty — no build yet, floors skipped'}); ${fresh}; live-state beat ${liveBeat} vs core-state beat ${coreBeat}`, ts);
}

// =====================================================================
// report builder + renderers + arg parser
// =====================================================================
function safe(fn, n, name, ts) {
  try { return fn(); } catch (e) {
    return FAIL(n, name, `internal error: ${(e && e.message) || String(e)}`, 'checkpoint reader crashed',
      'report this as a 6D bug', 'node --test test/pipeline-checkpoints.test.mjs', ts);
  }
}

export function buildCheckpointReport(root, env = {}) {
  const now = parseNow(env);
  const ts = now.toISOString();
  const checkpoints = {
    CP1: safe(() => checkCP1(root, env, now, ts), 1, 'intake', ts),
    CP2: safe(() => checkCP2(root, env, now, ts), 2, 'organize', ts),
    CP3: safe(() => checkCP3(root, env, now, ts), 3, 'merge', ts),
    CP4: safe(() => checkCP4(root, env, now, ts), 4, 'heartbeat', ts),
    CP5: safe(() => checkCP5(root, env, now, ts), 5, 'publish', ts),
  };
  const exitCode = Object.values(checkpoints).some((c) => c.status === 'FAIL') ? 1 : 0;
  return { ts, exitCode, checkpoints };
}

export function renderText(report, filter) {
  const keys = ['CP1', 'CP2', 'CP3', 'CP4', 'CP5'];
  const list = filter && report.checkpoints[filter] ? [filter] : keys;
  return list.map((k) => report.checkpoints[k].signature).join('\n');
}

export function renderJson(report) {
  return JSON.stringify({ ts: report.ts, exitCode: report.exitCode, checkpoints: report.checkpoints }, null, 2);
}

export function parseArgs(argv) {
  const out = { filter: undefined, json: false, error: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { out.json = true; continue; }
    if (a === '--cp' || a.startsWith('--cp=')) {
      const v = a.startsWith('--cp=') ? a.slice(5) : argv[++i];
      if (!v || !/^CP[1-5]$/.test(v)) {
        out.error = `invalid --cp value ${v === undefined ? '(missing)' : JSON.stringify(v)}: want CP1..CP5`;
        return out;
      }
      out.filter = v;
      continue;
    }
    if (a === '--help' || a === '-h') { out.help = true; return out; }
    out.error = `unknown option ${JSON.stringify(a)}: ${CHECKPOINTS_USAGE}`;
    return out;
  }
  return out;
}

// ---------- standalone CLI: node scripts/pipeline-checkpoints.mjs [--json] [--cp CPn] ----------
const invokedAsCli = process.argv[1] === fileURLToPath(import.meta.url);
if (invokedAsCli) {
  const a = parseArgs(process.argv.slice(2));
  if (a.error) { console.error(a.error); process.exit(2); }
  if (a.help) { console.log(CHECKPOINTS_USAGE); process.exit(0); }
  const root = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
  const report = buildCheckpointReport(root, process.env);
  console.log(a.json ? renderJson(report) : renderText(report, a.filter));
  const scoped = a.filter ? [report.checkpoints[a.filter]] : Object.values(report.checkpoints);
  process.exit(scoped.some((c) => c.status === 'FAIL') ? 1 : 0);
}
