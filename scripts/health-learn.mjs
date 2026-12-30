#!/usr/bin/env node
// health-learn.mjs — Phase D d2: health.learn, "what the brain knows it does
// not know". Computed from the real knowledge pages only; the output carries
// ids, names of domains/places, and counts. Never fact text. A section that
// cannot be computed is absent, never zero-filled.
//
//   node scripts/health-learn.mjs [--root DIR] [--out FILE]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readQuestionMetadata } from './question-store.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SELF), '..');

export const EFFECTS = {
  reads: ['knowledge/<domain>/*.md', 'the question store via its sanctioned metadata projection', '.brain/gravity.json (all under --root)'],
  writes: ['--out artefact only (default <root>/.brain/health-learn.json, atomic tmp + rename)'],
  network: false,
};

// Canonical list: PLACE_GAZETTEER in scripts/gap-detector.mjs. That module
// runs main() on import and does not export it, so the list is duplicated
// here by design.
const PLACE_GAZETTEER = [
  'Seattle', 'Portland', 'Tacoma', 'Bellevue', 'Olympia', 'Spokane',
  'Calgary', 'Edmonton', 'Vancouver', 'Victoria', 'Canada', 'United States',
  'Rohtak', 'Delhi', 'Noida', 'Uttar Pradesh', 'British Columbia', 'Ontario',
  'SFU', 'UFV', 'DPS',
];

const LIST_CAP = 10;
const DEFAULT_GRAVITY = 0.10;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function readPages(root) {
  const pages = [];
  const kdir = path.join(root, 'knowledge');
  let domains = [];
  try { domains = fs.readdirSync(kdir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return pages; }
  for (const domain of domains.sort(byStr)) {
    let files = [];
    try { files = fs.readdirSync(path.join(kdir, domain)).filter((f) => f.endsWith('.md') && !f.startsWith('_')).sort(byStr); } catch { continue; }
    for (const f of files) {
      let text = '';
      try { text = fs.readFileSync(path.join(kdir, domain, f), 'utf8'); } catch { continue; }
      let id = null;
      let title = '';
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      if (fm) {
        const idM = /^id:\s*(.+?)\s*$/m.exec(fm[1]);
        const tM = /^title:\s*(.+?)\s*$/m.exec(fm[1]);
        if (idM) id = idM[1].replace(/^["']|["']$/g, '');
        if (tM) title = tM[1].replace(/^["']|["']$/g, '');
      }
      if (!id) id = f.replace(/\.md$/, '');
      const facts = [];
      for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line.startsWith('[F-')) continue;
        const idm = /^\[(F-\d+)\]/.exec(line);
        if (!idm) continue;
        const sm = /status:(\S+)/.exec(line);
        const status = sm ? sm[1] : 'active';
        const edges = [];
        for (const em of line.matchAll(/→\s*[A-Za-z-]+\s*\[(F-\d+)\]/g)) edges.push(em[1]);
        facts.push({ id: idm[1], status, edges, live: status !== 'superseded' && status !== 'dormant' });
      }
      pages.push({ domain, id, title, facts });
    }
  }
  return pages;
}

function median(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Parked-question count comes through the question store's sanctioned
// metadata projection (question-store.mjs readQuestionMetadata) — the one
// path by which another script may consume the store; this module never
// reads the store file itself. Returns null when the store has no readable
// rows (no store yet, or no valid rows), so the section stays absent.
function readParked(root) {
  let meta;
  try { meta = readQuestionMetadata(root); } catch { return null; }
  if (!meta || !Array.isArray(meta.rows) || meta.rows.length === 0) return null;
  return meta.rows.filter((r) => r.state === 'parked').length;
}

function readWeights(root) {
  try {
    const g = JSON.parse(fs.readFileSync(path.join(root, '.brain', 'gravity.json'), 'utf8'));
    return g && g.weights && typeof g.weights === 'object' && !Array.isArray(g.weights) ? g.weights : null;
  } catch { return null; }
}

export function computeLearn({ root, now = new Date() }) {
  const pages = readPages(root);
  if (!pages.length) return null;

  const byDomain = new Map();
  for (const p of pages) {
    const d = byDomain.get(p.domain) || { domain: p.domain, nodes: 0, facts: 0 };
    d.nodes += 1;
    d.facts += p.facts.filter((f) => f.live).length;
    byDomain.set(p.domain, d);
  }
  const domains = [...byDomain.values()].sort((a, b) => byStr(a.domain, b.domain));
  const med = median(domains.map((d) => d.facts));
  const thin = domains.filter((d) => d.facts < med).map((d) => d.domain);

  const stubIds = pages.filter((p) => p.facts.filter((f) => f.live).length <= 1).map((p) => p.id).sort(byStr);

  const missing = PLACE_GAZETTEER.filter((place) => {
    const slug = place.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const lower = place.toLowerCase();
    return !pages.some((p) => p.id.toLowerCase().includes(slug) || p.title.toLowerCase().includes(lower));
  });

  const wired = [];
  for (const p of pages) for (const f of p.facts) if (f.status === 'superseded' && f.edges.length) wired.push(f.id);
  const wiredIds = wired.sort(byStr);

  const touched = new Set();
  for (const p of pages) for (const f of p.facts) if (f.edges.length) { touched.add(f.id); for (const t of f.edges) touched.add(t); }
  const relationless = pages.filter((p) => !p.facts.some((f) => touched.has(f.id))).length;

  const contradictions = { superseded_wired: { count: wiredIds.length, fact_ids: wiredIds.slice(0, LIST_CAP) } };
  const parked = readParked(root);
  if (parked !== null) contradictions.parked_questions = { count: parked };

  const weak = {};
  const weights = readWeights(root);
  if (weights) {
    weak.low_gravity = pages
      .map((p) => {
        const live = p.facts.filter((f) => f.live);
        if (!live.length) return null;
        return { id: p.id, gravity: Math.max(...live.map((f) => (typeof weights[f.id] === 'number' ? weights[f.id] : DEFAULT_GRAVITY))) };
      })
      .filter(Boolean)
      .sort((a, b) => (a.gravity - b.gravity) || byStr(a.id, b.id))
      .slice(0, LIST_CAP);
  }
  weak.relationless_nodes = { count: relationless };

  return {
    generated_at: now.toISOString(),
    gaps: {
      domains,
      thin_domains: thin,
      stub_nodes: { count: stubIds.length, ids: stubIds.slice(0, LIST_CAP) },
      missing_places: { count: missing.length, names: missing },
    },
    contradictions,
    weak,
  };
}

function usage() {
  process.stderr.write('usage: node scripts/health-learn.mjs [--root DIR] [--out FILE]\n');
  return 2;
}

function run(argv) {
  let root = REPO_ROOT;
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) out = path.resolve(argv[++i]);
    else return usage();
  }
  if (!out) out = path.join(root, '.brain', 'health-learn.json');
  const learn = computeLearn({ root, now: new Date() });
  if (!learn) { console.log('health-learn: no pages under ' + path.join(root, 'knowledge') + ', nothing written'); return 0; }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = out + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(learn, null, 2) + '\n');
  fs.renameSync(tmp, out);
  console.log(`health-learn: ${learn.gaps.domains.length} domains, ${learn.gaps.stub_nodes.count} stub nodes, ${learn.gaps.missing_places.count} missing places, ${learn.contradictions.superseded_wired.count} superseded-wired, ${learn.weak.relationless_nodes.count} relationless -> ${out}`);
  return 0;
}

const invokedPath = (() => { try { return pathToFileURL(fs.realpathSync(process.argv[1] || '')).href; } catch { return ''; } })();
if (import.meta.url === invokedPath) process.exitCode = run(process.argv.slice(2));
