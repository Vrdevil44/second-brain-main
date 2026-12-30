#!/usr/bin/env node
// gen-lobes.mjs — P7-T2. Generates per-lobe working sets as VIEWS over tags.
// NEVER hand-edit the output; run: node scripts/gen-lobes.mjs
//
// Tag schema (on facts):
//   lobe:<projects|money|career|influence|creative>
//   priority:hot          — marks the fact as hot for its lobe
//   status:pending        — marks the fact as a pending item
//
// Output: .brain/lobes/<lobe>.md — hot set + pending + question feed per lobe.
// Question feed: open questions from .brain/question-backlog.md tagged with the lobe.

import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, '.brain', 'lobes');

const LOBES = {
  projects: 'Portfolio state, next actions, build pipeline.',
  money: 'Debt plan, savings, investments, opportunities.',
  career: 'Positioning, skills gaps, visibility moves.',
  influence: 'LinkedIn engine (drafts only — he posts), marketing of him.',
  creative: 'Demand scans → build suggestions that make him stand out and are fun.',
};

// Page → default lobe mapping for untagged facts (first pass; explicit lobe: tags win).
const PAGE_LOBE = [
  [/topics\/money|topic-money/, 'money'],
  [/topics\/career|f12/, 'career'],
  [/projects\/|portfolio/, 'projects'],
  [/topics\/marketing|linkedin|influence/, 'influence'],
];

function pageFacts(rel) {
  const text = readFileSync(join(ROOT, rel), 'utf8');
  const facts = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\[?(F-\d{4})\]?/);
    if (!m) continue;
    facts.push({ id: m[1], text: line.slice(0, 200), page: rel });
  }
  return facts;
}

function lobeOf(fact) {
  const tag = fact.text.match(/lobe:(projects|money|career|influence|creative)/);
  if (tag) return tag[1];
  for (const [re, lobe] of PAGE_LOBE) {
    if (re.test(fact.page)) return lobe;
  }
  return null;
}

function allFacts() {
  const out = [];
  function walk(dir, rel) {
    for (const f of readdirSync(dir)) {
      if (f.startsWith('.')) continue;
      const full = join(dir, f);
      const r = rel ? rel + '/' + f : f;
      if (statSync(full).isDirectory()) {
        walk(full, r);
      } else if (f.endsWith('.md')) {
        out.push(...pageFacts(r));
      }
    }
  }
  walk(join(ROOT, 'knowledge'), 'knowledge');
  return out;
}

function questionFeed(lobe) {
  const qf = join(ROOT, '.brain', 'question-backlog.md');
  if (!existsSync(qf)) return [];
  const out = [];
  for (const line of readFileSync(qf, 'utf8').split('\n')) {
    if (line.includes(`lobe:${lobe}`) && /^\s*[-*]\s+\[ \]/.test(line)) {
      out.push(line.trim());
    }
  }
  return out;
}

const facts = allFacts();
const today = new Date().toISOString().slice(0, 10);
mkdirSync(OUT_DIR, { recursive: true });

for (const [lobe, desc] of Object.entries(LOBES)) {
  const inLobe = facts.filter((f) => lobeOf(f) === lobe);
  const hot = inLobe.filter((f) => /priority:hot/.test(f.text));
  const pending = inLobe.filter((f) => /status:pending/.test(f.text));
  const questions = questionFeed(lobe);

  let md = `# Lobe: ${lobe}\n\n`;
  md += `> GENERATED — do not hand-edit. Regenerate with \`node scripts/gen-lobes.mjs\`.\n`;
  md += `> Generated: ${today} · ${inLobe.length} facts in orbit\n\n`;
  md += `${desc}\n\n`;
  md += `Orbit: person-owner (preferences, patterns, blind spots, definition of winning).\n\n`;

  md += `## Hot set (${hot.length})\n\n`;
  if (!hot.length) md += `_No hot facts tagged yet. Tag facts with \`lobe:${lobe}\` + \`priority:hot\`._\n\n`;
  for (const f of hot) md += `- ${f.id} (${f.page}): ${f.text.slice(0, 120)}\n`;

  md += `\n## Pending (${pending.length})\n\n`;
  if (!pending.length) md += `_No pending items tagged yet. Tag facts with \`lobe:${lobe}\` + \`status:pending\`._\n\n`;
  for (const f of pending) md += `- ${f.id} (${f.page}): ${f.text.slice(0, 120)}\n`;

  md += `\n## Question feed (${questions.length})\n\n`;
  if (!questions.length) md += `_No open questions for this lobe._\n\n`;
  for (const q of questions) md += `${q}\n`;

  writeFileSync(join(OUT_DIR, `${lobe}.md`), md);
  console.log(`lobe ${lobe}: ${inLobe.length} facts, ${hot.length} hot, ${pending.length} pending, ${questions.length} questions`);
}

console.log(`wrote ${OUT_DIR}/`);
