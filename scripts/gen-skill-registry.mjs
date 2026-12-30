#!/usr/bin/env node
// gen-skill-registry.mjs — P6-T1. Generates skills/REGISTRY.md from skill frontmatter.
// NEVER hand-edit REGISTRY.md; run: node scripts/gen-skill-registry.mjs
//
// Frontmatter schema (authored in each skills/*.md):
//   name, description (required)
//   tier: 0 (free/local) | 1 (subscription seat) | 2 (metered API)
//   cost: free | subscription | api
//   owner: max | cc | owner
//   limits: one-line capability boundary
//   retirement: when this skill should be retired (Principle 10)
//   tests: where its tests live
//   runner: optional — cli | reference | playbook | seat | pipeline (how the skill runs; drives the no-record Last run state)
//
// "Last run" is the record's own date, from the generating host's local logs, in order:
//   1. latest .brain/skill-runs.jsonl entry for the skill name (written by scripts/skill-run.mjs)
//   2. for `lookup` only: latest .brain/door-log.jsonl entry with via 'lookup' and a real caller (not 'test'/'golden-run')
//   3. no record -> by runner: reference/playbook -> "n/a (...)", seat/pipeline -> "not recorded (...)", else "never".
// Both log reads are failure-safe (missing/corrupt -> no record).
// S4: skill-runs rows with event 'consult' / 'consult-review' are annotations,
// never runs, and are ignored here. Each skill's `## Operational block`
// (purpose / triggers / cost tier) is carried into its Detail section, and a
// skill that earned promotion (>= 20 consults, >= 80% of the last 20
// accepted) is marked execute-eligible there.

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILLS = join(ROOT, 'skills');
const OUT = join(SKILLS, 'REGISTRY.md');

function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const fm = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    fm[k] = v;
  }
  return fm;
}

// S4 (D1): parse the `## Operational block` section (bullet list, lowercase
// hyphenated keys; ends at the next `## ` heading or EOF). Returns null
// unless ALL nine keys are present. Canonical copy lives in
// scripts/skill-consult.mjs; this local copy keeps the generator a
// standalone script (it runs as a subprocess, never imported).
const BLOCK_KEYS = ['purpose', 'trigger-kinds', 'trigger-keywords', 'trigger-entities', 'trigger-graph', 'inputs', 'procedure', 'outputs', 'cost-tier'];
function parseOperationalBlock(text) {
  const src = String(text ?? '');
  const idx = src.indexOf('## Operational block');
  if (idx < 0) return null;
  const rest = src.slice(idx + '## Operational block'.length);
  const end = rest.search(/\n## /);
  const section = end >= 0 ? rest.slice(0, end) : rest;
  const vals = {};
  for (const line of section.split('\n')) {
    const m = /^-\s*([a-z][a-z-]*):\s*(.*)$/.exec(line.trim());
    if (m) vals[m[1]] = m[2].trim();
  }
  if (!BLOCK_KEYS.every((k) => typeof vals[k] === 'string' && vals[k].length > 0)) return null;
  const split = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  return {
    purpose: vals.purpose,
    kinds: split(vals['trigger-kinds']),
    keywords: split(vals['trigger-keywords']),
    entities: vals['trigger-entities'],
    graph: vals['trigger-graph'],
    inputs: vals.inputs,
    procedure: vals.procedure,
    outputs: vals.outputs,
    costTier: Number.parseInt(vals['cost-tier'], 10),
  };
}

// S4 (◆18): promotion is earned per skill — >= 20 logged consults and
// >= 80% of the last 20 accepted on review. Consult rows are event
// 'consult'; reviews are event 'consult-review' with outcome + ref.
function readSkillRuns() {
  try {
    return readFileSync(join(ROOT, '.brain', 'skill-runs.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
function promotionFor(name, runs) {
  const consults = runs.filter((r) => r.skill === name && r.event === 'consult');
  const sorted = [...consults].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  const last20 = sorted.slice(-20);
  const acceptedRefs = new Set(runs
    .filter((r) => r.skill === name && r.event === 'consult-review' && r.outcome === 'accepted')
    .map((r) => r.ref));
  const acceptedOfLast20 = last20.filter((r) => acceptedRefs.has(r.ts)).length;
  return { consults: consults.length, acceptedOfLast20, eligible: consults.length >= 20 && acceptedOfLast20 >= 16 };
}

function latestTs(file, keep) {
  let best = null;
  try {
    for (const line of readFileSync(join(ROOT, '.brain', file), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (!e || typeof e.ts !== 'string' || !keep(e)) continue;
        const d = e.ts.slice(0, 10);
        if (!best || d > best) best = d;
      } catch { /* corrupt line: no record */ }
    }
  } catch { /* missing log: no record */ }
  return best;
}

const NO_RECORD = {
  reference: 'n/a (reference only)',
  playbook: 'n/a (playbook)',
  seat: 'not recorded (seat dispatch)',
  pipeline: 'not recorded (pipeline)',
};

function lastRun(name, runner) {
  // S4 (◆13): consult events are annotations, never runs — ignore them (and
  // consult-review rows). A real run row carries no `event` field.
  const run = latestTs('skill-runs.jsonl', (e) => e.skill === name && (!e.event || e.event === 'run'));
  if (run) return run;
  if (name === 'lookup') {
    const door = latestTs('door-log.jsonl', (e) => e.via === 'lookup' && e.caller !== 'test' && e.caller !== 'golden-run');
    if (door) return door;
  }
  return NO_RECORD[runner] || 'never';
}

const files = [];
// Accept rule (admission M3/M8): top-level *.md or <dir>/SKILL.md only (plus
// imported/*.md, the curated index location), so script bundles register once and reference/candidate/script/asset docs stop
// adding WARN noise. candidates/, scripts/, references/ and assets/ subtrees
// are skipped everywhere.
const GEN_SKIP_DIRS = new Set(['candidates', 'scripts', 'references', 'assets']);
function scanDir(dir, prefix = '') {
  for (const f of readdirSync(dir).sort()) {
    if (GEN_SKIP_DIRS.has(f)) continue;
    const full = join(dir, f);
    if (statSync(full).isDirectory()) {
      if (prefix === '') {
        const sm = join(full, 'SKILL.md');
        if (existsSync(sm) && statSync(sm).isFile()) files.push(`${f}/SKILL.md`);
        if (f === 'acquired') scanDir(full, 'acquired/');
        if (f === 'imported') scanDir(full, 'imported/');
      } else if (prefix === 'acquired/') {
        const sm = join(full, 'SKILL.md');
        if (existsSync(sm) && statSync(sm).isFile()) files.push(`${prefix}${f}/SKILL.md`);
      }
      // never recurse deeper: bundle innards and reference docs stay out
    } else if (f.endsWith('.md') && f !== 'REGISTRY.md' && f !== 'REQUEST-PROTOCOL.md') {
      files.push(prefix + f);
    }
  }
}
scanDir(SKILLS);

const rows = [];
const skillRuns = readSkillRuns();
for (const f of files) {
  const text = readFileSync(join(SKILLS, f), 'utf8');
  const fm = parseFrontmatter(text);
  if (!fm || !fm.name) {
    console.error(`WARN: ${f} has no parseable frontmatter name — skipped`);
    continue;
  }
  rows.push({
    name: fm.name,
    file: f,
    description: fm.description || '—',
    tier: fm.tier || '?',
    cost: fm.cost || '?',
    owner: fm.owner || '?',
    limits: fm.limits || '—',
    retirement: fm.retirement || '—',
    tests: fm.tests || '—',
    runner: fm.runner,
    lastRun: lastRun(fm.name, fm.runner),
    status: fm.active === 'false' ? 'RETIRED' : 'active',
    opBlock: parseOperationalBlock(text),
    promotion: promotionFor(fm.name, skillRuns),
  });
}

const today = (process.env.BRAIN_NOW || new Date().toISOString()).slice(0, 10);
let md = `# Skills Registry\n\n`;
md += `> GENERATED — do not hand-edit. Regenerate with \`node scripts/gen-skill-registry.mjs\`.\n`;
md += `> Generated: ${today} · ${rows.length} skill(s)\n`;
md += `> Last run values come from the generating host's local run logs (.brain/door-log.jsonl and .brain/skill-runs.jsonl); a host without those logs shows the fallback states.\n\n`;
md += `| Skill | Tier | Cost | Owner | Last run | What it does | Status |\n`;
md += `|---|---|---|---|---|---|---|\n`;
for (const r of rows) {
  md += `| \`${r.name}\` | ${r.tier} | ${r.cost} | ${r.owner} | ${r.lastRun} | ${r.description.replace(/\|/g, '\\|')} | ${r.status} |\n`;
}
md += `\n## Detail\n\n`;
for (const r of rows) {
  md += `### \`${r.name}\` (${r.file})\n\n`;
  md += `- **Tier:** ${r.tier} · **Cost:** ${r.cost} · **Owner:** ${r.owner} · **Last run:** ${r.lastRun} · **Status:** ${r.status}${r.runner ? ` · **Runner:** ${r.runner}` : ''}\n`;
  if (r.opBlock) {
    md += `- **Purpose:** ${r.opBlock.purpose}\n`;
    md += `- **Triggers:** kinds: ${r.opBlock.kinds.join(', ')}; keywords: ${r.opBlock.keywords.join(', ')}; entities: ${r.opBlock.entities}; graph: ${r.opBlock.graph}\n`;
    md += `- **Cost tier:** ${r.opBlock.costTier}\n`;
  }
  if (r.promotion.eligible) {
    md += `- **Promotion:** execute-eligible (${r.promotion.consults} consults, ${r.promotion.acceptedOfLast20}/20 accepted)\n`;
  }
  md += `- **Limits:** ${r.limits}\n`;
  md += `- **Tests:** ${r.tests}\n`;
  md += `- **Retirement:** ${r.retirement}\n\n`;
}
md += `---\n*Principle 10: every skill ships with a retirement rule. A skill with no owner or no passing tests is a candidate for retirement.*\n`;

writeFileSync(OUT, md);
console.log(`wrote ${OUT} (${rows.length} skills)`);
