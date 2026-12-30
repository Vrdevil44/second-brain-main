// Builds the Knowledge Base booklet JSON from portal/knowledge-base/*.md.
// Usage: node portal/build-kb.mjs [out-path]
//   out-path defaults to knowledge-base.json next to this script.
// Pure build step: no secrets, no network. Input dir and manifest are resolved
// relative to this file, never the cwd. Output is deterministic.
//
// Output: {"sections":[{"id","title","body"}]}
//   id    = filename without .md
//   title = first `# ` heading outside ``` fences (fallback: the stem)
//   body  = the full file text, verbatim
// Order: first occurrence of each <stem>.md token in manifest.md, then any
// remaining stems alphabetically (all alphabetical if the manifest names none).
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(HERE, 'knowledge-base');

function titleOf(text, stem) {
  let fenced = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const m = /^# +(.+)$/.exec(line);
    if (m && m[1].trim()) return m[1].trim();
  }
  return stem;
}

const stems = readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();
const known = new Set(stems);

const manifest = readFileSync(path.join(DIR, 'manifest.md'), 'utf8');
const order = [];
for (const m of manifest.matchAll(/([A-Za-z0-9][A-Za-z0-9_-]*)\.md\b/g)) {
  if (known.has(m[1]) && !order.includes(m[1])) order.push(m[1]);
}
for (const s of stems) if (!order.includes(s)) order.push(s);

const sections = order.map((id) => {
  const body = readFileSync(path.join(DIR, id + '.md'), 'utf8');
  return { id, title: titleOf(body, id), body };
});

const out = process.argv[2] || path.join(HERE, 'knowledge-base.json');
writeFileSync(out, JSON.stringify({ sections }));
