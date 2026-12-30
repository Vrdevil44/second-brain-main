// self-eval.mjs — Phase D d3: nightly self-eval tripwire. Scores the golden ASK engine, compares per-query results
// with the stored baseline, and files at most one core demand when the score regresses. State is always advanced after
// a scored run, so a regression fires once per distinct regressed set; the open demand is the persistent signal.
//
//   node scripts/self-eval.mjs [--root DIR] [--dry-run]   one JSON line on stdout; exit 1 on regression, 0 otherwise, 2 usage
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { addDemand, readDemands } from './demands.mjs';
import { countOpenCoreDemands } from './core-demands.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');
const CORE_CEILING = 8;
const OPEN = new Set(['proposed', 'approved', 'in-work']);

export const EFFECTS = {
  reads: ['golden queries + ask bundle via golden-run (its own tree)', '.brain/eval state under --root'],
  writes: ['.brain/eval/self-eval-last.json + self-eval-history.jsonl under --root', 'at most one demand via the demand store on regression'],
  network: false,
  process: [],
};

// NOTE: golden-run resolves its own tree (BRAIN_ROOT or the script's parent) for the engine; the root argument of
// runSelfEval governs state + demand filing only.
async function defaultScoreFn() {
  const g = await import('./golden-run.mjs');
  const queries = g.loadQueries(path.join(REPO_ROOT, '.brain/eval/golden-queries.jsonl'));
  const rows = await g.runEngine('ask', queries);
  const s = g.summarize(rows, queries);
  const perQuery = {};
  for (const r of rows) if (typeof r.pass === 'boolean') perQuery[r.id] = r.pass;
  return { perQuery, passCount: s.pass_count, total: s.total };
}

function readPrev(file) {
  try {
    const o = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (o && typeof o === 'object' && o.per_query && typeof o.per_query === 'object' && Number.isFinite(o.pass_count)) return o;
  } catch { /* missing or malformed: no baseline */ }
  return null;
}

function gitSha(root) {
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { return null; }
}

function fileDemand({ root, prev, passCount, total, regressedIds }) {
  const out = { filedDemandId: null, deduped: false, refused: null };
  const token = `self-eval:${regressedIds.join(',')}`;
  try {
    const demands = readDemands(root);
    if (demands.some((d) => OPEN.has(d.status) && String(d.statement).includes(token))) return { ...out, deduped: true };
    if (countOpenCoreDemands(demands) >= CORE_CEILING) {
      return { ...out, refused: { code: 'CORE_CEILING', reason: `${CORE_CEILING}+ open core demands; not filing another` } };
    }
    const r = addDemand({
      root, kind: 'technique', source: 'core', asksHim: false, budget: 0.01,
      statement: `self-eval regression ${token}: golden ask ${prev.pass_count} -> ${passCount} of ${total}; regressed: ${regressedIds.join(', ') || 'none (count drop)'}`,
      rationale: 'Nightly self-eval tripwire: the golden ask score regressed against the stored baseline. The golden set is a tripwire, not a ranking instrument; any drop files this demand.',
      ev: ['.brain/eval/self-eval-history.jsonl'],
    });
    if (r && (r.refused || r.ok === false)) return { ...out, refused: { code: r.code, reason: r.reason } };
    return { ...out, filedDemandId: r.demand.id };
  } catch (err) {
    return { ...out, refused: { code: 'DEMAND_WRITE_FAILED', reason: err.message } };
  }
}

export async function runSelfEval({ root, scoreFn, now = new Date(), dryRun = false }) {
  const { perQuery, passCount, total } = await (scoreFn || defaultScoreFn)();
  const dir = path.join(root, '.brain', 'eval');
  const lastPath = path.join(dir, 'self-eval-last.json');
  const histPath = path.join(dir, 'self-eval-history.jsonl');

  const prev = readPrev(lastPath);
  const baselineEstablished = prev === null;
  const regressedIds = prev
    ? Object.keys(perQuery).filter((id) => prev.per_query[id] === true && perQuery[id] === false).sort()
    : [];
  const regression = regressedIds.length > 0 || Boolean(prev && passCount < prev.pass_count);

  let filing = { filedDemandId: null, deduped: false, refused: null };
  if (regression && !dryRun) filing = fileDemand({ root, prev, passCount, total, regressedIds });

  if (!dryRun) {
    const state = { at: now.toISOString(), git_sha: gitSha(root), pass_count: passCount, total, per_query: perQuery };
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${lastPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
    fs.renameSync(tmp, lastPath);
    fs.appendFileSync(histPath, JSON.stringify({ ...state, regression, regressed: regressedIds }) + '\n');
  }

  return { scored: true, baselineEstablished, regression, regressedIds, passCount, total, ...filing };
}

async function main(argv) {
  let root = REPO_ROOT;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') dryRun = true;
    else if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else { process.stderr.write('usage: node scripts/self-eval.mjs [--root DIR] [--dry-run]\n'); return 2; }
  }
  const result = await runSelfEval({ root, dryRun });
  process.stdout.write(JSON.stringify(result) + '\n');
  return result.regression ? 1 : 0;
}

if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(SELF)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`self-eval: ${e.message}\n`); process.exitCode = 3; });
}
