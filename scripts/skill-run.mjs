#!/usr/bin/env node
// skill-run — recorder for skill runs. Feeds "Last run" in skills/REGISTRY.md (scripts/gen-skill-registry.mjs).
// Usage: node scripts/skill-run.mjs record <skill> <outcome> [--via <x>]
// Appends one JSON line {v:1, ts, skill, outcome, via} to <root>/.brain/skill-runs.jsonl (gitignored, per-clone).
// ts = BRAIN_NOW if set, else now. via defaults to 'manual'. Creates .brain/ (an explicit operator action).
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SKILL_RUNS_REL = '.brain/skill-runs.jsonl';

export function recordSkillRun({ root = ROOT, skill, outcome, via = 'manual' }) {
  const entry = { v: 1, ts: process.env.BRAIN_NOW || new Date().toISOString(), skill, outcome, via };
  mkdirSync(join(root, '.brain'), { recursive: true });
  appendFileSync(join(root, SKILL_RUNS_REL), JSON.stringify(entry) + '\n');
  return entry;
}

function main(argv) {
  const usage = () => { console.error('usage: node scripts/skill-run.mjs record <skill> <outcome> [--via <x>]'); process.exit(2); };
  const [cmd, ...rest] = argv;
  if (cmd !== 'record') usage();
  const pos = [];
  let via;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--via') { via = rest[++i]; if (!via) usage(); }
    else if (rest[i].startsWith('--')) usage();
    else pos.push(rest[i]);
  }
  if (pos.length !== 2) usage();
  const e = recordSkillRun({ root: ROOT, skill: pos[0], outcome: pos[1], via });
  console.log(`recorded ${e.skill} ${e.outcome} (${e.via}) at ${e.ts}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
