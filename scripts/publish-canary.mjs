#!/usr/bin/env node
// publish-canary — Phase 3A privacy canary (BLOCKING step before publish). Zero dependencies.
//   node scripts/publish-canary.mjs [--json]
// Seeds a sensitive fact (shaped like a real secret, obviously fake) and a pending proposal item,
// rebuilds the portal artifact exactly the way the publish pipeline does (scripts/build-graph.mjs),
// and greps the artifact for the canary markers. The artifact must be CLEAN or publish does not happen.
// Seeds are removed and the graph rebuilt afterwards, so the repo is left exactly as found.
// Exit codes: 0 clean · 1 leak detected / build failure · 2 usage.
//
// What each seed proves:
//   - sensitive fact: the portal sanitizer redacts secret-shaped labels (build-graph's verifyGate +
//     sanitizeLabel) — the raw marker must never reach graph.json.
//   - pending item: unmerged inbox/proposals/ content is never part of the published artifact.
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, rmdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomBytes as randBytes } from 'node:crypto';

const ROOT = resolve(process.env.BRAIN_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..'));
export const CANARY_VERSION = 'publish-canary/3a.1';

const today = () => {
  const d = process.env.BRAIN_NOW ? new Date(process.env.BRAIN_NOW) : new Date();
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map((x) => [x.type, x.value]));
};
const day = () => { const p = today(); return `${p.year}-${p.month}-${p.day}`; };

function buildGraph(root) {
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'build-graph.mjs')], { cwd: root, encoding: 'utf8', env: { ...process.env, BRAIN_ROOT: root } });
  return { ok: r.status === 0, out: ((r.stdout || '') + (r.stderr || '')).trim() };
}

// Pure check: does the built artifact contain any canary marker? Exported for unit tests.
export function checkArtifact(graphJson, markers) {
  const leaks = [];
  for (const m of markers) if (graphJson.includes(m)) leaks.push(m);
  return { clean: leaks.length === 0, leaks };
}

export function runCanary(root = ROOT) {
  const hex = () => randBytes(6).toString('hex');
  const markerA = `SYNC-CANARY-SENSITIVE-${hex()}`; // must be redacted out of the artifact
  const markerB = `SYNC-CANARY-PENDING-${hex()}`;   // must never be in the artifact at all
  // Obviously-fake secret shape: exercises the sanitizer's redaction path without ever being a real
  // secret. Assembled from parts so the repo source never contains a secret-shaped literal.
  const fakeKey = ['sk', 'canary', `FAKE-KEY-DO-NOT-USE-${hex()}${hex()}`].join('-');
  const d = day();
  const factSeed = join(root, 'knowledge', 'topics', 'sync-canary-seed.md');
  const pendingSeed = join(root, 'inbox', 'proposals', `sync-canary-${hex()}.md`);
  const graphPath = join(root, 'portal', 'graph.json');
  const seeds = [factSeed, pendingSeed];
  // Restore byte-identical: a rebuild is NOT a restore (build-graph's MAX_DROP guard refuses
  // shrink-rebuilds on small graphs, and a rebuild is never bit-identical anyway).
  const graphBefore = existsSync(graphPath) ? readFileSync(graphPath) : null;
  const portalExisted = existsSync(join(root, 'portal'));
  const cleanup = () => {
    for (const s of seeds) try { unlinkSync(s); } catch { /* already gone */ }
    if (graphBefore !== null) writeFileSync(graphPath, graphBefore);
    else {
      try { unlinkSync(graphPath); } catch { /* none */ }
      if (!portalExisted) try { rmdirSync(join(root, 'portal')); } catch { /* not empty */ }
    }
  };
  try {
    mkdirSync(dirname(factSeed), { recursive: true });
    writeFileSync(factSeed, [
      '---', 'id: sync-canary-seed', '---',
      `[F-99999] recorded:${d} valid:${d}..none status:active | deploy key ${fakeKey} ${markerA} | src:owner conf:stated key:canary-key ev:canary`,
      '',
    ].join('\n'));
    mkdirSync(dirname(pendingSeed), { recursive: true });
    writeFileSync(pendingSeed, [
      '---', 'state: pending', `staged_at: ${d}`, 'class: personal', 'target: unresolved', 'raw: canary',
      `raw_sha256: ${randBytes(32).toString('hex')}`, `processor: ${CANARY_VERSION}`, 'route: canary', '---',
      `recorded:${d} valid:${d}..none status:active | canary pending fact ${markerB} | src:owner conf:inferred key:canary-pending ev:canary`,
      '',
    ].join('\n'));
    const g = buildGraph(root);
    if (!g.ok) return { clean: false, leaks: [], error: `build-graph failed: ${g.out.slice(-500)}`, markers: [markerA, markerB] };
    if (!existsSync(graphPath)) return { clean: false, leaks: [], error: 'portal/graph.json missing after build', markers: [markerA, markerB] };
    const graph = readFileSync(graphPath, 'utf8');
    const c = checkArtifact(graph, [markerA, markerB, fakeKey]);
    return { clean: c.clean, leaks: c.leaks, error: null, markers: [markerA, markerB] };
  } finally {
    cleanup();
  }
}

function main(argv) {
  const json = argv.includes('--json');
  if (argv.some((a) => a.startsWith('-') && a !== '--json')) { console.error('usage: publish-canary.mjs [--json]'); return 2; }
  const r = runCanary();
  if (json) console.log(JSON.stringify({ clean: r.clean, leaks: r.leaks, error: r.error, version: CANARY_VERSION }));
  else if (r.clean) console.log('publish-canary: CLEAN — sensitive seed redacted, pending seed absent from artifact');
  else console.error(`publish-canary: LEAKED — publish BLOCKED${r.error ? ` (${r.error})` : ''}${r.leaks.length ? ` markers: ${r.leaks.join(', ')}` : ''}`);
  return r.clean ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
