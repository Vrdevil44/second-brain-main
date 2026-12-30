#!/usr/bin/env node
// gen-dict-proposals.mjs — Wiring lane (2026-11-15). Turns the curated
// dictionary docs (knowledge/library/dictionaries/*.md) into governed inbox
// proposals: one proposal per dictionary, one fact per term, so the terms
// land on the dictionary pages through the normal merge (validate -> merge
// -> doctor) and the dictionary pages become graph THINGS carrying their
// terms as facts. The builder never scrapes prose into the graph; this
// generator only FILES proposals — consolidation decides what lands.
//
//   node scripts/gen-dict-proposals.mjs           dry-run: report only
//   node scripts/gen-dict-proposals.mjs --write   write inbox proposals
//
// Idempotent: a term whose key already lives on the dictionary page is
// skipped (safe re-runs and retries). Facts are validated against the same
// shape the merge enforces: single line, <= 800 chars, no secret pattern
// (build-graph SECRET_PATTERNS), no pipe or relation-id debris in the text.
// Proposals are chunked at 50 facts: the merge refuses a batch over
// max_batch_facts (50) new facts per run, so file ONE chunk, consolidate,
// then file the next.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECRET_PATTERNS, loadDictionaries } from './build-graph.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'knowledge', 'library', 'dictionaries');
const WRITE = process.argv.includes('--write');
const now = new Date(process.env.BRAIN_NOW || Date.now());
const DAY = now.toISOString().slice(0, 10);
const HHMM = now.toISOString().slice(11, 16).replace(':', '');

const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const isSecret = (s) => SECRET_PATTERNS.some(([, re]) => re.test(s));

export function parseTerms(content) {
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const terms = [];
  let term = null;
  let def = [];
  const flush = () => { if (term) terms.push({ term, definition: def.join(' ').replace(/\s+/g, ' ').trim() }); term = null; def = []; };
  for (const line of body.split('\n')) {
    if (/^#{1,6}\s/.test(line)) {
      flush();
      const m = /^## (.+?)\s*$/.exec(line); // terms are `## ` only; ### are section breaks
      if (m) term = m[1];
    } else if (term && line.trim() && !line.trimStart().startsWith('[F-')) {
      def.push(line.trim()); // merged fact lines on the page are not definition text
    }
  }
  flush();
  return terms.filter((t) => t.definition);
}

function main() {
  const counts = new Map(loadDictionaries(ROOT).map((d) => [d.id, d.terms]));
  let totalFiled = 0;
  let totalSkipped = 0;
  const problems = [];
  for (const file of readdirSync(DIR).filter((f) => f.endsWith('.md') && !f.startsWith('_')).sort()) {
    const stem = file.replace(/\.md$/, '');
    const content = readFileSync(join(DIR, file), 'utf8');
    const id = content.match(/^id:\s*(\S+)$/m)?.[1] || `dict-${stem}`;
    const terms = parseTerms(content);
    if (counts.get(id) !== undefined && counts.get(id) !== terms.length) {
      problems.push(`${file}: parsed ${terms.length} terms but loadDictionaries counts ${counts.get(id)}`);
    }
    const existingKeys = new Set([...content.matchAll(/\bkey:(dict-\S+)/g)].map((m) => m[1]));
    const seen = new Map();
    const lines = [];
    let skipped = 0;
    for (const { term, definition } of terms) {
      let slug = slugify(term) || 'term';
      if (seen.has(slug)) { const n = seen.get(slug) + 1; seen.set(slug, n); slug = `${slug}-${n}`; } else seen.set(slug, 1);
      const key = `dict-${stem}-${slug}`;
      if (existingKeys.has(key)) { skipped++; continue; }
      const text = `${term}: ${definition}`;
      if (text.length > 800) { problems.push(`${file}: "${term}" fact text is ${text.length} chars (> 800)`); continue; }
      if (/[|\n]/.test(text) || /\[F-\d+\]/.test(text)) { problems.push(`${file}: "${term}" text contains a pipe/newline/fact-id`); continue; }
      if (isSecret(text)) { problems.push(`${file}: "${term}" text matches a secret pattern`); continue; }
      lines.push(`recorded:${DAY} valid:${DAY}..none status:active | ${text} | src:muse conf:observed key:${key} ev:knowledge/library/dictionaries/${file}`);
    }
    totalFiled += lines.length;
    totalSkipped += skipped;
    console.log(`${file} (${id}): ${terms.length} terms, ${lines.length} to file, ${skipped} already present`);
    if (WRITE && lines.length) {
      const CHUNK = 50; // merge max_batch_facts per run
      const chunks = [];
      for (let i = 0; i < lines.length; i += CHUNK) chunks.push(lines.slice(i, i + CHUNK));
      chunks.forEach((chunk, i) => {
        const suffix = chunks.length > 1 ? `-${i + 1}` : '';
        const out = join(ROOT, 'inbox', `${DAY}-${HHMM}-muse-dict-${stem}${suffix}.md`);
        if (existsSync(out)) { problems.push(`${out} already exists; refusing to overwrite`); return; }
        writeFileSync(out, `---\ntarget: ${id}\n---\n\n${chunk.join('\n')}\n`);
        console.log(`  wrote ${out} (${chunk.length} facts)`);
      });
    }
  }
  console.log(`total: ${totalFiled} facts to file, ${totalSkipped} skipped as already present`);
  if (problems.length) { console.error(`PROBLEMS:\n  ${problems.join('\n  ')}`); process.exitCode = 1; }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
