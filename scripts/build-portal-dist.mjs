#!/usr/bin/env node
// Build the deployable portal bundle: the ORIGINAL Second Brain 3D graph
// portal (portal/) is the main experience. The simplified ui/orb is a
// secondary theme reference only and is never the deploy output.
//
// Copies portal/ -> dist-portal/, excluding anything that must never be
// served publicly:
//   - knowledge-base.json  (hard privacy guard, same as serve-portal.mjs)
//   - knowledge-base/      (internal setup docs, not a public web asset)
//   - build-kb.mjs         (build tooling, not a web asset)
//   - LIVE.md              (internal doc)
// Fails loudly if the excluded file sneaks back in or the entry page /
// synthetic graph payload is missing, so a bad bundle cannot deploy.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'portal');
const OUT = path.join(ROOT, 'dist-portal');
const EXCLUDED = new Set(['knowledge-base.json', 'knowledge-base', 'build-kb.mjs', 'LIVE.md']);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(SRC, OUT, {
  recursive: true,
  filter: (src) => !EXCLUDED.has(path.basename(src)),
});

for (const name of EXCLUDED) {
  if (existsSync(path.join(OUT, name))) {
    console.error(`build-portal-dist: ${name} must never be in the deploy bundle`);
    process.exit(1);
  }
}
for (const required of ['index.html', 'app.js', 'universe.js', 'styles.css', 'graph.json', 'config.js']) {
  if (!existsSync(path.join(OUT, required))) {
    console.error(`build-portal-dist: missing required portal asset ${required}`);
    process.exit(1);
  }
}
const graph = JSON.parse(readFileSync(path.join(OUT, 'graph.json'), 'utf8'));
if (graph.demo !== true || !Array.isArray(graph.nodes) || graph.nodes.length === 0) {
  console.error('build-portal-dist: graph.json is not the synthetic demo payload; refusing to bundle');
  process.exit(1);
}
console.log(`build-portal-dist: portal/ -> dist-portal/ (${graph.nodes.length} synthetic nodes, knowledge-base.json excluded)`);
